import type { AiService } from '../ai/aiService';
import { verificarSinFinalizar, type VerificacionSinFinalizar } from '../bd/sinFinalizar';
import type { BdEjecutor } from '../bd/types';
import type { Fichas } from '../knowledge/provider';
import { logger } from '../utils/logger';
import type { IncomingMessage, Messenger } from '../whatsapp/types';
import type { Embedder } from '../knowledge/embedder';
import { cosine, fromBlob, toBlob } from '../knowledge/vector';
import type { CasoResuelto, Observacion, ObservacionRepo, RespuestaTi } from './repo';

/**
 * MODO OBSERVADOR (fase 1)
 * ------------------------
 * En los grupos configurados el bot NO responde, NO reacciona y NO marca visto: solo lee.
 * Cada caso que escriben se clasifica con IA (usando las fichas del Drive) y se envía un REPORTE PRIVADO
 * con el tipo de caso y cómo proceder. El "tapeo sin finalizar" se marca aparte con su procedimiento.
 * También lee las IMÁGENES (comprobantes, capturas del app, foto de la tarjeta) y extrae los datos del caso.
 * APRENDIZAJE: las respuestas del área de TI (NUMEROS_IGNORADOS) en el grupo se unen a su caso y se te avisan;
 * las que marcas con "aprender" forman la base de casos resueltos, que se muestra en los reportes de casos parecidos.
 * Mientras no haya conexión a la BD real NO se consulta Oracle (OBSERVADOR_VERIFICAR_BD=false).
 * Quien revisa responde al reporte con "bien" o "mal" para medir los aciertos (!observaciones).
 */
export interface ObservadorOptions {
  grupos: string[];
  reportarA: string[];
  /** Espera para juntar mensajes seguidos de la misma persona antes de analizar. */
  esperaMs: number;
  timeZone: string;
  /** Consultar Oracle para confirmar el "sin finalizar" (solo cuando haya BD real). */
  verificarBd?: boolean;
  /** Máximo de imágenes por caso que se envían a la IA (default 3). */
  maxImagenes?: number;
}

interface Deps {
  ai: Pick<AiService, 'askStructured'> | null;
  bd: BdEjecutor | null;
  /** Fichas del Drive relevantes para el texto (para nombrar el caso y cómo proceder). */
  fichas?: (texto: string, who: { groupId: string | null; userId: string | null }) => Promise<Fichas>;
  /** Para buscar casos resueltos parecidos (embeddings). */
  embedder?: Pick<Embedder, 'embed'> | null;
  repo: ObservacionRepo;
  messenger: Messenger;
  /** Marca el mensaje como procesado (evita duplicados al reconectar). */
  marcar: (id: string) => boolean;
  opts: ObservadorOptions;
  now?: () => Date;
}

type Categoria = 'sin_finalizar' | 'caso' | 'no_relacionado';
interface Clasificacion { categoria: Categoria; tipo_caso: string; como_proceder: string; numero_tarjeta: string; datos_caso: string; lectura_imagenes: string; motivo: string }
interface LecturaTi { es_solucion: boolean; solucion: string; lectura_imagenes: string }

export const TIPO_SIN_FINALIZAR = 'Tapeo sin finalizar';

/** Procedimiento acordado (audio con la jefa): hoy se finaliza a mano en la web; luego lo hará el bot. */
export const PASOS_SIN_FINALIZAR = [
  '1. Buscar la tarjeta en la web de recargas virtuales.',
  '2. Confirmar que la recarga figura como tapeada y que el saldo sí se cargó.',
  '3. Darle *Finalizar* a la recarga.',
  '4. Avisar al CAT que el usuario ya puede volver a recargar por el app.',
].join('\n');

