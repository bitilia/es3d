// Issue #233: glTF import reads KHR_materials_unlit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { importFiles } from '../src/io/convert.js';

async function back(bytes, name = 'scene.glb') {
  const r = await importFiles([{ name, bytes }]);
  const built = compile(r.text);
  assert.ok(built.ok, built.diagnostics.map((d) => d.message).join('\n'));
  return { ...r, materialOf: (i) => built.scene.materials[built.scene.mat[i]] };
}

test('glTF import: KHR_materials_unlit gives an unlit material, required or not', async () => {
  const gltf = (unlit, required) => ({
    asset: { version: '2.0' },
    ...(unlit ? { extensionsUsed: ['KHR_materials_unlit'] } : {}),
    ...(required ? { extensionsRequired: ['KHR_materials_unlit'] } : {}),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ ...(unlit ? { extensions: { KHR_materials_unlit: {} } } : {}), pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: 'data:application/octet-stream;base64,AAAAAAAAAAAAAAAAAACAPwAAAAAAAAAAAAAAAAAAgD8AAAAA' }],
  });
  for (const [unlit, required] of [[true, false], [true, true], [false, false]]) {
    const r = await back(new TextEncoder().encode(JSON.stringify(gltf(unlit, required))), 'flat.gltf');
    assert.equal(r.materialOf(0).unlit, unlit);
    assert.equal(/unlit=/.test(r.text), unlit);
    assert.deepEqual(r.warnings, []);
  }
});
