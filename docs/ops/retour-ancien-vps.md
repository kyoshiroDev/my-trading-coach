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

## Avancement

| Phase | État |
|---|---|
| 1 — préparation | faite le 22/12, 21 h 05–21 h 20 UTC |
| 2 — bascule | faite le 22/12 : coupure effective ≈ 1 min 30 (22 h 11 → 22 h 12 UTC), compteurs identiques (22 users, 682 trades, 16 comptes, 102 migrations ; 206 clés Redis), relais de P posé, secrets `PROD_VPS_*` sur A. DNS `api.` / `app.` passés sur `51.83.197.230` le 23/12 vers 07 h 55 UTC (manager OVH, session de Greg ; TTL 3600, gardé), bot démarré sur A juste après |
| 3 — vérifications | 23/12, 08 h UTC : `watch-containers.sh` unifié installé (`WATCH_TEST=1` → e-mail 200, `WATCH_DRY=1` → 0 problème) ; `/api/health/ready` par le DNS ; crons du worker (calendrier FMP, news traduites par Anthropic, seed démo, rétention) ; 0 erreur dans les logs de l'API ; pas d'OOM ; 2,66 Go utilisés / 5,09 Go disponibles ; sauvegardes unifiées (`infra/backups/`) installées, `offsite.sh` OK, `restore-test.sh` OK sur le dump prod tiré de B2 (22 users, 681 trades = la prod). Pic d'un déploiement prod : images construites sur le runner, déploiements prod/dev sérialisés par le verrou mémoire → +~450 Mo (couleur green), ≈ 3,2 Go utilisés au pic : condition de dégel remplie. Non faits par la session : connexion avec un vrai compte et renvoi d'un webhook Stripe live (comptes et Stripe live de Greg) |
| 4 — beta | dépôt : PR #1368 (workflow, compose, configuration Angular, CSP, outils de charge). Serveur : voir « Reste à faire » |
| 5 — nettoyage | dev réduit dans le dépôt (1 Gio / 512 Mio) ; `infra/prod` réduit à `traefik/` et `ssh/` ; CD sur les secrets `VPS_*` |

Constat du 23/12 : A était éteint du 11/12 au 22/12 11 h UTC (aucun log ni dump entre ces dates, `uptime` du
22/12) ; rien à rattraper côté sauvegardes (la prod était sur P).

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
   Le texte du `CREATE ROLE … PASSWORD` est resté dans `pg_stat_statements` (`log_statement` = none) :
   mot de passe changé à 21 h 19 UTC puis `pg_stat_statements_reset()`, PgBouncer et `.env.production`
   mis à jour, contrôle = 0 requête `%role%password%`.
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
   `REDIS_PASSWORD` repris de `.env.redis-prod` (neuf), `VPS_HOST=51.83.197.230`, `VPS_LABEL=VPS`, plus aucun `VPS_SECONDARY_*`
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

Préalables, confirmés par Greg avant l'étape 0 :

- TTL des A `api` et `app` à 60 s depuis au moins 1 h ; aucun AAAA sur `api.` et `app.` ;
- **aucune restriction par IP liée à `149.202.40.240`** dans Stripe live (clés restreintes), Tradovate,
  FMP, Anthropic, Resend et B2 (sinon ajouter `51.83.197.230` avant, en gardant l'ancienne pour le
  retour arrière) : l'étape 8 ne teste ni Stripe ni Tradovate, une clé bridée casserait la prod en silence ;
- runbook relu (deploy, security, relecteur).

Interdit entre les étapes 0 et 13 : lancer le workflow manuel « Deploy API prod » (il ne lit pas
`FREEZE_API_DEPLOY` et recréerait API et worker sur P : deux workers).

