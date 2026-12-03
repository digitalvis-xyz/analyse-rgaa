# Flash RGAA — pré-analyse RGAA (démo de stand mlcom, JRES 2026)

Le visiteur saisit l'adresse de son site. En 20 à 30 secondes, il obtient :

- une **capture annotée** de sa page d'accueil, avec les éléments en anomalie encadrés et le numéro du critère RGAA ;
- une **synthèse** : critères en anomalie, à vérifier, sans anomalie détectée, non testables automatiquement ;
- le **rapport détaillé** (sélecteurs, extraits de code, pistes de correction) contre ses coordonnées. Le contact est enregistré pour le suivi commercial.

Tapez `demo` pour analyser une page fictive truffée d'erreurs (boucle écran, test sans réseau fiable).

> Ce n'est pas un audit. axe-core couvre partiellement 33 critères RGAA sur 106. L'outil le dit explicitement à chaque écran, et c'est l'argument : « le test voit 33 critères, un audit les vérifie tous ».

## Architecture

```
Navigateur visiteur ──HTTPS──► Caddy (TLS) ──► Service Node « flash-rgaa »
                                                 ├─ API + page autonome + rapports
                                                 ├─ File d'attente (2 analyses en parallèle)
                                                 ├─ Chromium headless (Playwright)
                                                 │     └─ toutes ses requêtes ──► proxy de sortie filtrant ──► Internet public
                                                 └─ data/ : analyses (purgées à 30 j) + leads.csv
Site WordPress mlcom.fr ── shortcode [flash_rgaa] ── charge le widget depuis le service
```

> Attention : `rgaa.mlcom.fr` héberge déjà la page d'offre RGAA de mlcom. Choisir un autre sous-domaine pour l'outil (par ex. `pre-audit.mlcom.fr`) et l'indiquer dans `.env`, `deploy/Caddyfile` et `wp-config.php`.

**Pourquoi pas tout en PHP ?** Pour tester une page comme un vrai navigateur (JavaScript exécuté, contrastes calculés sur le rendu), il faut Chromium côté serveur. Le standard pour le piloter est Playwright (Node). WordPress garde le rôle d'affichage via le plugin.

| Fichier | Rôle |
|---|---|
| `src/scanner.js` | Chromium, injection d'axe-core (règles `RGAAv4`, textes en français), capture annotée |
| `src/egress-proxy.js` | Proxy anti-SSRF par lequel passe tout le trafic de Chromium |
| `src/rgaa.js` | Rattachement des résultats aux critères RGAA via les tags `RGAA-x.y.z` d'axe-core, statuts, pistes de correction |
| `src/server.js` | API, limite de débit, mode stand, leads, export CSV, rapports |
| `src/report.js` | Rapport HTML et e-mails (tout contenu du site analysé est échappé) |
| `public/assets/flash-rgaa.js` | Widget (page autonome et WordPress) |
| `public/demo/` | Page de démonstration fictive « Université de Démoville » |
| `wordpress/flash-rgaa/` | Plugin WordPress (shortcode) |
| `data/rgaa-criteria.json` | Les 106 critères RGAA 4.1.2, issus de `rgaa.json` du projet Ara (DINUM), Licence Ouverte 2.0 |

## Sécurité (les questions qu'un RSSI posera)

