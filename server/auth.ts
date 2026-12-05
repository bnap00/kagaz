import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { hashProof, isProof, normalizeRecoveryCode, randomToken, recoveryCode, sha256, verifyProof } from './crypto.js';
import { HttpError, newId, now, type AppEnv, type Role, type Services, type User } from './context.js';
import { normalizeTotp, totpCode, totpStep } from '../shared/totp.js';

export const SESSION_COOKIE = 'kagaz_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
export const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

export function clientIp(c: Context): string {
  return (
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    // @hono/node-server exposes the raw Node request as env.incoming
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ??
    'unknown'
  );
}

export async function audit(c: Context<AppEnv>, action: string, target?: string | null, detail?: string | null) {
  await c.get('svc').db.run('INSERT INTO audit (user_id, action, target, detail, ip, at) VALUES (?, ?, ?, ?, ?, ?)', [
    c.get('user')?.id ?? null,
    action,
    target ?? null,
    detail?.slice(0, 500) ?? null,
    clientIp(c),
    now(),
  ]);
}

export async function startSession(c: Context<AppEnv>, userId: string) {
  const svc = c.get('svc');
  const token = randomToken();
  await svc.db.run('INSERT INTO sessions (token_hash, user_id, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [
    await sha256(token),
    userId,
    c.req.header('user-agent')?.slice(0, 200) ?? null,
    now(),
    now() + SESSION_TTL,
  ]);
  setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: svc.settings.secureCookies, sameSite: 'Lax', path: '/', maxAge: SESSION_TTL / 1000 });
}

export async function endSession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.get('svc').db.run('DELETE FROM sessions WHERE token_hash = ?', [await sha256(token)]);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Loads the signed-in user (if any) from the session cookie. Sessions slide: active use keeps them alive. */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', null);
  c.set('sessionHash', null);
  c.set('unlockedUntil', 0);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const db = c.get('svc').db;
    const hash = await sha256(token);
    const row = await db.get<User & { expires_at: number; unlocked_until: number | null }>(
      `SELECT u.id, u.email, u.name, u.role, s.expires_at, s.unlocked_until
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND u.disabled = 0`,
      [hash],
    );
    if (row && row.expires_at > now()) {
      c.set('user', { id: row.id, email: row.email, name: row.name, role: row.role });
      c.set('sessionHash', hash);
      c.set('unlockedUntil', Number(row.unlocked_until ?? 0));
      if (row.expires_at - now() < SESSION_TTL / 2) await db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [now() + SESSION_TTL, hash]);
    }
  }
  await next();
};

/**
 * CSRF protection: every state-changing request must carry a custom header.
 * Browsers cannot add custom headers to cross-site form posts, and cross-origin
 * fetches with custom headers need a CORS preflight that we never approve.
 */
export const csrfGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  // The MCP endpoint authenticates with API keys only (never cookies), so cross-site requests can't ride on a session.
  if (c.req.path.startsWith('/api/mcp')) return next();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('x-kagaz') !== '1') throw new HttpError(403, 'Missing X-Kagaz header');
  await next();
};

export function requireUser(c: Context<AppEnv>, minRole: Role = 'viewer'): User {
  const user = c.get('user');
  if (!user) throw new HttpError(401, 'Please sign in');
  if (ROLE_RANK[user.role] < ROLE_RANK[minRole]) throw new HttpError(403, `This needs the ${minRole} role`);
  return user;
}

// ---- Brute force protection (stored in the database, so it works across Worker isolates) ----