/** Mensajes que claramente no son un caso: ni se consulta a la IA. */
const TRIVIAL = /^\s*(hola|holi|buen[oa]s?( d[ií]as| tardes| noches)?|gracias|muchas gracias|ok(ey|i)?|listo|ya|s[ií]|no|dale|perfecto|entendido|de nada|saludos|👍|🙏|👌|✅)[\s.!,🙏👍👌✅]*$/i;
/** Saludo con hasta 3 palabras más y sin números ("buenos días equipo", "hola chicos"). */
const SALUDO = /^\s*(hola|holi|buen[oa]s?( d[ií]as| tardes| noches)?)\b[^\d]{0,30}$/i;
const esTrivial = (t: string) => TRIVIAL.test(t) || (SALUDO.test(t) && t.trim().split(/\s+/).length <= 5);

const INSTRUCCIONES =
  'Clasificas mensajes del personal de los CAT del Metropolitano de Lima (atención de tarjetas y recargas). No conversas: devuelves SOLO el JSON.\n\n' +
  'CATEGORÍAS:\n' +
  '- "sin_finalizar" (TAPEO SIN FINALIZAR): el usuario YA TAPEÓ su recarga virtual (el saldo se cargó) pero NO PUEDE HACER UNA NUEVA RECARGA ' +
  'por su aplicativo (Yape, Plin, banca, app) porque le figura una recarga pendiente / el aplicativo no le deja recargar. ' +
  'Señales: "no puede recargar por su aplicativo", "no le deja recargar", "le sale recarga pendiente", "ya tapeó y no puede volver a recargar".\n' +
  '- "caso": cualquier otro caso o consulta de atención (tapeo fallido, recarga no efectuada, recarga vencida, autoextorno, saldo, bloqueo, ' +
  'duplicado de tarjeta, equipos, tótems, validadores, etc.).\n' +
  '- "no_relacionado": saludos, agradecimientos, coordinación interna, confirmaciones ("listo", "ok"), chistes; nada que atender.\n\n' +
  'tipo_caso: nombre corto del caso. Si coincide con una de las FICHAS, usa EXACTAMENTE el título de la ficha. ' +
  `Para "sin_finalizar" usa "${TIPO_SIN_FINALIZAR}". Si no hay ficha que aplique, pon un nombre corto descriptivo. "" si no_relacionado.\n` +
  'como_proceder: 2 o 3 líneas con los pasos SEGÚN LA FICHA (no inventes procedimientos). Si no hay ficha que lo cubra: ' +
  '"Sin ficha: derivar a soporte TI." Para "sin_finalizar" y "no_relacionado" pon "".\n' +
  'numero_tarjeta: los 10 dígitos de la tarjeta si aparecen en el texto o en una imagen (sin espacios); "" si no hay.\n' +
  'datos_caso: TODOS los datos útiles para atender el caso, sacados del texto y de las imágenes, uno por línea con "- ": ' +
  'tarjeta, nombre/DNI del usuario, monto, fecha y hora de la recarga, entidad/aplicativo (Yape, Plin, BCP…), número de operación, ' +
  'estación/CAT, estado o mensaje de error que aparece, ID de SISOL, etc. Solo lo que realmente aparece; "" si no hay datos.\n' +
  'lectura_imagenes: si hay imágenes, qué son y qué dicen en 1 o 2 líneas (ej. "Comprobante Yape S/ 10.00 del 14/12 09:00, op. 12345678"; ' +
  '"Captura del app: \'Tienes una recarga pendiente\'"). Si no se lee bien, dilo. "" si no hay imágenes.\n' +
  'Si hay CASOS RESUELTOS ANTES POR TI parecidos, úsalos para como_proceder solo si coinciden con el caso (la ficha manda).\n' +
  'motivo: una frase corta explicando por qué elegiste la categoría.';

