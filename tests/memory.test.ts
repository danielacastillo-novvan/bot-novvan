import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/database';
import { ConversationMemory } from '../src/memory/conversationMemory';

const MIN = 60_000;

describe('ConversationMemory', () => {
  let t: number, mem: ConversationMemory;
  beforeEach(() => {
    t = Date.parse('2026-12-01T12:00:00Z');
    mem = new ConversationMemory(openDatabase(':memory:'), { exchanges: 2, windowMs: 30 * MIN, retentionDays: 30, now: () => t });
  });

  it('aísla por persona y por grupo', () => {
    mem.append('g1', 'ana', 'P ana', 'R ana');
    mem.append('g1', 'luis', 'P luis', 'R luis');
    mem.append('g2', 'ana', 'P ana g2', 'R ana g2');
    expect(mem.history('g1', 'ana')).toEqual([{ role: 'user', content: 'P ana' }, { role: 'assistant', content: 'R ana' }]);
    expect(mem.history('g1', 'luis').map((x) => x.content)).toEqual(['P luis', 'R luis']);
    expect(mem.history('g2', 'ana').map((x) => x.content)).toEqual(['P ana g2', 'R ana g2']);
  });
  it('recuerda solo los últimos N intercambios, en orden', () => {
    for (let i = 1; i <= 4; i++) { mem.append('g', 'u', `P${i}`, `R${i}`); t += 1000; }
    expect(mem.history('g', 'u').map((x) => x.content)).toEqual(['P3', 'R3', 'P4', 'R4']);
    expect(mem.lastQuestion('g', 'u')).toBe('P4');
  });
  it('después de la ventana de inactividad empieza de cero', () => {
    mem.append('g', 'u', 'P', 'R');
    t += 31 * MIN;
    expect(mem.history('g', 'u')).toEqual([]);
  });
  it('reset solo borra a esa persona en ese grupo', () => {
    mem.append('g', 'u', 'P', 'R');
    mem.append('g', 'otro', 'P', 'R');
    expect(mem.reset('g', 'u')).toBe(2);
    expect(mem.history('g', 'u')).toEqual([]);
    expect(mem.history('g', 'otro')).toHaveLength(2);
  });
  it('prune borra lo más antiguo que la retención', () => {
    mem.append('g', 'u', 'viejo', 'R');
    t += 31 * 86_400_000;
    mem.append('g', 'u', 'nuevo', 'R');
    expect(mem.prune()).toBe(2);
    expect(mem.history('g', 'u').map((x) => x.content)).toEqual(['nuevo', 'R']);
  });
});
