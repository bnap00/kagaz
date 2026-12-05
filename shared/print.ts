import { PDFDocument, StandardFonts, rgb, type PDFImage, type PDFPage } from 'pdf-lib';

const MM = 72 / 25.4;
const A4: [number, number] = [210 * MM, 297 * MM];
/** ISO/IEC 7810 ID-1: the size of Aadhaar, PAN, driving licence, debit cards. */
const CARD = { w: 85.6 * MM, h: 53.98 * MM };

export type PrintLayout = 'card' | 'page';

export interface PrintFile {
  name: string;
  mime: string;
  locked: boolean;
  bytes: Uint8Array;
}

export interface PrintItem {
  title: string;
  layout: PrintLayout;
  copies: number;
  files: PrintFile[];
}

function fit(imgW: number, imgH: number, boxW: number, boxH: number) {
  const s = Math.min(boxW / imgW, boxH / imgH);
  return { w: imgW * s, h: imgH * s };
}

/**
 * Builds a single print-ready A4 PDF from the selected documents.
 *  - card: front & back (and more sides) at real ID-card size, stacked on one page, like a photocopy
 *  - page: each image fills a page with margins; PDF pages are copied as they are
 */
export async function buildPrintPdf(items: PrintItem[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle('Kagaz print job');
  out.setProducer('Kagaz');
  const font = await out.embedFont(StandardFonts.Helvetica);

  const imageCache = new Map<PrintFile, PDFImage>();
  const embedImage = async (f: PrintFile) => {
    let img = imageCache.get(f);
    if (!img) {
      img = f.mime === 'image/png' ? await out.embedPng(f.bytes) : await out.embedJpg(f.bytes);
      imageCache.set(f, img);
    }
    return img;
  };
  const pdfCache = new Map<PrintFile, PDFDocument | Error>();
  const loadPdf = async (f: PrintFile) => {
    if (!pdfCache.has(f)) {
      pdfCache.set(f, await PDFDocument.load(f.bytes).catch((e: Error) => e));
    }
    return pdfCache.get(f)!;
  };

  const notePage = (title: string, lines: string[]) => {
    const page = out.addPage(A4);
    let y = A4[1] - 30 * MM;
    page.drawText(title, { x: 20 * MM, y, size: 16, font, color: rgb(0.1, 0.1, 0.1) });
    for (const line of lines) {
      y -= 9 * MM;
      page.drawText(line, { x: 20 * MM, y, size: 11, font, color: rgb(0.3, 0.3, 0.3) });
    }
  };

  const drawImageInBox = async (page: PDFPage, f: PrintFile, x: number, y: number, w: number, h: number, border: boolean) => {
    const img = await embedImage(f);
    const size = fit(img.width, img.height, w, h);
    const ix = x + (w - size.w) / 2;
    const iy = y + (h - size.h) / 2;
    page.drawImage(img, { x: ix, y: iy, width: size.w, height: size.h });
    if (border) {
      page.drawRectangle({ x: ix, y: iy, width: size.w, height: size.h, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 0.4 });
    }
  };

  for (const item of items) {
    const skipped = item.files.filter((f) => f.locked);
    const usable = item.files.filter((f) => !f.locked);
    const images = usable.filter((f) => f.mime.startsWith('image/'));
    // Card layout only for card-shaped images (landscape, roughly 1.586:1). Full pages, such as an
    // unlocked e-Aadhaar or a portrait scan, keep full-page size even when the item asks for cards.
    const cardSides: PrintFile[] = [];
    if (item.layout === 'card') {
      for (const f of images) {
        const img = await embedImage(f);
        const ratio = img.width / img.height;
        if (ratio > 1.25 && ratio < 2.1) cardSides.push(f);
      }
    }
    const pageFiles = usable.filter((f) => !cardSides.includes(f));

    for (let copy = 0; copy < Math.max(1, Math.min(item.copies, 20)); copy++) {
      if (usable.length === 0) {
        notePage(item.title, ['Nothing printable in this document.', ...lockedLines(skipped)]);
        continue;
      }
      // Up to 4 card sides per A4 page, centred, real size, with cutting guides.
      const gap = 12 * MM;
      for (let i = 0; i < cardSides.length; i += 4) {
        const page = out.addPage(A4);
        const batch = cardSides.slice(i, i + 4);
        const totalH = batch.length * CARD.h + (batch.length - 1) * gap;
        let y = A4[1] - Math.max(25 * MM, (A4[1] - totalH) / 3) - CARD.h;
        for (const f of batch) {
          await drawImageInBox(page, f, (A4[0] - CARD.w) / 2, y, CARD.w, CARD.h, true);
          y -= CARD.h + gap;
        }
      }
      for (const f of pageFiles) {
        if (f.mime === 'application/pdf') {
          const src = await loadPdf(f);
          if (src instanceof Error) {
            notePage(item.title, [`Could not include "${f.name ?? 'PDF'}": ${src.message.slice(0, 80)}`]);
            continue;
          }
          const pages = await out.copyPages(src, src.getPageIndices());
          pages.forEach((p) => out.addPage(p));
        } else {
          const page = out.addPage(A4);
          const m = 10 * MM;
          await drawImageInBox(page, f, m, m, A4[0] - 2 * m, A4[1] - 2 * m, false);
        }
      }
    }
    // Locked originals kept next to an unlocked copy are skipped quietly; the note only appears when nothing was printable.
  }

  if (out.getPageCount() === 0) notePage('Nothing to print', ['Select at least one document with files.']);
  return out.save();
}

function lockedLines(files: PrintFile[]) {
  return files.flatMap((f) => [
    `"${f.name ?? 'PDF'}" is password protected, so it can't be merged into this print job.`,
    'Open the document in Kagaz and use "Unlock" to save a printable copy.',
  ]);
}
