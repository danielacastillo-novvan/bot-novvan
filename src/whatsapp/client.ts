import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import qrcode from 'qrcode-terminal';
import { Client, LocalAuth, Poll, type Message, type GroupChat } from 'whatsapp-web.js';
import { logger } from '../utils/logger';
import type { ConnectionState, IncomingMessage, IncomingReaction, IncomingVote, Messenger, SentMessage } from './types';

export interface WhatsAppEvents {
  state: (s: ConnectionState) => void;
  qr: (qr: string) => void;
  message: (m: IncomingMessage) => void;
  groups: (g: { id: string; name: string; participants: number | null }[]) => void;
  reaction: (r: IncomingReaction) => void;
  vote: (v: IncomingVote) => void;
}

const SUPPORTED_TYPES = new Set(['chat', 'image', 'document', 'video', 'audio', 'ptt']);

/** Máximo de bytes por imagen que se envía a la IA. */
const MAX_IMAGEN_BYTES = 5 * 1024 * 1024;

/** Descarga una imagen y la devuelve como data URL (no se guarda en disco). */
async function descargarImagen(msg: Message): Promise<string | null> {
  try {
    const media = await msg.downloadMedia();
    if (!media?.data || !/^image\/(jpe?g|png|webp|gif)/i.test(media.mimetype)) return null;
    if (media.data.length * 0.75 > MAX_IMAGEN_BYTES) { logger.warn('Imagen demasiado grande: no se envía a la IA'); return null; }
    return `data:${media.mimetype.split(';')[0]};base64,${media.data}`;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'No se pudo descargar la imagen');
    return null;
  }
}

/**
 * Envuelve whatsapp-web.js: sesión persistente (LocalAuth), QR solo en la consola local,
 * reconexión con espera creciente y normalización de mensajes.
 */
export class WhatsAppService extends EventEmitter implements Messenger {
  private client: Client | null = null;
  private state: ConnectionState = 'starting';
  private reconnectAttempts = 0;
  private stopping = false;
  private lastQr: string | null = null;
  private phoneCache = new Map<string, string | null>();
  private restarting = false;

  constructor(private readonly opts: { sessionDir: string; headless: boolean; printQrInTerminal?: boolean; executablePath?: string | null }) {
    super();
  }

  getState() { return this.state; }
  /** Último QR pendiente (solo para el panel autenticado; nunca se registra en logs). */
  getPendingQr() { return this.state === 'qr' ? this.lastQr : null; }

  private setState(s: ConnectionState) {
    this.state = s;
    this.emit('state', s);
    logger.info({ estado: s }, 'WhatsApp');
  }

  async start() {
    this.stopping = false;
    this.clearChromiumLocks();
    const client = new Client({
      authStrategy: new LocalAuth({ dataPath: this.opts.sessionDir }),
      puppeteer: {
        headless: this.opts.headless,
        ...(this.opts.executablePath ? { executablePath: this.opts.executablePath } : {}),
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'],
      },
    });
    this.client = client;

    client.on('qr', (qr) => {
      this.lastQr = qr;
      this.setState('qr');
      this.emit('qr', qr);
      if (this.opts.printQrInTerminal !== false) {
        logger.info('Escanea este QR desde WhatsApp > Dispositivos vinculados > Vincular un dispositivo');
        qrcode.generate(qr, { small: true });
      }
    });
    client.on('authenticated', () => { this.lastQr = null; this.setState('authenticated'); });
    client.on('auth_failure', (msg) => { logger.error({ msg }, 'Falló la autenticación de WhatsApp'); this.setState('auth_failure'); });
    let readyCount = 0;
    client.on('ready', async () => {
      readyCount += 1;
      if (readyCount > 1) {
        // WhatsApp Web se recargó dentro del mismo navegador: whatsapp-web.js deja de entregar mensajes.
        // Se reinicia el cliente completo (la sesión está guardada, no pide QR).
        logger.warn('WhatsApp Web se recargó solo; reiniciando la conexión para seguir recibiendo mensajes');
        void this.restart();
        return;
      }
      this.reconnectAttempts = 0;
      this.setState('ready');
      await this.syncGroups().catch((e) => logger.error({ err: e }, 'No se pudieron sincronizar los grupos'));
    });
    client.on('disconnected', (reason) => {
      logger.warn({ reason }, 'WhatsApp desconectado');
      this.setState('disconnected');
      void this.scheduleReconnect();
    });
    client.on('message', (msg) => {
      this.normalize(msg)
        .then((m) => m && this.emit('message', m))
        .catch((e) => logger.error({ err: e }, 'Error normalizando mensaje'));
    });

    client.on('message_reaction', (r) => {
      try {
        this.emit('reaction', {
          messageShortId: r.msgId.id,
          chatId: r.msgId.remote,
          senderId: r.senderId,
          emoji: r.reaction ?? '',
        } satisfies IncomingReaction);
      } catch (e) {
        logger.error({ err: e }, 'Error leyendo reacción');
      }
    });

    client.on('vote_update', (v) => {
      try {
        this.emit('vote', {
          messageShortId: v.parentMessage.id.id,
          chatId: v.parentMessage.id.remote,
          voterId: v.voter,
          options: (v.selectedOptions ?? []).map((o) => o.name),
        } satisfies IncomingVote);
      } catch (e) {
        logger.error({ err: e }, 'Error leyendo voto de encuesta');
      }
    });

    await client.initialize();
  }

