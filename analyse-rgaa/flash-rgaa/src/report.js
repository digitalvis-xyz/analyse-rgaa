'use strict';
/** Rendu du rapport détaillé (page web et e-mail). Tout contenu issu du site analysé est échappé. */
const config = require('./config');
const rgaa = require('./rgaa');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const host = (u) => { try { return new URL(u).host; } catch { return u; } };
const fmtDate = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });

const STATUS_LABEL = {
  anomalie: 'Anomalie détectée',
  'a-verifier': 'À vérifier manuellement',
  'rien-detecte': 'Aucune anomalie détectée automatiquement',
  'non-applicable': 'Non applicable sur cette page',
};

const DISCLAIMER = `Cette pré-analyse automatique porte sur une seule page et sur les seuls tests automatisables du RGAA 4.1.2 : ${'{N}'} critères sur 106, et souvent une partie seulement de leurs tests. Elle ne donne pas de taux de conformité et ne remplace pas un audit de conformité, seul opposable pour la déclaration d’accessibilité.`;
const disclaimer = (scan) => DISCLAIMER.replace('{N}', scan.summary.automated);

function criterionBlock(c) {
  const rules = c.rules.map((r) => `
      <div class="rule">
        <p class="rule-h"><span class="pill ${r.kind === 'violations' ? 'pill-ko' : 'pill-warn'}">${r.kind === 'violations' ? 'Anomalie' : 'À vérifier'}</span> ${esc(r.help)} <span class="muted">(${r.count} élément${r.count > 1 ? 's' : ''})</span></p>
        <ul class="nodes">${r.nodes.map((n) => `<li><code class="sel">${esc(n.target)}</code><pre><code>${esc(n.html)}</code></pre></li>`).join('')}</ul>
        ${r.count > r.nodes.length ? `<p class="muted">… et ${r.count - r.nodes.length} autre(s).</p>` : ''}
      </div>`).join('');
  return `
    <section class="crit crit-${c.status}" aria-labelledby="c-${esc(c.id.replace('.', '-'))}">
      <h3 id="c-${esc(c.id.replace('.', '-'))}">Critère ${esc(c.id)} —${esc(c.topic)}</h3>
      <p class="crit-title">${esc(c.title)}</p>
      <p><strong>${STATUS_LABEL[c.status]}</strong></p>
      ${c.advice ? `<p class="advice"><strong>Piste de correction :</strong> ${esc(c.advice)}</p>` : ''}
      ${rules}
    </section>`;
}

function reportPage(scan, token) {
  const order = { anomalie: 0, 'a-verifier': 1 };
  const shown = scan.criteria.filter((c) => c.status in order).sort((a, b) => order[a.status] - order[b.status] || a.id.localeCompare(b.id, undefined, { numeric: true }));
  const clean = scan.criteria.filter((c) => c.status === 'rien-detecte').map((c) => c.id);
  const s = scan.summary;
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Rapport de pré-analyse RGAA — ${esc(scan.isDemo ? 'page de démonstration' : host(scan.url))} — ${esc(config.appName)}</title>
<link rel="stylesheet" href="/assets/report.css">
</head>
<body>
<a class="skip" href="#contenu">Aller au contenu</a>
<header class="top" role="banner"><img class="logo" src="/assets/logo-mlcom.svg" alt="mlcom" width="112" height="25"><p class="brand">Pré-analyse RGAA</p></header>
<main id="contenu" role="main">
  <h1>Pré-analyse RGAA</h1>
  <p class="lead">${esc(scan.isDemo ? 'Page de démonstration' : scan.url)}<br><span class="muted">Analysée le ${esc(fmtDate(scan.createdAt))} · ${esc(scan.engine)}</span></p>

  <h2>Synthèse</h2>
  <ul class="kpis">
    <li class="kpi kpi-ko"><span class="n">${s.anomalie}</span> critère${s.anomalie > 1 ? 's' : ''} en anomalie</li>
    <li class="kpi kpi-warn"><span class="n">${s.aVerifier}</span> à vérifier</li>
    <li class="kpi"><span class="n">${s.rienDetecte}</span> sans anomalie détectée</li>
    <li class="kpi kpi-muted"><span class="n">${s.manualOnly}</span> non testables automatiquement</li>
  </ul>
  <p class="note">${esc(disclaimer(scan))}</p>

  <h2>Capture annotée</h2>
  <figure class="shot">
    <img src="/r/${esc(token)}/capture.jpg" alt="Capture de la page analysée. ${scan.annotated} élément(s) en anomalie sont encadrés en rose et étiquetés avec le numéro du critère RGAA concerné. Le détail figure ci-dessous.">
  </figure>

  <h2>Détail par critère</h2>
  ${shown.length ? shown.map(criterionBlock).join('') : '<p>Aucune anomalie ni point à vérifier détecté automatiquement sur cette page.</p>'}
  ${clean.length ? `<h2>Critères sans anomalie détectée automatiquement</h2><p>${clean.map(esc).join(', ')}.</p><p class="muted">« Sans anomalie détectée » ne signifie pas « conforme » : la partie manuelle de ces critères reste à vérifier.</p>` : ''}
  ${manualSection(scan)}

  <h2>Aller plus loin</h2>
  <p>Un audit de conformité RGAA vérifie les 106 critères sur un échantillon de pages représentatif, avec les technologies d’assistance. Il produit le taux de conformité, la grille d’audit et la déclaration d’accessibilité.</p>
  <p>Contact : <a href="mailto:${esc(config.contactEmail)}">${esc(config.contactEmail)}</a></p>
  <p class="sign">L’équipe mlcom</p>
</main>
<footer class="foot" role="contentinfo">
  <p>${esc(rgaa.source)}. Moteur de tests : axe-core (Deque Systems, MPL 2.0). Ce rapport est conservé ${config.retentionDays} jours puis supprimé automatiquement.</p>
</footer>
</body>
</html>`;
}

function emailForVisitor(scan, reportUrl) {
  const s = scan.summary;
  const site = scan.isDemo ? 'la page de démonstration' : host(scan.url);
  const subject = `Votre pré-analyse RGAA — ${site}`;
  const text = `Bonjour,

Voici le rapport de pré-analyse RGAA de ${site} :
${reportUrl}

En bref :
- ${s.anomalie} critère(s) RGAA en anomalie
- ${s.aVerifier} à vérifier manuellement
- ${s.manualOnly} critères non testables automatiquement

${disclaimer(scan)}

Le rapport reste en ligne ${config.retentionDays} jours. Pour un audit de conformité complet, répondez simplement à ce message.

L'équipe mlcom`;
  const html = `<p>Bonjour,</p>
<p>Voici le rapport de pré-analyse RGAA de <strong>${esc(site)}</strong> :<br><a href="${esc(reportUrl)}">Consulter le rapport détaillé</a></p>
<ul><li><strong>${s.anomalie}</strong> critère(s) RGAA en anomalie</li><li><strong>${s.aVerifier}</strong> à vérifier manuellement</li><li><strong>${s.manualOnly}</strong> critères non testables automatiquement</li></ul>
<p style="color:#555">${esc(disclaimer(scan))}</p>
<p>Le rapport reste en ligne ${config.retentionDays} jours. Pour un audit de conformité complet, répondez simplement à ce message.</p>
<p>L’équipe mlcom</p>`;
  return { subject, text, html };
}

