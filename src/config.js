import path from 'node:path';
import crypto from 'node:crypto';

const MB = 1024 * 1024;
const PLACEHOLDER_PASSWORDS = new Set(['troque-esta-senha', 'admin', 'senha', 'password', '123456']);
const truthy = (v) => /^(1|true|sim|yes)$/i.test(String(v || '').trim());

export const config = {
  port: Number(process.env.PORT || 3000),
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  chunkSize: Math.max(1, Number(process.env.CHUNK_SIZE_MB) || 16) * MB,
  staleUploadHours: Math.max(1, Number(process.env.STALE_UPLOAD_HOURS) || 48),
  timezone: process.env.TIMEZONE || 'America/Sao_Paulo',
  // Horas sem backup válido até o cliente entrar em alerta (cada cliente pode ter o seu).
  alertHours: Math.max(1, Number(process.env.ALERT_HOURS) || 26),
  // Libera GET /api/admin/resumo (só leitura) para painéis externos. Vazio = a rota não existe.
  statusToken: process.env.STATUS_TOKEN || '',
  // Endereço público do Silo (ex.: https://backups.seudominio.com), usado no prompt e nos exemplos.
  // Sem ele, o endereço é deduzido dos cabeçalhos da requisição.
  publicUrl: String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  // Só confie no X-Forwarded-For quando houver um proxy na frente (Traefik, Caddy, Nginx).
  trustProxy: truthy(process.env.TRUST_PROXY),
  // Bucket compatível com S3 para guardar os backups fora do disco. Sem S3_BUCKET, tudo fica no disco.
  s3: {
    endpoint: String(process.env.S3_ENDPOINT || '').trim(),
    region: process.env.S3_REGION || 'us-east-1',
    bucket: process.env.S3_BUCKET || '',
    accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
  },
  production: process.env.NODE_ENV === 'production',
  sessionDays: 7,
};

export function validateConfig() {
  if (!config.adminPassword) {
    throw new Error('Defina a variável ADMIN_PASSWORD (senha do painel).');
  }
  if (PLACEHOLDER_PASSWORDS.has(config.adminPassword.toLowerCase())) {
    throw new Error('ADMIN_PASSWORD ainda está com um valor de exemplo. Escolha uma senha de verdade.');
  }
  if (config.adminPassword.length < 12) {
    if (config.production) throw new Error('ADMIN_PASSWORD precisa ter pelo menos 12 caracteres.');
    console.warn('[aviso] ADMIN_PASSWORD tem menos de 12 caracteres. Em produção (NODE_ENV=production) o Silo não inicia assim.');
  }
  if (config.publicUrl && !/^https?:\/\/[^/]+/.test(config.publicUrl)) {
    throw new Error('PUBLIC_URL precisa começar com https:// (ex.: https://backups.seudominio.com).');
  }
  const s3 = config.s3;
  if ((s3.bucket || s3.endpoint) && !(s3.bucket && /^https?:\/\/[^/]+/.test(s3.endpoint) && s3.accessKeyId && s3.secretAccessKey)) {
    throw new Error('Para usar o bucket, defina S3_ENDPOINT (https://...), S3_BUCKET, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY.');
  }
  if (!config.sessionSecret) {
    const gen = `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`;
    if (config.production) throw new Error(`Defina a variável SESSION_SECRET. Gere uma com: ${gen}`);
    config.sessionSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[aviso] SESSION_SECRET não definido: usando um aleatório. Os logins caem e os tokens somem do painel a cada reinício.');
  }
}
