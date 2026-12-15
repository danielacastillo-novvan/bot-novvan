import type { AiService } from '../ai/aiService';
import type { AccionesService } from '../bd/service';
import { AiError } from '../ai/types';
import type { Repos } from '../database/repositories';
import type { KnowledgeProvider } from '../knowledge/provider';
import type { ConversationMemory } from '../memory/conversationMemory';
import type { Alerter } from '../notify/alerts';
import type { Mailer } from '../notify/email';
import { logger } from '../utils/logger';
import { formatHour, inHourRange, startOfLocalDayIso, zonedParts } from '../utils/time';
import { mentionTag, type IncomingMessage, type IncomingReaction, type IncomingVote, type Messenger } from '../whatsapp/types';
import { AGENT_SCHEMA, buildAgentInput, buildInstructions, CAT_SYSTEM_PROMPT, CATS, matchCat, sanitizeOutput, type AgentOutput } from './agent';
import { ESTADOS_CERRADOS, type BotMessageKind, type Technician, type Ticket, type TicketRepo } from './repo';

export interface SupportOptions {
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
  /** Pruebas: admin y técnicos son atendidos como personal del CAT. */
  staffComoPersonal?: boolean;
  dailySummaryTime: string | null;
  showSources: boolean;
  /** Reaviso a técnicos mientras nadie tome el caso (0 = apagado). */
  renotifyEveryMs?: number;
  renotifyMax?: number;
  prefix: string;
  busesEmails: string[];
  /** poll = encuestas de pedido de atención */
  buttons?: 'poll' | 'reaction';
}

export interface TicketDeps {
  repo: TicketRepo;
  repos: Repos;
  ai: Pick<AiService, 'askStructured'> & { systemPromptOverride?: () => string | null };
  knowledge: KnowledgeProvider;
  memory: ConversationMemory | null;
  messenger: Messenger;
  mailer: Mailer | null;
  alerter: Alerter | null;
  opts: SupportOptions;
  now?: () => Date;
  /** Trámites que se resuelven en Oracle (tapeo fallido, etc.); null = desactivado. */
  acciones?: AccionesService | null;
}

interface Pending {
  groupId: string;
  userId: string;
  userName: string | null;
  firstMsg: IncomingMessage;
  texts: string[];
  forcedTicketId: number | null;
  timer: NodeJS.Timeout | null;
  startedAt: number;
  done: Promise<void>;
  resolve: () => void;
}

const YES = /^\s*(s[ií]+(?=$|[\s,.!¡]|$)|sip\b|ya\b|listo|resuelto|solucionado|funcion[oó]|ya funciona|👍|✅|👌)/i;
const NO = /^\s*(no\b|nop\b|sigue|persiste|igual|todav[ií]a no|a[uú]n no|👎|❌)/i;
const GOOD = /^\s*(buena|bien|excelente|👍|❤️|🙌)/i;
const BAD = /^\s*(mala|mal\b|p[eé]sima|👎)/i;
/** Mensajes que no son consultas: agradecimientos, confirmaciones sueltas, saludos generales. */
const TRIVIAL_WORDS = new Set([
  'ok', 'okey', 'oki', 'okay', 'vale', 'listo', 'gracias', 'muchas', 'mil', 'grax', 'thanks', 'perfecto', 'genial', 'excelente',
  'de', 'acuerdo', 'entendido', 'recibido', 'ya', 'si', 'no', 'bueno', 'buenisimo', 'chevere', 'super', 'dale', 'igualmente',
  'saludos', 'hola', 'buenos', 'buenas', 'buen', 'dia', 'dias', 'tardes', 'noches', 'a', 'todos', 'todas', 'companeros', 'equipo',
  'colegas', 'que', 'tal', 'tengan', 'excelente', 'jaja', 'jajaja', 'xd',
]);

export function isTrivialMessage(text: string): boolean {
  const tokens = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return tokens.length === 0 || (tokens.length <= 6 && tokens.every((t) => TRIVIAL_WORDS.has(t)));
}

const YES_EMOJI = new Set(['👍', '✅', '👌', '🙌', '💯', '👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿']);
const NO_EMOJI = new Set(['👎', '❌', '👎🏻', '👎🏼', '👎🏽', '👎🏾', '👎🏿']);
const GOOD_EMOJI = new Set([...YES_EMOJI, '❤️', '😊', '😀', '🙏']);

// Mismos textos que los botones de n8n
const CONFIRM_Q = '¿Se resolvió tu problema?';
const OPT_YES = 'Sí, se resolvió';
const OPT_NO = 'No, sigue igual';
const RATE_Q = '¿Cómo te pareció la atención?';
const OPT_GOOD = '👍 Buena';
const OPT_BAD = '👎 Mala';
const TECH_TAKE = 'Tomar caso';
const TECH_DONE = 'Resuelto';
const CONFIRM_HINT = '¿Se resolvió tu problema? Reacciona 👍 a este mensaje si se resolvió o 👎 si sigue igual.';
const RATE_HINT = '¿Cómo te pareció la atención? Reacciona 👍 (buena) o 👎 (mala) a este mensaje.';
const BUSY = 'Estoy atendiendo muchas consultas en este momento 🙏 Escríbeme de nuevo en un minuto, por favor.';

