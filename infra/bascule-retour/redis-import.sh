# Usage : redis-import.sh   (RDB de l'ex-VPS prod sur stdin) -> copie toutes les clés dans mtc_redis_prod (db 0).
# Les mots de passe passent par l'environnement (`-e VAR` sans valeur) : jamais dans la ligne de commande.
set -euo pipefail; umask 077; D=~/bascule-1368/redis-import; rm -rf "$D"; mkdir -p "$D"; cat > "$D/dump.rdb"; chmod 644 "$D/dump.rdb"; chmod 755 "$D"
export REDISCLI_AUTH; REDISCLI_AUTH=$(grep -E '^REDIS_PASSWORD=' /opt/apps/mytradingcoach/prod/.env.production | cut -d= -f2-)
export IMPORT_AUTH; IMPORT_AUTH=$(openssl rand -hex 24)   # conteneur temporaire protégé lui aussi (#1368, security)
[ "$(docker exec -e REDISCLI_AUTH mtc_redis_prod redis-cli --no-auth-warning dbsize)" = 0 ] || { echo "mtc_redis_prod non vide : refus"; exit 1; }
docker rm -f mtc_redis_import >/dev/null 2>&1 || true
docker run -d --name mtc_redis_import --network mtc_network -v "$D":/data -e IMPORT_AUTH redis:7.4.12-alpine \
  sh -c 'exec redis-server --requirepass "$IMPORT_AUTH" --appendonly no --save ""' >/dev/null
sleep 3
N=$(docker exec mtc_redis_import sh -c 'REDISCLI_AUTH="$IMPORT_AUTH" redis-cli --no-auth-warning dbsize'); echo "clés chargées du RDB : $N"
docker exec -e REDISCLI_AUTH mtc_redis_import sh -c 'PROD_AUTH="$REDISCLI_AUTH"; export REDISCLI_AUTH="$IMPORT_AUTH"; redis-cli --no-auth-warning --scan | while read -r k; do redis-cli --no-auth-warning MIGRATE mtc_redis_prod 6379 "" 0 5000 COPY REPLACE AUTH "$PROD_AUTH" KEYS "$k" >/dev/null; done'
echo "clés dans mtc_redis_prod : $(docker exec -e REDISCLI_AUTH mtc_redis_prod redis-cli --no-auth-warning dbsize)"
docker rm -f mtc_redis_import >/dev/null; docker run --rm -v "$D":/d alpine:3.23 sh -c "rm -f /d/*"; rm -rf "$D"
