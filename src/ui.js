// Telas do painel, renderizadas no servidor. Sem framework e sem build.
// Visual: claro, monocromático (cor só em estado), Inter Tight, botões em pílula e cantos generosos.

import crypto from 'node:crypto';
import { config } from './config.js';
import { LANGS, LANG_NAMES, t as translate } from './i18n.js';

// Idioma da página sendo montada. Cada página exportada define L no começo e monta tudo de forma
// síncrona, então duas requisições nunca se misturam.
let L = 'pt';
const t = (key, params) => translate(L, key, params);

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toLocaleString(LANGS[L], { maximumFractionDigits: i === 0 ? 0 : 1 })} ${units[i]}`;
}

const dateFmt = Object.fromEntries(Object.entries(LANGS).map(([k, locale]) => [k, new Intl.DateTimeFormat(locale, {
  timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
})]));
export function formatDate(iso) {
  return iso ? dateFmt[L].format(new Date(iso)) : '—';
}

function ago(iso) {
  if (!iso) return t('nunca');
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return t('agora');
  if (min < 60) return t('há {n} min', { n: min });
  const h = Math.round(min / 60);
  if (h < 48) return t('há {n} h', { n: h });
  return t('há {n} dias', { n: Math.round(h / 24) });
}

// Ícones (traço do Lucide). A forma distingue o status mesmo sem cor.
const svg = (d) => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  ok: svg('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'),
  bad: svg('<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'),
  late: svg('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
  wait: svg('<path d="M10.1 2.18a9.93 9.93 0 0 1 3.8 0"/><path d="M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7"/><path d="M21.82 10.1a9.93 9.93 0 0 1 0 3.8"/><path d="M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69"/><path d="M13.9 21.82a9.94 9.94 0 0 1-3.8 0"/><path d="M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7"/><path d="M2.18 13.9a9.93 9.93 0 0 1 0-3.8"/><path d="M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69"/>'),
};

const STATUS = {
  ok: ['Válido', 'ok'],
  verificando: ['Verificando', 'wait'],
  corrompido: ['Corrompido', 'bad'],
};

// Na lista: cliente que passou do limite de alerta aparece como Atrasado (vermelho), mesmo que o
// último backup seja válido. Corrompido já tem selo próprio.
function lastCell(c) {
  const when = ` <span class="small t3">· ${c.last ? ago(c.last.createdAt) : t('nenhum backup')}</span>`;
  if (c.problem && c.last?.status !== 'corrompido') return `<span class="st bad">${ICON.late}${t('Atrasado')}</span>${when}`;
  return c.last ? `${statusBadge(c.last.status)}${when}` : `<span class="t3">${t('Nenhum ainda')}</span>`;
}

function statusBadge(status) {
  const [label, cls] = STATUS[status] || [status, 'wait'];
  return `<span class="st ${cls}">${ICON[cls]}${esc(t(label))}</span>`;
}

// Logo neutro: o ícone "archive" do Lucide, branco num quadrado escuro. Serve de favicon também.
const VAULT = '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>';
const logoSvg = (attrs) => `<svg ${attrs} viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1d1d1f"/><svg x="6" y="6" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" color="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${VAULT}</svg></svg>`;
const LOGO = logoSvg('class="logo" aria-hidden="true"');
const FAVICON = `data:image/svg+xml,${encodeURIComponent(logoSvg('xmlns="http://www.w3.org/2000/svg"'))}`;

