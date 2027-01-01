// Sizes quoted in SPEC section 4.2, measured on the public example scenes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/format/parse.js';
import { serialize } from '../src/format/serializer.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const examplesDir = path.join(root, 'docs/public/examples');
const manifest = JSON.parse(fs.readFileSync(path.join(examplesDir, 'manifest.json'), 'utf8'));

const MESH_EXAMPLE = '10-mesh-escape-hatch.es3d';
const SKIP = new Set([MESH_EXAMPLE, '13-error-demo.es3d']);

function bytes(text) {
  return Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8').length;
}

function gzip(text) {
  return zlib.gzipSync(Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8'), { level: 9 }).length;
}

function savings(compact, other) {
  return (1 - compact / other) * 100;
}

function encodings(file) {
  const source = fs.readFileSync(path.join(examplesDir, file), 'utf8');
  const doc = parse(source);
  assert.ok(doc.ok, file);
  // Indented markup is pretty XML, not the file on disk: 09-compact-syntax.es3d
  // is stored as ES3D-C, so its source size is not an indented-markup baseline.
  const pretty = serialize(doc, { syntax: 'xml', pretty: true });
  const min = serialize(doc, { pretty: false });
  const compact = serialize(doc, { syntax: 'compact', pretty: false });
  return {
    pretty: { raw: bytes(pretty), gzip: gzip(pretty) },
    min: { raw: bytes(min), gzip: gzip(min) },
    compact: { raw: bytes(compact), gzip: gzip(compact) },
  };
}

const shapeExamples = manifest.examples.map((e) => e.file).filter((f) => !SKIP.has(f));

for (const file of shapeExamples) {
  test(`shape example ${file}: compact savings match SPEC §4.2 ranges`, () => {
    const { pretty, min, compact } = encodings(file);
    const vsMin = savings(compact.raw, min.raw);
    const vsPretty = savings(compact.raw, pretty.raw);
    const gzipVsMin = savings(compact.gzip, min.gzip);
    assert.ok(vsMin >= 15 && vsMin <= 23, `vs minified markup: ${vsMin.toFixed(1)} %`);
    assert.ok(vsPretty >= 30, `vs indented markup: ${vsPretty.toFixed(1)} % (about half)`);
    assert.ok(compact.raw / pretty.raw <= 0.7, `compact/indented ratio ${(compact.raw / pretty.raw).toFixed(2)}`);
    assert.ok(gzipVsMin >= 5 && gzipVsMin <= 12, `gzip vs minified: ${gzipVsMin.toFixed(1)} %`);
  });
}

test('mesh escape hatch: few percent vs minified, not about half of indented markup', () => {
  const { pretty, min, compact } = encodings(MESH_EXAMPLE);
  const vsMin = savings(compact.raw, min.raw);
  const vsPretty = savings(compact.raw, pretty.raw);
  const gzipVsMin = savings(compact.gzip, min.gzip);
  assert.ok(vsMin < 8, `vs minified markup: ${vsMin.toFixed(1)} %`);
  assert.ok(gzipVsMin < 5, `gzip vs minified: ${gzipVsMin.toFixed(1)} %`);
  assert.ok(vsPretty > 15, `vs indented markup must not read as a few percent: ${vsPretty.toFixed(1)} %`);
  assert.ok(compact.raw / pretty.raw >= 0.75, `not about half of indented (${(compact.raw / pretty.raw).toFixed(2)})`);
});

test('SPEC section 4.2 names the mesh comparison and introduces the sample as a shape scene', () => {
  const spec = fs.readFileSync(path.join(root, 'docs/SPEC.md'), 'utf8');
  const start = spec.indexOf('### 4.2 Compact syntax');
  const end = spec.indexOf('### 4.3 JSON');
  assert.ok(start >= 0 && end > start);
  const section = spec.slice(start, end);
  assert.match(section, /mesh-heavy scene \(mostly vertex numbers\)[\s\S]*minified markup/);
  assert.match(section, /not by about half/);
  assert.match(section, /A shape scene in compact syntax:/);
});

