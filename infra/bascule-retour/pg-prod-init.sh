# Phase 1 de #1368 (déjà jouée le 22/12) : NE PAS relancer (régénère le mot de passe de mtc_prod).
# Le texte de CREATE/ALTER ROLE reste dans pg_stat_statements : pg_stat_statements_reset() juste après.
set -e; umask 077; mkdir -p ~/bascule-1368
openssl rand -hex 24 > ~/bascule-1368/mtc_prod.pw   # régénéré : l'ancien a été affiché en partie
PW=$(cat ~/bascule-1368/mtc_prod.pw)
docker exec -i mtc_postgres psql -q -v ON_ERROR_STOP=1 -U mtc_user -d postgres <<EOF
\\set pw '$PW'
SELECT format('CREATE ROLE mtc_prod LOGIN PASSWORD %L', :'pw') \\gexec
CREATE DATABASE mytradingcoach_prod OWNER mtc_prod;
REVOKE ALL ON DATABASE mytradingcoach_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE mytradingcoach_prod TO mtc_prod, mtc_readonly;
\c mytradingcoach_prod
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
\pset format unaligned
SELECT rolname || ' super=' || rolsuper FROM pg_roles WHERE rolname IN ('mtc_prod','mtc_user','mtc_readonly');
SHOW timezone;
EOF
