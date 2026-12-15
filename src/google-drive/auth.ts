import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { OAuth2Client, type Credentials } from 'google-auth-library';

/** Solo lectura. El acceso se limita además en código a la carpeta configurada. */
export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

export interface ClientSecrets {
  clientId: string;
  clientSecret: string;
}

/** Lee el JSON descargado de Google Cloud (cliente OAuth "App de escritorio"). */
export function loadClientSecrets(file: string): ClientSecrets {
  if (!fs.existsSync(file)) {
    throw new Error(`No encuentro el archivo de credenciales de Google: ${file}`);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const c = raw.installed ?? raw.web;
  if (!c?.client_id || !c?.client_secret) {
    throw new Error('El archivo de credenciales no tiene client_id/client_secret. Descarga el JSON del cliente OAuth tipo "App de escritorio".');
  }
  if (!raw.installed) {
    throw new Error('El cliente OAuth debe ser de tipo "App de escritorio" (Desktop app), no "Aplicación web".');
  }
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

export function hasToken(tokenFile: string) {
  return fs.existsSync(tokenFile);
}

function saveToken(tokenFile: string, tokens: Credentials) {
  fs.writeFileSync(tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
}

/** Cliente autenticado con el token guardado; guarda automáticamente los tokens renovados. */
export function authorizedClient(credentialsFile: string, tokenFile: string): OAuth2Client {
  const s = loadClientSecrets(credentialsFile);
  if (!hasToken(tokenFile)) throw new Error('Google Drive no está conectado. Ejecuta: npm run drive:conectar');
  const client = new OAuth2Client({ clientId: s.clientId, clientSecret: s.clientSecret });
  const stored = JSON.parse(fs.readFileSync(tokenFile, 'utf8')) as Credentials;
  client.setCredentials(stored);
  client.on('tokens', (t) => saveToken(tokenFile, { ...stored, ...t, refresh_token: t.refresh_token ?? stored.refresh_token }));
  return client;
}

/**
 * Flujo de autorización para apps de escritorio: abre un servidor temporal en 127.0.0.1,
 * el usuario inicia sesión en Google en su navegador y Google redirige aquí con el código.
 * La contraseña nunca pasa por el bot.
 */
export async function runConsentFlow(
  credentialsFile: string,
  tokenFile: string,
  onUrl: (url: string) => void,
  timeoutMs = 5 * 60_000,
): Promise<Credentials> {
  const s = loadClientSecrets(credentialsFile);
  const state = crypto.randomBytes(16).toString('hex');
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
  const client = new OAuth2Client({ clientId: s.clientId, clientSecret: s.clientSecret, redirectUri });

  const verifier = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: DRIVE_SCOPES,
    state,
    code_challenge_method: 'S256' as never,
    code_challenge: verifier.codeChallenge,
  });

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tiempo de espera agotado (5 min). Vuelve a ejecutar el comando.')), timeoutMs);
    server.on('request', (req, res) => {
      const u = new URL(req.url ?? '/', redirectUri);
      if (u.pathname !== '/oauth2callback') { res.writeHead(404).end(); return; }
      const send = (msg: string) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<html><body style="font-family:sans-serif;padding:40px"><h2>${msg}</h2><p>Ya puedes cerrar esta pestaña.</p></body></html>`); };
      if (u.searchParams.get('state') !== state) { send('Solicitud no válida.'); return; }
      const err = u.searchParams.get('error');
      if (err) { send('Autorización cancelada.'); clearTimeout(timer); reject(new Error(`Google respondió: ${err}`)); return; }
      const c = u.searchParams.get('code');
      if (!c) { send('Falta el código de autorización.'); return; }
      send('✅ Google Drive conectado al bot de soporte.');
      clearTimeout(timer);
      resolve(c);
    });
    onUrl(url);
  }).finally(() => server.close());

  const { tokens } = await client.getToken({ code, codeVerifier: verifier.codeVerifier, redirect_uri: redirectUri });
  if (!tokens.refresh_token) throw new Error('Google no devolvió un refresh_token. Quita el acceso de la app en tu cuenta de Google y vuelve a intentarlo.');
  saveToken(tokenFile, tokens);
  return tokens;
}
