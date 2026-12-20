// Silo com bucket: um servidor S3 de mentira (em memória) confere o sha256 assinado de cada envio,
// como o S3 de verdade faz.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const objects = new Map();
const fake = http.createServer(async (req, res) => {
  if (!/^AWS4-HMAC-SHA256 Credential=chave\//.test(req.headers.authorization || '')) { res.writeHead(403); return res.end(); }
  const key = decodeURIComponent(req.url.replace(/^\/silo\//, ''));
  if (req.method === 'PUT') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    if (crypto.createHash('sha256').update(body).digest('hex') !== req.headers['x-amz-content-sha256']) {
      res.writeHead(400); return res.end('<Error><Code>XAmzContentSHA256Mismatch</Code></Error>');
    }
    objects.set(key, body);
    res.writeHead(200); return res.end();
  }
  if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
  const body = objects.get(key);
  if (!body) { res.writeHead(404); return res.end('<Error><Code>NoSuchKey</Code></Error>'); }
  const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  if (m) {
    const part = body.subarray(Number(m[1]), Number(m[2]) + 1);
    res.writeHead(206, { 'content-length': part.length, 'content-range': `bytes ${m[1]}-${m[2]}/${body.length}` });
    return res.end(part);
  }
  res.writeHead(200, { 'content-length': body.length });
  res.end(body);
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'silo-bucket-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_PASSWORD: 'senha-teste', SESSION_SECRET: 'segredo-teste',
  S3_ENDPOINT: `http://127.0.0.1:${fake.address().port}`, S3_BUCKET: 'silo', S3_ACCESS_KEY_ID: 'chave', S3_SECRET_ACCESS_KEY: 'segredo',
});

const { createServer } = await import('../src/server.js');
const store = await import('../src/store.js');
const { signRequest } = await import('../src/s3.js');
const { verifyIdle, enqueuePendingMoves } = await import('../src/verify.js');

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
  fake.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

const waitIdle = async () => { for (let i = 0; i < 200 && !verifyIdle(); i++) await new Promise((r) => setTimeout(r, 25)); };

async function send(token, name, buf) {
  const res = await fetch(`${base}/api/upload?filename=${name}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: buf });
  assert.equal(res.status, 201);
  await waitIdle();
  await new Promise((r) => setTimeout(r, 5));
  return (await res.json()).file;
}

test('assinatura SigV4 bate com o exemplo da documentação da AWS (GET Object com Range)', () => {
  const h = signRequest({
    method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { range: 'bytes=0-9' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', date: new Date('2013-05-24T00:00:00Z'),
  });
  assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, '
    + 'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('backup verificado sobe para o bucket, sai do disco, baixa com Range e a retenção apaga no bucket', async () => {
  const { token } = await store.createClient({ name: 'Cliente Bucket', keep: 1 });
  const first = crypto.randomBytes(3000);
  const f1 = await send(token, 'a.bin', first);
  let [b] = await store.listBackups('cliente-bucket');
  assert.equal(b.status, 'ok');
  assert.equal(b.bucket, true);
  assert.deepEqual(objects.get(`cliente-bucket/${f1}`), first);
  await assert.rejects(fs.stat(store.backupPath('cliente-bucket', f1)), { code: 'ENOENT' });

  const login = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=senha-teste',
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${base}/clientes/cliente-bucket/arquivos/${f1}`, { headers: { cookie, range: 'bytes=10-19' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 10-19/3000');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), first.subarray(10, 20));

  const f2 = await send(token, 'b.bin', crypto.randomBytes(100));
  [b] = await store.listBackups('cliente-bucket');
  assert.equal(b.file, f2);
  assert.equal(objects.has(`cliente-bucket/${f1}`), false);

  await store.deleteClient('cliente-bucket');
  assert.equal(objects.has(`cliente-bucket/${f2}`), false);
});

test('backups antigos que estavam no disco sobem ao ligar o bucket', async () => {
  const { client } = await store.createClient({ name: 'Cliente Antigo', keep: 3 });
  const file = '2026-01-01_00-00-00_abcd__velho.bin';
  const buf = crypto.randomBytes(500);
  await fs.writeFile(store.backupPath(client.id, file), buf);
  await store.writeMeta(client.id, file, {
    originalName: 'velho.bin', size: 500, createdAt: new Date().toISOString(), status: 'ok',
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  });
  await enqueuePendingMoves();
  await waitIdle();
  assert.deepEqual(objects.get(`${client.id}/${file}`), buf);
  assert.equal((await store.listBackups(client.id))[0].bucket, true);
});

test('se o arquivo mudou depois da verificação, o bucket recusa e o backup fica no disco', async () => {
  const { client } = await store.createClient({ name: 'Cliente Mudou', keep: 3 });
  const file = '2026-01-01_00-00-00_abcd__mudou.bin';
  await fs.writeFile(store.backupPath(client.id, file), 'conteúdo novo');
  await store.writeMeta(client.id, file, { originalName: 'mudou.bin', size: 13, createdAt: new Date().toISOString(), status: 'ok', sha256: 'a'.repeat(64) });
  await assert.rejects(store.moveToBucket(client.id, file), /XAmzContentSHA256Mismatch/);
  assert.equal((await store.listBackups(client.id))[0].bucket, undefined);
  await fs.stat(store.backupPath(client.id, file));
});
