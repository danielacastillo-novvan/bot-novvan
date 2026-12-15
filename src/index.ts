import { loadConfig } from './config';
import { openDatabase } from './database';
import { Repos } from './database/repositories';
import { CommandRouter } from './commands/router';
import { ayuda } from './commands/handlers/ayuda';
import { ticketCommands } from './commands/handlers/tickets';
import { RateLimiter } from './utils/rateLimiter';
import { logger } from './utils/logger';
import { WhatsAppService } from './whatsapp/client';
import { AiService, SETTING_KEYS } from './ai/aiService';
import { OpenAiLlmClient } from './ai/openaiClient';
import { DEFAULT_SYSTEM_PROMPT } from './ai/prompts';
import { createKnowledge } from './google-drive';
import { DocsKnowledge } from './knowledge/provider';
import { ConversationMemory } from './memory/conversationMemory';
import { Alerter } from './notify/alerts';
import { SmtpMailer } from './notify/email';
import { TicketRepo } from './tickets/repo';
import { TicketService } from './tickets/service';
import { CATALOGO, validarCatalogo } from './bd/catalogo';
import { OracleBd } from './bd/oracle';
import { AccionRepo } from './bd/repo';
import { AccionesService } from './bd/service';
import { accionesCommands } from './commands/handlers/acciones';
import { ObservacionRepo } from './observador/repo';
import { ObservadorService } from './observador/service';

