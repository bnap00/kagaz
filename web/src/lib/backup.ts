import { api, apiBlob } from '../api';
import type { BackupManifest } from '../../../shared/backupFormat';

/**
 * Builds the encrypted .kagaz backup in the browser: the passphrase never leaves this device.
 * `password` is the admin's login proof. Other members' private 2FA codes are only included when
 * `includePrivateTwofa` is set and the server allows it (BACKUP_PRIVATE_2FA=allow).
 */
export async function downloadBackup(password: string, passphrase: string, includePrivateTwofa: boolean, onProgress: (text: string) => void) {
  const { packBackup } = await import('../../../shared/backupFormat');
  onProgress('Collecting records…');
  const manifest = await api<BackupManifest>('/backup/manifest', { method: 'POST', body: { password, includePrivateTwofa } });
  const files = new Map<string, Uint8Array>();
  for (const [i, f] of manifest.files.entries()) {
    onProgress(`Collecting files ${i + 1} of ${manifest.files.length}…`);
    files.set(f.id, new Uint8Array(await (await apiBlob(`/files/${f.id}`)).arrayBuffer()));
  }
  onProgress('Encrypting…');
  const blob = new Blob([(await packBackup(manifest, files, passphrase)) as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kagaz-backup-${new Date().toISOString().slice(0, 10)}.kagaz`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens a backup in the browser, uploads each file, then all records in one step. */
export async function restoreBackup(file: File, passphrase: string, onProgress: (text: string) => void) {
  const { unpackBackup } = await import('../../../shared/backupFormat');
  onProgress('Decrypting…');
  const { manifest, files } = await unpackBackup(new Uint8Array(await file.arrayBuffer()), passphrase);
  const uploaded = [];
  for (const [i, f] of manifest.files.entries()) {
    onProgress(`Uploading files ${i + 1} of ${manifest.files.length}…`);
    const fd = new FormData();
    fd.append('file', new Blob([files.get(f.id)! as Uint8Array<ArrayBuffer>]), f.id);
    uploaded.push({ ...f, ...(await api<{ storage_key: string; wrapped_key: string }>('/setup/restore/file', { method: 'POST', body: fd })) });
  }
  onProgress('Restoring records…');
  return api<{ users: number; documents: number; files: number }>('/setup/restore/finish', { method: 'POST', body: { ...manifest, files: uploaded } });
}
