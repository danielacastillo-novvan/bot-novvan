# Instalar el bot en una PC nueva (Windows)

Este paquete trae todo el código. Lo que **no** trae (porque son claves o sesiones de la otra PC) lo vuelves a
generar aquí: la clave de OpenAI, el acceso a Google Drive y la vinculación de WhatsApp.

## 1. Requisitos
- **Node.js 22 LTS** → https://nodejs.org (instalador "LTS"). Comprueba en PowerShell: `node -v` → `v22.x`.
- Internet sin bloqueo a `web.whatsapp.com`, `api.openai.com` y `googleapis.com`.

## 2. Descomprimir e instalar
1. Descomprime `soporte-ti-bot.zip` en `Documentos` (clic derecho → Extraer todo).
2. Abre PowerShell en esa carpeta (en el Explorador: escribe `powershell` en la barra de dirección y Enter).
3. Ejecuta:
   ```powershell
   npm install
   copy .env.example .env
   notepad .env
   ```
   `npm install` tarda unos minutos (también descarga el navegador que usa el bot).

## 3. Completar el `.env`
Mínimo:
- `OPENAI_API_KEY=` → tu clave de https://platform.openai.com/api-keys (si no la guardaste, crea una nueva).
- `ADMIN_PHONES=51XXXXXXXXX` → tu número (resumen diario y avisos de error).
- `DRIVE_FOLDER_ID` ya viene con tu carpeta de fichas.

Prueba la IA: `npm run ia:probar`

## 4. Conectar Google Drive (las fichas)
1. Entra a https://console.cloud.google.com con la cuenta donde creaste el proyecto **soporte-ti-bot**.
2. **Google Auth Platform → Clientes** → abre tu cliente "App de escritorio" → **Descargar JSON**
   (si no aparece la opción, crea un cliente nuevo tipo *App de escritorio* y descarga su JSON).
3. Crea la carpeta `data` dentro del proyecto y guarda el archivo como `data\google-credentials.json`.
4. Ejecuta:
   ```powershell
   npm run drive:conectar
   ```
   Inicia sesión con la **cuenta dueña de la carpeta de fichas** y acepta el permiso de solo lectura.
5. Ejecuta:
   ```powershell
   npm run drive:sincronizar
   npm run drive:buscar -- "el tótem no tapea"
   ```

## 5. Vincular WhatsApp
> ⚠️ **Primero** desvincula la PC de tu casa: en el celular del número del bot → WhatsApp → **Dispositivos vinculados**
> → toca la sesión de la otra PC → **Cerrar sesión**. Si las dos quedan vinculadas, el bot responderá **dos veces**.

```powershell
npm run dev
```
(o doble clic en `iniciar.bat`). Aparece un QR → en el celular: **Dispositivos vinculados → Vincular un dispositivo** → escanea.
Cuando veas `"estado":"ready"`, el bot está conectado y lista los grupos.

## 6. Autorizar el grupo y registrar técnicos
En **otra** ventana de PowerShell (deja la del bot abierta):
```powershell
npm run grupos -- listar
npm run grupos -- autorizar 1203630XXXXXXXXX@g.us
npm run tecnicos -- agregar 51XXXXXXXXX "Tu nombre" TI
```
Escribe los dos guiones `--` normales.

## 7. Probar
Desde un número que **no** sea técnico ni administrador, escribe en el grupo: `el tótem de Matellini no tapea` (sin `!`).
Tú, como administrador, puedes probar con `!ayuda` o `!soporte el tótem no tapea`.

## 8. Dejarlo siempre encendido
- Windows → Configuración → Energía: que la PC **nunca se suspenda**.
- En lugar de `npm run dev`:
  ```powershell
  npm run build
  npm install -g pm2
  pm2 start dist/index.js --name soporte-bot
  pm2 save
  pm2 logs soporte-bot
  ```

## Si después quieres traer el historial de la otra PC
Copia la carpeta `data` de la PC de tu casa (excepto `data\session`) sobre la de aquí, con el bot detenido.
La base de datos es compatible: trae grupos autorizados, técnicos, tickets y documentos indexados.
