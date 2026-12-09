# Observatoire de la rétention Wikimédia

La page `/observatoire` mesure le taux de retour des cohortes de nouveaux comptes. Elle propose une cohorte unique, des mois successifs ou jusqu’à 12 mois choisis séparément. Le service calcule et exporte des agrégats. Les connexions SQL utilisent le compte de l’outil Toolforge en lecture seule. Vérifiez la disponibilité réelle des vues et les performances sur Toolforge avant de diffuser des statistiques.

## Déploiement recommandé sur Toolforge

1. Utilisez la branche du dépôt contenant `/observatoire`. Synchronisez-la avec le dépôt GitLab utilisé par Toolforge.
2. Connectez-vous par SSH à `login.toolforge.org`, puis `become wikimedia-retention`. Vérifiez la présence de `replica.my.cnf` dans le répertoire du compte de l'outil (`test -r "$HOME/replica.my.cnf" && echo OK`). **Ne copiez jamais son contenu dans Git.**
3. Construisez votre image à partir de la branche avec la commande de build habituelle de votre outil. Par exemple, `toolforge build start URL_DU_DEPOT --ref observatoire` (vérifier le nom de l'image avec `toolforge jobs images` et la syntaxe locale avec `toolforge build start --help`). Attendez que `toolforge build list` indique le succès.
4. Testez le schéma avec un job ponctuel, sans collecter de comptes. Remplacez `IMAGE` par le nom exact obtenu avec `toolforge jobs images` (p. ex. `tool-wikimedia-retention/tool-wikimedia-retention:latest` si c'est réellement votre image) :

```sh
toolforge jobs run observatory-check --image IMAGE --mount=all --command observatory-diagnostic --wait
```

Consultez les logs si nécessaire (`toolforge jobs logs observatory-check`). Si une vue/colonne est indisponible, corrigez le moteur avant de publier ; aucune tentative d'accès à une table privée. Pour tester un autre wiki : `--command 'observatory-diagnostic --wiki enwiki'`.

5. Le webservice et le worker doivent **tous deux** monter le stockage partagé. Le `service.template` fourni passe donc de `mount: none` à `mount: all`. Si le template de votre outil est dans `$HOME`, appliquez-y également ce changement et conservez les autres réglages (image, ressources, etc.). Redémarrez votre webservice avec le nouveau build et `--mount=all` ; si vous devez arrêter l'ancien service, faites-le seulement après succès du diagnostic. Exemple pour un webservice buildservice classique :

```sh
toolforge webservice stop
toolforge webservice buildservice start --mount=all
```

6. Démarrez **un seul** worker continu, avec la même image :

```sh
toolforge jobs run observatory-worker --image IMAGE --mount=all --continuous --mem 1Gi --command observatory-worker
```

La commande `observatory-worker` est définie dans le `Procfile`, comme `observatory-diagnostic`. Le worker et le web utilisent `TOOL_DATA_DIR` (si défini), sinon `/data/project/wikimedia-retention` s'il existe, sinon `$HOME`. Ils doivent résoudre le même répertoire `retention-observatory/`. On peut forcer `OBSERVATORY_DIR` et `OBSERVATORY_REPLICA_CNF` à l'aide des variables d'environnement Toolforge, identiques dans les deux services. Le dossier est créé avec le mode 0700, les résultats avec 0600. Aucun fichier de données utilisateur n'est inclus dans l'archive. Le stockage NFS ne contient que des paramètres, états, agrégats et verrous ; aucune base SQLite concurrente sur NFS.

7. Ouvrez `/observatoire`. Si le moteur est hors ligne, vérifiez `toolforge jobs list`, les logs, le montage NFS et la cohérence des chemins. Le statut signale un worker actif, pas une garantie de disponibilité de tous les wikis. En cas de redéploiement du worker, une étude en cours sera signalée « interrompue » et devra être relancée ; le navigateur peut en revanche être fermé normalement.

**Retour arrière :** arrêter le job `toolforge jobs delete observatory-worker`, revenir au build antérieur et à son template (`mount: none` si c'était la configuration précédente), puis redémarrer le webservice. Les résultats agrégés existants ne sont pas supprimés automatiquement lors du retour arrière.

## Protocole avant publication

- Une journée ancienne de frwiki, J+30 à J+60, sans suppressions ; comparer aux résultats du script local à définition identique (dates Europe/Paris, bots, `create`, bornes UTC exactes). Comparer les effectifs et le taux, pas seulement le taux.
- Répéter avec les archives publiques. Vérifier la différence de numérateur et l'absence de doublons. Les sources live et les anciens dumps ne sont pas strictement comparables.
- Une journée sur deux projets, puis tous projets. Vérifier les rattachements, la couverture et les sources en échec.
- Ensuite seulement un mois, puis une comparaison de plusieurs mois. Contrôler les durées, les plans d'exécution et le retard des répliques ; si nécessaire réduire les lots ou le périmètre. Aucun objectif de durée n'est garanti.

## Méthodologie `sql-cohort-1.1`

- Cohorte : événements publics `newusers/create`, `create2` et `byemail` du wiki d’origine par défaut. L’option « Inclure les créations par un tiers ou par courriel » permet de limiter la cohorte à `create`. `autocreate` est exclu. Déduplication par identifiant local. L’horodatage d’inscription locale est préféré s’il concorde avec le journal à 60 secondes près. Les entrées visibles et non résolues sont indéterminées. Plusieurs entrées non résolues peuvent correspondre à un même compte.
- J+X : le Xᵉ jour civil à partir du jour de création de chaque compte, dans le fuseau choisi (Europe/Paris par défaut ou UTC). La fenêtre commence à minuit le premier jour et inclut le dernier jour en entier. Elle doit être terminée pour toute la cohorte. Une modification annulée compte si sa révision reste visible et attribuable.
- Exclusions : comptes temporaires identifiables par le nom, et sur option bots des groupes locaux d'origine et groupes globaux **actuels** (expiration prise en compte). Ni bots non déclarés, ni historique des groupes. Si le statut global ne peut pas être vérifié, l'éligibilité est indéterminée. Pas de filtrage par compteur de contributions.
- Rattachements : identifiants locaux issus des vues publiques de CentralAuth, via nom courant et ID global concordants ; en scope multiprojets, identités non rattachées ou ID absent sont indéterminés en l'absence de preuve positive. Les rattachements historiques supprimés ou non publics peuvent manquer. Le catalogue est celui des répliques publiques, distinct de la liste des sites actuellement ouverts.
- Révisions visibles : `revision_userindex`. Sur option, deuxième passe `archive_userindex` pour les comptes sans preuve visible, selon les métadonnées publiques de la réplique. Pas de contenu, pas de révision masquée par auteur ou restreinte ; aucun accès privé ou tentative de réidentification. Les révisions supprimées de manière confidentielle, et plus généralement les événements qui ne figurent pas dans les vues, sont hors couverture. Le champ `archive_only` signifie *preuve trouvée via archive en l'absence de preuve visible*, et non certitude qu'aucune révision visible n'existe si une source a échoué.
- Une preuve suffit, même si d'autres sources échouent, sous réserve d'éligibilité. Une erreur de source non compensée donne « indéterminé ». Les comptes « sans preuve » ne sont pas nécessairement des comptes n'ayant jamais contribué. Les taux sont des taux de retour dans une fenêtre, pas de l'activité continue ou une mesure causale de l'impact d'une formation.
- Taux observé = retours / comptes déterminés ; couverture = déterminés / candidats retenus ; bornes = retours / total et (retours + indéterminés) / total. Ces bornes ne constituent pas un intervalle de confiance statistique ; elles ne couvrent que les candidats détectés par les sources. `complete` indique absence d'indéterminés et d'échec détecté, et non exhaustivité des données privées ou invisibles.
- Les mois choisis séparément sont étudiés en entier. Une comparaison de mois successifs peut inclure des mois partiels aux bornes de la plage. Les répliques peuvent avoir du retard et les données évoluer. Le rapport enregistre le moment du calcul et la version de la méthode. Conservez les exports pour documenter les études.

## Protection de l'infrastructure

Une seule étude active pour l’ensemble du service et 12 nouvelles études par période de 24 h. Une étude peut couvrir 366 jours consécutifs de créations ou 12 mois choisis séparément, dans la limite de 150 000 candidats. En sélection manuelle, le périmètre est limité à 30 wikis. Les requêtes SQL regroupent jusqu’à 250 identifiants et disposent de 45 secondes par requête. Le budget de deux heures est contrôlé aux points de progression. Le cache dure 24 h pour les études complètes. Les résultats agrégés sont conservés 30 jours, puis purgés lors d’une soumission ou d’un redémarrage. Le lien d’une étude donne accès à ses résultats agrégés à toute personne qui le détient.

## Validation locale

`python -m pip install -r requirements-dev.txt`, puis `python -m pytest -q`. Les tests SQL sont simulés ; le diagnostic sur le vrai Toolforge est indispensable. Le navigateur peut être testé localement avec `uvicorn backend.main:app` et le Vite proxy existant. L'observatoire reste hors ligne en l'absence de worker ; aucune donnée fictive n'est affichée par défaut. L'ancien parcours React est inchangé sauf le lien de navigation. La nouvelle page est actuellement en français ; l'ancien parcours conserve sa traduction.

Références : [Wiki Replicas](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas), [vues indexées](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas/Queries), [redaction](https://wikitech.wikimedia.org/wiki/Wiki_Replica_redaction), [Toolforge Jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs), [Build Service](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Build_service).
