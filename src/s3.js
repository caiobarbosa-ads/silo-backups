// Guarda os backups num bucket compatível com S3 (AWS, Oracle, Cloudflare R2, Backblaze B2, MinIO…),
// com a assinatura SigV4 feita à mão para não depender de SDK. Endereço sempre no estilo de caminho
// (endpoint/bucket/chave), que todos esses serviços aceitam.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { text } from 'node:stream/consumers';
import { config } from './config.js';

const EMPTY_SHA = crypto.createHash('sha256').update('').digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const encodeSegment = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const bucketEnabled = () => Boolean(config.s3.bucket);

// Devolve os cabeçalhos assinados (Authorization, x-amz-date, x-amz-content-sha256 e os recebidos).
// `headers` com nomes em minúsculas; `path` já codificado; sem query string (o Silo não usa).
export function signRequest({ method, host, path, headers = {}, payloadHash, region, accessKeyId, secretAccessKey, date = new Date() }) {
  const amzDate = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all = { ...headers, host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).sort();
  const canonical = [
    method, path, '',
    ...names.map((n) => `${n}:${String(all[n]).trim()}`), '',
    names.join(';'), payloadHash,
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  delete all.host;
  all.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return all;
}

// Faz a requisição e devolve a resposta (stream). Status fora de 2xx vira erro, exceto os de `accept`.
function request(method, key, { headers = {}, payloadHash = EMPTY_SHA, body, accept = [], timeout } = {}) {
  const { endpoint, bucket, region, accessKeyId, secretAccessKey } = config.s3;
  const url = new URL(endpoint);
  const path = `${url.pathname.replace(/\/+$/, '')}/${encodeSegment(bucket)}/${key.split('/').map(encodeSegment).join('/')}`;
  const signed = signRequest({ method, host: url.host, path, headers, payloadHash, region, accessKeyId, secretAccessKey });
  const lib = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request({ method, hostname: url.hostname, port: url.port, path, headers: signed, timeout }, (res) => {
      if ((res.statusCode >= 200 && res.statusCode < 300) || accept.includes(res.statusCode)) return resolve(res);
      let reply = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (reply.length < 500) reply += d; });
      res.on('end', () => {
        const code = /<Code>([^<]+)<\/Code>/.exec(reply)?.[1] || '';
        reject(Object.assign(new Error(`bucket respondeu ${res.statusCode} ${code} em ${method} ${key}`), { code, reply }));
      });
    });
    req.on('timeout', () => req.destroy(new Error(`bucket não respondeu em ${timeout / 1000} s`)));
    req.on('error', (err) => reject(err.message ? err : new Error(err.code))); // conexão recusada vem sem mensagem
    if (body?.pipe) {
      body.on('error', (err) => req.destroy(err));
      body.pipe(req);
    } else req.end(body);
  });
}

// Sobe o arquivo assinando o sha256 já calculado na verificação: se um byte mudar no caminho,
// o bucket recusa o envio (XAmzContentSHA256Mismatch).
// shortcut: PUT único, aceito até 5 GB na AWS e 50 GB na Oracle; acima disso, trocar por envio em partes.
export async function putFile(key, filePath, size, sha) {
  const res = await request('PUT', key, {
    headers: { 'content-length': String(size), 'content-type': 'application/octet-stream' },
    payloadHash: sha,
    body: fs.createReadStream(filePath),
  });
  res.resume();
}

// GET ou HEAD repassando o Range; 416 volta para o navegador como está.
export function getObject(key, { method = 'GET', range } = {}) {
  return request(method, key, { headers: range ? { range } : {}, accept: [416] });
}

// Textos pequenos (a lista do Silo). Com limite de tempo, para a tela não ficar esperando um bucket mudo.
const TEXT_TIMEOUT = 15_000;

export async function putText(key, body) {
  const res = await request('PUT', key, {
    headers: { 'content-length': String(Buffer.byteLength(body)), 'content-type': 'application/json' },
    payloadHash: sha256(body), body, timeout: TEXT_TIMEOUT,
  });
  res.resume();
}

const readText = async (key) => text(await request('GET', key, { timeout: TEXT_TIMEOUT }));

// null só quando o objeto não existe. Bucket errado também é 404 (NoSuchBucket) e continua sendo erro.
export async function getText(key) {
  try {
    return await readText(key);
  } catch (err) {
    if (err.code === 'NoSuchKey') return null;
    if (err.code !== 'AccessDenied' || err.reply.includes('kms:') || !await canReadNextTo(key)) throw err;
    // A chave lê ali. Se este objeto continua negado, é porque não existe.
    return readText(key).catch((again) => {
      if (['AccessDenied', 'NoSuchKey'].includes(again.code)) return null;
      throw again;
    });
  }
}

// Sem s3:ListBucket, a AWS responde 403 AccessDenied, e não 404, para um objeto que não existe. Para não confundir
// com uma chave que não pode ler, grava um arquivo de teste na mesma pasta e lê de volta.
// shortcut: uma política que negue só aquele objeto passaria por "não existe"; se a gravação condicional
// (If-None-Match) valer em todos os provedores, trocar por ela.
async function canReadNextTo(key) {
  const probe = `${key}.teste-${crypto.randomUUID()}`;
  try {
    await putText(probe, '{}');
    await readText(probe);
    return true;
  } catch {
    return false;
  } finally {
    await deleteObject(probe).catch(() => {});
  }
}

export async function deleteObject(key) {
  const res = await request('DELETE', key, { accept: [404] });
  res.resume();
}
