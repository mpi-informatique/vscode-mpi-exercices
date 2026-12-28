# Exercices MPI

Extension VS Code pour rechercher, composer et compiler les exercices, TD, TP et cours Typst de `mpi-informatique/exercices` et `exercices-prive`.

Le dépôt contient aussi [TP MPI](tp/README.md), extension indépendante pour les élèves (`tp/`).

## Installation

Rechercher **Exercices MPI** (`qfortier.vscode-mpi-exercices`) sur le [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=qfortier.vscode-mpi-exercices), ou installer le VSIX de la [dernière release](https://github.com/mpi-informatique/vscode-mpi-exercices/releases/latest/download/vscode-mpi-exercices.vsix) (**Extensions → … → Installer à partir d'un VSIX**), puis ouvrir `exercices`, `exercices-prive` ou `exercices-prive/exercices.code-workspace`.

Prérequis : VS Code ≥ 1.100 et Nix (ou mode `direct` avec Python ≥ 3.11 et Typst). Tinymist est recommandé pour l'aperçu en direct.

## Utilisation

- **Fichier** : plan cliquable du document ouvert, bouton **Voir le corrigé** et, pour une copie, **Afficher le scan à côté**, **Énoncé du sujet** et **Énoncé de la copie**.
- **Exercices** : banque d'exercices réutilisables avec recherche, filtres et ajout par glisser-déposer dans un document.
- **Documents** : cours, TD, TP, devoirs, concours et copies avec recherche et filtre par type.
- **Codes associés** : bouton dans la barre d'éditeur / l'aperçu et `Ctrl/Cmd+clic` sur un chemin littéral dans un `.typ`.
- **Navigation rapide** : `⌥⌘Q` (`Ctrl+Alt+Q`) pour aller directement à un numéro de question.

## Raccourcis

Dans un éditeur Typst ou le panneau (hors champ de saisie) :

| Touche | Seule | Avec Maj |
| --- | --- | --- |
| `F2` | Chercher un exercice | Chercher un document |
| `F3` | Filtrer les exercices | Filtrer les documents |
| `F4` | Ajouter un exercice | Créer un document |
| `F5` | Afficher l'énoncé | Exporter l'énoncé |
| `F6` | Afficher le corrigé | Exporter le corrigé |
| `F7` | Afficher la présentation | — |

`Échap` efface les filtres actifs. Pour un fichier `cours-et-presentation`, `F5` affiche le cours, `F6` le corrigé et `F7` la présentation.

## Snippets Typst

Saisir **`²`** dans un `.typ` ouvre le menu local des snippets : blocs numérotés (`²theoreme`, `²definition`, `²proposition`, `²lemme`, `²corollaire`, `²propriete`, `²exemple-bloc`, `²probleme`, `²algorithme`, chacun avec sa variante `-titre`), structure (`²question`, `²question-bareme`, `²partie`, `²solution`, `²colonnes-cours`) et utilitaires (`²lien`, `²telecharger`, `²sequent`, `²rappel-regles`, etc.). Liste complète dans [snippets/typst.json](snippets/typst.json).

## Réglages

| Réglage | Rôle |
| --- | --- |
| `mpiExercices.execution` | `auto` (défaut), `nix` ou `direct`. |
| `mpiExercices.bankPath` | Racine du dépôt si différente du dossier ouvert. |
| `mpiExercices.pythonPath` | Exécutable Python (`python3` par défaut). |
| `mpiExercices.nixPath` | Exécutable Nix. |
| `mpiExercices.previewTheme` | `auto`, `light` ou `dark`. |
| `mpiExercices.previewMode` | `auto`, `tinymist` ou `pdf`. |

## Développement et publication

Avec `../exercices` cloné à côté :

```sh
nix develop . -c sh -c 'npm ci && npm test && npm run test:integration && npm run package'
```

Voir aussi [scripts/README.md](scripts/README.md), [docs/publication.md](docs/publication.md) et [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Licence : MIT.
