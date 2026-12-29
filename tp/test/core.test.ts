import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { parseCatalogue, parseCatalogChapters, parseCourse, parsePublishedIds, canCorrect, contestLabel, displayTitle, facetValues, formatCourseTpTitle, formatFilters, formatScore, formatTestTerminal, isTpFeasible, parseTestOutput, searchTp, seenChapters, safePath, resourceUrl, shortenTitle, terminalHint, usesMpiLib } from '../src/core';
import { buildCMakefile, defaultCMakefile, ensureTests, install, listStarted, removeStarted, saveTestSummary, unzip } from '../src/storage';
import { runTpTests } from '../src/runner';
const tp = parseCatalogue(JSON.stringify([{ type: 'tp', id: 'tp-test', titre: 'Équivalence des automates', fichier: 'langages/tp-test.typ', chapitres: ['automates-finis'], langages: ['OCaml'], niveaux: ['MPI'], algorithmes: [], structures: [], difficulte: 2, concours: { nom: 'CCINP', filiere: 'MPI', oral: true }, pdfs: { enonce: 'pdf/enonce.pdf', corrige: 'pdf/corrige.pdf' }, tp: { ouvrir: 'main.ml', fichiers: [{ url: 'main.ml', chemin: 'main.ml' }, { url: 'data.zip', chemin: 'data.zip', extraire: 'donnees' }], corrige: [] } }]))[0];

test('menu : rubrique TP, sous-rubriques, liens et publication des corrigés', () => {
  const course = parseCourse('- Langages\n  - td: cor\n- TP\n  - OCaml\n    - [Automates](tp-test): cor\n    - tp-cache\n  - [Ancien](doc:tp/ancien)\n- Autre\n  - autre\n');
  assert.deepEqual(course, [{ id: 'tp-test', title: 'Automates', cor: true }, { id: 'tp-cache', title: undefined, cor: false }]);
  assert(canCorrect(tp, course));
  assert(!canCorrect(tp, [{ id: tp.id, cor: false }]));
  assert(canCorrect(tp, []));
  assert(!canCorrect(tp, undefined));
  assert.equal(formatCourseTpTitle('TP – Automates', 1), 'TP 1 – Automates');
  assert.equal(formatCourseTpTitle('TP 9 : Graphes', 2), 'TP 2 – Graphes');
  assert.equal(formatCourseTpTitle('Appartenance à NP', 5), 'TP 5 – Appartenance à NP');
  assert.equal(displayTitle(tp, course), 'TP 1 – Automates');
  assert.equal(displayTitle({ id: 'tp-autre', titre: 'Autre sujet' }, course), 'Autre sujet');
});

test('filtrage des TP faisables selon les chapitres publiés dans le cours', () => {
  const menu = [
    '- DS',
    '  - [DM 1](dm-1): cor',
    '  - [DS 1](doc:ds/ds1)',
    '- TP',
    '  - [Lien](https://example.org)',
    '  - tp-automates: cor',
    '- Langages',
    '  - Automates',
    '    - cours-automates',
    '    - td-automate: cor',
    '  # commentaire',
    '- Algorithmique',
    '  - cours-complexite',
  ].join('\n');
  const ids = parsePublishedIds(menu);
  assert.deepEqual([...ids].sort(), ['cours-automates', 'cours-complexite', 'dm-1', 'td-automate', 'tp-automates']);

  const catalog = JSON.stringify([
    { id: 'cours-automates', chapitres: ['automates-finis'] },
    { id: 'cours-complexite', chapitres: ['decidabilite-et-classes-de-complexite'] },
    { id: 'autre-sans-chapitres' },
  ]);
  const map = parseCatalogChapters(catalog);
  assert.deepEqual(map.get('cours-automates'), ['automates-finis']);
  assert.equal(map.has('autre-sans-chapitres'), false);

  const seen = seenChapters(ids, map);
  assert.deepEqual([...seen!].sort(), ['automates-finis', 'decidabilite-et-classes-de-complexite']);

  // TP MP2I toujours faisable même avec un menu vide.
  const emptySeen = seenChapters(new Set(), map);
  assert.equal(isTpFeasible({ chapitres: ['graphes', 'algorithmique', 'structures'] }, emptySeen), true);
  assert.equal(isTpFeasible({ chapitres: ['automates-finis'] }, emptySeen), false);

  // Déblocage dès qu'un cours/TD/TP du même chapitre apparaît.
  assert.equal(isTpFeasible({ chapitres: ['automates-finis', 'graphes'] }, seen), true);
  assert.equal(isTpFeasible({ chapitres: ['algorithme-probabiliste', 'decidabilite-et-classes-de-complexite'] }, seen), false);

  // Mode hors ligne : ne rien masquer.
  assert.equal(isTpFeasible({ chapitres: ['algorithme-probabiliste'] }, seenChapters(undefined, map)), true);
});

