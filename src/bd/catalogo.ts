/**
 * CATÁLOGO DE ACCIONES SOBRE LA BASE DE DATOS
 * ===========================================
 * Cada acción es un trámite que el bot resuelve directamente en Oracle, en lugar de buscar en las fichas de Drive.
 * Hay dos clases:
 *   - SOLO LECTURA (`diagnosticar`): consulta la base y responde qué corresponde. No modifica nada.
 *   - CON CAMBIO (`consultar` + `ejecutar` + `describirCambio`): modifica la base, con aprobación de TI.
 *
 * Para activar una acción:
 *   1. Completa todos los "TODO" (tabla, columnas y el cambio exacto).
 *   2. Prueba el SELECT y el UPDATE a mano en SQL Developer con un registro de prueba.
 *   3. Cambia `lista: false` → `lista: true`.
 *   4. Deja ACCIONES_MODO=simulacion en el .env, prueba desde el grupo y revisa con !acciones.
 *   5. Solo entonces pasa a ACCIONES_MODO=real.
 *
 * Reglas para el SQL:
 *   - Los valores SIEMPRE como variables (:numero), nunca pegados en el texto del SQL.
 *   - El UPDATE debe filtrar por la clave primaria de la fila leída en `consultar` (ej. WHERE ID_TARJETA = :id).
 *   - Oracle devuelve los nombres de columna en MAYÚSCULAS: actual[0].SALDO, no actual[0].saldo.
 *   - No hagas COMMIT dentro de la acción: el bot confirma o deshace todo al final.
 */
import type { AccionBD, Fila, Seguimiento } from './types';

const soloDigitos = (v: string) => v.replace(/\D/g, '');

// =============================================================================================
// Recarga virtual que no se refleja (tapeo fallido / vencida / autoextorno)  —  SOLO LECTURA
// ---------------------------------------------------------------------------------------------
// El bot NO modifica nada: consulta la base, aplica la ficha "Tapeo fallido" y le dice al CAT qué
// corresponde (esperar, recarga vencida, solicitud en SISOL, autoextorno o derivar a TI).
// Tablas: las de la base de PRUEBA (oracle/prueba). TODO producción: poner los nombres reales.
// =============================================================================================
export const RV = {
  tarjetas: 'RECAUDO_PRUEBA.TARJETAS',
  movimientos: 'RECAUDO_PRUEBA.MOVIMIENTOS',
  recargas: 'RECAUDO_PRUEBA.RECARGAS_VIRTUALES',
  diasVencida: 7,                                   // ficha: más de 7 días = recarga vencida
  eventosRecarga: ['YAPE', 'PLIN', 'PLB', 'RV'],    // eventos con los que la recarga aparece en el histórico
};

const pad = (n: number) => String(n).padStart(2, '0');
const fecha = (v: unknown) => {
  const d = v instanceof Date ? v : new Date(String(v));
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const soloFecha = (v: unknown) => fecha(v).slice(0, 10);
const soles = (v: unknown) => `S/ ${Number(v ?? 0).toFixed(2)}`;
const igual = (a: unknown, b: number) => Math.abs(Number(a) - b) < 0.005;

/** "30/11/2026 08:24" o "30/11/2026" → Date local */
function leerFecha(v: string): Date | null {
  const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2}))?$/);
  if (!m) return null;
  const d = new Date(+m[3], +m[2] - 1, +m[1], +(m[4] ?? 0), +(m[5] ?? 0));
  return Number.isNaN(d.getTime()) || d.getMonth() !== +m[2] - 1 ? null : d;
}

const SISOL_16 = 'Operación *1 - COSAC I*, tipo de solicitud *16 - REC VIRTUAL REGULARIZACION*';

