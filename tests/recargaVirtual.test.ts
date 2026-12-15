import { beforeEach, describe, expect, it } from 'vitest';
import { tapeoFallido } from '../src/bd/catalogo';
import type { BdConexion, Diagnostico, Fila } from '../src/bd/types';

/** "Oracle" en memoria que entiende los 3 SELECT de la verificación (por nombre de tabla). */
class FakeOracle implements BdConexion {
  tarjetas: Fila[] = [];
  recargas: Fila[] = [];
  movs: Fila[] = [];
  escrituras = 0;
  async execute(sql: string, b: Record<string, unknown> = {}) {
    if (!/^\s*SELECT/i.test(sql)) { this.escrituras++; return { rows: [], rowsAffected: 0 }; }
    const n = b.n;
    const desde = b.desde as Date | undefined;
    if (/RECARGAS_VIRTUALES/.test(sql)) {
      return { rows: this.recargas.filter((r) => r.NUMERO_TARJETA === n && (!desde || +(r.FECHA_VENTA as Date) >= +desde))
        .sort((a, c) => +(c.FECHA_VENTA as Date) - +(a.FECHA_VENTA as Date)), rowsAffected: 0 };
    }
    if (/MOVIMIENTOS/.test(sql) && b.hasta) {
      return { rows: this.movs.filter((m) => m.NUMERO_TARJETA === n && m.SALDO != null && +(m.FECHA_HORA as Date) < +(b.hasta as Date))
        .sort((a, c) => +(c.FECHA_HORA as Date) - +(a.FECHA_HORA as Date)).slice(0, 1), rowsAffected: 0 };
    }
    if (/MOVIMIENTOS/.test(sql)) {
      return { rows: this.movs.filter((m) => m.NUMERO_TARJETA === n && (!desde || +(m.FECHA_HORA as Date) >= +desde))
        .sort((a, c) => +(a.FECHA_HORA as Date) - +(c.FECHA_HORA as Date)), rowsAffected: 0 };
    }
    return { rows: this.tarjetas.filter((t) => t.NUMERO_TARJETA === n), rowsAffected: 0 };
  }
}

const D = (s: string) => { const [f, h = '00:00:00'] = s.split(' '); const [dd, mm, yy] = f.split('/').map(Number); const [H, M, S = 0] = h.split(':').map(Number); return new Date(yy, mm - 1, dd, H, M, S); };
const N = '3567788041';
const datos = (x: Partial<Record<string, string>> = {}) => ({ numero_tarjeta: N, monto: '10.00', fecha_recarga: '30/11/2026 08:24', ya_tapeo: 'si', ...x });
const mov = (f: string, seq: number | null, ev: string, monto: number | null, saldo: number | null, eq: string | null = null): Fila =>
  ({ NUMERO_TARJETA: N, FECHA_HORA: D(f), SECUENCIA: seq, EVENTO: ev, EQUIPO: eq, MONTO: monto, SALDO: saldo });

