// The clear colour of a background keeps its alpha, premultiplied (lighting.js clearColor),
// and the WebGPU canvas shows its alpha only while the background is not opaque.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearColor } from '../src/render/lighting.js';
import { parseColor } from '../src/format/colors.js';
import { WebGPUBackend } from '../src/render/webgpu/webgpu-backend.js';

const clear = (background) => Array.from(clearColor(new Float32Array(4), background));

test('clear colour keeps the background alpha, premultiplied', () => {
  assert.deepEqual(clear(parseColor('transparent')), [0, 0, 0, 0]);
  const opaque = clear(parseColor('#336699'));
  assert.deepEqual(opaque, [0x33 / 255, 0x66 / 255, 0x99 / 255, 1].map(Math.fround));
  const half = clear(parseColor('#33669980'));
  const a = Math.fround(128 / 255);
  assert.equal(half[3], a);
  half.slice(0, 3).forEach((v, i) => assert.ok(Math.abs(v - opaque[i] * a) < 1e-7));
  assert.deepEqual(clear(parseColor('rgba(51,102,153,0.5)')).slice(3), [0.5]);
});

test('a background of three numbers is opaque', () => {
  assert.deepEqual(clear([0.1, 0.2, 0.3]), [0.1, 0.2, 0.3, 1].map(Math.fround));
});

test('clearColor writes into the array it is given', () => {
  const out = new Float32Array(4);
  assert.equal(clearColor(out, [0.5, 0.25, 1, 0.5]), out);
  assert.deepEqual(Array.from(out), [0.25, 0.125, 0.5, 0.5]);
});

test('draws without blending write alpha 1', async () => {
  const { meshFragmentShader } = await import('../src/render/shaders/glsl.js');
  const { meshShader } = await import('../src/render/shaders/wgsl.js');
  assert.match(meshFragmentShader(0, '0'), /max\(base\.a, uAlphaOne\)/);
  assert.match(meshShader(0, '0'), /max\(base\.a, alphaOne\)/);
});

/**
 * A WebGPU backend whose canvas context only records how it was configured: no GPU.
 * The device is a stand-in; configureCanvas and useAlphaMode are the real ones.
 */
function standIn() {
  const modes = [];
  const context = { configure: ({ alphaMode }) => modes.push(alphaMode) };
  const canvas = { getContext: (kind) => (kind === 'webgpu' ? context : null) };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } }, configurable: true });
  const backend = new WebGPUBackend(canvas);
  backend.device = {};
  backend.configureCanvas();
  return { backend, modes, restore: () => (had ? Object.defineProperty(globalThis, 'navigator', had) : delete globalThis.navigator) };
}

test('the WebGPU canvas is configured again only when the background turns transparent or opaque', () => {
  const { backend, modes, restore } = standIn();
  try {
    const opaque = [0.09, 0.1, 0.12, 1];
    const three = [0.09, 0.1, 0.12];
    const half = [0.07, 0.13, 0.2, 0.5];
    const clearBg = [0, 0, 0, 0];
    assert.deepEqual(modes, ['opaque'], 'opaque at the start');
    for (let i = 0; i < 5; i++) backend.useAlphaMode(i % 2 ? three : opaque);
    assert.equal(modes.length, 1, 'no configure over several opaque frames');
    backend.useAlphaMode(half);
    assert.deepEqual(modes, ['opaque', 'premultiplied'], 'one configure on going transparent');
    for (let i = 0; i < 5; i++) backend.useAlphaMode(i % 2 ? clearBg : half);
    assert.equal(modes.length, 2, 'none while it stays transparent');
    backend.useAlphaMode(opaque);
    assert.deepEqual(modes, ['opaque', 'premultiplied', 'opaque'], 'one configure on going back');

    // the device is lost while the background is transparent; the restart configures the canvas again
    backend.useAlphaMode(half);
    backend.device = {};
    backend.configureCanvas();
    assert.equal(modes.at(-1), 'opaque', 'restarted opaque, as at the start');
    backend.useAlphaMode(half);
    assert.equal(modes.at(-1), 'premultiplied', 'the transparent background shows its alpha again');
    assert.equal(backend.alphaMode, 'premultiplied');
    const count = modes.length;
    backend.useAlphaMode(half);
    assert.equal(modes.length, count, 'and stays so without another configure');
    // lost again with an opaque background: the restart is already right
    backend.useAlphaMode(opaque);
    backend.configureCanvas();
    const after = modes.length;
    backend.useAlphaMode(opaque);
    assert.equal(modes.length, after);
    assert.equal(backend.alphaMode, 'opaque');
  } finally {
    restore();
  }
});
