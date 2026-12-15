import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { verificarSinFinalizar } from '../src/bd/sinFinalizar';
import type { BdConexion, BdEjecutor, Fila } from '../src/bd/types';
import { ObservacionRepo } from '../src/observador/repo';
import { ObservadorService } from '../src/observador/service';
import type { IncomingMessage, Messenger, SentMessage } from '../src/whatsapp/types';

const G = '120363000000000099@g.us';
const YO = '51965862080';

class FakeMessenger implements Messenger {
  n = 0;
  grupo: string[] = [];
  directos: { phone: string; text: string; shortId: string }[] = [];
  typingCount = 0;
  async sendToChat(_c: string, text: string): Promise<SentMessage> { this.grupo.push(text); return { id: 'x', shortId: `g${++this.n}` }; }
  async sendDirect(phone: string, text: string): Promise<SentMessage> { const shortId = `d${++this.n}`; this.directos.push({ phone, text, shortId }); return { id: `true_${phone}@c.us_${shortId}`, shortId }; }
  async sendPoll(): Promise<SentMessage> { this.grupo.push('[encuesta]'); return { id: 'p', shortId: `p${++this.n}` }; }
  async react() { this.grupo.push('[reacción]'); }
  async typing() { this.typingCount++; }
  async resolvePhone(id: string) { return id === 'yo@lid' ? YO : id.endsWith('@c.us') ? id.split('@')[0] : null; }
}

class FakeAi {
  r: unknown[] = [];
  calls = 0;
  entradas: { instructions: string; content: string; images?: string[]; schema: { name: string } }[] = [];
  rechazarImagenes = false;
  async askStructured<T>(input: { instructions: string; content: string; images?: string[]; schema: { name: string } }): Promise<T> {
    this.calls++; this.entradas.push(input);
    if (this.rechazarImagenes && input.images?.length) throw new Error('model does not support images');
    return (this.r.shift() ?? { categoria: 'no_relacionado', numero_tarjeta: '', motivo: '' }) as T;
  }
}

/** Embedder falso: bolsa de palabras clave → vector. */
const CLAVES = ['finaliz', 'recarg', 'tape', 'app', 'yape', 'validador', 'apagado', 'saldo', 'pendiente'];
class FakeEmbedder {
  llamadas = 0;
  async embed(texts: string[]) { this.llamadas++; return { vectors: texts.map((t) => CLAVES.map((k) => (t.toLowerCase().includes(k) ? 1 : 0) + 0.01)), tokens: 1 }; }
}

