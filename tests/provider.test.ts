import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { DocsKnowledge } from '../src/knowledge/provider';
import { KnowledgeStore } from '../src/knowledge/store';

describe('DocsKnowledge', () => {
  const store = new KnowledgeStore(openDatabase(':memory:'));
  const base = { mimeType: 'text/plain', modifiedTime: 't', webLink: null, status: 'ok' as const, error: null };
  store.saveDoc({ ...base, id: 'a', name: 'Tapeo fallido.docx', content: 'Paso 1: reiniciar' }, [{ text: 'Paso 1', embedding: [1, 0] }]);
  store.saveDoc({ ...base, id: 'b', name: 'Autoextorno.docx', content: 'Paso A: revisar' }, [{ text: 'Paso A', embedding: [0, 1] }]);

  it('modo auto envía todas las fichas completas si caben (como n8n)', async () => {
    const k = new DocsKnowledge(store, null, { mode: 'auto', fullMaxChars: 1000 });
    expect((await k.fichas('x')).text).toBe('### FICHA: Autoextorno\nPaso A: revisar\n\n### FICHA: Tapeo fallido\nPaso 1: reiniciar');
  });
  it('si no caben, usa la búsqueda', async () => {
    const retriever = { retrieve: async () => ({ context: '', sources: ['Tapeo fallido.docx'], hits: [{ docId: 'a', docName: 'Tapeo fallido.docx', webLink: null, text: 'Paso 1', score: 0.9 }] }) };
    const k = new DocsKnowledge(store, retriever, { mode: 'auto', fullMaxChars: 10 });
    expect(await k.fichas('x')).toEqual({ text: '### FICHA: Tapeo fallido\nPaso 1', sources: ['Tapeo fallido'] });
  });
});
