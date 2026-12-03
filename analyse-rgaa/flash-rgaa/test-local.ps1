# Test local de Flash RGAA (Windows / PowerShell). Prérequis : Docker Desktop lancé.
#   .\test-local.ps1            construit, démarre et lance tous les contrôles
#   .\test-local.ps1 -Rapide    sans l'essai sur les vrais sites
#   .\test-local.ps1 -Stop      arrête tout et efface les données de test
# Si Windows bloque le script : powershell -ExecutionPolicy Bypass -File .\test-local.ps1
param([switch]$Rapide, [switch]$Stop)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$f = "docker-compose.local.yml"

if ($Stop) { docker compose -f $f --profile wordpress --profile test down -v; exit 0 }

docker info *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "Docker ne répond pas : lancez Docker Desktop puis recommencez."; exit 1 }

Write-Host "1/3 Construction et démarrage (la première fois : 5 à 10 minutes)..."
docker compose -f $f up -d --build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "2/3 Contrôles automatiques..."
New-Item -ItemType Directory -Force -Path test-results | Out-Null
$skip = if ($Rapide) { "1" } else { "0" }
docker compose -f $f run --rm -e SKIP_SITES=$skip tester
$status = $LASTEXITCODE

Write-Host ""
Write-Host "3/3 A verifier a la main :"
Write-Host "  - L'outil             : http://localhost:8080   (tapez demo, puis un vrai site)"
Write-Host "  - Le mode stand       : http://localhost:8080/?stand=test-local"
Write-Host "  - Les e-mails envoyes : http://localhost:8025"
Write-Host "  - Les contacts (CSV)  : http://localhost:8080/admin/leads.csv   (admin / test-local)"
Write-Host "  - Resultats et captures : dossier test-results\"
Write-Host "Pour tout arreter : .\test-local.ps1 -Stop"
exit $status
