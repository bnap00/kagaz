import { apiBlob } from '../api';
import type { Layout } from '../types';

export interface PrintRequest { versionId: string; layout?: Layout; copies?: number; fileIds?: string[] }

const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;

/**
 * Builds one print-ready PDF on the server and hands it to the device's own print system,
 * which already knows every USB and network printer (AirPrint, Mopria, Windows, CUPS).
 *  - Desktop: prints straight from a hidden frame (opens the system print dialog).
 *  - Phones/tablets: opens the PDF in the built-in viewer; use Share > Print (iOS) or ⋮ > Print (Android).
 */
export async function printDocuments(items: PrintRequest[]) {
  // Phones block pop-ups opened after an await, so open the tab first.
  const win = isTouchDevice() ? window.open('', '_blank') : null;
  try {
    const blob = await apiBlob('/print', { method: 'POST', body: { items } });
    const url = URL.createObjectURL(blob);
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
      setTimeout(() => {
        frame.remove();
        URL.revokeObjectURL(url);
      }, 60_000);
    };
    document.body.appendChild(frame);
  } catch (e) {
    win?.close();
    throw e;
  }
}

export async function downloadPrintPdf(items: PrintRequest[]) {
  const blob = await apiBlob('/print', { method: 'POST', body: { items } });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kagaz-print-${new Date().toISOString().slice(0, 10)}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
