/*!
 * Flash RGAA — widget de pré-analyse RGAA (mlcom)
 * Se monte dans tout élément [data-flash-rgaa]. Attributs optionnels :
 *   data-api="https://rgaa.mlcom.fr"  (URL du service ; défaut : même origine)
 *   data-source="wordpress"           (origine du contact pour le suivi des leads)
 * Tout élément [data-frgaa-contact] de la page ouvre le formulaire de contact.
 */
(function () {
  'use strict';

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var plural = function (n, one, many) { return n + ' ' + (n > 1 ? many : one); };
  var uid = 0;
  var widgets = [];
  var lastUrl = '';

  function api(base, path, body) {
    // Cookies (mode stand) envoyés seulement en même origine ; en intégration WordPress, pas de cookie.
    var cred = base ? 'omit' : 'same-origin';
    var opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: cred } : { credentials: cred };
    return fetch(base + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) { var e = new Error(data.error || 'Une erreur est survenue. Réessayez.'); e.data = data; throw e; }
        return data;
      });
    }, function () { throw new Error('Connexion impossible au service d’analyse. Vérifiez votre réseau.'); });
  }

  // ---------- petits gabarits partagés ----------

  var REQ = '<span class="frgaa-req" aria-hidden="true">*</span>';

  function field(id, name, label, type, auto, opts) {
    opts = opts || {};
    var hint = opts.hint ? '<p class="frgaa-hint" id="' + id + '-' + name + '-hint">' + opts.hint + '</p>' : '';
    var describedBy = (opts.hint ? id + '-' + name + '-hint ' : '') + id + '-' + name + '-err';
    var control = type === 'textarea'
      ? '<textarea id="' + id + '-' + name + '" name="' + name + '" rows="3" aria-describedby="' + describedBy + '"></textarea>'
      : '<input id="' + id + '-' + name + '" name="' + name + '" type="' + type + '"' + (auto ? ' autocomplete="' + auto + '"' : '') +
        (opts.required ? ' required' : '') + (opts.value ? ' value="' + esc(opts.value) + '"' : '') +
        (type === 'url' || name === 'site' ? ' spellcheck="false" autocapitalize="off"' : '') + ' aria-describedby="' + describedBy + '">';
    return '<div class="frgaa-field' + (opts.wide ? ' frgaa-field--wide' : '') + '">' +
      '<label for="' + id + '-' + name + '">' + label + (opts.required ? ' ' + REQ : '') + '</label>' + hint + control +
      '<p class="frgaa-error" id="' + id + '-' + name + '-err" hidden></p></div>';
  }

  function selectFonction(id, fonctions) {
    var options = (fonctions || []).map(function (f) { return '<option>' + esc(f) + '</option>'; }).join('');
    return '<div class="frgaa-field"><label for="' + id + '-fonction">Fonction</label>' +
      '<select id="' + id + '-fonction" name="fonction"><option value="">Choisir (facultatif)</option>' + options + '</select></div>';
  }

  // Champs réservés à l'équipe sur le stand : repliés par défaut, ouverts d'un clic.
  function internalFields(id) {
    return '<details class="frgaa-internal">' +
      '<summary>Usage interne mlcom</summary>' +
      '<fieldset><legend class="frgaa-sr">Qualification du contact</legend>' +
        '<p class="frgaa-mini-label" id="' + id + '-interet-l">Intérêt</p>' +
        '<div class="frgaa-radios" role="radiogroup" aria-labelledby="' + id + '-interet-l">' + ['chaud', 'tiède', 'froid'].map(function (v) {
          return '<span><input type="radio" name="interet" id="' + id + '-i-' + v + '" value="' + v + '"><label for="' + id + '-i-' + v + '">' + v.charAt(0).toUpperCase() + v.slice(1) + '</label></span>';
        }).join('') + '</div>' +
        '<div class="frgaa-field"><label for="' + id + '-note">Note</label><textarea id="' + id + '-note" name="note" rows="2"></textarea></div>' +
      '</fieldset></details>';
  }

  function consentField(id, text) {
    return '<div class="frgaa-check"><input type="checkbox" id="' + id + '-consent" name="consent" required aria-describedby="' + id + '-consent-err">' +
      '<label for="' + id + '-consent">' + text + ' ' + REQ + '</label></div>' +
      '<p class="frgaa-error" id="' + id + '-consent-err" hidden></p>';
  }

  function rgpdNote(c) {
    return '<p class="frgaa-rgpd">Responsable du traitement : mlcom. Données utilisées uniquement pour répondre à votre demande, jamais cédées. Conservation : ' +
      esc(c.leadRetention || '') + '. Accès, rectification, suppression : ' + esc(c.privacyContact || '') + '.</p>';
  }

  /** Affiche les erreurs renvoyées par le serveur à côté des champs, et place le focus sur la première. */
  function showErrors(form, id, e, names) {
    names.forEach(function (n) {
      var el = form.querySelector('#' + id + '-' + n + '-err'); if (el) { el.hidden = true; el.textContent = ''; }
      var input = form.querySelector('[name="' + n + '"]'); if (input) input.removeAttribute('aria-invalid');
    });
    var summary = form.querySelector('.frgaa-summary');
    var errors = (e && e.data && e.data.errors) || {};
    var first = null;
    Object.keys(errors).forEach(function (n) {
      var el = form.querySelector('#' + id + '-' + n + '-err');
      var input = form.querySelector('[name="' + n + '"]');
      if (el) { el.textContent = errors[n]; el.hidden = false; }
      if (input) { input.setAttribute('aria-invalid', 'true'); if (!first) first = input; }
    });
    var count = Object.keys(errors).length;
    summary.textContent = count ? 'Le formulaire contient ' + plural(count, 'erreur', 'erreurs') + '. Corrigez ' + (count > 1 ? 'les champs signalés' : 'le champ signalé') + '.' : e.message;
    summary.hidden = false;
    (first || summary).focus();
  }

  function clearErrors(form, id, names) {
    names.forEach(function (n) {
      var el = form.querySelector('#' + id + '-' + n + '-err'); if (el) { el.hidden = true; el.textContent = ''; }
      var input = form.querySelector('[name="' + n + '"]'); if (input) input.removeAttribute('aria-invalid');
    });
    var summary = form.querySelector('.frgaa-summary'); if (summary) summary.hidden = true;
  }

  function critItems(items) {
    return items.map(function (c) {
      return '<li><span class="frgaa-tag">' + esc(c.id) + '</span><span>' + esc(c.title) + '</span></li>';
    }).join('');
  }

  function byTopic(items) {
    var topics = [];
    items.forEach(function (c) { if (topics.indexOf(c.topic) < 0) topics.push(c.topic); });
    return topics.map(function (t) {
      return '<div class="frgaa-group"><h4>' + esc(t) + '</h4><ul class="frgaa-mini">' +
        critItems(items.filter(function (c) { return c.topic === t; })) + '</ul></div>';
    }).join('');
  }

  // ---------- widget ----------

  function Widget(root) {
    this.root = root;
    this.base = (root.getAttribute('data-api') || '').replace(/\/$/, '');
    var params = new URLSearchParams(window.location.search);
    this.source = root.getAttribute('data-source') || params.get('src') || 'web';
    this.id = 'frgaa' + (++uid);
    this.cfg = { automated: 33, total: 106, fonctions: [], stand: false };
    this.scan = null;
    root.classList.add('frgaa');
    var self = this;
    this.ready = api(this.base, '/api/config').then(function (cfg) { self.cfg = cfg; }, function () {}).then(function () { self.renderStart(); });
  }

  Widget.prototype.renderStart = function (prefill) {
    var id = this.id, c = this.cfg;
    this.root.innerHTML =
      (c.stand ? '<p class="frgaa-badge">Mode stand</p>' : '') +
      '<form class="frgaa-scan" novalidate>' +
        '<label for="' + id + '-url" class="frgaa-label">Adresse du site à analyser</label>' +
        '<p id="' + id + '-hint" class="frgaa-hint">Par exemple : www.univ-exemple.fr. Tapez « demo » pour voir un exemple.</p>' +
        '<div class="frgaa-row">' +
          '<input id="' + id + '-url" name="url" type="text" inputmode="url" autocomplete="url" spellcheck="false" autocapitalize="off" required aria-describedby="' + id + '-hint ' + id + '-err" value="' + esc(prefill || '') + '">' +
          '<button type="submit" class="frgaa-btn frgaa-btn--lg">Analyser</button>' +
        '</div>' +
        '<p id="' + id + '-err" class="frgaa-error" hidden></p>' +
      '</form>' +
      '<p class="frgaa-scope">Le test automatique couvre ' + c.automated + ' critères RGAA sur ' + c.total + ', en partie. Une page analysée, aucune donnée de votre site conservée au-delà de ' + (c.retentionDays || 30) + ' jours.</p>' +
      '<div class="frgaa-live" role="status" aria-live="polite"></div>';
    var self = this;
    var form = this.root.querySelector('.frgaa-scan');
    form.addEventListener('submit', function (e) { e.preventDefault(); self.startScan(form.url.value); });
  };

  Widget.prototype.setError = function (input, errEl, msg) {
    errEl.textContent = msg; errEl.hidden = !msg;
    if (msg) { input.setAttribute('aria-invalid', 'true'); input.focus(); } else input.removeAttribute('aria-invalid');
  };

  Widget.prototype.startScan = function (value) {
    var self = this, id = this.id;
    var input = this.root.querySelector('#' + id + '-url');
    var err = this.root.querySelector('#' + id + '-err');
    var btn = this.root.querySelector('.frgaa-scan button');
    var live = this.root.querySelector('.frgaa-live');
    lastUrl = String(value).trim();
    if (!lastUrl) { this.setError(input, err, 'Saisissez l’adresse d’un site, par exemple www.univ-exemple.fr.'); return; }
    this.setError(input, err, '');
    btn.disabled = true; input.readOnly = true;
    live.innerHTML = '<div class="frgaa-loading"><span class="frgaa-spinner" aria-hidden="true"></span><span>Analyse en cours, environ 20 secondes…</span></div>';
    api(this.base, '/api/scan', { url: value, source: this.source }).then(function (data) {
      self.scan = data; self.renderResult();
    }, function (e) {
      btn.disabled = false; input.readOnly = false; live.innerHTML = '';
      self.setError(input, err, e.message + ' Si le problème persiste, utilisez le bouton Contact pour laisser vos coordonnées.');
    });
  };

  Widget.prototype.renderResult = function () {
    var s = this.scan, sum = s.summary, id = this.id, self = this;
    var target = s.isDemo ? 'Page de démonstration (site fictif)' : s.url;
    var clean = s.clean || [], na = s.notApplicable || [], manual = s.manual || [];
    var list = s.criteria.map(function (c) {
      return '<li class="frgaa-crit frgaa-' + esc(c.status) + '">' +
        '<span class="frgaa-tag">' + esc(c.id) + '</span>' +
        '<span class="frgaa-crit-body"><span class="frgaa-crit-topic">' + esc(c.topic) + ' · ' + esc(c.statusLabel) + ' · ' + plural(c.elements, 'élément', 'éléments') + '</span>' +
        '<span class="frgaa-crit-title">' + esc(c.title) + '</span></span></li>';
    }).join('');

    var toggle = function (key, n, label) {
      return '<li><button type="button" class="frgaa-kpi frgaa-kpi--toggle" aria-expanded="false" aria-controls="' + id + '-panel-' + key + '" data-panel="' + key + '">' +
        '<span class="frgaa-n">' + n + '</span><span class="frgaa-kpi-label">' + label + '</span>' +
        '<span class="frgaa-kpi-more"><span class="frgaa-more-text">Voir la liste</span><span class="frgaa-plus" aria-hidden="true"></span></span></button></li>';
    };

    this.root.innerHTML =
      (this.cfg.stand ? '<p class="frgaa-badge">Mode stand</p>' : '') +
      '<section class="frgaa-result" aria-labelledby="' + id + '-rh">' +
        '<h2 id="' + id + '-rh" tabindex="-1">Résultat de la pré-analyse</h2>' +
        '<p class="frgaa-target">' + esc(target) + '</p>' +
        '<ul class="frgaa-kpis">' +
          '<li class="frgaa-kpi frgaa-kpi--ko"><span class="frgaa-n">' + sum.anomalie + '</span><span class="frgaa-kpi-label">' + (sum.anomalie > 1 ? 'critères' : 'critère') + ' en anomalie</span></li>' +
          '<li class="frgaa-kpi frgaa-kpi--warn"><span class="frgaa-n">' + sum.aVerifier + '</span><span class="frgaa-kpi-label">à vérifier</span></li>' +
          toggle('clean', sum.rienDetecte, 'sans anomalie détectée') +
          toggle('manual', sum.manualOnly, 'non testables automatiquement') +
        '</ul>' +
        '<div class="frgaa-panel" id="' + id + '-panel-clean" hidden>' +
          '<h3>Sans anomalie détectée automatiquement (' + clean.length + ')</h3>' +
          (clean.length ? '<ul class="frgaa-mini frgaa-cols">' + critItems(clean) + '</ul>' : '<p>Aucun critère dans ce cas.</p>') +
          '<p class="frgaa-note">« Sans anomalie détectée » ne veut pas dire « conforme » : la partie manuelle de ces critères reste à vérifier.</p>' +
          (na.length ? '<h3>Non applicables sur cette page (' + na.length + ')</h3><p class="frgaa-note">Testables automatiquement, mais aucun élément concerné sur la page analysée.</p><ul class="frgaa-mini frgaa-cols">' + critItems(na) + '</ul>' : '') +
        '</div>' +
        '<div class="frgaa-panel" id="' + id + '-panel-manual" hidden>' +
          '<h3>Non testables automatiquement (' + manual.length + ')</h3>' +
          '<p class="frgaa-note">Ces critères demandent une vérification humaine, avec les technologies d’assistance. C’est l’objet de l’audit de conformité.</p>' +
          '<div class="frgaa-groups">' + byTopic(manual) + '</div>' +
        '</div>' +
        '<p class="frgaa-punch">Le test voit ' + sum.automated + ' critères, souvent en partie. Un audit de conformité vérifie les ' + sum.total + '.</p>' +
        (s.reportUrl ? '<p class="frgaa-actions"><a class="frgaa-btn frgaa-btn--lg" href="' + esc(s.reportUrl) + '" target="_blank" rel="noopener">Voir le rapport complet<span class="frgaa-sr"> (nouvelle fenêtre)</span></a></p>' : '') +
        '<div class="frgaa-grid">' +
          '<figure class="frgaa-shot"><img src="' + esc(this.base + s.capture) + '" alt="Capture de la page analysée : ' + plural(s.annotated, 'élément en anomalie est encadré', 'éléments en anomalie sont encadrés') + ' en rose et étiqueté' + (s.annotated > 1 ? 's' : '') + ' avec le numéro du critère RGAA. La liste ci-contre donne le détail." loading="lazy"><figcaption>Éléments en anomalie encadrés, avec le numéro du critère RGAA.</figcaption></figure>' +
          '<div class="frgaa-list">' +
            '<h3 id="' + id + '-ch">Critères concernés</h3>' +
            (list ? '<ul class="frgaa-crits" tabindex="0" aria-labelledby="' + id + '-ch">' + list + '</ul>' : '<p>Aucune anomalie détectée automatiquement sur cette page. La partie manuelle reste à vérifier.</p>') +
          '</div>' +
        '</div>' +
        '<p class="frgaa-disclaimer">' + esc(s.disclaimer) + '</p>' +
      '</section>' +
      this.leadFormHtml() +
      '<p class="frgaa-again"><button type="button" class="frgaa-btn frgaa-btn--ribbon" data-again>Nouvelle analyse</button></p>';

    this.root.querySelector('#' + id + '-rh').focus();
    this.root.querySelector('[data-again]').addEventListener('click', function () { self.renderStart(); var i = self.root.querySelector('input'); if (i) i.focus(); });
    var form = this.root.querySelector('.frgaa-lead');
    form.addEventListener('submit', function (e) { e.preventDefault(); self.submitLead(form); });

    // Cases « sans anomalie » et « non testables » : un seul panneau ouvert à la fois.
    var toggles = this.root.querySelectorAll('[data-panel]');
    Array.prototype.forEach.call(toggles, function (btn) {
      btn.addEventListener('click', function () {
        var open = btn.getAttribute('aria-expanded') !== 'true';
        Array.prototype.forEach.call(toggles, function (other) {
          var on = other === btn && open;
          other.setAttribute('aria-expanded', String(on));
          other.querySelector('.frgaa-more-text').textContent = on ? 'Masquer la liste' : 'Voir la liste';
          self.root.querySelector('#' + other.getAttribute('aria-controls')).hidden = !on;
        });
      });
    });
  };

  Widget.prototype.leadFormHtml = function () {
    var id = this.id, c = this.cfg;
    return '<section class="frgaa-leadbox" aria-labelledby="' + id + '-lh">' +
      '<h2 id="' + id + '-lh">Recevoir le rapport détaillé</h2>' +
      '<p>Éléments en cause, extraits de code et pistes de correction, critère par critère.</p>' +
      '<form class="frgaa-lead frgaa-form" novalidate>' +
        '<p class="frgaa-required-note">Les champs marqués ' + REQ + ' sont obligatoires.</p>' +
        '<p class="frgaa-error frgaa-summary" tabindex="-1" hidden></p>' +
        field(id, 'nom', 'Nom et prénom', 'text', 'name', { required: true }) +
        field(id, 'email', 'E-mail professionnel', 'email', 'email', { required: true, hint: 'Par exemple : prenom.nom@univ-exemple.fr' }) +
        field(id, 'etablissement', 'Établissement', 'text', 'organization', { required: true }) +
        selectFonction(id, c.fonctions) +
        '<div class="frgaa-check"><input type="checkbox" id="' + id + '-recontact" name="recontact"><label for="' + id + '-recontact">Je souhaite échanger sur un audit RGAA complet</label></div>' +
        consentField(id, 'J’accepte que mlcom utilise ces informations pour m’envoyer le rapport et, si je l’ai demandé, me recontacter.') +
        (c.stand ? internalFields(id) : '') +
        '<p class="frgaa-actions"><button type="submit" class="frgaa-btn frgaa-btn--lg">Recevoir le rapport</button></p>' +
        rgpdNote(c) +
      '</form></section>';
  };

  Widget.prototype.submitLead = function (form) {
    var self = this, id = this.id, names = ['nom', 'email', 'etablissement', 'consent'];
    clearErrors(form, id, names);
    var interet = form.querySelector('[name="interet"]:checked');
    var body = {
      scanId: this.scan.id,
      nom: form.nom.value, email: form.email.value, etablissement: form.etablissement.value,
      fonction: form.fonction.value, recontact: form.recontact.checked, consent: form.consent.checked,
      interet: interet ? interet.value : '', note: form.note ? form.note.value : '',
    };
    var btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    api(this.base, '/api/lead', body).then(function (res) {
      var box = self.root.querySelector('.frgaa-leadbox');
      box.innerHTML = '<h2 id="' + id + '-lh" tabindex="-1">Merci !</h2>' +
        '<p>' + (res.emailSent ? 'Le rapport détaillé vient de partir par e-mail. ' : '') + 'Vous pouvez aussi l’ouvrir dès maintenant :</p>' +
        '<p class="frgaa-actions"><a class="frgaa-btn frgaa-btn--lg" href="' + esc(res.reportUrl) + '" target="_blank" rel="noopener">Ouvrir le rapport<span class="frgaa-sr"> (nouvelle fenêtre)</span></a></p>' +
        '<p class="frgaa-sign">L’équipe mlcom</p>';
      box.querySelector('h2').focus();
    }, function (e) {
      btn.disabled = false;
      showErrors(form, id, e, names);
    });
  };

  // ---------- formulaire de contact (bouton du bandeau) ----------

  var dialog = null, trigger = null;

  function contactForm(w) {
    var id = 'frgaa-ct', c = w.cfg;
    return '<form class="frgaa-form frgaa-contact-form" novalidate>' +
      '<p class="frgaa-required-note">Les champs marqués ' + REQ + ' sont obligatoires.</p>' +
      '<p class="frgaa-error frgaa-summary" tabindex="-1" hidden></p>' +
      field(id, 'email', 'E-mail', 'email', 'email', { required: true, wide: true, hint: 'Par exemple : prenom.nom@univ-exemple.fr' }) +
      field(id, 'nom', 'Nom et prénom', 'text', 'name') +
      field(id, 'etablissement', 'Établissement', 'text', 'organization') +
      selectFonction(id, c.fonctions) +
      field(id, 'site', 'Site à analyser', 'text', 'url', { value: /^d[ée]mo$/i.test(lastUrl) ? '' : lastUrl, wide: true }) +
      field(id, 'message', 'Message', 'textarea', '', { wide: true }) +
      consentField(id, 'J’accepte que mlcom utilise ces informations pour me recontacter.') +
      (c.stand ? internalFields(id) : '') +
      '<p class="frgaa-actions"><button type="submit" class="frgaa-btn">Envoyer</button>' +
      '<button type="button" class="frgaa-btn frgaa-btn--link" data-close>Annuler</button></p>' +
      rgpdNote(c) +
      '</form>';
  }

  function openContact(btn) {
    var w = widgets[0] || { base: '', cfg: { fonctions: [], stand: false } };
    trigger = btn || null;
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'frgaa frgaa-dialog';
      dialog.setAttribute('aria-labelledby', 'frgaa-ct-title');
      document.body.appendChild(dialog);
      dialog.addEventListener('close', function () { if (trigger && trigger.focus) trigger.focus(); });
      dialog.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('[data-close]')) dialog.close(); });
    }
    dialog.innerHTML =
      '<div class="frgaa-dialog-head"><h2 id="frgaa-ct-title">Laisser ses coordonnées</h2>' +
      '<button type="button" class="frgaa-icon-btn" data-close aria-label="Fermer"><span aria-hidden="true">×</span></button></div>' +
      '<p class="frgaa-dialog-intro">L’analyse ne fonctionne pas, ou vous préférez en parler ? Laissez votre e-mail : l’équipe mlcom vous recontacte avec le rapport.</p>' +
      contactForm(w);
    var form = dialog.querySelector('form');
    form.addEventListener('submit', function (e) { e.preventDefault(); submitContact(w, form); });
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    var first = dialog.querySelector('input[name="email"]'); if (first) first.focus();
  }

  function submitContact(w, form) {
    var id = 'frgaa-ct', names = ['email', 'consent'];
    clearErrors(form, id, names);
    var interet = form.querySelector('[name="interet"]:checked');
    var body = {
      email: form.email.value, nom: form.nom.value, etablissement: form.etablissement.value, fonction: form.fonction.value,
      site: form.site.value, message: form.message.value, consent: form.consent.checked,
      interet: interet ? interet.value : '', note: form.note ? form.note.value : '',
    };
    var btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    api(w.base, '/api/contact', body).then(function () {
      form.outerHTML = '<div class="frgaa-done"><p><strong>Merci, c’est noté.</strong> L’équipe mlcom revient vers vous rapidement.</p>' +
        '<p class="frgaa-actions"><button type="button" class="frgaa-btn" data-close>Fermer</button></p></div>';
      var done = dialog.querySelector('.frgaa-done button'); if (done) done.focus();
    }, function (e) {
      btn.disabled = false;
      showErrors(form, id, e, names);
    });
  }

  function init() {
    var nodes = document.querySelectorAll('[data-flash-rgaa]');
    for (var i = 0; i < nodes.length; i++) if (!nodes[i].__frgaa) { nodes[i].__frgaa = new Widget(nodes[i]); widgets.push(nodes[i].__frgaa); }
    var triggers = document.querySelectorAll('[data-frgaa-contact]');
    for (var j = 0; j < triggers.length; j++) {
      if (triggers[j].__frgaa) continue;
      triggers[j].__frgaa = true;
      triggers[j].addEventListener('click', function (e) { e.preventDefault(); openContact(e.currentTarget); });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
