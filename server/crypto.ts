import { createCipheriv, createDecipheriv, createHash, pbkdf2, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const pbkdf2Async = promisify(pbkdf2);

// ---- Passwords ---------------------------------------------------------------

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(expected, actual);
}

// A real hash so that logins for unknown emails take as long as for known ones.
let dummyHash: Promise<string> | undefined;
export function getDummyHash() {
  return (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));
}

// ---- Tokens ------------------------------------------------------------------

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Human friendly one-time recovery code, e.g. "k7mq-2xzp-9tfa". */
export function recoveryCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 || i === 7) out += '-';
  }
  return out;
}
export const normalizeRecoveryCode = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');

// ---- Envelope encryption -------------------------------------------------------
// Every file gets its own random 256-bit data key. The file is encrypted with
// AES-256-GCM under that key, and the data key is "wrapped" (encrypted) with the
// instance MASTER_KEY. Storage buckets / disks only ever see ciphertext.

const KEY_VERSION = 'k1';

function gcmEncrypt(key: Buffer, plain: Uint8Array): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, ct, cipher.getAuthTag()]);
}

function gcmDecrypt(key: Buffer, blob: Uint8Array): Buffer {
  const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(12, buf.length - 16)), decipher.final()]);
}

export class Vault {
  constructor(private readonly masterKey: Buffer) {}

  encryptBlob(plain: Uint8Array): { ciphertext: Buffer; wrappedKey: string } {
    const dataKey = randomBytes(32);
    const ciphertext = gcmEncrypt(dataKey, plain);
    const wrappedKey = `${KEY_VERSION}:${gcmEncrypt(this.masterKey, dataKey).toString('base64')}`;
    return { ciphertext, wrappedKey };
  }

  decryptBlob(ciphertext: Uint8Array, wrappedKey: string): Buffer {
    const [version, b64] = wrappedKey.split(':');
    if (version !== KEY_VERSION) throw new Error(`Unknown key version ${version}`);
    const dataKey = gcmDecrypt(this.masterKey, Buffer.from(b64, 'base64'));
    return gcmDecrypt(dataKey, ciphertext);
  }

  /** Encrypt a short text field (document numbers, notes, PDF passwords) for storage in the DB. */
  encryptField(value: string | null | undefined): string | null {
    if (value == null || value === '') return null;
    return `e1:${gcmEncrypt(this.masterKey, Buffer.from(value, 'utf8')).toString('base64')}`;
  }

  decryptField(value: string | null | undefined): string | null {
    if (!value) return null;
    if (!value.startsWith('e1:')) return value;
    return gcmDecrypt(this.masterKey, Buffer.from(value.slice(3), 'base64')).toString('utf8');
  }
}

// ---- Passphrase encryption (backups) -------------------------------------------

export const BACKUP_MAGIC = Buffer.from('KAGAZBK1');
export const BACKUP_PBKDF2_ITERATIONS = 600_000;

export async function encryptWithPassphrase(plain: Uint8Array, passphrase: string): Promise<Buffer> {
  const salt = randomBytes(16);
  const key = await pbkdf2Async(passphrase.normalize('NFKC'), salt, BACKUP_PBKDF2_ITERATIONS, 32, 'sha256');
  return Buffer.concat([BACKUP_MAGIC, salt, gcmEncrypt(key, plain)]);
}

export async function decryptWithPassphrase(blob: Uint8Array, passphrase: string): Promise<Buffer> {
  const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  if (!buf.subarray(0, 8).equals(BACKUP_MAGIC)) throw new Error('Not a Kagaz backup file');
  const salt = buf.subarray(8, 24);
  const key = await pbkdf2Async(passphrase.normalize('NFKC'), salt, BACKUP_PBKDF2_ITERATIONS, 32, 'sha256');
  try {
    return gcmDecrypt(key, buf.subarray(24));
  } catch {
    throw new Error('Wrong passphrase or corrupted backup');
  }
}
