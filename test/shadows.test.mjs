// The key light's shadow cascades: which light casts, how the view is cut
// up, what is drawn into the maps and when they are drawn again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { Camera } from '../src/render/camera.js';
import { GeometryPool } from '../src/render/geometry-pool.js';
import { Shadows, cascadeSplits, fitCascades, keyLight } from '../src/render/shadows.js';
import { FRAME_FLOATS, LIGHT_SHADOWED, lightTypes, packFrameUniforms } from '../src/render/lighting.js';
import * as mat4 from '../src/math/mat4.js';

const SIZE = 1024;
const OPTIONS = { lodBias: 0, autoLod: true, fixedLod: 0, tessellationBudget: Infinity };
const SUN = '<light type="directional" direction="-1 -2 -1"/>';

/** A scene, the camera looking at it, and a call that works out its shadows. */
function setup(body) {
  const compiled = compile(`<es3d version="1">${body}</es3d>`);
  assert.ok(compiled.ok, compiled.diagnostics.map((d) => d.message).join('\n'));
  const { scene, cache } = compiled;
  const camera = new Camera();
  camera.frame(scene.bounds);
  const pool = new GeometryPool();
  const shadows = new Shadows();
  const update = (over = {}) => {
    camera.update(1.5);
    return shadows.update({
      scene, camera, pool, meshOf: (entry, lod) => cache.mesh(entry, lod), lodKey: '', size: SIZE, zeroToOne: false, viewportHeight: 600, options: OPTIONS, ...over,
    });
  };
  return { scene, camera, update };
}

const drawn = (result) => result.cascades.filter((c) => c.draw).length;

test('the key light is the brightest directional light', () => {
  const light = (type, v) => ({ type, color: [v, v, v], direction: [0, -1, 0] });
  assert.equal(keyLight([light('ambient', 9), light('directional', 0.2), light('directional', 0.8), light('point', 5)]), 2);
  assert.equal(keyLight([light('point', 1)]), -1);
  assert.equal(keyLight([light('directional', 0)]), -1);
  assert.ok(keyLight([]) >= 0, 'a scene without lights is lit by the default ones');
});

test('cascades cover the whole depth without gaps', () => {
  for (const [near, far] of [[5, 6], [1, 10], [0.1, 1000]]) {
    const splits = cascadeSplits(near, far);
    assert.equal(splits[0][0], near);
    assert.ok(Math.abs(splits.at(-1)[1] - far) < 1e-9 * far);
    for (let i = 1; i < splits.length; i++) assert.ok(Math.abs(splits[i][0] - splits[i - 1][1]) < 1e-9 * far);
  }
  assert.equal(cascadeSplits(5, 6).length, 1);
  assert.equal(cascadeSplits(0.1, 1000).length, 3);
});

test('a cascade holds what the camera sees of the scene, in both depth ranges', () => {
  const { scene, camera } = setup(`${SUN}<box size="4 1 4"/><sphere radius="1" position="0 2 0"/>`);
  camera.update(1.5);
  for (const zeroToOne of [false, true]) {
    const cascades = fitCascades([-1, -2, -1], camera, scene.bounds, SIZE, zeroToOne);
    const last = cascades.at(-1);
    for (const corner of [scene.bounds.min, scene.bounds.max]) {
      const p = mat4.transformPoint([0, 0, 0], last.sample, ...corner);
      for (const v of p) assert.ok(v >= 0 && v <= 1, `${corner} maps to ${p}`);
    }
  }
});

test('a still scene draws its shadows once; an edit, another scene size or a reset draws them again', () => {
  const { scene, camera, update } = setup(`${SUN}<box size="4 1 4"/><sphere radius="1" position="0 2 0"/>`);
  const first = update();
  assert.equal(drawn(first), first.cascades.length);
  assert.equal(drawn(update()), 0);
  camera.position = camera.position.map((v) => v * 1.01);
  if (first.cascades.length === 1) assert.equal(drawn(update()), 0, 'orbiting keeps the map');
  scene.version++;
  assert.ok(drawn(update()) > 0);
  assert.ok(drawn(update({ size: SIZE / 2 })) > 0);
});

test('only solid, lit shapes cast', () => {
  const copies = (body) => update(body).cascades.reduce((sum, c) => sum + c.draw.batches.reduce((n, b) => n + b.count, 0), 0);
  const update = (body) => setup(SUN + body).update();
  const box = '<box size="1"/>';
  const alone = copies(box);
  assert.ok(alone > 0);
  assert.equal(copies(`${box}<material id="glass" opacity="0.4"/><sphere radius="1" material="glass" position="0.5 0 0"/>`), alone);
  assert.equal(copies(`${box}<sphere radius="1" color="red" position="0.5 0 0"/>`), alone * 2);
});

test('the shadowed light has its own type in the frame uniforms, so shaders without it stay as they were', () => {
  const { scene, camera, update } = setup(`${SUN}<box size="1"/>`);
  const pack = (shadows) => {
    const { viewProj, view, position: cameraPos } = camera;
    const { data } = packFrameUniforms(new Float32Array(FRAME_FLOATS), { viewProj, view, cameraPos, time: 0, environment: scene.environment, lights: scene.lights, shadows });
    return lightTypes(data);
  };
  const shadows = update();
  assert.equal(pack(null), '0');
  assert.equal(pack(shadows), String(LIGHT_SHADOWED));
});
