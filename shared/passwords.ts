import { toBase64Url, utf8 } from './encoding.js';

/**
 * Passwords are stretched in the browser, not on the server.
 *
 * The browser derives a "login proof" with PBKDF2-SHA256 (600k iterations, salted with the
 * email), and only that proof is sent. The server stores a salted SHA-256 of the proof.
 * An attacker who steals the database still has to pay 600k PBKDF2 iterations per guess,
 * while the server spends microseconds per login. That keeps Kagaz inside the 10 ms CPU
 * budget of the Cloudflare Workers free plan, and is identical on the Docker version.
 */
export const LOGIN_KDF_ITERATIONS = 600_000;
export const PROOF_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const MIN_PASSWORD_LENGTH = 10;

export async function loginProof(email: string, password: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: utf8(`kagaz-login-v1:${email.trim().toLowerCase()}`), iterations: LOGIN_KDF_ITERATIONS },
    key,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters. A short sentence works well.`;
  if (password.length > 256) return 'That password is too long.';
  return null;
}
