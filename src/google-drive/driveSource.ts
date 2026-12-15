import { drive, type drive_v3 } from '@googleapis/drive';
import type { OAuth2Client } from 'google-auth-library';
import { EXPORT_AS, MIME } from './extractors';

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  webLink: string | null;
  size: number | null;
  path: string; // ruta dentro de la carpeta autorizada (para mostrar)
}

/** Origen de documentos. Interfaz para poder probar sin Google. */
export interface DocumentSource {
  describe(): Promise<{ id: string; name: string }>;
  listFiles(): Promise<DriveFile[]>;
  download(file: DriveFile): Promise<Buffer>;
}

/** Lee únicamente la carpeta autorizada (y sus subcarpetas si recursive=true). */
export class GoogleDriveSource implements DocumentSource {
  private readonly api: drive_v3.Drive;

  constructor(auth: OAuth2Client, private readonly folderId: string, private readonly recursive = true) {
    this.api = drive({ version: 'v3', auth });
  }

  async describe() {
    const r = await this.api.files.get({ fileId: this.folderId, fields: 'id,name,mimeType,trashed', supportsAllDrives: true });
    if (r.data.mimeType !== MIME.folder) throw new Error('DRIVE_FOLDER_ID no corresponde a una carpeta.');
    if (r.data.trashed) throw new Error('La carpeta configurada está en la papelera.');
    return { id: r.data.id!, name: r.data.name ?? this.folderId };
  }

  async listFiles(): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    const visited = new Set<string>();
    const queue: { id: string; path: string }[] = [{ id: this.folderId, path: '' }];
    while (queue.length) {
      const folder = queue.shift()!;
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      let pageToken: string | undefined;
      do {
        const r = await this.api.files.list({
          q: `'${folder.id.replace(/'/g, "\\'")}' in parents and trashed = false`,
          fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink, size, shortcutDetails)',
          pageSize: 200,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });
        for (const f of r.data.files ?? []) {
          const p = folder.path ? `${folder.path}/${f.name}` : f.name ?? '';
          if (f.mimeType === MIME.folder) {
            if (this.recursive) queue.push({ id: f.id!, path: p });
            continue;
          }
          out.push({
            id: f.id!,
            name: f.name ?? f.id!,
            mimeType: f.mimeType ?? 'application/octet-stream',
            modifiedTime: f.modifiedTime ?? null,
            webLink: f.webViewLink ?? null,
            size: f.size ? Number(f.size) : null,
            path: p,
          });
        }
        pageToken = r.data.nextPageToken ?? undefined;
      } while (pageToken);
    }
    return out;
  }

  async download(file: DriveFile): Promise<Buffer> {
    const exportAs = EXPORT_AS[file.mimeType];
    const r = exportAs
      ? await this.api.files.export({ fileId: file.id, mimeType: exportAs }, { responseType: 'arraybuffer' })
      : await this.api.files.get({ fileId: file.id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
    return Buffer.from(r.data as ArrayBuffer);
  }
}