const D = (s: string) => new Date(s);
/** Oracle en memoria para las consultas de "sin finalizar". */
class FakeBd implements BdEjecutor {
  tarjetas: Fila[] = [
    { NUMERO_TARJETA: '3567788121', ESTADO: 'EN CIRCULACION', SALDO_ACTUAL: 6.8 },
    { NUMERO_TARJETA: '3567788124', ESTADO: 'EN CIRCULACION', SALDO_ACTUAL: 0.6 },
    { NUMERO_TARJETA: '3567788123', ESTADO: 'EN CIRCULACION', SALDO_ACTUAL: 17.6 },
  ];
  rv: Fila[] = [
    { ID_RECARGA: 21, NUMERO_TARJETA: '3567788121', ENTIDAD: 'BCP', FECHA_VENTA: D('2026-12-13T09:00:00'), MONTO: 10, OBSERVACION: 'EN LISTA BLANCA', FECHA_TAPEO: null, FINALIZADA: 'N', FECHA_FINALIZACION: null },
    { ID_RECARGA: 24, NUMERO_TARJETA: '3567788124', ENTIDAD: 'BBVA', FECHA_VENTA: D('2026-12-14T12:00:00'), MONTO: 10, OBSERVACION: 'EN LISTA BLANCA', FECHA_TAPEO: null, FINALIZADA: 'N', FECHA_FINALIZACION: null },
    { ID_RECARGA: 23, NUMERO_TARJETA: '3567788123', ENTIDAD: 'BCP', FECHA_VENTA: D('2026-12-13T08:00:00'), MONTO: 20, OBSERVACION: 'EN LISTA BLANCA', FECHA_TAPEO: D('2026-12-13T08:15:00'), FINALIZADA: 'S', FECHA_FINALIZACION: D('2026-12-13T08:16:00') },
  ];
  movs: Fila[] = [{ NUMERO_TARJETA: '3567788121', EVENTO: 'TAP', MONTO: 10, FECHA_HORA: D('2026-12-13T09:10:00') }];
  escrituras = 0;
  async transaccion<T>(fn: (cx: BdConexion) => Promise<T>, opts: { confirmar: boolean }) {
    if (opts.confirmar) this.escrituras++;
    const cx: BdConexion = {
      execute: async (sql, b: Record<string, unknown> = {}) => {
        if (!/^\s*SELECT/i.test(sql)) { this.escrituras++; return { rows: [], rowsAffected: 0 }; }
        if (/MOVIMIENTOS/.test(sql)) return { rows: this.movs.filter((m) => m.NUMERO_TARJETA === b.n && m.MONTO === b.m && +(m.FECHA_HORA as Date) >= +(b.desde as Date)).slice(0, 1), rowsAffected: 0 };
        if (/FINALIZADA = 'N'/.test(sql)) return { rows: this.rv.filter((r) => r.NUMERO_TARJETA === b.n && r.FINALIZADA === 'N'), rowsAffected: 0 };
        if (/RECARGAS_VIRTUALES/.test(sql)) return { rows: this.rv.filter((r) => r.NUMERO_TARJETA === b.n).slice(0, 1), rowsAffected: 0 };
        return { rows: this.tarjetas.filter((t) => t.NUMERO_TARJETA === b.n), rowsAffected: 0 };
      },
    };
    return fn(cx);
  }
}

let seq = 0;
function msg(body: string, extra: Partial<IncomingMessage> = {}): IncomingMessage & { replies: string[] } {
  seq++;
  const replies: string[] = [];
  return {
    id: `false_${G}_m${seq}`, shortId: `m${seq}`, chatId: G, isGroup: true, groupName: 'CAT Soporte', senderId: '111@lid', senderName: 'CAT Chimpu',
    body, type: 'chat', fromMe: false, timestamp: 0, quotedShortId: null, reply: async (t) => { replies.push(t); }, react: async () => undefined, replies, ...extra,
  };
}

