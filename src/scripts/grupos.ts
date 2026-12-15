/**
 * Administra los grupos autorizados desde la consola.
 *   npm run grupos -- listar
 *   npm run grupos -- autorizar <id-del-grupo>
 *   npm run grupos -- quitar <id-del-grupo>
 * Los grupos aparecen aquí después de que el bot se conecta al menos una vez.
 */
import { loadConfig } from '../config';
import { openDatabase } from '../database';
import { Repos } from '../database/repositories';

const [, , action = 'listar', id] = process.argv;
const cfg = loadConfig();
const repos = new Repos(openDatabase(cfg.dbPath));

if (action === 'listar') {
  const rows = repos.listGroups();
  if (rows.length === 0) console.log('No hay grupos guardados. Inicia el bot (npm run dev) y espera a que diga "ready".');
  for (const g of rows) console.log(`${g.authorized ? '✅' : '⬜'}  ${g.name}  (${g.participants ?? '?'} miembros)\n    ${g.id}`);
} else if ((action === 'autorizar' || action === 'quitar') && id) {
  const ok = repos.setGroupAuthorized(id, action === 'autorizar');
  console.log(ok ? `Listo: grupo ${action === 'autorizar' ? 'autorizado' : 'desautorizado'}.` : 'No encontré ese id. Usa "npm run grupos -- listar".');
} else {
  console.log('Uso: npm run grupos -- listar | autorizar <id> | quitar <id>');
}
