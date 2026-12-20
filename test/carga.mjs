// Teste de carga e de internet ruim, com o servidor real:
//  - 15 sistemas enviando 4 backups cada, ao mesmo tempo, por uma conexão que cai no meio dos envios;
//  - um arquivo grande (1 GB, ou CARGA_MB) e uma queda do servidor logo depois, com a verificação pendente.
// Confere que todos chegam íntegros, que a retenção fica certa, que nada sobra na pasta temporária e,
// no Linux, quanto de memória o servidor usou no pico.
// Uso: npm run carga
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { enviarBackup } from '../cliente/enviar-backup.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const PORT = 3919;
const FLAKY_PORT = 3920;
const BASE = `http://127.0.0.1:${PORT}`;
const FLAKY = `http://127.0.0.1:${FLAKY_PORT}`;
const PASS = 'senha-de-teste-carga';
const CLIENTS = 15;
const ROUNDS = 4;
const KEEP = 2;
const BIG_MB = Number(process.env.CARGA_MB || 1024);
const MAX_RSS_MB = 300;

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'OK    ' : 'FALHOU'} ${name}${extra ? ` (${extra})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const DATA = await fsp.mkdtemp(path.join(os.tmpdir(), 'silo-carga-'));
const SRC = await fsp.mkdtemp(path.join(os.tmpdir(), 'silo-carga-origem-'));
const ENV = { DATA_DIR: DATA, PORT: String(PORT), ADMIN_PASSWORD: PASS, SESSION_SECRET: 'z'.repeat(64), CHUNK_SIZE_MB: '4' };

let srv;
async function startServer() {
  srv = spawn(process.execPath, ['src/server.js'], { cwd: REPO, env: { ...process.env, ...ENV }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/health`)).ok) return; } catch {} await sleep(100); }
  throw new Error('o servidor não subiu');
}
async function killServer() {
  if (srv.exitCode !== null) return;
  await new Promise((r) => { srv.once('exit', r); srv.kill('SIGKILL'); });
}
// Pico de memória do processo (VmHWM). Só existe no Linux.
const peakMB = () => { try { return Number(/VmHWM:\s+(\d+)/.exec(fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8'))[1]) / 1024; } catch { return null; } };

// Proxy de internet ruim (Wi-Fi ou 4G caindo). Metade das conexões cai no meio do envio; outras 15% perdem
// a resposta: o servidor recebeu e processou o pedido, mas o sistema nunca fica sabendo.
let cuts = 0;
let lostReplies = 0;
let conns = 0;
const flaky = net.createServer((client) => {
  conns++;
  const upstream = net.connect(PORT, '127.0.0.1');
  const k = conns % 20; // padrão fixo, para o teste ser sempre igualmente difícil; o ponto da queda é aleatório
  const cutAt = k < 10 ? Math.floor(Math.random() * 2 * 1024 * 1024) : Infinity;
  const dropReply = k >= 10 && k < 13;
  let seen = 0;
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on('data', (d) => {
    seen += d.length;
    if (seen > cutAt) { cuts++; return close(); }
    upstream.write(d);
  });
  upstream.on('data', (d) => {
    if (dropReply) { lostReplies++; return close(); }
    client.write(d);
  });
  client.on('error', close); upstream.on('error', close);
  client.on('close', close); upstream.on('close', close);
});
await new Promise((r) => flaky.listen(FLAKY_PORT, '127.0.0.1', r));

let cookie = '';
const panel = (p, opts = {}) => fetch(BASE + p, { redirect: 'manual', ...opts, headers: { cookie, ...(opts.headers || {}) } });
async function createClient(name) {
  const r = await panel('/clientes', { method: 'POST', body: new URLSearchParams({ name, keep: String(KEEP) }) });
  const id = r.headers.get('location').split('/').pop();
  return { id, token: /bk_[A-Za-z0-9_-]{32}/.exec(await (await panel(`/clientes/${id}`)).text())[0] };
}
async function metas(id) {
  const dir = path.join(DATA, 'backups', id);
  const out = [];
  for (const f of await fsp.readdir(dir)) {
    if (!f.endsWith('.meta.json')) continue;
    try { out.push(JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8'))); } catch (err) { if (err.code !== 'ENOENT') throw err; } // a retenção apagou no meio
  }
  return out;
}
// Espera a verificação e, com `count`, também a retenção (ela roda logo depois de marcar como válido).
async function settled(id, timeoutMs, count) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) {
    const m = await metas(id);
    if (m.length && m.every((b) => b.status !== 'verificando') && (!count || m.length === count)) return m;
  }
  return metas(id);
}

try {
  await startServer();
  const lr = await fetch(`${BASE}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PASS }) });
  cookie = lr.headers.get('set-cookie').split(';')[0];

  // 1. Muitos sistemas ao mesmo tempo, com a conexão caindo.
  const t0 = Date.now();
  const clients = await Promise.all(Array.from({ length: CLIENTS }, (_, i) => createClient(`Sistema ${i + 1}`)));
  const sent = new Map();
  const failures = [];
  await Promise.all(clients.map(async (c, i) => {
    const hashes = [];
    for (let r = 0; r < ROUNDS; r++) {
      const data = crypto.randomBytes(Math.floor((0.2 + Math.random() * 9) * 1024 * 1024));
      const file = path.join(SRC, `${c.id}-${r}.bin`);
      await fsp.writeFile(file, data);
      try {
        const res = await enviarBackup(file, { url: FLAKY, token: c.token, nome: `dia-${r + 1}.dump`, tentativas: 12 });
        if (res.sha256 !== sha(data)) failures.push(`${c.id} dia ${r + 1}: sha diferente`);
      } catch (err) { failures.push(`${c.id} dia ${r + 1}: ${err.message}`); }
      hashes.push(sha(data));
      await fsp.rm(file);
      await settled(c.id, 30_000); // o próximo "dia" só depois da verificação, como na vida real
    }
    sent.set(c.id, hashes);
  }));
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  check(`${CLIENTS} sistemas × ${ROUNDS} backups com a conexão caindo: todos os envios terminam`, failures.length === 0 && cuts > 5 && lostReplies > 2, `${conns} conexões: ${cuts} caíram no envio e ${lostReplies} perderam a resposta; ${secs} s${failures.length ? `; ${failures.slice(0, 3).join('; ')}` : ''}`);

  const wrong = [];
  for (const c of clients) {
    const m = await settled(c.id, 30_000, KEEP);
    const ok = m.filter((b) => b.status === 'ok').map((b) => b.sha256).sort();
    const expected = sent.get(c.id).slice(-KEEP).sort();
    if (m.length !== KEEP || ok.join() !== expected.join()) wrong.push(`${c.id}: ${m.map((b) => b.status).join(',')}`);
  }
  check(`cada sistema fica com exatamente os ${KEEP} backups mais novos, todos válidos`, wrong.length === 0, wrong.slice(0, 3).join('; '));
  check('/status 200 no fim', (await fetch(`${BASE}/status`)).status === 200);

  // 2. Arquivo grande e queda do servidor com a verificação pendente.
  const big = await createClient('Arquivo grande');
  const bigFile = path.join(SRC, 'grande.bin');
  const block = crypto.randomBytes(16 * 1024 * 1024);
  const h = crypto.createHash('sha256');
  const out = fs.createWriteStream(bigFile);
  for (let i = 0; i < BIG_MB / 16; i++) { block.writeUInt32LE(i, 0); h.update(block); if (!out.write(block)) await new Promise((r) => out.once('drain', r)); }
  await new Promise((r) => out.end(r));
  const bigSha = h.digest('hex');
  const t1 = Date.now();
  const res = await enviarBackup(bigFile, { url: BASE, token: big.token });
  const upSecs = ((Date.now() - t1) / 1000).toFixed(0);
  const peak = peakMB();
  await killServer(); // logo depois do envio: a verificação do arquivo ainda está rodando ou na fila
  const pendingAfterCrash = (await metas(big.id)).map((b) => b.status).join(',');
  await startServer();
  const m = await settled(big.id, 300_000);
  check(`${BIG_MB} MB enviados, servidor derrubado antes de terminar a verificação, backup fica válido`,
    res.sha256 === bigSha && m.length === 1 && m[0].status === 'ok' && m[0].sha256 === bigSha,
    `envio em ${upSecs} s; status logo após a queda: ${pendingAfterCrash}`);
  if (peak !== null) check(`memória do servidor no pico abaixo de ${MAX_RSS_MB} MB`, peak < MAX_RSS_MB, `${peak.toFixed(0)} MB`);
  else console.log('(memória não medida: só no Linux)');

  // Quando a resposta do "abrir envio" se perde, o sistema abre outro: o primeiro fica vazio e a limpeza
  // de uploads abandonados (STALE_UPLOAD_HOURS, testada em silo.test.js) apaga depois. Nada mais pode sobrar.
  const tmp = path.join(DATA, 'tmp');
  const leftovers = [];
  for (const f of await fsp.readdir(tmp)) {
    if (f.endsWith('.json')) continue;
    if (!f.endsWith('.part') || (await fsp.stat(path.join(tmp, f))).size > 0) leftovers.push(f);
  }
  check('na pasta temporária só ficam pedidos de envio vazios (a limpeza apaga em 48 h)', leftovers.length === 0, leftovers.slice(0, 5).join(', '));
  check('o servidor não caiu sozinho em nenhum momento', srv.exitCode === null);
} catch (err) {
  console.error('ERRO NO TESTE:', err);
  check('teste rodou até o fim', false);
} finally {
  flaky.close();
  if (srv) await killServer();
  await fsp.rm(DATA, { recursive: true, force: true }).catch(() => {});
  await fsp.rm(SRC, { recursive: true, force: true }).catch(() => {});
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} de ${results.length} passaram`);
process.exit(bad ? 1 : 0);
