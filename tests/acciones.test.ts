import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { CATALOGO, validarCatalogo } from '../src/bd/catalogo';
import { AccionRepo } from '../src/bd/repo';
import { AccionesService, type AccionesOptions } from '../src/bd/service';
import type { AccionBD, BdConexion, BdEjecutor, Fila } from '../src/bd/types';
import { Alerter } from '../src/notify/alerts';
import { TicketRepo } from '../src/tickets/repo';
import { TicketService, type SupportOptions } from '../src/tickets/service';
import type { IncomingMessage, Messenger, SentMessage } from '../src/whatsapp/types';

const G = '120363000000000001@g.us';
const ANA = '111111111111111@lid';
const TEC = '333333333333333@lid';
const OTRO = '444444444444444@lid';

class FakeMessenger implements Messenger {
  n = 0;
  sent: { chatId: string; text: string; quotedId?: string | null; shortId: string }[] = [];
  direct: { phone: string; text: string; shortId: string }[] = [];
  polls: { chatId: string; question: string; options: string[]; shortId: string }[] = [];
  phones: Record<string, string> = { [ANA]: '51911111111', [TEC]: '51933333333', [OTRO]: '51944444444' };
  async sendToChat(chatId: string, text: string, opts: { quotedId?: string | null } = {}): Promise<SentMessage> {
    const shortId = `o${++this.n}`;
    this.sent.push({ chatId, text, ...opts, shortId });
    return { id: `true_${chatId}_${shortId}`, shortId };
  }
  async sendDirect(phone: string, text: string): Promise<SentMessage> {
    const shortId = `d${++this.n}`;
    this.direct.push({ phone, text, shortId });
    return { id: `true_${phone}@c.us_${shortId}`, shortId };
  }
  async sendPoll(chatId: string, question: string, options: string[]): Promise<SentMessage> {
    const shortId = `p${++this.n}`;
    this.polls.push({ chatId, question, options, shortId });
    return { id: `true_${chatId}_${shortId}`, shortId };
  }
  async react() {}
  async typing() {}
  async resolvePhone(id: string) { return this.phones[id] ?? null; }
  last() { return this.sent[this.sent.length - 1]; }
}

/** IA falsa: la extracción y el agente de fichas tienen colas separadas. */
class FakeAi {
  ext: unknown[] = [];
  agent: unknown[] = [];
  calls: { schema: string; content: string; instructions: string }[] = [];
  async askStructured<T>(i: { instructions: string; content: string; schema: { name: string } }): Promise<T> {
    this.calls.push({ schema: i.schema.name, content: i.content, instructions: i.instructions });
    const q = i.schema.name === 'extraccion_accion_bd' ? this.ext : this.agent;
    const next = q.shift() ?? (i.schema.name === 'extraccion_accion_bd' ? { accion: 'ninguna', cancelar: false, datos: {} } : { respuesta: 'Pasos de la ficha', accion: 'responder' });
    if (next instanceof Error) throw next;
    return next as T;
  }
}

/** "Oracle" en memoria con transacciones (COMMIT / ROLLBACK). */
class FakeBd implements BdEjecutor {
  tabla: Fila[] = [{ ID: 7, NUMERO: '1234567890', VALOR: 3 }];
  commits = 0;
  rollbacks = 0;
  /** Se ejecuta entre la lectura sin bloqueo y la ejecución (para simular cambios de otro proceso). */
  antesDeBloquear: (() => void) | null = null;
  async transaccion<T>(fn: (cx: BdConexion) => Promise<T>, opts: { confirmar: boolean }): Promise<T> {
    const copia = this.tabla.map((f) => ({ ...f }));
    const cx: BdConexion = {
      execute: async (sql, b = {}) => {
        if (/^\s*SELECT/i.test(sql)) {
          if (/FOR UPDATE/.test(sql) && this.antesDeBloquear) { this.antesDeBloquear(); this.antesDeBloquear = null; }
          return { rows: this.tabla.filter((f) => f.NUMERO === b.numero).map((f) => ({ ...f })), rowsAffected: 0 };
        }
        let n = 0;
        for (const f of this.tabla) if (f.ID === b.id) { f.VALOR = Number(f.VALOR) + 1; n++; }
        return { rows: [], rowsAffected: n };
      },
    };
    try {
      const out = await fn(cx);
      if (opts.confirmar) this.commits++; else { this.tabla = copia; this.rollbacks++; }
      return out;
    } catch (e) {
      this.tabla = copia;
      this.rollbacks++;
      throw e;
    }
  }
}

