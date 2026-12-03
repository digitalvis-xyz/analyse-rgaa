'use strict';
/**
 * Moteur de scan : Chromium headless (Playwright) + axe-core (règles RGAA),
 * capture annotée de la page. Une seule instance Chromium, un contexte isolé
 * par analyse, file d'attente bornée.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const axe = require('axe-core');
const config = require('./config');
const { startEgressProxy, resolvePublic } = require('./egress-proxy');
const rgaa = require('./rgaa');

const AXE_SOURCE = axe.source;
const AXE_FR = fs.readFileSync(require.resolve('axe-core/locales/fr.json'), 'utf8');
const COVERED = rgaa.automatedCriteria(axe.getRules());
const DEMO_ORIGIN = 'https://demo.flash-rgaa.test';
const DEMO_DIR = path.join(__dirname, '..', 'public', 'demo');
const VIEWPORT = { width: 1366, height: 900 };
const MAX_SHOT_HEIGHT = 2600;

class UserError extends Error {
  constructor(code, message) { super(message); this.code = code; this.expose = true; }
}

/** Normalise et contrôle l'URL saisie. Renvoie une URL absolue. */
async function normalizeUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new UserError('EMPTY', 'Saisissez l’adresse d’un site.');
  if (raw.length > 2048) throw new UserError('TOO_LONG', 'Adresse trop longue.');
  if (/^d[ée]mo$/i.test(raw)) return DEMO_ORIGIN + '/';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
  let u;
  try { u = new URL(raw); } catch { throw new UserError('INVALID', 'Cette adresse n’est pas valide.'); }
  if (u.origin === new URL(config.publicBaseUrl).origin && u.pathname.startsWith('/demo')) return DEMO_ORIGIN + '/';
  if (!['http:', 'https:'].includes(u.protocol)) throw new UserError('PROTOCOL', 'Seules les adresses http et https sont acceptées.');
  if (u.username || u.password) throw new UserError('CREDENTIALS', 'Les adresses avec identifiants ne sont pas acceptées.');
  if (u.port && !['80', '443'].includes(u.port)) throw new UserError('PORT', 'Seuls les ports web standard (80, 443) sont acceptés.');
  try { await resolvePublic(u.hostname); } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') throw new UserError('NOTFOUND', 'Ce site est introuvable. Vérifiez l’adresse.');
    throw new UserError('BLOCKED', 'Seuls les sites publics peuvent être analysés.');
  }
  u.hash = '';
  return u.toString();
}

let browserPromise = null;
let proxy = null;

async function getBrowser() {
  if (!proxy) proxy = await startEgressProxy({ log: (...a) => console.log('[egress]', ...a) });
  if (!browserPromise) {
    const args = ['--disable-dev-shm-usage', '--disable-quic'];
    if (config.chromiumNoSandbox) args.push('--no-sandbox');
    browserPromise = chromium.launch({
      headless: true,
      args,
      executablePath: config.chromiumPath || undefined,
      // "<-loopback>" : force aussi localhost/127.0.0.1 à passer par le proxy (donc refusé).
      proxy: { server: proxy.url, bypass: '<-loopback>' },
    }).then((b) => { b.on('disconnected', () => { browserPromise = null; }); return b; })
      .catch((e) => { browserPromise = null; throw e; });
  }
  return browserPromise;
}

async function serveDemo(route) {
  const u = new URL(route.request().url());
  const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, '') || 'index.html';
  const file = path.join(DEMO_DIR, rel.endsWith('/') || rel === '.' ? 'index.html' : rel);
  if (!file.startsWith(DEMO_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const idx = path.join(file, 'index.html');
    if (file.startsWith(DEMO_DIR) && fs.existsSync(idx)) return route.fulfill({ path: idx, contentType: 'text/html; charset=utf-8' });
    return route.fulfill({ status: 404, body: 'Not found' });
  }
  return route.fulfill({ path: file });
}

/** Dessine dans la page les encadrés numérotés des éléments en anomalie. */
function annotateInPage(items) {
  const layer = document.createElement('div');
  layer.setAttribute('data-flash-rgaa-overlay', '');
  layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  const seen = new Set();
  let drawn = 0;
  for (const it of items) {
    let el = null;
    try { el = document.querySelector(it.selector); } catch { el = null; }
    // Les cibles « page entière » (html, body, head) ne sont pas encadrées : détaillées dans le rapport.
    if (!el || seen.has(el) || el === document.documentElement || el === document.body || el.closest('head')) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const x = r.left + window.scrollX; const y = r.top + window.scrollY;
    const box = document.createElement('div');
    box.style.cssText = `position:absolute;left:${x - 3}px;top:${y - 3}px;width:${Math.max(r.width, 8) + 6}px;height:${Math.max(r.height, 8) + 6}px;border:3px solid #D6246E;border-radius:4px;background:rgba(214,36,110,.10);box-sizing:border-box;`;
    const tag = document.createElement('div');
    tag.textContent = it.label;
    tag.style.cssText = `position:absolute;left:${x - 3}px;top:${Math.max(y - 30, 0)}px;background:#D6246E;color:#fff;font:700 16px/1 system-ui,sans-serif;padding:6px 8px;border-radius:4px;`;
    layer.append(box, tag);
    if (++drawn >= 60) break;
  }
  document.body.appendChild(layer);
  return drawn;
}

