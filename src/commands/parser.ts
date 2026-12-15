export interface ParsedCommand { name: string; args: string }

/**
 * "!soporte ¿Cómo reinicio?" → { name: 'soporte', args: '¿Cómo reinicio?' }
 * Devuelve null si el texto no empieza con el prefijo.
 */
export function parseCommand(body: string, prefix = '!'): ParsedCommand | null {
  const text = body.trim();
  if (!text.startsWith(prefix)) return null;
  const rest = text.slice(prefix.length);
  const match = rest.match(/^([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u);
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[2] ?? '').trim() };
}
