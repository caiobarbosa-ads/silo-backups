import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-test-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = 'senha-teste';
process.env.SESSION_SECRET = 'segredo-teste';
process.env.CHUNK_SIZE_MB = '1';
process.env.STATUS_TOKEN = 'leitura-teste-123';

const { createServer } = await import('../src/server.js');
const store = await import('../src/store.js');
const { verifyIdle } = await import('../src/verify.js');
const { enviarBackup } = await import('../cliente/enviar-backup.mjs');

let server;
let base;

before(async () => {
  await store.init();
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function waitVerify() {
  for (let i = 0; i < 200 && !verifyIdle(); i++) await new Promise((r) => setTimeout(r, 25));
}

async function tmpFile(bytes) {
  const p = path.join(dataDir, `origem-${crypto.randomBytes(4).toString('hex')}.bin`);
  const buf = crypto.randomBytes(bytes);
  await fs.writeFile(p, buf);
  return { p, sha: crypto.createHash('sha256').update(buf).digest('hex') };
}

test('token inválido é recusado', async () => {
  const res = await fetch(`${base}/api/ping`, { headers: { Authorization: 'Bearer errado' } });
  assert.equal(res.status, 401);
});

test('upload em pedaços com o helper, sha256 conferido', async () => {
  const { token } = await store.createClient({ name: 'Cliente Pedaços', keep: 3 });
  const { p, sha } = await tmpFile(2.5 * 1024 * 1024); // 3 pedaços de 1 MB
  const r = await enviarBackup(p, { url: base, token, nome: 'banco.dump' });
  assert.equal(r.sha256, sha);
  await waitVerify();
  const list = await store.listBackups('cliente-pedacos');
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'ok');
  assert.equal(list[0].sha256, sha);
  assert.equal(list[0].originalName, 'banco.dump');
});

test('offset errado devolve 409 com o offset do servidor', async () => {
  const { token } = await store.createClient({ name: 'Cliente Offset', keep: 3 });
  const h = { Authorization: `Bearer ${token}` };
  const up = await (await fetch(`${base}/api/uploads`, {
    method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'x.bin', size: 10 }),
  })).json();
  let res = await fetch(`${base}/api/uploads/${up.id}?offset=0`, { method: 'PUT', headers: h, body: Buffer.alloc(4) });
  assert.equal((await res.json()).offset, 4);
  res = await fetch(`${base}/api/uploads/${up.id}?offset=0`, { method: 'PUT', headers: h, body: Buffer.alloc(4) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).offset, 4);
  // concluir antes de terminar é recusado
  res = await fetch(`${base}/api/uploads/${up.id}/complete`, { method: 'POST', headers: h });
  assert.equal(res.status, 409);
  // outro cliente não enxerga este upload
  const outro = await store.createClient({ name: 'Intruso', keep: 1 });
  res = await fetch(`${base}/api/uploads/${up.id}`, { headers: { Authorization: `Bearer ${outro.token}` } });
  assert.equal(res.status, 404);
});

test('sha256 divergente marca como corrompido e não gira a retenção', async () => {
  const { token } = await store.createClient({ name: 'Cliente Hash', keep: 1 });
  const { p } = await tmpFile(1000);
  const res = await fetch(`${base}/api/upload?filename=a.bin&sha256=${'0'.repeat(64)}`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: await fs.readFile(p),
  });
  assert.equal(res.status, 201);
  await waitVerify();
  const [b] = await store.listBackups('cliente-hash');
  assert.equal(b.status, 'corrompido');
});

