# TP MPI

Extension VS Code pour utiliser les TP d'informatique MPI de https://mpi-informatique.github.io/exercices.

## Fonctionnalités

- **TP commencés**, **TP du cours** et **Autres TP** : les autres TP sont filtrés par défaut sur les chapitres déjà vus dans le cours (bouton œil pour tout afficher ; `F2` rechercher, `F3` filtrer).
- **Ouverture clé en main** : télécharge le squelette, les ressources (et le `Makefile` CCINP en C si absent), ouvre le code à gauche, l'énoncé PDF à droite et un terminal dans le dossier du TP.
- **Tests automatiques** : commande **MPI : tester le TP** (ou `make test` en C) avec pourcentage de réussite et sortie détaillée côte à côte dans le terminal.
- **Corrigés** : onglet corrigé dans le lecteur PDF et commande **MPI : ouvrir le code corrigé du TP** lorsqu'ils sont publiés.

## Installation

Rechercher **TP MPI** (`qfortier.vscode-mpi-tp`) sur le [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=qfortier.vscode-mpi-tp), ou installer le VSIX de la [dernière release](https://github.com/mpi-informatique/vscode-mpi-exercices/releases/latest/download/vscode-mpi-tp.vsix).

## Prérequis

- **VS Code ≥ 1.100** et un accès Internet pour télécharger un nouveau TP (les TP déjà téléchargés restent accessibles hors connexion).
- **TP en C** : un compilateur C (`gcc` ou `cc`) et `make`.
- **TP en OCaml** : `ocaml` (et `utop` pour tester interactivement ; `ocamlfind` et la bibliothèque `mpi-informatique` pour les TP qui l'utilisent).
- Sous Windows, **WSL** est recommandé ; dans GitHub Codespaces (`tp-environnement`), tout est déjà préinstallé.

## Réglages

`mpiTp.siteUrl` (site publiant le catalogue), `mpiTp.courseMenuUrl` (menu du cours) et `mpiTp.directory` (dossier de travail, `tp` par défaut).

## Développement

Avec `../exercices` cloné à côté :

```sh
nix develop . -c sh -c 'cd tp && npm ci && npm test && npm run test:integration && npm run package'
```
