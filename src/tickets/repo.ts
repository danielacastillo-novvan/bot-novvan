import type { DB } from '../database';

export type TicketEstado =
  | 'Abierto' | 'En atención' | 'Derivado a TI' | 'Derivado a Buses' | 'En proceso'
  | 'Resuelto por bot' | 'Resuelto por técnico' | 'Cerrado sin respuesta';

export const ESTADOS_CERRADOS: TicketEstado[] = ['Resuelto por bot', 'Resuelto por técnico', 'Cerrado sin respuesta'];

export interface Ticket {
  id: number;
  codigo: string;
  group_id: string;
  user_id: string;
  user_phone: string | null;
  user_name: string | null;
  cat: string | null;
  texto_original: string;
  estado: TicketEstado;
  categoria: string | null;
  ficha_usada: string | null;
  respuesta_bot: string | null;
  reintentos: number;
  derivado_a: string | null;
  resumen_derivacion: string | null;
  tecnico_asignado: string | null;
  tecnico_notificado: number;
  fecha_toma: string | null;
  fecha_respuesta_bot: string | null;
  fecha_cierre: string | null;
  recordatorio_enviado: number;
  reavisos: number;
  ultimo_aviso: string | null;
  calificacion: string | null;
  mensaje_id_origen: string | null;
  notas: string | null;
  created_at: string;
  updated_at: string;
}

export interface Technician { phone: string; name: string; area: 'TI' | 'Buses'; active: number }
export interface CatUser { key: string; name: string | null; cat: string | null; registered: number; active: number }
export type BotMessageKind = 'confirmar' | 'datos' | 'calificar' | 'tecnico' | 'aprobacion';


