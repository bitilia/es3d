// JsonML-style JSON representation of the ES3D AST (experimental surface syntax).
//
//   ["es3d", {"version": "1"},
//     ["box", {"size": "2", "material": "red"}],
//     ["#comment", " text "],
//     ["title", {}, "Text content"]]
//
// Attribute values stay strings so the mapping to the markup syntax is exact.

import { Attr, Comment, Document, Element } from './ast.js';
import { Diagnostic, ES3DError, LineIndex } from './errors.js';

export function toJsonTree(doc, { comments = false } = {}) {
  const conv = (el) => {
    const attrs = {};
    for (const a of el.attrs) attrs[a.name] = a.value;
    const arr = [el.name, attrs];
    if (el.text !== null && el.text !== undefined && el.text !== '') arr.push(el.text);
    for (const c of el.children) {
      if (c.type === 'element') arr.push(conv(c));
      else if (comments) arr.push(['#comment', c.text]);
    }
    return arr;
  };
  return conv(doc.root);
}

export function fromJsonTree(tree, source = null) {
  // Keep array indices separate from the human-readable path, which may contain arbitrary names.
  const keys = [];
  const fail = (message, path) => {
    const d = new Diagnostic({ code: 'E_JSON_STRUCTURE', message, path });
    if (source) {
      const { start, end } = locateJson(null, source, keys);
      d.offset = start;
      d.length = end - start;
      d.locate(new LineIndex(source));
    }
    throw new ES3DError([d]);
  };
  const conv = (node, path) => {
    if (!Array.isArray(node) || typeof node[0] !== 'string') fail('Expected an element array ["name", {attributes}, ...children].', path);
    if (node[0] === '#comment') return new Comment(String(node[1] ?? ''));
    const el = new Element(node[0]);
    let i = 1;
    if (node.length > 1 && node[1] !== null && typeof node[1] === 'object' && !Array.isArray(node[1])) {
      for (const [k, v] of Object.entries(node[1])) {
        if (typeof v === 'object' && v !== null) {
          keys.push(1, k);
          fail(`Attribute '${k}' must be a string or number.`, `${path} > @${k}`);
        }
        el.attrs.push(new Attr(k, String(v)));
      }
      i = 2;
    }
    for (; i < node.length; i++) {
      const c = node[i];
      if (typeof c === 'string') el.text = (el.text || '') + c;
      else {
        keys.push(i);
        el.appendChild(conv(c, `${path} > ${Array.isArray(c) ? c[0] : '?'}[${i}]`));
        keys.pop();
      }
    }
    el.selfClosing = el.children.length === 0 && el.text === null;
    return el;
  };
  const root = conv(tree, Array.isArray(tree) && typeof tree[0] === 'string' ? tree[0] : 'root');
  if (root.type !== 'element') fail('The root must be an element.', 'root');
  const doc = new Document({ root, syntax: 'json', source });
  if (source) locateJson(doc, source);
  return doc;
}

/**
 * Walk the JSON source and record start/end offsets on every node.
 * JSON.parse has already accepted `text`, so the scanner can assume well-formed JSON.
 */
