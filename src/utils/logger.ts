import pino from 'pino';

const level = process.env.LOG_LEVEL ?? 'info';
const pretty = process.env.LOG_PRETTY === 'true' || (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test');

export const logger = pino({
  level,
  // Nunca registrar secretos aunque aparezcan en un objeto
  redact: { paths: ['*.apiKey', '*.token', '*.password', '*.secret', '*.pass'], censor: '[oculto]' },
  ...(pretty ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } } } : {}),
});
