/** Fecha y hora en una zona horaria (por defecto Lima), sin dependencias externas. */
export function zonedParts(date: Date, timeZone = 'America/Lima') {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24;
  return {
    year: Number(p.year), month: Number(p.month), day: Number(p.day), hour, minute: Number(p.minute),
    date: `${p.year}-${p.month}-${p.day}`,
    hhmm: `${String(hour).padStart(2, '0')}:${p.minute}`,
    display: `${p.day}/${p.month}/${p.year}`,
  };
}

/** Inicio del día local (en UTC ISO) para la fecha dada. */
export function startOfLocalDayIso(date: Date, timeZone = 'America/Lima'): string {
  const p = zonedParts(date, timeZone);
  // desfase de la zona en ese momento
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const offset = asUtc - Math.floor(date.getTime() / 60000) * 60000;
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - offset).toISOString();
}

/** "5-22" → {start:5,end:22}; la hora h está dentro si start <= h < end. */
export function parseHourRange(v: string): { start: number; end: number } {
  const m = v.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  if (!m) throw new Error(`Rango de horas inválido: "${v}" (formato 5-22)`);
  const start = Number(m[1]), end = Number(m[2]);
  if (start < 0 || start > 24 || end < 0 || end > 24 || start === end) throw new Error(`Rango de horas inválido: "${v}"`);
  return { start, end };
}

export function inHourRange(hour: number, r: { start: number; end: number }) {
  return r.start < r.end ? hour >= r.start && hour < r.end : hour >= r.start || hour < r.end;
}

export function formatHour(h: number) {
  const ampm = h < 12 || h === 24 ? 'a. m.' : 'p. m.';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${ampm}`;
}
