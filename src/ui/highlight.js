// Lenient syntax highlighting for ES3D source. It never throws on
// invalid input: unrecognised text is emitted unstyled.

import { escapeHtml } from './dom.js';

const span = (cls, text) => `<span class="tk-${cls}">${escapeHtml(text)}</span>`;

// Long attribute values (such as mesh positions, indices, or dense point lists)
// stay plain escaped text inside .tk-v so redraws do not build thousands of
// per-number spans.
const MAX_VALUE_HIGHLIGHT = 256;
const HEX_ONLY_RE = /^#[0-9a-fA-F]{3,8}$/;

function isHexDigit(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function isWordChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function highlightValue(v) {
  const len = v.length;
  if (len === 0) return '';
  if (len > MAX_VALUE_HIGHLIGHT) return escapeHtml(v);
  if (v.charCodeAt(0) === 35 && HEX_ONLY_RE.test(v)) return `<span class="tk-h">${v}</span>`;

  // Scan numbers and hex colours in one pass without a regex replace callback.
  const s = escapeHtml(v);
  const n = s.length;
  let out = '';
  let last = 0;
  let i = 0;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 35) {
      let j = i + 1;
      while (j < n && isHexDigit(s.charCodeAt(j))) j++;
      const hexLen = j - i - 1;
      if (hexLen >= 3 && hexLen <= 8 && (j === n || !isWordChar(s.charCodeAt(j)))) {
        if (i > last) out += s.slice(last, i);
        out += `<span class="tk-h">${s.slice(i, j)}</span>`;
        last = i = j;
        continue;
      }
      i++;
      continue;
    }
    if ((c >= 48 && c <= 57) || c === 45 || c === 46) {
      let j = i;
      if (c === 45) j++;
      const d1 = j;
      while (j < n && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++;
      const hasInt = j > d1;
      if (j < n && s.charCodeAt(j) === 46) {
        const d2 = j + 1;
        let k = d2;
        while (k < n && s.charCodeAt(k) >= 48 && s.charCodeAt(k) <= 57) k++;
        if (k > d2) j = k;
        else if (!hasInt) {
          i++;
          continue;
        }
      } else if (!hasInt) {
        i++;
        continue;
      }
      if (j < n && (s.charCodeAt(j) === 101 || s.charCodeAt(j) === 69)) {
        let k = j + 1;
        if (k < n && (s.charCodeAt(k) === 43 || s.charCodeAt(k) === 45)) k++;
        const d3 = k;
        while (k < n && s.charCodeAt(k) >= 48 && s.charCodeAt(k) <= 57) k++;
        if (k > d3) j = k;
      }
      if (i > last) out += s.slice(last, i);
      out += `<span class="tk-n">${s.slice(i, j)}</span>`;
      last = i = j;
      continue;
    }
    i++;
  }
  if (last === 0) return s;
  return last < n ? out + s.slice(last) : out;
}

const XML_RE = /(<!--[\s\S]*?(?:-->|$))|(<\?[\s\S]*?(?:\?>|$))|(<\/?)([A-Za-z_:][\w:.-]*)|([A-Za-z_:][\w:.-]*)(\s*=\s*)("[^"]*"?|'[^']*'?)|(\/?>)/g;

export function highlightXml(text) {
  let out = '';
  let last = 0;
  XML_RE.lastIndex = 0;
  let m;
  while ((m = XML_RE.exec(text))) {
    if (m.index > last) out += escapeHtml(text.slice(last, m.index));
    if (m[1]) out += span('c', m[1]);
    else if (m[2]) out += span('c', m[2]);
    else if (m[3]) {
      const open = m[3].length === 1 ? '&lt;' : '&lt;/';
      out += `<span class="tk-p">${open}</span><span class="tk-t">${m[4]}</span>`;
    } else if (m[5]) {
      const q = m[7];
      const closed = q.length > 1 && q.endsWith(q[0]);
      const inner = closed ? q.slice(1, -1) : q.slice(1);
      out += `<span class="tk-a">${m[5]}</span><span class="tk-p">${m[6]}</span><span class="tk-v">${q[0]}${highlightValue(inner)}${closed ? q[0] : ''}</span>`;
    } else if (m[8]) {
      const close = m[8].length === 1 ? '&gt;' : '/&gt;';
      out += `<span class="tk-p">${close}</span>`;
    }
    last = XML_RE.lastIndex;
    if (m[0].length === 0) XML_RE.lastIndex++;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out;
}

const C_RE = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:[^"\\\n]|\\.)*"?)|([A-Za-z_][\w.:-]*)(=)("(?:[^"\\]|\\.)*"?|[^\s{};"]*)|([#@][A-Za-z_][\w.:-]*)|([{};])|([A-Za-z_][\w.:-]*)/g;

export function highlightCompact(text) {
  let out = '';
  let last = 0;
  C_RE.lastIndex = 0;
  let m;
  while ((m = C_RE.exec(text))) {
    if (m.index > last) out += escapeHtml(text.slice(last, m.index));
    if (m[1]) out += span('c', m[1]);
    else if (m[2]) out += span('s', m[2]);
    else if (m[3]) out += span('a', m[3]) + span('p', m[4]) + `<span class="tk-v">${highlightValue(m[5])}</span>`;
    else if (m[6]) out += span('i', m[6]);
    else if (m[7]) out += span('p', m[7]);
    else if (m[8]) out += span('t', m[8]);
    last = C_RE.lastIndex;
    if (m[0].length === 0) C_RE.lastIndex++;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out;
}

const JSON_RE = /("(?:[^"\\\r\n]|\\[^\r\n])*"?)(?:(\s*)(:))?|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\b(?:true|false|null)\b)|([{}\[\]:,])/g;

function highlightJson(text) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(JSON_RE)) {
    const [token, string, spacing, colon, number, literal] = match;
    out += escapeHtml(text.slice(last, match.index));
    if (colon) out += span('a', string) + spacing + span('p', colon);
    else if (string) out += span('s', string);
    else if (number) out += span('n', number);
    else if (literal) out += span('i', literal);
    else out += span('p', token);
    last = match.index + token.length;
  }
  return out + escapeHtml(text.slice(last));
}

export function highlight(text, syntax) {
  if (syntax === 'json') return highlightJson(text);
  return syntax === 'compact' ? highlightCompact(text) : highlightXml(text);
}