| # | Où | Commande | Attendu | Retour arrière |
|---|---|---|---|---|
| 0 | GH | `gh variable set FREEZE_API_DEPLOY --body true -R kyoshiroDev/my-trading-coach` ; noter la ligne `ssh-keygen -F 149.202.40.240` du poste (retour arrière du secret, illisible ensuite) | variable à `true` | `--body false` |
| 1 | P | `/opt/backups/mtc/backup.sh && /opt/backups/offsite.sh` | dump du jour + snapshot B2 `prod` | — |
| 2 | P | `crontab -l > ~/crontab-<ts>.bak && crontab -r` | plus de sauvegardes ni d'alertes en double | `crontab ~/crontab-<ts>.bak` |
| 3 | P | `docker stop mtc_discord_bot mtc_api_prod_worker` | absents de `docker ps` | `docker start` |
| 4 | P | `docker stop mtc_api_prod_blue mtc_api_prod_green mtc_app_prod` (« No such container » ignoré ; **début de coupure**), puis `docker ps --format '{{.Names}}' \| grep -E 'mtc_(api_prod\|discord_bot\|app_prod)'` | sortie vide | `docker start` de la couleur active, de l'app, du worker, du bot |
| 4b | P | compteurs `users/trades/accounts/migrations` (requête de `import-prod.sh`) en `psql -U mtc_readonly` | valeurs de référence | — |
| 5 | L | `ssh P 'docker exec mtc_postgres pg_dump -U mtc_readonly -Fc mytradingcoach_prod' \| ssh A 'bash ~/bascule-1368/import-prod.sh mytradingcoach_prod'` | mêmes compteurs qu'en 4b (restauration en une transaction ; base non vide = refus) | reprise : `DROP DATABASE mytradingcoach_prod` puis relance (le script recrée base, droits, extension) ; sinon P relancé |
| 6 | L | `ssh P 'docker exec mtc_redis sh -c "redis-cli --no-auth-warning --rdb /tmp/r.rdb >/dev/null && cat /tmp/r.rdb && rm /tmp/r.rdb"' \| ssh A 'bash ~/bascule-1368/redis-import.sh'` | même nombre de clés que `dbsize` sur P | idem |
| 7 | A | `docker ps -a --format '{{.Names}}' \| grep -E 'mtc_api_prod\|mtc_discord_bot'` (vide le 22/12), puis `cd /opt/apps/mytradingcoach/prod && bash infra/deploy-api.sh prod fea5729871ce` | image présente, migration sans effet, blue + worker healthy | `docker stop mtc_api_prod_blue mtc_api_prod_worker` |
| 8 | L | `curl -s --resolve api.mytradingcoach.app:443:51.83.197.230 https://api.mytradingcoach.app/api/health/ready` | `status ok`, sans `-k` | — |
| 9 | P | `infra/bascule-retour/relais-vers-ancien-vps.yml` copié dans `/opt/infra/traefik/conf.d/` | `curl --resolve api…:443:149.202.40.240` → réponse de A | supprimer le fichier |
| 9b | A | dump daté de la prod (`pg_dump` en 600 dans `/opt/backups/mtc/`) et ligne `dump_db mytradingcoach_prod prod required` ajoutée à `/opt/backups/mtc/backup.sh` (`.bak` avant) | sauvegarde prod dès la nuit suivante (03:00 UTC) | remettre le `.bak` |
| 10 | OVH | **Greg** : A `api` et A `app` → `51.83.197.230` | `dig +short` = A | remettre `149.202.40.240` |
| 11 | A | `docker compose -f docker-compose.discord-bot.yml --env-file .env.production up -d --no-build discord-bot` (après le relais : le bot appelle `https://api.mytradingcoach.app`) | bot en ligne sur Discord | `docker stop mtc_discord_bot` |
| 12 | GH | `gh secret set PROD_VPS_HOST --env production --body 51.83.197.230` | — | remettre P |
| 13 | GH | `ssh-keygen -F 51.83.197.230 \| grep ed25519` (jamais `ssh-keyscan` : fail2ban) puis `gh secret set PROD_VPS_KNOWN_HOSTS --env production` | — | ligne de P notée à l'étape 0 |

Le relais fait arriver ses clients avec l'IP de P (un seul compteur de limitation de débit) : accepté,
fenêtre courte avec un TTL de 60 s, relais retiré dès que le journal de P ne montre plus de passage.

Le retour arrière global reste possible tant que P n'est pas modifié : arrêter API, worker et bot sur A,
retirer le relais de P, relancer les conteneurs de P et sa crontab, DNS et secrets remis. Les écritures
faites sur A entre-temps se recopient vers P avec les scripts d'octobre (`git show 86b12db4^:infra/prod/bascule/`).

## Phase 3 — vérifications puis dégel

**Le jour même** (la supervision de P s'arrête avec `crontab -r` à l'étape 2) : `infra/monitoring/watch-containers.sh`
unifié déposé dans `/opt/backups/watch-containers.sh` sur A (`.bak` avant) — `ENV_PROD` sur
`prod/.env.production`, `CRITICAL` avec `mtc_redis_prod`, `mtc_app_prod`, `mtc_discord_bot`, contrôle
« une couleur web + le worker » de l'API prod — puis `WATCH_TEST=1` (e-mail reçu) et `WATCH_DRY=1`.

Vérifications : `/api/health/ready` par le DNS ; connexion avec un vrai compte ; Stripe live → webhooks →
renvoi d'un événement récent (200) ; `docker logs mtc_api_prod_worker` (crons armés) ; bot en ligne ;
Sentry ; `docker stats --no-stream` et absence d'`oom_kill` ; sauvegardes unifiées installées (prod
requise, dev optionnelle, crontab recalée sur UTC) puis `backup.sh`, `offsite.sh`, `restore-test.sh`.

