import type { Vault } from './crypto.js';
import type { Db } from './db.js';
import type { Storage } from './storage.js';

export type Role = 'admin' | 'editor' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface Settings {
  /** Public base URL for invite / reset links. Falls back to the request origin. */
  publicUrl?: string;
  secureCookies: boolean;
  maxUploadBytes: number;
}

export interface Services {
  settings: Settings;
  db: Db;
  storage: Storage;
  vault: Vault;
}

export type AppEnv = { Variables: { svc: Services; user: User | null } };

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429,
    message: string,
  ) {
    super(message);
  }
}

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();
