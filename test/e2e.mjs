// Teste de ponta a ponta das promessas do README, com o servidor real em processo separado.
// Uso: npm run e2e                                  (servidor com o Node desta máquina)
//      E2E_DOCKER=<imagem> npm run e2e              (servidor dentro do contêiner Docker)
//      E2E_URL=https://localhost E2E_CHUNK_MB=16    (tudo passa por um proxy com HTTPS na frente da porta 3917)
//      E2E_S3=http://127.0.0.1:8333                 (backups num bucket do SeaweedFS com test/s3/seaweedfs.json)
import { spawn, execFileSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { enviarBackup } from '../cliente/enviar-backup.mjs';
import { signRequest } from '../src/s3.js';

const REPO = path.resolve(import.meta.dirname, '..');
const IMAGE = process.env.E2E_DOCKER || '';
const DATA = await fsp.mkdtemp(path.join(os.tmpdir(), 'silo-e2e-dados-'));
const SRC = await fsp.mkdtemp(path.join(os.tmpdir(), 'silo-e2e-origem-'));
const PORT = 3917;
const PROXY = process.env.E2E_URL || '';
const S3 = process.env.E2E_S3 || '';
const BASE = PROXY || `http://127.0.0.1:${PORT}`;
const MB = Number(process.env.E2E_CHUNK_MB || 1) * 1024 * 1024; // tamanho do pedaço: os arquivos crescem junto
const PASS = 'senha-de-teste-e2e';
const ENV = { DATA_DIR: DATA, ADMIN_PASSWORD: PASS, SESSION_SECRET: 'x'.repeat(64), CHUNK_SIZE_MB: String(MB / 1048576), ALERT_HOURS: '26',
  ...(PROXY && { TRUST_PROXY: '1', PUBLIC_URL: PROXY }),
  ...(S3 && { S3_ENDPOINT: S3, S3_BUCKET: 'silo', S3_ACCESS_KEY_ID: 'silo', S3_SECRET_ACCESS_KEY: 'segredo-silo' }) };

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'OK    ' : 'FALHOU'} ${name}${extra ? ` (${extra})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

// O servidor roda como processo do Node ou como contêiner; nos dois casos os dados ficam em DATA.
let srv;
let container;
async function startServer() {
  if (IMAGE && container) docker('start', container);
  else if (IMAGE) {
    await fsp.chmod(DATA, 0o777); // o contêiner grava como o usuário node
    const env = Object.entries({ ...ENV, DATA_DIR: '/data' }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    container = docker('run', '-d', '-p', `127.0.0.1:${PORT}:3000`, '-v', `${DATA}:/data`, ...env, IMAGE);
  } else {
    srv = spawn(process.execPath, ['src/server.js'], { cwd: REPO, env: { ...process.env, ...ENV, PORT: String(PORT) }, stdio: 'ignore' });
  }
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/health`)).ok) return; } catch {} await sleep(100); }
  throw new Error('o servidor não subiu');
}
async function stopServer() {
  if (IMAGE) return void docker('kill', container); // SIGKILL, como uma queda de energia
  if (srv.exitCode !== null) return;
  await new Promise((r) => { srv.once('exit', r); srv.kill('SIGKILL'); });
}

