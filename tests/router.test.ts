import { describe, it, expect, beforeEach } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { CommandRouter } from '../src/commands/router';
import { ayuda } from '../src/commands/handlers/ayuda';
import type { CommandDefinition } from '../src/commands/types';
import { RateLimiter } from '../src/utils/rateLimiter';
import type { IncomingMessage } from '../src/whatsapp/types';
import { AiError } from '../src/ai/types';

const GROUP = '120363000000000001@g.us';
let replies: string[];
let seq = 0;
function msg(body: string, extra: Partial<IncomingMessage> = {}): IncomingMessage {
  seq += 1;
  return {
    id: `msg-${seq}`, shortId: `s${seq}`, chatId: GROUP, isGroup: true, groupName: 'Soporte CAT', senderId: '51900000000@c.us',
    senderName: 'Ana', body, type: 'chat', fromMe: false, timestamp: 0, quotedShortId: null,
    reply: async (t) => { replies.push(t); }, react: async () => undefined, ...extra,
  };
}

const eco: CommandDefinition = {
  name: 'soporte', description: 'Consulta', usage: 'soporte <tu consulta>',
  async handler({ args }) { return args ? `Respuesta a: ${args}` : 'Escribe tu consulta'; },
};
const tecnico: CommandDefinition = {
  name: 'tomar', scope: 'any', hidden: true, description: 'Técnico', usage: 'tomar <código>',
  async handler({ args }) { return `tomado ${args}`; },
};

describe('CommandRouter', () => {
  let repos: Repos;
  let router: CommandRouter;
  let plain: IncomingMessage[];
  beforeEach(() => {
    replies = [];
    plain = [];
    repos = new Repos(openDatabase(':memory:'));
    repos.upsertGroup(GROUP, 'Soporte CAT', 40);
    repos.setGroupAuthorized(GROUP, true);
    repos.upsertGroup('otro@g.us', 'Familia', 10);
    router = new CommandRouter(repos, new RateLimiter(3, 60_000), [eco, tecnico, ayuda], '!', async (m) => { plain.push(m); return m.body.startsWith('dato'); });
  });

  it('responde comandos en grupo autorizado', async () => {
    expect(await router.route(msg('!soporte ¿Cómo restablezco mi contraseña?'))).toBe('handled');
    expect(replies).toEqual(['Respuesta a: ¿Cómo restablezco mi contraseña?']);
  });
  it('!ayuda lista todos los comandos para el personal', async () => {
    await router.route(msg('!ayuda'));
    expect(replies[0]).toContain('!soporte <tu consulta>');
    expect(replies[0]).toContain('!tomar <código>');
  });
  it('no responde en grupos no autorizados, mensajes propios ni comandos desconocidos', async () => {
    expect(await router.route(msg('!ayuda', { chatId: 'otro@g.us' }))).toBe('unauthorized');
    expect(await router.route(msg('!ayuda', { fromMe: true }))).toBe('ignored');
    expect(await router.route(msg('!desconocido algo'))).toBe('unknown_command');
    expect(replies).toEqual([]);
  });
  it('por privado solo acepta comandos de técnicos/administradores', async () => {
    const dm = { isGroup: false, chatId: '51900000000@c.us', groupName: null };
    expect(await router.route(msg('!soporte hola', dm))).toBe('ignored');
    expect(await router.route(msg('!tomar T-00001', dm))).toBe('handled');
    expect(replies).toEqual(['tomado T-00001']);
  });
  it('texto sin comando: solo en grupos autorizados (o privados citando) y lo decide el servicio', async () => {
    expect(await router.route(msg('buenos días a todos'))).toBe('ignored');
    expect(await router.route(msg('dato: tarjeta 123'))).toBe('handled');
    expect(await router.route(msg('dato', { chatId: 'otro@g.us' }))).toBe('ignored');
    expect(await router.route(msg('dato', { isGroup: false, chatId: 'x@c.us' }))).toBe('ignored');
    expect(plain.map((m) => m.body)).toEqual(['buenos días a todos', 'dato: tarjeta 123']);
  });
  it('comandos solo para administradores y técnicos; para el resto "!" es un mensaje normal', async () => {
    const staff = '51999999999@c.us';
    const r = new CommandRouter(repos, new RateLimiter(5, 60_000), [eco, tecnico, ayuda], '!',
      async (m) => { plain.push(m); return true; }, async (m) => m.senderId === staff);
    expect(await r.route(msg('!soporte la tarjeta no tapea'))).toBe('handled');
    expect(plain.map((m) => m.body)).toEqual(['!soporte la tarjeta no tapea']);
    expect(replies).toEqual([]);
    expect(await r.route(msg('!soporte prueba', { senderId: staff }))).toBe('handled');
    expect(replies).toEqual(['Respuesta a: prueba']);
    expect(await r.route(msg('!inventado', { senderId: staff }))).toBe('unknown_command');
  });
  it('no procesa dos veces el mismo mensaje', async () => {
    const m = msg('!ayuda');
    expect(await router.route(m)).toBe('handled');
    expect(await router.route(m)).toBe('duplicate');
    expect(replies.length).toBe(1);
  });
  it('aplica el límite por usuario', async () => {
    for (let i = 0; i < 3; i++) await router.route(msg('!ayuda'));
    expect(await router.route(msg('!ayuda'))).toBe('rate_limited');
    expect(replies.at(-1)).toContain('Intenta de nuevo');
    expect(await router.route(msg('!ayuda', { senderId: 'otro@c.us' }))).toBe('handled');
  });
  it('errores: mensaje genérico o el amigable de la IA', async () => {
    const boom: CommandDefinition = { ...eco, async handler() { throw new Error('boom'); } };
    const quota: CommandDefinition = { ...eco, name: 'q', async handler() { throw new AiError('quota', 'Avisa al administrador.', 'quota'); } };
    const r = new CommandRouter(repos, new RateLimiter(5, 60_000), [boom, quota], '!');
    expect(await r.route(msg('!soporte hola'))).toBe('error');
    expect(replies.at(-1)).toContain('No pude procesar');
    expect(await r.route(msg('!q hola'))).toBe('error');
    expect(replies.at(-1)).toBe('⚠️ Avisa al administrador.');
  });
});
