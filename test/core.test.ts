import { test } from 'node:test';
import { searchPriority } from '../src/search-order';
import assert from 'node:assert/strict';
import { identify, typeLabel } from '../src/documents';
import { Exercise, availableVariants, executionCommand, matches, parseCatalogue, parseDiagnostics, pdfTarget, pdfFilename, previewArguments, shortenTitle, variantLabels } from '../src/core';
import { copyQuestions, exerciseFromTemplate, sheetFromTemplate, outline, vocabulary, mask } from '../src/typst';
import { hierarchy, isFolder } from '../src/tree';
import { sheetList, editSheet, sourceMetadata } from '../src/sheet-model';
import { bridgeHtml } from '../src/preview-bridge';
import { creationPath, contestFromTemplate } from '../src/typst';
import { Refresh, isLibrarySource } from '../src/refresh';
import { SourceChanges, watchedSource } from '../src/source-changes';
import { EnvironmentCache } from '../src/environment-cache';
import { Preparation } from '../src/preparation';
import { bankCandidates } from '../src/discovery';
import { copyDirectory, copyInputs } from '../src/copy-inputs';
import { bilanInputs, bilanRevision, bilanYearDir, disposeBilanInputs } from '../src/bilan-inputs';
import { copyScans } from '../src/copy-scans';
import { copySubject } from '../src/copy-subject';
import { isCodeExtractFile, matchCodeLocation, resolveJumpTarget } from '../src/code-jump';
import { mkdtemp, mkdir, rm, writeFile, readFile, stat, utimes, symlink, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';

test('abréger les titres trop longs proprement sur une frontière de mot', () => {
  assert.equal(shortenTitle('Équivalence des automates'), 'Équivalence des automates');
  assert.equal(shortenTitle('Degré maximum accessible dans un graphe orienté'), 'Degré maximum accessible…');
  assert.equal(shortenTitle('Nombre minimal d\'arcs à ajouter pour rendre un graphe fortement connexe'), 'Nombre minimal d\'arcs à ajouter…');
});

test('bibliothèque : réserver le redémarrage Tinymist aux sources du package partagé', () => {
  for (const source of ['load.typ', 'lib/meta.typ', 'lib/themes/madrid.typ']) assert.equal(isLibrarySource(source.split('/')), true, source);
  for (const source of ['chapitres/graphes/cours.typ', 'chapitres/graphes/exercices/parcours.typ', 'devoirs/ds1.typ', 'templates/cours.typ', 'lib/tests/blocs.typ', 'chapitres/lib/exercice.typ']) assert.equal(isLibrarySource(source.split('/')), false, source);
});

test('sources : ignorer les notifications sans changement et conserver créations, modifications et suppressions', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mpi-source-changes-'));
  const file = path.join(directory, 'blocs.typ');
  const added = path.join(directory, 'nouveau.typ');
  const changes = new SourceChanges();
  try {
    await writeFile(file, 'avant');
    await changes.prime([file]);
    assert.equal(await changes.changed(file), false, 'La première notification sans changement est ignorée');
    await writeFile(file, 'avant');
    assert.equal(await changes.changed(file), false, 'Une réécriture identique ne déclenche rien');
    const dates = await stat(file);
    await writeFile(file, 'apres');
    await utimes(file, dates.atime, dates.mtime);
    const results = await Promise.all(Array.from({ length: 12 }, () => changes.changed(file)));
    assert.equal(results.filter(Boolean).length, 1, 'Une seule réaction au changement, même avec des notifications concurrentes et les mêmes taille/date');
    await writeFile(added, 'nouveau');
    assert.equal(await changes.changed(added), true, 'Création après la photographie initiale');
    assert.equal(await changes.changed(added), false);
    await rm(file);
    assert.equal(await changes.changed(file), true, 'Suppression');
    assert.equal(await changes.changed(file), false, 'Suppression notifiée plusieurs fois');
    await writeFile(file, 'apres');
    assert.equal(await changes.changed(file), true, 'Recréation avec le même contenu que le fichier supprimé');
    await rm(file);
    await mkdir(file);
    await assert.rejects(changes.changed(file), 'Une erreur de lecture ne doit pas être assimilée à une suppression');
    await rm(file, { recursive: true });
    await writeFile(file, 'apres');
    assert.equal(await changes.changed(file), false, 'Une erreur de lecture conserve la dernière empreinte valide');
    assert.equal(await changes.changed(path.join(directory, 'absent.typ')), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
  for (const source of ['build/document.typ', '.git/test.typ', 'lib/node_modules/exemple.typ']) assert.equal(watchedSource(source.split('/')), false);
  for (const source of ['lib/blocs.typ', 'load.typ', 'lib/tests/test.typ']) assert.equal(watchedSource(source.split('/')), true);
});

test('environnement : réutiliser Nix, invalider les sources et réglages, réessayer après une erreur', async () => {
  const cache = new EnvironmentCache<object>();
  let calls = 0;
  const load = async () => ({ version: ++calls });
  const first = cache.get('public', 'nix', load);
  assert.equal(cache.get('public', 'nix', load), first, 'Les demandes simultanées partagent le même chargement');
  const value = await first;
  assert.equal(await cache.get('public', 'nix', load), value, 'Le résultat reste disponible après le chargement');
  assert.equal(calls, 1);
  cache.invalidate('public');
  assert.notEqual(await cache.get('public', 'nix', load), value);
  assert.equal(calls, 2);
  await cache.get('public', 'nouveaux réglages', load);
  assert.equal(calls, 3);
  const privateValue = await cache.get('private', 'nix', load);
  cache.invalidate('public');
  assert.equal(await cache.get('private', 'nix', load), privateValue, 'Les banques ont des caches distincts');
  const failed = cache.get('public', 'nix', async () => { throw new Error('Nix indisponible'); });
  await assert.rejects(failed, /Nix indisponible/);
  assert.ok(await cache.get('public', 'nix', load));
  let finish!: (value: object) => void;
  const old = cache.get('public', 'ancienne configuration', () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  cache.invalidate('public');
  const fresh = await cache.get('public', 'nix', load);
  finish({});
  await old;
  assert.equal(await cache.get('public', 'nix', load), fresh, 'Un ancien chargement ne restaure pas une entrée invalidée');
  cache.clear();
  assert.notEqual(await cache.get('private', 'nix', load), privateValue);
});
test('préparation : deux variantes partagées, transfert de propriété et nettoyage des réserves', async () => {
  const preparation = new Preparation<{ dispose(): void }>();
  const stopped: string[] = [];
  let starts = 0;
  const load = async (variant: string) => { starts++; return { dispose: () => { stopped.push(variant); } }; };
  await Promise.all([
    preparation.warm('cours', ['enonce', 'corrige'], load, error => { throw error; }),
    preparation.warm('cours', ['enonce', 'corrige'], load, error => { throw error; })
  ]);
  assert.equal(starts, 2);
  const course = await preparation.take('cours', 'enonce');
  assert.ok(course);
  assert.equal(await preparation.take('autre', 'corrige'), undefined);
  preparation.clear();
  await Promise.resolve();
  assert.deepEqual(stopped, ['corrige'], 'Seule la variante encore en réserve est arrêtée');
  course.dispose();
  assert.deepEqual(stopped, ['corrige', 'enonce']);
  preparation.dispose();
  await preparation.warm('autre', ['enonce'], load, error => { throw error; });
  assert.equal(starts, 2, 'Une préparation détruite ne redémarre aucun moteur');
});
test('préparation : abandon et récupération pendant le démarrage, puis reprise après erreur', async () => {
  const preparation = new Preparation<{ dispose(): void }>();
  let finish!: (value: { dispose(): void }) => void;
  let stopped = 0;
  let signal!: AbortSignal;
  const pending = (_variant: string, nextSignal: AbortSignal) => new Promise<{ dispose(): void }>(resolve => { finish = resolve; signal = nextSignal; });
  const resource = () => ({ dispose: () => { stopped++; } });
  const abandoned = preparation.warm('ancien', ['enonce'], pending, error => { throw error; });
  await Promise.resolve();
  preparation.clear();
  assert.equal(signal.aborted, true, 'Le chargement abandonné reçoit aussi un signal d’annulation');
  finish(resource());
  await abandoned;
  assert.equal(stopped, 1, 'Un moteur abandonné est arrêté dès la fin de son démarrage');
  const warming = preparation.warm('cours', ['enonce'], pending, error => { throw error; });
  await Promise.resolve();
  const taken = preparation.take('cours', 'enonce');
  preparation.clear();
  assert.equal(signal.aborted, false, 'La récupération transfère aussi la responsabilité de l’annulation');
  finish(resource());
  await warming;
  const owned = await taken;
  assert.ok(owned);
  assert.equal(stopped, 1, 'Une demande F5 conserve le moteur même si le fichier actif change entre-temps');
  owned.dispose();
  const failures: unknown[] = [];
  await preparation.warm('cours', ['enonce'], async () => { throw new Error('échec provisoire'); }, error => failures.push(error));
  assert.equal(failures.length, 1);
  await preparation.warm('cours', ['enonce'], async () => resource(), error => { throw error; });
  const retried = await preparation.take('cours', 'enonce');
  assert.ok(retried, 'Une préparation échouée peut être relancée');
  retried.dispose();
  preparation.dispose();
});
test('documents : polys et présentations avec leur propre fonction de mise en page', () => {
  const poly = '#show: cours.with(type: "poly", titre: "Automates",)';
  const slides = '#show: diapositives.with(type: "presentation", titre: "Résumé",)';
  assert.deepEqual(identify(poly), { kind: 'document', type: 'poly', direct: true });
  assert.deepEqual(identify(slides), { kind: 'document', type: 'presentation', direct: true });
  assert.deepEqual(identify('#show: presentation.with(titre: "Diapos")'), { kind: 'document', type: 'presentation', direct: true });
  assert.equal(sourceMetadata(poly, 'chapitres/automates/poly.typ').titre, 'Automates');
  assert.equal(identify('#show: text.with(font: "Arial")'), undefined);
  assert.equal(identify('// #show: cours.with(type: "poly")'), undefined);
  assert.throws(() => sheetList(poly, 'poly.typ'));
});

test('cours A4 : le type implicite permet la compilation et les variantes', () => {
  const text = '#show: cours.with(titre: "Déduction naturelle", niveau: "MPI")';
  const kind = identify(text, 'todo/cours-deduction-naturelle/cours-deduction-naturelle.typ');
  assert.deepEqual(kind, { kind: 'document', type: 'cours', direct: true });
  assert.deepEqual(identify('#show: cours.with(titre: "Déduction naturelle", competences: comp)'), { kind: 'document', type: 'cours', direct: true, competences: true });
  assert.deepEqual(identify('#show: cours.with(titre: "Déduction naturelle", competences: none)'), { kind: 'document', type: 'cours', direct: true });
  assert.deepEqual(identify('#show: feuille-competences.with(titre: "Compétences")'), { kind: 'document', type: 'competences', direct: true });
  assert.equal(sourceMetadata(text, 'cours-deduction-naturelle.typ').titre, 'Déduction naturelle');
  assert.deepEqual(variantLabels(kind?.type), { enonce: 'Cours', corrige: 'Cours corrigé', presentation: '', competences: 'Compétences' });
  assert.deepEqual(availableVariants('cours'), ['enonce', 'corrige']);
  assert.deepEqual(availableVariants('cours', true), ['enonce', 'corrige', 'competences']);
  assert.deepEqual(availableVariants('competences'), ['enonce']);
  for (const masked of ['// ' + text, '/* ' + text + ' */', '`' + text + '`', '#let texte = "#show: cours.with()"']) assert.equal(identify(masked), undefined);
});

test('cours et présentation : reconnaissance, paramètres et sorties distinctes', () => {
  const source = 'chapitres/automates/support.typ';
  const text = '#show: cours-et-presentation.with(titre: "Automates")';
  assert.deepEqual(identify(text), { kind: 'document', type: 'cours-presentation', direct: true });
  assert.deepEqual(identify('#show: cours-et-presentation.with(titre: "Automates", competences: comp)'), { kind: 'document', type: 'cours-presentation', direct: true, competences: true });
  assert.deepEqual(identify('#show: cours-et-presentation.with(titre: "Automates", competences: none)'), { kind: 'document', type: 'cours-presentation', direct: true });
  assert.equal(identify('// ' + text), undefined);
  assert.equal(identify('`' + text + '`'), undefined);
  assert.equal(identify('/* ' + text + ' */'), undefined);
  const type = identify(text)!.type;
  assert.deepEqual(availableVariants(type), ['enonce', 'corrige', 'presentation']);
  assert.deepEqual(availableVariants(type, true), ['enonce', 'corrige', 'presentation', 'competences']);
  assert.deepEqual(variantLabels(type), { enonce: 'Cours', corrige: 'Cours corrigé', presentation: 'Présentation', competences: 'Compétences' });
  assert.deepEqual(variantLabels('td'), { enonce: 'Énoncé', corrige: 'Corrigé', presentation: '', competences: '' });
  for (const [variant, format] of [['enonce', 'cours'], ['corrige', 'cours'], ['presentation', 'presentation'], ['competences', 'competences']] as const) {
    assert.deepEqual(previewArguments('/bank', source, variant, true, type), ['--root', '/bank', '--ignore-system-fonts', '--input', `format=${format}`, '--input', `corrige=${variant === 'corrige'}`, `/bank/${source}`]);
    assert.equal(pdfTarget(source, variant, false, type), `build/chapitres/automates/support/${format}-support${variant === 'corrige' ? '-cor' : ''}.pdf`);
    assert.equal(pdfFilename(source, variant, type), `${format}-support${variant === 'corrige' ? '-cor' : ''}.pdf`);
    assert.equal(pdfFilename('chapitres/langages/cours-kleene.typ', variant, type), `${format}-kleene${variant === 'corrige' ? '-cor' : ''}.pdf`);
  }
});

test('copies : lire le chemin du sujet sans confondre commentaires et chaînes', () => {
  assert.equal(copySubject('// feuille: "faux.typ"\n#let donnees = (feuille: "devoirs/sujet.typ",)'), 'devoirs/sujet.typ');
  assert.equal(copySubject('#let texte = "feuille: faux.typ"'), undefined);
  for (const source of ['../secret.typ', '/secret.typ', 'https://exemple.fr/sujet.typ', 'scan.pdf']) assert.equal(copySubject(`feuille: ${JSON.stringify(source)}`), undefined);
});

test('copies : repérer les clés des questions au premier niveau des évaluations', () => {
  const text = `// evaluations: ("1.8": ())
#let donnees = (evaluations : (
  "1.2": (reponse: "Fausse clé \\"1.9\\": (", nested: ("1.7": ())),
  // "1.3": (reponse: "Non saisie"),
  "2.2": (reponse: "Une autre réponse"), "2.15": (reponse: "La dernière"),
))
#let autres = ("3.1": ())`;
  assert.deepEqual(copyQuestions(text).map(question => question.number), ['1.2', '2.2', '2.15']);
  assert.equal(copyQuestions(text).at(-1)?.offset, text.indexOf('"2.15"'));
});

test('copies : lire les CSV du DS, gérer le BOM et les fichiers absents', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'mpi-copy-inputs-'));
  try {
    const copies = path.join(temporary, 'copies');
    await mkdir(copies);
    const source = path.join(copies, 'exemple.typ');
    assert.equal(copyDirectory(source), temporary);
    assert.equal(copyDirectory(path.join(temporary, 'exemple.typ')), temporary);
    assert.deepEqual(await copyInputs(source), ['--input', 'notes=', '--input', 'recap=']);
    await writeFile(path.join(temporary, 'notes.csv'), '\uFEFFclasse;nom;prenom\nMPI;Nom;Prénom\n');
    await writeFile(path.join(temporary, 'recapitulatif.csv'), 'classe;note\nMPI;12,5\n');
    assert.deepEqual(await copyInputs(source), ['--input', 'notes=classe;nom;prenom\nMPI;Nom;Prénom\n', '--input', 'recap=classe;note\nMPI;12,5\n']);
    await rm(path.join(temporary, 'notes.csv'));
    await mkdir(path.join(temporary, 'notes.csv'));
    await assert.rejects(copyInputs(source), /EISDIR/);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('bilans : identification, variantes, cible PDF et entrées mises en cache', async () => {
  const rev = '7b7f44ca462ab6e82fe168b05ac9cba48a1ef749';
  const text = `#import "/lib/bilan.typ": bilan\n#let devoir = (revision-notes: "${rev}")\n#if sys.inputs.at("configuration", default: "false") != "true" [\n  #bilan((c1,), devoir: devoir)\n]`;
  assert.deepEqual(identify(text, 'corrections/2026/ds/ds2/bilan.typ'), { kind: 'document', type: 'bilan', direct: true });
  for (const masked of ['// #bilan(())', '/* #bilan(()) */', '`#bilan(())`', '#let s = "#bilan(())"']) assert.equal(identify(masked), undefined);
  assert.equal(typeLabel('bilan'), 'Bilan');
  assert.deepEqual(availableVariants('bilan'), ['enonce']);
  assert.deepEqual(variantLabels('bilan'), { enonce: 'Bilan', corrige: '', presentation: '', competences: '' });
  assert.equal(pdfTarget('corrections/2026/ds/ds2/bilan.typ', 'enonce', false, 'bilan'), 'build/corrections/2026/ds/ds2/bilan.pdf');
  assert.equal(bilanRevision(text), rev);
  assert.equal(bilanRevision(`// revision-notes: "${rev}"\n#let devoir = (revision-notes: none)`), undefined);
  const root = await mkdtemp(path.join(tmpdir(), 'mpi-bilan-inputs-'));
  try {
    const source = 'corrections/2026/ds/ds2/bilan.typ';
    assert.equal(bilanYearDir(root, source), path.join(root, 'corrections/2026'));
    assert.equal(bilanYearDir(root, 'templates/bilan.typ'), undefined);
    let calls = 0;
    const run = async () => { calls++; return JSON.stringify({ 'notes-reference': '{"copies":[]}', mp2i: '[{"moyenne":12}]' }); };
    assert.deepEqual(await bilanInputs(root, source, '#bilan(())', run), []);
    assert.equal(calls, 0);
    await mkdir(path.join(root, 'scripts'), { recursive: true });
    await mkdir(path.join(root, 'corrections/2026'), { recursive: true });
    await writeFile(path.join(root, 'scripts/reference.py'), '');
    await writeFile(path.join(root, 'scripts/mp2i.py'), '');
    await writeFile(path.join(root, 'corrections/2026/notes-mp2i.ods'), 'ods');
    await writeFile(path.join(root, 'corrections/2026/liste-classe.csv'), 'MPI;Nom;Prenom\n');
    const first = await bilanInputs(root, source, text, run);
    assert.deepEqual(first, ['--input', 'notes-reference={"copies":[]}', '--input', 'mp2i=[{"moyenne":12}]']);
    assert.equal(calls, 1);
    const second = await bilanInputs(root, source, text, run);
    assert.deepEqual(second, first);
    assert.equal(calls, 1);
    disposeBilanInputs();
    await bilanInputs(root, source, text, run);
    assert.equal(calls, 2);
  } finally {
    disposeBilanInputs();
    await rm(root, { recursive: true, force: true });
  }
});

test('copies : retrouver le scan préparé, y compris issu des TIFF, et respecter une source PDF explicite', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mpi-copy-scans-'));
  const source = 'ds2/copies/nom-prenom.typ';
  const scan = path.join(root, 'ds2/tmp/usb-images/Nom_Prénom.PDF');
  try {
    for (const folder of ['ds2/copies', 'ds2/tmp/usb-images', 'ds1/tmp', 'ds2/tmp/originaux']) await mkdir(path.join(root, folder), { recursive: true });
    for (const file of [scan, path.join(root, 'ds1/tmp/nom-prenom.pdf'), path.join(root, 'ds2/tmp/nom-autre.pdf'), path.join(root, 'ds2/tmp/originaux/nom-prenom.pdf')]) await writeFile(file, 'PDF fictif');
    assert.deepEqual(await copyScans(root, source, 'source: "https://drive.google.com/file/d/fictif/view"'), [scan]);
    assert.deepEqual(await copyScans(root, 'ds2/copies/inconnu.typ', ''), []);
    const explicit = path.join(root, 'ds2/tmp/pages.pdf');
    await writeFile(explicit, 'PDF fictif');
    assert.deepEqual(await copyScans(root, source, '// source: "faux.pdf"\n#let texte = "source: faux.pdf"\n#let donnees = (source: "../tmp/pages.pdf",)'), [explicit]);
    assert.deepEqual(await copyScans(root, source, 'source: "/ds2/tmp/pages.pdf"'), [explicit]);
    const duplicate = path.join(root, 'ds2/tmp/nom-prenom.pdf');
    await writeFile(duplicate, 'Autre PDF fictif');
    assert.deepEqual(new Set(await copyScans(root, source, '')), new Set([scan, duplicate]), 'Les homonymes restent à départager, sans ouvrir arbitrairement un PDF');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('catalogue automatique : inactif sans changements, regroupement, relance et erreurs', async () => {
  let calls = 0; let release!: () => void;
  const errors: unknown[] = [];
  const refresh = new Refresh(async () => { calls++; await new Promise<void>(resolve => { release = resolve; }); }, error => errors.push(error), 60000);
  try {
    await refresh.flush(); assert.equal(calls, 0);
    refresh.mark(); refresh.mark(); const first = refresh.flush(); assert.equal(calls, 1);
    refresh.mark(); await refresh.flush(); assert.equal(calls, 1);
    release(); await first;
    const second = refresh.flush(); assert.equal(calls, 2); release(); await second;
    await refresh.flush(); assert.equal(calls, 2);
  } finally { refresh.dispose(); }
  const failure = new Refresh(async () => { throw new Error('Typst invalide'); }, error => errors.push(error), 60000);
  try {
    failure.mark(); await failure.flush(); await failure.flush(); assert.equal(errors.length, 1);
    failure.mark(); await failure.flush(); assert.equal(errors.length, 2);
    failure.dispose(); failure.mark(); await failure.flush(); assert.equal(errors.length, 2);
  } finally { failure.dispose(); }
});

test('création dans un dossier libre ou à la racine, sans traversée', () => {
  assert.equal(creationPath('exercices/devoirs/2026-2027', 'ds-1'), 'exercices/devoirs/2026-2027/ds-1.typ');
  assert.equal(creationPath('classe/chapitre', 'td-test'), 'classe/chapitre/td-test.typ');
  assert.equal(creationPath('', 'sujet'), 'sujet.typ');
  assert.equal(creationPath('corrections/2026/ds/ds1/copies', 'nom-prenom'), 'corrections/2026/ds/ds1/copies/nom-prenom.typ');
  for (const folder of ['..', 'exercices/feuilles/../concours', '/feuilles']) assert.throws(() => creationPath(folder, 'test'));
  assert.throws(() => creationPath('feuilles', '../test'));
  const template = 'titre: "Modèle",\nconcours: none,\ncontenu: (question([Question]),)';
  assert.equal(contestFromTemplate(template, 'Titre "cité"'), 'titre: "Titre \\"cité\\"",\nconcours: none,\ncontenu: (question([Question]),)'.replaceAll('\\\\', '\\'));
  assert.throws(() => contestFromTemplate('modèle incompatible', 'Titre'));
});

const exercise: Exercise = {
  titre: 'Automates et monoïdes', fichier: 'exercices/banque/langages/automates-monoides.typ',
  chapitres: ['automates-finis'], competences: [], algorithmes: [], structures: [], langages: ['OCaml'],
  niveaux: ['MPI'], difficulte: 4, duree: [1, 30], concours: { nom: 'ENS', annee: 2022, filiere: 'MP' }
};
const editableSheet = '#import "/exercices/a.typ": ex as a\n#import "../../exercices/b.typ": ex as b\n#import "/exercices/unused.typ": ex as unused\n#show: feuille.with(titre: "TD", exercices: (a, /* second */ b,),)\nTexte personnalisé.';
test('composition : ordre réel, imports inutilisés ignorés, références relatives', () => {
  const list = sheetList(editableSheet, 'exercices/feuilles/test.typ');
  assert.deepEqual(list.entries.map(entry => entry.source), ['exercices/a.typ', 'exercices/b.typ']);
  const moved = editSheet(editableSheet, 'exercices/feuilles/test.typ', { index: 1, direction: -1 });
  assert.deepEqual(sheetList(moved, 'exercices/feuilles/test.typ').entries.map(entry => entry.alias), ['b', 'a']);
  assert.ok(moved.includes('/* second */'));
  assert.ok(moved.endsWith('Texte personnalisé.'));
  const removed = editSheet(moved, 'exercices/feuilles/test.typ', { index: 0 });
  assert.equal(sheetList(removed, 'exercices/feuilles/test.typ').entries.length, 1);
  assert.ok(!removed.includes('ex as b'), 'Import retiré avec l’exercice');
  const added = editSheet(removed, 'exercices/feuilles/test.typ', { add: 'exercices/c.typ' });
  assert.deepEqual(sheetList(added, 'exercices/feuilles/test.typ').entries.map(entry => entry.source), ['exercices/a.typ', 'exercices/c.typ']);
  assert.throws(() => editSheet(added, 'exercices/feuilles/test.typ', { add: 'exercices/a.typ' }));
});
test('compositions calculées, ambiguës ou alias redéfinis : aucune réécriture', () => {
  for (const list of ['(..autres,)', '(a,)+autres', '(a.with(meta: (:)),)', '(inconnu,)', '(a)']) {
    assert.throws(() => sheetList(editableSheet.replace('(a, /* second */ b,)', list), 'exercices/feuilles/test.typ'));
  }
  assert.throws(() => sheetList(editableSheet + '\n#let a = autre', 'exercices/feuilles/test.typ'));
});
test('anciennes feuilles sans virgule finale et nouvelle feuille vide', () => {
  const old = editableSheet.replace('(a, /* second */ b,)', '(a, b)');
  assert.deepEqual(sheetList(old, 'exercices/feuilles/test.typ').entries.map(entry => entry.alias), ['a', 'b']);
  const removed = editSheet(old, 'exercices/feuilles/test.typ', { index: 1 });
  assert.ok(!removed.includes('ex as b'));
  assert.equal(sheetList(removed, 'exercices/feuilles/test.typ').entries.length, 1);
  assert.throws(() => editSheet(old + '\n#b.meta.titre', 'exercices/feuilles/test.typ', { index: 1 }));
  const empty = sheetFromTemplate('#import "/templates/exercice.typ": ex\n#show: feuille.with(\n titre: "TD",\n exercices: (ex,),\n)', 'Vide', []);
  assert.equal(sheetList(empty, 'exercices/feuilles/test.typ').entries.length, 0);
  assert.ok(!empty.includes('/templates/exercice.typ'));
});
test('pont Tinymist : messages du parent, largeur complète par page et URL de l’aperçu', () => {
  const upstream = `<head><style>.hover .typst-text {x:y}.typst-text:hover {x:y}</style></head>new URL("/", window.location.href)
        const calculatedPaddedX = (newWidth - pageWidth) / 2;
        const calculatedPaddedY = accumulatedHeight + (i == 0 ? 0 : heightMargin);
        const translateAttr = \`translate(\${calculatedPaddedX}, \${calculatedPaddedY})\`;
        pageElem.setAttribute("data-y", \`\${calculatedPaddedY}\`);
        let pageHeightEnd = pageHeight + (i + 1 === nextPages.length ? 0 : heightMargin);
      const left = svgRect.left + x / dataWidth * svgRect.width;
      const top = svgRect.top + y / dataHeight * svgRect.height;`;
  const html = bridgeHtml(upstream, 'http://127.0.0.1:123', 'secret');
  assert.ok(html.includes('event.source !== parent'));
  assert.ok(!html.includes('new URL("/", window.location.href)'));
  assert.ok(html.includes('const pageScale = pageWidth > 0 ? newWidth / pageWidth : 1;'));
  assert.ok(html.includes('pageHeight * pageScale'));
  assert.ok(html.includes('transform ? transform.a : 1'));
});
test('navigation Tinymist : choisir une page, ignorer les messages étrangers et respecter les champs de saisie', () => {
  const html = bridgeHtml('<head></head>', 'http://127.0.0.1:123', 'secret');
  const listeners = new Map<string, (event?: any) => void>();
  const messages: any[] = [];
  const queued: (() => void)[] = [];
  let scrollTop = 0, pageHeight = 100, viewportHeight = 100, roundScroll = false, maxScrollTop = Infinity;
  const viewport = { get scrollTop() { return scrollTop; }, scrollTo: ({ top }: { top: number }) => { scrollTop = Math.min(maxScrollTop, roundScroll ? Math.ceil(top) : top); }, getBoundingClientRect: () => ({ top: 0, bottom: viewportHeight, height: viewportHeight }) };
  const pages = [0, 1, 2].map(index => ({ getAttribute: () => String(index), getBoundingClientRect: () => ({ top: index * pageHeight - scrollTop, bottom: (index + 1) * pageHeight - scrollTop }) }));
  const parent = { postMessage: (message: unknown) => messages.push(message) };
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)![1], {
    parent,
    document: { getElementById: (id: string) => id === 'typst-container-main' ? viewport : {}, querySelectorAll: () => pages },
    addEventListener: (type: string, listener: (event?: any) => void) => listeners.set(type, listener),
    requestAnimationFrame: (callback: () => void) => queued.push(callback), cancelAnimationFrame: () => undefined,
    MutationObserver: class { observe() {} }
  });
  const flush = () => { while (queued.length) queued.shift()!(); };
  listeners.get('DOMContentLoaded')!(); flush();
  assert.equal(messages.at(-1).current, 1);
  assert.equal(messages.at(-1).total, 3);
  const jump = (page: number, token = 'secret', source = parent) => { listeners.get('message')!({ source, data: { type: 'goToPage', token, page } }); flush(); };
  jump(2, 'incorrect'); assert.equal(scrollTop, 0);
  jump(2, 'secret', {} as typeof parent); assert.equal(scrollTop, 0);
  jump(2); assert.equal(scrollTop, 100); assert.equal(messages.at(-1).current, 2);
  jump(3); assert.equal(messages.at(-1).current, 3);
  for (const page of [0, -1, 4, 1.5, NaN]) jump(page);
  assert.equal(scrollTop, 200, 'Une page absente ou invalide ne déplace pas le lecteur');
  let prevented = false;
  const key = { key: 'ArrowLeft', target: { closest: () => null }, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => undefined };
  listeners.get('keydown')!(key);
  assert.equal(prevented, true);
  assert.equal(messages.at(-1).type, 'pageStep');
  assert.equal(messages.at(-1).delta, -1);
  for (const [keyName, boundary] of [['Home', 'start'], ['End', 'end']]) {
    prevented = false;
    listeners.get('keydown')!({ ...key, key: keyName });
    assert.equal(prevented, true);
    assert.equal(messages.at(-1).type, 'pageBoundary');
    assert.equal(messages.at(-1).boundary, boundary);
    assert.equal(messages.at(-1).token, 'secret');
  }
  for (const keyName of ['ArrowLeft', 'Home', 'End']) {
    const count = messages.length;
    listeners.get('keydown')!({ ...key, key: keyName, target: { closest: () => ({}) } });
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'defaultPrevented']) listeners.get('keydown')!({ ...key, key: keyName, [modifier]: true });
    assert.equal(messages.length, count, 'Les champs de saisie et les raccourcis modifiés restent utilisables');
  }
  for (const [keyName, variant] of [['F5', 'enonce'], ['F6', 'corrige'], ['F7', 'presentation']]) {
    prevented = false;
    listeners.get('keydown')!({ ...key, key: keyName, target: { closest: () => ({}) } });
    assert.equal(prevented, true);
    assert.equal(messages.at(-1).type, 'selectVariant');
    assert.equal(messages.at(-1).variant, variant);
    assert.equal(messages.at(-1).token, 'secret');
    const count = messages.length;
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'defaultPrevented']) listeners.get('keydown')!({ ...key, key: keyName, [modifier]: true });
    assert.equal(messages.length, count);
  }
  pageHeight = 100.25; viewportHeight = 240; roundScroll = true;
  jump(3);
  jump(2);
  assert.equal(messages.at(-1).current, 2, 'Un arrondi de défilement ne doit pas resélectionner la slide suivante, même si elle est un peu plus visible');
  scrollTop = 200.5;
  listeners.get('scroll')!(); flush();
  assert.equal(messages.at(-1).current, 3, 'Le défilement manuel reprend le suivi de la page visible');
  viewportHeight = 500; maxScrollTop = 0;
  jump(3);
  assert.equal(messages.at(-1).current, 3, 'Fin sélectionne la dernière slide même lorsque plusieurs pages tiennent dans le lecteur');
  jump(2);
  assert.equal(messages.at(-1).current, 2);
  listeners.get('message')!({ source: parent, data: { type: 'goToPage', token: 'secret', page: 2, navigation: 8 } }); flush();
  assert.equal(messages.at(-1).navigation, 8, 'Une navigation est acquittée même si la page et le défilement restent identiques');
});
test('lecteur : raccourcis de variantes et début/fin depuis le PDF, la barre et l’iframe active', async () => {
  const listeners = new Map<string, ((event: any) => void)[]>();
  const messages: any[] = [];
  const queued: (() => void)[] = [];
  const elements = new Map<string, any>();
  const element = () => ({ dataset: {}, classList: { toggle() {} }, setAttribute() {}, addEventListener() {}, append() {}, remove() {}, contentWindow: { postMessage() {} } });
  const document = {
    body: {
      dataset: { channel: 'test' },
      classList: { toggle() {} },
      querySelectorAll: () => ['enonce', 'corrige', 'presentation', 'competences'].map(id => ({ id }))
    },
    getElementById: (id: string) => { if (id === 'scan-pane') return null; if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    createElement: element
  };
  const window = { addEventListener: (type: string, listener: (event: any) => void) => listeners.set(type, [...listeners.get(type) ?? [], listener]) };
  const context = {
    document, window, URL,
    requestAnimationFrame: (callback: () => void) => queued.push(callback), cancelAnimationFrame: () => undefined,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    acquireVsCodeApi: () => ({ postMessage: (message: unknown) => messages.push(message) }),
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() {} }
  };
  const viewerScript = await readFile(path.join(process.cwd(), 'dist/viewer/viewer.mjs'), 'utf8');
  runInNewContext(viewerScript.replace('let pdfPages = 0;', `let pdfPages = 0;
    globalThis.setPdfPages = pages => { pdfPages = pages; };
    globalThis.refreshPdfProgress = updatePdfProgress;`), context);
  const flush = () => { while (queued.length) queued.shift()!(); };
  elements.get('presentation').onclick();
  assert.equal(messages.at(-1).type, 'presentation', 'La troisième variante est sélectionnable');
  elements.get('competences').onclick();
  assert.equal(messages.at(-1).type, 'competences', 'La variante compétences est sélectionnable');
  elements.get('save').onclick();
  assert.equal(messages.at(-1).type, 'save', 'Le bouton d’export transmet la demande à l’extension');
  const dispatch = (type: string, event: any) => listeners.get(type)?.forEach(listener => listener(event));
  for (const [key, variant] of [['F5', 'enonce'], ['F6', 'corrige'], ['F7', 'presentation']]) {
    for (const input of [false, true]) {
      let prevented = false, stopped = false;
      const event = { key, target: { closest: () => input ? {} : null }, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => { stopped = true; } };
      dispatch('keydown', event);
      assert.equal(messages.at(-1).type, variant);
      assert.equal(prevented && stopped, true);
      const count = messages.length;
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'defaultPrevented']) dispatch('keydown', { ...event, [modifier]: true });
      assert.equal(messages.length, count);
    }
  }
  dispatch('message', { data: { channel: 'test', type: 'show', hasCode: true, hasScan: true, native: true, variant: 'enonce', labels: { enonce: 'Cours', corrige: 'Cours corrigé', presentation: 'Présentation' }, sessions: { enonce: 'http://localhost:123/enonce', corrige: 'http://localhost:123/corrige' }, tokens: { enonce: 'secret', corrige: 'other' } } });
  assert.equal(elements.get('code').hidden, false, 'Le bouton de code apparaît pour les feuilles avec code');
  elements.get('code').onclick();
  assert.equal(messages.at(-1).type, 'code', 'Le bouton demande l’ouverture du code à l’extension');
  assert.equal(elements.get('scan').hidden, false);
  elements.get('scan').onclick();
  assert.equal(messages.at(-1).type, 'scan', 'Le bouton demande l’ouverture du scan à côté');
  // Frames are created in session order; retain their windows to exercise origin/source checks.
  const frames: any[] = [];
  document.createElement = () => { const frame = element(); frames.push(frame); return frame; };
  dispatch('message', { data: { channel: 'test', type: 'reset' } });
  dispatch('message', { data: { channel: 'test', type: 'show', native: true, variant: 'enonce', labels: { enonce: 'Énoncé', corrige: 'Corrigé', presentation: '' }, sessions: { enonce: 'http://localhost:123/enonce', corrige: 'http://localhost:123/corrige' }, tokens: { enonce: 'secret', corrige: 'other' } } });
  assert.equal(elements.get('code').hidden, true, 'Le bouton disparaît pour une feuille sans code');
  assert.equal(elements.get('scan').hidden, true, 'Le bouton de scan reste réservé aux copies');
  const event = { source: frames[0].contentWindow, origin: 'http://localhost:123', data: { type: 'selectVariant', token: 'secret', variant: 'corrige' } };
  const count = messages.length;
  dispatch('message', { ...event, origin: 'http://foreign.invalid' });
  dispatch('message', { ...event, source: {} });
  dispatch('message', { ...event, data: { ...event.data, token: 'incorrect' } });
  dispatch('message', { ...event, data: { ...event.data, variant: 'save' } });
  dispatch('message', { ...event, source: frames[1].contentWindow, data: { ...event.data, token: 'other' } });
  assert.equal(messages.length, count, 'Les messages étrangers, invalides ou provenant d’une variante masquée sont ignorés');
  dispatch('message', event);
  assert.equal(messages.length, count + 1);
  assert.equal(messages.at(-1).type, 'corrige');
  const navigations: any[] = [];
  frames[0].contentWindow.postMessage = (message: any) => navigations.push(message);
  dispatch('message', { ...event, data: { type: 'pageProgress', token: 'secret', current: 3, total: 7 } });
  elements.get('previous-page').onclick();
  elements.get('previous-page').onclick();
  assert.deepEqual(navigations.slice(-2).map(message => message.page), [2, 1], 'Deux clics rapides reculent de deux pages avant le retour de Tinymist');
  dispatch('message', { ...event, data: { type: 'pageProgress', token: 'secret', current: 2, total: 7, navigation: navigations.at(-2).navigation } });
  assert.equal(elements.get('page-number').value, '1', 'Le retour d’une ancienne navigation ne rétablit pas une page dépassée');
  dispatch('message', { ...event, data: { type: 'pageProgress', token: 'secret', current: 1, total: 7, navigation: navigations.at(-1).navigation } });
  const key = { target: { closest: () => null }, preventDefault() {} };
  for (const [keyName, page] of [['End', 7], ['Home', 1]] as const) {
    dispatch('keydown', { ...key, key: keyName });
    assert.equal(navigations.at(-1).type, 'goToPage');
    assert.equal(navigations.at(-1).page, page);
    assert.equal(navigations.at(-1).token, 'secret');
    const count = navigations.length;
    dispatch('keydown', { ...key, key: keyName, target: { closest: () => ({}) } });
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'defaultPrevented']) dispatch('keydown', { ...key, key: keyName, [modifier]: true });
    assert.equal(navigations.length, count, 'Début/Fin préservent les saisies et les raccourcis modifiés');
  }
  const boundary = { ...event, data: { type: 'pageBoundary', token: 'secret', boundary: 'end' } };
  dispatch('message', boundary);
  assert.equal(navigations.at(-1).page, 7);
  dispatch('message', { ...boundary, data: { ...boundary.data, boundary: 'start' } });
  assert.equal(navigations.at(-1).page, 1);
  const navigationCount = navigations.length;
  dispatch('message', { ...boundary, origin: 'http://foreign.invalid' });
  dispatch('message', { ...boundary, source: {} });
  dispatch('message', { ...boundary, data: { ...boundary.data, token: 'incorrect' } });
  dispatch('message', { ...boundary, data: { ...boundary.data, boundary: 'middle' } });
  dispatch('message', { ...boundary, source: frames[1].contentWindow, data: { ...boundary.data, token: 'other' } });
  assert.equal(navigations.length, navigationCount, 'Seule l’iframe active authentifiée peut demander un saut');
  const clickCount = messages.length;
  dispatch('message', { ...event, data: { type: 'clickContext', token: 'secret', line: 'let x = 1', before: ['(* test *)'], after: [] } });
  assert.equal(messages.length, clickCount + 1);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'clickContext', line: 'let x = 1', before: ['(* test *)'], after: [] });
  dispatch('message', { ...event, origin: 'http://foreign.invalid', data: { type: 'clickContext', token: 'secret', line: 'faux' } });
  assert.equal(messages.length, clickCount + 1, 'Les clics d’une origine étrangère sont ignorés');

  dispatch('message', { data: { channel: 'test', type: 'show', native: false, variant: 'enonce', sessions: {} } });
  const host = elements.get('viewers');
  host.scrollTop = 200;
  host.getBoundingClientRect = () => ({ top: 0 });
  host.querySelector = (selector: string) => ({ getBoundingClientRect: () => ({ top: (Number(/data-page="(\d+)"/.exec(selector)![1]) - 1) * 100 - host.scrollTop }) });
  host.scrollTo = ({ top }: { top: number }) => { host.scrollTop = top; };
  dispatch('keydown', { ...key, key: 'End' });
  assert.equal(host.scrollTop, 600, 'Fin rejoint la dernière page du PDF de secours');
  elements.get('previous-page').onclick();
  elements.get('previous-page').onclick();
  assert.equal(host.scrollTop, 400, 'Deux clics rapides reculent aussi de deux pages dans le PDF de secours');
  dispatch('keydown', { ...key, key: 'Home' });
  assert.equal(host.scrollTop, 0, 'Début rejoint la première page du PDF de secours');
  host.getBoundingClientRect = () => ({ top: 0, bottom: 240, height: 240 });
  const pages = Array.from({ length: 7 }, (_, index) => ({ dataset: { page: String(index + 1) }, getBoundingClientRect: () => ({ top: index * 100.25 - host.scrollTop, bottom: (index + 1) * 100.25 - host.scrollTop }) }));
  host.querySelector = (selector: string) => pages[Number(/data-page="(\d+)"/.exec(selector)![1]) - 1];
  host.querySelectorAll = () => pages;
  host.scrollTo = ({ top }: { top: number }) => { host.scrollTop = Math.ceil(top); };
  runInNewContext('setPdfPages(7)', context);
  dispatch('keydown', { ...key, key: 'End' }); flush();
  elements.get('previous-page').onclick(); flush();
  assert.equal(elements.get('page-number').value, '6', 'Le PDF conserve la page demandée malgré les arrondis et plusieurs slides visibles');
  host.scrollTop = 100.25;
  runInNewContext('refreshPdfProgress()', context);
  assert.equal(elements.get('page-number').value, '2', 'Le suivi du défilement manuel reste actif');
  dispatch('keydown', { ...key, key: 'Home' }); flush();
  dispatch('message', { data: { channel: 'test', type: 'reset' } });
  dispatch('keydown', { ...key, key: 'End' });
  assert.equal(host.scrollTop, 0, 'Aucun saut avant que la pagination soit disponible');

});
test('commentaires imbriqués et code brut ne créent pas de faux éléments', () => {
  const text = '/* externe /* interne */ question([faux]) */\n`question([faux])`\nquestion([Vrai])';
  assert.equal(mask(text).length, text.length);
  assert.equal(outline(text).length, 1);
  assert.equal(outline(text)[0].title, '1. Vrai');
});
test('recherche de métadonnées littérales des sujets', () => {
  const ex = sourceMetadata('// titre: "Ignoré"\n#let ex = exercice(meta: (titre: "Sujet été", langages: ("OCaml",), niveaux: ("MPI",), concours: (nom: "ENS", annee: 2024),))', 'exercices/concours/24/test.typ');
  assert.equal(matches(ex, 'ete ENS 2024', { langages: 'OCaml' }), true);
  assert.equal(matches(ex, '', { difficulteMax: 5 }), false, 'Difficulté inconnue non inventée');
});
test('catalogue actuel : tableau et identifiant déduit du chemin', () => {
  assert.deepEqual(parseCatalogue(JSON.stringify([exercise])), [exercise]);
  assert.throws(() => parseCatalogue('{}'));
  assert.throws(() => parseCatalogue(JSON.stringify([exercise, { ...exercise, fichier: 'exercices/autre/automates-monoides.typ' }])));
});
test('validation des métadonnées avant leur utilisation', () => {
  for (const change of [{ titre: null }, { niveaux: null }, { difficulte: 6 }, { duree: [0, 60] }, { concours: { nom: 3 } }]) {
    assert.throws(() => parseCatalogue(JSON.stringify([{ ...exercise, ...change }])));
  }
});
test('recherche multi-mots, insensible à la casse et aux accents', () => {
  assert.equal(matches(exercise, 'MONOIDES ens 2022', {}), true);
  assert.equal(matches(exercise, 'monoides 2021', {}), false);
  assert.equal(matches(exercise, 'automates-monoides', {}), true);
});
test('tous les filtres se cumulent avec la recherche', () => {
  assert.equal(matches(exercise, 'automates', { chapitres: 'automates-finis', langages: 'OCaml', concours: 'ENS', niveaux: 'MPI', difficulteMax: 4 }), true);
  assert.equal(matches(exercise, '', { difficulteMax: 3 }), false);
  assert.equal(matches(exercise, '', { langages: 'Python' }), false);
  assert.equal(matches({ ...exercise, concours: null }, '', { concours: 'ENS' }), false);
});
test('chemins PDF conformes aux scripts Python, feuilles imbriquées incluses', () => {
  assert.equal(pdfTarget('exercices/devoirs/2026-2027/ds-1.typ', 'enonce'), 'build/exercices/devoirs/2026-2027/ds-1/ds-1.pdf');
  assert.equal(pdfTarget('exercices/devoirs/2026-2027/ds-1.typ', 'corrige'), 'build/exercices/devoirs/2026-2027/ds-1/ds-1-cor.pdf');
  assert.equal(pdfTarget(exercise.fichier, 'enonce'), 'build/exercices/banque/langages/automates-monoides/automates-monoides.pdf');
  assert.equal(pdfTarget('exercices/concours/22/oral/test.typ', 'corrige'), 'build/exercices/concours/22/oral/test/test-cor.pdf');
  assert.equal(pdfTarget('exercices/feuilles/langages/td.typ', 'enonce'), 'build/exercices/feuilles/langages/td/td.pdf');
  assert.equal(pdfTarget('exercices/feuilles/langages/td.typ', 'corrige'), 'build/exercices/feuilles/langages/td/td-cor.pdf');
  assert.equal(pdfTarget('corrections/2026/ds/ds1/copies/exemple.typ', 'corrige', true), 'build/corrections/2026/ds/ds1/copies/exemple/exemple-cor.pdf');
  assert.equal(pdfTarget('corrections/2026/ds/ds1/copies/exemple.typ', 'enonce', true), 'build/corrections/2026/ds/ds1/copies/exemple/exemple.pdf');
});
test('rejet de chemins sortant de la banque et de chemins non pris en charge', () => {
  for (const source of ['../test.typ', 'exercices/../test.typ', '/exercices/test.typ', 'exercices/$(shell x).typ', 'exercices/test;exit.typ', 'exercices/test\n.typ']) assert.throws(() => pdfTarget(source, 'enonce'));
});
test('Nix automatique pour flake ; exécution directe configurable', () => {
  assert.deepEqual(executionCommand('auto', true, '/path with spaces/nix', 'python3', ['catalogue']), { command: '/path with spaces/nix', args: ['develop', '.', '-c', 'python3', 'scripts/build.py', 'catalogue'] });
  assert.deepEqual(executionCommand('direct', true, 'nix', '/path with spaces/python', ['c', 'exercices/banque/test.typ']), { command: '/path with spaces/python', args: ['scripts/build.py', 'c', 'exercices/banque/test.typ'] });
  assert.equal(executionCommand('auto', false, 'nix', 'python3', []).command, 'python3');
  assert.equal(executionCommand('nix', false, 'nix', 'python3', []).command, 'nix');
});
test('diagnostics Typst : erreurs, avertissements, coordonnées à base zéro', () => {
  assert.deepEqual(parseDiagnostics('error: unknown variable: foo\n  ┌─ exercices/test.typ:8:4\nwarning: font missing\n  ┌─ lib/exercices.typ:2:1'), [
    { file: 'exercices/test.typ', line: 7, column: 3, message: 'unknown variable: foo', warning: false },
    { file: 'lib/exercices.typ', line: 1, column: 0, message: 'font missing', warning: true }
  ]);
});
test('noms PDF : énoncé et corrigé partagent le nom de source', () => {
  assert.equal(pdfFilename('exercices/feuilles/langages/td-kleene.typ', 'enonce'), 'td-kleene.pdf');
  assert.equal(pdfFilename('exercices/feuilles/langages/td-kleene.typ', 'corrige'), 'td-kleene-cor.pdf');
  assert.equal(pdfFilename(exercise.fichier, 'corrige'), exercise.fichier.split('/').at(-1)!.replace('.typ', '-cor.pdf'));
});
test('aperçu : modèles et variantes cohérents avec les exports Python, sans PDF intermédiaire', () => {
  const devoirArgs = previewArguments('/bank', 'exercices/devoirs/2026-2027/ds-1.typ', 'corrige', true);
  assert.equal(devoirArgs.at(-1), '/bank/exercices/devoirs/2026-2027/ds-1.typ');
  assert.ok(devoirArgs.includes('corrige=true'));
  assert.ok(!devoirArgs.some(arg => arg.startsWith('exercice=')));
  const exerciseArgs = previewArguments('/bank', exercise.fichier, 'corrige');
  assert.ok(exerciseArgs.includes('corrige=true'));
  assert.ok(exerciseArgs.includes(`exercice=/${exercise.fichier}`));
  assert.equal(exerciseArgs.at(-1), '/bank/templates/fiche.typ');
  const sheetArgs = previewArguments('/bank', 'exercices/feuilles/langages/td.typ', 'enonce', true);
  assert.equal(sheetArgs.at(-1), '/bank/exercices/feuilles/langages/td.typ');
  assert.equal(sheetArgs.includes('templates/fiche.typ'), false);
});
test('plan, vocabulaire et création à partir des modèles Typst', () => {
  const source = '#let ex = exercice(\n  meta: (\n    titre: "Exemple",\n    chapitres: (),\n    algorithmes: (),\n    structures: (),\n    langages: (),\n    niveaux: (),\n    difficulte: 2,\n    duree: none,\n    concours: none,\n  ),\n  contenu: (\n    // question([Commentaire ignoré])\n    partie("I", "Test", contenu: (question([Une question ?]),)),\n  ),\n)';
  assert.equal(outline(source).find(item => item.kind === 'partie')?.children?.length, 1);
  assert.equal(outline(source).find(item => item.kind === 'partie')?.children?.[0].title, '1. Une question ?');
  assert.deepEqual(vocabulary('#let chapitres-programme = (\n// "ignoré"\n"graphes", "logique",\n)', 'chapitres-programme'), ['graphes', 'logique']);
  const created = exerciseFromTemplate(source, { title: 'Titre "cité"', chapters: ['graphes'], algorithms: [], structures: [], languages: ['C'], levels: ['MPI'], difficulty: 3, minutes: 90 });
  assert.ok(created.includes('titre: "Titre \\"cité\\"",'.replaceAll('\\\\', '\\')));
  assert.ok(created.includes('duree: (1, 30),'));
  assert.equal(outline(created).filter(item => item.kind === 'question').length, 1);
  assert.ok(!created.includes('Une question ?'));
  const annotated = '/// Aide du modèle\n/* Bloc /* imbriqué */ à retirer */\n#let lien = "https://example.org/*texte*/"\n#let code = `// commentaire de code`\n' + source.replace('  meta: (', '  meta: ( // Métadonnées du modèle').replace('    concours: none,', '    concours: none,\n    // Champs supplémentaires libres') + '\n// Fin du modèle\n';
  const clean = exerciseFromTemplate(annotated, { title: 'SQL // titre', chapters: [], algorithms: [], structures: [], languages: ['SQL'], levels: ['MPI'], difficulty: 1, minutes: null });
  for (const comment of ['Aide du modèle', 'imbriqué', 'Métadonnées du modèle', 'Champs supplémentaires libres', 'Fin du modèle']) assert.ok(!clean.includes(comment));
  assert.ok(clean.includes('"https://example.org/*texte*/"'));
  assert.ok(clean.includes('`// commentaire de code`'));
  assert.ok(clean.includes('"SQL // titre"'));
  const minimal = source.replace(/^.*(?:algorithmes|structures|langages|concours):.*\n/gm, '');
  const enriched = exerciseFromTemplate(minimal, { title: 'Minimal', chapters: ['graphes'], algorithms: [], structures: [], languages: ['OCaml'], levels: ['MPI'], difficulty: 2, minutes: 20 });
  assert.ok(enriched.includes('langages: ("OCaml",),'));
  assert.ok(enriched.includes('concours: none,'));
  const sheet = sheetFromTemplate('#import "/templates/exercice.typ": ex\n#show: feuille.with(\n  titre: "TD",\n  exercices: (ex,),\n)\n', 'Feuille', [exercise.fichier, 'exercices/banque/graphes/test.typ']);
  assert.ok(sheet.includes('ex as ex2'));
  assert.ok(sheet.includes('exercices: (ex1, ex2,),'));
});
test('parties imbriquées : les questions suivantes ne restent pas dans une partie fermée', () => {
  const items = outline('partie("I", "Parent", contenu: (\npartie("A", "Enfant", contenu: (question([Alpha]),)),\nquestion([Beta]),)),\nquestion([Gamma])');
  assert.equal(items.length, 2);
  assert.equal(items[0].children?.length, 2);
  assert.equal(items[0].children?.[0].children?.[0].title, '1. Alpha');
  assert.equal(items[0].children?.[1].title, '2. Beta');
  assert.equal(items[1].title, '3. Gamma');
});
test('rédaction en blocs : parties automatiques, deux blocs par question et création depuis le modèle', () => {
  const body = '#partie("Parent")[\n#partie("Enfant")[#question(bareme: 1)[Alpha $x^2$ et $[0, +infinity[$.][Solution.]]\n#question[Beta]\n]\n#partie("Reprise", numero: "III")[#question[Gamma][Réponse.]]';
  const items = outline(body);
  assert.equal(items[0].title, 'I — Parent');
  assert.equal(items[0].children?.[0].title, 'I.A — Enfant');
  assert.equal(items[0].children?.[0].children?.[0].title.startsWith('1. Alpha'), true);
  assert.equal(items[0].children?.[1].title, '2. Beta');
  assert.equal(items[1].title, 'III — Reprise');
  assert.equal(items[1].children?.[0].title, '3. Gamma');
  const template = '#let ex = exercice(meta: (\n titre: "Titre",\n chapitres: (),\n niveaux: (),\n difficulte: 1,\n duree: none,\n))[\n' + body + '\n]';
  const created = exerciseFromTemplate(template, { title: 'Nouveau', chapters: ['graphes'], algorithms: [], structures: [], languages: ['OCaml'], levels: ['MPI'], difficulty: 2, minutes: 20 });
  assert.ok(created.includes('#question[Énoncé à compléter.]'));
  assert.equal(outline(created).filter(item => item.kind === 'question').length, 1);
  assert.ok(!created.includes('Alpha'));
});
test('arborescence : dossiers imbriqués et fichiers de même nom dans des dossiers différents', () => {
  const files = ['b/test.typ', 'a/nested/test.typ', 'a/test.typ', 'root.typ'];
  const tree = hierarchy(files, value => value);
  assert.equal(tree.length, 3);
  assert.ok(isFolder(tree[0]));
  assert.equal(tree[0].title, 'a');
  assert.equal(tree[0].children.length, 2);
  assert.equal(tree[2], 'root.typ');
});

