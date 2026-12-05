import * as vscode from 'vscode';
import * as path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { Bank } from './runner';
import { safeSource } from './core';
import { mask } from './typst';
import { technicalFolders } from './documents';

export interface Location { bank: Bank; source: string }

/** Lit un fichier sans ouvrir un TextDocument (évite les notifications didOpen au LSP). */
export async function readText(uri: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
  return open ? open.getText() : readFile(uri.fsPath, 'utf8');
}
export async function directories(bank: Bank, category: string): Promise<Location[]> {
  const result: Location[] = [];
  const visit = async (source: string) => {
    result.push({ bank, source });
    for (const [name, type] of await vscode.workspace.fs.readDirectory(vscode.Uri.file(path.join(bank.root, source)))) {
      if (type === vscode.FileType.Directory && !name.startsWith('.') && !technicalFolders.has(name)) await visit(path.posix.join(source, name));
    }
  };
  try { await visit(category); } catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) throw error; }
  return result;
}
export async function checkDirectory(location: Location): Promise<void> {
  safeSource(path.posix.join(location.source, 'placeholder.typ'));
  const actual = await realpath(path.join(location.bank.root, location.source));
  if (actual !== location.bank.root && !actual.startsWith(location.bank.root + path.sep)) throw new Error('Le dossier doit rester dans la banque (pas de lien symbolique externe).');
}
export async function newFolder(location: Location): Promise<void> {
  const name = await vscode.window.showInputBox({ title: `Nouveau dossier dans ${location.source}`, validateInput: value => /^[\p{L}\p{N}_-]+$/u.test(value) ? undefined : 'Lettres, chiffres, tirets et traits de soulignement uniquement.' });
  if (!name) return;
  await checkDirectory(location);
  const uri = vscode.Uri.file(path.join(location.bank.root, location.source, name));
  try { await vscode.workspace.fs.stat(uri); throw new Error('Ce dossier existe déjà.'); } catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) throw error; }
  await vscode.workspace.fs.createDirectory(uri);
}

export interface Reference { start: number; end: number; value: string; target: string }
export function references(text: string, owner: string): Reference[] {
  const code = mask(text);
  return [...mask(text, false).matchAll(/\b(?:import|include|read|image|csv|json|yaml|toml|xml|bibliography)\s*\(?\s*"([^"\n]+)"/g)].filter(match => code[match.index!] === text[match.index!]).map(match => ({
    start: match.index! + match[0].indexOf('"') + 1, end: match.index! + match[0].length - 1, value: match[1],
    target: match[1].startsWith('/') ? match[1].slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(owner), match[1]))
  }));
}
export function relocated(text: string, owner: string, from: string, to: string): string {
  let result = text;
  for (const ref of references(text, owner).reverse()) {
    if (ref.value.startsWith('@')) continue;
    const target = ref.target === from ? to : ref.target;
    const newOwner = owner === from ? to : owner;
    if (target === ref.target && newOwner === owner) continue;
    const value = ref.value.startsWith('/') ? '/' + target : path.posix.relative(path.posix.dirname(newOwner), target);
    result = result.slice(0, ref.start) + value + result.slice(ref.end);
  }
  return result;
}
async function sourceUris(bank: Bank): Promise<vscode.Uri[]> {
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(bank.root), '**/*.typ'), '**/build/**');
  const result: vscode.Uri[] = [];
  for (const uri of files) {
    if (!(await realpath(uri.fsPath)).startsWith(bank.root + path.sep)) throw new Error(`Source liée hors de la banque : ${uri.fsPath}`);
    result.push(uri);
  }
  return result;
}
export async function moveSource(location: Location, destination: string): Promise<void> {
  safeSource(location.source); safeSource(destination);
  if (location.source === destination) return;
  await checkDirectory({ ...location, source: path.posix.dirname(destination) });
  const from = vscode.Uri.file(path.join(location.bank.root, location.source));
  const to = vscode.Uri.file(path.join(location.bank.root, destination));
  const actual = await realpath(from.fsPath);
  if (!actual.startsWith(location.bank.root + path.sep)) throw new Error('Source externe à la banque.');
  try { await vscode.workspace.fs.stat(to); throw new Error('Un fichier existe déjà à cette destination.'); } catch (error) { if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) throw error; }
  const edit = new vscode.WorkspaceEdit();
  for (const uri of await sourceUris(location.bank)) {
    const source = path.relative(location.bank.root, uri.fsPath).split(path.sep).join('/');
    const text = await readText(uri);
    const result = relocated(text, source, location.source, destination);
    if (result !== text) {
      const doc = await vscode.workspace.openTextDocument(uri);
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), result);
    }
  }
  edit.renameFile(from, to, { overwrite: false });
  if (!await vscode.workspace.applyEdit(edit)) throw new Error('Déplacement impossible.');
  await vscode.window.showTextDocument(to);
  void vscode.window.showInformationMessage('Fichier déplacé ; références Typst littérales mises à jour. Enregistrez les modifications avant l’export. Vérifiez les chemins calculés et les références hors Typst.');
}
export async function deleteSource(location: Location): Promise<boolean> {
  safeSource(location.source);
  const uri = vscode.Uri.file(path.join(location.bank.root, location.source));
  if (!(await realpath(uri.fsPath)).startsWith(location.bank.root + path.sep)) throw new Error('Source externe à la banque.');
  const dependencies: string[] = [];
  for (const candidate of await sourceUris(location.bank)) {
    if (candidate.fsPath === uri.fsPath) continue;
    const source = path.relative(location.bank.root, candidate.fsPath).split(path.sep).join('/');
    if (references(await readText(candidate), source).some(ref => ref.target === location.source)) {
      dependencies.push(path.relative(location.bank.root, candidate.fsPath));
    }
  }
  if (dependencies.length) throw new Error(`Fichier encore utilisé par : ${dependencies.join(', ')}. Retirez ces références avant de le supprimer.`);
  if (vscode.workspace.textDocuments.some(doc => doc.uri.fsPath === uri.fsPath && doc.isDirty)) throw new Error('Enregistrez ou annulez les modifications de ce fichier avant de le supprimer.');
  if (await vscode.window.showWarningMessage(`Placer ${location.source} dans la corbeille ? Vérifiez aussi les éventuelles références calculées.`, { modal: true }, 'Supprimer') !== 'Supprimer') return false;
  await vscode.workspace.fs.delete(uri, { useTrash: true });
  void vscode.window.showInformationMessage('Fichier placé dans la corbeille ; il peut être restauré.');
  return true;
}