const CSS = `
@font-face{font-family:"Inter Tight";src:url(/fonts/inter-tight-latin-wght-normal.woff2) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:"IBM Plex Mono";src:url(/fonts/ibm-plex-mono-latin-400-normal.woff2) format("woff2");font-weight:400;font-display:swap}
:root{
--void:#000;--carbon:#0b0b0c;--onyx:#161617;--ink:#1d1d1f;--steel:#44474a;--dim:#6e6e73;--ash:#86868b;--paper:#f5f5f7;--white:#fff;
--mist:#d2d2d7;--bg:var(--paper);--surface:var(--white);--text:var(--ink);--text-muted:var(--dim);--line:var(--mist);--accent:var(--ink);--on-accent:var(--white);--control-line:#8d8d96;--shadow-card:0 24px 60px rgba(0,0,0,.06);
--success:#30a46c;--warning:#f5a524;--danger:#e5484d;--danger-strong:#bf2a30;
--fill:rgba(0,0,0,.05);--fill-hover:rgba(0,0,0,.09);
--radius-xs:4px;--radius-sm:12px;--radius-md:24px;--radius-lg:28px;--radius-pill:999px;
--ease-apple:cubic-bezier(.28,.11,.32,1);--ease-out-soft:cubic-bezier(.16,1,.3,1);--dur-fast:.3s;--dur-enter:1.2s;
--margin:112px;--section:clamp(96px,5vw + 56px,160px);color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:400 17px/1.47 "Inter Tight",-apple-system,system-ui,sans-serif;letter-spacing:-.011em;font-feature-settings:"ss01","cv11";-webkit-font-smoothing:antialiased}
::selection{background:var(--mist)}
:focus-visible{outline:none;box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--ink);border-radius:var(--radius-xs)}
a{color:inherit;text-decoration:none}
h1,h2,h3{font-weight:600;margin:0;text-wrap:balance}
h1{font-size:clamp(40px,2.2vw + 30px,72px);line-height:1.05;letter-spacing:-.038em}
h2{font-size:clamp(28px,1.1vw + 22px,40px);line-height:1.1;letter-spacing:-.03em}
h3{font-size:21px;line-height:1.25;letter-spacing:-.018em}
p,ul{margin:0}
.muted,.t2,.t3{color:var(--text-muted)}
.small{font-size:14px;line-height:1.4}
.num{font-variant-numeric:tabular-nums}
.mono{font-family:"IBM Plex Mono",ui-monospace,monospace;letter-spacing:0}
.eyebrow{display:block;font-size:14px;line-height:1.4;font-weight:500;color:var(--text-muted)}

.nav{position:sticky;top:0;z-index:40;height:56px;background:rgba(245,245,247,.72);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px)}
.nav .in{max-width:calc(1200px + 2 * var(--margin));margin:0 auto;height:100%;padding:0 var(--margin);display:flex;align-items:center;justify-content:space-between;gap:16px}
.lockup{display:inline-flex;align-items:center;gap:10px;min-height:44px;font-size:17px;font-weight:600;letter-spacing:-.018em}
.logo{height:28px;width:28px;flex-shrink:0}

main{max-width:calc(1200px + 2 * var(--margin));margin:0 auto;padding:96px var(--margin) var(--section)}

.hero .eyebrow{margin-bottom:12px}
.hero a.eyebrow{display:inline-flex;align-items:center;min-height:44px;margin:-12px 0 0;transition:color var(--dur-fast) var(--ease-apple)}
.hero a.eyebrow:hover{color:var(--text)}
.hero .lead{text-wrap:pretty;margin-top:16px;max-width:760px;color:var(--text-muted);font-size:clamp(19px,.5vw + 16px,24px);line-height:1.35;letter-spacing:-.016em}

.bento{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:64px}
.tile{background:var(--surface);box-shadow:var(--shadow-card);border-radius:var(--radius-md);padding:32px;display:flex;flex-direction:column;min-height:220px}
.tile .value{margin-top:auto;padding-top:32px;font-size:clamp(28px,1.1vw + 22px,40px);font-weight:600;line-height:1.1;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.tile .value.bad{color:var(--danger-strong)}
.tile p{margin-top:8px;color:var(--text-muted)}
.tile .bar{margin-top:16px}

.section{margin-top:var(--section)}
.section-h{margin-bottom:32px;display:flex;align-items:flex-end;justify-content:space-between;gap:24px;flex-wrap:wrap}
.section-h p{margin-top:12px;color:var(--text-muted);max-width:640px}
.card{background:var(--surface);box-shadow:var(--shadow-card);border-radius:var(--radius-md);padding:32px}
.card+.card{margin-top:24px}
.card>*+*{margin-top:24px}
.card.flush{padding:8px 32px}
.hero+.choice{margin-top:64px}.alert+.choice{margin-top:24px}
.choice .row>div{flex:1 1 380px}.choice p{margin-top:8px;max-width:640px;text-wrap:pretty}.choice pre{white-space:pre-wrap;overflow-wrap:anywhere}
.empty{padding:40px 0;text-align:center;color:var(--text-muted)}

table{width:100%;border-collapse:collapse;text-align:left}
th{padding:16px 12px;font-size:14px;line-height:1.4;font-weight:500;color:var(--text-muted);white-space:nowrap;border-bottom:1px solid var(--line)}
td{padding:16px 12px;border-bottom:1px solid var(--line);vertical-align:middle}
th:first-child,td:first-child{padding-left:0}th:last-child,td:last-child{padding-right:0}
tbody tr:last-child td{border-bottom:0}
.r{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td a.name{display:inline-flex;align-items:center;min-height:44px;font-weight:600;transition:color var(--dur-fast) var(--ease-apple)}
td a.name:hover{color:var(--void);text-decoration:underline;text-underline-offset:4px}

.st{display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
.st svg{flex-shrink:0}.st.ok svg{color:var(--success)}.st.bad{color:var(--danger-strong)}.st.wait{color:var(--text-muted)}

label{display:flex;flex-direction:column;gap:8px;font-size:14px;line-height:1.4;font-weight:500}
.control{width:100%;min-height:48px;border:1px solid var(--control-line);border-radius:var(--radius-sm);background:var(--white);color:var(--text);padding:0 16px;font:inherit;font-size:17px;font-weight:400;transition:border-color var(--dur-fast) var(--ease-apple)}
.control:hover{border-color:var(--ink)}
.control::placeholder{color:var(--text-muted)}
.control:focus{outline:none;box-shadow:0 0 0 2px var(--surface),0 0 0 4px var(--ink)}
.control[readonly]{background:var(--bg)}
textarea.control{display:block;padding:16px;line-height:1.6;resize:vertical;font-family:"IBM Plex Mono",ui-monospace,monospace;font-size:14px;letter-spacing:0;color:var(--text-muted)}

.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 22px;border:0;border-radius:var(--radius-pill);font:inherit;font-size:17px;font-weight:500;letter-spacing:-.011em;white-space:nowrap;cursor:pointer;background:var(--accent);color:var(--on-accent);transition:transform var(--dur-fast) var(--ease-apple),background-color var(--dur-fast) var(--ease-apple)}
.btn:hover{background:var(--void)}
.btn:active{transform:scale(.97)}
.btn:focus-visible{border-radius:var(--radius-pill)}
.btn.sec{background:var(--fill);color:var(--text)}.btn.sec:hover{background:var(--fill-hover)}
.btn.danger{background:var(--danger-strong);color:var(--white)}
.btn.sm{min-height:36px;padding:0 16px;font-size:14px}
.link{display:inline-flex;align-items:center;min-height:44px;border:0;background:none;padding:0;font:inherit;color:var(--text);cursor:pointer;transition:color var(--dur-fast) var(--ease-apple)}
.link:hover{text-decoration:underline;text-underline-offset:4px}
.link.danger{color:var(--danger-strong)}
form.inline{display:inline-flex;margin:0}
.actions{display:inline-flex;align-items:center;gap:20px}

.fields{display:flex;gap:16px;align-items:flex-end;flex-wrap:wrap}
.fields>.btn{min-height:48px}
.copy{display:flex;gap:8px}.copy .control{flex:1;min-width:0}.copy .btn{min-height:48px}
.row{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.spread{justify-content:space-between}
.bar{height:6px;background:var(--line);border-radius:var(--radius-pill);overflow:hidden}.bar>div{height:100%;background:var(--text);border-radius:inherit}
.alert{background:rgba(229,72,77,.12);border-radius:var(--radius-sm);padding:16px 20px;margin-top:24px}
.alert a{color:var(--danger-strong);font-weight:600}
.alert+.alert{margin-top:8px}
pre{background:var(--bg);border-radius:var(--radius-sm);padding:16px;overflow-x:auto;font:14px/1.6 "IBM Plex Mono",ui-monospace,monospace;color:var(--text-muted);margin:12px 0 0}
details summary{display:inline-flex;align-items:center;min-height:44px;cursor:pointer;list-style:none;font-weight:500;transition:color var(--dur-fast) var(--ease-apple)}
details summary::-webkit-details-marker{display:none}
details summary::after{content:"›";margin-left:6px;transition:transform var(--dur-fast) var(--ease-apple)}
details[open] summary::after{transform:rotate(90deg)}
.divide{border-top:1px solid var(--line);padding-top:24px}

.login{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:96px 24px;text-align:center}
.login .logo{height:72px;width:72px;display:block;margin:0 auto}
.login h1{margin-top:32px}
.login .lead{margin-top:16px;color:var(--text-muted);font-size:clamp(19px,.5vw + 16px,24px);line-height:1.35;letter-spacing:-.016em}
.login form,.login .alert{width:100%;max-width:400px;text-align:left}
.login form{display:flex;flex-direction:column;gap:16px;margin-top:48px}
.login .alert{margin-top:32px}
.login .btn{width:100%}

.foot{max-width:calc(1200px + 2 * var(--margin));margin:0 auto;padding:0 var(--margin) 48px;font-size:14px;color:var(--text-muted);display:flex;align-items:center;justify-content:space-between;gap:8px 24px;flex-wrap:wrap}
.foot a{text-decoration:underline;text-underline-offset:3px}.foot a:hover{color:var(--text)}
.langs{display:flex;gap:16px}.langs a{display:inline-flex;align-items:center;min-height:44px;text-decoration:none}
.langs a[aria-current]{color:var(--text);font-weight:500}
.login .foot{padding:48px 0 0;flex-direction:column}
.rise{animation:rise var(--dur-enter) var(--ease-out-soft) both}
@supports (animation-timeline:view()){.rise{animation:rise linear both;animation-timeline:view();animation-range:entry 0% entry 60%}}
@keyframes rise{from{opacity:0;transform:translateY(28px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}

@media (max-width:960px){:root{--margin:24px}main{padding-top:64px}.bento{grid-template-columns:1fr;gap:16px;margin-top:48px}.tile{min-height:0;padding:24px}.tile .value{padding-top:16px}}
@media (max-width:720px){
  .card{padding:24px}.card.flush{padding:4px 24px}
  .section-h{margin-bottom:24px}
  table.stack thead{display:none}
  table.stack tr{display:flex;flex-wrap:wrap;align-items:center;gap:4px 16px;padding:16px 0;border-bottom:1px solid var(--line)}
  table.stack tbody tr:last-child{border-bottom:0}
  table.stack td{border:0;padding:0!important;text-align:left!important}
  table.stack .c-main{flex-basis:100%}
  table.stack .c-bar{flex-basis:100%;width:auto!important;padding:4px 0!important}
  table.stack .c-end{margin-left:auto}
  .fields>label{flex:1 1 100%!important;width:auto!important}
  .fields>.btn,.section-h .btn,.choice form,.choice .btn{width:100%}
  .hero+.choice{margin-top:40px}.choice .row>div{flex-basis:100%}
}
`;

