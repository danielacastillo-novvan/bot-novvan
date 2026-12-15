# Conexión a Oracle 11g: acciones sobre la base de datos

Algunos problemas, como un **tapeo fallido**, no se resuelven con una ficha de Drive. Para esos casos hay que **corregir un valor en la base de datos**.
Para esos casos el bot no busca en Drive. Su flujo es este:

```
Personal del CAT escribe en el grupo ("tapeo fallido, tarjeta 1234…")
        │
        ▼
¿El mensaje tiene alguna palabra clave de una acción activa?  ── no ──▶ flujo normal (fichas de Drive)
        │ sí
        ▼
IA: ¿es ese trámite? ¿qué datos dio?   (la IA NO escribe SQL, solo extrae datos)  ── no ──▶ fichas de Drive
        │ sí
        ▼
¿Faltan datos o tienen un formato inválido? ── sí ──▶ el bot los pide (la persona responde citando)
        │ no
        ▼
SELECT del registro (solo lectura)
   ├─ no existe ............ vuelve a pedir el número
   ├─ hay más de 1 fila .... deriva a TI
   └─ "no procede" ......... avisa a la persona (ej. "ya está correcta")
        │
        ▼
Aprobación de TI (encuesta por privado: Aprobar / Rechazar, o !aprobar A-00001)
        │ aprobado
        ▼
Transacción:  SELECT … FOR UPDATE  →  ¿cambió algo desde la revisión?  →  UPDATE  →  ¿afectó exactamente 1 fila?
        │  sí: COMMIT (modo real) o ROLLBACK (modo simulación)     no: ROLLBACK y deriva a TI
        ▼
"Listo ✅ Corregí la tarjeta…" en el grupo · ticket cerrado · todo queda registrado en la tabla acciones_bd
```

## Protecciones incluidas
| Protección | Qué evita |
|---|---|
| El SQL está fijo en `src/bd/catalogo.ts` y usa variables (`:numero`) | Que la IA o la persona inyecten SQL |
| Validación del formato de cada dato antes de tocar la base | Consultas con datos basura |
| `ACCIONES_MODO=simulacion` (por defecto) | Que algo se guarde mientras pruebas: ejecuta el cambio y lo deshace |
| Aprobación de TI (`ACCIONES_APROBACION=true`) | Que cualquiera modifique sin revisión |
| Se vuelve a leer con `FOR UPDATE` y se compara con lo que vio el técnico | Aplicar el cambio sobre datos que cambiaron mientras tanto |
| `filasEsperadas` (1): si el UPDATE afecta otra cantidad, se deshace | Modificar varias tarjetas por error |
| Tope diario por persona (`ACCIONES_MAX_DIA_POR_PERSONA`) | Abusos o bucles |
| Tabla `acciones_bd` con datos, antes, después, quién aprobó y cuál fue el error | Falta de trazabilidad (auditoría) |
| `lista: false` en la plantilla | Que una acción a medio configurar se active |

> **Antes de pasar a modo real:** pide al responsable de la base de datos un **usuario exclusivo para el bot** que solo tenga permisos sobre esa tabla y esas columnas. Por ejemplo:
> `GRANT SELECT, UPDATE (VALOR_A_CORREGIR) ON ESQUEMA.TABLA_TARJETAS TO BOT_SOPORTE;`
> Y confirma con tu jefe que el cambio se puede automatizar.

---

## 1. Instalar Oracle Instant Client 19 (obligatorio para Oracle 11g)
El driver `oracledb` funciona en modo "Thin" sin instalar nada más, pero ese modo **solo conecta a Oracle 12.1 o superior**.
Para Oracle 11.2 hace falta el modo "Thick" con **Instant Client 19**. **No uses la 21 ni la 23**, porque no conectan a 11g.

Primero confirma la versión. En SQL Developer ejecuta `select * from v$version;`. Debe salir **11.2**.

