import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFolderId } from '../src/config';
import { loadClientSecrets } from '../src/google-drive/auth';
import { isSupported, stripPdfMarkers } from '../src/google-drive/extractors';

describe('configuración de Drive', () => {
  it('acepta id o URL de carpeta', () => {
    expect(parseFolderId('1AbC_d-9')).toBe('1AbC_d-9');
    expect(parseFolderId('https://drive.google.com/drive/folders/1AbC_d-9?usp=sharing')).toBe('1AbC_d-9');
    expect(parseFolderId('https://drive.google.com/drive/u/2/folders/XYZ')).toBe('XYZ');
    expect(parseFolderId('')).toBeNull();
    expect(parseFolderId(undefined)).toBeNull();
  });
  it('valida el JSON del cliente OAuth', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cred-'));
    const f = path.join(dir, 'c.json');
    fs.writeFileSync(f, JSON.stringify({ installed: { client_id: 'id', client_secret: 's' } }));
    expect(loadClientSecrets(f)).toEqual({ clientId: 'id', clientSecret: 's' });
    fs.writeFileSync(f, JSON.stringify({ web: { client_id: 'id', client_secret: 's' } }));
    expect(() => loadClientSecrets(f)).toThrow(/App de escritorio/);
    expect(() => loadClientSecrets(path.join(dir, 'no.json'))).toThrow(/No encuentro/);
  });
  it('formatos soportados', () => {
    expect(isSupported('application/vnd.google-apps.document')).toBe(true);
    expect(isSupported('application/pdf')).toBe(true);
    expect(isSupported('application/octet-stream', 'notas.md')).toBe(true);
    expect(isSupported('image/png', 'a.png')).toBe(false);
  });
  it('quita marcadores de página de pdf-parse', () => {
    expect(stripPdfMarkers('hola\n\n-- 1 of 2 --\n\nmundo').replace(/\n+/g, ' ').trim()).toBe('hola mundo');
  });
});
