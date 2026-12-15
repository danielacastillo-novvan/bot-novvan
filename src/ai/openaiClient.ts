import OpenAI from 'openai';
import { AiError, type LlmClient, type LlmRequest, type LlmResponse } from './types';

/** Adaptador de OpenAI (Responses API). La clave solo vive en el servidor. */
export class OpenAiLlmClient implements LlmClient {
  private readonly client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey, maxRetries: 2 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    try {
      const res = await this.client.responses.create(
        {
          model: req.model,
          instructions: req.instructions,
          input: req.input.map((t) => (t.images?.length && t.role === 'user'
            ? { role: t.role, content: [{ type: 'input_text' as const, text: t.content }, ...t.images.map((url) => ({ type: 'input_image' as const, image_url: url, detail: 'auto' as const }))] }
            : { role: t.role, content: t.content })),
          max_output_tokens: req.maxOutputTokens,
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.jsonSchema ? { text: { format: { type: 'json_schema' as const, name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true } } } : {}),
          store: false,
        },
        { timeout: req.timeoutMs },
      );
      const text = (res.output_text ?? '').trim();
      if (!text) throw new AiError('Respuesta vacía del modelo', 'No obtuve una respuesta útil. Intenta reformular tu consulta.', 'empty');
      return { text, inputTokens: res.usage?.input_tokens ?? 0, outputTokens: res.usage?.output_tokens ?? 0 };
    } catch (e) {
      throw toAiError(e);
    }
  }

  /** Verifica clave y modelo (usado por el script de prueba). */
  async checkModel(model: string) {
    try {
      return await this.client.models.retrieve(model);
    } catch (e) {
      throw toAiError(e);
    }
  }
}

export function toAiError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  const busy = 'El servicio de IA está ocupado. Intenta de nuevo en unos minutos.';
  if (e instanceof OpenAI.APIConnectionTimeoutError) return new AiError('Tiempo de espera agotado', 'La consulta tardó demasiado. Intenta de nuevo.', 'timeout');
  if (e instanceof OpenAI.AuthenticationError) return new AiError('API key de OpenAI inválida', 'El asistente no está disponible por un problema de configuración. Avisa al administrador.', 'auth');
  if (e instanceof OpenAI.RateLimitError) {
    const quota = (e as { code?: string }).code === 'insufficient_quota' || /quota/i.test(String((e as Error).message));
    return new AiError(quota ? 'Sin saldo/cuota en OpenAI' : 'Límite de OpenAI alcanzado', quota ? 'El asistente no está disponible por un problema de configuración. Avisa al administrador.' : busy, quota ? 'quota' : 'rate_limit');
  }
  if (e instanceof OpenAI.NotFoundError) return new AiError('Modelo no encontrado (revisa OPENAI_MODEL)', 'El asistente no está disponible por un problema de configuración. Avisa al administrador.', 'model');
  if (e instanceof OpenAI.BadRequestError) return new AiError(`Solicitud rechazada: ${(e as Error).message}`, 'No pude procesar esa consulta. Intenta reformularla.', 'bad_request');
  if (e instanceof OpenAI.APIConnectionError) return new AiError('Sin conexión con OpenAI', busy, 'connection');
  if (e instanceof OpenAI.APIError && (e.status ?? 0) >= 500) return new AiError(`Error del servidor de OpenAI (${e.status})`, busy, 'server');
  return new AiError(e instanceof Error ? e.message : String(e), 'No pude procesar tu consulta. Intenta de nuevo o contacta al personal de soporte.', 'unknown');
}
