import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { AiService } from '../src/ai/aiService';
import { AiError, type LlmClient, type LlmRequest } from '../src/ai/types';

const settings = { model: 'm', systemPrompt: 'sys', maxOutputTokens: 500, temperature: undefined, timeoutMs: 1000, dailyTokenLimit: 1000, maxQuestionChars: 50 };

function setup(text = '{"respuesta":"hola","accion":"responder"}', tokens = 10) {
  const repos = new Repos(openDatabase(':memory:'));
  const calls: LlmRequest[] = [];
  const llm: LlmClient = { complete: async (r) => { calls.push(r); return { text, inputTokens: tokens, outputTokens: tokens }; } };
  return { repos, calls, ai: new AiService(llm, repos, settings) };
}
const input = { instructions: 'i', content: 'c', groupId: 'g', userId: 'u', schema: { name: 's', schema: { type: 'object' } } };

describe('AiService', () => {
  it('askStructured devuelve JSON, envía el esquema y registra consumo', async () => {
    const { ai, calls, repos } = setup();
    expect(await ai.askStructured(input)).toEqual({ respuesta: 'hola', accion: 'responder' });
    expect(calls[0].jsonSchema?.name).toBe('s');
    expect(repos.tokensUsedToday()).toBe(20);
  });
  it('respeta el tope diario', async () => {
    const { ai } = setup('{}', 600);
    await ai.askStructured(input);
    await expect(ai.askStructured(input)).rejects.toMatchObject({ code: 'budget' });
  });
  it('JSON inválido → error controlado', async () => {
    const { ai } = setup('no es json');
    await expect(ai.askStructured(input)).rejects.toBeInstanceOf(AiError);
  });
  it('ask: limita el largo de la consulta y usa el historial', async () => {
    const { ai, calls } = setup('respuesta');
    expect(await ai.ask({ question: 'x'.repeat(60), groupId: 'g', userId: 'u' })).toContain('muy larga');
    expect(await ai.ask({ question: 'hola', groupId: 'g', userId: 'u', history: [{ role: 'user', content: 'antes' }] })).toBe('respuesta');
    expect(calls[0].input[0]).toEqual({ role: 'user', content: 'antes' });
  });
});
