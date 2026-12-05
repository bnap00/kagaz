import { BACKUP_FORMAT, BACKUP_VERSION, type BackupFileMeta, type BackupManifest } from '../shared/backupFormat.js';

export type RestoreManifest = Omit<BackupManifest, 'files'> & { files: (BackupFileMeta & { storage_key: string; wrapped_key: string })[] };
import type { Services } from './context.js';
import type { Arg, Row } from './db.js';

/**
 * Server side of backups. The browser fetches this manifest plus each file, zips and encrypts
 * them with the backup passphrase (shared/backupFormat.ts). The server never sees the passphrase,
 * and the CPU-heavy work stays off the server.
 */
export async function backupManifest(svc: Services, opts: { adminId: string; includePrivateTwofa: boolean }): Promise<BackupManifest> {
  const { db, vault } = svc;
  const documents = await Promise.all(
    (await db.all('SELECT * FROM documents')).map(async ({ number_enc, notes_enc, ...d }) => ({
      ...d,
      number: await vault.decryptField(number_enc),
      notes: await vault.decryptField(notes_enc),
    })),
  );
  const versions = await Promise.all(
    (await db.all('SELECT * FROM versions')).map(async ({ notes_enc, pdf_password_enc, ...v }) => ({
      ...v,
      notes: await vault.decryptField(notes_enc),
      pdf_password: await vault.decryptField(pdf_password_enc),
    })),
  );
  // Other members' private 2FA entries stay out unless explicitly included.
  const twofaRows = await db.all('SELECT * FROM twofa');
  const kept = twofaRows.filter((t) => opts.includePrivateTwofa || t.visibility !== 'private' || t.created_by === opts.adminId);
  const twofa = await Promise.all(
    kept.map(async ({ account_enc, codes_enc, setup_key_enc, notes_enc, ...t }) => ({
      ...t,
      account: await vault.decryptField(account_enc),
      codes: JSON.parse((await vault.decryptField(codes_enc)) ?? '[]'),
      setup_key: await vault.decryptField(setup_key_enc),
      notes: await vault.decryptField(notes_enc),
    })),
  );
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    settings: await db.all("SELECT key, value FROM meta WHERE key != 'schema_version'"),
    users: await Promise.all(
      (await db.all('SELECT id, email, name, password_hash, role, disabled, created_at, totp_secret_enc, totp_last_step FROM users')).map(async ({ totp_secret_enc, ...u }) => ({
        ...u,
        totp_secret: await vault.decryptField(totp_secret_enc),
      })),
    ),
    recovery_codes: await db.all('SELECT * FROM recovery_codes'),
    people: await db.all('SELECT * FROM people'),
    doc_types: await db.all('SELECT * FROM doc_types'),
    documents,
    versions,
    files: await db.all('SELECT id, version_id, position, label, name, mime, size, locked, created_at FROM files'),
    twofa,
    twofaLeftOut: twofaRows.length - kept.length,
  } as BackupManifest;
}

const COLUMNS: Record<string, string[]> = {
  doc_types: ['id', 'name', 'kind', 'print_layout', 'sort'],
  people: ['id', 'name', 'relation', 'sort', 'created_at'],
  documents: ['id', 'person_id', 'type_id', 'title', 'number_enc', 'notes_enc', 'archived', 'created_by', 'created_at', 'updated_at'],
  versions: ['id', 'document_id', 'issued_on', 'expires_on', 'period', 'notes_enc', 'pdf_password_enc', 'created_by', 'created_at'],
  files: ['id', 'version_id', 'position', 'label', 'name', 'mime', 'size', 'locked', 'storage_key', 'wrapped_key', 'created_at'],
  recovery_codes: ['id', 'user_id', 'code_hash', 'used_at'],
  users: ['id', 'email', 'name', 'password_hash', 'role', 'disabled', 'created_at', 'totp_secret_enc', 'totp_last_step'],
  twofa: ['id', 'person_id', 'service', 'account_enc', 'codes_enc', 'setup_key_enc', 'notes_enc', 'visibility', 'created_by', 'created_at', 'updated_at', 'printed_at'],
};

const insert = (table: string, row: Row) => {
  const cols = COLUMNS[table];
  return {
    sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    args: cols.map((k) => (row[k] === undefined ? null : (row[k] as Arg))),
  };
};

/**
 * Final step of a restore: the browser has already uploaded each file (and got back its
 * storage_key / wrapped_key); now every record is inserted in one atomic batch.
 */
export async function restoreManifest(svc: Services, m: RestoreManifest) {
  const { db, vault } = svc;
  if (m.format !== BACKUP_FORMAT || m.version > BACKUP_VERSION) throw new Error('Unsupported backup format');
  const missing = m.files.filter((f) => !f.storage_key || !f.wrapped_key);
  if (missing.length) throw new Error(`${missing.length} file(s) were not uploaded`);
  const documents = await Promise.all(
    m.documents.map(async (d: Row) => insert('documents', { ...d, number_enc: await vault.encryptField(d.number), notes_enc: await vault.encryptField(d.notes) })),
  );
  const versions = await Promise.all(
    m.versions.map(async (v: Row) => insert('versions', { ...v, notes_enc: await vault.encryptField(v.notes), pdf_password_enc: await vault.encryptField(v.pdf_password) })),
  );
  const twofa = await Promise.all(
    (m.twofa ?? []).map(async (t: Row) =>
      insert('twofa', {
        ...t,
        account_enc: await vault.encryptField(t.account as string | null),
        codes_enc: await vault.encryptField(JSON.stringify(t.codes ?? [])),
        setup_key_enc: await vault.encryptField(t.setup_key as string | null),
        notes_enc: await vault.encryptField(t.notes as string | null),
      }),
    ),
  );
  await db.batch([
    ...m.settings.filter((s) => s.key !== 'schema_version').map((s) => ({ sql: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', args: [s.key, s.value] })),
    ...m.doc_types.map((t) => insert('doc_types', t)),
    ...m.people.map((p) => insert('people', p)),
    ...documents,
    ...versions,
    ...m.files.map((f) => insert('files', f)),
    ...m.recovery_codes.map((r) => insert('recovery_codes', r)),
    ...(await Promise.all(m.users.map(async (u: Row) => insert('users', { ...u, totp_secret_enc: await vault.encryptField(u.totp_secret as string | null) })))),
    ...twofa,
  ]);
  return { users: m.users.length, documents: m.documents.length, files: m.files.length, twofa: twofa.length, createdAt: m.createdAt };
}
