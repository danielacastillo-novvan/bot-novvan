# Subir el bot al servidor de n8n (Docker)

El bot corre en **su propio contenedor**, al lado de n8n. No abre puertos, no usa ngrok y no toca
los contenedores ni los flujos de n8n: solo sale a internet (WhatsApp Web, OpenAI, Google Drive y SMTP).

## 0. Antes de empezar
En el servidor (por SSH) revisa:
```bash
docker --version
docker compose version      # si falla, prueba: docker-compose --version
free -h                     # se necesitan ~1.5 GB de RAM libres
```

## 1. En tu PC: preparar el paquete

Se crea `C:\Users\danie\Documents\soporte-ti-bot-servidor.tgz` con el código, tu `.env`, la base de datos
(grupos autorizados, documentos de Drive, tickets) y las credenciales de Google.
**No** incluye la sesión de WhatsApp: en el servidor se vincula de nuevo con el QR.
> El paquete contiene claves. No lo compartas; bórralo cuando termines.

## 2. Copiar al servidor
```powershell
scp C:\Users\danie\Documents\soporte-ti-bot-servidor.tgz USUARIO@IP_DEL_SERVIDOR:~/
```
(o arrástralo con WinSCP a tu carpeta de usuario).

## 3. Instalar y arrancar en el servidor
```bash
mkdir -p ~/soporte-ti-bot
tar -xzf ~/soporte-ti-bot-servidor.tgz -C ~/soporte-ti-bot
cd ~/soporte-ti-bot
mkdir -p data && sudo chown -R 1000:1000 data     # el contenedor escribe como usuario 1000
docker compose up -d --build                     # la primera vez tarda unos minutos
docker compose logs -f bot
```

## 4. Vincular WhatsApp (escanear el QR)
En los logs aparecerá un QR. Con el **celular del número dedicado**:
WhatsApp → Dispositivos vinculados → Vincular un dispositivo → escanea.
- Si el QR se ve deformado, agranda la ventana de la terminal o reduce el tamaño de letra (Ctrl + -).
- El QR cambia cada ~20 s; si vence, espera el siguiente.
- En el celular, si aparece la sesión antigua de la PC en "Dispositivos vinculados", ciérrala.

Cuando veas `WhatsApp {"estado":"ready"}` y la lista de grupos, sal de los logs con **Ctrl+C**
(el bot sigue corriendo). La primera vez también verás `Drive sincronizado` (reindexa las fichas con su texto completo).

## 5. Registrar técnicos y probar
```bash
docker compose exec bot bot tecnicos agregar 51999999999 "Nombre Técnico" TI
docker compose exec bot bot tecnicos agregar 51988888888 "Nombre Buses" Buses
docker compose exec bot bot tecnicos listar
docker compose exec bot bot grupos listar          # deben seguir autorizados los mismos grupos
```
En el grupo: `!ayuda` y luego `!soporte el tótem no tapea`.

## Comandos útiles
| Qué | Comando (en `~/soporte-ti-bot`) |
|---|---|
| Ver logs en vivo | `docker compose logs -f bot` |
| Reiniciar | `docker compose restart bot` |
| Detener / arrancar | `docker compose stop bot` / `docker compose start bot` |
| Estado | `docker compose ps` |
| Resumen de hoy | `docker compose exec bot bot reporte` |
| Exportar tickets a CSV | `docker compose exec bot bot reporte csv 2026-12-01 2026-12-31` (queda en `data/reportes/`) |
| Personal de CAT | `docker compose exec bot bot usuarios agregar 51999999999 "Nombre" Matellini` |
| Sincronizar Drive ya | `docker compose exec bot bot drive-sincronizar` |
| Autorizar grupo | `docker compose exec bot bot grupos autorizar 1203630xxxxx@g.us` |

## Actualizar el bot más adelante
En la PC: `npm run empaquetar` → copia el `.tgz` → en el servidor:
```bash
cd ~/soporte-ti-bot
tar -xzf ~/soporte-ti-bot-servidor.tgz --exclude='data/*' -C .   # no pisa la base ni la sesión del servidor
docker compose up -d --build
```

## Copia de seguridad
Todo lo importante está en `~/soporte-ti-bot/data` (base de datos, sesión de WhatsApp y token de Google):
```bash
tar -czf ~/respaldo-soporte-bot-$(date +%F).tgz -C ~/soporte-ti-bot data
```

## Problemas frecuentes
- **Vuelve a pedir QR:** la sesión se cerró desde el celular o WhatsApp la expiró. Escanea de nuevo.
- **Google Drive dejó de sincronizar ("invalid_grant"):** el permiso venció (pasa cada 7 días si la app de
  Google sigue en modo *Prueba*; publícala para evitarlo). En la PC ejecuta `npm run drive:conectar`, copia
  `data\google-token.json` al servidor en `~/soporte-ti-bot/data/` y `docker compose restart bot`.
- **El contenedor se reinicia solo:** mira `docker compose logs --tail 100 bot`. Si dice "out of memory", sube `mem_limit` en `docker-compose.yml`.
- **Permiso denegado en /app/data:** `sudo chown -R 1000:1000 data` y reinicia.
- **Volver a la PC:** `docker compose stop bot` en el servidor y `npm run dev` en la PC (pedirá QR).

## Si el servidor es Windows con Docker Desktop
Los mismos comandos funcionan en PowerShell dentro de la carpeta del bot; omite el `chown`
y descomprime con `tar -xzf soporte-ti-bot-servidor.tgz -C C:\soporte-ti-bot`.