async function main() {
  const cfg = loadConfig();
  const db = openDatabase(cfg.dbPath);
  const repos = new Repos(db);
  repos.pruneProcessed();

  const wa = new WhatsAppService({ sessionDir: cfg.sessionDir, headless: cfg.waHeadless, executablePath: cfg.chromiumPath });
  const alerter = new Alerter((phone, text) => wa.sendDirect(phone, text), cfg.support.adminPhones, { enabled: cfg.support.errorAlerts });

  // ---- memoria de conversación ----
  const memory = cfg.memory.enabled
    ? new ConversationMemory(db, { exchanges: cfg.memory.exchanges, windowMs: cfg.memory.windowMs, retentionDays: cfg.memory.retentionDays })
    : null;
  if (memory) {
    const prune = () => { const n = memory.prune(); if (n) logger.info({ borrados: n }, 'Historial antiguo eliminado'); };
    prune();
    setInterval(prune, 6 * 3_600_000).unref();
  }

  // ---- Oracle (acciones sobre la base de datos) ----
  const erroresCatalogo = validarCatalogo(CATALOGO);
  if (erroresCatalogo.length) throw new Error(`Catálogo de acciones (src/bd/catalogo.ts) inválido: ${erroresCatalogo.join('; ')}`);
  const oracle = cfg.oracle ? new OracleBd(cfg.oracle) : null;
  let acciones: AccionesService | null = null;
  let observador: ObservadorService | null = null;

  // ---- IA + documentación + tickets ----
  let tickets: TicketService | null = null;
  if (cfg.openai.apiKey) {
    const ai = new AiService(new OpenAiLlmClient(cfg.openai.apiKey), repos, {
      model: cfg.openai.model,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      maxOutputTokens: cfg.openai.maxOutputTokens,
      temperature: cfg.openai.temperature,
      timeoutMs: cfg.openai.timeoutMs,
      dailyTokenLimit: cfg.openai.dailyTokenLimit,
      maxQuestionChars: cfg.openai.maxQuestionChars,
    });
    const knowledge = createKnowledge(cfg, db, repos);
    const docs = new DocsKnowledge(knowledge.store, knowledge.retriever, { mode: cfg.support.knowledgeMode, fullMaxChars: cfg.support.knowledgeFullMaxChars });
    const mailer = cfg.email ? new SmtpMailer(cfg.email) : null;
    if (cfg.observador) {
      observador = new ObservadorService({
        ai, bd: oracle, repo: new ObservacionRepo(db), messenger: wa, marcar: (id) => repos.markProcessed(id),
        fichas: (texto, who) => docs.fichas(texto, who),
        embedder: knowledge.embedder,
        opts: { ...cfg.observador, timeZone: cfg.support.timeZone },
      });
      logger.info({ grupos: cfg.observador.grupos, sinRestriccion: cfg.observador.libres, reportarA: cfg.observador.reportarA.map((p) => `***${p.slice(-3)}`), verificarBd: cfg.observador.verificarBd && !!oracle }, 'Modo observador activo (en esos grupos el bot no responde)');
    }
    const listas = CATALOGO.filter((a) => a.lista);
    if (oracle && listas.length) {
      const ticketRepo = new TicketRepo(db);
      acciones = new AccionesService({
        catalogo: CATALOGO, bd: oracle, repo: new AccionRepo(db), tickets: ticketRepo, messenger: wa, ai, alerter,
        opts: { ...cfg.acciones, adminPhones: cfg.support.adminPhones, prefix: cfg.commandPrefix, timeZone: cfg.support.timeZone },
      });
      logger.info({ acciones: listas.map((a) => a.id), modo: cfg.acciones.modo, aprobacion: cfg.acciones.aprobacion }, 'Acciones sobre Oracle activas');
      if (cfg.acciones.modo === 'simulacion') logger.warn('ACCIONES_MODO=simulacion: las correcciones se prueban pero NO se guardan en Oracle');
    } else if (oracle) {
      logger.warn('Oracle configurado, pero ninguna acción tiene lista: true en src/bd/catalogo.ts');
    } else if (listas.length) {
      logger.warn('Hay acciones con lista: true pero ORACLE_ENABLED=false: esas consultas seguirán yendo a las fichas de Drive');
    }

    tickets = new TicketService({
      repo: new TicketRepo(db),
      repos,
      acciones,
      ai: Object.assign(ai, { systemPromptOverride: () => repos.getSetting(SETTING_KEYS.systemPrompt) }),
      knowledge: docs,
      memory,
      messenger: wa,
      mailer,
      alerter,
      opts: {
        ...cfg.support,
        prefix: cfg.commandPrefix,
        busesEmails: cfg.email?.busesTo ?? [],
      },
    });
    logger.info({ modelo: ai.settings().model, documentacion: cfg.support.knowledgeMode }, 'IA lista (OpenAI)');
    if (!cfg.support.adminPhones.length) logger.warn('ADMIN_PHONES vacío: no se enviarán el resumen diario ni los avisos de error');
    if (!mailer) logger.warn('SMTP no configurado: las derivaciones a Buses no enviarán correo');

    const st = knowledge.store.stats();
    if (knowledge.sync) {
      const sync = knowledge.sync;
      const run = (force = false) =>
        sync.sync(force)
          .then((r) => logger.info({ carpeta: r.carpeta, archivos: r.archivos, nuevos: r.nuevos, actualizados: r.actualizados, eliminados: r.eliminados, errores: r.errores.length }, 'Drive sincronizado'))
          .catch((e) => { repos.logError('drive_sync', e); logger.error({ err: e?.message }, 'Error al sincronizar Drive (se reintentará)'); void alerter.alert('Google Drive', e?.message ?? String(e)); });
      // si los documentos se indexaron con una versión anterior (sin texto completo), reindexa una vez
      void run(knowledge.store.missingContent());
      if (cfg.drive.syncMinutes > 0) setInterval(() => void run(), cfg.drive.syncMinutes * 60_000).unref();
      logger.info({ documentos: st.indexados, fragmentos: st.fragmentos, cadaMin: cfg.drive.syncMinutes }, 'Google Drive conectado');
    } else {
      logger.warn({ estado: knowledge.state, documentosIndexados: st.indexados }, `Google Drive no conectado. ${knowledge.hint}`);
    }
  } else {
    logger.warn('OPENAI_API_KEY vacío en .env: !soporte responderá que la IA no está configurada');
  }

  const commands = [...ticketCommands(tickets, memory ? (g, u) => memory.reset(g, u) : null), ...accionesCommands(acciones), ayuda];
  const router = new CommandRouter(
    repos, new RateLimiter(cfg.rateLimit.max, cfg.rateLimit.windowMs), commands, cfg.commandPrefix,
    tickets ? (m) => tickets!.handlePlain(m) : null,
    tickets ? (m) => tickets!.isStaff(m.senderId) : null,   // comandos "!" solo para administradores y técnicos
  );

  // ---- WhatsApp ----
  wa.on('groups', (groups) => {
    for (const g of groups) repos.upsertGroup(g.id, g.name, g.participants);
    const rows = repos.listGroups();
    const lista = rows.map((g) => `${g.authorized ? '[AUTORIZADO]' : '[ -- ]'} ${g.name}  ->  ${g.id}`).join('\n');
    logger.info(`Grupos encontrados (${rows.length}):\n${lista}\n\nPara autorizar uno, en otra ventana: npm run grupos -- autorizar <id>`);
  });
  const ignorados = new Set(cfg.numerosIgnorados);
  if (ignorados.size) logger.info({ cantidad: ignorados.size }, 'Números ignorados configurados (NUMEROS_IGNORADOS)');
  const reportarA = new Set(cfg.observador?.reportarA ?? []);
  const gruposLibres = new Set(cfg.observador?.libres ?? []);
  wa.on('message', async (m) => {
    // Números ignorados (ej. área de TI): ni respuesta, ni ticket, ni visto, ni modo observador
    // en los grupos "libres" (ej. de pruebas) no hay restricción de números: se analiza a todos
    if (ignorados.size && !m.fromMe && !(m.isGroup && gruposLibres.has(m.chatId))) {
      const phone = await wa.resolvePhone(m.senderId).catch(() => null);
      if (phone && ignorados.has(phone) && !(reportarA.has(phone) && !m.isGroup)) {
        // en el grupo observado, lo que escribe TI se guarda en silencio como posible respuesta a un caso (aprendizaje)
        if (observador && m.isGroup && observador.esGrupo(m.chatId)) {
          if (observador.recibirTI(m) === 'observado') logger.debug({ grupo: m.groupName, de: m.senderName }, 'Respuesta de TI observada');
          return;
        }
        logger.info({ grupo: m.groupName ?? 'privado', de: m.senderName, tel: `***${phone.slice(-3)}` }, 'Mensaje ignorado (número en lista)');
        return;
      }
    }
    // Modo observador: en esos grupos el bot solo lee y reporta por privado
    if (observador && m.isGroup && observador.esGrupo(m.chatId)) {
      if (observador.recibir(m) === 'observado') logger.debug({ grupo: m.groupName, de: m.senderName }, 'Mensaje observado');
      return;
    }
    if (observador && !m.isGroup && (await observador.manejarPrivado(m).catch(() => false))) {
      logger.info({ de: m.senderName }, 'Respuesta al modo observador');
      return;
    }
    const result = await router.route(m).catch((e) => { repos.logError('router', e); return 'error'; });
    if (result !== 'ignored') logger.info({ resultado: result, grupo: m.groupName, de: m.senderName }, 'Mensaje atendido');
  });
  wa.on('reaction', (r) => {
    tickets?.handleReaction(r).catch((e) => { repos.logError('reaccion', e); logger.error({ err: e }, 'Error con reacción'); });
  });
  wa.on('vote', (v) => {
    tickets?.handleVote(v).catch((e) => { repos.logError('encuesta', e); logger.error({ err: e }, 'Error con voto de encuesta'); });
  });
  let wasReady = false;
  wa.on('state', (s) => {
    if (s === 'ready' && wasReady) void alerter.notifyAdmins('✅ El bot de soporte volvió a conectarse a WhatsApp.');
    if (s === 'ready') wasReady = true;
  });

  // ---- tareas programadas: seguimiento, cierre automático, aviso a técnicos, resumen diario ----
  if (tickets) {
    const t = tickets;
    setInterval(() => {
      if (wa.getState() !== 'ready') return;
      t.tick().catch((e) => { repos.logError('tareas', e); logger.error({ err: e }, 'Error en tareas programadas'); });
    }, 60_000).unref();
  }

  const shutdown = async () => {
    logger.info('Cerrando…');
    await wa.stop();
    await oracle?.cerrar();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  logger.info('Iniciando WhatsApp (la primera vez aparecerá un QR)…');
  await wa.start();
}

main().catch((e) => {
  logger.fatal({ err: e }, 'El bot no pudo iniciar');
  process.exit(1);
});
