'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');
const scanner = require('./scanner');
const report = require('./report');
const mailer = require('./mailer');
const rgaa = require('./rgaa');

const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const FONCTIONS = ['DSI / direction du numérique', 'RSSI', 'Ingénieur·e systèmes et réseaux', 'Développeur·se', 'Chef·fe de projet numérique', 'Communication / web', 'Référent·e accessibilité', 'Autre'];
const INTERETS = ['', 'chaud', 'tiède', 'froid'];
const SOURCES = ['web', 'qr', 'wordpress', 'linkedin', 'email'];

// ---------- utilitaires HTTP ----------
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};
const HTML_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
}
function json(res, status, obj, extra = {}) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
}
function sendFile(res, file, extra = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': type, 'Content-Length': st.size, ...(type.startsWith('text/html') ? { 'Content-Security-Policy': HTML_CSP } : {}), ...extra });
    fs.createReadStream(file).pipe(res);
  });
}
function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}
function clientIp(req) {
  if (config.trustProxy) { const xff = req.headers['x-forwarded-for']; if (xff) return String(xff).split(',')[0].trim(); }
  return req.socket.remoteAddress || '';
}
function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}
const standToken = () => (config.standKey ? crypto.createHmac('sha256', config.standKey).update('flash-rgaa-stand').digest('hex') : null);
function isStand(req) {
  const t = standToken(); const c = cookies(req).fr_stand;
  return Boolean(t && c && c.length === t.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(t)));
}
function corsHeaders(req) {
  const o = req.headers.origin;
  if (o && config.allowedOrigins.includes(o)) return { 'Access-Control-Allow-Origin': o, Vary: 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' };
  return {};
}
function checkAdmin(req) {
  if (!config.adminPassword) return false;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const [u, ...p] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
  const pass = p.join(':');
  const a = crypto.createHash('sha256').update(pass).digest(); const b = crypto.createHash('sha256').update(config.adminPassword).digest();
  return u === 'admin' && crypto.timingSafeEqual(a, b);
}

// ---------- limite de débit ----------
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now(); const windowStart = now - 3600000;
  const arr = (hits.get(ip) || []).filter((t) => t > windowStart);
  if (arr.length >= config.rateLimitPerHour) { hits.set(ip, arr); return true; }
  arr.push(now); hits.set(ip, arr); return false;
}
setInterval(() => { const ws = Date.now() - 3600000; for (const [k, v] of hits) { const f = v.filter((t) => t > ws); if (f.length) hits.set(k, f); else hits.delete(k); } }, 600000).unref();

// ---------- vues publiques ----------
const byId = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true });
const brief = (c) => ({ id: c.id, topic: c.topic, title: c.title });
// Critères que le moteur ne teste pas du tout : à vérifier par un auditeur.
const MANUAL = rgaa.CRITERIA.filter((c) => !scanner.COVERED.includes(c.id)).map(brief);

/** Crée (une seule fois) le lien du rapport détaillé d'une analyse. */
function ensureReportUrl(scan) {
  let token = scan.reportToken;
  if (!token) {
    token = store.newId();
    store.linkReportToken(token, scan.id);
    store.updateScan(scan.id, { reportToken: token });
    scan.reportToken = token;
  }
  return `${config.publicBaseUrl}/r/${token}`;
}

function publicScan(id, s, extra = {}) {
  return {
    ...extra,
    id,
    url: s.url,
    isDemo: s.isDemo,
    title: s.title,
    durationMs: s.durationMs,
    summary: s.summary,
    annotated: s.annotated,
    disclaimer: report.disclaimer(s),
    capture: `/api/scan/${id}/capture.jpg`,
    criteria: s.criteria
      .filter((c) => c.status === 'anomalie' || c.status === 'a-verifier')
      .sort((a, b) => (a.status === b.status ? a.id.localeCompare(b.id, undefined, { numeric: true }) : a.status === 'anomalie' ? -1 : 1))
      .map((c) => ({ id: c.id, topic: c.topic, title: c.title, status: c.status, statusLabel: report.STATUS_LABEL[c.status], elements: c.violations || c.incomplete })),
    clean: s.criteria.filter((c) => c.status === 'rien-detecte').sort(byId).map(brief),
    notApplicable: s.criteria.filter((c) => c.status === 'non-applicable').sort(byId).map(brief),
    manual: MANUAL,
  };
}

