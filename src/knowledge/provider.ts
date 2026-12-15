import type { KnowledgeRetriever } from './retriever';
import type { KnowledgeStore } from './store';

export interface Fichas { text: string; sources: string[] }

export interface KnowledgeProvider {
  fichas(query: string, who?: { groupId: string | null; userId: string | null }): Promise<Fichas>;
}

const title = (name: string) => name.replace(/\.(docx?|pdf|txt|md|csv)$/i, '').trim();

/**
 * Decide qué documentación ver la IA:
 *  - "all": todas las fichas completas.
 *  - "search": solo los fragmentos más parecidos a la consulta.
 *  - "auto": todas si caben (KNOWLEDGE_FULL_MAX_CHARS); si no, búsqueda.
 */
export class DocsKnowledge implements KnowledgeProvider {
  constructor(
    private readonly store: KnowledgeStore,
    private readonly retriever: Pick<KnowledgeRetriever, 'retrieve'> | null,
    private readonly opts: { mode: 'auto' | 'all' | 'search'; fullMaxChars: number },
  ) {}

  async fichas(query: string, who = { groupId: null as string | null, userId: null as string | null }): Promise<Fichas> {
    const docs = this.store.fullDocs();
    const total = docs.reduce((n, d) => n + d.content.length, 0);
    const useAll = this.opts.mode === 'all' || (this.opts.mode === 'auto' && total > 0 && total <= this.opts.fullMaxChars);
    if (useAll) {
      return { text: docs.map((d) => `### FICHA: ${title(d.name)}\n${d.content}`).join('\n\n'), sources: [] };
    }
    if (!this.retriever) return { text: '', sources: [] };
    const r = await this.retriever.retrieve(query, who);
    if (!r) return { text: '', sources: [] };
    const byDoc = new Map<string, string[]>();
    for (const h of r.hits) byDoc.set(h.docName, [...(byDoc.get(h.docName) ?? []), h.text]);
    const text = [...byDoc.entries()].map(([name, parts]) => `### FICHA: ${title(name)}\n${parts.join('\n…\n')}`).join('\n\n');
    return { text, sources: r.sources.map(title) };
  }
}