// Único script da página. A CSP libera só ele, pelo hash; nada de onclick/onfocus no HTML.
const SCRIPT = `
document.addEventListener('submit',e=>{const m=e.target.dataset.confirm;if(m&&!confirm(m))e.preventDefault()});
document.addEventListener('focusin',e=>{if(e.target.matches('[data-select]'))e.target.select()});
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-copy]');if(!b)return;
  const el=document.getElementById(b.dataset.copy);const text=el.value??el.textContent;
  try{await navigator.clipboard.writeText(text)}catch{el.select?.();document.execCommand('copy')}
  const old=b.textContent;b.textContent=b.dataset.done;setTimeout(()=>b.textContent=old,1600);
});
`;
export const SCRIPT_HASH = `sha256-${crypto.createHash('sha256').update(SCRIPT).digest('base64')}`;

// Rodapé: crédito discreto (código aberto, MIT) e a troca de idioma.
const foot = () => `<footer class="foot"><span>Silo · ${t('código aberto (MIT)')} · ${t('feito por')} <a href="https://github.com/caiobarbosa-ads/silo-backups">Caio Barbosa</a></span>
<nav class="langs" aria-label="${t('Idioma')}">${Object.keys(LANGS).map((k) => `<a href="/idioma/${k}" lang="${LANGS[k]}" hreflang="${LANGS[k]}"${k === L ? ' aria-current="true"' : ''}>${LANG_NAMES[k]}</a>`).join('')}</nav></footer>`;

function layout(title, body, { loggedIn = true } = {}) {
  return `<!doctype html><html lang="${LANGS[L]}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<link rel="preload" href="/fonts/inter-tight-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="${FAVICON}"><meta name="theme-color" content="#f5f5f7">
<title>${esc(title)} · Silo</title><style>${CSS}</style></head><body>
${loggedIn ? `<header class="nav"><div class="in"><a class="lockup" href="/">${LOGO}Silo</a>
<form method="post" action="/logout" class="inline"><button class="btn sec sm" type="submit">${t('Sair')}</button></form></div></header>
<main>${body}</main>${foot()}` : body}
<script>${SCRIPT}</script>
</body></html>`;
}