const INSTRUCCIONES_TI =
  'Te paso un CASO que escribió el personal de un CAT del Metropolitano y la RESPUESTA que dio el área de TI en el grupo. Devuelves SOLO el JSON.\n' +
  'es_solucion: true si la respuesta de TI resuelve o indica cómo resolver el caso (ej. "ya le di finalizar, que pruebe", ' +
  '"registra en SISOL tipo 16", "que tapee de nuevo en el tótem", una captura del sistema ya corregido). ' +
  'false si solo es acuse ("ya lo veo", "un momento", "ok"), una pregunta o no tiene que ver con el caso.\n' +
  'solucion: si es_solucion, la solución en 1 a 3 líneas como procedimiento reutilizable para casos parecidos (sin nombres ni números de tarjeta). "" si no.\n' +
  'lectura_imagenes: qué muestran las imágenes de TI (si hay), en 1 línea; "" si no hay.';

const SCHEMA = {
  name: 'clasificacion_observador',
  schema: {
    type: 'object', additionalProperties: false,
    required: ['categoria', 'tipo_caso', 'como_proceder', 'numero_tarjeta', 'datos_caso', 'lectura_imagenes', 'motivo'],
    properties: {
      categoria: { type: 'string', enum: ['sin_finalizar', 'caso', 'no_relacionado'] },
      tipo_caso: { type: 'string' },
      como_proceder: { type: 'string' },
      numero_tarjeta: { type: 'string' },
      datos_caso: { type: 'string' },
      lectura_imagenes: { type: 'string' },
      motivo: { type: 'string' },
    },
  },
};

const SCHEMA_TI = {
  name: 'respuesta_ti',
  schema: {
    type: 'object', additionalProperties: false, required: ['es_solucion', 'solucion', 'lectura_imagenes'],
    properties: { es_solucion: { type: 'boolean' }, solucion: { type: 'string' }, lectura_imagenes: { type: 'string' } },
  },
};

/** Ventanas para unir una respuesta de TI sin cita a un caso. */
const VENTANA_TARJETA_MS = 60 * 60_000;   // misma tarjeta: hasta 1 h
const VENTANA_RECIENTE_MS = 15 * 60_000;  // sin tarjeta: el caso más reciente sin respuesta, hasta 15 min
/** Similitud mínima para mostrar un caso resuelto como "parecido". */
const MIN_PARECIDO = 0.45;

const ICONO: Record<string, string> = {
  SIN_FINALIZAR: '✅', ABIERTA_SIN_TAPEO: '⏳', SIN_RECARGA_ABIERTA: '➖', TARJETA_NO_EXISTE: '❓', ERROR: '⚠️',
};

export class ObservadorService {
  private buffers = new Map<string, { msgs: IncomingMessage[]; timer: NodeJS.Timeout; ti: boolean }>();

  constructor(private readonly d: Deps) {}
  private now() { return (this.d.now ?? (() => new Date()))(); }

  esGrupo(chatId: string) { return this.d.opts.grupos.includes(chatId); }

  /** Mensaje de un CAT en un grupo observado: se guarda en silencio y se analiza tras la espera. */
  recibir(msg: IncomingMessage): 'observado' | 'ignored' {
    return this.encolar(msg, false);
  }

  /** Mensaje del área de TI (número ignorado) en un grupo observado: posible respuesta a un caso. */
  recibirTI(msg: IncomingMessage): 'observado' | 'ignored' {
    return this.encolar(msg, true);
  }

  private encolar(msg: IncomingMessage, ti: boolean): 'observado' | 'ignored' {
    if (msg.fromMe || !msg.isGroup) return 'ignored';
    if (!this.d.marcar(msg.id)) return 'ignored';
    const key = `${ti ? 'ti' : 'cat'}|${msg.chatId}|${msg.senderId}`;
    const b = this.buffers.get(key);
    if (b) { clearTimeout(b.timer); b.msgs.push(msg); }
    const entry = b ?? { msgs: [msg], timer: undefined as unknown as NodeJS.Timeout, ti };
    // las respuestas de TI esperan un poco más para que su caso ya esté analizado
    entry.timer = setTimeout(() => {
      this.buffers.delete(key);
      const tarea = ti ? this.procesarTI(entry.msgs) : this.analizar(entry.msgs);
      tarea.catch((e) => logger.error({ err: (e as Error).message }, 'Error en el modo observador'));
    }, this.d.opts.esperaMs + (ti ? 5_000 : 0));
    this.buffers.set(key, entry);
    return 'observado';
  }

