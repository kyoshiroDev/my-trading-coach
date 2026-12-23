#!/bin/bash
# Sauvegarde hors-site (SCA-B7-09) du VPS unique 51.83.197.230 (#1368) : restic (chiffré AVANT
# l'envoi) → Backblaze B2. Le fournisseur ne voit jamais les données en clair.
#
# Installé dans /opt/backups/offsite.sh, cron greg 3 h 45 UTC, après backup.sh (3 h) et le nettoyage
# Docker (3 h 30). Identifiants : /opt/backups/offsite.env (600, jamais versionné) — modèle :
# offsite.env.example. RESTIC_PASSWORD : gestionnaire de mots de passe. Restic tourne dans un
# conteneur : rien à installer, pas de sudo.
#
# Usage : offsite.sh            → sauvegarde + rétention (+ vérification le dimanche)
#         offsite.sh snapshots  → liste les instantanés
#         offsite.sh restore <instantané|latest> <dossier cible> [options restic, ex. --include /data/mtc]
set -euo pipefail

ENV_FILE=/opt/backups/offsite.env
BACKUPS=/opt/backups
CACHE=/opt/backups/.restic-cache
IMAGE=restic/restic:0.18.1

[ -r "$ENV_FILE" ] || { echo "[offsite] $ENV_FILE introuvable"; exit 1; }
grep -q 'A_COMPLETER' "$ENV_FILE" && { echo "[offsite] clés B2 non renseignées dans $ENV_FILE"; exit 1; }
mkdir -p "$CACHE"

# Plafond mémoire de restic (#1286) : VPS partagé avec d'autres projets.
# --hostname mtc-vps : hôte des instantanés existants de ce dépôt (la rétention groupe par hôte).
run() {
  docker run --rm --memory 512m --memory-swap 512m --env-file "$ENV_FILE" --hostname mtc-vps \
    -v "$BACKUPS":/data:ro -v /opt/infra:/infra:ro -v /opt/apps/mytradingcoach:/apps:ro \
    -v "$CACHE":/cache -e RESTIC_CACHE_DIR=/cache "$IMAGE" "$@"
}

case "${1:-backup}" in
  snapshots) run snapshots ;;
  restore)
    snap="${2:?instantané (ou latest)}"; target="${3:?dossier cible}"
    shift 3
    mkdir -p "$target"
    exec 8>/tmp/mtc-memoire.lock # verrou mémoire (#1286) : pas pendant un déploiement
    flock -w 3600 8 || { echo "[offsite] verrou mémoire tenu depuis plus d'1 h (déploiement ?)"; exit 1; }
    docker run --rm --memory 512m --memory-swap 512m --env-file "$ENV_FILE" -v "$CACHE":/cache -e RESTIC_CACHE_DIR=/cache \
      -v "$(realpath "$target")":/restore "$IMAGE" restore "$snap" --target /restore "$@"
    ;;
  backup)
    # Verrou mémoire (#1286) partagé avec deploy-api.sh et build-image.sh : restic attend la fin
    # d'un déploiement en cours (et inversement).
    exec 8>/tmp/mtc-memoire.lock
    flock -w 3600 8 || { echo "[offsite] verrou mémoire tenu depuis plus d'1 h (déploiement ?)"; exit 1; }
    echo "[offsite] début $(date -u +%FT%TZ)"
    # Premier lancement : le dépôt n'existe pas encore sur B2.
    run cat config >/dev/null 2>&1 || run init
    crontab -l > "$BACKUPS/crontab.current"
    # Dumps prod + dev (backup.sh) et tout ce qui n'existe QUE sur ce VPS : configs, .env, crontab,
    # scripts. Pas les images ni le code (git + CI), pas les certificats (régénérés), pas offsite.env.
    # Seuls les chemins présents sont passés : un chemin absent rendrait l'instantané « incomplet » (exit 3).
    paths=()
    for p in mtc apps/configs ancienne-prod crontab.current offsite.sh restore-test.sh backup-apps.sh \
             watch-containers.sh etat-prod.sh; do
      [ -e "$BACKUPS/$p" ] && paths+=("/data/$p")
    done
    for p in databases static traefik/traefik.yml traefik/docker-compose.yml traefik/conf.d traefik/.env.traefik; do
      [ -e "/opt/infra/$p" ] && paths+=("/infra/$p")
    done
    for p in prod/.env.production dev/.env.dev discord-bot/.env; do
      [ -e "/opt/apps/mytradingcoach/$p" ] && paths+=("/apps/$p")
    done
    run backup --tag nightly "${paths[@]}"
    run forget --tag nightly --keep-daily 14 --keep-weekly 8 --keep-monthly 6 --prune
    # Vérification d'intégrité hebdomadaire (lit 5 % des données pour détecter une corruption).
    if [ "$(date +%u)" = 7 ]; then run check --read-data-subset=5%; fi
    echo "[offsite] OK $(date -u +%FT%TZ)"
    ;;
  *) echo "usage : $0 [backup|snapshots|restore <instantané> <dossier>]"; exit 2 ;;
esac
