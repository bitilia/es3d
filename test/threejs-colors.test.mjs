// Issue #220: the three.js export writes material colours and emission so that the
// module, run with three.js, shows the colours of the compiled scene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { compile } from '../src/pipeline.js';
import { exportFormat } from '../src/io/convert.js';

const scene = (body) => `<es3d version="1">${body}</es3d>`;

/** Run a three.js module written by the exporter and return its scene. */
function runThree(text) {
  const body = text.replace("import * as THREE from 'three';", '').replace('export function createScene', 'function createScene');
  // eslint-disable-next-line no-new-func
  const root = new Function('THREE', `${body}\nreturn createScene();`)(THREE);
  root.updateMatrixWorld(true);
  return root;
}

function materialsOf(root) {
  const out = [];
  root.traverse((o) => { if (o.isMesh && !out.includes(o.material)) out.push(o.material); });
  return out;
}

const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-4, `${what}: ${a} is not ${b}`);

/** Colour and emission of every three.js material against the compiled material it stands for. */
function checkAgainstCompiled(src, opts) {
  const compiled = compile(src);
  assert.ok(compiled.scene, 'the document compiles');
  const used = [...new Set(compiled.scene.mat)].map((i) => compiled.graph.materials.list[i]);
  const root = runThree(exportFormat(src, 'js', opts).files[0].data);
  const written = materialsOf(root);
  assert.equal(written.length, used.length);
  for (const m of used) {
    // The three.js material whose linear colour is nearest; each compiled material is distinct here.
    const want = m.baseColor;
    const got = written.find((w) => Math.abs(w.color.r - want[0]) < 1e-4 && Math.abs(w.color.g - want[1]) < 1e-4 && Math.abs(w.color.b - want[2]) < 1e-4);
    assert.ok(got, `a three.js material has the colour ${m.params.color.slice(0, 3)}`);
    assert.equal(got.type, m.unlit ? 'MeshBasicMaterial' : 'MeshStandardMaterial');
    // Emission is compared as three.js shades it: the emissive colour times its intensity, in linear light.
    const e = got.emissive ? [got.emissive.r, got.emissive.g, got.emissive.b].map((v) => v * got.emissiveIntensity) : [0, 0, 0];
    for (let k = 0; k < 3; k++) close(e[k], m.unlit ? 0 : m.emissive[k], `emission ${k}`);
  }
}

test('three.js: a lit material keeps its colour and its emission', () => {
  checkAgainstCompiled(scene('<box color="#808080"/>'));
  checkAgainstCompiled(scene('<material id="m" color="#808080" emissive="#ff0000" emissiveIntensity="2"/><box material="m"/>'));
  checkAgainstCompiled(scene('<material id="m" color="#3366cc" emissive="#204080" emissiveIntensity="0.5" metallic="1" roughness="0.2"/><sphere material="m"/>'));
});

test('three.js: an unlit material keeps its colour', () => {
  checkAgainstCompiled(scene('<material id="u" color="#808080" unlit="true"/><box material="u"/>'));
  checkAgainstCompiled(scene('<material id="u" color="#3366cc" unlit="true"/><box material="u"/>'));
});

test('three.js: flattened and instanced output keep colour and emission', () => {
  const body = '<material id="m" color="#808080" emissive="#ff0000" emissiveIntensity="2"/><material id="u" color="#3366cc" unlit="true"/>'
    + '<repeat count="3" step="translate(2,0,0)"><box material="m"/></repeat><sphere material="u" position="0,3,0"/>';
  checkAgainstCompiled(scene(body));
  checkAgainstCompiled(scene(body), { structure: 'flatten' });
});

test('three.js: lights keep their colour', () => {
  const src = scene('<light type="directional" color="#ff8000" intensity="0.5"/><light type="hemisphere" color="#80c0ff" groundColor="#402010"/><box/>');
  const compiled = compile(src);
  const root = runThree(exportFormat(src, 'js').files[0].data);
  const lights = [];
  root.traverse((o) => { if (o.isLight) lights.push(o); });
  assert.equal(lights.length, compiled.scene.lights.length);
  compiled.scene.lights.forEach((l, i) => {
    for (let k = 0; k < 3; k++) close(lights[i].color.toArray()[k], l.color[k], `light ${i} colour ${k}`);
    if (l.type === 'hemisphere') for (let k = 0; k < 3; k++) close(lights[i].groundColor.toArray()[k], l.ground[k], `ground ${k}`);
  });
});

test('three.js: an unlit material with emission says so in the notes', () => {
  const out = exportFormat(scene('<material id="u" color="#808080" emissive="#ff0000" unlit="true"/><box material="u"/>'), 'js');
  assert.ok(out.notes.some((t) => /unlit/.test(t) && /emissi/.test(t)), out.notes.join(' | '));
  const plain = exportFormat(scene('<box color="#808080"/>'), 'js');
  assert.deepEqual(plain.notes, []);
});