**Dégel** (`FREEZE_API_DEPLOY=false`, fin de l'interdiction de promotion et du workflow manuel) : après les
étapes 12-13 la CD vise déjà A par les secrets ; le dégel attend seulement (1) les vérifications ci-dessus
et (2) le calcul du **pic mémoire d'un déploiement blue/green sur A** (blue 1,5 Gio + green 1,5 Gio +
worker 768 Mio, avec dev et les autres projets en marche) face aux 4 Gio d'xmr-trader. S'il ne passe pas,
les plafonds de dev sont réduits d'abord (`WEB_CONCURRENCY=1`, 1g / 512m). La PR qui renomme les secrets
`PROD_VPS_*` en `VPS_*` est du nettoyage de phase 5, pas une condition.

## Phase 4 — suppression de beta (J+1 à J+3)

Préalable : `watch-containers.sh` lit déjà la clé Resend dans `prod/.env.production` (phase 3) ; sinon
supprimer `/opt/apps/mytradingcoach/beta` couperait toutes les alertes de A sans bruit.

Conteneurs, image et volumes beta ; `DROP DATABASE mytradingcoach_beta` ; entrée PgBouncer ; composes
`docker-compose.beta.yml` (bases, static) mis de côté en `.bak` ; `/opt/apps/mytradingcoach/beta` et
`/opt/static/app-beta` ; DNS `beta.app` / `beta.api` (Greg) ; endpoint Stripe **test** et redirection
OAuth Google de beta ; PR de suppression (`beta.yml`, `ci.yml`, cible `bdd_beta`, `environment.beta`,
docs) ; tag `archive/beta-2026-12-22` puis retrait de `beta` du ruleset 25415515 et suppression de la
branche. Le dump final reste 30 jours.

## Phase 5 — nettoyage (J+2 à J+7)

Données sensibles laissées dans `~/bascule-1368/` sur A : le dump de prod de l'étape 5
(`mytradingcoach_prod.dump`), `env.production.origine-vps-prod` (secrets de P) et `mtc_prod.pw` sont
supprimés **7 jours après la bascule** (même durée que le retour arrière vers P) ; le dump de répétition
a été supprimé le 22/12. Les `.bak` de compose et de `userlist.txt` contenant des mots de passe suivent la
même règle.

Relais de P retiré quand il ne sert plus ; secrets `PROD_VPS_*` remplacés par `VPS_*` dans `cd.yml` et
`deploy-api-manual.yml`, puis supprimés ; clé `github-actions-mtc-prod` retirée de A ; tout ce qui fait
confiance à `149.202.40.240` sur A (`mtc-monitor`, `ignoreip` de fail2ban) ; `prefetch-certs-prod.yml`
retiré ; restes de l'ex-prod d'octobre dans la db 0 de `mtc_redis` vidés (`FLUSHDB` db 0 seulement,
après sauvegarde) ; plafonds de dev réduits (`WEB_CONCURRENCY=1`, 1g / 512m).

## Phase 6 — résiliation de P (après le déménagement d'amg, côté Greg)

Dump final de P gardé en 600 sur A ; effacement des secrets de P ; clé de déploiement GitHub du clone de
P supprimée ; dépôt B2 `prod` gardé ~3 mois ; réinstallation puis résiliation (manager OVH, Greg).

## Suivis

- #1373 : retrait de `bdd_beta` (API, admin) et effacement du dump beta final, le 21/01/2027.
- #1374 : secrets GitHub par environnement, clé B2 sans droit de suppression.
- #1375 : branche morte beta du script inline `mtc-register-view` (hash CSP).
- Hébergement : serveur à Varsovie (Pologne, UE) ; textes publics en « hébergé dans l'UE » (`decisions.md`, 2026-12-23).

- `import-prod.sh` pose `ALTER DEFAULT PRIVILEGES FOR ROLE mtc_prod … TO mtc_readonly` : sur P, aucun
  droit par défaut n'existait (54 tables sur 54 lisibles par des GRANT explicites).
- TLS durci de P (`minVersion`, `sniStrict`, suites) : option nommée `mtc-prod@file` à brancher sur les
  seuls routeurs `api-prod-secure` et `app-prod` — premier point du ticket Traefik v3 (un label sur
  `docker-compose.prod.yml` casserait le routeur tant que l'option n'existe pas des deux côtés).
- Traefik de A en v2.11 sans socket proxy, moins durci que celui de P : passage en v3 avec la config de
  `infra/prod/traefik/` (ticket dédié, prioritaire).
- Rôle Postgres de dev (`mtc_user`, superuser) : il passe outre le `REVOKE CONNECT` et lit la prod. Ticket
  dédié, même priorité que Traefik.
- Mot de passe du `mtc_redis` de A (dev) affiché dans une session le 22/12 : à changer.
- Mot de passe du Redis de P affiché dans la même session : sans effet sur A (`mtc_redis_prod` a reçu un
  mot de passe neuf avant toute donnée) ; P reste arrêté puis résilié.
