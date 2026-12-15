import { normalizeText } from '../knowledge/chunker';

export const MIME = {
  folder: 'application/vnd.google-apps.folder',
  gdoc: 'application/vnd.google-apps.document',
  gsheet: 'application/vnd.google-apps.spreadsheet',
  gslides: 'application/vnd.google-apps.presentation',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;

/** Formatos nativos de Google: se exportan a texto con este tipo. */
export const EXPORT_AS: Record<string, string> = {
  [MIME.gdoc]: 'text/plain',
  [MIME.gsheet]: 'text/csv', // solo la primera hoja (límite de la API de exportación)
  [MIME.gslides]: 'text/plain',
};

const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'text/csv']);

export function isSupported(mimeType: string, name = ''): boolean {
  return mimeType in EXPORT_AS || mimeType === MIME.pdf || mimeType === MIME.docx || isTextFile(mimeType, name);
}

function isTextFile(mimeType: string, name: string) {
  return TEXT_TYPES.has(mimeType) || (mimeType === 'application/octet-stream' && /\.(md|txt)$/i.test(name));
}

/** Extrae el texto de un archivo ya descargado (o exportado). */
export async function extractText(mimeType: string, data: Buffer, name = ''): Promise<string> {
  if (mimeType === MIME.pdf) return normalizeText(stripPdfMarkers(await pdfText(data)));
  if (mimeType === MIME.docx) {
    const mammoth = await import('mammoth');
    const r = await mammoth.extractRawText({ buffer: data });
    return normalizeText(r.value);
  }
  if (mimeType in EXPORT_AS || isTextFile(mimeType, name)) return normalizeText(data.toString('utf8').replace(/^﻿/, ''));
  throw new Error(`Formato no soportado: ${mimeType}`);
}

async function pdfText(data: Buffer): Promise<string> {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const r = await parser.getText();
    return r.text;
  } finally {
    await parser.destroy();
  }
}

/** pdf-parse añade "-- 1 of 3 --" entre páginas. */
export function stripPdfMarkers(text: string): string {
  return text.replace(/^\s*-- \d+ of \d+ --\s*$/gm, '');
}
