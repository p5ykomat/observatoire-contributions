# Observatoire de la rétention Wikimédia

La page `/observatoire` mesure le taux de retour des nouveaux comptes. Elle compare une cohorte unique, des mois successifs ou jusqu’à 12 mois choisis. Le calcul utilise les répliques publiques en lecture seule de Toolforge et exporte des résultats agrégés.

## Déploiement recommandé sur Toolforge

1. Synchronisez la branche `main` avec le dépôt GitLab, puis connectez-vous à `login.toolforge.org` et exécutez `become wikimedia-retention`. Vérifiez que le fichier `replica.my.cnf` de l’outil est lisible avec `test -r "$HOME/replica.my.cnf" && echo OK`. Gardez ses identifiants hors du dépôt.
2. Construisez l’image depuis GitLab avec `toolforge build start URL_DU_DEPOT --ref main`. Une fois le build réussi, relevez le nom de l’image avec `toolforge jobs images`.
3. Remplacez `IMAGE` par ce nom et testez l’accès aux vues SQL avant de redémarrer le service.

```sh
toolforge jobs run observatory-check --image IMAGE --mount=all --command observatory-diagnostic --wait
```

En cas d’échec, consultez `toolforge jobs logs observatory-check`. Pour vérifier un autre wiki, utilisez `--command 'observatory-diagnostic --wiki enwiki'`.

4. Après le diagnostic, passez le service web à `mount: all`. Appliquez aussi ce réglage au `service.template` dans `$HOME` s’il existe, en conservant ses autres paramètres.

```sh
toolforge webservice stop
toolforge webservice buildservice start --mount=all
```

5. Démarrez un seul processus de calcul continu avec la même image.

```sh
toolforge jobs run observatory-worker --image IMAGE --mount=all --continuous --mem 1Gi --command observatory-worker
```

Le service web et le processus de calcul utilisent le même dossier partagé `retention-observatory/`. Il se trouve sous `TOOL_DATA_DIR`, sous `/data/project/wikimedia-retention` si ce dossier existe, ou sous `$HOME`. Les variables `OBSERVATORY_DIR` et `OBSERVATORY_REPLICA_CNF` permettent de définir les chemins explicitement.

6. Ouvrez `/observatoire`. Si le moteur est hors ligne, vérifiez le job, ses logs et le montage partagé. Une étude en cours doit être relancée si le moteur redémarre.

**Retour arrière :** arrêter le job `toolforge jobs delete observatory-worker`, revenir au build antérieur et à son template (`mount: none` si c'était la configuration précédente), puis redémarrer le webservice. Les résultats agrégés existants ne sont pas supprimés automatiquement lors du retour arrière.

## Protocole avant publication

Comparez une journée ancienne de Wikipédia en français avec le script local. Utilisez les mêmes jours civils, le même fuseau, les mêmes règles d’inscription et d’exclusion des bots. Commencez par les révisions visibles et comparez les effectifs, le taux et la durée. Vérifiez ensuite les révisions supprimées attribuables et la couverture de plusieurs projets avant d’élargir aux cohortes mensuelles.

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

Installez les dépendances avec `python -m pip install -r requirements-dev.txt`, puis lancez `python -m pytest -q`. Les tests utilisent des répliques simulées. Le diagnostic Toolforge vérifie l’accès aux vues réelles.

Références : [Wiki Replicas](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas), [vues indexées](https://wikitech.wikimedia.org/wiki/Help:Wiki_Replicas/Queries), [redaction](https://wikitech.wikimedia.org/wiki/Wiki_Replica_redaction), [Toolforge Jobs](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Running_jobs), [Build Service](https://wikitech.wikimedia.org/wiki/Help:Toolforge/Build_service).
