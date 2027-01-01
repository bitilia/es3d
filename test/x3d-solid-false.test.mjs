// X3D `solid FALSE` draws both sides of a surface; ES3D says that with doubleSided on the material.

import test from 'node:test';
import assert from 'node:assert/strict';
import { importX3D } from '../src/io/x3d.js';
import { exportFormat } from '../src/io/convert.js';
import { compile } from '../src/index.js';

const classic = (body) => importX3D(`#X3D V4.0 utf8\n${body}\n`).text;
const xml = (body) => importX3D(`<X3D><Scene>${body}</Scene></X3D>`).text;

/** The material a shape refers to, or null when it has none. */
function materialOf(text, tag) {
  const shape = new RegExp(`<${tag}\\b[^>]*>`).exec(text);
  assert.ok(shape, `${tag} missing in ${text}`);
  const ref = /material="([^"]+)"/.exec(shape[0]);
  if (!ref) return null;
  const material = new RegExp(`<material id="${ref[1]}"[^>]*>`).exec(text);
  assert.ok(material, `material ${ref[1]} missing in ${text}`);
  return material[0];
}

function compiles(text) {
  const r = compile(text);
  assert.ok(r.ok, `${JSON.stringify(r.errors)} ${text}`);
}

test('a double-sided cylinder survives the round trip through X3D', () => {
  const src = '<es3d version="1"><material id="m" color="#f00" doubleSided="true"/><cylinder material="m" radius="1" height="2"/></es3d>';
  const out = exportFormat(src, 'x3dv').files[0].data;
  assert.match(out, /solid FALSE/);
  const back = importX3D(out).text;
  const material = materialOf(back, 'cylinder');
  assert.ok(material && /doubleSided="true"/.test(material), back);
  assert.match(material, /color="#f00"/);
  compiles(back);
});

test('a box with solid FALSE is double-sided, in Classic and in XML', () => {
  for (const back of [classic('Shape { geometry Box { solid FALSE } }'), xml('<Shape><Box solid="false"/></Shape>')]) {
    const material = materialOf(back, 'box');
    assert.ok(material && /doubleSided="true"/.test(material), back);
    compiles(back);
  }
});

test('an IndexedFaceSet with solid FALSE is double-sided', () => {
  const back = classic('Shape { geometry IndexedFaceSet { solid FALSE coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] } coordIndex [ 0 1 2 -1 ] } }');
  const material = materialOf(back, 'mesh');
  assert.ok(material && /doubleSided="true"/.test(material), back);
  compiles(back);
});

test('solid FALSE keeps the colour and the other numbers of the appearance', () => {
  const back = classic('Shape { geometry Sphere { solid FALSE } appearance Appearance { material PhysicalMaterial { baseColor 1 0 0 metallic 1 roughness 0.2 } } }');
  const material = materialOf(back, 'sphere');
  assert.match(material, /color="#f00"/);
  assert.match(material, /metallic="1"/);
  assert.match(material, /roughness="0.2"/);
  assert.match(material, /doubleSided="true"/);
  compiles(back);
});

test('a geometry that leaves solid at its default stays one-sided', () => {
  const plain = classic('Shape { geometry Box { } }');
  assert.doesNotMatch(plain, /doubleSided/);
  assert.equal(materialOf(plain, 'box'), null);
  const coloured = classic('Shape { geometry Cylinder { solid TRUE } appearance Appearance { material Material { diffuseColor 1 0 0 } } }');
  assert.doesNotMatch(coloured, /doubleSided/);
  assert.match(coloured, /<cylinder color="#f00"/);
});

test('the same appearance gives one material per side', () => {
  const look = 'appearance Appearance { material PhysicalMaterial { baseColor 1 0 0 metallic 1 roughness 0.2 } }';
  const back = classic(`Shape { geometry Box { solid FALSE } ${look} }\nShape { geometry Sphere { solid FALSE } ${look} }\nShape { geometry Cone { } ${look} }`);
  assert.equal((back.match(/<material /g) || []).length, 2, back);
  assert.equal((back.match(/doubleSided="true"/g) || []).length, 1, back);
  assert.equal(materialOf(back, 'box'), materialOf(back, 'sphere'));
  assert.notEqual(materialOf(back, 'box'), materialOf(back, 'cone'));
  compiles(back);
});

test('a geometry USE with solid FALSE is double-sided too', () => {
  const back = classic('DEF B Box { solid FALSE }\nShape { geometry USE B }');
  const material = materialOf(back, 'box');
  assert.ok(material && /doubleSided="true"/.test(material), back);
});
