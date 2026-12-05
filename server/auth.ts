import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import { hashPassword, normalizeRecoveryCode, randomToken, recoveryCode, sha256 } from './crypto.js';
import { HttpError, newId, now, type AppEnv, type Role, type Services, type User } from './context.js';

export const SESSION_COOKIE = 'kagaz_session';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

export function clientIp(c: Context): string {
  const fwd = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (fwd) return fwd;
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function audit(c: Context<AppEnv>, action: string, target?: string | null, detail?: string | null) {
  const svc = c.get('svc');
  await svc.db.run('INSERT INTO audit (user_id, action, target, detail, ip, at) VALUES (?, ?, ?, ?, ?, ?)', [
    c.get('user')?.id ?? null,
    action,
    target ?? null,
    detail ?? null,
    clientIp(c),
    now(),
  ]);
}

export async function startSession(c: Context<AppEnv>, userId: string) {
  const svc = c.get('svc');
  const token = randomToken();
  await svc.db.run('INSERT INTO sessions (token_hash, user_id, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [
    sha256(token),
    userId,
    c.req.header('user-agent')?.slice(0, 200) ?? null,
    now(),
    now() + SESSION_TTL,
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: svc.cfg.secureCookies,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL / 1000,
  });
}

export async function endSession(c: Context<AppEnv>) {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.get('svc').db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/** Loads the signed-in user (if any) from the session cookie. Sessions slide: active use keeps them alive. */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('user', null);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const db = c.get('svc').db;
    const row = await db.get<User & { expires_at: number; token_hash: string }>(
      `SELECT u.id, u.email, u.name, u.role, s.expires_at, s.token_hash
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND u.disabled = 0`,
      [sha256(token)],
    );
    if (row && row.expires_at > now()) {
      c.set('user', { id: row.id, email: row.email, name: row.name, role: row.role });
      if (row.expires_at - now() < SESSION_TTL / 2) {
        await db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [now() + SESSION_TTL, row.token_hash]);
      }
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
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('x-kagaz') !== '1') {
    throw new HttpError(403, 'Missing X-Kagaz header');
  }
  await next();
};

export function requireUser(c: Context<AppEnv>, minRole: Role = 'viewer'): User {
  const user = c.get('user');
  if (!user) throw new HttpError(401, 'Please sign in');
  if (ROLE_RANK[user.role] < ROLE_RANK[minRole]) throw new HttpError(403, `This needs the ${minRole} role`);
  return user;
}

// ---- Brute force protection -------------------------------------------------------

const attempts = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, max = 10, windowMs = 15 * 60 * 1000) {
  const t = now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt < t) {
    attempts.set(key, { count: 1, resetAt: t + windowMs });
    return;
  }
  entry.count++;
  if (entry.count > max) {
    throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil((entry.resetAt - t) / 60000)} minutes.`);
  }
}
export const clearRateLimit = (key: string) => attempts.delete(key);

// ---- Validation helpers ----------------------------------------------------------

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 10) {
    throw new HttpError(400, 'Use a password of at least 10 characters. A short sentence works well.');
  }
  if (password.length > 256) throw new HttpError(400, 'Password is too long');
  return password;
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

export async function createUser(svc: Services, input: { email: string; name: string; password: string; role: Role }) {
  const exists = await svc.db.get('SELECT id FROM users WHERE email = ?', [input.email]);
  if (exists) throw new HttpError(409, 'An account with this email already exists');
  const id = newId();
  await svc.db.run('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    id,
    input.email,
    input.name,
    await hashPassword(input.password),
    input.role,
    now(),
  ]);
  return id;
}

/** Replaces a user's recovery codes with 10 fresh ones and returns them (shown once). */
export async function issueRecoveryCodes(svc: Services, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, recoveryCode);
  await svc.db.batch([
    { sql: 'DELETE FROM recovery_codes WHERE user_id = ?', args: [userId] },
    ...codes.map((code) => ({
      sql: 'INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (?, ?, ?)',
      args: [newId(), userId, sha256(normalizeRecoveryCode(code))],
    })),
  ]);
  return codes;
}

export async function createToken(
  svc: Services,
  kind: 'invite' | 'reset',
  opts: { userId?: string; role?: Role; createdBy?: string; ttlHours: number },
) {
  const token = randomToken(24);
  await svc.db.run(
    'INSERT INTO tokens (token_hash, kind, user_id, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [sha256(token), kind, opts.userId ?? null, opts.role ?? null, opts.createdBy ?? null, now(), now() + opts.ttlHours * 3600_000],
  );
  return token;
}

export function baseUrl(c: Context<AppEnv>) {
  return c.get('svc').cfg.publicUrl ?? new URL(c.req.url).origin;
}
