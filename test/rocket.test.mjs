// Blubert's rocket (docs/site/rocket.js): the markup draws, and its parts end up where the routine expects them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/index.js';
import { RIM, ROCKET, TALL, parked, pointOf, rocketTransforms, smoke } from '../docs/site/rocket.js';

const pose = (p, rx = 0, ry = 0, rz = 0, sy = 1, k = 1) => ({ p, rz, sy, k });

test('the rocket is valid ES3D and every id it moves exists', () => {
  const { ok, diagnostics } = compile(`<es3d version="1"><material id="red" color="#f00"/><material id="orange" color="#f80"/>
    <material id="blue" color="#00f"/><material id="eye" color="#111"/><material id="star" color="#ff0"/>${ROCKET}</es3d>`);
  assert.ok(ok, diagnostics.map((d) => d.message).join('\n'));
  const moved = [...rocketTransforms(parked(), pose, 0, 0), ...smoke().transforms(pose, 0)].map(([id]) => id);
  for (const id of moved) assert.match(ROCKET, new RegExp(` id="${id}"`));
  assert.equal(new Set(moved).size, moved.length);
});

test('a point of the rocket turns with it', () => {
  const near = (got, want) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `${got} != ${want}`));
  near(pointOf({ ...parked(), x: 10, y: 5 }, TALL), [10, 5 + TALL]);
  near(pointOf({ ...parked(), x: 10, y: 5, tilt: 90 }, RIM), [10 - RIM, 5]); // + turns to the left
});

test('the lid is closed on the rim and swings to its hinge', () => {
  const nose = (r) => rocketTransforms({ ...parked(), ...r }, pose, 0, 0).find(([id]) => id === 'nose')[1];
  assert.deepEqual(nose({ open: 0 }).p.map((v) => Math.round(v)), [0, RIM, 0]);
  assert.ok(nose({ open: 1, hinge: 1 }).p[0] > 31);
  assert.ok(nose({ open: 1, hinge: -1 }).p[0] < -31);
});

test('smoke goes away by itself', () => {
  const clouds = smoke();
  for (let i = 0; i < 40; i++) clouds.puff([0, 0], [10, 10], 1, 0.5);
  assert.equal(clouds.tick(0.1), true);
  assert.equal(clouds.tick(0.5), false);
  assert.ok(clouds.transforms(pose, 0).every(([, t]) => t.p[1] === -2000));
});
