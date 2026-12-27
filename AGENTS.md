# TubePick

TubePick permet de suivre des chaînes YouTube, de tirer une vidéo au hasard, de marquer les vidéos déjà vues, de les noter et de retrouver l’historique des tirages. Le dépôt utilise les workspaces npm `client` et `server` et un lockfile à la racine.

## Où travailler

- [`client/`](client/) contient l’interface Angular standalone en TypeScript et SCSS. Voir [client/AGENTS.md](client/AGENTS.md).
- [`server/`](server/) contient l’API `/api` sous Express, les intégrations Google et YouTube et l’accès à PostgreSQL via `pg`. Voir [server/AGENTS.md](server/AGENTS.md).
- Le [README](README.md) détaille les parcours utilisateur, la configuration Google et l’import des anciennes bibliothèques. Pour la configuration locale, consulter [server/.env.example](server/.env.example) et [docker-compose.yml](docker-compose.yml), qui utilise l’image `postgres:18-alpine`.

## Commandes depuis la racine

| Objectif | Commande |
| --- | --- |
| Installer les dépendances des deux workspaces | `npm ci` |
| Démarrer PostgreSQL en local | `docker compose up -d postgres` |
| Lancer le client et l’API en développement | `npm run dev` |
| Lancer uniquement le client | `npm run dev:client` |
| Lancer uniquement l’API | `npm run dev:server` |
| Exécuter les tests des deux workspaces | `npm test` |
| Compiler l’API et construire le client | `npm run build` |

- Pour le développement, copier `server/.env.example` vers `server/.env` et renseigner `DATABASE_URL`, `YOUTUBE_API_KEY` et `GOOGLE_CLIENT_ID`. `GOOGLE_CLIENT_SECRET` est nécessaire pour l’import des abonnements. Garder la clé API, le secret et les jetons côté serveur.
- Accéder à l’interface sur `http://localhost:4200` et à l’API sur `http://localhost:3000/api`. Garder le même nom d’hôte `localhost` des deux côtés pour la session.
- Avec PowerShell, utiliser `npm.cmd` si la stratégie d’exécution bloque `npm.ps1`.
- `npm test` exécute les tests d’intégration PostgreSQL lorsque `TEST_DATABASE_URL` est défini. Utiliser une base de test où le compte peut créer et supprimer des schémas temporaires.

## Règles à préserver

- Les métadonnées des chaînes et vidéos sont partagées. La bibliothèque, les statuts, les notes personnelles et les tirages appartiennent à chaque compte. La moyenne et le nombre de votes sont agrégés par vidéo.
- Une chaîne peut rester dans le catalogue tout en étant exclue du tirage. Le tirage choisit parmi les vidéos non visionnées et éligibles. Le filtre Shorts se base sur une durée de 60 secondes ou moins.
- Une note est un entier de `0` à `10`. `0` est un vote et `null` efface la note. Réinitialiser le visionnage conserve les notes.
- Conserver les libellés de l’interface en français et vérifier les types et les tests des deux workspaces quand le contrat de l’API change.