/**
 * Lógica del Chatbot CAT (equivalente al flujo de n8n), adaptada a un grupo de WhatsApp:
 * los botones se reemplazan por reacciones 👍/👎, respuestas citadas y comandos.
 */
export class TicketService {
  private pending = new Map<string, Pending>();

  constructor(private readonly d: TicketDeps) {
    d.acciones?.conectar(
      (t, resumen, mensaje, replyTo) => this.escalate(t, 'TI', resumen, mensaje, replyTo),
      (t, texto, replyTo) => this.responderConConfirmacion(t, texto, replyTo),
    );
  }

  private now() { return (this.d.now ?? (() => new Date()))(); }
  private get o() { return this.d.opts; }
  private lima() { return zonedParts(this.now(), this.o.timeZone); }

  isAdmin(phone: string | null) { return !!phone && this.o.adminPhones.includes(phone); }

  /** Administradores y técnicos: pueden usar comandos y sus mensajes en el grupo no abren tickets. */
  async isStaff(waId: string): Promise<boolean> {
    const phone = await this.d.messenger.resolvePhone(waId);
    return this.isAdmin(phone) || !!this.d.repo.technician(phone);
  }

  // =====================================================================
  // Consultas (!soporte) — juntar mensajes seguidos, como "Esperar más mensajes" en n8n
  // =====================================================================

  enqueueQuery(msg: IncomingMessage, text: string, forcedTicketId: number | null = null): Promise<void> {
    const key = `${msg.chatId}|${msg.senderId}`;
    const existing = this.pending.get(key);
    if (existing) {
      existing.texts.push(text);
      this.restartTimer(key, existing);
      return existing.done;
    }
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const p: Pending = {
      groupId: msg.chatId, userId: msg.senderId, userName: msg.senderName, firstMsg: msg,
      texts: [text], forcedTicketId, timer: null, startedAt: Date.now(), done, resolve,
    };
    this.pending.set(key, p);
    void msg.react('📝');
    const stopTyping = this.keepTyping(msg.chatId);
    void done.finally(stopTyping);
    this.restartTimer(key, p);
    return done;
  }

  /** "escribiendo…" mientras se prepara la respuesta (WhatsApp lo apaga solo a los ~25 s). */
  private keepTyping(chatId: string): () => void {
    void this.d.messenger.typing(chatId);
    const iv = setInterval(() => void this.d.messenger.typing(chatId), 20_000);
    const max = setTimeout(() => clearInterval(iv), 150_000);
    iv.unref?.();
    max.unref?.();
    return () => { clearInterval(iv); clearTimeout(max); };
  }

  /** Texto + "botones" (encuesta), ambos ligados al ticket. */
  private async sendWithButtons(ticket: Ticket, text: string, kind: BotMessageKind, question: string, options: string[],
    opts: { quotedId?: string | null; mentions?: string[]; chatId?: string } = {}) {
    const chatId = opts.chatId ?? ticket.group_id;
    const usePoll = (this.o.buttons ?? 'poll') === 'poll';
    const hint = kind === 'confirmar' ? CONFIRM_HINT : kind === 'calificar' ? RATE_HINT : '';
    const body = usePoll || !hint ? text : `${text}\n\n${hint}`;
    const sent = await this.d.messenger.sendToChat(chatId, body, { quotedId: opts.quotedId, mentions: opts.mentions });
    if (sent) this.d.repo.linkBotMessage(sent.shortId, ticket.id, kind, chatId);
    if (!usePoll) return;
    const poll = await this.d.messenger.sendPoll(chatId, question, options);
    if (poll) this.d.repo.linkBotMessage(poll.shortId, ticket.id, kind, chatId);
    else if (hint) await this.d.messenger.sendToChat(chatId, hint).then((h) => h && this.d.repo.linkBotMessage(h.shortId, ticket.id, kind, chatId));
  }

  private restartTimer(key: string, p: Pending) {
    if (p.timer) clearTimeout(p.timer);
    const elapsed = Date.now() - p.startedAt;
    const wait = Math.max(0, Math.min(this.o.debounceMs, 30_000 - elapsed));
    const fire = () => {
      this.pending.delete(key);
      this.processQuery(p).catch((e) => this.fail('consulta', e, p.groupId, p.firstMsg.id)).finally(p.resolve);
    };
    if (wait === 0 && this.o.debounceMs === 0) queueMicrotask(fire);
    else p.timer = setTimeout(fire, wait);
  }

  private async processQuery(p: Pending) {
    const text = p.texts.map((t) => t.trim()).filter(Boolean).join('\n');
    if (!text) return;
    const phone = await this.d.messenger.resolvePhone(p.userId);
    const user = this.d.repo.catUser(phone, p.userId);
    if (this.o.requireRegistered && !user?.registered && !this.isAdmin(phone)) {
      await this.d.messenger.sendToChat(p.groupId,
        'Hola 👋 Este es el soporte de TI para el personal de los CAT y tu número no está registrado. Si eres personal de un CAT, pide a TI que te registre.',
        { quotedId: p.firstMsg.id });
      return;
    }

    let ticket: Ticket | null = p.forcedTicketId ? this.d.repo.get(p.forcedTicketId) : null;
    if (ticket && ESTADOS_CERRADOS.includes(ticket.estado)) ticket = null;
    if (!ticket) {
      const since = new Date(this.now().getTime() - this.o.openTicketMs).toISOString();
      ticket = this.d.repo.findOpen(p.groupId, p.userId, since);
    }
    if (ticket) ticket = this.d.repo.appendText(ticket.id, text);
    else {
      ticket = this.d.repo.create({
        groupId: p.groupId, userId: p.userId, userPhone: phone, userName: p.userName ?? user?.name ?? null,
        cat: user?.cat ?? null, texto: text, mensajeIdOrigen: p.firstMsg.id,
      });
    }
    // Trámites de base de datos (ej. tapeo fallido): van directo a Oracle, sin buscar en Drive
    if (this.d.acciones && (await this.d.acciones.manejar(ticket, text, p.firstMsg.id))) return;
    await this.runAgent(ticket, text, p.firstMsg.id);
  }

