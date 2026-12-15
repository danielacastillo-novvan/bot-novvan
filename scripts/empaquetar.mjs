// Crea ..\soporte-ti-bot-servidor.tgz con lo necesario para el servidor (sin node_modules ni sesión de WhatsApp).
// Uso (con el bot DETENIDO): npm run empaquetar
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const out = path.join(root, '..', 'soporte-ti-bot-servidor.tgz');
const must = ['Dockerfile', 'docker-compose.yml', 'package.json', 'package-lock.json', 'tsconfig.json', 'src', '.env'];
for (const f of must) if (!fs.existsSync(path.join(root, f))) { console.error(`Falta ${f}`); process.exit(1); }

// el Dockerfile usa "npm ci": el package-lock.json debe tener todas las dependencias
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const missing = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((d) => !lock.packages?.[`node_modules/${d}`]);
if (missing.length) { console.error(`❌ Ejecuta primero "npm install" (faltan en package-lock.json: ${missing.join(', ')})`); process.exit(1); }

const include = [...must, '.dockerignore', '.env.example', 'README.md', 'DESPLIEGUE.md', 'INSTALAR.md', 'ORACLE.md', 'oracle'];
const dataFiles = ['bot.db', 'bot.db-wal', 'bot.db-shm', 'google-credentials.json', 'google-token.json']
  .map((f) => `data/${f}`).filter((f) => fs.existsSync(path.join(root, f)));
const files = [...include.filter((f) => fs.existsSync(path.join(root, f))), ...dataFiles];

execFileSync('tar', ['-czf', out, ...files], { cwd: root, stdio: 'inherit' });
const mb = (fs.statSync(out).size / 1048576).toFixed(1);
console.log(`\n✅ Paquete listo: ${out} (${mb} MB)`);
console.log('   Incluye: código, .env, base de datos y credenciales de Google. NO incluye la sesión de WhatsApp.');
console.log('   ⚠️ Contiene claves: cópialo solo al servidor y bórralo después.');
