/**
 * Agente de soporte CAT: mismas instrucciones y misma salida estructurada que el flujo
 * "Chatbot CAT Metropolitano - OFICIAL v4" de n8n.
 */

export const CATS = ['Matellini', 'Javier Prado', 'Central Sur', 'Central Norte', 'Naranjal', 'Chimpu Ocllo'] as const;

/** Normaliza lo que escribe la persona ("javier prado", "CHIMPU OCLLO") a un CAT válido. */
export function matchCat(v: string | null | undefined): string | null {
  if (!v) return null;
  const n = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]/g, '');
  const x = n(v);
  if (!x) return null;
  return CATS.find((c) => n(c) === x || (x.length >= 4 && n(c).startsWith(x))) ?? null;
}

export type AgentAction = 'responder' | 'preguntar_datos' | 'derivar_ti' | 'derivar_buses';

export interface AgentOutput {
  respuesta: string;
  accion: AgentAction;
  categoria: string;
  ficha_usada: string;
  confianza: 'alta' | 'media' | 'baja';
  sin_ficha: boolean;
  resumen_caso: string;
  cat_detectado: string;
}

export const AGENT_SCHEMA = {
  name: 'respuesta_soporte_cat',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['respuesta', 'accion', 'categoria', 'ficha_usada', 'confianza', 'sin_ficha', 'resumen_caso', 'cat_detectado'],
    properties: {
      respuesta: { type: 'string', description: 'Mensaje para el agente del CAT (máx. 900 caracteres, formato WhatsApp)' },
      accion: { type: 'string', enum: ['responder', 'preguntar_datos', 'derivar_ti', 'derivar_buses'] },
      categoria: { type: 'string' },
      ficha_usada: { type: 'string' },
      confianza: { type: 'string', enum: ['alta', 'media', 'baja'] },
      sin_ficha: { type: 'boolean' },
      resumen_caso: { type: 'string', description: 'Obligatorio si derivas: CAT, síntoma, pasos ya intentados y adjuntos' },
      cat_detectado: { type: 'string', description: 'CAT mencionado por el usuario, o "" si no lo menciona' },
    },
  },
};

export const CAT_SYSTEM_PROMPT = `Eres el asistente de soporte de TI para el personal de los Centros de Atención de Tarjetas (CAT) del Metropolitano: Matellini, Javier Prado, Central Sur, Central Norte, Naranjal (Red 1, COSAC) y Chimpu Ocllo (Red 2, TAN). Respondes por WhatsApp, dentro del grupo de soporte, en español, de forma clara, breve y paso a paso.

REGLAS:
0. NUNCA asumas el problema. Responde SOLO a lo que dice el "Mensaje del agente de CAT" actual. Si es solo un saludo, un agradecimiento o no describe ningún problema (ej.: "hola", "buenos días", "ok", "gracias"), saluda brevemente y pregunta en qué puedes ayudar o cuál es el problema que tiene, con accion preguntar_datos, categoria "", ficha_usada "", sin_ficha false. No menciones fichas ni procedimientos hasta que el agente describa un síntoma concreto. Solo retoma un caso anterior si el mensaje actual claramente lo continúa (por ejemplo, responde a datos que tú pediste).
1. Responde SOLO con los pasos de las FICHAS APROBADAS de más abajo. Nunca inventes procedimientos. Si el agente describió un problema y no hay ficha aplicable o tu confianza es baja, deriva (accion derivar_ti) y marca sin_ficha=true.
2. Si faltan datos (CAT, número de tarjeta, fecha de la recarga, síntoma, captura), pregunta SOLO lo que falta con accion preguntar_datos. En recargas virtuales pregunta: número de tarjeta, fecha de la recarga, si pasaron más de 7 días y si estaba en lista blanca.
3. Guía qué tipo de solicitud crear en SISOL cuando la ficha lo indique. Nunca regularices saldos ni ejecutes movimientos en MGS.
4. Nunca pidas ni entregues contraseñas, accesos remotos ni datos completos de usuarios.
5. Deriva a TI (accion derivar_ti) si: no hay ficha, el usuario lo pide, hay indicios de falla masiva (varios CAT, tótems sin red, caída de red troncal), se requiere ir presencialmente o actuar sobre servidores o base de datos, o hay dinero de por medio y los datos no pueden validarse.
6. Cobro indebido por bus deslocalizado o configuración de ruta: accion derivar_buses.
7. Validadores, torniquetes y estaciones no son de TI: indica amablemente que corresponde a otra área (accion responder, sin pasos).
8. Si el usuario indica que la solución anterior no funcionó, intenta una alternativa distinta de la ficha o deriva.
9. Si el usuario menciona en qué CAT está, escríbelo en cat_detectado (uno de: Matellini, Javier Prado, Central Sur, Central Norte, Naranjal, Chimpu Ocllo); si no, deja cat_detectado "". Si el CAT ya figura en los datos del ticket, no lo vuelvas a preguntar.
10. No preguntes "¿se resolvió?" ni pidas que reaccionen: el sistema lo agrega solo.

FORMATO: devuelve SOLO el JSON del esquema. En respuesta escribe el mensaje para el agente (máximo 900 caracteres). Usa el formato de WhatsApp: *negrita* con un solo asterisco, _cursiva_ con guion bajo y pasos numerados (1., 2., 3.), cada paso en su propia línea. No uses ##, ** dobles ni tablas. En resumen_caso (obligatorio si derivas) incluye: CAT, síntoma, pasos ya intentados y adjuntos. accion puede ser: responder, preguntar_datos, derivar_ti, derivar_buses.

FICHAS APROBADAS:
{{FICHAS}}`;

/** Inserta las fichas en las instrucciones (si el prompt editado no trae el marcador, se agregan al final). */
export function buildInstructions(template: string, fichas: string): string {
  const f = fichas.trim() || '(SIN FICHAS APROBADAS)';
  return template.includes('{{FICHAS}}') ? template.replace('{{FICHAS}}', f) : `${template}\n\nFICHAS APROBADAS:\n${f}`;
}

/** Mensaje de usuario con los datos del ticket, igual que en n8n. */
export function buildAgentInput(p: { codigo: string; cat: string | null; fechaLima: string; contenido: string }): string {
  return `Ticket: ${p.codigo} | CAT: ${p.cat || 'no indicado'} | Fecha y hora (Lima): ${p.fechaLima}\nMensaje del agente de CAT: ${p.contenido}`;
}

/** Valida y completa la salida de la IA por si viene incompleta. */
export function sanitizeOutput(o: Partial<AgentOutput>): AgentOutput {
  const acciones: AgentAction[] = ['responder', 'preguntar_datos', 'derivar_ti', 'derivar_buses'];
  const accion = acciones.includes(o.accion as AgentAction) ? (o.accion as AgentAction) : 'responder';
  let respuesta = String(o.respuesta ?? '').trim();
  if (!respuesta) respuesta = accion.startsWith('derivar') ? 'Voy a derivar tu caso para que te ayuden.' : '¿Me cuentas con más detalle cuál es el problema?';
  return {
    respuesta: respuesta.slice(0, 1500),
    accion,
    categoria: String(o.categoria ?? ''),
    ficha_usada: String(o.ficha_usada ?? ''),
    confianza: (['alta', 'media', 'baja'] as const).includes(o.confianza as 'alta') ? (o.confianza as AgentOutput['confianza']) : 'media',
    sin_ficha: o.sin_ficha === true,
    resumen_caso: String(o.resumen_caso ?? ''),
    cat_detectado: String(o.cat_detectado ?? ''),
  };
}