// Títulos com ponto final.
const period = (t) => (/[.!?]$|^\d+$/.test(t) ? t : `${t}.`);

function hero(title, { back, eyebrow = 'Silo', lead } = {}) {
  return `<header class="hero">${back ? `<a class="eyebrow" href="/">${t('‹ Clientes')}</a>` : `<span class="eyebrow">${esc(eyebrow)}</span>`}
<h1>${esc(period(title))}</h1>${lead ? `<p class="lead">${lead}</p>` : ''}</header>`;
}

function section(title, desc, body, aside = '') {
  return `<section class="section rise"><div class="section-h"><div><h2>${esc(period(title))}</h2>${desc ? `<p>${desc}</p>` : ''}</div>${aside}</div>${body}</section>`;
}

const tile = (label, value, note, extra = '', cls = '') => `<div class="tile"><span class="eyebrow">${label}</span><div class="value ${cls}">${value}</div>${note ? `<p>${note}</p>` : ''}${extra}</div>`;

export function loginPage(error, lang = 'pt') {
  L = lang;
  return layout(t('Entrar'), `<main class="login">
<div class="rise">${LOGO}</div>
<h1>Silo.</h1><p class="lead">${t('Entre com a senha do painel.')}</p>
${error ? `<div class="alert">${esc(t(error))}</div>` : ''}
<form method="post" action="/login">
<label>${t('Senha')}<input class="control" type="password" name="password" autofocus required autocomplete="current-password"></label>
<button class="btn" type="submit">${t('Entrar')}</button></form>
${foot()}
</main>`, { loggedIn: false });
}

// Sem a lista de clientes no disco e com bucket. failure: não deu para ler o bucket; state null: o bucket não tem lista.
export function recoverPage({ state, secretChanged, failure, lang = 'pt' }) {
  L = lang;
  const waitingNote = t('Até você escolher, o Silo não grava nada no bucket e pede aos sistemas que tentem de novo mais tarde.');
  if (failure) {
    return layout(t('Recuperar a lista'), `
${hero(t('Não deu para ler o bucket'), { lead: t('O Silo está sem a lista de clientes e não conseguiu ver se há uma cópia no bucket. Nada foi alterado. Confira o bucket e as variáveis {vars} e tente de novo.', { vars: '<span class="mono">S3_*</span>' }) })}
<div class="card choice"><a class="btn" href="/">${t('Tentar de novo')}</a>
<pre>${esc(t(failure))}</pre></div>`);
  }
  const scratch = (cls) => `<form method="post" action="/lista/zerar"${state ? ` data-confirm="${t('Começar com a lista vazia? Os sistemas de hoje param de conseguir enviar.')}"` : ''}><button class="btn ${cls}" type="submit">${t('Começar do zero')}</button></form>`;
  if (!state) {
    return layout(t('Recuperar a lista'), `
${hero(t('Nenhuma lista no bucket'), { lead: t('O bucket respondeu e não tem uma lista de clientes guardada. {note}', { note: waitingNote }) })}
<div class="card choice"><div class="row spread"><div><h2>${t('Primeira instalação?')}</h2><p class="t2">${t('Comece do zero. Se você esperava encontrar uma lista, confira antes se o {bucket} é o certo.', { bucket: '<span class="mono">S3_BUCKET</span>' })}</p></div>${scratch('')}</div></div>`);
  }
  const n = state.clients.length;
  const backups = Object.values(state.backups).flat().length;
  return layout(t('Recuperar a lista'), `
${hero(t('Recuperar a lista?'), { lead: t('Este servidor está sem a lista de clientes, mas o bucket tem uma cópia. {note}', { note: waitingNote }) })}
${secretChanged ? `<div class="alert"><strong>${t('O {secret} é diferente do antigo.', { secret: '<span class="mono">SESSION_SECRET</span>' })}</strong> ${t('Os envios funcionam, mas o painel não consegue mostrar os tokens. Para vê-los, volte o valor antigo e reinicie o Silo.')}</div>` : ''}
<div class="card choice"><div class="row spread"><div><h2>${n === 1 ? t('1 sistema') : t('{n} sistemas', { n })}</h2>
<p>${t('Lista salva em {date} ({ago})', { date: `<strong class="num">${formatDate(state.savedAt)}</strong>`, ago: ago(state.savedAt) })}</p>
<p class="t2">${t('Traz de volta os sistemas, os tokens e os backups guardados ({n}). Os envios voltam sozinhos.', { n: backups })}</p></div>
<form method="post" action="/lista/recuperar"><button class="btn" type="submit">${t('Recuperar a lista')}</button></form></div></div>
<div class="card choice"><div class="row spread"><div><h3>${t('Começar do zero')}</h3>
<p class="t2">${t('O Silo abre vazio e cada sistema precisa de um token novo. A lista antiga continua no bucket, com outro nome.')}</p></div>${scratch('sec')}</div></div>
<p class="t2 small" style="margin-top:24px">${t('Se outro Silo ainda usa este bucket, ele para sozinho quando você escolher.')}</p>`);
}

