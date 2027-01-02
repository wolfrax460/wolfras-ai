/** Turns a chosen file into an attachment, entirely in the browser. */
import { toBase64, toWav } from './audio';
import { uid } from './db';
import type { Attachment, Capabilities, Settings } from './types';

const MAX_FILE = 20 * 1024 * 1024;
const MAX_TEXT = 400_000;
const MAX_PAGES = 20;

/** Resizes and compresses a photo into a data URL (also used to send a photo to Claude on claude.ai). */
export async function readImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.9);
}

async function readPdf(file: File, asImages: boolean, dpi: number) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await task.promise;
  try {
    const pages = Math.min(pdf.numPages, MAX_PAGES);
    let text = '';
    const images: string[] = [];
    for (let n = 1; n <= pages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      text += content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('') + '\n';
      if (asImages) {
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(dpi / 72, 3000 / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        images.push(canvas.toDataURL('image/jpeg', 0.85));
      }
    }
    if (pdf.numPages > pages) text += `\n[Only the first ${pages} of ${pdf.numPages} pages were read]`;
    return { text: text.trim().slice(0, MAX_TEXT), images };
  } finally {
    void task.destroy();
  }
}

export async function readFile(file: File, settings: Settings, caps: Capabilities | null): Promise<Attachment> {
  if (file.size > MAX_FILE) throw new Error(`${file.name} is larger than 20 MB`);
  const base = { id: uid(), name: file.name };
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';

  if (file.type.startsWith('image/')) {
    if (!caps?.vision) throw new Error('This model cannot see images');
    return { ...base, kind: 'image', images: [await readImage(file)] };
  }
  if (file.type === 'application/pdf' || ext === 'pdf') {
    const pdf = await readPdf(file, settings.pdfAsImage && !!caps?.vision, settings.pdfDpi);
    if (!pdf.text && !pdf.images.length) throw new Error(`${file.name} has no text; reading it needs a vision model`);
    return { ...base, kind: 'pdf', ...pdf };
  }
  if (file.type.startsWith('audio/') || ['wav', 'mp3', 'ogg', 'm4a', 'flac', 'webm'].includes(ext)) {
    if (!caps?.audio) throw new Error('This model cannot hear audio');
    if (ext === 'mp3') return { ...base, kind: 'audio', format: 'mp3', data: toBase64(new Uint8Array(await file.arrayBuffer())) };
    return { ...base, kind: 'audio', format: 'wav', ...(await toWav(file, settings.boostQuiet)) };
  }
  const text = await file.text();
  if (text.slice(0, 2000).includes('\u0000')) throw new Error(`${file.name} is not a supported file type`);
  if (text.length > MAX_TEXT) throw new Error(`${file.name} has too much text`);
  return { ...base, kind: 'text', text };
}
