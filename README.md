# TubePick

Avec TubePick, chaque utilisateur peut suivre des chaînes YouTube, tirer une vidéo au hasard, marquer les vidéos déjà vues et retrouver l’historique de ses tirages.

Dès que la lecture démarre dans le lecteur intégré, même automatiquement, TubePick marque la vidéo comme **Visionnée**. Ouvrir la page sans lancer la vidéo ne change rien. Si vous cliquez sur **Annuler « vue »**, reprendre la lecture après une pause conserve votre choix.

Sous le lecteur, survolez les étoiles pour prévisualiser votre note, puis cliquez ou touchez la demi-étoile de votre choix. Chaque demi-étoile vaut un point. Vous pouvez aussi sélectionner **0 · Flop** ou **10 · Masterclass**. La note est enregistrée automatiquement et apparaît dans **Toutes les vidéos**. **Effacer la note** la retire. Réinitialiser les statuts de visionnage conserve les notes.

Le lecteur et le catalogue affichent aussi la moyenne de tous les utilisateurs et le nombre de votes. Chaque compte contribue une seule note par vidéo, y compris la vôtre. Un zéro compte comme un vote. Une note effacée ne compte plus.

L’appréciation apparaît avec la note personnelle dans le lecteur et le catalogue, ainsi que dans une infobulle au survol des étoiles.

| Note sur 10 | Appréciation |
| --- | --- |
| 0 à 2 | Flop |
| 3 à 4 | Bof |
| 5 | Meh |
| 6 à 7 | Bon |
| 8 à 9 | Cool |
| 10 | Masterclass |

## Clash

Dans **Clash**, lancez un tournoi avec au moins deux abonnements YouTube importés. Les chaînes ajoutées seulement à la main ne participent pas. Une chaîne abonnée reste en lice même si vous l’avez exclue du tirage vidéo.

Le tirage au sort fixe l’arbre au départ. Si le nombre de chaînes n’est pas une puissance de deux, certaines passent directement au tour suivant. Choisissez votre préférée à chaque duel. Avec 9 chaînes, il faut 8 choix pour désigner la gagnante. Vous pouvez quitter la page et reprendre le tournoi au dernier choix enregistré, même si vos abonnements ont changé.

Pendant un duel, **Nouveau Clash** permet de repartir du premier tour avec un nouveau tirage parmi vos abonnements actuels. Après confirmation, le nouveau tournoi remplace celui en cours. Les tournois terminés restent enregistrés.

Retrouvez les arbres terminés dans **Mon profil → Mes Clash**. Ils sont privés par défaut. **Publier sur mon profil** rend votre nom d’affichage, les chaînes du tournoi et vos choix visibles aux autres membres connectés depuis **Clash de la communauté**. **Rendre privé** retire l’arbre de cette vue.

## Prérequis