let cookie = '';
let setCookie = '';
async function login() {
  const r = await fetch(`${BASE}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PASS }) });
  setCookie = r.headers.get('set-cookie');
  cookie = setCookie.split(';')[0];
}
const panel = (p, opts = {}) => fetch(BASE + p, { redirect: 'manual', ...opts, headers: { cookie, ...(opts.headers || {}) } });
async function createClient(name, keep) {
  const r = await panel('/clientes', { method: 'POST', body: new URLSearchParams({ name, keep: String(keep) }) });
  const id = r.headers.get('location').split('/').pop();
  const html = await (await panel(`/clientes/${id}`)).text();
  return { id, token: /bk_[A-Za-z0-9_-]{32}/.exec(html)[0] };
}
const metas = async (id) => {
  const dir = path.join(DATA, 'backups', id);
  const out = [];
  for (const f of await fsp.readdir(dir)) {
    if (!f.endsWith('.meta.json')) continue;
    // A retenção pode apagar o arquivo entre o readdir e a leitura: sumiu, não conta.
    try { out.push({ file: f.slice(0, -10), ...JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8')) }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return out;
};
async function waitVerified(id, n) {
  for (let i = 0; i < 100; i++) { const m = await metas(id); if (m.length >= n && m.every((b) => b.status !== 'verificando')) return m; await sleep(100); }
  return metas(id);
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// Cria o bucket com a chave de administrador, esperando o servidor S3 ligar.
async function createBucket() {
  let last;
  for (let i = 0; i < 60; i++) {
    const { host, ...headers } = signRequest({ method: 'PUT', host: new URL(S3).host, path: '/silo', payloadHash: sha(''), region: 'us-east-1', accessKeyId: 'admin', secretAccessKey: 'segredo-admin' });
    try {
      const r = await fetch(`${S3}/silo`, { method: 'PUT', headers });
      if (r.ok) return;
      last = `HTTP ${r.status}`;
    } catch (err) { last = err.message; }
    await sleep(1000);
  }
  throw new Error(`não deu para criar o bucket: ${last}`);
}

console.log(IMAGE ? `Servidor: contêiner Docker da imagem ${IMAGE}` : `Servidor: Node ${process.version} em ${process.platform}`);
if (PROXY) console.log(`Acesso pelo proxy em ${PROXY}, pedaços de ${MB / 1048576} MB`);
// Texto em português que vazou para a página em inglês ou espanhol (ã, õ, ç, â, ê e ô não existem nessas línguas).
const ptLeaks = (html) => [...new Set(html.replace(/<nav class="langs"[\s\S]*?<\/nav>/, '').replace(/<[^>]+>/g, ' ')
  .match(/[^\s"'(]*[ãõçâêôÃÕÇÂÊÔ][^\s"'),.:]*/g) || [])];
try {
  if (S3) await createBucket();
  await startServer();
  await login();
  check('login com a senha abre o painel', (await panel('/')).status === 200);
  if (S3) {
    check('bucket sem lista: o painel pergunta antes de começar', (await (await panel('/')).text()).includes('/lista/zerar'));
    await panel('/lista/zerar', { method: 'POST' });
  }

  // 1. Envio em pedaços com o helper, sha256 conferido.
  const a = await createClient('Loja Virtual', 2);
  const file = path.join(SRC, 'grande.bin');
  const data = crypto.randomBytes(12 * MB + 123);
  await fsp.writeFile(file, data);
  const r1 = await enviarBackup(file, { url: BASE, token: a.token, tentativas: 3 });
  let m = await waitVerified(a.id, 1);
  check(`envio de ${12 * MB / 1048576} MB em pedaços de ${MB / 1048576} MB chega válido`, m.length === 1 && m[0].status === 'ok' && m[0].sha256 === sha(data) && r1.sha256 === sha(data));

  // 2. Retomada: derruba o servidor no meio do envio e sobe de novo.
  const data2 = crypto.randomBytes(20 * MB);
  const file2 = path.join(SRC, 'grande2.bin');
  await fsp.writeFile(file2, data2);
  let killedAt = 0;
  const envio = enviarBackup(file2, {
    url: BASE, token: a.token, tentativas: 10,
    aoProgredir: ({ enviado }) => { if (!killedAt && enviado >= 8 * MB) killedAt = enviado; },
  });
  while (!killedAt) await sleep(5);
  await stopServer();
  await sleep(1500);
  await startServer();
  const r2 = await envio;
  m = await waitVerified(a.id, 2);
  const novo = m.find((b) => b.sha256 === sha(data2));
  check('servidor derrubado no meio do envio: helper retoma e o backup chega válido', Boolean(novo && novo.status === 'ok' && r2.sha256 === sha(data2)), `caiu com ${(killedAt / 1048576).toFixed(0)} MB enviados`);
  await login();
  check('login continua valendo depois do reinício', (await panel('/')).status === 200);

  // 3. Download idêntico e com Range.
  const full = Buffer.from(await (await panel(`/clientes/${a.id}/arquivos/${encodeURIComponent(novo.file)}`)).arrayBuffer());
  check('download pelo painel devolve o arquivo idêntico', sha(full) === sha(data2));
  const part = await panel(`/clientes/${a.id}/arquivos/${encodeURIComponent(novo.file)}`, { headers: { range: 'bytes=100-199' } });
  const pb = Buffer.from(await part.arrayBuffer());
  check('download com Range devolve o trecho certo (206)', part.status === 206 && pb.equals(data2.subarray(100, 200)));

  // 4. Corrompido não derruba os bons.
  const up = (token, body, q) => fetch(`${BASE}/api/upload?${q}`, { method: 'PUT', body, headers: { authorization: `Bearer ${token}` } });
  await up(a.token, Buffer.from('lixo'), `filename=ruim.bin&sha256=${'0'.repeat(64)}`);
  m = await waitVerified(a.id, 3);
  check('sha256 errado marca corrompido e os 2 válidos continuam', m.filter((b) => b.status === 'ok').length === 2 && m.some((b) => b.status === 'corrompido'));
  const st = await fetch(`${BASE}/status`);
  check('/status responde 503 com cliente com backup corrompido', st.status === 503 && (await st.json()).problemas === 1);

  // 5. Retenção: keep=2, mais dois válidos → ficam só os 2 mais novos.
  for (const t of ['um', 'dois']) { await up(a.token, Buffer.from(t), `filename=${t}.txt`); await waitVerified(a.id, 1); await sleep(20); }
  await sleep(300);
  m = await metas(a.id);
  const okNames = m.filter((b) => b.status === 'ok').map((b) => b.originalName).sort();
  check('retenção mantém só os 2 válidos mais novos', okNames.join(',') === 'dois.txt,um.txt', okNames.join(','));
  const st2 = await fetch(`${BASE}/status`);
  check('/status volta a 200 quando o último está válido', st2.status === 200);

  // 6. Isolamento entre clientes.
  const b = await createClient('Outro Sistema', 3);
  const startA = await (await fetch(`${BASE}/api/uploads`, { method: 'POST', body: JSON.stringify({ filename: 'x', size: 10 }), headers: { authorization: `Bearer ${a.token}` } })).json();
  const espiar = await fetch(`${BASE}/api/uploads/${startA.id}`, { headers: { authorization: `Bearer ${b.token}` } });
  check('um cliente não enxerga o upload de outro (404)', espiar.status === 404);
  check('token inválido é recusado (401)', (await fetch(`${BASE}/api/ping`, { headers: { authorization: 'Bearer bk_errado' } })).status === 401);

  // 7. Espaço em disco.
  const big = await fetch(`${BASE}/api/uploads`, { method: 'POST', body: JSON.stringify({ filename: 'x', size: 2 ** 52 }), headers: { authorization: `Bearer ${a.token}` } });
  check('upload maior que o disco é recusado logo no início (507)', big.status === 507);

  // 8. Cliente novo sem backup: dentro do prazo não alerta.
  const home = await (await panel('/')).text();
  check('cliente novo sem backup aparece no painel', home.includes('Outro Sistema'));

  // 9. Idiomas: navegador em inglês, seletor do rodapé volta para a mesma página.
  const en = await (await panel('/', { headers: { 'accept-language': 'en-US,en;q=0.9' } })).text();
  const troca = await panel('/idioma/es', { headers: { referer: `${BASE}/clientes/${b.id}` } });
  const es = await (await panel(`/clientes/${b.id}`, { headers: { cookie: `${cookie}; ${troca.headers.get('set-cookie').split(';')[0]}` } })).text();
  check('painel em inglês pelo navegador e em espanhol pelo rodapé', en.includes('lang="en-US"') && en.includes('All clients')
    && troca.status === 303 && troca.headers.get('location') === `/clientes/${b.id}` && es.includes('lang="es-ES"'));

  // 10. Helper servido publicamente.
  const leaks = [];
  for (const lang of ['en', 'es']) {
    for (const p of ['/', `/clientes/${b.id}`, `/clientes/${a.id}`]) leaks.push(...ptLeaks(await (await panel(p, { headers: { cookie: `${cookie}; lang=${lang}` } })).text()).map((w) => `${lang} ${p}: ${w}`));
    leaks.push(...ptLeaks(await (await fetch(`${BASE}/login`, { headers: { cookie: `lang=${lang}` } })).text()).map((w) => `${lang} /login: ${w}`));
  }
  const detects = ptLeaks(await (await panel(`/clientes/${a.id}`, { headers: { cookie: `${cookie}; lang=pt` } })).text()).length > 0; // o detector acha português de verdade
  check('nenhum texto em português nas páginas em inglês e espanhol', detects && leaks.length === 0, detects ? leaks.slice(0, 8).join(' | ') : 'detector não achou nada nem em português');

  check('helper público em /cliente/enviar-backup.mjs', (await fetch(`${BASE}/cliente/enviar-backup.mjs`)).status === 200);

  // Só com bucket: os arquivos saem do disco e, perdido o servidor, tudo volta do bucket.
  if (S3) {
    const onDisk = async () => (await fsp.readdir(path.join(DATA, 'backups', a.id))).filter((f) => !f.endsWith('.meta.json'));
    for (let i = 0; i < 100 && (await metas(a.id)).some((x) => x.status === 'ok' && !x.bucket); i++) await sleep(100);
    const left = await onDisk();
    const dois = (await metas(a.id)).find((x) => x.originalName === 'dois.txt');
    check('backups válidos estão no bucket e saíram do disco', dois.bucket === true && !left.includes(dois.file), left.join(', '));
    await sleep(3000); // a lista é salva em segundo plano
    await stopServer();
    for (const f of await fsp.readdir(DATA)) await fsp.rm(path.join(DATA, f), { recursive: true, force: true });
    await startServer();
    const ping = async () => (await fetch(`${BASE}/api/ping`, { headers: { authorization: `Bearer ${a.token}` } })).status;
    const before = await ping();
    const ask = (await (await panel('/')).text()).includes('/lista/recuperar');
    await panel('/lista/recuperar', { method: 'POST' });
    check('servidor perdido: recusa com 503, recupera a lista e aceita o token antigo', before === 503 && ask && await ping() === 200);
    const back = await panel(`/clientes/${a.id}/arquivos/${encodeURIComponent(dois.file)}`, { headers: { range: 'bytes=1-2' } });
    check('backup de antes da perda baixa do bucket, com Range', back.status === 206 && await back.text() === 'oi');
  }

  // 11. Limite de login: 10 erros e a 11ª tentativa é bloqueada.
  let last;
  for (let i = 0; i < 11; i++) last = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'errada' }) });
  check('11ª senha errada seguida é bloqueada (429)', last.status === 429);
  const spoof = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, body: new URLSearchParams({ password: 'errada' }) });
  check('X-Forwarded-For inventado não escapa do bloqueio', spoof.status === 429);

  // 12. POST de outro site é recusado.
  const csrf = await panel(`/clientes/${b.id}/excluir`, { method: 'POST', headers: { origin: 'https://site-malicioso.example' }, body: new URLSearchParams({ confirm: b.id }) });
  check('formulário vindo de outro site é recusado (403)', csrf.status === 403);
  const own = await panel('/clientes', { method: 'POST', headers: { origin: new URL(BASE).origin }, body: new URLSearchParams({ name: 'Pelo navegador', keep: '3' }) });
  check('formulário do próprio painel, com Origin, é aceito', own.status === 303, `HTTP ${own.status}`);

  // 13. Atrás do proxy com HTTPS: cookie Secure, HSTS e endereço público no prompt.
  if (PROXY) {
    check('cookie de login sai com Secure atrás do proxy', /;\s*Secure/i.test(setCookie));
    check('HSTS ligado atrás do proxy', /max-age=\d+/.test((await panel('/')).headers.get('strict-transport-security') || ''));
    check('prompt do cliente usa o endereço público', (await (await panel(`/clientes/${b.id}`)).text()).includes(`- URL: ${PROXY}`));
  }

  // 14. Só no Docker: o HEALTHCHECK da imagem marca o contêiner como saudável.
  if (IMAGE) {
    let health = '';
    for (let i = 0; i < 90 && health !== 'healthy'; i++) { health = docker('inspect', '-f', '{{.State.Health.Status}}', container); if (health !== 'healthy') await sleep(1000); }
    check('HEALTHCHECK da imagem Docker fica healthy', health === 'healthy', health);
  }
} catch (err) {
  console.error('ERRO NO TESTE:', err);
  check('teste rodou até o fim', false);
} finally {
  if (IMAGE && container) {
    console.log(docker('logs', '--tail', '20', container));
    docker('rm', '-f', container);
  } else if (srv) await stopServer();
  // No Docker os arquivos são do usuário do contêiner: o que não der para apagar fica na pasta temporária.
  await fsp.rm(DATA, { recursive: true, force: true }).catch(() => {});
  await fsp.rm(SRC, { recursive: true, force: true });
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} de ${results.length} passaram`);
process.exit(bad ? 1 : 0);