// Outro Silo assumiu o bucket: esta instalação parou.
export function displacedPage({ savedAt, lang = 'pt' }) {
  L = lang;
  return layout(t('Outro Silo assumiu'), `
${hero(t('Outro Silo assumiu'), { lead: t('Esta instalação parou sozinha: não grava nem apaga nada no bucket e pede aos sistemas que tentem de novo mais tarde.') })}
<div class="card choice"><h2>${t('O que fazer')}</h2>
<p>${t('O outro Silo salvou a lista em {date} ({ago}).', { date: `<strong class="num">${formatDate(savedAt)}</strong>`, ago: ago(savedAt) })}</p>
<p><strong>${t('Se a troca foi de propósito:')}</strong> ${t('confira se o domínio já aponta para o Silo novo e desligue este.')}</p>
<p><strong>${t('Se este deveria continuar:')}</strong> ${t('desligue o outro, renomeie o {file} deste servidor e reinicie. O painel vai oferecer Recuperar a lista.', { file: '<span class="mono">clientes.json</span>' })}</p>
<a class="btn sec" href="/">${t('Conferir de novo')}</a></div>`);
}

export function homePage({ clients, disk, stateError, error, lang = 'pt' }) {
  L = lang;
  const used = disk ? disk.total - disk.free : 0;
  const pct = disk && disk.total ? Math.round((used / disk.total) * 100) : 0;
  const alerts = clients.filter((c) => c.problem);
  const backups = clients.reduce((s, c) => s + (c.count || 0), 0);
  const size = clients.reduce((s, c) => s + (c.totalSize || 0), 0);
  const rows = clients.map((c) => `<tr>
<td class="c-main"><a class="name" href="/clientes/${esc(c.id)}">${esc(c.name)}</a></td>
<td class="r t2">${t('{n} de {keep}', { n: c.count, keep: c.keep })}</td>
<td class="r">${formatBytes(c.totalSize)}</td>
<td class="c-end">${lastCell(c)}</td>
</tr>`).join('');
  return layout(t('Clientes'), `
${hero(t('Clientes'), { lead: t('Os backups de cada sistema chegam aqui, são conferidos e ficam guardados.') })}
${error ? `<div class="alert">${esc(t(error))}</div>` : ''}
${stateError ? `<div class="alert"><strong>${t('A lista de clientes não está sendo salva no bucket.')}</strong> ${t('O Silo tenta de novo a cada hora e a cada mudança.')} <span class="mono small">${esc(stateError)}</span></div>` : ''}
${alerts.map((c) => `<div class="alert"><a href="/clientes/${esc(c.id)}">${esc(c.name)}</a>: ${esc(t(c.problem))}.</div>`).join('')}
<div class="bento rise">
${tile(t('Clientes'), clients.length, alerts.length ? t('{n} em alerta', { n: alerts.length }) : t('Todos em dia'))}
${tile(t('Backups guardados'), backups, formatBytes(size))}
${disk ? tile(t('Disco'), `${pct}%`, t('{used} de {total} · {free} livres', { used: formatBytes(used), total: formatBytes(disk.total), free: formatBytes(disk.free) }), `<div class="bar"><div style="width:${pct}%"></div></div>`) : ''}
</div>
${section(t('Todos os clientes'), '', clients.length ? `<div class="card flush"><table class="stack"><thead><tr><th>${t('Cliente')}</th><th class="r">${t('Backups')}</th><th class="r">${t('Espaço')}</th><th>${t('Último backup')}</th></tr></thead>
<tbody>${rows}</tbody></table></div>` : `<div class="card"><p class="empty">${t('Nenhum cliente ainda. Crie o primeiro abaixo.')}</p></div>`)}
${section(t('Novo cliente'), t('Cada cliente recebe um token próprio e um prompt pronto para conectar o sistema.'), `<div class="card">
<form method="post" action="/clientes" class="fields">
<label style="flex:1 1 260px">${t('Nome')}<input class="control" name="name" required maxlength="80" placeholder="${t('Ex.: Loja virtual')}"></label>
<label style="width:180px">${t('Manter os últimos')}<input class="control num" name="keep" type="number" min="1" max="1000" value="7" required></label>
<button class="btn" type="submit">${t('Criar cliente')}</button>
</form></div>`)}`);
}

// Prompt pronto para colar no projeto do cliente: o agente de lá implementa o envio dos backups.
// Um texto inteiro por idioma (é longo demais para frases soltas no dicionário).
export function connectPrompt(args) {
  return (PROMPT[L] || PROMPT.pt)(args);
}

const PROMPT = {};
PROMPT.pt = ({ client, token, baseUrl }) => `Implemente o envio automático de backups deste sistema para o meu Silo.

## Dados do Silo
- URL: ${baseUrl}
- Token deste cliente: ${token}
- Cliente no Silo: ${client.name} (${client.id})
- O Silo guarda os últimos ${client.keep} backups válidos deste cliente e apaga os mais antigos sozinho. Não implemente rotação do lado de cá.

Guarde a URL e o token em variáveis de ambiente (BACKUP_URL e BACKUP_TOKEN), nunca no código nem no git. Se o projeto tiver .env.example, documente as duas lá sem o valor real.

## O que fazer
1. Descubra como este sistema gera backup hoje. Se ainda não gera, crie a geração: banco de dados (PostgreSQL: pg_dump -Fc; MySQL: mysqldump | gzip; SQLite: .backup), arquivos enviados pelos usuários e qualquer estado persistente. Junte tudo num arquivo só (.tar.gz, por exemplo) se houver mais de uma parte.
2. Depois que o arquivo for gerado, envie para o Silo (veja abaixo).
3. Agende para rodar todo dia (cron, agendador do framework ou tarefa agendada da plataforma onde o sistema roda).
4. Registre em log o início, o fim, o tamanho e qualquer erro. Se o envio falhar, tente de novo algumas vezes com espera crescente.
5. Apague o arquivo temporário local só depois do envio confirmado.
6. Teste com um backup real e confirme que ele aparece como "válido" no painel do Silo.

## Como enviar
### Se o projeto tem Node 18+ (recomendado)
Baixe o helper oficial, que não tem dependências, manda em pedaços, retoma se a conexão cair e confere o sha256:

  curl -o enviar-backup.mjs ${baseUrl}/cliente/enviar-backup.mjs

Uso no código:

  import { enviarBackup } from './enviar-backup.mjs';
  await enviarBackup('/caminho/backup.tar.gz', {
    url: process.env.BACKUP_URL,
    token: process.env.BACKUP_TOKEN,
    nome: 'backup.tar.gz', // opcional: nome que aparece no painel
  });

Ou pela linha de comando: BACKUP_URL=... BACKUP_TOKEN=... node enviar-backup.mjs /caminho/backup.tar.gz

### Outras linguagens: protocolo em pedaços
Todas as requisições levam o cabeçalho Authorization: Bearer <BACKUP_TOKEN>.
1. POST ${baseUrl}/api/uploads com JSON {"filename": "backup.tar.gz", "size": <bytes>, "sha256": "<hex, opcional>"}. A resposta traz {"id", "offset", "chunkSize"}.
2. Envie o arquivo em pedaços de chunkSize bytes: PUT ${baseUrl}/api/uploads/<id>?offset=<posição> com os bytes crus no corpo (Content-Type: application/octet-stream). Se responder 409, o corpo traz {"offset"} com a posição certa: continue dali.
3. Se a conexão cair, GET ${baseUrl}/api/uploads/<id> devolve até onde o Silo já recebeu.
4. No fim, POST ${baseUrl}/api/uploads/<id>/complete com {"sha256": "<hex do arquivo inteiro>"}.
Cada requisição precisa terminar em menos de 60 segundos (proxies como o Traefik do Coolify cortam requisições mais longas), por isso não mande o arquivo inteiro numa requisição só.

## Teste de conexão
  curl -H "Authorization: Bearer ${token}" ${baseUrl}/api/ping
Deve responder {"ok":true,"client":"${client.id}",...}.`;

