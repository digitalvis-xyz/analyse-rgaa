'use strict';
/**
 * Référentiel RGAA 4.1.2 et rattachement des résultats axe-core aux critères.
 * axe-core (>= 4.11) étiquette ses règles avec des tags « RGAA-x.y.z »
 * (thématique.critère.test) : on s'appuie sur ces tags, sans table maison.
 */
const fs = require('fs');
const path = require('path');

const ref = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'rgaa-criteria.json'), 'utf8'));
const CRITERIA = ref.criteria; // 106 critères
const BY_ID = new Map(CRITERIA.map((c) => [c.id, c]));

// Conseils de correction courts, rédigés pour le rapport (fallback : texte d'aide axe).
const ADVICE = {
  '1.1': 'Ajouter un attribut alt pertinent aux images porteuses d’information ; alt="" pour les images décoratives.',
  '1.5': 'Proposer une alternative accessible aux CAPTCHA.',
  '2.1': 'Donner un attribut title explicite à chaque iframe.',
  '2.2': 'Rendre le titre de chaque iframe pertinent et unique.',
  '3.2': 'Augmenter le contraste texte / fond : 4,5:1 minimum, 3:1 pour les textes de grande taille.',
  '4.3': 'Fournir des sous-titres synchronisés pour les vidéos.',
  '4.10': 'Ne pas déclencher de son automatiquement, ou permettre de l’arrêter.',
  '5.2': 'Rendre le résumé des tableaux de données pertinent.',
  '5.4': 'Associer le titre d’un tableau via l’élément caption.',
  '5.7': 'Relier chaque cellule de données à ses en-têtes (th, scope ou headers).',
  '6.1': 'Faire en sorte que le nom accessible d’un lien reprenne son intitulé visible.',
  '6.2': 'Donner un intitulé à chaque lien (texte, alt de l’image-lien ou aria-label).',
  '7.1': 'Corriger les rôles et attributs ARIA invalides ou incomplets des composants.',
  '7.3': 'Rendre les zones défilantes et cadres contrôlables au clavier.',
  '8.2': 'Corriger le code source généré (identifiants dupliqués notamment).',
  '8.3': 'Déclarer la langue par défaut sur l’élément html (lang="fr").',
  '8.4': 'Utiliser un code de langue valide (fr, en…).',
  '8.5': 'Donner à chaque page un élément title.',
  '8.8': 'Utiliser des codes de langue valides pour les changements de langue.',
  '9.1': 'Structurer la page avec des titres h1 à h6 cohérents, sans faux titres stylés.',
  '9.2': 'Structurer le document avec les zones header, nav, main et footer.',
  '9.3': 'Baliser correctement les listes (ul, ol, li, dl).',
  '10.4': 'Autoriser le zoom : ne pas bloquer user-scalable ni maximum-scale.',
  '10.6': 'Rendre les liens du texte visibles autrement que par la seule couleur.',
  '10.8': 'Ne pas masquer aux technologies d’assistance des contenus focalisables.',
  '11.1': 'Associer une étiquette (label) à chaque champ de formulaire.',
  '11.2': 'Rendre chaque étiquette unique et pertinente.',
  '11.9': 'Donner un intitulé pertinent à chaque bouton.',
  '11.13': 'Renseigner l’attribut autocomplete des champs de données personnelles.',
  '12.7': 'Ajouter un lien d’évitement vers le contenu principal.',
  '12.8': 'Garder un ordre de tabulation cohérent.',
  '13.1': 'Ne pas imposer de rafraîchissement ou de redirection automatique.',
  '13.8': 'Permettre de contrôler les contenus en mouvement ou clignotants.',
  '13.9': 'Ne pas bloquer l’orientation de l’écran.',
};

/** Ensemble des critères au moins partiellement testés par axe-core. */
function automatedCriteria(axeRules) {
  const set = new Set();
  for (const r of axeRules) for (const t of r.tags) { const m = /^RGAA-(\d+\.\d+)\.\d+$/.exec(t); if (m) set.add(m[1]); }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function criteriaOf(tags) {
  const out = new Set();
  for (const t of tags) { const m = /^RGAA-(\d+\.\d+)\.\d+$/.exec(t); if (m) out.add(m[1]); }
  return [...out];
}

/**
 * Agrège les résultats axe par critère RGAA.
 * Statuts (vocabulaire volontairement prudent, jamais « conforme ») :
 *   anomalie       : au moins une violation détectée
 *   a-verifier     : cas que l'outil ne peut trancher seul
 *   rien-detecte   : règles exécutées sans anomalie détectée
 *   non-applicable : aucun élément concerné dans la page
 */
function aggregate(axeResults, coveredIds, maxNodes = 8) {
  const map = new Map(coveredIds.map((id) => [id, { id, ...BY_ID.get(id), status: 'non-applicable', violations: 0, incomplete: 0, rules: [], advice: ADVICE[id] || '' }]));
  const add = (bucket, kind) => {
    for (const r of bucket) {
      for (const cid of criteriaOf(r.tags)) {
        const c = map.get(cid); if (!c) continue;
        const n = r.nodes ? r.nodes.length : 0;
        if (kind === 'violations') c.violations += n;
        if (kind === 'incomplete') c.incomplete += n;
        if (kind === 'violations' || kind === 'incomplete') {
          c.rules.push({
            kind, ruleId: r.id, help: r.help, description: r.description, helpUrl: r.helpUrl,
            count: n,
            nodes: (r.nodes || []).slice(0, maxNodes).map((nd) => ({
              target: Array.isArray(nd.target) ? nd.target.join(' ') : String(nd.target),
              html: String(nd.html || '').slice(0, 300),
              summary: String(nd.failureSummary || '').slice(0, 500),
            })),
          });
        }
        if (kind === 'passes' && c.status === 'non-applicable') c.status = 'rien-detecte';
      }
    }
  };
  add(axeResults.passes || [], 'passes');
  add(axeResults.incomplete || [], 'incomplete');
  add(axeResults.violations || [], 'violations');
  for (const c of map.values()) {
    if (c.violations > 0) c.status = 'anomalie';
    else if (c.incomplete > 0) c.status = 'a-verifier';
  }
  const criteria = [...map.values()];
  const count = (s) => criteria.filter((c) => c.status === s).length;
  return {
    criteria,
    summary: {
      anomalie: count('anomalie'),
      aVerifier: count('a-verifier'),
      rienDetecte: count('rien-detecte'),
      nonApplicable: count('non-applicable'),
      automated: criteria.length,
      manualOnly: CRITERIA.length - criteria.length,
      total: CRITERIA.length,
    },
  };
}

module.exports = { CRITERIA, BY_ID, ADVICE, automatedCriteria, aggregate, source: ref.source };