  private textoDe(msgs: IncomingMessage[]) {
    return msgs.map((m) => m.body?.trim() || (m.type === 'image' ? '[imagen]' : `[${m.type}]`)).join('\n');
  }

  private esTrivial(msgs: IncomingMessage[]) {
    if (msgs.some((m) => m.descargarImagen)) return false;
    const textos = msgs.map((m) => m.body?.trim() ?? '').filter(Boolean);
    return textos.length === msgs.length && textos.every(esTrivial);
  }

  /** Descarga hasta N imágenes (no se guardan; solo viajan a la IA). */
  private async imagenes(msgs: IncomingMessage[]): Promise<string[]> {
    const out: string[] = [];
    for (const m of msgs) {
      if (out.length >= (this.d.opts.maxImagenes ?? 3)) break;
      if (!m.descargarImagen) continue;
      const url = await m.descargarImagen().catch(() => null);
      if (url) out.push(url);
    }
    return out;
  }

  /** Llama a la IA con imágenes; si el modelo las rechaza, reintenta solo con texto. */
  private async preguntar<T>(input: { instructions: string; content: string; images: string[]; groupId: string; userId: string; schema: { name: string; schema: Record<string, unknown> } }): Promise<{ out: T; conImagenes: boolean }> {
    const ai = this.d.ai!;
    try {
      return { out: await ai.askStructured<T>({ ...input, images: input.images.length ? input.images : undefined }), conImagenes: input.images.length > 0 };
    } catch (e) {
      if (!input.images.length) throw e;
      logger.warn({ err: (e as Error).message }, 'Observador: la IA no aceptó las imágenes; se reintenta solo con texto');
      return { out: await ai.askStructured<T>({ ...input, images: undefined }), conImagenes: false };
    }
  }