  /** Si el contenedor/PC se apagó de golpe, Chromium deja candados que impiden volver a abrir la sesión. */
  private clearChromiumLocks() {
    const walk = (dir: string, depth: number) => {
      if (depth > 3 || !fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (/^Singleton(Lock|Socket|Cookie)$/.test(e.name)) fs.rmSync(p, { force: true });
        else if (e.isDirectory()) walk(p, depth + 1);
      }
    };
    try { walk(this.opts.sessionDir, 0); } catch { /* sin permisos: Chromium avisará */ }
  }

  // ---------------- Messenger ----------------

  private ready() {
    if (!this.client || this.state !== 'ready') throw new Error('WhatsApp no está conectado');
    return this.client;
  }

  async sendToChat(chatId: string, text: string, opts: { quotedId?: string | null; mentions?: string[] } = {}): Promise<SentMessage | null> {
    try {
      const m = await this.ready().sendMessage(chatId, text, {
        ...(opts.quotedId ? { quotedMessageId: opts.quotedId } : {}),
        ...(opts.mentions?.length ? { mentions: opts.mentions } : {}),
      });
      return { id: m.id._serialized, shortId: m.id.id };
    } catch (e) {
      // si el mensaje citado ya no existe, reintenta sin citar
      if (opts.quotedId) return this.sendToChat(chatId, text, { mentions: opts.mentions });
      logger.error({ err: (e as Error).message }, 'No se pudo enviar el mensaje');
      return null;
    }
  }

  async sendDirect(phone: string, text: string): Promise<SentMessage | null> {
    try {
      const client = this.ready();
      const id = await client.getNumberId(phone).catch(() => null);
      const m = await client.sendMessage(id?._serialized ?? `${phone}@c.us`, text);
      return { id: m.id._serialized, shortId: m.id.id };
    } catch (e) {
      logger.error({ err: (e as Error).message, telefono: phone }, 'No se pudo enviar mensaje privado');
      return null;
    }
  }

  async sendPoll(chatId: string, question: string, options: string[], opts: { quotedId?: string | null } = {}): Promise<SentMessage | null> {
    try {
      const poll = new Poll(question.slice(0, 250), options, { allowMultipleAnswers: false, messageSecret: undefined });
      const m = await this.ready().sendMessage(chatId, poll, opts.quotedId ? { quotedMessageId: opts.quotedId } : {});
      return { id: m.id._serialized, shortId: m.id.id };
    } catch (e) {
      if (opts.quotedId) return this.sendPoll(chatId, question, options);
      logger.error({ err: (e as Error).message }, 'No se pudo enviar la encuesta');
      return null;
    }
  }

