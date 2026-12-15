export const migrations: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE groups (
        id TEXT PRIMARY KEY,              -- ej. 1203630xxxx@g.us
        name TEXT NOT NULL,
        authorized INTEGER NOT NULL DEFAULT 0,
        participants INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE users (
        id TEXT PRIMARY KEY,              -- id de WhatsApp del remitente
        name TEXT,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL
      );
      CREATE TABLE processed_messages (
        message_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      );
      CREATE TABLE command_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        command TEXT NOT NULL,
        status TEXT NOT NULL,             -- ok | rate_limited | error | ignored
        created_at TEXT NOT NULL
      );
      CREATE TABLE error_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        message TEXT NOT NULL,
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_command_log_created ON command_log(created_at);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE ai_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT,
        user_id TEXT,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,             -- ok | error | budget | cached
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_ai_usage_created ON ai_usage(created_at);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE drive_docs (
        id TEXT PRIMARY KEY,              -- id del archivo en Drive
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        modified_time TEXT,
        web_link TEXT,
        status TEXT NOT NULL,             -- ok | empty | unsupported | error
        error TEXT,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        indexed_at TEXT NOT NULL
      );
      CREATE TABLE drive_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL REFERENCES drive_docs(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB NOT NULL
      );
      CREATE INDEX idx_drive_chunks_doc ON drive_chunks(doc_id);
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,               -- user | assistant
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_turns_conv ON conversation_turns(group_id, user_id, id);
      CREATE INDEX idx_turns_created ON conversation_turns(created_at);
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE drive_docs ADD COLUMN content TEXT;   -- texto completo (para enviar todas las fichas)

      CREATE TABLE tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        codigo TEXT UNIQUE,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_phone TEXT,
        user_name TEXT,
        cat TEXT,
        texto_original TEXT NOT NULL,
        estado TEXT NOT NULL,
        categoria TEXT,
        ficha_usada TEXT,
        respuesta_bot TEXT,
        reintentos INTEGER NOT NULL DEFAULT 0,
        derivado_a TEXT,
        resumen_derivacion TEXT,
        tecnico_asignado TEXT,
        tecnico_notificado INTEGER NOT NULL DEFAULT 0,
        fecha_toma TEXT,
        fecha_respuesta_bot TEXT,
        fecha_cierre TEXT,
        recordatorio_enviado INTEGER NOT NULL DEFAULT 0,
        calificacion TEXT,
        mensaje_id_origen TEXT,
        notas TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_tickets_user ON tickets(group_id, user_id, created_at);
      CREATE INDEX idx_tickets_estado ON tickets(estado);
      CREATE INDEX idx_tickets_created ON tickets(created_at);

      -- mensajes enviados por el bot ligados a un ticket (para reacciones y respuestas citadas)
      CREATE TABLE bot_messages (
        short_id TEXT PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,                -- confirmar | datos | calificar | tecnico
        chat_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE unanswered_questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER,
        cat TEXT,
        pregunta TEXT NOT NULL,
        estado TEXT NOT NULL DEFAULT 'Pendiente',
        created_at TEXT NOT NULL
      );

      CREATE TABLE technicians (
        phone TEXT PRIMARY KEY,            -- 51XXXXXXXXX
        name TEXT NOT NULL,
        area TEXT NOT NULL CHECK (area IN ('TI', 'Buses')),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      -- personal de los CAT (registro opcional) y CAT preferido de cada persona
      CREATE TABLE cat_users (
        key TEXT PRIMARY KEY,              -- teléfono 51XXXXXXXXX (o id de WhatsApp si no se conoce)
        name TEXT,
        cat TEXT,
        registered INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    sql: `ALTER TABLE technicians ADD COLUMN telegram TEXT;   -- sin uso (prueba descartada)`,
  },
  {
    version: 7,
    sql: `
      ALTER TABLE tickets ADD COLUMN reavisos INTEGER NOT NULL DEFAULT 0;   -- recordatorios enviados a técnicos
      ALTER TABLE tickets ADD COLUMN ultimo_aviso TEXT;                     -- último aviso a técnicos
    `,
  },
  {
    version: 8,
    sql: `
      -- acciones sobre la base de datos de Oracle (tapeo fallido, etc.): estado y auditoría
      CREATE TABLE acciones_bd (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        codigo TEXT UNIQUE,                -- A-00001
        ticket_id INTEGER NOT NULL,
        accion TEXT NOT NULL,              -- id del catálogo (ej. tapeo_fallido)
        estado TEXT NOT NULL,              -- recolectando | esperando_aprobacion | ejecutada | simulada | rechazada | cancelada | no_procede | error
        datos TEXT NOT NULL DEFAULT '{}',  -- datos que dio la persona (JSON)
        antes TEXT,                        -- filas antes del cambio (JSON)
        despues TEXT,                      -- filas después del cambio (JSON)
        cambio TEXT,                       -- resumen del cambio mostrado al técnico
        filas INTEGER,
        modo TEXT,                         -- simulacion | real
        solicitante TEXT,                  -- teléfono o id de WhatsApp
        aprobado_por TEXT,
        motivo TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_acciones_ticket ON acciones_bd(ticket_id, id);
      CREATE INDEX idx_acciones_estado ON acciones_bd(estado);
    `,
  },
  {
    version: 9,
    sql: `
      -- seguimiento de la solicitud en SISOL (tapeo fallido / autoextorno)
      ALTER TABLE acciones_bd ADD COLUMN seguimiento TEXT;                       -- JSON: tipo, tarjeta, monto, fecha
      ALTER TABLE acciones_bd ADD COLUMN sisol_id TEXT;                          -- ID de la solicitud en SISOL
      ALTER TABLE acciones_bd ADD COLUMN recordatorio_en TEXT;                   -- cuándo recordar revisar la solicitud
      ALTER TABLE acciones_bd ADD COLUMN recordatorio_enviado INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    sql: `
      -- modo observador: casos detectados en grupos donde el bot NO responde (para validar aciertos)
      CREATE TABLE observaciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        grupo TEXT,
        user_id TEXT NOT NULL,
        nombre TEXT,
        texto TEXT NOT NULL,
        categoria_ia TEXT,             -- sin_finalizar | otro_recarga | no_relacionado
        motivo_ia TEXT,
        tarjeta TEXT,
        resultado_bd TEXT,             -- SIN_FINALIZAR | ABIERTA_SIN_TAPEO | SIN_RECARGA_ABIERTA | TARJETA_NO_EXISTE | SIN_TARJETA | SIN_ORACLE | ERROR
        detalle TEXT,
        reporte_short_id TEXT,         -- mensaje privado del reporte (para responder "bien" / "mal")
        veredicto TEXT,                -- acierto | error (lo marca quien revisa)
        nota TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_obs_fecha ON observaciones(created_at);
      CREATE INDEX idx_obs_reporte ON observaciones(reporte_short_id);
    `,
  },
  {
    version: 11,
    sql: `
      -- modo observador: datos extraídos (texto + imágenes) e ids de los mensajes del caso (para unir las respuestas de TI)
      ALTER TABLE observaciones ADD COLUMN datos TEXT;
      ALTER TABLE observaciones ADD COLUMN msg_ids TEXT;
      -- respuestas del área de TI a los casos; las marcadas "aprender" son la base de casos resueltos
      CREATE TABLE respuestas_ti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observacion_id INTEGER REFERENCES observaciones(id),
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        nombre TEXT,
        texto TEXT NOT NULL,            -- lo que escribió TI (+ lo leído de sus imágenes)
        solucion TEXT,                  -- solución resumida (IA o corregida por quien revisa)
        enlace TEXT,                    -- cita | probable
        estado TEXT NOT NULL DEFAULT 'pendiente',   -- pendiente | aprendido | descartado
        aviso_short_id TEXT,            -- mensaje privado del aviso (para responder "aprender" / "no")
        embedding BLOB,                 -- del problema, para buscar casos parecidos
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_rti_aviso ON respuestas_ti(aviso_short_id);
      CREATE INDEX idx_rti_estado ON respuestas_ti(estado);
    `,
  },
];
