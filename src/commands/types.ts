import type { IncomingMessage } from '../whatsapp/types';

export interface CommandContext {
  message: IncomingMessage;
  args: string;
  prefix: string;
  commands: CommandDefinition[];
}

export interface CommandDefinition {
  name: string;
  aliases?: string[];
  description: string;
  usage: string;
  /** group: solo en grupos autorizados (por defecto) · any: también por privado (técnicos/admins) */
  scope?: 'group' | 'any';
  /** No se muestra en !ayuda (comandos de técnicos y administradores). */
  hidden?: boolean;
  handler(ctx: CommandContext): Promise<string | null>;
}
