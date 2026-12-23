# Ex-VPS prod `149.202.40.240` — retiré le 2026-12-22 (#1368)

La prod est revenue sur le VPS unique `51.83.197.230` (décision du 2026-12-22, runbook
`docs/ops/retour-ancien-vps.md`). L'ex-VPS prod reste arrêté côté MTC jusqu'à sa résiliation
(après le déménagement du projet `amg`, côté Greg).

Restent dans ce dossier, parce qu'ils servent encore :

| Dépôt | Usage |
|---|---|
| `traefik/` | config Traefik v3 durcie (socket proxy, TLS) : cible du passage en v3 du VPS unique (#1369) |
| `ssh/mtc-api-admin.sh`, `ssh/mtc-api-admin-allowed-commands` | filtre de la clé SSH de l'API (pages VPS de l'admin), vérifié par `mtc-api-admin.spec.ts` ; à installer sur le VPS unique (sudo, Greg), avec une restriction aux conteneurs `mtc_*` (#1372) |

Le reste (bases, sauvegardes, supervision, crontab, compose de l'app, scripts de bascule d'octobre,
banc de charge) a été fusionné dans `infra/backups/`, `infra/monitoring/`, `infra/static/` ou supprimé.
Historique : `git show 02607cd4:infra/prod/<fichier>`.