const accionPrueba: AccionBD = {
  id: 'tapeo_fallido', nombre: 'Corrección por tapeo fallido', lista: true,
  descripcion: 'tapeo fallido', palabrasClave: [/tape/],
  campos: [
    { nombre: 'numero_tarjeta', etiqueta: 'Número de la tarjeta', descripcion: 'número', clave: true,
      normalizar: (v) => v.replace(/\D/g, ''), validar: (v) => (/^\d{8,20}$/.test(v) ? null : 'El número de tarjeta debe tener solo dígitos.') },
    { nombre: 'estacion', etiqueta: 'Estación', descripcion: 'estación', opcional: true },
  ],
  async consultar(cx, d, { bloquear }) {
    return (await cx.execute(`SELECT ID, NUMERO, VALOR FROM T WHERE NUMERO = :numero ${bloquear ? 'FOR UPDATE' : ''}`, { numero: d.numero_tarjeta })).rows;
  },
  validar: (actual) => (Number(actual[0].VALOR) >= 99 ? 'La tarjeta ya está al máximo.' : null),
  async ejecutar(cx, _d, actual) { return (await cx.execute('UPDATE T SET VALOR = VALOR + 1 WHERE ID = :id', { id: actual[0].ID })).rowsAffected; },
  describirCambio: (d, a) => `Tarjeta ${d.numero_tarjeta}: VALOR ${a[0].VALOR} → +1`,
  mensajeExito: (d) => `Listo ✅ Corregí la tarjeta *${d.numero_tarjeta}*.`,
};

let seq = 0;
function msg(body: string, extra: Partial<IncomingMessage> = {}): IncomingMessage & { replies: string[] } {
  seq += 1;
  const replies: string[] = [];
  return {
    id: `false_${G}_m${seq}`, shortId: `m${seq}`, chatId: G, isGroup: true, groupName: 'Soporte CAT',
    senderId: ANA, senderName: 'Ana', body, type: 'chat', fromMe: false, timestamp: 0, quotedShortId: null,
    reply: async (t) => { replies.push(t); }, react: async () => undefined, replies, ...extra,
  };
}

