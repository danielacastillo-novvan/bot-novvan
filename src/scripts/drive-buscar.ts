/**
 * Prueba la búsqueda en la documentación sin pasar por WhatsApp.
 *   npm run drive:buscar -- "no imprime la impresora del piso 2"
 */
import { loadConfig } from '../config';
import { openDatabase } from '../database';
import { Repos } from '../database/repositories';
import { createKnowledge } from '../google-drive';

async function main() {
  const q = process.argv.slice(2).join(' ').trim();
  if (!q) { console.error('Uso: npm run drive:buscar -- "tu consulta"'); process.exit(1); }
  const cfg = loadConfig();
  const db = openDatabase(cfg.dbPath);
  const k = createKnowledge(cfg, db, new Repos(db));
  if (!k.retriever) { console.error(`❌ ${k.hint}`); process.exit(1); }
  const r = await k.retriever.retrieve(q);
  if (!r) { console.log(`Sin coincidencias (similitud mínima ${cfg.rag.minScore}). ¿Ya ejecutaste npm run drive:sincronizar?`); return; }
  for (const h of r.hits) {
    console.log(`\n— ${h.docName}  (similitud ${h.score.toFixed(3)})\n${h.text.slice(0, 400)}${h.text.length > 400 ? '…' : ''}`);
  }
  console.log(`\n📄 Fuentes: ${r.sources.join(' · ')}`);
  db.close();
}

main().catch((e) => {
  console.error(`\n❌ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