test('corrompidos não se acumulam: ficam só os N mais recentes', async () => {
  const { token } = await store.createClient({ name: 'Cliente Ruim', keep: 2 });
  for (let i = 1; i <= 4; i++) {
    const res = await fetch(`${base}/api/upload?filename=r${i}.bin&sha256=${'0'.repeat(64)}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: crypto.randomBytes(100),
    });
    assert.equal(res.status, 201);
    await waitVerify();
    await new Promise((r) => setTimeout(r, 5));
  }
  const list = await store.listBackups('cliente-ruim');
  assert.deepEqual(list.map((b) => [b.originalName, b.status]), [['r4.bin', 'corrompido'], ['r3.bin', 'corrompido']]);
});

test('envio corrompido nunca apaga a última cópia válida', async () => {
  const { token } = await store.createClient({ name: 'Cliente Guarda', keep: 3 });
  const put = async (name, body, sha) => {
    const res = await fetch(`${base}/api/upload?filename=${name}&sha256=${sha}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body,
    });
    assert.equal(res.status, 201);
    await waitVerify();
    await new Promise((r) => setTimeout(r, 5));
  };
  const ok = async (name) => { const b = crypto.randomBytes(100); await put(name, b, crypto.createHash('sha256').update(b).digest('hex')); };
  for (const n of ['v1', 'v2', 'v3']) await ok(`${n}.bin`);
  await put('ruim.bin', crypto.randomBytes(100), '0'.repeat(64));
  let list = await store.listBackups('cliente-guarda');
  assert.deepEqual(list.map((b) => [b.originalName, b.status]),
    [['ruim.bin', 'corrompido'], ['v3.bin', 'ok'], ['v2.bin', 'ok'], ['v1.bin', 'ok']]);
  // Com keep=1 e uma só cópia válida, outro corrompido também não a apaga.
  await store.updateClient('cliente-guarda', { name: 'Cliente Guarda', keep: 1 });
  await put('ruim2.bin', crypto.randomBytes(100), '0'.repeat(64));
  list = await store.listBackups('cliente-guarda');
  assert.deepEqual(list.filter((b) => b.status === 'ok').map((b) => b.originalName), ['v3.bin']);
  // Um novo válido gira: o mais antigo sai, só depois de validado.
  await store.updateClient('cliente-guarda', { name: 'Cliente Guarda', keep: 3 });
  await ok('v4.bin');
  list = await store.listBackups('cliente-guarda');
  assert.deepEqual(list.filter((b) => b.status === 'ok').map((b) => b.originalName), ['v4.bin', 'v3.bin']);
});

test('painel manda cabeçalhos de segurança', async () => {
  const res = await fetch(`${base}/login`);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self'/);
  // o único <script> da página bate com o hash liberado na CSP
  const html = await res.text();
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  const hash = crypto.createHash('sha256').update(scripts[0]).digest('base64');
  assert.ok(csp.includes(`'sha256-${hash}'`), 'hash do script na CSP');
  assert.doesNotMatch(html, /\son[a-z]+="/, 'sem handler inline');
  // HSTS só atrás de HTTPS
  assert.equal(res.headers.get('strict-transport-security'), null);
  const https = await fetch(`${base}/health`, { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(https.headers.get('strict-transport-security'), /max-age=31536000/);
});

test('retenção: mantém os últimos N e apaga o mais antigo', async () => {
  const { token } = await store.createClient({ name: 'Cliente Retenção', keep: 2 });
  const enviados = [];
  for (let i = 1; i <= 4; i++) {
    const { p } = await tmpFile(500);
    const res = await fetch(`${base}/api/upload?filename=b${i}.bin`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: await fs.readFile(p),
    });
    enviados.push((await res.json()).file);
    await waitVerify();
    await new Promise((r) => setTimeout(r, 5)); // garante createdAt diferente
  }
  let list = await store.listBackups('cliente-retencao');
  assert.deepEqual(list.map((b) => b.originalName), ['b4.bin', 'b3.bin']);

  // diminuir a retenção apaga o excedente na hora
  await store.updateClient('cliente-retencao', { name: 'Cliente Retenção', keep: 1 });
  list = await store.listBackups('cliente-retencao');
  assert.deepEqual(list.map((b) => b.originalName), ['b4.bin']);
});

test('painel exige login e baixa arquivo com Range', async () => {
  let res = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/login');

  res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=errada',
  });
  assert.equal(res.status, 401);

  res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=senha-teste',
  });
  assert.equal(res.status, 303);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  res = await fetch(`${base}/`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const home = await res.text();
  assert.match(home, /Cliente Retenção/);
  assert.match(home, /class="alert"><a href="\/clientes\/cliente-hash">Cliente Hash<\/a>: último backup corrompido/);

  const [b] = await store.listBackups('cliente-retencao');
  const original = await fs.readFile(store.backupPath('cliente-retencao', b.file));
  res = await fetch(`${base}/clientes/cliente-retencao/arquivos/${b.file}`, { headers: { cookie, range: 'bytes=10-19' } });
  assert.equal(res.status, 206);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), original.subarray(10, 20));

  // caminho malicioso não sai da pasta
  res = await fetch(`${base}/clientes/cliente-retencao/arquivos/..%2F..%2Fclientes.json`, { headers: { cookie } });
  assert.equal(res.status, 404);
});