test('titre de feuille : feuille.with prime sur les exercices locaux', () => {
  const source = '#let local = exercice(meta: (titre: "Algorithme de déterminisation", niveaux: ("MP",)))\n#show: feuille.with(titre: "TD : Automates", niveau: "MPI", exercices: (local,))';
  const meta = sourceMetadata(source, 'exercices/feuilles/langages/td-automate.typ');
  assert.equal(meta.titre, 'TD : Automates');
  assert.deepEqual(meta.niveaux, ['MPI']);
  assert.deepEqual(meta.chapitres, []);
  assert.equal(sourceMetadata(source, 'exercices/devoirs/2026-2027/ds.typ').titre, 'TD : Automates');
});

test('composition : protéger le barème personnalisé, conserver les barèmes hérités', () => {
  const source = 'exercices/devoirs/2026-2027/ds.typ';
  for (const bareme of ['(1, 2,)', 'calcul()', 'none + autre']) {
    const text = editableSheet.replace('titre: "TD",', `titre: "TD", bareme: ${bareme},`);
    for (const operation of [{ index: 0 }, { index: 1, direction: -1 }, { add: 'exercices/c.typ' }]) {
      assert.throws(() => editSheet(text, source, operation));
    }
  }
  const inherited = editableSheet.replace('titre: "TD",', 'titre: "TD", bareme: none,');
  assert.equal(sheetList(editSheet(inherited, source, { index: 0 }), source).entries.length, 1);
  assert.ok(editSheet(editableSheet + '\n// bareme: (1,)', source, { index: 0 }));
});

