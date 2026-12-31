// A STEP box with every edge and corner rounded at one radius is one <box> with
// that radius. A shell that only looks similar stays written face by face.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compile } from '../src/pipeline.js';
import { stepToExact } from '../src/io/step-exact.js';

const fixture = () => readFileSync(fileURLToPath(new URL('./fixtures/step/rounded_box.step', import.meta.url)), 'utf8');
const shapes = (text) => text.match(/<(box|path|revolve|mesh)\b/g) || [];

test('a box rounded on every edge is one box with that radius', () => {
  const r = stepToExact(fixture(), { name: 'rounded_box.step' });
  assert.deepEqual(shapes(r.text), ['<box']);
  assert.match(r.text, /<box size="30,20,10" radius="3"\/>/);
  assert.match(r.text, /<group name="z-up" rotation="-90,0,0">/);
  assert.match(r.note, /^STEP B-rep: 1 box\./);
  const c = compile(r.text);
  assert.ok(c.ok, c.diagnostics.map((d) => d.message).join('\n'));
  assert.deepEqual(c.diagnostics, []);
  assert.equal(c.scene.count, 1);
});

test('rounds of different radii are not one rounded box', () => {
  // one corner sphere of radius 2 instead of 3
  const text = fixture().replace("#159 = SPHERICAL_SURFACE('',#160,3.);", "#159 = SPHERICAL_SURFACE('',#160,2.);");
  assert.notEqual(text, fixture());
  const r = stepToExact(text, { name: 'rounded_box.step' });
  assert.ok(!shapes(r.text).includes('<box'), r.text);
  assert.equal(shapes(r.text).length, 26);
});

test('a box with only some edges rounded is not one rounded box', () => {
  // the four rounds along X become flat faces, as if those edges were left sharp
  let text = fixture();
  for (const [surface, place] of [[480, 481], [510, 511], [667, 668], [773, 774]]) {
    const from = `#${surface} = CYLINDRICAL_SURFACE('',#${place},3.);`;
    assert.ok(text.includes(from), from);
    text = text.replace(from, `#${surface} = PLANE('',#${place});`);
  }
  const r = stepToExact(text, { name: 'rounded_box.step' });
  assert.ok(!shapes(r.text).includes('<box'), r.text);
});
