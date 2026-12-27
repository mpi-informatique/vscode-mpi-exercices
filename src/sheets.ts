import * as vscode from 'vscode';
import * as path from 'node:path';
import { realpath } from 'node:fs/promises';
import { Bank } from './runner';
import { Exercise, safeSource, shortenTitle } from './core';
import { identify } from './documents';
import { editSheet, sheetList, sourceMetadata } from './sheet-model';
import { readText } from './files';

export interface SheetMember {
  bank: Bank; source: string; title: string; ex?: Exercise;
  sheet: string; index: number; snapshot: string;
}
export class Sheets implements vscode.Disposable {
  readonly changed = new vscode.EventEmitter<void>();
  current?: { bank: Bank; source: string };
  selected?: { bank: Bank; source: string };
  get target() { return this.selected ?? this.current; }
  locate(uri: vscode.Uri) {
    const bank = this.banks().find(bank => uri.scheme === 'file' && uri.fsPath.startsWith(bank.root + path.sep));
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
    const source = bank && path.relative(bank.root, uri.fsPath).split(path.sep).join('/');
    return bank && source && document && identify(document.getText(), source)?.kind === 'document' ? { bank, source } : undefined;
  }
  private subscriptions: vscode.Disposable[];
  constructor(private banks: () => Bank[], private exercises: () => { bank: Bank; ex: Exercise }[]) {
    const track = (document?: vscode.TextDocument) => {
      if (!document || document.uri.scheme !== 'file') return;
      const location = this.locate(document.uri);
      if (location) this.current = location;
    };
    this.subscriptions = [vscode.window.onDidChangeActiveTextEditor(editor => track(editor?.document)),
      vscode.workspace.onDidChangeTextDocument(event => { if (this.locate(event.document.uri)) this.changed.fire(); })];
  }
  remember(): void {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const location = uri && this.locate(uri);
    if (location) this.current = location;
  }
  async members(bank: Bank, source: string): Promise<SheetMember[]> {
    const snapshot = await readText(vscode.Uri.file(path.join(bank.root, source)));
    const list = sheetList(snapshot, source);
    return Promise.all(list.entries.map(async (entry, index) => {
      safeSource(entry.source);
      const ex = this.exercises().find(item => item.bank.root === bank.root && item.ex.fichier === entry.source)?.ex;
      let title = ex?.titre;
      if (!title) { try { title = sourceMetadata(await readText(vscode.Uri.file(path.join(bank.root, entry.source))), entry.source).titre; } catch { title = path.basename(entry.source, '.typ'); } }
      return { bank, source: entry.source, title, ex, sheet: source, index, snapshot };
    }));
  }
  async change(member: SheetMember, direction?: number): Promise<void> {
    await this.modify(member.bank, member.sheet, { index: member.index, direction }, member.snapshot);
  }
  async add(bank: Bank, source: string, sheet: string): Promise<void> {
    safeSource(source);
    const text = await readText(vscode.Uri.file(path.join(bank.root, source)));
    if (identify(text, source)?.kind !== 'exercice') throw new Error('Choisissez un exercice à ajouter.');
    await this.modify(bank, sheet, { add: source });
  }
  private async modify(bank: Bank, sheet: string, operation: Parameters<typeof editSheet>[2], snapshot?: string): Promise<void> {
    safeSource(sheet);
    if (!(await realpath(path.join(bank.root, sheet))).startsWith(bank.root + path.sep)) throw new Error('La feuille doit rester dans la banque.');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(bank.root, sheet)));
    const text = doc.getText();
    if (identify(text, sheet)?.kind !== 'document') throw new Error('Choisissez un document utilisant feuille.with(...).');
    if (snapshot !== undefined && snapshot !== text) throw new Error('La feuille a changé ; recommencez depuis la vue actualisée.');
    const result = editSheet(text, sheet, operation);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), result);
    if (!await vscode.workspace.applyEdit(edit)) throw new Error('Modification de la feuille impossible.');
    if (!await doc.save()) throw new Error('La feuille a été modifiée mais son enregistrement a échoué.');
    this.current = { bank, source: sheet };
    this.changed.fire();
  }
  dispose(): void { this.changed.dispose(); for (const sub of this.subscriptions) sub.dispose(); }
}

export function memberItem(member: SheetMember): vscode.TreeItem {
  const item = new vscode.TreeItem(`${member.index + 1}. ${shortenTitle(member.title, 30)}`);
  item.id = `${member.bank.root}/${member.sheet}:${member.index}`;
  item.contextValue = 'sheetMember';
  item.resourceUri = vscode.Uri.file(path.join(member.bank.root, member.source));
  const color = member.ex
    ? (member.ex.difficulte <= 2 ? 'charts.green' : member.ex.difficulte === 3 ? 'charts.yellow' : 'charts.red')
    : 'charts.blue';
  item.iconPath = new vscode.ThemeIcon(member.ex?.concours ? 'mortar-board' : 'file-code', new vscode.ThemeColor(color));
  item.tooltip = `${member.title}\n${member.source}`;
  item.command = { command: 'mpiExercices.source', title: 'Ouvrir l’exercice', arguments: [member] };
  return item;
}
