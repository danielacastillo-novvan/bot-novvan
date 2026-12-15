import type { AccionesService } from '../../bd/service';
import type { CommandDefinition } from '../types';

/** Comandos de TI para las acciones sobre Oracle (también por privado). */
export function accionesCommands(svc: AccionesService | null): CommandDefinition[] {
  if (!svc) return [];
  return [
    {
      name: 'aprobar', scope: 'any', hidden: true,
      description: 'TI: aprobar una corrección en la base de datos', usage: 'aprobar <A-00001>',
      async handler({ message, args }) { return svc.decidir(svc.resolver(args, message.quotedShortId), message.senderId, true, ''); },
    },
    {
      name: 'rechazar', scope: 'any', hidden: true,
      description: 'TI: rechazar una corrección en la base de datos', usage: 'rechazar <A-00001> [motivo]',
      async handler({ message, args }) {
        const sol = svc.resolver(args, message.quotedShortId);
        const motivo = sol && /^#?\s*a?\s*-?\s*\d+/i.test(args.trim()) ? args.trim().split(/\s+/).slice(1).join(' ') : args.trim();
        return svc.decidir(sol, message.senderId, false, motivo);
      },
    },
    {
      name: 'acciones', scope: 'any', hidden: true,
      description: 'TI: solicitudes sobre la base de datos (pendientes y últimas)', usage: 'acciones',
      async handler({ message }) {
        if (!(await svc.puedeVer(message.senderId))) return message.isGroup ? 'Este comando es solo para TI y administradores.' : null;
        return svc.resumen();
      },
    },
  ];
}
