/**
 * Reportes de tickets.
 *   npm run reporte                         → resumen de hoy (igual al que se envía a las 9:30 p. m.)
 *   npm run reporte -- 2026-12-01           → resumen de ese día
 *   npm run reporte -- csv 2026-12-01 2026-12-31   → exporta tickets a data/reportes/*.csv (abre en Excel)
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config';
import { openDatabase } from '../database';
import { Repos } from '../database/repositories';
import { TicketRepo, type Ticket } from '../tickets/repo';
import { TicketService } from '../tickets/service';
import { startOfLocalDayIso } from '../utils/time';

const cfg = loadConfig();
const db = openDatabase(cfg.dbPath);
const repo = new TicketRepo(db);
const args = process.argv.slice(2);
const day = (s: string) => new Date(`${s}T12:00:00Z`);

if (args[0] === 'csv') {
  const from = startOfLocalDayIso(day(args[1] ?? new Date().toISOString().slice(0, 10)), cfg.support.timeZone);
  const to = new Date(new Date(startOfLocalDayIso(day(args[2] ?? args[1] ?? new Date().toISOString().slice(0, 10)), cfg.support.timeZone)).getTime() + 86_400_000).toISOString();
  const rows = repo.between(from, to);
  const cols: (keyof Ticket)[] = ['codigo', 'created_at', 'estado', 'cat', 'user_name', 'user_phone', 'categoria', 'ficha_usada', 'texto_original', 'respuesta_bot',
    'reintentos', 'derivado_a', 'resumen_derivacion', 'tecnico_asignado', 'fecha_toma', 'fecha_cierre', 'calificacion'];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿' + [cols.join(';'), ...rows.map((r) => cols.map((c) => esc(r[c])).join(';'))].join('\r\n');
  const dir = path.join(cfg.dataDir, 'reportes');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `tickets_${args[1] ?? 'hoy'}_${args[2] ?? args[1] ?? ''}.csv`.replace(/_\.csv$/, '.csv'));
  fs.writeFileSync(file, csv);
  console.log(`✅ ${rows.length} tickets exportados a ${file}`);
} else {
  const noop = async () => null;
  const svc = new TicketService({
    repo, repos: new Repos(db), ai: { askStructured: async () => { throw new Error('no'); } },
    knowledge: { fichas: async () => ({ text: '', sources: [] }) }, memory: null,
    messenger: { sendToChat: noop, sendDirect: noop, sendPoll: noop, react: async () => undefined, typing: async () => undefined, resolvePhone: noop },
    mailer: null, alerter: null, opts: { ...cfg.support, prefix: cfg.commandPrefix, busesEmails: [] },
  });
  console.log(svc.summaryText(args[0] ? day(args[0]) : new Date()).replace(/\*/g, ''));
}
db.close();
