#!/usr/bin/env bash
# Test local de Flash RGAA (macOS / Linux). Prérequis : Docker Desktop lancé.
#   ./test-local.sh            construit, démarre et lance tous les contrôles
#   ./test-local.sh --rapide   sans l'essai sur les vrais sites
#   ./test-local.sh --stop     arrête tout et efface les données de test
set -euo pipefail
cd "$(dirname "$0")"
C="docker compose -f docker-compose.local.yml"

if [[ "${1:-}" == "--stop" ]]; then
  $C --profile wordpress --profile test down -v
  exit 0
fi

docker info >/dev/null 2>&1 || { echo "Docker ne répond pas : lancez Docker Desktop puis recommencez."; exit 1; }

echo "1/3 Construction et démarrage (la première fois : 5 à 10 minutes)…"
$C up -d --build

echo "2/3 Contrôles automatiques…"
mkdir -p test-results
SKIP=0; [[ "${1:-}" == "--rapide" ]] && SKIP=1
set +e
$C run --rm -e SKIP_SITES=$SKIP tester
STATUS=$?
set -e

echo
echo "3/3 À vérifier à la main :"
echo "  - L'outil            : http://localhost:8080   (tapez « demo », puis un vrai site)"
echo "  - Le mode stand      : http://localhost:8080/?stand=test-local"
echo "  - Les e-mails envoyés: http://localhost:8025"
echo "  - Les contacts (CSV) : http://localhost:8080/admin/leads.csv   (admin / test-local)"
echo "  - Résultats et captures : dossier test-results/"
echo "Pour tout arrêter : ./test-local.sh --stop"
exit $STATUS