test('documents : type déclaré, indépendant du dossier, anciens appels compatibles', () => {
  assert.equal(outline('question(points: 1.5, [Question notée], solution: [Réponse])')[0].title, '1. Question notée');
  for (const source of ['ds.typ', 'classe/graphes/ds.typ', 'exercices/test.typ']) {
    assert.deepEqual(identify('#show: feuille.with(type: "devoir", exercices: ())', source), { kind: 'document', type: 'devoir', direct: true });
  }
  assert.equal(identify('#show: feuille.with(type: "colle", exercices: ())')?.type, 'colle');
  assert.equal(identify('#show: feuille.with(exercices: ())')?.type, 'td');
  assert.equal(identify('#let ex = exercice()', 'racine.typ')?.kind, 'exercice');
  assert.deepEqual(identify('#let ex = exercice()', 'exercices/concours/24/extrait.typ'), { kind: 'exercice', direct: false });
  assert.equal(identify('#import "/sujet.typ": ex', 'alias.typ')?.kind, 'exercice');
  assert.equal(identify('#import "/sujet.typ": autre as ex', 'alias.typ')?.kind, 'exercice');
  for (const source of ['// #show: feuille.with()', '/* #let ex = exercice() */', '`#let ex = exercice()`', '#let texte = "#show: feuille.with()"']) assert.equal(identify(source), undefined);
  const feuille = editableSheet.replace('feuille.with(', 'feuille.with(type: "devoir",');
  assert.equal(sheetList(editSheet(feuille, 'libre.typ', { index: 0 }), 'libre.typ').entries.length, 1);
});