  async react(messageId: string, emoji: string): Promise<void> {
    try {
      const m = await this.ready().getMessageById(messageId);
      await m?.react(emoji);
    } catch (e) {
      logger.debug({ err: (e as Error).message }, 'No se pudo reaccionar');
    }
  }

  async typing(chatId: string): Promise<void> {
    try {
      const chat = await this.ready().getChatById(chatId);
      await chat.sendSeen().catch(() => undefined);
      await chat.sendStateTyping();
    } catch { /* no es crítico */ }
  }

  async resolvePhone(waId: string): Promise<string | null> {
    if (waId.endsWith('@c.us')) return waId.split('@')[0];
    if (this.phoneCache.has(waId)) return this.phoneCache.get(waId)!;
    let phone: string | null = null;
    try {
      const client = this.ready();
      const r = await client.getContactLidAndPhone([waId]);
      phone = r?.[0]?.pn ? r[0].pn.split('@')[0] : null;
      if (!phone) {
        const c = await client.getContactById(waId);
        phone = c?.number || null;
      }
    } catch { /* puede no estar disponible */ }
    if (phone) phone = phone.replace(/\D/g, '') || null;
    this.phoneCache.set(waId, phone);
    return phone;
  }

  /** Lee los grupos donde está el número y los emite para guardarlos. */
  async syncGroups() {
    if (!this.client) return [];
    const chats = await this.client.getChats();
    const groups = chats
      .filter((c) => c.isGroup)
      .map((c) => ({
        id: c.id._serialized,
        name: c.name,
        participants: (c as GroupChat).participants?.length ?? null,
      }));
    this.emit('groups', groups);
    logger.info({ total: groups.length }, 'Grupos sincronizados');
    return groups;
  }

  private async normalize(msg: Message): Promise<IncomingMessage | null> {
    if (!SUPPORTED_TYPES.has(msg.type)) return null;
    const chat = await msg.getChat();
    let senderName: string | null = null;
    try {
      const contact = await msg.getContact();
      senderName = contact.pushname || contact.name || null;
    } catch { /* algunos contactos no exponen nombre */ }
    let quotedShortId: string | null = null;
    if (msg.hasQuotedMsg) {
      try { quotedShortId = (await msg.getQuotedMessage())?.id.id ?? null; } catch { /* mensaje citado borrado */ }
    }
    return {
      id: msg.id._serialized,
      shortId: msg.id.id,
      chatId: chat.id._serialized,
      isGroup: chat.isGroup,
      groupName: chat.isGroup ? chat.name : null,
      senderId: msg.author ?? msg.from,
      senderName,
      body: msg.body ?? '',
      type: msg.type,
      fromMe: msg.fromMe,
      timestamp: msg.timestamp,
      quotedShortId,
      ...(msg.type === 'image' ? { descargarImagen: () => descargarImagen(msg) } : {}),
      reply: async (text: string) => { await msg.reply(text); },
      react: async (emoji: string) => { await msg.react(emoji).catch(() => undefined); },
    };
  }

  private async scheduleReconnect() {
    if (this.stopping) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(5 * 60_000, 5_000 * 2 ** (this.reconnectAttempts - 1));
    logger.info({ intento: this.reconnectAttempts, segundos: delay / 1000 }, 'Reintentando conexión');
    await new Promise((r) => setTimeout(r, delay));
    try {
      await this.client?.destroy().catch(() => undefined);
      await this.start();
    } catch (e) {
      logger.error({ err: e }, 'Falló la reconexión');
      void this.scheduleReconnect();
    }
  }

  /** Cierra el navegador y vuelve a abrir la sesión guardada. */
  async restart() {
    if (this.stopping || this.restarting) return;
    this.restarting = true;
    try {
      this.setState('disconnected');
      await this.client?.destroy().catch(() => undefined);
      this.client = null;
      await this.start();
    } catch (e) {
      logger.error({ err: e }, 'Falló el reinicio de WhatsApp');
      void this.scheduleReconnect();
    } finally {
      this.restarting = false;
    }
  }

  async stop() {
    this.stopping = true;
    await this.client?.destroy().catch(() => undefined);
  }
}
