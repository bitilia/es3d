// Studio's file loader: one document, with the companions a format needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadFile } from '../src/io/file-loader.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sample = (f) => new Uint8Array(fs.readFileSync(`${root}docs/public/samples/${f}`));
const asFile = (name, bytes) => ({
  name,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});

/** A .gltf document (JSON + one buffer) built from the GLB sample. */
function gltfFromGlb(glb) {
  const dv = new DataView(glb.buffer, glb.byteOffset);
  const jlen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jlen)));
  const blen = dv.getUint32(20 + jlen, true);
  return { json, bin: glb.subarray(28 + jlen, 28 + jlen + blen) };
}

test('the Studio loader keeps OBJ materials when the .mtl is given with the .obj', async () => {
  const obj = sample('rock.obj');
  const mtl = sample('rock.mtl');
  const withMtl = await loadFile([asFile('rock.obj', obj), asFile('rock.mtl', mtl)]);
  assert.match(withMtl.text, /#8f8578/);
  assert.doesNotMatch(withMtl.note, /rock\.mtl was not given/);

  const without = await loadFile(asFile('rock.obj', obj));
  assert.match(without.note, /rock\.mtl was not given/);
  assert.match(without.text, /#cccccc/);
  assert.doesNotMatch(without.text, /#8f8578/);
});

test('the Studio loader reads a glTF buffer and an OpenSCAD include given with the main file', async () => {
  const { json, bin } = gltfFromGlb(sample('stairs.glb'));
  json.buffers[0].uri = 'stairs.bin';
  const gltf = new TextEncoder().encode(JSON.stringify(json));
  const withBin = await loadFile([asFile('stairs.gltf', gltf), asFile('stairs.bin', bin)]);
  assert.equal(withBin.kind, 'gltf');
  assert.match(withBin.text, /<mesh\b/);
  await assert.rejects(loadFile(asFile('stairs.gltf', gltf)), /stairs\.bin" is missing/);

  const enc = new TextEncoder();
  const included = await loadFile([
    asFile('main.scad', enc.encode('include <bolt.scad>\nbolt();')),
    asFile('bolt.scad', enc.encode('module bolt() { sphere(r=2); }')),
  ]);
  assert.match(included.text, /radius="2"/);
  assert.doesNotMatch(included.note, /Missing/);
});

test('the Studio loader takes the OpenSCAD program, whichever file comes first', async () => {
  const enc = new TextEncoder();
  const main = 'include <bolt.scad>\nbolt();';
  const lib = 'module bolt() { sphere(r=2); }';
  for (const files of [
    [asFile('main.scad', enc.encode(main)), asFile('bolt.scad', enc.encode(lib))],
    [asFile('bolt.scad', enc.encode(lib)), asFile('main.scad', enc.encode(main))],
  ]) {
    const r = await loadFile(files);
    assert.equal(r.name, 'main.scad');
    assert.match(r.text, /radius="2"/);
    assert.doesNotMatch(r.note, /Missing/);
  }
});

test('the Studio loader still opens a single ES3D file', async () => {
  const text = '<es3d version="1"><box size="1 1 1"/></es3d>\n';
  const r = await loadFile(asFile('box.es3d', new TextEncoder().encode(text)));
  assert.equal(r.kind, 'es3d');
  assert.equal(r.text, text);
  assert.equal(r.name, 'box.es3d');
});
