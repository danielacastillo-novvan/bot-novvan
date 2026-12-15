import type { Repos } from '../database/repositories';
import { chunkText } from '../knowledge/chunker';
import type { Embedder } from '../knowledge/embedder';
import type { KnowledgeStore } from '../knowledge/store';
import { logger } from '../utils/logger';
import type { DocumentSource, DriveFile } from './driveSource';
import { extractText, isSupported } from './extractors';

export interface SyncSummary {
  carpeta: string;
  archivos: number;
  nuevos: number;
  actualizados: number;
  sinCambios: number;
  eliminados: number;
  noSoportados: number;
  errores: { archivo: string; error: string }[];
  tokensEmbeddings: number;
  ms: number;
}

/**
 * Sincronización incremental: solo descarga y vuelve a indexar archivos nuevos o modificados
 * (según modifiedTime) y quita del índice los que ya no están en la carpeta.
 */
export class DriveSync {
  private running: Promise<SyncSummary> | null = null;

  constructor(
    private readonly source: DocumentSource,
    private readonly store: KnowledgeStore,
    private readonly embedder: Embedder,
    private readonly repos: Repos | null,
    private readonly opts: { maxFileBytes: number; chunkSize?: number; chunkOverlap?: number; maxChunksPerDoc?: number },
  ) {}

  /** Si ya hay una sincronización en curso, devuelve esa misma. */
  sync(force = false): Promise<SyncSummary> {
    if (!this.running) this.running = this.run(force).finally(() => { this.running = null; });
    return this.running;
  }

  private async run(force: boolean): Promise<SyncSummary> {
    const started = Date.now();
    const folder = await this.source.describe();
    const files = await this.source.listFiles();
    const s: SyncSummary = { carpeta: folder.name, archivos: files.length, nuevos: 0, actualizados: 0, sinCambios: 0, eliminados: 0, noSoportados: 0, errores: [], tokensEmbeddings: 0, ms: 0 };

    const present = new Set(files.map((f) => f.id));
    for (const d of this.store.listDocs()) {
      if (!present.has(d.id)) { this.store.deleteDoc(d.id); s.eliminados++; }
    }

    for (const f of files) {
      const prev = this.store.getDoc(f.id);
      if (!force && prev && prev.status !== 'error' && prev.modifiedTime === f.modifiedTime && prev.name === f.name) { s.sinCambios++; continue; }
      const base = { id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, webLink: f.webLink, error: null };

      if (!isSupported(f.mimeType, f.name)) {
        this.store.saveDoc({ ...base, status: 'unsupported' });
        s.noSoportados++;
        continue;
      }
      if (f.size !== null && f.size > this.opts.maxFileBytes) {
        this.store.saveDoc({ ...base, status: 'too_large', error: `Pesa ${(f.size / 1048576).toFixed(1)} MB` });
        s.noSoportados++;
        continue;
      }
      try {
        const tokens = await this.indexFile(f, base);
        s.tokensEmbeddings += tokens;
        if (prev) s.actualizados++; else s.nuevos++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // sin modifiedTime → se reintenta en la próxima sincronización
        this.store.saveDoc({ ...base, modifiedTime: null, status: 'error', error: msg.slice(0, 500) });
        s.errores.push({ archivo: f.path || f.name, error: msg });
        logger.warn({ archivo: f.name, err: msg }, 'No se pudo indexar un archivo de Drive');
      }
    }
    s.ms = Date.now() - started;
    return s;
  }

  private async indexFile(f: DriveFile, base: { id: string; name: string; mimeType: string; modifiedTime: string | null; webLink: string | null; error: null }): Promise<number> {
    const data = await this.source.download(f);
    if (data.byteLength > this.opts.maxFileBytes) {
      this.store.saveDoc({ ...base, status: 'too_large', error: `Pesa ${(data.byteLength / 1048576).toFixed(1)} MB` });
      return 0;
    }
    const text = await extractText(f.mimeType, data, f.name);
    let chunks = chunkText(text, this.opts.chunkSize ?? 1200, this.opts.chunkOverlap ?? 200);
    if (!chunks.length) {
      this.store.saveDoc({ ...base, status: 'empty', error: 'Sin texto extraíble (¿PDF escaneado?)' });
      return 0;
    }
    const max = this.opts.maxChunksPerDoc ?? 400;
    if (chunks.length > max) chunks = chunks.slice(0, max);
    // el nombre del documento ayuda a la búsqueda semántica
    const started = Date.now();
    const { vectors, tokens } = await this.embedder.embed(chunks.map((c) => `${f.name}\n${c}`));
    this.repos?.logAiUsage({ groupId: null, userId: null, model: this.embedder.model, inputTokens: tokens, outputTokens: 0, latencyMs: Date.now() - started, status: 'embed' });
    this.store.saveDoc({ ...base, status: 'ok', content: text }, chunks.map((text, i) => ({ text, embedding: vectors[i] })));
    return tokens;
  }
}
