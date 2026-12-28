import { facets, labels, matches, type Exercise, type Facet, type Filters } from '@mpi-informatique/exercices-core';

export { facets, labels, type Facet, type Filters };
export interface FileResource { url: string; chemin: string; extraire?: string }
export interface TestCaseResult { name: string; ok: boolean; detail?: string }
export interface TestSummary { passed: number; total: number; results: TestCaseResult[]; error?: string; warnings?: string }
export interface Tp {
  id: string; titre: string; chapitres: string[]; competences?: string[]; langages: string[];
  niveaux: string[]; algorithmes: string[]; structures: string[]; difficulte: number | null;
  concours?: Exercise['concours'];
  fichier: string; pdfs: { enonce: string; corrige?: string };
  tp: { ouvrir: string; fichiers: FileResource[]; corrige: FileResource[]; tests?: FileResource[] };
}
export interface CourseEntry { id: string; cor: boolean; title?: string }

export function safePath(value: string): string {
  if (typeof value !== 'string' || !value || /[\\:\x00-\x1f]/.test(value) || value.split('/').some(part => !part || part.startsWith('.'))) throw new Error(`Chemin TP invalide : ${value}`);
  return value;
}

export function resourceUrl(value: string, site: string): string {
  const base = new URL(site.endsWith('/') ? site : site + '/');
  const url = new URL(value, base);
  // Les fichiers du catalogue appartiennent au site configuré.
  safePath(decodeURIComponent(url.pathname.slice(base.pathname.length)));
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || !['http:', 'https:'].includes(url.protocol) || url.search || url.hash) throw new Error('Ressource hors du site des TP.');
  return url.href;
}

export function parseCatalogue(text: string): Tp[] {
  const entries = JSON.parse(text);
  if (!Array.isArray(entries)) throw new Error('Catalogue des TP invalide.');
  const identifiers = new Set<string>();
  return entries.filter(entry => entry?.type === 'tp').map(entry => {
    if (typeof entry.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(entry.id) || identifiers.has(entry.id) || typeof entry.titre !== 'string' || !entry.titre) throw new Error('Identifiant ou titre de TP invalide.');
    identifiers.add(entry.id);
    if (!entry.pdfs || typeof entry.pdfs.enonce !== 'string' || !entry.tp) throw new Error(`TP sans PDF ou manifeste : ${entry.id}`);
    safePath(entry.pdfs.enonce);
    if (entry.pdfs.corrige) safePath(entry.pdfs.corrige);
    safePath(entry.tp.ouvrir);
    for (const field of ['fichiers', 'corrige']) {
      if (!Array.isArray(entry.tp[field])) throw new Error(`Ressources TP invalides : ${entry.id}`);
      for (const item of entry.tp[field]) {
        safePath(item.url); safePath(item.chemin);
        if (item.extraire !== undefined) safePath(item.extraire);
      }
    }
    if (entry.tp.tests !== undefined) {
      if (!Array.isArray(entry.tp.tests)) throw new Error(`Tests TP invalides : ${entry.id}`);
      for (const item of entry.tp.tests) {
        safePath(item.url); safePath(item.chemin);
        if (item.extraire !== undefined) safePath(item.extraire);
      }
    }
    if (!entry.tp.fichiers.some((file: FileResource) => file.chemin === entry.tp.ouvrir && !file.extraire)) throw new Error(`Squelette initial absent : ${entry.id}`);
    for (const field of ['chapitres', 'langages', 'niveaux', 'algorithmes', 'structures']) {
      if (!Array.isArray(entry[field]) || !entry[field].every((x: unknown) => typeof x === 'string')) throw new Error(`Métadonnées TP invalides : ${entry.id}`);
    }
    if (entry.competences !== undefined && (!Array.isArray(entry.competences) || !entry.competences.every((x: unknown) => typeof x === 'string'))) throw new Error(`Métadonnées TP invalides : ${entry.id}`);
    if (entry.concours !== undefined && entry.concours !== null) {
      if (typeof entry.concours !== 'object' || Array.isArray(entry.concours)) throw new Error(`Concours TP invalide : ${entry.id}`);
      for (const key of ['nom', 'filiere'] as const) {
        if (entry.concours[key] !== undefined && typeof entry.concours[key] !== 'string') throw new Error(`Concours TP invalide : ${entry.id}`);
      }
      if (entry.concours.annee !== undefined && !Number.isInteger(entry.concours.annee)) throw new Error(`Concours TP invalide : ${entry.id}`);
      if (entry.concours.oral !== undefined && typeof entry.concours.oral !== 'boolean') throw new Error(`Concours TP invalide : ${entry.id}`);
    }
    return entry as Tp;
  });
}