describe('Acciones sobre la base de datos (Oracle)', () => {
  let db: ReturnType<typeof openDatabase>, repo: TicketRepo, arepo: AccionRepo, wa: FakeMessenger, ai: FakeAi, bd: FakeBd;
  let acc: AccionesService, svc: TicketService;
  const INICIO = new Date('2026-12-01T15:00:00Z');   // 10:00 Lima
  let now = INICIO;

  const build = (over: Partial<AccionesOptions> = {}, catalogo: AccionBD[] = [accionPrueba]) => {
    acc = new AccionesService({
      catalogo, bd, repo: new AccionRepo(db, () => now), tickets: repo, messenger: wa, ai, alerter: new Alerter((p, t) => wa.sendDirect(p, t), ['51900000000'], { enabled: true }),
      opts: { modo: 'real', aprobacion: true, maxPorDia: 5, adminPhones: ['51900000000'], prefix: '!', timeZone: 'America/Lima', ...over }, now: () => now,
    });
    const opts: SupportOptions = {
      timeZone: 'America/Lima', hours: { start: 5, end: 22 }, reminderHours: { start: 7, end: 21 },
      openTicketMs: 2 * 3_600_000, reminderAfterMs: 2 * 3_600_000, autoCloseAfterMs: 24 * 3_600_000,
      debounceMs: 0, maxRetries: 1, adminPhones: ['51900000000'], requireRegistered: false,
      dailySummaryTime: null, showSources: false, prefix: '!', busesEmails: [],
    };
    svc = new TicketService({
      repo, repos: new Repos(db), ai, memory: null, knowledge: { fichas: async () => ({ text: 'FICHAS', sources: [] }) },
      messenger: wa, mailer: null, alerter: null, opts, now: () => now, acciones: acc,
    });
  };

  beforeEach(() => {
    now = INICIO;
    db = openDatabase(':memory:');
    repo = new TicketRepo(db, () => now);
    arepo = new AccionRepo(db, () => now);
    wa = new FakeMessenger();
    ai = new FakeAi();
    bd = new FakeBd();
    repo.upsertTechnician({ phone: '51933333333', name: 'Carlos', area: 'TI' });
    build();
  });

  const pollAprobacion = () => wa.polls.find((p) => p.question.startsWith('Solicitud'))!;

  it('el catálogo real está bien armado y la verificación de recargas es de solo lectura', () => {
    expect(validarCatalogo(CATALOGO)).toEqual([]);
    const rv = CATALOGO.find((a) => a.id === 'tapeo_fallido')!;
    expect(rv.diagnosticar).toBeTypeOf('function');
    expect(rv.ejecutar).toBeUndefined();
  });

  it('seguimiento SISOL: pide el ID, lo registra, recuerda al día siguiente a las 9:00 y cierra si nadie lo envía', async () => {
    const lectura: AccionBD = {
      id: 'tapeo_fallido', nombre: 'Verificación', lista: true, descripcion: 'x', palabrasClave: [/tape/],
      campos: [accionPrueba.campos[0]],
      async diagnosticar(_cx, d) {
        return { tipo: 'responder', mensaje: 'Tapeo fallido confirmado', resumen: 'tf',
          seguimiento: { tipo: 'tapeo_fallido', tarjeta: d.numero_tarjeta, monto: '10.00', fecha: '30/11/2026' } };
      },
    };
    build({}, [lectura]);
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    const pide = wa.last();
    expect(pide.text).toContain('Tapeo fallido confirmado');
    expect(pide.text).toContain('ID de SISOL');
    expect(wa.polls.some((p) => p.question.includes('resolvió'))).toBe(false);   // espera el ID, no la encuesta
    expect(arepo.get(1)?.estado).toBe('esperando_sisol');

    // Responde sin número → lo vuelve a pedir
    await svc.handlePlain(msg('ya la hice', { quotedShortId: pide.shortId }));
    await new Promise((r) => setTimeout(r, 10));
    expect(wa.last().text).toContain('No encontré el ID');

    // Responde con el ID (no confunde el número de tarjeta)
    await svc.handlePlain(msg('tarjeta 1234567890, ID 1600492', { quotedShortId: pide.shortId }));
    await new Promise((r) => setTimeout(r, 10));
    expect(wa.last().text).toContain('Registré la solicitud SISOL *1600492*');
    expect(arepo.get(1)).toMatchObject({ estado: 'esperando_evaluacion', sisol_id: '1600492', recordatorio_en: '2026-12-02T14:00:00.000Z' });
    expect(repo.get(1)?.estado).toBe('Resuelto por bot');

    // Antes de las 9:00 del día siguiente: nada
    now = new Date('2026-12-02T13:00:00Z');
    const n = wa.sent.length;
    await acc.tick();
    expect(wa.sent.length).toBe(n);
    // 9:00 Lima del día siguiente: recordatorio (una sola vez)
    now = new Date('2026-12-02T14:01:00Z');
    await acc.tick();
    await acc.tick();
    expect(wa.sent.length).toBe(n + 1);
    expect(wa.last().text).toContain('recordatorio de la solicitud SISOL *1600492*');
    expect(wa.last().text).toContain('Finalizada fallida');
    expect(arepo.get(1)?.estado).toBe('finalizada');

    // Otro caso donde nadie envía el ID en 24 h → se cierra
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890' } });
    await svc.enqueueQuery(msg('otro tapeo fallido 1234567890'), 'otro tapeo fallido 1234567890');
    expect(arepo.get(2)?.estado).toBe('esperando_sisol');
    now = new Date('2026-12-03T15:00:00Z');
    await acc.tick();
    expect(arepo.get(2)?.estado).toBe('sin_sisol');
    expect(repo.get(2)?.estado).toBe('Cerrado sin respuesta');
  });

  it('acción de solo lectura: responde con "¿se resolvió?", no pide aprobación y no confirma nada en la base', async () => {
    const lectura: AccionBD = {
      id: 'tapeo_fallido', nombre: 'Verificación', lista: true, descripcion: 'x', palabrasClave: [/tape/],
      campos: [accionPrueba.campos[0]],
      async diagnosticar(cx, d) {
        const r = await cx.execute('SELECT ID, NUMERO, VALOR FROM T WHERE NUMERO = :numero', { numero: d.numero_tarjeta });
        return { tipo: 'responder', mensaje: `Tapeo fallido confirmado, valor ${String(r.rows[0].VALOR)}`, resumen: 'ok' };
      },
    };
    build({ modo: 'real' }, [lectura]);
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    expect(wa.sent.some((x) => x.text === 'Tapeo fallido confirmado, valor 3')).toBe(true);
    expect(wa.polls.some((p) => p.question.includes('resolvió'))).toBe(true);
    expect(wa.direct).toHaveLength(0);                       // sin aprobación
    expect(bd.commits).toBe(0);
    expect(repo.get(1)?.estado).toBe('En atención');
    expect(arepo.get(1)).toMatchObject({ estado: 'diagnosticada', motivo: 'ok' });
  });

  it('sin palabras clave ni siquiera consulta la extracción: va a las fichas de Drive', async () => {
    await svc.enqueueQuery(msg('la impresora no imprime'), 'la impresora no imprime');
    expect(ai.calls.map((c) => c.schema)).toEqual(['respuesta_soporte_cat']);
    expect(wa.last().text).toBe('Pasos de la ficha');
  });

  it('si la IA dice que no es el trámite, sigue con las fichas', async () => {
    ai.ext.push({ accion: 'ninguna', cancelar: false, datos: { numero_tarjeta: '', estacion: '' } });
    await svc.enqueueQuery(msg('el tótem no tapea, no tiene red'), 'el tótem no tapea, no tiene red');
    expect(ai.calls.map((c) => c.schema)).toEqual(['extraccion_accion_bd', 'respuesta_soporte_cat']);
    expect(arepo.recientes()).toHaveLength(0);
  });

  it('tapeo con datos completos → pide aprobación → TI aprueba → COMMIT y avisa en el grupo', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234 5678 90', estacion: 'Matellini' } });
    const m = msg('tapeo fallido, tarjeta 1234 5678 90 en Matellini');
    await svc.enqueueQuery(m, m.body);

    expect(ai.calls.map((c) => c.schema)).toEqual(['extraccion_accion_bd']);        // no pasó por Drive
    expect(wa.last().text).toContain('Registré tu solicitud *A-00001*');
    const aviso = wa.direct.find((d) => d.phone === '51933333333')!;
    expect(aviso.text).toContain('Tarjeta 1234567890: VALOR 3 → +1');
    expect(aviso.text).toContain('ID=7');
    expect(wa.direct.some((d) => d.phone === '51900000000')).toBe(true);           // también al admin
    expect(arepo.get(1)).toMatchObject({ estado: 'esperando_aprobacion', accion: 'tapeo_fallido' });
    expect(bd.tabla[0].VALOR).toBe(3);

    await svc.handleVote({ messageShortId: pollAprobacion().shortId, chatId: '51933333333@c.us', voterId: TEC, options: ['Aprobar'] });
    expect(bd.tabla[0].VALOR).toBe(4);
    expect(bd.commits).toBe(1);
    expect(arepo.get(1)).toMatchObject({ estado: 'ejecutada', aprobado_por: 'Carlos', filas: 1 });
    expect(JSON.parse(arepo.get(1)!.despues!)[0].VALOR).toBe(4);
    expect(repo.get(1)).toMatchObject({ estado: 'Resuelto por bot', tecnico_asignado: 'Carlos', ficha_usada: 'BD: tapeo_fallido' });
    expect(wa.sent.find((s) => s.chatId === G && s.text.includes('Corregí la tarjeta *1234567890*'))).toBeTruthy();
    expect(wa.sent.find((s) => s.chatId === '51933333333@c.us')?.text).toMatch(/A-00001 aplicada/);
  });

  it('pide los datos que faltan y continúa con la respuesta citada', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '', estacion: '' } });
    await svc.enqueueQuery(msg('hay un tapeo fallido'), 'hay un tapeo fallido');
    const pide = wa.last();
    expect(pide.text).toContain('• Número de la tarjeta');
    expect(repo.get(1)?.estado).toBe('Abierto');

    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.handlePlain(msg('1234567890', { quotedShortId: pide.shortId }));
    await new Promise((r) => setTimeout(r, 10));
    expect(ai.calls[1].content).toContain('Datos ya recibidos');
    expect(arepo.get(1)?.estado).toBe('esperando_aprobacion');
    expect(arepo.recientes()).toHaveLength(1);                                      // misma solicitud
  });

  it('valida el formato antes de tocar la base', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: 'abc', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido tarjeta abc'), 'tapeo fallido tarjeta abc');
    expect(wa.last().text).toContain('⚠️ El número de tarjeta debe tener solo dígitos.');
    expect(bd.commits + bd.rollbacks).toBe(0);
  });

  it('si no encuentra la tarjeta vuelve a pedir el número', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '99999999', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 99999999'), 'tapeo fallido 99999999');
    expect(wa.last().text).toContain('No encontré ningún registro');
    expect(JSON.parse(arepo.get(1)!.datos)).toEqual({});
    expect(arepo.get(1)?.estado).toBe('recolectando');
  });

  it('modo simulación: hace todo pero no guarda (ROLLBACK)', async () => {
    build({ modo: 'simulacion', aprobacion: false });
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    expect(bd.tabla[0].VALOR).toBe(3);
    expect(bd.commits).toBe(0);
    expect(arepo.get(1)).toMatchObject({ estado: 'simulada', modo: 'simulacion' });
    expect(JSON.parse(arepo.get(1)!.despues!)[0].VALOR).toBe(4);                    // lo que habría quedado
    expect(wa.last().text).toContain('🧪 *Simulación*');
  });

  it('si el registro cambió desde la revisión, no aplica nada y deriva a TI', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    bd.antesDeBloquear = () => { bd.tabla[0].VALOR = 10; };
    const r = await acc.decidir(acc.resolver('A-00001', null), TEC, true, '');
    expect(r).toContain('El registro cambió');
    expect(bd.commits).toBe(0);
    expect(arepo.get(1)?.estado).toBe('error');
    expect(repo.get(1)?.estado).toBe('Derivado a TI');
  });

  it('si el UPDATE afecta más filas de las esperadas, lo deshace', async () => {
    const multi: AccionBD = { ...accionPrueba, async ejecutar() { return 3; } };
    build({}, [multi]);
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    const r = await acc.decidir(acc.resolver('A-1', null), TEC, true, '');
    expect(r).toContain('afectaba 3 filas');
    expect(bd.commits).toBe(0);
    expect(arepo.get(1)?.estado).toBe('error');
  });

  it('solo TI o administradores aprueban, y no se aprueba dos veces', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    expect(await acc.decidir(acc.resolver('A-00001', null), OTRO, true, '')).toContain('Solo los técnicos de TI');
    await acc.decidir(acc.resolver('A-00001', null), TEC, true, '');
    expect(await acc.decidir(acc.resolver('A-00001', null), TEC, true, '')).toContain('ya no está pendiente');
    expect(bd.commits).toBe(1);
  });

  it('rechazo: no toca la base y el caso queda con el técnico', async () => {
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    const r = await acc.decidir(acc.resolver('A-00001', null), TEC, false, 'falta validar con el usuario');
    expect(r).toContain('Rechazaste');
    expect(bd.tabla[0].VALOR).toBe(3);
    expect(repo.get(1)).toMatchObject({ estado: 'En proceso', tecnico_asignado: 'Carlos' });
    expect(wa.last().text).toContain('_falta validar con el usuario_');
  });

  it('no procede: avisa a la persona y no modifica', async () => {
    bd.tabla[0].VALOR = 99;
    ai.ext.push({ accion: 'tapeo_fallido', cancelar: false, datos: { numero_tarjeta: '1234567890', estacion: '' } });
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    expect(wa.last().text).toBe('La tarjeta ya está al máximo.');
    expect(arepo.get(1)?.estado).toBe('no_procede');
    expect(wa.direct).toHaveLength(0);
  });

  it('acciones con lista: false se ignoran', async () => {
    build({}, [{ ...accionPrueba, lista: false }]);
    await svc.enqueueQuery(msg('tapeo fallido 1234567890'), 'tapeo fallido 1234567890');
    expect(ai.calls.map((c) => c.schema)).toEqual(['respuesta_soporte_cat']);
  });
});
