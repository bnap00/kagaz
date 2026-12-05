import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { parseMasterKey } from '../crypto.js';
import { instanceSwitches } from '../../shared/switches.js';

export type StorageConfig =
  | { driver: 'fs'; dir: string }
  | { driver: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; prefix: string };

export interface NodeConfig {
  port: number;
  dataDir: string;
  databaseUrl: string;
  databaseAuthToken?: string;
  storage: StorageConfig;
  masterKey: Uint8Array;
  publicUrl?: string;
  maxUploadBytes: number;
  secureCookies: boolean;
  mcpEnabled: boolean;
  backupPrivateTwofa: boolean;
  webDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): NodeConfig {
  const dataDir = path.resolve(env.DATA_DIR ?? './data');
  mkdirSync(dataDir, { recursive: true });

  const databaseUrl = env.DATABASE_URL || `file:${path.join(dataDir, 'kagaz.db')}`;
  const remoteDb = !databaseUrl.startsWith('file:');

  let storage: StorageConfig;
  if ((env.STORAGE_DRIVER ?? 'fs') === 's3') {
    const missing = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].filter((k) => !env[k]);
    if (missing.length) throw new Error(`STORAGE_DRIVER=s3 needs ${missing.join(', ')}`);
    storage = {
      driver: 's3',
      endpoint: env.S3_ENDPOINT!.replace(/\/+$/, ''),
      bucket: env.S3_BUCKET!,
      region: env.S3_REGION || 'auto',
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      prefix: env.S3_PREFIX ?? 'kagaz/',
    };
  } else {
    storage = { driver: 'fs', dir: path.join(dataDir, 'files') };
  }

  let masterKey: Uint8Array;
  if (env.MASTER_KEY) {
    masterKey = parseMasterKey(env.MASTER_KEY);
  } else if (remoteDb || storage.driver === 's3') {
    // On stateless hosts the data dir is wiped on redeploy; an auto-generated key would be lost with it.
    throw new Error('MASTER_KEY is required when using a remote database or S3 storage. Generate one with: openssl rand -base64 32');
  } else {
    const keyFile = path.join(dataDir, 'master.key');
    if (!existsSync(keyFile)) {
      writeFileSync(keyFile, randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
      console.warn(`[kagaz] Generated a new master key at ${keyFile}. Back it up: without it, stored files cannot be decrypted.`);
    }
    masterKey = parseMasterKey(readFileSync(keyFile, 'utf8'));
  }

  const publicUrl = env.PUBLIC_URL?.replace(/\/+$/, '') || undefined;
  return {
    port: Number(env.PORT ?? 8080),
    dataDir,
    databaseUrl,
    databaseAuthToken: env.DATABASE_AUTH_TOKEN || undefined,
    storage,
    masterKey,
    publicUrl,
    maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024,
    secureCookies: env.SECURE_COOKIES ? env.SECURE_COOKIES === 'true' : (publicUrl?.startsWith('https://') ?? false),
    ...instanceSwitches(env),
    webDir: path.resolve(env.WEB_DIR ?? './dist/web'),
  };
}