- **SSRF** : Chromium est lancé avec un proxy de sortie interne, loopback compris (`<-loopback>`). Pour chaque connexion (HTTP, HTTPS, WebSocket, redirection, iframe), le proxy résout le nom, refuse toute adresse non publique (RFC 1918, 127/8, 169.254/16 dont les métadonnées cloud, CGNAT, IPv6 locales…) et se connecte à l'IP vérifiée, ce qui neutralise le DNS rebinding. Ports 80 et 443 uniquement. QUIC désactivé.
- **Isolation** : un contexte de navigation neuf par analyse, sans téléchargement ni service worker. Conteneur non root, système de fichiers en lecture seule, capacités retirées, mémoire et processus plafonnés.
- **Sandbox Chromium** : désactivé par défaut dans le conteneur (l'isolation repose sur Docker). Pour l'activer, retirer `CHROMIUM_NO_SANDBOX` et lancer le conteneur avec le profil seccomp fourni par Playwright (voir la documentation Docker de Playwright).
- **XSS** : tout ce qui vient du site analysé (HTML, sélecteurs, titre) est échappé. CSP stricte sur toutes les pages (`script-src 'self'`, pas d'inline).
- **Abus** : 8 analyses par heure et par IP (hors mode stand), file d'attente bornée, délai maximum de 45 s par analyse.
- **Données** : on ne conserve ni le HTML ni le contenu du site, seulement le résultat et la capture, supprimés au bout de 30 jours. Identifiants de rapport aléatoires sur 128 bits. Export des leads protégé par mot de passe. Les cellules CSV sont neutralisées contre l'injection de formules.
- **Souveraineté** : aucun appel à un service tiers. Pas de Google Fonts ni de traceur.

Défense en profondeur conseillée sur le VPS : bloquer aussi en sortie les plages privées depuis le réseau Docker.

```bash
# Interdit au conteneur de joindre les réseaux privés et les métadonnées (en plus du proxy applicatif)
for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10; do
  iptables -I DOCKER-USER -s 172.16.0.0/12 -d $net -j DROP
done
iptables -I DOCKER-USER -s 172.16.0.0/12 -d 172.16.0.0/12 -j ACCEPT   # trafic entre conteneurs (Caddy ↔ service)
```

## Test local (avant l'installation)

Sur un poste avec Docker Desktop, sans rien exposer sur le réseau :

```bash
./test-local.sh             # macOS / Linux
.\test-local.ps1            # Windows (PowerShell)
```

Le script construit l'image, démarre l'outil avec les mêmes réglages de sécurité qu'en production, plus une boîte mail de test (Mailpit), puis lance `test/run-tests.js` : 29 contrôles bloquants (service, démo, refus SSRF, page piégée avec témoin, mode stand, contacts, e-mails, export, CORS) et un essai informatif sur les sites de `test/sites-esr.txt`. Résultats, CSV et captures dans `test-results/`.

| Fichier | Rôle |
|---|---|
| `docker-compose.local.yml` | Pile locale : service, Mailpit, testeur, WordPress de test (profil `wordpress`) |
| `.env.local` | Réglages de test, sans secret (mots de passe `test-local`) |
| `test/run-tests.js` | Contrôles automatiques |
| `test/sites-esr.txt` | Sites essayés (modifiable) |

Adresses locales : outil http://localhost:8080, mode stand http://localhost:8080/?stand=test-local, e-mails http://localhost:8025, WordPress http://localhost:8082. Arrêt : `./test-local.sh --stop`.

## Installation sur un VPS OVH

Un hébergement mutualisé ne suffit pas : il faut un VPS pour faire tourner Chromium. Comptez au moins 2 vCPU et 4 Go de RAM pour 2 analyses simultanées.

```bash
# 1. DNS : créer un enregistrement A rgaa.mlcom.fr → IP du VPS
# 2. Sur le VPS (Debian/Ubuntu)
curl -fsSL https://get.docker.com | sh
git clone <dépôt> flash-rgaa && cd flash-rgaa      # ou copier le dossier
cp .env.example .env && nano .env                  # STAND_KEY, ADMIN_PASSWORD, SMTP, textes [À COMPLÉTER]
nano deploy/Caddyfile                              # vérifier le nom de domaine
docker compose up -d --build
docker compose logs -f flash-rgaa
```

Test en local, sans Docker : `npm ci`, puis `npx playwright install chromium` (ou `CHROMIUM_PATH=/chemin/vers/chrome`), puis `CHROMIUM_NO_SANDBOX=1 STAND_KEY=test npm start` et ouvrir http://localhost:8080.

## Nouveautés (décembre 2026)

- **Mode stand** : dès la fin de l'analyse, un bouton « Voir le rapport complet » ouvre le rapport sans passer par le formulaire. Le formulaire reste en bas pour l'envoyer par e-mail au visiteur.
- **Champs « Usage interne mlcom »** (intérêt, note) : repliés par défaut, ouverts d'un clic.
- **Cases cliquables** : « sans anomalie détectée » liste ces critères (et les non applicables), « non testables automatiquement » liste les 73 critères à vérifier par un auditeur, par thématique. Le rapport détaillé reprend aussi cette liste.
- **Bouton Contact** dans le bandeau : enregistre un contact sans analyse (e-mail seul obligatoire), si l'outil ne fonctionne pas. Source `contact` ou `stand-contact` dans l'export CSV, alerte envoyée à `NOTIFY_TO`. Route `POST /api/contact`, limitée comme les analyses hors mode stand.
- **Design** : composants du fichier Figma « WEBSITE 2026 » (page COMPONENTS) : boutons, champs, accordéons, tags, logo mlcom, police Barlow Condensed hébergée sur le serveur (aucun appel à Google Fonts).

## Sur le stand

1. Sur la tablette, ouvrir une fois `https://rgaa.mlcom.fr/?stand=<STAND_KEY>`. Le badge « Mode stand » apparaît : pas de limite de débit, et deux champs internes (intérêt chaud/tiède/froid, note) sont ajoutés au formulaire de contact.
2. Analyser le site du visiteur **en tête à tête sur la tablette**, jamais sur le grand écran.
3. Pour la boucle écran ou en cas de réseau défaillant, taper `demo`.
4. Chaque soir : `https://rgaa.mlcom.fr/admin/leads.csv` (utilisateur `admin`). Le fichier s'ouvre dans Excel (séparateur point-virgule, UTF-8) et s'importe dans le tableau de suivi.

Les leads arrivant par le QR code sont marqués `qr` si l'URL imprimée est `https://rgaa.mlcom.fr/?src=qr`.

## Intégration WordPress

1. Copier `wordpress/flash-rgaa/` dans `wp-content/plugins/` et activer le plugin.
2. Dans `wp-config.php` : `define( 'FLASH_RGAA_API', 'https://rgaa.mlcom.fr' );`
3. Dans une page : `[flash_rgaa]`.
4. Côté service, ajouter l'origine du site dans `ALLOWED_ORIGINS`.

Le mode stand ne fonctionne que sur la page autonome, pas dans WordPress.

## Limites connues

- Une seule page (l'accueil), un seul gabarit d'écran (1366 × 900).
- Les bandeaux cookies et les pages protégées (authentification, anti-bot) peuvent fausser ou bloquer l'analyse.
- Le RGAA 5 est attendu fin 2026. Il suffira de mettre à jour `data/rgaa-criteria.json` et axe-core quand ils intégreront la nouvelle version.

## Licences

axe-core (Deque Systems), MPL 2.0. Référentiel RGAA : données Ara (DINUM), Licence Ouverte 2.0. Playwright : Apache 2.0. Code du service : propriété mlcom.

L'équipe mlcom
