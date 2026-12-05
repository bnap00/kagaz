import { api, apiBlob } from '../api';
import type { PrintItem, PrintFile } from '../../../shared/print';
import type { FileInfo, Layout } from '../types';

export interface PrintRequest { versionId: string; layout?: Layout; copies?: number }

interface VersionInfo { id: string; title: string; print_layout: Layout; hasPdfPassword: boolean; files: FileInfo[] }

const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;
const bytesOf = async (fileId: string) => new Uint8Array(await (await apiBlob(`/files/${fileId}`)).arrayBuffer());

/**
 * Builds the print job in the browser: fetches each document's files and lays them out with
 * pdf-lib (shared/print.ts). Locked PDFs whose password was remembered are opened with pdf.js and
 * rendered at print quality, so they print without anyone typing the password.
 */
async function buildPdf(items: PrintRequest[], onProgress?: (text: string) => void): Promise<Blob> {
  const [{ buildPrintPdf }, { unlockPdf }] = await Promise.all([import('../../../shared/print'), import('./prepare')]);
  const jobs: PrintItem[] = [];
  for (const [n, item] of items.entries()) {
    onProgress?.(`Preparing ${n + 1} of ${items.length}…`);
    const v = await api<VersionInfo>(`/versions/${item.versionId}`);
    const hasUnlockedCopy = v.files.some((f) => !f.locked);
    let password: string | null | undefined;
    const files: PrintFile[] = [];
    for (const f of v.files) {
      if (!f.locked) {
        files.push({ name: f.label ?? f.name ?? 'file', mime: f.mime, locked: false, bytes: await bytesOf(f.id) });
        continue;
      }
      if (hasUnlockedCopy) continue; // the unlocked copy already covers it
      if (password === undefined) password = v.hasPdfPassword ? (await api<{ password: string | null }>(`/versions/${v.id}/pdf-password`)).password : null;
      if (!password) {
        files.push({ name: f.name ?? 'PDF', mime: f.mime, locked: true, bytes: new Uint8Array() });
        continue;
      }
      const pdf = new File([await apiBlob(`/files/${f.id}`)], f.name ?? 'document.pdf', { type: 'application/pdf' });
      for (const page of await unlockPdf(pdf, password)) {
        files.push({ name: page.name, mime: 'image/jpeg', locked: false, bytes: new Uint8Array(await page.arrayBuffer()) });
      }
    }
    jobs.push({ title: v.title, layout: item.layout ?? v.print_layout, copies: item.copies ?? 1, files });
  }
  onProgress?.('Laying out pages…');
  const pdf = await buildPrintPdf(jobs);
  api('/print/log', { method: 'POST', body: { summary: jobs.map((j) => `${j.title} ×${j.copies}`).join(', ') } }).catch(() => {});
  return new Blob([pdf as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
}

/**
 * Hands the PDF to the device's own print system, which already knows every USB and network
 * printer (AirPrint, Mopria, Windows, CUPS).
 *  - Desktop: prints from a hidden frame (opens the system print dialog).
 *  - Phones/tablets: opens the PDF in the built-in viewer; Share > Print (iOS) or ⋮ > Print (Android).
 */
export async function printDocuments(items: PrintRequest[], onProgress?: (text: string) => void) {
  // Phones block pop-ups opened after an await, so open the tab first.
  const win = isTouchDevice() ? window.open('', '_blank') : null;
  try {
    const url = URL.createObjectURL(await buildPdf(items, onProgress));
    if (win) {
      win.location.href = url;
      return;
    }
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    frame.src = url;
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        window.open(url, '_blank');
      }
      setTimeout(() => (frame.remove(), URL.revokeObjectURL(url)), 60_000);
    };
    document.body.appendChild(frame);
  } catch (e) {
    win?.close();
    throw e;
  }
}

export async function downloadPrintPdf(items: PrintRequest[], onProgress?: (text: string) => void) {
  const url = URL.createObjectURL(await buildPdf(items, onProgress));
  const a = document.createElement('a');
  a.href = url;
  a.download = `kagaz-print-${new Date().toISOString().slice(0, 10)}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