  /** Junta los mensajes, clasifica el caso y reporta por privado. */
  async analizar(msgs: IncomingMessage[]): Promise<Observacion | null> {
    const m0 = msgs[0];
    const texto = this.textoDe(msgs);
    if (this.esTrivial(msgs)) return null;
    if (!this.d.ai) { logger.warn('Modo observador sin IA (falta OPENAI_API_KEY): no se puede clasificar'); return null; }

    let fichas = '';
    if (this.d.fichas) {
      try { fichas = (await this.d.fichas(texto, { groupId: m0.chatId, userId: m0.senderId })).text; }
      catch (e) { logger.warn({ err: (e as Error).message }, 'Observador: no se pudieron cargar las fichas'); }
    }
    const parecidos = await this.casosParecidos(texto);
    const imagenes = await this.imagenes(msgs);

    let cls: Clasificacion;
    let conImagenes = false;
    try {
      const r = await this.preguntar<Clasificacion>({
        instructions: INSTRUCCIONES
          + (fichas ? `\n\nFICHAS DISPONIBLES:\n${fichas}` : '\n\n(No hay fichas cargadas.)')
          + (parecidos.length ? `\n\nCASOS RESUELTOS ANTES POR TI (parecidos):\n${parecidos.map((c) => `- [${c.tipo ?? '?'}] Caso: ${c.problema.slice(0, 300)}\n  Solución: ${c.solucion}`).join('\n')}` : ''),
        content: texto + (imagenes.length ? `\n\n(${imagenes.length} imagen(es) adjunta(s))` : ''),
        images: imagenes, groupId: m0.chatId, userId: m0.senderId, schema: SCHEMA,
      });
      const out = r.out; conImagenes = r.conImagenes;
      cls = {
        categoria: out.categoria, tipo_caso: String(out.tipo_caso ?? '').trim(), como_proceder: String(out.como_proceder ?? '').trim(),
        numero_tarjeta: String(out.numero_tarjeta ?? ''), datos_caso: String(out.datos_caso ?? '').trim(),
        lectura_imagenes: String(out.lectura_imagenes ?? '').trim(), motivo: String(out.motivo ?? ''),
      };
    } catch (e) {
      logger.error({ err: (e as Error).message }, 'Observador: la IA no respondió');
      return null;
    }
    if (cls.categoria === 'no_relacionado') return null;
    const sinFin = cls.categoria === 'sin_finalizar';
    const tipo = sinFin ? TIPO_SIN_FINALIZAR : (cls.tipo_caso || 'Caso sin clasificar');
    const proceder = sinFin ? PASOS_SIN_FINALIZAR : (cls.como_proceder || 'Sin ficha: derivar a soporte TI.');

    // número de tarjeta: el de la IA (texto o imagen) o el primer bloque de 10 dígitos del texto
    const tarjeta = (cls.numero_tarjeta.replace(/\D/g, '').match(/^\d{10}$/)?.[0])
      ?? texto.replace(/(\d)[ -](?=\d)/g, '$1').match(/\b\d{10}\b/)?.[0] ?? null;

    // Oracle solo si está activado (BD real) y es un posible sin finalizar
    let resultado = 'NO_CONSULTADO';
    let v: VerificacionSinFinalizar | null = null;
    if (sinFin && tarjeta && this.d.bd && this.d.opts.verificarBd) {
      try {
        v = await this.d.bd.transaccion((cx) => verificarSinFinalizar(cx, tarjeta), { confirmar: false });
        resultado = v.resultado;
      } catch (e) { resultado = 'ERROR'; logger.warn({ err: (e as Error).message }, 'Observador: error consultando Oracle'); }
    }

    const lectura = conImagenes ? cls.lectura_imagenes : (imagenes.length ? '(no se pudieron leer las imágenes)' : '');
    const datos = [cls.datos_caso, lectura ? `📷 ${lectura}` : ''].filter(Boolean).join('\n') || null;
    const obs = this.d.repo.crear({
      group_id: m0.chatId, grupo: m0.groupName, user_id: m0.senderId, nombre: m0.senderName, texto,
      categoria_ia: tipo, motivo_ia: cls.motivo, tarjeta, resultado_bd: resultado, detalle: proceder,
      datos, msg_ids: msgs.map((m) => m.shortId).join(','),
    });
    const reporte = this.textoReporte(obs, sinFin, v, cls.datos_caso, lectura, parecidos);
    for (const phone of this.d.opts.reportarA) {
      const sent = await this.d.messenger.sendDirect(phone, reporte);
      if (sent) this.d.repo.update(obs.id, { reporte_short_id: sent.shortId });   // se responde "bien"/"mal" citándolo
    }
    logger.info({ observacion: obs.id, tipo, tarjeta, imagenes: imagenes.length, parecidos: parecidos.length, resultado }, 'Observador: caso reportado');
    return this.d.repo.get(obs.id);
  }

