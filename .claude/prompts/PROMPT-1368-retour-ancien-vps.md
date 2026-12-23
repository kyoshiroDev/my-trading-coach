l'application apas trouver d'utilisateur on va tous passer sur le vps qui a dev et beta

---

Réponses de Greg (22/12/2026) :
- Objectif : oui, résilier le VPS prod (149.202.40.240) une fois la bascule validée.
- Données prod : tout garder (dump/restore pendant une courte coupure).
- Beta : supprimer (API, app, base, Redis beta) pour libérer la mémoire.

Issue de suivi : #1368.