  /** Llama al agente con todas las fichas y aplica su decisión. */
  private async runAgent(ticket: Ticket, contenido: string, replyTo: string | null) {
    const stopTyping = this.keepTyping(ticket.group_id);
    try {
      await this.runAgentInner(ticket, contenido, replyTo);
    } finally {
      stopTyping();
    }
  }

  private async runAgentInner(ticket: Ticket, contenido: string, replyTo: string | null) {
    const who = { groupId: ticket.group_id, userId: ticket.user_id };
    const fichas = await this.d.knowledge.fichas(ticket.texto_original, who).catch((e) => {
      logger.warn({ err: (e as Error).message }, 'No se pudo leer la documentación');
      return { text: '', sources: [] as string[] };
    });
    const template = this.d.ai.systemPromptOverride?.() || CAT_SYSTEM_PROMPT;
    const lima = this.lima();
    let out: AgentOutput;
    try {
      const raw = await this.d.ai.askStructured<Partial<AgentOutput>>({
        instructions: buildInstructions(template, fichas.text),
        content: buildAgentInput({ codigo: ticket.codigo, cat: ticket.cat, fechaLima: `${lima.date} ${lima.hhmm}`, contenido }),
        history: this.d.memory?.history(ticket.group_id, ticket.user_id) ?? [],
        groupId: ticket.group_id,
        userId: ticket.user_id,
        schema: AGENT_SCHEMA,
      });
      out = sanitizeOutput(raw);
    } catch (e) {
      const err = e instanceof AiError ? e : null;
      const busy = !err || ['rate_limit', 'timeout', 'connection', 'server', 'bad_output', 'unknown'].includes(err.code);
      await this.d.messenger.sendToChat(ticket.group_id, busy ? BUSY : `⚠️ ${err!.userMessage}`, { quotedId: replyTo });
      if (err && ['auth', 'quota', 'model', 'budget'].includes(err.code)) void this.d.alerter?.alert(`IA (${err.code})`, err.message);
      return;
    }

    this.d.memory?.append(ticket.group_id, ticket.user_id, contenido, out.respuesta);

    const cat = matchCat(out.cat_detectado);
    if (cat && cat !== ticket.cat) {
      ticket = this.d.repo.update(ticket.id, { cat });
      this.d.repo.upsertCatUser({ key: ticket.user_phone ?? ticket.user_id, name: ticket.user_name, cat });
    }
    if (out.sin_ficha) this.d.repo.addUnanswered(ticket.id, ticket.cat, contenido);

    if (out.accion === 'derivar_ti' || out.accion === 'derivar_buses') {
      const area = out.accion === 'derivar_buses' ? 'Buses' : 'TI';
      ticket = this.d.repo.update(ticket.id, { categoria: out.categoria, ficha_usada: out.ficha_usada });
      await this.escalate(ticket, area, out.resumen_caso || ticket.texto_original, out.respuesta, replyTo);
      return;
    }

    ticket = this.d.repo.update(ticket.id, {
      respuesta_bot: out.respuesta,
      categoria: out.categoria,
      ficha_usada: out.ficha_usada,
      estado: out.accion === 'responder' ? 'En atención' : 'Abierto',
      fecha_respuesta_bot: this.now().toISOString(),
      recordatorio_enviado: 0,
    });
    let body = out.respuesta;
    if (this.o.showSources && fichas.sources.length) body += `\n\n📄 _Fuente: ${fichas.sources.join(' · ')}_`;
    else if (this.o.showSources && out.ficha_usada) body += `\n\n📄 _Fuente: ${out.ficha_usada}_`;
    if (out.accion === 'responder') await this.sendWithButtons(ticket, body, 'confirmar', CONFIRM_Q, [OPT_YES, OPT_NO], { quotedId: replyTo });
    else await this.sendLinked(ticket, body, 'datos', { quotedId: replyTo });
  }

  /** Respuesta "final" del bot: ticket En atención + "¿se resolvió?" (igual que con las fichas). */
  private async responderConConfirmacion(ticket: Ticket, texto: string, replyTo: string | null) {
    ticket = this.d.repo.update(ticket.id, {
      respuesta_bot: texto, estado: 'En atención', fecha_respuesta_bot: this.now().toISOString(), recordatorio_enviado: 0,
    });
    await this.sendWithButtons(ticket, texto, 'confirmar', CONFIRM_Q, [OPT_YES, OPT_NO], { quotedId: replyTo });
  }

