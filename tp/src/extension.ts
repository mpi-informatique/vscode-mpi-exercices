import * as vscode from 'vscode';
import * as path from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  parseCatalogue, parseCatalogChapters, parseCourse, parsePublishedIds, canCorrect, contestLabel, displayTitle, facetValues,
  facets, formatCourseTpTitle, formatFilters, formatScore, formatTestTerminal, hasActiveFilters, isTpFeasible, labels, matchesTp, searchTp, seenChapters, shortenTitle, terminalHint, usesMpiLib,
  type Tp, type CourseEntry, type Filters, type TestSummary,
} from './core';
import { download, install, listStarted, correctedCode, ensureTests, removeStarted, saveTestSummary, type Started } from './storage';
import { hasMpiLib, hasOpam, runTpTests } from './runner';
import { Previews } from './preview';

type Section = 'started' | 'course' | 'all';
interface Item extends vscode.TreeItem { tp?: Tp; record?: Started }

export async function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('TP MPI');
  const previews = new Previews(context);
  const terminals = new Map<string, vscode.Terminal>();
  const testTerminals = new Map<string, { terminal: vscode.Terminal; write: (text: string) => void }>();
  const mpiLibPrompted = new Set<string>();
  const change = new vscode.EventEmitter<void>();
  const decorationsChanged = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  context.subscriptions.push(
    output, previews, change, decorationsChanged,
    vscode.window.registerFileDecorationProvider({
      onDidChangeFileDecorations: decorationsChanged.event,
      provideFileDecoration(uri) {
        if (uri.scheme !== 'mpi-tp') return undefined;
        const id = uri.path.replace(/^\/+/, '');
        const record = started.find(item => item.tp.id === id);
        const summary = record?.testSummary;
        if (summary) {
          if (summary.error && !summary.total) return { color: new vscode.ThemeColor('testing.iconFailed'), tooltip: 'Erreur lors des tests' };
          if (summary.total > 0 && summary.passed === summary.total) return { color: new vscode.ThemeColor('testing.iconPassed'), tooltip: 'Tous les tests réussis' };
          if (summary.total > 0 && summary.passed === 0) return { color: new vscode.ThemeColor('testing.iconFailed'), tooltip: 'Aucun test réussi' };
          if (summary.total > 0) return { color: new vscode.ThemeColor('list.warningForeground'), tooltip: `${summary.passed}/${summary.total} tests réussis` };
        }
        if (id === latestCourseId()) return { color: new vscode.ThemeColor('charts.blue'), tooltip: 'Dernier TP du cours' };
        return undefined;
      },
    }),
    vscode.window.onDidCloseTerminal(closed => {
      for (const [dir, term] of terminals) if (term === closed) terminals.delete(dir);
      for (const [dir, entry] of testTerminals) if (entry.terminal === closed) testTerminals.delete(dir);
    }),
    new vscode.Disposable(() => {
      for (const term of terminals.values()) term.dispose();
      for (const entry of testTerminals.values()) entry.terminal.dispose();
      terminals.clear();
      testTerminals.clear();
    }),
  );
  let entries: Tp[] = [];
  let catalogChapters = new Map<string, string[]>();
  let course: CourseEntry[] | undefined;
  let publishedIds: Set<string> | undefined;
  let onlySeen: boolean = context.workspaceState.get<boolean>('onlySeen', true);
  let started: Started[] = [];
  let filters: Filters = context.workspaceState.get<Filters>('filters', {});
  let recent: string[] = context.workspaceState.get<string[]>('recentTps', []);
  let active: Started | undefined;
  let loading: Promise<void> | undefined;
  const views: vscode.TreeView<Item>[] = [];
  const config = () => vscode.workspace.getConfiguration('mpiTp');
  const site = () => config().get<string>('siteUrl')!;
  const root = () => path.resolve(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? context.globalStorageUri.fsPath, config().get<string>('directory', 'tp'));
  const permitted = (tp: Tp) => canCorrect(tp, course);
  const report = (error: unknown) => { output.appendLine(String(error)); void vscode.window.showErrorMessage(String(error)); };
  const current = (id: string) => entries.find(tp => tp.id === id) ?? started.find(record => record.tp.id === id)?.tp;
  const trackRecent = (id: string) => {
    recent = [id, ...recent.filter(item => item !== id)].slice(0, 100);
    void context.workspaceState.update('recentTps', recent);
  };
  const trackEditor = (editor: vscode.TextEditor | undefined) => {
    const file = editor?.document.uri.scheme === 'file' ? editor.document.uri.fsPath : undefined;
    if (!file) return;
    const match = started.find(record => {
      const prefix = record.directory.endsWith(path.sep) ? record.directory : record.directory + path.sep;
      return file === record.directory || file.startsWith(prefix);
    });
    if (match) trackRecent(match.tp.id);
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(trackEditor));
  const itemDescription = (tp: Tp, record?: Started) => [record ? formatScore(record.testSummary) : undefined, tp.concours?.nom, tp.langages.join(', ')].filter(Boolean).join(' · ');
  const testTooltip = (summary?: TestSummary): string | undefined => {
    if (!summary) return undefined;
    if (summary.error && !summary.total) return `Tests : erreur\n${summary.error.split(/\r?\n/)[0]}`;
    const header = `Tests : ${summary.passed}/${summary.total} (${formatScore(summary)})`;
    return [header, ...summary.results.map(r => `${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` : ${r.detail}` : ''}`)].join('\n');
  };
  const tpTests = (tp: Tp, record?: Started) => (current(tp.id)?.tp.tests ?? tp.tp.tests ?? record?.tp.tp.tests);
  const courseList = () => (course ?? []).map((entry, index) => ({ entry, index, tp: entries.find(tp => tp.id === entry.id) }));
  const latestCourseId = () => courseList().filter(({ tp }) => tp).at(-1)?.tp?.id;
  const tpIcon = (tp: Tp, record?: Started): vscode.ThemeIcon => {
    const summary = record?.testSummary;
    if (summary) {
      if (summary.error && !summary.total) return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
      if (summary.total > 0 && summary.passed === summary.total) return new vscode.ThemeIcon('edit', new vscode.ThemeColor('testing.iconPassed'));
      if (summary.total > 0 && summary.passed === 0) return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
      if (summary.total > 0) return new vscode.ThemeIcon('edit', new vscode.ThemeColor('list.warningForeground'));
    }
    const isLatest = tp.id === latestCourseId();
    if (record) return new vscode.ThemeIcon('edit', isLatest ? new vscode.ThemeColor('charts.blue') : undefined);
    return isLatest ? new vscode.ThemeIcon('star-full', new vscode.ThemeColor('charts.blue')) : new vscode.ThemeIcon('file-code');
  };
  const asItem = (tp: Tp, record?: Started): Item => {
    const title = displayTitle(tp, course);
    const testable = Boolean(tpTests(tp, record)?.length);
    const isLatest = tp.id === latestCourseId();
    return { label: shortenTitle(title), description: itemDescription(tp, record), tooltip: [title, isLatest && 'Dernier TP du cours', contestLabel(tp.concours), testTooltip(record?.testSummary), ...tp.chapitres, record?.directory].filter(Boolean).join('\n'),
      id: tp.id, tp, record, resourceUri: vscode.Uri.from({ scheme: 'mpi-tp', path: `/${tp.id}` }),
      contextValue: record ? (testable ? 'tpStartedTestable' : 'tpStarted') : 'tp',
      iconPath: tpIcon(tp, record),
      command: { command: 'mpiTp.open', title: 'Ouvrir le TP', arguments: [tp.id] } };
  };
  const otherList = () => {
    const courseIds = new Set((course ?? []).map(entry => entry.id));
    return entries.filter(tp => !courseIds.has(tp.id));
  };
  const seen = () => seenChapters(publishedIds, catalogChapters);
  const visibleOthers = () => {
    const all = otherList();
    if (!onlySeen) return all;
    const s = seen();
    return all.filter(tp => isTpFeasible(tp, s));
  };
  const updateViews = () => {
    const filtering = hasActiveFilters(filters);
    const summary = formatFilters(filters) || undefined;
    const courseAll = courseList();
    const courseVisible = filtering ? courseAll.filter(({ tp }) => tp && matchesTp(tp, '', filters, course)) : courseAll;
    const othersAll = otherList();
    const othersFeasible = visibleOthers();
    const othersVisible = othersFeasible.filter(tp => matchesTp(tp, '', filters, course));
    const seenFiltered = onlySeen && othersFeasible.length < othersAll.length;
    if (views[1]) {
      views[1].description = courseAll.length ? (filtering ? `${courseVisible.length} / ${courseAll.length}` : undefined) : undefined;
      views[1].message = summary;
    }
    if (views[2]) {
      views[2].description = othersAll.length && (filtering || seenFiltered) ? `${othersVisible.length} / ${othersAll.length}` : undefined;
      views[2].message = [seenFiltered && 'Chapitres vus dans le cours', summary].filter(Boolean).join(' · ') || undefined;
    }
    void vscode.commands.executeCommand('setContext', 'mpiTp.searchActive', filtering);
    void vscode.commands.executeCommand('setContext', 'mpiTp.onlySeen', onlySeen);
    void context.workspaceState.update('filters', filters);
    void context.workspaceState.update('onlySeen', onlySeen);
    decorationsChanged.fire(undefined);
    change.fire();
  };
  for (const section of ['started', 'course', 'all'] as Section[]) {
    const provider: vscode.TreeDataProvider<Item> = {
      onDidChangeTreeData: change.event,
      getTreeItem: item => item,
      getChildren: () => {
        const filtering = hasActiveFilters(filters);
        const startedIds = new Set(started.map(record => record.tp.id));
        let items: Item[];
        if (section === 'started') items = started.map(record => asItem(current(record.tp.id)!, record));
        else if (section === 'course') items = courseList()
          .filter(({ tp }) => !filtering || (tp && matchesTp(tp, '', filters, course)))
          .map(({ entry, index, tp }) => {
            if (tp) return asItem(tp, started.find(record => record.tp.id === tp.id));
            const full = formatCourseTpTitle(entry.title ?? entry.id, index + 1);
            return { label: shortenTitle(full), tooltip: full, description: 'Absent du catalogue publié', iconPath: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')) };
          });
        else items = searchTp(visibleOthers(), '', startedIds, filters, course).map(tp => asItem(tp, started.find(record => record.tp.id === tp.id)));
        return items.length ? items : [{ label: section === 'started' ? 'Aucun TP commencé' : filtering ? 'Aucun TP correspondant aux filtres' : section === 'course' ? 'Aucun TP publié dans le cours' : onlySeen ? 'Aucun autre TP faisable avec les chapitres vus' : 'Aucun autre TP' }];
      },
    };
    const view = vscode.window.createTreeView(`mpiTp.${section}`, { treeDataProvider: provider, showCollapseAll: false });
    views.push(view); context.subscriptions.push(view);
  }
  async function refresh() {
    if (loading) return loading;
    loading = (async () => {
      started = await listStarted(root());
      trackEditor(vscode.window.activeTextEditor);
      updateViews();
      const results = await Promise.allSettled([
        download(new URL('banque/catalogue.json', site().replace(/\/?$/, '/')).href).then(bytes => {
          const text = Buffer.from(bytes).toString('utf8');
          return { entries: parseCatalogue(text), chapters: parseCatalogChapters(text) };
        }),
        download(config().get<string>('courseMenuUrl')!).then(bytes => {
          const text = Buffer.from(bytes).toString('utf8');
          return { course: parseCourse(text), publishedIds: parsePublishedIds(text) };
        }),
      ]);
      if (results[0].status === 'fulfilled') {
        entries = results[0].value.entries;
        catalogChapters = results[0].value.chapters;
        await context.globalState.update('catalogue', entries);
        await context.globalState.update('catalogChapters', Object.fromEntries(catalogChapters));
      } else {
        entries = parseCatalogue(JSON.stringify(context.globalState.get<Tp[]>('catalogue', []).map(tp => ({ ...tp, type: 'tp' }))));
        catalogChapters = new Map(Object.entries(context.globalState.get<Record<string, string[]>>('catalogChapters', {})));
        report(`Catalogue indisponible ; les TP téléchargés restent accessibles. ${results[0].reason}`);
      }
      if (results[1].status === 'fulfilled') {
        course = results[1].value.course;
        publishedIds = results[1].value.publishedIds;
      } else {
        course = undefined;
        publishedIds = undefined;
        report(`Menu du cours indisponible : corrigés désactivés. ${results[1].reason}`);
      }
      previews.revalidate();
      updateViews();
    })().finally(() => { loading = undefined; });
    return loading;
  }
  function openTerminal(record: Started, tp: Tp) {
    let terminal = terminals.get(record.directory);
    if (!terminal) {
      terminal = vscode.window.createTerminal({
        name: shortenTitle(displayTitle(tp, course), 26),
        cwd: record.directory,
        message: terminalHint(tp),
      });
      terminals.set(record.directory, terminal);
    }
    terminal.show(true);
  }
  function showTestTerminal(record: Started, title: string, text: string) {
    let entry = testTerminals.get(record.directory);
    if (!entry) {
      const writeEmitter = new vscode.EventEmitter<string>();
      let opened = false;
      let pending = '';
      const pty: vscode.Pseudoterminal = {
        onDidWrite: writeEmitter.event,
        open: () => { opened = true; if (pending) writeEmitter.fire(pending); },
        close: () => { writeEmitter.dispose(); },
      };
      const parent = terminals.get(record.directory);
      const terminal = vscode.window.createTerminal({
        name: `Tests · ${shortenTitle(title, 20)}`,
        pty,
        location: parent ? { parentTerminal: parent } : undefined,
      });
      entry = {
        terminal,
        write: (content: string) => {
          pending = `\x1b[2J\x1b[3J\x1b[H${content}`;
          if (opened) writeEmitter.fire(pending);
        },
      };
      testTerminals.set(record.directory, entry);
    }
    entry.write(text);
    entry.terminal.show(true);
  }
  function installMpiLib(cwd: string) {
    const terminal = vscode.window.createTerminal({ name: 'Installation mpi-informatique', cwd });
    terminal.show(false);
    terminal.sendText("opam pin add mpi-informatique 'git+https://github.com/mpi-informatique/lib.git#main' -y && opam install ocamlfind -y", true);
  }
  async function promptMpiLibIfNeeded(record: Started, force = false) {
    if (!force && mpiLibPrompted.has(record.tp.id)) return;
    mpiLibPrompted.add(record.tp.id);
    if (await hasMpiLib(record.directory)) return;
    if (await hasOpam(record.directory)) {
      const choice = await vscode.window.showWarningMessage(
        'La bibliothèque OCaml « mpi-informatique » est requise pour ce TP.',
        'Installer via opam',
      );
      if (choice === 'Installer via opam') installMpiLib(record.directory);
    } else {
      void vscode.window.showWarningMessage(
        "La bibliothèque OCaml « mpi-informatique » est requise pour ce TP. Installez opam puis exécutez : opam pin add mpi-informatique 'git+https://github.com/mpi-informatique/lib.git#main'",
      );
    }
  }
  async function openSkeleton(record: Started) {
    const uri = vscode.Uri.file(path.join(record.directory, record.tp.tp.ouvrir));
    await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.One, preview: false });
  }
  // Sérialiser les ouvertures et suppressions : pas de course sur le dossier du TP.
  let queue = Promise.resolve();
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const run = queue.catch(() => undefined).then(action);
    queue = run.then(() => undefined, () => undefined);
    return run;
  };
  async function open(id?: string) {
    if (!id) { await search(); return; }
    await loading;
    const tp = current(id);
    if (!tp) throw new Error(`TP inconnu : ${id}`);
    let record = started.find(record => record.tp.id === id);
    if (!record) record = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Préparation : ${displayTitle(tp, course)}` }, () => install(tp, root(), site()));
    started = await listStarted(root()); active = record; trackRecent(id); updateViews();
    await openSkeleton(record);
    previews.open(record, { ...tp, titre: displayTitle(tp, course) }, () => permitted(current(id) ?? tp), site(), () => openSkeleton(record!));
    openTerminal(record, tp);
    if (record.tp.tp.ouvrir.endsWith('.ml')) {
      void readFile(path.join(record.directory, record.tp.tp.ouvrir), 'utf8')
        .then(code => { if (usesMpiLib(code)) return promptMpiLibIfNeeded(record!); })
        .catch(() => undefined);
    }
  }
  async function remove(target?: string | Item) {
    await loading;
    started = await listStarted(root());
    let record: Started | undefined;
    if (typeof target === 'string') record = started.find(item => item.tp.id === target);
    else if (target) record = target.record ?? started.find(item => item.tp.id === target.tp?.id);
    else {
      if (!started.length) { void vscode.window.showInformationMessage('Aucun TP commencé à supprimer.'); return false; }
      const picked = await vscode.window.showQuickPick(
        started.map(item => {
          const tp = current(item.tp.id) ?? item.tp;
          return { label: displayTitle(tp, course), description: itemDescription(tp), detail: item.directory, item };
        }),
        { title: 'Supprimer un TP commencé', placeHolder: 'Choisir le TP commencé à supprimer' },
      );
      record = picked?.item;
    }
    if (!record) return false;
    const tp = current(record.tp.id) ?? record.tp;
    const title = displayTitle(tp, course);
    const answer = await vscode.window.showWarningMessage(
      `Supprimer le TP « ${title} » ?`,
      { modal: true, detail: `Le dossier ${record.directory} et tous les fichiers qu'il contient seront définitivement supprimés.` },
      'Supprimer',
    );
    if (answer !== 'Supprimer') return false;
    previews.close(record.directory);
    terminals.get(record.directory)?.dispose();
    terminals.delete(record.directory);
    testTerminals.get(record.directory)?.terminal.dispose();
    testTerminals.delete(record.directory);
    const prefix = record.directory.endsWith(path.sep) ? record.directory : record.directory + path.sep;
    const tabsToClose = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
      !tab.isDirty && tab.input instanceof vscode.TabInputText && (tab.input.uri.fsPath === record!.directory || tab.input.uri.fsPath.startsWith(prefix)),
    );
    if (tabsToClose.length) await vscode.window.tabGroups.close(tabsToClose, true);
    await removeStarted(record.tp.id, root());
    if (active?.directory === record.directory) active = undefined;
    started = await listStarted(root());
    updateViews();
    return true;
  }
  const openedTpIds = () => {
    const files = vscode.window.tabGroups.all.flatMap(group => group.tabs.flatMap(tab => {
      const input = tab.input;
      return input instanceof vscode.TabInputText ? [input.uri.fsPath]
        : input instanceof vscode.TabInputTextDiff ? [input.modified.fsPath] : [];
    }));
    const ids = new Set<string>();
    for (const record of started) {
      const prefix = record.directory.endsWith(path.sep) ? record.directory : record.directory + path.sep;
      if (files.some(file => file === record.directory || file.startsWith(prefix))) ids.add(record.tp.id);
    }
    return ids;
  };
  async function search() {
    await loading;
    const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { tp: Tp }>();
    const summary = formatFilters(filters);
    picker.title = summary ? `Rechercher un TP (${summary})` : 'Rechercher un TP';
    picker.placeholder = 'Titre, chemin, concours, chapitre, langage… Entrée : ouvrir le TP sélectionné.';
    (picker as typeof picker & { sortByLabel: boolean }).sortByLabel = false;
    const update = () => {
      const startedIds = new Set(started.map(record => record.tp.id));
      const courseIds = new Set((course ?? []).map(entry => entry.id));
      const openedIds = openedTpIds();
      const s = onlySeen ? seen() : undefined;
      const pool = onlySeen
        ? entries.filter(tp => startedIds.has(tp.id) || courseIds.has(tp.id) || isTpFeasible(tp, s))
        : entries;
      picker.items = searchTp(pool, picker.value, startedIds, filters, course, openedIds, recent).map(tp => ({
        label: displayTitle(tp, course),
        description: [startedIds.has(tp.id) && 'Commencé', tp.fichier].filter(Boolean).join(' · '),
        detail: [contestLabel(tp.concours), tp.difficulte && `${tp.difficulte}/5`, tp.niveaux.join(', '), tp.langages.join(', '), tp.chapitres.join(', ')].filter(Boolean).join(' · '),
        tp,
        alwaysShow: true,
      }));
      picker.activeItems = picker.items.slice(0, 1);
    };
    const subscriptions = [picker.onDidChangeValue(update), change.event(update), picker.onDidAccept(() => {
      const tp = (picker.selectedItems[0] ?? picker.activeItems[0])?.tp;
      if (tp) { picker.hide(); void vscode.commands.executeCommand('mpiTp.open', tp.id); }
    }), picker.onDidHide(() => { for (const sub of subscriptions) sub.dispose(); picker.dispose(); })];
    update(); picker.show();
  }
  async function chooseFilter() {
    await loading;
    const options = [
      ...facets
        .filter(key => facetValues(entries, key).length > 0 || Boolean(filters[key]))
        .map(key => ({ label: labels[key], description: filters[key] ?? 'Tous', key })),
      { label: 'Difficulté maximale', description: String(filters.difficulteMax ?? 'Toutes'), key: 'difficulteMax' as const },
    ];
    const chosen = await vscode.window.showQuickPick(options, { title: 'Filtrer les TP' });
    if (!chosen) return;
    const key = chosen.key;
    const values = key === 'difficulteMax' ? ['1', '2', '3', '4', '5'] : facetValues(entries, key);
    const value = await vscode.window.showQuickPick(
      [{ label: 'Tous / toutes', value: '' }, ...values.map(v => ({ label: v, value: v }))],
      { title: chosen.label },
    );
    if (!value) return;
    if (!value.value) delete filters[key];
    else if (key === 'difficulteMax') filters.difficulteMax = +value.value;
    else filters[key] = value.value;
    updateViews();
  }
  async function runTestsFor(target?: string | Item): Promise<TestSummary | undefined> {
    await loading;
    started = await listStarted(root());
    let record: Started | undefined;
    if (typeof target === 'string') record = started.find(item => item.tp.id === target);
    else if (target) record = target.record ?? started.find(item => item.tp.id === target.tp?.id);
    else if (active && tpTests(active.tp, active)?.length) record = started.find(item => item.tp.id === active!.tp.id);
    else {
      const testable = started.filter(item => tpTests(item.tp, item)?.length);
      if (!testable.length) { void vscode.window.showInformationMessage('Aucun TP commencé ne dispose de tests automatiques.'); return undefined; }
      const picked = await vscode.window.showQuickPick(
        testable.map(item => {
          const tp = current(item.tp.id) ?? item.tp;
          return { label: displayTitle(tp, course), description: itemDescription(tp, item), detail: item.directory, item };
        }),
        { title: 'Tester un TP commencé', placeHolder: 'Choisir le TP à tester' },
      );
      record = picked?.item;
    }
    if (!record) return undefined;
    const tp = current(record.tp.id) ?? record.tp;
    const files = tpTests(tp, record);
    if (!files?.length) throw new Error('Ce TP ne propose pas de tests automatiques.');
    const prefix = record.directory.endsWith(path.sep) ? record.directory : record.directory + path.sep;
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.isDirty && doc.uri.scheme === 'file' && (doc.uri.fsPath === record.directory || doc.uri.fsPath.startsWith(prefix))) {
        await doc.save();
      }
    }
    const title = displayTitle(tp, course);
    let summary: TestSummary;
    try {
      summary = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Tests : ${shortenTitle(title, 30)}` },
        async () => {
          const localTests = await ensureTests(files, record!.directory, site());
          return runTpTests(record!, localTests);
        },
      );
    } catch (error) {
      summary = { passed: 0, total: 0, results: [], error: error instanceof Error ? error.message : String(error) };
    }
    await saveTestSummary(record.directory, summary);
    started = await listStarted(root());
    updateViews();

    showTestTerminal(record, title, formatTestTerminal(title, summary));
    if (summary.error?.includes('Unbound module Mpi')) {
      void promptMpiLibIfNeeded(record, true);
    }
    output.appendLine(`\n=== Tests : ${title} ===`);
    if (summary.warnings) output.appendLine(summary.warnings);
    if (summary.error && !summary.total) {
      output.appendLine(summary.error);
    } else {
      for (const r of summary.results) output.appendLine(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` : ${r.detail}` : ''}`);
      if (summary.error) output.appendLine(summary.error);
    }
    return summary;
  }
  const register = (name: string, action: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(`mpiTp.${name}`, (...args) => Promise.resolve().then(() => action(...args)).catch(report)));
  register('refresh', refresh);
  register('open', (id?: string) => serialize(() => open(id)));
  register('remove', (target?: string | Item) => serialize(() => remove(target)));
  register('test', (target?: string | Item) => serialize(() => runTestsFor(target)));
  register('search', search);
  register('filters', chooseFilter);
  register('resetSearch', () => { filters = {}; updateViews(); });
  register('showAllTps', () => { onlySeen = false; updateViews(); });
  register('showSeenOnly', () => { onlySeen = true; updateViews(); });
  register('toggleSeen', () => { onlySeen = !onlySeen; updateViews(); });
  register('installMpiLib', () => installMpiLib(active?.directory ?? root()));
  register('correction', async () => {
    if (!active) throw new Error('Ouvrir un TP au préalable.');
    const tp = current(active.tp.id)!;
    if (!permitted(tp)) throw new Error('Corrigé non publié pour ce TP.');
    if (!tp.tp.corrige.length) throw new Error('Ce TP ne propose pas de code corrigé.');
    let files: string[];
    try { await readFile(path.join(active.directory, '.mpi/corrige', tp.tp.corrige[0].chemin)); files = tp.tp.corrige.map(file => path.join(active!.directory, '.mpi/corrige', file.chemin)); }
    catch { files = await correctedCode(tp.tp.corrige, active.directory, site()); }
    const file = files.length === 1 ? files[0] : (await vscode.window.showQuickPick(files.map(file => ({ label: path.basename(file), file }))))?.file;
    if (file) await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: vscode.ViewColumn.One, preview: false });
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('mpiTp')) { previews.dispose(); void refresh().catch(report); } }));
  await refresh();
  return { refresh, previewStatus: previews.status, open: (id: string) => vscode.commands.executeCommand('mpiTp.open', id), get entries() { return entries; }, get started() { return started; }, get course() { return course; } };
}
