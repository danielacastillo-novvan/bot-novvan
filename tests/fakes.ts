import type { DocumentSource, DriveFile } from '../src/google-drive/driveSource';
import type { Embedder } from '../src/knowledge/embedder';

/** Embedder determinista: bolsa de palabras con hash en 128 dimensiones. */
export class FakeEmbedder implements Embedder {
  readonly model = 'fake-embed';
  calls = 0;
  async embed(texts: string[]) {
    this.calls++;
    const vectors = texts.map((t) => {
      const v = new Array(128).fill(0);
      for (const w of t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]{3,}/g) ?? []) {
        let h = 0;
        for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        v[h % 128] += 1;
      }
      return v;
    });
    return { vectors, tokens: texts.join(' ').length / 4 };
  }
}

export class FakeSource implements DocumentSource {
  files = new Map<string, { file: DriveFile; data: string }>();
  downloads = 0;
  fail = new Set<string>();
  add(id: string, name: string, data: string, mimeType = 'text/plain', modifiedTime = '2026-01-01T00:00:00Z') {
    this.files.set(id, { file: { id, name, mimeType, modifiedTime, webLink: `https://drive/${id}`, size: data.length, path: name }, data });
  }
  async describe() { return { id: 'root', name: 'Documentación TI' }; }
  async listFiles() { return [...this.files.values()].map((f) => f.file); }
  async download(f: DriveFile) {
    this.downloads++;
    if (this.fail.has(f.id)) throw new Error('fallo de red');
    return Buffer.from(this.files.get(f.id)!.data, 'utf8');
  }
}
