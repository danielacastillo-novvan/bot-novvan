/**
 * Tipos de las "acciones sobre la base de datos": trámites que el bot resuelve consultando y
 * modificando Oracle en lugar de buscar en las fichas de Drive (ej. tapeo fallido de una tarjeta).
 *
 * Regla de oro: la IA NUNCA escribe SQL. Solo extrae los datos que da la persona; el SQL está fijo
 * en el catálogo (src/bd/catalogo.ts) y los valores van siempre como variables (:nombre).
 */

/** Fila devuelta por Oracle (los nombres de columna llegan en MAYÚSCULAS). */
export type Fila = Record<string, unknown>;

/** Datos que dio la persona, ya normalizados y validados. */
export type Datos = Record<string, string>;

/** Conexión dentro de una transacción. */
export interface BdConexion {
  /** SELECT / UPDATE / INSERT con variables (:nombre). Nunca concatenes valores en el SQL. */
  execute(sql: string, binds?: Record<string, unknown>): Promise<{ rows: Fila[]; rowsAffected: number }>;
}

/** Quien ejecuta las transacciones (Oracle en producción, un falso en las pruebas). */
export interface BdEjecutor {
  /** Abre una conexión, ejecuta fn y hace COMMIT si `confirmar` es true; si no, o si hay error, ROLLBACK. */
  transaccion<T>(fn: (cx: BdConexion) => Promise<T>, opts: { confirmar: boolean }): Promise<T>;
}

export interface CampoAccion {
  /** Clave interna, en minúsculas y con guion bajo (ej. numero_tarjeta). */
  nombre: string;
  /** Cómo se le pide a la persona (ej. "Número de la tarjeta"). */
  etiqueta: string;
  /** Para la IA: qué es y cómo reconocerlo en el mensaje. */
  descripcion: string;
  /** Si no se encuentra el registro, se vuelve a pedir este dato. */
  clave?: boolean;
  opcional?: boolean;
  /** Limpia lo que escribió la persona (ej. quitar espacios y guiones). */
  normalizar?: (v: string) => string;
  /** Devuelve el mensaje de error para la persona, o null si el valor es válido. */
  validar?: (v: string) => string | null;
}

/** Después de responder, el bot pide el ID de la solicitud en SISOL y recuerda revisarla al día siguiente. */
export interface Seguimiento {
  tipo: 'tapeo_fallido' | 'autoextorno';
  tarjeta: string;
  monto: string;   // "10.00"
  fecha: string;   // fecha del perjuicio, DD/MM/AAAA
}

/** Resultado de una acción de solo lectura (verificación). */
export type Diagnostico =
  /** Responder a la persona con el resultado (el bot pregunta luego "¿se resolvió?", o pide el ID de SISOL si hay seguimiento). */
  | { tipo: 'responder'; mensaje: string; resumen: string; seguimiento?: Seguimiento }
  /** Algún dato no cuadra: se vuelven a pedir esos campos. */
  | { tipo: 'repedir'; campos: string[]; mensaje: string }
  /** Derivar a TI con un resumen. */
  | { tipo: 'derivar'; mensaje: string; resumen: string };

export interface AccionBD {
  /** Identificador corto, en minúsculas (ej. tapeo_fallido). */
  id: string;
  /** Nombre que ven la persona y los técnicos. */
  nombre: string;
  /**
   * false mientras falten la tabla y las columnas reales: el bot la ignora y sigue con Drive.
   * Cámbialo a true solo cuando hayas completado y probado el SQL.
   */
  lista: boolean;
  /** Para la IA: cuándo aplica este trámite. */
  descripcion: string;
  /** Filtro rápido (sin gastar IA): si el mensaje no contiene ninguna, ni se consulta a la IA. Se comparan sin tildes y en minúsculas. */
  palabrasClave: RegExp[];
  campos: CampoAccion[];
  /**
   * SOLO LECTURA: si está definida, la acción no modifica nada. Consulta la base, decide y responde.
   * En ese caso consultar/ejecutar/describirCambio no se usan.
   */
  diagnosticar?(cx: BdConexion, datos: Datos, ahora: Date): Promise<Diagnostico>;
  /** Pide aprobación a TI antes de modificar (por defecto: ACCIONES_APROBACION del .env). */
  requiereAprobacion?: boolean;
  /** Filas que debe afectar el cambio; si son otras, se deshace todo (por defecto 1). */
  filasEsperadas?: number;
  /**
   * Lee el estado actual: debe devolver EXACTAMENTE las filas que se van a modificar.
   * Con `bloquear` agrega FOR UPDATE para que nadie las cambie mientras se corrige.
   */
  consultar?(cx: BdConexion, datos: Datos, opts: { bloquear: boolean }): Promise<Fila[]>;
  /** Revisa si el cambio procede. Devuelve el mensaje para la persona si NO procede (ej. "ya está correcta"). */
  validar?(actual: Fila[], datos: Datos): string | null;
  /** Hace el cambio y devuelve las filas afectadas. */
  ejecutar?(cx: BdConexion, datos: Datos, actual: Fila[]): Promise<number>;
  /** Resumen del cambio para el técnico que aprueba (ej. "Tarjeta 123: SALDO 0 → 1"). */
  describirCambio?(datos: Datos, actual: Fila[]): string;
  /** Mensaje final para la persona (opcional). */
  mensajeExito?(datos: Datos, antes: Fila[], despues: Fila[]): string;
}
