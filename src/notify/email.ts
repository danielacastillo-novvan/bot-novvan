import nodemailer, { type Transporter } from 'nodemailer';
import { logger } from '../utils/logger';

export interface Mailer {
  send(to: string[], subject: string, text: string): Promise<void>;
}

/** Correo por SMTP (Microsoft 365, Gmail con contraseña de aplicación, etc.). */
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(private readonly cfg: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; from: string }) {
    this.transport = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass ?? '' } } : {}),
    });
  }

  async send(to: string[], subject: string, text: string) {
    if (!to.length) return;
    await this.transport.sendMail({ from: this.cfg.from, to: to.join(', '), subject, text });
    logger.info({ para: to, asunto: subject }, 'Correo enviado');
  }

  verify() {
    return this.transport.verify();
  }
}
