/**
 * Pruebas de Oracle sin WhatsApp.
 *   npm run oracle -- probar                                     conexión y versión de la base
 *   npm run oracle -- acciones                                   acciones del catálogo y sus datos
 *   npm run oracle -- consultar tapeo_fallido numero_tarjeta=123 ejecuta solo el SELECT de la acción
 *   npm run oracle -- simular   tapeo_fallido numero_tarjeta=123 SELECT + UPDATE y luego ROLLBACK (no guarda nada)
 *   npm run oracle -- verificar tapeo_fallido numero_tarjeta=123 monto=10 "fecha_recarga=30/11/2026 08:24" ya_tapeo=si
 *                                                                 acciones de solo lectura: muestra lo que respondería el bot
 *   npm run oracle -- sin-finalizar 3567788121                  modo observador: ¿la tarjeta tiene una recarga SIN FINALIZAR?
 */
import { loadConfig } from '../config';
import { CATALOGO, validarCatalogo } from '../bd/catalogo';
import { OracleBd } from '../bd/oracle';
import type { Datos } from '../bd/types';
import { verificarSinFinalizar } from '../bd/sinFinalizar';

async function main() {
  const [cmd, id, ...pares] = process.argv.slice(2);
  const errores = validarCatalogo(CATALOGO);
  if (errores.length) throw new Error(`Catálogo inválido: ${errores.join('; ')}`);

  if (cmd === 'acciones') {
    for (const a of CATALOGO) {
      console.log(`${a.lista ? '✅' : '⏸️ '} ${a.id} — ${a.nombre}${a.lista ? '' : '  (lista: false)'}`);
      for (const c of a.campos) console.log(`     ${c.nombre}${c.opcional ? ' (opcional)' : ''}: ${c.etiqueta}`);
    }
    return;
  }

  const cfg = loadConfig();
  if (!cfg.oracle) throw new Error('ORACLE_ENABLED=false en el .env');
  const bd = new OracleBd(cfg.oracle);
  try {
    if (!cmd || cmd === 'probar') {
      console.log(`Conectando a ${cfg.oracle.connectString} como ${cfg.oracle.user}…`);
      console.log(`✅ Conectado: ${await bd.version()}`);
      return;
    }
    if (cmd === 'sin-finalizar') {
      if (!id || !/^\d{10}$/.test(id)) throw new Error('Uso: npm run oracle -- sin-finalizar <tarjeta de 10 dígitos>');
      const r = await bd.transaccion((cx) => verificarSinFinalizar(cx, id), { confirmar: false });
      console.log(`Tarjeta ${id} → ${r.resultado}\n${r.detalle}${r.recarga ? `\nRecarga a finalizar: ID ${String(r.recarga.id)}` : ''}`);
      return;
    }
    if (cmd !== 'consultar' && cmd !== 'simular' && cmd !== 'verificar') throw new Error(`Comando desconocido: ${cmd}`);
    const accion = CATALOGO.find((a) => a.id === id);
    if (!accion) throw new Error(`No existe la acción "${id}". Usa: npm run oracle -- acciones`);
    const datos: Datos = {};
    for (const p of pares) {
      const i = p.indexOf('=');
      if (i < 1) throw new Error(`Dato inválido "${p}" (formato campo=valor)`);
      const campo = accion.campos.find((c) => c.nombre === p.slice(0, i));
      if (!campo) throw new Error(`La acción ${accion.id} no tiene el campo "${p.slice(0, i)}"`);
      const v = campo.normalizar ? campo.normalizar(p.slice(i + 1)) : p.slice(i + 1);
      const err = campo.validar?.(v);
      if (err) throw new Error(`${campo.nombre}: ${err}`);
      datos[campo.nombre] = v;
    }

    if (cmd === 'verificar') {
      if (!accion.diagnosticar) throw new Error(`La acción ${accion.id} no es de solo lectura (usa consultar o simular).`);
      const faltan = accion.campos.filter((c) => !c.opcional && !datos[c.nombre]).map((c) => c.nombre);
      if (faltan.length) throw new Error(`Faltan datos: ${faltan.join(', ')}`);
      const r = await bd.transaccion((cx) => accion.diagnosticar!(cx, datos, new Date()), { confirmar: false });
      console.log(`Resultado: ${r.tipo.toUpperCase()}${'campos' in r ? ` (volver a pedir: ${r.campos.join(', ')})` : ''}`);
      if ('resumen' in r) console.log(`Resumen: ${r.resumen}`);
      console.log('\n--- Mensaje que enviaría el bot ---\n' + r.mensaje);
      return;
    }
    if (!accion.consultar || !accion.ejecutar || !accion.describirCambio)
      throw new Error(`La acción ${accion.id} es de solo lectura: usa "verificar".`);
    const { consultar, ejecutar, describirCambio } = accion;
    await bd.transaccion(async (cx) => {
      const actual = await consultar(cx, datos, { bloquear: cmd === 'simular' });
      console.log(`SELECT → ${actual.length} fila(s)`);
      console.table(actual);
      if (cmd === 'consultar') return;
      const esperadas = accion.filasEsperadas ?? 1;
      if (actual.length !== esperadas) { console.log(`⚠️ Se esperaba ${esperadas} fila(s): el bot no aplicaría el cambio.`); return; }
      const noProcede = accion.validar?.(actual, datos);
      if (noProcede) { console.log(`⚠️ No procede: ${noProcede}`); return; }
      console.log(`Cambio: ${describirCambio(datos, actual)}`);
      const filas = await ejecutar(cx, datos, actual);
      console.log(`UPDATE → ${filas} fila(s) afectada(s)${filas !== esperadas ? '  ⚠️ el bot lo DESHARÍA' : ''}`);
      console.table(await consultar(cx, datos, { bloquear: false }));
      console.log('↩️  ROLLBACK: no se guardó nada.');
    }, { confirmar: false });
  } finally {
    await bd.cerrar();
  }
}

main().catch((e) => {
  console.error(`❌ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
