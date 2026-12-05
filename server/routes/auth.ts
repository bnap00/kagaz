import { Hono, type Context } from 'hono';
import {
  audit,
  checkOwnPassword,
  checkSecondFactor,
  checkTotp,
  claimRecoveryCode,
  limitSecondFactor,
  clearRateLimit,
  clientIp,
  createUser,
  endSession,
  issueRecoveryCodes,
  rateLimit,
  requireUser,
  startSession,
  str,
  twoStepSecret,
  validateEmail,
  validateProof,
} from '../auth.js';
import { normalizeTotp, totpCode, totpStep } from '../../shared/totp.js';
import { hashProof, normalizeRecoveryCode, sha256, verifyProof } from '../crypto.js';
import { HttpError, newId, now, type AppEnv, type Role } from '../context.js';
import { VAULT_KINDS, VAULT_PRESETS, vaultSettings, type VaultKind } from '../db.js';
import { putBlob } from '../files.js';
import { restoreManifest } from '../backup.js';

export const authRoutes = new Hono<AppEnv>();

async function userCount(c: Context<AppEnv>) {
  return Number((await c.get('svc').db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users'))!.n);
}

authRoutes.get('/status', async (c) => {
  return c.json({
    setupRequired: (await userCount(c)) === 0,
    ...(await vaultSettings(c.get('svc').db)),
    user: c.get('user'),
    maxUploadBytes: c.get('svc').settings.maxUploadBytes,
    mcpEnabled: c.get('svc').settings.mcpEnabled,
    backupPrivateTwofa: c.get('svc').settings.backupPrivateTwofa,
  });
});

/** Names typed into the setup wizard, one per line or comma separated. */
function peopleList(value: unknown, self: string): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, 'People must be a list');
  const seen = new Set([self.toLowerCase()]);
  const names: string[] = [];
  for (const v of value) {
    const name = str(v, 'Name', { max: 80 });
    if (name && !seen.has(name.toLowerCase())) (seen.add(name.toLowerCase()), names.push(name));
  }
  if (names.length > 30) throw new HttpError(400, 'Add at most 30 people now; you can add more later');
  return names;
}

/** First run (the setup wizard): create the vault, seed it for its use, and create the first admin. */
authRoutes.post('/setup', async (c) => {
  const svc = c.get('svc');
  await rateLimit(c, `setup:${clientIp(c)}`, 20);
  if ((await userCount(c)) > 0) throw new HttpError(409, 'This Kagaz is already set up');
  const body = await c.req.json();
  const kind: VaultKind = VAULT_KINDS.includes(body.kind) ? body.kind : 'household';
  const preset = VAULT_PRESETS[kind];
  const vaultName = str(body.vaultName, 'Vault name', { required: true, max: 80 })!;
  const name = str(body.name, 'Your name', { required: true, max: 80 })!;
  const email = validateEmail(body.email);
  const proof = validateProof(body.password);
  const people = peopleList(body.people, name);

  const userId = await createUser(svc, { email, name, proof, role: 'admin' });
  await svc.db.batch([
    ...[['vault_name', vaultName], ['vault_kind', kind], ['shared_label', preset.sharedLabel]].map(([k, v]) => ({
      sql: 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      args: [k, v],
    })),
    ...preset.types.map((t, i) => ({ sql: 'INSERT INTO doc_types (id, name, kind, print_layout, sort) VALUES (?, ?, ?, ?, ?)', args: [newId(), t.name, t.kind, t.print_layout, i] })),
    ...[name, ...people].map((n, i) => ({
      sql: 'INSERT INTO people (id, name, relation, sort, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [newId(), n, i === 0 ? preset.selfRelation : null, i, now()],
    })),
  ]);
  const codes = await issueRecoveryCodes(svc, userId);
  await startSession(c, userId);
  c.set('user', { id: userId, email, name, role: 'admin' });
  await audit(c, 'setup', kind);
  return c.json({ recoveryCodes: codes });
});

// Restore onto an empty Kagaz. The browser decrypts the backup, uploads each file here, then the records.
async function requireEmpty(c: Context<AppEnv>) {
  await rateLimit(c, `restore:${clientIp(c)}`, 5000, 3600_000);
  if ((await userCount(c)) > 0) throw new HttpError(409, 'Restore is only possible on an empty Kagaz');
}

