import { logger } from '../utils/logger';

type SendDirect = (phone: string, text: string) => Promise<unknown>;

/**
 * Avisos de error por WhatsApp a los administradores (como el flujo "Avisos de error" de n8n).
 * Un mismo tipo de error se avisa como máximo una vez cada `throttleMs`.
 */
export class Alerter {
  private last = new Map<string, number>();

  constructor(
    private readonly send: SendDirect | null,
    private readonly admins: string[],
    private readonly opts: { enabled: boolean; throttleMs?: number; now?: () => number } = { enabled: true },
  ) {}

  async alert(scope: string, message: string) {
    if (!this.opts.enabled || !this.send || !this.admins.length) return;
    const now = (this.opts.now ?? Date.now)();
    const prev = this.last.get(scope) ?? 0;
    if (now - prev < (this.opts.throttleMs ?? 15 * 60_000)) return;
    this.last.set(scope, now);
    const text = `⚠️ *Error en el bot de soporte*\nÁrea: ${scope}\nError: ${message.slice(0, 300)}`;
    for (const a of this.admins) await this.send(a, text).catch((e) => logger.warn({ err: (e as Error).message }, 'No se pudo enviar alerta'));
  }

  async notifyAdmins(text: string) {
    if (!this.send) return;
    for (const a of this.admins) await this.send(a, text).catch(() => undefined);
  }
}
