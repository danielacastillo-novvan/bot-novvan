import type { AiService } from '../ai/aiService';
import type { Alerter } from '../notify/alerts';
import type { Ticket, TicketRepo } from '../tickets/repo';
import { logger } from '../utils/logger';
import { startOfLocalDayIso } from '../utils/time';
import { mentionTag, type Messenger } from '../whatsapp/types';
import type { AccionRepo, SolicitudAccion } from './repo';
import type { AccionBD, BdEjecutor, Datos, Diagnostico, Fila, Seguimiento } from './types';

export interface AccionesOptions {
  /** simulacion: hace todo pero deshace el cambio (ROLLBACK) · real: guarda el cambio (COMMIT) */
  modo: 'simulacion' | 'real';
  /** Aprobación de TI antes de modificar (cada acción puede cambiarlo con requiereAprobacion). */
  aprobacion: boolean;
  /** Máximo de solicitudes por persona al día. */
  maxPorDia: number;
  adminPhones: string[];
  prefix: string;
  timeZone: string;
}

export interface AccionesDeps {
  catalogo: AccionBD[];
  bd: BdEjecutor;
  repo: AccionRepo;
  tickets: TicketRepo;
  messenger: Messenger;
  ai: Pick<AiService, 'askStructured'>;
  alerter: Alerter | null;
  opts: AccionesOptions;
  now?: () => Date;
}

/** Deriva el ticket a TI (lo conecta TicketService). */
export type Derivar = (ticket: Ticket, resumen: string, mensajeUsuario: string, replyTo: string | null) => Promise<void>;
/** Responde como el agente de fichas: deja el ticket "En atención" y pregunta "¿se resolvió?". */
export type Responder = (ticket: Ticket, texto: string, replyTo: string | null) => Promise<void>;

interface Extraccion { accion: string; cancelar: boolean; datos: Record<string, string> }

export const OPT_APROBAR = 'Aprobar';
export const OPT_RECHAZAR = 'Rechazar';
const OCUPADO = 'Estoy atendiendo muchas consultas en este momento 🙏 Escríbeme de nuevo en un minuto, por favor.';

/** Error controlado: el mensaje se muestra tal cual al técnico. */
class AccionError extends Error {}

