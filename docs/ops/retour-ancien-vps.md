# Retour à un seul VPS (#1368) — runbook

Décision de Greg du 2026-12-22 : la prod quitte le VPS prod `P = greg@149.202.40.240` et revient sur
l'ancien VPS `A = greg@51.83.197.230` (dev, landing, admin, et les projets de Greg raijin, xmr-trader,
mechlord_nova). Données prod gardées, beta supprimée. P est résilié plus tard, après le déménagement
du projet `amg` qui y a ses réseaux (hors dépôt MTC). Toutes les commandes partent du poste de la
session (`ssh -o BatchMode=yes …`), sur autorisation écrite de Greg pour #1368 ; le sudo est tapé par
Greg. Scripts : `infra/bascule-retour/` (copiés aussi dans `~/bascule-1368/` sur A).

Règles de cette opération :

- **Un seul worker, un seul bot** : ceux de P sont arrêtés et confirmés arrêtés avant de démarrer ceux
  de A (crons FMP / Anthropic / Resend, bot Discord au même jeton).
- **P reste intact au moins 7 jours** : aucune suppression, aucun `docker system prune` (réseaux d'amg).
  Le retour arrière = relancer les conteneurs de P et remettre le DNS.
- Aucune promotion `dev` → `main` entre la bascule et le merge sur `main` de la PR qui repointe la CD
  (`FREEZE_API_DEPLOY=true` ne gèle que l'API ; le job app prod n'est protégé que par l'absence de
  promotion).
- Avant chaque écriture d'un fichier serveur : copie `.bak-<date UTC à la minute>`.

## État relevé le 22/12 (lecture)

| | A `51.83.197.230` | P `149.202.40.240` |
|---|---|---|
| Machine | 4 vCPU, 7,7 Go, swap 2 Go, 23 Go libres, hôte en **UTC** | 6 vCPU, 11,7 Go, 63 Go libres, hôte en **Europe/Paris** |
| Traefik | v2.11.63, file provider `/conf.d` (watch), résolveur `letsencrypt` DNS-01 OVH | v3.7.19 derrière socket proxy |
| Postgres | 17-alpine, `timezone` UTC, `mtc_user` **superuser** | 17.11, `-c timezone=UTC`, base prod 45 Mo |
| Usage réel | ≈ 2,3 Go tous projets compris | prod ≈ 1,1 Go |

Conséquence : la crontab de A tourne en UTC (3 h UTC = 4 h à Paris l'hiver) ; celle de P était à
l'heure de Paris. À recaler lors de la fusion des sauvegardes (phase 3).

## Phase 1 — préparation sans coupure (faite le 22/12, 21 h 05–21 h 15 UTC)

1. Beta : dump final `/opt/backups/mtc/mtc_beta_20261222T2105_final.sql.gz` (600, `gzip -t` OK, gardé
   30 jours), puis `docker stop mtc_api_beta mtc_app_beta_static mtc_redis_beta`.
   Retour : `docker start` des trois.
2. Traefik A : `conf.d/security-headers.yml` (middleware des routeurs prod, **sans** le bloc
   `tls.options.default` de `infra/prod/traefik/conf.d/security.yml`, qui changerait le TLS de tous les
   sites de A) et `conf.d/prefetch-certs-prod.yml` (routeur `noop@internal`, jamais appelé : certificats
   api./app. — déjà présents dans l'acme.json de A, valides jusqu'en février et mars 2027).
   Retour : supprimer les deux fichiers.
3. Postgres A (`infra/bascule-retour/pg-prod-init.sh`) : rôle `mtc_prod` **non superuser** (mot de passe
   aléatoire dans `~/bascule-1368/mtc_prod.pw`, 600), base `mytradingcoach_prod` à lui, `REVOKE CONNECT
   … FROM PUBLIC`, `CONNECT` à `mtc_prod` et `mtc_readonly`, `pg_stat_statements` créée en superuser.
   Retour : `DROP DATABASE mytradingcoach_prod; DROP ROLE mtc_prod;`.
4. PgBouncer A : entrée `mytradingcoach_prod` passée à `user=mtc_prod … pool_size=25` (sauvegarde
   `docker-compose.yml.bak-20261222-2108-avant-1368`), empreinte SCRAM de `mtc_prod` ajoutée à
   `pgbouncer-auth/userlist.txt` (sauvegarde `userlist.txt.bak-…-avant-1368`), `docker compose up -d
   pgbouncer` (dev coupé ~3 s, `/api/health/ready` OK). Connexion `mtc_prod` via PgBouncer vérifiée.
   Retour : remettre les deux `.bak`, même commande.
5. Redis prod **dédié** `mtc_redis_prod` (`infra/databases/docker-compose.redis-prod.yml`, projet compose
   `redis-prod`) : 7.4.12, AOF, `noeviction`, 256 Mo / 320m, mot de passe neuf dans `.env.redis-prod`
   (600). La prod ne partage pas `mtc_redis` (dev en db 1) : un dev qui remplit la mémoire bloquerait
   sinon les écritures de la prod.
6. `/opt/apps/mytradingcoach/prod` : clone au commit servi `fea5729871ce` ; `.env.production` copié de P
   (original gardé dans `~/bascule-1368/env.production.origine-vps-prod`) puis adapté par
   `env-adapt.sh` : `DATABASE_URL` / `DATABASE_DIRECT_URL` en `mtc_prod`, `REDIS_HOST=mtc_redis_prod`,
   `REDIS_PASSWORD` neuf, `VPS_HOST=51.83.197.230`, `VPS_LABEL=VPS`, plus aucun `VPS_SECONDARY_*`
   (l'onglet secondaire de la page Surveillance disparaît).
7. Images : `docker save mtc_api_prod:fea5729871ce mtc_discord_bot:latest | gzip -1` de P vers
   `docker load` sur A (1 min 37).
8. App : `/opt/static/app-prod` copié (releases + liens `current`/`previous`), conf nginx de P copiée en
   `/opt/infra/static/nginx/spa-releases-prod.conf` (CSP comprise), `mtc_app_prod` démarré par
   `infra/static/docker-compose.app-prod.yml` (projet `app-prod`). Contrôle local : 200, CSP et HSTS.
   Aucun visiteur tant que le DNS pointe sur P.
9. Clé de déploiement `github-actions-mtc-prod` ajoutée à `~/.ssh/authorized_keys` de greg sur A
   (options d'origine gardées ; sauvegarde dans `~/bascule-1368/`).
10. Répétitions : `pg_dump -Fc` de P → `import-prod.sh mytradingcoach_repetition` sur A en 4 s, mêmes
    compteurs (22 users, 682 trades, 16 comptes, 102 migrations), tables à `mtc_prod`, lecture
    `mtc_readonly` OK ; RDB de P (211 clés) → `redis-import.sh` → 211 clés dans `mtc_redis_prod`. Les
    deux répétitions ont été vidées ensuite (`DROP DATABASE`, `FLUSHALL` du Redis prod encore vide).

**Pas encore fait (attend l'installation sudo de Greg)** : `mtc-api-admin` sur A, avec un filtre qui
limite les actions docker aux conteneurs `mtc_*` (sinon l'admin peut arrêter raijin ou xmr), et la clé
`mtc-api-prod-admin`. D'ici là, les actions de la page Surveillance échouent ; la lecture aussi
(la clé n'est pas autorisée sur A). Acceptable : rien de vital.

## Phase 2 — bascule (≈ 15 min de coupure, décidée « dès que c'est prêt »)

Préalables : Greg a passé le TTL des A `api` et `app` à 60 s depuis au moins 1 h et confirmé l'absence
d'AAAA ; runbook relu (deploy, security, relecteur).

| # | Où | Commande | Attendu | Retour arrière |
|---|---|---|---|---|
| 0 | GH | `gh variable set FREEZE_API_DEPLOY --body true -R kyoshiroDev/my-trading-coach` | variable à `true` | `--body false` |
| 1 | P | `/opt/backups/mtc/backup.sh && /opt/backups/offsite.sh` | dump du jour + snapshot B2 `prod` | — |
| 2 | P | `crontab -l > ~/crontab-<ts>.bak && crontab -r` | plus de sauvegardes ni d'alertes en double | `crontab ~/crontab-<ts>.bak` |
| 3 | P | `docker stop mtc_discord_bot mtc_api_prod_worker` puis `docker ps` | les deux absents de `docker ps` | `docker start` |
| 4 | P | `docker stop mtc_api_prod_green mtc_app_prod` (**début de coupure**) | `docker ps` sans API ni app | `docker start` |
| 5 | L | `ssh P 'docker exec mtc_postgres pg_dump -U mtc_readonly -Fc mytradingcoach_prod' \| ssh A 'bash ~/bascule-1368/import-prod.sh mytradingcoach_prod'` | compteurs identiques à ceux lus sur P juste après l'arrêt | base A ignorée, P relancé |
| 6 | L | `ssh P 'docker exec mtc_redis sh -c "redis-cli --no-auth-warning --rdb /tmp/r.rdb >/dev/null && cat /tmp/r.rdb && rm /tmp/r.rdb"' \| ssh A 'bash ~/bascule-1368/redis-import.sh'` | même nombre de clés que `dbsize` sur P | idem |
| 7 | A | `cd /opt/apps/mytradingcoach/prod && bash infra/deploy-api.sh prod fea5729871ce` | image présente, migration sans effet, blue + worker healthy | `docker stop mtc_api_prod_blue mtc_api_prod_worker` |
| 8 | A | `docker compose -f docker-compose.discord-bot.yml --env-file .env.production up -d --no-build discord-bot` | bot en ligne sur Discord | `docker stop mtc_discord_bot` |
| 9 | L | `curl -s --resolve api.mytradingcoach.app:443:51.83.197.230 https://api.mytradingcoach.app/api/health/ready` | `status ok`, sans `-k` | — |
| 10 | P | relais TCP passthrough `api.`/`app.` → `51.83.197.230:443` dans `/opt/infra/traefik/conf.d/` (fichier `relais-vers-ancien-vps.yml`) | clients au DNS en cache servis par A | supprimer le fichier |
| 11 | OVH | **Greg** : A `api` et A `app` → `51.83.197.230` | `dig +short` = A | remettre `149.202.40.240` |
| 12 | GH | `gh secret set PROD_VPS_HOST --env production --body 51.83.197.230` | — | remettre P |
| 13 | GH | `ssh-keyscan -t ed25519 51.83.197.230` comparé à `~/.ssh/known_hosts` du poste, puis `gh secret set PROD_VPS_KNOWN_HOSTS --env production` | — | remettre l'ancienne ligne |

Le retour arrière global reste possible tant que P n'est pas modifié : arrêter API, worker et bot sur A,
retirer le relais de P, relancer les conteneurs de P et sa crontab, DNS et secrets remis. Les écritures
faites sur A entre-temps se recopient vers P avec les scripts d'octobre (`git show 86b12db4^:infra/prod/bascule/`).

## Phase 3 — vérifications puis dégel

`/api/health/ready` par le DNS ; connexion avec un vrai compte ; Stripe live → webhooks → renvoi d'un
événement récent (200) ; `docker logs mtc_api_prod_worker` (crons armés) ; bot en ligne ; Sentry ;
`docker stats --no-stream` et absence d'`oom_kill` ; sauvegardes unifiées installées (prod requise, dev
optionnelle, crontab recalée sur UTC) puis `backup.sh`, `offsite.sh`, `restore-test.sh` ; puis
`gh variable set FREEZE_API_DEPLOY --body false` **après** le merge sur `main` de la PR qui repointe la CD.

## Phase 4 — suppression de beta (J+1 à J+3)

Conteneurs, image et volumes beta ; `DROP DATABASE mytradingcoach_beta` ; entrée PgBouncer ; composes
`docker-compose.beta.yml` (bases, static) mis de côté en `.bak` ; `/opt/apps/mytradingcoach/beta` et
`/opt/static/app-beta` ; DNS `beta.app` / `beta.api` (Greg) ; endpoint Stripe **test** et redirection
OAuth Google de beta ; PR de suppression (`beta.yml`, `ci.yml`, cible `bdd_beta`, `environment.beta`,
docs) ; tag `archive/beta-2026-12-22` puis retrait de `beta` du ruleset 25415515 et suppression de la
branche. Le dump final reste 30 jours.

## Phase 5 — nettoyage (J+2 à J+7)

Relais de P retiré quand il ne sert plus ; secrets `PROD_VPS_*` remplacés par `VPS_*` dans `cd.yml` et
`deploy-api-manual.yml`, puis supprimés ; clé `github-actions-mtc-prod` retirée de A ; tout ce qui fait
confiance à `149.202.40.240` sur A (`mtc-monitor`, `ignoreip` de fail2ban) ; `prefetch-certs-prod.yml`
retiré ; restes de l'ex-prod d'octobre dans la db 0 de `mtc_redis` vidés (`FLUSHDB` db 0 seulement,
après sauvegarde) ; plafonds de dev réduits (`WEB_CONCURRENCY=1`, 1g / 512m).

## Phase 6 — résiliation de P (après le déménagement d'amg, côté Greg)

Dump final de P gardé en 600 sur A ; effacement des secrets de P ; clé de déploiement GitHub du clone de
P supprimée ; dépôt B2 `prod` gardé ~3 mois ; réinstallation puis résiliation (manager OVH, Greg).

## Suivis

- Traefik de A en v2.11 sans socket proxy, moins durci que celui de P : passage en v3 avec la config de
  `infra/prod/traefik/` (ticket dédié, prioritaire).
- Rôle Postgres de dev (`mtc_user`, superuser) : à passer en non superuser.
- Mot de passe du `mtc_redis` de A (dev) affiché dans une session le 22/12 : à changer.
- Mot de passe du Redis de P affiché dans la même session : sans effet sur A (`mtc_redis_prod` a reçu un
  mot de passe neuf avant toute donnée) ; P reste arrêté puis résilié.
- Restrictions par IP liées à `149.202.40.240` côté services externes (clés Stripe restreintes, B2,
  OVH, Tradovate) : à vérifier par Greg dans chaque console ; rien dans le dépôt ne l'indique.
