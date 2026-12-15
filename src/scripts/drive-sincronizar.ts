/**
 * Indexa (o actualiza) la documentación de la carpeta de Drive.
 *   npm run drive:sincronizar            → solo cambios
 *   npm run drive:sincronizar -- todo    → vuelve a indexar todo
 */
import { loadConfig } from '../config';
import { openDatabase } from '../database';
import { Repos } from '../database/repositories';
import { createKnowledge } from '../google-drive';

async function main() {
  const cfg = loadConfig();
  const db = openDatabase(cfg.dbPath);
  const k = createKnowledge(cfg, db, new Repos(db));
  if (!k.sync) {
    console.error(`❌ Drive no está listo (${k.state}). ${k.hint}`);
    process.exit(1);
  }
  const force = process.argv.includes('todo');
  console.log(force ? 'Reindexando todo…' : 'Sincronizando cambios…');
  const s = await k.sync.sync(force);
  console.log(`\n📁 ${s.carpeta}: ${s.archivos} archivos en ${(s.ms / 1000).toFixed(1)} s`);
  console.log(`   nuevos ${s.nuevos} · actualizados ${s.actualizados} · sin cambios ${s.sinCambios} · eliminados ${s.eliminados} · no soportados ${s.noSoportados}`);
  console.log(`   tokens de embeddings: ${s.tokensEmbeddings}`);
  for (const e of s.errores) console.log(`   ⚠️  ${e.archivo}: ${e.error}`);

  console.log('\nDocumentos:');
  for (const d of k.store.listDocs()) {
    const icon = d.status === 'ok' ? '✅' : d.status === 'error' ? '❌' : '⏭️ ';
    console.log(`  ${icon} ${d.name}  [${d.status}${d.status === 'ok' ? `, ${d.chunkCount} fragmentos` : d.error ? `: ${d.error}` : ''}]`);
  }
  const st = k.store.stats();
  console.log(`\nTotal: ${st.indexados} documentos indexados, ${st.fragmentos} fragmentos.`);
  db.close();
}

main().catch((e) => {
  console.error(`\n❌ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
