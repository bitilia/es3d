// Issue #231: glTF export writes planes and open surfaces double-sided, as ES3D draws them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { exportFormat, importFiles } from '../src/io/convert.js';

const doc = (body) => `<es3d version="1">${body}</es3d>`;
const glb = (body) => exportFormat(doc(body), 'glb').files[0].data;

function jsonOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))));
}

async function back(bytes, name = 'scene.glb') {
  const r = await importFiles([{ name, bytes }]);
  const built = compile(r.text);
  assert.ok(built.ok, built.diagnostics.map((d) => d.message).join('\n'));
  return { ...r, materialOf: (i) => built.scene.materials[built.scene.mat[i]] };
}

test('glTF export: planes and open surfaces are double-sided, closed solids are not', async () => {
  const open = {
    plane: '<plane size="2,2"/>',
    'open cylinder': '<cylinder radius="1" height="2" caps="false"/>',
    'partial revolve': '<revolve d="M0.2 0L1 0L1 2L0.2 2" angle="180"/>',
    repeated: '<repeat count="3" step="translate(3 0 0)"><plane size="2,2"/></repeat>',
  };
  for (const [name, body] of Object.entries(open)) {
    const bytes = glb(body);
    assert.deepEqual(jsonOf(bytes).materials.map((m) => m.doubleSided), [true], name);
    assert.equal((await back(bytes)).materialOf(0).doubleSided, true, `${name}, read again`);
  }
  for (const body of ['<box/>', '<sphere/>', '<cylinder/>']) assert.equal('doubleSided' in jsonOf(glb(body)).materials[0], false, body);
  const two = jsonOf(glb('<defs><material id="a" color="#f00"/><material id="b" color="#00f"/></defs><plane material="a"/><box material="b"/>'));
  assert.deepEqual(two.materials.map((m) => !!m.doubleSided), [true, false], 'only the material of the plane');
});

test('glTF export: a closed solid stays one-sided when it shares its material with an open surface', async () => {
  const body = {
    'no material': '<plane size="2,2"/><box/><sphere/><cylinder caps="false"/>',
    'solid first': '<box/><cylinder caps="false"/>',
    'one material': '<defs><material id="a" color="#f00" opacity="0.5" unlit="true"/></defs><plane material="a"/><box material="a"/>',
  };
  for (const [name, markup] of Object.entries(body)) {
    const source = compile(doc(markup)).scene;
    const open = Array.from(source.geom.subarray(0, source.count), (g) => !!source.geometries[g].doubleSided);
    for (const options of [{}, { instancing: false }]) {
      const bytes = exportFormat(doc(markup), 'glb', options).files[0].data;
      const json = jsonOf(bytes);
      const sides = json.nodes.map((n) => !!json.materials[json.meshes[n.mesh].primitives[0].material].doubleSided);
      assert.deepEqual(sides, open, name);
      assert.equal(json.materials.length, 2, `${name}: one copy`);
      const [one, both] = json.materials;
      assert.deepEqual({ ...both, name: '', doubleSided: false }, { ...one, name: '', doubleSided: false }, `${name}: the copy looks the same`);
      const again = await back(bytes);
      assert.deepEqual(open.map((_, i) => !!again.materialOf(i).doubleSided), open, `${name}, read again`);
    }
  }
  const own = jsonOf(glb('<defs><material id="a" doubleSided="true"/></defs><plane material="a"/><box material="a"/>'));
  assert.deepEqual(own.materials.map((m) => m.doubleSided), [true], 'a material that says so itself is written once');
});
