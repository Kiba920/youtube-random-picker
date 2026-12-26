# YouTube Random Picker

Application locale pour tirer des vidéos publiques de chaînes YouTube, suivre un état global par identifiant vidéo et conserver l'historique des tirages.

## Prérequis

- Node.js LTS et npm.
- Un projet Google Cloud avec **YouTube Data API v3** activée et une clé API. La clé reste côté API Node dans `server/.env`.
- L'API lit les données publiques sans OAuth. Les chaînes et vidéos privées ne sont donc pas accessibles.

L'API YouTube applique des quotas par projet. L'application utilise `channels.list`, `playlistItems.list` et `videos.list` (au coût unitaire documenté), et met les résultats en cache SQLite. Les synchronisations de très grandes chaînes nécessitent plusieurs pages d'API et consomment donc plusieurs unités. L'API ne fournit pas de filtre fiable « Shorts » : le filtre local se base sur la durée (≤ 60 s).

## Démarrage

```bash
npm install
copy server/.env.example server/.env
# renseigner YOUTUBE_API_KEY dans server/.env
npm run dev
```

Angular est servi sur `http://localhost:4200`, l'API sur `http://localhost:3000/api`.

## Tests

```bash
npm test
```

La base SQLite est créée dans `server/data/picker.sqlite` au premier démarrage.

## Architecture

- `client/` : Angular standalone, TypeScript, RxJS et Angular Material.
- `server/` : Express, validation Zod, accès YouTube côté serveur et SQLite.
- Le catalogue vidéo est unique par `videoId`; les appartenances à plusieurs chaînes sont stockées dans une table de liaison. Le statut de visionnage est donc partagé.
