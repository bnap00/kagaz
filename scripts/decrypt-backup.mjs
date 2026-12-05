#!/usr/bin/env node
// Decrypt a .kagaz backup into a plain .zip, with nothing but Node.js (no install needed).
// The zip contains manifest.json (all records, including the 2FA backup codes the backup holds) and files/<id> (each document file).
//
//   node scripts/decrypt-backup.mjs kagaz-backup-2026-12-05.kagaz out.zip
//   (you will be asked for the passphrase; or set KAGAZ_BACKUP_PASSPHRASE)
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const [input, output = 'kagaz-backup.zip'] = process.argv.slice(2);
if (!input) {
  console.error('Usage: node decrypt-backup.mjs <backup.kagaz> [out.zip]');
  process.exit(1);
}
let passphrase = process.env.KAGAZ_BACKUP_PASSPHRASE;
if (!passphrase) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  passphrase = await rl.question('Backup passphrase: ');
  rl.close();
}
const buf = readFileSync(input);
if (buf.subarray(0, 8).toString() !== 'KAGAZBK1') throw new Error('Not a Kagaz backup');
const salt = buf.subarray(8, 24);
const iv = buf.subarray(24, 36);
const tag = buf.subarray(buf.length - 16);
const key = pbkdf2Sync(passphrase.normalize('NFKC'), salt, 600_000, 32, 'sha256');
const d = createDecipheriv('aes-256-gcm', key, iv);
d.setAuthTag(tag);
try {
  writeFileSync(output, Buffer.concat([d.update(buf.subarray(36, buf.length - 16)), d.final()]));
} catch {
  console.error('Wrong passphrase or damaged file.');
  process.exit(1);
}
console.log(`Wrote ${output}`);
