import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AwsClient } from 'aws4fetch';
import type { StorageConfig } from './config.js';

/** Blob store for encrypted file contents. Keys are opaque random ids. */
export interface Storage {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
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
    this.client = new AwsClient({
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      region: cfg.region,
      service: 's3',
    });
  }
  private url(key: string) {
    return `${this.cfg.endpoint}/${this.cfg.bucket}/${this.cfg.prefix}${encodeURIComponent(key)}`;
  }
  async put(key: string, data: Uint8Array) {
    const res = await this.client.fetch(this.url(key), {
      method: 'PUT',
      body: new Uint8Array(data),
      headers: { 'content-type': 'application/octet-stream' },
    });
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

export function createStorage(cfg: StorageConfig): Storage {
  return cfg.driver === 's3' ? new S3Storage(cfg) : new FsStorage(cfg.dir);
}
