import 'dotenv/config';
import path from 'node:path';
import { z } from 'zod';
import { parseHourRange } from '../utils/time';

const bool = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : ['1', 'true', 'yes', 'si'].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATA_DIR: z.string().default('./data'),
  COMMAND_PREFIX: z.string().min(1).max(3).default('!'),
  WA_HEADLESS: bool.default('true'),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  RATE_LIMIT_WINDOW_SEC: z.coerce.number().int().positive().default(60),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().min(1).default('gpt-6.1-terra'),
  OPENAI_TIMEOUT_SEC: z.coerce.number().int().positive().default(45),
  OPENAI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(900),
  OPENAI_TEMPERATURE: z.preprocess((v) => (v === '' || v === undefined ? undefined : v), z.coerce.number().min(0).max(2).optional()),
  AI_DAILY_TOKEN_LIMIT: z.coerce.number().int().positive().default(300000),
  AI_MAX_QUESTION_CHARS: z.coerce.number().int().positive().default(1500),
  GOOGLE_CREDENTIALS_FILE: z.string().optional(),
  DRIVE_FOLDER_ID: z.string().optional(),
  DRIVE_RECURSIVE: bool.default('true'),
  DRIVE_SYNC_MINUTES: z.coerce.number().int().min(0).default(30),
  DRIVE_MAX_FILE_MB: z.coerce.number().positive().default(15),
  EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  RAG_TOP_K: z.coerce.number().int().positive().default(4),
  RAG_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.3),
  MEMORY_ENABLED: bool.default('true'),
  MEMORY_EXCHANGES: z.coerce.number().int().min(0).max(20).default(3),
  MEMORY_WINDOW_MIN: z.coerce.number().int().positive().default(30),
  MEMORY_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  CHROMIUM_PATH: z.string().optional(),
  TIMEZONE: z.string().default('America/Lima'),
  SUPPORT_HOURS: z.string().default('5-22'),
  REMINDER_HOURS: z.string().default('7-21'),
  OPEN_TICKET_HOURS: z.coerce.number().positive().default(2),
  REMINDER_AFTER_HOURS: z.coerce.number().positive().default(2),
  AUTOCLOSE_AFTER_HOURS: z.coerce.number().positive().default(24),
  DEBOUNCE_SEC: z.coerce.number().min(0).max(60).default(8),
  MAX_RETRIES_BEFORE_ESCALATION: z.coerce.number().int().min(0).default(1),
  ADMIN_PHONES: z.string().default(''),
  REQUIRE_REGISTERED_USERS: bool.default('false'),
  // Pruebas: los admin y técnicos también reciben respuesta del bot sin usar !soporte
  STAFF_COMO_PERSONAL: bool.default('false'),
  // Números a los que el bot NO responde ni observa (ej. el área de TI), separados por coma
  NUMEROS_IGNORADOS: z.string().optional(),
  // Modo observador: grupos donde el bot solo lee y reporta por privado (ids separados por coma)
  GRUPOS_OBSERVADOR: z.string().optional(),
  // Grupos observados SIN restricción de números: ahí se analiza lo que escriba cualquiera (incluido TI). Ej. grupo de pruebas
  GRUPOS_OBSERVADOR_LIBRES: z.string().optional(),
  OBSERVADOR_REPORTAR_A: z.string().optional(),
  OBSERVADOR_ESPERA_SEG: z.coerce.number().int().min(0).default(30),
  // Consultar Oracle para confirmar el "sin finalizar" (activar cuando haya conexión a la BD real)
  OBSERVADOR_VERIFICAR_BD: bool.default('false'),
  DAILY_SUMMARY_TIME: z.string().regex(/^\d{1,2}:\d{2}$/, 'formato HH:MM').or(z.literal('')).default('21:30'),
  ERROR_ALERTS: bool.default('true'),
  KNOWLEDGE_MODE: z.enum(['auto', 'all', 'search']).default('auto'),
  KNOWLEDGE_FULL_MAX_CHARS: z.coerce.number().int().positive().default(60000),
  SHOW_SOURCES: bool.default('false'),
  CONFIRM_STYLE: z.enum(['poll', 'reaction']).default('poll'),
  REAVISO_MINUTOS: z.coerce.number().min(0).default(10),
  REAVISO_MAX: z.coerce.number().int().min(0).max(50).default(6),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: bool.default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  BUSES_EMAIL: z.string().optional(),
  // ---- Oracle 11g (acciones sobre la base de datos) ----
  ORACLE_ENABLED: bool.default('false'),
  ORACLE_USER: z.string().optional(),
  ORACLE_PASSWORD: z.string().optional(),
  ORACLE_CONNECT: z.string().optional(),
  ORACLE_CLIENT_DIR: z.string().optional(),
  ORACLE_POOL_MAX: z.coerce.number().int().min(1).max(10).default(2),
  ORACLE_TIMEOUT_SEC: z.coerce.number().int().positive().default(20),
  ACCIONES_MODO: z.enum(['simulacion', 'real']).default('simulacion'),
  ACCIONES_APROBACION: bool.default('true'),
  ACCIONES_MAX_DIA_POR_PERSONA: z.coerce.number().int().min(1).default(5),
});

