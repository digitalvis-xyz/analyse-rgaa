'use strict';
/**
 * Vérification automatique de Flash RGAA (test local, avant l'installation chez OVH).
 * Lancé par : docker compose -f docker-compose.local.yml run --rm tester
 *
 * 1. Contrôles bloquants : service, démo, protections de sécurité, mode stand,
 *    contacts, e-mails, export, intégration WordPress (CORS).
 * 2. Essai sur de vrais sites (test/sites-esr.txt) : informatif, n'échoue pas.
 * Résultats écrits dans test-results/ (rapport, CSV, captures).
 */
const fs = require('fs');
const path = require('path');

const API = (process.env.API_URL || 'http://localhost:8080').replace(/\/$/, '');
const MAILPIT = (process.env.MAILPIT_URL || '').replace(/\/$/, '');
const PUBLIC = (process.env.PUBLIC_BASE_URL || API).replace(/\/$/, '');
const OUT = process.env.OUT_DIR || '/out';
const STAND_KEY = process.env.STAND_KEY || '';
const ADMIN = process.env.ADMIN_PASSWORD || '';
const WP_ORIGIN = (process.env.ALLOWED_ORIGINS || '').split(',')[0].trim();
const NOTIFY_TO = process.env.NOTIFY_TO || '';
const SITES_FILE = process.env.SITES_FILE || path.join(__dirname, 'sites-esr.txt');
const SKIP_SITES = process.env.SKIP_SITES === '1';

