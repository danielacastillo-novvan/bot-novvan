/** Límite de solicitudes por clave (ventana deslizante en memoria). */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}

  /** Devuelve true si la solicitud está permitida (y la registra). */
  allow(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }

  /** Segundos que faltan para que la clave pueda volver a usar el bot. */
  retryAfterSec(key: string): number {
    const recent = this.hits.get(key) ?? [];
    if (recent.length === 0) return 0;
    return Math.max(0, Math.ceil((recent[0] + this.windowMs - this.now()) / 1000));
  }
}