const str = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const cors = corsHeaders(req);

  if (req.method === 'OPTIONS') return send(res, 204, '', cors);

  if (req.method === 'GET' && p === '/healthz') return json(res, 200, { ok: true, ...scanner.queueState() });

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    const k = url.searchParams.get('stand');
    if (k !== null) {
      if (config.standKey && k === config.standKey) {
        const secure = config.publicBaseUrl.startsWith('https') ? '; Secure' : '';
        return send(res, 303, '', { Location: '/', 'Set-Cookie': `fr_stand=${standToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}${secure}` });
      }
      return send(res, 303, '', { Location: '/' });
    }
    return sendFile(res, path.join(PUBLIC, 'index.html'), { 'Cache-Control': 'no-cache' });
  }

  if (req.method === 'GET' && (p.startsWith('/assets/') || p.startsWith('/demo'))) {
    const rel = p === '/demo' ? '/demo/index.html' : p.endsWith('/') ? p + 'index.html' : p;
    const file = path.normalize(path.join(PUBLIC, decodeURIComponent(rel)));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Not found');
    return sendFile(res, file, { 'Cache-Control': 'public, max-age=300', ...(p.startsWith('/assets/') ? { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } : {}) });
  }

  if (req.method === 'GET' && p === '/api/config') {
    return json(res, 200, {
      appName: config.appName, stand: isStand(req), automated: scanner.COVERED.length, total: 106,
      fonctions: FONCTIONS, privacyContact: config.privacyContact, leadRetention: config.leadRetention,
      retentionDays: config.retentionDays, emailEnabled: mailer.enabled(),
    }, cors);
  }

  if (req.method === 'POST' && p === '/api/scan') {
    let body; try { body = await readJson(req); } catch (e) { return json(res, e.status || 400, { error: 'Requête invalide.' }, cors); }
    const stand = isStand(req);
    if (!stand && rateLimited(clientIp(req))) return json(res, 429, { error: 'Vous avez atteint la limite d’analyses pour l’heure. Réessayez plus tard.' }, cors);
    const id = store.newId();
    try {
      const result = await scanner.scan(body.url, path.join(config.dataDir, 'scans'), id);
      const data = { ...result, id, createdAt: new Date().toISOString(), source: stand ? 'stand' : (SOURCES.includes(body.source) ? body.source : 'web') };
      store.saveScan(id, data);
      console.log(`[scan] ${data.source} ${result.isDemo ? 'demo' : new URL(result.url).host} ${result.summary.anomalie}KO/${result.summary.aVerifier}? ${result.durationMs}ms`);
      // Mode stand : lien du rapport complet disponible tout de suite, sans formulaire.
      return json(res, 200, publicScan(id, data, stand ? { reportUrl: ensureReportUrl(data) } : {}), cors);
    } catch (e) {
      if (e.expose) return json(res, 422, { error: e.message, code: e.code }, cors);
      console.error('[scan] erreur', e);
      return json(res, 500, { error: 'L’analyse a échoué. Réessayez ou testez une autre page.' }, cors);
    }
  }

  let m;
  if (req.method === 'GET' && (m = /^\/api\/scan\/([a-f0-9]{32})\/capture\.jpg$/.exec(p))) {
    const f = store.screenshotPath(m[1]);
    return f ? sendFile(res, f, { 'Cache-Control': 'private, max-age=3600', ...cors, 'Cross-Origin-Resource-Policy': 'cross-origin' }) : send(res, 404, 'Not found');
  }

  if (req.method === 'POST' && p === '/api/lead') {
    let b; try { b = await readJson(req); } catch (e) { return json(res, e.status || 400, { error: 'Requête invalide.' }, cors); }
    const scan = store.getScan(b.scanId);
    if (!scan) return json(res, 404, { error: 'Analyse introuvable ou expirée. Relancez une analyse.' }, cors);
    const lead = {
      nom: str(b.nom), email: str(b.email, 254).toLowerCase(), etablissement: str(b.etablissement),
      fonction: FONCTIONS.includes(b.fonction) ? b.fonction : '', recontact: b.recontact ? 'oui' : 'non',
    };
    const errors = {};
    if (!lead.nom) errors.nom = 'Indiquez vos nom et prénom.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) errors.email = 'Indiquez une adresse e-mail valide, par exemple prenom.nom@univ-exemple.fr.';
    if (!lead.etablissement) errors.etablissement = 'Indiquez votre établissement.';
    if (b.consent !== true) errors.consent = 'Cochez la case pour recevoir le rapport.';
    if (Object.keys(errors).length) return json(res, 400, { error: 'Le formulaire contient des erreurs.', errors }, cors);

    const stand = isStand(req);
    const reportUrl = ensureReportUrl(scan);
    const full = {
      ...lead, date: new Date().toISOString(), source: stand ? 'stand' : scan.source,
      interet: stand && INTERETS.includes(b.interet) ? b.interet : '', note: stand ? str(b.note, 1000) : '',
      site_analyse: scan.isDemo ? 'démo' : scan.url, anomalies: scan.summary.anomalie, a_verifier: scan.summary.aVerifier, rapport: reportUrl,
    };
    store.appendLead(full);
    const mail = report.emailForVisitor(scan, reportUrl);
    const emailSent = await mailer.send({ to: lead.email, ...mail, replyTo: config.contactEmail.includes('@') ? config.contactEmail : undefined });
    if (config.notifyTo) mailer.send({ to: config.notifyTo, ...report.emailForSales(full, scan, reportUrl) });
    console.log(`[lead] ${full.source} ${lead.etablissement}`);
    return json(res, 200, { reportUrl, emailSent }, cors);
  }

  // Contact sans analyse (bouton « Contact » du bandeau) : si l'outil ne marche pas, on garde le contact.
  if (req.method === 'POST' && p === '/api/contact') {
    let b; try { b = await readJson(req); } catch (e) { return json(res, e.status || 400, { error: 'Requête invalide.' }, cors); }
    const stand = isStand(req);
    if (!stand && rateLimited('contact:' + clientIp(req))) return json(res, 429, { error: 'Trop de demandes envoyées. Réessayez plus tard.' }, cors);
    const c = {
      nom: str(b.nom), email: str(b.email, 254).toLowerCase(), etablissement: str(b.etablissement),
      site: str(b.site, 300), message: str(b.message, 1000),
    };
    const errors = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email)) errors.email = 'Indiquez une adresse e-mail valide, par exemple prenom.nom@univ-exemple.fr.';
    if (b.consent !== true) errors.consent = 'Cochez la case pour être recontacté·e.';
    if (Object.keys(errors).length) return json(res, 400, { error: 'Le formulaire contient des erreurs.', errors }, cors);
    const full = {
      date: new Date().toISOString(), source: stand ? 'stand-contact' : 'contact',
      nom: c.nom, email: c.email, etablissement: c.etablissement, fonction: FONCTIONS.includes(b.fonction) ? b.fonction : '',
      recontact: 'oui', interet: stand && INTERETS.includes(b.interet) ? b.interet : '',
      note: [c.message, stand ? str(b.note, 1000) : ''].filter(Boolean).join(' | '),
      site_analyse: c.site, anomalies: '', a_verifier: '', rapport: '',
    };
    store.appendLead(full);
    const emailSent = await mailer.send({ to: c.email, ...report.emailForContact(full), replyTo: config.contactEmail.includes('@') ? config.contactEmail : undefined });
    if (config.notifyTo) mailer.send({ to: config.notifyTo, ...report.emailForSalesContact(full) });
    console.log(`[contact] ${full.source} ${c.etablissement || '-'}`);
    return json(res, 200, { emailSent }, cors);
  }

  if (req.method === 'GET' && (m = /^\/r\/([a-f0-9]{32})(\/capture\.jpg)?$/.exec(p))) {
    const scan = store.findByReportToken(m[1]);
    if (!scan) return send(res, 404, 'Rapport introuvable ou expiré.', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (m[2]) { const f = store.screenshotPath(scan.id); return f ? sendFile(res, f, { 'Cache-Control': 'private, max-age=3600' }) : send(res, 404, 'Not found'); }
    return send(res, 200, report.reportPage(scan, m[1]), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': HTML_CSP, 'Cache-Control': 'private, no-cache', 'X-Robots-Tag': 'noindex, nofollow' });
  }

  if (req.method === 'GET' && p === '/admin/leads.csv') {
    if (!checkAdmin(req)) return send(res, 401, 'Authentification requise', { 'WWW-Authenticate': 'Basic realm="Flash RGAA", charset="UTF-8"' });
    return send(res, 200, store.leadsCsv(), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="leads-flash-rgaa-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' });
  }

  return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'Erreur interne.' }); else res.end(); });
});
server.requestTimeout = 120000;

if (require.main === module) {
  server.listen(config.port, config.host, () => {
    console.log(`${config.appName} sur ${config.publicBaseUrl} (port ${config.port}) — ${scanner.COVERED.length} critères RGAA testés automatiquement (partiellement)`);
    if (!config.standKey) console.warn('STAND_KEY non défini : le mode stand est désactivé.');
    if (!mailer.enabled()) console.warn('SMTP non configuré : les rapports ne seront pas envoyés par e-mail (lien affiché à l’écran).');
  });
  const purge = () => { const n = store.purge(); if (n) console.log(`[purge] ${n} fichier(s) supprimé(s)`); };
  purge(); setInterval(purge, 3600000).unref();
  const stop = async () => { await scanner.shutdown(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

module.exports = { server };
