import { technicalFolders, typeLabels as coreTypeLabels } from '@mpi-informatique/exercices-core';
import { mask } from './typst';

export { technicalFolders };
export const typeLabels: Record<string, string> = { ...coreTypeLabels, bilan: 'Bilan' };
export const typeLabel = (type: string): string => typeLabels[type] ?? type;
export const sourceExclusions = `**/{${[...technicalFolders].join(',')},.*}/**`;
export interface SourceKind { kind: 'exercice' | 'document'; type?: string; direct: boolean; competences?: boolean }

function showArgs(code: string, start: number): string {
  let end = start, depth = 1;
  while (end < code.length && depth) { if (code[end] === '(') depth++; if (code[end] === ')') depth--; end++; }
  return code.slice(start, end - 1);
}

function hasCompetences(args: string): boolean {
  const arg = /\bcompetences\s*:\s*([^\s,)]+)/.exec(args);
  return Boolean(arg && arg[1] !== 'none');
}

// Literal type declarations are indexable without compiling every file while typing.
export function identify(text: string, source = ''): SourceKind | undefined {
  const code = mask(text);
  const cp = /#show\s*:\s*cours-et-presentation\.with\s*\(/.exec(code);
  if (cp) return { kind: 'document', type: 'cours-presentation', direct: true, ...(hasCompetences(showArgs(code, cp.index + cp[0].length)) ? { competences: true } : {}) };
  if (/#show\s*:\s*presentation\.with\s*\(/.test(code)) return { kind: 'document', type: 'presentation', direct: true };
  if (/#show\s*:\s*feuille-competences\.with\s*\(/.test(code)) return { kind: 'document', type: 'competences', direct: true };
  if (/#bilan\s*\(/.test(code)) return { kind: 'document', type: 'bilan', direct: true };
  for (const show of code.matchAll(/#show\s*:\s*([\w-]+)\.with\s*\(/g)) {
    const start = show.index! + show[0].length;
    const args = showArgs(code, start);
    const body = mask(text, false).slice(start, start + args.length);
    const type = /\btype\s*:\s*"([^"\n]+)"/.exec(body)?.[1];
    if (show[1] === 'cours') return { kind: 'document', type: type ?? 'cours', direct: true, ...(hasCompetences(args) ? { competences: true } : {}) };
    if (show[1] === 'feuille' || type) return { kind: 'document', type: type ?? 'td', direct: true };
  }
  const reexports = [...code.matchAll(/#import\s+:\s*([^\n]+)/g)].some(match => match[1].split(',').some(member => /^(?:ex|[\w-]+\s+as\s+ex)$/.test(member.trim())));
  if (/#let\s+ex\s*=/.test(code) || reexports) return { kind: 'exercice', direct: false };
  return undefined;
}
