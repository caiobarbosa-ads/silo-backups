// A lista do Silo no bucket: perda total do disco, recuperação, começar do zero e falhas do bucket.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fail, fake, objects } from './bucket-falso.mjs';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-lista-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_PASSWORD: 'senha-teste', SESSION_SECRET: 'segredo-teste',
  S3_ENDPOINT: `http://127.0.0.1:${fake.address().port}`, S3_BUCKET: 'silo', S3_ACCESS_KEY_ID: 'chave', S3_SECRET_ACCESS_KEY: 'segredo',
});

const { createServer } = await import('../src/server.js');
const { config } = await import('../src/config.js');
const store = await import('../src/store.js');
const { verifyIdle } = await import('../src/verify.js');
const { enviarBackup } = await import('../cliente/enviar-backup.mjs');

const STATE = '_silo/estado.json';
const saved = () => JSON.parse(objects.get(STATE) || 'null');

let server;
let base;
before(async () => {
  await store.init();
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => { fail.with = null; fail.noList = false; config.sessionSecret = 'segredo-teste'; });
after(async () => {
  server.close();
  fake.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function until(what, fn) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`não aconteceu: ${what}`);
}

// Perde o disco inteiro e liga de novo.
async function loseDisk() {
  await until('verificação parada', verifyIdle);
  await fs.rm(dataDir, { recursive: true, force: true });
  await store.init();
}

async function panel(url, { method = 'GET' } = {}) {
  const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'senha-teste' }) });
  const res = await fetch(base + url, { method, redirect: 'manual', headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  return { status: res.status, html: await res.text() };
}
const ping = async (token) => (await fetch(`${base}/api/ping`, { headers: { Authorization: `Bearer ${token}` } })).status;
const put = (token, name, buf) => fetch(`${base}/api/upload?filename=${name}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: buf });

async function clientWithBackups(name, keep, n) {
  const { client, token } = await store.createClient({ name, keep });
  for (let i = 0; i < n; i++) {
    assert.equal((await put(token, `${i}.bin`, crypto.randomBytes(200))).status, 201);
    await until('verificação parada', verifyIdle);
    await new Promise((r) => setTimeout(r, 5));
  }
  await until('lista salva com os backups', () => saved()?.backups[client.id]?.length === n);
  return { id: client.id, token };
}

test('instalação nova com bucket: não cria a lista sozinha e só grava depois de "Começar do zero"', async () => {
  assert.equal(store.waiting, true);
  await assert.rejects(fs.stat(store.dirs.clientsFile), { code: 'ENOENT' });
  assert.equal((await fetch(`${base}/status`)).status, 503);
  const page = await panel('/');
  assert.match(page.html, /Nenhuma lista no bucket/);
  assert.doesNotMatch(page.html, /\/lista\/recuperar/);
  assert.equal((await panel('/clientes', { method: 'POST' })).status, 303);
  assert.equal(objects.size, 0);
  assert.equal((await panel('/lista/zerar', { method: 'POST' })).status, 303);
  assert.equal(store.waiting, false);
  await until('lista vazia salva', () => saved()?.clients.length === 0);
  assert.equal(objects.size, 1);
});

test('criar, alterar, trocar o token e apagar cliente salva a lista, sem token em texto', async () => {
  const { client, token } = await store.createClient({ name: 'Muda', keep: 3 });
  await until('criado', () => saved().clients.some((c) => c.id === client.id));
  assert.equal(objects.get(STATE).includes(token), false);
  assert.equal(saved().clients[0].tokenHash, store.hashToken(token));
  await store.updateClient(client.id, { name: 'Mudou', keep: 5 });
  await until('alterado', () => saved().clients[0].name === 'Mudou' && saved().clients[0].keep === 5);
  const other = await store.regenerateToken(client.id);
  await until('token novo', () => saved().clients[0].tokenHash === store.hashToken(other));
  await store.deleteClient(client.id);
  await until('apagado', () => saved().clients.length === 0);
});

test('perda total: recusa com 503, recupera a lista, o token antigo vale e a retenção continua', async () => {
  const { id, token } = await clientWithBackups('Loja', 2, 2);
  const backups = await store.listBackups(id);
  await loseDisk();
  const frozen = new Map(objects);

  const refused = await put(token, 'x.bin', Buffer.from('x'));
  assert.equal(refused.status, 503); // 401 faria o sistema desistir
  assert.equal(refused.headers.get('retry-after'), '60');
  const page = await panel('/');
  assert.match(page.html, /<h2>1 sistema<\/h2>/);
  assert.match(page.html, /Lista salva em/);
  assert.doesNotMatch(page.html, /SESSION_SECRET/);
  store.saveState();
  assert.deepEqual(objects, frozen);

  // Um envio que começou durante a espera termina sozinho depois da escolha.
  const file = path.join(dataDir, 'origem.bin');
  await fs.writeFile(file, crypto.randomBytes(300));
  const sending = enviarBackup(file, { url: base, token });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await panel('/lista/recuperar', { method: 'POST' })).status, 303);
  assert.equal((await panel('/lista/recuperar', { method: 'POST' })).status, 303); // clique duplo
  assert.deepEqual((await store.listBackups(id)).slice(-2), backups);
  assert.equal(store.readToken(await store.getClient(id)), token);
  await sending;

  // O terceiro backup tira o mais antigo, que só existia na lista recuperada.
  await until('retenção no bucket', () => !objects.has(`${id}/${backups[1].file}`));
  await until('lista salva depois da retenção', () => saved().backups[id].length === 2 && !saved().backups[id].some((b) => b.file === backups[1].file));
  assert.equal(objects.has(`${id}/${backups[0].file}`), true);
});

test('SESSION_SECRET diferente: avisa na tela e o token antigo continua aceito', async () => {
  const { id, token } = await clientWithBackups('Segredo', 3, 1);
  await loseDisk();
  config.sessionSecret = 'outro-segredo';
  assert.match((await panel('/')).html, /SESSION_SECRET<\/span> é diferente do antigo/);
  await panel('/lista/recuperar', { method: 'POST' });
  assert.equal(await ping(token), 200);
  assert.equal(store.readToken(await store.getClient(id)), null);
});

test('backup que ainda não subiu para o bucket fica fora da lista', async () => {
  const { client } = await store.createClient({ name: 'Só no disco', keep: 3 });
  await store.writeMeta(client.id, 'a.bin', { originalName: 'a.bin', size: 1, createdAt: new Date().toISOString(), status: 'ok' });
  store.saveState();
  await until('salvo', () => saved().backups[client.id]);
  assert.deepEqual(saved().backups[client.id], []);
});

test('falha do bucket nunca vira "não existe lista"', async () => {
  const { token } = await clientWithBackups('Falha', 3, 1);
  await loseDisk();
  const frozen = new Map(objects);
  const failures = {
    'erro 500': (req, res) => { res.writeHead(500); res.end('<Error><Code>InternalError</Code></Error>'); },
    'sem permissão': (req, res) => { res.writeHead(403); res.end('<Error><Code>AccessDenied</Code></Error>'); },
    'bucket errado': (req, res) => { res.writeHead(404); res.end('<Error><Code>NoSuchBucket</Code></Error>'); },
    'conexão cortada': (req) => { req.socket.destroy(); },
    'resposta pela metade': (req, res) => { res.writeHead(200, { 'content-length': 999 }); res.write('{"clients":[]'); setTimeout(() => res.destroy(), 20); },
    'lista ilegível': (req, res) => { res.end('{"clients":'); },
  };
  for (const [name, how] of Object.entries(failures)) {
    fail.with = how;
    const page = await panel('/');
    assert.match(page.html, /Não deu para ler o bucket/, name);
    assert.match(page.html, /Tentar de novo/, name);
    assert.doesNotMatch(page.html, /\/lista\//, name);
  }
  for (const action of ['recuperar', 'zerar']) {
    fail.with = failures['erro 500'];
    assert.match((await panel(`/lista/${action}`, { method: 'POST' })).html, /Não deu para ler o bucket/);
    assert.equal(store.waiting, true);
  }
  fail.with = null;
  assert.deepEqual(objects, frozen);
  assert.match((await panel('/')).html, /\/lista\/recuperar/);
  await panel('/lista/recuperar', { method: 'POST' });
  assert.equal(await ping(token), 200);
});

test('começar do zero guarda a lista antiga com outro nome e o token antigo deixa de valer', async () => {
  const { token } = await clientWithBackups('Antigo', 3, 1);
  await loseDisk();
  const old = objects.get(STATE);
  await panel('/lista/zerar', { method: 'POST' });
  await until('lista vazia salva', () => saved().clients.length === 0);
  const kept = [...objects.keys()].filter((k) => /^_silo\/estado-.+\.json$/.test(k));
  assert.equal(kept.length, 1);
  assert.deepEqual(objects.get(kept[0]), old);
  assert.equal(await ping(token), 401);
});

test('se salvar a lista falhar, o painel avisa e a próxima mudança salva', async () => {
  fail.with = (req, res) => { res.writeHead(500); res.end(); };
  const { client } = await store.createClient({ name: 'Bucket fora', keep: 3 });
  await until('erro anotado', () => store.stateError);
  assert.match((await panel('/')).html, /não está sendo salva no bucket/);
  fail.with = null;
  await store.updateClient(client.id, { name: 'Bucket voltou', keep: 3 });
  await until('salvo', () => saved().clients.some((c) => c.name === 'Bucket voltou'));
  assert.doesNotMatch((await panel('/')).html, /não está sendo salva no bucket/);
});

test('outro identificador na lista: nem o store apaga ou grava; com o bucket fora do ar, o envio continua aceito', async () => {
  const { id, token } = await clientWithBackups('Dono', 3, 1);
  const [b] = await store.listBackups(id);
  const mine = objects.get(STATE);
  objects.set(STATE, Buffer.from(JSON.stringify({ ...saved(), owner: 'outro' })));
  const frozen = new Map(objects);
  await assert.rejects(store.deleteBackup(id, b.file), /Outro Silo assumiu/);
  await assert.rejects(store.deleteClient(id), /Outro Silo assumiu/);
  store.saveState();
  await until('gravação recusada', () => store.stateError === 'Outro Silo assumiu este bucket.');
  assert.deepEqual(objects, frozen);
  assert.equal((await store.listBackups(id)).length, 1);
  assert.equal(await ping(token), 503);

  objects.set(STATE, mine);
  assert.match((await panel('/')).html, /Todos os clientes/);
  fail.with = (req, res) => { res.writeHead(500); res.end(); };
  assert.equal((await put(token, 'fora.bin', Buffer.from('x'))).status, 201);
  await until('verificação parada', verifyIdle);
});

test('instalação que já existia (sem identificador) assume o bucket sem lista', async () => {
  await fs.rm(store.dirs.idFile);
  objects.delete(STATE);
  const clients = await store.listClients();
  await store.init();
  assert.equal(store.waiting, false);
  await until('lista salva', () => saved());
  assert.deepEqual(saved().clients, clients);
  assert.equal(saved().owner, JSON.parse(await fs.readFile(store.dirs.idFile, 'utf8')));
});

// Na AWS, sem s3:ListBucket, um arquivo que não existe responde 403 em vez de 404.
const noProbeLeft = () => assert.deepEqual([...objects.keys()].filter((k) => k.includes('.teste-')), []);

test('chave sem permissão de listar: quem vem da 1.4.0 continua mandando os backups ao bucket e a lista é criada', async () => {
  const { id, token } = await clientWithBackups('Sem listar', 2, 1);
  await until('lista parada', () => !store.stateError);
  objects.delete(STATE);
  fail.noList = true;
  assert.equal((await put(token, 'novo.bin', crypto.randomBytes(200))).status, 201);
  await until('verificação parada', verifyIdle);
  assert.deepEqual((await store.listBackups(id)).map((b) => b.bucket), [true, true]);
  await until('lista criada', () => saved()?.backups[id]?.length === 2);
  assert.equal(store.stateError, null);
  noProbeLeft();
});

test('chave sem permissão de listar: instalação nova mostra que não há lista e começa do zero', async () => {
  await loseDisk();
  objects.clear();
  fail.noList = true;
  assert.match((await panel('/')).html, /Nenhuma lista no bucket/);
  assert.equal((await panel('/lista/zerar', { method: 'POST' })).status, 303);
  assert.equal(store.waiting, false);
  assert.deepEqual(saved().clients, []);
  noProbeLeft();
});

test('acesso negado de verdade continua sendo erro e não toca na lista', async () => {
  await store.createClient({ name: 'Não pode sumir', keep: 1 });
  await until('lista salva', () => saved()?.clients.length === 1);
  const list = objects.get(STATE);
  await loseDisk();
  const deny = (res) => { res.writeHead(403); res.end('<Error><Code>AccessDenied</Code></Error>'); };
  const cases = {
    'a chave não lê nada': (req, res) => (req.method === 'GET' ? deny(res) : false),
    'a chave não faz nada': (req, res) => deny(res),
    'falta a chave de criptografia': (req, res) => {
      if (!req.url.endsWith(STATE) || req.method !== 'GET') return false;
      res.writeHead(403);
      res.end('<Error><Code>AccessDenied</Code><Message>User: x is not authorized to perform: kms:Decrypt</Message></Error>');
    },
  };
  for (const [name, reply] of Object.entries(cases)) {
    fail.with = reply;
    await assert.rejects(store.readState(), /403 AccessDenied em GET _silo\/estado\.json/, name);
    await assert.rejects(store.startFromScratch(), /403 AccessDenied/, name);
    assert.equal(store.waiting, true, name);
    assert.equal(objects.get(STATE), list, name);
  }
  noProbeLeft();
  fail.with = null;
  await store.recoverState();
  assert.equal((await store.listClients())[0].name, 'Não pode sumir');
});
