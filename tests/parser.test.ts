import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/commands/parser';

describe('parseCommand', () => {
  it('separa comando y argumentos', () => {
    expect(parseCommand('!soporte ¿Cómo reinicio?')).toEqual({ name: 'soporte', args: '¿Cómo reinicio?' });
  });
  it('sin argumentos y en mayúsculas', () => {
    expect(parseCommand('  !AYUDA ')).toEqual({ name: 'ayuda', args: '' });
  });
  it('conserva saltos de línea en los argumentos', () => {
    expect(parseCommand('!soporte línea 1\nlínea 2')?.args).toBe('línea 1\nlínea 2');
  });
  it('ignora texto sin prefijo o prefijo solo', () => {
    expect(parseCommand('hola')).toBeNull();
    expect(parseCommand('!')).toBeNull();
    expect(parseCommand('! soporte')).toBeNull();
  });
  it('acepta otro prefijo', () => {
    expect(parseCommand('/soporte x', '/')).toEqual({ name: 'soporte', args: 'x' });
  });
});
