export interface OcamlPhrase { code: string; line: number }
export interface OcamlTestCase { name: string; expr: string; line: number }
export interface ExtractedOcamlTests { prelude: string; tests: OcamlTestCase[] }
export interface OcamlDiagnostics { errors: string[]; exceptions: string[]; warnings: string[] }

interface Token {
  kind: 'word' | 'lit' | 'op' | 'punct' | 'semi2' | 'directive';
  text: string;
  start: number;
  end: number;
  line: number;
}

const OPENERS = new Set(['(', '[', '[|', '{', '{<', '[<', 'begin', 'struct', 'sig', 'object']);
const CLOSERS = new Set([')', ']', '|]', '}', '>}', '>]', 'end']);
const DECL_KEYWORDS = new Set(['type', 'exception', 'open', 'module', 'include', 'external', 'class']);
const DECL_PREFIX = new Set(['let', 'with', 'and', 'module', 'open', 'include', 'rec', 'nonrec', 'private', 'virtual', 'mutable']);
const EXPR_STARTER_WORDS = new Set([
  'in', 'then', 'else', 'do', 'if', 'while', 'for', 'to', 'downto', 'match', 'try', 'with', 'when',
  'fun', 'function', 'assert', 'lazy', 'mod', 'land', 'lor', 'lxor', 'lsl', 'lsr', 'asr', 'or', 'and',
]);

function countNewlines(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === '\n') n++;
  return n;
}

function skipString(code: string, start: number): { end: number; lines: number } | null {
  let i = start + 1;
  let lines = 0;
  while (i < code.length) {
    const c = code[i];
    if (c === '\\') {
      if (i + 1 < code.length && code[i + 1] === '\n') lines++;
      i += 2;
    } else if (c === '"') {
      return { end: i + 1, lines };
    } else {
      if (c === '\n') lines++;
      i++;
    }
  }
  return null;
}