export async function rateLimit(c: Context<AppEnv>, key: string, max = 10, windowMs = 15 * 60 * 1000) {
  const t = now();
  // One atomic upsert counts this attempt, so parallel requests can't all slip under the limit.
  const [row] = await c.get('svc').db.all<{ count: number; reset_at: number }>(
    `INSERT INTO attempts (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN attempts.reset_at < ? THEN 1 ELSE attempts.count + 1 END,
       reset_at = CASE WHEN attempts.reset_at < ? THEN excluded.reset_at ELSE attempts.reset_at END
     RETURNING count, reset_at`,
    [key, t + windowMs, t, t],
  );
  if (row.count > max) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil((row.reset_at - t) / 60000)} minutes.`);
}
export const clearRateLimit = (c: Context<AppEnv>, key: string) => c.get('svc').db.run('DELETE FROM attempts WHERE key = ?', [key]);

/** Re-checks the signed-in user's own password (for sensitive actions). Rate limited per user. */
export async function checkOwnPassword(c: Context<AppEnv>, userId: string, proof: unknown) {
  await rateLimit(c, `pw:${userId}`);
  const row = await c.get('svc').db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!isProof(proof) || !(await verifyProof(proof, row!.password_hash))) throw new HttpError(400, 'That password is wrong');
}

// ---- Two-step sign-in (authenticator app) -------------------------------------------

/** The member's authenticator secret, or null when two-step sign-in is off. */
export async function twoStepSecret(svc: Services, userId: string): Promise<string | null> {
  const row = await svc.db.get<{ totp_secret_enc: string | null }>('SELECT totp_secret_enc FROM users WHERE id = ?', [userId]);
  return row?.totp_secret_enc ? svc.vault.decryptField(row.totp_secret_enc) : null;
}

/**
 * Checks a 6-digit authenticator code, allowing one step of clock drift either way.
 * Each code works once: the accepted step is stored and earlier steps are refused afterwards.
 */
export async function checkTotp(svc: Services, userId: string, secret: string, code: unknown): Promise<boolean> {
  const c = normalizeTotp(code);
  if (!c) return false;
  const row = await svc.db.get<{ totp_last_step: number | null }>('SELECT totp_last_step FROM users WHERE id = ?', [userId]);
  const last = Number(row?.totp_last_step ?? -1);
  const current = totpStep();
  for (const step of [current - 1, current, current + 1]) {
    if (step <= last) continue;
    if ((await totpCode(secret, step)) === c) {
      // Claim the step atomically, so two requests racing with the same code can't both succeed.
      const claimed = await svc.db.all(
        'UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?) RETURNING id',
        [step, userId, step],
      );
      return claimed.length > 0;
    }
  }
  return false;
}

/** Uses up one of the member's recovery codes. */
export async function useRecoveryCode(svc: Services, userId: string, code: unknown): Promise<boolean> {
  const normalized = normalizeRecoveryCode(String(code ?? ''));
  if (normalized.length !== 12) return false;
  const row = await svc.db.get<{ id: string }>('SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL', [
    userId,
    await sha256(normalized),
  ]);
  if (!row) return false;
  return claimRecoveryCode(svc, row.id);
}

/** Marks a recovery code used. False if another request used it first. */
export async function claimRecoveryCode(svc: Services, id: string): Promise<boolean> {
  return (await svc.db.all('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id', [now(), id])).length > 0;
}

/**
 * Per-account limit on second-factor guesses, shared by sign-in, password recovery and the
 * account settings that take a code. IP-independent, so changing address doesn't buy more tries.
 */
export const limitSecondFactor = (c: Context<AppEnv>, userId: string) => rateLimit(c, `2fa:${userId}`, 10);

/** Second step of signing in: an authenticator code, or a recovery code when the phone is lost. */
export async function checkSecondFactor(svc: Services, userId: string, secret: string, code: unknown): Promise<'totp' | 'recovery' | null> {
  if (normalizeTotp(code)) return (await checkTotp(svc, userId, secret, code)) ? 'totp' : null;
  return (await useRecoveryCode(svc, userId, code)) ? 'recovery' : null;
}

// ---- Validation helpers ----------------------------------------------------------

/** Passwords arrive as browser-stretched login proofs (shared/passwords.ts), never in plain text. */
export function validateProof(value: unknown, field = 'password'): string {
  if (!isProof(value)) throw new HttpError(400, `Invalid ${field}. Please reload the page and try again.`);
  return value;
}

export function validateEmail(email: unknown): string {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) throw new HttpError(400, 'Enter a valid email');
  return email.trim().toLowerCase();
}

export function str(value: unknown, field: string, { required = false, max = 200 } = {}): string | null {
  if (value == null || value === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text`);
  const v = value.trim();
  if (required && !v) throw new HttpError(400, `${field} is required`);
  if (v.length > max) throw new HttpError(400, `${field} is too long`);
  return v || null;
}

// ---- Users & recovery codes -------------------------------------------------------

export async function createUser(svc: Services, input: { email: string; name: string; proof: string; role: Role }) {
  if (await svc.db.get('SELECT id FROM users WHERE email = ?', [input.email])) throw new HttpError(409, 'An account with this email already exists');
  const id = newId();
  await svc.db.run('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    id,
    input.email,
    input.name,
    await hashProof(input.proof),
    input.role,
    now(),
  ]);
  return id;
}

/** Replaces a user's recovery codes with 10 fresh ones and returns them (shown once). */
export async function issueRecoveryCodes(svc: Services, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, recoveryCode);
  const hashes = await Promise.all(codes.map((code) => sha256(normalizeRecoveryCode(code))));
  await svc.db.batch([
    { sql: 'DELETE FROM recovery_codes WHERE user_id = ?', args: [userId] },
    ...hashes.map((h) => ({ sql: 'INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)', args: [newId(), userId, h] })),
  ]);
  return codes;
}

export async function createToken(svc: Services, kind: 'invite' | 'reset', opts: { userId?: string; role?: Role; createdBy?: string; ttlHours: number }) {
  const token = randomToken(24);
  await svc.db.run(
    'INSERT INTO tokens (token_hash, kind, user_id, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [await sha256(token), kind, opts.userId ?? null, opts.role ?? null, opts.createdBy ?? null, now(), now() + opts.ttlHours * 3600_000],
  );
  return token;
}

export function baseUrl(c: Context<AppEnv>) {
  return c.get('svc').settings.publicUrl ?? new URL(c.req.url).origin;
}

/** Housekeeping, cheap enough to run on a timer (Node) or a daily cron (Workers). */
export async function cleanup(svc: Services) {
  const t = now();
  await svc.db.batch([
    { sql: 'DELETE FROM sessions WHERE expires_at < ?', args: [t] },
    { sql: 'DELETE FROM tokens WHERE expires_at < ?', args: [t - 7 * 86400_000] },
    { sql: 'DELETE FROM attempts WHERE reset_at < ?', args: [t] },
  ]);
}
