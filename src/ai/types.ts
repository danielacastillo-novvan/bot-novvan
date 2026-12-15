export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Imágenes como data URL (data:image/jpeg;base64,...). Solo en turnos 'user'. */
  images?: string[];
}

export interface LlmRequest {
  model: string;
  instructions: string;
  input: ChatTurn[];
  maxOutputTokens: number;
  temperature?: number;
  timeoutMs: number;
  /** Si se indica, la respuesta debe ser JSON que cumpla este esquema (Structured Outputs). */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

export interface LlmResponse { text: string; inputTokens: number; outputTokens: number }

/** Contrato mínimo del proveedor de IA (permite probar sin llamar a OpenAI). */
export interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** Error con mensaje amigable para el usuario del grupo. */
export class AiError extends Error {
  constructor(message: string, public readonly userMessage: string, public readonly code: string) {
    super(message);
  }
}
