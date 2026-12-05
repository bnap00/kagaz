import { unzipSync, zipSync, strFromU8, strToU8, type Zippable } from 'fflate';
import { decryptWithPassphrase, encryptWithPassphrase } from './crypto.js';
import type { Services } from './context.js';
import { readFileBytes, type FileRow } from './files.js';

/**
 * Backup format (.kagaz):
 *   "KAGAZBK1" | salt (16) | iv (12) | AES-256-GCM( zip ) | tag (16)
 *   key = PBKDF2-SHA256(passphrase, salt, 600k iterations)
 *
 * The zip holds manifest.json (all records, with encrypted fields decrypted) and
 * files/<id> (plain file contents). It does not depend on the server MASTER_KEY,
 * so a backup can be restored on a new server, or opened offline with
 * scripts/decrypt-backup.mjs, using only the passphrase.
 */
const FORMAT = 'kagaz-backup';
const FORMAT_VERSION = 1;

export async function exportBackup(svc: Services, passphrase: string): Promise<Buffer> {
  const { db, vault } = svc;
  const zip: Zippable = {};
  const files = await db.all<FileRow>('SELECT * FROM files');
  for (const f of files) {
    zip[`files/${f.id}`] = [await readFileBytes(svc, f), { level: 0 }];
  }
  const manifest = {
    format: FORMAT,
    version: FORMAT_VERSION,
    createdAt: new Date().toISOString(),
    settings: await db.all("SELECT key, value FROM meta WHERE key != 'schema_version'"),
    users: await db.all('SELECT id, email, name, password_hash, role, disabled, created_at FROM users'),
    recovery_codes: await db.all('SELECT * FROM recovery_codes'),
    people: await db.all('SELECT * FROM people'),
    doc_types: await db.all('SELECT * FROM doc_types'),
    documents: (await db.all('SELECT * FROM documents')).map(({ number_enc, notes_enc, ...d }) => ({
      ...d,
      number: vault.decryptField(number_enc),
      notes: vault.decryptField(notes_enc),
    })),
    versions: (await db.all('SELECT * FROM versions')).map(({ notes_enc, pdf_password_enc, ...v }) => ({
      ...v,
      notes: vault.decryptField(notes_enc),
      pdf_password: vault.decryptField(pdf_password_enc),
    })),
    files: files.map(({ storage_key, wrapped_key, ...f }) => f),
  };
  zip['manifest.json'] = strToU8(JSON.stringify(manifest));
  return encryptWithPassphrase(zipSync(zip), passphrase);
}

export async function restoreBackup(svc: Services, blob: Uint8Array, passphrase: string) {
  const { db, vault, storage } = svc;
  const entries = unzipSync(await decryptWithPassphrase(blob, passphrase));
  if (!entries['manifest.json']) throw new Error('Backup is missing manifest.json');
  const m = JSON.parse(strFromU8(entries['manifest.json']));
  if (m.format !== FORMAT || m.version > FORMAT_VERSION) throw new Error('Unsupported backup format');

  const insert = (table: string, row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    return { sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, args: cols.map((k) => row[k] as any) };
  };

  // Files first: if anything fails we haven't created users yet, so the instance stays "empty" and restore can be retried.
  const fileStmts = [];
  for (const f of m.files) {
    const bytes = entries[`files/${f.id}`];
    if (!bytes) throw new Error(`Backup is missing the contents of file ${f.id}`);
    const storageKey = crypto.randomUUID().replace(/-/g, '');
    const { ciphertext, wrappedKey } = vault.encryptBlob(bytes);
    await storage.put(storageKey, ciphertext);
    fileStmts.push(insert('files', { ...f, storage_key: storageKey, wrapped_key: wrappedKey }));
  }

  await db.batch([
    ...m.settings.map((s: any) => ({ sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', args: [s.key, s.value] })),
    ...m.doc_types.map((t: any) => insert('doc_types', t)),
    ...m.people.map((p: any) => insert('people', p)),
    ...m.documents.map(({ number, notes, ...d }: any) =>
      insert('documents', { ...d, number_enc: vault.encryptField(number), notes_enc: vault.encryptField(notes) }),
    ),
    ...m.versions.map(({ notes, pdf_password, ...v }: any) =>
      insert('versions', { ...v, notes_enc: vault.encryptField(notes), pdf_password_enc: vault.encryptField(pdf_password) }),
    ),
    ...fileStmts,
    ...m.recovery_codes.map((r: any) => insert('recovery_codes', r)),
    ...m.users.map((u: any) => insert('users', u)),
  ]);

  return { users: m.users.length, documents: m.documents.length, files: m.files.length, createdAt: m.createdAt };
}
