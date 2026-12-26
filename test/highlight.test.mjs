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
