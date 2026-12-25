# Silo

[English](README.md) · [Português](README.pt-BR.md) · **Español**

[![Pruebas](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml)
[![Licencia MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)

![Panel de Silo con la lista de clientes, alertas y uso del disco](docs/img/es/painel.png)

Un panel pequeño y autoalojado que recibe los archivos de backup de tus sistemas y guarda **los últimos N de cada uno**. Cuando llega un backup nuevo y válido, los más antiguos que pasan de N se borran solos.

Hecho para quien tiene algunos sistemas funcionando (en un VPS, Coolify, EasyPanel, Vercel con cron…) y quiere un lugar único, simple y propio para guardar los backups, sin depender de Google Drive ni de un servicio de pago. Si quieres, los backups pueden quedar en un bucket S3 en lugar del disco.

> **El panel está en español, inglés y portugués.** Sigue el idioma del navegador y tiene un selector en el pie de página. El prompt para agentes sale en el mismo idioma. Silo se llamaba "Cofre de Backups" hasta la v1.2.3.

- **Cero dependencias**: Node puro, sin base de datos y sin build. Los clientes quedan en un JSON y los backups en el disco.
- **Sin límite de tamaño**: la subida va en partes y continúa donde se detuvo si la conexión se cae. Ya se usó con backups de varios GB.
- **Integridad verificada**: Silo calcula el sha256 de cada backup y lo compara con el que envió el sistema. Un backup corrupto no cuenta para la retención, así que nunca desplaza a los buenos.
- **Retención segura**: nunca borra backups válidos mientras no haya N válidos. Los corruptos también se limitan a los N más recientes, para que un sistema con problemas no llene el disco. Bajar el N muestra qué backups se irán y pide confirmación.
- **Alertas de retraso**: si un sistema pasa el plazo sin enviar un backup válido, o envía uno corrupto, aparece como **Atrasado** o **Dañado** en el panel y la ruta `/status` responde 503 para tu monitor (Uptime Kuma, UptimeRobot…).
- **Un token por sistema**: cada cliente envía con su propio token y solo ve sus propias subidas.
- **Prompt listo para agentes de IA**: la página de cada cliente trae un prompt para pegar en Claude Code, Codex o similar, abierto en el proyecto del sistema. El agente implementa la generación, el envío y la programación del backup.

## Cómo funciona

```
 tu sistema ──(genera el backup)──> enviar-backup.mjs ──HTTPS, en partes──> Silo
                                                                                 │
                                                      verifica el sha256, guarda los últimos N
                                                      y borra los más antiguos
```

1. Instalas Silo en un servidor y creas un **cliente** para cada sistema en el panel.
2. Cada cliente recibe un **token**. El sistema usa ese token para enviar los archivos.
3. Silo verifica cada archivo y aplica la retención. Sigues todo y descargas los backups desde el panel.

Silo **no genera** el backup: recibe el archivo que generó tu sistema (un `pg_dump`, un `.tar.gz` con los archivos subidos etc.). El prompt de la página del cliente orienta al agente para crear esa parte también.

> **Dónde instalarlo:** de preferencia en una máquina distinta de la que ejecuta tus sistemas. Un backup guardado en el mismo servidor protege contra un error en la base de datos, pero no contra la pérdida del servidor entero.

## Instalación

Necesitas un servidor con Docker (o Node 22+) y espacio en disco para `N × tamaño del backup × número de sistemas`. El uso del disco aparece arriba en el panel.

Antes de nada, genera el `SESSION_SECRET` (un texto aleatorio y largo). Sirve cualquier máquina con Node:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Sin Node, usa `openssl rand -hex 32`.

### Opción 1: Docker Compose

```bash
git clone https://github.com/caiobarbosa-ads/silo-backups.git silo-backups
cd silo-backups
cp .env.example .env
```

Edita el `.env` y completa `ADMIN_PASSWORD` (al menos 12 caracteres) y `SESSION_SECRET`. Después levanta Silo:

```bash
docker compose up -d --build
docker compose logs -f   # debe aparecer "Silo ouvindo na porta 3000"
```

El panel abre en `http://localhost:3000`. El puerto queda atado a `127.0.0.1` a propósito, para que el panel no quede expuesto en internet sin HTTPS. Para acceder desde fuera, sigue [Publicar con HTTPS](#publicar-con-https).

Para probar en un VPS antes de configurar el dominio, abre un túnel SSH desde tu computadora (`ssh -L 3000:localhost:3000 usuario@tu-vps`) y entra en `http://localhost:3000`.

### Opción 2: Coolify, EasyPanel o similar

1. Crea una aplicación que apunte a este repositorio (o a tu fork), con build por **Dockerfile**.
2. Monta un **volumen persistente en `/data`**. Sin él, los backups desaparecen en cada deploy. Prefiere un volumen gestionado por la plataforma (volumen con nombre). Si usas una carpeta del servidor (bind mount), dale la propiedad al usuario del contenedor: `sudo chown -R 1000:1000 /ruta/de/la/carpeta`.
3. Define las variables de entorno:
   - `ADMIN_PASSWORD` y `SESSION_SECRET` (obligatorias);
   - `TRUST_PROXY=1`, porque la plataforma ya pone un proxy delante;
   - `PUBLIC_URL=https://backups.tudominio.com`, con la dirección que vas a usar.
4. Apunta un dominio con HTTPS al puerto `3000`. La plataforma se encarga del certificado.
5. Haz el deploy y sigue los [primeros pasos](#primeros-pasos).

### Opción 3: Sin Docker

Con Node 22 o más nuevo, en Linux, macOS o Windows:

```bash
cp .env.example .env      # en Windows: copy .env.example .env
# edita el .env: ADMIN_PASSWORD y SESSION_SECRET
node --env-file=.env src/server.js
```

Los datos quedan en `./data`. Para ejecutarlo como servicio, usa systemd, pm2 o el programador de tareas de tu sistema.

## Publicar con HTTPS

**No expongas Silo sin HTTPS**: la contraseña del panel y los tokens viajan en todas las peticiones. Pon un proxy delante y define `TRUST_PROXY=1` y `PUBLIC_URL` en el `.env`.

El proxy debe aceptar cuerpos de al menos 16 MB (el tamaño de cada parte) y reenviar la cabecera `X-Forwarded-Proto`.

**Caddy** (genera el certificado solo):

```
backups.tudominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

**Nginx** (el certificado corre por tu cuenta, con certbot por ejemplo):

```nginx
server {
    listen 443 ssl;
    server_name backups.tudominio.com;
    # ssl_certificate ... ; ssl_certificate_key ... ;

    client_max_body_size 0;          # el valor por defecto de 1 MB bloquearía las partes de la subida
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

Coolify y EasyPanel ya lo hacen con su Traefik. Solo recuerda que el Traefik de Coolify corta las peticiones que tardan más de 60 s: por eso las partes son de 16 MB.

## Primeros pasos

1. Abre el panel y entra con la `ADMIN_PASSWORD`.
2. En **Novo cliente** (nuevo cliente), ponle nombre al sistema (ej.: "Tienda online") y elige cuántos backups guardar.
3. En la página del cliente, la sección **Conectar o sistema** (conectar el sistema) muestra el token y un prompt listo. Copia el prompt y pégalo en el agente de IA abierto en el proyecto del sistema. O hazlo a mano, como se explica en [Conectar un sistema](#conectar-un-sistema).
4. Prueba la conexión: `curl -H "Authorization: Bearer <token>" https://backups.tudominio.com/api/ping`.
5. Después del primer envío, comprueba que el backup aparece como **Válido** en el panel.

![Página de un cliente con el prompt listo y el token](docs/img/es/cliente.png)

> El prompt lleva el token en texto. Al pegarlo en el agente, el token va al proveedor de la IA. Si eso te molesta, borra la línea del token antes de pegar y configura `BACKUP_TOKEN` directamente en el entorno del sistema.

## Conectar un sistema

La forma más fácil es el helper `cliente/enviar-backup.mjs` (sin dependencias, Node 18+). El propio Silo sirve el archivo en `/cliente/enviar-backup.mjs`:

```bash
curl -o enviar-backup.mjs https://backups.tudominio.com/cliente/enviar-backup.mjs
BACKUP_URL=https://backups.tudominio.com BACKUP_TOKEN=bk_... node enviar-backup.mjs /ruta/backup.dump
```

O dentro del código:

```js
import { enviarBackup } from './enviar-backup.mjs';

await enviarBackup('/ruta/backup.dump', {
  url: process.env.BACKUP_URL,
  token: process.env.BACKUP_TOKEN,
  nome: 'base.dump', // opcional: nombre que aparece en el panel
});
```

El helper envía en partes, reintenta con esperas crecientes cuando fallan la red o Silo y verifica el sha256 al final. Guarda `BACKUP_URL` y `BACKUP_TOKEN` en variables de entorno, nunca en el código.

Para programarlo, usa lo que ofrezca la plataforma del sistema: el cron del servidor, una tarea programada de Coolify, un endpoint llamado por [cron-job.org](https://cron-job.org) etc.

Los sistemas en otros lenguajes pueden seguir el protocolo de la [API](#api) directamente. El prompt de la página del cliente trae el paso a paso.

**Prueba rápida** con archivos pequeños, en una sola petición:

```bash
curl -T backup.dump -H "Authorization: Bearer bk_..." "https://backups.tudominio.com/api/upload?filename=backup.dump"
```

Úsalo solo para archivos que suben en menos de 1 minuto, porque proxies como Traefik cortan las peticiones largas.

> **Consejo:** si el sistema corre en el mismo servidor que Silo, usa la dirección interna del contenedor (red Docker) como `BACKUP_URL`. Es más rápido y no pasa por el proxy.

## Alertas y monitoreo

Cada cliente tiene un plazo: si pasan `ALERT_HOURS` horas (por defecto 26, un día y un margen) sin backup válido, o si el último backup verificado sale corrupto, el cliente entra en alerta. Aparece en rojo, como **Atrasado** o **Dañado**, en la lista y en un aviso arriba en el panel. Un cliente nuevo cuenta el plazo desde su creación.

El plazo puede ser distinto por cliente: en su página, en **Configuração**, completa **Alertar após (horas)** (alertar después de, en horas). Úsalo para sistemas que pueden pasar días sin enviar, como una computadora apagada el fin de semana. Vacío vuelve al valor por defecto.

Para recibir avisos fuera del panel, apunta un monitor de disponibilidad a `https://backups.tudominio.com/status`. La ruta es pública y responde:

- `200 {"ok":true,"problemas":0}` cuando todo está al día;
- `503 {"ok":false,"problemas":2}` cuando algún cliente está en alerta.

Solo informa la cantidad; los nombres quedan en el panel.

¿Quieres armar tu propio panel? Define `STATUS_TOKEN` y usa `GET /api/admin/resumo` con `Authorization: Bearer <STATUS_TOKEN>`. La respuesta trae, por cliente, el último backup, el último válido, el tamaño total y el problema, si lo hay. Ese token solo lee: no envía, no descarga ni borra nada. Sin `STATUS_TOKEN`, la ruta no existe.

El panel también funciona en el celular:

<img src="docs/img/es/celular.png" alt="Panel de Silo en el celular" width="300">

## Restaurar un backup

Desde el panel: abre el cliente y haz clic en **Baixar** (descargar). El archivo sale exactamente como lo envió el sistema, con el nombre original. La restauración en sí depende del sistema (por ejemplo, `pg_restore` para un `pg_dump -Fc`).

Directo desde el disco, si el panel está caído, los archivos están en `DATA_DIR/backups/<cliente>/`. Con Docker Compose, cópialos desde dentro del contenedor:

```bash
docker compose cp cofre:/data/backups ./backups-copiados
```

## Actualizar

```bash
git pull
docker compose up -d --build
```

En Coolify o EasyPanel, haz un nuevo deploy. Los datos quedan en el volumen y no se ven afectados.

## Configuración

| Variable | Por defecto | Qué hace |
|---|---|---|
| `ADMIN_PASSWORD` | (obligatoria) | Contraseña del panel, con al menos 12 caracteres en producción. Cambiarla cierra todas las sesiones abiertas. |
| `SESSION_SECRET` | (obligatoria en Docker) | Firma el login y protege los tokens guardados. Fuera de Docker, sin ella, Silo usa un valor aleatorio: el login se cae y los tokens desaparecen del panel en cada reinicio. |
| `PUBLIC_URL` | deducido de la petición | Dirección pública de Silo, usada en el prompt y en los ejemplos. Recomendado en producción. |
| `TRUST_PROXY` | desactivado | Actívalo (`1`) detrás de un proxy, para que el límite de intentos de login use la IP real. Sin proxy, déjalo desactivado. |
| `CHUNK_SIZE_MB` | `16` | Tamaño de cada parte de la subida. Cada parte debe subir antes del tiempo límite del proxy. |
| `STALE_UPLOAD_HOURS` | `48` | Las subidas detenidas por más tiempo que esto se descartan. |
| `ALERT_HOURS` | `26` | Horas sin backup válido hasta que el cliente entra en alerta. Cada cliente puede tener su propio plazo. |
| `STATUS_TOKEN` | (vacío) | Habilita `GET /api/admin/resumo`, solo lectura. Vacío, la ruta no existe. |
| `TIMEZONE` | `America/Sao_Paulo` | Zona horaria de las fechas que muestra el panel. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | (vacío) | Guarda los backups en un bucket compatible con S3 (AWS, Oracle, Cloudflare R2, Backblaze B2, MinIO) en lugar del disco. Mira [Backups en un bucket](#backups-en-un-bucket). |
| `S3_REGION` | `us-east-1` | Región del bucket. |
| `DATA_DIR` | `./data` (`/data` en Docker) | Dónde quedan los clientes y los backups. |
| `PORT` | `3000` | Puerto HTTP. Con Docker Compose, cambia el puerto en el mapeo del `docker-compose.yml`. |

## API

Todas las rutas usan la cabecera `Authorization: Bearer <token del cliente>`.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/ping` | Prueba el token. Devuelve `{ ok, client, keep, chunkSize }`. |
| POST | `/api/uploads` | Inicia una subida `{ filename, size, sha256? }` y devuelve `{ id, offset, size, chunkSize }`. |
| PUT | `/api/uploads/:id?offset=N` | Envía los bytes a partir de N (cuerpo crudo, `application/octet-stream`) y devuelve `{ id, offset, size }`. |
| GET | `/api/uploads/:id` | Hasta dónde recibió Silo, para continuar: `{ id, offset, size, chunkSize }`. |
| POST | `/api/uploads/:id/complete` | Concluye `{ sha256? }` y devuelve `{ file, size, status }`. El backup entra como "verificando" y pasa a "válido" o "corrompido" (corrupto). Después, el `id` deja de existir (404). |
| PUT o POST | `/api/upload?filename=x&sha256=y` | Subida directa en una sola petición. |

Dos rutas no usan el token del cliente:

| Método | Ruta | Qué hace |
|---|---|---|
| GET o HEAD | `/status` | Pública. `200` si todos están al día, `503` si alguno está en alerta. Devuelve `{ ok, problemas }`. |
| GET | `/api/admin/resumo` | Con `Authorization: Bearer <STATUS_TOKEN>`. Resumen de todos los clientes, solo lectura. |

| Código | Cuándo |
|---|---|
| `400` | Falta `size`, sha256 o JSON inválido, parte que pasa del tamaño declarado |
| `401` | Token inválido |
| `404` | Subida no encontrada (id equivocado, de otro cliente, ya concluida o descartada por inactividad) |
| `409` | Offset equivocado (el cuerpo trae `{ offset }` con la posición correcta), parte ya en curso o subida incompleta al concluir |
| `413` | Cuerpo JSON de más de 64 KB. Si aparece al enviar las partes, quien rechaza es el proxy (ver Nginx arriba) |
| `503` | Silo no tiene la lista de clientes y espera la elección en el panel, u otro Silo tomó el control del bucket (mira [Si se pierde el servidor](#si-se-pierde-el-servidor)). Inténtalo más tarde |
| `507` | Disco de Silo sin espacio |

## Estructura en el disco

```
DATA_DIR/clientes.json                                clientes, retención, hash y token cifrado
DATA_DIR/instalacao.json                              identificador de esta instalación (solo con bucket)
DATA_DIR/backups/<cliente>/<fecha>_<xxxx>__<nombre>   los backups
DATA_DIR/backups/<cliente>/<...>.meta.json            nombre original, tamaño, estado y sha256
DATA_DIR/tmp/<id>.part y <id>.json                    subidas en curso
```

### Backups en un bucket

Con las variables `S3_*` definidas, cada backup llega al disco como siempre, se verifica y luego sube al bucket, en la ruta `<cliente>/<archivo>`. Después sale del disco: en el `DATA_DIR` quedan solo el `clientes.json` y los `.meta.json`. La subida firma el sha256 comprobado en la verificación, así que el bucket rechaza el archivo si cambia un solo byte en el camino. La retención y el botón de borrar lo eliminan del bucket, y la descarga en el panel viene del bucket.

Al activar el bucket, los backups que ya estaban en el disco suben solos, uno por vez. Si el bucket falla, el backup queda en el disco y Silo lo intenta de nuevo cada hora. El disco todavía necesita espacio para el backup más grande, porque pasa por ahí antes de subir. Usa una clave que solo acceda a ese bucket. En AWS necesita `s3:PutObject`, `s3:GetObject` y `s3:DeleteObject`; `s3:ListBucket` es opcional (sin él, Silo graba, lee y borra un pequeño archivo de prueba en `_silo/` para saber si la lista de clientes existe). La subida se hace en una sola petición, aceptada hasta 5 GB en AWS y hasta 50 GB en Oracle.

#### Si se pierde el servidor

Con el bucket activado, Silo también guarda su propia lista (clientes, tokens como hash y cifrados, y los datos de cada backup que ya está en el bucket) en `_silo/estado.json`, y la actualiza con cada cambio. Si falla al guardarla, el panel avisa y Silo lo intenta de nuevo cada hora.

En un servidor nuevo, usa las mismas variables `S3_*` y el mismo `SESSION_SECRET` y entra en el panel. Sin el `clientes.json` en el disco, Silo pregunta:

- **Recuperar la lista**: muestra cuántos sistemas tiene y cuándo se guardó. Los sistemas vuelven a enviar con los mismos tokens.
- **Empezar de cero**: abre vacío y guarda la lista anterior en el bucket como `_silo/estado-<fecha>.json`.

Hasta que elijas, Silo no graba nada en el bucket, responde `503` a los envíos (el helper lo reintenta durante unos minutos) y `/status` también responde `503`. Una instalación nueva con bucket pasa por la misma pantalla.

Cada instalación tiene su propio identificador, en `DATA_DIR/instalacao.json` y en la lista del bucket. Elegir cualquiera de las opciones hace que la instalación nueva tome el control del bucket. Si un Silo antiguo sigue encendido, lo nota antes de grabar, borrar o recibir un backup, se detiene solo, responde `503` y avisa en el panel. Copiar el `DATA_DIR` entero copia también el identificador: no enciendas dos copias a la vez.

Sin bucket, haz backup del propio Silo copiando el `DATA_DIR`. En ambos casos, guarda el `SESSION_SECRET`: sin el mismo secreto, los tokens siguen funcionando, pero ya no aparecen en el panel.

## Seguridad

- El panel tiene una sola contraseña (`ADMIN_PASSWORD`), con un límite de 10 intentos fallidos por IP cada 15 minutos.
- Los tokens se validan por su hash sha256. Se guarda una copia cifrada (AES-256-GCM, clave derivada del `SESSION_SECRET`) para que el panel pueda mostrar el token otra vez.
- Los formularios del panel rechazan envíos que vienen de otros sitios, y las páginas no se pueden abrir dentro de iframes.
- El panel envía una Content-Security-Policy estricta: solo se ejecuta el script del propio panel (permitido por su hash) y nada se carga desde fuera. Detrás de HTTPS, también envía HSTS.
- Los backups se guardan tal como llegan. Si tienen datos sensibles, **cifra el archivo antes de enviarlo** (por ejemplo con `age` o `gpg`). Así, ni quien tenga acceso al servidor de Silo puede leerlo.
- El helper `/cliente/enviar-backup.mjs` es público a propósito: no tiene ningún secreto.
- ¿Encontraste una falla de seguridad? No abras un issue público: usa el [reporte privado de vulnerabilidades](https://github.com/caiobarbosa-ads/silo-backups/security/advisories/new) de GitHub.

## Desarrollo

```bash
ADMIN_PASSWORD=clave-de-prueba npm run dev   # http://localhost:3000, datos en ./data
npm test       # pruebas rápidas
npm run e2e    # de punta a punta: servidor real, subida de 32 MB, caída a mitad de la subida y retención
npm run carga  # 15 sistemas a la vez con la conexión cayéndose y un archivo de 1 GB
```

`npm run navegadores` usa el panel en Chromium, Firefox y WebKit (el motor de Safari) y revisa la accesibilidad. Necesita Playwright, que no es dependencia del proyecto: `npm i --no-save playwright axe-core && npx playwright install`.

En PowerShell: `$env:ADMIN_PASSWORD="clave-de-prueba"; npm run dev`.

El código está en `src/`: `server.js` (rutas), `uploads.js` (subida en partes), `verify.js` (sha256 y retención), `store.js` (clientes y disco), `ui.js` (pantallas renderizadas en el servidor, sin framework) e `i18n.js` (traducciones al inglés y al español; la clave es el texto en portugués). Las imágenes del README salen de `npm run screenshots`, que usa datos de ejemplo y necesita Chrome. En cada push y pull request, GitHub Actions corre las pruebas y la prueba de punta a punta en Linux y Windows (Node 22 y 24), levanta Docker Compose como en esta página y repite la prueba de punta a punta dentro de la imagen Docker y detrás de Caddy, Nginx y Traefik con HTTPS, usando las configuraciones de esta página. También corre la prueba de carga y los tres navegadores. Las contribuciones son bienvenidas: abre un issue o un pull request.

## Licencia

[MIT](LICENSE). Las fuentes de `src/fonts/` usan la SIL Open Font License: [Inter Tight](src/fonts/OFL-InterTight.txt) e [IBM Plex Mono](src/fonts/OFL-IBMPlex.txt). Los íconos son de [Lucide](https://lucide.dev) (licencia ISC).
