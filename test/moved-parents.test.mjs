// Issues #235 and #236: after setTransforms moved an element, what is below it starts from the new
// place: a child a later call moves alone, and an animated element on the next frame.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, GeometryCache } from '../src/pipeline.js';
import { applyLocalMatrices, updateDynamic } from '../src/scene/flatten.js';
import { FragmentStage } from '../src/scene/fragments.js';

const place = (x, y = 0, z = 0) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const doc = (body) => `<es3d version="1">${body}</es3d>`;

/** Each call is a list of [id, matrix], or a number: the clock of the next frame. */
function drawn(body, calls) {
  const { ok, scene, graph, diagnostics } = compile(doc(body));
  assert.ok(ok, diagnostics.map((d) => d.message).join('\n'));
  let time = 0;
  for (const call of calls) {
    if (typeof call === 'number') updateDynamic(scene, graph, (time = call));
    else {
      const done = applyLocalMatrices(scene, graph, call.map(([id]) => graph.byId.get(id)), call.map(([, m]) => m), time);
      assert.ok(done.every(Boolean), 'every matrix is applied');
    }
  }
  return {
    matrices: Array.from(scene.matrices.subarray(0, scene.count * 16)),
    lights: scene.lights.map((l) => Array.from(l.position)),
  };
}

const CHILD = '<group id="root" scale="0.0001"><group id="b"><box size="12,12,12"/></group></group>';
const ANIMATE = '<animate attr="position" from="0,0,0" to="0,3,0" dur="2s"/>';
const near = [['root', place(9)]];
const root = [['root', place(-40)]];
const b = [['b', place(1)]];

test('a child moved after its parent is drawn as when both are moved in one call', () => {
  const cases = {
    child: CHILD,
    grandchild: '<group id="root"><group position="0,2,0" rotation="0,30,0"><group id="b"><box/></group></group></group>',
    light: '<group id="root"><group id="b"><box/><light type="point" position="0,1,0"/></group></group>',
  };
  for (const [name, body] of Object.entries(cases)) {
    const together = drawn(body, [[...root, ...b]]);
    assert.deepEqual(drawn(body, [root, b]), together, name);
    assert.deepEqual(drawn(body, [near, root, b]), together, `${name}, parent moved twice`);
    assert.deepEqual(drawn(body, [b, near, b, root, b]), together, `${name}, in turns`);
  }
  assert.deepEqual(drawn(CHILD, [root, [['b', place(0)]]]).matrices.filter((_, i) => i % 16 === 12), [-40]);
});

test('an animated element stays with a parent that was moved', () => {
  const cases = {
    direct: `<group id="root"><box>${ANIMATE}</box></group>`,
    deeper: `<group id="root"><group position="0,0,5"><group rotation="0,90,0"><box/><sphere>${ANIMATE}</sphere></group></group></group>`,
    several: `<box/><group id="root"><box>${ANIMATE}</box><group><light type="point">${ANIMATE}</light><cone>${ANIMATE}</cone></group></group><box>${ANIMATE}</box>`,
    shared: `<defs><group id="part"><box>${ANIMATE}</box></group></defs><group id="root"><use ref="part"/><use ref="part" position="4,0,0"/></group>`,
  };
  for (const [name, body] of Object.entries(cases)) {
    const there = body.replace('<group id="root"', '<group id="root" position="-40,0,0"');
    for (const time of [0.5, 1, 1.75]) {
      assert.deepEqual(drawn(body, [root, time]), drawn(there, [time]), `${name} at ${time}`);
      assert.deepEqual(drawn(body, [0.25, near, 0.75, root, time]), drawn(there, [time]), `${name} at ${time}, moved while it plays`);
    }
  }
});

test('an element inside an animated one starts from the moved parent too', () => {
  const body = `<group id="root"><group>${ANIMATE}<group id="b"><box/></group></group></group>`;
  const together = drawn(body, [1, [...root, ...b]]);
  assert.deepEqual(drawn(body, [1, root, b]), together);
  assert.deepEqual(drawn(body, [root, b, 1]), together);
});

test('a fragment keeps its children and its animation with a moved parent', () => {
  const cache = new GeometryCache();
  const stage = new FragmentStage({ cache });
  const src = doc(`<group id="root"><group id="b"><box/></group><sphere>${ANIMATE}</sphere></group>`);
  stage.add(src, { id: 'f', immediate: true });
  const fragment = stage.byId.get('f');
  assert.deepEqual(fragment.setTransforms(root), [true]);
  assert.deepEqual(fragment.setTransforms(b), [true]);
  assert.equal(stage.updateDynamic(1, 0), true);
  const { scene } = fragment.result;
  assert.deepEqual(Array.from(scene.matrices.subarray(12, 15)), [-39, 0, 0]);
  assert.deepEqual(Array.from(scene.matrices.subarray(28, 31)), [-40, 1.5, 0]);
});