  private async sendLinked(ticket: Ticket, text: string, kind: BotMessageKind, opts: { quotedId?: string | null; mentions?: string[] } = {}) {
    const sent = await this.d.messenger.sendToChat(ticket.group_id, text, opts);
    if (sent) this.d.repo.linkBotMessage(sent.shortId, ticket.id, kind, ticket.group_id);
    return sent;
  }

  // =====================================================================
  // Derivación a TI / Buses
  // =====================================================================

  private async escalate(ticket: Ticket, area: 'TI' | 'Buses', resumen: string, mensajeUsuario: string, replyTo: string | null) {
    const inHours = inHourRange(this.lima().hour, this.o.hours);
    ticket = this.d.repo.update(ticket.id, {
      estado: area === 'Buses' ? 'Derivado a Buses' : 'Derivado a TI',
      derivado_a: area,
      resumen_derivacion: resumen,
      respuesta_bot: mensajeUsuario,
      notas: inHours ? undefined : 'Registrado fuera del horario de soporte; pendiente para el siguiente turno',
    });
    if (inHours) {
      await this.d.messenger.sendToChat(ticket.group_id,
        `${mensajeUsuario}\n\nTicket *${ticket.codigo}* derivado a ${area}. Un técnico se comunicará contigo.`, { quotedId: replyTo });
      await this.notifyTechnicians(ticket);
    } else {
      await this.d.messenger.sendToChat(ticket.group_id,
        `Estamos fuera del horario de soporte (${formatHour(this.o.hours.start)} a ${formatHour(this.o.hours.end)}). Registré tu caso *${ticket.codigo}* y será atendido en el siguiente turno.`,
        { quotedId: replyTo });
    }
  }

  /** Avisa por privado a los técnicos del área (y correo si es Buses). */
  async notifyTechnicians(ticket: Ticket, reminder: { n: number; max: number } | null = null) {
    const area = ticket.derivado_a ?? 'TI';
    const techs = this.d.repo.technicians(area);
    const group = this.d.repos.groupName(ticket.group_id) ?? 'grupo de soporte';
    const header = reminder
      ? `🔔 Recordatorio ${reminder.n}/${reminder.max}: el caso *${ticket.codigo}* (${area}) sigue sin tomar.`
      : `🚨 Caso derivado *${ticket.codigo}* (${area})`;
    const text =
      `${header}\nCAT: ${ticket.cat || 'no indicado'}\n` +
      `Reporta: ${ticket.user_name ?? 'sin nombre'}${ticket.user_phone ? ` (+${ticket.user_phone})` : ''}\nGrupo: ${group}\n\n` +
      `${(ticket.resumen_derivacion ?? ticket.texto_original).slice(0, 900)}\n\n` +
      `Toca *${TECH_TAKE}* o *${TECH_DONE}* en la encuesta (o escribe *${this.o.prefix}tomar ${ticket.codigo}* / *${this.o.prefix}resuelto ${ticket.codigo}*).`;
    let sentAny = false;
    for (const t of techs) {
      const sent = await this.d.messenger.sendDirect(t.phone, text);
      if (!sent) continue;
      sentAny = true;
      const chatId = sent.id.match(/^(?:true|false)_([^_]+)_/)?.[1] ?? `${t.phone}@c.us`;
      this.d.repo.linkBotMessage(sent.shortId, ticket.id, 'tecnico', chatId);
      const poll = await this.d.messenger.sendPoll(chatId, `Caso ${ticket.codigo} (${area})`, [TECH_TAKE, TECH_DONE]);
      if (poll) this.d.repo.linkBotMessage(poll.shortId, ticket.id, 'tecnico', chatId);
    }
    if (reminder) {
      this.d.repo.update(ticket.id, { reavisos: reminder.n, ultimo_aviso: this.now().toISOString() });
      return;
    }
    if (!techs.length) void this.d.alerter?.alert(`Sin técnicos de ${area}`, `No hay técnicos de ${area} registrados para el caso ${ticket.codigo}. Agrega uno con:\n\`\`\`npm run tecnicos -- agregar 51XXXXXXXXX "Nombre" ${area}\`\`\``);
    else if (!sentAny) void this.d.alerter?.alert(`Aviso a técnicos de ${area}`, `No se pudo avisar a los técnicos del caso ${ticket.codigo}.`);

    if (area === 'Buses' && this.d.mailer && this.o.busesEmails.length) {
      await this.d.mailer
        .send(this.o.busesEmails, `[CAT] Caso ${ticket.codigo} - posible cobro indebido`, `CAT: ${ticket.cat || 'no indicado'}\n\n${ticket.resumen_derivacion ?? ticket.texto_original}`)
        .catch((e) => { this.d.repos.logError('correo_buses', e); void this.d.alerter?.alert('Correo a Buses', (e as Error).message); });
    }
    this.d.repo.update(ticket.id, { tecnico_notificado: 1, reavisos: 0, ultimo_aviso: this.now().toISOString() });
  }

