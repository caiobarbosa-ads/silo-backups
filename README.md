# Silo

**English** · [Português](README.pt-BR.md) · [Español](README.es.md)

[![Tests](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Silo dashboard with the client list, alerts and disk usage](docs/img/en/painel.png)

A small, self-hosted dashboard that receives the backup files of your systems and keeps **the last N of each one**. When a new valid backup arrives, the oldest ones beyond N are deleted automatically.

Made for people running a few systems (on a VPS, Coolify, EasyPanel, Vercel with cron…) who want one simple place of their own to keep backups, without depending on Google Drive or a paid service. If you want, backups can live in an S3 bucket instead of the disk.

> **The panel speaks English, Portuguese and Spanish.** It follows the browser language, and the footer has a switcher. The prompt for agents comes in the same language. Silo was called "Cofre de Backups" up to v1.2.3.

- **Zero dependencies**: plain Node, no database and no build step. Clients live in a JSON file and backups on disk.
- **No size limit**: uploads go in chunks and resume where they stopped if the connection drops. Already used with backups of several GB.
- **Integrity checked**: Silo computes the sha256 of each backup and compares it with the one the system sent. A corrupted backup does not count toward retention, so it never pushes out the good ones.
- **Safe retention**: valid backups are never deleted until there are N valid ones. Corrupted ones are also capped at the N most recent, so a broken system cannot fill the disk. Lowering N shows which backups will go and asks for confirmation.
- **Late-backup alerts**: if a system goes past its deadline without a valid backup, or sends a corrupted one, it shows as **Overdue** or **Corrupted** in the dashboard and the `/status` route answers 503 for your monitor (Uptime Kuma, UptimeRobot…).
- **One token per system**: each client uploads with its own token and only sees its own uploads.
- **Ready-made prompt for AI agents**: each client page has a prompt to paste into Claude Code, Codex or similar, opened in the system's project. The agent implements generating, sending and scheduling the backup.

## How it works

```
 your system ──(makes the backup)──> enviar-backup.mjs ──HTTPS, in chunks──> Silo
                                                                                  │
                                                       checks the sha256, keeps the last N
                                                       and deletes the oldest
```

1. You run Silo on a server and create a **client** for each system in the dashboard.
2. Each client gets a **token**. The system uses that token to send its files.
3. Silo checks each file and applies retention. You follow everything and download backups from the dashboard.

Silo **does not make** the backup: it receives the file your system made (a `pg_dump`, a `.tar.gz` with uploads etc.). The prompt on the client page guides the agent to build that part too.

> **Where to install:** preferably on a different machine from the one running your systems. A backup kept on the same server protects against a database mistake, but not against losing the whole server.

## Installation

You need a server with Docker (or Node 22+) and disk space for `N × backup size × number of systems`. Disk usage shows at the top of the dashboard.

First, generate the `SESSION_SECRET` (a long random string). Any machine with Node will do:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Without Node, use `openssl rand -hex 32`.

### Option 1: Docker Compose

```bash
git clone https://github.com/caiobarbosa-ads/silo-backups.git silo-backups
cd silo-backups
cp .env.example .env
```

Edit `.env` and fill in `ADMIN_PASSWORD` (at least 12 characters) and `SESSION_SECRET`. Then start Silo:

```bash
docker compose up -d --build
docker compose logs -f   # should show "Silo ouvindo na porta 3000"
```

The dashboard opens at `http://localhost:3000`. The port is bound to `127.0.0.1` on purpose, so the dashboard is not exposed to the internet without HTTPS. To reach it from outside, see [Publishing with HTTPS](#publishing-with-https).

To try it on a VPS before setting up the domain, open an SSH tunnel from your computer (`ssh -L 3000:localhost:3000 user@your-vps`) and go to `http://localhost:3000`.

### Option 2: Coolify, EasyPanel or similar

1. Create an application pointing to this repository (or your fork), built from the **Dockerfile**.
2. Mount a **persistent volume at `/data`**. Without it, backups vanish on every deploy. Prefer a volume managed by the platform (named volume). If you use a server folder (bind mount), give ownership to the container user: `sudo chown -R 1000:1000 /path/to/folder`.
3. Set the environment variables:
   - `ADMIN_PASSWORD` and `SESSION_SECRET` (required);
   - `TRUST_PROXY=1`, because the platform already puts a proxy in front;
   - `PUBLIC_URL=https://backups.yourdomain.com`, with the address you will use.
4. Point a domain with HTTPS to port `3000`. The platform handles the certificate.
5. Deploy and follow the [first steps](#first-steps).

### Option 3: Without Docker

With Node 22 or newer, on Linux, macOS or Windows:

```bash
cp .env.example .env      # on Windows: copy .env.example .env
# edit .env: ADMIN_PASSWORD and SESSION_SECRET
node --env-file=.env src/server.js
```

Data goes to `./data`. To run it as a service, use systemd, pm2 or your system's scheduler.

## Publishing with HTTPS

**Do not expose Silo without HTTPS**: the dashboard password and the tokens travel in every request. Put a proxy in front and set `TRUST_PROXY=1` and `PUBLIC_URL` in `.env`.

The proxy must accept bodies of at least 16 MB (the size of each chunk) and forward the `X-Forwarded-Proto` header.

**Caddy** (gets the certificate by itself):

```
backups.yourdomain.com {
    reverse_proxy 127.0.0.1:3000
}
```

**Nginx** (the certificate is up to you, with certbot for example):

```nginx
server {
    listen 443 ssl;
    server_name backups.yourdomain.com;
    # ssl_certificate ... ; ssl_certificate_key ... ;

    client_max_body_size 0;          # the 1 MB default would block upload chunks
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

Coolify and EasyPanel already do this with their Traefik. Just remember that Coolify's Traefik cuts requests that take longer than 60 s: that is why chunks are 16 MB.

## First steps

1. Open the dashboard and sign in with `ADMIN_PASSWORD`.
2. In **Novo cliente** (new client), name the system (e.g. "Online store") and choose how many backups to keep.
3. On the client page, the **Conectar o sistema** (connect the system) section shows the token and a ready-made prompt. Copy the prompt and paste it into the AI agent opened in the system's project. Or do it by hand, as explained in [Connecting a system](#connecting-a-system).
4. Test the connection: `curl -H "Authorization: Bearer <token>" https://backups.yourdomain.com/api/ping`.
5. After the first upload, check that the backup shows as **Válido** (valid) in the dashboard.

![Client page with the ready-made prompt and the token](docs/img/en/cliente.png)

> The prompt carries the token in plain text. When you paste it into the agent, the token goes to the AI provider. If that bothers you, delete the token line before pasting and set `BACKUP_TOKEN` directly in the system's environment.

## Connecting a system

The easiest way is the `cliente/enviar-backup.mjs` helper (no dependencies, Node 18+). Silo itself serves the file at `/cliente/enviar-backup.mjs`:

```bash
curl -o enviar-backup.mjs https://backups.yourdomain.com/cliente/enviar-backup.mjs
BACKUP_URL=https://backups.yourdomain.com BACKUP_TOKEN=bk_... node enviar-backup.mjs /path/backup.dump
```

Or from code:

```js
import { enviarBackup } from './enviar-backup.mjs';

await enviarBackup('/path/backup.dump', {
  url: process.env.BACKUP_URL,
  token: process.env.BACKUP_TOKEN,
  nome: 'database.dump', // optional: name shown in the dashboard
});
```

The helper sends in chunks, retries with growing waits when the network or Silo fails, and checks the sha256 at the end. Keep `BACKUP_URL` and `BACKUP_TOKEN` in environment variables, never in code.

To schedule it, use what the system's platform offers: the server's cron, a Coolify scheduled task, an endpoint called by [cron-job.org](https://cron-job.org) etc.

Systems in other languages can follow the [API](#api) protocol directly. The prompt on the client page has the step by step.

**Quick test** with small files, in a single request:

```bash
curl -T backup.dump -H "Authorization: Bearer bk_..." "https://backups.yourdomain.com/api/upload?filename=backup.dump"
```

Use this only for files that upload in less than 1 minute, because proxies like Traefik cut long requests.

> **Tip:** if the system runs on the same server as Silo, use the container's internal address (Docker network) as `BACKUP_URL`. It is faster and skips the proxy.

## Alerts and monitoring

Each client has a deadline: if it goes `ALERT_HOURS` hours (default 26, one day plus some slack) without a valid backup, or if the last checked backup is corrupted, the client is in alert. It shows in red, as **Overdue** or **Corrupted**, in the list and in a notice at the top of the dashboard. A new client counts the deadline from its creation.

The deadline can differ per client: on its page, under **Configuração**, fill in **Alertar após (horas)** (alert after, in hours). Use it for systems that may go days without sending, like a computer that is off on weekends. Leave it empty to go back to the default.

To be notified outside the dashboard, point an uptime monitor to `https://backups.yourdomain.com/status`. The route is public and answers:

- `200 {"ok":true,"problemas":0}` when everything is up to date;
- `503 {"ok":false,"problemas":2}` when some client is in alert.

It only reports the count; names stay in the dashboard.

Want to build your own dashboard? Set `STATUS_TOKEN` and call `GET /api/admin/resumo` with `Authorization: Bearer <STATUS_TOKEN>`. The answer has, per client, the last backup, the last valid one, the total size and the problem, if any. This token is read-only: it cannot upload, download or delete anything. Without `STATUS_TOKEN`, the route does not exist.

The dashboard also works on phones:

<img src="docs/img/en/celular.png" alt="Silo dashboard on a phone" width="300">

## Restoring a backup

From the dashboard: open the client and click **Baixar** (download). The file comes out exactly as the system sent it, with the original name. The restore itself depends on the system (for example, `pg_restore` for a `pg_dump -Fc`).

Straight from disk, if the dashboard is down, the files are in `DATA_DIR/backups/<client>/`. With Docker Compose, copy them from inside the container:

```bash
docker compose cp cofre:/data/backups ./copied-backups
```

## Updating

```bash
git pull
docker compose up -d --build
```

On Coolify or EasyPanel, deploy again. Data lives in the volume and is not affected.

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `ADMIN_PASSWORD` | (required) | Dashboard password, at least 12 characters in production. Changing it signs out every open session. |
| `SESSION_SECRET` | (required in Docker) | Signs the login and protects the stored tokens. Outside Docker, without it, Silo uses a random value: the login drops and tokens disappear from the dashboard on every restart. |
| `PUBLIC_URL` | taken from the request | Public address of Silo, used in the prompt and examples. Recommended in production. |
| `TRUST_PROXY` | off | Turn on (`1`) behind a proxy, so the login attempt limit uses the real IP. Without a proxy, leave it off. |
| `CHUNK_SIZE_MB` | `16` | Size of each upload chunk. Each chunk must upload before the proxy's time limit. |
| `STALE_UPLOAD_HOURS` | `48` | Uploads idle for longer than this are discarded. |
| `ALERT_HOURS` | `26` | Hours without a valid backup until the client is in alert. Each client can have its own deadline. |
| `STATUS_TOKEN` | (empty) | Enables `GET /api/admin/resumo`, read-only. Empty, the route does not exist. |
| `TIMEZONE` | `America/Sao_Paulo` | Time zone of the dates shown in the dashboard. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | (empty) | Keeps backups in an S3-compatible bucket (AWS, Oracle, Cloudflare R2, Backblaze B2, MinIO) instead of the disk. See [Backups in a bucket](#backups-in-a-bucket). |
| `S3_REGION` | `us-east-1` | Bucket region. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where clients and backups are kept. |
| `PORT` | `3000` | HTTP port. With Docker Compose, change the port in the `docker-compose.yml` mapping. |

## API

All routes use the `Authorization: Bearer <client token>` header.

| Method | Route | What it does |
|---|---|---|
| GET | `/api/ping` | Tests the token. Returns `{ ok, client, keep, chunkSize }`. |
| POST | `/api/uploads` | Starts an upload `{ filename, size, sha256? }` and returns `{ id, offset, size, chunkSize }`. |
| PUT | `/api/uploads/:id?offset=N` | Sends bytes from N (raw body, `application/octet-stream`) and returns `{ id, offset, size }`. |
| GET | `/api/uploads/:id` | How far Silo has received, to resume: `{ id, offset, size, chunkSize }`. |
| POST | `/api/uploads/:id/complete` | Completes `{ sha256? }` and returns `{ file, size, status }`. The backup enters as "verificando" (checking) and becomes "válido" or "corrompido" (corrupted). After that, the `id` no longer exists (404). |
| PUT or POST | `/api/upload?filename=x&sha256=y` | Direct upload in a single request. |

Two routes do not use the client token:

| Method | Route | What it does |
|---|---|---|
| GET or HEAD | `/status` | Public. `200` if everyone is up to date, `503` if some client is in alert. Returns `{ ok, problemas }`. |
| GET | `/api/admin/resumo` | With `Authorization: Bearer <STATUS_TOKEN>`. Summary of all clients, read-only. |

| Code | When |
|---|---|
| `400` | Missing `size`, invalid sha256 or JSON, chunk past the declared size |
| `401` | Invalid token |
| `404` | Upload not found (wrong id, another client's, already completed or discarded for inactivity) |
| `409` | Wrong offset (the body has `{ offset }` with the right position), chunk already in progress, or incomplete upload on completion |
| `413` | JSON body over 64 KB. If it shows up while sending chunks, the proxy is the one refusing (see Nginx above) |
| `503` | Silo has no client list and is waiting for the choice in the dashboard, or another Silo took over the bucket (see [If the server is lost](#if-the-server-is-lost)). Try again later |
| `507` | Silo disk is out of space |

## On-disk layout

```
DATA_DIR/clientes.json                                clients, retention, hash and encrypted token
DATA_DIR/instalacao.json                              this installation's identifier (only with a bucket)
DATA_DIR/backups/<client>/<date>_<xxxx>__<name>       the backups
DATA_DIR/backups/<client>/<...>.meta.json             original name, size, status and sha256
DATA_DIR/tmp/<id>.part and <id>.json                  uploads in progress
```

### Backups in a bucket

With the `S3_*` variables set, each backup arrives on disk as usual, is verified and then uploaded to the bucket, under `<client>/<file>`. After that it leaves the disk: `DATA_DIR` keeps only `clientes.json` and the `.meta.json` files. The upload signs the sha256 checked during verification, so the bucket refuses the file if a single byte changes on the way. Retention and the delete button remove it from the bucket, and dashboard downloads come from the bucket.

When you turn the bucket on, backups already on disk are uploaded automatically, one at a time. If the bucket fails, the backup stays on disk and Silo retries every hour. The disk still needs room for the largest backup, since it passes through there before uploading. Use a key that can only reach this bucket. On AWS it needs `s3:PutObject`, `s3:GetObject` and `s3:DeleteObject`; `s3:ListBucket` is optional (without it, Silo writes, reads and deletes a small test file in `_silo/` to tell whether the client list exists). Uploads are a single request, accepted up to 5 GB on AWS and up to 50 GB on Oracle.

#### If the server is lost

With the bucket on, Silo also keeps its own list (clients, tokens as hash and encrypted, and the details of each backup already in the bucket) in `_silo/estado.json`, and updates it on every change. If saving fails, the dashboard warns you and Silo retries every hour.

On a new server, use the same `S3_*` variables and the same `SESSION_SECRET` and open the dashboard. Without `clientes.json` on disk, Silo asks:

- **Recover the list**: shows how many systems it has and when it was saved. The systems go back to sending with the same tokens.
- **Start from scratch**: opens empty and keeps the old list in the bucket as `_silo/estado-<date>.json`.

Until you choose, Silo writes nothing to the bucket, answers `503` to uploads (the helper retries for a few minutes) and `/status` answers `503` too. A new install with a bucket goes through the same screen.

Each installation has its own identifier, in `DATA_DIR/instalacao.json` and in the list in the bucket. Choosing either option makes the new installation take over the bucket. If an old Silo is still running, it notices before writing, deleting or receiving a backup, stops on its own, answers `503` and warns you in the dashboard. Copying the whole `DATA_DIR` copies the identifier too: don't run two copies at the same time.

Without a bucket, back up Silo itself by copying `DATA_DIR`. Either way, keep the `SESSION_SECRET`: without the same secret, tokens keep working but no longer show in the dashboard.

## Security

- The dashboard has a single password (`ADMIN_PASSWORD`), limited to 10 wrong attempts per IP every 15 minutes.
- Tokens are checked by their sha256 hash. An encrypted copy (AES-256-GCM, key derived from `SESSION_SECRET`) is kept so the dashboard can show the token again.
- Dashboard forms refuse submissions from other sites, and pages cannot be opened inside iframes.
- The dashboard sends a strict Content-Security-Policy: only the dashboard's own script runs (allowed by its hash) and nothing loads from outside. Behind HTTPS, it also sends HSTS.
- Backups are stored as they arrive. If they hold sensitive data, **encrypt the file before sending** (for example with `age` or `gpg`). That way, not even someone with access to Silo's server can read it.
- The `/cliente/enviar-backup.mjs` helper is public on purpose: it holds no secret.
- Found a security issue? Do not open a public issue: use GitHub's [private vulnerability reporting](https://github.com/caiobarbosa-ads/silo-backups/security/advisories/new).

## Development

```bash
ADMIN_PASSWORD=test-password npm run dev   # http://localhost:3000, data in ./data
npm test       # fast tests
npm run e2e    # end to end: real server, 32 MB upload, crash mid-upload and retention
npm run carga  # 15 systems at once over a dropping connection, plus a 1 GB file
```

`npm run navegadores` drives the panel in Chromium, Firefox and WebKit (Safari's engine) and checks accessibility. It needs Playwright, which is not a project dependency: `npm i --no-save playwright axe-core && npx playwright install`.

In PowerShell: `$env:ADMIN_PASSWORD="test-password"; npm run dev`.

The code lives in `src/`: `server.js` (routes), `uploads.js` (chunked upload), `verify.js` (sha256 and retention), `store.js` (clients and disk), `ui.js` (server-rendered screens, no framework) and `i18n.js` (English and Spanish translations; the Portuguese text is the key). The README images come from `npm run screenshots`, which uses sample data and needs Chrome. On every push and pull request, GitHub Actions runs the tests and the end-to-end check on Linux and Windows (Node 22 and 24), starts Docker Compose as described on this page and repeats the end-to-end check inside the Docker image and behind Caddy, Nginx and Traefik over HTTPS, using the configs on this page. It also runs the load test and the three browsers. Contributions are welcome: open an issue or a pull request.

## License

[MIT](LICENSE). The fonts in `src/fonts/` use the SIL Open Font License: [Inter Tight](src/fonts/OFL-InterTight.txt) and [IBM Plex Mono](src/fonts/OFL-IBMPlex.txt). Icons are from [Lucide](https://lucide.dev) (ISC license).