function skipQuotedString(code: string, start: number): { end: number; lines: number } | null {
  const m = /^\{([a-z_]*)\|/.exec(code.slice(start));
  if (!m) return null;
  const close = `|${m[1]}}`;
  const idx = code.indexOf(close, start + m[0].length);
  if (idx < 0) return null;
  const end = idx + close.length;
  return { end, lines: countNewlines(code.slice(start, end)) };
}

function tokenizeOcaml(code: string): { tokens: Token[]; unclosed: boolean } {
  const tokens: Token[] = [];
  const n = code.length;
  let i = 0;
  let line = 1;
  let lineStart = true;

  while (i < n) {
    const c = code[i];
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '\n') { line++; i++; lineStart = true; continue; }

    // Directive en début de ligne : # 1 "file.ml" (ignorée) ou #mod_use / #use / #load.
    if (lineStart && c === '#') {
      const rest = code.slice(i);
      const lineDir = /^#\s*\d+[^\n]*/.exec(rest);
      if (lineDir) { i += lineDir[0].length; lineStart = false; continue; }
      const topDir = /^#[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      if (topDir) {
        tokens.push({ kind: 'directive', text: topDir[0], start: i, end: i + topDir[0].length, line });
        i += topDir[0].length;
        lineStart = false;
        continue;
      }
    }
    lineStart = false;

    // Commentaires imbriqués (* ... *)
    if (c === '(' && code[i + 1] === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (code[i] === '(' && code[i + 1] === '*') { depth++; i += 2; }
        else if (code[i] === '*' && code[i + 1] === ')') { depth--; i += 2; }
        else if (code[i] === '"') {
          const s = skipString(code, i);
          if (!s) return { tokens, unclosed: true };
          line += s.lines; i = s.end;
        } else if (code[i] === '{') {
          const q = skipQuotedString(code, i);
          if (q) { line += q.lines; i = q.end; }
          else i++;
        } else {
          if (code[i] === '\n') line++;
          i++;
        }
      }
      if (depth > 0) return { tokens, unclosed: true };
      continue;
    }

    if (c === '"') {
      const s = skipString(code, i);
      if (!s) return { tokens, unclosed: true };
      tokens.push({ kind: 'lit', text: code.slice(i, s.end), start: i, end: s.end, line });
      line += s.lines;
      i = s.end;
      continue;
    }

    if (c === '{') {
      const q = skipQuotedString(code, i);
      if (q) {
        tokens.push({ kind: 'lit', text: code.slice(i, q.end), start: i, end: q.end, line });
        line += q.lines;
        i = q.end;
        continue;
      }
    }

    if (c === "'") {
      const rest = code.slice(i);
      const ch = /^'(?:[^'\\\r\n]|\\(?:[\\'"ntbr ]|[0-9]{3}|x[0-9a-fA-F]{2}|o[0-3][0-7]{2}))'/.exec(rest);
      if (ch) {
        tokens.push({ kind: 'lit', text: ch[0], start: i, end: i + ch[0].length, line });
        i += ch[0].length;
        continue;
      }
      const tvar = /^'[A-Za-z_][A-Za-z0-9_']*/.exec(rest);
      if (tvar) {
        tokens.push({ kind: 'word', text: tvar[0], start: i, end: i + tvar[0].length, line });
        i += tvar[0].length;
        continue;
      }
      tokens.push({ kind: 'punct', text: "'", start: i, end: i + 1, line });
      i++;
      continue;
    }

    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_']/.test(code[j])) j++;
      const word = code.slice(i, j);
      if ((word === 'let' || word === 'and') && j < n && /[!$%&*+\-/<=>?@^|~:.]/.test(code[j])) {
        let k = j;
        while (k < n && /[!$%&*+\-/<=>?@^|~:.]/.test(code[k])) k++;
        tokens.push({ kind: 'op', text: code.slice(i, k), start: i, end: k, line });
        i = k;
        continue;
      }
      tokens.push({ kind: 'word', text: word, start: i, end: j, line });
      i = j;
      continue;
    }

    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && (/[0-9A-Za-z_]/.test(code[j]) || (code[j] === '.' && code[j + 1] !== '.'))) j++;
      tokens.push({ kind: 'lit', text: code.slice(i, j), start: i, end: j, line });
      i = j;
      continue;
    }

    const two = code.slice(i, i + 2);
    if (two === ';;') {
      tokens.push({ kind: 'semi2', text: ';;', start: i, end: i + 2, line });
      i += 2;
      continue;
    }
    if (two === '[|' || two === '|]' || two === '{<' || two === '>}' || two === '[<' || two === '>]') {
      tokens.push({ kind: 'punct', text: two, start: i, end: i + 2, line });
      i += 2;
      continue;
    }
    if ('()[]{};,'.includes(c)) {
      tokens.push({ kind: 'punct', text: c, start: i, end: i + 1, line });
      i++;
      continue;
    }
    if (/[!$%&*+\-./:<=>?@^|~#]/.test(c)) {
      let j = i + 1;
      while (j < n && /[!$%&*+\-./:<=>?@^|~#]/.test(code[j])) j++;
      tokens.push({ kind: 'op', text: code.slice(i, j), start: i, end: j, line });
      i = j;
      continue;
    }

    tokens.push({ kind: 'punct', text: c, start: i, end: i + 1, line });
    i++;
  }

  return { tokens, unclosed: false };
}

function isExprStarter(tok: Token): boolean {
  if (tok.kind === 'op') return true;
  if (tok.kind === 'punct') return tok.text === ';' || tok.text === ',';
  return tok.kind === 'word' && EXPR_STARTER_WORDS.has(tok.text);
}

export function splitOcamlPhrases(code: string): { phrases: OcamlPhrase[]; unclosed: boolean } {
  const { tokens, unclosed } = tokenizeOcaml(code);
  const phrases: OcamlPhrase[] = [];
  let start = -1;
  let startLine = 1;
  let depth = 0;
  let prev: Token | null = null;

  const flush = (end: number) => {
    if (start < 0) return;
    const text = code.slice(start, end).trim();
    if (text) phrases.push({ code: text, line: startLine });
    start = -1;
  };

  for (const tok of tokens) {
    if (tok.kind === 'semi2' && depth === 0) {
      flush(tok.start);
      prev = null;
      continue;
    }
    if (start >= 0 && depth === 0 && prev !== null) {
      const startsNew =
        tok.kind === 'directive'
        || (tok.kind === 'word' && tok.text === 'let' && !isExprStarter(prev))
        || (tok.kind === 'word' && DECL_KEYWORDS.has(tok.text) && !DECL_PREFIX.has(prev.text) && prev.text !== '=' && prev.text !== ':');
      if (startsNew) flush(tok.start);
    }
    if (start < 0) {
      start = tok.start;
      startLine = tok.line;
    }
    if (OPENERS.has(tok.text)) depth++;
    else if (CLOSERS.has(tok.text)) depth = Math.max(0, depth - 1);
    prev = tok;
  }
  flush(code.length);
  return { phrases, unclosed };
}

function unescapeOcamlString(lit: string): string | null {
  if (!lit.startsWith('"') || !lit.endsWith('"')) return null;
  let out = '';
  for (let i = 1; i < lit.length - 1; i++) {
    if (lit[i] !== '\\') { out += lit[i]; continue; }
    const next = lit[++i];
    if (next === 'n') out += '\n';
    else if (next === 't') out += '\t';
    else if (next === 'r') out += '\r';
    else if (next === '"' || next === '\\' || next === "'") out += next;
    else out += next ?? '';
  }
  return out;
}

export function extractOcamlTests(testCode: string): ExtractedOcamlTests | null {
  const { tokens, unclosed } = tokenizeOcaml(testCode);
  if (unclosed) return null;

  let depth = 0;
  let letIdx = -1;
  let listOpenIdx = -1;
  for (let i = 0; i + 3 < tokens.length; i++) {
    const t = tokens[i];
    if (depth === 0 && t.kind === 'word' && t.text === 'let'
      && tokens[i + 1].kind === 'word' && tokens[i + 1].text === '_tp_tests'
      && tokens[i + 2].text === '=' && tokens[i + 3].text === '[') {
      letIdx = i;
      listOpenIdx = i + 3;
      break;
    }
    if (OPENERS.has(t.text)) depth++;
    else if (CLOSERS.has(t.text)) depth = Math.max(0, depth - 1);
  }
  if (letIdx < 0) return null;

  const items: Token[][] = [];
  let cur: Token[] = [];
  let inner = 0;
  let listCloseIdx = -1;
  for (let i = listOpenIdx + 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (inner === 0 && t.text === ']') {
      if (cur.length) items.push(cur);
      listCloseIdx = i;
      break;
    }
    if (inner === 0 && t.text === ';') {
      if (cur.length) items.push(cur);
      cur = [];
      continue;
    }
    if (OPENERS.has(t.text)) inner++;
    else if (CLOSERS.has(t.text)) inner = Math.max(0, inner - 1);
    cur.push(t);
  }
  if (listCloseIdx < 0 || !items.length) return null;

  const tests: OcamlTestCase[] = [];
  for (const raw of items) {
    let slice = raw;
    if (slice.length >= 2 && slice[0].text === '(' && slice[slice.length - 1].text === ')') {
      slice = slice.slice(1, -1);
    }
    let d = 0;
    let comma = -1;
    for (let i = 0; i < slice.length; i++) {
      if (d === 0 && slice[i].text === ',') { comma = i; break; }
      if (OPENERS.has(slice[i].text)) d++;
      else if (CLOSERS.has(slice[i].text)) d = Math.max(0, d - 1);
    }
    if (comma !== 1 || slice[0].kind !== 'lit' || comma + 1 >= slice.length) return null;
    const name = unescapeOcamlString(slice[0].text);
    if (!name) return null;
    const first = slice[comma + 1];
    const last = slice[slice.length - 1];
    tests.push({ name, expr: testCode.slice(first.start, last.end).trim(), line: first.line });
  }

  return { prelude: testCode.slice(0, tokens[letIdx].start), tests };
}

export function extractOcamlDiagnostics(output: string): OcamlDiagnostics {
  const errors: string[] = [];
  const exceptions: string[] = [];
  const warnings: string[] = [];
  const lines = output.split(/\r?\n/);

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^(?:File ".*", line \d+|Line \d+, characters \d+)/.test(line)) {
      const block = [line];
      i++;
      while (i < lines.length && (/^\s*\d+\s*\|/.test(lines[i]) || /^\s*\^+\s*$/.test(lines[i]))) {
        block.push(lines[i++]);
      }
      if (i < lines.length && /^(?:Error:|Warning\b)/.test(lines[i])) {
        const isWarn = lines[i].startsWith('Warning');
        block.push(lines[i++]);
        while (i < lines.length && (/^(?:\s+|Hint:)/.test(lines[i])) && lines[i].trim() !== '') {
          block.push(lines[i++]);
        }
        (isWarn ? warnings : errors).push(block.join('\n').trim());
      }
      continue;
    }
    if (line.startsWith('Error:')) {
      const block = [line];
      i++;
      while (i < lines.length && (/^(?:\s+|Hint:)/.test(lines[i])) && lines[i].trim() !== '') {
        block.push(lines[i++]);
      }
      errors.push(block.join('\n').trim());
      continue;
    }
    if (line.startsWith('Exception:')) {
      const block = [line];
      i++;
      if (line.trim() === 'Exception:' && i < lines.length && lines[i].trim() !== '') {
        block.push(lines[i++]);
      }
      while (i < lines.length && /^\s+/.test(lines[i]) && lines[i].trim() !== '') {
        block.push(lines[i++]);
      }
      exceptions.push(block.join('\n').trim());
      continue;
    }
    i++;
  }
  return { errors, exceptions, warnings };
}

export function formatTestCompileError(section: string): string {
  const diag = extractOcamlDiagnostics(section);
  if (diag.errors.length) {
    const cleaned = diag.errors
      .map(block => block.split('\n').filter(l => !/^(?:File ".*", line \d+|Line \d+, characters \d+|\s*\d+\s*\||\s*\^+\s*$)/.test(l)).join('\n').trim())
      .filter(Boolean)
      .join('\n');
    return cleaned.replace(/^Error:\s*/, '') || diag.errors.join('\n');
  }
  if (diag.exceptions.length) return diag.exceptions.join('\n');
  return section.trim() || 'échec de compilation du test';
}