const sinTildes = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** JSON estable de las filas (fechas en ISO) para comparar "antes" y "ahora". */
export function serializar(filas: Fila[]): string {
  return JSON.stringify(filas, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

function resumenFila(filas: Fila[]): string {
  const f = filas[0];
  if (!f) return '(sin datos)';
  return Object.entries(f).map(([k, v]) => `${k}=${v instanceof Date ? v.toISOString() : String(v)}`).join(', ').slice(0, 400);
}

/**
 * Trámites que se resuelven directamente en Oracle (ej. tapeo fallido), en vez de buscar en Drive:
 *   1. Detecta el tema (palabras clave + IA) y extrae los datos que dio la persona.
 *   2. Pide lo que falta, valida y lee el registro actual.
 *   3. Pide aprobación a TI (encuesta por privado o !aprobar) si corresponde.
 *   4. Aplica el cambio en una transacción: vuelve a leer con FOR UPDATE, verifica que nada cambió,
 *      ejecuta, comprueba las filas afectadas y confirma (o deshace si algo no cuadra).
 *   5. Avisa en el grupo y deja todo registrado en la tabla acciones_bd.
 */
export class AccionesService {
  private derivar: Derivar | null = null;
  private responder: Responder | null = null;

  constructor(private readonly d: AccionesDeps) {}

  private now() { return (this.d.now ?? (() => new Date()))(); }
  private get o() { return this.d.opts; }

  /** TicketService conecta aquí su derivación a TI y su respuesta con confirmación. */
  conectar(derivar: Derivar, responder?: Responder) { this.derivar = derivar; this.responder = responder ?? null; }

  activas(): AccionBD[] { return this.d.catalogo.filter((a) => a.lista); }
  private porId(id: string) { return this.d.catalogo.find((a) => a.id === id) ?? null; }

  // =====================================================================
  // Flujo con la persona del CAT
  // =====================================================================

  /**
   * Se llama antes del agente de fichas. Devuelve true si el mensaje era de un trámite de base de datos
   * (y ya se atendió); false para seguir con el flujo normal (Drive).
   */
  async manejar(ticket: Ticket, texto: string, replyTo: string | null): Promise<boolean> {
    const activas = this.activas();
    if (!activas.length) return false;

    let sol = this.d.repo.activaDeTicket(ticket.id);
    if (sol?.estado === 'esperando_sisol') return this.registrarSisol(ticket, sol, texto, replyTo);
    if (sol && sol.estado !== 'recolectando') {
      await this.enviar(ticket, `Tu solicitud *${sol.codigo}* ya está registrada y ${sol.estado === 'ejecutando' ? 'se está aplicando' : 'esperando la aprobación de TI'}. Te aviso aquí apenas quede lista.`, replyTo);
      return true;
    }

    let candidatas: AccionBD[];
    if (sol) {
      const a = this.porId(sol.accion);
      if (!a || !a.lista) { this.d.repo.update(sol.id, { estado: 'cancelada', motivo: 'La acción ya no está disponible' }); return false; }
      candidatas = [a];
    } else {
      const t = sinTildes(ticket.texto_original);
      candidatas = activas.filter((a) => a.palabrasClave.some((r) => r.test(t)));
      if (!candidatas.length) return false;                // ni se consulta a la IA
    }

    let ext: Extraccion;
    try {
      ext = await this.extraer(ticket, candidatas, sol);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'No se pudo extraer los datos de la acción');
      if (!sol) return false;                              // que siga el flujo normal
      await this.enviar(ticket, OCUPADO, replyTo);
      return true;
    }

    if (sol && ext.cancelar) {
      this.d.repo.update(sol.id, { estado: 'cancelada', motivo: 'Cancelada por la persona' });
      this.d.tickets.update(ticket.id, { estado: 'Cerrado sin respuesta', fecha_cierre: this.now().toISOString(), notas: `Solicitud ${sol.codigo} cancelada por la persona` });
      await this.enviar(ticket, `Listo, cancelé la solicitud *${sol.codigo}*. Si necesitas algo más, escríbeme.`, replyTo);
      return true;
    }

    const accion = sol ? candidatas[0] : candidatas.find((a) => a.id === ext.accion);
    if (!accion) return false;                             // no es un trámite de BD → fichas de Drive

    if (!sol) {
      const solicitante = ticket.user_phone ?? ticket.user_id;
      const hoy = startOfLocalDayIso(this.now(), this.o.timeZone);
      if (this.d.repo.contarDesde(solicitante, hoy) >= this.o.maxPorDia) {
        await this.derivarA(ticket, `Supera el máximo diario de solicitudes automáticas (${this.o.maxPorDia}). Trámite: ${accion.nombre}. Mensaje: ${ticket.texto_original}`,
          `Ya registraste ${this.o.maxPorDia} solicitudes de corrección hoy, así que derivé este caso a TI para que lo revisen.`, replyTo);
        return true;
      }
      sol = this.d.repo.crear({ ticketId: ticket.id, accion: accion.id, solicitante, modo: this.o.modo });
    }

    const { datos, faltan, errores } = this.combinar(accion, JSON.parse(sol.datos) as Datos, ext.datos);
    sol = this.d.repo.update(sol.id, { datos: JSON.stringify(datos) });
    ticket = this.d.tickets.update(ticket.id, { categoria: accion.nombre, ficha_usada: `BD: ${accion.id}` });

    if (faltan.length || errores.length) {
      await this.pedirDatos(ticket, accion, faltan, errores, replyTo);
      return true;
    }
    await this.verificar(ticket, accion, sol, datos, replyTo);
    return true;
  }

  /** IA: ¿es uno de estos trámites? y ¿qué datos dio? (la IA no escribe SQL). */
  private async extraer(ticket: Ticket, candidatas: AccionBD[], sol: SolicitudAccion | null): Promise<Extraccion> {
    const campos = new Map<string, string>();
    for (const a of candidatas) for (const c of a.campos) if (!campos.has(c.nombre)) campos.set(c.nombre, c.descripcion);
    const tramites = candidatas.map((a) =>
      `- ${a.id}: ${a.nombre}. ${a.descripcion}\n  Datos: ${a.campos.map((c) => `${c.nombre} (${c.descripcion}${c.opcional ? ', opcional' : ''})`).join('; ')}`).join('\n');
    const instructions =
      `Eres un extractor de datos del soporte TI de los CAT del Metropolitano. No conversas: devuelves SOLO el JSON del esquema.\n\n` +
      `TRÁMITES:\n${tramites}\n\nREGLAS:\n` +
      (sol
        ? `1. Hay un trámite en curso: ${sol.accion}. Devuelve accion "${sol.accion}".\n`
        : `1. accion: el id del trámite que describe el mensaje, solo si encaja claramente con su descripción; si no (otra consulta, una duda general, un saludo), "ninguna".\n`) +
      `2. datos: copia el valor que la persona escribió para cada dato; "" si no lo dio. NUNCA inventes, completes ni corrijas números. Si dio un valor nuevo que reemplaza a uno anterior, usa el más reciente.\n` +
      `3. cancelar: true solo si la persona pide expresamente cancelar o dice que ya no hace falta.`;
    const previos = sol ? `Datos ya recibidos: ${sol.datos}\n` : '';
    const hoy = new Intl.DateTimeFormat('es-PE', { timeZone: this.o.timeZone, dateStyle: 'full', timeStyle: 'short' }).format(this.now());
    const out = await this.d.ai.askStructured<Partial<Extraccion>>({
      instructions,
      content: `Fecha y hora actual (Lima): ${hoy}\n${previos}Mensajes de la persona (ticket ${ticket.codigo}):\n${ticket.texto_original}`,
      groupId: ticket.group_id,
      userId: ticket.user_id,
      schema: {
        name: 'extraccion_accion_bd',
        schema: {
          type: 'object', additionalProperties: false, required: ['accion', 'cancelar', 'datos'],
          properties: {
            accion: { type: 'string', enum: [...candidatas.map((a) => a.id), 'ninguna'] },
            cancelar: { type: 'boolean' },
            datos: {
              type: 'object', additionalProperties: false, required: [...campos.keys()],
              properties: Object.fromEntries([...campos].map(([k, desc]) => [k, { type: 'string', description: desc }])),
            },
          },
        },
      },
    });
    return {
      accion: String(out.accion ?? 'ninguna'),
      cancelar: out.cancelar === true,
      datos: Object.fromEntries(Object.entries(out.datos ?? {}).map(([k, v]) => [k, String(v ?? '')])),
    };
  }

  /** Junta lo ya recibido con lo nuevo, normaliza y valida. */
  private combinar(accion: AccionBD, previos: Datos, nuevos: Record<string, string>) {
    const datos: Datos = { ...previos };
    const errores: string[] = [];
    for (const c of accion.campos) {
      const raw = (nuevos[c.nombre] ?? '').trim();
      if (!raw) continue;
      const v = c.normalizar ? c.normalizar(raw) : raw;
      const err = c.validar?.(v) ?? null;
      if (err) { errores.push(err); delete datos[c.nombre]; } else datos[c.nombre] = v;
    }
    const faltan = accion.campos.filter((c) => !c.opcional && !datos[c.nombre]);
    return { datos, faltan, errores };
  }

  private async pedirDatos(ticket: Ticket, accion: AccionBD, faltan: AccionBD['campos'], errores: string[], replyTo: string | null, intro?: string) {
    let t = intro ? `${intro}\n\n` : '';
    if (errores.length) t += errores.map((e) => `⚠️ ${e}`).join('\n') + '\n\n';
    t += `Para la *${accion.nombre.toLowerCase()}* necesito:\n${faltan.map((c) => `• ${c.etiqueta}`).join('\n')}`;
    const opc = accion.campos.filter((c) => c.opcional);
    if (opc.length) t += `\n\nSi lo tienes, agrega también: ${opc.map((c) => c.etiqueta.toLowerCase()).join(', ')}.`;
    this.d.tickets.update(ticket.id, { estado: 'Abierto', respuesta_bot: t });
    await this.enviar(ticket, t, replyTo);
  }

  /** Lee el registro actual y decide: no existe, no procede, pedir aprobación o aplicar. */
  private async verificar(ticket: Ticket, accion: AccionBD, sol: SolicitudAccion, datos: Datos, replyTo: string | null) {
    if (accion.diagnosticar) return this.diagnosticar(ticket, accion, sol, datos, replyTo);
    let actual: Fila[];
    try {
      actual = await this.d.bd.transaccion((cx) => accion.consultar!(cx, datos, { bloquear: false }), { confirmar: false });
    } catch (e) {
      await this.fallar(ticket, sol, accion, e, replyTo);
      return;
    }
    const esperadas = accion.filasEsperadas ?? 1;

    if (actual.length === 0) {
      const claves = accion.campos.filter((c) => c.clave);
      const repedir = claves.length ? claves : accion.campos.filter((c) => !c.opcional);
      const resumen = repedir.map((c) => `${c.etiqueta.toLowerCase()}: ${datos[c.nombre]}`).join(', ');
      for (const c of repedir) delete datos[c.nombre];
      this.d.repo.update(sol.id, { datos: JSON.stringify(datos) });
      await this.pedirDatos(ticket, accion, repedir, [], replyTo, `No encontré ningún registro con esos datos (${resumen}). Revísalos y envíamelos de nuevo.`);
      return;
    }
    if (actual.length !== esperadas) {
      this.d.repo.update(sol.id, { estado: 'no_procede', antes: serializar(actual), motivo: `Se encontraron ${actual.length} registros (se esperaba ${esperadas})` });
      await this.derivarA(ticket,
        `Solicitud ${sol.codigo} (${accion.nombre}): los datos coinciden con ${actual.length} registros, no se corrigió automáticamente. Datos: ${JSON.stringify(datos)}`,
        `Con esos datos encontré más de un registro, así que no puedo corregirlo automáticamente. Derivé tu caso a TI.`, replyTo);
      return;
    }
    const noProcede = accion.validar?.(actual, datos) ?? null;
    if (noProcede) {
      this.d.repo.update(sol.id, { estado: 'no_procede', antes: serializar(actual), motivo: noProcede });
      this.d.tickets.update(ticket.id, { estado: 'Resuelto por bot', fecha_cierre: this.now().toISOString(), respuesta_bot: noProcede, notas: `Solicitud ${sol.codigo}: no procede` });
      await this.enviar(ticket, noProcede, replyTo);
      return;
    }

    const cambio = accion.describirCambio!(datos, actual);
    sol = this.d.repo.update(sol.id, { antes: serializar(actual), cambio });
    if (accion.requiereAprobacion ?? this.o.aprobacion) await this.pedirAprobacion(ticket, accion, sol, datos, actual, replyTo);
    else {
      if (!this.d.repo.tomar(sol.id, 'recolectando', 'ejecutando')) return;
      await this.ejecutar(this.d.repo.get(sol.id)!, ticket, accion, null);
    }
  }

  /** Acción de SOLO LECTURA: consulta la base y responde. Nunca modifica (siempre ROLLBACK). */
  private async diagnosticar(ticket: Ticket, accion: AccionBD, sol: SolicitudAccion, datos: Datos, replyTo: string | null) {
    let r: Diagnostico;
    try {
      r = await this.d.bd.transaccion((cx) => accion.diagnosticar!(cx, datos, this.now()), { confirmar: false });
    } catch (e) {
      await this.fallar(ticket, sol, accion, e, replyTo);
      return;
    }
    if (r.tipo === 'repedir') {
      const campos = accion.campos.filter((c) => r.campos.includes(c.nombre));
      for (const c of campos) delete datos[c.nombre];
      this.d.repo.update(sol.id, { datos: JSON.stringify(datos) });
      await this.pedirDatos(ticket, accion, campos, [], replyTo, r.mensaje);
      return;
    }
    this.d.repo.update(sol.id, { estado: 'diagnosticada', motivo: r.resumen.slice(0, 1000), modo: 'lectura' });
    logger.info({ codigo: sol.codigo, accion: accion.id, resultado: r.tipo, resumen: r.resumen }, 'Verificación en Oracle');
    if (r.tipo === 'derivar') { await this.derivarA(ticket, `${accion.nombre} (${sol.codigo}): ${r.resumen}. Datos: ${sol.datos}`, r.mensaje, replyTo); return; }
    if (r.seguimiento) {
      // Pedir el ID de la solicitud en SISOL para recordar revisarla al día siguiente
      this.d.repo.update(sol.id, { estado: 'esperando_sisol', seguimiento: JSON.stringify(r.seguimiento) });
      const texto = `${r.mensaje}\n\n📝 Cuando crees la solicitud, respóndeme *citando este mensaje* con el *ID de SISOL* (o escribe *cancelar*). Mañana te recuerdo revisarla.`;
      this.d.tickets.update(ticket.id, { estado: 'Abierto', respuesta_bot: texto, fecha_respuesta_bot: this.now().toISOString() });
      await this.enviar(ticket, texto, replyTo);
      return;
    }
    if (this.responder) await this.responder(ticket, r.mensaje, replyTo);
    else await this.enviar(ticket, r.mensaje, replyTo);
  }

  // =====================================================================
  // Seguimiento de la solicitud en SISOL
  // =====================================================================

  /** El CAT responde con el ID de la solicitud de SISOL (o "cancelar"). */
  private async registrarSisol(ticket: Ticket, sol: SolicitudAccion, texto: string, replyTo: string | null): Promise<boolean> {
    const seg = JSON.parse(sol.seguimiento ?? '{}') as Seguimiento;
    if (/\bcancel/i.test(texto)) {
      this.d.repo.update(sol.id, { estado: 'cancelada', motivo: 'Sin solicitud SISOL (cancelado por la persona)' });
      this.d.tickets.update(ticket.id, { estado: 'Resuelto por bot', fecha_cierre: this.now().toISOString(), notas: `${sol.codigo}: seguimiento SISOL cancelado` });
      await this.enviar(ticket, 'Listo, no haré seguimiento de esta solicitud.', replyTo);
      return true;
    }
    const id = (texto.match(/\b\d{5,9}\b/g) ?? []).find((x) => x !== seg.tarjeta);
    if (!id) {
      await this.enviar(ticket, 'No encontré el ID de la solicitud. Envíame solo el número que te dio SISOL (por ejemplo *1600492*), o escribe *cancelar*.', replyTo);
      return true;
    }
    // Recordatorio: mañana a las 9:00 a. m. (hora de Lima)
    const manana = new Date(Date.parse(startOfLocalDayIso(this.now(), this.o.timeZone)) + 33 * 3_600_000);
    this.d.repo.update(sol.id, { estado: 'esperando_evaluacion', sisol_id: id, recordatorio_en: manana.toISOString() });
    this.d.tickets.update(ticket.id, { estado: 'Resuelto por bot', fecha_cierre: this.now().toISOString(), notas: `${sol.codigo}: SISOL ${id}` });
    const finalizada = seg.tipo === 'autoextorno' ? 'Finalizada autoextorno' : 'Finalizada fallida';
    await this.enviar(ticket,
      `✅ Registré la solicitud SISOL *${id}* (tarjeta ${seg.tarjeta}, S/ ${seg.monto}).\n` +
      `Mañana a las 9:00 a. m. te recuerdo revisar su estado:\n` +
      `• *${finalizada}* → recargar por MGS como RV regularización por *S/ ${seg.monto}*.\n` +
      `• *Rechazada* → la recarga sí se tapeó; no corresponde regularizar.`, replyTo);
    if (ticket.mensaje_id_origen) await this.d.messenger.react(ticket.mensaje_id_origen, '✅');
    return true;
  }

  /** Se llama en el ciclo periódico del bot: recordatorios de SISOL y limpieza. */
  async tick() {
    const ahora = this.now();
    for (const s of this.d.repo.recordatoriosPendientes(ahora.toISOString())) {
      this.d.repo.update(s.id, { estado: 'finalizada', recordatorio_enviado: 1 });
      const t = this.d.tickets.get(s.ticket_id);
      if (!t) continue;
      const seg = JSON.parse(s.seguimiento ?? '{}') as Seguimiento;
      const finalizada = seg.tipo === 'autoextorno' ? 'Finalizada autoextorno' : 'Finalizada fallida';
      await this.d.messenger.sendToChat(t.group_id,
        `⏰ ${mentionTag(t.user_id)}, recordatorio de la solicitud SISOL *${s.sisol_id}* (tarjeta ${seg.tarjeta}, S/ ${seg.monto}, ticket ${t.codigo}). Revisa hoy su estado:\n` +
        `• *${finalizada}* → recarga por MGS como *RV regularización* por *S/ ${seg.monto}*.\n` +
        `• *Rechazada* → la recarga sí se tapeó; no corresponde regularizar.`,
        { quotedId: t.mensaje_id_origen, mentions: [t.user_id] });
    }
    // Nadie envió el ID de SISOL en 24 h: cerrar el seguimiento
    for (const s of this.d.repo.sinSisol(new Date(ahora.getTime() - 24 * 3_600_000).toISOString())) {
      this.d.repo.update(s.id, { estado: 'sin_sisol' });
      const t = this.d.tickets.get(s.ticket_id);
      if (t && t.estado === 'Abierto') this.d.tickets.update(t.id, { estado: 'Cerrado sin respuesta', fecha_cierre: ahora.toISOString(), notas: `${s.codigo}: no se envió el ID de SISOL` });
    }
  }

  // =====================================================================
  // Aprobación de TI
  // =====================================================================

  private aprobadores(): string[] {
    return [...new Set([...this.d.tickets.technicians('TI').map((t) => t.phone), ...this.o.adminPhones])];
  }

  /** Nombre del aprobador, o null si no es técnico de TI ni administrador. */
  private aprobador(phone: string | null): string | null {
    if (!phone) return null;
    const t = this.d.tickets.technician(phone);
    if (t && t.area === 'TI') return t.name;
    return this.o.adminPhones.includes(phone) ? `Administrador +${phone}` : null;
  }

  private async pedirAprobacion(ticket: Ticket, accion: AccionBD, sol: SolicitudAccion, datos: Datos, actual: Fila[], replyTo: string | null) {
    const destinos = this.aprobadores();
    if (!destinos.length) {
      this.d.repo.update(sol.id, { estado: 'error', error: 'No hay técnicos de TI ni administradores para aprobar' });
      void this.d.alerter?.alert('Acciones BD', `No hay técnicos de TI ni administradores para aprobar ${sol.codigo}.`);
      await this.derivarA(ticket, `Solicitud ${sol.codigo} (${accion.nombre}) sin aprobadores. Cambio: ${sol.cambio}`, 'Registré tu solicitud y la derivé a TI.', replyTo);
      return;
    }
    if (!this.d.repo.tomar(sol.id, 'recolectando', 'esperando_aprobacion')) return;
    this.d.tickets.update(ticket.id, { estado: 'Abierto', notas: `Esperando aprobación de ${sol.codigo}` });
    await this.enviar(ticket, `Registré tu solicitud *${sol.codigo}* (${accion.nombre.toLowerCase()}). TI la revisará y te aviso aquí apenas quede aplicada.`, replyTo);

    const sim = this.o.modo === 'simulacion' ? ' 🧪 (modo SIMULACIÓN: no se guardará)' : '';
    const texto =
      `🗄️ *Solicitud ${sol.codigo}* — ${accion.nombre}${sim}\n` +
      `Ticket: ${ticket.codigo} · CAT: ${ticket.cat || 'no indicado'}\n` +
      `Pide: ${ticket.user_name ?? 'sin nombre'}${ticket.user_phone ? ` (+${ticket.user_phone})` : ''}\n\n` +
      `Datos: ${accion.campos.filter((c) => datos[c.nombre]).map((c) => `${c.etiqueta}: ${datos[c.nombre]}`).join(' · ')}\n` +
      `Registro actual: ${resumenFila(actual)}\n` +
      `*Cambio:* ${sol.cambio}\n\n` +
      `Toca *${OPT_APROBAR}* o *${OPT_RECHAZAR}* en la encuesta (o escribe *${this.o.prefix}aprobar ${sol.codigo}* / *${this.o.prefix}rechazar ${sol.codigo} motivo*).`;
    let alguno = false;
    for (const phone of destinos) {
      const sent = await this.d.messenger.sendDirect(phone, texto);
      if (!sent) continue;
      alguno = true;
      const chatId = sent.id.match(/^(?:true|false)_([^_]+)_/)?.[1] ?? `${phone}@c.us`;
      this.d.tickets.linkBotMessage(sent.shortId, ticket.id, 'aprobacion', chatId);
      const poll = await this.d.messenger.sendPoll(chatId, `Solicitud ${sol.codigo}`, [OPT_APROBAR, OPT_RECHAZAR]);
      if (poll) this.d.tickets.linkBotMessage(poll.shortId, ticket.id, 'aprobacion', chatId);
    }
    if (!alguno) void this.d.alerter?.alert('Acciones BD', `No se pudo enviar la solicitud ${sol.codigo} a los aprobadores.`);
  }

  /** Solicitud por código ("A-00012") o por el mensaje del bot que se cita. */
  resolver(args: string, quotedShortId: string | null): SolicitudAccion | null {
    const ref = args.trim().split(/\s+/)[0];
    if (ref) { const s = this.d.repo.porCodigo(ref); if (s) return s; }
    if (quotedShortId) {
      const l = this.d.tickets.findBotMessage(quotedShortId);
      if (l) return this.d.repo.ultimaDeTicket(l.ticket_id);
    }
    return null;
  }

  /** Voto en la encuesta de aprobación (por privado). */
  async votar(ticketId: number, voterId: string, opcion: string): Promise<string | null> {
    if (opcion !== OPT_APROBAR && opcion !== OPT_RECHAZAR) return null;
    return this.decidir(this.d.repo.ultimaDeTicket(ticketId), voterId, opcion === OPT_APROBAR, '');
  }

  async decidir(sol: SolicitudAccion | null, waId: string, aprobar: boolean, motivo: string): Promise<string> {
    const phone = await this.d.messenger.resolvePhone(waId);
    const quien = this.aprobador(phone);
    if (!quien) return 'Solo los técnicos de TI y los administradores pueden aprobar o rechazar solicitudes.';
    if (!sol) return `Indica la solicitud. Ejemplo: *${this.o.prefix}${aprobar ? 'aprobar' : 'rechazar'} A-00012*`;
    if (!this.d.repo.tomar(sol.id, 'esperando_aprobacion', aprobar ? 'ejecutando' : 'rechazada')) {
      return `La solicitud ${sol.codigo} ya no está pendiente (${sol.estado.replace(/_/g, ' ')}${sol.aprobado_por ? `, ${sol.aprobado_por}` : ''}).`;
    }
    const accion = this.porId(sol.accion);
    const ticket = this.d.tickets.get(sol.ticket_id);
    if (!accion || !ticket) {
      this.d.repo.update(sol.id, { estado: 'error', error: 'Acción o ticket inexistente' });
      return `No encontré la acción o el ticket de ${sol.codigo}.`;
    }
    if (!aprobar) {
      this.d.repo.update(sol.id, { aprobado_por: quien, motivo: motivo || null });
      this.d.tickets.update(ticket.id, { estado: 'En proceso', tecnico_asignado: quien, fecha_toma: this.now().toISOString(), notas: `Solicitud ${sol.codigo} rechazada${motivo ? `: ${motivo}` : ''}` });
      await this.d.messenger.sendToChat(ticket.group_id,
        `${mentionTag(ticket.user_id)}, TI revisó tu solicitud *${sol.codigo}* y no aplicó el cambio${motivo ? `: _${motivo}_` : ''}. ${quien} se comunicará contigo.`,
        { quotedId: ticket.mensaje_id_origen, mentions: [ticket.user_id] });
      return `❌ Rechazaste la solicitud ${sol.codigo}. El caso ${ticket.codigo} quedó a tu cargo.`;
    }
    return this.ejecutar(this.d.repo.update(sol.id, { aprobado_por: quien }), ticket, accion, quien);
  }

  // =====================================================================
  // Ejecución
  // =====================================================================

  private async ejecutar(sol: SolicitudAccion, ticket: Ticket, accion: AccionBD, quien: string | null): Promise<string> {
    const datos = JSON.parse(sol.datos) as Datos;
    const real = this.o.modo === 'real';
    const esperadas = accion.filasEsperadas ?? 1;
    try {
      const r = await this.d.bd.transaccion(async (cx) => {
        const actual = await accion.consultar!(cx, datos, { bloquear: true });
        if (sol.antes && serializar(actual) !== sol.antes) throw new AccionError('El registro cambió desde que se revisó la solicitud; no se aplicó nada.');
        if (actual.length !== esperadas) throw new AccionError(`Se encontraron ${actual.length} registros (se esperaba ${esperadas}); no se aplicó nada.`);
        const filas = await accion.ejecutar!(cx, datos, actual);
        if (filas !== esperadas) throw new AccionError(`El cambio afectaba ${filas} filas (se esperaba ${esperadas}); se deshizo.`);
        const despues = await accion.consultar!(cx, datos, { bloquear: false });
        return { actual, filas, despues };
      }, { confirmar: real });

      this.d.repo.update(sol.id, { estado: real ? 'ejecutada' : 'simulada', modo: this.o.modo, despues: serializar(r.despues), filas: r.filas });
      const base = accion.mensajeExito?.(datos, r.actual, r.despues) ?? `Listo ✅ Apliqué la ${accion.nombre.toLowerCase()}.`;
      const texto = `${real ? '' : '🧪 *Simulación* (no se guardó nada en la base)\n'}${mentionTag(ticket.user_id)} ${base}\nSolicitud: *${sol.codigo}*`;
      this.d.tickets.update(ticket.id, {
        estado: 'Resuelto por bot', fecha_cierre: this.now().toISOString(), respuesta_bot: base, tecnico_asignado: quien ?? undefined,
        notas: `${sol.codigo} ${real ? 'aplicada' : 'simulada'}${quien ? ` (aprobó ${quien})` : ''}`,
      });
      await this.d.messenger.sendToChat(ticket.group_id, texto, { quotedId: ticket.mensaje_id_origen, mentions: [ticket.user_id] });
      if (ticket.mensaje_id_origen) await this.d.messenger.react(ticket.mensaje_id_origen, '✅');
      logger.info({ codigo: sol.codigo, accion: accion.id, modo: this.o.modo, filas: r.filas, aprobo: quien }, 'Acción en Oracle aplicada');
      return `${real ? '✅' : '🧪'} ${sol.codigo} ${real ? 'aplicada' : 'simulada (sin guardar)'}.\nCambio: ${sol.cambio}\nDespués: ${resumenFila(r.despues)}`;
    } catch (e) {
      return this.fallar(ticket, sol, accion, e, ticket.mensaje_id_origen);
    }
  }

  private async fallar(ticket: Ticket, sol: SolicitudAccion, accion: AccionBD, e: unknown, replyTo: string | null): Promise<string> {
    const m = e instanceof Error ? e.message : String(e);
    this.d.repo.update(sol.id, { estado: 'error', error: m.slice(0, 1000) });
    logger.error({ codigo: sol.codigo, accion: accion.id, err: m }, 'Error en acción sobre Oracle');
    if (!(e instanceof AccionError)) void this.d.alerter?.alert(`Oracle (${accion.id})`, m);
    await this.derivarA(ticket,
      `Solicitud ${sol.codigo} (${accion.nombre}) no se pudo aplicar automáticamente. Datos: ${sol.datos}. Detalle: ${m}`,
      `No pude completar la ${accion.nombre.toLowerCase()} automáticamente, así que derivé tu caso a TI.`, replyTo);
    return `⚠️ ${sol.codigo}: no se aplicó. ${m}`;
  }

  // =====================================================================
  // Utilidades
  // =====================================================================

  private async enviar(ticket: Ticket, texto: string, replyTo: string | null) {
    const sent = await this.d.messenger.sendToChat(ticket.group_id, texto, { quotedId: replyTo });
    if (sent) this.d.tickets.linkBotMessage(sent.shortId, ticket.id, 'datos', ticket.group_id);
  }

  private async derivarA(ticket: Ticket, resumen: string, mensaje: string, replyTo: string | null) {
    if (this.derivar) await this.derivar(ticket, resumen, mensaje, replyTo);
    else await this.enviar(ticket, mensaje, replyTo);
  }

  /** ¿Es técnico de TI o administrador? */
  async puedeVer(waId: string): Promise<boolean> {
    return !!this.aprobador(await this.d.messenger.resolvePhone(waId));
  }

  /** Texto de !acciones: pendientes de aprobación y últimas ejecutadas. */
  resumen(): string {
    const pend = this.d.repo.pendientes();
    const rec = this.d.repo.recientes(10);
    const act = this.activas();
    let s = `🗄️ *Acciones sobre la base de datos* — modo *${this.o.modo === 'real' ? 'REAL' : 'SIMULACIÓN'}*\n`;
    s += `Activas: ${act.length ? act.map((a) => a.nombre).join(', ') : 'ninguna (completa src/bd/catalogo.ts y pon lista: true)'}\n\n`;
    s += `⏳ Pendientes de aprobación: *${pend.length}*\n`;
    s += pend.map((p) => `• *${p.codigo}* — ${p.cambio ?? p.accion}`).join('\n');
    if (rec.length) s += `\n\n📋 Últimas:\n` + rec.map((p) => `• ${p.codigo} · ${p.estado.replace(/_/g, ' ')}${p.motivo && !p.error ? ` · ${p.motivo.slice(0, 50)}` : ''}${p.sisol_id ? ` · SISOL ${p.sisol_id}` : ''}${p.aprobado_por ? ` · ${p.aprobado_por}` : ''}${p.error ? ` · ${p.error.slice(0, 60)}` : ''}`).join('\n');
    return s;
  }
}
