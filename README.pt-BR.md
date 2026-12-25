# Silo

[English](README.md) · **Português** · [Español](README.es.md)

[![Testes](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/caiobarbosa-ads/silo-backups/actions/workflows/test.yml)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue.svg)](LICENSE)

![Painel do Silo com a lista de clientes, alertas e uso do disco](docs/img/pt/painel.png)

Um painel pequeno e auto-hospedado que recebe os arquivos de backup dos seus sistemas e guarda **os últimos N de cada um**. Quando chega um backup novo e válido, os mais antigos que passam de N são apagados sozinhos.

Feito para quem tem alguns sistemas rodando (em VPS, Coolify, EasyPanel, Vercel com cron…) e quer um lugar único, simples e seu para guardar os backups, sem depender de Google Drive nem de serviço pago. Se quiser, os backups podem ficar num bucket S3 em vez do disco.

> Até a v1.2.3, o Silo se chamava "Cofre de Backups".

- **Zero dependências**: Node puro, sem banco de dados e sem build. Os clientes ficam num JSON e os backups no disco.
- **Sem limite de tamanho**: o upload vai em pedaços e retoma de onde parou se a conexão cair. Já foi usado com backups de vários GB.
- **Integridade conferida**: o sha256 de cada backup é calculado no Silo e comparado com o que o sistema enviou. Um backup corrompido não conta para a retenção, então nunca derruba os bons.
- **Retenção segura**: nunca apaga backups válidos enquanto não houver N válidos. Corrompidos também ficam limitados aos N mais recentes, para um sistema com problema não encher o disco. Diminuir o N mostra quais backups vão sair e pede confirmação.
- **Alertas de atraso**: se um sistema passa do prazo sem mandar backup válido, ou manda um corrompido, ele aparece como **Atrasado** ou **Corrompido** no painel e a rota `/status` responde 503 para o seu monitor (Uptime Kuma, UptimeRobot…).
- **Um token por sistema**: cada cliente envia com o próprio token e só enxerga os próprios uploads.
- **Em português, inglês e espanhol**: o painel segue o idioma do navegador e tem um seletor no rodapé. O prompt para agentes sai no mesmo idioma.
- **Prompt pronto para agentes de IA**: a página de cada cliente traz um prompt para colar no Claude Code, Codex ou similar, aberto no projeto do sistema. O agente implementa a geração, o envio e o agendamento do backup.

## Como funciona

```
 seu sistema ──(gera o backup)──> enviar-backup.mjs ──HTTPS, em pedaços──> Silo
                                                                              │
                                                     confere o sha256, guarda os últimos N
                                                     e apaga os mais antigos
```

1. Você sobe o Silo num servidor e cria um **cliente** para cada sistema no painel.
2. Cada cliente recebe um **token**. O sistema usa esse token para enviar os arquivos.
3. O Silo confere cada arquivo e aplica a retenção. Você acompanha tudo e baixa os backups pelo painel.

O Silo **não gera** o backup: ele recebe o arquivo que o seu sistema gerou (um `pg_dump`, um `.tar.gz` com os uploads etc.). O prompt da página do cliente orienta o agente a criar essa parte também.

> **Onde instalar:** de preferência numa máquina diferente da que roda os seus sistemas. Um backup guardado no mesmo servidor protege contra erro no banco, mas não contra a perda do servidor inteiro.

## Instalação

Você precisa de um servidor com Docker (ou Node 22+) e espaço em disco para `N × tamanho do backup × número de sistemas`. O uso do disco aparece no topo do painel.

Antes de tudo, gere o `SESSION_SECRET` (um texto aleatório e longo). Qualquer máquina com Node serve:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Sem Node, use `openssl rand -hex 32`.

### Opção 1: Docker Compose

```bash
git clone https://github.com/caiobarbosa-ads/silo-backups.git silo-backups
cd silo-backups
cp .env.example .env
```

Edite o `.env` e preencha `ADMIN_PASSWORD` (pelo menos 12 caracteres) e `SESSION_SECRET`. Depois suba o Silo:

```bash
docker compose up -d --build
docker compose logs -f   # deve aparecer "Silo ouvindo na porta 3000"
```