- Node.js LTS et npm.
- PostgreSQL 16 ou Docker Desktop avec Docker Compose.
- Un projet Google Cloud avec YouTube Data API v3 activée et une clé API. La clé reste côté backend dans `server/.env`.
- Un identifiant client OAuth 2.0 de type **Application Web** pour [configurer la connexion Google](#configurer-la-connexion-google).

L'API YouTube applique des quotas par projet. L’application utilise `subscriptions.list`, `channels.list`, `playlistItems.list` et `videos.list`. Les vidéos déjà synchronisées évitent de recharger les pages plus anciennes. Le filtre Shorts est local et se base sur la durée (60 secondes ou moins).

## Démarrage avec Docker Compose

1. Copier `server/.env.example` vers `server/.env`.
2. Renseigner `YOUTUBE_API_KEY` et `GOOGLE_CLIENT_ID`. Pour [importer les abonnements](#importer-les-abonnements-youtube), ajouter aussi `GOOGLE_CLIENT_SECRET`.
3. Démarrer PostgreSQL :

```bash
docker compose up -d postgres
```

4. Installer les dépendances et lancer l'application :

```bash
npm install
npm run dev
```

La configuration locale par défaut de Compose est `picker` / `picker_local_dev`, sur `localhost:5432`. Elle est destinée au développement local. Pour une instance PostgreSQL existante, remplacer `DATABASE_URL` dans `server/.env`.

Angular est servi sur `http://localhost:4200` et relaie les appels `/api` vers Express sur `http://localhost:3000`.

## Tester le déploiement avec Docker

Depuis la racine du dépôt, cette commande démarre l'interface, l'API et une base PostgreSQL réservée aux essais.

```bash
docker compose -f compose.test.yml up --build --wait
```

Ouvrir [TubePick](http://localhost:8080). Express sert le build Angular, y compris les accès directs comme `/channels`, et l'API sous la même adresse. [Vérifier l'API et PostgreSQL](http://localhost:8080/api/health). La base de test est conservée dans son propre volume Docker.

Pour tester la connexion avec les variables de `server/.env`, ajouter `http://localhost:8080` aux origines JavaScript autorisées du client Google. Pour tester aussi l'import, ajouter `http://localhost:8080/api/youtube/callback` aux URI de redirection autorisées. La clé YouTube et le secret OAuth restent côté serveur. Si l'instance de développement tourne en parallèle sur `localhost`, utiliser un profil de navigateur distinct pour éviter de partager le cookie de session.

La commande suivante arrête l'environnement tout en conservant sa base.

```bash
docker compose -f compose.test.yml down
```

Pour héberger la même application en ligne, compiler avec `npm run build`, puis démarrer avec `npm --workspace server start`. Définir `APP_ORIGIN` avec l'origine HTTPS publique, `HOST=0.0.0.0` si l'hébergeur expose le port du processus, ainsi que `DATABASE_URL` et les identifiants Google et YouTube requis. Autoriser cette origine et son URI `/api/youtube/callback` dans Google Cloud si l'import est activé.

## Déployer la bêta sur Render

Le [Blueprint](render.yaml) crée un seul service web Docker gratuit à Francfort. Express sert Angular et `/api` sous la même adresse HTTPS. Render fournit cette adresse via `APP_ORIGIN`. Son contrôle de santé vérifie la page d'accueil, ce qui permet à PostgreSQL sur Neon de se mettre en veille entre les requêtes des utilisateurs. `/api/health` permet de vérifier la connexion à la base à la demande.

Un service web Docker créé directement dans Render utilise aussi son URL publique, fournie par `RENDER_EXTERNAL_URL`. Pour utiliser un domaine personnalisé, définir `APP_ORIGIN` avec son origine HTTPS.

1. Utiliser le projet Neon dédié à la bêta. Si le CLI Neon a relié le dépôt, l'URL de connexion `DATABASE_URL` se trouve dans `.env.local`, un fichier local ignoré par Git. Elle est aussi disponible via **Connect** dans la console Neon. [Connexion à Neon](https://neon.com/docs/connect/connect-from-any-app)
2. Envoyer sur GitHub la branche qui contient le `Dockerfile` et `render.yaml`. Dans [Render](https://dashboard.render.com/), choisir **New → Blueprint**, connecter le dépôt et sélectionner cette branche. Garder `render.yaml` comme chemin du Blueprint. [Déployer un Blueprint](https://render.com/docs/infrastructure-as-code#setup)
3. Renseigner `DATABASE_URL` avec l'URL Neon, `GOOGLE_CLIENT_ID` avec l'identifiant du client Web Google et `YOUTUBE_API_KEY` avec la clé YouTube Data API. Dans le récapitulatif, vérifier qu'un seul service web **Free** est prévu, puis lancer le déploiement. Pour activer l'import des abonnements, ajouter `GOOGLE_CLIENT_SECRET` dans **Environment** du service.
4. Quand le service est **Live**, copier son URL `https://…onrender.com`. L'ajouter aux **Origines JavaScript autorisées** du [client Web Google](https://console.cloud.google.com/auth/clients). Pour l'import, ajouter aussi l'URL complète `https://…onrender.com/api/youtube/callback` aux **URI de redirection autorisés** et inscrire les testeurs dans **Audience** si le projet Google est en mode test externe.
5. Ouvrir `/api/health` sur le domaine Render pour vérifier que `ok` vaut `true`, puis ouvrir `/login` et tester la connexion Google. Ajouter une chaîne, tirer une vidéo et vérifier qu'une note est encore visible après rechargement. Le service gratuit se met en veille après 15 minutes sans trafic et peut prendre environ une minute à redémarrer. [Limites de l'offre gratuite](https://render.com/docs/free)

## Comptes et profils

Sur [la page de connexion](http://localhost:4200/login), choisissez **Continuer avec Google**. TubePick crée votre profil à la première connexion. Chaque compte possède ses propres chaînes, statuts de visionnage, statistiques et tirages.

Cliquez sur vos initiales ou sur **Mon profil** pour modifier votre nom d’affichage, consulter votre activité ou vous déconnecter.

Le serveur conserve une empreinte des jetons de session dans PostgreSQL. Le cookie HttpOnly expire au bout de sept jours. Utilisez `localhost` pour le client et l’API. En mode production, le cookie exige HTTPS.

### Configurer la connexion Google

1. Dans le projet [Google Cloud](https://console.cloud.google.com/auth/clients), configurez Google Auth Platform. Indiquez **TubePick** comme nom de l’application sur l’écran de consentement, puis renseignez le contact et l’audience. Ajoutez les utilisateurs de test si nécessaire.
2. Créez un client OAuth 2.0 de type **Application Web**. Dans **Origines JavaScript autorisées**, ajoutez `http://localhost` et `http://localhost:4200`. La réponse est reçue par le bouton Google dans le navigateur, sans URI de redirection.
3. Dans `server/.env`, ajoutez `GOOGLE_CLIENT_ID=123456789-exemple.apps.googleusercontent.com` en utilisant votre identifiant public. Gardez `YOUTUBE_API_KEY` séparément. La connexion seule fonctionne sans secret client.
4. Redémarrez `npm run dev` puis ouvrez [Connexion](http://localhost:4200/login). Sans identifiant client valide, la connexion est indisponible.

**Mise à jour d’une installation existante.** Au démarrage, TubePick supprime les anciennes empreintes de mots de passe et révoque les sessions des profils qui pouvaient se connecter par mot de passe. Les profils déjà associés à Google conservent leurs données. Les anciennes bibliothèques sans identifiant Google restent en base et sont inaccessibles tant qu’un administrateur n’a pas vérifié leur propriétaire et effectué le rattachement.

Le serveur vérifie le jeton Google et utilise son identifiant stable `sub`. Une adresse identique ne suffit jamais à fusionner deux comptes. Le serveur conserve la session de l’application sans enregistrer le jeton d’identité Google. L’import fait l’objet d’une autorisation distincte. Voir la [configuration Google Identity Services](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).

### Importer les abonnements YouTube

1. Dans le projet du client OAuth, activez [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com). Ouvrez [Google Auth Platform → Accès aux données](https://console.cloud.google.com/auth/scopes), puis **Ajouter ou supprimer des champs d’application**. Recherchez `youtube.readonly`, cochez `https://www.googleapis.com/auth/youtube.readonly`, cliquez sur **Mettre à jour** puis **Enregistrer**.
2. Dans [Clients](https://console.cloud.google.com/auth/clients), ouvrez le client Web de TubePick. Ajoutez `http://localhost:3000/api/youtube/callback` dans **URI de redirection autorisés** et enregistrez. Conservez les origines JavaScript de la connexion Google.
3. En mode test externe, ajoutez chaque compte dans [Audience](https://console.cloud.google.com/auth/audience) → **Utilisateurs tests**. [Google limite alors les jetons de renouvellement à sept jours](https://developers.google.com/identity/protocols/oauth2#expiration) pour cet accès. Prévoyez la [validation des champs sensibles](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) avant une diffusion publique.
4. Copiez le secret de ce client dans `GOOGLE_CLIENT_SECRET` dans `server/.env` et redémarrez l’API. Gardez cette valeur sur le serveur. TubePick chiffre le jeton de renouvellement en base avec une clé dérivée de ce secret. Après rotation du secret, chaque utilisateur doit autoriser à nouveau l’import.
5. Connectez-vous avec Google. TubePick ouvre automatiquement l’écran d’autorisation YouTube pour lancer le premier import. Utilisez le même compte Google et autorisez la lecture. Si vous refusez, vous pouvez continuer avec les ajouts manuels et relancer l’autorisation avec **Importer mes abonnements** dans [Chaînes](http://localhost:4200/channels).

TubePick importe les chaînes accessibles via [subscriptions.list](https://developers.google.com/youtube/data/reference/rest/v3/subscriptions/list), par pages de 50, dans la limite de 1 000 résultats accessibles. Le serveur traite jusqu’à cinq chaînes en parallèle. Il commence par les vidéos publiques les plus récentes de chaque chaîne et passe à la suivante après chaque lot de 50 vidéos au maximum.

Chaque lot enregistré peut participer au tirage immédiatement. Le compteur se met à jour toutes les deux secondes et affiche les nouvelles vidéos ajoutées pendant la synchronisation. Les vidéos déjà en cache restent disponibles. Désactivez **Tirage** sur une chaîne pour garder ses vidéos dans le catalogue et les exclure du tirage. Après une interruption, la prochaine synchronisation parcourt les pages incomplètes et récupère les vidéos manquantes.

À chaque connexion Google ou clic sur **Actualiser les abonnements**, TubePick vérifie les changements. Les ajouts manuels, préférences et historiques sont conservés. Une chaîne absente d’une liste complète sort de la bibliothèque si elle provenait uniquement de l’import. Les chaînes actualisées depuis moins d’une heure réutilisent leurs vidéos en cache. En cas de redémarrage du serveur ou de quota atteint, relancez l’actualisation quand l’API est disponible.

**Dissocier** supprime le jeton local, retire les abonnements importés de la bibliothèque active et désactive la demande automatique d’autorisation aux prochaines connexions. Pour révoquer également l’autorisation côté Google, ouvrez [les connexions de votre compte Google](https://myaccount.google.com/connections).

### Récupérer la bibliothèque antérieure aux comptes

Au premier démarrage, le serveur conserve séparément les données existantes. Aucun compte ne les reçoit automatiquement. Après votre première connexion Google, vérifiez l’adresse affichée sur votre profil puis lancez cette commande depuis la racine du projet en remplaçant l’adresse par la vôtre.

```bash
npm run db:assign -- vous@exemple.fr
```

Actualisez ensuite la page. Cette opération transfère une seule fois les anciennes chaînes, les statuts et l’historique au compte choisi. Les statuts déjà définis par ce compte sont prioritaires.

## Migration depuis SQLite

La base SQLite d'origine reste intacte. Pour copier ses données vers une base PostgreSQL vide :

```bash
npm run db:migrate:sqlite
```

Le script lit `SQLITE_PATH` (par défaut `server/data/picker.sqlite`, ou l'ancien `DB_PATH`) et `DATABASE_URL`, puis copie les chaînes, les vidéos, les statuts, les associations chaîne-vidéo et l'historique des tirages. Exécuter cette migration une seule fois vers une base PostgreSQL vide. Vérifier ensuite les compteurs dans l'application avant d'archiver le fichier SQLite.

Le backend crée automatiquement les tables PostgreSQL nécessaires au démarrage. Après l’import SQLite, utilisez également `npm run db:assign` comme indiqué ci-dessus.

## Tests

```bash
npm test
```

Pour inclure le test d’intégration de l’API, définissez la variable d’environnement `TEST_DATABASE_URL` avec une URL PostgreSQL autorisant la création de schémas. Le test crée puis supprime son propre schéma temporaire.

## Architecture

- `client/` : Angular standalone, TypeScript, RxJS et composants de page séparés.
- `server/` : Express, validation Zod, accès YouTube côté serveur et PostgreSQL via `pg`.
- `server/src/database.ts` : pool PostgreSQL et initialisation du schéma.
- `server/src/migrate-sqlite.ts` : import ponctuel de l'ancienne base SQLite.
- `server/src/auth.ts` gère les comptes, les sessions et le profil.
- Les métadonnées publiques des vidéos sont partagées. Les tables `user_channels`, `user_video_status` et la colonne `draws.user_id` isolent les données privées. Une vidéo présente sur plusieurs chaînes conserve un seul statut et une seule note par compte.
