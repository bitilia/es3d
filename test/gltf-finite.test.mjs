import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gltfToScene } from '../src/io/gltf.js';

// Three vertices in a data URI, with optional additional attribute accessors.
function triangle() {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const bytes = Buffer.alloc(positions.length * 4);
  positions.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
  return {
    asset: { version: '2.0' },
    buffers: [{ uri: `data:application/octet-stream;base64,${bytes.toString('base64')}`, byteLength: bytes.length }],
    bufferViews: [{ buffer: 0, byteLength: bytes.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
}

function attribute(doc, name, values, type) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeFloatLE(value, i * 4));
  const index = doc.buffers.length;
  doc.buffers.push({ uri: `data:application/octet-stream;base64,${bytes.toString('base64')}`, byteLength: bytes.length });
  doc.bufferViews.push({ buffer: index, byteLength: bytes.length });
  doc.accessors.push({ bufferView: index, componentType: 5126, count: 3, type });
  doc.meshes[0].primitives[0].attributes[name] = index;
}

test('glTF rejects non-finite vertex positions', () => {
  for (const value of [NaN, Infinity, -Infinity]) {
    const doc = triangle();
    const bytes = Buffer.alloc(36);
    [value, 0, 0, 1, 0, 0, 0, 1, 0].forEach((n, i) => bytes.writeFloatLE(n, i * 4));
    doc.buffers[0].uri = `data:application/octet-stream;base64,${bytes.toString('base64')}`;
    assert.throws(() => gltfToScene(doc), /accessor 0.*non-finite/i);
  }
  assert.equal(gltfToScene(triangle()).scene.count, 1);
});

test('glTF rejects non-finite normals and texture coordinates', () => {
  for (const [name, values, type] of [
    ['NORMAL', [NaN, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3'],
    ['TEXCOORD_0', [0, Infinity, 1, 0, 0, 1], 'VEC2'],
  ]) {
    const doc = triangle();
    attribute(doc, name, values, type);
    assert.throws(() => gltfToScene(doc), /accessor 1.*non-finite/i);
  }
});

test('glTF rejects non-finite node transforms, including JSON overflow', () => {
  for (const [field, value] of [
    ['translation', [Infinity, 0, 0]],
    ['rotation', [0, 0, NaN, 1]],
    ['scale', [1, -Infinity, 1]],
    ['matrix', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, NaN, 0, 0, 1]],
  ]) {
    const doc = triangle();
    doc.nodes[0][field] = value;
    assert.throws(() => gltfToScene(doc), new RegExp(`node 0.*${field}.*finite`, 'i'));
  }
  const doc = JSON.stringify(triangle()).replace('"mesh":0', '"mesh":0,"translation":[1e400,0,0]');
  assert.throws(() => gltfToScene(doc), /node 0.*translation.*finite/i);
});
