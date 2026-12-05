import { concat, fromBase64, own, randomBytes, toBase64, toBase64Url, toHex, utf8, fromUtf8 } from '../shared/encoding.js';
import { PROOF_PATTERN } from '../shared/passwords.js';

// Everything here uses WebCrypto, so it runs unchanged on Node and Cloudflare Workers,
// and every operation costs well under a millisecond of CPU for normal documents.

export async function sha256(s: string | Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', own(typeof s === 'string' ? utf8(s) : s))));
}

export const randomToken = (bytes = 32) => toBase64Url(randomBytes(bytes));

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---- Login proofs (see shared/passwords.ts) ------------------------------------------

export const isProof = (v: unknown): v is string => typeof v === 'string' && PROOF_PATTERN.test(v);

export async function hashProof(proof: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', own(concat(salt, utf8(proof)))));
  return `s1$${toBase64(salt)}$${toBase64(hash)}`;
}

export async function verifyProof(proof: string, stored: string): Promise<boolean> {
  const [algo, saltB64, hashB64] = stored.split('$');
  if (algo !== 's1' || !saltB64 || !hashB64) return false;
  const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', own(concat(fromBase64(saltB64), utf8(proof)))));
  return equal(actual, fromBase64(hashB64));
}

// ---- Recovery codes -------------------------------------------------------------------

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

// ---- Envelope encryption ----------------------------------------------------------------
// Every file gets its own random 256-bit data key. The file is encrypted with AES-256-GCM
// under that key, and the data key is wrapped (encrypted) with the instance MASTER_KEY.
// Storage only ever sees ciphertext. Layout of every sealed value: iv (12) | ciphertext | tag (16).

const KEY_VERSION = 'k1';
const aes = (raw: Uint8Array) => crypto.subtle.importKey('raw', own(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(key: CryptoKey, plain: Uint8Array): Promise<Uint8Array> {
  const iv = randomBytes(12);
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, own(plain))));
}
async function open(key: CryptoKey, sealed: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: own(sealed.subarray(0, 12)) }, key, own(sealed.subarray(12))));
}

export function parseMasterKey(raw: string): Uint8Array {
  const t = raw.trim();
  const bytes = /^[0-9a-f]{64}$/i.test(t) ? Uint8Array.from(t.match(/../g)!, (h) => parseInt(h, 16)) : (() => {
    try {
      return fromBase64(t);
    } catch {
      return new Uint8Array();
    }
  })();
  if (bytes.length !== 32) throw new Error('MASTER_KEY must be 32 bytes, base64 or hex encoded. Generate one with: openssl rand -base64 32');
  return bytes;
}

export class Vault {
  private readonly master: Promise<CryptoKey>;
  constructor(masterKey: Uint8Array) {
    this.master = aes(masterKey);
  }

  async encryptBlob(plain: Uint8Array): Promise<{ ciphertext: Uint8Array; wrappedKey: string }> {
    const raw = randomBytes(32);
    const ciphertext = await seal(await aes(raw), plain);
    return { ciphertext, wrappedKey: `${KEY_VERSION}:${toBase64(await seal(await this.master, raw))}` };
  }

  async decryptBlob(ciphertext: Uint8Array, wrappedKey: string): Promise<Uint8Array> {
    const [version, b64] = wrappedKey.split(':');
    if (version !== KEY_VERSION) throw new Error(`Unknown key version ${version}`);
    const raw = await open(await this.master, fromBase64(b64));
    return open(await aes(raw), ciphertext);
  }

  /** Short text fields (document numbers, notes, PDF passwords). */
  async encryptField(value: string | null | undefined): Promise<string | null> {
    if (value == null || value === '') return null;
    return `e1:${toBase64(await seal(await this.master, utf8(value)))}`;
  }

  async decryptField(value: string | null | undefined): Promise<string | null> {
    if (!value) return null;
    if (!value.startsWith('e1:')) return value;
    return fromUtf8(await open(await this.master, fromBase64(value.slice(3))));
  }
}
