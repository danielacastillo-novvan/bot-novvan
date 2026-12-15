/** Mensaje entrante normalizado, independiente de la librería de WhatsApp. */
export interface IncomingMessage {
  id: string;               // id único del mensaje (serializado)
  shortId: string;          // id corto (igual en reacciones y citas)
  chatId: string;           // id del chat (grupo: ...@g.us)
  isGroup: boolean;
  groupName: string | null;
  senderId: string;         // quién escribió (en grupos, el participante; puede ser @lid)
  senderName: string | null;
  body: string;             // texto o pie de foto
  type: string;             // chat | image | document | audio | ptt | video
  fromMe: boolean;
  timestamp: number;        // segundos epoch
  quotedShortId: string | null;   // si responde citando otro mensaje
  /** Solo en imágenes: descarga la imagen como data URL (sin marcar visto). null si no se pudo o es muy grande. */
  descargarImagen?: () => Promise<string | null>;
  /** Responde citando el mensaje original. */
  reply(text: string): Promise<void>;
  react(emoji: string): Promise<void>;
}

export interface IncomingReaction {
  messageShortId: string;   // mensaje al que reaccionaron
  chatId: string;
  senderId: string;
  emoji: string;            // vacío si quitaron la reacción
}

export interface IncomingVote {
  messageShortId: string;   // encuesta votada
  chatId: string;
  voterId: string;
  options: string[];        // opciones elegidas (vacío si quitó el voto)
}

export interface SentMessage { id: string; shortId: string }

/** Lo que el bot necesita para hablar por WhatsApp (permite pruebas sin WhatsApp). */
export interface Messenger {
  sendToChat(chatId: string, text: string, opts?: { quotedId?: string | null; mentions?: string[] }): Promise<SentMessage | null>;
  sendDirect(phone: string, text: string): Promise<SentMessage | null>;
  /** Encuesta de una sola opción: reemplaza a los botones de la API oficial (no existen en grupos). */
  sendPoll(chatId: string, question: string, options: string[], opts?: { quotedId?: string | null }): Promise<SentMessage | null>;
  react(messageId: string, emoji: string): Promise<void>;
  /** "escribiendo…" (y marca como leído). Dura ~25 s; volver a llamarlo para mantenerlo. */
  typing(chatId: string): Promise<void>;
  /** Teléfono 51XXXXXXXXX de un id de WhatsApp (…@c.us o …@lid). */
  resolvePhone(waId: string): Promise<string | null>;
}

export type ConnectionState = 'starting' | 'qr' | 'authenticated' | 'ready' | 'disconnected' | 'auth_failure';

/** "@51999…" para mencionar en el texto. */
export const mentionTag = (waId: string) => `@${waId.split('@')[0]}`;