test('criar cliente leva à página dele com token e prompt prontos', async () => {
  let res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=senha-teste',
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const form = (body) => ({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie }, body });

  const home = await (await fetch(`${base}/`, { headers: { cookie } })).text();
  assert.match(home, /name="keep" type="number"[^>]*value="7"/, 'novo cliente guarda 7 por padrão');

  res = await fetch(`${base}/clientes`, form('name=Cliente+Prompt&keep=3'));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/clientes/cliente-prompt');

  let html = await (await fetch(`${base}/clientes/cliente-prompt`, { headers: { cookie } })).text();
  const token = html.match(/id="tok"[^>]*value="(bk_[\w-]+)"/)?.[1];
  assert.ok(token, 'token aparece na página');
  assert.match(html, /<textarea id="prompt"/);
  assert.ok(html.includes(`${base}/cliente/enviar-backup.mjs`), 'prompt aponta para o helper');
  assert.match(html, /últimos 3 backups válidos/);
  assert.equal((await store.findClientByToken(token))?.id, 'cliente-prompt');

  // novo token: a página passa a mostrar o novo e o antigo deixa de valer
  res = await fetch(`${base}/clientes/cliente-prompt/token`, form(''));
  assert.equal(res.status, 303);
  html = await (await fetch(`${base}/clientes/cliente-prompt`, { headers: { cookie } })).text();
  const novo = html.match(/id="tok"[^>]*value="(bk_[\w-]+)"/)?.[1];
  assert.ok(novo && novo !== token);
  assert.equal(await store.findClientByToken(token), null);

  // cliente antigo, sem token guardado: oferece gerar um
  const list = await store.listClients();
  delete list.find((c) => c.id === 'cliente-prompt').tokenEnc;
  await store.writeJson(store.dirs.clientsFile, list);
  html = await (await fetch(`${base}/clientes/cliente-prompt`, { headers: { cookie } })).text();
  assert.doesNotMatch(html, /id="tok"/);
  assert.match(html, /Gerar token/);
});

test('fontes são públicas e não saem da pasta', async () => {
  let res = await fetch(`${base}/fonts/inter-tight-latin-wght-normal.woff2`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  res = await fetch(`${base}/fonts/nao-existe.woff2`);
  assert.equal(res.status, 404);
  res = await fetch(`${base}/fonts/..%2Fui.js`, { redirect: 'manual' });
  assert.notEqual(res.status, 200);
});

test('helper de envio é público', async () => {
  const res = await fetch(`${base}/cliente/enviar-backup.mjs`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.match(await res.text(), /export async function enviarBackup/);
});

test('sem TRUST_PROXY, X-Forwarded-For inventado não burla o limite de login', async () => {
  const { config } = await import('../src/config.js');
  assert.equal(config.trustProxy, false);
  const tentar = (ip) => fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': ip }, body: 'password=errada',
  });
  for (let i = 0; i < 10; i++) assert.equal((await tentar(`10.0.0.${i}`)).status, 401);
  assert.equal((await tentar('10.0.0.99')).status, 429);
  const auth = await import('../src/auth.js');
  auth.clearFailures('127.0.0.1');
  auth.clearFailures('::ffff:127.0.0.1');
});

