import { describe, expect, it } from 'vitest';
import { loadConfig, normalizePhone } from '../src/config';

describe('configuración', () => {
  it('valores por defecto', () => {
    const c = loadConfig({ DATA_DIR: './data' } as NodeJS.ProcessEnv);
    expect(c.openai.apiKey).toBeNull();
    expect(c.openai.temperature).toBeUndefined();
    expect(c.support.hours).toEqual({ start: 5, end: 22 });
    expect(c.support.buttons).toBe('poll');
    expect(c.support.renotifyEveryMs).toBe(600_000);
    expect(c.support.renotifyMax).toBe(6);
    expect(c.email).toBeNull();
  });
  it('lee teléfonos de administradores, SMTP y valores vacíos', () => {
    const c = loadConfig({ ADMIN_PHONES: '+51 900 000 000, 51911111111', OPENAI_TEMPERATURE: '', SMTP_HOST: 'smtp.office365.com', SMTP_USER: 'a@b.pe', BUSES_EMAIL: 'x@y.pe;z@y.pe', GOOGLE_CREDENTIALS_FILE: '' } as NodeJS.ProcessEnv);
    expect(c.support.adminPhones).toEqual(['51900000000', '51911111111']);
    expect(c.openai.temperature).toBeUndefined();
    expect(c.email).toMatchObject({ host: 'smtp.office365.com', from: 'a@b.pe', busesTo: ['x@y.pe', 'z@y.pe'] });
    expect(c.drive.credentialsFile.endsWith('google-credentials.json')).toBe(true);
    expect(normalizePhone('+51 (900) 000-000')).toBe('51900000000');
  });
  it('rechaza valores inválidos', () => {
    expect(() => loadConfig({ SUPPORT_HOURS: 'mañana' } as NodeJS.ProcessEnv)).toThrow(/Rango de horas/);
    expect(() => loadConfig({ RATE_LIMIT_MAX: 'x' } as NodeJS.ProcessEnv)).toThrow(/Configuración inválida/);
  });
});