export type AppConfig = {
  env: 'development' | 'production' | 'test';
  logLevel: string;
  dataDir: string;
  dbPath: string;
  sessionDir: string;
  commandPrefix: string;
  waHeadless: boolean;
  rateLimit: { max: number; windowMs: number };
  openai: {
    apiKey: string | null;
    model: string;
    timeoutMs: number;
    maxOutputTokens: number;
    temperature: number | undefined;
    dailyTokenLimit: number;
    maxQuestionChars: number;
  };
  drive: {
    credentialsFile: string;
    tokenFile: string;
    folderId: string | null;
    recursive: boolean;
    syncMinutes: number;
    maxFileBytes: number;
  };
  rag: { embeddingModel: string; topK: number; minScore: number };
  memory: { enabled: boolean; exchanges: number; windowMs: number; retentionDays: number };
  chromiumPath: string | null;
  support: {
    timeZone: string;
    hours: { start: number; end: number };
    reminderHours: { start: number; end: number };
    openTicketMs: number;
    reminderAfterMs: number;
    autoCloseAfterMs: number;
    debounceMs: number;
    maxRetries: number;
    adminPhones: string[];
    requireRegistered: boolean;
    staffComoPersonal: boolean;
    dailySummaryTime: string | null;
    errorAlerts: boolean;
    knowledgeMode: 'auto' | 'all' | 'search';
    knowledgeFullMaxChars: number;
    showSources: boolean;
    buttons: 'poll' | 'reaction';
    renotifyEveryMs: number;
    renotifyMax: number;
  };
  email: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; from: string; busesTo: string[] } | null;
  /** null = Oracle desactivado (ORACLE_ENABLED=false). */
  oracle: { user: string; password: string; connectString: string; clientDir: string | null; poolMax: number; callTimeoutMs: number } | null;
  acciones: { modo: 'simulacion' | 'real'; aprobacion: boolean; maxPorDia: number };
  /** null = sin grupos en modo observador. */
  observador: { grupos: string[]; libres: string[]; reportarA: string[]; esperaMs: number; verificarBd: boolean } | null;
  /** Teléfonos (con 51) cuyos mensajes se ignoran en todos lados. */
  numerosIgnorados: string[];
};

/** Teléfonos a formato 51XXXXXXXXX (solo dígitos). */
export function normalizePhone(v: string): string {
  return v.replace(/\D/g, '');
}

