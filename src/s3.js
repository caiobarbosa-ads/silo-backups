// Guarda os backups num bucket compatível com S3 (AWS, Oracle, Cloudflare R2, Backblaze B2, MinIO…),
// com a assinatura SigV4 feita à mão para não depender de SDK. Endereço sempre no estilo de caminho
// (endpoint/bucket/chave), que todos esses serviços aceitam.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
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
function request(method, key, { headers = {}, payloadHash = EMPTY_SHA, body, accept = [] } = {}) {
  const { endpoint, bucket, region, accessKeyId, secretAccessKey } = config.s3;
  const url = new URL(endpoint);
  const path = `${url.pathname.replace(/\/+$/, '')}/${encodeSegment(bucket)}/${key.split('/').map(encodeSegment).join('/')}`;
  const signed = signRequest({ method, host: url.host, path, headers, payloadHash, region, accessKeyId, secretAccessKey });
  const lib = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request({ method, hostname: url.hostname, port: url.port, path, headers: signed }, (res) => {
      if ((res.statusCode >= 200 && res.statusCode < 300) || accept.includes(res.statusCode)) return resolve(res);
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (text.length < 500) text += d; });
      res.on('end', () => {
        const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] || '';
        reject(new Error(`bucket respondeu ${res.statusCode} ${code} em ${method} ${key}`.trim()));
      });
    });
    req.on('error', reject);
    if (body) {
      body.on('error', (err) => req.destroy(err));
      body.pipe(req);
    } else req.end();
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

export async function deleteObject(key) {
  const res = await request('DELETE', key, { accept: [404] });
  res.resume();
}
