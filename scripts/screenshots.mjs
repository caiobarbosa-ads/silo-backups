// Gera as fotos do README (docs/img/<idioma>/) com dados de exemplo, sem tocar em dados reais.
// Uso: node scripts/screenshots.mjs   (precisa do Chrome ou Chromium; caminho em CHROME se não achar)
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-fotos-'));
const PASSWORD = 'senha-de-exemplo-123456';
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: 'exemplo', PUBLIC_URL: 'https://backups.exemplo.com',
});
const { createServer } = await import('../src/server.js');
const store = await import('../src/store.js');
await store.init();

// Dados de exemplo: um cliente em dia, um atrasado, um corrompido, um verificando e um com alerta próprio.
const H = 3600_000;
const MB = 1024 * 1024;
async function seed(name, keep, items, alertHours) {
  const { client } = await store.createClient({ name, keep });
  const list = await store.listClients();
  list.find((c) => c.id === client.id).createdAt = new Date(Date.now() - 40 * 24 * H).toISOString();
  await store.writeJson(store.dirs.clientsFile, list);
  if (alertHours) await store.updateClient(client.id, { name, keep, alertHours });
  for (const [i, [hoursAgo, size, status, fname]] of items.entries()) {
    const file = `d${i}__${fname}`;
    await fs.writeFile(path.join(store.clientDir(client.id), file), 'x');
    await store.writeMeta(client.id, file, {
      originalName: fname, size: Math.round(size * MB), status, sha256: 'a'.repeat(64),
      createdAt: new Date(Date.now() - hoursAgo * H).toISOString(),
    });
  }
  return client.id;
}
const daily = (n, start, base, ext) => Array.from({ length: n }, (_, i) =>
  [start + i * 24, base * (1 - i * 0.01), 'ok', `backup-2026-12-${String(14 - i).padStart(2, '0')}.${ext}`]);
const loja = await seed('Loja virtual', 7, daily(7, 3, 412, 'tar.gz'));
await seed('Blog', 3, daily(3, 31, 38.4, 'sql.gz'));
await seed('Sistema financeiro', 14, [[1, 1.9 * 1024, 'corrompido', 'financeiro-2026-12-14.dump'], ...daily(9, 25, 1.9 * 1024, 'dump')]);
await seed('App de agendamentos', 5, [[0.3, 96, 'verificando', 'agenda-2026-12-14.tar.gz'], ...daily(4, 24.3, 95, 'tar.gz')]);
await seed('Estoque', 10, daily(2, 40, 12, 'sqlite'), 96);

const app = createServer().listen(0, '127.0.0.1');
await new Promise((r) => app.once('listening', r));
const base = `http://127.0.0.1:${app.address().port}`;
const login = await fetch(`${base}/login`, {
  method: 'POST', redirect: 'manual', body: `password=${PASSWORD}`,
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
});
const session = login.headers.get('set-cookie')?.split(';')[0].split('=');
if (!session) throw new Error(`login falhou (${login.status})`);

// Chrome sem janela, controlado pelo protocolo de depuração (WebSocket nativo do Node 22).
const chrome = process.env.CHROME || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => existsSync(p));
if (!chrome) throw new Error('Chrome não encontrado: defina CHROME com o caminho do executável.');
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-chrome-'));
const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let err = '';
  proc.stderr.on('data', (d) => { err += d; const m = err.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
  proc.on('exit', () => reject(new Error(`o Chrome fechou:\n${err}`)));
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
const events = [];
ws.addEventListener('message', ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method) events.push(msg);
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId: tab } = await send('Target.attachToTarget', { targetId, flatten: true });
const cdp = (method, params) => send(method, params, tab);
await cdp('Page.enable');

async function shot(url, file, { width, height, scale = 1 }) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: width < 600 });
  events.length = 0;
  await cdp('Page.navigate', { url });
  while (!events.some((e) => e.method === 'Page.loadEventFired' && e.sessionId === tab)) await new Promise((r) => setTimeout(r, 50));
  await cdp('Runtime.evaluate', { expression: 'document.fonts.ready', awaitPromise: true });
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(data, 'base64'));
  console.log(path.relative(repo, file));
}

try {
  for (const lang of ['pt', 'en', 'es']) {
    await cdp('Network.setCookies', { cookies: [
      { name: session[0], value: session[1], url: base, httpOnly: true },
      { name: 'lang', value: lang, url: base, httpOnly: true },
    ] });
    const dir = path.join(repo, 'docs', 'img', lang);
    await shot(`${base}/`, path.join(dir, 'painel.png'), { width: 1440, height: 1420 });
    await shot(`${base}/clientes/${loja}`, path.join(dir, 'cliente.png'), { width: 1440, height: 1340 });
    await shot(`${base}/`, path.join(dir, 'celular.png'), { width: 390, height: 844, scale: 2 });
  }
} finally {
  ws.close();
  proc.kill();
  app.close();
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
