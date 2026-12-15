import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/utils/rateLimiter';

describe('RateLimiter', () => {
  it('limita por clave dentro de la ventana', () => {
    let t = 0;
    const r = new RateLimiter(2, 60_000, () => t);
    expect(r.allow('a')).toBe(true);
    expect(r.allow('a')).toBe(true);
    expect(r.allow('a')).toBe(false);
    expect(r.allow('b')).toBe(true);
    expect(r.retryAfterSec('a')).toBe(60);
    t = 60_001;
    expect(r.allow('a')).toBe(true);
  });
});