test('recherche commune : accents, mots, concours, filtres, priorité et numéro de TP', () => {
  const tp2 = parseCatalogue(JSON.stringify([{ ...tp, type: 'tp', id: 'tp-graphes', titre: 'Parcours de graphes', chapitres: ['graphes'], langages: ['C'], difficulte: 3, concours: null }]))[0];
  const course = [{ id: tp.id, title: 'Automates', cor: true }];
  assert.equal(searchTp([tp, tp2], 'equivalence ocaml automates').length, 1);
  assert.equal(searchTp([tp, tp2], 'ccinp').length, 1);
  assert.equal(searchTp([tp, tp2], 'tp 1', new Set(), {}, course).map(t => t.id).join(','), 'tp-test');
  assert.equal(searchTp([tp, tp2], '', new Set(), { langages: 'C' }).map(t => t.id).join(','), 'tp-graphes');
  assert.equal(searchTp([tp, tp2], '', new Set(), { concours: 'CCINP' }).map(t => t.id).join(','), 'tp-test');
  assert.equal(searchTp([tp, tp2], '', new Set(), { difficulteMax: 2 }).map(t => t.id).join(','), 'tp-test');
  assert.equal(searchTp([tp, tp2], 'python').length, 0);
  assert.deepEqual(facetValues([tp, tp2], 'langages'), ['C', 'OCaml']);
  assert.deepEqual(facetValues([tp, tp2], 'concours'), ['CCINP']);
  assert.equal(contestLabel(tp.concours), 'CCINP MPI');
  assert.equal(formatFilters({ concours: 'CCINP', difficulteMax: 2 }), 'Concours : CCINP · Difficulté ≤ 2');
  assert.deepEqual(searchTp([tp, tp2], '', new Set(['tp-test']), {}, undefined, new Set(['tp-graphes']), []).map(t => t.id), ['tp-graphes', 'tp-test']);
  assert.deepEqual(searchTp([tp, tp2], '', new Set(['tp-test']), {}, undefined, new Set(), ['tp-graphes']).map(t => t.id), ['tp-graphes', 'tp-test']);
  assert.throws(() => parseCatalogue(JSON.stringify([{ ...tp, type: 'tp', concours: { nom: 42 } }])));
});

test('refuser chemins et archives hors du dossier de travail', () => {
  for (const value of ['../secret', '/tmp/file', 'a/../../b', 'a\\b', '.mpi/a', 'C:/file']) assert.throws(() => safePath(value));
  assert.throws(() => resourceUrl('https://example.org/file', 'https://mpi.test/exercices/'));
  assert.throws(() => resourceUrl('../file', 'https://mpi.test/exercices/'));
  assert.throws(() => unzip(zipSync({ '../secret': strToU8('test') })));
});