  /** Respuesta del área de TI: se une a su caso, se resume la solución y se avisa para "aprender". */
  async procesarTI(msgs: IncomingMessage[]): Promise<RespuestaTi | null> {
    const m0 = msgs[0];
    // "listo" / "ok" citando el caso sí cuenta (es "ya lo resolví"); sin cita se ignora
    if (!msgs.some((m) => m.quotedShortId) && this.esTrivial(msgs)) return null;
    const texto = this.textoDe(msgs);

    // 1) unir con el caso: por cita (seguro) o por tarjeta / cercanía (probable)
    let caso: Observacion | null = null;
    let enlace: 'cita' | 'probable' = 'cita';
    for (const m of msgs) {
      if (m.quotedShortId) { caso = this.d.repo.porMensaje(m0.chatId, m.quotedShortId); if (caso) break; }
    }
    if (!caso) {
      enlace = 'probable';
      const ahora = this.now().getTime();
      const recientes = this.d.repo.recientesDelGrupo(m0.chatId, new Date(ahora - VENTANA_TARJETA_MS).toISOString());
      const digitos = texto.replace(/(\d)[ -](?=\d)/g, '$1');
      caso = recientes.find((o) => o.tarjeta && digitos.includes(o.tarjeta))
        ?? recientes.find((o) => o.respuestas === 0 && ahora - new Date(o.created_at).getTime() <= VENTANA_RECIENTE_MS)
        ?? null;
    }
    if (!caso) { logger.debug({ de: m0.senderName }, 'Observador: mensaje de TI sin caso asociado'); return null; }

    // 2) ¿es una solución? (la IA lee también las imágenes de TI)
    let solucion = texto;
    let lectura = '';
    const imagenes = await this.imagenes(msgs);
    if (this.d.ai) {
      try {
        const { out, conImagenes } = await this.preguntar<LecturaTi>({
          instructions: INSTRUCCIONES_TI,
          content: `CASO (#${caso.id}, ${caso.categoria_ia ?? ''}):\n${caso.texto}\n${caso.datos ?? ''}\n\nRESPUESTA DE TI:\n${texto}`,
          images: imagenes, groupId: m0.chatId, userId: m0.senderId, schema: SCHEMA_TI,
        });
        if (!out.es_solucion) { logger.info({ caso: caso.id, de: m0.senderName }, 'Observador: respuesta de TI que no es solución (no se avisa)'); return null; }
        solucion = String(out.solucion ?? '').trim() || texto;
        lectura = conImagenes ? String(out.lectura_imagenes ?? '').trim() : '';
      } catch (e) {
        logger.warn({ err: (e as Error).message }, 'Observador: la IA no pudo leer la respuesta de TI; se guarda tal cual');
      }
    }

    const r = this.d.repo.crearRespuesta({
      observacion_id: caso.id, group_id: m0.chatId, user_id: m0.senderId, nombre: m0.senderName,
      texto: texto + (lectura ? `\n📷 ${lectura}` : ''), solucion, enlace,
    });
    const aviso = [
      `📘 *TI respondió al caso #${caso.id}* (${caso.categoria_ia ?? 'caso'})${enlace === 'probable' ? ' — _unión probable, revisa que sea el caso correcto_' : ''}`,
      `Caso: "${caso.texto.slice(0, 200)}"`,
      `De: ${m0.senderName ?? 'TI'} · ${this.hora(r.created_at)}`,
      `Respuesta: "${texto.slice(0, 400)}"`,
      lectura ? `📷 Leído de la imagen: ${lectura}` : '',
      '',
      `*Solución resumida:* ${solucion}`,
      '',
      '_Responde a este mensaje con *aprender* para guardarlo como caso resuelto (o *aprender: <solución corregida>*), o *no* para descartarlo._',
    ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
    for (const phone of this.d.opts.reportarA) {
      const sent = await this.d.messenger.sendDirect(phone, aviso);
      if (sent) this.d.repo.updateRespuesta(r.id, { aviso_short_id: sent.shortId });
    }
    logger.info({ caso: caso.id, respuesta: r.id, enlace }, 'Observador: respuesta de TI registrada');
    return this.d.repo.respuesta(r.id);
  }

  /** Casos resueltos parecidos al texto (por embeddings). */
  private async casosParecidos(texto: string, n = 3): Promise<(CasoResuelto & { score: number })[]> {
    if (!this.d.embedder) return [];
    const casos = this.d.repo.casosResueltos().filter((c) => c.embedding);
    if (!casos.length) return [];
    try {
      const { vectors } = await this.d.embedder.embed([texto.slice(0, 2000)]);
      const q = Float32Array.from(vectors[0]);
      return casos.map((c) => ({ ...c, score: cosine(q, fromBlob(c.embedding!)) }))
        .filter((c) => c.score >= MIN_PARECIDO).sort((a, b) => b.score - a.score).slice(0, n);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, 'Observador: no se pudieron buscar casos parecidos');
      return [];
    }
  }

