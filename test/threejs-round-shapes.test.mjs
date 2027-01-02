// Issue #224: round shapes in a three.js export have their corners where ES3D has them.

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

/** Angles around Y, 0 at +X and growing toward −Z, of the corners away from the axis. */
function anglesOf(triangles) {
  const seen = new Set();
  for (const t of triangles) for (const v of t) if (Math.hypot(v.x, v.z) > 1e-3) seen.add(Math.round((Math.atan2(-v.z, v.x) * 180) / Math.PI + 360) % 360);
  return [...seen].sort((a, b) => a - b);
}

const RING = 'd="M1 -0.5L1.5 -0.5L1.5 0.5L1 0.5Z"';

test('three.js: cylinders, cones and revolves have their corners at the ES3D angles', () => {
  const cases = [
    ['<cylinder radius="1" height="2" segments="6"/>', /CylinderGeometry/, [0, 60, 120, 180, 240, 300]],
    ['<cylinder segments="5" caps="false"/>', /CylinderGeometry/, [0, 72, 144, 216, 288]],
    ['<cylinder radius="1" radiusTop="0.5" segments="5"/>', /CylinderGeometry/, [0, 72, 144, 216, 288]],
    ['<cone radius="1" height="2" segments="3"/>', /CylinderGeometry/, [0, 120, 240]],
    [`<revolve ${RING} segments="5"/>`, /LatheGeometry/, [0, 72, 144, 216, 288]],
    ['<revolve d="M1 0L2 1" angle="90" segments="3"/>', /LatheGeometry/, [0, 30, 60, 90]],
    [`<revolve ${RING} segments="3" angle="72"/>`, /Geometry/, [0, 24, 48, 72]],
  ];
  for (const [body, kind, angles] of cases) {
    const text = textOf(body);
    assert.match(text, kind, body);
    assert.deepEqual(anglesOf(trianglesOf(text)), angles, body);
    assert.deepEqual(anglesOf(trianglesOf(textOf(body, 'flatten'))), angles, `${body}, flattened`);
  }
});
