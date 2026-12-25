import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { config, validateConfig } from './config.js';
import * as store from './store.js';
import * as auth from './auth.js';
import * as ui from './ui.js';
import { pickLang } from './i18n.js';
import {
  HttpError, appendChunk, cleanupStaleUploads, completeUpload, listPendingUploads, oneShotUpload, startUpload, uploadStatus,
} from './uploads.js';
import { enqueuePendingMoves, resumePendingVerifications } from './verify.js';
import * as bucket from './s3.js';

// ---------- utilidades HTTP ----------

// CSP: só o script do painel (pelo hash), estilos inline (o HTML usa style=""), fontes e
// formulários do próprio site. Nada de origem externa.
const CSP = [
  "default-src 'none'",
  `script-src '${ui.SCRIPT_HASH}'`,
  "style-src 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}

function redirect(res, to, headers = {}) {
  res.writeHead(303, { Location: to, ...headers });
  res.end();
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Corpo da requisição grande demais.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readForm(req) {
  return new URLSearchParams(await readBody(req));
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'JSON inválido.'); }
}

function decodePart(value) {
  try { return decodeURIComponent(value); } catch { throw new HttpError(404, 'Backup não encontrado.'); }
}

function clientIp(req) {
  // Atrás de proxy, o último IP do X-Forwarded-For é o que o proxy viu (os anteriores podem ser
  // inventados). Sem proxy, o cabeçalho inteiro pode ser inventado, então vale só o IP da conexão.
  if (config.trustProxy) {
    const last = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (last) return last;
  }
  return req.socket.remoteAddress || '';
}

function baseUrl(req) {
  if (config.publicUrl) return config.publicUrl;
  const proto = auth.isHttps(req) ? 'https' : 'http';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

function langOf(req) {
  return pickLang(req, auth.parseCookies(req));
}

// Bloqueia POST do painel vindo de outro site.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return true;
  // O endereço público vale sempre: o Nginx com "Host $host" descarta a porta (ex.: :8443) e o Host não bateria.
  if (config.publicUrl && origin === new URL(config.publicUrl).origin) return true;
  try {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    return new URL(origin).host === host;
  } catch { return false; }
}

function downloadHeaders(downloadName) {
  return {
    'Content-Type': 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${downloadName.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
  };
}

// Repassa o arquivo do bucket sem passar pelo disco; o Range vai direto para o bucket.
async function sendFromBucket(req, res, key, downloadName) {
  const range = /^bytes=\d*-\d*$/.test(String(req.headers.range || '')) ? req.headers.range : undefined;
  const up = await bucket.getObject(key, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', range });
  const headers = downloadHeaders(downloadName);
  for (const h of ['content-length', 'content-range']) if (up.headers[h]) headers[h.replace(/\b\w/g, (c) => c.toUpperCase())] = up.headers[h];
  res.writeHead(up.statusCode, headers);
  if (req.method === 'HEAD' || up.statusCode === 416) { up.resume(); return res.end(); }
  up.on('error', () => res.destroy());
  req.on('close', () => up.destroy());
  up.pipe(res);
}

async function sendFile(req, res, filePath, downloadName) {
  const st = await fsp.stat(filePath);
  const total = st.size;
  const headers = downloadHeaders(downloadName);
  let start = 0;
  let end = total - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && total > 0) {
    if (m[1] === '') { start = Math.max(0, total - Number(m[2])); }
    else { start = Number(m[1]); if (m[2] !== '') end = Math.min(end, Number(m[2])); }
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  }
  headers['Content-Length'] = total === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || total === 0) return res.end();
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', () => res.destroy());
  req.on('close', () => stream.destroy());
  stream.pipe(res);
}

// ---------- API (sistemas enviando backups) ----------

// Resumo só de leitura por cliente (último backup válido, tamanho, alerta), para painéis externos.
// Protegido por STATUS_TOKEN, que não serve para enviar nem baixar nada. Sem STATUS_TOKEN a rota não existe.
function statusTokenOk(req) {
  const got = Buffer.from(auth.bearerToken(req) || '');
  const want = Buffer.from(config.statusToken);
  return want.length > 0 && got.length === want.length && crypto.timingSafeEqual(got, want);
}

async function adminResumo() {
  const { clients, disk } = await homeData();
  return {
    agora: new Date().toISOString(),
    alertHours: config.alertHours,
    disco: disk,
    clientes: clients.map((c) => {
      const ok = c.backups.find((b) => b.status === 'ok');
      return {
        id: c.id,
        nome: c.name,
        manter: c.keep,
        alertHours: c.alertHours || config.alertHours,
        backups: c.count,
        tamanhoTotal: c.totalSize,
        ultimo: c.last ? { em: c.last.createdAt, status: c.last.status, tamanho: c.last.size } : null,
        ultimoValido: ok ? { em: ok.createdAt, tamanho: ok.size } : null,
        problema: c.problem,
      };
    }),
  };
}