const opt = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** Acepta el id o la URL completa de la carpeta (…/folders/<id>). */
export function parseFolderId(v: string | undefined): string | null {
  if (!v || !v.trim()) return null;
  const m = v.match(/folders\/([A-Za-z0-9_-]+)/);
  return (m ? m[1] : v.trim()) || null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuración inválida en .env → ${issues}`);
  }
  const c = parsed.data;
  const dataDir = path.resolve(c.DATA_DIR);
  return {
    env: c.NODE_ENV,
    logLevel: c.LOG_LEVEL,
    dataDir,
    dbPath: path.join(dataDir, 'bot.db'),
    sessionDir: path.join(dataDir, 'session'),
    commandPrefix: c.COMMAND_PREFIX,
    waHeadless: c.WA_HEADLESS ?? true,
    rateLimit: { max: c.RATE_LIMIT_MAX, windowMs: c.RATE_LIMIT_WINDOW_SEC * 1000 },
    openai: {
      apiKey: c.OPENAI_API_KEY?.trim() ? c.OPENAI_API_KEY.trim() : null,
      model: c.OPENAI_MODEL,
      timeoutMs: c.OPENAI_TIMEOUT_SEC * 1000,
      maxOutputTokens: c.OPENAI_MAX_OUTPUT_TOKENS,
      temperature: c.OPENAI_TEMPERATURE,
      dailyTokenLimit: c.AI_DAILY_TOKEN_LIMIT,
      maxQuestionChars: c.AI_MAX_QUESTION_CHARS,
    },
    drive: {
      credentialsFile: path.resolve(opt(c.GOOGLE_CREDENTIALS_FILE) ?? path.join(dataDir, 'google-credentials.json')),
      tokenFile: path.join(dataDir, 'google-token.json'),
      folderId: parseFolderId(c.DRIVE_FOLDER_ID),
      recursive: c.DRIVE_RECURSIVE ?? true,
      syncMinutes: c.DRIVE_SYNC_MINUTES,
      maxFileBytes: Math.round(c.DRIVE_MAX_FILE_MB * 1024 * 1024),
    },
    rag: { embeddingModel: c.EMBEDDING_MODEL, topK: c.RAG_TOP_K, minScore: c.RAG_MIN_SCORE },
    memory: {
      enabled: (c.MEMORY_ENABLED ?? true) && c.MEMORY_EXCHANGES > 0,
      exchanges: c.MEMORY_EXCHANGES,
      windowMs: c.MEMORY_WINDOW_MIN * 60_000,
      retentionDays: c.MEMORY_RETENTION_DAYS,
    },
    chromiumPath: opt(c.CHROMIUM_PATH) ?? null,
    support: {
      timeZone: c.TIMEZONE,
      hours: parseHourRange(c.SUPPORT_HOURS),
      reminderHours: parseHourRange(c.REMINDER_HOURS),
      openTicketMs: c.OPEN_TICKET_HOURS * 3_600_000,
      reminderAfterMs: c.REMINDER_AFTER_HOURS * 3_600_000,
      autoCloseAfterMs: c.AUTOCLOSE_AFTER_HOURS * 3_600_000,
      debounceMs: c.DEBOUNCE_SEC * 1000,
      maxRetries: c.MAX_RETRIES_BEFORE_ESCALATION,
      adminPhones: c.ADMIN_PHONES.split(/[,;]+/).map(normalizePhone).filter(Boolean),
      requireRegistered: c.REQUIRE_REGISTERED_USERS ?? false,
      staffComoPersonal: c.STAFF_COMO_PERSONAL ?? false,
      dailySummaryTime: c.DAILY_SUMMARY_TIME || null,
      errorAlerts: c.ERROR_ALERTS ?? true,
      knowledgeMode: c.KNOWLEDGE_MODE,
      knowledgeFullMaxChars: c.KNOWLEDGE_FULL_MAX_CHARS,
      showSources: c.SHOW_SOURCES ?? false,
      buttons: c.CONFIRM_STYLE,
      renotifyEveryMs: c.REAVISO_MINUTOS * 60_000,
      renotifyMax: c.REAVISO_MAX,
    },
    email: opt(c.SMTP_HOST)
      ? {
          host: opt(c.SMTP_HOST)!,
          port: c.SMTP_PORT,
          secure: c.SMTP_SECURE ?? false,
          user: opt(c.SMTP_USER) ?? null,
          pass: opt(c.SMTP_PASS) ?? null,
          from: opt(c.SMTP_FROM) ?? opt(c.SMTP_USER) ?? 'soporte-ti-bot',
          busesTo: (c.BUSES_EMAIL ?? '').split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean),
        }
      : null,
    oracle: c.ORACLE_ENABLED ? oracleConfig(c) : null,
    acciones: { modo: c.ACCIONES_MODO, aprobacion: c.ACCIONES_APROBACION ?? true, maxPorDia: c.ACCIONES_MAX_DIA_POR_PERSONA },
    observador: observadorConfig(c),
    numerosIgnorados: listaTelefonos(opt(c.NUMEROS_IGNORADOS)),
  };
}

/** "975 357 248, 51942545862" → ["51975357248", "51942545862"] */
export function listaTelefonos(v: string | undefined | null): string[] {
  return [...new Set((v ?? '').split(/[,;\n]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean).map((p) => (p.length === 9 ? `51${p}` : p)))];
}

function observadorConfig(c: z.infer<typeof schema>) {
  const ids = (v: string | undefined) => (opt(v) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const libres = ids(c.GRUPOS_OBSERVADOR_LIBRES);
  const grupos = [...new Set([...ids(c.GRUPOS_OBSERVADOR), ...libres])];
  if (!grupos.length) return null;
  const reportar = (opt(c.OBSERVADOR_REPORTAR_A) ?? opt(c.ADMIN_PHONES) ?? '').split(',').map((s) => s.replace(/\D/g, '')).filter(Boolean)
    .map((p) => (p.length === 9 ? `51${p}` : p));
  if (!reportar.length) throw new Error('Configuración inválida en .env → GRUPOS_OBSERVADOR / GRUPOS_OBSERVADOR_LIBRES necesita OBSERVADOR_REPORTAR_A (o ADMIN_PHONES)');
  return { grupos, libres, reportarA: reportar, esperaMs: c.OBSERVADOR_ESPERA_SEG * 1000, verificarBd: c.OBSERVADOR_VERIFICAR_BD };
}

function oracleConfig(c: z.infer<typeof schema>) {
  const faltan = (['ORACLE_USER', 'ORACLE_PASSWORD', 'ORACLE_CONNECT'] as const).filter((k) => !opt(c[k]));
  if (faltan.length) throw new Error(`Configuración inválida en .env → ORACLE_ENABLED=true pero faltan: ${faltan.join(', ')}`);
  return {
    user: opt(c.ORACLE_USER)!,
    password: c.ORACLE_PASSWORD!,
    connectString: opt(c.ORACLE_CONNECT)!,
    clientDir: opt(c.ORACLE_CLIENT_DIR) ?? null,
    poolMax: c.ORACLE_POOL_MAX,
    callTimeoutMs: c.ORACLE_TIMEOUT_SEC * 1000,
  };
}