PROMPT.en = ({ client, token, baseUrl }) => `Implement automatic backup uploads from this system to my Silo backup server.

## Silo details
- URL: ${baseUrl}
- Token for this client: ${token}
- Client in Silo: ${client.name} (${client.id})
- Silo keeps the last ${client.keep} valid backups for this client and deletes older ones on its own. Do not implement rotation on this side.

Store the URL and the token in environment variables (BACKUP_URL and BACKUP_TOKEN), never in the code or in git. If the project has a .env.example, document both there without the real value.

## What to do
1. Find out how this system creates backups today. If it doesn't yet, create them: database (PostgreSQL: pg_dump -Fc; MySQL: mysqldump | gzip; SQLite: .backup), files uploaded by users and any persistent state. Bundle everything into a single file (.tar.gz, for example) if there is more than one part.
2. Once the file is created, send it to Silo (see below).
3. Schedule it to run every day (cron, the framework's scheduler or a scheduled task on the platform where the system runs).
4. Log the start, the end, the size and any error. If the upload fails, retry a few times with increasing delays.
5. Delete the local temporary file only after the upload is confirmed.
6. Test with a real backup and confirm it shows up as "valid" in Silo's panel.

## How to send
### If the project has Node 18+ (recommended)
Download the official helper. It has no dependencies, sends in chunks, resumes if the connection drops and checks the sha256:

  curl -o enviar-backup.mjs ${baseUrl}/cliente/enviar-backup.mjs

In code:

  import { enviarBackup } from './enviar-backup.mjs';
  await enviarBackup('/path/backup.tar.gz', {
    url: process.env.BACKUP_URL,
    token: process.env.BACKUP_TOKEN,
    nome: 'backup.tar.gz', // optional: name shown in the panel
  });

Or from the command line: BACKUP_URL=... BACKUP_TOKEN=... node enviar-backup.mjs /path/backup.tar.gz

### Other languages: chunked protocol
Every request carries the header Authorization: Bearer <BACKUP_TOKEN>.
1. POST ${baseUrl}/api/uploads with JSON {"filename": "backup.tar.gz", "size": <bytes>, "sha256": "<hex, optional>"}. The response has {"id", "offset", "chunkSize"}.
2. Send the file in chunks of chunkSize bytes: PUT ${baseUrl}/api/uploads/<id>?offset=<position> with the raw bytes in the body (Content-Type: application/octet-stream). If it answers 409, the body has {"offset"} with the right position: continue from there.
3. If the connection drops, GET ${baseUrl}/api/uploads/<id> returns how much Silo has already received.
4. At the end, POST ${baseUrl}/api/uploads/<id>/complete with {"sha256": "<hex of the whole file>"}.
Each request must finish in under 60 seconds (proxies such as Coolify's Traefik cut longer requests), so don't send the whole file in a single request.

## Connection test
  curl -H "Authorization: Bearer ${token}" ${baseUrl}/api/ping
It should answer {"ok":true,"client":"${client.id}",...}.`;

