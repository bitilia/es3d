// Issue #232: glTF export keeps the materials that ignore the lights.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { exportGLB } from '../src/io/gltf.js';
import { exportFormat } from '../src/io/convert.js';

const doc = (body) => `<es3d version="1">${body}</es3d>`;
const glb = (body) => exportFormat(doc(body), 'glb').files[0].data;

function jsonOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}

test('glTF export: an unlit material has KHR_materials_unlit', () => {
  const body = '<defs><material id="flat" color="#ff0000" unlit="true"/><material id="lit" color="#00ff00"/></defs><box material="flat"/><box material="lit" position="3,0,0"/>';
  const bytes = glb(body);
  const json = jsonOf(bytes);
  assert.deepEqual(json.materials.map((m) => m.extensions), [{ KHR_materials_unlit: {} }, undefined]);
  assert.ok(json.extensionsUsed.includes('KHR_materials_unlit'));
  assert.ok(!(json.extensionsRequired || []).includes('KHR_materials_unlit'), 'a reader without it can still draw the file');

  const { scene, cache } = compile(doc(body));
  for (const opts of [{}, { quantize: true }, { instancing: true }, { quantize: true, instancing: true }]) {
    const used = jsonOf(exportGLB(scene, (e, l) => cache.mesh(e, l), opts)).extensionsUsed;
    assert.deepEqual(used.filter((e, i) => used.indexOf(e) !== i), [], 'each extension once');
    assert.equal(used.includes('KHR_materials_unlit'), true);
    assert.equal(used.includes('KHR_mesh_quantization'), !!opts.quantize);
  }
  const lit = jsonOf(glb('<box/>'));
  assert.ok(!(lit.extensionsUsed || []).includes('KHR_materials_unlit'));
});
