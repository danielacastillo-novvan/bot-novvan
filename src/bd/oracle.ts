import { logger } from '../utils/logger';
import type { BdConexion, BdEjecutor, Fila } from './types';

export interface OracleConfig {
  user: string;
  password: string;
  /** host:puerto/servicio (ej. 10.0.0.15:1521/RECAUDO) o un alias de tnsnames.ora */
  connectString: string;
  /** Carpeta del Oracle Instant Client 19 (Windows/macOS). En Linux/Docker se usa ldconfig. */
  clientDir: string | null;
  poolMax: number;
  callTimeoutMs: number;
}

type OracleLib = typeof import('oracledb');
type Pool = import('oracledb').Pool;

let thickListo = false;

/**
 * Conexión a Oracle 11g con node-oracledb en modo Thick.
 * El modo Thin (por defecto) solo conecta a Oracle 12.1 o superior; para 11.2 hace falta
 * Oracle Instant Client 19 (el 21 y el 23 ya no conectan a 11g).
 */
export class OracleBd implements BdEjecutor {
  private pool: Pool | null = null;
  private iniciando: Promise<Pool> | null = null;
  private lib: OracleLib | null = null;

  constructor(private readonly cfg: OracleConfig) {}

  private async cargar(): Promise<OracleLib> {
    if (this.lib) return this.lib;
    const oracledb = (await import('oracledb')).default as unknown as OracleLib;
    if (!thickListo) {
      // En Linux las librerías se encuentran por ldconfig / LD_LIBRARY_PATH (libDir no aplica).
      // Si falla, obtenerPool traduce el error con explicarError.
      if (process.platform === 'linux' || !this.cfg.clientDir) oracledb.initOracleClient();
      else oracledb.initOracleClient({ libDir: this.cfg.clientDir });
      thickListo = true;
    }
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    oracledb.autoCommit = false;
    this.lib = oracledb;
    return oracledb;
  }

  private async obtenerPool(): Promise<Pool> {
    if (this.pool) return this.pool;
    if (!this.iniciando) {
      this.iniciando = (async () => {
        const oracledb = await this.cargar();
        const pool = await oracledb.createPool({
          user: this.cfg.user,
          password: this.cfg.password,
          connectString: this.cfg.connectString,
          poolMin: 0,
          poolMax: this.cfg.poolMax,
          poolIncrement: 1,
          poolTimeout: 120,          // cierra conexiones sin uso tras 2 min
          queueTimeout: 15_000,
        });
        this.pool = pool;
        logger.info({ destino: this.cfg.connectString, cliente: oracledb.oracleClientVersionString }, 'Oracle conectado (modo Thick)');
        return pool;
      })().catch((e) => {
        this.iniciando = null;
        throw new Error(explicarError(e));
      });
    }
    return this.iniciando;
  }

  async transaccion<T>(fn: (cx: BdConexion) => Promise<T>, opts: { confirmar: boolean }): Promise<T> {
    const pool = await this.obtenerPool();
    const conn = await pool.getConnection();
    conn.callTimeout = this.cfg.callTimeoutMs;
    const outFormat = this.lib!.OUT_FORMAT_OBJECT;
    const cx: BdConexion = {
      async execute(sql, binds = {}) {
        const r = await conn.execute<Fila>(sql, binds as import('oracledb').BindParameters, { outFormat, autoCommit: false });
        return { rows: (r.rows ?? []) as Fila[], rowsAffected: r.rowsAffected ?? 0 };
      },
    };
    try {
      const out = await fn(cx);
      if (opts.confirmar) await conn.commit();
      else await conn.rollback();
      return out;
    } catch (e) {
      await conn.rollback().catch(() => undefined);
      throw e instanceof Error && /^(ORA|DPI|NJS)-/.test(e.message) ? new Error(explicarError(e)) : e;
    } finally {
      await conn.close().catch(() => undefined);
    }
  }

  /** Versión de la base (para el script de prueba). */
  async version(): Promise<string> {
    return this.transaccion(async (cx) => {
      const r = await cx.execute('SELECT banner FROM v$version WHERE ROWNUM = 1');
      return String(r.rows[0]?.BANNER ?? 'desconocida');
    }, { confirmar: false });
  }

  async cerrar() {
    await this.pool?.close(5).catch(() => undefined);
    this.pool = null;
    this.iniciando = null;
  }
}

/** Traduce los errores más comunes a algo accionable. */
export function explicarError(e: unknown): string {
  const m = (e instanceof Error ? e.message : String(e)).split('\n')[0];
  if (/DPI-1047|DPI-1072|cannot locate a 64-bit Oracle Client/i.test(m))
    return `No se encontró Oracle Instant Client 19 (revisa ORACLE_CLIENT_DIR o la instalación). Detalle: ${m}`;
  if (/NJS-138|NJS-116/.test(m)) return `La base es anterior a 12.1 y el driver quedó en modo Thin: falta Oracle Instant Client 19. Detalle: ${m}`;
  if (/ORA-01017/.test(m)) return 'Usuario o contraseña de Oracle incorrectos (ORA-01017).';
  if (/ORA-12154|ORA-12514|ORA-12505/.test(m)) return `No se reconoce el servicio/SID de ORACLE_CONNECT. Detalle: ${m}`;
  if (/ORA-12170|ORA-12541|ORA-12543|NJS-500|NJS-503|timed out|ETIMEDOUT|ECONNREFUSED/i.test(m))
    return `No hay conexión de red con Oracle (IP, puerto 1521 o firewall). Detalle: ${m}`;
  if (/ORA-00942/.test(m)) return `La tabla o vista no existe o el usuario no tiene permiso (ORA-00942). Detalle: ${m}`;
  if (/ORA-01031/.test(m)) return `El usuario de Oracle no tiene permiso para esta operación (ORA-01031). Detalle: ${m}`;
  if (/ORA-00054|ORA-30006/.test(m)) return 'El registro está bloqueado por otra operación en este momento; intenta en unos minutos.';
  if (/DPI-1067|NJS-123|DPI-1080/.test(m)) return `Oracle tardó demasiado en responder (ORACLE_TIMEOUT_SEC). Detalle: ${m}`;
  return m;
}