test('com TRUST_PROXY, o limite vale por IP vindo do proxy', async () => {
  const { config } = await import('../src/config.js');
  config.trustProxy = true;
  try {
    const tentar = (ip) => fetch(`${base}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': ip }, body: 'password=errada',
    });
    for (let i = 0; i < 10; i++) await tentar('203.0.113.7');
    assert.equal((await tentar('203.0.113.7')).status, 429);
    assert.equal((await tentar('203.0.113.8')).status, 401);
  } finally {
    config.trustProxy = false;
  }
});

test('PUBLIC_URL é usada no prompt', async () => {
  const { config } = await import('../src/config.js');
  config.publicUrl = 'https://backups.exemplo.com';
  try {
    const login = await fetch(`${base}/login`, {
      method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=senha-teste',
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    await store.createClient({ name: 'Cliente Url', keep: 1 });
    const html = await (await fetch(`${base}/clientes/cliente-url`, { headers: { cookie } })).text();
    assert.ok(html.includes('URL: https://backups.exemplo.com'));
    assert.ok(!html.includes(base));
  } finally {
    config.publicUrl = '';
  }
});

test('upload maior que o espaço livre é recusado com 507 logo no início', async () => {
  const { token } = await store.createClient({ name: 'Cliente Grande', keep: 1 });
  const res = await fetch(`${base}/api/uploads`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'enorme.bin', size: Number.MAX_SAFE_INTEGER }),
  });
  assert.equal(res.status, 507);
});

test('alerta: atraso e corrompido viram problema', () => {
  const now = Date.parse('2026-11-15T12:00:00Z');
  const h = (n) => new Date(now - n * 3600_000).toISOString();
  const c = { createdAt: h(100) };
  assert.equal(store.clientProblem(c, [{ status: 'ok', createdAt: h(2) }], 26, now), null);
  assert.match(store.clientProblem(c, [{ status: 'ok', createdAt: h(30) }], 26, now), /mais de 26 h/);
  assert.match(store.clientProblem(c, [{ status: 'corrompido', createdAt: h(1) }, { status: 'ok', createdAt: h(2) }], 26, now), /corrompido/);
  // verificando não conta: vale o último já verificado
  assert.equal(store.clientProblem(c, [{ status: 'verificando', createdAt: h(0) }, { status: 'ok', createdAt: h(5) }], 26, now), null);
  // cliente novo tem prazo desde a criação
  assert.equal(store.clientProblem({ createdAt: h(3) }, [], 26, now), null);
  assert.match(store.clientProblem(c, [], 26, now), /nenhum backup/);
  // limite próprio do cliente vence o padrão
  const pc = { createdAt: h(100), alertHours: 96 };
  assert.equal(store.clientProblem(pc, [{ status: 'ok', createdAt: h(70) }], 26, now), null);
  assert.match(store.clientProblem(pc, [{ status: 'ok', createdAt: h(97) }], 26, now), /mais de 96 h/);
});

test('alerta após N horas: salva pelo painel, vazio volta ao padrão', async () => {
  await store.createClient({ name: 'Cliente Alerta', keep: 2 });
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'password=senha-teste' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const save = (body) => fetch(`${base}/clientes/cliente-alerta`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body });
  assert.equal((await save('name=Cliente+Alerta&keep=2&alertHours=96')).status, 303);
  assert.equal((await store.getClient('cliente-alerta')).alertHours, 96);
  assert.match(await (await fetch(`${base}/clientes/cliente-alerta`, { headers: { cookie } })).text(), /name="alertHours"[^>]*value="96"/);
  assert.equal((await save('name=Cliente+Alerta&keep=2&alertHours=0')).status, 400);
  // mudar só nome/retenção pelo código não apaga o limite
  await store.updateClient('cliente-alerta', { name: 'Cliente Alerta', keep: 3 });
  assert.equal((await store.getClient('cliente-alerta')).alertHours, 96);
  await save('name=Cliente+Alerta&keep=2&alertHours=');
  assert.equal((await store.getClient('cliente-alerta')).alertHours, undefined);
});

test('lista: cliente acima do limite aparece como Atrasado, em dia como Válido', async () => {
  const add = async (id, hoursAgo) => {
    const file = `b${hoursAgo}__backup.zip`;
    await fs.writeFile(path.join(store.clientDir(id), file), 'x');
    await store.writeMeta(id, file, { originalName: 'backup.zip', size: 1, createdAt: new Date(Date.now() - hoursAgo * 3600_000).toISOString(), status: 'ok', sha256: 'a'.repeat(64) });
  };
  await store.createClient({ name: 'Lista Em Dia', keep: 3 }); await add('lista-em-dia', 2);
  await store.createClient({ name: 'Lista Atrasado', keep: 3 }); await add('lista-atrasado', 30);
  await store.createClient({ name: 'Lista PC', keep: 3 }); await add('lista-pc', 30);
  await store.updateClient('lista-pc', { name: 'Lista PC', keep: 3, alertHours: 96 });
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'password=senha-teste' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const html = await (await fetch(`${base}/`, { headers: { cookie } })).text();
  const row = (nome) => html.split('<tr>').find((r) => r.includes(`class="name"`) && r.includes(`>${nome}<`)).split('</tr>')[0];
  assert.match(row('Lista Atrasado'), /st bad[^]*Atrasado[^]*há 30 h/);
  assert.doesNotMatch(row('Lista Atrasado'), /Válido/);
  assert.match(row('Lista Em Dia'), /st ok[^]*Válido/);
  assert.match(row('Lista PC'), /st ok[^]*Válido/); // 30 h, mas o limite dele é 96 h
});

test('diminuir "Manter os últimos" pede confirmação com quantos e quais backups saem', async () => {
  const { formatDate } = await import('../src/ui.js');
  await store.createClient({ name: 'Cliente Reduz', keep: 3 });
  const dates = [3, 2, 1].map((d) => new Date(Date.now() - d * 86400_000).toISOString());
  for (const [i, createdAt] of dates.entries()) {
    const file = `r${i}__backup.zip`;
    await fs.writeFile(path.join(store.clientDir('cliente-reduz'), file), 'x');
    await store.writeMeta('cliente-reduz', file, { originalName: `backup${i}.zip`, size: 1, createdAt, status: 'ok', sha256: 'a'.repeat(64) });
  }
  let res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=senha-teste',
  });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const save = (body) => fetch(`${base}/clientes/cliente-reduz`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie }, body,
  });

  // Sem confirmação: mostra o que sai e não apaga nada.
  res = await save('name=Cliente+Reduz&keep=1&alertHours=');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /vai apagar 2 backups agora/);
  assert.ok(html.includes(formatDate(dates[0])) && html.includes(formatDate(dates[1])), 'datas dos que saem');
  assert.ok(html.includes('backup0.zip') && html.includes('backup1.zip') && !/<li>backup2\.zip/.test(html));
  assert.match(html, /name="confirm" value="1"/);
  assert.match(html, /\(atual: 3\)<\/span><input class="control num" name="keep"[^>]*value="1"/, 'campo mostra o valor pedido');
  assert.equal((await store.listBackups('cliente-reduz')).length, 3);
  assert.equal((await store.getClient('cliente-reduz')).keep, 3);

  // Sem redução (ou aumento) não pergunta.
  assert.equal((await save('name=Cliente+Reduz&keep=5&alertHours=')).status, 303);

  // Confirmado: salva e apaga só os excedentes.
  res = await save('name=Cliente+Reduz&keep=1&alertHours=&confirm=1');
  assert.equal(res.status, 303);
  assert.deepEqual((await store.listBackups('cliente-reduz')).map((b) => b.originalName), ['backup2.zip']);
});

test('/status é público, responde 503 com problema e não expõe nomes', async () => {
  const res = await fetch(`${base}/status`);
  assert.equal(res.status, 503); // "Cliente Hash" e "Cliente Ruim" têm o último corrompido
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.ok(body.problemas >= 2);
  assert.doesNotMatch(JSON.stringify(body), /Cliente/);
  assert.equal((await fetch(`${base}/status`, { method: 'HEAD' })).status, 503);
});

test('/api/admin/resumo: só com STATUS_TOKEN, lista clientes sem tokens', async () => {
  assert.equal((await fetch(`${base}/api/admin/resumo`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/resumo`, { headers: { Authorization: 'Bearer errado' } })).status, 401);
  // o token de um cliente (envio) não abre o resumo
  const { client, token } = await store.createClient({ name: 'Cliente Resumo', keep: 2 });
  assert.equal((await fetch(`${base}/api/admin/resumo`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  const auth = { headers: { Authorization: 'Bearer leitura-teste-123' } };
  assert.equal((await fetch(`${base}/api/admin/resumo`, { ...auth, method: 'POST' })).status, 405);
  const res = await fetch(`${base}/api/admin/resumo`, auth);
  assert.equal(res.status, 200);
  const body = await res.json();
  const c = body.clientes.find((x) => x.id === client.id);
  assert.equal(c.nome, 'Cliente Resumo');
  assert.equal(c.ultimoValido, null);
  assert.ok(body.clientes.some((x) => x.ultimoValido && x.ultimoValido.tamanho > 0));
  assert.ok(body.clientes.some((x) => x.problema));
  const texto = JSON.stringify(body);
  assert.doesNotMatch(texto, new RegExp(token));
  assert.doesNotMatch(texto, /"(token|tokenHash|hash)"\s*:/i);
});

test('idioma: navegador em inglês ou espanhol, cookie do rodapé vale mais, volta só para página local', async () => {
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: 'password=senha-teste' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = async (headers) => (await fetch(`${base}/`, { headers: { cookie, ...headers } })).text();

  assert.match(await page({ 'accept-language': 'en-US,en;q=0.9' }), /<html lang="en-US">[^]*Sign out[^]*All clients/);
  assert.match(await page({ 'accept-language': 'es-ES,es;q=0.9' }), /<html lang="es-ES">[^]*Salir[^]*Todos los clientes/);
  assert.match(await page({ 'accept-language': 'fr-FR' }), /<html lang="pt-BR">[^]*Todos os clientes/);
  assert.match(await page({ cookie: `${cookie}; lang=es`, 'accept-language': 'en' }), /Todos los clientes/);
  assert.match(await page({ cookie: `${cookie}; lang=toString` }), /<html lang="pt-BR">/); // cookie inventado cai no padrão

  // o login (sem sessão) também traduz, inclusive a mensagem de erro do servidor
  const bad = await fetch(`${base}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'accept-language': 'en' }, body: 'password=errada' });
  assert.match(await bad.text(), /Wrong password\./);

  const pick = (referer) => fetch(`${base}/idioma/en`, { redirect: 'manual', headers: referer ? { referer } : {} });
  let res = await pick(`${base}/clientes/x?a=1`);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/clientes/x');
  assert.match(res.headers.get('set-cookie'), /^lang=en;[^]*HttpOnly/);
  assert.equal((await pick('https://outro-site.example/roubo')).headers.get('location'), '/roubo');
  assert.equal((await pick(`${base}//outro-site.example`)).headers.get('location'), '/');
  assert.equal((await pick()).headers.get('location'), '/');
});

test('gravar JSON enquanto outro lê o mesmo arquivo não falha (Windows dá EPERM no rename)', async () => {
  const file = path.join(dataDir, 'disputa.json');
  await store.writeJson(file, { n: 0 });
  let stop = false;
  const reader = (async () => { while (!stop) await store.readJson(file); })();
  try {
    for (let n = 1; n <= 300; n++) await store.writeJson(file, { n });
  } finally {
    stop = true;
    await reader;
  }
  assert.deepEqual(await store.readJson(file), { n: 300 });
});

test('limpeza apaga uploads abandonados e mantém os recentes', async () => {
  const { cleanupStaleUploads } = await import('../src/uploads.js');
  const { token } = await store.createClient({ name: 'Cliente Limpeza', keep: 2 });
  const start = async () => (await fetch(`${base}/api/uploads`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'x.bin', size: 10 }),
  })).json();
  const velho = await start();
  const novo = await start();
  const info = path.join(dataDir, 'tmp', `${velho.id}.json`);
  const dados = JSON.parse(await fs.readFile(info, 'utf8'));
  await fs.writeFile(info, JSON.stringify({ ...dados, updatedAt: new Date(Date.now() - 49 * 3600_000).toISOString() }));
  const direto = path.join(dataDir, 'tmp', 'direto-abandonado.part');
  await fs.writeFile(direto, 'resto');
  const antigo = new Date(Date.now() - 49 * 3600_000);
  await fs.utimes(direto, antigo, antigo);

  await cleanupStaleUploads();
  const sobra = await fs.readdir(path.join(dataDir, 'tmp'));
  assert.ok(!sobra.some((f) => f.startsWith(velho.id)), 'upload de 49 h atrás devia sumir');
  assert.ok(!sobra.includes('direto-abandonado.part'), 'resto de upload direto devia sumir');
  assert.ok(sobra.includes(`${novo.id}.json`) && sobra.includes(`${novo.id}.part`), 'upload recente devia ficar');
});

