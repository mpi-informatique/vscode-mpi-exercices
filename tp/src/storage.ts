import { lstat, mkdir, readFile, rename, rm, writeFile, readdir, mkdtemp } from 'node:fs/promises';
import * as path from 'node:path';
import { unzipSync } from 'fflate';
import { safePath, resourceUrl, parseCatalogue, type Tp, type FileResource, type TestSummary } from './core';

export const limit = 100 * 1024 * 1024;
export const defaultCMakefile =
  'main: *.c\n\tgcc -o main.exe -Wall *.c -lm\n\n'
  + 'safe: *.c\n\tgcc -o main.exe -g -Wall -Wextra -fsanitize=address *.c -lm\n\n'
  + 'full: *.c\n\tgcc -o main.exe -g -Wall -Wextra -std=c99 -pedantic -Wvla -fsanitize=address,undefined *.c -lm\n\n'
  + 'clean:\n\trm -f *.o *.exe\n';

export function buildCMakefile(tp: Pick<Tp, 'tp'>): string {
  const testC = tp.tp.tests?.find(file => file.chemin.endsWith('.c'))?.chemin;
  if (!testC) return defaultCMakefile;
  const studentInclude = JSON.stringify(tp.tp.ouvrir);
  const testInclude = JSON.stringify(`.mpi/tests/${testC}`);
  return (
    '.PHONY: test clean\n\n'
    + 'main: *.c\n\tgcc -o main.exe -Wall *.c -lm\n\n'
    + 'safe: *.c\n\tgcc -o main.exe -g -Wall -Wextra -fsanitize=address *.c -lm\n\n'
    + 'full: *.c\n\tgcc -o main.exe -g -Wall -Wextra -std=c99 -pedantic -Wvla -fsanitize=address,undefined *.c -lm\n\n'
    + 'test:\n'
    + '\t@mkdir -p .mpi\n'
    + `\t@printf '#define TP_TEST\\n#define main _tp_student_main\\n#include %s\\n#undef main\\n#include %s\\n' '${studentInclude}' '${testInclude}' > .mpi/run_tests.c\n`
    + '\t@cc -std=c11 -Wall -Wno-unused-parameter -I . .mpi/run_tests.c -lm -o .mpi/run_tests.exe\n'
    + '\t@names=$$(./.mpi/run_tests.exe --list 2>/dev/null || true); \\\n'
    + '\tif [ -z "$$names" ]; then \\\n'
    + '\t\t./.mpi/run_tests.exe; \\\n'
    + '\telse \\\n'
    + '\t\ti=0; fail=0; \\\n'
    + '\t\tfor name in $$names; do \\\n'
    + '\t\t\tif ! ./.mpi/run_tests.exe $$i; then \\\n'
    + '\t\t\t\techo "[TEST] FAIL $$name"; \\\n'
    + '\t\t\t\tfail=1; \\\n'
    + '\t\t\tfi; \\\n'
    + '\t\t\ti=$$((i + 1)); \\\n'
    + '\t\tdone; \\\n'
    + '\t\texit $$fail; \\\n'
    + '\tfi\n\n'
    + 'clean:\n\trm -f *.o *.exe .mpi/run_tests.c .mpi/run_tests.exe\n'
  );
}
export async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Téléchargement impossible (${response.status}) : ${url}`);
  if (Number(response.headers.get('content-length')) > limit) throw new Error('Ressource trop volumineuse.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Réponse vide.');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error('Ressource trop volumineuse.');
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

export function unzip(data: Uint8Array): Record<string, Uint8Array> {
  let size = 0, count = 0;
  return unzipSync(data, { filter: file => {
    safePath(file.name.replace(/\/$/, ''));
    size += file.originalSize;
    if (++count > 10000 || size > limit) throw new Error('Archive trop volumineuse.');
    return !file.name.endsWith('/');
  } });
}

async function exists(file: string): Promise<boolean> {
  try { await lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

export interface Started { tp: Tp; directory: string; testSummary?: TestSummary }

async function readTestSummary(directory: string): Promise<TestSummary | undefined> {
  try {
    const data = JSON.parse(await readFile(path.join(directory, '.mpi/tests-result.json'), 'utf8'));
    if (data && typeof data.passed === 'number' && typeof data.total === 'number' && Array.isArray(data.results)) {
      return data as TestSummary;
    }
  } catch { /* absent ou illisible */ }
  return undefined;
}

export async function saveTestSummary(directory: string, summary: TestSummary): Promise<void> {
  const dir = path.join(directory, '.mpi');
  await mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.tests-result-${Date.now()}.tmp`);
  await writeFile(temp, JSON.stringify(summary));
  await rename(temp, path.join(dir, 'tests-result.json'));
}