async function runScan(targetUrl, outDir, id) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: VIEWPORT,
    bypassCSP: true, // permet d'injecter axe-core même si la page a une CSP stricte
    acceptDownloads: false,
    serviceWorkers: 'block',
    locale: 'fr-FR',
    userAgent: undefined,
  });
  const started = Date.now();
  try {
    await context.route(`${DEMO_ORIGIN}/**`, serveDemo);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    let response;
    try {
      response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    } catch (e) {
      throw new UserError('UNREACHABLE', 'Le site n’a pas répondu à temps ou a refusé la connexion.');
    }
    if (response && response.status() >= 400) {
      throw new UserError('HTTP_' + response.status(), `Le site a répondu avec une erreur (${response.status()}).`);
    }
    await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(1200);

    await page.evaluate(AXE_SOURCE);
    const results = await page.evaluate(async (fr) => {
      // eslint-disable-next-line no-undef
      axe.configure({ locale: JSON.parse(fr) });
      // eslint-disable-next-line no-undef
      return axe.run(document, {
        runOnly: { type: 'tag', values: ['RGAAv4'] },
        resultTypes: ['violations', 'incomplete'],
      });
    }, AXE_FR);

    const agg = rgaa.aggregate(results, COVERED);

    // Annotations : un encadré par élément en anomalie, étiqueté du n° de critère.
    const items = [];
    for (const c of agg.criteria) {
      // « region » (9.2) encadrerait des pans entiers de page : détaillé dans le rapport, pas dessiné.
      for (const r of c.rules) if (r.kind === 'violations' && r.ruleId !== 'region') for (const n of r.nodes) items.push({ selector: n.target, label: c.id });
    }
    const drawn = await page.evaluate(annotateInPage, items).catch(() => 0);

    const fullHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)).catch(() => VIEWPORT.height);
    const shotFile = path.join(outDir, `${id}.jpg`);
    await page.screenshot({
      path: shotFile, type: 'jpeg', quality: 72, fullPage: true,
      clip: { x: 0, y: 0, width: VIEWPORT.width, height: Math.min(Math.max(fullHeight, VIEWPORT.height), MAX_SHOT_HEIGHT) },
      timeout: 15000,
    });

    const meta = await page.evaluate(() => ({ title: document.title || '', lang: document.documentElement.getAttribute('lang') || '' }));
    return {
      url: targetUrl === DEMO_ORIGIN + '/' ? 'Page de démonstration' : targetUrl,
      finalUrl: page.url(),
      isDemo: targetUrl.startsWith(DEMO_ORIGIN),
      title: meta.title.slice(0, 200),
      durationMs: Date.now() - started,
      annotated: drawn,
      engine: `axe-core ${axe.version}`,
      ...agg,
    };
  } finally {
    await context.close().catch(() => {});
  }
}

// File d'attente bornée
let active = 0;
const waiting = [];
function schedule(task) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      active++;
      try { resolve(await task()); } catch (e) { reject(e); } finally {
        active--;
        const next = waiting.shift(); if (next) next();
      }
    };
    if (active < config.maxConcurrent) run();
    else if (waiting.length >= config.maxQueue) reject(new UserError('BUSY', 'Beaucoup d’analyses en cours. Réessayez dans une minute.'));
    else waiting.push(run);
  });
}

async function scan(input, outDir, id) {
  const url = await normalizeUrl(input);
  return schedule(() => Promise.race([
    runScan(url, outDir, id),
    new Promise((_, rej) => setTimeout(() => rej(new UserError('TIMEOUT', 'L’analyse a pris trop de temps. Réessayez ou testez une autre page.')), config.scanTimeoutMs)),
  ]));
}

async function shutdown() {
  if (browserPromise) { const b = await browserPromise.catch(() => null); if (b) await b.close().catch(() => {}); }
  if (proxy) proxy.server.close();
}

module.exports = { scan, normalizeUrl, shutdown, UserError, COVERED, queueState: () => ({ active, waiting: waiting.length }) };