  /** Reavisa a los técnicos cada X minutos mientras nadie tome el caso; al final avisa a los administradores. */
  private async renotifyUntaken() {
    const every = this.o.renotifyEveryMs ?? 0;
    const max = this.o.renotifyMax ?? 0;
    if (every <= 0 || max <= 0) return;
    const before = new Date(this.now().getTime() - every).toISOString();
    for (const t of this.d.repo.untakenSince(before)) {
      if (t.reavisos < max) {
        await this.notifyTechnicians(t, { n: t.reavisos + 1, max });
      } else if (t.reavisos === max) {
        this.d.repo.update(t.id, { reavisos: max + 1 });
        const mins = Math.round((every * max) / 60_000);
        await this.d.alerter?.notifyAdmins(
          `⏰ Nadie tomó el caso *${t.codigo}* (${t.derivado_a}) en ${mins >= 60 ? `${Math.round(mins / 60 * 10) / 10} h` : `${mins} min`}.\n` +
          `CAT: ${t.cat || 'no indicado'} · Reporta: ${t.user_name ?? 'sin nombre'}\n${(t.resumen_derivacion ?? t.texto_original).slice(0, 300)}`);
      }
    }
  }

  // =====================================================================
  // Confirmación (¿se resolvió?) y calificación
  // =====================================================================

  async confirm(ticket: Ticket, yes: boolean, replyTo: string | null) {
    if (ticket.estado !== 'En atención' && ticket.estado !== 'Abierto') {
      if (ESTADOS_CERRADOS.includes(ticket.estado)) return;
      await this.d.messenger.sendToChat(ticket.group_id, `Tu caso *${ticket.codigo}* ya está ${ticket.estado.toLowerCase()}. Un técnico te contactará.`, { quotedId: replyTo });
      return;
    }
    const mention = [ticket.user_id];
    if (yes) {
      ticket = this.d.repo.update(ticket.id, { estado: 'Resuelto por bot', fecha_cierre: this.now().toISOString() });
      if (ticket.mensaje_id_origen) await this.d.messenger.react(ticket.mensaje_id_origen, '✅');
      await this.sendWithButtons(ticket, `✅ ¡Perfecto ${mentionTag(ticket.user_id)}! Cerré tu ticket *${ticket.codigo}*.`, 'calificar', RATE_Q, [OPT_GOOD, OPT_BAD],
        { quotedId: replyTo, mentions: mention });
      return;
    }
    if (ticket.reintentos >= this.o.maxRetries) {
      await this.escalate(ticket, 'TI',
        `El problema persiste tras ${ticket.reintentos + 1} intentos. Caso original: ${ticket.texto_original}`,
        'La solución indicada no resolvió tu problema, así que lo derivé a TI para que te ayuden.', replyTo);
      return;
    }
    ticket = this.d.repo.update(ticket.id, { reintentos: ticket.reintentos + 1, estado: 'Abierto' });
    await this.runAgent(ticket, `[El usuario indica que la solución anterior NO resolvió el problema] Caso original: ${ticket.texto_original}`, replyTo);
  }

  async rate(ticket: Ticket, good: boolean, replyTo: string | null) {
    if (ticket.calificacion) return;
    this.d.repo.update(ticket.id, { calificacion: good ? 'buena' : 'mala' });
    await this.d.messenger.sendToChat(ticket.group_id, `¡Gracias por tu respuesta! 🙌 Si necesitas algo más, escribe *${this.o.prefix}soporte <tu consulta>*.`, { quotedId: replyTo });
  }

  /** !si / !no sin citar: usa el último ticket esperando confirmación. */
  async confirmLatest(msg: IncomingMessage, yes: boolean): Promise<string | null> {
    const t = this.d.repo.awaitingConfirmation(msg.chatId, msg.senderId);
    if (!t) return `No tienes un ticket pendiente de confirmación. Para una consulta nueva escribe *${this.o.prefix}soporte <tu consulta>*.`;
    await this.confirm(t, yes, msg.id);
    return null;
  }

  // =====================================================================
  // Mensajes sin comando: continuar la consulta, responder a lo que pidió el bot
  // =====================================================================

  /**
   * Mensaje sin comando. En el grupo de soporte cada mensaje del personal es una consulta
   * (como en n8n): se juntan los mensajes seguidos, se anexan al ticket abierto y se ignoran
   * los agradecimientos/saludos sueltos y los mensajes de técnicos y administradores.
   */
  async handlePlain(msg: IncomingMessage): Promise<boolean> {
    const key = `${msg.chatId}|${msg.senderId}`;
    const raw = msg.body.trim().replace(new RegExp(`^${this.o.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}soporte\\b\\s*`, 'i'), '');
    const text = raw || (msg.type !== 'chat' ? `[Adjuntó ${msg.type === 'image' ? 'una imagen' : 'un archivo'}]` : '');
    const pending = this.pending.get(key);
    if (pending && msg.isGroup) {
      pending.texts.push(msg.type !== 'chat' && raw ? `${raw} [adjunto]` : text);
      this.restartTimer(key, pending);
      return true;
    }

    // Respuesta citando un mensaje del bot (datos pedidos, confirmación, calificación, técnico)
    if (msg.quotedShortId) {
      const handled = await this.handleQuoted(msg, text);
      if (handled !== null) return handled;
    }
    if (!msg.isGroup) return false;
    if (!this.o.staffComoPersonal && (await this.isStaff(msg.senderId))) return false;

    // "sí, ya funciona" / "no, sigue igual" sin citar, cuando tiene un ticket esperando confirmación
    if (raw && raw.length < 60) {
      const awaiting = this.d.repo.awaitingConfirmation(msg.chatId, msg.senderId);
      if (awaiting && NO.test(raw)) { await this.confirm(awaiting, false, msg.id); return true; }
      if (awaiting && YES.test(raw)) { await this.confirm(awaiting, true, msg.id); return true; }
    }
    if (msg.type !== 'chat' && !raw) return false;      // foto/sticker suelto sin texto
    if (isTrivialMessage(raw)) return false;            // "ok", "gracias", "buenos días a todos"
    void this.enqueueQuery(msg, raw);
    return true;
  }

