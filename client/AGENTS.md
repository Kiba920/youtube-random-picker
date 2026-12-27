# Client Angular

Les [instructions à la racine](../AGENTS.md) couvrent le démarrage et les règles métier communes.

## Points d’entrée

- [`src/app/app.routes.ts`](src/app/app.routes.ts) définit les routes, les titres et les protections d’accès. [`src/app/auth/session.ts`](src/app/auth/session.ts) restaure la session, gère les changements de compte entre onglets et fournit l’adresse de l’API et l’intercepteur HTTP. Réutiliser cet intercepteur pour les requêtes à l’API, avec le cookie de session et l’en-tête `X-Picker-User` associé au compte courant.
- [`src/app/app.ts`](src/app/app.ts) centralise l’état de l’espace connecté et les opérations sur les chaînes, le catalogue, les tirages, les statuts et les notes. [`src/app/page-context.ts`](src/app/page-context.ts) expose cet état aux pages via `vm` et `ROUTER_OUTLET_DATA`. Les pages ont leurs propres dossiers et gabarits HTML.
- [`src/app/player/player-page.ts`](src/app/player/player-page.ts) rend le lecteur et ses commandes sur `/player/:id`. La gestion des événements de l’iframe YouTube se trouve dans `app.ts`. Marquer la vidéo comme visionnée au déclenchement de la lecture, y compris automatique. Après une annulation manuelle, une reprise de la même lecture doit respecter ce choix.
- [`src/app/channels/subscriptions.ts`](src/app/channels/subscriptions.ts) suit la progression de l’import et informe l’espace connecté pour actualiser la bibliothèque pendant la synchronisation.
- [`src/styles.scss`](src/styles.scss) contient les styles globaux et les variables de thème. [`src/app/responsive.scss`](src/app/responsive.scss) couvre les adaptations de l’espace connecté. Suivre la configuration [.prettierrc](.prettierrc) pour les fichiers modifiés.

## Vérification

- Depuis la racine, lancer `npm --workspace client test -- --watch=false` pour les tests Angular avec Vitest et `npm --workspace client run build` pour la compilation de production.
- [`src/app/app.spec.ts`](src/app/app.spec.ts) teste les parcours avec `TestBed` et des requêtes HTTP simulées. Pour le lecteur, vérifier en particulier l’accès direct par URL, le retour à la page d’origine et la propagation des changements de statut ou de note aux autres vues.