PROMPT.es = ({ client, token, baseUrl }) => `Implementa el envío automático de backups de este sistema a mi Silo.

## Datos de Silo
- URL: ${baseUrl}
- Token de este cliente: ${token}
- Cliente en Silo: ${client.name} (${client.id})
- Silo guarda los últimos ${client.keep} backups válidos de este cliente y borra los más antiguos automáticamente. No implementes rotación de este lado.

Guarda la URL y el token en variables de entorno (BACKUP_URL y BACKUP_TOKEN), nunca en el código ni en git. Si el proyecto tiene .env.example, documenta las dos ahí sin el valor real.

## Qué hacer
1. Averigua cómo genera backups este sistema hoy. Si todavía no los genera, crea la generación: base de datos (PostgreSQL: pg_dump -Fc; MySQL: mysqldump | gzip; SQLite: .backup), archivos subidos por los usuarios y cualquier estado persistente. Junta todo en un solo archivo (.tar.gz, por ejemplo) si hay más de una parte.
2. Cuando el archivo esté generado, envíalo a Silo (ver abajo).
3. Prográmalo para que se ejecute todos los días (cron, el programador del framework o una tarea programada de la plataforma donde corre el sistema).
4. Registra en el log el inicio, el fin, el tamaño y cualquier error. Si el envío falla, reinténtalo algunas veces con espera creciente.
5. Borra el archivo temporal local solo después de confirmar el envío.
6. Prueba con un backup real y confirma que aparece como "válido" en el panel de Silo.

## Cómo enviar
### Si el proyecto tiene Node 18+ (recomendado)
Descarga el helper oficial, que no tiene dependencias, envía por partes, retoma si se cae la conexión y verifica el sha256:

  curl -o enviar-backup.mjs ${baseUrl}/cliente/enviar-backup.mjs

En el código:

  import { enviarBackup } from './enviar-backup.mjs';
  await enviarBackup('/ruta/backup.tar.gz', {
    url: process.env.BACKUP_URL,
    token: process.env.BACKUP_TOKEN,
    nome: 'backup.tar.gz', // opcional: nombre que aparece en el panel
  });

O por línea de comandos: BACKUP_URL=... BACKUP_TOKEN=... node enviar-backup.mjs /ruta/backup.tar.gz

### Otros lenguajes: protocolo por partes
Todas las solicitudes llevan el encabezado Authorization: Bearer <BACKUP_TOKEN>.
1. POST ${baseUrl}/api/uploads con JSON {"filename": "backup.tar.gz", "size": <bytes>, "sha256": "<hex, opcional>"}. La respuesta trae {"id", "offset", "chunkSize"}.
2. Envía el archivo en partes de chunkSize bytes: PUT ${baseUrl}/api/uploads/<id>?offset=<posición> con los bytes crudos en el cuerpo (Content-Type: application/octet-stream). Si responde 409, el cuerpo trae {"offset"} con la posición correcta: sigue desde ahí.
3. Si se cae la conexión, GET ${baseUrl}/api/uploads/<id> devuelve hasta dónde ya recibió Silo.
4. Al final, POST ${baseUrl}/api/uploads/<id>/complete con {"sha256": "<hex del archivo completo>"}.
Cada solicitud tiene que terminar en menos de 60 segundos (proxies como el Traefik de Coolify cortan las solicitudes más largas), por eso no envíes el archivo entero en una sola solicitud.

## Prueba de conexión
  curl -H "Authorization: Bearer ${token}" ${baseUrl}/api/ping
Debe responder {"ok":true,"client":"${client.id}",...}.`;

function connectSection({ client, token, baseUrl }) {
  if (!token) {
    return section(t('Conectar o sistema'), t('Não dá para mostrar o token atual: o {secret} mudou ou não está definido (o token continua funcionando). Defina um {secret} fixo e gere um novo token para ver o token e o prompt. O antigo para de funcionar.', { secret: '<span class="mono">SESSION_SECRET</span>' }),
      `<form method="post" action="/clientes/${esc(client.id)}/token" data-confirm="${t('Gerar um novo token? O atual para de funcionar na hora.')}"><button class="btn" type="submit">${t('Gerar token')}</button></form>`);
  }
  return section(t('Conectar o sistema'), t('Cole o prompt no agente (Claude Code, Codex…) aberto no projeto do cliente. Ele já leva o token.'), `<div class="card">
<textarea id="prompt" class="control" readonly rows="9" aria-label="${t('Prompt para o projeto do cliente')}">${esc(connectPrompt({ client, token, baseUrl }))}</textarea>
<label>${t('Token')}
<div class="copy"><input id="tok" class="control mono" readonly value="${esc(token)}" data-select><button class="btn sec" type="button" data-copy="tok" data-done="${t('Copiado')}">${t('Copiar')}</button></div></label>
<details><summary>${t('Testar com curl')}</summary>
<pre>curl -H "Authorization: Bearer ${esc(token)}" ${esc(baseUrl)}/api/ping</pre>
<p class="small t2" style="margin-top:16px">${t('Para mandar um arquivo pequeno na mão (até 1 minuto de envio):')}</p>
<pre>curl -T backup.dump -H "Authorization: Bearer ${esc(token)}" "${esc(baseUrl)}/api/upload?filename=backup.dump"</pre></details>
</div>`, `<button class="btn" type="button" data-copy="prompt" data-done="${t('Copiado')}">${t('Copiar prompt')}</button>`);
}

// Confirmação antes de diminuir a retenção: diz quantos backups e de quais datas vão sair.
function confirmKeepCard(client, { values, toRemove }) {
  const n = toRemove.length;
  const items = toRemove.map((b) => `<li>${esc(b.originalName)} · <span class="num">${formatDate(b.createdAt)}</span>${b.status === 'corrompido' ? ` · ${t('corrompido')}` : ''}</li>`).join('');
  const hidden = Object.entries(values).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v ?? '')}">`).join('');
  return `<div class="alert" id="confirm-keep"><p><strong>${t(n === 1 ? 'Guardar só os últimos {keep} vai apagar 1 backup agora:' : 'Guardar só os últimos {keep} vai apagar {n} backups agora:', { keep: esc(values.keep), n })}</strong></p>
<ul style="margin:8px 0 12px 18px">${items}</ul>
<form method="post" action="/clientes/${esc(client.id)}" class="row">${hidden}<input type="hidden" name="confirm" value="1">
<button class="btn danger" type="submit">${t('Apagar {n} e salvar', { n })}</button> <a class="btn sec" href="/clientes/${esc(client.id)}">${t('Cancelar')}</a></form></div>`;
}