authRoutes.post('/setup/restore/file', async (c) => {
  await requireEmpty(c);
  const body = await c.req.parseBody();
  if (!(body.file instanceof File)) throw new HttpError(400, 'Missing file');
  return c.json(await putBlob(c.get('svc'), new Uint8Array(await body.file.arrayBuffer())));
});

authRoutes.post('/setup/restore/finish', async (c) => {
  await requireEmpty(c);
  try {
    const stats = await restoreManifest(c.get('svc'), await c.req.json());
    await audit(c, 'backup_restore', null, JSON.stringify(stats));
    return c.json(stats);
  } catch (e) {
    throw new HttpError(400, `Restore failed: ${(e as Error).message}`);
  }
});

authRoutes.post('/auth/login', async (c) => {
  const svc = c.get('svc');
  const body = await c.req.json();
  const email = validateEmail(body.email);
  const proof = validateProof(body.password);
  const key = `login:${clientIp(c)}:${email}`;
  await rateLimit(c, key);
  const user = await svc.db.get<{ id: string; password_hash: string; disabled: number }>('SELECT id, password_hash, disabled FROM users WHERE email = ?', [email]);
  const ok = user ? await verifyProof(proof, user.password_hash) : false;
  if (!user || !ok || user.disabled) {
    await audit(c, 'login_failed', email);
    throw new HttpError(401, 'Wrong email or password');
  }
  // Two-step sign-in: the password was right, now an authenticator code (or a recovery code) is needed too.
  let usedRecoveryCode = false;
  const secret = await twoStepSecret(svc, user.id);
  if (secret) {
    if (body.code == null || body.code === '') return c.json({ twoStep: true });
    await limitSecondFactor(c, user.id);
    const how = await checkSecondFactor(svc, user.id, secret, body.code);
    if (!how) {
      await audit(c, 'login_failed', email, 'wrong two-step code');
      throw new HttpError(401, 'That code isn’t right. Check the time on your phone, or use a recovery code.');
    }
    usedRecoveryCode = how === 'recovery';
  }
  await clearRateLimit(c, key);
  if (secret) await clearRateLimit(c, `2fa:${user.id}`);
  await startSession(c, user.id);
  c.set('user', { id: user.id, email, name: '', role: 'viewer' });
  await audit(c, 'login', null, secret ? (usedRecoveryCode ? 'two-step: recovery code' : 'two-step: authenticator') : null);
  if (usedRecoveryCode) {
    const left = await svc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', [user.id]);
    return c.json({ ok: true, codesLeft: Number(left!.n) });
  }
  return c.json({ ok: true });
});

authRoutes.post('/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

/** Forgot password, self-service: email + one of the recovery codes. */
authRoutes.post('/auth/recover', async (c) => {
  const svc = c.get('svc');
  const body = await c.req.json();
  const email = validateEmail(body.email);
  await rateLimit(c, `recover:${clientIp(c)}`, 10);
  const proof = validateProof(body.newPassword, 'new password');
  const code = normalizeRecoveryCode(String(body.code ?? ''));
  const row = await svc.db.get<{ rc_id: string; user_id: string }>(
    `SELECT rc.id AS rc_id, u.id AS user_id FROM recovery_codes rc JOIN users u ON u.id = rc.user_id
      WHERE u.email = ? AND u.disabled = 0 AND rc.code_hash = ? AND rc.used_at IS NULL`,
    [email, await sha256(code)],
  );
  if (!row) throw new HttpError(400, 'That recovery code is not valid for this email');
  // With two-step sign-in on, a recovery code alone can't take over the account: the authenticator code is needed too.
  const secret = await twoStepSecret(svc, row.user_id);
  if (secret) {
    if (body.totp == null || body.totp === '') return c.json({ twoStep: true });
    await limitSecondFactor(c, row.user_id);
    if (!(await checkTotp(svc, row.user_id, secret, body.totp))) throw new HttpError(400, 'That authenticator code isn’t right');
  }
  // Use up the code first; only the request that claims it may change the password.
  const passwordHash = await hashProof(proof);
  if (!(await claimRecoveryCode(svc, row.rc_id))) throw new HttpError(400, 'That recovery code is not valid for this email');
  await svc.db.batch([
    { sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [passwordHash, row.user_id] },
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [row.user_id] },
  ]);
  await startSession(c, row.user_id);
  c.set('user', { id: row.user_id, email, name: '', role: 'viewer' });
  const left = await svc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', [row.user_id]);
  await audit(c, 'recovery_code_used');
  return c.json({ ok: true, codesLeft: Number(left!.n) });
});