  /** null = no cita un mensaje del bot (seguir con el flujo normal). */
  private async handleQuoted(msg: IncomingMessage, text: string): Promise<boolean | null> {
    const link = this.d.repo.findBotMessage(msg.quotedShortId!);
    if (!link) return null;
    const ticket = this.d.repo.get(link.ticket_id);
    if (!ticket) return null;

    if (link.kind === 'aprobacion') {
      if (msg.isGroup || !this.d.acciones) return null;
      const sol = this.d.acciones.resolver('', msg.quotedShortId);
      if (/^\s*aprob/i.test(text)) { await this.reply(msg, await this.d.acciones.decidir(sol, msg.senderId, true, '')); return true; }
      if (/^\s*rechaz/i.test(text)) { await this.reply(msg, await this.d.acciones.decidir(sol, msg.senderId, false, text.replace(/^\s*rechaz\S*\s*/i, ''))); return true; }
      return false;
    }
    if (link.kind === 'tecnico') {
      if (msg.isGroup) return null;
      if (/^\s*tomar|^\s*lo tomo/i.test(text)) { await this.reply(msg, await this.takeTicket(msg, ticket.codigo)); return true; }
      if (/^\s*resuelto|^\s*listo|^\s*cerrar/i.test(text)) { await this.reply(msg, await this.resolveByTech(msg, ticket.codigo)); return true; }
      return false;
    }
    if (!(await this.isOwner(ticket, msg.senderId))) return null;

    if (link.kind === 'calificar') {
      if (GOOD.test(text)) { await this.rate(ticket, true, msg.id); return true; }
      if (BAD.test(text)) { await this.rate(ticket, false, msg.id); return true; }
      return isTrivialMessage(text) ? false : null;
    }
    if (link.kind === 'confirmar') {
      if (NO.test(text)) { await this.confirm(ticket, false, msg.id); return true; }
      if (YES.test(text) && text.length < 40) { await this.confirm(ticket, true, msg.id); return true; }
    }
    if (msg.type !== 'chat' && !msg.body.trim()) return false;
    if (isTrivialMessage(text)) return false;
    // responde con datos o más detalle → continúa el mismo ticket
    void this.enqueueQuery(msg, text, ticket.id);
    return true;
  }

  async handleReaction(r: IncomingReaction) {
    if (!r.emoji) return;
    const link = this.d.repo.findBotMessage(r.messageShortId);
    if (!link || link.kind === 'tecnico' || link.kind === 'datos' || link.kind === 'aprobacion') return;
    const ticket = this.d.repo.get(link.ticket_id);
    if (!ticket || !(await this.isOwner(ticket, r.senderId))) return;
    if (link.kind === 'confirmar') {
      if (YES_EMOJI.has(r.emoji)) await this.confirm(ticket, true, ticket.mensaje_id_origen);
      else if (NO_EMOJI.has(r.emoji)) await this.confirm(ticket, false, ticket.mensaje_id_origen);
    } else if (link.kind === 'calificar') {
      if (GOOD_EMOJI.has(r.emoji)) await this.rate(ticket, true, ticket.mensaje_id_origen);
      else if (NO_EMOJI.has(r.emoji)) await this.rate(ticket, false, ticket.mensaje_id_origen);
    }
  }

  /** Voto en una encuesta del bot (equivale a tocar un botón en n8n). */
  async handleVote(v: IncomingVote) {
    const option = v.options[0];
    if (!option) return;
    const link = this.d.repo.findBotMessage(v.messageShortId);
    if (!link) return;
    const ticket = this.d.repo.get(link.ticket_id);
    if (!ticket) return;
    if (link.kind === 'aprobacion') {
      const r = await this.d.acciones?.votar(ticket.id, v.voterId, option);
      if (r) await this.d.messenger.sendToChat(link.chat_id, r);
      return;
    }
    if (link.kind === 'tecnico') {
      const phone = await this.d.messenger.resolvePhone(v.voterId);
      const tech = this.d.repo.technician(phone);
      if (!tech) return;
      const r = option === TECH_TAKE ? await this.doTake(tech, ticket) : option === TECH_DONE ? await this.doResolve(tech, ticket) : null;
      if (r) await this.d.messenger.sendToChat(link.chat_id, r);
      return;
    }
    if (!(await this.isOwner(ticket, v.voterId))) return;
    if (link.kind === 'confirmar') {
      if (option === OPT_YES) await this.confirm(ticket, true, ticket.mensaje_id_origen);
      else if (option === OPT_NO) await this.confirm(ticket, false, ticket.mensaje_id_origen);
    } else if (link.kind === 'calificar') {
      if (option === OPT_GOOD) await this.rate(ticket, true, ticket.mensaje_id_origen);
      else if (option === OPT_BAD) await this.rate(ticket, false, ticket.mensaje_id_origen);
    }
  }

