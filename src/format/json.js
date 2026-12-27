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
/**
 * Report duplicate attribute names in the raw JSON text, the one error class
 * the markup and compact readers catch while reading and the JSON reader
 * cannot: JSON.parse keeps the last duplicate key, so by the time the tree is
 * walked the first value is gone. Runs on text JSON.parse has already
 * accepted, skips strings (a key shape inside a string never counts), and
 * only checks the attribute object of each element, named by its first array
 * item. Only scalar-valued occurrences count: a repeated name whose every
 * value is an object or array is a type error, which the tree walk reports
 * as E_JSON_STRUCTURE with the better message. Throws the first duplicate it
 * finds, as the other readers do.
 * @param {string} text The full document text
 * @param {LineIndex} lineIndex
 * @param {number} start Offset where the JSON begins (past a byte-order mark)
 */
export function reportDuplicateJsonAttributes(text, lineIndex, start = 0) {
  const n = text.length;
  const BACKSLASH = String.fromCharCode(92);
  const isSpace = (c) => c === ' ' || c === '\t' || c === '\r' || c === '\n';
  const skipWs = (i) => {
    while (i < n && isSpace(text[i])) i++;
    return i;
  };
  const readString = (i) => {
    // i is at the opening quote; returns the index of the closing one, or -1.
    i++;
    while (i < n) {
      const c = text[i];
      if (c === BACKSLASH) i += 2;
      else if (c === '"') return i;
      else i++;
    }
    return -1;
  };
  // Array frames track JsonML positions: how many items the array has seen,
  // whether the first was the element name, and that name. When index 1 opens
  // an object over a named element, that object is the attribute object.
  const stack = [];
  let dup = null;
  let i = skipWs(start);
  while (i < n && !dup) {
    const c = text[i];
    if (c === ',') {
      i++;
    } else if (c === '[') {
      stack.push({type: 'array', index: 0, firstIsString: false, owner: null});
      i++;
    } else if (c === '{') {
      const parent = stack[stack.length - 1];
      const isAttrs = !!parent && parent.type === 'array' && parent.index === 1 && parent.firstIsString && parent.owner !== '#comment';
      stack.push({type: 'object', keys: new Map(), isAttrs, owner: isAttrs ? parent.owner : null});
      i++;
    } else if (c === ']' || c === '}') {
      const frame = stack.pop();
      if (frame && frame.isAttrs) {
        for (const [name, rec] of frame.keys) {
          if (rec.scalars > 1) {
            dup = {name, owner: frame.owner, offset: rec.secondOffset, length: rec.secondLen};
            break;
          }
        }
      }
      const parent = stack[stack.length - 1];
      if (parent && parent.type === 'array') parent.index++;
      i++;
    } else if (c === '"') {
      const end = readString(i);
      if (end < 0) break;
      const j = skipWs(end + 1);
      const frame = stack[stack.length - 1];
      if (text[j] === ':') {
        // A key. A value that is an object or array is not an attribute
        // value at all; the tree walk reports that as E_JSON_STRUCTURE with
        // a better message, so only scalar-valued occurrences count here.
        const k = skipWs(j + 1);
        const scalar = k < n && text[k] !== '{' && text[k] !== '[';
        if (frame && frame.type === 'object') {
          let name = null;
          try {
            name = JSON.parse(text.slice(i, end + 1));
          } catch {
            // impossible on text JSON.parse accepted
          }
          if (typeof name === 'string') {
            const rec = frame.keys.get(name) || {scalars: 0, secondOffset: -1, secondLen: 0};
            if (scalar) {
              rec.scalars++;
              if (rec.scalars === 2) {
                rec.secondOffset = i + 1;
                rec.secondLen = end - i - 1;
              }
            }
            frame.keys.set(name, rec);
          }
        }
        i = j + 1;
      } else {
        // A string value: in JsonML the first item of an element array names it.
        if (frame && frame.type === 'array' && frame.index === 0) {
          try {
            frame.owner = JSON.parse(text.slice(i, end + 1));
          } catch {
            frame.owner = null;
          }
          frame.firstIsString = true;
        }
        if (frame && frame.type === 'array') frame.index++;
        i = end + 1;
      }
    } else {
      // A number, true, false or null value runs to the next delimiter.
      let j = i;
      while (j < n && !isSpace(text[j]) && text[j] !== ',' && text[j] !== ']' && text[j] !== '}') j++;
      const frame = stack[stack.length - 1];
      if (frame && frame.type === 'array') frame.index++;
      i = j;
    }
    i = skipWs(i);
  }
  if (dup) {
    const d = new Diagnostic({
      code: 'E_DUPLICATE_ATTRIBUTE',
      message: `Duplicate attribute '${dup.name}' on ${dup.owner}.`,
      offset: dup.offset,
      length: dup.length,
    });
    d.locate(lineIndex);
    throw new ES3DError([d], lineIndex);
  }
}

