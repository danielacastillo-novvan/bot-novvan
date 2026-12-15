import OpenAI from 'openai';
import { toAiError } from '../ai/openaiClient';

export interface EmbedResult {
  vectors: number[][];
  tokens: number;
}

/** Convierte textos en vectores. Interfaz para poder cambiar de proveedor o usar uno falso en pruebas. */
export interface Embedder {
  readonly model: string;
  embed(texts: string[]): Promise<EmbedResult>;
}

export class OpenAiEmbedder implements Embedder {
  private readonly client: OpenAI;

  constructor(apiKey: string, readonly model: string, private readonly batchSize = 64, private readonly timeoutMs = 60_000) {
    this.client = new OpenAI({ apiKey, maxRetries: 3 });
  }

  async embed(texts: string[]): Promise<EmbedResult> {
    const vectors: number[][] = [];
    let tokens = 0;
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      try {
        const res = await this.client.embeddings.create({ model: this.model, input: batch }, { timeout: this.timeoutMs });
        const sorted = [...res.data].sort((a, b) => a.index - b.index);
        for (const d of sorted) vectors.push(d.embedding);
        tokens += res.usage?.prompt_tokens ?? res.usage?.total_tokens ?? 0;
      } catch (e) {
        throw toAiError(e);
      }
    }
    return { vectors, tokens };
  }
}
