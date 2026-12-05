import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { concat, own, randomBytes, utf8 } from './encoding.js';

/**
 * .kagaz backup file:
 *   "KAGAZBK1" | salt (16) | iv (12) | AES-256-GCM( zip ) incl. tag (16)
 *   key = PBKDF2-SHA256(passphrase, salt, 600k)
 * The zip holds manifest.json and files/<id>. Built and opened in the browser, so the
 * server never needs the CPU time (or the passphrase). scripts/decrypt-backup.mjs opens it offline.
 */
export const BACKUP_FORMAT = 'kagaz-backup';
/** 3: users carry their two-step sign-in secret (totp_secret) and last used step. */
export const BACKUP_VERSION = 3;
const MAGIC = utf8('KAGAZBK1');
const ITERATIONS = 600_000;

export interface BackupFileMeta {
  id: string;
  version_id: string;
  position: number;
  label: string | null;
  name: string | null;
  mime: string;
  size: number;
  locked: number;
  created_at: number;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  settings: { key: string; value: string }[];
  users: Record<string, unknown>[];
  recovery_codes: Record<string, unknown>[];
  people: Record<string, unknown>[];
  doc_types: Record<string, unknown>[];
  documents: Record<string, unknown>[];
  versions: Record<string, unknown>[];
  files: BackupFileMeta[];
  /** 2FA backup codes, decrypted (version 2 and later). */
  twofa?: Record<string, unknown>[];
  /** How many other members' private 2FA entries were left out of this backup. */
  twofaLeftOut?: number;
}

async function passKey(passphrase: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', utf8(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: own(salt), iterations: ITERATIONS }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function packBackup(manifest: BackupManifest, files: Map<string, Uint8Array>, passphrase: string): Promise<Uint8Array> {
  const zip: Zippable = { 'manifest.json': strToU8(JSON.stringify(manifest)) };
  for (const [id, bytes] of files) zip[`files/${id}`] = [bytes, { level: 0 }];
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await passKey(passphrase, salt), own(zipSync(zip)));
  return concat(MAGIC, salt, iv, new Uint8Array(ct));
}

export async function unpackBackup(blob: Uint8Array, passphrase: string): Promise<{ manifest: BackupManifest; files: Map<string, Uint8Array> }> {
  if (blob.length < 60 || !MAGIC.every((b, i) => blob[i] === b)) throw new Error('This is not a Kagaz backup file.');
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: own(blob.subarray(24, 36)) }, await passKey(passphrase, blob.subarray(8, 24)), own(blob.subarray(36)));
  } catch {
    throw new Error('Wrong passphrase, or the backup file is damaged.');
  }
  const entries = unzipSync(new Uint8Array(plain));
  if (!entries['manifest.json']) throw new Error('The backup is missing its manifest.');
  const manifest = JSON.parse(strFromU8(entries['manifest.json'])) as BackupManifest;
  if (manifest.format !== BACKUP_FORMAT || manifest.version > BACKUP_VERSION) throw new Error('This backup was made by a newer Kagaz.');
  const files = new Map<string, Uint8Array>();
  for (const f of manifest.files) {
    const bytes = entries[`files/${f.id}`];
    if (!bytes) throw new Error(`The backup is missing a file (${f.name ?? f.id}).`);
    files.set(f.id, bytes);
  }
  return { manifest, files };
}
