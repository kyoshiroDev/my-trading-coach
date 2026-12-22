set -e; umask 077; mkdir -p ~/bascule-1368
openssl rand -hex 24 > ~/bascule-1368/mtc_prod.pw   # régénéré : l'ancien a été affiché en partie
PW=$(cat ~/bascule-1368/mtc_prod.pw)
docker exec -i mtc_postgres psql -q -v ON_ERROR_STOP=1 -U mtc_user -d postgres -v pw="$PW" <<'EOF'
SELECT format('CREATE ROLE mtc_prod LOGIN PASSWORD %L', :'pw') \gexec
CREATE DATABASE mytradingcoach_prod OWNER mtc_prod;
REVOKE CONNECT ON DATABASE mytradingcoach_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE mytradingcoach_prod TO mtc_prod, mtc_readonly;
\c mytradingcoach_prod
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
\pset format unaligned
SELECT rolname || ' super=' || rolsuper FROM pg_roles WHERE rolname IN ('mtc_prod','mtc_user','mtc_readonly');
SHOW timezone;
EOF
