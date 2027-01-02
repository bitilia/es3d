// The clear colour of a background keeps its alpha, premultiplied (lighting.js clearColor).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearColor } from '../src/render/lighting.js';
import { parseColor } from '../src/format/colors.js';

test('clear colour keeps the background alpha, premultiplied', () => {
  assert.deepEqual(clearColor(parseColor('transparent')), [0, 0, 0, 0]);
  const half = clearColor(parseColor('#336699'));
  assert.deepEqual(half, [0x33 / 255, 0x66 / 255, 0x99 / 255, 1]);
  const quarter = clearColor(parseColor('#33669980'));
  const a = 128 / 255;
  assert.equal(quarter[3], a);
  quarter.slice(0, 3).forEach((v, i) => assert.ok(Math.abs(v - half[i] * a) < 1e-12));
  assert.deepEqual(clearColor(parseColor('rgba(51,102,153,0.5)')).slice(3), [0.5]);
});

test('a background of three numbers is opaque', () => {
  assert.deepEqual(clearColor([0.1, 0.2, 0.3]), [0.1, 0.2, 0.3, 1]);
});

test('draws without blending write alpha 1', async () => {
  const { meshFragmentShader } = await import('../src/render/shaders/glsl.js');
  const { meshShader } = await import('../src/render/shaders/wgsl.js');
  assert.match(meshFragmentShader(0, '0'), /max\(base\.a, uAlphaOne\)/);
  assert.match(meshShader(0, '0'), /max\(base\.a, alphaOne\)/);
});
