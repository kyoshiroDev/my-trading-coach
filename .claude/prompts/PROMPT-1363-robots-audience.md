# PROMPT-1363 : robots déguisés comptés comme visites

Prompt de Greg (05/12/2026), à la suite de l'analyse d'acquisition et des tickets #1362 et #1363 :

> fait les deux ticket #1362 et #1363

## Complément

- #1362 (`cta_click` plus enregistré depuis le 13/11) : vérifié, pas de bug. Le clic part bien en prod (requêtes interceptées, rien de compté) et il est enregistré de bout en bout sur dev (compteur passé de 0 à 1). Le ticket est fermé avec la preuve, sans changement de code.
- #1363 : traité ici. L'API ignore les chemins qui ne sont pas des pages (plans de site sondés par des robots), et la landing n'envoie rien depuis un navigateur piloté par un programme (`navigator.webdriver`).