test('formulário vindo do PUBLIC_URL é aceito mesmo se o proxy tirar a porta do Host', async () => {
  const { config } = await import('../src/config.js');
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'senha-teste' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const post = (origin) => fetch(`${base}/clientes`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, host: 'silo.exemplo' }, body: new URLSearchParams({ name: 'Via proxy', keep: '2' }) });
  const antes = config.publicUrl;
  config.publicUrl = 'https://silo.exemplo:8443';
  try {
    assert.equal((await post('https://silo.exemplo:8443')).status, 303);
    assert.equal((await post('https://outro.exemplo:8443')).status, 403);
  } finally { config.publicUrl = antes; }
});

test('trocar ADMIN_PASSWORD derruba as sessões abertas', async () => {
  const { config } = await import('../src/config.js');
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'senha-teste' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/`, { headers: { cookie }, redirect: 'manual' })).status, 200);
  const antes = config.adminPassword;
  config.adminPassword = 'outra-senha-bem-longa';
  try {
    assert.equal((await fetch(`${base}/`, { headers: { cookie }, redirect: 'manual' })).status, 303);
  } finally { config.adminPassword = antes; }
});

test('limites do envio: JSON acima de 64 KB (413) e pedaço além do tamanho declarado (400)', async () => {
  const { token } = await store.createClient({ name: 'Cliente Limites', keep: 1 });
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  let res = await fetch(`${base}/api/uploads`, { method: 'POST', headers: h, body: JSON.stringify({ filename: 'x'.repeat(70 * 1024), size: 1 }) });
  assert.equal(res.status, 413);
  const up = await (await fetch(`${base}/api/uploads`, { method: 'POST', headers: h, body: JSON.stringify({ filename: 'x.bin', size: 4 }) })).json();
  res = await fetch(`${base}/api/uploads/${up.id}?offset=0`, { method: 'PUT', headers: { Authorization: h.Authorization }, body: Buffer.alloc(5) });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).offset, 0);
});

test('URL malformada recebe 400 e não derruba o servidor', async () => {
  const net = await import('node:net');
  const { port } = server.address();
  const resposta = await new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.end('GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n'));
    let out = ''; s.on('data', (d) => { out += d; }); s.on('end', () => resolve(out)); s.on('error', reject);
  });
  assert.match(resposta, /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test('cookie malformado de outro sistema não trava o painel', async () => {
  const res = await fetch(`${base}/login`, { headers: { cookie: 'outro=%; lang=en' } });
  assert.equal(res.status, 200);
});

test('senhas erradas em paralelo não passam do limite de 10', async () => {
  // Como um atacante faria: abre 30 conexões, manda os cabeçalhos e só depois os corpos.
  const net = await import('node:net');
  const auth = await import('../src/auth.js');
  const { port } = server.address();
  const corpo = 'password=errada';
  const socks = await Promise.all(Array.from({ length: 30 }, () => new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST /login HTTP/1.1\r\nHost: x\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${corpo.length}\r\nConnection: close\r\n\r\n`);
      resolve(s);
    });
  })));
  await new Promise((r) => setTimeout(r, 200));
  const status = await Promise.all(socks.map((s) => new Promise((resolve) => {
    let out = ''; s.on('data', (d) => { out += d; }); s.on('end', () => resolve(out.slice(9, 12)));
    s.end(corpo);
  })));
  auth.clearFailures('127.0.0.1');
  auth.clearFailures('::ffff:127.0.0.1');
  assert.equal(status.filter((c) => c === '401').length, 10);
});

test('helper desiste se o arquivo encolhe durante o envio, em vez de girar para sempre', async () => {
  const { token } = await store.createClient({ name: 'Cliente Encolhe', keep: 1 });
  const { p } = await tmpFile(2.5 * 1024 * 1024);
  let cortou = false;
  const envio = enviarBackup(p, { url: base, token, aoProgredir: () => { if (!cortou) { cortou = true; return fs.truncate(p, 1024 * 1024); } } });
  const limite = new Promise((_, rej) => setTimeout(() => rej(new Error('travou')), 10_000).unref());
  await assert.rejects(Promise.race([envio, limite]), /mudou/);
});
