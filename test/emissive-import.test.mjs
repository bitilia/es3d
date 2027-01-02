// Issue #223: X3D and USD import keep the emissive colour and unlit materials.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { exportFormat, importFiles } from '../src/io/convert.js';

const enc = new TextEncoder();
const doc = (body) => `<es3d version="1">${body}</es3d>`;
const read = (text, name) => importFiles([{ name, bytes: enc.encode(text) }]);
const classic = (body) => read(`#X3D V4.0 utf8\n${body}\n`, 'a.x3dv');
const xml = (body) => read(`<X3D><Scene>${body}</Scene></X3D>`, 'a.x3d');
const shape = (material) => `Shape { geometry Box { } appearance Appearance { material ${material} } }`;
const preview = (inputs) => `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)
def Xform "World"
{
    def Scope "Materials"
    {
        def Material "M1"
        {
            def Shader "Surface"
            {
                uniform token info:id = "UsdPreviewSurface"
                color3f inputs:diffuseColor = (0.014444, 0.014444, 0.014444)
                ${inputs}
            }
        }
    }
    def Cube "B"
    {
        double size = 2
        rel material:binding = </World/Materials/M1>
    }
}
`;
const usd = (inputs) => read(preview(inputs), 'a.usda');

function materialOf(text) {
  const built = compile(text);
  assert.ok(built.ok, `${text}\n${built.diagnostics.map((d) => d.message).join('\n')}`);
  return built.scene.materials[built.scene.mat[0]];
}

test('X3D and USD import keep the emissive colour', async () => {
  const files = {
    Classic: await classic(shape('PhysicalMaterial { baseColor 0.014444 0.014444 0.014444 emissiveColor 1 0.215861 0 }')),
    XML: await xml('<Shape><Box/><Appearance><PhysicalMaterial baseColor="0.014444 0.014444 0.014444" emissiveColor="1 0.215861 0"/></Appearance></Shape>'),
    Phong: await classic(shape('Material { diffuseColor 0.014444 0.014444 0.014444 emissiveColor 1 0.215861 0 }')),
    USD: await usd('color3f inputs:emissiveColor = (1, 0.215861, 0)'),
  };
  for (const [name, r] of Object.entries(files)) {
    assert.match(r.text, /color="#202020"/, name);
    assert.match(r.text, /emissive="#ff8000"/, name);
    assert.doesNotMatch(r.text, /emissiveIntensity/, name);
  }
  // without a base colour the default is white, not the emissive colour
  const bare = await classic(shape('PhysicalMaterial { emissiveColor 1 0 0 }'));
  assert.match(bare.text, /color="#fff"/);
  assert.match(bare.text, /emissive="#f00"/);
  // black is no emission, and nothing is written for it
  for (const r of [await classic(shape('PhysicalMaterial { baseColor 1 0 0 emissiveColor 0 0 0 }')), await usd('color3f inputs:emissiveColor = (0, 0, 0)')]) assert.doesNotMatch(r.text, /emissive/);
  // a line set is coloured by emissiveColor alone: it stays its colour
  const line = await classic('Shape { appearance Appearance { material Material { emissiveColor 1 0 0 } } geometry IndexedLineSet { coord Coordinate { point [ 0 0 0 1 0 0 ] } coordIndex [ 0 1 -1 ] } }');
  assert.match(line.text, /color="#f00"/);
  assert.doesNotMatch(line.text, /emissive/);
});

test('a glowing and an unlit material survive export and import', async () => {
  const glow = doc('<material id="m" color="#202020" emissive="#ff8000" metallic="0.25"/><box material="m"/>');
  const bright = doc('<material id="m" color="#202020" emissive="#ff8000" emissiveIntensity="4"/><box material="m"/>');
  const close = (a, b, what) => a.forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 5e-3 * Math.max(1, b[k]), `${what}: ${a} is not ${b}`));
  for (const [format, name] of [['x3dv', 'a.x3dv'], ['usda', 'a.usda']]) {
    const back = materialOf((await read(exportFormat(glow, format).files[0].data, name)).text);
    close(back.emissive, materialOf(glow).emissive, format);
    assert.equal(back.metallic, 0.25);
  }
  // USD holds values above 1; X3D stops at 1 and its export says so
  close(materialOf((await read(exportFormat(bright, 'usda').files[0].data, 'a.usda')).text).emissive, materialOf(bright).emissive, 'bright');

  const flat = doc('<material id="m" color="#ff8000" unlit="true"/><box material="m"/>');
  const back = materialOf((await read(exportFormat(flat, 'x3dv').files[0].data, 'a.x3dv')).text);
  assert.equal(back.unlit, true);
  close(back.baseColor.slice(0, 3), materialOf(flat).baseColor, 'unlit colour');
  assert.equal(materialOf((await classic(shape('PhysicalMaterial { baseColor 1 0 0 }'))).text).unlit, false);
  assert.equal(materialOf((await xml('<Shape><Box solid="false"/><Appearance><UnlitMaterial emissiveColor="1 0 0"/></Appearance></Shape>')).text).doubleSided, true);
});

test('USD import refuses an emissive colour that is not three numbers', async () => {
  for (const value of ['(1, two, 0)', '(1, 0)', '(1, 0, 0, 1)', 'two']) {
    await assert.rejects(usd(`color3f inputs:emissiveColor = ${value}`), /USD prim "M1" has a inputs:emissiveColor value that is not/, value);
  }
  // a connected input has no value of its own
  assert.doesNotMatch((await usd('color3f inputs:emissiveColor.connect = </World/Materials/M1/T.outputs:rgb>')).text, /emissive/);
});

test('X3D import refuses an emissive colour that is not three numbers', async () => {
  for (const value of ['1 two 0', '1 0']) {
    await assert.rejects(classic(shape(`PhysicalMaterial { emissiveColor ${value} }`)), /X3D PhysicalMaterial emissiveColor must be 3 finite numbers/, value);
    await assert.rejects(xml(`<Shape><Box/><Appearance><UnlitMaterial emissiveColor="${value}"/></Appearance></Shape>`), /X3D UnlitMaterial emissiveColor must be 3 finite numbers/, value);
  }
});