function refuseIfStopped(res) {
  if (!store.waiting && !store.displaced) return false;
  res.setHeader('Retry-After', '60');
  json(res, 503, {
    error: store.waiting ? 'O Silo está esperando a recuperação da lista de clientes. Tente de novo mais tarde.'
      : 'Outro Silo assumiu o lugar deste. Tente de novo mais tarde.',
  });
  return true;
}

// Atualiza store.displaced. Se o bucket não responder, vale o que já se sabia: bucket fora do ar não é outro Silo.
const refreshOwner = () => store.checkOwner().catch(() => {});

async function handleApi(req, res, url) {
  // Antes do token: sem a lista, todo token pareceria inválido, e com 401 os sistemas desistem. 503 pede para tentar de novo.
  if (refuseIfStopped(res)) return;
  if (url.pathname === '/api/admin/resumo') {
    if (!config.statusToken) return json(res, 404, { error: 'Rota não encontrada.' });
    if (req.method !== 'GET') return json(res, 405, { error: 'Use GET.' });
    if (!statusTokenOk(req)) return json(res, 401, { error: 'Token inválido.' });
    return json(res, 200, await adminResumo());
  }
  const client = await store.findClientByToken(auth.bearerToken(req));
  if (!client) return json(res, 401, { error: 'Token inválido.' });

  const p = url.pathname;
  let m;
  // Aceitar um backup depois de perder o lugar faria o sistema achar que ele está guardado. Nos pedaços não confere.
  if (!/^\/api\/uploads\/[a-f0-9]{32}$/.test(p)) {
    await refreshOwner();
    if (refuseIfStopped(res)) return;
  }
  if (p === '/api/ping' && req.method === 'GET') {
    return json(res, 200, { ok: true, client: client.id, keep: client.keep, chunkSize: config.chunkSize });
  }
  if (p === '/api/upload' && (req.method === 'PUT' || req.method === 'POST')) {
    return json(res, 201, await oneShotUpload(client, url.searchParams, req));
  }
  if (p === '/api/uploads' && req.method === 'POST') {
    return json(res, 201, await startUpload(client, await readJsonBody(req)));
  }
  if ((m = /^\/api\/uploads\/([a-f0-9]{32})$/.exec(p))) {
    if (req.method === 'GET') return json(res, 200, await uploadStatus(client, m[1]));
    if (req.method === 'PUT') return json(res, 200, await appendChunk(client, m[1], url.searchParams.get('offset'), req));
  }
  if ((m = /^\/api\/uploads\/([a-f0-9]{32})\/complete$/.exec(p)) && req.method === 'POST') {
    return json(res, 201, await completeUpload(client, m[1], await readJsonBody(req)));
  }
  return json(res, 404, { error: 'Rota não encontrada.' });
}

// ---------- painel ----------

async function homeData() {
  const clients = [];
  for (const c of await store.listClients()) {
    const backups = await store.listBackups(c.id);
    clients.push({
      ...c,
      backups,
      count: backups.length,
      totalSize: backups.reduce((s, b) => s + (b.size || 0), 0),
      last: backups[0] || null,
      problem: store.clientProblem(c, backups, config.alertHours),
    });
  }
  clients.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return { clients, disk: await store.diskUsage(), stateError: store.stateError };
}

async function clientData(id) {
  const client = await store.getClient(id);
  if (!client) throw new HttpError(404, 'Cliente não encontrado.');
  return { client, token: store.readToken(client), backups: await store.listBackups(id), pending: await listPendingUploads(id), defaultAlertHours: config.alertHours };
}

// Falta a lista de clientes e há bucket: a única tela é a pergunta "recuperar ou começar do zero".
async function handleRecovery(res, action, lang) {
  try {
    if (action) {
      await action();
      await resumeWork();
      return redirect(res, '/');
    }
    const state = await store.readState();
    return send(res, 200, ui.recoverPage({ state, secretChanged: state?.clients.some((c) => c.tokenEnc && !store.readToken(c)), lang }));
  } catch (err) {
    console.error('[lista]', err.message);
    return send(res, 502, ui.recoverPage({ failure: err.message, lang }));
  }
}

