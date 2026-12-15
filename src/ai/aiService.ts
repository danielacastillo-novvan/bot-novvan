import type { Repos } from '../database/repositories';
import { logger } from '../utils/logger';
import { DEFAULT_SYSTEM_PROMPT } from './prompts';
import { AiError, type ChatTurn, type LlmClient } from './types';

export interface AiSettings {
  model: string;
  systemPrompt: string;
  maxOutputTokens: number;
  temperature: number | undefined;
  timeoutMs: number;
  dailyTokenLimit: number;
  maxQuestionChars: number;
}

export interface AskInput {
  question: string;
  groupId: string | null;
  userId: string | null;
  history?: ChatTurn[];      // Etapa 8: memoria
  context?: string;          // Etapa 7: documentación de Google Drive
}

export const SETTING_KEYS = { model: 'ai.model', systemPrompt: 'ai.system_prompt', maxOutputTokens: 'ai.max_output_tokens', temperature: 'ai.temperature' } as const;

/**
 * Orquesta las consultas a la IA: validación, tope diario, consultas duplicadas,
 * instrucciones de sistema y registro de consumo.
 */
export class AiService {
  private inFlight = new Map<string, Promise<string>>();
  private recent = new Map<string, { answer: string; at: number }>();

  constructor(
    private readonly llm: LlmClient,
    private readonly repos: Repos,
    private readonly defaults: AiSettings,
    private readonly opts: { duplicateWindowMs?: number; now?: () => number } = {},
  ) {}

  /** Ajustes actuales: los editados en el panel tienen prioridad sobre .env. */
  settings(): AiSettings {
    const g = (k: string) => this.repos.getSetting(k);
    const num = (v: string | null) => (v === null || v === '' ? undefined : Number(v));
    return {
      ...this.defaults,
      model: g(SETTING_KEYS.model) || this.defaults.model,
      systemPrompt: g(SETTING_KEYS.systemPrompt) || this.defaults.systemPrompt || DEFAULT_SYSTEM_PROMPT,
      maxOutputTokens: num(g(SETTING_KEYS.maxOutputTokens)) ?? this.defaults.maxOutputTokens,
      temperature: g(SETTING_KEYS.temperature) !== null ? num(g(SETTING_KEYS.temperature)) : this.defaults.temperature,
    };
  }

  async ask(input: AskInput): Promise<string> {
    const s = this.settings();
    const question = input.question.trim();
    if (question.length > s.maxQuestionChars) {
      return `Tu consulta es muy larga (máximo ${s.maxQuestionChars} caracteres). Resúmela, por favor.`;
    }

    // Misma persona, misma pregunta, al mismo tiempo o hace muy poco → no se vuelve a consultar
    const last = input.history?.length ? input.history[input.history.length - 1].content.slice(0, 80) : '';
    const key = `${input.groupId}|${input.userId}|${last}|${question.toLowerCase().replace(/\s+/g, ' ')}`;
    const now = (this.opts.now ?? Date.now)();
    const windowMs = this.opts.duplicateWindowMs ?? 120_000;
    const cached = this.recent.get(key);
    if (cached && now - cached.at < windowMs) {
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: 0, outputTokens: 0, latencyMs: 0, status: 'cached' });
      return cached.answer;
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const p = this.run(input, question, s).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, p);
    const answer = await p;
    this.recent.set(key, { answer, at: now });
    this.pruneRecent(now, windowMs);
    return answer;
  }

  /**
   * Consulta con salida JSON estructurada (agente CAT). Aplica el mismo tope diario y registro de consumo.
   */
  async askStructured<T>(input: {
    instructions: string;
    content: string;
    /** Imágenes (data URL) que acompañan al contenido. */
    images?: string[];
    history?: ChatTurn[];
    groupId: string | null;
    userId: string | null;
    schema: { name: string; schema: Record<string, unknown> };
  }): Promise<T> {
    const s = this.settings();
    if (this.repos.tokensUsedToday() >= s.dailyTokenLimit) {
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: 0, outputTokens: 0, latencyMs: 0, status: 'budget' });
      throw new AiError('Tope diario de tokens alcanzado', 'Se alcanzó el límite diario de consultas al asistente. Contacta al personal de soporte.', 'budget');
    }
    const started = Date.now();
    try {
      const res = await this.llm.complete({
        model: s.model,
        instructions: input.instructions,
        input: [...(input.history ?? []), { role: 'user', content: input.content, ...(input.images?.length ? { images: input.images } : {}) }],
        maxOutputTokens: Math.max(s.maxOutputTokens, 1200),
        temperature: s.temperature,
        timeoutMs: s.timeoutMs,
        jsonSchema: input.schema,
      });
      let parsed: T;
      try {
        parsed = JSON.parse(res.text) as T;
      } catch {
        throw new AiError('La IA no devolvió JSON válido', 'No pude procesar tu consulta. Intenta de nuevo o contacta al personal de soporte.', 'bad_output');
      }
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - started, status: 'ok' });
      return parsed;
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError(String(e), 'No pude procesar tu consulta. Intenta de nuevo o contacta al personal de soporte.', 'unknown');
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started, status: 'error', error: `${err.code}: ${err.message}` });
      this.repos.logError(`ia:${err.code}`, err);
      logger.error({ codigo: err.code, detalle: err.message }, 'Error de IA');
      throw err;
    }
  }

  private async run(input: AskInput, question: string, s: AiSettings): Promise<string> {
    if (this.repos.tokensUsedToday() >= s.dailyTokenLimit) {
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: 0, outputTokens: 0, latencyMs: 0, status: 'budget' });
      throw new AiError('Tope diario de tokens alcanzado', 'Se alcanzó el límite diario de consultas al asistente. Contacta al personal de soporte.', 'budget');
    }

    const userContent = input.context
      ? `DOCUMENTACIÓN INTERNA (úsala si aplica):\n${input.context}\n\nCONSULTA:\n${question}`
      : question;
    const started = Date.now();
    try {
      const res = await this.llm.complete({
        model: s.model,
        instructions: s.systemPrompt,
        input: [...(input.history ?? []), { role: 'user', content: userContent }],
        maxOutputTokens: s.maxOutputTokens,
        temperature: s.temperature,
        timeoutMs: s.timeoutMs,
      });
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - started, status: 'ok' });
      return res.text;
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError(String(e), 'No pude procesar tu consulta. Intenta de nuevo o contacta al personal de soporte.', 'unknown');
      this.repos.logAiUsage({ groupId: input.groupId, userId: input.userId, model: s.model, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started, status: 'error', error: `${err.code}: ${err.message}` });
      this.repos.logError(`ia:${err.code}`, err);
      logger.error({ codigo: err.code, detalle: err.message }, 'Error de IA');
      throw err;
    }
  }

  private pruneRecent(now: number, windowMs: number) {
    for (const [k, v] of this.recent) if (now - v.at >= windowMs) this.recent.delete(k);
  }
}
