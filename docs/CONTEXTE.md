# Mandrix — contexte du projet

Ce document résume tout ce qui a été construit, comment c'est déployé et les décisions prises en route.
À lire avant de reprendre le projet (humain ou agent). Le README couvre l'installation ; ici, c'est le « pourquoi » et le « où ».

> Dernière mise à jour : 28 novembre 2026 (audit de l'interface).

## 1. L'idée

Mandrix est un réseau social **privé**, entre amis, installé en PWA sur le téléphone.
On y poste, on vote, on joue ; et toute la semaine, on prend des photos avec **La Pellicule**,
qui restent scellées (même pour leur auteur) jusqu'au **dimanche 20h**, heure du **Déballage** collectif.

- Public : le propriétaire du projet et ses amis. Le site n'est pas ouvert au public : pas de démarche RGPD.
- Inscription uniquement sur **parrainage** (code personnel dans le profil, lien `/?parrain=CODE`). Seuls quelques membres
  parrainent (`users.can_invite`, depuis le 26/11/2026) ; voir « Profil et compte ».
- Maquette d'origine : `Mandrix.dc.html` (Landing, Fil, Reels, Make It Friends, Galerie des mèmes, Pellicule, Déballage, Profil, Messages, notifications).

## 2. Choix techniques

| Sujet | Choix | Raison |
| --- | --- | --- |
| Front | React 19 + Vite 7 + TypeScript + Tailwind CSS 4 | PWA installable, rapide à itérer |
| État | TanStack Query 5 (serveur), Zustand 5 (local) | cache + invalidations par socket |
| Back | Node 24, Fastify 5, Socket.io 4, Drizzle ORM, zod | une seule app, temps réel pour le jeu et les messages |
| Base | PostgreSQL 17 | relations (amis, votes, groupes) |
| Médias | sharp (WebP), ffmpeg (H.264, AAC, miniatures) | lisible partout, iPhone compris |
| Auth | e-mail + mot de passe (argon2), cookie de session `mdx_session` (hash sha256 en base) | simple, sans service tiers |
| Notifications | Web Push (VAPID) | marche sur iOS une fois la PWA installée |
| Hébergement | **tout en local** sur le homelab (Proxmox + NAS UGREEN), exposé par Cloudflare Tunnel | aucun backend managé |
| Design | ambiance « Aurore » (dégradés animés), cartes en verre, barre d'onglets iOS, Apple HIG | choisi parmi plusieurs propositions |

## 3. Organisation du dépôt

Monorepo npm workspaces :

```
shared/   types d'API et constantes partagés (MediaRef, Post, Message, Conversation, jeu, notifications…)
server/   API Fastify + Socket.io + tâches planifiées
  src/app.ts         construction de l'app (cookies, rate-limit, multipart, statique, SPA, sockets)
  src/env.ts         toutes les variables d'environnement
  src/db/schema.ts   schéma Drizzle ; migrations SQL dans server/drizzle/
  src/routes/        auth, users/amis, posts, stories, pool, pellicule, messages, notifications, media
  src/realtime/      socket (auth par cookie + contrôle d'origine), moteur Make It Friends (salons en mémoire)
  src/lib/           media (upload), video (file de transcodage), moment, invite, push, mail
  src/jobs.ts        tâches croner : déballage du dimanche, rappel du samedi, Moment Mandrix, ménage nocturne
  test/              tests d'API Vitest (base mandrix_test)
web/      PWA React
  src/screens/       Feed, Reels, Game, Memes, Camera (Pellicule), Unpack (Déballage), Profile, Messages, Landing
  src/sheets/        feuilles du bas : Composer, Comments, Pool, StoryViewer, Friends, NewMessage, Invite, Install…
  src/components/    ui.tsx (briques communes), AppLayout, PostCard, ChatMedia, Notifications, UpdateBanner
  src/lib/           api, socket, store, push, keyboard, pelliculeQueue, recorder, hooks
  src/sw.ts          service worker (precache, navigation hors ligne, cache photos, push, Background Sync)
docs/     DEPLOIEMENT.md (guide générique), logo/ (masters SVG), ce fichier
```

## 4. Fonctionnalités en place

### Fil, stories, sondages
- Posts photo/vidéo/texte, j'aime, commentaires (avec j'aime), republication.
- **Réactions emoji** (#5) : tap sur le cœur = j'aime, appui long = 😂 😍 😮 😢 🔥 👏 (une par personne, notification regroupée par post).
- **@mentions et #hashtags** (#6) : suggestions d'amis en tapant « @ », notification aux amis mentionnés qui voient le post, hashtags cliquables vers la recherche.
- Sondages : choix (jusqu'à **6 options**), photos, curseur emoji ; **durée** (1 h, 24 h, 3 jours, sans fin), **votes publics** facultatifs, vote bloqué côté serveur à la fin et résultat envoyé à l'auteur (#7).
- **Visibilité** (#34) : un post n'est lisible (et commentable, aimable…) que par son auteur, ses amis, les amis de qui l'a republié, et par tous pour les mèmes et les posts anonymes (`visibleTo` / `visiblePost` dans `server/src/lib/posts.ts`).
- **Carrousel** : jusqu'à 10 photos par post (`post_media`, la première reste dans `posts.media_id`).
- **Anniversaires** (MM-JJ, sans l'année) : 🎂 sur l'avatar le jour J, notification aux amis à 9 h.
- **Apparence** : Clair / Sombre / Automatique. **Administration** (`/admin`) : membres, contenus, stockage, disque du NAS.
- Pastille **« Nouveaux posts »** (évènement `feed:new`), **brouillon** de publication conservé, **QR code** de parrainage,
  Pellicule : **annuler la dernière photo** (5 min), stories : **réactions rapides**, admin : **lien de réinitialisation** sans e-mail.
- **Envoyer un post en message** (#73) : bouton avion sous chaque post, à des amis ou dans des groupes ; message `meta.type = 'post_share'`
  dont l'aperçu est relu à jour (« plus disponible » si le post est supprimé ou masqué). Une conversation n'est servie que si
  **tous** ses membres peuvent voir le post (sinon : `refused`).
- **Répondre à un commentaire** (#74) : un seul niveau (`comments.parent_id`), notification « t'a répondu », supprimer un commentaire emporte ses réponses.
- **Post épinglé** en tête du profil (#81, `users.pinned_post_id`, menu ··· d'un de ses posts).
- Fil paginé par **curseur** (`?cursor=`, date de tri + id). Légende **modifiable** (« modifié »). Stories : **« N vues »** et liste des amis qui ont vu.
- **Recherche** `/recherche` (#13) : légendes, options de sondage et mèmes du cercle, `#hashtag` exact, personnes ; « Tu les connais peut-être ? » (amis d'amis par amis en commun).
- Stories 24 h avec **aperçu de la story** dans la tuile du fil, vues, réponses. **Pool** : bouton dans la visionneuse
  (ses stories et celles de ses amis, tant qu'elles sont en ligne) ; la story attend pendant le choix ; le média reste
  dans le pool après l'expiration de la story.
- **Musique sur les stories photo** (#104, `server/src/lib/plex.ts`, `web/src/components/MusicPicker.tsx`) : recherche dans la
  bibliothèque Musique de Plex (LXC 101, section détectée ou `PLEX_MUSIC_SECTION`), choix du passage (15 ou 30 s) avec écoute
  (`/api/music/tracks/:id/preview`, AAC découpé par ffmpeg). À la publication, le passage est découpé en AAC et rangé dans Mandrix
  avec la pochette (`stories.music_media_id`, `stories.music`) : la story se lit même Plex éteint ; la photo reste affichée le temps
  de l'extrait. Réglages `PLEX_URL` et `PLEX_TOKEN` dans le `.env` du serveur (jamais envoyés aux téléphones ; le jeton passe en
  en-tête à ffmpeg). Sans eux, le bouton n'apparaît pas (`AppConfig.music`).
- **Créer une story** (#92, `web/src/sheets/StoryCreator.tsx`) : plein écran sur l'appareil photo (`web/src/lib/camera.ts`, partagé avec
  la Pellicule), galerie en secours ; recadrage 9:16 (glisser, pincer, molette, « Remplir » / « Ajuster » avec fond flouté), aperçu
  exact puis publication d'une image rendue en 1080 × 1920 (`web/src/lib/storyImage.ts`). Vidéos : aperçu puis envoi tel quel.
- Répondre à une story envoie un message privé qui **affiche la photo de la story** des deux côtés (instantané dans `messages.meta`).
- Tirer pour rafraîchir.

### Posts anonymes
Choix du propriétaire (26/11/2026) : posts du fil seulement (photo, vidéo, sondage ; pas les commentaires, stories ni messages),
auteur visible des **seuls admins**, détection par mots-clés **et** interrupteur toujours là, post visible de **tous les membres**.

- **Publier** : interrupteur « Publier en anonyme » dans `Composer.tsx`. Si le texte (légende, ou question et options du sondage)
  semble **limite**, « Publier » ouvre la feuille « Ce message semble limite » : *Publier en anonyme*, *Publier quand même*,
  *Modifier* (`chooseAction` dans `ui.tsx`, feuille d'actions à plusieurs choix ; `confirmAction` s'appuie dessus).
- **Détection** côté téléphone, sans rien interdire : `borderlineHits()` dans `shared` compare le texte sans accents ni casse
  (`foldText`) à `BORDERLINE_TERMS` (insultes, sexe, drogue et alcool, ragots et confessions, en mots entiers) et
  `BORDERLINE_EMOJI`. Pas de lookbehind dans l'expression (Safari < 16.4). Ajouter un mot : un fragment d'expression en minuscules sans accents.
- **Colonne** `posts.anonymous` (migration `0014`). L'API renvoie `author = ANONYMOUS_AUTHOR` (identifiant `anonyme`, pas de
  pseudo), `anonymous`, `mine` (seul moyen pour l'auteur de reconnaître son post) et, **pour les admins seulement**, `realAuthor`.
- **Visible de tous** (`visibleTo`, fil, Reels, recherche) : un cercle de lecteurs restreint aux amis trahirait l'auteur. Pour la
  même raison, rang et « republié par » d'un post anonyme ne dépendent pas de l'auteur (`selectPosts`). Les blocages s'appliquent quand même.
- **Rien ne fuit** : pas sur le profil des autres ni dans le compte de ses posts (sur son propre profil, oui), pas d'épinglage,
  pas de pool du jeu (le pool affiche le propriétaire), aperçu de partage en message signé « Anonyme » (et le partage ne refuse
  personne : refuser dirait qui est bloqué avec l'auteur). Mentions : notification sans acteur (`data.anonymous`), push signé
  « Anonyme », à toute personne mentionnée. `feed:new` part à tous avec `authorId: null`, sauf à l'auteur (qui reçoit son id) et
  aux comptes bloqués avec lui (qui ne voient pas le post).
- **L'auteur répond sous son post** : ses commentaires y sont signés « Anonyme · auteur » (`ANONYMOUS_OP`), notifications
  « t'a répondu » et mentions comprises.
- **Signaler** : pas d'option « Bloquer » (le serveur l'ignore aussi : l'auteur apparaîtrait dans « Comptes bloqués »).
  La file de modération montre l'auteur réel avec l'étiquette « Publié en anonyme ».
- Les vidéos sont transcodées **sans métadonnées** (`-map_metadata -1` : ni GPS ni appareil) ; les photos perdent déjà l'EXIF.
- Limite connue : dans un sondage **public** anonyme, le vote de l'auteur apparaît sous son nom parmi les votants.

### Reels
Vidéos verticales plein écran, défilement tactile, molette et clavier.

### Vidéos (issue #1)
**Durée maximale** (`VIDEO_LIMITS` dans `shared`) : 3 min pour un post ou un message, 1 min pour une story. Vérifiée sur le
téléphone dès le choix du fichier (`web/src/lib/videoCheck.ts`) puis par le serveur (ffprobe à l'envoi, refus 413 avec la raison ;
`POST /api/stories` refuse au-delà d'1 min).

Toute vidéo envoyée passe par une **file de transcodage** (une à la fois pour ménager le CPU) :
H.264 720p max, 30 i/s (`-fpsmax 30`), AAC, `+faststart`, miniature WebP, durée.
Statut `processing → ready | failed` (en cas d'échec on garde l'original). Le socket `media:ready` rafraîchit l'interface.
La file reprend au démarrage (`resumeVideoQueue`).

### La Pellicule et le Déballage (issues #2, #3, #4)
- Photos scellées via `media.sealed_until` jusqu'au prochain dimanche 20h (fuseau `Europe/Paris`).
- **Hors ligne** : file IndexedDB + Background Sync (`pellicule-upload`), dédoublonnage par `clientId`, heure de prise `takenAt`.
- **Moment Mandrix** : chaque jour, à une heure aléatoire (`MOMENT_START_HOUR`–`MOMENT_END_HOUR`), notification ; 10 minutes pour prendre la photo, badge « pile à l'heure » (`on_time`).
- Série de semaines, rappel du samedi.
- Déballage : cartes qui se retournent, top 3, rétrospective animée, album zip (`/api/pellicule/archive?scope=mine|all`).
- **Qui a pris ça ?** (#88, `server/src/lib/guess.ts`) : avant de déballer, on devine l'auteur de 8 photos au plus (pas les siennes,
  réparties entre les auteurs, tirage stable par empreinte md5). Tant que le quiz est à faire (`revealed.quiz = 'todo'`), le serveur
  renvoie les photos vides et refuse l'album complet ; « Passer » débloque. 20 points par bonne réponse (`shot_guesses`,
  `guess_rounds`), comptés dans la saison. Pas de quiz avec moins de deux autres auteurs.

### Make It Friends
Jeu temps réel 2 à 8 joueurs : une image tirée du pool, chacun écrit une légende, tout le monde vote.
Salons en mémoire, codes `MDRX-###`, invitations par message, pool d'images partagé (signalements, modération admin ; import d'un dossier
d'images : `npm run cli -w server -- import-pool <dossier> <pseudo> [public|friends]`, en production
`docker compose exec app node server/dist/cli.js import-pool …`, relançable sans doublon grâce à `.mandrix-import.json`),
podium avec départage par auteur en cas d'égalité. Correctif : la création de salon diffuse maintenant l'état (#20).
**Vote commun** (#108) : les mèmes de la manche (mélangés) passent un par un, le même pour tout le monde ; chacun note,
l'auteur attend (« C'est ton mème »), et on passe au suivant quand tous les joueurs connectés ont voté (petite pause) ou au
bout de 15 s. L'écriture des légendes attend **tous** les joueurs du salon (un téléphone verrouillé coupe le socket mais ne
fait plus perdre sa légende) ; sinon, fin du temps. Durées réglables en test (`voteTiming`).

**Mème du jour** (#9, onglet du jeu `/jeu?onglet=jour`) : une image du pool public tirée à 8 h (heure de Paris), une légende
par personne modifiable jusqu'à 18 h, votes anonymes de 18 h à minuit, résultats le lendemain. Chaque vote vaut 50 points,
le gagnant +100. Les légendes rejoignent la table `memes`.

### Qui de nous… ?
(#89, `server/src/realtime/whois.ts`, onglet « Qui de nous ? » de `/jeu`) Salon temps réel de 3 à 8 joueurs, codes `QDN-###`,
évènements `whois:*`. Une question, chacun désigne un joueur (soi compris), révélation anonyme ; +10 points à qui a voté comme la
majorité, « titres » en fin de partie. Questions de base (`server/src/lib/whoisDeck.ts`) + questions de la bande (`whois_questions`,
celles des joueurs et de leurs amis, au plus la moitié du paquet). Invitations par message comme Make It Friends (`/jeu?code=QDN-123`).

### Rétro de l'année
(#90, `/retro`, `server/src/lib/retro.ts`) Diapositives plein écran : posts et j'aime reçus, post le plus aimé, Pellicule (série record),
mèmes, Qui a pris ça ?, messages et acolyte, réaction préférée, amis, mois le plus actif, chiffres de la bande. Carte sur le fil du
1er décembre au 31 janvier (`retroYear()` dans `shared`), ligne « Ma rétro » dans le profil, notification `retro` le 1er décembre à 10 h.

**Images en entier** : dans le jeu (légende, vote, gagnant), le mème du jour, la galerie et les mèmes du fil, l'image n'est
jamais rognée (`WholeMedia` / `TapMedia whole` dans `web/src/components`) : cadre au format de l'image (9:16 à 1,91:1),
hauteur plafonnée, fond flouté dans les bandes.

### Galerie des mèmes
Classement de la **saison** (mois en cours : somme des `memes.score`, parties et mèmes du jour, + 20 points par bonne réponse à
« Qui a pris ça ? »), champions des mois passés,
puis podium des mèmes les plus aimés.

### Messages
- Conversations privées et **groupes** (jusqu'à `GROUP_MAX_MEMBERS`) : création, renommage, ajout de membres, quitter ; messages système.
- Non-lus, badges, push.
- **Messages** : liens cliquables, émojis seuls en grand, recherche et épinglage (5 max) dans la liste, « enregistre un vocal… ».
- **Envoi idempotent** : chaque message porte un `clientId` (unique par expéditeur) ; un renvoi ne crée pas de doublon.
- **Présence** : « En ligne » / « Actif il y a … » (connexions socket comptées dans `server/src/realtime/presence.ts`), masquable dans Réglages (réciproque).
- **Hors ligne** : un message texte sans réseau attend dans `web/src/lib/outbox.ts` (localStorage) et part au retour du réseau.
- **Groupes** : le créateur peut retirer un membre ; **photo du groupe** (#77, `conversations.photo_media_id`, tout membre la change).
- **Rechercher dans une conversation** (#76) : loupe dans l'en-tête, sans accents ni casse (`translate(lower(text))`) ; toucher un
  résultat remonte l'historique page par page jusqu'au message (les citations trop anciennes aussi).
- **Vocaux** : vitesse 1× / 1,5× / 2× (#75), mémorisée sur l'appareil (`mandrix.voiceRate`).
- **Envoi idempotent par conversation** : chaque message a son propre `clientId` ; un conflit d'index renvoie le message déjà reçu (#82).
- **Historique** : 100 messages à l'ouverture, puis `?before=<id>` en remontant ; bouton « ↓ » avec le nombre de nouveaux messages.
- **Supprimer pour tout le monde** (`DELETE /api/messages/:id`, évènement `dm:update`) ; les citations du message sont effacées aussi.
- **Sourdine** par conversation (`conversation_members.muted`) : plus de push, non-lus conservés ; appui long dans la liste ou fiche du groupe.
- **Répondre à un message** : glisser la bulle vers la droite (ou appui long › Répondre) ; citation figée dans `messages.meta` (`type: 'reply'`).
- **« … écrit »** (socket `dm:typing`, expire après 6 s), **accusés « Vu » / « Vu par … »** (`dm:read`, table `conversation_reads`),
  **réactions** par appui long sur une bulle (❤️ + les six emoji), avec « Copier » et « Signaler ».
- Chat plein écran sur téléphone ; le clavier ne fait plus remonter tout l'écran (variables `--vvh`, `--kb` via `visualViewport`).
- Barre de défilement masquée dans les conversations.
- **Photos, vidéos et vocaux** (branche `feat/messages-media`) :
  - trombone → photo ou vidéo (aperçu, texte facultatif, progression d'envoi) ; vidéos transcodées comme ailleurs ;
  - micro (quand le champ est vide) → enregistrement `MediaRecorder` (5 min max, niveau sonore animé, annuler/envoyer) ;
  - le serveur convertit chaque vocal en **AAC mono .m4a** (Safari enregistre en AAC, Chrome/Firefox en Opus : l'AAC se lit partout) ;
  - bulles : lecteur vocal avec forme d'onde et saut, miniature photo/vidéo, visionneuse plein écran ;
  - aperçu dans la liste et dans les push : « 📷 Photo », « 🎥 Vidéo », « 🎤 Message vocal (0:12) » (`attachmentLabel` dans `shared`).

### Profil et compte
Statistiques, série, amis, code de parrainage (`InviteCard`), mode sombre, installation guidée, modération (admin).

**Parrainage restreint** : seuls les membres avec `can_invite` ont une carte de parrainage (code, lien, QR code) ;
`GET /api/me/invite` répond 403 aux autres et `findSponsor` n'accepte que le code d'un parrain autorisé et non suspendu.
Le tout premier compte parraine d'office ; les autres s'activent à la main :
`docker compose exec app node server/dist/cli.js invite <pseudo|email> on|off` (`off` efface aussi le code, donc les
liens déjà partagés). Le code « maître » `INVITE_CODE` du `.env`, s'il est défini, reste une autre porte d'entrée.

**Tous les membres** (#93, onglet de la feuille Amis, `GET /api/users/directory?q=&page=`) : cartes façon Instagram (photo, nom,
ville, bio, amis en commun, posts et amis, bouton Ajouter). Demandes reçues d'abord, puis non-amis par amis en commun, puis demandes
envoyées et amis ; bloqués et suspendus exclus ; recherche sans accents (`server/src/lib/text.ts`, partagé avec la recherche dans
une conversation).

**Réglages** `/reglages` :
- notifications par catégorie, en push et dans la cloche, et **heures calmes** (#12) ; appliquées côté serveur (`notify`, `sendPush(…, kind)`) ;
- **ambiance** de fond (#14) : Aurore, Ciel vivant, Doodles & grain, Heure réelle (doré le dimanche 19 h–21 h), mémorisée par appareil, figée par « Réduire les animations » ;
- **compte** (#11) : e-mail, mot de passe (ferme les autres sessions), appareils connectés, export zip (JSON + médias), suppression (cascade + fichiers) ;
- comptes bloqués.

**Blocage et signalements** (#10) : bloquer retire l'amitié et coupe profil, recherche, demandes et messages à deux.
Signaler un post, commentaire, story, message ou compte ; trois signalements masquent le contenu. L'admin a une file
de modération (classer, masquer, supprimer) et peut **suspendre** un compte (connexion refusée).
Le **premier compte créé est administrateur** (et `ADMIN_EMAILS`, `npm run cli -w server -- make-admin <pseudo>`).

### PWA
- Zoom au pincement et au double tap désactivés (Safari ignore `user-scalable=no` : les évènements de geste sont annulés).
- Écrans et feuilles chargés à la demande (`React.lazy`) : JS initial ≈ 186 Ko compressés (#15).
- Photos : variantes WebP 360/720/1280 générées à l'envoi (rattrapage au démarrage), servies en `?w=` via `srcset` (#15).
- **GIF animés** : convertis en WebP animé (`sharp(…, { animated: true })`), miniatures comprises ; photos de profil et de groupe
  restent fixes (`saveUpload(…, { still: true })`). Côté téléphone, une image animée n'est ni réduite ni recadrée (`isAnimated`).
  Les GIF postés avant ce correctif ont été enregistrés figés (première image seulement) : il faut les reposter.
- Accessibilité (#16) : tailles de texte en `rem`, texte secondaire et liens ≥ 4,5:1, focus gardé dans les feuilles.
- **Audit de l'interface** (28/11/2026) : tous les écrans et feuilles vérifiés à 320, 375 px et en bureau, en clair et en sombre
  (cibles ≥ 44 px, libellés, contrastes ≥ 4,5:1, débordements, zones sûres, états de chargement et d'erreur, clavier).
  États d'erreur communs : `ErrorCard` (écran) et `ErrorLine` (liste, réglages) dans `ui.tsx`, avec « Réessayer ».
- Mise à jour sur demande : bannière « Mettre à jour » (`registerType: 'prompt'`, message `SKIP_WAITING`).
- **Photos réduites avant l'envoi** (#78, `web/src/lib/image.ts`) : 2048 px max, JPEG 0,85 (PNG gardé en PNG), EXIF retiré, dans `upload()`.
- **Ouverture instantanée** (#79, `web/src/lib/persist.ts`) : cache TanStack Query gardé dans IndexedDB (`mandrix-cache`) — première page
  du fil, 60 derniers messages par conversation… —, relu au démarrage (400 ms max), ignoré après une nouvelle version (`__BUILD_ID__`)
  ou 3 jours, effacé à la déconnexion.
- **En-têtes de sécurité** (#80, `server/src/lib/security.ts`) : CSP (le script de thème d'`index.html` est autorisé par son
  empreinte SHA-256, recalculée au démarrage), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`
  (caméra et micro pour le site seulement), HSTS en production.
- **Anniversaire** : le 🎂 du jour n'est montré qu'au lecteur et à ses amis (`usersByIds(ids, viewerId)`, #83).
- Overlays rendus dans un portail (`Portal`) pour passer au-dessus de la barre d'onglets.
- Icônes générées depuis les masters du logo (`npm run icons`, logo « mandrill pensif low poly » de Solal, #19).
- **Les URL des icônes portent une empreinte** `?v=<hash>` (manifeste, apple-touch-icon, favicon, calculée dans `web/vite.config.ts`) :
  iOS, Android et Cloudflare (qui garde les PNG 4 h) cachent les icônes par URL, donc changer le logo change l'URL.
  Sur iOS, il faut quand même supprimer l'ancienne icône de l'écran d'accueil puis réinstaller depuis Safari.

## 5. Production (homelab)

| Élément | Valeur |
| --- | --- |
| URL publique | https://mandrix.rudylink.eu (Cloudflare Tunnel → `http://app:3000`) |
| Hôte | Proxmox VE `pve`, accès SSH via Tailscale (validation « check » faite par le propriétaire dans le navigateur) |
| Conteneur | LXC 107 « mandrix », IP LAN 192.168.1.116, code dans `/opt/mandrix` |
| Pile | `docker compose` : `app`, `db` (PostgreSQL, données sur le rootfs du LXC), `backup` (dumps quotidiens), `cloudflared` (profil `tunnel`) |
| Stockage | NAS UGREEN 192.168.1.78, export NFSv3 `/volume1/media` → `/mnt/nas` sur pve → `/mnt/nas/mandrix` monté en `/srv/mandrix` (media/ + backups/) |
| Droits | le NAS écrase root : écritures en uid 1000, d'où l'`lxc.idmap` 1000 → 1000 (comme le LXC 103) |
| Réveil du NAS | `ssh pve wake-nas` (Wake-on-LAN). Si le NAS tombe, `/mnt/nas` se fige et des `df` s'empilent (charge ~290 observée) |

Secrets : le mot de passe PostgreSQL et le jeton du tunnel Cloudflare sont **uniquement** dans le `.env` du serveur. Ne jamais les commiter ni les afficher.

**Déployer** depuis le poste, par `git archive` (le serveur n'a pas de copie Git du dépôt ; le déploiement automatique
de SUPERVISION.md §4, non installé, peut s'en charger) :

```bash
git archive --format=tar main | gzip | ssh pve 'cat > /tmp/mandrix-src.tgz \
  && pct push 107 /tmp/mandrix-src.tgz /tmp/mandrix-src.tgz \
  && pct exec 107 -- tar -xzf /tmp/mandrix-src.tgz -C /opt/mandrix \
  && rm -f /tmp/mandrix-src.tgz \
  && pct exec 107 -- sh -c "cd /opt/mandrix && docker compose up -d --build app \
       && docker builder prune -f && docker image prune -f" \
  && pct fstrim 107 && lvs pve/data'
```

**Toujours nettoyer après la construction** : le cache de construction Docker grossit à chaque déploiement (4,3 Go le
24 novembre 2026) et remplit le pool LVM « thin » `pve/data` qui porte les disques de **toutes** les VM et conteneurs.
`pct fstrim 107` rend au pool la place libérée. Viser un `Data%` de `pve/data` bien sous 85 %.

Puis vérifier : `/api/config` répond, le nouveau code est servi (chercher un texte récent dans `assets/index-*.js` :
le nom du fichier change à chaque compilation, `__BUILD_ID__`), le NAS est joignable.

**Incident du 24 novembre 2026** : pool `pve/data` plein à 100 % pendant un `docker compose build` → écritures refusées
sur tous les disques, LXC 107 en `emergency_ro` (PostgreSQL ne pouvait plus écrire), erreurs sur 102 et 104. Réparé par
`lvextend -L +12G pve/data` (66,2 Go ; il reste ~2,75 Go libres dans le groupe `pve`), `pct stop 107 && pct fsck 107 --force 1
&& pct start 107`, nettoyage Docker et `pct fstrim 107`. Le pool est surréservé (82 Go de disques déclarés pour 66 Go réels).
Cause de fond : la place des fichiers supprimés dans les conteneurs n'est pas rendue au pool sans `fstrim` (8,7 Go pour Plex
le 26/11). Depuis le 26/11, `homelab-fstrim.timer` le fait chaque dimanche sur tous les conteneurs (voir SUPERVISION.md).

**Supervision** (#18) : watchdog NAS/disque/pool LVM/site sur le Proxmox, restauration test hebdomadaire des sauvegardes,
déploiement automatique facultatif (dépôt public : aucune clé à créer), alertes en push chez les admins. Voir [SUPERVISION.md](SUPERVISION.md).

**Garde-fous du stockage** (décembre 2026) : `mandrix-storage-guard.timer` sur le Proxmox (toutes les 10 min) nettoie ce qui
ne sert plus quand le pool LVM, le disque du LXC ou le NAS approchent de la saturation (cache Docker, fstrim, temporaires,
journaux, vieilles sauvegardes en gardant les 3 dernières) ; l'app refuse les envois quand le disque des médias est presque
plein (moins de 2 Go, 507) et fait un ménage d'urgence sous 10 Go libres (`server/src/lib/storage.ts`, `cleanup.ts`) ;
journaux Docker plafonnés. Sur le NAS partagé (films de Plex, 5,4 To), les seuils portent sur la place libre, jamais sur un
pourcentage. Jamais de suppression de contenu encore visible. Détails dans SUPERVISION.md §2 ter.

## 6. Qualité et flux de travail

- **CI GitHub Actions** (`.github/workflows/ci.yml`) sur `main` et chaque PR : types (serveur + PWA), tests d'API Vitest sur PostgreSQL 17 + ffmpeg, build, image Docker.
- Tests : `server/test/` (auth, posts, pellicule, messages, vidéo, jeu). Helpers : `useApp`, `resetDb`, `register`, `makeUser`, `befriend`, `upload`, `jpeg`.
- Branches + PR, puis **merge manuel une fois la CI verte** (pas d'auto-merge sur ce dépôt). Ensuite on redéploie `main`.
- **Dépôt public** depuis le 26/11/2026 (https://github.com/MatteoCnda1/Mandrix) : tout ce qui est commité est lisible
  par tous. Jamais de secret ni de `.env` réel dans le dépôt, seulement des valeurs d'exemple (`.env.example`) et les
  identifiants de la base de test de la CI. L'historique a été vérifié au passage en public : aucun secret.
- Un collaborateur (Solal-Kruczynski) ouvre aussi des PR (logo #19).
- Commits en français, messages descriptifs.

## 7. Pièges déjà rencontrés

- Dates dans du SQL brut (`sql\`\``) : passer `date.toISOString()` avec `::timestamptz`, pas un objet `Date`.
- `cx()` utilise `tailwind-merge` pour que la dernière classe gagne.
- Le CSS global doit rester dans `@layer base`, sinon il écrase les utilitaires Tailwind.
- Le fond Aurore est sur `<html>` ; un fond sur `<body>` le masque.
- Un parent animé crée un contexte d'empilement : les feuilles et visionneuses passent par `Portal`.
- `@fastify/static` : `cacheControl: false` puis en-têtes à la main (`/assets/` immuable, le reste `no-cache`) ; `HEAD /` doit répondre.
- Le serveur de dev doit écouter sur 3000 (`PORT=3000 tsx watch …`), Vite sur 5173 avec proxy.
- Tests d'auth : `env.inviteCode = null` pour tester le parrainage seul.
- **Retour arrière** : jamais `navigate('/chemin')` pour un bouton retour (ça empile une page et crée des boucles).
  Utiliser `useGoBack()` (`web/src/lib/nav.ts`) : recule si la page visée est la précédente, sinon remplace.
- **Blocage du défilement** : toujours `lockScroll()` / `useScrollLock()` (`web/src/lib/scrollLock.ts`, compté), jamais
  `body.style.overflow` à la main (deux calques fermés ensemble laissaient la page bloquée).
- **Calques** : visionneuses z-45/55, feuilles z-62, menus d'appui long z-70, confirmations z-80, messages z-85.
- **Gestes** : `web/src/lib/gestures.ts` (glisser, maintenir, double tap) et `Zoomable.tsx` (pincer pour zoomer) ;
  le zoom de la page reste bloqué. Glisser depuis le bord gauche = retour, seulement dans la PWA iOS.
- **Hooks React** : un hook après un `return` anticipé fait planter l'écran ; `npm run lint` (ESLint `rules-of-hooks`) le détecte, aussi en CI.
- **Anti-spam** : `perMinute(n)` (`server/src/lib/limits.ts`) sur les routes d'envoi, clé = compte ; désactivé en test (sauf `limits.test.ts`) et avec `SPAM_LIMITS=0`.
- **Curseurs** : comparer `(date, id)` côté PostgreSQL (microsecondes) ; une date passée par JavaScript (millisecondes) fait sauter des éléments.
- **Serveur de dev** : après une modification de `shared/`, relancer Vite si le changement n'apparaît pas (module hors de `web/`).
- **Zod 4** : `z.record(z.enum(...), …)` exige toutes les clés, utiliser `z.partialRecord` ; `errorMap` devient `error`.
- **Stories** : le visionneur fige la liste à l'ouverture ; le minuteur cumule le temps écoulé par story.
- Heure de Paris : `Intl` en `en-GB` + `formatToParts` (le format français écrit « 15 h », `Number()` donne NaN).
- Un `<span>` interrupteur dans un bouton non flex reste en ligne : `Switch` est `inline-block` ; il ne fait que 30 px de haut,
  le bouton qui le porte doit faire 44 px (`h-12` ou la ligne entière).
- **Feuilles** : les enfants directs ne rétrécissent pas (`*:shrink-0`), la feuille défile. Un bouton principal sous une longue
  liste va dans `SheetFooter` (collé en bas). Échap et Tab ne concernent que la feuille du dessus (pile `sheetStack`), jamais
  sous une confirmation (`role="alertdialog"`) ou un menu (`role="menu"`).
- **Texte blanc sur photo ou vidéo** : voile sombre (`bg-black/35`…) ou dégradé `from-black/50`, jamais `bg-white/15` seul
  (illisible sur une photo claire). Dans une bulle bleue, `bg-black/15` plutôt que `bg-white/15`.
- **Rouge** : `--color-heart` vaut `#d1373c` (texte blanc dessus et texte rouge sur blanc ≥ 4,5:1) ; en sombre, `text-heart`
  s'éclaircit (`#ff6b70`, règle dans `index.css`). Sur un fond blanc fixe en mode sombre, écrire `text-[#d1373c]`.
- **Menus « ··· »** : dans un `Portal`, en `fixed`, ouverts vers le haut quand la barre d'onglets manque de place (`PostMenu`).
- **Cache gardé sur l'appareil** : changer la forme des données d'une requête persistée (ex. `useQuery` → `useInfiniteQuery`)
  impose de changer sa clé, sinon l'ancien cache fait planter l'écran (vu pour `user-posts`).
- Écrans très étroits (< 360 px) : titres courts (`short` dans `ROUTES`), logo seul sur le fil.
- `toLite(u, withBirthday)` : ne jamais écrire `.map(toLite)` (l'index passerait pour `withBirthday`).
- **Posts anonymes** : pour savoir si un post est le sien, `post.mine` (et `comment.mine`), jamais `post.author.id === me.id`.
  Toute nouvelle route, notification ou évènement qui parle d'un post doit tester `anonymous` avant de citer son auteur.
- Deux sessions qui lancent les tests en même temps se vident la base l'une à l'autre : en lancer une sur une autre base
  (`DATABASE_URL=postgres://mandrix:mandrix@localhost:5433/mandrix_test_x npx vitest run`, créée toute seule).
- Supprimer un fichier média : passer par `mediaReferenced()` (`server/src/lib/media.ts`), la même règle que le ménage nocturne.
- Le navigateur intégré de l'app Claude n'enregistre pas de service worker sur `localhost` : à vérifier sur téléphone.
- `gh pr update-branch` n'existe pas ici : `gh api -X PUT repos/MatteoCnda1/Mandrix/pulls/<n>/update-branch`.
- **CI refusée** (« recent account payments have failed or your spending limit needs to be increased ») : tant que le
  dépôt était privé, GitHub Actions bloquait les jobs pour facturation (26/11/2026). Le dépôt public a des minutes
  gratuites. Relancer une exécution : `gh run rerun <id>` ou `gh workflow run ci.yml --ref <branche>`.

## 8. Migrations

| Fichier | Contenu |
| --- | --- |
| `0000_init` | schéma de base |
| `0001_referral` | codes de parrainage (`invite_code`, `invited_by`) |
| `0002_video_offline_moment` | statut/miniature/durée des vidéos, `client_id`/`taken_at`/`on_time` des photos, Moment Mandrix |
| `0003_group_chats` | groupes (`conversation_members`, `is_group`, `title`), rattrapage des membres existants |
| `0004_message_media` | `messages.media_id` (pièce jointe, `ON DELETE SET NULL`) |
| `0005_reactions_moderation_daily` | réactions (posts, messages), blocages, signalements, `hidden_at`, suspension, préférences de notifications, sessions (appareil, activité), sondages (fin, public), variantes de photos, mème du jour |
| `0006_mute_views_delete_edit` | sourdine, date de vue des stories, messages supprimés, légende modifiée |
| `0007_presence` | dernière activité et réglage de présence |
| `0008_pin_birthday_gallery` | épinglage, anniversaire, carrousel |
| `0009_message_client_id` | identifiant d'envoi des messages (anti-doublon) |
| `0010_share_replies_group_photo` | réponses aux commentaires (`parent_id`), photo de groupe, post épinglé du profil |
| `0012_story_music` | musique des stories (`music_media_id`, `music`) |
| `0011_guess_whois` | « Qui a pris ça ? » (`shot_guesses`, `guess_rounds`), questions de « Qui de nous… ? » (`whois_questions`) |
| `0013_can_invite` | droit de parrainer (`users.can_invite`, faux par défaut) |
| `0014_anonymous_posts` | posts anonymes (`posts.anonymous`) |

## 9. Pistes ouvertes

Les issues #1 à #18 sont traitées. Restent à faire à la main : l'audit VoiceOver / TalkBack sur téléphone (#16) et,
l'installation, facultative, du déploiement automatique (#18), qui n'a plus besoin de clé GitHub depuis que le dépôt
est public (voir SUPERVISION.md).