export function parseCourse(markdown: string): CourseEntry[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex(line => /^- TP\s*:?[ \t]*$/.test(line));
  if (start < 0) return [];
  const result: CourseEntry[] = [];
  for (let i = start + 1; i < lines.length && !/^- /.test(lines[i]); i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = /^( +)- (.+?)\s*$/.exec(line);
    if (!item) throw new Error(`Entrée du menu TP invalide : ${line}`);
    const next = lines.slice(i + 1).find(line => line.trim());
    const nextIndent = next ? /^( +)- /.exec(next)?.[1].length ?? 0 : 0;
    if (nextIndent > item[1].length) continue;
    const entry = /^(?:\[([^\]]+)\]\(([a-z0-9][a-z0-9-]*)\)|([a-z0-9][a-z0-9-]*))(?:\s*:\s*(cor))?$/.exec(item[2]);
    if (!entry) {
      if (/^\[[^\]]+\]\((?:doc:|https?:\/\/)/.test(item[2])) continue;
      throw new Error(`Entrée du menu TP invalide : ${line}`);
    }
    const id = entry[2] || entry[3];
    if (result.some(item => item.id === id)) throw new Error(`TP dupliqué : ${id}`);
    result.push({ id, title: entry[1], cor: entry[4] === 'cor' });
  }
  return result;
}

export function canCorrect(tp: Tp, course: CourseEntry[] | undefined): boolean {
  if (course === undefined) return false;
  const entry = course.find(entry => entry.id === tp.id);
  return !entry || entry.cor;
}

export function formatCourseTpTitle(title: string, number: number): string {
  const base = title.replace(/^TP(?:\s+\d+)?(?:\s*[–—:-]\s*|\s+|$)/i, '').trim();
  return base ? `TP ${number} – ${base}` : `TP ${number}`;
}

export function displayTitle(tp: Pick<Tp, 'id' | 'titre'>, course: CourseEntry[] | undefined): string {
  const index = course?.findIndex(entry => entry.id === tp.id) ?? -1;
  if (index < 0) return tp.titre;
  return formatCourseTpTitle(course![index].title ?? tp.titre, index + 1);
}

export function treeItemLabel(
  tp: Pick<Tp, 'id' | 'titre' | 'langages' | 'concours'>,
  course: CourseEntry[] | undefined,
  summary?: TestSummary,
): string {
  const score = formatScore(summary);
  const meta = [score, tp.concours?.nom, tp.langages.join(', ')].filter(Boolean);
  const index = course?.findIndex(entry => entry.id === tp.id) ?? -1;
  if (index >= 0) {
    const raw = course![index].title ?? tp.titre;
    const base = raw.replace(/^TP(?:\s+\d+)?(?:\s*[–—:-]\s*|\s+|$)/i, '').trim();
    return [`TP ${index + 1}`, ...meta, base].filter(Boolean).join(' · ');
  }
  return [...meta, tp.titre].filter(Boolean).join(' · ');
}

export function contestLabel(concours: Tp['concours']): string {
  return concours ? Object.values(concours).filter(value => typeof value !== 'boolean').join(' ') : '';
}

export function matchesTp(tp: Tp, query: string, filters: Filters = {}, course?: CourseEntry[]): boolean {
  if (filters.difficulteMax !== undefined && (tp.difficulte === null || tp.difficulte > filters.difficulteMax)) return false;
  const title = displayTitle(tp, course);
  const exercise: Exercise = {
    ...tp,
    titre: title === tp.titre ? tp.titre : `${title} ${tp.titre}`,
    competences: tp.competences ?? [],
    difficulte: tp.difficulte ?? 1,
    duree: null,
    concours: tp.concours ?? null,
  };
  return matches(exercise, query, { ...filters, difficulteMax: undefined });
}

