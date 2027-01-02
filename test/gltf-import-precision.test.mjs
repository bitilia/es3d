// glTF import keeps mesh positions precise enough for the finished scene: the
// positions are in the mesh's own space, and the instance matrices scale them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, importFiles, exportFormat } from '../src/index.js';

const scene = (body) => `<es3d version="1">${body}</es3d>`;

/** Export ES3D text to GLB and import it back; returns the imported text and its compiled scene. */
async function roundTrip(src) {
  const file = (await exportFormat(src, 'glb')).files[0];
  const { text } = await importFiles([{ name: file.name, bytes: file.data }]);
  const back = compile(text);
  assert.ok(back.ok, text);
  return { text, back };
}

const extent = (c) => Math.max(...[0, 1, 2].map((k) => c.scene.bounds.max[k] - c.scene.bounds.min[k]));

/** SPEC section 10: a mesh writer keeps the error within 1e-5 of the scene extent. */
function assertBoundsClose(actual, expected, tolerance) {
  for (const side of ['min', 'max']) {
    for (let k = 0; k < 3; k++) {
      const a = actual.scene.bounds[side][k], e = expected.scene.bounds[side][k];
      assert.ok(Math.abs(a - e) <= tolerance, `${side}[${k}] is ${a}, expected ${e} within ${tolerance}`);
    }
  }
}

/** Signed volume of every triangle of the compiled scene, in world space. */
function volume(c) {
  let sum = 0;
  const m = c.scene.matrices;
  for (let i = 0; i < c.scene.count; i++) {
    const mesh = c.cache.mesh(c.scene.geometries[c.scene.geom[i]], 0);
    if (mesh.kind !== 'triangles') continue;
    const o = i * 16;
    const p = (v) => {
      const x = mesh.positions[v * 3], y = mesh.positions[v * 3 + 1], z = mesh.positions[v * 3 + 2];
      return [m[o] * x + m[o + 4] * y + m[o + 8] * z + m[o + 12], m[o + 1] * x + m[o + 5] * y + m[o + 9] * z + m[o + 13], m[o + 2] * x + m[o + 6] * y + m[o + 10] * z + m[o + 14]];
    };
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = p(mesh.indices[t]), b = p(mesh.indices[t + 1]), d = p(mesh.indices[t + 2]);
      sum += (a[0] * (b[1] * d[2] - b[2] * d[1]) - a[1] * (b[0] * d[2] - b[2] * d[0]) + a[2] * (b[0] * d[1] - b[1] * d[0])) / 6;
    }
  }
  return Math.abs(sum);
}

/** Largest distance a vertex of the imported scene may move: the SPEC tolerance. */
const toleranceOf = (c) => 1e-5 * extent(c);

/** Every world-space corner of the imported scene is within the tolerance of the original bounds. */
function assertSameShape(src, back) {
  const original = compile(src);
  assertBoundsClose(back, original, toleranceOf(original));
}

test('a large box comes back centred', async () => {
  const src = scene('<box size="200000,200000,200000"/>');
  const { back } = await roundTrip(src);
  assertSameShape(src, back);
  assert.deepEqual(back.scene.bounds.min.map(Math.round), [-100000, -100000, -100000]);
  assert.deepEqual(back.scene.bounds.max.map(Math.round), [100000, 100000, 100000]);
});

test('a large sphere keeps its volume', async () => {
  const src = scene('<sphere radius="10000"/>');
  const { back } = await roundTrip(src);
  const original = compile(src);
  assertSameShape(src, back);
  // a surface moved by the tolerance changes the volume by at most area times tolerance
  const allowed = 4 * Math.PI * 10000 ** 2 * toleranceOf(original) * 1.01;
  assert.ok(Math.abs(volume(back) - volume(original)) <= allowed, `volume ${volume(back)} vs ${volume(original)}`);
});

test('an ordinary-size file imports as before, and its text is no larger', async () => {
  const src = scene('<box size="2,2,2"/>');
  const { text, back } = await roundTrip(src);
  assertSameShape(src, back);
  assert.ok(text.length <= 882, `imported text grew to ${text.length} characters`);
  const sphere = await roundTrip(scene('<sphere radius="1"/>'));
  assertSameShape(scene('<sphere radius="1"/>'), sphere.back);
  assert.ok(sphere.text.length <= 73048, `imported text grew to ${sphere.text.length} characters`);
});

test('a mesh shared by instances of different scale keeps every copy', async () => {
  const src = scene('<box size="1"/><box size="1" position="10,0,0" transform="scale(300000)"/>');
  const { back } = await roundTrip(src);
  assertSameShape(src, back);
});

test('non-uniform and nested scale count in full', async () => {
  const flat = scene('<box size="1" transform="scale(400000,2,0.5)"/>');
  assertSameShape(flat, (await roundTrip(flat)).back);
  const nested = scene('<group transform="scale(400)"><group transform="scale(3,500,2)"><box size="2,2,2"/></group></group>');
  assertSameShape(nested, (await roundTrip(nested)).back);
});

test('a large instance scale gets more than nine decimals', async () => {
  // 0.0000123456 is not exact at nine decimals; drawn at scale 1000000 the rounding would move it by 4e-4, past the tolerance of 1.4e-4
  const src = scene('<defs><mesh id="m" positions="0 0 0 0.0000123456 0 0 0 0.0000135791 0" indices="0 1 2"/></defs><use href="#m" transform="scale(1000000)"/>');
  const { back } = await roundTrip(src);
  assertSameShape(src, back);
});

test('a scene far smaller than 1 keeps its shape', async () => {
  const src = scene('<sphere radius="0.00001"/><box size="0.00001" position="0.00004,0,0"/>');
  const { back } = await roundTrip(src);
  assertSameShape(src, back);
});