export function clientPage({ client, token, backups, pending, baseUrl, error, defaultAlertHours, confirmKeep, lang = 'pt' }) {
  L = lang;
  const total = backups.reduce((s, b) => s + (b.size || 0), 0);
  const last = backups[0]; // listBackups devolve do mais novo para o mais antigo
  const rows = backups.map((b) => `<tr>
<td class="c-main" style="word-break:break-word">${esc(b.originalName)}</td>
<td class="t2 num" style="white-space:nowrap">${formatDate(b.createdAt)}</td>
<td class="r">${formatBytes(b.size)}</td>
<td>${statusBadge(b.status)}</td>
<td class="r c-end"><span class="actions"><a class="link" href="/clientes/${esc(client.id)}/arquivos/${encodeURIComponent(b.file)}">${t('Baixar')}</a>
<form class="inline" method="post" action="/clientes/${esc(client.id)}/arquivos/${encodeURIComponent(b.file)}/excluir" data-confirm="${t('Excluir este backup? Não dá para desfazer.')}">
<button class="link danger" type="submit">${t('Excluir')}</button></form></span></td></tr>`).join('');
  const pend = pending.map((p) => {
    const pct = p.size ? Math.floor((p.received / p.size) * 100) : 0;
    return `<tr><td class="c-main" style="word-break:break-word">${esc(p.originalName || p.filename)}</td>
<td class="c-bar" style="width:30%"><div class="bar"><div style="width:${pct}%"></div></div></td>
<td class="r">${t('{received} de {size} ({pct}%)', { received: formatBytes(p.received), size: formatBytes(p.size), pct })}</td><td class="r t3 c-end">${ago(p.updatedAt)}</td></tr>`;
  }).join('');

  return layout(client.name, `
${hero(client.name, { back: true, lead: t('Guarda os últimos {keep} backups válidos e apaga os mais antigos sozinho.', { keep: client.keep }) })}
${error ? `<div class="alert">${esc(t(error))}</div>` : ''}
${confirmKeep ? confirmKeepCard(client, confirmKeep) : ''}
<div class="bento rise">
${tile(t('Último backup'), last ? ago(last.createdAt) : t('Nenhum'), last ? statusBadge(last.status) : t('Ainda não chegou nada.'))}
${tile(t('Backups'), t('{n} de {keep}', { n: backups.length, keep: client.keep }), backups.length === 1 ? t('1 arquivo guardado') : t('{n} arquivos guardados', { n: backups.length }))}
${tile(t('Espaço'), formatBytes(total), t('Somando todos os backups'))}
</div>

${connectSection({ client, token, baseUrl })}

${pending.length ? section(t('Recebendo agora'), '', `<div class="card flush"><table class="stack"><tbody>${pend}</tbody></table></div>`) : ''}

${section(t('Backups'), t('Cada arquivo é conferido assim que chega. Corrompido não conta para a guarda.'), backups.length ? `<div class="card flush"><table class="stack"><thead><tr><th>${t('Arquivo')}</th><th>${t('Recebido em')}</th><th class="r">${t('Tamanho')}</th><th>${t('Status')}</th><th></th></tr></thead>
<tbody>${rows}</tbody></table></div>` : `<div class="card"><p class="empty">${t('Nenhum backup recebido ainda.')}</p></div>`)}

${section(t('Configuração'), '', `<div class="card">
<form method="post" action="/clientes/${esc(client.id)}" class="fields">
<label style="flex:1 1 260px">${t('Nome')}<input class="control" name="name" value="${esc(client.name)}" required maxlength="80"></label>
<label style="width:180px">${confirmKeep ? `${t('Manter os últimos')} <span class="t3">${t('(atual: {keep})', { keep: client.keep })}</span>` : t('Manter os últimos')}<input class="control num" name="keep" type="number" min="1" max="1000" value="${esc(confirmKeep ? confirmKeep.values.keep : client.keep)}" required></label>
<label style="width:180px">${t('Alertar após (horas)')}<input class="control num" name="alertHours" type="number" min="1" max="8760" value="${client.alertHours || ''}" placeholder="${esc(defaultAlertHours)}"></label>
<button class="btn sec" type="submit">${t('Salvar')}</button></form>
<p class="small t2">${t('Quando chega um backup novo e válido, os que passam desse número são apagados, do mais antigo para o mais novo. Diminuir o número apaga os excedentes na hora, depois de você confirmar quais saem.')}</p>
<p class="small t2">${t('Sem backup válido por mais horas que isso, o cliente entra em alerta no painel e no /status. Vazio usa o padrão de {h} h; aumente para quem pode ficar dias sem enviar, como um PC desligado no fim de semana.', { h: esc(defaultAlertHours) })}</p>
</div>`)}

${section(t('Zona de perigo'), '', `<div class="card">
<div class="row spread"><div><h3>${t('Gerar novo token')}</h3><p class="t2" style="margin-top:4px">${t('O sistema fica desconectado até receber o novo.')}</p></div>
<form method="post" action="/clientes/${esc(client.id)}/token" data-confirm="${t('Gerar um novo token? O atual para de funcionar na hora.')}"><button class="btn sec" type="submit">${t('Gerar novo token')}</button></form></div>
<form method="post" action="/clientes/${esc(client.id)}/excluir" class="fields divide" data-confirm="${t('Excluir o cliente e TODOS os backups dele?')}">
<label style="flex:1 1 260px"><span>${t('Para excluir o cliente e todos os backups, digite {id}', { id: `<span class="mono">${esc(client.id)}</span>` })}</span><input class="control" name="confirm" autocomplete="off"></label>
<button class="btn danger" type="submit">${t('Excluir cliente')}</button></form>
</div>`)}`);
}

export function errorPage(status, message, lang = 'pt') {
  L = lang;
  return layout(t('Erro'), `${hero(String(status), { eyebrow: t('Erro'), lead: esc(t(message)) })}<p style="margin-top:32px"><a class="link" href="/">${t('Voltar para os clientes ›')}</a></p>`);
}