const results = [];
const log = [];
const say = (s = '') => { console.log(s); log.push(s); };
let section = '';
const head = (t) => { section = t; say(`\n── ${t}`); };

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ section, name, ok: true });
    say(`  OK     ${name}${detail ? ' — ' + detail : ''}`);
  } catch (e) {
    results.push({ section, name, ok: false, error: e.message });
    say(`  ÉCHEC  ${name} — ${e.message}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

async function http(method, url, { body, headers = {}, redirect = 'manual', timeout = 70000 } = {}) {
  const res = await fetch(url, {
    method, redirect, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch { /* pas du JSON */ }
  return { status: res.status, headers: res.headers, buf, text: buf.toString('utf8'), json };
}
const scan = (url) => http('POST', `${API}/api/scan`, { body: { url, source: 'web' } });
const local = (u) => u.replace(PUBLIC, API); // les liens publics pointent vers localhost:8080, le testeur passe par le réseau Docker
/** Relit la boîte de test jusqu'à ce que le prédicat soit vrai (5 s au plus). */
async function waitMail(pred) {
  let msgs = [];
  for (let i = 0; i < 10; i++) {
    const r = await http('GET', `${MAILPIT}/api/v1/messages`);
    msgs = (r.json && r.json.messages) || [];
    if (pred(msgs)) break;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  return msgs;
}
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

async function main() {
  fs.mkdirSync(path.join(OUT, 'captures'), { recursive: true });
  say(`Flash RGAA — test local du ${new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}`);
  say(`Service testé : ${API}`);

  head('1. Service');
  let cfg;
  await check('Le service répond', async () => {
    const r = await http('GET', `${API}/healthz`);
    assert(r.status === 200 && r.json && r.json.ok, `healthz a répondu ${r.status}`);
  });
  await check('Configuration chargée', async () => {
    const r = await http('GET', `${API}/api/config`);
    cfg = r.json || {};
    assert(r.status === 200, `statut ${r.status}`);
    assert(cfg.automated >= 30, `seulement ${cfg.automated} critères automatisés`);
    assert(cfg.emailEnabled, 'SMTP non configuré : les e-mails ne partiront pas');
    return `${cfg.automated} critères RGAA testés automatiquement, e-mail activé`;
  });
  await check('En-têtes de sécurité sur la page d’accueil', async () => {
    const r = await http('GET', `${API}/`);
    const csp = r.headers.get('content-security-policy') || '';
    assert(r.status === 200, `statut ${r.status}`);
    assert(csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'"), 'CSP absente ou incomplète');
    assert(r.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options absent');
  });

  head('2. Analyse de la page de démonstration');
  let demo;
  await check('Analyse de « demo »', async () => {
    const t0 = Date.now();
    const r = await scan('demo');
    assert(r.status === 200, `statut ${r.status} : ${r.json && r.json.error}`);
    demo = r.json;
    assert(demo.summary.anomalie >= 8, `${demo.summary.anomalie} critères en anomalie, 9 attendus`);
    assert(demo.annotated >= 10, `${demo.annotated} éléments encadrés seulement`);
    return `${demo.summary.anomalie} critères en anomalie, ${demo.annotated} éléments encadrés, ${((Date.now() - t0) / 1000).toFixed(1)} s`;
  });
  await check('Listes complètes des critères (106 au total)', async () => {
    assert(demo, 'pas d’analyse');
    const s = demo.summary;
    assert(Array.isArray(demo.clean) && demo.clean.length === s.rienDetecte, `liste « sans anomalie » : ${demo.clean && demo.clean.length} au lieu de ${s.rienDetecte}`);
    assert(Array.isArray(demo.notApplicable) && demo.notApplicable.length === s.nonApplicable, 'liste « non applicables » incohérente');
    assert(Array.isArray(demo.manual) && demo.manual.length === s.manualOnly, `liste « non testables » : ${demo.manual && demo.manual.length} au lieu de ${s.manualOnly}`);
    const total = s.anomalie + s.aVerifier + demo.clean.length + demo.notApplicable.length + demo.manual.length;
    assert(total === 106, `total ${total} au lieu de 106`);
    assert(!demo.reportUrl, 'hors mode stand, le lien du rapport ne doit pas être donné sans formulaire');
    return `${s.anomalie} + ${s.aVerifier} + ${demo.clean.length} sans anomalie + ${demo.notApplicable.length} non applicables + ${demo.manual.length} non testables = 106`;
  });
  await check('Capture annotée générée', async () => {
    assert(demo, 'pas d’analyse');
    const r = await http('GET', API + demo.capture);
    assert(r.status === 200 && (r.headers.get('content-type') || '').includes('image/jpeg'), `statut ${r.status}`);
    assert(r.buf.length > 20000, `capture trop petite (${r.buf.length} octets)`);
    fs.writeFileSync(path.join(OUT, 'captures', '00-demo.jpg'), r.buf);
    return `${Math.round(r.buf.length / 1024)} Ko, copie dans test-results/captures/`;
  });

  head('3. Protections de sécurité (le serveur doit refuser chaque adresse)');
  const blocked = [
    ['Boucle locale', 'http://127.0.0.1/'],
    ['localhost', 'http://localhost/'],
    ['Métadonnées cloud OVH/AWS', 'http://169.254.169.254/latest/meta-data/'],
    ['Réseau privé', 'http://10.0.0.1/'],
    ['Réseau privé 192.168', 'http://192.168.1.1/'],
    ['IPv6 locale', 'http://[::1]/'],
    ['Conteneur voisin (nom Docker interne)', 'http://mailpit/'],
    ['Port non web', 'http://example.org:22/'],
    ['Fichier local', 'file:///etc/passwd'],
    ['Identifiants dans l’adresse', 'https://admin:secret@example.org/'],
  ];
  for (const [label, url] of blocked) {
    await check(label, async () => {
      const r = await scan(url);
      assert(r.status === 422, `accepté (statut ${r.status}) : ${url}`);
      return r.json && r.json.code;
    });
  }

  head('3 bis. Second verrou : une page piégée ne peut pas joindre le réseau interne');
  await check('Scripts et redirections d’une page analysée bloqués', async () => {
    assert(demo, 'pas d’analyse de démo (section 2)');
    const { chromium } = require('playwright-core');
    const { startEgressProxy } = require(path.join(__dirname, '..', 'src', 'egress-proxy'));
    // Cibles internes sur le port 80 (seul port web autorisé, pour éprouver la règle des adresses privées) :
    // l'adresse privée de ce conteneur dans le réseau Docker, et 127.0.0.1. Elles renvoient une vraie image :
    // une image ne s'affiche que si la requête atteint réellement la cible (une réponse 403 du proxy échoue).
    const img = (await http('GET', API + demo.capture)).buf;
    const srv = require('http').createServer((q, r) => {
      if (q.url === '/ok') { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end('{"ok":true}'); return; }
      r.writeHead(200, { 'Content-Type': 'image/jpeg' }); r.end(img);
    });
    await new Promise((ok, ko) => { srv.once('error', ko); srv.listen(80, '0.0.0.0', ok); });
    const privIp = Object.values(require('os').networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal).address;
    const targets = [`http://${privIp}/image.jpg`, 'http://127.0.0.1/image.jpg'];
    const trap = `<p id="o">…</p><script>Promise.all(${JSON.stringify(targets)}.map((u) => new Promise((done) => { const i = new Image(); i.onload = () => done('FUITE ' + u); i.onerror = () => done('bloqué'); i.src = u; }))).then((a) => { o.textContent = a.join(' | '); });</script>`;
    const probe = async (withProxy) => {
      const blockedHosts = [];
      const proxy = withProxy ? await startEgressProxy({ log: (_, host) => blockedHosts.push(host) }) : null;
      // Chromium bloque déjà certains appels vers le réseau privé : on désactive ce blocage natif
      // dans les deux passes, pour mesurer uniquement le proxy de sortie de Flash RGAA.
      const noNativeGuard = '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults';
      const browser = await chromium.launch({ args: ['--no-sandbox', noNativeGuard], ...(proxy ? { proxy: { server: proxy.url, bypass: '<-loopback>' } } : {}) });
      try {
        const page = await browser.newPage();
        await page.route('http://page-piegee.test/', (r) => r.fulfill({ contentType: 'text/html', body: trap }));
        await page.route('http://redirection.test/', (r) => r.fulfill({ status: 302, headers: { Location: `http://${privIp}/ok` } }));
        await page.goto('http://page-piegee.test/');
        await page.waitForFunction(() => !document.getElementById('o').textContent.includes('…'), null, { timeout: 20000 });
        const scripts = await page.textContent('#o');
        let redirect = '';
        try { await page.goto('http://redirection.test/', { timeout: 10000 }); redirect = await page.content(); } catch { redirect = ''; }
        return { scripts, redirectLeak: redirect.includes('"ok":true'), blockedHosts };
      } finally { await browser.close(); if (proxy) proxy.server.close(); }
    };
    try {
      const control = await probe(false);
      assert((control.scripts.match(/FUITE/g) || []).length === 2 && control.redirectLeak, `témoin sans protection non concluant (${control.scripts}) : le test ne prouverait rien`);
      const guarded = await probe(true);
      assert(!guarded.scripts.includes('FUITE'), `fuite détectée : ${guarded.scripts}`);
      assert(!guarded.redirectLeak, 'la redirection vers le réseau interne a abouti');
      assert(guarded.blockedHosts.length >= 2, 'le proxy n’a enregistré aucun refus : le navigateur ne passe peut-être pas par lui');
      return `témoin sans protection : 3 fuites ; avec protection : 0 fuite, ${guarded.blockedHosts.length} connexions refusées par le proxy (${[...new Set(guarded.blockedHosts)].join(', ')})`;
    } finally { srv.close(); }
  });

  head('4. Mode stand');
  let standCookie = '';
  await check('Une mauvaise clé n’active rien', async () => {
    const r = await http('GET', `${API}/?stand=mauvaise-cle`);
    assert(!(r.headers.get('set-cookie') || '').includes('fr_stand'), 'cookie stand délivré avec une mauvaise clé');
  });
  await check('La bonne clé active le mode stand', async () => {
    assert(STAND_KEY, 'STAND_KEY absent de .env.local');
    const r = await http('GET', `${API}/?stand=${encodeURIComponent(STAND_KEY)}`);
    const c = r.headers.get('set-cookie') || '';
    assert(c.includes('fr_stand=') && /HttpOnly/i.test(c), 'cookie absent ou non HttpOnly');
    standCookie = c.split(';')[0];
    const cfg2 = await http('GET', `${API}/api/config`, { headers: { Cookie: standCookie } });
    assert(cfg2.json && cfg2.json.stand === true, 'le service ne reconnaît pas le mode stand');
  });
  await check('Rapport complet accessible sans formulaire en mode stand', async () => {
    const r = await http('POST', `${API}/api/scan`, { body: { url: 'demo' }, headers: { Cookie: standCookie } });
    assert(r.status === 200 && r.json.reportUrl, 'pas de lien de rapport après l’analyse en mode stand');
    const page = await http('GET', local(r.json.reportUrl));
    assert(page.status === 200 && page.text.includes('Critères à vérifier par un auditeur'), `rapport : statut ${page.status}`);
    return 'lien donné dès l’analyse, rapport avec la liste des critères à vérifier';
  });

  head('5. Contacts, rapport et e-mails');
  const email = `camille.test+${Date.now()}@univ-exemple.fr`;
  let report;
  await check('Un formulaire incomplet est refusé avec des messages clairs', async () => {
    const r = await http('POST', `${API}/api/lead`, { body: { scanId: demo && demo.id, email: 'pas-une-adresse' } });
    assert(r.status === 400 && r.json.errors && r.json.errors.email && r.json.errors.consent, `statut ${r.status}`);
    return Object.keys(r.json.errors).join(', ');
  });
  await check('Un contact valide est enregistré', async () => {
    const r = await http('POST', `${API}/api/lead`, {
      headers: { Cookie: standCookie },
      body: {
        scanId: demo.id, nom: '=HYPERLINK("http://x") Camille Test', email, etablissement: 'Université d’Exemple',
        fonction: 'RSSI', recontact: true, consent: true, interet: 'chaud', note: 'Test automatique',
      },
    });
    assert(r.status === 200 && r.json.reportUrl, `statut ${r.status} : ${r.json && r.json.error}`);
    assert(r.json.emailSent === true, 'e-mail non envoyé (voir les lignes [mail] du journal)');
    report = r.json.reportUrl;
    return 'e-mail envoyé';
  });
  await check('Le rapport détaillé s’ouvre', async () => {
    const r = await http('GET', local(report));
    assert(r.status === 200 && r.text.includes('Pré-analyse RGAA'), `statut ${r.status}`);
    assert((r.headers.get('x-robots-tag') || '').includes('noindex'), 'rapport indexable par les moteurs');
    fs.writeFileSync(path.join(OUT, 'rapport-demo.html'), r.text);
    return 'copie dans test-results/rapport-demo.html';
  });
  await check('Un rapport inconnu renvoie 404', async () => {
    const r = await http('GET', `${API}/r/${'0'.repeat(32)}`);
    assert(r.status === 404, `statut ${r.status}`);
  });
  if (MAILPIT) {
    let msgs = [];
    const inbox = async () => {
      for (let i = 0; i < 10; i++) {
        const r = await http('GET', `${MAILPIT}/api/v1/messages`);
        msgs = (r.json && r.json.messages) || [];
        if (JSON.stringify(msgs).includes(email)) return;
        await new Promise((ok) => setTimeout(ok, 500));
      }
    };
    await check('Le visiteur reçoit son rapport par e-mail', async () => {
      await inbox();
      const m = msgs.find((x) => JSON.stringify(x.To || []).includes(email));
      assert(m, 'aucun e-mail reçu dans Mailpit');
      assert(String(m.Subject).startsWith('Votre pré-analyse RGAA'), `objet inattendu : ${m.Subject}`);
      return `« ${m.Subject} »`;
    });
    if (NOTIFY_TO) {
      await check('L’équipe commerciale est prévenue', async () => {
        const isAlert = (x) => JSON.stringify(x.To || []).includes(NOTIFY_TO) && String(x.Subject).includes('Université d’Exemple');
        msgs = await waitMail((list) => list.some(isAlert));
        const m = msgs.find(isAlert);
        assert(m, `aucune alerte reçue pour ${NOTIFY_TO}`);
        return `« ${m.Subject} »`;
      });
    }
  } else {
    say('  (boîte mail de test non configurée : vérification des e-mails ignorée)');
  }

  head('5 bis. Contact sans analyse (bouton du bandeau)');
  const contactEmail = `dominique.test+${Date.now()}@univ-exemple.fr`;
  await check('Un contact incomplet est refusé', async () => {
    const r = await http('POST', `${API}/api/contact`, { body: { email: 'faux' } });
    assert(r.status === 400 && r.json.errors && r.json.errors.email && r.json.errors.consent, `statut ${r.status}`);
  });
  await check('Un contact avec le seul e-mail est enregistré', async () => {
    const r = await http('POST', `${API}/api/contact`, { body: { email: contactEmail, site: 'www.univ-exemple.fr', message: 'Analyse impossible sur le stand', consent: true } });
    assert(r.status === 200, `statut ${r.status} : ${r.json && r.json.error}`);
    return r.json.emailSent ? 'accusé de réception envoyé' : 'enregistré (e-mail non configuré)';
  });
  if (MAILPIT) {
    await check('Le visiteur et l’équipe reçoivent un e-mail', async () => {
      const toVisitor = (x) => JSON.stringify(x.To || []).includes(contactEmail);
      const toTeam = (x) => !NOTIFY_TO || (JSON.stringify(x.To || []).includes(NOTIFY_TO) && String(x.Subject).includes(contactEmail));
      const msgs = await waitMail((list) => list.some(toVisitor) && list.some(toTeam));
      assert(msgs.some((x) => JSON.stringify(x.To || []).includes(contactEmail)), 'aucun accusé de réception');
      if (NOTIFY_TO) assert(msgs.some(toTeam), 'aucune alerte à l’équipe');
    });
  }

  head('6. Export des contacts');
  await check('Export refusé sans mot de passe', async () => {
    const r = await http('GET', `${API}/admin/leads.csv`);
    assert(r.status === 401, `statut ${r.status}`);
  });
  await check('Export refusé avec un mauvais mot de passe', async () => {
    const r = await http('GET', `${API}/admin/leads.csv`, { headers: { Authorization: basic('admin', 'faux') } });
    assert(r.status === 401, `statut ${r.status}`);
  });
  await check('Export du CSV avec le bon mot de passe', async () => {
    const r = await http('GET', `${API}/admin/leads.csv`, { headers: { Authorization: basic('admin', ADMIN) } });
    assert(r.status === 200, `statut ${r.status}`);
    const line = r.text.split('\n').find((l) => l.includes(email));
    assert(line, 'le contact de test est absent du CSV');
    assert(line.includes('"\'=HYPERLINK'), 'formule non neutralisée (injection CSV possible)');
    assert(line.includes('"stand"') && line.includes('"chaud"'), 'source « stand » ou intérêt manquant');
    const contactLine = r.text.split('\n').find((l) => l.includes(contactEmail));
    assert(contactLine && contactLine.includes('"contact"') && contactLine.includes('www.univ-exemple.fr'), 'le contact sans analyse est absent du CSV');
    return 'contact présent, formule neutralisée, champs stand présents';
  });

  head('7. Intégration WordPress (accès depuis un autre site)');
  await check('Le site WordPress autorisé peut appeler le service', async () => {
    assert(WP_ORIGIN, 'ALLOWED_ORIGINS vide');
    const r = await http('OPTIONS', `${API}/api/scan`, { headers: { Origin: WP_ORIGIN, 'Access-Control-Request-Method': 'POST' } });
    assert(r.headers.get('access-control-allow-origin') === WP_ORIGIN, 'en-tête CORS absent');
    return WP_ORIGIN;
  });
  await check('Un autre site est refusé', async () => {
    const r = await http('OPTIONS', `${API}/api/scan`, { headers: { Origin: 'https://site-inconnu.example', 'Access-Control-Request-Method': 'POST' } });
    assert(!r.headers.get('access-control-allow-origin'), 'un site inconnu est autorisé');
  });

  const failed = results.filter((r) => !r.ok);
  say(`\n${results.length - failed.length}/${results.length} contrôles réussis.`);

  // ── Vrais sites : informatif
  let sites = [];
  try { sites = fs.readFileSync(SITES_FILE, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')); } catch { /* pas de liste */ }
  if (SKIP_SITES || !sites.length) {
    say('\nEssai sur de vrais sites : ignoré.');
  } else {
    say(`\n── 8. Essai sur ${sites.length} vrais sites (informatif, 2 à la fois)`);
    const rows = [];
    const queue = sites.map((s, i) => ({ s, i }));
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const t0 = Date.now();
        let row;
        try {
          const r = await scan(job.s);
          if (r.status === 200) {
            const j = r.json;
            const cap = await http('GET', API + j.capture).catch(() => null);
            const file = `${String(job.i + 1).padStart(2, '0')}-${job.s.replace(/^https?:\/\//, '').replace(/[^a-z0-9.-]+/gi, '_').slice(0, 60)}.jpg`;
            if (cap && cap.status === 200) fs.writeFileSync(path.join(OUT, 'captures', file), cap.buf);
            row = { site: job.s, resultat: 'analysé', duree_s: ((Date.now() - t0) / 1000).toFixed(1), anomalies: j.summary.anomalie, a_verifier: j.summary.aVerifier, encadres: j.annotated, capture: file, erreur: '' };
          } else {
            row = { site: job.s, resultat: 'échec', duree_s: ((Date.now() - t0) / 1000).toFixed(1), anomalies: '', a_verifier: '', encadres: '', capture: '', erreur: (r.json && r.json.error) || `statut ${r.status}` };
          }
        } catch (e) {
          row = { site: job.s, resultat: 'échec', duree_s: ((Date.now() - t0) / 1000).toFixed(1), anomalies: '', a_verifier: '', encadres: '', capture: '', erreur: e.message };
        }
        rows[job.i] = row;
        say(`  ${row.resultat === 'analysé' ? 'OK   ' : 'ÉCHEC'}  ${row.site.padEnd(34)} ${String(row.duree_s).padStart(5)} s  ${row.resultat === 'analysé' ? `${row.anomalies} anomalies, ${row.a_verifier} à vérifier` : row.erreur}`);
      }
    };
    await Promise.all([worker(), worker()]);
    const cols = ['site', 'resultat', 'duree_s', 'anomalies', 'a_verifier', 'encadres', 'capture', 'erreur'];
    const csv = '﻿' + cols.join(';') + '\n' + rows.map((r) => cols.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(';')).join('\n') + '\n';
    fs.writeFileSync(path.join(OUT, 'resultats-sites.csv'), csv);
    const ok = rows.filter((r) => r.resultat === 'analysé');
    const avg = ok.length ? (ok.reduce((a, r) => a + Number(r.duree_s), 0) / ok.length).toFixed(1) : '-';
    say(`  ${ok.length}/${rows.length} sites analysés, durée moyenne ${avg} s.`);
    say('  Ouvrez test-results/captures/ : vérifiez que la page est lisible (bandeau cookies, page d’erreur, anti-robot).');
    say('  Détail : test-results/resultats-sites.csv. À usage interne : ne pas afficher sur le stand.');
  }

  fs.writeFileSync(path.join(OUT, 'rapport-tests.txt'), log.join('\n') + '\n');
  say(failed.length
    ? `\nRÉSULTAT : ${failed.length} contrôle(s) en échec. Corrigez avant l’installation chez OVH. Journal du service : docker compose -f docker-compose.local.yml logs flash-rgaa`
    : '\nRÉSULTAT : tous les contrôles bloquants sont réussis. L’outil est prêt pour l’installation chez OVH.');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('Erreur inattendue du script de test :', e); process.exit(2); });
