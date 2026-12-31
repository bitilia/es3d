// A USDA mesh can set doubleSided. The importer must keep that as a material flag.

import test from 'node:test';
import assert from 'node:assert/strict';
import { importUSD } from '../src/io/usd.js';
import { exportFormat } from '../src/io/convert.js';
import { compile } from '../src/index.js';

const issue = `#usda 1.0
(
    upAxis = "Y"
    metersPerUnit = 1
)
def Mesh "m" {
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
    point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
    uniform bool doubleSided = 1
    uniform token subdivisionScheme = "none"
}
`;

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

test('the mesh of the issue imports with doubleSided', () => {
  const back = importUSD(issue).text;
  const material = materialOf(back, 'mesh');
  assert.ok(material && /doubleSided="true"/.test(material), back);
  compiles(back);
});

test('a mesh that leaves doubleSided out stays one-sided', () => {
  const back = importUSD(issue.replace(/\n    uniform bool doubleSided = 1/, '')).text;
  assert.equal(materialOf(back, 'mesh'), null, back);
  assert.doesNotMatch(back, /doubleSided/);
  compiles(back);
});

test('doubleSided = 0 stays one-sided', () => {
  const back = importUSD(issue.replace('doubleSided = 1', 'doubleSided = 0')).text;
  assert.doesNotMatch(back, /doubleSided/);
  compiles(back);
});

test('a double-sided mesh keeps its colour and survives the round trip through USDA', () => {
  const src = '<es3d version="1"><material id="m" color="#f00" doubleSided="true"/><mesh material="m" positions="0 0 0 1 0 0 0 1 0" indices="0 1 2"/></es3d>';
  const out = exportFormat(src, 'usda').files[0].data;
  assert.match(out, /doubleSided = 1/);
  const back = importUSD(out).text;
  const material = materialOf(back, 'mesh');
  assert.ok(material && /doubleSided="true"/.test(material), back);
  assert.match(material, /color="#f00"/);
  compiles(back);
});

test('a bound colour stays when the mesh is double-sided', () => {
  const text = `#usda 1.0
(
    upAxis = "Y"
    metersPerUnit = 1
)
def Xform "World" {
    def Scope "Materials" {
        def Material "Red" {
            def Shader "Surface" {
                color3f inputs:diffuseColor = (1, 0, 0)
            }
        }
    }
    def Mesh "m" {
        int[] faceVertexCounts = [3]
        int[] faceVertexIndices = [0, 1, 2]
        point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
        uniform bool doubleSided = 1
        rel material:binding = </World/Materials/Red>
    }
}
`;
  const back = importUSD(text).text;
  const material = materialOf(back, 'mesh');
  assert.ok(material && /doubleSided="true"/.test(material), back);
  assert.match(material, /color="#f00"/);
  compiles(back);
});