  private async isOwner(ticket: Ticket, waId: string) {
    if (waId === ticket.user_id) return true;
    if (!ticket.user_phone) return false;
    return (await this.d.messenger.resolvePhone(waId)) === ticket.user_phone;
  }

  private async reply(msg: IncomingMessage, text: string | null) {
    if (text) await msg.reply(text);
  }

  // =====================================================================
  // Técnicos
  // =====================================================================

  private async techOf(msg: IncomingMessage) {
    const phone = await this.d.messenger.resolvePhone(msg.senderId);
    return { phone, tech: this.d.repo.technician(phone) };
  }

  private refFrom(msg: IncomingMessage, args: string): Ticket | null {
    if (args.trim()) return this.d.repo.byRef(args.trim().split(/\s+/)[0]);
    if (msg.quotedShortId) {
      const l = this.d.repo.findBotMessage(msg.quotedShortId);
      if (l) return this.d.repo.get(l.ticket_id);
    }
    return null;
  }

  async takeTicket(msg: IncomingMessage, args: string): Promise<string | null> {
    const { tech } = await this.techOf(msg);
    if (!tech) return msg.isGroup ? 'Solo los técnicos registrados pueden tomar casos.' : null;
    const t = this.refFrom(msg, args);
    if (!t) return `Indica el caso. Ejemplo: *${this.o.prefix}tomar T-00012*`;
    return this.doTake(tech, t);
  }

  async resolveByTech(msg: IncomingMessage, args: string): Promise<string | null> {
    const { tech } = await this.techOf(msg);
    if (!tech) return msg.isGroup ? 'Solo los técnicos registrados pueden cerrar casos.' : null;
    const t = this.refFrom(msg, args);
    if (!t) return `Indica el caso. Ejemplo: *${this.o.prefix}resuelto T-00012*`;
    return this.doResolve(tech, t);
  }

  private async doTake(tech: Technician, t: Ticket): Promise<string> {
    if (ESTADOS_CERRADOS.includes(t.estado)) return `El caso ${t.codigo} ya está cerrado (${t.estado}).`;
    if (t.estado === 'En proceso' && t.tecnico_asignado && t.tecnico_asignado !== tech.name) return `El caso ${t.codigo} ya lo tomó ${t.tecnico_asignado}.`;
    if (t.estado === 'En proceso' && t.tecnico_asignado === tech.name) return `Ya tienes tomado el caso ${t.codigo}.`;
    const u = this.d.repo.update(t.id, { estado: 'En proceso', tecnico_asignado: tech.name, fecha_toma: this.now().toISOString(), derivado_a: t.derivado_a ?? tech.area });
    await this.d.messenger.sendToChat(u.group_id,
      `👨‍🔧 ${mentionTag(u.user_id)}, ${tech.name} (${tech.area}) tomó tu caso *${u.codigo}*. Se comunicará contigo pronto.`,
      { quotedId: u.mensaje_id_origen, mentions: [u.user_id] });
    return `✅ Tomaste el caso ${u.codigo}. Cuando lo resuelvas, toca *${TECH_DONE}* en la encuesta del caso o escribe *${this.o.prefix}resuelto ${u.codigo}*.`;
  }

  private async doResolve(tech: Technician, t: Ticket): Promise<string> {
    if (ESTADOS_CERRADOS.includes(t.estado)) return `El caso ${t.codigo} ya estaba cerrado (${t.estado}).`;
    const u = this.d.repo.update(t.id, { estado: 'Resuelto por técnico', tecnico_asignado: tech.name, fecha_cierre: this.now().toISOString() });
    if (u.mensaje_id_origen) await this.d.messenger.react(u.mensaje_id_origen, '✅');
    await this.sendWithButtons(u, `✅ ${mentionTag(u.user_id)}, ${tech.name} marcó como resuelto tu caso *${u.codigo}*.`, 'calificar', RATE_Q, [OPT_GOOD, OPT_BAD],
      { quotedId: u.mensaje_id_origen, mentions: [u.user_id] });
    return `✔️ Caso ${u.codigo} cerrado. ¡Gracias!`;
  }

  async listCases(msg: IncomingMessage): Promise<string | null> {
    const { tech, phone } = await this.techOf(msg);
    if (!tech && !this.isAdmin(phone)) return msg.isGroup ? 'Este comando es solo para técnicos.' : null;
    const areas = tech ? [tech.area] : ['TI', 'Buses'];
    const rows = areas.flatMap((a) => this.d.repo.openForArea(a));
    if (!rows.length) return '✅ No hay casos derivados pendientes.';
    return `📋 *Casos pendientes* (${rows.length})\n\n` + rows.map((t) =>
      `• *${t.codigo}* — ${t.estado}${t.tecnico_asignado ? ` (${t.tecnico_asignado})` : ''}\n  CAT: ${t.cat || '—'} · ${(t.resumen_derivacion ?? t.texto_original).replace(/\s+/g, ' ').slice(0, 90)}`).join('\n');
  }

  // =====================================================================
  // Personal de CAT
  // =====================================================================