O painel abre em `http://localhost:3000`. A porta fica presa ao `127.0.0.1` de propósito, para o painel não ficar exposto na internet sem HTTPS. Para acessar de fora, siga [Publicando com HTTPS](#publicando-com-https).

Para testar numa VPS antes de configurar o domínio, abra um túnel SSH do seu computador (`ssh -L 3000:localhost:3000 usuario@sua-vps`) e acesse `http://localhost:3000`.

### Opção 2: Coolify, EasyPanel ou similar

1. Crie uma aplicação apontando para este repositório (ou para o seu fork), com build por **Dockerfile**.
2. Monte um **volume persistente em `/data`**. Sem isso, os backups somem a cada deploy. Prefira um volume gerenciado pela plataforma (volume nomeado). Se usar uma pasta do servidor (bind mount), dê a posse ao usuário do container: `sudo chown -R 1000:1000 /caminho/da/pasta`.
3. Defina as variáveis de ambiente:
   - `ADMIN_PASSWORD` e `SESSION_SECRET` (obrigatórias);
   - `TRUST_PROXY=1`, porque a plataforma já coloca um proxy na frente;
   - `PUBLIC_URL=https://backups.seudominio.com`, com o endereço que você vai usar.
4. Aponte um domínio com HTTPS para a porta `3000`. A plataforma cuida do certificado.
5. Faça o deploy e siga os [primeiros passos](#primeiros-passos).

### Opção 3: Sem Docker

Com Node 22 ou mais novo, em Linux, macOS ou Windows:

```bash
cp .env.example .env      # no Windows: copy .env.example .env
# edite o .env: ADMIN_PASSWORD e SESSION_SECRET
node --env-file=.env src/server.js
```

Os dados ficam em `./data`. Para rodar como serviço, use systemd, pm2 ou o agendador do seu sistema.

## Publicando com HTTPS

**Não exponha o Silo sem HTTPS**: a senha do painel e os tokens viajam em todas as requisições. Coloque um proxy na frente e defina `TRUST_PROXY=1` e `PUBLIC_URL` no `.env`.

O proxy precisa aceitar corpos de pelo menos 16 MB (o tamanho de cada pedaço) e repassar o cabeçalho `X-Forwarded-Proto`.

**Caddy** (gera o certificado sozinho):

```
backups.seudominio.com {
    reverse_proxy 127.0.0.1:3000
}
```

**Nginx** (o certificado fica por sua conta, com certbot por exemplo):

```nginx
server {
    listen 443 ssl;
    server_name backups.seudominio.com;
    # ssl_certificate ... ; ssl_certificate_key ... ;

    client_max_body_size 0;          # o padrão de 1 MB barraria os pedaços do upload
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

Coolify e EasyPanel já fazem isso com o Traefik deles. Só lembre que o Traefik do Coolify corta requisições que levam mais de 60 s: é por isso que os pedaços têm 16 MB.

## Primeiros passos

1. Abra o painel e entre com a `ADMIN_PASSWORD`.
2. Em **Novo cliente**, dê um nome ao sistema (ex.: "Loja virtual") e diga quantos backups guardar.
3. Na página do cliente, a seção **Conectar o sistema** mostra o token e um prompt pronto. Copie o prompt e cole no agente de IA aberto no projeto do sistema. Ou faça à mão, como explicado em [Conectando um sistema](#conectando-um-sistema).
4. Teste a conexão: `curl -H "Authorization: Bearer <token>" https://backups.seudominio.com/api/ping`.
5. Depois do primeiro envio, confira se o backup aparece como **Válido** no painel.

![Página de um cliente com o prompt pronto e o token](docs/img/pt/cliente.png)

> O prompt leva o token em texto. Ao colar no agente, o token vai para o provedor da IA. Se isso incomoda, apague a linha do token antes de colar e configure `BACKUP_TOKEN` direto no ambiente do sistema.

## Conectando um sistema

O jeito mais fácil é o helper `cliente/enviar-backup.mjs` (sem dependências, Node 18+). O próprio Silo serve o arquivo em `/cliente/enviar-backup.mjs`:

```bash
curl -o enviar-backup.mjs https://backups.seudominio.com/cliente/enviar-backup.mjs
BACKUP_URL=https://backups.seudominio.com BACKUP_TOKEN=bk_... node enviar-backup.mjs /caminho/backup.dump
```

Ou dentro do código:

```js
import { enviarBackup } from './enviar-backup.mjs';

await enviarBackup('/caminho/backup.dump', {
  url: process.env.BACKUP_URL,
  token: process.env.BACKUP_TOKEN,
  nome: 'banco.dump', // opcional: nome que aparece no painel
});
```

O helper manda em pedaços, tenta de novo com espera crescente quando a rede ou o Silo falham e confere o sha256 no fim. Guarde `BACKUP_URL` e `BACKUP_TOKEN` em variáveis de ambiente, nunca no código.

Para agendar, use o que a plataforma do sistema oferecer: cron do servidor, tarefa agendada do Coolify, um endpoint chamado pelo [cron-job.org](https://cron-job.org) etc.

Sistemas em outras linguagens podem seguir o protocolo da [API](#api) direto. O prompt da página do cliente traz o passo a passo.

**Teste rápido** com arquivos pequenos, numa requisição só:

```bash
curl -T backup.dump -H "Authorization: Bearer bk_..." "https://backups.seudominio.com/api/upload?filename=backup.dump"
```

Use isso só para arquivos que sobem em menos de 1 minuto, porque proxies como o Traefik cortam requisições longas.

> **Dica:** se o sistema roda no mesmo servidor que o Silo, use o endereço interno do container (rede Docker) como `BACKUP_URL`. É mais rápido e não passa pelo proxy.

## Alertas e monitoramento

Cada cliente tem um prazo: se passar de `ALERT_HOURS` horas (padrão 26, um dia e uma folga) sem backup válido, ou se o último backup verificado vier corrompido, o cliente entra em alerta. Ele aparece em vermelho, como **Atrasado** ou **Corrompido**, na lista e num aviso no topo do painel. Cliente novo conta o prazo desde a criação.

O prazo pode ser diferente por cliente: na página dele, em **Configuração**, preencha **Alertar após (horas)**. Use isso para quem pode ficar dias sem enviar, como um computador desligado no fim de semana. Vazio volta ao padrão.

Para ser avisado fora do painel, aponte um monitor de uptime para `https://backups.seudominio.com/status`. A rota é pública e responde:

- `200 {"ok":true,"problemas":0}` quando está tudo em dia;
- `503 {"ok":false,"problemas":2}` quando algum cliente está em alerta.

Ela informa só a contagem; os nomes ficam no painel.

Quer montar um painel próprio? Defina `STATUS_TOKEN` e use `GET /api/admin/resumo` com `Authorization: Bearer <STATUS_TOKEN>`. A resposta traz, por cliente, o último backup, o último válido, o tamanho total e o problema, se houver. Esse token só lê: não envia, não baixa nem apaga nada. Sem `STATUS_TOKEN`, a rota não existe.

O painel também funciona no celular:

<img src="docs/img/pt/celular.png" alt="Painel do Silo no celular" width="300">

## Restaurando um backup

Pelo painel: abra o cliente e clique em **Baixar**. O arquivo sai exatamente como o sistema enviou, com o nome original. A restauração em si depende do sistema (por exemplo, `pg_restore` para um `pg_dump -Fc`).

Direto pelo disco, se o painel estiver fora do ar, os arquivos estão em `DATA_DIR/backups/<cliente>/`. No Docker Compose, copie de dentro do container:

```bash
docker compose cp cofre:/data/backups ./backups-copiados
```

## Atualizando

```bash
git pull
docker compose up -d --build
```

No Coolify ou EasyPanel, faça um novo deploy. Os dados ficam no volume e não são afetados.

## Configuração

| Variável | Padrão | O que faz |
|---|---|---|
| `ADMIN_PASSWORD` | (obrigatória) | Senha do painel, com pelo menos 12 caracteres em produção. Trocar a senha derruba todas as sessões abertas. |
| `SESSION_SECRET` | (obrigatória no Docker) | Assina o login e protege os tokens guardados. Fora do Docker, sem ela, o Silo usa um valor aleatório: o login cai e os tokens somem do painel a cada reinício. |
| `PUBLIC_URL` | deduzido da requisição | Endereço público do Silo, usado no prompt e nos exemplos. Recomendado em produção. |
| `TRUST_PROXY` | desligado | Ligue (`1`) atrás de um proxy, para o limite de tentativas de login usar o IP real. Sem proxy, deixe desligado. |
| `CHUNK_SIZE_MB` | `16` | Tamanho de cada pedaço do upload. Cada pedaço precisa subir antes do tempo-limite do proxy. |
| `STALE_UPLOAD_HOURS` | `48` | Uploads parados há mais que isso são descartados. |
| `ALERT_HOURS` | `26` | Horas sem backup válido até o cliente entrar em alerta. Cada cliente pode ter o próprio prazo. |
| `STATUS_TOKEN` | (vazio) | Libera `GET /api/admin/resumo`, só leitura. Vazio, a rota não existe. |
| `TIMEZONE` | `America/Sao_Paulo` | Fuso das datas mostradas no painel. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | (vazio) | Guarda os backups num bucket compatível com S3 (AWS, Oracle, Cloudflare R2, Backblaze B2, MinIO) em vez do disco. Veja [Backups num bucket](#backups-num-bucket). |
| `S3_REGION` | `us-east-1` | Região do bucket. |
| `DATA_DIR` | `./data` (`/data` no Docker) | Onde ficam clientes e backups. |
| `PORT` | `3000` | Porta HTTP. No Docker Compose, mude a porta no mapeamento do `docker-compose.yml`. |

## API

Todas as rotas usam o cabeçalho `Authorization: Bearer <token do cliente>`.

| Método | Rota | O que faz |
|---|---|---|
| GET | `/api/ping` | Testa o token. Devolve `{ ok, client, keep, chunkSize }`. |
| POST | `/api/uploads` | Inicia um upload `{ filename, size, sha256? }` e devolve `{ id, offset, size, chunkSize }`. |
| PUT | `/api/uploads/:id?offset=N` | Envia os bytes a partir de N (corpo cru, `application/octet-stream`) e devolve `{ id, offset, size }`. |
| GET | `/api/uploads/:id` | Até onde o Silo já recebeu, para retomar: `{ id, offset, size, chunkSize }`. |
| POST | `/api/uploads/:id/complete` | Conclui `{ sha256? }` e devolve `{ file, size, status }`. O backup entra como "verificando" e vira "válido" ou "corrompido". Depois disso, o `id` deixa de existir (404). |
| PUT ou POST | `/api/upload?filename=x&sha256=y` | Upload direto numa requisição só. |

Duas rotas não usam o token do cliente:

| Método | Rota | O que faz |
|---|---|---|
| GET ou HEAD | `/status` | Pública. `200` se todos estão em dia, `503` se algum está em alerta. Devolve `{ ok, problemas }`. |
| GET | `/api/admin/resumo` | Com `Authorization: Bearer <STATUS_TOKEN>`. Resumo de todos os clientes, só leitura. |

| Código | Quando |
|---|---|
| `400` | `size` ausente, sha256 ou JSON inválido, pedaço que passa do tamanho declarado |
| `401` | Token inválido |
| `404` | Upload não encontrado (id errado, de outro cliente, já concluído ou descartado por inatividade) |
| `409` | Offset errado (o corpo traz `{ offset }` com a posição certa), pedaço já em andamento ou upload incompleto ao concluir |
| `413` | Corpo JSON acima de 64 KB. Se aparecer no envio dos pedaços, quem está recusando é o proxy (veja o Nginx acima) |
| `503` | O Silo está sem a lista de clientes e espera a escolha no painel, ou outro Silo assumiu o bucket (veja [Se o servidor for perdido](#se-o-servidor-for-perdido)). Tente de novo mais tarde |
| `507` | Disco do Silo sem espaço |

## Estrutura no disco

```
DATA_DIR/clientes.json                                clientes, retenção, hash e token cifrado
DATA_DIR/instalacao.json                              identificador desta instalação (só com bucket)
DATA_DIR/backups/<cliente>/<data>_<xxxx>__<nome>      os backups
DATA_DIR/backups/<cliente>/<...>.meta.json            nome original, tamanho, status e sha256
DATA_DIR/tmp/<id>.part e <id>.json                    uploads em andamento
```

### Backups num bucket

Com as variáveis `S3_*` definidas, cada backup chega no disco como sempre, é verificado e então sobe para o bucket, no caminho `<cliente>/<arquivo>`. Depois disso ele sai do disco: no `DATA_DIR` ficam só o `clientes.json` e os `.meta.json`. O envio assina o sha256 conferido na verificação, então o bucket recusa o arquivo se um byte mudar no caminho. A retenção e o botão de apagar removem do bucket, e o download no painel vem do bucket.

Ao ligar o bucket, os backups que já estavam no disco sobem sozinhos, um por vez. Se o bucket falhar, o backup fica no disco e o Silo tenta de novo a cada hora. O disco ainda precisa de espaço para o maior backup, porque ele passa por lá antes de subir. Use uma chave que só acesse esse bucket. Na AWS, ela precisa de `s3:PutObject`, `s3:GetObject` e `s3:DeleteObject`; `s3:ListBucket` é opcional (sem ela, o Silo grava, lê e apaga um pequeno arquivo de teste em `_silo/` para saber se a lista de clientes existe). O envio é feito numa requisição só, aceita até 5 GB na AWS e até 50 GB na Oracle.

#### Se o servidor for perdido

Com o bucket ligado, o Silo também guarda a própria lista (clientes, tokens como hash e cifrados, e os dados de cada backup que já está no bucket) em `_silo/estado.json`, e a atualiza a cada mudança. Se salvar falhar, o painel avisa e o Silo tenta de novo a cada hora.

Num servidor novo, use as mesmas variáveis `S3_*` e o mesmo `SESSION_SECRET` e entre no painel. Sem o `clientes.json` no disco, o Silo pergunta:

- **Recuperar a lista**: mostra quantos sistemas ela tem e quando foi salva. Os sistemas voltam a enviar com os mesmos tokens.
- **Começar do zero**: abre vazio e guarda a lista antiga no bucket como `_silo/estado-<data>.json`.

Até você escolher, o Silo não grava nada no bucket, responde `503` aos envios (o helper tenta de novo por alguns minutos) e o `/status` também responde `503`. Uma instalação nova com bucket passa pela mesma tela.

Cada instalação tem um identificador próprio, em `DATA_DIR/instalacao.json` e na lista do bucket. Escolher qualquer uma das opções faz a instalação nova assumir o bucket. Se um Silo antigo ainda estiver ligado, ele percebe antes de gravar, apagar ou receber um backup, para sozinho, responde `503` e avisa no painel. Copiar o `DATA_DIR` inteiro copia também o identificador: não ligue duas cópias ao mesmo tempo.

Sem bucket, faça backup do próprio Silo copiando o `DATA_DIR`. Nos dois casos, guarde o `SESSION_SECRET`: sem o mesmo segredo, os tokens continuam funcionando, mas não aparecem mais no painel.

## Segurança

- O painel tem uma senha só (`ADMIN_PASSWORD`), com limite de 10 tentativas erradas por IP a cada 15 minutos.
- Os tokens são validados pelo hash sha256. Uma cópia cifrada (AES-256-GCM, chave derivada do `SESSION_SECRET`) fica guardada para o painel poder mostrar o token de novo.
- Os formulários do painel recusam envios vindos de outros sites, e as páginas não podem ser abertas dentro de iframes.
- O painel manda uma Content-Security-Policy rígida: só roda o script do próprio painel (liberado pelo hash) e nada vem de fora. Atrás de HTTPS, manda também o HSTS.
- Os backups são guardados como chegam. Se eles têm dados sensíveis, **cifre o arquivo antes de enviar** (por exemplo com `age` ou `gpg`). Assim, nem quem tiver acesso ao servidor do Silo consegue ler.
- O helper `/cliente/enviar-backup.mjs` é público de propósito: ele não tem segredo nenhum.
- Encontrou uma falha de segurança? Não abra uma issue pública: use a [denúncia privada de vulnerabilidade](https://github.com/caiobarbosa-ads/silo-backups/security/advisories/new) do GitHub.

## Desenvolvimento

```bash
ADMIN_PASSWORD=senha-de-teste npm run dev   # http://localhost:3000, dados em ./data
npm test       # testes rápidos
npm run e2e    # ponta a ponta: servidor real, envio de 32 MB, queda no meio do envio e retenção
npm run carga  # 15 sistemas ao mesmo tempo com a conexão caindo e um arquivo de 1 GB
```

`npm run navegadores` usa o painel no Chromium, no Firefox e no WebKit (o motor do Safari) e confere a acessibilidade. Ele precisa do Playwright, que não é dependência do projeto: `npm i --no-save playwright axe-core && npx playwright install`.

No PowerShell: `$env:ADMIN_PASSWORD="senha-de-teste"; npm run dev`.

O código fica em `src/`: `server.js` (rotas), `uploads.js` (upload em pedaços), `verify.js` (sha256 e retenção), `store.js` (clientes e disco), `ui.js` (telas renderizadas no servidor, sem framework) e `i18n.js` (traduções para inglês e espanhol; a chave é o texto em português). As imagens do README saem de `npm run screenshots`, que usa dados de exemplo e precisa do Chrome. A cada push e pull request, o GitHub Actions roda os testes e o ponta a ponta em Linux e Windows (Node 22 e 24), sobe o Docker Compose como nesta página e repete o ponta a ponta dentro da imagem Docker e atrás do Caddy, do Nginx e do Traefik com HTTPS, usando as configurações desta página. Também roda a carga e os três navegadores. Contribuições são bem-vindas: abra uma issue ou um pull request.

## Licença

[MIT](LICENSE). As fontes em `src/fonts/` usam a SIL Open Font License: [Inter Tight](src/fonts/OFL-InterTight.txt) e [IBM Plex Mono](src/fonts/OFL-IBMPlex.txt). Os ícones são do [Lucide](https://lucide.dev) (licença ISC).