export const tapeoFallido: AccionBD = {
  id: 'tapeo_fallido',
  nombre: 'Verificación de recarga virtual (tapeo fallido)',
  lista: true,
  descripcion:
    'Recarga virtual (Yape, Plin, banca, app) que no se refleja en la tarjeta del usuario: recargó y no le sube el saldo, ' +
    'tapeó en el tótem y no se cargó, la recarga quedó pendiente o "no le recarga". NO aplica a cobros indebidos en ' +
    'validadores, fallas de equipos, tótems sin red para todos los usuarios ni recargas en efectivo en taquilla.',
  palabrasClave: [/recarg/, /recrag/, /tape/, /yape/, /plin/, /lista blanca/, /no (le )?(sube|carga|refleja|aparece)/, /saldo/],
  campos: [
    {
      nombre: 'numero_tarjeta',
      etiqueta: 'Número de la tarjeta',
      descripcion: 'número de la tarjeta del usuario (10 dígitos)',
      clave: true,
      normalizar: soloDigitos,
      validar: (v) => (/^\d{10}$/.test(v) ? null : 'El número de tarjeta debe tener 10 dígitos.'),
    },
    {
      nombre: 'monto',
      etiqueta: 'Monto de la recarga',
      descripcion: 'monto recargado en soles, solo el número (ej. 10 o 10.00)',
      normalizar: (v) => { const n = Number(v.replace(',', '.').replace(/[^\d.]/g, '')); return Number.isFinite(n) && n > 0 ? n.toFixed(2) : v; },
      validar: (v) => (/^\d{1,3}\.\d{2}$/.test(v) && Number(v) > 0 ? null : 'El monto debe ser un número en soles (ej. 10.00).'),
    },
    {
      nombre: 'fecha_recarga',
      etiqueta: 'Fecha y hora de la recarga',
      descripcion: 'fecha y hora de la recarga en formato DD/MM/AAAA HH:MM. Convierte "hoy", "ayer", "el lunes" usando la fecha actual. Si no dio la hora, solo DD/MM/AAAA',
      validar: (v) => (leerFecha(v) ? null : 'La fecha debe ser válida, por ejemplo 30/11/2026 08:24.'),
    },
    {
      nombre: 'ya_tapeo',
      etiqueta: '¿El usuario ya tapeó en el tótem? (sí / no)',
      descripcion: '"si" si el usuario ya tapeó la tarjeta en el tótem después de recargar, "no" si todavía no',
      normalizar: (v) => (/^\s*s/i.test(v) ? 'si' : /^\s*n/i.test(v) ? 'no' : v),
      validar: (v) => (v === 'si' || v === 'no' ? null : 'Indica si el usuario ya tapeó: sí o no.'),
    },
    {
      nombre: 'lista_blanca',
      etiqueta: 'Si la recarga figura en lista blanca',
      descripcion: 'lo que diga la persona sobre si la recarga figura en lista blanca (si, no o no sabe)',
      opcional: true,
    },
  ],

  async diagnosticar(cx, d, ahora) {
    const monto = Number(d.monto);
    const dicha = leerFecha(d.fecha_recarga)!;

    // 1) La tarjeta
    const t = (await cx.execute(
      `SELECT NUMERO_TARJETA, NOMBRE_TITULAR, ESTADO, FECHA_BLOQUEO, MOTIVO_BLOQUEO, SALDO_ACTUAL
         FROM ${RV.tarjetas} WHERE NUMERO_TARJETA = :n`, { n: d.numero_tarjeta })).rows[0];
    if (!t) return { tipo: 'repedir', campos: ['numero_tarjeta'], mensaje: `No encontré la tarjeta *${d.numero_tarjeta}* en la base. Revisa el número y envíamelo de nuevo.` };

    // 2) La recarga virtual (la del mismo monto más cercana a la fecha que dio el CAT)
    const desde = new Date(dicha.getTime() - 30 * 864e5);
    const recargas = (await cx.execute(
      `SELECT ENTIDAD, FECHA_VENTA, MONTO, FECHA_ESTADO, OBSERVACION
         FROM ${RV.recargas} WHERE NUMERO_TARJETA = :n AND FECHA_VENTA >= :desde ORDER BY FECHA_VENTA DESC`,
      { n: d.numero_tarjeta, desde })).rows;
    const mismas = recargas.filter((r) => igual(r.MONTO, monto));
    if (!mismas.length) {
      if (!recargas.length) {
        return { tipo: 'derivar', resumen: `Sin recargas virtuales registradas en 30 días para ${d.numero_tarjeta} (${soles(monto)} el ${d.fecha_recarga})`,
          mensaje: `No figura ninguna recarga virtual para la tarjeta *${d.numero_tarjeta}* en los últimos 30 días. Derivé el caso a TI para que lo revisen; ten a la mano el comprobante del usuario (fecha, hora y número de operación).` };
      }
      return { tipo: 'repedir', campos: ['monto', 'fecha_recarga'],
        mensaje: `No encontré una recarga virtual de *${soles(monto)}* para la tarjeta *${d.numero_tarjeta}*. Las recargas virtuales registradas son:\n` +
          recargas.slice(0, 5).map((r) => `• ${soles(r.MONTO)} — ${fecha(r.FECHA_VENTA)} (${String(r.ENTIDAD ?? '')}, ${String(r.OBSERVACION ?? '')})`).join('\n') +
          `\nRevisa el monto y la fecha con el usuario.` };
    }
    const rv = mismas.reduce((a, b) => (Math.abs(+(b.FECHA_VENTA as Date) - +dicha) < Math.abs(+(a.FECHA_VENTA as Date) - +dicha) ? b : a));
    const venta = rv.FECHA_VENTA as Date;
    const desc = `La recarga de *${soles(monto)}* (${String(rv.ENTIDAD ?? 'virtual')}) del *${fecha(venta)}*`;

    // 3) Tarjeta bloqueada
    if (String(t.ESTADO).toUpperCase().includes('BLOQUE')) {
      return { tipo: 'responder', resumen: 'Tarjeta bloqueada',
        mensaje: `La tarjeta *${d.numero_tarjeta}* está *BLOQUEADA*${t.FECHA_BLOQUEO ? ` desde el ${fecha(t.FECHA_BLOQUEO)}` : ''}${t.MOTIVO_BLOQUEO ? ` (${String(t.MOTIVO_BLOQUEO)})` : ''}, así que la recarga no se le puede aplicar. Revisa la ficha *Recarga no efectuada*.` };
    }

    // 4) Más de 7 días → recarga vencida
    const dia = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dias = Math.round((dia(ahora) - dia(venta)) / 864e5);   // días calendario
    if (dias > RV.diasVencida) {
      return { tipo: 'responder', resumen: `Recarga vencida (${dias} días)`,
        mensaje: `${desc} tiene *${dias} días*. Como ya pasaron más de ${RV.diasVencida} días, es una *recarga vencida*, no un tapeo fallido. Sigue la ficha *Recarga vencida*.` };
    }

    // 5) Histórico desde la recarga
    const movs = (await cx.execute(
      `SELECT FECHA_HORA, SECUENCIA, EVENTO, EQUIPO, MONTO, SALDO
         FROM ${RV.movimientos} WHERE NUMERO_TARJETA = :n AND FECHA_HORA >= :desde ORDER BY FECHA_HORA`,
      { n: d.numero_tarjeta, desde: new Date(+venta - 10 * 60_000) })).rows;
    const t0 = (m: Fila) => +(m.FECHA_HORA as Date);
    const evento = movs.find((m) => RV.eventosRecarga.includes(String(m.EVENTO)) && igual(m.MONTO, monto) && t0(m) >= +venta - 10 * 60_000);
    const tap = movs.find((m) => m.EVENTO === 'TAP' && igual(m.MONTO, monto) && t0(m) >= +venta);
    const enLista = String(rv.OBSERVACION ?? '').toUpperCase().includes('LISTA BLANCA');
    const seguimiento: Seguimiento = { tipo: 'tapeo_fallido', tarjeta: d.numero_tarjeta, monto: monto.toFixed(2), fecha: soloFecha(venta) };
    const pasosSisol = (variante: string) =>
      `*Siguiente paso:* crea la solicitud en SISOL: ${SISOL_16}${variante}, con:\n` +
      `• Tarjeta: *${d.numero_tarjeta}*\n• Monto: *${soles(monto)}*\n• Fecha del perjuicio: *${soloFecha(venta)}*`;

    if (tap) {
      // 5a) Tapeó pero el saldo NO sumó la recarga (no quedó reflejado)
      // saldo justo antes del TAP (el último movimiento con saldo, aunque sea de días antes)
      const previo = (await cx.execute(
        `SELECT * FROM (SELECT FECHA_HORA, SALDO FROM ${RV.movimientos}
                         WHERE NUMERO_TARJETA = :n AND FECHA_HORA < :hasta AND SALDO IS NOT NULL ORDER BY FECHA_HORA DESC)
          WHERE ROWNUM = 1`,
        { n: d.numero_tarjeta, hasta: tap.FECHA_HORA })).rows[0];
      if (previo && Number(tap.SALDO) < Number(previo.SALDO) + monto - 0.05) {
        return { tipo: 'responder', resumen: 'Tapeo fallido: tapeó pero no quedó reflejado', seguimiento,
          mensaje:
            `✅ *Tapeo fallido confirmado (no quedó reflejado)* — tarjeta *${d.numero_tarjeta}*\n` +
            `• ${desc} está en lista blanca y *sí se tapeó* el ${fecha(tap.FECHA_HORA)}, pero el saldo no la sumó: antes tenía ${soles(previo.SALDO)} y después del TAP quedó en ${soles(tap.SALDO)} (debió quedar en ${soles(Number(previo.SALDO) + monto)}).\n` +
            `• Saldo actual: ${soles(t.SALDO_ACTUAL)}.\n\n` + pasosSisol('') + `\n\n` +
            `Al día siguiente se evalúa. Si queda *Finalizada fallida*, se recarga por MGS como RV regularización.\n` +
            `⚠️ No recargues por MGS antes de eso (riesgo de doble recarga).` };
      }
      // 5b) Tapeó, sumó, y en la validación siguiente el saldo volvió → autoextorno
      const sig = movs.find((m) => m.EVENTO === 'VAL' && m.SALDO != null && t0(m) > t0(tap));
      if (sig && Number(sig.SALDO) + Number(sig.MONTO) < Number(tap.SALDO) - 0.05) {
        return { tipo: 'responder', resumen: 'Autoextorno', seguimiento: { ...seguimiento, tipo: 'autoextorno' },
          mensaje: `🔁 ${desc} *sí se tapeó* el ${fecha(tap.FECHA_HORA)} (el saldo quedó en ${soles(tap.SALDO)}), pero en la validación siguiente (${fecha(sig.FECHA_HORA)}) el saldo volvió a ${soles(Number(sig.SALDO) + Number(sig.MONTO))} antes del pasaje. Corresponde a *autoextorno*, no a tapeo fallido.\n\n` +
            pasosSisol(' (autoextorno)') + `\n\nCuando la solicitud quede *Finalizada autoextorno*, se recarga por MGS por el monto. Sigue la ficha *Autoextorno*.` };
      }
      return { tipo: 'responder', resumen: 'Recarga aplicada',
        mensaje: `${desc} *sí se aplicó*: se tapeó el ${fecha(tap.FECHA_HORA)}${tap.EQUIPO ? ` (${String(tap.EQUIPO)})` : ''} y el saldo quedó en ${soles(tap.SALDO)}. Saldo actual de la tarjeta: *${soles(t.SALDO_ACTUAL)}*. No corresponde tapeo fallido.` };
    }

    if (!enLista) {
      return { tipo: 'responder', resumen: `No está en lista blanca (${String(rv.OBSERVACION ?? 'sin estado')})`,
        mensaje: `${desc} *todavía no está en lista blanca* (estado: ${String(rv.OBSERVACION ?? 'sin estado')}). No es tapeo fallido: pide al usuario que espere unos 15 minutos y vuelva a tapear en el tótem (se actualizan cada 5 minutos).` };
    }

    const desdeLista = rv.FECHA_ESTADO ? ` desde el ${fecha(rv.FECHA_ESTADO)}` : '';
    if (d.ya_tapeo === 'no') {
      return { tipo: 'responder', resumen: 'En lista blanca, aún no tapeada',
        mensaje: `${desc} está *en lista blanca*${desdeLista} y todavía no se ha tapeado. Pide al usuario que tapee en un tótem. Si después de tapear el saldo no sube, escríbeme de nuevo.` };
    }
    if (!evento) {
      return { tipo: 'derivar', resumen: 'En lista blanca, pero el movimiento no aparece en el histórico (BO)',
        mensaje: `${desc} está en lista blanca, pero su movimiento no aparece en el histórico de la tarjeta. Derivé el caso a TI para que lo revisen.` };
    }

    return { tipo: 'responder', resumen: 'Tapeo fallido confirmado', seguimiento,
      mensaje:
        `✅ *Tapeo fallido confirmado* — tarjeta *${d.numero_tarjeta}*\n` +
        `• ${desc} está en lista blanca${desdeLista}.\n` +
        `• En el histórico figura el ${String(evento.EVENTO)} pero *no hay TAP*, y el saldo no la sumó (saldo actual: ${soles(t.SALDO_ACTUAL)}).\n\n` +
        pasosSisol('') + `\n\n` +
        `Al día siguiente se evalúa. Si queda *Finalizada fallida*, se recarga por MGS como RV regularización.\n` +
        `⚠️ No recargues por MGS antes de eso (riesgo de doble recarga).`,
    };
  },
};