async function findToken(c: Context<AppEnv>, token: string) {
  return c.get('svc').db.get<{ token_hash: string; kind: 'invite' | 'reset'; user_id: string | null; role: Role | null }>(
    'SELECT token_hash, kind, user_id, role FROM tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
    [await sha256(token), now()],
  );
}

authRoutes.get('/auth/token/:token', async (c) => {
  await rateLimit(c, `token:${clientIp(c)}`, 30);
  const t = await findToken(c, c.req.param('token'));
  if (!t) return c.json({ valid: false });
  const db = c.get('svc').db;
  const user = t.user_id ? await db.get<{ email: string; name: string }>('SELECT email, name FROM users WHERE id = ?', [t.user_id]) : undefined;
  return c.json({ valid: true, kind: t.kind, role: t.role, email: user?.email, name: user?.name, vaultName: (await vaultSettings(db)).vaultName });
});

authRoutes.post('/auth/accept-invite', async (c) => {
  const svc = c.get('svc');
  const body = await c.req.json();
  const t = await findToken(c, String(body.token ?? ''));
  if (!t || t.kind !== 'invite') throw new HttpError(400, 'This invite link is invalid or has expired. Ask for a new one.');
  const name = str(body.name, 'Name', { required: true, max: 80 })!;
  const email = validateEmail(body.email);
  const proof = validateProof(body.password);
  const userId = await createUser(svc, { email, name, proof, role: t.role ?? 'viewer' });
  await svc.db.run('UPDATE tokens SET used_at = ?, user_id = ? WHERE token_hash = ?', [now(), userId, t.token_hash]);
  const codes = await issueRecoveryCodes(svc, userId);
  await startSession(c, userId);
  c.set('user', { id: userId, email, name, role: t.role ?? 'viewer' });
  await audit(c, 'invite_accepted', email);
  return c.json({ recoveryCodes: codes });
});

/** Reset link created by an admin (or the server CLI) for someone who lost their password and codes. */
authRoutes.post('/auth/reset', async (c) => {
  const svc = c.get('svc');
  const body = await c.req.json();
  const t = await findToken(c, String(body.token ?? ''));
  if (!t || t.kind !== 'reset' || !t.user_id) throw new HttpError(400, 'This reset link is invalid or has expired.');
  const proof = validateProof(body.password);
  await svc.db.batch([
    { sql: 'UPDATE tokens SET used_at = ? WHERE token_hash = ?', args: [now(), t.token_hash] },
    { sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [await hashProof(proof), t.user_id] },
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [t.user_id] },
  ]);
  // With two-step sign-in on, a reset link only changes the password. It doesn't sign in or issue new
  // recovery codes, so whoever holds the link (an admin, say) still needs the member's authenticator.
  if (await twoStepSecret(svc, t.user_id)) {
    await audit(c, 'password_reset_by_link', t.user_id, 'two-step sign-in still required');
    return c.json({ recoveryCodes: null, twoStep: true });
  }
  const codes = await issueRecoveryCodes(svc, t.user_id);
  await startSession(c, t.user_id);
  c.set('user', { id: t.user_id, email: '', name: '', role: 'viewer' });
  await audit(c, 'password_reset_by_link');
  return c.json({ recoveryCodes: codes });
});

// ---- Own account ------------------------------------------------------------------


authRoutes.post('/me/password', async (c) => {
  const svc = c.get('svc');
  const user = requireUser(c);
  const body = await c.req.json();
  await checkOwnPassword(c, user.id, body.currentPassword);
  const proof = validateProof(body.newPassword, 'new password');
  await svc.db.batch([
    { sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [await hashProof(proof), user.id] },
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [user.id] },
  ]);
  await startSession(c, user.id);
  await audit(c, 'password_changed');
  return c.json({ ok: true });
});