async function handlePanel(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const lang = langOf(req);

  // Troca de idioma pelo rodapé: grava o cookie e volta para a página de onde veio.
  const pickedLang = /^\/idioma\/(pt|en|es)$/.exec(p);
  if (pickedLang && method === 'GET') {
    let back = '/';
    try { back = new URL(req.headers.referer).pathname; } catch {}
    if (!back.startsWith('/') || back.startsWith('//') || back.startsWith('/idioma/')) back = '/'; // nunca para outro site
    return redirect(res, back, { 'Set-Cookie': `lang=${pickedLang[1]}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax` });
  }

  if (p === '/login') {
    if (method === 'GET') return auth.isLoggedIn(req) ? redirect(res, '/') : send(res, 200, ui.loginPage(undefined, lang));
    if (method === 'POST') {
      const ip = clientIp(req);
      const form = await readForm(req);
      // Checa depois de ler o corpo: entre a checagem e o registro do erro não pode haver await, senão pedidos em paralelo furam o limite.
      if (auth.loginBlocked(ip)) return send(res, 429, ui.loginPage('Muitas tentativas. Espere 15 minutos.', lang));
      if (!auth.checkPassword(form.get('password'))) {
        auth.registerFailure(ip);
        return send(res, 401, ui.loginPage('Senha incorreta.', lang));
      }
      auth.clearFailures(ip);
      return redirect(res, '/', { 'Set-Cookie': auth.sessionCookie(req) });
    }
  }

  if (!auth.isLoggedIn(req)) {
    return method === 'GET' ? redirect(res, '/login') : send(res, 401, ui.loginPage('Sessão expirada. Entre de novo.', lang));
  }
  if (method === 'POST' && !sameOrigin(req)) return send(res, 403, ui.errorPage(403, 'Origem não permitida.', lang));

  if (p === '/logout' && method === 'POST') return redirect(res, '/login', { 'Set-Cookie': auth.clearCookie() });

  const action = method === 'POST' && { '/lista/recuperar': store.recoverState, '/lista/zerar': store.startFromScratch }[p];
  if (action) return handleRecovery(res, action, lang); // sem nada pendente (clique duplo), as ações não fazem nada
  if (store.waiting) return p === '/' && method === 'GET' ? handleRecovery(res, null, lang) : redirect(res, '/');

  if (p === '/' || method === 'POST') await refreshOwner();
  if (store.displaced) return p === '/' && method === 'GET' ? send(res, 200, ui.displacedPage({ savedAt: store.displaced, lang })) : redirect(res, '/');

  if (p === '/' && method === 'GET') return send(res, 200, ui.homePage({ ...(await homeData()), lang }));

  if (p === '/clientes' && method === 'POST') {
    const form = await readForm(req);
    try {
      const { client } = await store.createClient({ name: form.get('name'), keep: form.get('keep') });
      return redirect(res, `/clientes/${client.id}`);
    } catch (err) {
      return send(res, 400, ui.homePage({ ...(await homeData()), error: err.message, lang }));
    }
  }

  let m;
  if ((m = /^\/clientes\/([a-z0-9-]+)$/.exec(p))) {
    const id = m[1];
    if (method === 'GET') return send(res, 200, ui.clientPage({ ...(await clientData(id)), baseUrl: baseUrl(req), lang }));
    if (method === 'POST') {
      const form = await readForm(req);
      try {
        // Diminuir o "Manter os últimos" apaga backups na hora: sem confirm=1, mostra o que vai sair.
        if (form.get('confirm') !== '1') {
          const toRemove = await store.previewRetention(id, form.get('keep'));
          if (toRemove.length) {
            const values = { name: form.get('name'), keep: form.get('keep'), alertHours: form.get('alertHours') };
            return send(res, 200, ui.clientPage({ ...(await clientData(id)), baseUrl: baseUrl(req), confirmKeep: { values, toRemove }, lang }));
          }
        }
        await store.updateClient(id, { name: form.get('name'), keep: form.get('keep'), alertHours: form.get('alertHours') });
        return redirect(res, `/clientes/${id}`);
      } catch (err) {
        return send(res, 400, ui.clientPage({ ...(await clientData(id)), baseUrl: baseUrl(req), error: err.message, lang }));
      }
    }
  }

  if ((m = /^\/clientes\/([a-z0-9-]+)\/token$/.exec(p)) && method === 'POST') {
    await store.regenerateToken(m[1]);
    return redirect(res, `/clientes/${m[1]}`);
  }

  if ((m = /^\/clientes\/([a-z0-9-]+)\/excluir$/.exec(p)) && method === 'POST') {
    const form = await readForm(req);
    if (form.get('confirm') !== m[1]) {
      return send(res, 400, ui.clientPage({ ...(await clientData(m[1])), baseUrl: baseUrl(req), error: `Para excluir, digite exatamente "${m[1]}".`, lang }));
    }
    await store.deleteClient(m[1]);
    return redirect(res, '/');
  }

  if ((m = /^\/clientes\/([a-z0-9-]+)\/arquivos\/([^/]+)$/.exec(p)) && (method === 'GET' || method === 'HEAD')) {
    const file = decodePart(m[2]);
    let meta;
    try { meta = await store.readMeta(m[1], file); } catch { throw new HttpError(404, 'Backup não encontrado.'); }
    if (meta.bucket) return sendFromBucket(req, res, store.objectKey(m[1], file), meta.originalName || file);
    return sendFile(req, res, store.backupPath(m[1], file), meta.originalName || file);
  }

  if ((m = /^\/clientes\/([a-z0-9-]+)\/arquivos\/([^/]+)\/excluir$/.exec(p)) && method === 'POST') {
    await store.deleteBackup(m[1], decodePart(m[2]));
    return redirect(res, `/clientes/${m[1]}`);
  }

  return send(res, 404, ui.errorPage(404, 'Página não encontrada.', lang));
}

