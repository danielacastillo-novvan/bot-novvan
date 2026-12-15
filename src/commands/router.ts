import { AiError } from '../ai/types';
import type { Repos } from '../database/repositories';
import { logger } from '../utils/logger';
import type { RateLimiter } from '../utils/rateLimiter';
import type { IncomingMessage } from '../whatsapp/types';
import { parseCommand } from './parser';
import type { CommandDefinition } from './types';

export type RouteResult = 'handled' | 'ignored' | 'duplicate' | 'unauthorized' | 'unknown_command' | 'rate_limited' | 'error';

/** Mensajes sin comando (consultas en lenguaje natural). Devuelve true si lo atendió. */
export type PlainHandler = (msg: IncomingMessage) => Promise<boolean>;

/** ¿Esta persona puede usar comandos con prefijo? (administradores y técnicos) */
export type CommandGate = (msg: IncomingMessage) => Promise<boolean>;

/**
 * Decide si un mensaje se atiende: grupos autorizados, sin duplicados e ignorando mensajes propios.
 * - El personal de los CAT escribe normal (sin "!"): todo va al servicio de tickets.
 * - Los comandos con "!" solo los usan administradores y técnicos (CommandGate); si otra
 *   persona escribe con "!", se trata como un mensaje normal.
 * - Por privado solo se aceptan comandos de técnicos/administradores (scope "any").
 */
export class CommandRouter {
  constructor(
    private readonly repos: Repos,
    private readonly limiter: RateLimiter,
    private readonly commands: CommandDefinition[],
    private readonly prefix: string,
    private readonly onPlain: PlainHandler | null = null,
    private readonly canCommand: CommandGate | null = null,
  ) {}

  private find(name: string) {
    return this.commands.find((c) => c.name === name || c.aliases?.includes(name));
  }

  async route(msg: IncomingMessage): Promise<RouteResult> {
    if (msg.fromMe) return 'ignored';
    let parsed = parseCommand(msg.body, this.prefix);
    if (parsed && this.canCommand && !(await this.canCommand(msg))) parsed = null;   // no es personal autorizado: mensaje normal

    if (!parsed) {
      if (!this.onPlain) return 'ignored';
      if (msg.isGroup && !this.repos.isGroupAuthorized(msg.chatId)) return 'ignored';
      if (!msg.isGroup && !msg.quotedShortId) return 'ignored';
      if (!this.repos.markProcessed(msg.id)) return 'duplicate';
      try {
        return (await this.onPlain(msg)) ? 'handled' : 'ignored';
      } catch (e) {
        this.repos.logError('mensaje', e);
        logger.error({ err: e }, 'Error atendiendo mensaje');
        return 'error';
      }
    }

    const cmd = this.find(parsed.name);
    if (!cmd) return 'unknown_command';                         // no responde a comandos desconocidos
    if (msg.isGroup) {
      if (!this.repos.isGroupAuthorized(msg.chatId)) return 'unauthorized';
    } else if (cmd.scope !== 'any') {
      return 'ignored';
    }
    if (!this.repos.markProcessed(msg.id)) return 'duplicate';

    this.repos.touchUser(msg.senderId, msg.senderName);
    const log = (status: string) =>
      this.repos.logCommand({ messageId: msg.id, groupId: msg.chatId, userId: msg.senderId, command: cmd.name, status });

    const key = `${msg.chatId}|${msg.senderId}`;
    if (!this.limiter.allow(key)) {
      log('rate_limited');
      await msg.reply(`⏳ Hiciste varias consultas seguidas. Intenta de nuevo en ${this.limiter.retryAfterSec(key)} s.`).catch(() => undefined);
      return 'rate_limited';
    }

    try {
      const answer = await cmd.handler({ message: msg, args: parsed.args, prefix: this.prefix, commands: this.commands });
      if (answer) await msg.reply(answer);
      log('ok');
      return 'handled';
    } catch (e) {
      log('error');
      if (!(e instanceof AiError)) this.repos.logError(`comando:${cmd.name}`, e);
      logger.error({ err: e, comando: cmd.name }, 'Error ejecutando comando');
      const text = e instanceof AiError ? `⚠️ ${e.userMessage}` : '⚠️ No pude procesar tu consulta en este momento. Intenta de nuevo o contacta al personal de soporte.';
      await msg.reply(text).catch(() => undefined);
      return 'error';
    }
  }
}