export function facetValues(entries: Tp[], key: Facet): string[] {
  return [...new Set(entries.flatMap(tp => key === 'concours' ? (tp.concours?.nom ? [tp.concours.nom] : []) : (tp[key] ?? [])))]
    .sort((a, b) => a.localeCompare(b, 'fr'));
}

export function hasActiveFilters(filters: Filters): boolean {
  return Object.values(filters).some(value => value !== undefined && value !== '');
}

export function formatFilters(filters: Filters): string {
  return [
    ...facets.filter(key => filters[key]).map(key => `${labels[key]} : ${filters[key]}`),
    filters.difficulteMax !== undefined && `Difficulté ≤ ${filters.difficulteMax}`,
  ].filter(Boolean).join(' · ');
}

export function parseTestOutput(stdout: string): TestCaseResult[] {
  const results: TestCaseResult[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\[TEST\]\s+(PASS|FAIL)\s+([^:\r\n]+?)(?:\s*:\s*(.+))?$/.exec(line.trim());
    if (match) results.push({ name: match[2].trim(), ok: match[1] === 'PASS', detail: match[3]?.trim() || undefined });
  }
  return results;
}

export function formatScore(summary: TestSummary | undefined): string | undefined {
  if (!summary) return undefined;
  if (summary.total > 0) return `${Math.round((summary.passed / summary.total) * 100)} %`;
  return summary.error ? 'Erreur' : undefined;
}

export function terminalHint(tp: Pick<Tp, 'langages' | 'tp'>): string | undefined {
  if (tp.tp.ouvrir.endsWith('.c') || tp.langages.includes('C')) {
    return 'Compiler et exécuter : make && ./main.exe  (ou make safe)\r\n';
  }
  if (tp.tp.ouvrir.endsWith('.ml') || tp.langages.includes('OCaml')) {
    return `Tester dans utop : utop  puis  #use "${tp.tp.ouvrir}";;\r\n`;
  }
  return undefined;
}

export function shortenTitle(title: string, max = 34): string {
  const clean = title.trim().replace(/\s+/g, ' ');
  if (clean.length <= max) return clean;
  const limit = max - 1;
  let base = clean.slice(0, limit);
  if (clean[limit] !== ' ') {
    const cut = base.lastIndexOf(' ');
    if (cut >= Math.floor(limit * 0.5)) base = base.slice(0, cut);
  }
  base = base.replace(/[\s,;:–—-]+$/, '');
  const stop = /\s+(?:d['’]|l['’]|de|du|des|la|le|les|un|une|et|ou|à|en|au|aux|sur|par|pour|dans|avec|sans)$/i;
  while (stop.test(base)) {
    const next = base.replace(stop, '').replace(/[\s,;:–—-]+$/, '');
    if (next.length < Math.floor(limit * 0.4)) break;
    base = next;
  }
  return `${base || clean.slice(0, limit).trimEnd()}…`;
}

export function formatTestTerminal(title: string, summary: TestSummary): string {
  const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');
  const lines = [`\x1b[1m=== Tests : ${title} ===\x1b[0m`, ''];
  if (summary.warnings) {
    lines.push('\x1b[33mAvertissements :\x1b[0m', `\x1b[33m${crlf(summary.warnings)}\x1b[0m`, '');
  }
  if (summary.error && !summary.total) {
    lines.push('\x1b[31mErreur :\x1b[0m', crlf(summary.error));
  } else {
    for (const r of summary.results) {
      const icon = r.ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
      if (!r.detail) {
        lines.push(`${icon} ${r.name}`);
      } else if (r.ok) {
        lines.push(`${icon} ${r.name} \x1b[2m: ${crlf(r.detail)}\x1b[0m`);
      } else {
        const [first, ...rest] = r.detail.split(/\r?\n/);
        lines.push(`${icon} ${r.name} : \x1b[31m${first}\x1b[0m`);
        for (const extra of rest) lines.push(`  \x1b[31m${extra}\x1b[0m`);
      }
    }
    if (summary.error) {
      lines.push('', '\x1b[31mErreur :\x1b[0m', crlf(summary.error));
    }
    const color = summary.passed === summary.total ? '\x1b[1;32m' : summary.passed === 0 ? '\x1b[1;31m' : '\x1b[1;33m';
    lines.push('', `${color}${summary.passed}/${summary.total} tests réussis (${formatScore(summary)})\x1b[0m`);
  }
  return lines.join('\r\n') + '\r\n';
}

