# API Express et PostgreSQL

Les [instructions à la racine](../AGENTS.md) couvrent le démarrage et les règles métier communes.

## Points d’entrée

- [`src/index.ts`](src/index.ts) monte les routes Express et contient les requêtes du catalogue, des statistiques et du tirage. Réutiliser `buildVideoFilters` pour les filtres communs et valider les entrées avec Zod. Le serveur est en ESM avec `NodeNext`. Les imports relatifs TypeScript utilisent l’extension `.js`.
- [`src/auth.ts`](src/auth.ts) gère les comptes, les sessions et le profil. [`src/google.ts`](src/google.ts) vérifie la connexion Google. Les comptes sont identifiés par le `sub` Google vérifié. Dans les routes privées, utiliser `res.locals.user.id` et des paramètres SQL pour limiter les lectures et écritures au compte connecté.
- [`src/subscriptions.ts`](src/subscriptions.ts) orchestre l’import et suit sa progression. [`src/youtube-oauth.ts`](src/youtube-oauth.ts) gère l’autorisation YouTube distincte de la connexion Google. [`src/youtube.ts`](src/youtube.ts) interroge YouTube Data API et synchronise les vidéos par lots en réutilisant le cache PostgreSQL.
- [`src/database.ts`](src/database.ts) définit le pool et initialise le schéma au démarrage. Toute évolution du schéma doit fonctionner sur une base vide et sur une base existante. [`src/migrate-sqlite.ts`](src/migrate-sqlite.ts) et [`src/assign-library.ts`](src/assign-library.ts) servent à la reprise manuelle des données historiques. La procédure figure dans le [README](../README.md).

## Données et synchronisation

- `user_channels` porte les indicateurs `manual`, `subscribed` et `draw_enabled`. Une actualisation incomplète doit conserver les abonnements existants. Une liste complète peut désactiver les abonnements disparus tout en conservant les ajouts manuels et les préférences.
- `user_video_status` est unique par compte et vidéo, y compris si plusieurs chaînes référencent la même vidéo. Le catalogue se limite aux chaînes actives. Une vidéo issue de l’historique du compte reste accessible dans le lecteur après le retrait de sa chaîne.
- Conserver la disponibilité des vidéos dès l’enregistrement d’un lot et la possibilité de reprendre une synchronisation interrompue. Réutiliser les mécanismes de cache et de limitation des requêtes YouTube existants.

## Vérification

- Depuis la racine, lancer `npm --workspace server test` pour les tests et `npm --workspace server run build` pour la compilation TypeScript.
- [`src/auth.test.ts`](src/auth.test.ts) et [`src/youtube.test.ts`](src/youtube.test.ts) nécessitent `TEST_DATABASE_URL` pour les tests d’intégration. Ils utilisent des schémas temporaires et simulent les appels externes.
