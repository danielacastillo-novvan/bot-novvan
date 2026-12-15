/**
 * Verifica la conexión con OpenAI sin usar WhatsApp:  npm run ia:probar
 * Comprueba la clave, que el modelo exista y hace una consulta corta.
 */
import { loadConfig } from '../config';
import { OpenAiLlmClient } from '../ai/openaiClient';
import { DEFAULT_SYSTEM_PROMPT } from '../ai/prompts';
import { AiError } from '../ai/types';

async function main() {
  const cfg = loadConfig();
  if (!cfg.openai.apiKey) {
    console.log('❌ Falta OPENAI_API_KEY en el archivo .env');
    process.exit(1);
  }
  const client = new OpenAiLlmClient(cfg.openai.apiKey);
  console.log(`Modelo configurado: ${cfg.openai.model}`);
  await client.checkModel(cfg.openai.model);
  console.log('✅ Clave válida y modelo disponible');
  const t = Date.now();
  const r = await client.complete({
    model: cfg.openai.model,
    instructions: DEFAULT_SYSTEM_PROMPT,
    input: [{ role: 'user', content: '¿Cómo reinicio la cola de impresión en Windows? Responde en máximo 5 pasos.' }],
    maxOutputTokens: cfg.openai.maxOutputTokens,
    temperature: cfg.openai.temperature,
    timeoutMs: cfg.openai.timeoutMs,
  });
  console.log(`✅ Respuesta en ${((Date.now() - t) / 1000).toFixed(1)} s · tokens: ${r.inputTokens} entrada / ${r.outputTokens} salida\n`);
  console.log(r.text);
}

main().catch((e) => {
  console.log(`❌ ${e instanceof AiError ? `${e.message} [${e.code}]` : e}`);
  process.exit(1);
});