/** Les critères que le test automatique ne couvre pas, regroupés par thématique, à parcourir avec le client. */
function manualSection(scan) {
  const covered = new Set(scan.criteria.map((c) => c.id));
  const manual = rgaa.CRITERIA.filter((c) => !covered.has(c.id));
  if (!manual.length) return '';
  const topics = [...new Set(manual.map((c) => c.topic))];
  return `<h2>Critères à vérifier par un auditeur (${manual.length})</h2>
  <p>Le test automatique ne couvre pas ces critères : ils demandent une vérification humaine, avec les technologies d’assistance.</p>
  <details class="manual"><summary>Afficher les ${manual.length} critères</summary>
  ${topics.map((t) => `<h3>${esc(t)}</h3><ul class="manual-list">${manual.filter((c) => c.topic === t).map((c) => `<li><span class="id">${esc(c.id)}</span> ${esc(c.title)}</li>`).join('')}</ul>`).join('')}
  </details>`;
}

function emailForContact(lead) {
  const subject = 'Votre demande auprès de mlcom';
  const text = `Bonjour,

Merci pour votre intérêt. Nous avons bien reçu votre demande${lead.site_analyse ? ` concernant ${lead.site_analyse}` : ''} et revenons vers vous rapidement.

L'équipe mlcom`;
  const html = `<p>Bonjour,</p><p>Merci pour votre intérêt. Nous avons bien reçu votre demande${lead.site_analyse ? ` concernant <strong>${esc(lead.site_analyse)}</strong>` : ''} et revenons vers vous rapidement.</p><p>L’équipe mlcom</p>`;
  return { subject, text, html };
}

function emailForSalesContact(lead) {
  const subject = `[${config.appName}] Contact à rappeler — ${lead.etablissement || lead.email}${lead.interet ? ` (${lead.interet})` : ''}`;
  const text = Object.entries({
    Nom: lead.nom, 'E-mail': lead.email, Établissement: lead.etablissement, Fonction: lead.fonction,
    'Site à analyser': lead.site_analyse, Intérêt: lead.interet, Message: lead.note, Source: lead.source,
  }).map(([k, v]) => `${k} : ${v ?? ''}`).join('\n');
  return { subject, text };
}

function emailForSales(lead, scan, reportUrl) {
  const subject = `[${config.appName}] Nouveau contact — ${lead.etablissement} (${lead.interet || lead.source})`;
  const text = Object.entries({
    Nom: lead.nom, 'E-mail': lead.email, Établissement: lead.etablissement, Fonction: lead.fonction,
    'Souhaite être recontacté·e': lead.recontact, Intérêt: lead.interet, Note: lead.note, Source: lead.source,
    'Site analysé': scan.url, Anomalies: scan.summary.anomalie, 'À vérifier': scan.summary.aVerifier, Rapport: reportUrl,
  }).map(([k, v]) => `${k} : ${v ?? ''}`).join('\n');
  return { subject, text };
}

module.exports = { reportPage, emailForVisitor, emailForSales, emailForContact, emailForSalesContact, esc, disclaimer, STATUS_LABEL };
