import type { DB } from '../database';
import type { ChatTurn } from '../ai/types';

export interface MemoryOptions {
  exchanges: number;      // intercambios previos que se envían a la IA
  windowMs: number;       // inactividad tras la cual la conversación empieza de cero
  retentionDays: number;  // borrado automático
  maxCharsPerTurn?: number;
  now?: () => number;
}

/**
 * Historial de conversación aislado por (grupo, persona): lo que pregunta una persona
 * nunca se mezcla con lo de otra, ni entre grupos.
 */
export class ConversationMemory {
  constructor(private readonly db: DB, private readonly opts: MemoryOptions) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  /** Últimos intercambios recientes, del más antiguo al más nuevo. */
  history(groupId: string, userId: string): ChatTurn[] {
    if (this.opts.exchanges <= 0) return [];
    const since = new Date(this.now() - this.opts.windowMs).toISOString();
    const rows = this.db
      .prepare(
        `SELECT role, content, created_at FROM conversation_turns
         WHERE group_id = ? AND user_id = ? AND created_at >= ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(groupId, userId, since, this.opts.exchanges * 2) as { role: 'user' | 'assistant'; content: string }[];
    const turns = rows.reverse().map((r) => ({ role: r.role, content: r.content }));
    // siempre empezar con una pregunta del usuario
    while (turns.length && turns[0].role !== 'user') turns.shift();
    return turns;
  }

  /** Guarda un intercambio completo (solo si la IA respondió). */
  append(groupId: string, userId: string, question: string, answer: string) {
    const max = this.opts.maxCharsPerTurn ?? 2000;
    const ins = this.db.prepare('INSERT INTO conversation_turns (group_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)');
    const t1 = new Date(this.now()).toISOString();
    this.db.transaction(() => {
      ins.run(groupId, userId, 'user', question.slice(0, max), t1);
      ins.run(groupId, userId, 'assistant', answer.slice(0, max), t1);
    })();
  }

  /** Borra la conversación de una persona en un grupo (comando !nuevo). */
  reset(groupId: string, userId: string): number {
    return this.db.prepare('DELETE FROM conversation_turns WHERE group_id = ? AND user_id = ?').run(groupId, userId).changes;
  }

  /** Borra el historial más antiguo que la retención configurada. */
  prune(): number {
    const cutoff = new Date(this.now() - this.opts.retentionDays * 86_400_000).toISOString();
    return this.db.prepare('DELETE FROM conversation_turns WHERE created_at < ?').run(cutoff).changes;
  }

  /** Última pregunta reciente (para mejorar la búsqueda en documentos en preguntas de seguimiento). */
  lastQuestion(groupId: string, userId: string): string | null {
    const h = this.history(groupId, userId);
    for (let i = h.length - 1; i >= 0; i--) if (h[i].role === 'user') return h[i].content;
    return null;
  }
}
