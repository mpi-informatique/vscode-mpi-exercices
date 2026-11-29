import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { mask } from './typst';

const refCache = new Map<string, string>();
const mp2iCache = new Map<string, string>();

const extractScript = `
import json, sys
sys.path.insert(0, "scripts")
res = {}
if sys.argv[1]:
    from reference import charger_reference
    res["notes-reference"] = json.dumps(charger_reference(sys.argv[1], sys.argv[2]), ensure_ascii=False)
if sys.argv[3]:
    from mp2i import moyennes_mp2i
    res["mp2i"] = json.dumps(moyennes_mp2i(sys.argv[3], sys.argv[4]), ensure_ascii=False)
print(json.dumps(res, ensure_ascii=False))
`.trim();

export function disposeBilanInputs(): void {
  refCache.clear();
  mp2iCache.clear();
}

export function bilanRevision(text: string): string | undefined {
  return /\brevision-notes\s*:\s*"([0-9a-f]{40})"/.exec(mask(text, false))?.[1];
}

export function bilanYearDir(root: string, source: string): string | undefined {
  const parts = source.split('/');
  if (parts[0] !== 'corrections' || parts.length < 4) return undefined;
  return path.join(root, ...parts.slice(0, -3));
}

export type PythonRunner = (args: string[], signal?: AbortSignal) => Promise<string>;

// Même contrat que scripts/build.py : notes figées et moyennes MP2I passées en --input.
export async function bilanInputs(root: string, source: string, text: string, run: PythonRunner, signal?: AbortSignal): Promise<string[]> {
  const rev = bilanRevision(text);
  const needRef = !!rev && existsSync(path.join(root, 'scripts/reference.py'));
  const dir = path.dirname(source);
  const refKey = needRef ? `${root}\0${dir}\0${rev}` : undefined;
  const cachedRef = refKey ? refCache.get(refKey) : undefined;

  const yearDir = bilanYearDir(root, source);
  const ods = yearDir ? path.join(yearDir, 'notes-mp2i.ods') : '';
  const csv = yearDir ? path.join(yearDir, 'liste-classe.csv') : '';
  const needMp2i = !!yearDir && existsSync(ods) && existsSync(csv) && existsSync(path.join(root, 'scripts/mp2i.py'));
  let mp2iKey: string | undefined;
  if (needMp2i) {
    const [sOds, sCsv] = await Promise.all([stat(ods), stat(csv)]);
    mp2iKey = `${yearDir}\0${sOds.mtimeMs}\0${sCsv.mtimeMs}`;
  }
  const cachedMp2i = mp2iKey ? mp2iCache.get(mp2iKey) : undefined;

  const fetchRef = needRef && cachedRef === undefined;
  const fetchMp2i = needMp2i && cachedMp2i === undefined;
  let fetched: Record<string, string> = {};
  if (fetchRef || fetchMp2i) {
    const stdout = await run([
      '-c', extractScript,
      fetchRef ? dir : '', fetchRef ? rev! : '',
      fetchMp2i ? ods : '', fetchMp2i ? csv : '',
    ], signal);
    fetched = JSON.parse(stdout);
    if (refKey && fetched['notes-reference'] !== undefined) refCache.set(refKey, fetched['notes-reference']);
    if (mp2iKey && fetched.mp2i !== undefined) mp2iCache.set(mp2iKey, fetched.mp2i);
  }

  const res: string[] = [];
  const refVal = cachedRef ?? fetched['notes-reference'];
  if (refVal !== undefined) res.push('--input', `notes-reference=${refVal}`);
  const mp2iVal = cachedMp2i ?? fetched.mp2i;
  if (mp2iVal !== undefined) res.push('--input', `mp2i=${mp2iVal}`);
  return res;
}
