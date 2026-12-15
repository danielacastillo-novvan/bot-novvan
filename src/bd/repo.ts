import type { DB } from '../database';

export type EstadoAccion =
  | 'recolectando' | 'esperando_aprobacion' | 'ejecutando' | 'ejecutada' | 'simulada'
  | 'rechazada' | 'cancelada' | 'no_procede' | 'diagnosticada' | 'error'
  // seguimiento SISOL: esperando el ID → esperando la evaluación del día siguiente → recordatorio enviado
  | 'esperando_sisol' | 'esperando_evaluacion' | 'finalizada' | 'sin_sisol';

export const ESTADOS_ACTIVOS: EstadoAccion[] = ['recolectando', 'esperando_aprobacion', 'ejecutando', 'esperando_sisol'];

export interface SolicitudAccion {
  id: number;
  codigo: string;
  ticket_id: number;
  accion: string;
  estado: EstadoAccion;
  datos: string;
  antes: string | null;
  despues: string | null;
  cambio: string | null;
  filas: number | null;
  modo: string | null;
  solicitante: string | null;
  aprobado_por: string | null;
  motivo: string | null;
  error: string | null;
  seguimiento: string | null;
  sisol_id: string | null;
  recordatorio_en: string | null;
  recordatorio_enviado: number;
  created_at: string;
  updated_at: string;
}

export const codigoAccion = (id: number) => `A-${String(id).padStart(5, '0')}`;

/** "A-12", "a-00012", "12" → 12 */
export function parseCodigoAccion(v: string): number | null {
  const m = v.trim().match(/^#?\s*(?:a\s*-?\s*)?0*(\d{1,9})$/i);
  return m ? Number(m[1]) : null;
}

/** Registro (SQLite) de cada acción sobre Oracle: sirve de estado del trámite y de auditoría. */
export class AccionRepo {
  constructor(private readonly db: DB, private readonly clock: () => Date = () => new Date()) {}
  private iso() { return this.clock().toISOString(); }

  crear(p: { ticketId: number; accion: string; solicitante: string | null; modo: string }): SolicitudAccion {
    const t = this.iso();
    const id = this.db.transaction(() => {
      const r = this.db
        .prepare(`INSERT INTO acciones_bd (ticket_id, accion, estado, solicitante, modo, created_at, updated_at) VALUES (?, ?, 'recolectando', ?, ?, ?, ?)`)
        .run(p.ticketId, p.accion, p.solicitante, p.modo, t, t);
      const n = Number(r.lastInsertRowid);
      this.db.prepare('UPDATE acciones_bd SET codigo = ? WHERE id = ?').run(codigoAccion(n), n);
      return n;
    })();
    return this.get(id)!;
  }

  get(id: number): SolicitudAccion | null {
    return (this.db.prepare('SELECT * FROM acciones_bd WHERE id = ?').get(id) as SolicitudAccion | undefined) ?? null;
  }

  porCodigo(ref: string): SolicitudAccion | null {
    const id = parseCodigoAccion(ref);
    return id === null ? null : this.get(id);
  }

  update(id: number, f: Partial<Omit<SolicitudAccion, 'id' | 'codigo' | 'created_at'>>): SolicitudAccion {
    const keys = Object.keys(f).filter((k) => (f as Record<string, unknown>)[k] !== undefined);
    if (keys.length) {
      this.db.prepare(`UPDATE acciones_bd SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @updated_at WHERE id = @id`)
        .run({ ...f, id, updated_at: this.iso() });
    }
    return this.get(id)!;
  }

  /** Acción en curso (recolectando datos o esperando aprobación) de un ticket. */
  activaDeTicket(ticketId: number): SolicitudAccion | null {
    return (this.db
      .prepare(`SELECT * FROM acciones_bd WHERE ticket_id = ? AND estado IN ('recolectando', 'esperando_aprobacion', 'ejecutando', 'esperando_sisol') ORDER BY id DESC LIMIT 1`)
      .get(ticketId) as SolicitudAccion | undefined) ?? null;
  }

  ultimaDeTicket(ticketId: number): SolicitudAccion | null {
    return (this.db.prepare('SELECT * FROM acciones_bd WHERE ticket_id = ? ORDER BY id DESC LIMIT 1').get(ticketId) as SolicitudAccion | undefined) ?? null;
  }

  /** Cambia de estado solo si sigue en `de` (evita que dos técnicos aprueben a la vez). */
  tomar(id: number, de: EstadoAccion, a: EstadoAccion): boolean {
    return this.db.prepare('UPDATE acciones_bd SET estado = ?, updated_at = ? WHERE id = ? AND estado = ?').run(a, this.iso(), id, de).changes > 0;
  }

  /** Solicitudes SISOL cuyo recordatorio ya toca. */
  recordatoriosPendientes(ahoraIso: string): SolicitudAccion[] {
    return this.db.prepare(`SELECT * FROM acciones_bd WHERE estado = 'esperando_evaluacion' AND recordatorio_enviado = 0 AND recordatorio_en <= ? ORDER BY id`).all(ahoraIso) as SolicitudAccion[];
  }

  /** Esperando el ID de SISOL desde antes de `antesIso` (nadie lo envió). */
  sinSisol(antesIso: string): SolicitudAccion[] {
    return this.db.prepare(`SELECT * FROM acciones_bd WHERE estado = 'esperando_sisol' AND updated_at < ? ORDER BY id`).all(antesIso) as SolicitudAccion[];
  }

  pendientes(): SolicitudAccion[] {
    return this.db.prepare(`SELECT * FROM acciones_bd WHERE estado = 'esperando_aprobacion' ORDER BY id`).all() as SolicitudAccion[];
  }

  recientes(n = 10): SolicitudAccion[] {
    return this.db.prepare(`SELECT * FROM acciones_bd WHERE estado NOT IN ('recolectando') ORDER BY id DESC LIMIT ?`).all(n) as SolicitudAccion[];
  }

  /** Solicitudes de una persona desde una fecha (para el tope diario). */
  contarDesde(solicitante: string, desdeIso: string): number {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM acciones_bd WHERE solicitante = ? AND created_at >= ? AND estado IN ('esperando_aprobacion', 'ejecutando', 'ejecutada', 'simulada')`)
      .get(solicitante, desdeIso) as { n: number };
    return r.n;
  }
}
