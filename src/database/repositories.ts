import type { DB } from './index';

const now = () => new Date().toISOString();

export type GroupRow = { id: string; name: string; authorized: number; participants: number | null; updated_at: string };

export class Repos {
  constructor(private readonly db: DB) {}

  upsertGroup(id: string, name: string, participants: number | null) {
    this.db
      .prepare(
        `INSERT INTO groups (id, name, participants, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, participants = excluded.participants, updated_at = excluded.updated_at`,
      )
      .run(id, name, participants, now());
  }

  listGroups(): GroupRow[] {
    return this.db.prepare('SELECT * FROM groups ORDER BY authorized DESC, name').all() as GroupRow[];
  }

  setGroupAuthorized(id: string, authorized: boolean): boolean {
    return this.db.prepare('UPDATE groups SET authorized = ?, updated_at = ? WHERE id = ?').run(authorized ? 1 : 0, now(), id).changes > 0;
  }

  groupName(id: string): string | null {
    const r = this.db.prepare('SELECT name FROM groups WHERE id = ?').get(id) as { name: string } | undefined;
    return r?.name ?? null;
  }

  isGroupAuthorized(id: string): boolean {
    const r = this.db.prepare('SELECT authorized FROM groups WHERE id = ?').get(id) as { authorized: number } | undefined;
    return r?.authorized === 1;
  }

  touchUser(id: string, name: string | null) {
    const t = now();
    this.db
      .prepare(
        `INSERT INTO users (id, name, first_seen, last_seen) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = COALESCE(excluded.name, users.name), last_seen = excluded.last_seen`,
      )
      .run(id, name, t, t);
  }

  /** Marca el mensaje como procesado. Devuelve false si ya se había procesado (duplicado). */
  markProcessed(messageId: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO processed_messages (message_id, created_at) VALUES (?, ?)').run(messageId, now()).changes > 0;
  }

  logCommand(e: { messageId: string; groupId: string; userId: string; command: string; status: string }) {
    this.db
      .prepare('INSERT INTO command_log (message_id, group_id, user_id, command, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(e.messageId, e.groupId, e.userId, e.command, e.status, now());
  }

  logError(scope: string, err: unknown) {
    const e = err instanceof Error ? err : new Error(String(err));
    this.db.prepare('INSERT INTO error_log (scope, message, detail, created_at) VALUES (?, ?, ?, ?)').run(scope, e.message, e.stack ?? null, now());
  }

  /** Limpia el registro de mensajes procesados con más de N días. */
  pruneProcessed(days = 7) {
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    this.db.prepare('DELETE FROM processed_messages WHERE created_at < ?').run(cutoff);
  }

  // ----- Ajustes editables (panel) -----
  getSetting(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  setSetting(key: string, value: string) {
    this.db
      .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .run(key, value, now());
  }

  // ----- Consumo de IA -----
  logAiUsage(e: { groupId: string | null; userId: string | null; model: string; inputTokens: number; outputTokens: number; latencyMs: number; status: string; error?: string | null }) {
    this.db
      .prepare('INSERT INTO ai_usage (group_id, user_id, model, input_tokens, output_tokens, latency_ms, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(e.groupId, e.userId, e.model, e.inputTokens, e.outputTokens, e.latencyMs, e.status, e.error ?? null, now());
  }

  /** Tokens usados desde el inicio del día (hora local del servidor). */
  tokensUsedToday(): number {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const r = this.db
      .prepare("SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS t FROM ai_usage WHERE created_at >= ? AND status <> 'embed'")
      .get(start.toISOString()) as { t: number };
    return r.t;
  }
}
