import * as vscode from 'vscode';
import * as path from 'node:path';
import { stat, mkdtemp, mkdir, writeFile, rm, cp, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { Runner } from '../../src/runner';
import { contestFromTemplate, exerciseFromTemplate } from '../../src/typst';
import { documentTemplates } from '../../src/authoring';
import { identify } from '../../src/documents';
import { pdfTextPosition, until } from './helpers';
import { copyInputs } from '../../src/copy-inputs';
import { Previews } from '../../src/preview';
import { environment, libraryRoot } from '../../src/environment';
export async function run(api: any, extension: vscode.Extension<any>): Promise<void> {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'mpi-corrections-test-')));
  const project = { root: temporary, name: 'Corrections fictives', scope: vscode.Uri.file(temporary) };
  const runner = new Runner();
  const previews = new Previews({ extensionUri: extension.extensionUri } as vscode.ExtensionContext, async () => undefined);
  const previousMode = process.env.EXERCICES_MODE;
  // La banque fictive n'a pas de clone public voisin ; conserver les packages verrouillés attendus ici.
  process.env.EXERCICES_MODE = 'locked';
  try {
    const root = process.env.MPI_PRIVATE_ROOT!;
    for (const file of ['lib', 'templates', 'scripts', 'justfile', 'flake.nix', 'flake.lock', 'load.typ'])
      await cp(path.join(root, file), path.join(temporary, file), { recursive: true });
    const source = 'corrections/2026/ds/test/copies/exemple.typ';
    await mkdir(path.dirname(path.join(temporary, source)), { recursive: true });
    const template = await readFile(path.join(temporary, 'templates/copie.typ'), 'utf8');
    const comment = 'Commentaire fictif.';
    const document = contestFromTemplate(template, 'Copie fictive').replace('evaluations: (:),', `evaluations: ("1.1": (reponse: "Réponse fictive.", raisonnement: "À corriger.", commentaire: "${comment}", reussite: none),),`);
    assert.equal(identify(document)?.type, 'copie');
    await writeFile(path.join(temporary, source), document);
    await writeFile(path.join(temporary, 'corrections/2026/liste-classe.csv'), 'MPI;Nom;Prénom\n');
    const env = await environment(project);
    assert.ok(env.TYPST_PACKAGE_PATH?.startsWith('/nix/store/'), 'Packages fournis par Nix, sans installation utilisateur');
    const library = await libraryRoot(project);
    assert.ok(library.startsWith('/nix/store/'), 'Vocabulaire issu de la bibliothèque verrouillée');
    assert.ok((await readFile(path.join(library, 'lib/meta.typ'), 'utf8')).includes('chapitres-programme'));
    const exercise = 'chapitres/graphes/exercices/test-prive.typ';
    await mkdir(path.dirname(path.join(temporary, exercise)), { recursive: true });
    await writeFile(path.join(temporary, exercise), exerciseFromTemplate(await readFile(path.join(temporary, 'templates/exercice.typ'), 'utf8'), {
      title: 'Exercice fictif privé', chapters: ['graphes'], algorithms: [], structures: [], languages: [], levels: ['MPI'], difficulty: 2, minutes: 20
    }));
    await runner.run(project, ['c', exercise]);
    for (const variant of ['enonce', 'corrige']) assert.ok((await stat(path.join(temporary, 'build/chapitres/graphes/exercices/test-prive', `test-prive${variant === 'corrige' ? '-cor' : ''}.pdf`))).size > 0);
    vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders!.length, 0,
      { uri: project.scope, name: project.name });
    await until(async () => {
      try { return (await api.revealSheet(source)).source === source; } catch { return false; }
    }, 'Le dépôt de corrections est découvert');
    assert.ok((await documentTemplates(project)).some(template => template.type === 'copie'));
    await runner.run(project, ['c', source]);
    for (const variant of ['enonce', 'corrige'])
      assert.ok((await stat(path.join(temporary, 'build/corrections/2026/ds/test/copies/exemple', variant === 'corrige' ? 'exemple-cor.pdf' : 'exemple.pdf'))).size > 0);
    const notes = (await readFile(path.join(temporary, 'corrections/2026/ds/test/notes.csv'), 'utf8')).replace(/^\uFEFF/, '').trim().split('\n');
    const recap = (await readFile(path.join(temporary, 'corrections/2026/ds/test/recapitulatif.csv'), 'utf8')).replace(/^\uFEFF/, '').trim().split('\n');
    assert.equal(notes.length, 6, 'Une copie et quatre lignes de barème/statistiques');
    assert.deepEqual(notes[1].split(';').slice(0, 3), ['MPI', 'Nom', 'Prénom']);
    assert.equal(notes[1].split(';')[3], '', 'Réponse non évaluée : cellule vide');
    assert.equal(notes[1].split(';').at(-1), '', 'Total incomplet : cellule vide');
    assert.equal(recap.length, 2);
    const effectif = recap[0].split(';').indexOf('effectif');
    assert.ok(effectif >= 0);
    assert.equal(recap[1].split(';')[effectif], '0', 'Aucune copie entièrement corrigée');
    const inputs = await copyInputs(path.join(temporary, source));
    assert.equal(inputs[1], 'notes=' + notes.join('\n') + '\n');
    assert.equal(inputs[3], 'recap=' + recap.join('\n') + '\n');
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(temporary, source)));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(editor.document.uri, new vscode.Range(editor.document.positionAt(0), editor.document.positionAt(editor.document.getText().length)), editor.document.getText().replace(/\bfeuille: "[^"]*"/, `feuille: "${exercise}"`));
    await vscode.workspace.applyEdit(edit);
    await vscode.commands.executeCommand('mpiExercices.currentEnonce');
    assert.equal(api.previewCount(), 1, 'Le bouton ouvre l’énoncé de la copie');
    await vscode.commands.executeCommand('mpiExercices.currentSubject');
    assert.equal(api.previewCount(), 2, 'Le bouton du sujet ouvre un document distinct, même depuis l’aperçu');
    const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('mpiExercices.pdf'));
    await vscode.window.tabGroups.close(tabs);
    const restore = new vscode.WorkspaceEdit();
    restore.replace(editor.document.uri, new vscode.Range(0, 0, editor.document.lineCount, 0), document);
    await vscode.workspace.applyEdit(restore);
    const scanFile = path.join(temporary, 'corrections/2026/ds/test/tmp/usb-images/Exémple.PDF');
    await mkdir(path.dirname(scanFile), { recursive: true });
    await cp(path.join(temporary, 'build/corrections/2026/ds/test/copies/exemple/exemple.pdf'), scanFile);
    await vscode.commands.executeCommand('mpiExercices.currentScan');
    assert.equal(api.previewCount(), 1, 'Le bouton Fichier ouvre l’aperçu de la copie pour afficher son scan');
    const comparison = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('mpiExercices.'));
    assert.equal(comparison.filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('mpiExercices.scan')).length, 0);
    await vscode.window.tabGroups.close(comparison.filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('mpiExercices.pdf')));
    const preview = await previews.open(project, source, 'enonce');
    assert.ok(preview.native);
    const session = preview.sessions.get('enonce')!;
    const pdf = await session.exportPdf();
    const activeCopy = await vscode.window.showTextDocument(editor.document);
    const socket = new WebSocket(`ws://127.0.0.1:${session.port}`);
    try {
      await until(() => socket.readyState === WebSocket.OPEN, 'Connexion au rendu de la copie');
      for (const [field, value] of [['commentaire', comment], ['reponse', 'Réponse fictive.']]) {
        const position = await pdfTextPosition(pdf, value);
        const offset = editor.document.getText().indexOf(`${field}: "`);
        const expected = editor.document.positionAt(offset);
        activeCopy.selection = new vscode.Selection(10, 2, 10, 2);
        preview.panel.reveal(preview.panel.viewColumn);
        await until(() => preview.panel.active, 'L’aperçu de la copie a le focus');
        socket.send(`src-point ${JSON.stringify(position)}`);
        await until(() => !preview.panel.active && vscode.window.activeTextEditor?.document === editor.document, 'Le clic revient à la copie');
        assert.ok(vscode.window.activeTextEditor!.selection.start.isEqual(expected), `Le clic rejoint le champ ${field}`);
      }
    } finally { socket.close(); }
    // Cliquer le vrai bouton du lecteur, sans dépendre d'une copie nominative.
    let pages = 0;
    let layout: { full: number; preview: number; scan: number; restored: number; before: number; after: number; gutter: number; scrollable: boolean; keptCanvas: boolean } | undefined;
    const errors: string[] = [];
    const scanListener = preview.panel.webview.onDidReceiveMessage(message => {
      if (message.type === 'scanLayoutTest') layout = message;
      if (message.type === 'clientError') errors.push(message.error);
      if (message.type !== 'scanEvent') return;
      if (message.message.type === 'pageProgress') pages = message.message.total;
      if (message.message.type === 'pdfError') errors.push(message.message.error);
    });
    const html = preview.panel.webview.html;
    const nonce = /<script nonce="([^"]+)"/.exec(html)![1];
    preview.panel.webview.html = html.replace('</head>', '<style>#scan-viewers { max-height: 80px; scrollbar-width: auto; } #scan-viewers::-webkit-scrollbar { width: 18px; }</style></head>')
      .replace('<script nonce=', `<script nonce="${nonce}">
      const testApi = acquireVsCodeApi();
      const button = document.getElementById('scan');
      const main = document.getElementById('viewers');
      const pane = document.getElementById('scan-pane');
      const host = document.getElementById('scan-viewers');
      let full, before, canvas;
      window.acquireVsCodeApi = () => ({ ...testApi, postMessage(message) {
        const type = message.type === 'scanEvent' ? message.message.type : undefined;
        if (type === 'ready') before = host.clientWidth;
        if (type === 'pdfReady' && !canvas) {
          canvas = host.querySelector('canvas');
          const preview = main.offsetWidth;
          const scan = pane.offsetWidth;
          const after = host.clientWidth;
          const gutter = host.offsetWidth - after;
          const scrollable = host.scrollHeight > host.clientHeight;
          const observer = new MutationObserver(() => {
            if (!pane.hidden) return;
            observer.disconnect();
            const restored = main.offsetWidth;
            const reopen = new MutationObserver(() => {
              if (pane.hidden) return;
              reopen.disconnect();
              testApi.postMessage({ type: 'scanLayoutTest', full, preview, scan, restored, before, after, gutter, scrollable, keptCanvas: canvas.isConnected });
            });
            reopen.observe(pane, { attributes: true, attributeFilter: ['hidden'] });
            button.click();
          });
          observer.observe(pane, { attributes: true, attributeFilter: ['hidden'] });
          button.click();
        }
        testApi.postMessage(message);
      } });
      window.addEventListener('message', ({ data }) => {
        if (data?.type !== 'show' || full !== undefined) return;
        setTimeout(() => {
          if (full !== undefined || button.hidden) return;
          full = main.offsetWidth;
          button.click();
        }, 0);
      });
    </script><script nonce=`);
    await until(() => { assert.deepEqual(errors, []); return pages > 0 && !!layout; }, 'Le scan est rendu, paginé, masqué et réaffiché dans le lecteur');
    assert.ok(Math.abs(layout!.preview - layout!.scan) <= 1, 'L’aperçu et le scan ont la même largeur');
    assert.ok(Math.abs(layout!.preview + layout!.scan - layout!.full) <= 1, 'Les deux documents occupent toute la largeur du lecteur');
    assert.equal(layout!.restored, layout!.full, 'Masquer le scan redonne toute la largeur à l’aperçu');
    assert.ok(layout!.keptCanvas, 'Réafficher le scan conserve le rendu');
    assert.ok(layout!.scrollable && layout!.gutter > 0, 'Le scan déborde et la barre de défilement occupe de la place');
    assert.equal(layout!.after, layout!.before, 'La barre de défilement ne change pas la largeur du rendu');
    scanListener.dispose();
    const initial = preview.sessions.get('enonce');
    await writeFile(path.join(temporary, 'corrections/2026/ds/test/notes.csv'), notes.join('\n') + '\n');
    await until(() => preview.sessions.get('enonce') !== initial && !!preview.sessions.get('enonce'), 'Statistiques CSV rechargées dans Tinymist');
    const completeCopy = 'corrections/2026/ds/test/copies/complete.typ';
    await writeFile(path.join(temporary, completeCopy), template);
    const bilanSource = 'corrections/2026/ds/test/bilan.typ';
    await writeFile(path.join(temporary, bilanSource), `#import "/lib/bilan.typ": bilan\n#let devoir = (titre: "DS test", date: none, sujet: none, notation: (moyenne: 12.5, ecart-type: 3.5))\n#metadata(devoir) <devoir-configuration>\n#if sys.inputs.at("configuration", default: "false") != "true" [\n  #import "copies/complete.typ" as c1\n  #bilan((c1,), devoir: devoir)\n]\n`);
    const bilanPreview = await previews.open(project, bilanSource, 'enonce');
    assert.ok(bilanPreview.native && bilanPreview.documentType === 'bilan');
    const bilanPdf = await bilanPreview.sessions.get('enonce')!.exportPdf();
    assert.ok(bilanPdf.length > 0 && Buffer.from(bilanPdf).subarray(0, 5).toString() === '%PDF-', 'Le bilan se compile et s’exporte en PDF via F5');
    bilanPreview.panel.dispose();
    console.log('Corrections : découverte, modèle, notes, exports, bilan et scan voisin rendu avec pagination vérifiés.');
  } finally {
    if (previousMode === undefined) delete process.env.EXERCICES_MODE;
    else process.env.EXERCICES_MODE = previousMode;
    runner.dispose();
    previews.dispose();
    const index = vscode.workspace.workspaceFolders?.findIndex(folder => folder.uri.fsPath === temporary) ?? -1;
    if (index >= 0) vscode.workspace.updateWorkspaceFolders(index, 1);
    await rm(temporary, { recursive: true, force: true });
  }
}
