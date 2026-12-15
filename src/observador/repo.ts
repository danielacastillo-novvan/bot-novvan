import type { DB } from '../database';

export interface Observacion {
  id: number;
  group_id: string;
  grupo: string | null;
  user_id: string;
  nombre: string | null;
  texto: string;
  categoria_ia: string | null;
  motivo_ia: string | null;
  tarjeta: string | null;
  resultado_bd: string | null;
  detalle: string | null;
  reporte_short_id: string | null;
  veredicto: string | null;
  nota: string | null;
  /** Datos del caso extraídos del texto y las imágenes. */
  datos: string | null;
  /** shortIds de los mensajes del caso, separados por coma (para unir las respuestas de TI que los citan). */
  msg_ids: string | null;
  created_at: string;
}

export interface RespuestaTi {
  id: number;
  observacion_id: number | null;
  group_id: string;
  user_id: string;
  nombre: string | null;
  texto: string;
  solucion: string | null;
  enlace: 'cita' | 'probable' | null;
  estado: 'pendiente' | 'aprendido' | 'descartado';
  aviso_short_id: string | null;
  embedding: Buffer | null;
  created_at: string;
}

/** Caso resuelto (respuesta aprendida + su caso). */
export interface CasoResuelto { respuesta_id: number; observacion_id: number; tipo: string | null; problema: string; datos: string | null; solucion: string; embedding: Buffer | null; created_at: string }

export class ObservacionRepo {
  constructor(private readonly db: DB, private readonly clock: () => Date = () => new Date()) {}

  crear(o: Omit<Observacion, 'id' | 'created_at' | 'reporte_short_id' | 'veredicto' | 'nota' | 'datos' | 'msg_ids'> & { datos?: string | null; msg_ids?: string | null }): Observacion {
    const r = this.db.prepare(
      `INSERT INTO observaciones (group_id, grupo, user_id, nombre, texto, categoria_ia, motivo_ia, tarjeta, resultado_bd, detalle, datos, msg_ids, created_at)
       VALUES (@group_id, @grupo, @user_id, @nombre, @texto, @categoria_ia, @motivo_ia, @tarjeta, @resultado_bd, @detalle, @datos, @msg_ids, @created_at)`,
    ).run({ datos: null, msg_ids: null, ...o, created_at: this.clock().toISOString() });
    return this.get(Number(r.lastInsertRowid))!;
  }

  get(id: number): Observacion | null {
    return (this.db.prepare('SELECT * FROM observaciones WHERE id = ?').get(id) as Observacion | undefined) ?? null;
  }

  porReporte(shortId: string): Observacion | null {
    return (this.db.prepare('SELECT * FROM observaciones WHERE reporte_short_id = ?').get(shortId) as Observacion | undefined) ?? null;
  }

  update(id: number, f: Partial<Pick<Observacion, 'reporte_short_id' | 'veredicto' | 'nota'>>) {
    const keys = Object.keys(f).filter((k) => (f as Record<string, unknown>)[k] !== undefined);
    if (keys.length) this.db.prepare(`UPDATE observaciones SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...f, id });
  }

  desde(iso: string): Observacion[] {
    return this.db.prepare('SELECT * FROM observaciones WHERE created_at >= ? ORDER BY id').all(iso) as Observacion[];
  }

  /** Caso cuyo mensaje (shortId) citó TI. */
  porMensaje(groupId: string, shortId: string): Observacion | null {
    const rows = this.db.prepare(`SELECT * FROM observaciones WHERE group_id = ? AND (',' || msg_ids || ',') LIKE ? ORDER BY id DESC LIMIT 1`)
      .all(groupId, `%,${shortId},%`) as Observacion[];
    return rows[0] ?? null;
  }

  /** Casos recientes del grupo (más nuevos primero), con cuántas respuestas de TI ya tienen. */
  recientesDelGrupo(groupId: string, desdeIso: string): (Observacion & { respuestas: number })[] {
    return this.db.prepare(
      `SELECT o.*, (SELECT COUNT(*) FROM respuestas_ti r WHERE r.observacion_id = o.id) AS respuestas
       FROM observaciones o WHERE o.group_id = ? AND o.created_at >= ? ORDER BY o.id DESC LIMIT 20`,
    ).all(groupId, desdeIso) as (Observacion & { respuestas: number })[];
  }

  // ---------- respuestas de TI ----------
  crearRespuesta(r: Pick<RespuestaTi, 'observacion_id' | 'group_id' | 'user_id' | 'nombre' | 'texto' | 'solucion' | 'enlace'>): RespuestaTi {
    const res = this.db.prepare(
      `INSERT INTO respuestas_ti (observacion_id, group_id, user_id, nombre, texto, solucion, enlace, created_at)
       VALUES (@observacion_id, @group_id, @user_id, @nombre, @texto, @solucion, @enlace, @created_at)`,
    ).run({ ...r, created_at: this.clock().toISOString() });
    return this.respuesta(Number(res.lastInsertRowid))!;
  }

  respuesta(id: number): RespuestaTi | null {
    return (this.db.prepare('SELECT * FROM respuestas_ti WHERE id = ?').get(id) as RespuestaTi | undefined) ?? null;
  }

  respuestaPorAviso(shortId: string): RespuestaTi | null {
    return (this.db.prepare('SELECT * FROM respuestas_ti WHERE aviso_short_id = ?').get(shortId) as RespuestaTi | undefined) ?? null;
  }

  updateRespuesta(id: number, f: Partial<Pick<RespuestaTi, 'aviso_short_id' | 'estado' | 'solucion' | 'embedding'>>) {
    const keys = Object.keys(f).filter((k) => (f as Record<string, unknown>)[k] !== undefined);
    if (keys.length) this.db.prepare(`UPDATE respuestas_ti SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...f, id });
  }

  /** Casos resueltos (respuestas marcadas "aprender"), más nuevos primero. */
  casosResueltos(limite = 500): CasoResuelto[] {
    return this.db.prepare(
      `SELECT r.id AS respuesta_id, o.id AS observacion_id, o.categoria_ia AS tipo, o.texto AS problema, o.datos AS datos,
              COALESCE(r.solucion, r.texto) AS solucion, r.embedding AS embedding, r.created_at AS created_at
       FROM respuestas_ti r JOIN observaciones o ON o.id = r.observacion_id
       WHERE r.estado = 'aprendido' ORDER BY r.id DESC LIMIT ?`,
    ).all(limite) as CasoResuelto[];
  }

  contarRespuestas(desdeIso: string) {
    return this.db.prepare(
      `SELECT COUNT(*) AS total, SUM(estado = 'aprendido') AS aprendidas, SUM(estado = 'pendiente') AS pendientes FROM respuestas_ti WHERE created_at >= ?`,
    ).get(desdeIso) as { total: number; aprendidas: number | null; pendientes: number | null };
  }
}
