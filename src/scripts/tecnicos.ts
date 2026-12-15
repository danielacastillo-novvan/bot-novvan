/**
 * Técnicos que reciben los casos derivados por WhatsApp privado.
 *   npm run tecnicos -- listar
 *   npm run tecnicos -- agregar 51999999999 "Juan Pérez" TI
 *   npm run tecnicos -- agregar 51988888888 "Ana Ruiz" Buses
 *   npm run tecnicos -- quitar 51999999999
 */
import { loadConfig, normalizePhone } from '../config';
import { openDatabase } from '../database';
import { TicketRepo } from '../tickets/repo';

const [cmd, ...rest] = process.argv.slice(2);
const db = openDatabase(loadConfig().dbPath);
const repo = new TicketRepo(db);

if (cmd === 'agregar') {
  const [tel, nombre, area] = rest;
  const phone = normalizePhone(tel ?? '');
  const a = (area ?? '').toLowerCase() === 'buses' ? 'Buses' : (area ?? '').toUpperCase() === 'TI' ? 'TI' : null;
  if (phone.length < 9 || !nombre || !a) {
    console.error('Uso: npm run tecnicos -- agregar 51999999999 "Nombre" TI|Buses   (número con código de país, sin +)');
    process.exit(1);
  }
  repo.upsertTechnician({ phone, name: nombre, area: a });
  console.log(`✅ Técnico ${nombre} (${a}) registrado: +${phone}`);
} else if (cmd === 'quitar') {
  console.log(repo.removeTechnician(normalizePhone(rest[0] ?? '')) ? '✅ Técnico eliminado' : 'No existe ese número');
} else {
  const list = repo.technicians();
  if (!list.length) console.log('No hay técnicos registrados. Agrega uno: npm run tecnicos -- agregar 51999999999 "Nombre" TI');
  for (const t of list) console.log(`${t.active ? '✅' : '⛔'} ${t.area.padEnd(5)} +${t.phone}  ${t.name}`);
}
db.close();