// ---------- servidor ----------

// O helper de envio fica público para o projeto do cliente baixar com curl (não tem segredo nenhum).
const HELPER_ROUTE = '/cliente/enviar-backup.mjs';
const HELPER_FILE = new URL('../cliente/enviar-backup.mjs', import.meta.url);
const FONTS_DIR = new URL('./fonts/', import.meta.url);

async function sendFont(res, name) {
  let data;
  try { data = await fsp.readFile(new URL(name, FONTS_DIR)); } catch { return send(res, 404, 'Não encontrado.'); }
  return send(res, 200, data, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=31536000, immutable' });
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return send(res, 400, 'Endereço inválido.'); } // ex.: "GET http://[" derrubaria o processo
    // HSTS só quando a requisição chegou por HTTPS (direto ou pelo proxy); em http local não vale.
    if (auth.isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      // Para monitor externo (Uptime Kuma, UptimeRobot…): 503 se algum cliente atrasou ou mandou
      // backup corrompido. Público, então só diz quantos; os nomes aparecem no painel.
      if (url.pathname === '/status' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (store.waiting || store.displaced) return json(res, 503, { ok: false, problemas: 0 });
        const problemas = (await homeData()).clients.filter((c) => c.problem).length;
        return json(res, problemas ? 503 : 200, { ok: !problemas, problemas });
      }
      const font = /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(url.pathname);
      if (font && req.method === 'GET') return await sendFont(res, font[1]);
      if (url.pathname === HELPER_ROUTE && (req.method === 'GET' || req.method === 'HEAD')) {
        return send(res, 200, req.method === 'HEAD' ? '' : await fsp.readFile(HELPER_FILE), { 'Content-Type': 'text/javascript; charset=utf-8' });
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return await handlePanel(req, res, url);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : /inválid|não encontrado/i.test(err.message) ? 404 : 500;
      if (status === 500) console.error(err);
      if (res.headersSent) return res.destroy();
      if (url.pathname.startsWith('/api/')) return json(res, status, { error: err.message, ...(err.extra || {}) });
      return send(res, status, ui.errorPage(status, status === 500 ? 'Erro interno.' : err.message, langOf(req)));
    }
  });
  // Uploads de muitos GB levam horas: sem limite de tempo por requisição.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  return server;
}

async function resumeWork() {
  await resumePendingVerifications();
  await enqueuePendingMoves();
}

export async function start() {
  validateConfig();
  await store.init();
  await cleanupStaleUploads();
  await resumeWork();
  setInterval(() => {
    cleanupStaleUploads().catch((e) => console.error(e));
    enqueuePendingMoves().catch((e) => console.error(e));
    store.saveState();
  }, 3600_000).unref();
  const server = createServer();
  server.listen(config.port, () => console.log(`Silo ouvindo na porta ${config.port} (dados em ${config.dataDir})`));
  // No container o Node é o PID 1 e ignora SIGTERM sem handler: o deploy esperava 30 s e matava à força.
  // Sair na hora é seguro: os JSON são gravados com rename, uploads em pedaços retomam e a
  // verificação interrompida recomeça no próximo início.
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => {
      console.log(`[${sig}] encerrando`);
      server.close();
      server.closeAllConnections?.();
      setTimeout(() => process.exit(0), 200).unref();
    });
  }
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  start().catch((err) => { console.error(err.message); process.exit(1); });
}
