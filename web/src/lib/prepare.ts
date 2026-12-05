/**
 * Everything that happens to a file in the browser before it is uploaded:
 *  - photos are re-encoded to JPEG (fixes phone rotation, HEIC/WebP → JPEG, shrinks 12 MP photos)
 *  - PDFs are checked for a password; locked ones (e-Aadhaar, bank statements) can be unlocked
 *    right here: the password never leaves the device. Pages are rendered at print resolution.
 */
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export interface Prepared {
  key: string;
  file: File;
  label: string;
  /** remembered-pdf: still locked, but its password will be saved so printing can open it. */
  kind: 'image' | 'pdf' | 'locked-pdf' | 'remembered-pdf';
  previewUrl?: string;
}

const MAX_SIDE = 3200;
let counter = 0;
const nextKey = () => `f${Date.now()}-${counter++}`;

async function pdfjs() {
  const lib = await import('pdfjs-dist');
  lib.GlobalWorkerOptions.workerSrc = workerUrl;
  return lib;
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', quality));
}

const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || 'file';

export async function normalizeImage(file: File): Promise<File> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`"${file.name}" can't be read by this browser. Try a JPEG or PNG (on iPhone: Settings → Camera → Formats → Most Compatible).`);
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await canvasToJpeg(canvas);
  return new File([blob], `${baseName(file.name)}.jpg`, { type: 'image/jpeg' });
}

/** Returns true when the PDF needs a password to open. */
export async function isPasswordProtected(file: File): Promise<boolean> {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    await task.promise;
    return false;
  } catch (e) {
    if ((e as Error).name === 'PasswordException') return true;
    throw new Error(`"${file.name}" doesn't look like a valid PDF.`);
  } finally {
    await task.destroy();
  }
}

export class WrongPasswordError extends Error {}

/** Opens a locked PDF with its password and renders each page to a print-quality JPEG (≈200 dpi). */
export async function unlockPdf(file: File, password: string, onProgress?: (page: number, total: number) => void, maxPages?: number): Promise<File[]> {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy();
    if ((e as Error).name === 'PasswordException') throw new WrongPasswordError('That password didn’t work. Check capital letters and try again.');
    throw e;
  }
  const out: File[] = [];
  try {
    const last = Math.min(doc.numPages, maxPages ?? doc.numPages);
    for (let n = 1; n <= last; n++) {
      onProgress?.(n, doc.numPages);
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 200 / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({ canvas, viewport }).promise;
      out.push(new File([await canvasToJpeg(canvas, 0.88)], `${baseName(file.name)}-page-${n}.jpg`, { type: 'image/jpeg' }));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return out;
}

export async function prepare(file: File, label = ''): Promise<Prepared> {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    const locked = await isPasswordProtected(file);
    return { key: nextKey(), file, label, kind: locked ? 'locked-pdf' : 'pdf' };
  }
  const img = await normalizeImage(file);
  return { key: nextKey(), file: img, label, kind: 'image', previewUrl: URL.createObjectURL(img) };
}

export const preparedFromImage = (file: File, label: string): Prepared => ({
  key: nextKey(),
  file,
  label,
  kind: 'image',
  previewUrl: URL.createObjectURL(file),
});

/** Common PDF password formats in India, shown as hints in the unlock dialog. */
export const PASSWORD_HINTS: { match: RegExp; hint: string }[] = [
  { match: /aadhaar|aadhar|uidai|e-?aadhaar/i, hint: 'e-Aadhaar: first 4 letters of the name in CAPITALS + year of birth, e.g. RAME1965' },
  { match: /pan|nsdl|utiitsl|e-?pan/i, hint: 'e-PAN: date of birth as DDMMYYYY, e.g. 15081965' },
  { match: /statement|bank|acct|account/i, hint: 'Bank statements: often part of your name + date of birth, or customer ID. Check the bank’s email.' },
  { match: /bill|electric|bses|tata|msedcl|bescom/i, hint: 'Bills: often the consumer / account number.' },
];
