// Lossless source edits for the inspector and the scene tree: the smallest text
// replacement, from the ranges the parsers recorded, so the user's layout stays. Works
// for markup, compact and JSON syntax.

import { attrSpec } from '../format/schema.js';

function escXml(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

function quoteCompact(v) {
  if (v !== '' && !/[\s{};"\\]/.test(v)) return v;
  return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
}

function jsonString(v) {
  return JSON.stringify(String(v));
}

function skipWsFwd(src, i) {
  while (i < src.length && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r')) i++;
  return i;
}

function skipWsBack(src, i) {
  while (i > 0 && (src[i - 1] === ' ' || src[i - 1] === '\t' || src[i - 1] === '\n' || src[i - 1] === '\r')) i--;
  return i;
}

/** Expand a JSON member or element so one neighbouring comma goes with it. */
function jsonWithComma(src, start, end) {
  const after = skipWsFwd(src, end);
  if (src[after] === ',') return { start, end: after + 1 };
  const before = skipWsBack(src, start);
  if (before > 0 && src[before - 1] === ',') return { start: before - 1, end };
  return { start, end };
}

function jsonAttrObject(doc, el) {
  const src = doc.source;
  let i = skipWsFwd(src, el.nameEnd);
  if (src[i] !== ',') return null;
  i = skipWsFwd(src, i + 1);
  if (src[i] !== '{') return null;
  return { start: i, end: el.openEnd };
}

function setJsonAttributeEdit(doc, el, canonical, raw) {
  const a = el.attrIndex ? el.attrIndex[canonical] : el.attrNode(canonical);
  if (a && a.valueStart >= 0) {
    if (a.quote === '"') return { start: a.valueStart, end: a.valueEnd, text: jsonString(raw).slice(1, -1) };
    return { start: a.valueStart, end: a.valueEnd, text: jsonString(raw) };
  }
  const pair = `${jsonString(canonical)}: ${jsonString(raw)}`;
  const obj = jsonAttrObject(doc, el);
  if (obj) {
    const inner = doc.source.slice(obj.start + 1, obj.end - 1);
    const insert = /^[ \t\n\r]*$/.test(inner) ? pair : `, ${pair}`;
    return { start: obj.end - 1, end: obj.end - 1, text: insert };
  }
  return { start: el.nameEnd, end: el.nameEnd, text: `, {${pair}}` };
}

function removeJsonAttributeEdit(doc, el, canonical) {
  const a = el.attrIndex ? el.attrIndex[canonical] : el.attrNode(canonical);
  if (!a || a.nameStart < 0) return null;
  const src = doc.source;
  let start = a.nameStart > 0 && src[a.nameStart - 1] === '"' ? a.nameStart - 1 : a.nameStart;
  let end = a.valueEnd;
  if (a.quote === '"' && src[end] === '"') end += 1;
  ({ start, end } = jsonWithComma(src, start, end));
  return { start, end, text: '' };
}

function deleteJsonElementEdit(doc, el) {
  if (el.start < 0 || el.end < 0) return null;
  const src = doc.source;
  let { start, end } = jsonWithComma(src, el.start, el.end);
  const ls = src.lastIndexOf('\n', start - 1) + 1;
  let le = src.indexOf('\n', end);
  if (le < 0) le = src.length;
  if (/^[ \t]*$/.test(src.slice(ls, start)) && /^[ \t]*\r?$/.test(src.slice(end, le))) {
    start = ls;
    end = Math.min(src.length, le + 1);
  }
  return { start, end, text: '' };
}

function appendJsonChildEdit(doc, parent, snippet) {
  const src = doc.source;
  const text = snippet.json;
  const close = parent.closeStart >= 0 ? parent.closeStart : parent.end - 1;
  if (close < 0) return null;
  const kids = parent.children.filter((c) => c.type === 'element');
  const lastKid = kids[kids.length - 1];
  const before = skipWsBack(src, close);
  const pretty = src.slice(parent.start, parent.end).includes('\n');
  if (!pretty) return { start: before, end: before, text: `, ${text}` };
  const childIndent = lastKid && lastKid.start >= 0 ? indentOf(src, lastKid.start) : indentOf(src, parent.start) + ' ';
  return { start: before, end: before, text: `,\n${childIndent}${text}` };
}

/** Edit that sets an attribute (by canonical name) to a raw value. */
export function setAttributeEdit(doc, el, canonical, raw) {
  if (doc.syntax === 'json') return setJsonAttributeEdit(doc, el, canonical, raw);
  const a = el.attrIndex ? el.attrIndex[canonical] : null;
  const compact = doc.syntax === 'compact';
  if (a && a.valueStart >= 0) {
    if (!compact) {
      return { start: a.valueStart, end: a.valueEnd, text: a.quote === "'" ? raw.replace(/&/g, '&amp;').replace(/'/g, '&apos;').replace(/</g, '&lt;') : escXml(raw) };
    }
    if (a.quote === '#' || a.quote === '@') {
      if (/^[A-Za-z_][\w.:-]*$/.test(raw)) return { start: a.valueStart, end: a.valueEnd, text: raw };
      // not representable as a header token: rewrite as a normal attribute
      return { start: a.nameStart, end: a.valueEnd, text: `${canonical}=${quoteCompact(raw)}` };
    }
    if (a.quote === '"') return { start: a.valueStart - 1, end: a.valueEnd + 1, text: quoteCompact(raw) === raw ? `"${raw}"` : quoteCompact(raw) };
    return { start: a.valueStart, end: a.valueEnd, text: quoteCompact(raw) };
  }
  const name = canonical;
  if (!compact) {
    const lastAttr = el.attrs.length ? el.attrs[el.attrs.length - 1] : null;
    const pos = lastAttr && lastAttr.valueEnd >= 0 ? lastAttr.valueEnd + 1 : el.nameEnd;
    return { start: pos, end: pos, text: ` ${name}="${escXml(raw)}"` };
  }
  const pos = el.openEnd >= 0 ? el.openEnd : el.nameEnd;
  return { start: pos, end: pos, text: ` ${name}=${quoteCompact(raw)}` };
}

/** Edit that removes an attribute. */
export function removeAttributeEdit(doc, el, canonical) {
  if (doc.syntax === 'json') return removeJsonAttributeEdit(doc, el, canonical);
  const a = el.attrIndex ? el.attrIndex[canonical] : null;
  if (!a || a.nameStart < 0) return null;
  const src = doc.source;
  let start = a.nameStart;
  while (start > 0 && (src[start - 1] === ' ' || src[start - 1] === '\t')) start--;
  if (start > 0 && src[start - 1] === '\n') {
    // attribute on its own line: remove the line break too
    let s2 = start - 1;
    if (s2 > 0 && src[s2 - 1] === '\r') s2--;
    start = s2;
  }
  let end = a.valueEnd;
  if (a.quote === '"' || a.quote === "'") end += 1;
  return { start, end, text: '' };
}

/** Edit that deletes an element (and its line, when it is alone on it). */
export function deleteElementEdit(doc, el) {
  if (doc.syntax === 'json') return deleteJsonElementEdit(doc, el);
  const src = doc.source;
  let start = el.start;
  let end = el.end;
  if (start < 0 || end < 0) return null;
  const ls = src.lastIndexOf('\n', start - 1) + 1;
  let le = src.indexOf('\n', end);
  if (le < 0) le = src.length;
  if (/^[ \t]*$/.test(src.slice(ls, start)) && /^[ \t;]*\r?$/.test(src.slice(end, le))) {
    start = ls;
    end = Math.min(src.length, le + 1);
  }
  return { start, end, text: '' };
}

function indentOf(src, offset) {
  const ls = src.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(src.slice(ls))[0];
}

/**
 * Edit that appends an element snippet as the last child of `parent`.
 * `snippet` is given in markup form ({xml}), compact form ({compact}) and JSON form ({json}).
 */
export function appendChildEdit(doc, parent, snippet) {
  if (doc.syntax === 'json') return appendJsonChildEdit(doc, parent, snippet);
  const src = doc.source;
  const compact = doc.syntax === 'compact';
  const kids = parent.children.filter((c) => c.type === 'element');
  const lastKid = kids[kids.length - 1];
  const childIndent = lastKid ? indentOf(src, lastKid.start) : indentOf(src, parent.start) + '  ';
  const text = compact ? snippet.compact : snippet.xml;
  if (compact) {
    if (parent.headerForm) {
      const pos = src.length;
      const nl = src.endsWith('\n') ? '' : '\n';
      return { start: pos, end: pos, text: `${nl}${childIndent}${text}\n` };
    }
    if (parent.closeStart >= 0) {
      const pos = src.lastIndexOf('\n', parent.closeStart - 1) + 1;
      return { start: pos, end: pos, text: `${childIndent}${text}\n` };
    }
    // element without a block: add one
    const pos = parent.openEnd;
    const base = indentOf(src, parent.start);
    return { start: pos, end: pos, text: ` {\n${base}  ${text}\n${base}}` };
  }
  if (parent.selfClosing) {
    // <group .../>  ->  <group ...>\n  child\n</group>
    const close = src.lastIndexOf('/>', parent.end);
    const base = indentOf(src, parent.start);
    return { start: close, end: parent.end, text: `>\n${base}  ${text}\n${base}</${parent.name}>` };
  }
  const pos = src.lastIndexOf('\n', parent.closeStart - 1) + 1;
  const sameLine = pos <= parent.openEnd;
  if (sameLine) {
    const base = indentOf(src, parent.start);
    return { start: parent.closeStart, end: parent.closeStart, text: `\n${base}  ${text}\n${base}` };
  }
  return { start: pos, end: pos, text: `${childIndent}${text}\n` };
}

/** Snippets for "add element" actions. */
export const SNIPPETS = {
  box: { xml: '<box size="1" position="0,0.5,0"/>', compact: 'box s=1 p=0,0.5,0', json: '["box", {"size": "1", "position": "0,0.5,0"}]' },
  sphere: { xml: '<sphere radius="0.5" position="0,0.5,0"/>', compact: 'sphere r=.5 p=0,.5,0', json: '["sphere", {"radius": "0.5", "position": "0,0.5,0"}]' },
  cylinder: { xml: '<cylinder radius="0.5" height="1" position="0,0.5,0"/>', compact: 'cylinder r=.5 h=1 p=0,.5,0', json: '["cylinder", {"radius": "0.5", "height": "1", "position": "0,0.5,0"}]' },
  cone: { xml: '<cone radius="0.5" height="1" position="0,0.5,0"/>', compact: 'cone r=.5 h=1 p=0,.5,0', json: '["cone", {"radius": "0.5", "height": "1", "position": "0,0.5,0"}]' },
  torus: { xml: '<torus radius="0.4" tube="0.12" position="0,0.5,0"/>', compact: 'torus r=.4 tube=.12 p=0,.5,0', json: '["torus", {"radius": "0.4", "tube": "0.12", "position": "0,0.5,0"}]' },
  light: { xml: '<light type="point" position="0,3,0" intensity="10"/>', compact: 'light type=point p=0,3,0 intensity=10', json: '["light", {"type": "point", "position": "0,3,0", "intensity": "10"}]' },
};

/** Typed-value hint for an attribute (used to choose inspector widgets). */
export function widgetFor(elName, canonical) {
  const s = attrSpec(elName, canonical);
  if (!s) return 'text';
  if (s.type === 'bool') return 'bool';
  if (s.type === 'enum') return 'enum';
  if (s.type === 'color') return 'color';
  if (s.type === 'number' || s.type === 'int' || s.type === 'angle') return 'number';
  return 'text';
}
