// Clientes ficam em DATA_DIR/clientes.json; backups ficam em DATA_DIR/backups/<cliente>/.
// Cada backup tem um arquivo irmão "<nome>.meta.json" com nome original, tamanho, status e sha256.
// Com bucket (S3_BUCKET), o arquivo sobe depois de verificado e sai do disco; o meta fica, com bucket: true.
// A lista (clientes e metas) também é copiada para o bucket em _silo/estado.json, para sobreviver à perda do disco.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import * as bucket from './s3.js';

export const dirs = {
  get backups() { return path.join(config.dataDir, 'backups'); },
  get tmp() { return path.join(config.dataDir, 'tmp'); },
  get clientsFile() { return path.join(config.dataDir, 'clientes.json'); },
  get idFile() { return path.join(config.dataDir, 'instalacao.json'); },
};

const META = '.meta.json';
const STATE_KEY = '_silo/estado.json'; // nenhum id de cliente tem "_", então não colide com os backups

// Há bucket, mas falta o clientes.json: nada é gravado nem recebido até escolherem no painel entre
// recuperar a lista e começar do zero.
export let waiting = false;

// Identificador desta instalação, no disco e na lista do bucket. Se o do bucket for outro, outro Silo
// assumiu: este para de gravar, apagar e receber. `displaced` guarda quando a lista do outro foi salva.
let installId = null;
export let displaced = null;

// Mutex simples: as operações que alteram estado rodam uma de cada vez.
let chain = Promise.resolve();
export function serialized(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

export async function init() {
  try {
    await fsp.mkdir(dirs.backups, { recursive: true });
    await fsp.mkdir(dirs.tmp, { recursive: true });
    waiting = false;
    if (!fs.existsSync(dirs.clientsFile)) {
      if (bucket.bucketEnabled()) waiting = true;
      else await writeJson(dirs.clientsFile, []);
    }
    displaced = null;
    if (!waiting && bucket.bucketEnabled()) {
      if (!fs.existsSync(dirs.idFile)) await writeJson(dirs.idFile, crypto.randomUUID());
      installId = await readJson(dirs.idFile);
    }
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      throw new Error(`Sem permissão para gravar em ${config.dataDir}. No Docker, o Silo roda como o usuário node (uid 1000): `
        + 'se o volume é uma pasta do servidor, rode "sudo chown -R 1000:1000 <pasta>".');
    }
    throw err;
  }
  saveState();
}

export async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

export async function writeJson(file, data) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  const giveUp = Date.now() + 10_000;
  for (let i = 1; ; i++) {
    try {
      return await fsp.rename(tmp, file);
    } catch (err) {
      // No Windows o rename falha (EPERM) se alguém está lendo o arquivo naquele instante: tenta de novo
      // por até 10 s, como o graceful-fs do npm.
      if (Date.now() > giveUp || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        await fsp.rm(tmp, { force: true });
        throw err;
      }
      await new Promise((r) => setTimeout(r, Math.min(10 * i, 100)));
    }
  }
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function newToken() {
  return `bk_${crypto.randomBytes(24).toString('base64url')}`;
}