describe('Verificación de recarga virtual (solo lectura, ficha Tapeo fallido)', () => {
  let db: FakeOracle;
  const run = (d = datos(), ahora = D('01/12/2026 17:07')) => tapeoFallido.diagnosticar!(db, d, ahora) as Promise<Diagnostico>;

  beforeEach(() => {
    db = new FakeOracle();
    db.tarjetas = [{ NUMERO_TARJETA: N, NOMBRE_TITULAR: 'Anónimo', ESTADO: 'EN CIRCULACION', SALDO_ACTUAL: 0.21 }];
    // el caso real del grupo: YAPE 10.00 en lista blanca, sin TAP, el saldo nunca lo sumó
    db.recargas = [{ NUMERO_TARJETA: N, ENTIDAD: 'BCP', FECHA_VENTA: D('30/11/2026 08:24'), MONTO: 10, FECHA_ESTADO: D('30/11/2026 08:27'), OBSERVACION: 'EN LISTA BLANCA' }];
    db.movs = [
      mov('13/11/2026 09:36:22', 77, 'VAL', 3.2, 13.01, 'VPE430'),
      mov('30/11/2026 08:24:34', null, 'YAPE', 10, null),
      mov('30/11/2026 08:57:18', 78, 'VAL', 3.2, 9.81, 'VPE430'),
      mov('30/11/2026 11:20:50', 79, 'VAL', 3.2, 6.61, 'VPE430'),
      mov('30/11/2026 16:44:44', 80, 'VAL', 3.2, 3.41, 'VPE430'),
      mov('04/12/2026 10:43:52', 81, 'VAL', 3.2, 0.21, 'VPE430'),
    ];
  });

  it('caso real 3567788041 (al día siguiente): confirma tapeo fallido y da los datos para SISOL', async () => {
    const r = await run();
    expect(r.tipo).toBe('responder');
    if (r.tipo === 'responder') expect(r.seguimiento).toEqual({ tipo: 'tapeo_fallido', tarjeta: N, monto: '10.00', fecha: '30/11/2026' });
    expect(r.mensaje).toContain('Tapeo fallido confirmado');
    expect(r.mensaje).toContain('16 - REC VIRTUAL REGULARIZACION');
    expect(r.mensaje).toContain('S/ 10.00');
    expect(r.mensaje).toContain('30/11/2026');
    expect(r.mensaje).toContain('No recargues por MGS');
    expect(db.escrituras).toBe(0);
  });

  it('el mismo caso consultado el 10/12: más de 7 días → recarga vencida', async () => {
    const r = await run(datos(), D('10/12/2026 06:46'));
    expect(r.tipo).toBe('responder');
    expect(r.mensaje).toContain('recarga vencida');
    expect(r.mensaje).toContain('10 días');
    expect(r.mensaje).toContain('30/11/2026 08:24');
  });

  it('todavía no está en lista blanca → esperar 15 minutos', async () => {
    db.recargas[0].OBSERVACION = 'PENDIENTE';
    const r = await run();
    expect(r.mensaje).toContain('todavía no está en lista blanca');
    expect(r.mensaje).toContain('15 minutos');
  });

  it('en lista blanca pero el usuario aún no tapeó → que tapee', async () => {
    const r = await run(datos({ ya_tapeo: 'no' }));
    expect(r.mensaje).toContain('todavía no se ha tapeado');
  });

  it('hubo TAP y el saldo quedó bien → la recarga sí se aplicó', async () => {
    db.movs.splice(2, 0, mov('30/11/2026 08:40:00', 78, 'TAP', 10, 23.01, 'VPE420'));
    db.movs[3] = mov('30/11/2026 08:57:18', 79, 'VAL', 3.2, 19.81, 'VPE430');
    const r = await run();
    expect(r.mensaje).toContain('sí se aplicó');
    expect(r.mensaje).not.toContain('autoextorno');
  });

  it('hubo TAP pero el saldo no sumó la recarga → tapeo fallido (no quedó reflejado)', async () => {
    db.movs.splice(2, 0, mov('30/11/2026 08:40:00', 78, 'TAP', 10, 13.01, 'VPE420'));
    const r = await run();
    expect(r.mensaje).toContain('no quedó reflejado');
    expect(r.mensaje).toContain('antes tenía S/ 13.01');
    expect(r.mensaje).toContain('debió quedar en S/ 23.01');
    if (r.tipo === 'responder') expect(r.seguimiento?.tipo).toBe('tapeo_fallido');
  });

  it('hubo TAP pero en la siguiente validación el saldo volvió → autoextorno', async () => {
    db.movs.splice(2, 0, mov('30/11/2026 08:40:00', 78, 'TAP', 10, 23.01, 'VPE420'));
    const r = await run();
    expect(r.mensaje).toContain('autoextorno');
    expect(r.mensaje).toContain('16 - REC VIRTUAL REGULARIZACION');
    if (r.tipo === 'responder') expect(r.seguimiento?.tipo).toBe('autoextorno');
  });

  it('en lista blanca pero sin movimiento en el histórico → derivar a TI', async () => {
    db.movs = db.movs.filter((m) => m.EVENTO !== 'YAPE');
    const r = await run();
    expect(r.tipo).toBe('derivar');
  });

  it('monto que no coincide → vuelve a pedir monto y fecha mostrando las recargas', async () => {
    const r = await run(datos({ monto: '20.00' }));
    expect(r.tipo).toBe('repedir');
    if (r.tipo === 'repedir') expect(r.campos).toEqual(['monto', 'fecha_recarga']);
    expect(r.mensaje).toContain('S/ 10.00');
  });

  it('tarjeta inexistente → vuelve a pedir el número', async () => {
    const r = await run(datos({ numero_tarjeta: '9999999999' }));
    expect(r.tipo).toBe('repedir');
  });

  it('tarjeta bloqueada → ficha Recarga no efectuada', async () => {
    db.tarjetas[0].ESTADO = 'BLOQUEADA';
    const r = await run();
    expect(r.mensaje).toContain('BLOQUEADA');
    expect(r.mensaje).toContain('Recarga no efectuada');
  });

  it('valida y normaliza los datos que da el CAT', () => {
    const c = Object.fromEntries(tapeoFallido.campos.map((x) => [x.nombre, x]));
    expect(c.monto.normalizar!('S/ 10')).toBe('10.00');
    expect(c.monto.normalizar!('10,5')).toBe('10.50');
    expect(c.ya_tapeo.normalizar!('Sí, ya tapeó')).toBe('si');
    expect(c.fecha_recarga.validar!('31/02/2026 08:00')).not.toBeNull();
    expect(c.fecha_recarga.validar!('30/11/2026')).toBeNull();
    expect(c.numero_tarjeta.validar!(c.numero_tarjeta.normalizar!('3567 7880 41'))).toBeNull();
  });
});