export async function listStarted(root: string): Promise<Started[]> {
  if (!await exists(root)) return [];
  const result: Started[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const directory = path.join(root, entry.name);
    try {
      const text = await readFile(path.join(directory, '.mpi-tp.json'), 'utf8');
      const tp = parseCatalogue(text)[0];
      if (tp && tp.id === entry.name) result.push({ tp, directory, testSummary: await readTestSummary(directory) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`TP commencé illisible (${entry.name}) : ${error}`);
    }
  }
  return result;
}

// L'installation est préparée à part puis renommée : un échec reste réessayable.
export async function install(tp: Tp, root: string, site: string, fetchFile = download): Promise<Started> {
  const directory = path.join(root, tp.id);
  if (await exists(directory)) {
    const record = (await listStarted(root)).find(item => item.tp.id === tp.id);
    if (!record) throw new Error(`Le dossier existe déjà et n'est pas un TP commencé : ${directory}`);
    return record;
  }
  await mkdir(root, { recursive: true });
  const temporary = await mkdtemp(path.join(root, '.installation-'));
  const used = new Set<string>();
  async function save(relative: string, bytes: Uint8Array) {
    safePath(relative);
    if (used.has(relative)) throw new Error(`Ressource dupliquée : ${relative}`);
    used.add(relative);
    const output = path.join(temporary, relative);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, bytes, { flag: 'wx' });
  }
  try {
    const pdf = await fetchFile(resourceUrl(tp.pdfs.enonce, site));
    if (Buffer.from(pdf.subarray(0, 5)).toString() !== '%PDF-') throw new Error('Énoncé PDF invalide.');
    await mkdir(path.join(temporary, '.mpi'));
    await writeFile(path.join(temporary, '.mpi/enonce.pdf'), pdf);
    for (const file of tp.tp.fichiers) {
      const bytes = await fetchFile(resourceUrl(file.url, site));
      await save(file.chemin, bytes);
      if (file.extraire) for (const [name, data] of Object.entries(unzip(bytes))) await save(`${file.extraire}/${name}`, data);
    }
    if ((tp.langages.includes('C') || [...used].some(name => name.endsWith('.c'))) && !used.has('Makefile') && !used.has('makefile')) {
      await save('Makefile', Buffer.from(buildCMakefile(tp), 'utf8'));
    }
    if (tp.tp.tests?.length) {
      for (const file of tp.tp.tests) {
        safePath(file.chemin);
        const output = path.join(temporary, '.mpi/tests', file.chemin);
        await mkdir(path.dirname(output), { recursive: true });
        await writeFile(output, await fetchFile(resourceUrl(file.url, site)), { flag: 'wx' });
      }
    }
    await writeFile(path.join(temporary, '.mpi-tp.json'), JSON.stringify([{ ...tp, type: 'tp' }]));
    // Ne jamais remplacer un dossier créé pendant le téléchargement.
    if (await exists(directory)) throw new Error('Le TP a été créé pendant le téléchargement. Relancer son ouverture.');
    await rename(temporary, directory);
    return { tp, directory };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export async function correctedCode(files: FileResource[], directory: string, site: string): Promise<string[]> {
  const root = path.join(directory, '.mpi/corrige');
  // Sous-dossier réservé aux téléchargements, séparé du travail de l'élève.
  if (await exists(root)) throw new Error('Le code corrigé est déjà téléchargé.');
  const temporary = await mkdtemp(path.join(directory, '.mpi/.corrige-'));
  try {
    const outputs = [];
    for (const file of files) {
      safePath(file.chemin);
      const output = path.join(temporary, file.chemin);
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, await download(resourceUrl(file.url, site)), { flag: 'wx' });
      outputs.push(path.join(root, file.chemin));
    }
    await rename(temporary, root);
    return outputs;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export async function ensureTests(files: FileResource[], directory: string, site: string, fetchFile = download): Promise<string[]> {
  const root = path.join(directory, '.mpi/tests');
  const expected = files.map(file => { safePath(file.chemin); return path.join(root, file.chemin); });
  if (await Promise.all(expected.map(exists)).then(list => list.every(Boolean))) return expected;
  await mkdir(path.join(directory, '.mpi'), { recursive: true });
  const temporary = await mkdtemp(path.join(directory, '.mpi/.tests-'));
  try {
    for (const file of files) {
      safePath(file.chemin);
      const output = path.join(temporary, file.chemin);
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, await fetchFile(resourceUrl(file.url, site)), { flag: 'wx' });
    }
    await rm(root, { recursive: true, force: true });
    await rename(temporary, root);
    return expected;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

export async function removeStarted(id: string, root: string): Promise<void> {
  safePath(id);
  if (id.includes('/')) throw new Error(`Identifiant de TP invalide : ${id}`);
  const record = (await listStarted(root)).find(item => item.tp.id === id);
  if (!record) throw new Error(`TP commencé introuvable : ${id}`);
  const expected = path.resolve(root, id);
  if (path.resolve(record.directory) !== expected) throw new Error(`Dossier de TP invalide : ${record.directory}`);
  await rm(expected, { recursive: true, force: true });
}
