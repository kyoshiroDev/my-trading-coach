set -e; cd /opt/apps/mytradingcoach/prod; umask 077
cat > .env.production    # contenu reçu sur stdin (copie de l'ex-VPS prod)
chmod 600 .env.production; cp -p .env.production ~/bascule-1368/env.production.origine-vps-prod
PW=$(cat ~/bascule-1368/mtc_prod.pw)
RP=$(grep -E "^REDISCLI_AUTH=" /opt/infra/databases/.env.redis-prod | cut -d= -f2-)   # mot de passe neuf du Redis prod dédié
PW="$PW" RP="$RP" perl -pi -e '
  s{^(DATABASE_URL=postgresql://)mtc_user:[^@]+@}{$1mtc_prod:$ENV{PW}@};
  s{^(DATABASE_DIRECT_URL=postgresql://)mtc_user:[^@]+@}{$1mtc_prod:$ENV{PW}@};
  s{^REDIS_HOST=mtc_redis$}{REDIS_HOST=mtc_redis_prod};
  s{^REDIS_PASSWORD=.*}{REDIS_PASSWORD=$ENV{RP}};
  s{^VPS_HOST=.*}{VPS_HOST=51.83.197.230};
  s{^VPS_LABEL=.*}{VPS_LABEL=VPS};
  $_ = "" if /^VPS_SECONDARY_/;
' .env.production
grep -E "^(DATABASE_URL|DATABASE_DIRECT_URL|REDIS_HOST|REDIS_DB|REDIS_PREFIX|VPS_HOST|VPS_LABEL|VPS_SECONDARY_[A-Z_]+|TZ)=" .env.production | sed -E 's#(://[^:]+:)[^@]+@#\1***@#'
ls -la .env.production
