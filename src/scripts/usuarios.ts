/**
 * Personal de los CAT (opcional: el CAT de cada persona y, si REQUIRE_REGISTERED_USERS=true, quién puede usar el bot).
 *   npm run usuarios -- listar
 *   npm run usuarios -- agregar 51999999999 "María López" Matellini
 *   npm run usuarios -- importar usuarios.csv      (columnas: telefono,nombre,cat)
 *   npm run usuarios -- quitar 51999999999
 */
import fs from 'node:fs';
import { loadConfig, normalizePhone } from '../config';
import { openDatabase } from '../database';
import { CATS, matchCat } from '../tickets/agent';
import { TicketRepo } from '../tickets/repo';

const [cmd, ...rest] = process.argv.slice(2);
const db = openDatabase(loadConfig().dbPath);
const repo = new TicketRepo(db);

function add(tel: string, nombre: string, catRaw: string) {
  const phone = normalizePhone(tel);
  const cat = matchCat(catRaw);
  if (phone.length < 9) throw new Error(`Teléfono inválido: ${tel}`);
  if (catRaw && !cat) throw new Error(`CAT desconocido: "${catRaw}". Opciones: ${CATS.join(', ')}`);
  repo.upsertCatUser({ key: phone, name: nombre || null, cat, registered: true });
  return `${nombre || '(sin nombre)'} +${phone} → ${cat ?? 'sin CAT'}`;
}

try {
  if (cmd === 'agregar') {
    const [tel, nombre, cat] = rest;
    if (!tel) throw new Error('Uso: npm run usuarios -- agregar 51999999999 "Nombre" Matellini');
    console.log('✅ ' + add(tel, nombre ?? '', cat ?? ''));
  } else if (cmd === 'importar') {
    const lines = fs.readFileSync(rest[0], 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    let ok = 0;
    for (const [i, l] of lines.entries()) {
      const [tel, nombre, cat] = l.split(/[;,]/).map((x) => x.trim().replace(/^"|"$/g, ''));
      if (i === 0 && /tel/i.test(tel)) continue;
      try { add(tel, nombre ?? '', cat ?? ''); ok++; } catch (e) { console.warn(`Fila ${i + 1}: ${(e as Error).message}`); }
    }
    console.log(`✅ ${ok} personas importadas`);
  } else if (cmd === 'quitar') {
    console.log(repo.removeCatUser(normalizePhone(rest[0] ?? '')) ? '✅ Eliminado' : 'No existe ese número');
  } else {
    const list = repo.catUsers();
    if (!list.length) console.log('No hay personal registrado.');
    for (const u of list) console.log(`+${u.key}  ${(u.cat ?? '—').padEnd(14)} ${u.name ?? ''}`);
  }
} catch (e) {
  console.error(`❌ ${(e as Error).message}`);
  process.exitCode = 1;
}
db.close();