  private hora(iso: string) {
    return new Intl.DateTimeFormat('es-PE', { timeZone: this.d.opts.timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  }

  private textoReporte(o: Observacion, sinFin: boolean, v: VerificacionSinFinalizar | null, datos: string, lectura: string, parecidos: CasoResuelto[]): string {
    const titulo = sinFin ? '🟠 *Caso detectado: TAPEO SIN FINALIZAR*' : `🔵 *Caso detectado: ${o.categoria_ia}*`;
    const oracle = v
      ? `Oracle: ${ICONO[v.resultado] ?? ''} ${v.resultado} — ${v.detalle}${v.recarga ? ` (recarga ID ${String(v.recarga.id)})` : ''}`
      : o.resultado_bd === 'ERROR' ? 'Oracle: ⚠️ no se pudo consultar' : '';
    return [
      `${titulo} — #${o.id}`,
      `Grupo: ${o.grupo ?? o.group_id} · ${this.hora(o.created_at)}`,
      `De: ${o.nombre ?? o.user_id}`,
      `Mensaje: "${o.texto.slice(0, 400)}"`,
      `Tarjeta: ${o.tarjeta ?? 'no indicada'}`,
      oracle,
      datos ? `\n*Datos del caso:*\n${datos}` : '',
      lectura ? `📷 _Leído de la imagen (verificar):_ ${lectura}` : '',
      '',
      '*Cómo proceder:*',
      o.detalle ?? '',
      parecidos.length ? `\n*Casos parecidos resueltos por TI:*\n${parecidos.map((c) => `• #${c.observacion_id} → ${c.solucion}`).join('\n')}` : '',
      '',
      `_IA: ${o.motivo_ia ?? ''}_`,
      sinFin ? '_(Fase 1: no se ejecutó nada)_' : '',
      '_Responde a este mensaje con *bien* o *mal [nota]* para medir los aciertos._',
    ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
  }

  /**
   * Mensajes privados: "bien"/"mal" a un reporte, "aprender"/"no" a una respuesta de TI, o "!observaciones".
   * Devuelve true si lo atendió.
   */
  async manejarPrivado(msg: IncomingMessage): Promise<boolean> {
    if (msg.isGroup || msg.fromMe) return false;
    const phone = await this.d.messenger.resolvePhone(msg.senderId);
    if (!phone || !this.d.opts.reportarA.includes(phone)) return false;
    const t = msg.body.trim();
    if (/^!?observaciones\b/i.test(t)) { await msg.reply(this.resumen(Number(t.match(/\d+/)?.[0] ?? 7))); return true; }
    if (!msg.quotedShortId) return false;

    const r = this.d.repo.respuestaPorAviso(msg.quotedShortId);
    if (r) return this.decidirAprendizaje(msg, r, t);

    const o = this.d.repo.porReporte(msg.quotedShortId);
    if (!o) return false;
    const bien = /^\s*(bien|ok|correcto|acierto|s[ií]\b|✅|👍)/i.test(t);
    const mal = /^\s*(mal|error|incorrecto|no\b|❌|👎)/i.test(t);
    if (!bien && !mal) { await msg.reply('Responde *bien* o *mal* (y si quieres, un comentario).'); return true; }
    const nota = t.replace(/^\s*\S+\s*[,.:-]?\s*/, '').trim() || null;
    this.d.repo.update(o.id, { veredicto: bien ? 'acierto' : 'error', nota });
    await msg.reply(`Anotado: caso #${o.id} → *${bien ? 'acierto' : 'error'}*${nota ? ` (${nota})` : ''}.`);
    return true;
  }

  private async decidirAprendizaje(msg: IncomingMessage, r: RespuestaTi, t: string): Promise<boolean> {
    const aprender = t.match(/^\s*(aprender|aprende|aprendido|guardar|s[ií])\b\s*[:,.-]?\s*([\s\S]*)$/i);
    const descartar = /^\s*(no|descartar|descarta|❌|👎)\b/i.test(t);
    if (!aprender && !descartar) { await msg.reply('Responde *aprender* (o *aprender: <solución corregida>*) o *no*.'); return true; }
    if (descartar) {
      this.d.repo.updateRespuesta(r.id, { estado: 'descartado' });
      await msg.reply(`Descartado: la respuesta al caso #${r.observacion_id} no se usará.`);
      return true;
    }
    const corregida = aprender![2].trim();
    const solucion = corregida || r.solucion || r.texto;
    const caso = r.observacion_id ? this.d.repo.get(r.observacion_id) : null;
    let embedding: Buffer | undefined;
    if (this.d.embedder && caso) {
      try {
        const { vectors } = await this.d.embedder.embed([`${caso.texto}\n${caso.datos ?? ''}`.slice(0, 2000)]);
        embedding = toBlob(vectors[0]);
      } catch (e) { logger.warn({ err: (e as Error).message }, 'Observador: no se pudo calcular el embedding del caso'); }
    }
    this.d.repo.updateRespuesta(r.id, { estado: 'aprendido', solucion, embedding });
    await msg.reply(`📘 Aprendido (caso #${r.observacion_id}, ${caso?.categoria_ia ?? 'caso'}): ${solucion}` +
      (embedding ? '' : '\n_(sin embeddings: no se podrá buscar como caso parecido hasta que haya OPENAI_API_KEY)_'));
    return true;
  }

  /** Resumen de los últimos N días para validar la fase 1. */
  resumen(dias = 7): string {
    const desde = new Date(this.now().getTime() - dias * 864e5).toISOString();
    const obs = this.d.repo.desde(desde);
    const porTipo = new Map<string, number>();
    for (const o of obs) porTipo.set(o.categoria_ia ?? '?', (porTipo.get(o.categoria_ia ?? '?') ?? 0) + 1);
    const tipos = [...porTipo.entries()].sort((x, y) => y[1] - x[1]);
    const revisados = obs.filter((o) => !!o.veredicto).length;
    const aciertos = obs.filter((o) => o.veredicto === 'acierto').length;
    const rti = this.d.repo.contarRespuestas(desde);
    const base = this.d.repo.casosResueltos().length;
    return [
      `📊 *Modo observador — últimos ${dias} días*`,
      `Casos reportados: *${obs.length}*`,
      ...tipos.map(([t, n]) => `• ${t === TIPO_SIN_FINALIZAR ? '🟠 ' : ''}${t}: ${n}`),
      '',
      `Revisados: ${revisados} · Aciertos: ${aciertos} · Errores: ${revisados - aciertos}` + (revisados ? ` · *${Math.round((aciertos / revisados) * 100)}% de acierto*` : ''),
      ...obs.filter((o) => o.veredicto === 'error').slice(-5).map((o) => `❌ #${o.id} ${o.categoria_ia ?? ''} — ${o.nota ?? 'sin comentario'}`),
      '',
      `📘 Respuestas de TI: ${rti.total} · aprendidas ${rti.aprendidas ?? 0} · por revisar ${rti.pendientes ?? 0}`,
      `Base de casos resueltos: *${base}*`,
    ].join('\n');
  }

  /** Para pruebas: analiza de inmediato lo que esté en espera. */
  async vaciar() {
    const pend = [...this.buffers.values()];
    this.buffers.clear();
    // primero los casos, después las respuestas de TI
    for (const b of pend.filter((x) => !x.ti)) { clearTimeout(b.timer); await this.analizar(b.msgs); }
    for (const b of pend.filter((x) => x.ti)) { clearTimeout(b.timer); await this.procesarTI(b.msgs); }
  }
}

