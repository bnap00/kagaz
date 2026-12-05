import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { AwsClient } from 'aws4fetch';
import { Vault } from '../crypto.js';
import { Db, migrate, type Arg, type Row, type Stmt } from '../db.js';
import type { Services } from '../context.js';
import type { Storage } from '../storage.js';
import type { NodeConfig, StorageConfig } from './config.js';

/** libSQL: a local SQLite file, or a remote Turso database. */
class LibsqlDb extends Db {
  constructor(private readonly client: Client) {
    super();
  }
  async all<T = Row>(sql: string, args: Arg[] = []): Promise<T[]> {
    const rs = await this.client.execute({ sql, args });
    return rs.rows.map((r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]])) as T);
  }
  async run(sql: string, args: Arg[] = []) {
    await this.client.execute({ sql, args });
  }
  async batch(stmts: Stmt[]) {
    if (stmts.length) await this.client.batch(stmts.map((s) => ({ sql: s.sql, args: s.args ?? [] })), 'write');
  }
}

class FsStorage implements Storage {
  constructor(private readonly dir: string) {}
  private file(key: string) {
    if (!/^[\w-]+$/.test(key)) throw new Error('Invalid storage key');
    return path.join(this.dir, key.slice(0, 2), key);
  }
  async put(key: string, data: Uint8Array) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, data, { mode: 0o600 });
  }
  async get(key: string) {
    return new Uint8Array(await readFile(this.file(key)));
  }
  async delete(key: string) {
    await rm(this.file(key), { force: true });
  }
}

/** Any S3-compatible store: Cloudflare R2, Backblaze B2, MinIO, AWS S3, ... */
class S3Storage implements Storage {
  private readonly client: AwsClient;
  constructor(private readonly cfg: Extract<StorageConfig, { driver: 's3' }>) {
    this.client = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region, service: 's3' });
  }
  private url(key: string) {
    return `${this.cfg.endpoint}/${this.cfg.bucket}/${this.cfg.prefix}${encodeURIComponent(key)}`;
  }
  async put(key: string, data: Uint8Array) {
    const res = await this.client.fetch(this.url(key), { method: 'PUT', body: new Uint8Array(data), headers: { 'content-type': 'application/octet-stream' } });
    if (!res.ok) throw new Error(`S3 put failed: ${res.status} ${await res.text()}`);
  }
  async get(key: string) {
    const res = await this.client.fetch(this.url(key));
    if (!res.ok) throw new Error(`S3 get failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  async delete(key: string) {
    const res = await this.client.fetch(this.url(key), { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw new Error(`S3 delete failed: ${res.status}`);
  }
}

export async function createNodeServices(cfg: NodeConfig): Promise<Services> {
  const db = new LibsqlDb(createClient({ url: cfg.databaseUrl, authToken: cfg.databaseAuthToken }));
  await migrate(db);
  return {
    settings: { publicUrl: cfg.publicUrl, secureCookies: cfg.secureCookies, maxUploadBytes: cfg.maxUploadBytes, mcpEnabled: cfg.mcpEnabled, backupPrivateTwofa: cfg.backupPrivateTwofa },
    db,
    storage: cfg.storage.driver === 's3' ? new S3Storage(cfg.storage) : new FsStorage(cfg.storage.dir),
    vault: new Vault(cfg.masterKey),
  };
}