/** "12", "T-12", "t-00012", "#T-00012" → 12 */
export function parseTicketRef(v: string): number | null {
  const m = v.trim().match(/^#?\s*(?:t\s*-?\s*)?0*(\d{1,9})$/i);
  return m ? Number(m[1]) : null;
}

export const ticketCode = (id: number) => `T-${String(id).padStart(5, '0')}`;

/** Acceso a tickets, técnicos, personal de CAT y mensajes del bot (SQLite). */
export class TicketRepo {
  constructor(private readonly db: DB, private readonly clock: () => Date = () => new Date()) {}

  private iso() { return this.clock().toISOString(); }

  create(t: { groupId: string; userId: string; userPhone: string | null; userName: string | null; cat: string | null; texto: string; mensajeIdOrigen: string | null }): Ticket {
    const now = this.iso();
    const id = this.db.transaction(() => {
      const r = this.db
        .prepare(`INSERT INTO tickets (group_id, user_id, user_phone, user_name, cat, texto_original, estado, mensaje_id_origen, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, 'Abierto', ?, ?, ?)`)
        .run(t.groupId, t.userId, t.userPhone, t.userName, t.cat, t.texto, t.mensajeIdOrigen, now, now);
      const newId = Number(r.lastInsertRowid);
      this.db.prepare('UPDATE tickets SET codigo = ? WHERE id = ?').run(ticketCode(newId), newId);
      return newId;
    })();
    return this.get(id)!;
  }

  get(id: number): Ticket | null {
    return (this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as Ticket | undefined) ?? null;
  }

  byRef(ref: string): Ticket | null {
    const id = parseTicketRef(ref);
    return id === null ? null : this.get(id);
  }

  update(id: number, fields: Partial<Omit<Ticket, 'id' | 'codigo' | 'created_at'>>): Ticket {
    const keys = Object.keys(fields).filter((k) => (fields as Record<string, unknown>)[k] !== undefined);
    if (keys.length) {
      const sets = keys.map((k) => `${k} = @${k}`).join(', ');
      this.db.prepare(`UPDATE tickets SET ${sets}, updated_at = @updated_at WHERE id = @id`).run({ ...fields, id, updated_at: this.iso() });
    }
    return this.get(id)!;
  }

  appendText(id: number, text: string): Ticket {
    this.db.prepare("UPDATE tickets SET texto_original = texto_original || char(10) || ?, updated_at = ? WHERE id = ?").run(text, this.iso(), id);
    return this.get(id)!;
  }

  /** Ticket abierto reciente de la persona en ese grupo (para anexar mensajes, como en n8n). */
  findOpen(groupId: string, userId: string, sinceIso: string): Ticket | null {
    return (this.db
      .prepare(`SELECT * FROM tickets WHERE group_id = ? AND user_id = ? AND estado IN ('Abierto', 'En atención') AND created_at >= ?
                ORDER BY id DESC LIMIT 1`)
      .get(groupId, userId, sinceIso) as Ticket | undefined) ?? null;
  }

  /** Último ticket de la persona esperando que confirme si se resolvió. */
  awaitingConfirmation(groupId: string, userId: string): Ticket | null {
    return (this.db
      .prepare(`SELECT * FROM tickets WHERE group_id = ? AND user_id = ? AND estado = 'En atención' ORDER BY id DESC LIMIT 1`)
      .get(groupId, userId) as Ticket | undefined) ?? null;
  }

  needingReminder(beforeIso: string): Ticket[] {
    return this.db
      .prepare(`SELECT * FROM tickets WHERE estado = 'En atención' AND recordatorio_enviado = 0 AND fecha_respuesta_bot < ?`)
      .all(beforeIso) as Ticket[];
  }

  toAutoClose(beforeIso: string): Ticket[] {
    return this.db.prepare(`SELECT * FROM tickets WHERE estado = 'En atención' AND fecha_respuesta_bot < ?`).all(beforeIso) as Ticket[];
  }

  /** Derivaciones registradas fuera de horario que aún no se avisaron a los técnicos. */
  pendingTechNotification(): Ticket[] {
    return this.db.prepare(`SELECT * FROM tickets WHERE estado LIKE 'Derivado a %' AND tecnico_notificado = 0 ORDER BY id`).all() as Ticket[];
  }

  /** Casos derivados que nadie tomó y cuyo último aviso a técnicos es anterior a beforeIso. */
  untakenSince(beforeIso: string): Ticket[] {
    return this.db
      .prepare(`SELECT * FROM tickets WHERE estado LIKE 'Derivado a %' AND tecnico_notificado = 1 AND ultimo_aviso IS NOT NULL AND ultimo_aviso <= ? ORDER BY id`)
      .all(beforeIso) as Ticket[];
  }

  openForArea(area: string): Ticket[] {
    return this.db
      .prepare(`SELECT * FROM tickets WHERE derivado_a = ? AND estado IN ('Derivado a TI', 'Derivado a Buses', 'En proceso') ORDER BY id`)
      .all(area) as Ticket[];
  }

  between(fromIso: string, toIso: string): Ticket[] {
    return this.db.prepare('SELECT * FROM tickets WHERE created_at >= ? AND created_at < ? ORDER BY id').all(fromIso, toIso) as Ticket[];
  }

  // ---- mensajes del bot ----
  linkBotMessage(shortId: string, ticketId: number, kind: BotMessageKind, chatId: string) {
    this.db
      .prepare('INSERT OR REPLACE INTO bot_messages (short_id, ticket_id, kind, chat_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(shortId, ticketId, kind, chatId, this.iso());
  }

  findBotMessage(shortId: string): { ticket_id: number; kind: BotMessageKind; chat_id: string } | null {
    return (this.db.prepare('SELECT ticket_id, kind, chat_id FROM bot_messages WHERE short_id = ?').get(shortId) as
      | { ticket_id: number; kind: BotMessageKind; chat_id: string } | undefined) ?? null;
  }

  // ---- preguntas sin ficha ----
  addUnanswered(ticketId: number, cat: string | null, pregunta: string) {
    this.db.prepare('INSERT INTO unanswered_questions (ticket_id, cat, pregunta, created_at) VALUES (?, ?, ?, ?)').run(ticketId, cat, pregunta, this.iso());
  }

  pendingUnanswered(): { id: number; pregunta: string; cat: string | null; created_at: string }[] {
    return this.db.prepare("SELECT id, pregunta, cat, created_at FROM unanswered_questions WHERE estado = 'Pendiente' ORDER BY id").all() as never;
  }

  markUnansweredDone(id: number) {
    return this.db.prepare("UPDATE unanswered_questions SET estado = 'Atendida' WHERE id = ?").run(id).changes > 0;
  }

  // ---- técnicos ----
  technicians(area?: string): Technician[] {
    return (area
      ? this.db.prepare('SELECT * FROM technicians WHERE active = 1 AND area = ? ORDER BY name').all(area)
      : this.db.prepare('SELECT * FROM technicians ORDER BY area, name').all()) as Technician[];
  }

  technician(phone: string | null): Technician | null {
    if (!phone) return null;
    return (this.db.prepare('SELECT * FROM technicians WHERE phone = ? AND active = 1').get(phone) as Technician | undefined) ?? null;
  }

  upsertTechnician(t: { phone: string; name: string; area: 'TI' | 'Buses' }) {
    this.db
      .prepare(`INSERT INTO technicians (phone, name, area, active, created_at) VALUES (?, ?, ?, 1, ?)
                ON CONFLICT(phone) DO UPDATE SET name = excluded.name, area = excluded.area, active = 1`)
      .run(t.phone, t.name, t.area, this.iso());
  }

  removeTechnician(phone: string) {
    return this.db.prepare('DELETE FROM technicians WHERE phone = ?').run(phone).changes > 0;
  }

  // ---- personal de CAT ----
  catUser(...keys: (string | null)[]): CatUser | null {
    for (const k of keys) {
      if (!k) continue;
      const r = this.db.prepare('SELECT * FROM cat_users WHERE key = ?').get(k) as CatUser | undefined;
      if (r) return r;
    }
    return null;
  }

  upsertCatUser(u: { key: string; name?: string | null; cat?: string | null; registered?: boolean }) {
    this.db
      .prepare(`INSERT INTO cat_users (key, name, cat, registered, active, updated_at) VALUES (@key, @name, @cat, @registered, 1, @t)
                ON CONFLICT(key) DO UPDATE SET name = COALESCE(@name, cat_users.name), cat = COALESCE(@cat, cat_users.cat),
                  registered = MAX(cat_users.registered, @registered), active = 1, updated_at = @t`)
      .run({ key: u.key, name: u.name ?? null, cat: u.cat ?? null, registered: u.registered ? 1 : 0, t: this.iso() });
  }

  catUsers(): CatUser[] {
    return this.db.prepare('SELECT * FROM cat_users WHERE registered = 1 ORDER BY cat, name').all() as CatUser[];
  }

  removeCatUser(key: string) {
    return this.db.prepare('DELETE FROM cat_users WHERE key = ?').run(key).changes > 0;
  }
}
