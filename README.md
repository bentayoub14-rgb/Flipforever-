# FlipForever — le « Futbin » de WoW Forever

Site de prix de l'hôtel des ventes de **World of Warcraft: Forever**, mis à jour tout seul,
gratuit, et lisible sur téléphone :

- recherche d'objets avec leurs vraies icônes ;
- fiche par objet : prix le plus bas, prix habituel, variation sur 24 h, graphique 14 jours,
  annonces les moins chères, dernières ventes, prix d'achat maximum et prix de revente ;
- accueil : indice du marché, bons plans, objets les plus vendus, hausses et baisses ;
- bons plans d'achat-revente, objets les plus rentables, revente au marchand, tous les prix.

Les données viennent de l'**API officielle Blizzard** (état de chaque hôtel publié environ
une fois par heure). Un robot GitHub relève les prix toutes les 30 minutes, calcule les ventes
et l'historique, puis publie le site sur GitHub Pages. Rien à exporter, rien à installer.

---

## Mise en place (15 minutes, une seule fois)

### 1. Clé API Blizzard (gratuite)
1. Allez sur <https://develop.battle.net> et connectez-vous avec votre compte Battle.net.
2. **API Access** → **Create Client**.
   - Client name : `flipforever`
   - Redirect URLs : laissez vide (ou `https://localhost`)
   - Service URL : laissez vide
   - Intended use : « Site de prix de l'hôtel des ventes WoW Forever pour moi et mes amis »
3. Notez le **Client ID** et le **Client Secret** (gardez le secret pour vous).

### 2. Dépôt GitHub
1. Créez un compte sur <https://github.com> si besoin.
2. **New repository** → nom `flipforever` → **Public** → *Create repository*.
   (Public = minutes de robot illimitées et GitHub Pages gratuit.)
3. Sur la page du dépôt : **Add file → Upload files**, glissez **tout le contenu** du dossier
   décompressé (`site`, `scripts`, `test`, `README.md`, `.gitignore`) → *Commit changes*.
4. Le dossier `.github` est souvent caché par Windows/macOS. S'il n'a pas été envoyé :
   **Add file → Create new file**, tapez le nom `.github/workflows/marche.yml`,
   collez le contenu du fichier `marche.yml` du zip → *Commit changes*.

### 3. Donner la clé au robot
Dans le dépôt : **Settings → Secrets and variables → Actions → New repository secret** :
- `BLIZZARD_CLIENT_ID` = votre Client ID
- `BLIZZARD_CLIENT_SECRET` = votre Client Secret

Facultatif, onglet **Variables** :
- `REGION` = `eu` (par défaut) ou `us`
- `HOUSES` = numéros des hôtels à suivre, séparés par des virgules (par défaut : tous)

### 4. Activer le site
**Settings → Pages → Build and deployment → Source : GitHub Actions**.

### 5. Premier relevé
Onglet **Actions** → **Marché WoW Forever** → **Run workflow**. Après 2 à 5 minutes,
le site est en ligne à l'adresse :

`https://VOTRE-PSEUDO.github.io/flipforever/`

Ensuite, le robot tourne tout seul toutes les 30 minutes.

### 6. Sur téléphone
Ouvrez l'adresse, puis menu du navigateur → **Ajouter à l'écran d'accueil**.
Envoyez le lien à vos amis : chacun choisit son hôtel avec « Trouver mon hôtel ».

---

## À savoir

- **Trouver son hôtel** : l'API liste 15 hôtels (5 groupes × Alliance / Horde / Flots-Noirs)
  sans dire lequel est Normal, JcJ ou JdR. Le bouton « Trouver mon hôtel » compare un prix
  vu en jeu avec chaque hôtel. Une fois trouvé, vous pouvez limiter le robot à vos hôtels
  avec la variable `HOUSES` (plus rapide).
- **Délais** : les ventes apparaissent dès le 2e relevé, les variations sur 24 h et les
  tendances après 2 jours, le prix habituel se stabilise en une semaine.
- **Ventes estimées** : l'API montre les annonces, pas les ventes. Une quantité disparue
  entre deux relevés compte comme vendue seulement si elle ne pouvait pas expirer (durée
  restante) et qu'aucune annonce moins chère n'est restée en place.
- **Prix à la seconde près** : l'API Blizzard est rafraîchie environ toutes les heures.
  En jeu, l'addon FlipForever rafraîchit les objets suivis toutes les 2 secondes.
- GitHub met en pause les robots planifiés d'un dépôt sans activité pendant 60 jours :
  si le site ne se met plus à jour, relancez-le depuis l'onglet Actions.
- Les conditions d'utilisation de l'API Blizzard s'appliquent à votre clé : site gratuit,
  sans publicité ni revente des données.

## Fichiers

| Fichier | Rôle |
|---|---|
| `site/index.html` | le site (une seule page, fonctionne aussi hors ligne avec un exemple fictif) |
| `scripts/fetch.mjs` | le robot de collecte (Node 20, sans dépendance) |
| `.github/workflows/marche.yml` | planification, sauvegarde de l'historique (branche `data`), publication |
| `test/mock-run.mjs` | simulation de 4 jours de marché pour tester sans clé : `node test/mock-run.mjs` |