test('installation atomique, extraction ZIP et reprise sans téléchargement ni écrasement', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tp-unit-'));
  const resources: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.ml': strToU8('let x = 0'), 'data.zip': zipSync({ 'graphe.txt': strToU8('0 1') }) };
  let requests = 0;
  const fetchFile = async (url: string) => { requests++; return resources[url.split('/').pop()!]!; };
  try {
    const record = await install(tp, root, 'https://mpi.test/', fetchFile);
    assert.equal(await readFile(path.join(record.directory, 'donnees/graphe.txt'), 'utf8'), '0 1');
    assert(!(await readdir(record.directory)).includes('Makefile'));
    await writeFile(path.join(record.directory, 'main.ml'), 'let travail = 42');
    const count = requests;
    await install(tp, root, 'https://mpi.test/', fetchFile);
    assert.equal(requests, count);
    assert.equal(await readFile(path.join(record.directory, 'main.ml'), 'utf8'), 'let travail = 42');
    assert.equal((await listStarted(root)).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Makefile CCINP ajouté automatiquement pour les TP C sans Makefile', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tp-unit-'));
  const tpC = parseCatalogue(JSON.stringify([{ ...tp, type: 'tp', id: 'tp-c', langages: ['C'], tp: { ouvrir: 'main.c', fichiers: [{ url: 'main.c', chemin: 'main.c' }], corrige: [] } }]))[0];
  const tpCustom = parseCatalogue(JSON.stringify([{ ...tp, type: 'tp', id: 'tp-custom', langages: ['C'], tp: { ouvrir: 'main.c', fichiers: [{ url: 'main.c', chemin: 'main.c' }, { url: 'Makefile', chemin: 'Makefile' }], corrige: [] } }]))[0];
  const resources: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.c': strToU8('int main(void) { return 0; }\n'), Makefile: strToU8('custom:\n\t@true\n') };
  const fetchFile = async (url: string) => resources[url.split('/').pop()!]!;
  try {
    const r1 = await install(tpC, root, 'https://mpi.test/', fetchFile);
    assert.equal(await readFile(path.join(r1.directory, 'Makefile'), 'utf8'), defaultCMakefile);
    const r2 = await install(tpCustom, root, 'https://mpi.test/', fetchFile);
    assert.equal(await readFile(path.join(r2.directory, 'Makefile'), 'utf8'), 'custom:\n\t@true\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('un téléchargement interrompu ne crée pas un faux TP commencé', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tp-unit-'));
  try {
    await assert.rejects(install(tp, root, 'https://mpi.test/', async url => { if (url.endsWith('.pdf')) return strToU8('%PDF-1.4'); throw new Error('réseau'); }));
    assert.deepEqual(await listStarted(root), []);
    assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('suppression d’un TP commencé et refus des dossiers non gérés', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tp-unit-'));
  const resources: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.ml': strToU8('let x = 0'), 'data.zip': zipSync({ 'graphe.txt': strToU8('0 1') }) };
  try {
    await install(tp, root, 'https://mpi.test/', async url => resources[url.split('/').pop()!]!);
    await mkdir(path.join(root, 'perso'));
    await assert.rejects(removeStarted('perso', root));
    await assert.rejects(removeStarted('../perso', root));
    await assert.rejects(removeStarted('a/b', root));
    await removeStarted(tp.id, root);
    assert.deepEqual(await listStarted(root), []);
    assert.deepEqual(await readdir(root), ['perso']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('exécution unifiée des tests C et OCaml, isolation des échecs et persistance du score', async () => {
  assert.deepEqual(parseTestOutput('bruit\n[TEST] PASS q1\n[TEST] FAIL q2 : assert\n'), [
    { name: 'q1', ok: true, detail: undefined },
    { name: 'q2', ok: false, detail: 'assert' },
  ]);
  assert.equal(formatScore({ passed: 2, total: 3, results: [] }), '67 %');
  assert.equal(formatScore({ passed: 0, total: 0, results: [], error: 'syntax' }), 'Erreur');
  assert.match(terminalHint(tp) ?? '', /utop.*#use "main\.ml";;/);
  assert.doesNotMatch(terminalHint(tp) ?? '', /fiole/i);
  assert.match(terminalHint({ langages: ['C'], tp: { ouvrir: 'a.c', fichiers: [], corrige: [], tests: [{ url: 't.c', chemin: 't.c' }] } }) ?? '', /make && \.\/main\.exe  \(ou make safe\)\r\nTests : make test\r\n$/);
  assert.equal(terminalHint({ langages: ['C'], tp: { ouvrir: 'a.c', fichiers: [], corrige: [] } }), 'Compiler et exécuter : make && ./main.exe  (ou make safe)\r\n');
  assert.equal(usesMpiLib('#require "mpi-informatique";;\n'), true);
  assert.equal(usesMpiLib('let x = Mpi.Automate.nb_etats a'), true);
  assert.equal(usesMpiLib('let double x = 2 * x'), false);
  assert.equal(shortenTitle('Inférence de types'), 'Inférence de types');
  assert.equal(shortenTitle('Degré maximum accessible dans un graphe orienté'), 'Degré maximum accessible…');
  assert.equal(shortenTitle('Nombre minimal d\'arcs à ajouter pour rendre un graphe fortement connexe'), 'Nombre minimal d\'arcs à ajouter…');
  const termOk = formatTestTerminal('TP 1', {
    passed: 1, total: 2, warnings: 'main.c:4: warning: unused',
    results: [{ name: 'q1', ok: true }, { name: 'q2', ok: false, detail: 'attendu 3\nobtenu 4' }],
  });
  assert.match(termOk, /Avertissements :/);
  assert.match(termOk, /main\.c:4: warning: unused/);
  assert.match(termOk, /✓.*q1/);
  assert.match(termOk, /✗.*q2 : .*attendu 3\x1b\[0m\r\n  \x1b\[31mobtenu 4\x1b\[0m/);
  assert.match(termOk, /1\/2 tests réussis \(50 %\)/);
  const termErr = formatTestTerminal('TP 1', { passed: 0, total: 0, results: [], error: 'ligne 1\nligne 2' });
  assert.match(termErr, /Erreur :\x1b\[0m\r\nligne 1\r\nligne 2\r\n$/);

  const root = await mkdtemp(path.join(tmpdir(), 'tp-runner-'));
  try {
    // Pilote C : q1 passe, q2 échoue (assert), q3 segfault -> 1/3 (33 %)
    const tpC = parseCatalogue(JSON.stringify([{
      ...tp, type: 'tp', id: 'tp-c-test', langages: ['C'],
      tp: { ouvrir: 'main.c', fichiers: [{ url: 'main.c', chemin: 'main.c' }], corrige: [], tests: [{ url: 'tests.c', chemin: 'tests.c' }] },
    }]))[0];
    const studentC = '#include <stdio.h>\nint f1(void) { return 42; }\nint f2(void) { return 0; }\nint f3(void) { volatile int *p = 0; return *p; }\nint main(void) { return 0; }\n';
    const testsC = '#include <assert.h>\n#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\nstatic void t1(void) { assert(f1() == 42); }\nstatic void t2(void) { assert(f2() == 1); }\nstatic void t3(void) { assert(f3() == 0); }\nint main(int argc, char **argv) { const char *n[] = {"q1","q2","q3"}; void (*f[])(void) = {t1,t2,t3}; if (argc == 2 && strcmp(argv[1], "--list") == 0) { for (int i = 0; i < 3; i++) printf("%s\\n", n[i]); return 0; } int i = atoi(argv[1]); f[i](); printf("[TEST] PASS %s\\n", n[i]); return 0; }\n';
    const resC: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.c': strToU8(studentC), 'tests.c': strToU8(testsC) };
    const recC = await install(tpC, root, 'https://mpi.test/', async u => resC[u.split('/').pop()!]!);
    const filesC = await ensureTests(tpC.tp.tests!, recC.directory, 'https://mpi.test/');
    const makefileC = await readFile(path.join(recC.directory, 'Makefile'), 'utf8');
    assert.equal(makefileC, buildCMakefile(tpC));
    assert.match(makefileC, /^test:/m);
    const makeRes = spawnSync('make', ['test'], { cwd: recC.directory, encoding: 'utf8' });
    if (!makeRes.error) {
      assert.notEqual(makeRes.status, 0);
      assert.match(makeRes.stdout + makeRes.stderr, /\[TEST\] PASS q1/);
      assert.match(makeRes.stdout + makeRes.stderr, /\[TEST\] FAIL q2/);
      assert.match(makeRes.stdout + makeRes.stderr, /\[TEST\] FAIL q3/);
    }
    const sumC = await runTpTests(recC, filesC);
    assert.equal(sumC.total, 3);
    assert.equal(sumC.passed, 1);
    assert.equal(sumC.results[0].ok, true);
    assert.equal(sumC.results[1].ok, false);
    assert.match(sumC.results[1].detail ?? '', /f2\(\) == 1/);
    assert.equal(sumC.results[2].ok, false);
    assert.match(sumC.results[2].detail ?? '', /SIGSEGV|SIGBUS|signal/);
    await saveTestSummary(recC.directory, sumC);
    const listed = await listStarted(root);
    assert.equal(listed.find(r => r.tp.id === 'tp-c-test')?.testSummary?.passed, 1);

    // Pilote OCaml : q1 passe, q2 failwith TODO -> 1/2 (50 %)
    const tpMl = parseCatalogue(JSON.stringify([{
      ...tp, type: 'tp', id: 'tp-ml-test', langages: ['OCaml'],
      tp: { ouvrir: 'main.ml', fichiers: [{ url: 'main.ml', chemin: 'main.ml' }], corrige: [], tests: [{ url: 'tests.ml', chemin: 'tests.ml' }] },
    }]))[0];
    const studentMl = 'let double x = 2 * x\nlet triple _ = failwith "TODO"\n';
    const testsMl = 'let run n f = try f (); Printf.printf "[TEST] PASS %s\\n%!" n; true with e -> Printf.printf "[TEST] FAIL %s : %s\\n%!" n (Printexc.to_string e); false\nlet () = let ok = run "double" (fun () -> assert (double 3 = 6)) && run "triple" (fun () -> assert (triple 3 = 9)) in if not ok then exit 1\n';
    const resMl: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.ml': strToU8(studentMl), 'tests.ml': strToU8(testsMl) };
    const recMl = await install(tpMl, root, 'https://mpi.test/', async u => resMl[u.split('/').pop()!]!);
    const filesMl = await ensureTests(tpMl.tp.tests!, recMl.directory, 'https://mpi.test/');
    const sumMl = await runTpTests(recMl, filesMl);
    if (!sumMl.error?.includes('introuvable')) {
      assert.equal(sumMl.total, 2);
      assert.equal(sumMl.passed, 1);

      // Suite _tp_tests : Q1 réussit même si Q2 est absente, mal typée, ou si une valeur top-level échoue.
      const tpIso = parseCatalogue(JSON.stringify([{
        ...tp, type: 'tp', id: 'tp-ml-iso', langages: ['OCaml'],
        tp: { ouvrir: 'main.ml', fichiers: [{ url: 'main.ml', chemin: 'main.ml' }], corrige: [], tests: [{ url: 'tests.ml', chemin: 'tests.ml' }] },
      }]))[0];
      const isoTests = [
        'let _tp_run nom f =',
        '  try f (); Printf.printf "[TEST] PASS %s\\n%!" nom; true',
        '  with exn -> Printf.printf "[TEST] FAIL %s : %s\\n%!" nom (Printexc.to_string exn); false',
        'let _tp_tests = [',
        '  ("q1", fun () -> assert (q1 3 = 6));',
        '  ("q2", fun () -> assert (q2 3 = 9));',
        ']',
        'let () = let ok = List.fold_left (fun acc (n, f) -> _tp_run n f && acc) true _tp_tests in if not ok then exit 1',
      ].join('\n');
      const resIso: Record<string, Uint8Array> = { 'enonce.pdf': strToU8('%PDF-1.4'), 'main.ml': strToU8('let q1 x = 2 * x\n'), 'tests.ml': strToU8(isoTests) };
      const recIso = await install(tpIso, root, 'https://mpi.test/', async u => resIso[u.split('/').pop()!]!);
      const filesIso = await ensureTests(tpIso.tp.tests!, recIso.directory, 'https://mpi.test/');

      // Q2 non définie du tout
      const missingQ2 = await runTpTests(recIso, filesIso);
      assert.equal(missingQ2.total, 2);
      assert.equal(missingQ2.passed, 1);
      assert.equal(missingQ2.results[0].ok, true);
      assert.equal(missingQ2.results[1].ok, false);
      assert.match(missingQ2.results[1].detail ?? '', /Unbound value q2/);

      // Valeur top-level failwith / assert échoué en dehors de q1
      await writeFile(path.join(recIso.directory, 'main.ml'), 'let q1 x = 2 * x\nlet v = failwith "TODO"\nlet () = assert false\n');
      const topExn = await runTpTests(recIso, filesIso);
      assert.equal(topExn.total, 2);
      assert.equal(topExn.passed, 1);
      assert.equal(topExn.results[0].ok, true);
      assert.equal(topExn.results[1].ok, false);

      // Erreur de type dans Q2 : Q1 passe tout de même
      await writeFile(path.join(recIso.directory, 'main.ml'), 'let q1 x = 2 * x\nlet q2 x = x + "non"\n');
      const typeErrQ2 = await runTpTests(recIso, filesIso);
      assert.equal(typeErrQ2.total, 2);
      assert.equal(typeErrQ2.passed, 1);
      assert.equal(typeErrQ2.results[0].ok, true);
      assert.equal(typeErrQ2.results[1].ok, false);
      assert.match(typeErrQ2.error ?? '', /type string/);

      // Boucle infinie dans Q2 : Q1 passe, Q2 échoue par timeout (pas de faux 100 %)
      await writeFile(path.join(recIso.directory, 'main.ml'), 'let q1 x = 2 * x\nlet rec q2 x = q2 x\n');
      const loopQ2 = await runTpTests(recIso, filesIso, { timeoutMs: 800 });
      assert.equal(loopQ2.total, 2);
      assert.equal(loopQ2.passed, 1);
      assert.equal(loopQ2.results[0].ok, true);
      assert.equal(loopQ2.results[1].ok, false);
      assert.match(loopQ2.results[1].detail ?? '', /temps dépassé/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
