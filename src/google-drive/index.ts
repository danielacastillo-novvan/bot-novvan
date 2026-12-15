import fs from 'node:fs';
import type { AppConfig } from '../config';
import type { DB } from '../database';
import type { Repos } from '../database/repositories';
import { OpenAiEmbedder, type Embedder } from '../knowledge/embedder';
import { KnowledgeRetriever } from '../knowledge/retriever';
import { KnowledgeStore } from '../knowledge/store';
import { authorizedClient, hasToken } from './auth';
import { GoogleDriveSource } from './driveSource';
import { DriveSync } from './sync';

export type DriveState = 'sin_openai' | 'sin_carpeta' | 'sin_credenciales' | 'sin_conectar' | 'listo';

export interface Knowledge {
  state: DriveState;
  store: KnowledgeStore;
  retriever: KnowledgeRetriever | null;
  /** Para comparar textos (casos resueltos del modo observador). null sin OPENAI_API_KEY. */
  embedder: Embedder | null;
  sync: DriveSync | null;
  hint: string;
}

/** Arma la base de conocimiento según lo que esté configurado. Nunca lanza: informa el estado. */
export function createKnowledge(cfg: AppConfig, db: DB, repos: Repos): Knowledge {
  const store = new KnowledgeStore(db);
  const apiKey = cfg.openai.apiKey;
  if (!apiKey) return { state: 'sin_openai', store, retriever: null, embedder: null, sync: null, hint: 'Falta OPENAI_API_KEY (se usa para los embeddings).' };

  const embedder = new OpenAiEmbedder(apiKey, cfg.rag.embeddingModel);
  // Se puede consultar lo ya indexado aunque Drive esté desconectado
  const retriever = new KnowledgeRetriever(store, embedder, repos, { topK: cfg.rag.topK, minScore: cfg.rag.minScore });

  if (!cfg.drive.folderId) return { state: 'sin_carpeta', store, retriever, embedder, sync: null, hint: 'Falta DRIVE_FOLDER_ID en .env.' };
  if (!fs.existsSync(cfg.drive.credentialsFile)) return { state: 'sin_credenciales', store, retriever, embedder, sync: null, hint: `Falta el archivo de credenciales OAuth: ${cfg.drive.credentialsFile}` };
  if (!hasToken(cfg.drive.tokenFile)) return { state: 'sin_conectar', store, retriever, embedder, sync: null, hint: 'Ejecuta: npm run drive:conectar' };

  const source = new GoogleDriveSource(authorizedClient(cfg.drive.credentialsFile, cfg.drive.tokenFile), cfg.drive.folderId, cfg.drive.recursive);
  const sync = new DriveSync(source, store, embedder, repos, { maxFileBytes: cfg.drive.maxFileBytes });
  return { state: 'listo', store, retriever, embedder, sync, hint: '' };
}
