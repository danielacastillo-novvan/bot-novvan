import type { DB } from '../database';
import { cosine, fromBlob, toBlob } from './vector';

export type DocStatus = 'ok' | 'empty' | 'unsupported' | 'too_large' | 'error';

export interface DocRecord {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webLink: string | null;
  status: DocStatus;
  error: string | null;
  chunkCount: number;
  indexedAt: string;
}

export interface SearchHit {
  docId: string;
  docName: string;
  webLink: string | null;
  text: string;
  score: number;
}

interface CachedChunk {
  docId: string;
  text: string;
  vec: Float32Array;
}

/** Documentos y fragmentos indexados (SQLite) + búsqueda por similitud en memoria. */
export class KnowledgeStore {
  private cache: CachedChunk[] | null = null;

  constructor(private readonly db: DB) {}

  listDocs(): DocRecord[] {
    return (this.db.prepare('SELECT * FROM drive_docs ORDER BY name').all() as Record<string, unknown>[]).map(rowToDoc);
  }

  getDoc(id: string): DocRecord | null {
    const r = this.db.prepare('SELECT * FROM drive_docs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? rowToDoc(r) : null;
  }

  /** Reemplaza el documento y todos sus fragmentos en una sola transacción. */
  saveDoc(doc: Omit<DocRecord, 'chunkCount' | 'indexedAt'> & { content?: string | null }, chunks: { text: string; embedding: number[] }[] = []) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM drive_chunks WHERE doc_id = ?').run(doc.id);
      this.db
        .prepare(
          `INSERT INTO drive_docs (id, name, mime_type, modified_time, web_link, status, error, chunk_count, indexed_at, content)
           VALUES (@id, @name, @mimeType, @modifiedTime, @webLink, @status, @error, @chunkCount, @indexedAt, @content)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name, mime_type=excluded.mime_type, modified_time=excluded.modified_time,
             web_link=excluded.web_link, status=excluded.status, error=excluded.error, chunk_count=excluded.chunk_count,
             indexed_at=excluded.indexed_at, content=excluded.content`,
        )
        .run({ ...doc, content: doc.content ?? null, chunkCount: chunks.length, indexedAt: new Date().toISOString() });
      const ins = this.db.prepare('INSERT INTO drive_chunks (doc_id, idx, text, embedding) VALUES (?, ?, ?, ?)');
      chunks.forEach((c, i) => ins.run(doc.id, i, c.text, toBlob(c.embedding)));
    })();
    this.cache = null;
  }

  deleteDoc(id: string) {
    this.db.prepare('DELETE FROM drive_docs WHERE id = ?').run(id); // los fragmentos se borran en cascada
    this.cache = null;
  }

  /** Documentos indexados con su texto completo. */
  fullDocs(): { id: string; name: string; content: string }[] {
    return this.db
      .prepare("SELECT id, name, content FROM drive_docs WHERE status = 'ok' AND content IS NOT NULL ORDER BY name")
      .all() as { id: string; name: string; content: string }[];
  }

  /** Hay documentos indexados antes de guardar el texto completo (requieren reindexar). */
  missingContent(): boolean {
    return !!this.db.prepare("SELECT 1 FROM drive_docs WHERE status = 'ok' AND content IS NULL LIMIT 1").get();
  }

  stats() {
    const d = this.db.prepare("SELECT COUNT(*) AS docs, COALESCE(SUM(status = 'ok'), 0) AS ok FROM drive_docs").get() as { docs: number; ok: number };
    const c = this.db.prepare('SELECT COUNT(*) AS n FROM drive_chunks').get() as { n: number };
    return { documentos: d.docs, indexados: d.ok, fragmentos: c.n };
  }

  search(query: number[] | Float32Array, topK: number, minScore: number): SearchHit[] {
    const q = query instanceof Float32Array ? query : Float32Array.from(query);
    const names = new Map(this.listDocs().map((d) => [d.id, d]));
    const scored = this.chunks()
      .map((c) => ({ c, score: cosine(q, c.vec) }))
      .filter((x) => x.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
    return scored.map(({ c, score }) => ({
      docId: c.docId,
      docName: names.get(c.docId)?.name ?? c.docId,
      webLink: names.get(c.docId)?.webLink ?? null,
      text: c.text,
      score,
    }));
  }

  private chunks(): CachedChunk[] {
    if (!this.cache) {
      const rows = this.db.prepare('SELECT doc_id, text, embedding FROM drive_chunks').all() as { doc_id: string; text: string; embedding: Buffer }[];
      this.cache = rows.map((r) => ({ docId: r.doc_id, text: r.text, vec: fromBlob(r.embedding) }));
    }
    return this.cache;
  }
}

function rowToDoc(r: Record<string, unknown>): DocRecord {
  return {
    id: r.id as string,
    name: r.name as string,
    mimeType: r.mime_type as string,
    modifiedTime: (r.modified_time as string | null) ?? null,
    webLink: (r.web_link as string | null) ?? null,
    status: r.status as DocStatus,
    error: (r.error as string | null) ?? null,
    chunkCount: r.chunk_count as number,
    indexedAt: r.indexed_at as string,
  };
}
