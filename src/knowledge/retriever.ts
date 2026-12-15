import type { Repos } from '../database/repositories';
import type { Embedder } from './embedder';
import type { KnowledgeStore, SearchHit } from './store';

export interface Retrieved {
  context: string;
  sources: string[];
  hits: SearchHit[];
}

/** Busca en la documentación indexada los fragmentos más parecidos a la consulta. */
export class KnowledgeRetriever {
  constructor(
    private readonly store: KnowledgeStore,
    private readonly embedder: Embedder,
    private readonly repos: Repos | null,
    private readonly opts: { topK: number; minScore: number; maxContextChars?: number },
  ) {}

  async retrieve(question: string, who: { groupId: string | null; userId: string | null } = { groupId: null, userId: null }): Promise<Retrieved | null> {
    if (this.store.stats().fragmentos === 0) return null;
    const started = Date.now();
    const { vectors, tokens } = await this.embedder.embed([question]);
    this.repos?.logAiUsage({ groupId: who.groupId, userId: who.userId, model: this.embedder.model, inputTokens: tokens, outputTokens: 0, latencyMs: Date.now() - started, status: 'embed' });
    const hits = this.store.search(vectors[0], this.opts.topK, this.opts.minScore);
    if (!hits.length) return null;

    const max = this.opts.maxContextChars ?? 6000;
    const parts: string[] = [];
    const used: SearchHit[] = [];
    let len = 0;
    for (const h of hits) {
      const block = `[Documento: ${h.docName}]\n${h.text}`;
      if (len + block.length > max && used.length) break;
      parts.push(block);
      used.push(h);
      len += block.length + 2;
    }
    const sources = [...new Set(used.map((h) => h.docName))];
    return { context: parts.join('\n\n'), sources, hits: used };
  }
}

/** Pie de respuesta con los documentos consultados. */
export function sourcesFooter(sources: string[]): string {
  return sources.length ? `\n\n📄 *Fuentes:* ${sources.join(' · ')}` : '';
}
