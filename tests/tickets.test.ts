import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { AiError } from '../src/ai/types';
import { ConversationMemory } from '../src/memory/conversationMemory';
import { Alerter } from '../src/notify/alerts';
import type { AgentOutput } from '../src/tickets/agent';
import { matchCat } from '../src/tickets/agent';
import { parseTicketRef, TicketRepo } from '../src/tickets/repo';
import { isTrivialMessage, TicketService, type SupportOptions } from '../src/tickets/service';
import type { IncomingMessage, Messenger, SentMessage } from '../src/whatsapp/types';

const G = '120363000000000001@g.us';
const ANA = '111111111111111@lid';
const LUIS = '222222222222222@lid';
const TEC = '333333333333333@lid';

class FakeMessenger implements Messenger {
  n = 0;
  sent: { chatId: string; text: string; quotedId?: string | null; mentions?: string[]; shortId: string }[] = [];
  direct: { phone: string; text: string; shortId: string }[] = [];
  polls: { chatId: string; question: string; options: string[]; shortId: string }[] = [];
  reactions: { id: string; emoji: string }[] = [];
  typingCount = 0;
  phones: Record<string, string> = { [ANA]: '51911111111', [LUIS]: '51922222222', [TEC]: '51933333333' };
  async sendToChat(chatId: string, text: string, opts: { quotedId?: string | null; mentions?: string[] } = {}): Promise<SentMessage> {
    const shortId = `o${++this.n}`;
    this.sent.push({ chatId, text, ...opts, shortId });
    return { id: `true_${chatId}_${shortId}`, shortId };
  }
  async sendDirect(phone: string, text: string): Promise<SentMessage> {
    const shortId = `d${++this.n}`;
    this.direct.push({ phone, text, shortId });
    return { id: `true_${phone}@c.us_${shortId}`, shortId };
  }
  async sendPoll(chatId: string, question: string, options: string[]): Promise<SentMessage> {
    const shortId = `p${++this.n}`;
    this.polls.push({ chatId, question, options, shortId });
    return { id: `true_${chatId}_${shortId}`, shortId };
  }
  async react(id: string, emoji: string) { this.reactions.push({ id, emoji }); }
  async typing() { this.typingCount++; }
  async resolvePhone(id: string) { return this.phones[id] ?? (id.endsWith('@c.us') ? id.split('@')[0] : null); }
  last() { return this.sent[this.sent.length - 1]; }
  lastPoll() { return this.polls[this.polls.length - 1]; }
}

class FakeAi {
  queue: (Partial<AgentOutput> | Error)[] = [];
  calls: { instructions: string; content: string; history?: unknown[] }[] = [];
  async askStructured<T>(input: { instructions: string; content: string; history?: unknown[] }): Promise<T> {
    this.calls.push(input);
    const next = this.queue.shift() ?? { respuesta: 'ok', accion: 'responder' };
    if (next instanceof Error) throw next;
    return next as T;
  }
}

let seq = 0;
function msg(body: string, extra: Partial<IncomingMessage> = {}): IncomingMessage & { replies: string[]; reacted: string[] } {
  seq += 1;
  const replies: string[] = [];
  const reacted: string[] = [];
  return {
    id: `false_${G}_m${seq}_${extra.senderId ?? ANA}`, shortId: `m${seq}`, chatId: G, isGroup: true, groupName: 'Soporte CAT',
    senderId: ANA, senderName: 'Ana', body, type: 'chat', fromMe: false, timestamp: 0, quotedShortId: null,
    reply: async (t) => { replies.push(t); }, react: async (e) => { reacted.push(e); }, replies, reacted, ...extra,
  };
}

const LIMA_10AM = new Date('2026-12-01T15:00:00Z');
const LIMA_MIDNIGHT = new Date('2026-12-01T05:30:00Z');