describe('Modo observador: tapeo sin finalizar (fase 1, solo lectura)', () => {
  let wa: FakeMessenger, ai: FakeAi, bd: FakeBd, repos: Repos, obs: ObservadorService, orepo: ObservacionRepo;
  let fichasPedidas = 0;
  let emb: FakeEmbedder;
  const crear = (verificarBd = false) => new ObservadorService({ ai, bd, repo: orepo, messenger: wa, marcar: (id) => repos.markProcessed(id), embedder: emb,
    fichas: async () => { fichasPedidas++; return { text: '### FICHA: Tapeo fallido\nRecarga en lista blanca que no sumó saldo: registrar en SISOL tipo 16.', sources: [] }; },
    opts: { grupos: [G], reportarA: [YO], esperaMs: 60_000, timeZone: 'America/Lima', verificarBd } });
  beforeEach(() => {
    const db = openDatabase(':memory:');
    repos = new Repos(db);
    wa = new FakeMessenger(); ai = new FakeAi(); bd = new FakeBd(); orepo = new ObservacionRepo(db); fichasPedidas = 0; emb = new FakeEmbedder();
    obs = crear();
  });
  const SF = (t = '3567788121') => ({ categoria: 'sin_finalizar', tipo_caso: 'Tapeo sin finalizar', como_proceder: '', numero_tarjeta: t, motivo: 'ya tapeó y no puede recargar por su app' });

  it('tapeo sin finalizar: reporta tipo y pasos por privado, SIN hablar en el grupo ni consultar Oracle', async () => {
    ai.r.push(SF());
    expect(obs.esGrupo(G)).toBe(true);
    expect(obs.recibir(msg('Buenas, tarjeta 3567788121 ya tapeó pero no puede recargar de nuevo por su aplicativo'))).toBe('observado');
    await obs.vaciar();
    expect(wa.grupo).toEqual([]);
    expect(wa.typingCount).toBe(0);
    expect(wa.directos).toHaveLength(1);
    const r = wa.directos[0];
    expect(r.phone).toBe(YO);
    expect(r.text).toContain('TAPEO SIN FINALIZAR');
    expect(r.text).toContain('Darle *Finalizar* a la recarga');
    expect(r.text).toContain('no se ejecutó nada');
    expect(r.text).not.toContain('Oracle');
    expect(bd.escrituras).toBe(0);
    expect(orepo.get(1)).toMatchObject({ categoria_ia: 'Tapeo sin finalizar', tarjeta: '3567788121', resultado_bd: 'NO_CONSULTADO', reporte_short_id: r.shortId });
  });

  it('otros casos: nombre de la ficha y cómo proceder según la ficha', async () => {
    ai.r.push({ categoria: 'caso', tipo_caso: 'Tapeo fallido', como_proceder: 'Registrar en SISOL tipo 16 - REC VIRTUAL REGULARIZACION.', numero_tarjeta: '3567788101', motivo: 'recargó y no sumó' });
    obs.recibir(msg('tarjeta 3567788101 recargó por yape, tapeó y no le sumó el saldo'));
    await obs.vaciar();
    expect(fichasPedidas).toBe(1);
    const t = wa.directos[0].text;
    expect(t).toContain('Caso detectado: Tapeo fallido');
    expect(t).toContain('SISOL tipo 16');
    expect(t).not.toContain('Fase 1');
  });

  it('caso sin ficha: indica derivar a TI', async () => {
    ai.r.push({ categoria: 'caso', tipo_caso: 'Validador apagado', como_proceder: '', numero_tarjeta: '', motivo: 'equipo' });
    obs.recibir(msg('el validador de la puerta 3 de Naranjal está apagado'));
    await obs.vaciar();
    expect(wa.directos[0].text).toContain('Validador apagado');
    expect(wa.directos[0].text).toContain('derivar a soporte TI');
  });

  it('junta mensajes seguidos de la misma persona (texto + número aparte)', async () => {
    ai.r.push(SF(''));
    obs.recibir(msg('el usuario no puede recargar por yape, le sale recarga pendiente y ya tapeó'));
    obs.recibir(msg('3567 7881 21'));
    await obs.vaciar();
    expect(ai.calls).toBe(1);
    expect(orepo.get(1)?.tarjeta).toBe('3567788121');
  });

  it('saludos y confirmaciones: ni IA ni reporte; no relacionado: no reporta', async () => {
    obs.recibir(msg('buenos días equipo'));
    obs.recibir(msg('gracias 🙏', { senderId: '222@lid' }));
    obs.recibir(msg('mañana cambio de turno con Pedro', { senderId: '333@lid' }));
    ai.r.push({ categoria: 'no_relacionado', tipo_caso: '', como_proceder: '', numero_tarjeta: '', motivo: 'coordinación' });
    await obs.vaciar();
    expect(ai.calls).toBe(1);
    expect(wa.directos).toHaveLength(0);
  });

  it('con BD real activada (OBSERVADOR_VERIFICAR_BD) confirma el sin finalizar en Oracle', async () => {
    obs = crear(true);
    ai.r.push(SF());
    obs.recibir(msg('tarjeta 3567788121 ya tapeó y no puede recargar por su app'));
    await obs.vaciar();
    expect(wa.directos[0].text).toContain('Oracle: ✅ SIN_FINALIZAR');
    expect(wa.directos[0].text).toContain('recarga ID 21');
    expect(bd.escrituras).toBe(0);
  });

  it('respuestas "bien"/"mal" al reporte y resumen por tipo', async () => {
    ai.r.push(SF(), { categoria: 'caso', tipo_caso: 'Tapeo fallido', como_proceder: 'SISOL', numero_tarjeta: '3567788124', motivo: 'y' });
    obs.recibir(msg('tarjeta 3567788121 no puede recargar por su app'));
    obs.recibir(msg('tarjeta 3567788124 no le sumó el saldo', { senderId: '333@lid' }));
    await obs.vaciar();
    const [r1, r2] = wa.directos;
    const p1 = msg('bien', { isGroup: false, chatId: `${YO}@c.us`, senderId: 'yo@lid', quotedShortId: r1.shortId });
    expect(await obs.manejarPrivado(p1)).toBe(true);
    expect(p1.replies[0]).toContain('acierto');
    const p2 = msg('mal, era autoextorno', { isGroup: false, chatId: `${YO}@c.us`, senderId: 'yo@lid', quotedShortId: r2.shortId });
    await obs.manejarPrivado(p2);
    expect(orepo.get(2)).toMatchObject({ veredicto: 'error', nota: 'era autoextorno' });
    const p3 = msg('!observaciones', { isGroup: false, chatId: `${YO}@c.us`, senderId: 'yo@lid' });
    await obs.manejarPrivado(p3);
    expect(p3.replies[0]).toContain('Casos reportados: *2*');
    expect(p3.replies[0]).toContain('Tapeo sin finalizar: 1');
    expect(p3.replies[0]).toContain('Tapeo fallido: 1');
    expect(p3.replies[0]).toContain('50% de acierto');
    expect(p3.replies[0]).toContain('era autoextorno');
    expect(await obs.manejarPrivado(msg('bien', { isGroup: false, senderId: '999@c.us', quotedShortId: r1.shortId }))).toBe(false);
  });

  // ---------- imágenes ----------
  const IMG = 'data:image/jpeg;base64,AAAA';
  const conImagen = (body: string, extra: Partial<IncomingMessage> = {}) => msg(body, { type: 'image', descargarImagen: async () => IMG, ...extra });

  it('lee las imágenes: las manda a la IA y pone en el reporte los datos y lo leído', async () => {
    ai.r.push({ ...SF('3567788121'), datos_caso: '- Monto: S/ 10.00\n- Entidad: Yape\n- Operación: 12345678',
      lectura_imagenes: 'Comprobante Yape S/ 10.00 del 13/12 09:00, op. 12345678' });
    obs.recibir(conImagen(''));
    obs.recibir(msg('no le deja recargar de nuevo, ya tapeó'));
    await obs.vaciar();
    expect(ai.entradas[0].images).toEqual([IMG]);
    const t = wa.directos[0].text;
    expect(t).toContain('Datos del caso');
    expect(t).toContain('Operación: 12345678');
    expect(t).toContain('Leído de la imagen (verificar)');
    expect(t).toContain('Tarjeta: 3567788121');
    expect(orepo.get(1)?.datos).toContain('📷 Comprobante Yape');
  });

  it('solo una imagen sin texto también se analiza (no es "trivial")', async () => {
    ai.r.push({ categoria: 'caso', tipo_caso: 'Tapeo fallido', como_proceder: 'SISOL', numero_tarjeta: '', datos_caso: '', lectura_imagenes: 'Captura', motivo: 'x' });
    obs.recibir(conImagen(''));
    await obs.vaciar();
    expect(ai.calls).toBe(1);
    expect(wa.directos).toHaveLength(1);
  });

  it('máximo 3 imágenes por caso', async () => {
    ai.r.push(SF());
    for (let i = 0; i < 5; i++) obs.recibir(conImagen(''));
    await obs.vaciar();
    expect(ai.entradas[0].images).toHaveLength(3);
  });

  it('si el modelo rechaza imágenes, reintenta solo con texto', async () => {
    ai.rechazarImagenes = true;
    ai.r.push(SF());
    obs.recibir(conImagen('tarjeta 3567788121 ya tapeó y no puede recargar'));
    await obs.vaciar();
    expect(ai.calls).toBe(2);
    expect(wa.directos[0].text).toContain('TAPEO SIN FINALIZAR');
    expect(orepo.get(1)?.datos).toContain('no se pudieron leer');
  });

  // ---------- aprendizaje con las respuestas de TI ----------
  const TI = (body: string, extra: Partial<IncomingMessage> = {}) => msg(body, { senderId: '777@lid', senderName: 'Jordy TI', ...extra });
  const priv = (body: string, quoted: string) => msg(body, { isGroup: false, chatId: `${YO}@c.us`, senderId: 'yo@lid', quotedShortId: quoted });

  it('TI responde citando el caso → aviso; "aprender" lo guarda y luego aparece en casos parecidos', async () => {
    ai.r.push(SF());
    const caso = msg('tarjeta 3567788121 ya tapeó y no le deja recargar por el app, sale recarga pendiente');
    obs.recibir(caso);
    ai.r.push({ es_solucion: true, solucion: 'Finalizar la recarga en la web y pedir que vuelva a recargar.', lectura_imagenes: '' });
    obs.recibirTI(TI('listo, ya le di finalizar, que pruebe', { quotedShortId: caso.shortId }));
    await obs.vaciar();
    expect(wa.grupo).toEqual([]);
    const aviso = wa.directos[1];
    expect(aviso.text).toContain('TI respondió al caso #1');
    expect(aviso.text).not.toContain('unión probable');
    expect(aviso.text).toContain('Finalizar la recarga en la web');
    expect(orepo.respuesta(1)).toMatchObject({ observacion_id: 1, enlace: 'cita', estado: 'pendiente' });

    const p = priv('aprender', aviso.shortId);
    expect(await obs.manejarPrivado(p)).toBe(true);
    expect(p.replies[0]).toContain('Aprendido');
    expect(orepo.respuesta(1)?.estado).toBe('aprendido');
    expect(orepo.casosResueltos()).toHaveLength(1);

    // caso nuevo parecido → la IA recibe el caso resuelto y el reporte lo muestra
    ai.r.push(SF('3567788122'));
    obs.recibir(msg('tarjeta 3567788122 recarga pendiente, ya tapeó y el app no le deja recargar', { senderId: '555@lid' }));
    await obs.vaciar();
    expect(ai.entradas.at(-1)!.instructions).toContain('CASOS RESUELTOS ANTES POR TI');
    expect(wa.directos.at(-1)!.text).toContain('Casos parecidos resueltos por TI');
    expect(wa.directos.at(-1)!.text).toContain('#1 → Finalizar la recarga en la web');
  });

  it('"aprender: <corrección>" guarda la solución corregida; "no" la descarta', async () => {
    ai.r.push(SF(), { categoria: 'caso', tipo_caso: 'Validador apagado', como_proceder: '', numero_tarjeta: '', datos_caso: '', lectura_imagenes: '', motivo: '' });
    const c1 = msg('tarjeta 3567788121 ya tapeó y no le deja recargar');
    const c2 = msg('el validador de la puerta 2 está apagado', { senderId: '444@lid' });
    obs.recibir(c1); obs.recibir(c2);
    ai.r.push({ es_solucion: true, solucion: 'x', lectura_imagenes: '' }, { es_solucion: true, solucion: 'Reiniciar validador', lectura_imagenes: '' });
    obs.recibirTI(TI('ya está', { quotedShortId: c1.shortId }));
    obs.recibirTI(TI('reinicien el validador', { senderId: '888@lid', quotedShortId: c2.shortId }));
    await obs.vaciar();
    const [a1, a2] = wa.directos.filter((d) => d.text.includes('TI respondió'));
    await obs.manejarPrivado(priv('aprender: Finalizar en la web de recargas virtuales', a1.shortId));
    expect(orepo.respuesta(1)).toMatchObject({ estado: 'aprendido', solucion: 'Finalizar en la web de recargas virtuales' });
    const pn = priv('no', a2.shortId);
    await obs.manejarPrivado(pn);
    expect(orepo.respuesta(2)?.estado).toBe('descartado');
    expect(pn.replies[0]).toContain('Descartado');
  });

  it('TI sin citar: se une por la tarjeta (probable); acuses "ya lo veo" no generan aviso; sin caso no hace nada', async () => {
    ai.r.push(SF('3567788121'));
    obs.recibir(msg('tarjeta 3567788121 ya tapeó y no puede recargar'));
    ai.r.push({ es_solucion: false, solucion: '', lectura_imagenes: '' });
    obs.recibirTI(TI('ya lo veo'));
    await obs.vaciar();
    expect(wa.directos.filter((d) => d.text.includes('TI respondió'))).toHaveLength(0);

    ai.r.push({ es_solucion: true, solucion: 'Finalizar en la web', lectura_imagenes: 'Captura: recarga FINALIZADA' });
    obs.recibirTI(TI('la 3567788121 ya quedó', { type: 'image', descargarImagen: async () => IMG }));
    await obs.vaciar();
    const aviso = wa.directos.find((d) => d.text.includes('TI respondió'))!;
    expect(aviso.text).toContain('unión probable');
    expect(aviso.text).toContain('Leído de la imagen: Captura: recarga FINALIZADA');
    expect(ai.entradas.at(-1)!.images).toEqual([IMG]);

    // otro grupo, sin casos → no se une a nada ni llama a la IA
    const antes = ai.calls;
    obs.recibirTI(TI('reinicien el router', { chatId: '120363000000000088@g.us' }));
    await obs.vaciar();
    expect(ai.calls).toBe(antes);
  });

  it('el resumen muestra respuestas de TI y la base de casos resueltos', async () => {
    ai.r.push(SF());
    const c = msg('tarjeta 3567788121 ya tapeó y no puede recargar');
    obs.recibir(c);
    ai.r.push({ es_solucion: true, solucion: 'Finalizar', lectura_imagenes: '' });
    obs.recibirTI(TI('listo', { quotedShortId: c.shortId }));
    await obs.vaciar();
    await obs.manejarPrivado(priv('aprender', wa.directos[1].shortId));
    const p = msg('!observaciones', { isGroup: false, chatId: `${YO}@c.us`, senderId: 'yo@lid' });
    await obs.manejarPrivado(p);
    expect(p.replies[0]).toContain('Respuestas de TI: 1 · aprendidas 1');
    expect(p.replies[0]).toContain('Base de casos resueltos: *1*');
  });

  it('no procesa dos veces el mismo mensaje (reconexión)', async () => {
    const m = msg('tarjeta 3567788121 no puede recargar por su app');
    expect(obs.recibir(m)).toBe('observado');
    expect(obs.recibir(m)).toBe('ignored');
  });

  it('verificarSinFinalizar: tarjeta inexistente', async () => {
    const r = await bd.transaccion((cx) => verificarSinFinalizar(cx, '9999999999'), { confirmar: false });
    expect(r.resultado).toBe('TARJETA_NO_EXISTE');
  });
});

import { listaTelefonos } from '../src/config';
describe('NUMEROS_IGNORADOS', () => {
  it('normaliza la lista (espacios, 9 dígitos → 51, sin duplicados)', () => {
    expect(listaTelefonos('975 357 248, 942 545 862,  51975357248;\n980261715')).toEqual(['51975357248', '51942545862', '51980261715']);
    expect(listaTelefonos(undefined)).toEqual([]);
  });
});
