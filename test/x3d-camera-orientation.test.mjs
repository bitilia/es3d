// X3D export: a Viewpoint or OrthoViewpoint orientation turns the default view
// (−Z forward, +Y up) onto the camera the renderer draws with mat4.lookAt.

import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/index.js';
import { exportFormat, importFiles } from '../src/io/convert.js';
import * as mat4 from '../src/math/mat4.js';

const enc = new TextEncoder();

// position, target, up (default when omitted)
const VIEWS = [
  ['0 0 5', '0 0 0'],
  ['0 0 -5', '0 0 0'],
  ['5 0 0', '0 0 0'],
  ['-5 0 0', '0 0 0'],
  ['0 5 0', '0 0 0'], // straight down: up is parallel to the view
  ['0 -5 0', '0 0 0'], // straight up: up is parallel to the view
  ['5 0 0', '0 0 0', '1 0 0'], // up parallel to a view along X
  ['0 0 5', '0 0 0', '0 0 1'], // up parallel to a view along Z
  ['0 0 -5', '0 0 0', '0 0 -1'],
  ['3 2 4', '0 0 0'],
  ['-2 1 3', '1 -1 0', '0 0 1'],
  ['1 1 1', '0 0 0', '1 1 0'],
];

const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const nums = (s) => s.trim().split(/[\s,]+/).map(Number);

/** A vector turned by an X3D axis-angle rotation. */
function turn([ax, ay, az, angle], v) {
  const k = unit([ax, ay, az]);
  const c = Math.cos(angle), s = Math.sin(angle);
  const kv = cross(k, v), d = dot(k, v) * (1 - c);
  return v.map((x, i) => x * c + kv[i] * s + k[i] * d);
}

/** The view direction and up vector the renderer draws for this camera. */
function drawn(position, target, up) {
  const m = mat4.lookAt(mat4.createF64(), nums(position), nums(target), nums(up || '0 1 0'));
  // the rotation rows of the view matrix are right, up and back
  return { forward: [-m[2], -m[6], -m[10]], up: [m[1], m[5], m[9]] };
}

function close(a, b, what) {
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-5, `${what}: ${a} instead of ${b}`);
}

for (const type of ['perspective', 'orthographic']) {
  for (const [position, target, up] of VIEWS) {
    const name = `${type} camera at ${position} looking at ${target}${up ? ` with up ${up}` : ''}`;
    test(`X3D export: ${name}`, async () => {
      const src = `<es3d version="1"><camera type="${type}" position="${position}" target="${target}"${up ? ` up="${up}"` : ''}/><box/></es3d>`;
      const text = exportFormat(src, 'x3dv').files[0].data;
      const node = type === 'orthographic' ? 'OrthoViewpoint' : 'Viewpoint';
      const m = text.match(new RegExp(`${node} \\{ position ([^o]+) orientation ([^f}]+)`));
      assert.ok(m, text);
      close(nums(m[1]), nums(position), 'position');

      // the written orientation turns the default view onto the drawn camera
      const view = drawn(position, target, up);
      const orientation = nums(m[2]);
      close(turn(orientation, [0, 0, -1]), view.forward, 'view direction');
      close(turn(orientation, [0, 1, 0]), view.up, 'up');

      // imported again, the file gives the same camera
      const back = await importFiles([{ name: 'camera.x3dv', bytes: enc.encode(text) }]);
      const built = compile(back.text);
      assert.ok(built.ok, built.diagnostics.map((d) => d.message).join('\n'));
      const camera = built.scene.cameras[0];
      assert.equal(camera.type, type);
      close(camera.position, nums(position), 'imported position');
      close(unit(sub(camera.target, camera.position)), view.forward, 'imported view direction');
      close(unit(camera.up), view.up, 'imported up');
    });
  }
}