### En tu PC con Windows
1. Descarga **Instant Client for Microsoft Windows (x64)** → versión **19.x** → paquete **Basic Light** (.zip).
   https://www.oracle.com/database/technologies/instant-client/winx64-64-downloads.html
2. Descomprímelo en `C:\oracle\`. Te queda una carpeta como `C:\oracle\instantclient_19_28`.
3. Instala el **Visual C++ Redistributable 2017 (x64)** o una versión más nueva. Instant Client 19 lo necesita.
4. En la carpeta del bot ejecuta `npm install`. Eso agrega el paquete `oracledb`.

### En el servidor (Docker)
1. Descarga **Instant Client for Linux x86-64** → versión **19.x** → **Basic Light** (.zip).
   https://www.oracle.com/database/technologies/instant-client/linux-x86-64-downloads.html
2. Copia el .zip en la carpeta `oracle/` del bot. Ejemplo: `oracle/instantclient-basiclite-linux.x64-19.28.0.0.0dbru.zip`.
3. El `Dockerfile` lo instala solo cuando haces `docker compose up -d --build`. Si no hay .zip, el bot funciona igual, solo que sin Oracle.
4. Comprueba que el servidor llega a Oracle: `nc -zv IP_DE_ORACLE 1521`.

## 2. Configurar el `.env`
Agrega este bloque al final de tu `.env`:
```ini
# ===== Oracle 11g (acciones sobre la base de datos) =====
ORACLE_ENABLED=true
ORACLE_USER=BOT_SOPORTE
ORACLE_PASSWORD=
# host:puerto/servicio (ej. 10.10.1.20:1521/RECAUDO)
ORACLE_CONNECT=
# Solo en Windows: carpeta del Instant Client 19. En Docker se deja vacío.
ORACLE_CLIENT_DIR=C:\oracle\instantclient_19_28
ORACLE_POOL_MAX=2
ORACLE_TIMEOUT_SEC=20
# simulacion = prueba todo y deshace (no guarda) · real = guarda en Oracle
ACCIONES_MODO=simulacion
# true = TI aprueba cada cambio antes de aplicarlo
ACCIONES_APROBACION=true
ACCIONES_MAX_DIA_POR_PERSONA=5
```
- Si te dan un **SID** en lugar de un nombre de servicio, usa:
  `ORACLE_CONNECT=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=10.10.1.20)(PORT=1521))(CONNECT_DATA=(SID=ORCL)))`
- Si tienes un `tnsnames.ora`, también puedes poner el alias.

Prueba la conexión:
```
npm run oracle -- probar
```
Debe responder `✅ Conectado: Oracle Database 11g …`. Si falla, revisa la tabla de problemas al final.

## 3. Completar la acción "tapeo fallido"
Abre `src/bd/catalogo.ts` y completa cada `TODO`:

| Qué | Dónde | Ejemplo |
|---|---|---|
| Tabla real | `TAPEO.tabla` | `RECAUDO.TARJETAS` |
| Clave primaria | `TAPEO.colId` | `ID_TARJETA` |
| Columna con el número de tarjeta | `TAPEO.colNumero` | `NRO_TARJETA` |
| Columna que se modifica | `TAPEO.colValor` | `CONTADOR_TRX` |
| Columnas que el técnico ve para aprobar | `SELECT` de `consultar` | `ESTADO, SALDO, FECHA_ULT_USO` |
| Cuándo **no** se corrige | `validar` | tarjeta bloqueada, ya corregida |
| El cambio exacto | `UPDATE` de `ejecutar` | `SET col = col + 1`, `SET col = :nuevo` |
| Datos que se piden a la persona | `campos` | número de tarjeta, fecha, estación |
| Largo válido del número | `validar` de `numero_tarjeta` | `/^\d{10}$/` |

Reglas:
- Los valores van **siempre** como variables (`:numero`, `:id`). Nunca los pegues dentro del texto del SQL.
- El `UPDATE` filtra por la **clave primaria** que se leyó en `consultar`.
- Oracle devuelve los nombres de columna en **MAYÚSCULAS**. Se escribe `actual[0].SALDO`, no `actual[0].saldo`.
- **No hagas COMMIT** dentro de la acción. El bot confirma o deshace todo al final.
- Si un dato nuevo se usa en el SQL (por ejemplo `fecha_tapeo`), quítale `opcional: true`.

Prueba el SQL sin WhatsApp. Usa una tarjeta de prueba:
```
npm run oracle -- acciones
npm run oracle -- consultar tapeo_fallido numero_tarjeta=1234567890
npm run oracle -- simular   tapeo_fallido numero_tarjeta=1234567890
```
`simular` ejecuta el SELECT y el UPDATE, te muestra cómo quedaría el registro y hace ROLLBACK. **No guarda nada.**

## 4. Activar en el bot
1. En `catalogo.ts` cambia `lista: false` → `lista: true`.
2. Deja `ACCIONES_MODO=simulacion` y reinicia el bot. En el log debe salir `Acciones sobre Oracle activas`.
3. Desde el grupo, con un número de prueba, escribe: *"tapeo fallido con la tarjeta 1234567890"*.
4. Te llega por privado la solicitud con la encuesta **Aprobar / Rechazar**. Apruébala.
5. En el grupo debe salir *"🧪 Simulación … Corregí la tarjeta…"*. Revisa con `!acciones`.
6. Cuando todo esté bien, cambia a `ACCIONES_MODO=real` y reinicia.

## Comandos de TI (en el grupo o por privado)
| Comando | Qué hace |
|---|---|
| `!acciones` | Solicitudes pendientes de aprobación y las últimas 10 |
| `!aprobar A-00012` | Aprueba y aplica la corrección. También puedes votar *Aprobar* en la encuesta o responder "aprobar" citando el aviso. |
| `!rechazar A-00012 motivo` | No aplica el cambio. El caso queda a tu cargo y se avisa a la persona con el motivo. |

Pueden aprobar los **técnicos de área TI** (`npm run tecnicos`) y los números de `ADMIN_PHONES`.

## Agregar otra acción
1. En `src/bd/catalogo.ts` copia el bloque `tapeoFallido` completo con otro nombre, por ejemplo `recargaNoAplicada`.
2. Cambia `id`, `nombre`, `descripcion`, `palabrasClave`, `campos` y el SQL.
3. Agrégala a `CATALOGO = [tapeoFallido, recargaNoAplicada]`.
4. Prueba con `npm run oracle -- simular <id> campo=valor` y después pon `lista: true`.

## Problemas comunes
| Mensaje | Causa | Solución |
|---|---|---|
| `DPI-1047` / "No se encontró Oracle Instant Client 19" | Instant Client no instalado o en otra carpeta | Revisa `ORACLE_CLIENT_DIR` (Windows) o que el .zip esté en `oracle/` (Docker) |
| `NJS-138` / "anterior a 12.1… modo Thin" | Instant Client no cargó | Igual que la fila anterior |
| `ORA-01017` | Usuario o contraseña incorrectos | Revisa `ORACLE_USER` y `ORACLE_PASSWORD` |
| `ORA-12514` / `ORA-12505` | Servicio o SID incorrecto | Revisa `ORACLE_CONNECT` (servicio o SID) |
| `ORA-12170` / `ORA-12541` / "sin conexión de red" | Firewall, IP o puerto | `nc -zv IP 1521` desde el servidor; pide abrir el puerto |
| `ORA-00942` | La tabla no existe o el usuario no tiene permiso | Usa `ESQUEMA.TABLA` y pide el GRANT |
| `ORA-01031` | Falta permiso de UPDATE | Pide `GRANT UPDATE (columna) ON …` |
| "El registro está bloqueado" (`ORA-00054` / `ORA-30006`) | Otro proceso tiene la fila tomada | Reintenta en unos minutos |
| En el log: "ninguna acción tiene lista: true" | La plantilla sigue desactivada | Completa los `TODO` y pon `lista: true` |