test('recherche : fichiers ouverts, historique récent, puis titres', () => {
  const opened = new Set(['/bank/a.typ', '/bank/z.typ']);
  const recent = ['/bank/b.typ', '/bank/z.typ', '/bank/c.typ'];
  const files = ['/bank/d.typ', '/bank/c.typ', '/bank/b.typ', '/bank/a.typ', '/bank/z.typ', '/other/z.typ'];
  files.sort((a, b) => searchPriority(a, opened, recent) - searchPriority(b, opened, recent) || a.localeCompare(b));
  assert.deepEqual(files, ['/bank/z.typ', '/bank/a.typ', '/bank/b.typ', '/bank/c.typ', '/bank/d.typ', '/other/z.typ']);
  assert.equal(searchPriority('/bank/a.typ', opened, []), 0);
  assert.equal(searchPriority('/bank/b.typ', opened, []), 1);
});

test('découverte : dépôt ouvert, dossier parent et chemin explicite', async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'mpi-discovery-'));
  try {
    const roots = ['exercices', 'exercices-prive', 'autre-banque'].map(name => path.join(temporary, name));
    for (const root of roots) {
      await mkdir(path.join(root, 'scripts'), { recursive: true });
      await writeFile(path.join(root, 'scripts/build.py'), '');
    }
    await mkdir(path.join(temporary, 'sans-banque'));
    assert.deepEqual((await bankCandidates(temporary)).sort(), [...roots].sort());
    assert.deepEqual(await bankCandidates(roots[0]), [roots[0]]);
    assert.deepEqual(await bankCandidates(temporary, 'exercices-prive'), [roots[1]]);
    assert.deepEqual(await bankCandidates(temporary, roots[2]), [roots[2]]);
    assert.deepEqual(await bankCandidates(temporary, 'sans-banque'), []);
    await mkdir(path.join(roots[0], 'imbrique/scripts'), { recursive: true });
    await writeFile(path.join(roots[0], 'imbrique/scripts/build.py'), '');
    assert.deepEqual(await bankCandidates(roots[0]), [roots[0]], 'Ne pas chercher dans un dépôt déjà reconnu');
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test('saut vers le code : reconnaissance de code-extract, correspondance de ligne et contexte', () => {
  assert.equal(isCodeExtractFile('/nix/store/abc-packages/local/code-extract/0.2.0/lib.typ'), true);
  assert.equal(isCodeExtractFile('C:\\packages\\code-extract\\0.2.0\\lib.typ'), true);
  assert.equal(isCodeExtractFile('/bank/chapitres/logique/exercices/arbres-decision/arbres-decision.typ'), false);
  const files = [
    { source: 'chapitres/logique/exercices/arbres-decision/arbres-decision-cor.ml', text: 'type decision =\n  | Feuille of bool\n  | Noeud of int * decision * decision\n\nlet rec non = function\n  | Feuille b -> Feuille (not b)\n  | Noeud (i, g, d) -> Noeud (i, non g, non d)\n' },
    { source: 'chapitres/logique/cours/cours-logique-propositionnelle/cours-logique-propositionnelle-cor.ml', text: 'type formule =\n  | Top | Bot\n  | Var of int\n  | Non of formule\n' }
  ];
  assert.deepEqual(matchCodeLocation(files, { line: '  | Feuille b -> Feuille (not b)', before: ['let rec non = function'], after: ['| Noeud (i, g, d) -> Noeud (i, non g, non d)'] }), { source: files[0].source, line: 5 });
  assert.deepEqual(matchCodeLocation(files, { line: '| Var of int', before: ['type formule =', '| Top | Bot'], after: ['| Non of formule'] }, 'chapitres/logique/exercices/arbres-decision'), { source: files[1].source, line: 2 });
  assert.equal(matchCodeLocation(files, { line: '   ' }), undefined);
  // Même bloc présent dans l'énoncé et le corrigé (triés avec -cor en premier) : préférer l'énoncé.
  const tpFiles = [
    { source: 'chapitres/logique/tp/tp-inference-type/tp-inference-type-cor.ml', text: 'type expr =\n  | Var of string\n\nlet rec inferer env = function\n  | Var x -> List.assoc x env\n' },
    { source: 'chapitres/logique/tp/tp-inference-type/tp-inference-type.ml', text: 'type expr =\n  | Var of string\n\nlet rec inferer env _ = failwith "TODO"\n' }
  ];
  assert.deepEqual(matchCodeLocation(tpFiles, { line: '  | Var of string', before: ['type expr ='], after: [] }, 'chapitres/logique/tp/tp-inference-type'), { source: tpFiles[1].source, line: 1 });
  assert.deepEqual(matchCodeLocation(tpFiles, { line: '  | Var x -> List.assoc x env', before: ['let rec inferer env = function'], after: [] }, 'chapitres/logique/tp/tp-inference-type'), { source: tpFiles[0].source, line: 4 });
});

test('pont Tinymist : extraction du contexte de clic sur une grille à deux colonnes', () => {
  const html = bridgeHtml('<head></head>', 'http://127.0.0.1:123', 'secret');
  const listeners = new Map<string, (event?: any) => void>();
  const messages: any[] = [];
  const makeSpan = (text: string, left: number, top: number, width: number, height = 14) => ({
    nodeType: 1, textContent: text,
    getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
    querySelector: () => null,
    contains: (other: unknown) => other === null ? false : undefined,
    closest: () => page
  });
  const left1 = makeSpan('type decision =', 50, 100, 120);
  const right1 = makeSpan('type formule =', 320, 100, 110);
  const left2 = makeSpan('| Feuille of bool', 50, 118, 130);
  const right2 = makeSpan('| Var of int', 320, 118, 95);
  const page = {
    querySelectorAll: () => [left1, right1, left2, right2]
  };
  const classes = new Set<string>(['exercices-jumps']);
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)![1], {
    parent: { postMessage: (message: unknown) => messages.push(message) },
    document: {
      documentElement: { classList: { contains: (name: string) => classes.has(name), toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name) }, style: { setProperty() {} } },
      getElementById: () => null,
      querySelectorAll: () => []
    },
    getSelection: () => ({ toString: () => '', removeAllRanges() {} }),
    addEventListener: (type: string, listener: (event?: any) => void) => listeners.set(type, listener),
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined,
    MutationObserver: class { observe() {} }
  });
  listeners.get('click')!({ target: right2, clientX: 350, clientY: 122 });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1))), { type: 'clickContext', token: 'secret', line: '| Var of int', before: ['type formule ='], after: [] });
  const count = messages.length;
  classes.delete('exercices-jumps');
  listeners.get('click')!({ target: left2, clientX: 80, clientY: 122 });
  assert.equal(messages.length, count, 'Pas de contexte envoyé lorsque les sauts sont désactivés');
});

