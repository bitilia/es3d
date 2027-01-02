// Issue #205: X3D import refuses a field whose value is not the numbers it needs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { importFiles } from '../src/io/convert.js';

const enc = new TextEncoder();
const read = (text, name) => importFiles([{ name, bytes: enc.encode(text) }]);
const classic = (body) => read(`#X3D V4.0 utf8\n${body}\n`, 'a.x3dv');
const xml = (body) => read(`<X3D><Scene>${body}</Scene></X3D>`, 'a.x3d');
const shape = (material) => `Shape { geometry Box { } appearance Appearance { material ${material} } }`;

test('X3D import refuses a field that is not the numbers it needs', async () => {
  const cases = [
    ['Box size', 'Shape { geometry Box { size 1 1 } }', '<Shape><Box size="1 1"/></Shape>'],
    ['Box size', 'Shape { geometry Box { size 1 1 1 1 } }', '<Shape><Box size="1 1 1 1"/></Shape>'],
    ['Sphere radius', 'Shape { geometry Sphere { radius abc } }', '<Shape><Sphere radius="abc"/></Shape>'],
    ['Sphere radius', 'Shape { geometry Sphere { radius 1 2 } }', '<Shape><Sphere radius="1 2"/></Shape>'],
    ['Cylinder height', 'Shape { geometry Cylinder { height tall } }', '<Shape><Cylinder height="tall"/></Shape>'],
    ['Transform translation', 'Transform { translation 1 two 3 children Shape { geometry Box { } } }', '<Transform translation="1 two 3"><Shape><Box/></Shape></Transform>'],
    ['Transform rotation', 'Transform { rotation 0 1 0 children Shape { geometry Box { } } }', '<Transform rotation="0 1 0"><Shape><Box/></Shape></Transform>'],
    ['Coordinate point', 'Shape { geometry IndexedFaceSet { coord Coordinate { point [ 0 0 0 1 0 ] } coordIndex [ 0 1 2 -1 ] } }', '<Shape><IndexedFaceSet coordIndex="0 1 2 -1"><Coordinate point="0 0 0 1 0"/></IndexedFaceSet></Shape>'],
    ['IndexedFaceSet coordIndex', 'Shape { geometry IndexedFaceSet { coord Coordinate { point [ 0 0 0 1 0 0 0 1 0 ] } coordIndex [ 0 one 2 -1 ] } }', '<Shape><IndexedFaceSet coordIndex="0 one 2 -1"><Coordinate point="0 0 0 1 0 0 0 1 0"/></IndexedFaceSet></Shape>'],
    ['PhysicalMaterial emissiveColor', shape('PhysicalMaterial { emissiveColor 1 two 0 }'), '<Shape><Box/><Appearance><PhysicalMaterial emissiveColor="1 two 0"/></Appearance></Shape>'],
    ['PhysicalMaterial metallic', shape('PhysicalMaterial { metallic shiny }'), '<Shape><Box/><Appearance><PhysicalMaterial metallic="shiny"/></Appearance></Shape>'],
    ['PointLight location', 'PointLight { location 1 2 }', '<PointLight location="1 2"/>'],
    ['Viewpoint position', 'Viewpoint { position 1 2 }', '<Viewpoint position="1 2"/>'],
  ];
  for (const [field, vrml, markup] of cases) {
    const wanted = new RegExp(`X3D ${field} must be .*finite number`);
    await assert.rejects(classic(vrml), wanted, `Classic ${field}`);
    await assert.rejects(xml(markup), wanted, `XML ${field}`);
  }
  await assert.rejects(xml('<Shape><Box size="1 1"/></Shape>'), { message: 'X3D Box size must be 3 finite numbers (found 1 1).' });
});

test('X3D import still takes defaults, lists and the fields of other nodes', async () => {
  assert.match((await classic('Shape { geometry Box { } }')).text, /size="2 2 2"/);
  assert.match((await xml('<Shape><Sphere/></Shape>')).text, /radius="1"/);
  const faces = '[ 0 0 0, 1 0 0, 0 1 0 ]';
  for (const r of [
    await classic(`Shape { geometry IndexedFaceSet { color Color { color [ 1 0 0, 0 1 0, 0 0 1 ] } coord Coordinate { point ${faces} } coordIndex [ 0, 1, 2, -1 ] } }`),
    await classic('Shape { geometry IndexedFaceSet { coord Coordinate { point [ ] } coordIndex [ ] } }'),
    await xml('<Shape><IndexedFaceSet coordIndex=""><Coordinate point=""/></IndexedFaceSet></Shape>'),
    await classic('Shape { geometry Extrusion { crossSection [ 1 1, 1 -1, -1 -1, -1 1, 1 1 ] spine [ 0 0 0, 0 1 0 ] scale [ 1 1, 2 2 ] orientation [ 0 0 1 0, 0 0 1 0 ] } }'),
    await classic('Shape { geometry Extrusion { crossSection [ 1 1, 1 -1, -1 -1, -1 1, 1 1 ] spine [ 0 0 0, 0 1 0 ] scale 2 2 } }'),
    await classic('OrthoViewpoint { position 0 0 5 fieldOfView [ -1 -1 1 1 ] } Shape { geometry Sphere { radius .5 } }'),
  ]) assert.ok(compile(r.text).ok, r.text);
});

test('X3D import reads a Classic list written without brackets', async () => {
  const same = async (bare, bracketed) => {
    const text = (await classic(bare)).text;
    assert.equal(text, (await classic(bracketed)).text, bare);
    assert.ok(compile(text).ok, text);
    return text;
  };
  const faces = await same(
    'Shape { geometry IndexedFaceSet { coord Coordinate { point 0 0 0, 1 0 0, 0 1 0 } coordIndex 0 1 2 -1 } }',
    'Shape { geometry IndexedFaceSet { coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] } coordIndex [ 0 1 2 -1 ] } }',
  );
  assert.match(faces, /indices="0 1 2"/);
  await same(
    'Shape { geometry IndexedLineSet { coord Coordinate { point 0 0 0 1 0 0 0 1 0 } coordIndex 0 1 -1 1 2 -1 } }',
    'Shape { geometry IndexedLineSet { coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] } coordIndex [ 0 1 -1 1 2 -1 ] } }',
  );
  await same(
    'Shape { geometry Extrusion { crossSection 1 1 1 -1 -1 -1 -1 1 1 1 spine 0 0 0 0 1 0 scale 1 1 2 2 } }',
    'Shape { geometry Extrusion { crossSection [ 1 1, 1 -1, -1 -1, -1 1, 1 1 ] spine [ 0 0 0, 0 1 0 ] scale [ 1 1, 2 2 ] } }',
  );
  const ortho = await same(
    'OrthoViewpoint { position 0 0 5 fieldOfView -1 -2 1 2 } Shape { geometry Sphere { radius .5 } }',
    'OrthoViewpoint { position 0 0 5 fieldOfView [ -1 -2 1 2 ] } Shape { geometry Sphere { radius .5 } }',
  );
  assert.match(ortho, /height="4"/);
  // A list that is there but short is still refused.
  await assert.rejects(classic('Shape { geometry IndexedFaceSet { coord Coordinate { point 0 0 0 1 0 } coordIndex 0 1 2 -1 } }'), /X3D Coordinate point must be/);
  await assert.rejects(classic('OrthoViewpoint { fieldOfView -1 -1 1 }'), /X3D OrthoViewpoint fieldOfView must be/);
});
