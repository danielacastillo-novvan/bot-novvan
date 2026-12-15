/**
 * Divide un texto en fragmentos de ~size caracteres con solapamiento,
 * cortando preferentemente en párrafos, luego en oraciones y por último en espacios.
 */
export function chunkText(text: string, size = 1200, overlap = 200): string[] {
  const clean = normalizeText(text);
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const minCut = Math.floor(size * 0.5);
      const cut = lastIndex(window, ['\n\n'], minCut) ?? lastIndex(window, ['. ', '.\n', '? ', '! ', '\n'], minCut) ?? lastIndex(window, [' '], minCut);
      if (cut !== null) end = start + cut;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    // retrocede para solapar, empezando en un límite de palabra
    let next = Math.max(end - overlap, start + 1);
    const sp = clean.indexOf(' ', next);
    if (sp !== -1 && sp < end) next = sp + 1;
    start = next;
  }
  return chunks;
}

function lastIndex(s: string, seps: string[], min: number): number | null {
  let best = -1;
  for (const sep of seps) {
    const i = s.lastIndexOf(sep);
    if (i >= min && i + sep.length > best) best = i + sep.length;
  }
  return best > 0 ? best : null;
}

/** Limpia espacios, saltos repetidos y caracteres de control. */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
