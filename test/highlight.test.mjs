import test from 'node:test';
import assert from 'node:assert/strict';
import { highlight } from '../src/ui/highlight.js';

test('Studio highlights the tokens in a JSON scene', () => {
  const output = highlight('["es3d", {"label": "tea & toast", "scale": -1.25e+2, "visible": true}]', 'json');
  assert.match(output, /<span class="tk-p">\[<\/span>/);
  assert.match(output, /<span class="tk-a">"label"<\/span>/);
  assert.match(output, /<span class="tk-s">"tea &amp; toast"<\/span>/);
  assert.match(output, /<span class="tk-n">-1\.25e\+2<\/span>/);
  assert.match(output, /<span class="tk-i">true<\/span>/);
});

test('Studio can highlight a JSON scene while a string is unfinished', () => {
  const source = '{"label": "unfinished';
  const output = highlight(source, 'json');
  assert.match(output, /<span class="tk-s">"unfinished<\/span>$/);
  assert.equal(output.replace(/<\/?span[^>]*>/g, ''), source);
});

test('Studio highlights numbers and hex colours in short XML and compact attributes', () => {
  const xml = '<box scale="-1.25e+2" pos="0 -.5 1.2.3" color="#3b5e2b" note="a & b #123g --5 1e+" />';
  const out = highlight(xml, 'xml');
  assert.match(out, /<span class="tk-a">scale<\/span><span class="tk-p">=<\/span><span class="tk-v">"<span class="tk-n">-1\.25e\+2<\/span>"<\/span>/);
  assert.match(out, /<span class="tk-n">-\.5<\/span>/);
  assert.match(out, /<span class="tk-n">1\.2<\/span><span class="tk-n">\.3<\/span>/);
  assert.match(out, /<span class="tk-v">"<span class="tk-h">#3b5e2b<\/span>"<\/span>/);
  assert.match(out, /a &amp; b #<span class="tk-n">123<\/span>g -<span class="tk-n">-5<\/span> <span class="tk-n">1<\/span>e\+/);

  const compact = 'box scale=-1.25e+2 color=#0fa';
  const compactOut = highlight(compact, 'compact');
  assert.match(compactOut, /<span class="tk-n">-1\.25e\+2<\/span>/);
  assert.match(compactOut, /<span class="tk-h">#0fa<\/span>/);
});

test('Studio leaves long numeric attributes as plain text without per-number spans', () => {
  const positions = Array.from({ length: 120 }, (_, i) => `${i}.25`).join(' ');
  const xml = `<mesh positions="${positions}" scale="-1.25e+2" />`;
  const out = highlight(xml, 'xml');
  assert.match(out, /<span class="tk-a">scale<\/span><span class="tk-p">=<\/span><span class="tk-v">"<span class="tk-n">-1\.25e\+2<\/span>"<\/span>/);
  assert.equal((out.match(/class="tk-n"/g) || []).length, 1);
  const plain = out.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  assert.equal(plain, xml);
});
