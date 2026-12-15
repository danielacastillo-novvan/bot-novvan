import type { TicketService } from '../../tickets/service';
import type { CommandDefinition } from '../types';

/** Comandos del flujo de tickets (equivalentes a los botones de n8n). */
export function ticketCommands(svc: TicketService | null, resetMemory: ((g: string, u: string) => void) | null): CommandDefinition[] {
  const off = '⚠️ El asistente de IA aún no está configurado. Contacta al personal de soporte.';
  return [
    {
      name: 'soporte',
      description: 'Abre una consulta como si fueras del personal (para probar)',
      usage: 'soporte <tu consulta>',
      async handler({ message, args, prefix }) {
        if (!svc) return off;
        if (!args && message.type === 'chat') return `Escribe tu consulta después del comando.\nEjemplo: *${prefix}soporte El tótem de Matellini no tapea*`;
        void svc.enqueueQuery(message, args || '[Adjuntó un archivo]');
        return null;
      },
    },
    {
      name: 'si', aliases: ['sí', 'resolvio', 'resolvió'],
      description: 'Confirma que tu problema se resolvió',
      usage: 'si',
      async handler({ message }) { return svc ? svc.confirmLatest(message, true) : off; },
    },
    {
      name: 'no', aliases: ['sigue'],
      description: 'Indica que tu problema sigue igual',
      usage: 'no',
      async handler({ message }) { return svc ? svc.confirmLatest(message, false) : off; },
    },
    {
      name: 'cat',
      description: 'Indica en qué CAT trabajas',
      usage: 'cat <nombre del CAT>',
      async handler({ message, args }) { return svc ? svc.setCat(message, args) : off; },
    },
    {
      name: 'nuevo',
      description: 'Empieza de cero (olvida tu conversación anterior)',
      usage: 'nuevo',
      async handler({ message, prefix }) {
        resetMemory?.(message.chatId, message.senderId);
        return `🧹 Listo, empecemos de cero. Escribe *${prefix}soporte <tu consulta>*.`;
      },
    },
    // ---- técnicos y administradores (también por privado) ----
    {
      name: 'tomar', scope: 'any', hidden: true,
      description: 'Técnico: tomar un caso derivado', usage: 'tomar <código>',
      async handler({ message, args }) { return svc ? svc.takeTicket(message, args) : null; },
    },
    {
      name: 'resuelto', scope: 'any', hidden: true,
      description: 'Técnico: cerrar un caso', usage: 'resuelto <código>',
      async handler({ message, args }) { return svc ? svc.resolveByTech(message, args) : null; },
    },
    {
      name: 'casos', scope: 'any', hidden: true,
      description: 'Técnico: casos pendientes de tu área', usage: 'casos',
      async handler({ message }) { return svc ? svc.listCases(message) : null; },
    },
    {
      name: 'reporte', scope: 'any', hidden: true,
      description: 'Administrador: resumen del día', usage: 'reporte',
      async handler({ message }) { return svc ? svc.report(message) : null; },
    },
  ];
}
