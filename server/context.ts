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
  /** MCP_ENABLED=false turns off AI-assistant access for the whole server. */
  mcpEnabled: boolean;
  /**
   * BACKUP_PRIVATE_2FA=allow lets an admin choose to put other members' private 2FA codes in a backup.
   * By default they are always left out.
   */
  backupPrivateTwofa: boolean;
}

export interface Services {
  settings: Settings;
  db: Db;
  storage: Storage;
  vault: Vault;
}

export type AppEnv = {
  Variables: {
    svc: Services;
    user: User | null;
    /** SHA-256 of the session cookie, when signed in with one. */
    sessionHash: string | null;
    /** Until when this session may see 2FA codes (after re-entering the password). */
    unlockedUntil: number;
  };
};

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 423 | 429,
    message: string,
  ) {
    super(message);
  }
}

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();
