// Tipos mínimos de nodemailer (la v10 no trae los suyos).
declare module 'nodemailer' {
  export interface Transporter {
    sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
    verify(): Promise<true>;
  }
  export function createTransport(opts: {
    host: string; port: number; secure: boolean; auth?: { user: string; pass: string };
  }): Transporter;
  const nodemailer: { createTransport: typeof createTransport };
  export default nodemailer;
}
