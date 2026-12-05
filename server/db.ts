export type Row = Record<string, any>;
export type Arg = string | number | null;
export type Stmt = { sql: string; args?: Arg[] };

/** The SQL surface Kagaz needs. Implemented by libSQL (Node: SQLite file or Turso) and D1 (Workers). */
export abstract class Db {
  abstract all<T = Row>(sql: string, args?: Arg[]): Promise<T[]>;
  abstract run(sql: string, args?: Arg[]): Promise<void>;
  /** Runs statements atomically, in order. */
  abstract batch(stmts: Stmt[]): Promise<void>;

  async get<T = Row>(sql: string, args: Arg[] = []): Promise<T | undefined> {
    return (await this.all<T>(sql, args))[0];
  }
  async getSetting(key: string): Promise<string | undefined> {
    return (await this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]))?.value;
  }
  async setSetting(key: string, value: string) {
    await this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
  }
}

/** Append-only. Each entry is a list of statements separated by ";". */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    user_agent TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE recovery_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX recovery_codes_user ON recovery_codes(user_id);
  CREATE TABLE tokens (
    token_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('invite', 'reset')),
    user_id TEXT,
    role TEXT,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE TABLE people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    relation TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE doc_types (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('identity', 'recurring', 'other')),
    print_layout TEXT NOT NULL CHECK (print_layout IN ('card', 'page')),
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    person_id TEXT,
    type_id TEXT NOT NULL,
    title TEXT NOT NULL,
    number_enc TEXT,
    notes_enc TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX documents_person ON documents(person_id);
  CREATE TABLE versions (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL,
    issued_on TEXT,
    expires_on TEXT,
    period TEXT,
    notes_enc TEXT,
    pdf_password_enc TEXT,
    created_by TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX versions_document ON versions(document_id);
  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    label TEXT,
    name TEXT,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0,
    storage_key TEXT NOT NULL,
    wrapped_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX files_version ON files(version_id);
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT,
    ip TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX audit_at ON audit(at);
  CREATE TABLE attempts (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )
  `,
  // 2: API keys for AI assistants (MCP). Only a SHA-256 of each key is stored.
  `
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    access TEXT NOT NULL CHECK (access IN ('read', 'write')),
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE INDEX api_keys_user ON api_keys(user_id)
  `,
  // 3: 2FA backup codes, and a short "unlocked" window per session for viewing them.
  `
  ALTER TABLE sessions ADD COLUMN unlocked_until INTEGER;
  CREATE TABLE twofa (
    id TEXT PRIMARY KEY,
    person_id TEXT,
    service TEXT NOT NULL,
    account_enc TEXT,
    codes_enc TEXT NOT NULL,
    setup_key_enc TEXT,
    notes_enc TEXT,
    visibility TEXT NOT NULL CHECK (visibility IN ('private', 'admins')),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    printed_at INTEGER
  );
  CREATE INDEX twofa_owner ON twofa(created_by)
  `,
  // 4: Two-step sign-in with an authenticator app. The last accepted time step stops a code being replayed.
  `
  ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER
  `,
];

const statements = (block: string) => block.split(';').map((s) => s.trim()).filter(Boolean);

export async function migrate(db: Db) {
  await db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const current = Number((await db.getSetting('schema_version')) ?? 0);
  for (let v = current; v < MIGRATIONS.length; v++) {
    await db.batch([
      ...statements(MIGRATIONS[v]).map((sql) => ({ sql })),
      { sql: "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", args: [String(v + 1)] },
    ]);
  }
}

type TypePreset = { name: string; kind: 'identity' | 'recurring' | 'other'; print_layout: 'card' | 'page' };
export type VaultKind = 'household' | 'business' | 'personal';
export const VAULT_KINDS: VaultKind[] = ['household', 'business', 'personal'];

const HOUSEHOLD_TYPES: TypePreset[] = [
  { name: 'Aadhaar', kind: 'identity', print_layout: 'card' },
  { name: 'PAN card', kind: 'identity', print_layout: 'card' },
  { name: 'Passport', kind: 'identity', print_layout: 'page' },
  { name: 'Voter ID', kind: 'identity', print_layout: 'card' },
  { name: 'Driving licence', kind: 'identity', print_layout: 'card' },
  { name: 'Vehicle RC', kind: 'identity', print_layout: 'card' },
  { name: 'Ration card', kind: 'identity', print_layout: 'page' },
  { name: 'Birth certificate', kind: 'identity', print_layout: 'page' },
  { name: 'Electricity bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Water bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Gas bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Phone / internet bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Property tax', kind: 'recurring', print_layout: 'page' },
  { name: 'Bank statement', kind: 'recurring', print_layout: 'page' },
  { name: 'Insurance policy', kind: 'other', print_layout: 'page' },
  { name: 'Other', kind: 'other', print_layout: 'page' },
];

const BUSINESS_TYPES: TypePreset[] = [
  { name: 'GST registration', kind: 'other', print_layout: 'page' },
  { name: 'Udyam registration', kind: 'other', print_layout: 'page' },
  { name: 'Shop and establishment licence', kind: 'identity', print_layout: 'page' },
  { name: 'Trade licence', kind: 'identity', print_layout: 'page' },
  { name: 'FSSAI licence', kind: 'identity', print_layout: 'page' },
  { name: 'Incorporation or partnership deed', kind: 'other', print_layout: 'page' },
  { name: 'Rent or lease agreement', kind: 'identity', print_layout: 'page' },
  { name: 'Cancelled cheque', kind: 'other', print_layout: 'page' },
  { name: 'PAN card', kind: 'identity', print_layout: 'card' },
  { name: 'Aadhaar', kind: 'identity', print_layout: 'card' },
  { name: 'Vehicle RC', kind: 'identity', print_layout: 'card' },
  { name: 'GST return', kind: 'recurring', print_layout: 'page' },
  { name: 'Income tax return', kind: 'recurring', print_layout: 'page' },
  { name: 'Bank statement', kind: 'recurring', print_layout: 'page' },
  { name: 'Electricity bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Phone / internet bill', kind: 'recurring', print_layout: 'page' },
  { name: 'Insurance policy', kind: 'other', print_layout: 'page' },
  { name: 'Other', kind: 'other', print_layout: 'page' },
];

/** What the setup wizard seeds for each kind of vault. Everything can be renamed later in Settings. */
export const VAULT_PRESETS: Record<VaultKind, { types: TypePreset[]; sharedLabel: string; selfRelation: string }> = {
  household: { types: HOUSEHOLD_TYPES, sharedLabel: 'Household', selfRelation: 'Self' },
  business: { types: BUSINESS_TYPES, sharedLabel: 'Business', selfRelation: 'Owner' },
  personal: { types: HOUSEHOLD_TYPES, sharedLabel: 'General', selfRelation: 'Self' },
};

/** Vault-wide settings stored in the meta table. Vaults made before 0.3 stored the name as `family_name`. */
export async function vaultSettings(db: Db) {
  const [name, oldName, kind, shared] = await Promise.all([db.getSetting('vault_name'), db.getSetting('family_name'), db.getSetting('vault_kind'), db.getSetting('shared_label')]);
  const vaultKind = (VAULT_KINDS as string[]).includes(kind ?? '') ? (kind as VaultKind) : 'household';
  return { vaultName: name ?? oldName ?? 'Kagaz', vaultKind, sharedLabel: shared ?? VAULT_PRESETS[vaultKind].sharedLabel };
}
