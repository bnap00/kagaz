/// <reference types="@cloudflare/workers-types" />
/**
 * Cloudflare Workers entry. D1 holds the records, R2 holds the encrypted files, and the
 * built web app is served as static assets (wrangler.jsonc). Heavy work (password stretching,
 * print PDFs, backups) happens in the browser so every request fits the free plan's CPU budget.
 */
import { createApi } from '../server/app.js';
import { cleanup } from '../server/auth.js';
import type { Services } from '../server/context.js';
import { parseMasterKey, Vault } from '../server/crypto.js';
import { Db, migrate, type Arg, type Row, type Stmt } from '../server/db.js';
import type { Storage } from '../server/storage.js';
import { instanceSwitches } from '../shared/switches.js';

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  MASTER_KEY: string;
  PUBLIC_URL?: string;
  MAX_UPLOAD_MB?: string;
  MCP_ENABLED?: string;
  BACKUP_PRIVATE_2FA?: string;
}

class D1Db extends Db {
  constructor(private readonly d1: D1Database) {
    super();
  }
  async all<T = Row>(sql: string, args: Arg[] = []): Promise<T[]> {
    return (await this.d1.prepare(sql).bind(...args).all<T>()).results;
  }
  async run(sql: string, args: Arg[] = []) {
    await this.d1.prepare(sql).bind(...args).run();
  }
  async batch(stmts: Stmt[]) {
    if (stmts.length) await this.d1.batch(stmts.map((s) => this.d1.prepare(s.sql).bind(...(s.args ?? []))));
  }
}

class R2Storage implements Storage {
  constructor(private readonly bucket: R2Bucket) {}
  async put(key: string, data: Uint8Array) {
    await this.bucket.put(key, data);
  }
  async get(key: string) {
    const obj = await this.bucket.get(key);
    if (!obj) throw new Error('File not found in storage');
    return new Uint8Array(await obj.arrayBuffer());
  }
  async delete(key: string) {
    await this.bucket.delete(key);
  }
}

let services: Promise<Services> | undefined;
function getServices(env: Env): Promise<Services> {
  return (services ??= (async () => {
    if (!env.MASTER_KEY) throw new Error('MASTER_KEY secret is not set. Run: npx wrangler secret put MASTER_KEY');
    const db = new D1Db(env.DB);
    await migrate(db);
    const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, '') || undefined;
    return {
      settings: { publicUrl, secureCookies: true, maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 10) * 1024 * 1024, ...instanceSwitches(env) },
      db,
      storage: new R2Storage(env.FILES),
      vault: new Vault(parseMasterKey(env.MASTER_KEY)),
    };
  })().catch((e) => {
    services = undefined;
    throw e;
  }));
}

const app = createApi((env) => getServices(env as Env));

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async scheduled(_event, env) {
    await cleanup(await getServices(env));
  },
} satisfies ExportedHandler<Env>;
