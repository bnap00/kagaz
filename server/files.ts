import { HttpError, newId, now, type Services } from './context.js';
import type { Row } from './db.js';

export type FileRow = {
  id: string;
  version_id: string;
  position: number;
  label: string | null;
  name: string | null;
  mime: string;
  size: number;
  locked: number;
  storage_key: string;
  wrapped_key: string;
};

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
};

/** Identify by content, never by the client-supplied type. */
export function sniffMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (latin1(bytes.subarray(0, 1024)).includes('%PDF-')) return 'application/pdf';
  return null;
}

/**
 * True when a PDF is password protected (e.g. an e-Aadhaar download). The /Encrypt entry lives in
 * the trailer, at the end of the file (or near the start for linearized PDFs), so only those parts
 * are scanned. Cheap enough for the Workers free plan; the browser does the real unlocking.
 */
export function isLockedPdf(bytes: Uint8Array): boolean {
  const window = 64 * 1024;
  return /\/Encrypt\s*\d+\s+\d+\s+R|\/Encrypt\s*<</.test(latin1(bytes.subarray(0, window)) + latin1(bytes.subarray(Math.max(0, bytes.length - window))));
}

/** Encrypts and stores a blob; returns the keys needed to read it back. */
export async function putBlob(svc: Services, bytes: Uint8Array) {
  const storageKey = newId().replace(/-/g, '');
  const { ciphertext, wrappedKey } = await svc.vault.encryptBlob(bytes);
  await svc.storage.put(storageKey, ciphertext);
  return { storage_key: storageKey, wrapped_key: wrappedKey };
}

export async function storeFile(svc: Services, versionId: string, position: number, file: { bytes: Uint8Array; name?: string | null; label?: string | null }): Promise<string> {
  if (file.bytes.byteLength > svc.settings.maxUploadBytes) throw new HttpError(413, `Files can be at most ${Math.round(svc.settings.maxUploadBytes / 1048576)} MB`);
  const mime = sniffMime(file.bytes);
  if (!mime) throw new HttpError(400, 'Only JPEG, PNG and PDF files are supported');
  const locked = mime === 'application/pdf' && isLockedPdf(file.bytes) ? 1 : 0;
  const id = newId();
  const blob = await putBlob(svc, file.bytes);
  await svc.db.run(
    `INSERT INTO files (id, version_id, position, label, name, mime, size, locked, storage_key, wrapped_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, versionId, position, file.label ?? null, file.name?.slice(0, 200) ?? null, mime, file.bytes.byteLength, locked, blob.storage_key, blob.wrapped_key, now()],
  );
  return id;
}

export async function readFileBytes(svc: Services, file: Pick<FileRow, 'storage_key' | 'wrapped_key'>): Promise<Uint8Array> {
  return svc.vault.decryptBlob(await svc.storage.get(file.storage_key), file.wrapped_key);
}

export async function deleteFiles(svc: Services, files: Row[]) {
  for (const f of files) {
    await svc.storage.delete(f.storage_key).catch((e) => console.warn('[kagaz] could not delete blob', f.storage_key, e));
    await svc.db.run('DELETE FROM files WHERE id = ?', [f.id]);
  }
}

/**
 * Which version is "current": the newest by period / issue date when both have one
 * (so back-filling an old bill doesn't replace this month's), else the newest upload.
 */
export function compareVersionsDesc(a: Row, b: Row): number {
  const ka = a.period || a.issued_on;
  const kb = b.period || b.issued_on;
  if (ka && kb && ka !== kb) return ka < kb ? 1 : -1;
  return b.created_at - a.created_at;
}
