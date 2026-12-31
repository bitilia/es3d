// USD Cylinder and Cone are closed solids. An open cylinder or cone keeps its open side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/pipeline.js';
import { exportFormat, importFiles } from '../src/io/convert.js';

const enc = new TextEncoder();
const scene = (body) => `<es3d version="1">${body}</es3d>`;

function exportUSD(src) {
  const out = exportFormat(src, 'usda');
  return { text: out.files[0].data, notes: out.notes || [] };
}

async function importUSD(text) {
  const back = await importFiles([{ name: 'open.usda', bytes: enc.encode(text) }]);
  const built = compile(back.text);
  assert.ok(built.ok, back.text + '\n' + built.diagnostics.map((d) => d.message).join('\n'));
  return back.text;
}

/** The positions of every <mesh> in a document, as [x, y, z] triples in the mesh's own space. */
function meshPoints(text) {
  const points = [];
  for (const m of text.matchAll(/<mesh\b[^>]*\bpositions="([^"]*)"/g)) {
    const v = m[1].trim().split(/\s+/).map(Number);
    for (let i = 0; i + 2 < v.length; i += 3) points.push([v[i], v[i + 1], v[i + 2]]);
  }
  return points;
}

test('an open cylinder is written as a mesh of its side, with a note', async () => {
  const usd = exportUSD(scene('<cylinder radius="1" height="2" segments="32" caps="false"/>'));
  assert.doesNotMatch(usd.text, /def Cylinder /);
  assert.match(usd.text, /def Mesh /);
  assert.match(usd.text, /doubleSided = 1/);
  assert.match(usd.notes.join('\n'), /1 open cylinder written as a mesh/);

  const back = await importUSD(usd.text);
  assert.doesNotMatch(back, /<cylinder/);
  // No cap: every point lies on the side, none at the axis.
  const points = meshPoints(back);
  assert.ok(points.length > 0, back);
  for (const [x, , z] of points) assert.ok(Math.hypot(x, z) > 0.9, `point on the axis: ${x} ${z}`);
});

test('an open cone is written as a mesh of its side, with a note', async () => {
  const usd = exportUSD(scene('<cone radius="1" height="2" segments="32" caps="false"/>'));
  assert.doesNotMatch(usd.text, /def Cone /);
  assert.match(usd.text, /def Mesh /);
  assert.match(usd.notes.join('\n'), /1 open cone written as a mesh/);

  const back = await importUSD(usd.text);
  assert.doesNotMatch(back, /<cone/);
  // No bottom cap: the only point on the axis is the apex.
  const points = meshPoints(back);
  assert.ok(points.length > 0, back);
  const axis = points.filter(([x, , z]) => Math.hypot(x, z) < 0.1);
  assert.ok(axis.length > 0, back);
  for (const [, y] of axis) assert.ok(y > 0, `bottom cap point at y=${y}`);
});

test('a closed cylinder and cone stay USD solids', () => {
  const cyl = exportUSD(scene('<cylinder radius="1" height="2"/>'));
  assert.match(cyl.text, /def Cylinder /);
  assert.doesNotMatch(cyl.notes.join('\n'), /open cylinder/);
  const cone = exportUSD(scene('<cone radius="1" height="2"/>'));
  assert.match(cone.text, /def Cone /);
  assert.doesNotMatch(cone.notes.join('\n'), /open cone/);
});

test('two open cylinders share one mesh prototype and are counted', () => {
  const usd = exportUSD(scene('<defs><cylinder id="c" radius="1" height="2" caps="false"/></defs><use ref="c"/><use ref="c" position="3 0 0"/>'));
  assert.doesNotMatch(usd.text, /def Cylinder /);
  assert.equal((usd.text.match(/def Mesh /g) || []).length, 1);
  assert.match(usd.notes.join('\n'), /2 open cylinders written as a mesh/);
});