/** Todas las acciones. Agrega aquí las nuevas (copia la plantilla de arriba). */
export const CATALOGO: AccionBD[] = [tapeoFallido];

/** Revisa que el catálogo esté bien armado (se ejecuta al iniciar). */
export function validarCatalogo(catalogo: AccionBD[]): string[] {
  const errores: string[] = [];
  const ids = new Set<string>();
  for (const a of catalogo) {
    if (!/^[a-z][a-z0-9_]*$/.test(a.id)) errores.push(`id inválido: "${a.id}" (minúsculas, números y _)`);
    if (ids.has(a.id)) errores.push(`id repetido: ${a.id}`);
    ids.add(a.id);
    const campos = new Set<string>();
    for (const c of a.campos) {
      if (!/^[a-z][a-z0-9_]*$/.test(c.nombre)) errores.push(`${a.id}: campo inválido "${c.nombre}"`);
      if (campos.has(c.nombre)) errores.push(`${a.id}: campo repetido ${c.nombre}`);
      campos.add(c.nombre);
    }
    if (!a.campos.some((c) => !c.opcional)) errores.push(`${a.id}: necesita al menos un campo obligatorio`);
    if (!a.palabrasClave.length) errores.push(`${a.id}: necesita al menos una palabra clave`);
    if (!a.diagnosticar && !(a.consultar && a.ejecutar && a.describirCambio))
      errores.push(`${a.id}: necesita diagnosticar (solo lectura) o consultar + ejecutar + describirCambio`);
  }
  return errores;
}
