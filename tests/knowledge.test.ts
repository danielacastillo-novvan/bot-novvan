import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { Repos } from '../src/database/repositories';
import { DriveSync } from '../src/google-drive/sync';
import { KnowledgeRetriever, sourcesFooter } from '../src/knowledge/retriever';
import { KnowledgeStore } from '../src/knowledge/store';
import { FakeEmbedder, FakeSource } from './fakes';

const IMPRESORA = 'Si la impresora no imprime: apague la impresora, revise el cable de red y reinicie la cola de impresión desde Panel de control.';
const VPN = 'Para conectarse a la VPN abra FortiClient, elija el perfil NOVVAN e ingrese su usuario de dominio.';

describe('Drive → índice → búsqueda', () => {
  let db: ReturnType<typeof openDatabase>, repos: Repos, store: KnowledgeStore, src: FakeSource, emb: FakeEmbedder, sync: DriveSync;
  beforeEach(() => {
    db = openDatabase(':memory:');
    repos = new Repos(db);
    store = new KnowledgeStore(db);
    src = new FakeSource();
    emb = new FakeEmbedder();
    sync = new DriveSync(src, store, emb, repos, { maxFileBytes: 1000 });
    src.add('a', 'Impresoras.txt', IMPRESORA);
    src.add('b', 'VPN.md', VPN, 'text/markdown');
    src.add('c', 'foto.png', 'xxx', 'image/png');
  });

  it('indexa lo soportado (con texto completo) y registra lo no soportado', async () => {
    const s = await sync.sync();
    expect(s).toMatchObject({ carpeta: 'Documentación TI', archivos: 3, nuevos: 2, noSoportados: 1, errores: [] });
    expect(store.stats()).toEqual({ documentos: 3, indexados: 2, fragmentos: 2 });
    expect(store.getDoc('c')?.status).toBe('unsupported');
    expect(store.fullDocs().map((d) => d.name)).toEqual(['Impresoras.txt', 'VPN.md']);
    expect(store.missingContent()).toBe(false);
  });

  it('es incremental: sin cambios no descarga ni gasta embeddings', async () => {
    await sync.sync();
    const d = src.downloads, e = emb.calls;
    const s = await sync.sync();
    expect(s.sinCambios).toBe(3);
    expect(src.downloads).toBe(d);
    expect(emb.calls).toBe(e);
  });

  it('reindexa modificados y quita eliminados', async () => {
    await sync.sync();
    src.add('a', 'Impresoras.txt', IMPRESORA + ' Nuevo paso: actualizar driver.', 'text/plain', '2026-02-01T00:00:00Z');
    src.files.delete('b');
    const s = await sync.sync();
    expect(s.actualizados).toBe(1);
    expect(s.eliminados).toBe(1);
    expect(store.getDoc('b')).toBeNull();
    expect((db.prepare("SELECT COUNT(*) n FROM drive_chunks WHERE doc_id='b'").get() as { n: number }).n).toBe(0);
  });

  it('un archivo con error no detiene la sincronización y se reintenta después', async () => {
    src.fail.add('a');
    const s1 = await sync.sync();
    expect(s1.errores).toHaveLength(1);
    expect(store.getDoc('a')?.status).toBe('error');
    src.fail.clear();
    const s2 = await sync.sync();
    expect(s2.actualizados).toBe(1);
    expect(store.getDoc('a')?.status).toBe('ok');
  });

  it('archivos demasiado grandes se omiten', async () => {
    src.add('big', 'Manual.txt', 'x '.repeat(800));
    await sync.sync();
    expect(store.getDoc('big')?.status).toBe('too_large');
  });

  it('el retriever devuelve el documento relevante y sus fuentes', async () => {
    await sync.sync();
    const r = new KnowledgeRetriever(store, emb, repos, { topK: 1, minScore: 0.1 });
    const res = await r.retrieve('la impresora no imprime nada', { groupId: 'g', userId: 'u' });
    expect(res?.sources).toEqual(['Impresoras.txt']);
    expect(res?.context).toContain('[Documento: Impresoras.txt]');
    expect(sourcesFooter(res!.sources)).toContain('📄');
  });

  it('sin documentos o sin coincidencias → null', async () => {
    const r = new KnowledgeRetriever(store, emb, repos, { topK: 3, minScore: 0.99 });
    expect(await r.retrieve('impresora')).toBeNull();
    await sync.sync();
    expect(await r.retrieve('receta de cocina peruana')).toBeNull();
  });

  it('los embeddings no consumen el tope diario de consultas', async () => {
    await sync.sync();
    expect(repos.tokensUsedToday()).toBe(0);
  });

  it('sincronizaciones simultáneas se unifican', async () => {
    const [a, b] = await Promise.all([sync.sync(), sync.sync()]);
    expect(a).toBe(b);
  });
});
