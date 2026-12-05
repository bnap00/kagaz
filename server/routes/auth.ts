import { Hono, type Context } from 'hono';
import {
  audit,
  checkOwnPassword,
  clearRateLimit,
  clientIp,
  createUser,
  endSession,
  issueRecoveryCodes,
  rateLimit,
  requireUser,
  startSession,
  str,
  validateEmail,
  validateProof,
} from '../auth.js';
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
  await clearRateLimit(c, key);
  await startSession(c, user.id);
  c.set('user', { id: user.id, email, name: '', role: 'viewer' });
  await audit(c, 'login');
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
  await svc.db.batch([
    { sql: 'UPDATE recovery_codes SET used_at = ? WHERE id = ?', args: [now(), row.rc_id] },
    { sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [await hashProof(proof), row.user_id] },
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
