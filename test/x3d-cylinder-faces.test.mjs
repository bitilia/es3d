// X3D Cylinder and Cone faces: top, bottom and side can each be turned off.

import test from 'node:test';
import assert from 'node:assert/strict';
import { importX3D } from '../src/io/x3d.js';
import { compile } from '../src/index.js';

const classic = (geometry) => importX3D(`#X3D V4.0 utf8\nShape { geometry ${geometry} }\n`).text;
const xml = (geometry) => importX3D(`<X3D><Scene><Shape>${geometry}</Shape></Scene></X3D>`).text;

/** Every triangle of the compiled document, in world space. */
function triangles(text) {
  const r = compile(text);
  assert.ok(r.ok, text);
  const out = [];
  for (let i = 0; i < r.scene.count; i++) {
    const mesh = r.cache.mesh(r.scene.geometries[r.scene.geom[i]], 0);
    const m = r.scene.matrices.subarray(i * 16, i * 16 + 16);
    const at = (k) => {
      const p = mesh.positions.subarray(k * 3, k * 3 + 3);
      return [0, 1, 2].map((a) => m[a] * p[0] + m[4 + a] * p[1] + m[8 + a] * p[2] + m[12 + a]);
    };
    const index = mesh.indices || Array.from({ length: mesh.vertexCount }, (_, k) => k);
    for (let t = 0; t < index.length; t += 3) out.push([at(index[t]), at(index[t + 1]), at(index[t + 2])]);
  }
  return out;
}

const EPS = 1e-5;
const flat = (tri, y) => tri.every((p) => Math.abs(p[1] - y) < EPS);
const radial = (p) => Math.hypot(p[0], p[2]);

/** What a cylinder or cone of radius 1 and height 2 draws: its caps, its side and its bounds. */
function faces(text) {
  const tris = triangles(text);
  const ys = tris.flat().map((p) => p[1]);
  return {
    top: tris.some((t) => flat(t, 1)),
    bottom: tris.some((t) => flat(t, -1)),
    // a side triangle spans the height or, on a cone, reaches the apex
    side: tris.some((t) => !flat(t, 1) && !flat(t, -1)),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
    radius: Math.max(...tris.flat().map(radial)),
  };
}

function checkBounds(f, text) {
  assert.ok(Math.abs(f.minY + 1) < EPS && Math.abs(f.maxY - 1) < EPS, `height: ${text}`);
  assert.ok(Math.abs(f.radius - 1) < 1e-3, `radius ${f.radius}: ${text}`);
}

for (const [encoding, read] of [['Classic', classic], ['XML', xml]]) {
  const cyl = (fields) => (encoding === 'Classic'
    ? read(`Cylinder { radius 1 height 2 ${fields} }`)
    : read(`<Cylinder radius="1" height="2" ${fields}/>`));
  const cone = (fields) => (encoding === 'Classic'
    ? read(`Cone { bottomRadius 1 height 2 ${fields} }`)
    : read(`<Cone bottomRadius="1" height="2" ${fields}/>`));

  test(`X3D ${encoding}: a cylinder with top FALSE keeps its bottom and side`, () => {
    const text = cyl(encoding === 'Classic' ? 'top FALSE' : 'top="false"');
    const f = faces(text);
    assert.deepEqual([f.top, f.bottom, f.side], [false, true, true], text);
    checkBounds(f, text);
  });

  test(`X3D ${encoding}: a cylinder with bottom FALSE keeps its top and side`, () => {
    const text = cyl(encoding === 'Classic' ? 'bottom FALSE' : 'bottom="false"');
    const f = faces(text);
    assert.deepEqual([f.top, f.bottom, f.side], [true, false, true], text);
    checkBounds(f, text);
  });

  test(`X3D ${encoding}: a cylinder with side FALSE keeps both caps and no side`, () => {
    const text = cyl(encoding === 'Classic' ? 'side FALSE' : 'side="false"');
    const f = faces(text);
    assert.deepEqual([f.top, f.bottom, f.side], [true, true, false], text);
    checkBounds(f, text);
  });

  test(`X3D ${encoding}: a cylinder with top FALSE and side FALSE is its bottom only`, () => {
    const text = cyl(encoding === 'Classic' ? 'top FALSE side FALSE' : 'top="false" side="false"');
    const f = faces(text);
    assert.deepEqual([f.top, f.bottom, f.side], [false, true, false], text);
    assert.ok(Math.abs(f.minY + 1) < EPS && Math.abs(f.maxY + 1) < EPS, text);
  });

  test(`X3D ${encoding}: a cone with side FALSE keeps its bottom and no side`, () => {
    const text = cone(encoding === 'Classic' ? 'side FALSE' : 'side="false"');
    const f = faces(text);
    assert.deepEqual([f.top, f.bottom, f.side], [false, true, false], text);
    assert.ok(Math.abs(f.minY + 1) < EPS && Math.abs(f.maxY + 1) < EPS, text);
    assert.ok(Math.abs(f.radius - 1) < 1e-3, text);
  });

  test(`X3D ${encoding}: whole and open cylinders and cones read as before`, () => {
    assert.match(cyl(''), /<cylinder radius="1" height="2"\/>/);
    assert.match(cyl(encoding === 'Classic' ? 'top FALSE bottom FALSE' : 'top="false" bottom="false"'), /caps="false"/);
    assert.match(cone(''), /<cone radius="1" height="2"\/>/);
    assert.match(cone(encoding === 'Classic' ? 'bottom FALSE' : 'bottom="false"'), /<cone [^>]*caps="false"/);
  });
}

test('X3D: the caps of a partial cylinder meet its side', () => {
  // every rim point of the bottom cap is a rim point of the open side
  const text = classic('Cylinder { radius 1 height 2 top FALSE }');
  const tris = triangles(text);
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < EPS;
  const sideRim = tris.filter((t) => !flat(t, -1)).flat().filter((p) => Math.abs(p[1] + 1) < EPS);
  const capRim = tris.filter((t) => flat(t, -1)).flat().filter((p) => radial(p) > 0.5);
  assert.ok(capRim.length > 0);
  for (const p of capRim) assert.ok(sideRim.some((q) => near(p, q)), `cap rim point ${p} is not on the side`);
});

test('X3D: a partial cylinder keeps its DEF name and its colour', () => {
  const text = importX3D('#X3D V4.0 utf8\nDEF Pipe Shape { appearance Appearance { material Material { diffuseColor 1 0 0 } } geometry Cylinder { side FALSE } }\n').text;
  assert.match(text, /<group id="Pipe" color="#f00">/);
  assert.ok(compile(text).ok, text);
});
