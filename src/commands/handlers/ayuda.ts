import type { CommandDefinition } from '../types';

/** Solo lo ven administradores y técnicos: el personal de los CAT escribe normal, sin comandos. */
export const ayuda: CommandDefinition = {
  name: 'ayuda',
  scope: 'any',
  description: 'Lista los comandos (solo administradores y técnicos)',
  usage: 'ayuda',
  async handler({ commands, prefix }) {
    const lines = commands.map((c) => `• *${prefix}${c.usage}* — ${c.description}`);
    return (
      `🤖 *Asistente de Soporte TI — CAT*\n\n` +
      `El personal de los CAT solo escribe su problema en el grupo, sin comandos.\n\n` +
      `Comandos para administradores y técnicos:\n${lines.join('\n')}`
    );
  },
};
