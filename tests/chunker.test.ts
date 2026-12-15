import { describe, expect, it } from 'vitest';
import { chunkText, normalizeText } from '../src/knowledge/chunker';

describe('chunkText', () => {
  it('texto corto → un fragmento', () => {
    expect(chunkText('  Hola   mundo \r\n\n\n\nfin ')).toEqual(['Hola mundo\n\nfin']);
  });
  it('vacío → nada', () => {
    expect(chunkText('   \n ')).toEqual([]);
  });
  it('texto largo → fragmentos acotados, con solapamiento y sin perder contenido', () => {
    const paras = Array.from({ length: 40 }, (_, i) => `Párrafo ${i}. ${'palabra '.repeat(20).trim()}.`);
    const chunks = chunkText(paras.join('\n\n'), 500, 100);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(500);
    for (let i = 0; i < 40; i++) expect(chunks.some((c) => c.includes(`Párrafo ${i}.`))).toBe(true);
    const tail = chunks[0].slice(-40);
    expect(chunks[1].includes(tail.slice(-20))).toBe(true);
  });
  it('texto sin espacios no entra en bucle', () => {
    expect(chunkText('x'.repeat(3000), 1000, 200).length).toBeGreaterThanOrEqual(3);
  });
  it('normalizeText quita caracteres de control', () => {
    expect(normalizeText('a\u0000b\u0007c')).toBe('abc');
  });
});