  async setCat(msg: IncomingMessage, args: string): Promise<string> {
    const cat = matchCat(args);
    if (!cat) return `Indica tu CAT. Opciones: ${CATS.join(', ')}.\nEjemplo: *${this.o.prefix}cat Matellini*`;
    const phone = await this.d.messenger.resolvePhone(msg.senderId);
    this.d.repo.upsertCatUser({ key: phone ?? msg.senderId, name: msg.senderName, cat });
    return `📍 Listo, te registré en el CAT *${cat}*.`;
  }

  // =====================================================================
  // Reportes y tareas programadas (seguimiento, cierre, resumen diario)
  // =====================================================================

  summaryText(day: Date = this.now()): string {
    const from = startOfLocalDayIso(day, this.o.timeZone);
    const to = new Date(new Date(from).getTime() + 86_400_000).toISOString();
    const t = this.d.repo.between(from, to);
    const p = this.d.repo.pendingUnanswered();
    const n = (e: string) => t.filter((x) => x.estado === e).length;
    const der = t.filter((x) => x.estado.startsWith('Derivado')).length;
    const buenas = t.filter((x) => x.calificacion === 'buena').length;
    const malas = t.filter((x) => x.calificacion === 'mala').length;
    let s = `📊 *Resumen Chatbot CAT* – ${zonedParts(day, this.o.timeZone).display}\n\n`;
    s += `Tickets del día: *${t.length}*\n`;
    s += `✅ Resueltos por el bot: ${n('Resuelto por bot')}\n`;
    s += `🛠️ Resueltos por técnico: ${n('Resuelto por técnico')}\n`;
    s += `👨‍🔧 En proceso con técnico: ${n('En proceso')}\n`;
    s += `➡️ Derivados sin tomar: ${der}\n`;
    s += `⏳ Abiertos / esperando confirmación: ${n('Abierto') + n('En atención')}\n`;
    s += `⌛ Cerrados sin respuesta: ${n('Cerrado sin respuesta')}\n\n`;
    s += `⭐ Calificaciones: 👍 ${buenas} · 👎 ${malas}\n\n`;
    s += `❓ Preguntas sin ficha pendientes: *${p.length}*`;
    if (p.length) s += '\n' + p.slice(-5).map((x, i) => `${i + 1}. ${x.pregunta.replace(/\s+/g, ' ').slice(0, 120)}`).join('\n');
    return s;
  }

  async report(msg: IncomingMessage): Promise<string | null> {
    const phone = await this.d.messenger.resolvePhone(msg.senderId);
    if (!this.isAdmin(phone)) return msg.isGroup ? 'Este comando es solo para administradores.' : null;
    return this.summaryText();
  }

  /** Se ejecuta cada minuto. */
  async tick() {
    const now = this.now();
    const lima = this.lima();

    // Acciones sobre la base de datos: recordatorios de SISOL
    await this.d.acciones?.tick().catch((e) => logger.warn({ err: (e as Error).message }, 'Error en el seguimiento de acciones'));

    // Seguimiento: recordatorio a las 2 h (solo en horario para escribir)
    if (inHourRange(lima.hour, this.o.reminderHours)) {
      for (const t of this.d.repo.needingReminder(new Date(now.getTime() - this.o.reminderAfterMs).toISOString())) {
        this.d.repo.update(t.id, { recordatorio_enviado: 1 });
        await this.sendWithButtons(t, `👋 Hola ${mentionTag(t.user_id)}, ¿se resolvió tu problema del ticket *${t.codigo}*?`,
          'confirmar', `¿Se resolvió tu problema del ticket ${t.codigo}?`, [OPT_YES, OPT_NO], { quotedId: t.mensaje_id_origen, mentions: [t.user_id] });
      }
    }
    // Cierre automático a las 24 h sin respuesta
    for (const t of this.d.repo.toAutoClose(new Date(now.getTime() - this.o.autoCloseAfterMs).toISOString())) {
      this.d.repo.update(t.id, { estado: 'Cerrado sin respuesta', fecha_cierre: now.toISOString() });
    }
    // Derivaciones hechas fuera de horario: avisar a técnicos al iniciar el turno
    if (inHourRange(lima.hour, this.o.hours)) {
      for (const t of this.d.repo.pendingTechNotification()) await this.notifyTechnicians(t);
      await this.renotifyUntaken();
    }
    // Resumen diario
    if (this.o.dailySummaryTime && this.o.adminPhones.length) {
      const [h, m] = this.o.dailySummaryTime.split(':').map(Number);
      const target = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      if (lima.hhmm >= target && this.d.repos.getSetting('resumen.ultimo_dia') !== lima.date) {
        this.d.repos.setSetting('resumen.ultimo_dia', lima.date);
        const text = this.summaryText(now);
        for (const a of this.o.adminPhones) await this.d.messenger.sendDirect(a, text);
      }
    }
  }

  private async fail(scope: string, e: unknown, chatId: string, replyTo: string | null) {
    this.d.repos.logError(scope, e);
    logger.error({ err: e, scope }, 'Error en el flujo de tickets');
    void this.d.alerter?.alert(scope, (e as Error)?.message ?? String(e));
    await this.d.messenger.sendToChat(chatId, '⚠️ No pude procesar tu consulta en este momento. Intenta de nuevo o contacta al personal de soporte.', { quotedId: replyTo }).catch(() => undefined);
  }
}
