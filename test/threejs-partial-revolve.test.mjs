// Issue #221: a partial revolve of a closed profile is a closed solid in a three.js export.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { exportFormat } from '../src/io/convert.js';

const textOf = (body, structure = 'keep') => exportFormat(`<es3d version="1">${body}</es3d>`, 'js', { structure }).files[0].data;

/** Every triangle the exported module draws, in the world. */
function trianglesOf(text) {
  const body = text.replace("import * as THREE from 'three';", '').replace('export function createScene', 'function createScene');
  const root = new Function('THREE', `${body}\nreturn createScene();`)(THREE);
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position;
    const index = o.geometry.index ? Array.from(o.geometry.index.array) : Array.from({ length: p.count }, (_, i) => i);
    for (let i = 0; i < index.length; i += 3) out.push([0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, index[i + k]).applyMatrix4(o.matrixWorld)));
  });
  return out;
}

const cross = ([a, b, c]) => b.clone().sub(a).cross(c.clone().sub(a));
const area = (triangles) => triangles.reduce((sum, t) => sum + cross(t).length() / 2, 0);
const volume = (triangles) => triangles.reduce((sum, t) => sum + t[0].dot(cross(t)) / 6, 0);

test('three.js: a partial revolve of a closed profile is a closed solid', () => {
  const body = '<revolve d="M1 0H2V1H1Z" angle="90"/>';
  const solid = trianglesOf(textOf(body));
  assert.ok(Math.abs(area(solid) - 11.41) < 0.01, `surface ${area(solid)}`);
  assert.ok(Math.abs(volume(solid) - volume(trianglesOf(textOf(body, 'flatten')))) < 1e-4);
  assert.ok(volume(solid) > 2.3, 'its faces point outward');
  const repeated = trianglesOf(textOf(`<repeat count="3" step="translate(5 0 0)">${body}</repeat>`));
  assert.ok(Math.abs(area(repeated) - 3 * area(solid)) < 1e-3, 'also when it is repeated');

  // without an end to close, three.js's own geometry stays
  for (const kept of ['<revolve d="M1 0H2V1H1Z"/>', '<revolve d="M1 0L2 1" angle="90"/>']) assert.match(textOf(kept), /LatheGeometry/);
});
