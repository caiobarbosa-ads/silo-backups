// Dois Silos de verdade (dois processos, dois discos) no mesmo bucket: quem assume continua, o antigo para sozinho.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fake, objects } from './bucket-falso.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-dois-'));
const silos = [];
after(async () => {
  for (const s of silos) await s.stop();
  fake.close();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function until(what, fn) {
  for (let i = 0; i < 400; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`não aconteceu: ${what}`);
}

async function silo(name) {
  const dataDir = path.join(root, name);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let proc;
  const s = {
    dataDir,
    async start() {
      proc = spawn(process.execPath, ['src/server.js'], {
        cwd: path.resolve(import.meta.dirname, '..'), stdio: 'ignore',
        env: {
          ...process.env, DATA_DIR: dataDir, PORT: String(port), ADMIN_PASSWORD: 'senha-teste', SESSION_SECRET: 'segredo-teste',
          S3_ENDPOINT: `http://127.0.0.1:${fake.address().port}`, S3_BUCKET: 'silo', S3_ACCESS_KEY_ID: 'chave', S3_SECRET_ACCESS_KEY: 'segredo',
        },
      });
      await until(`${name} no ar`, () => fetch(`${base}/health`).then((r) => r.ok, () => false));
    },
    async stop() {
      if (!proc || proc.exitCode !== null || proc.signalCode) return;
      proc.kill();
      await new Promise((r) => proc.once('exit', r));
    },
    async panel(url, form) {
      const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'senha-teste' }) });
      const res = await fetch(base + url, {
        method: form ? 'POST' : 'GET', redirect: 'manual', body: form && new URLSearchParams(form),
        headers: { cookie: login.headers.get('set-cookie').split(';')[0] },
      });
      return { status: res.status, html: await res.text() };
    },
    send: (token) => fetch(`${base}/api/upload?filename=b.bin`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: crypto.randomBytes(100) }),
    status: async () => (await fetch(`${base}/status`)).status,
  };
  silos.push(s);
  await s.start();
  return s;
}

const list = () => JSON.parse(objects.get('_silo/estado.json') || 'null');
const files = () => (list()?.backups.loja || []).map((b) => b.file);
const stored = () => [...objects.keys()].filter((k) => k.startsWith('loja/')).map((k) => k.slice(5)).sort();
async function sendAndWait(s, token) {
  const res = await s.send(token);
  assert.equal(res.status, 201);
  const { file } = await res.json();
  await until('backup na lista do bucket', () => files().includes(file));
  return file;
}
async function assertStopped(s, token) {
  const before = new Map(objects);
  const res = await s.send(token);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '60');
  assert.match((await s.panel('/')).html, /Outro Silo assumiu/);
  assert.equal(await s.status(), 503);
  for (const [url, form] of [
    ['/clientes', { name: 'Novo', keep: '3' }],
    ['/clientes/loja', { name: 'Loja', keep: '1', confirm: '1' }],
    [`/clientes/loja/arquivos/${stored()[0]}/excluir`, {}],
    ['/clientes/loja/excluir', { confirm: 'loja' }],
  ]) assert.equal((await s.panel(url, form)).status, 303);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(objects, before);
}

test('o Silo novo assume e o antigo para sozinho; depois o antigo assume de volta', async () => {
  const a = await silo('antigo');
  await a.panel('/lista/zerar', {});
  await a.panel('/clientes', { name: 'Loja', keep: '2' });
  const token = /id="tok"[^>]*value="(bk_[^"]+)"/.exec((await a.panel('/clientes/loja')).html)[1];
  const f1 = await sendAndWait(a, token);
  await sendAndWait(a, token);
  const ownerA = list().owner;

  // O novo só pergunta: enquanto ninguém escolhe, o antigo continua normal.
  const b = await silo('novo');
  assert.match((await b.panel('/')).html, /1 sistema/);
  assert.equal((await b.send(token)).status, 503);
  await sendAndWait(a, token);
  assert.equal(list().owner, ownerA);

  // O novo assume. O primeiro contato do antigo depois disso já é recusado.
  assert.equal((await b.panel('/lista/recuperar', {})).status, 303);
  assert.notEqual(list().owner, ownerA);
  await assertStopped(a, token);
  await a.stop();
  await a.start();
  await assertStopped(a, token);

  // O novo trabalha normalmente, com a retenção apagando do bucket.
  await sendAndWait(b, token);
  await sendAndWait(b, token);
  await until('retenção do novo', () => stored().length === 2 && files().length === 2);
  assert.equal(stored().includes(f1), false);

  // Volta ao antigo: ele tem metas velhas no disco, que não podem voltar como backups válidos.
  await a.stop();
  await fs.rename(path.join(a.dataDir, 'clientes.json'), path.join(a.dataDir, 'clientes-velho.json'));
  await a.start();
  assert.equal((await a.panel('/lista/recuperar', {})).status, 303);
  const metas = (await fs.readdir(path.join(a.dataDir, 'backups', 'loja'))).map((n) => n.replace('.meta.json', '')).sort();
  assert.deepEqual(metas, stored());
  await assertStopped(b, token);
  await sendAndWait(a, token);
});

test('"Começar do zero" também assume', async () => {
  const [a] = silos;
  const token = /id="tok"[^>]*value="(bk_[^"]+)"/.exec((await a.panel('/clientes/loja')).html)[1];
  const c = await silo('zerado');
  assert.equal((await c.panel('/lista/zerar', {})).status, 303);
  assert.deepEqual(list().clients, []);
  await assertStopped(a, token);
  assert.equal(stored().length, 2);
});
