# Usage : import-prod.sh <base>  (dump pg_dump -Fc sur stdin). Base créée si absente, propriétaire mtc_prod.
set -euo pipefail; DB=$1; F=~/bascule-1368/$DB.dump
umask 077; cat > "$F"; ls -la "$F"
P="docker exec -i mtc_postgres psql -q -v ON_ERROR_STOP=1 -U mtc_user"
$P -d postgres -Atc "select 1 from pg_database where datname='$DB'" | grep -q 1 || $P -d postgres -c "CREATE DATABASE $DB OWNER mtc_prod"
$P -d postgres -c "REVOKE ALL ON DATABASE $DB FROM PUBLIC; GRANT CONNECT ON DATABASE $DB TO mtc_prod, mtc_readonly"
$P -d "$DB" -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
# extension pré-créée en superuser ; tout le reste appartient à mtc_prod
# base déjà restaurée (même en partie) : refus ; reprise = DROP DATABASE puis relance du script
[ "$($P -d "$DB" -Atc "select count(*) from pg_tables where schemaname='public'")" = 0 ] || { echo "$DB contient déjà des tables : refus"; exit 1; }
# liste sans les entrées de l extension (pré-créée en superuser : COMMENT ON EXTENSION refusé à mtc_prod)
docker exec -i mtc_postgres pg_restore -l < "$F" | grep -v pg_stat_statements | docker exec -i mtc_postgres sh -c "cat > /tmp/restore-$DB.list"
docker exec -i mtc_postgres pg_restore -U mtc_user -d "$DB" --no-owner --role=mtc_prod --exit-on-error --single-transaction -L /tmp/restore-$DB.list < "$F"
docker exec mtc_postgres rm -f /tmp/restore-$DB.list
# tables créées par les prochaines migrations (propriétaire mtc_prod) : lisibles par mtc_readonly
$P -d "$DB" -c "ALTER DEFAULT PRIVILEGES FOR ROLE mtc_prod IN SCHEMA public GRANT SELECT ON TABLES TO mtc_readonly"
$P -d "$DB" -Atc "select 'users='||(select count(*) from \"User\")||' trades='||(select count(*) from \"Trade\")||' accounts='||(select count(*) from \"TradingAccount\")||' migrations='||(select count(*) from _prisma_migrations)"
