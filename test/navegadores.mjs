// Usa o painel como uma pessoa, em Chromium, Firefox e WebKit (o motor do Safari), no computador e no celular.
// Também confere a acessibilidade com o axe-core. Precisa do Playwright, que NÃO é dependência do projeto:
//   npm i --no-save playwright@1.66.1 axe-core && npx playwright install chromium firefox webkit
//   node test/navegadores.mjs            (ou NAVEGADORES=firefox node test/navegadores.mjs)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { chromium, firefox, webkit, devices } from 'playwright';

const REPO = path.resolve(import.meta.dirname, '..');
const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const PORT = 3918;
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = 'senha-de-teste-navegador';
const ENGINES = { chromium, firefox, webkit };
const wanted = (process.env.NAVEGADORES || 'chromium,firefox,webkit').split(',');

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'OK    ' : 'FALHOU'} ${name}${extra ? ` (${extra})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const DATA = await fsp.mkdtemp(path.join(os.tmpdir(), 'silo-nav-'));
const srv = spawn(process.execPath, ['src/server.js'], {
  cwd: REPO, stdio: 'ignore',
  env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), ADMIN_PASSWORD: PASS, SESSION_SECRET: 'y'.repeat(64) },
});
for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch {} await sleep(100); }

// Erros de JavaScript e bloqueios da CSP aparecem no console: qualquer um reprova a página.
function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // "Failed to load resource" é só o navegador registrando um 401/400 esperado (senha errada, confirmação vazia).
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  return errors;
}
const fitsWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function axe(browser, url, cookies) {
  // bypassCSP só para injetar o axe (o resto do teste roda com a CSP). Sem animação: as seções abaixo da dobra
  // só aparecem ao rolar, e o axe mediria o contraste delas ainda transparentes.
  const ctx = await browser.newContext({ bypassCSP: true, locale: 'pt-BR', reducedMotion: 'reduce' });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(url);
  await page.addScriptTag({ path: AXE });
  const r = await page.evaluate(() => window.axe.run({ resultTypes: ['violations'] }));
  await ctx.close();
  return r.violations.filter((v) => ['serious', 'critical'].includes(v.impact))
    .flatMap((v) => v.nodes.map((n) => `${v.id} em ${n.target.join(' ')}${n.any[0]?.data?.contrastRatio ? ` (${n.any[0].data.contrastRatio}:1, ${n.any[0].data.fgColor} sobre ${n.any[0].data.bgColor})` : ''}`));
}

try {
  for (const name of wanted) {
    const browser = await ENGINES[name].launch();
    const tag = `[${name}]`;
    try {
      // Computador.
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, locale: 'pt-BR' });
      if (name === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
      const page = await ctx.newPage();
      const errors = watchErrors(page);

      await page.goto(`${BASE}/`);
      await page.fill('input[name=password]', 'errada');
      await page.click('button[type=submit]');
      const wrong = await page.locator('.alert', { hasText: 'Senha incorreta' }).waitFor({ timeout: 5000 }).then(() => 1, () => 0);
      await page.fill('input[name=password]', PASS);
      await page.click('button[type=submit]');
      await page.waitForURL(`${BASE}/`);
      check(`${tag} login: senha errada avisa, senha certa abre o painel`, wrong > 0 && (await page.locator('h1').innerText()).includes('Clientes'));

      await page.fill('form[action="/clientes"] input[name=name]', `Loja ${name}`);
      await page.click('form[action="/clientes"] button[type=submit]');
      await page.waitForURL(/\/clientes\/[a-z0-9-]+$/);
      const clientUrl = page.url();
      const token = await page.inputValue('#tok');
      check(`${tag} criar cliente leva à página dele com o token`, /^bk_/.test(token));

      await page.click('button[data-copy="tok"]');
      const copied = await page.waitForFunction(() => document.querySelector('button[data-copy="tok"]').textContent.trim() === 'Copiado', null, { timeout: 3000 }).then(() => 'Copiado', () => 'não mudou');
      let clip = 'sem permissão de leitura neste navegador';
      if (name === 'chromium') clip = (await page.evaluate(() => navigator.clipboard.readText())) === token ? 'conferida' : 'DIFERENTE';
      check(`${tag} botão Copiar copia o token e mostra "Copiado"`, copied === 'Copiado' && clip !== 'DIFERENTE', `área de transferência ${clip}`);

      // Um backup chega pela API e aparece como válido.
      const body = crypto.randomBytes(300_000);
      const up = await fetch(`${BASE}/api/upload?filename=banco.sql.gz&sha256=${sha(body)}`, { method: 'PUT', body, headers: { authorization: `Bearer ${token}` } });
      let valid = false;
      for (let i = 0; i < 50 && !valid; i++) { await sleep(100); await page.reload(); valid = (await page.locator('main').innerText()).includes('Válido'); }
      check(`${tag} backup enviado aparece como Válido`, up.ok && valid);

      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('a[href*="/arquivos/"]').first().click()]);
      const got = await fsp.readFile(await download.path());
      check(`${tag} download pelo navegador é idêntico`, sha(got) === sha(body), download.suggestedFilename());

      // Troca de idioma pelo rodapé mantém a página.
      await page.click('a[href="/idioma/en"]');
      await page.waitForLoadState();
      const en = await page.locator('main').innerText();
      check(`${tag} rodapé troca para inglês na mesma página`, page.url() === clientUrl && en.includes('Valid') && !en.includes('Válido'));
      await page.click('a[href="/idioma/pt"]');
      await page.waitForLoadState();

      // Confirmações: cancelar não apaga, aceitar apaga.
      page.once('dialog', (d) => d.dismiss());
      await page.locator('form[action*="/excluir"] button.link').first().click();
      await sleep(300);
      const kept = await page.locator('a[href*="/arquivos/"]').count();
      page.once('dialog', (d) => d.accept());
      await page.locator('form[action*="/excluir"] button.link').first().click();
      await page.waitForLoadState();
      await sleep(300);
      check(`${tag} excluir backup pede confirmação e respeita o Cancelar`, kept === 1 && (await page.locator('a[href*="/arquivos/"]').count()) === 0);

      const cookies = await ctx.cookies();
      for (const [label, url] of [['login', `${BASE}/login`], ['painel', `${BASE}/`], ['cliente', clientUrl]]) {
        const v = await axe(browser, url, label === 'login' ? [] : cookies);
        check(`${tag} acessibilidade (axe) sem problemas graves: ${label}`, v.length === 0, v.join(', '));
      }

      // Excluir o cliente exige digitar o id.
      const id = clientUrl.split('/').pop();
      page.on('dialog', (d) => d.accept());
      await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), page.click('form[action$="/excluir"].fields button[type=submit]')]);
      await page.locator('form[action$="/excluir"].fields input[name=confirm]').waitFor();
      const still = page.url() === clientUrl || (await page.locator('main').innerText()).includes('digite');
      await page.fill('form[action$="/excluir"].fields input[name=confirm]', id);
      await page.click('form[action$="/excluir"].fields button[type=submit]');
      await page.waitForURL(`${BASE}/`);
      check(`${tag} excluir cliente só com o id digitado`, still && !(await page.locator('main').innerText()).includes(`Loja ${name}`));

      await page.click('form[action="/logout"] button');
      await page.waitForURL(/\/login/);
      check(`${tag} sair volta para o login`, (await page.goto(`${BASE}/`)) && page.url().includes('/login'));
      check(`${tag} nenhum erro de JavaScript ou de CSP`, errors.length === 0, errors.slice(0, 3).join(' | '));
      await ctx.close();

      // Celular: nada passa da largura da tela.
      const phone = name === 'firefox' ? { viewport: { width: 390, height: 844 }, locale: 'pt-BR' } : { ...devices['iPhone 13'], locale: 'pt-BR' };
      const mctx = await browser.newContext(phone);
      const m = await mctx.newPage();
      const merr = watchErrors(m);
      const tooWide = [];
      await m.goto(`${BASE}/login`);
      if (!(await fitsWidth(m))) tooWide.push('login');
      await m.fill('input[name=password]', PASS);
      await m.click('button[type=submit]');
      await m.waitForURL(`${BASE}/`);
      if (!(await fitsWidth(m))) tooWide.push('painel');
      await m.fill('form[action="/clientes"] input[name=name]', 'No celular');
      await m.click('form[action="/clientes"] button[type=submit]');
      await m.waitForURL(/\/clientes\//);
      if (!(await fitsWidth(m))) tooWide.push('cliente');
      check(`${tag} celular: login, painel e cliente cabem na tela`, tooWide.length === 0 && merr.length === 0, [...tooWide, ...merr].join(', '));
      await mctx.close();
    } catch (err) {
      check(`${tag} teste rodou até o fim`, false, err.message.split('\n').slice(0, 4).join(' / '));
    } finally {
      await browser.close();
    }
  }
} finally {
  srv.kill();
  await sleep(300);
  await fsp.rm(DATA, { recursive: true, force: true }).catch(() => {});
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} de ${results.length} passaram`);
process.exit(bad ? 1 : 0);
