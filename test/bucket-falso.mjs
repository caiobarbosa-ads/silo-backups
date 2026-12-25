// Um servidor S3 de mentira (em memória) que confere o sha256 assinado de cada envio, como o S3 de verdade faz.
// fail.with = (req, res) => ... responde no lugar dele, para simular falhas.
import http from 'node:http';
import crypto from 'node:crypto';

export const fail = { with: null };
export const objects = new Map();
export const fake = http.createServer(async (req, res) => {
  if (fail.with) return fail.with(req, res);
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
