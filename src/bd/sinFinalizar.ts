/**
 * TAPEO SIN FINALIZAR (solo lectura)
 * ----------------------------------
 * El usuario ya tapeó y la recarga se cargó, pero la recarga virtual quedó ABIERTA (no se finalizó).
 * Por eso su aplicativo no le deja hacer otra recarga. Hoy se arregla con "Finalizar" en la web;
 * más adelante (fase 2) el bot llamará al package de Oracle. Aquí SOLO se detecta, no se modifica nada.
 *
 * Base de PRUEBA: RECAUDO_PRUEBA.RECARGAS_VIRTUALES con FINALIZADA ('S'/'N'), FECHA_TAPEO y FECHA_FINALIZACION.
 * TODO producción: poner la tabla/columnas reales que indican que una recarga está "sin finalizar".
 */
import { RV } from './catalogo';
import type { BdConexion, Fila } from './types';

export type ResultadoSinFinalizar = 'SIN_FINALIZAR' | 'ABIERTA_SIN_TAPEO' | 'SIN_RECARGA_ABIERTA' | 'TARJETA_NO_EXISTE';

export interface VerificacionSinFinalizar {
  resultado: ResultadoSinFinalizar;
  /** Texto para el reporte. */
  detalle: string;
  /** Recarga que correspondería finalizar (fase 2). */
  recarga?: { id: unknown; entidad: string; monto: number; venta: Date; tapeo: Date | null };
}

const pad = (n: number) => String(n).padStart(2, '0');
const f = (v: unknown) => { const d = v as Date; return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const soles = (v: unknown) => `S/ ${Number(v ?? 0).toFixed(2)}`;

export async function verificarSinFinalizar(cx: BdConexion, tarjeta: string): Promise<VerificacionSinFinalizar> {
  const t = (await cx.execute(`SELECT NUMERO_TARJETA, ESTADO, SALDO_ACTUAL FROM ${RV.tarjetas} WHERE NUMERO_TARJETA = :n`, { n: tarjeta })).rows[0];
  if (!t) return { resultado: 'TARJETA_NO_EXISTE', detalle: `La tarjeta ${tarjeta} no existe en la base.` };

  // Recargas virtuales abiertas (no finalizadas) de la tarjeta
  const abiertas = (await cx.execute(
    `SELECT ID_RECARGA, ENTIDAD, FECHA_VENTA, MONTO, OBSERVACION, FECHA_TAPEO
       FROM ${RV.recargas} WHERE NUMERO_TARJETA = :n AND FINALIZADA = 'N' ORDER BY FECHA_VENTA DESC`, { n: tarjeta })).rows;
  if (!abiertas.length) {
    const ult = (await cx.execute(
      `SELECT * FROM (SELECT FECHA_VENTA, MONTO, FECHA_FINALIZACION FROM ${RV.recargas} WHERE NUMERO_TARJETA = :n ORDER BY FECHA_VENTA DESC) WHERE ROWNUM = 1`,
      { n: tarjeta })).rows[0];
    return { resultado: 'SIN_RECARGA_ABIERTA',
      detalle: ult
        ? `No tiene recargas virtuales abiertas. La última (${soles(ult.MONTO)} del ${f(ult.FECHA_VENTA)}) está finalizada${ult.FECHA_FINALIZACION ? ` desde el ${f(ult.FECHA_FINALIZACION)}` : ''}.`
        : 'No tiene recargas virtuales registradas.' };
  }

  // ¿Alguna abierta ya fue tapeada? (FECHA_TAPEO o un TAP del mismo monto en el histórico)
  for (const r of abiertas) {
    const venta = r.FECHA_VENTA as Date;
    let tapeo = (r.FECHA_TAPEO as Date | null) ?? null;
    if (!tapeo) {
      const tap = (await cx.execute(
        `SELECT * FROM (SELECT FECHA_HORA FROM ${RV.movimientos}
                         WHERE NUMERO_TARJETA = :n AND EVENTO = 'TAP' AND MONTO = :m AND FECHA_HORA >= :desde ORDER BY FECHA_HORA)
          WHERE ROWNUM = 1`, { n: tarjeta, m: Number(r.MONTO), desde: venta })).rows[0] as Fila | undefined;
      tapeo = (tap?.FECHA_HORA as Date | undefined) ?? null;
    }
    if (tapeo) {
      return { resultado: 'SIN_FINALIZAR',
        detalle: `Recarga ${soles(r.MONTO)} (${String(r.ENTIDAD ?? '')}) del ${f(venta)}, tapeada el ${f(tapeo)}, sigue SIN FINALIZAR. Saldo actual: ${soles(t.SALDO_ACTUAL)}.`,
        recarga: { id: r.ID_RECARGA, entidad: String(r.ENTIDAD ?? ''), monto: Number(r.MONTO), venta, tapeo } };
    }
  }
  const r = abiertas[0];
  return { resultado: 'ABIERTA_SIN_TAPEO',
    detalle: `Tiene una recarga abierta (${soles(r.MONTO)} ${String(r.ENTIDAD ?? '')} del ${f(r.FECHA_VENTA)}, ${String(r.OBSERVACION ?? '')}) pero todavía no se tapea: no es "sin finalizar", falta que el usuario tapee.` };
}