// O token fica guardado criptografado (AES-256-GCM, chave derivada do SESSION_SECRET) para o
// painel poder mostrá-lo sempre. A validação continua pelo hash.
function tokenKey() {
  return crypto.createHash('sha256').update(`cofre-token:${config.sessionSecret}`).digest();
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function readToken(client) {
  try {
    const [iv, tag, data] = String(client.tokenEnc || '').split('.').map((p) => Buffer.from(p, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', tokenKey(), iv);
    decipher.setAuthTag(tag);
    const token = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    return hashToken(token) === client.tokenHash ? token : null;
  } catch {
    return null;
  }
}

function slugify(name) {
  return String(name)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'cliente';
}

export function parseKeep(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1 || n > 1000) throw new Error('A retenção precisa ser um número entre 1 e 1000.');
  return n;
}

// Horas sem backup válido até o cliente entrar em alerta. Vazio = usa o padrão (ALERT_HOURS).
export function parseAlertHours(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1 || n > 8760) throw new Error('O alerta precisa ser um número de horas entre 1 e 8760, ou vazio para o padrão.');
  return n;
}

function cleanName(value) {
  const name = String(value || '').trim().slice(0, 80);
  if (!name) throw new Error('Informe o nome do cliente.');
  return name;
}

// ---------- lista no bucket ----------

export let stateError = null; // último erro ao salvar a lista, para o painel avisar
let dirty = false;
let saving = null;

// Salva a lista em segundo plano, sem segurar quem chamou. Mudanças durante um envio viram um envio só
// depois dele. Se falhar, tenta de novo na próxima mudança, a cada hora e ao iniciar.
export function saveState() {
  if (waiting || !bucket.bucketEnabled()) return;
  dirty = true;
  saving ??= saveLoop();
}

async function saveLoop() {
  while (dirty) {
    dirty = false;
    try {
      await checkOwner();
      await bucket.putText(STATE_KEY, JSON.stringify({ owner: installId, ...await serialized(currentState) }));
      stateError = null;
    } catch (err) {
      stateError = err.message;
      console.error('[bucket] a lista de clientes não foi salva:', err.message);
      break;
    }
  }
  saving = null;
}

// Só entram backups que já estão no bucket: os que ainda estão no disco se perdem com ele, e um backup
// que não existe mais contaria como válido na retenção.
async function currentState() {
  const clients = await listClients();
  const backups = {};
  for (const c of clients) backups[c.id] = (await listBackups(c.id)).filter((b) => b.bucket);
  return { savedAt: new Date().toISOString(), clients, backups };
}

// null = o bucket respondeu que não existe lista. Qualquer outra falha é erro.
export async function readState() {
  const raw = await bucket.getText(STATE_KEY);
  if (raw === null) return null;
  let state;
  try { state = JSON.parse(raw); } catch { /* cai no erro abaixo */ }
  if (!Array.isArray(state?.clients) || !state.backups || !state.savedAt) throw new Error('A lista guardada no bucket está ilegível.');
  return state;
}

// Falha se outro Silo assumiu o bucket ou se não deu para conferir. Sem lista no bucket, ninguém assumiu ainda.
// shortcut: entre conferir e gravar há milissegundos em que o outro pode assumir; se o bucket passar a
// garantir gravação condicional (If-Match) em todos os provedores, trocar por ela.
export async function checkOwner() {
  if (waiting || !bucket.bucketEnabled()) return;
  const state = await readState();
  displaced = state && state.owner !== installId ? state.savedAt : null;
  if (displaced) throw new Error('Outro Silo assumiu este bucket.');
}

async function deleteFromBucket(key) {
  await checkOwner();
  await bucket.deleteObject(key);
}

// Esta instalação passa a ser a dona do bucket, com um identificador novo. O clientes.json vai por
// último: se algo falhar no meio, a pergunta volta.
async function takeOver({ clients, backups }) {
  const id = crypto.randomUUID();
  await bucket.putText(STATE_KEY, JSON.stringify({ owner: id, savedAt: new Date().toISOString(), clients, backups }));
  await writeJson(dirs.idFile, id);
  await writeJson(dirs.clientsFile, clients);
  installId = id;
  waiting = false;
}

export function recoverState() {
  return serialized(async () => {
    if (!waiting) return;
    const state = await readState();
    if (!state) throw new Error('Nenhuma lista no bucket.');
    for (const c of state.clients) {
      await fsp.mkdir(clientDir(c.id), { recursive: true });
      // Restos no disco: o que estava no bucket e saiu da lista já foi apagado de lá.
      for (const b of await listBackups(c.id)) if (b.bucket) await fsp.rm(backupPath(c.id, b.file) + META, { force: true });
      for (const { file, ...meta } of state.backups[c.id] || []) await writeMeta(c.id, file, meta);
    }
    await takeOver(state);
    console.log(`[lista] recuperada do bucket: ${state.clients.length} clientes`);
  });
}

export function startFromScratch() {
  return serialized(async () => {
    if (!waiting) return;
    const old = await bucket.getText(STATE_KEY);
    if (old !== null) await bucket.putText(`_silo/estado-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, old);
    await takeOver({ clients: [], backups: {} });
    console.log('[lista] começando do zero');
  });
}

// ---------- clientes ----------

async function writeClients(list) {
  await writeJson(dirs.clientsFile, list);
  saveState();
}

export async function listClients() {
  return readJson(dirs.clientsFile);
}

export async function getClient(id) {
  return (await listClients()).find((c) => c.id === id) || null;
}

export async function findClientByToken(token) {
  if (!token) return null;
  const wanted = Buffer.from(hashToken(token), 'hex');
  for (const c of await listClients()) {
    const have = Buffer.from(c.tokenHash, 'hex');
    if (have.length === wanted.length && crypto.timingSafeEqual(have, wanted)) return c;
  }
  return null;
}

export function createClient({ name, keep }) {
  return serialized(async () => {
    const list = await listClients();
    const clean = cleanName(name);
    const base = slugify(clean);
    let id = base;
    for (let i = 2; list.some((c) => c.id === id); i++) id = `${base}-${i}`;
    const token = newToken();
    const client = {
      id,
      name: clean,
      keep: parseKeep(keep),
      tokenHash: hashToken(token),
      tokenEnc: encryptToken(token),
      createdAt: new Date().toISOString(),
    };
    list.push(client);
    await writeClients(list);
    await fsp.mkdir(clientDir(id), { recursive: true });
    return { client, token };
  });
}

// alertHours: undefined não mexe; vazio ou null volta para o padrão.
export async function updateClient(id, { name, keep, alertHours }) {
  await serialized(async () => {
    const list = await listClients();
    const client = list.find((c) => c.id === id);
    if (!client) throw new Error('Cliente não encontrado.');
    client.name = cleanName(name);
    client.keep = parseKeep(keep);
    if (alertHours !== undefined) {
      const hours = parseAlertHours(alertHours);
      if (hours) client.alertHours = hours;
      else delete client.alertHours;
    }
    await writeClients(list);
  });
  await applyRetention(id);
}

export function regenerateToken(id) {
  return serialized(async () => {
    const list = await listClients();
    const client = list.find((c) => c.id === id);
    if (!client) throw new Error('Cliente não encontrado.');
    const token = newToken();
    client.tokenHash = hashToken(token);
    client.tokenEnc = encryptToken(token);
    await writeClients(list);
    return token;
  });
}

export function deleteClient(id) {
  return serialized(async () => {
    const list = await listClients();
    if (!list.some((c) => c.id === id)) throw new Error('Cliente não encontrado.');
    for (const b of await listBackups(id)) if (b.bucket) await deleteFromBucket(objectKey(id, b.file));
    await writeClients(list.filter((c) => c.id !== id));
    await fsp.rm(clientDir(id), { recursive: true, force: true });
  });
}

// ---------- backups ----------

export function clientDir(clientId) {
  if (!/^[a-z0-9-]+$/.test(clientId)) throw new Error('Cliente inválido.');
  return path.join(dirs.backups, clientId);
}

export function backupPath(clientId, file) {
  if (!/^[A-Za-z0-9._-]+$/.test(file) || file.endsWith(META) || file.startsWith('.')) {
    throw new Error('Arquivo inválido.');
  }
  return path.join(clientDir(clientId), file);
}

export function objectKey(clientId, file) {
  backupPath(clientId, file); // valida os nomes
  return `${clientId}/${file}`;
}

export async function readMeta(clientId, file) {
  return readJson(backupPath(clientId, file) + META);
}

export async function writeMeta(clientId, file, meta) {
  await writeJson(backupPath(clientId, file) + META, meta);
}

export async function listBackups(clientId) {
  let names;
  try {
    names = await fsp.readdir(clientDir(clientId));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  // Backups no bucket só têm o meta no disco.
  const files = new Set(names.filter((n) => !n.endsWith('.tmp')).map((n) => (n.endsWith(META) ? n.slice(0, -META.length) : n)));
  const out = [];
  for (const name of files) {
    try {
      const meta = await readMeta(clientId, name);
      out.push({ file: name, ...meta });
    } catch {
      // arquivo sem meta (não deveria acontecer): mostra o básico
      const st = await fsp.stat(path.join(clientDir(clientId), name)).catch(() => null);
      if (st?.isFile()) out.push({ file: name, originalName: name, size: st.size, createdAt: st.mtime.toISOString(), status: 'ok' });
    }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export async function deleteBackup(clientId, file) {
  const p = backupPath(clientId, file);
  const meta = await readJson(p + META).catch(() => null);
  if (meta?.bucket) await deleteFromBucket(objectKey(clientId, file));
  await fsp.rm(p, { force: true });
  await fsp.rm(p + META, { force: true });
  if (meta?.bucket) saveState();
}

// Mantém os últimos N backups válidos. Tudo que for mais antigo que o N-ésimo válido sai
// (inclusive os corrompidos). Backups ainda em verificação nunca são apagados.
// Se não houver N válidos, nenhum válido é apagado. Corrompidos também ficam limitados aos
// N mais recentes, para um sistema que só manda arquivo ruim não encher o disco.
// O que a retenção apagaria com `keep` (lista do mais novo para o mais antigo). Não apaga nada.
export function retentionPlan(all, keep) {
  const valid = all.filter((b) => b.status === 'ok');
  const cutoff = valid.length > keep ? valid[keep - 1].createdAt : '';
  const extraBad = new Set(all.filter((b) => b.status === 'corrompido').slice(keep).map((b) => b.file));
  return all.filter((b) => b.status !== 'verificando' && (b.createdAt < cutoff || extraBad.has(b.file)));
}

// Para a tela pedir confirmação antes de diminuir o "Manter os últimos".
export async function previewRetention(clientId, keep) {
  return retentionPlan(await listBackups(clientId), parseKeep(keep));
}

export function applyRetention(clientId) {
  return serialized(async () => {
    const client = await getClient(clientId);
    if (!client) return [];
    const removed = [];
    for (const b of retentionPlan(await listBackups(clientId), client.keep)) {
      await deleteBackup(clientId, b.file);
      removed.push(b.file);
    }
    if (removed.length) console.log(`[retenção] ${clientId}: apagados ${removed.join(', ')}`);
    return removed;
  });
}

// Sobe um backup já verificado para o bucket e tira do disco. Se o backup foi apagado enquanto subia,
// apaga também a cópia do bucket, para não sobrar arquivo sem dono.
export async function moveToBucket(clientId, file) {
  const p = backupPath(clientId, file);
  const meta = await readMeta(clientId, file);
  if (meta.bucket || !meta.sha256) return false;
  const { size } = await fsp.stat(p);
  await checkOwner();
  await bucket.putFile(objectKey(clientId, file), p, size, meta.sha256);
  return serialized(async () => {
    const current = await readMeta(clientId, file).catch(() => null);
    if (!current) {
      await deleteFromBucket(objectKey(clientId, file));
      return false;
    }
    current.bucket = true;
    await writeMeta(clientId, file, current);
    saveState();
    await fsp.rm(p, { force: true });
    return true;
  });
}

export async function diskUsage() {
  try {
    const s = await fsp.statfs(config.dataDir);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

// Problema de um cliente, para o alerta: o backup mais recente já verificado está corrompido,
// ou passou do limite sem backup válido (cliente novo conta desde a criação). O limite é o
// `alertHours` do cliente, se tiver, senão `defaultHours`.
export function clientProblem(client, backups, defaultHours, now = Date.now()) {
  const maxHours = client.alertHours || defaultHours;
  const checked = backups.find((b) => b.status !== 'verificando');
  if (checked?.status === 'corrompido') return 'último backup corrompido';
  const lastOk = backups.find((b) => b.status === 'ok');
  const since = Date.parse(lastOk?.createdAt || client.createdAt || '');
  if (!Number.isFinite(since) || now - since > maxHours * 3600_000) {
    return lastOk ? `sem backup válido há mais de ${maxHours} h` : `nenhum backup válido em ${maxHours} h`;
  }
  return null;
}