export function locateJson(doc, text, keys = []) {
  const src = text;
  const n = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;

  const skip = () => {
    while (i < n) {
      const c = src.charCodeAt(i);
      if (c !== 32 && c !== 9 && c !== 10 && c !== 13) break;
      i++;
    }
  };

  const readString = () => {
    const start = i;
    i++;
    let escaped = false;
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        escaped = true;
        i += 2;
        continue;
      }
      if (c === '"') {
        i++;
        return { start, end: i, innerStart: start + 1, innerEnd: i - 1, escaped };
      }
      i++;
    }
    return { start, end: i, innerStart: start + 1, innerEnd: i, escaped };
  };

  const skipValue = () => {
    skip();
    const start = i;
    const c = src[i];
    if (c === '"') {
      const s = readString();
      return { start: s.start, end: s.end, innerStart: s.innerStart, innerEnd: s.innerEnd, quote: '"', escaped: s.escaped };
    }
    if (c === '{' || c === '[') {
      const open = c;
      const close = c === '{' ? '}' : ']';
      let depth = 0;
      while (i < n) {
        const ch = src[i];
        if (ch === '"') {
          readString();
          continue;
        }
        if (ch === open) depth++;
        else if (ch === close) {
          depth--;
          i++;
          if (depth === 0) return { start, end: i, innerStart: start, innerEnd: i, quote: '', escaped: false };
          continue;
        }
        i++;
      }
      return { start, end: i, innerStart: start, innerEnd: i, quote: '', escaped: false };
    }
    while (i < n && !/[\s,\]\}]/.test(src[i])) i++;
    return { start, end: i, innerStart: start, innerEnd: i, quote: '', escaped: false };
  };

  const keyName = (s) => {
    try {
      return JSON.parse(src.slice(s.start, s.end));
    } catch {
      return src.slice(s.innerStart, s.innerEnd);
    }
  };

  const locateComment = (c) => {
    skip();
    c.start = i;
    if (src[i] === '[') i++;
    skip();
    if (src[i] === '"') readString();
    skip();
    if (src[i] === ',') {
      i++;
      skipValue();
    }
    skip();
    if (src[i] === ']') i++;
    c.end = i;
  };

  const locateElement = (el) => {
    skip();
    el.start = i;
    if (src[i] === '[') i++;
    skip();
    if (src[i] === '"') {
      const name = readString();
      el.nameStart = name.start;
      el.nameEnd = name.end;
    }
    el.openEnd = el.nameEnd;
    skip();
    if (src[i] === ',') {
      const afterComma = i;
      i++;
      skip();
      if (src[i] === '{') {
        i++;
        skip();
        while (i < n && src[i] !== '}') {
          if (src[i] !== '"') break;
          const key = readString();
          skip();
          if (src[i] === ':') i++;
          const val = skipValue();
          const attr = el.attrNode(keyName(key));
          if (attr) {
            attr.nameStart = key.innerStart;
            attr.nameEnd = key.innerEnd;
            if (val.quote === '"') {
              attr.valueStart = val.innerStart;
              attr.valueEnd = val.innerEnd;
              attr.quote = '"';
            } else {
              attr.valueStart = val.start;
              attr.valueEnd = val.end;
              attr.quote = '';
            }
            attr.decoded = val.escaped;
          }
          skip();
          if (src[i] === ',') {
            i++;
            skip();
          }
        }
        if (src[i] === '}') i++;
        el.openEnd = i;
      } else {
        i = afterComma;
      }
    }

    let childIndex = 0;
    skip();
    while (src[i] === ',') {
      i++;
      skip();
      if (src[i] === '"') {
        const s = readString();
        if (el.textStart < 0) el.textStart = s.start;
        el.textEnd = s.end;
      } else if (src[i] === '[') {
        const child = el.children[childIndex++];
        if (!child) skipValue();
        else if (child.type === 'comment') locateComment(child);
        else locateElement(child);
      } else {
        skipValue();
      }
      skip();
    }
    if (src[i] === ']') i++;
    el.end = i;
    el.closeStart = i > 0 ? i - 1 : -1;
    el.selfClosing = el.children.length === 0 && el.text === null;
  };

  if (doc) {
    if (doc.root) locateElement(doc.root);
    return;
  }

  // On a structure error there is no AST. Follow just the failing value's path.
  for (const key of keys) {
    skip();
    i++; // opening bracket or brace
    if (typeof key === 'number') {
      for (let index = 0; index < key; index++) {
        skipValue();
        skip();
        i++; // comma
      }
    } else {
      // An attribute is the last step. JSON.parse keeps the last duplicate key.
      let match;
      skip();
      while (src[i] === '"') {
        const name = keyName(readString());
        skip();
        i++; // colon
        const value = skipValue();
        if (name === key) match = value;
        skip();
        if (src[i] !== ',') break;
        i++;
        skip();
      }
      return match;
    }
  }
  return skipValue();
}
