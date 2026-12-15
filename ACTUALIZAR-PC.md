# Actualizar el bot en la PC del trabajo

## Qué trae esta versión
- **Conexión a Oracle 11g** (modo Thick con Instant Client 19).
- **Verificación de recargas virtuales (tapeo fallido)** en *solo lectura*: el bot revisa la tarjeta en Oracle y le dice al CAT qué corresponde (tapeo fallido, no reflejado, pendiente de lista blanca, aún no tapea, recarga vencida, autoextorno, recarga aplicada, tarjeta bloqueada, datos que no cuadran o derivar a TI). **Nunca cambia el saldo.**
- **Seguimiento SISOL**: pide el ID de la solicitud y al día siguiente a las 9:00 a. m. recuerda revisarla.
- **STAFF_COMO_PERSONAL**: para que el bot también te responda a ti al probar.
- Base de **prueba de Oracle** en `oracle/prueba` (necesita Docker, es opcional).

## Pasos
1. **Detén el bot** (Ctrl+C en su ventana).
2. **Respaldo** (por si acaso): copia la carpeta `soporte-ti-bot` completa a `soporte-ti-bot_respaldo`.
3. **Descomprime** `soporte-ti-bot-actualizacion.zip` **encima** de tu carpeta `Documents\soporte-ti-bot` y acepta *Reemplazar los archivos*.
   No trae `.env` ni `data`, así que tu configuración, la sesión de WhatsApp y la base del bot no se tocan.
4. Doble clic en **`actualizar.bat`** (instala lo nuevo y corre las pruebas; debe terminar en **LISTO**).
5. Abre tu `.env` y agrega al final lo que falte de **`env-nuevas-variables.txt`**:
   - Si ya tienes el bloque de Oracle, no lo dupliques.
   - Agrega `STAFF_COMO_PERSONAL=true` para probar tú mismo.
6. Inicia el bot con **`iniciar.bat`**.

Con `ORACLE_ENABLED=false` el bot funciona igual que antes (fichas de Drive). La verificación en Oracle se activa cuando haya una base a la cual conectarse.

## Base de prueba en la PC (opcional, solo si puedes instalar Docker)
Docker Desktop necesita permisos de administrador y WSL2; en PCs de empresa a veces no está permitido. Si se puede:
1. Instala Docker Desktop (https://www.docker.com/products/docker-desktop/) y reinicia.
2. Abre Docker Desktop y espera a que diga *Engine running*.
3. Doble clic en `oracle\prueba\levantar-oracle.bat` (la primera vez descarga ~1 GB).
4. Doble clic en `oracle\prueba\cargar-datos-prueba.bat`.
5. En el `.env`: `ORACLE_ENABLED=true`, `ORACLE_USER=BOT_SOPORTE`, `ORACLE_PASSWORD=Prueba123`, `ORACLE_CONNECT=localhost:1521/XE`.
6. Doble clic en `oracle\prueba\probar-escenarios.bat` y luego reinicia el bot.

Si no puedes instalar Docker, las pruebas con la base las haces en la laptop; en la PC el bot queda listo para conectarse al Oracle real cuando tengas los datos.

## Para conectarlo al Oracle real (producción)
- Pide un **usuario de solo lectura** (SELECT sobre las tablas de tarjetas, histórico y recargas virtuales).
- Pasa a Claude los **nombres reales de las tablas y columnas** para ajustar `src/bd/catalogo.ts` (hoy apunta a la base de prueba `RECAUDO_PRUEBA`).
- En producción: `STAFF_COMO_PERSONAL=false`.
