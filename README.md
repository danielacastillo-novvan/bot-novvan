# Soporte TI Bot — Chatbot CAT en grupo de WhatsApp

Bot de soporte TI para el grupo de WhatsApp del personal de los CAT del Metropolitano. Replica la lógica del
flujo de n8n "Chatbot CAT Metropolitano - OFICIAL v4" (tickets, agente con fichas, derivación a TI/Buses,
técnicos, seguimiento, resumen diario), pero corre solo, **sin n8n**, con un número dedicado vinculado por
WhatsApp Web (`whatsapp-web.js`), OpenAI y Google Drive como fuente de fichas.

> ⚠️ `whatsapp-web.js` no es una integración oficial de WhatsApp. Usa un **número dedicado**: puede ser bloqueado.

- **Instalar en una PC nueva:** ver [INSTALAR.md](INSTALAR.md)
- **Subir a un servidor con Docker (el de n8n):** ver [DESPLIEGUE.md](DESPLIEGUE.md)
- **Conexión a Oracle 11g (tapeo fallido y otras correcciones en la base de datos):** ver [ORACLE.md](ORACLE.md)

## Cómo se usa
**Personal de los CAT:** escribe su problema en el grupo, **sin comandos**, como en n8n
(*"el tótem de Matellini no tapea"*). El bot junta los mensajes seguidos, los anexa al ticket abierto y responde.
Para confirmar toca la encuesta *Sí, se resolvió / No, sigue igual* (o escribe "sí, ya funciona" / "no, sigue igual").
El bot ignora agradecimientos y saludos sueltos ("ok", "gracias", "buenos días a todos") y los mensajes de técnicos y administradores.

**Comandos con `!` (solo administradores y técnicos).** Si otra persona escribe con `!`, se toma como mensaje normal.
| Comando | Quién | Qué hace |
|---|---|---|
| `!ayuda` | admin / técnico | Lista los comandos |
| `!reporte` | admin | Resumen del día |
| `!tomar T-00012` / `!resuelto T-00012` / `!casos` | técnico (también por privado) | Gestionar casos derivados |
| `!soporte <texto>` | admin / técnico | Abrir una consulta de prueba |
| `!nuevo` | admin / técnico | Olvidar su conversación |
| `!acciones` / `!aprobar A-00001` / `!rechazar A-00001 motivo` | TI / admin (también por privado) | Correcciones en Oracle ([ORACLE.md](ORACLE.md)) |

## Equivalencia con n8n
| n8n (Cloud API, 1 a 1) | Este bot (grupo) |
|---|---|
| Agente con fichas aprobadas | Mismo prompt y misma salida JSON; fichas = documentos de Drive (todas, si caben) |
| Juntar mensajes (8 s) | Igual (`DEBOUNCE_SEC`) |
| Reacción 👀, leído y "escribiendo…" | Igual, con 📝; "escribiendo…" se mantiene hasta que llega la respuesta |
| Ticket con estados, anexar dentro de 2 h | Igual (`T-00001`, mismos estados) |
| Botones "Sí, se resolvió / No, sigue igual" | Encuesta con las mismas opciones (o 👍/👎, respuesta citada, `!si`/`!no`) |
| Reintento y derivación tras 2 intentos | Igual (`MAX_RETRIES_BEFORE_ESCALATION`) |
| Derivar a TI / Buses, horario 5–22 | Igual; fuera de horario se avisa a técnicos al iniciar el turno |
| Botones del técnico Tomar / Resuelto | Encuesta por privado (o `!tomar` / `!resuelto`) |
| (no existía) | Reaviso a técnicos cada 10 min hasta que tomen el caso; aviso al admin si nadie lo toma |
| Correo a Buses (Gmail) | Correo SMTP (`SMTP_*`, `BUSES_EMAIL`) |
| Calificación 👍 Buena / 👎 Mala | Encuesta con las mismas opciones |
| Preguntas sin ficha | Igual (aparecen en el resumen) |
| Seguimiento 2 h / cierre 24 h | Igual |
| Resumen diario 9:30 p. m. | Igual, por privado a `ADMIN_PHONES`; además `!reporte` y CSV |
| Avisos de error | Por privado a `ADMIN_PHONES` |
| Usuarios autorizados | Grupos autorizados; registro opcional por persona (`REQUIRE_REGISTERED_USERS`) |

## Scripts
| Script | Uso |
|---|---|
| `npm run dev` | Ejecutar en desarrollo (se reinicia al cambiar archivos; Enter = reiniciar) |
| `npm run build` / `npm start` | Compilar y ejecutar en producción |
| `npm test` | Pruebas automáticas |
| `npm run grupos -- listar / autorizar <id> / quitar <id>` | Grupos donde responde el bot |
| `npm run tecnicos -- listar / agregar 519… "Nombre" TI|Buses / quitar 519…` | Técnicos que reciben casos |
| `npm run usuarios -- …` | Personal de CAT (opcional) |
| `npm run ia:probar` | Verificar clave y modelo de OpenAI |
| `npm run drive:conectar` / `drive:sincronizar` / `drive:buscar -- "…"` | Google Drive |
| `npm run reporte` | Resumen del día; `-- csv 2026-12-01 2026-12-31` exporta a Excel |
| `npm run oracle -- probar / acciones / consultar <id> campo=valor / simular <id> campo=valor` | Oracle: conexión y prueba del SQL sin guardar |
| `npm run empaquetar` | Paquete para el servidor Docker |

## Estructura
```
src/
  config/        configuración validada desde .env
  database/      SQLite, migraciones y repositorios
  whatsapp/      conexión, sesión, reconexión, mensajes, reacciones y encuestas
  commands/      parser, router (autorización, duplicados, límites) y comandos
  ai/            OpenAI: errores, consumo, tope diario y salida estructurada
  tickets/       agente CAT, tickets, técnicos, seguimiento, reavisos y reportes
  bd/            Oracle 11g: conexión, catálogo de acciones (catalogo.ts), aprobación y auditoría
  google-drive/  OAuth, lectura de la carpeta, extracción de texto y sincronización
  knowledge/     fichas completas o búsqueda semántica (embeddings en SQLite)
  memory/        historial por persona y grupo
  notify/        avisos a administradores y correo SMTP
  scripts/       utilidades de consola
tests/           pruebas (vitest)
```

## Seguridad
- `.env` y `data/` (base de datos, sesión de WhatsApp, credenciales de Google) están en `.gitignore`: no se comparten.
- El QR solo se muestra en la consola local. Google: permiso de solo lectura, limitado a `DRIVE_FOLDER_ID`.
- Los logs ocultan campos con nombres de secretos.
