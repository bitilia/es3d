// Entry point for reading ES3D documents in any of the surface syntaxes:
//   markup  (XML-like, canonical)      <es3d version="1"> ... </es3d>
//   compact (ES3D-C)                   es3d version=1  box s=2 ...
//   JSON    (JsonML-style)             ["es3d", {"version":"1"}, ...]
// All of them produce the same AST, which is then validated against the schema.

import { Document } from './ast.js';
import { Diagnostic, ES3DError, LineIndex } from './errors.js';
import { parseXml } from './xml-parser.js';
import { parseCompact } from './compact-parser.js';
import { validate } from './validator.js';
import { fromJsonTree, reportDuplicateJsonAttributes } from './json.js';

/** Detect the surface syntax of a text document. */
export function detectSyntax(text) {
  let i = 0;
  const n = text.length;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (;;) {
    while (i < n && /\s/.test(text[i])) i++;
    if (text.startsWith('//', i)) {
      const e = text.indexOf('\n', i);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const e = text.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    break;
  }
  const c = text[i];
  if (c === '<') return 'xml';
  if (c === '[' || c === '{') return 'json';
  return 'compact';
}

/** Find the first unexpected token when the JSON engine supplies no location. */
function scanJsonError(text, start) {
  const stack = [];
  const token = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  const whitespace = /[ \t\r\n]*/y;
  let i = start;
  let expect = 'value';
  while (i < text.length) {
    whitespace.lastIndex = i;
    whitespace.exec(text);
    i = whitespace.lastIndex;
    const c = text[i];
    const close = stack.at(-1);
    if (expect === 'separator') {
      if (c === close) stack.pop();
      else if (c === ',' && close) expect = close === '}' ? 'key' : 'value';
      else return i;
    } else if (expect === 'colon') {
      if (c !== ':') return i;
      expect = 'value';
    } else if (expect === 'value' && (c === '[' || c === '{')) {
      stack.push(c === '[' ? ']' : '}');
      expect = c === '[' ? 'value' : 'key';
      whitespace.lastIndex = i + 1;
      whitespace.exec(text);
      i = whitespace.lastIndex;
      if (text[i] === stack.at(-1)) {
        stack.pop();
        expect = 'separator';
      } else continue;
    } else {
      if (expect === 'key' && c !== '"') return i;
      token.lastIndex = i;
      if (!token.exec(text)) {
        // Point inside a partially typed literal, or at the end of an unfinished string.
        const literal = ({ t: 'true', f: 'false', n: 'null' })[c];
        if (literal) {
          let j = 0;
          while (j < literal.length && text[i + j] === literal[j]) j++;
          return i + j;
        }
        return c === '"' ? text.length : i;
      }
      i = token.lastIndex - 1;
      expect = expect === 'key' ? 'colon' : 'separator';
    }
    i++;
  }
  return i;
}

function failedDocument(err, syntax, text, lineIndex) {
  const doc = new Document({ root: null, syntax, source: text });
  doc.lineIndex = lineIndex;
  doc.diagnostics = err instanceof ES3DError ? err.diagnostics : [new Diagnostic({ code: 'E_INTERNAL', message: String(err && err.message ? err.message : err) })];
  return doc;
}

/**
 * Parse (and by default validate) an ES3D document.
 * Never throws for malformed input: problems are reported in doc.diagnostics.
 * @param {string|ArrayBuffer|Uint8Array} input
 * @param {{syntax?: 'xml'|'compact'|'json', validate?: boolean}} [opts]
 * @returns {Document}
 */
export function parse(input, opts = {}) {
  if (typeof input !== 'string') input = new TextDecoder('utf-8').decode(input instanceof Uint8Array ? input : new Uint8Array(input));
  const text = input;
  const syntax = opts.syntax || detectSyntax(text);
  const lineIndex = new LineIndex(text);
  let doc;
  try {
    if (syntax === 'xml') doc = parseXml(text, lineIndex);
    else if (syntax === 'compact') doc = parseCompact(text, lineIndex);
    else if (syntax === 'json') {
      let tree;
      const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
      try {
        tree = JSON.parse(text.slice(start));
      } catch (e) {
        // (duplicated-key reporting runs after this catch, on valid JSON)
        const position = /position (\d+)(?: \(line \d+ column \d+\))?$/.exec(e.message);
        const location = /line (\d+) column (\d+)\)?$/.exec(e.message);
        let offset;
        if (position) offset = start + Number(position[1]);
        else if (location) {
          const line = Number(location[1]);
          offset = lineIndex.offsetOf(line, Number(location[2])) + (line === 1 ? start : 0);
        } else offset = scanJsonError(text, start);
        const d = new Diagnostic({ code: 'E_JSON', message: `Invalid JSON: ${e.message}`, offset, length: 1 });
        d.locate(lineIndex);
        throw new ES3DError([d], lineIndex);
      }
      reportDuplicateJsonAttributes(text, lineIndex, start);
      doc = fromJsonTree(tree, text);
      doc.lineIndex = lineIndex;
    } else throw new Error(`Unknown syntax '${syntax}'`);
  } catch (e) {
    return failedDocument(e, syntax, text, lineIndex);
  }
  if (!doc.lineIndex) doc.lineIndex = lineIndex;
  return opts.validate === false ? doc : validate(doc);
}

/** Parse and throw an ES3DError when the document has errors. */
export function parseStrict(input, opts = {}) {
  const doc = parse(input, opts);
  if (!doc.ok) throw new ES3DError(doc.errors, doc.lineIndex);
  return doc;
}

/** Element name written in a message, if it has one (`<x-anchors>`). */
function mentionedElement(message) {
  const m = /<([^<>\s]+)>/.exec(message || '');
  return m ? m[1] : '';
}

/**
 * Human-readable report of diagnostics. Repeated warnings with the same code, element and message
 * are shown once, at the first location, with a count. Errors are listed one by one.
 * @param {object|Array} source a document, a compile result, or a diagnostic list
 * @param {import('./errors.js').LineIndex} [lineIndex]
 */
export function formatDiagnostics(source, lineIndex) {
  if (!source) return '';
  const list = Array.isArray(source) ? source : source.diagnostics || [];
  const index = lineIndex || source.lineIndex || (source.doc && source.doc.lineIndex) || null;
  const seen = new Map();
  const items = [];
  for (const d of list) {
    if (!d || d.severity !== 'warning') {
      items.push(d);
      continue;
    }
    const key = `${d.code}\0${mentionedElement(d.message)}\0${d.message}`;
    const prev = seen.get(key);
    if (prev) {
      prev.count++;
      continue;
    }
    const slot = { d, count: 1 };
    seen.set(key, slot);
    items.push(slot);
  }
  return items
    .map((item) => {
      if (!item || !item.d) return item.format(index);
      const text = item.d.format(index);
      if (item.count < 2) return text;
      return `${text}\n\nReported ${item.count} times. Showing the first.`;
    })
    .join('\n\n');
}
