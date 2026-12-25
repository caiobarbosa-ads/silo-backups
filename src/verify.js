// Calcula o sha256 de cada backup recebido (um por vez, para não disputar disco),
// compara com o hash enviado pelo sistema (se houver), sobe para o bucket (se houver) e só então
// aplica a retenção.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { applyRetention, backupPath, listBackups, listClients, moveToBucket, readMeta, waiting, writeMeta } from './store.js';
import { bucketEnabled } from './s3.js';

const queue = [];
const queued = new Set();
let running = false;

export function enqueueVerify(clientId, file, onlyMove = false) {
  if (queued.has(`${clientId}/${file}`)) return;
  queued.add(`${clientId}/${file}`);
  queue.push({ clientId, file, onlyMove });
  if (!running) run();
}

export function verifyIdle() {
  return !running && queue.length === 0;
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

async function run() {
  running = true;
  while (queue.length) {
    const { clientId, file, onlyMove } = queue.shift();
    try {
      if (onlyMove) {
        await moveToBucket(clientId, file).catch(logMoveError(clientId, file));
        continue;
      }
      const meta = await readMeta(clientId, file);
      const sha256 = await sha256File(backupPath(clientId, file));
      const ok = !meta.expectedSha256 || meta.expectedSha256.toLowerCase() === sha256;
      meta.sha256 = sha256;
      meta.status = ok ? 'ok' : 'corrompido';
      meta.verifiedAt = new Date().toISOString();
      await writeMeta(clientId, file, meta);
      console.log(`[verificação] ${clientId}/${file}: ${meta.status}`);
      if (bucketEnabled()) await moveToBucket(clientId, file).catch(logMoveError(clientId, file));
      await applyRetention(clientId);
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[verificação] erro em ${clientId}/${file}:`, err.message);
    } finally {
      queued.delete(`${clientId}/${file}`);
    }
  }
  running = false;
}

// Se o bucket falhar, o backup continua no disco e a próxima rodada (de hora em hora) tenta de novo.
const logMoveError = (clientId, file) => (err) => {
  if (err.code !== 'ENOENT') console.error(`[bucket] ${clientId}/${file} ficou no disco:`, err.message);
};

// Sobe para o bucket os backups verificados que ainda estão no disco (os antigos, ao ligar o bucket,
// e os que falharam antes).
export async function enqueuePendingMoves() {
  if (!bucketEnabled() || waiting) return;
  for (const c of await listClients()) {
    for (const b of await listBackups(c.id)) {
      if (!b.bucket && b.sha256 && b.status !== 'verificando') enqueueVerify(c.id, b.file, true);
    }
  }
}

// Ao iniciar, retoma backups que ficaram "verificando" porque o processo reiniciou.
export async function resumePendingVerifications() {
  if (waiting) return;
  for (const c of await listClients()) {
    for (const b of await listBackups(c.id)) {
      if (b.status === 'verificando') enqueueVerify(c.id, b.file);
    }
  }
}
