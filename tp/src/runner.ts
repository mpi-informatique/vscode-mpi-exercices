import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { parseTestOutput, type TestCaseResult, type TestSummary } from './core';
import type { Started } from './storage';

interface ExecOutcome { code: number | null; signal: NodeJS.Signals | null; killed: boolean; stdout: string; stderr: string; error?: NodeJS.ErrnoException }

function execCommand(cmd: string, args: string[], cwd: string, timeout: number): Promise<ExecOutcome> {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ code: 0, signal: null, killed: false, stdout: String(stdout), stderr: String(stderr) });
        return;
      }
      const err = error as NodeJS.ErrnoException & { code?: number | string; signal?: NodeJS.Signals; killed?: boolean };
      resolve({
        code: typeof err.code === 'number' ? err.code : null,
        signal: err.signal ?? null,
        killed: Boolean(err.killed),
        stdout: String(stdout),
        stderr: String(stderr),
        error: typeof err.code === 'string' ? err : undefined,
      });
    });
  });
}

function findTool(name: string, fallbacks: string[]): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, name))) return name;
  }
  for (const candidate of fallbacks) {
    if (existsSync(candidate)) return candidate;
  }
  return name;
}

async function resolveMpiArgs(cwd: string): Promise<string[]> {
  const ocamlfind = findTool('ocamlfind', ['/opt/mpi-environnement/bin/ocamlfind', path.join(homedir(), '.opam/default/bin/ocamlfind')]);
  const res = await execCommand(ocamlfind, ['query', 'mpi-informatique'], cwd, 3000);
  const dir = res.code === 0 ? res.stdout.trim() : '';
  return dir ? ['-I', dir, 'mpi.cma'] : [];
}

function failureReason(res: ExecOutcome): string {
  if (res.killed) return 'temps dépassé';
  if (res.signal) return res.signal === 'SIGABRT' ? 'assertion échouée' : `signal ${res.signal}`;
  const detail = res.stderr.split(/\r?\n/).map(line => line.trim()).filter(Boolean).pop();
  return detail || (res.code !== null ? `code de sortie ${res.code}` : 'échec');
}

export interface RunOptions { timeoutMs?: number; cc?: string; ocaml?: string }

export async function runTpTests(record: Started, testFiles: string[], options: RunOptions = {}): Promise<TestSummary> {
  const mainTest = testFiles.find(file => file.endsWith('.c') || file.endsWith('.ml'));
  if (!mainTest) return { passed: 0, total: 0, results: [], error: 'Aucun fichier de test C ou OCaml trouvé.' };
  const studentFile = path.join(record.directory, record.tp.tp.ouvrir);
  await mkdir(path.join(record.directory, '.mpi'), { recursive: true });
  const work = await mkdtemp(path.join(record.directory, '.mpi/.run-'));
  try {
    if (mainTest.endsWith('.c')) return await runCTests(record.directory, studentFile, mainTest, work, options);
    return await runOcamlTests(record.directory, studentFile, mainTest, work, options);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function runCTests(directory: string, studentFile: string, testFile: string, work: string, options: RunOptions): Promise<TestSummary> {
  const cc = options.cc ?? findTool('cc', ['/opt/mpi-environnement/bin/gcc', '/usr/bin/cc', '/usr/bin/gcc']);
  const runC = path.join(work, 'run.c');
  const exe = path.join(work, 'run.exe');
  await writeFile(
    runC,
    `#define TP_TEST\n#define main _tp_student_main\n#include ${JSON.stringify(studentFile)}\n#undef main\n#include ${JSON.stringify(testFile)}\n`,
  );
  const compiled = await execCommand(cc, ['-std=c11', '-Wall', '-I', directory, runC, '-lm', '-o', exe], directory, 15000);
  if (compiled.error?.code === 'ENOENT') return { passed: 0, total: 0, results: [], error: `Compilateur C introuvable (${cc}).` };
  if (compiled.code !== 0) return { passed: 0, total: 0, results: [], error: (compiled.stderr || compiled.stdout || 'Erreur de compilation C.').trim() };

  const listed = await execCommand(exe, ['--list'], directory, 3000);
  const names = listed.code === 0 ? listed.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
  if (!names.length) {
    const all = await execCommand(exe, [], directory, options.timeoutMs ?? 5000);
    const parsed = parseTestOutput(all.stdout);
    if (parsed.length) return { passed: parsed.filter(r => r.ok).length, total: parsed.length, results: parsed };
    return { passed: 0, total: 0, results: [], error: failureReason(all) };
  }

  const results: TestCaseResult[] = [];
  const timeout = options.timeoutMs ?? 3000;
  for (let i = 0; i < names.length; i++) {
    const res = await execCommand(exe, [String(i)], directory, timeout);
    if (res.code === 0) {
      const parsed = parseTestOutput(res.stdout);
      results.push(parsed[0] ?? { name: names[i], ok: true });
    } else {
      const parsed = parseTestOutput(res.stdout);
      const failed = parsed.find(r => !r.ok);
      results.push(failed ?? { name: names[i], ok: false, detail: failureReason(res) });
    }
  }
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}

async function runOcamlTests(directory: string, studentFile: string, testFile: string, work: string, options: RunOptions): Promise<TestSummary> {
  const ocaml = options.ocaml ?? findTool('ocaml', [
    '/opt/mpi-environnement/bin/ocaml',
    path.join(homedir(), '.opam/default/bin/ocaml'),
    '/opt/homebrew/bin/ocaml',
    '/usr/local/bin/ocaml',
  ]);
  const [studentCode, testCode] = await Promise.all([readFile(studentFile, 'utf8'), readFile(testFile, 'utf8')]);
  const runMl = path.join(work, 'run.ml');
  await writeFile(runMl, `# 1 ${JSON.stringify(studentFile)}\n${studentCode}\n# 1 ${JSON.stringify(testFile)}\n${testCode}\n`);
  const mpiArgs = await resolveMpiArgs(directory);
  const res = await execCommand(ocaml, [...mpiArgs, '-I', directory, runMl], directory, options.timeoutMs ?? 10000);
  if (res.error?.code === 'ENOENT') return { passed: 0, total: 0, results: [], error: `Interpréteur OCaml introuvable (${ocaml}).` };
  const results = parseTestOutput(res.stdout);
  if (results.length) return { passed: results.filter(r => r.ok).length, total: results.length, results };
  if (res.killed) return { passed: 0, total: 0, results: [], error: 'Temps d’exécution dépassé (boucle infinie ?).' };
  return { passed: 0, total: 0, results: [], error: (res.stderr || res.stdout || 'Erreur lors de l’exécution OCaml.').trim() };
}