export function tpPriority(id: string, opened: ReadonlySet<string>, recent: readonly string[], started: ReadonlySet<string>): number {
  const index = recent.indexOf(id);
  if (opened.has(id)) return index < 0 ? recent.length : index;
  if (index >= 0) return recent.length + 1 + index;
  return 2 * recent.length + 1 + (started.has(id) ? 0 : 1);
}

export const MPI_CHAPTERS: ReadonlySet<string> = new Set([
  'langages-reguliers',
  'automates-finis',
  'grammaires-non-contextuelles',
  'decidabilite-et-classes-de-complexite',
  'algorithme-probabiliste',
  'algorithme-approximation',
  'arbre-couvrant-minimum',
  'couplage',
  'intelligence-artificielle',
  'jeux',
  'concurrence',
  'deduction-naturelle',
]);

export function parseCatalogChapters(text: string): Map<string, string[]> {
  const entries = JSON.parse(text);
  const map = new Map<string, string[]>();
  if (!Array.isArray(entries)) return map;
  for (const entry of entries) {
    if (entry && typeof entry.id === 'string' && Array.isArray(entry.chapitres) && entry.chapitres.every((c: unknown) => typeof c === 'string')) {
      map.set(entry.id, entry.chapitres);
    }
  }
  return map;
}

export function parsePublishedIds(markdown: string): Set<string> {
  const lines = markdown.split(/\r?\n/);
  const result = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line) || /^- /.test(line)) continue;
    const item = /^( +)- (.+?)\s*$/.exec(line);
    if (!item) continue;
    const next = lines.slice(i + 1).find(l => l.trim() && !/^\s*#/.test(l));
    const nextIndent = next ? /^( +)- /.exec(next)?.[1].length ?? 0 : 0;
    if (nextIndent > item[1].length) continue;
    const entry = /^(?:\[[^\]]+\]\(([a-z0-9][a-z0-9-]*)\)|([a-z0-9][a-z0-9-]*))(?:\s*:\s*cor)?$/.exec(item[2]);
    if (entry) result.add(entry[1] || entry[2]);
  }
  return result;
}

export function seenChapters(
  publishedIds: ReadonlySet<string> | undefined,
  catalogChapters: ReadonlyMap<string, readonly string[]>,
): Set<string> | undefined {
  if (publishedIds === undefined) return undefined;
  const seen = new Set<string>();
  for (const id of publishedIds) {
    const chapters = catalogChapters.get(id);
    if (chapters) for (const ch of chapters) seen.add(ch);
  }
  return seen;
}

export function isTpFeasible(tp: Pick<Tp, 'chapitres'>, seen: ReadonlySet<string> | undefined): boolean {
  if (seen === undefined) return true;
  return tp.chapitres.every(ch => !MPI_CHAPTERS.has(ch) || seen.has(ch));
}

export function searchTp(
  entries: Tp[],
  query: string,
  started: ReadonlySet<string> = new Set(),
  filters: Filters = {},
  course?: CourseEntry[],
  opened: ReadonlySet<string> = new Set(),
  recent: readonly string[] = [],
): Tp[] {
  return entries
    .filter(tp => matchesTp(tp, query, filters, course))
    .sort((a, b) =>
      tpPriority(a.id, opened, recent, started) - tpPriority(b.id, opened, recent, started)
      || displayTitle(a, course).localeCompare(displayTitle(b, course), 'fr', { numeric: true }));
}
