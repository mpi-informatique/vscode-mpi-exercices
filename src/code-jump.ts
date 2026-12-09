import * as path from 'node:path';
import { realpathSync } from 'node:fs';

export interface CodeClickContext {
  line: string;
  before?: string[];
  after?: string[];
}

export function isCodeExtractFile(filepath: string): boolean {
  return /[/\\]code-extract[/\\][^/\\]+[/\\]lib\.typ$/.test(filepath);
}

/** Résoudre la cible d'un saut inverse en suivant les liens symboliques de packages locaux. */
export function resolveJumpTarget(bankRoot: string, filepath: string): string | undefined {
  const root = path.resolve(bankRoot);
  const target = path.resolve(filepath);
  if (!target.startsWith(root + path.sep)) return undefined;
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(target);
    return realTarget.startsWith(realRoot + path.sep)
      ? path.join(root, path.relative(realRoot, realTarget))
      : realTarget;
  } catch {
    return target;
  }
}

export function isCorrectionCodeFile(source: string): boolean {
  const stem = path.posix.basename(source).replace(/\.[^.]+$/, '');
  return /(?:^|[-_])(cor|corrige|corrigé)$/i.test(stem);
}

const normalizeLine = (line: string) => line.trim().replace(/\s+/g, ' ');

function lineScore(candidate: string, query: string): number {
  if (!candidate || !query) return 0;
  if (candidate === query) return 100;
  if (query.length >= 3 && candidate.includes(query)) return 30;
  if (candidate.length >= 3 && query.includes(candidate)) return 20;
  return 0;
}

/** Retrouver le fichier de code et la ligne correspondant au texte cliqué dans l'aperçu. */
export function matchCodeLocation(
  files: { source: string; text: string }[],
  context: CodeClickContext,
  preferredDir?: string
): { source: string; line: number } | undefined {
  const target = normalizeLine(context.line);
  if (!target) return undefined;
  const before = (context.before ?? []).map(normalizeLine).filter(Boolean);
  const after = (context.after ?? []).map(normalizeLine).filter(Boolean);
  let best: { source: string; line: number; score: number; sameDir: number; enonce: number } | undefined;
  for (const file of files) {
    const lines = file.text.split(/\r?\n/).map(normalizeLine);
    const sameDir = preferredDir && path.posix.dirname(file.source) === preferredDir ? 1 : 0;
    const enonce = isCorrectionCodeFile(file.source) ? 0 : 1;
    for (let i = 0; i < lines.length; i++) {
      const base = lineScore(lines[i], target);
      if (!base) continue;
      let score = base;
      let k = i - 1;
      for (let b = before.length - 1; b >= 0; b--) {
        while (k >= 0 && !lines[k]) k--;
        if (k < 0) break;
        const match = lineScore(lines[k], before[b]);
        if (match >= 100) score += 40;
        else if (match > 0) score += 15;
        k--;
      }
      let m = i + 1;
      for (let a = 0; a < after.length; a++) {
        while (m < lines.length && !lines[m]) m++;
        if (m >= lines.length) break;
        const match = lineScore(lines[m], after[a]);
        if (match >= 100) score += 40;
        else if (match > 0) score += 15;
        m++;
      }
      const better = !best
        || score > best.score
        || (score === best.score && sameDir > best.sameDir)
        || (score === best.score && sameDir === best.sameDir && enonce > best.enonce);
      if (better) best = { source: file.source, line: i, score, sameDir, enonce };
    }
  }
  return best ? { source: best.source, line: best.line } : undefined;
}