authRoutes.post('/me/recovery-codes', async (c) => {
  const user = requireUser(c);
  const body = await c.req.json();
  await checkOwnPassword(c, user.id, body.password);
  // With two-step sign-in on, new recovery codes also need a code: otherwise a stolen session plus the
  // password could mint codes and use them to turn two-step sign-in off.
  const secret = await twoStepSecret(c.get('svc'), user.id);
  if (secret) {
    await limitSecondFactor(c, user.id);
    if (!(await checkSecondFactor(c.get('svc'), user.id, secret, body.code))) throw new HttpError(400, 'Enter the 6-digit code from your authenticator app, or a recovery code');
  }
  const codes = await issueRecoveryCodes(c.get('svc'), user.id);
  await audit(c, 'recovery_codes_regenerated');
  return c.json({ recoveryCodes: codes });
});

authRoutes.get('/me/recovery-codes', async (c) => {
  const user = requireUser(c);
  const row = await c.get('svc').db.get<{ n: number }>('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', [user.id]);
  return c.json({ remaining: Number(row!.n) });
});

authRoutes.post('/me/logout-everywhere', async (c) => {
  const user = requireUser(c);
  await c.get('svc').db.run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
  await endSession(c);
  await audit(c, 'logout_everywhere');
  return c.json({ ok: true });
});

// ---- Two-step sign-in -------------------------------------------------------------

authRoutes.get('/me/two-step', async (c) => {
  const user = requireUser(c);
  return c.json({ enabled: !!(await twoStepSecret(c.get('svc'), user.id)) });
});

/**
 * Turns on two-step sign-in. The browser makes the secret and shows it as a QR code; it's only
 * saved once a code from the authenticator app proves the app has it. Other devices are signed out.
 */
authRoutes.post('/me/two-step', async (c) => {
  const svc = c.get('svc');
  const user = requireUser(c);
  const body = await c.req.json();
  await checkOwnPassword(c, user.id, body.password);
  // Replacing an existing authenticator would skip proving the current one: turn it off first.
  if (await twoStepSecret(svc, user.id)) throw new HttpError(409, 'Two-step sign-in is already on. Turn it off first to move to a new phone.');
  const secret = String(body.secret ?? '').toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new HttpError(400, 'Invalid setup key. Please reload the page and try again.');
  const code = normalizeTotp(body.code);
  const current = totpStep();
  let step: number | null = null;
  for (const s of [current - 1, current, current + 1]) if (code && (await totpCode(secret, s)) === code) step = s;
  if (step == null) throw new HttpError(400, 'That code isn’t right. Check the time on your phone and try the newest code.');
  const saved = await svc.db.all('UPDATE users SET totp_secret_enc = ?, totp_last_step = ? WHERE id = ? AND totp_secret_enc IS NULL RETURNING id', [
    await svc.vault.encryptField(secret),
    step,
    user.id,
  ]);
  if (!saved.length) throw new HttpError(409, 'Two-step sign-in is already on. Turn it off first to move to a new phone.');
  await svc.db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [user.id, c.get('sessionHash') ?? '']);
  await audit(c, 'two_step_enabled');
  return c.json({ ok: true });
});

/** Turns it off again: needs the password and an authenticator code (or a recovery code, if the phone is gone). */
authRoutes.post('/me/two-step/off', async (c) => {
  const svc = c.get('svc');
  const user = requireUser(c);
  const body = await c.req.json();
  await checkOwnPassword(c, user.id, body.password);
  const secret = await twoStepSecret(svc, user.id);
  if (!secret) return c.json({ ok: true });
  await limitSecondFactor(c, user.id);
  if (!(await checkSecondFactor(svc, user.id, secret, body.code))) throw new HttpError(400, 'That code isn’t right');
  await svc.db.run('UPDATE users SET totp_secret_enc = NULL, totp_last_step = NULL WHERE id = ?', [user.id]);
  await audit(c, 'two_step_disabled');
  return c.json({ ok: true });
});