test('saut inverse : résoudre les liens symboliques de packages locaux vers le dépôt cible', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mpi-jump-target-'));
  const priv = path.join(dir, 'exercices-prive');
  const pub = path.join(dir, 'exercices');
  const pubFile = path.join(pub, 'chapitres', 'logique', 'exo.typ');
  const localFile = path.join(priv, 'colles', 'colle.typ');
  const pkgParent = path.join(priv, '.typst', 'packages', 'mpi-informatique', 'exercices');
  const linkedFile = path.join(pkgParent, '0.1.0', 'chapitres', 'logique', 'exo.typ');
  const outsideFile = path.join(dir, 'autre', 'ext.typ');
  try {
    await mkdir(path.dirname(pubFile), { recursive: true });
    await mkdir(path.dirname(localFile), { recursive: true });
    await mkdir(pkgParent, { recursive: true });
    await mkdir(path.dirname(outsideFile), { recursive: true });
    await writeFile(pubFile, '#let ex = []\n');
    await writeFile(localFile, '#let x = 1\n');
    await writeFile(outsideFile, '#let y = 2\n');
    await symlink(pub, path.join(pkgParent, '0.1.0'));

    assert.equal(resolveJumpTarget(priv, localFile), localFile);
    assert.equal(resolveJumpTarget(priv, linkedFile), await realpath(pubFile));
    assert.equal(resolveJumpTarget(priv, outsideFile), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
