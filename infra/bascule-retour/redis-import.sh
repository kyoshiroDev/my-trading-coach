# Usage : redis-import.sh   (RDB de l'ex-VPS prod sur stdin) -> copie toutes les clés dans mtc_redis_prod (db 0).
set -euo pipefail; umask 077; D=~/bascule-1368/redis-import; rm -rf "$D"; mkdir -p "$D"; cat > "$D/dump.rdb"; chmod 644 "$D/dump.rdb"; chmod 755 "$D"
AUTH=$(grep -E '^REDIS_PASSWORD=' /opt/apps/mytradingcoach/prod/.env.production | cut -d= -f2-)
[ "$(docker exec -e REDISCLI_AUTH="$AUTH" mtc_redis_prod redis-cli --no-auth-warning dbsize)" = 0 ] || { echo "mtc_redis_prod non vide : refus"; exit 1; }
docker rm -f mtc_redis_import >/dev/null 2>&1 || true
docker run -d --name mtc_redis_import --network mtc_network -v "$D":/data redis:7.4.12-alpine redis-server --appendonly no --save "" >/dev/null
sleep 3; N=$(docker exec mtc_redis_import redis-cli dbsize); echo "clés chargées du RDB : $N"
docker exec -e AUTH="$AUTH" mtc_redis_import sh -c 'redis-cli --scan | while read -r k; do redis-cli MIGRATE mtc_redis_prod 6379 "" 0 5000 COPY REPLACE AUTH "$AUTH" KEYS "$k" >/dev/null; done'
echo "clés dans mtc_redis_prod : $(docker exec -e REDISCLI_AUTH="$AUTH" mtc_redis_prod redis-cli --no-auth-warning dbsize)"
docker rm -f mtc_redis_import >/dev/null; docker run --rm -v "$D":/d alpine:3.23 sh -c "rm -f /d/*"; rm -rf "$D"
