import { describe, expect, it } from 'vitest';
import { cosine, fromBlob, toBlob } from '../src/knowledge/vector';

describe('vector', () => {
  it('blob ida y vuelta', () => {
    const v = [0.5, -1.25, 3];
    expect(Array.from(fromBlob(toBlob(v)))).toEqual(v);
  });
  it('coseno', () => {
    const a = Float32Array.from([1, 0]);
    expect(cosine(a, Float32Array.from([2, 0]))).toBeCloseTo(1);
    expect(cosine(a, Float32Array.from([0, 3]))).toBeCloseTo(0);
    expect(cosine(a, Float32Array.from([1, 0, 0]))).toBe(0);
  });
});
