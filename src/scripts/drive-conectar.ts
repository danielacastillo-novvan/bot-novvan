/**
 * Conecta el bot con Google Drive (solo lectura).
 * Abre el navegador para que TÚ inicies sesión en Google; el bot solo recibe un token.
 *   npm run drive:conectar
 */
import fs from 'node:fs';
import { exec } from 'node:child_process';
import { loadConfig } from '../config';
import { authorizedClient, loadClientSecrets, runConsentFlow } from '../google-drive/auth';
import { GoogleDriveSource } from '../google-drive/driveSource';
import { isSupported } from '../google-drive/extractors';

function openBrowser(url: string) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => undefined);
}

async function main() {
  const cfg = loadConfig();
  const { credentialsFile, tokenFile, folderId } = cfg.drive;
  try {
    loadClientSecrets(credentialsFile);
  } catch (e) {
    console.error(`\n❌ ${(e as Error).message}\n\nDescarga el JSON del cliente OAuth (App de escritorio) desde Google Cloud y guárdalo como:\n  ${credentialsFile}\n(o indica la ruta en GOOGLE_CREDENTIALS_FILE del .env)\n`);
    process.exit(1);
  }
  fs.mkdirSync(cfg.dataDir, { recursive: true });

  console.log('\nSe abrirá tu navegador. Inicia sesión con la cuenta de Google que tiene acceso a la carpeta de documentación y acepta el permiso de *solo lectura*.');
  console.log('Si no se abre, copia este enlace en el navegador:\n');
  await runConsentFlow(credentialsFile, tokenFile, (url) => { console.log(url + '\n'); openBrowser(url); });
  console.log(`✅ Autorizado. Token guardado en ${tokenFile} (no lo compartas ni lo subas a git).`);

  if (!folderId) {
    console.log('\n⚠️  Falta DRIVE_FOLDER_ID en .env. Pega ahí el id o la URL de la carpeta de documentación.');
    return;
  }
  const src = new GoogleDriveSource(authorizedClient(credentialsFile, tokenFile), folderId, cfg.drive.recursive);
  const folder = await src.describe();
  const files = await src.listFiles();
  const ok = files.filter((f) => isSupported(f.mimeType, f.name)).length;
  console.log(`\n📁 Carpeta: ${folder.name}\n   Archivos: ${files.length} (${ok} legibles por el bot)`);
  console.log('\nSiguiente paso: npm run drive:sincronizar');
}

main().catch((e) => {
  console.error(`\n❌ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