describe('TicketService (flujo n8n en grupo)', () => {
  let db: ReturnType<typeof openDatabase>, repo: TicketRepo, repos: Repos, wa: FakeMessenger, ai: FakeAi, svc: TicketService;
  let now: Date;
  let mails: { to: string[]; subject: string; text: string }[];

  const build = (over: Partial<SupportOptions> = {}) => {
    const opts: SupportOptions = {
      timeZone: 'America/Lima', hours: { start: 5, end: 22 }, reminderHours: { start: 7, end: 21 },
      openTicketMs: 2 * 3_600_000, reminderAfterMs: 2 * 3_600_000, autoCloseAfterMs: 24 * 3_600_000,
      debounceMs: 0, maxRetries: 1, adminPhones: ['51900000000'], requireRegistered: false,
      dailySummaryTime: '21:30', showSources: false, prefix: '!', busesEmails: ['buses@empresa.pe'], ...over,
    };
    svc = new TicketService({
      repo, repos, ai, memory: new ConversationMemory(db, { exchanges: 3, windowMs: 30 * 60_000, retentionDays: 30, now: () => now.getTime() }),
      knowledge: { fichas: async () => ({ text: '### FICHA: Tapeo fallido\n1. Reinicia el validador', sources: [] }) },
      messenger: wa, mailer: { send: async (to, subject, text) => { mails.push({ to, subject, text }); } },
      alerter: new Alerter((p, t) => wa.sendDirect(p, t), ['51900000000'], { enabled: true }),
      opts, now: () => now,
    });
  };

  beforeEach(() => {
    db = openDatabase(':memory:');
    now = LIMA_10AM;
    repo = new TicketRepo(db, () => now);
    repos = new Repos(db);
    repos.upsertGroup(G, 'Soporte CAT', 40);
    wa = new FakeMessenger();
    ai = new FakeAi();
    mails = [];
    repo.upsertTechnician({ phone: '51933333333', name: 'Carlos', area: 'TI' });
    repo.upsertTechnician({ phone: '51944444444', name: 'Rosa', area: 'Buses' });
    build();
  });

  it('crea el ticket, envía las fichas, reacciona 📝 y pregunta con encuesta', async () => {
    ai.queue.push({ respuesta: 'Sigue estos pasos:\n1. Reinicia el validador', accion: 'responder', categoria: 'Tapeo', ficha_usada: 'Tapeo fallido' });
    const m = msg('!soporte la tarjeta no tapea');
    await svc.enqueueQuery(m, 'la tarjeta no tapea');
    expect(repo.get(1)).toMatchObject({ codigo: 'T-00001', estado: 'En atención', ficha_usada: 'Tapeo fallido', user_phone: '51911111111', mensaje_id_origen: m.id });
    expect(m.reacted).toContain('📝');
    expect(wa.typingCount).toBeGreaterThan(0);
    expect(ai.calls[0].instructions).toContain('### FICHA: Tapeo fallido');
    expect(ai.calls[0].instructions).toContain('Centros de Atención de Tarjetas');
    expect(ai.calls[0].content).toMatch(/^Ticket: T-00001 \| CAT: no indicado \| Fecha y hora \(Lima\): 2026-12-01 10:00\nMensaje del agente de CAT: la tarjeta no tapea/);
    expect(wa.last().text).toBe('Sigue estos pasos:\n1. Reinicia el validador');
    expect(wa.last().quotedId).toBe(m.id);
    expect(wa.lastPoll()).toMatchObject({ chatId: G, question: '¿Se resolvió tu problema?', options: ['Sí, se resolvió', 'No, sigue igual'] });
    expect(repo.findBotMessage(wa.lastPoll().shortId)?.kind).toBe('confirmar');
  });

  it('junta los mensajes seguidos de la misma persona en una sola consulta', async () => {
    build({ debounceMs: 40 });
    const done = svc.enqueueQuery(msg('!soporte hola'), 'hola');
    expect(await svc.handlePlain(msg('el tótem de Matellini no tiene red'))).toBe(true);
    const other = svc.enqueueQuery(msg('la impresora no imprime', { senderId: LUIS }), 'la impresora no imprime');
    await Promise.all([done, other]);
    expect(ai.calls).toHaveLength(2);
    expect(ai.calls.map((c) => c.content).find((c) => c.includes('hola'))).toContain('hola\nel tótem de Matellini no tiene red');
    expect(ai.calls.map((c) => c.content).find((c) => c.includes('impresora'))).not.toContain('tótem');
  });

  it('👍 del dueño cierra el ticket, marca ✅ y pide calificación', async () => {
    ai.queue.push({ respuesta: 'Pasos', accion: 'responder' });
    const m = msg('!soporte x');
    await svc.enqueueQuery(m, 'x');
    const confirmMsg = wa.last().shortId;
    await svc.handleReaction({ messageShortId: confirmMsg, chatId: G, senderId: LUIS, emoji: '👍' });
    expect(repo.get(1)!.estado).toBe('En atención');
    await svc.handleReaction({ messageShortId: confirmMsg, chatId: G, senderId: ANA, emoji: '👍' });
    expect(repo.get(1)!.estado).toBe('Resuelto por bot');
    expect(wa.reactions).toContainEqual({ id: m.id, emoji: '✅' });
    expect(wa.last().text).toContain('Cerré tu ticket *T-00001*');
    expect(wa.last().mentions).toEqual([ANA]);
    expect(wa.lastPoll()).toMatchObject({ question: '¿Cómo te pareció la atención?', options: ['👍 Buena', '👎 Mala'] });
    await svc.handleReaction({ messageShortId: wa.last().shortId, chatId: G, senderId: ANA, emoji: '👍' });
    expect(repo.get(1)!.calificacion).toBe('buena');
    await svc.handleReaction({ messageShortId: confirmMsg, chatId: G, senderId: ANA, emoji: '👍' });
    expect(wa.sent.filter((s) => s.text.includes('Cerré tu ticket'))).toHaveLength(1);
  });

  it('encuestas como botones: reintento, derivación y técnico', async () => {
    ai.queue.push({ respuesta: 'Paso A', accion: 'responder' }, { respuesta: 'Paso B', accion: 'responder' });
    await svc.enqueueQuery(msg('!soporte SISOL no guarda'), 'SISOL no guarda');
    const poll1 = wa.lastPoll().shortId;
    await svc.handleVote({ messageShortId: poll1, chatId: G, voterId: LUIS, options: ['No, sigue igual'] });
    expect(ai.calls).toHaveLength(1);
    await svc.handleVote({ messageShortId: poll1, chatId: G, voterId: ANA, options: [] });
    await svc.handleVote({ messageShortId: poll1, chatId: G, voterId: ANA, options: ['No, sigue igual'] });
    expect(ai.calls[1].content).toContain('[El usuario indica que la solución anterior NO resolvió el problema] Caso original: SISOL no guarda');
    await svc.handleVote({ messageShortId: wa.lastPoll().shortId, chatId: G, voterId: ANA, options: ['No, sigue igual'] });
    expect(repo.get(1)).toMatchObject({ estado: 'Derivado a TI', tecnico_notificado: 1 });
    expect(wa.last().text).toContain('Ticket *T-00001* derivado a TI. Un técnico se comunicará contigo.');
    expect(wa.direct.map((d) => d.phone)).toEqual(['51933333333']);
    const techPoll = wa.lastPoll();
    expect(techPoll).toMatchObject({ chatId: '51933333333@c.us', question: 'Caso T-00001 (TI)', options: ['Tomar caso', 'Resuelto'] });
    await svc.handleVote({ messageShortId: techPoll.shortId, chatId: techPoll.chatId, voterId: LUIS, options: ['Tomar caso'] });
    expect(repo.get(1)!.estado).toBe('Derivado a TI');
    await svc.handleVote({ messageShortId: techPoll.shortId, chatId: techPoll.chatId, voterId: TEC, options: ['Tomar caso'] });
    expect(repo.get(1)).toMatchObject({ estado: 'En proceso', tecnico_asignado: 'Carlos' });
    expect(wa.last().text).toContain('Tomaste el caso T-00001');
    await svc.handleVote({ messageShortId: techPoll.shortId, chatId: techPoll.chatId, voterId: TEC, options: ['Resuelto'] });
    expect(repo.get(1)!.estado).toBe('Resuelto por técnico');
    const ratePoll = wa.polls.filter((p) => p.chatId === G).pop()!;
    await svc.handleVote({ messageShortId: ratePoll.shortId, chatId: G, voterId: ANA, options: ['👎 Mala'] });
    expect(repo.get(1)!.calificacion).toBe('mala');
  });

  it('derivar a Buses: avisa al técnico de Buses y envía correo', async () => {
    ai.queue.push({ respuesta: 'Lo derivo a Buses.', accion: 'derivar_buses', resumen_caso: 'CAT Naranjal, cobro indebido por bus deslocalizado' });
    await svc.enqueueQuery(msg('!soporte cobro doble en bus'), 'cobro doble en bus');
    expect(repo.get(1)!.estado).toBe('Derivado a Buses');
    expect(wa.direct.map((d) => d.phone)).toEqual(['51944444444']);
    expect(mails).toEqual([{ to: ['buses@empresa.pe'], subject: '[CAT] Caso T-00001 - posible cobro indebido', text: 'CAT: no indicado\n\nCAT Naranjal, cobro indebido por bus deslocalizado' }]);
  });

  it('fuera de horario registra el caso y avisa a los técnicos al iniciar el turno', async () => {
    now = LIMA_MIDNIGHT;
    ai.queue.push({ respuesta: 'Derivo', accion: 'derivar_ti', resumen_caso: 'Caída de red troncal' });
    await svc.enqueueQuery(msg('!soporte no hay red en ningún tótem'), 'no hay red');
    expect(wa.last().text).toContain('Estamos fuera del horario de soporte (5:00 a. m. a 10:00 p. m.)');
    expect(wa.direct.filter((d) => d.phone === '51933333333')).toHaveLength(0);
    now = new Date('2026-12-01T11:00:00Z');
    await svc.tick();
    await svc.tick();
    expect(wa.direct.filter((d) => d.phone === '51933333333')).toHaveLength(1);
  });

  it('pide datos y la respuesta citada continúa el mismo ticket', async () => {
    ai.queue.push({ respuesta: '¿Número de tarjeta y fecha de la recarga?', accion: 'preguntar_datos' }, { respuesta: 'Crea solicitud en SISOL', accion: 'responder' });
    await svc.enqueueQuery(msg('!soporte recarga virtual no llegó'), 'recarga virtual no llegó');
    expect(wa.last().text).toBe('¿Número de tarjeta y fecha de la recarga?');
    const r = msg('tarjeta 123456, ayer', { quotedShortId: wa.last().shortId });
    expect(await svc.handlePlain(r)).toBe(true);
    await new Promise((res) => setTimeout(res, 10));
    expect(repo.get(1)!.texto_original).toBe('recarga virtual no llegó\ntarjeta 123456, ayer');
    expect(repo.get(2)).toBeNull();
    expect(ai.calls[1].history).toHaveLength(2);
  });

  it('otro !soporte dentro de 2 h anexa al ticket abierto; luego crea uno nuevo', async () => {
    await svc.enqueueQuery(msg('!soporte a'), 'a');
    await svc.enqueueQuery(msg('!soporte b'), 'b');
    expect(repo.get(1)!.texto_original).toBe('a\nb');
    now = new Date(LIMA_10AM.getTime() + 3 * 3_600_000);
    await svc.enqueueQuery(msg('!soporte c'), 'c');
    expect(repo.get(2)!.texto_original).toBe('c');
  });

  it('registra preguntas sin ficha y guarda el CAT detectado', async () => {
    ai.queue.push({ respuesta: 'Derivo', accion: 'derivar_ti', sin_ficha: true, cat_detectado: 'chimpu ocllo', resumen_caso: 'x' });
    await svc.enqueueQuery(msg('!soporte en chimpu la impresora térmica no imprime'), 'impresora térmica');
    expect(repo.pendingUnanswered().map((p) => p.pregunta)).toEqual(['impresora térmica']);
    expect(repo.get(1)!.cat).toBe('Chimpu Ocllo');
    now = new Date(LIMA_10AM.getTime() + 5 * 3_600_000);
    await svc.enqueueQuery(msg('!soporte otra cosa'), 'otra cosa');
    expect(ai.calls[1].content).toContain('CAT: Chimpu Ocllo');
  });

  it('técnico: !tomar, !casos y !resuelto por privado', async () => {
    ai.queue.push({ respuesta: 'Derivo', accion: 'derivar_ti', resumen_caso: 'r' });
    await svc.enqueueQuery(msg('!soporte caído'), 'caído');
    const dm = { isGroup: false, chatId: '51933333333@c.us', senderId: TEC };
    expect(await svc.takeTicket(msg('!tomar', { ...dm, senderId: LUIS }), 'T-00001')).toBeNull();
    expect(await svc.takeTicket(msg('!tomar T-1', dm), 'T-1')).toContain('Tomaste el caso T-00001');
    expect(wa.last().text).toContain('Carlos (TI) tomó tu caso *T-00001*');
    expect(await svc.listCases(msg('!casos', dm))).toContain('T-00001');
    const notif = wa.direct.find((d) => d.phone === '51933333333')!;
    expect(await svc.resolveByTech(msg('!resuelto', { ...dm, quotedShortId: notif.shortId }), '')).toContain('Caso T-00001 cerrado');
    expect(await svc.takeTicket(msg('!tomar', dm), 'T-00001')).toContain('ya está cerrado');
  });

  it('seguimiento: recordatorio a las 2 h y cierre sin respuesta a las 24 h', async () => {
    await svc.enqueueQuery(msg('!soporte x'), 'x');
    now = new Date(LIMA_10AM.getTime() + 2.5 * 3_600_000);
    await svc.tick();
    expect(wa.last().text).toContain('¿se resolvió tu problema del ticket *T-00001*?');
    expect(wa.lastPoll().question).toBe('¿Se resolvió tu problema del ticket T-00001?');
    const count = wa.sent.length;
    await svc.tick();
    expect(wa.sent.length).toBe(count);
    now = new Date(LIMA_10AM.getTime() + 25 * 3_600_000);
    await svc.tick();
    expect(repo.get(1)!.estado).toBe('Cerrado sin respuesta');
  });

  it('reaviso a técnicos cada 10 min hasta 6 veces; luego avisa al admin', async () => {
    build({ renotifyEveryMs: 10 * 60_000, renotifyMax: 6 });
    ai.queue.push({ respuesta: 'Derivo', accion: 'derivar_ti', resumen_caso: 'Tótem sin red' });
    await svc.enqueueQuery(msg('!soporte tótem sin red'), 'x');
    const toTec = () => wa.direct.filter((d) => d.phone === '51933333333');
    const start = LIMA_10AM.getTime();
    now = new Date(start + 5 * 60_000);
    await svc.tick();
    expect(toTec()).toHaveLength(1);
    for (let i = 1; i <= 6; i++) { now = new Date(start + i * 10 * 60_000 + 1000); await svc.tick(); }
    expect(toTec()).toHaveLength(7);
    expect(toTec()[1].text).toContain('🔔 Recordatorio 1/6: el caso *T-00001* (TI) sigue sin tomar.');
    now = new Date(start + 75 * 60_000); await svc.tick();
    now = new Date(start + 90 * 60_000); await svc.tick();
    expect(wa.direct.filter((d) => d.phone === '51900000000' && d.text.includes('Nadie tomó el caso *T-00001*'))).toHaveLength(1);
    expect(toTec()).toHaveLength(7);
  });

  it('el reaviso se detiene cuando un técnico toma el caso', async () => {
    build({ renotifyEveryMs: 10 * 60_000, renotifyMax: 6 });
    ai.queue.push({ respuesta: 'Derivo', accion: 'derivar_ti', resumen_caso: 'r' });
    await svc.enqueueQuery(msg('!soporte x'), 'x');
    await svc.takeTicket(msg('!tomar', { isGroup: false, chatId: '51933333333@c.us', senderId: TEC }), 'T-00001');
    now = new Date(LIMA_10AM.getTime() + 30 * 60_000);
    await svc.tick();
    expect(wa.direct.filter((d) => d.text.includes('Recordatorio'))).toHaveLength(0);
  });

  it('resumen diario a las 9:30 p. m. a los administradores (una vez por día)', async () => {
    ai.queue.push({ respuesta: 'ok', accion: 'responder' }, { respuesta: 'Derivo', accion: 'derivar_ti', sin_ficha: true });
    await svc.enqueueQuery(msg('!soporte a'), 'a');
    await svc.handleReaction({ messageShortId: wa.last().shortId, chatId: G, senderId: ANA, emoji: '👍' });
    await svc.enqueueQuery(msg('!soporte b', { senderId: LUIS }), 'b');
    const text = svc.summaryText();
    expect(text).toContain('Tickets del día: *2*');
    expect(text).toContain('✅ Resueltos por el bot: 1');
    expect(text).toContain('➡️ Derivados sin tomar: 1');
    now = new Date('2026-12-02T02:35:00Z');
    await svc.tick();
    await svc.tick();
    expect(wa.direct.filter((d) => d.text.startsWith('📊 *Resumen Chatbot CAT* – 01/12/2026'))).toHaveLength(1);
  });

  it('IA saturada → "alta demanda"; sin saldo → avisa al admin', async () => {
    ai.queue.push(new AiError('429', 'ocupado', 'rate_limit'));
    await svc.enqueueQuery(msg('!soporte a'), 'a');
    expect(wa.last().text).toContain('Estoy atendiendo muchas consultas');
    ai.queue.push(new AiError('sin saldo', 'Avisa al administrador.', 'quota'));
    await svc.enqueueQuery(msg('!soporte b', { senderId: LUIS }), 'b');
    expect(wa.last().text).toBe('⚠️ Avisa al administrador.');
    expect(wa.direct.some((d) => d.phone === '51900000000' && d.text.includes('IA (quota)'))).toBe(true);
  });

  it('con registro obligatorio, solo atiende al personal registrado', async () => {
    build({ requireRegistered: true });
    await svc.enqueueQuery(msg('!soporte a'), 'a');
    expect(ai.calls).toHaveLength(0);
    repo.upsertCatUser({ key: '51911111111', name: 'Ana', cat: 'Matellini', registered: true });
    await svc.enqueueQuery(msg('!soporte b'), 'b');
    expect(ai.calls[0].content).toContain('CAT: Matellini');
  });

  it('!si sin citar, !cat y !reporte', async () => {
    expect(await svc.confirmLatest(msg('!si'), true)).toContain('No tienes un ticket pendiente');
    await svc.enqueueQuery(msg('!soporte a'), 'a');
    expect(await svc.confirmLatest(msg('!si'), true)).toBeNull();
    expect(repo.get(1)!.estado).toBe('Resuelto por bot');
    expect(await svc.setCat(msg('!cat javier prado'), 'javier prado')).toContain('Javier Prado');
    expect(await svc.report(msg('!reporte'))).toContain('solo para administradores');
    expect(await svc.report(msg('!reporte', { senderId: '51900000000@c.us' }))).toContain('Resumen Chatbot CAT');
  });

  it('lenguaje natural: cada mensaje del personal es una consulta, sin "!"', async () => {
    ai.queue.push({ respuesta: 'Reinicia el tótem', accion: 'responder' });
    const m = msg('el tótem de Matellini no tapea');
    expect(await svc.handlePlain(m)).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(repo.get(1)).toMatchObject({ texto_original: 'el tótem de Matellini no tapea', estado: 'En atención' });
    expect(m.reacted).toContain('📝');
    // "!soporte" escrito por costumbre se limpia
    expect(await svc.handlePlain(msg('!soporte la impresora no imprime', { senderId: LUIS }))).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(repo.get(2)!.texto_original).toBe('la impresora no imprime');
  });

  it('ignora agradecimientos y saludos sueltos, fotos sin texto y mensajes de técnicos/admins', async () => {
    for (const t of ['ok', 'Gracias!!', 'ok gracias 👍', 'Buenos días a todos', '👍', 'listo, muchas gracias']) {
      expect(await svc.handlePlain(msg(t)), t).toBe(false);
    }
    expect(await svc.handlePlain(msg('', { type: 'image' }))).toBe(false);
    expect(await svc.handlePlain(msg('ya voy para Matellini', { senderId: TEC }))).toBe(false);
    expect(await svc.handlePlain(msg('revisen el tótem', { senderId: '51900000000@c.us' }))).toBe(false);
    expect(ai.calls).toHaveLength(0);
    expect(isTrivialMessage('hola, el validador no lee')).toBe(false);
  });

  it('STAFF_COMO_PERSONAL (pruebas): el admin y los técnicos también reciben respuesta, con visto y escribiendo', async () => {
    build({ staffComoPersonal: true });
    expect(await svc.handlePlain(msg('revisen el tótem de Matellini, no tapea', { senderId: '51900000000@c.us' }))).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(ai.calls).toHaveLength(1);
    expect(wa.typingCount).toBeGreaterThan(0);
  });

  it('"sí ya funciona" / "no, sigue igual" sin citar confirman el ticket pendiente', async () => {
    ai.queue.push({ respuesta: 'Paso A', accion: 'responder' }, { respuesta: 'Paso B', accion: 'responder' });
    await svc.enqueueQuery(msg('x'), 'SISOL no guarda');
    expect(await svc.handlePlain(msg('no, sigue igual'))).toBe(true);
    expect(repo.get(1)!.reintentos).toBe(1);
    expect(await svc.handlePlain(msg('sí, ya funcionó'))).toBe(true);
    expect(repo.get(1)!.estado).toBe('Resuelto por bot');
    expect(await svc.handlePlain(msg('gracias'))).toBe(false);
  });

  it('modo reacción: sin encuestas, pide 👍/👎 en el texto', async () => {
    build({ buttons: 'reaction' });
    await svc.enqueueQuery(msg('!soporte x'), 'x');
    expect(wa.polls).toHaveLength(0);
    expect(wa.last().text).toContain('Reacciona 👍');
  });
});

describe('utilidades de tickets', () => {
  it('códigos y CAT', () => {
    expect(parseTicketRef('T-00012')).toBe(12);
    expect(parseTicketRef('t12')).toBe(12);
    expect(parseTicketRef('abc')).toBeNull();
    expect(matchCat('CENTRAL norte')).toBe('Central Norte');
    expect(matchCat('naranj')).toBe('Naranjal');
  });
});
