// Files that used to be read wrongly: OpenSCAD, SVG, X3D, OBJ, USD and glTF
// input, the retired <v3d> root, and the notes of the exporters.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { importFiles, exportFormat, compile, parse, svgToES3D } from '../src/index.js';
import { parseOBJ } from '../src/io/obj.js';
import { importX3D } from '../src/io/x3d.js';
import { importUSD } from '../src/io/usd.js';

const bytes = (text) => new TextEncoder().encode(text);
const read = (name, text) => importFiles([{ name, bytes: bytes(text) }]);
const shapes = (text) => text.match(/<(box|sphere|cylinder)\b[^>]*>/g) || [];

/** The size of the one cube an OpenSCAD program draws. */
async function cube(program) {
  const { text } = await read('a.scad', program);
  const found = shapes(text);
  assert.equal(found.length, 1, `${program}\n${text}`);
  return Number(/size="([\d.]+)/.exec(found[0])[1]);
}

test('OpenSCAD: a non-finite size, radius or height is refused', async () => {
  const bad = [
    'sphere(r=nan);',
    'sphere(r=inf);',
    'sphere(d=nan);',
    'cylinder(h=nan, r=1);',
    'cylinder(h=5, r=nan);',
    'cube([nan,1,1]);',
    'cube(nan);',
    'circle(r=nan);',
    'square([nan,1]);',
    'linear_extrude(height=nan) square(2);',
  ];
  for (const program of bad) {
    await assert.rejects(read('a.scad', program), /finite number/, program);
  }
  const sphere = await read('a.scad', 'sphere(r=2);');
  assert.match(sphere.text, /radius="2"/);
  const cyl = await read('a.scad', 'cylinder(h=5, r=1);');
  assert.match(cyl.text, /height="5"/);
  const box = await read('a.scad', 'cube([2,1,1]);');
  assert.match(box.text, /size="2 1 1"/);
  const omitted = await read('a.scad', 'sphere(); cylinder(); cube();');
  assert.match(omitted.text, /radius="1"/);
  assert.match(omitted.text, /height="1"/);
  assert.match(omitted.text, /size="1 1 1"/);
});

test('OpenSCAD: a non-finite transform is refused', async () => {
  const bad = [
    'translate(nan) cube(1);',
    'translate([nan,0,0]) cube(1);',
    'translate([0,inf,0]) cube(1);',
    'rotate(nan) cube(1);',
    'rotate([nan,0,0]) cube(1);',
    'rotate(45, [nan,0,1]) cube(1);',
    'scale(nan) cube(1);',
    'scale(inf) cube(1);',
    'scale([1,inf,1]) cube(1);',
    'mirror(nan) cube(1);',
    'mirror([nan,0,0]) cube(1);',
    'multmatrix(nan) cube(1);',
    'multmatrix([[1,0,0,nan],[0,1,0,0],[0,0,1,0],[0,0,0,1]]) cube(1);',
  ];
  for (const program of bad) {
    await assert.rejects(read('a.scad', program), /finite number/, program);
  }
  const plain = await read('a.scad', 'cube(1);');
  assert.match(plain.text, /<box transform="translate\(0\.5,0\.5,-0\.5\) quat\(-0\.707107,0,0,0\.707107\)" size="1 1 1"\/>/);
  const omitted = await read('a.scad', 'translate() rotate() scale() mirror() multmatrix() cube(1);');
  assert.match(omitted.text, /size="1 1 1"/);
});

test('OpenSCAD: values and scope work as OpenSCAD defines them', async () => {
  const programs = {
    'x=5; if (x != undef) cube(x);': 5,
    'if (undef == undef) cube(2);': 2,
    'function f(n) = n <= 0 || f(n-1); if (f(5)) cube(6);': 6,
    'function f(n) = n<=0 ? 1 : f(n-1); cube(f(5));': 1,
    'cube(2^3);': 8,
    'a=1; cube(a); a=3;': 3,
    'x=5; a=[for(x=[1:3]) x]; cube(x);': 5,
    'cube(let(a=2) a*2);': 4,
    'f=function(x) x*2; cube(f(3));': 6,
    'a=[1,2,3]; cube(a*a);': 14,
    'cube(len("abc"));': 3,
    'cube(round(2.5));': 3,
    'function f(a,b=2)=a*b; cube(f(b=3,a=1));': 3,
    'module r(n) { if (n>0) r(n-1); else cube(2); } r(100);': 2,
    'cube(1);;': 1,
    '%cube(2); cube(1);': 1,
  };
  for (const [program, size] of Object.entries(programs)) assert.equal(await cube(program), size, program);
});

test('OpenSCAD: a function sees the variables of where it is written, a block keeps its own', async () => {
  assert.equal(await cube('function g()=q; function h(q)=g(); q=2; cube(h(8));'), 2);
  const { text } = await read('a.scad', 'w=1; union(){ w=7; sphere(w);} cube(w);');
  assert.match(text, /<sphere [^>]*radius="7"/);
  assert.match(text, /<box [^>]*size="1 1 1"/);
});

test('OpenSCAD: children() draws what a module is given', async () => {
  assert.equal(await cube('module m(){children();} m() cube(2);'), 2);
  const { text } = await read('a.scad', 'module m(){translate([1,0,0]) children(0);} m(){cube(2);sphere(1);}');
  assert.equal(shapes(text).length, 1);
});

test('OpenSCAD: linear_extrude keeps rotation, scale, mirror and skew on a single square', async () => {
  const near = (actual, expected, label) => {
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(actual.min[i] - expected.min[i]) < 1e-3, `${label} min[${i}]: ${actual.min[i]} vs ${expected.min[i]}`);
      assert.ok(Math.abs(actual.max[i] - expected.max[i]) < 1e-3, `${label} max[${i}]: ${actual.max[i]} vs ${expected.max[i]}`);
    }
  };
  const run = async (program) => {
    const out = await read('a.scad', program);
    const built = compile(out.text);
    assert.ok(built.ok, `${program}\n${out.text}\n${built.diagnostics.map((d) => d.message).join('\n')}`);
    return { ...out, bounds: built.scene.bounds };
  };

  // Issue #252 examples: rotation and non-uniform scale.
  const halfDiag = 5 * Math.SQRT2;
  const rotated = await run('linear_extrude(2) rotate(45) square(10, center=true);');
  assert.match(rotated.text, /<box /);
  near(rotated.bounds, { min: [-halfDiag, 0, -halfDiag], max: [halfDiag, 2, halfDiag] }, 'rotate(45)');

  const scaled = await run('linear_extrude(2) scale([3,1]) square(10);');
  assert.match(scaled.text, /<box /);
  near(scaled.bounds, { min: [0, 0, -10], max: [30, 2, 0] }, 'scale([3,1])');

  // Non-square rotation checks angle direction and axis assignment:
  // [0, 10] x [0, 4] rotated +90 deg around Z becomes [-4, 0] x [0, 10] in OpenSCAD (Z in [-10, 0] in ES3D).
  const turnedRect = await run('linear_extrude(2) rotate(90) square([10,4]);');
  assert.match(turnedRect.text, /<box /);
  near(turnedRect.bounds, { min: [-4, 0, -10], max: [0, 2, 0] }, 'rotate(90) rectangle');

  // Uniform 3D scale before linear_extrude scales the 2D footprint, not the extrusion height.
  const uniform = await run('linear_extrude(2) scale(2) square(10);');
  assert.match(uniform.text, /<box /);
  near(uniform.bounds, { min: [0, 0, -20], max: [20, 2, 0] }, 'scale(2)');

  // Reflection and negative scale keep the exact footprint and stay a box.
  const mirrored = await run('linear_extrude(2) mirror([1,0]) square([10,4]);');
  assert.match(mirrored.text, /<box /);
  near(mirrored.bounds, { min: [-10, 0, -4], max: [0, 2, 0] }, 'mirror([1,0])');

  const negScaled = await run('linear_extrude(2) scale([-3,1]) square(10);');
  assert.match(negScaled.text, /<box /);
  near(negScaled.bounds, { min: [-30, 0, -10], max: [0, 2, 0] }, 'scale([-3,1])');

  // Scale after rotation or multmatrix shear is skewed, so it falls back to <extrude>.
  const skewed = await run('linear_extrude(2) scale([3,1]) rotate(45) square(10, center=true);');
  assert.match(skewed.text, /<extrude /);
  near(skewed.bounds, { min: [-3 * halfDiag, 0, -halfDiag], max: [3 * halfDiag, 2, halfDiag] }, 'scale+rotate skew');

  const sheared = await run('linear_extrude(2) multmatrix([[1,0.5,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]) square(10);');
  assert.match(sheared.text, /<extrude /);
  near(sheared.bounds, { min: [0, 0, -10], max: [15, 2, 0] }, 'multmatrix shear');

  // Plain translation still uses the box shortcut.
  const moved = await run('linear_extrude(2) translate([5,3]) square([10,4]);');
  assert.match(moved.text, /<box /);
  near(moved.bounds, { min: [5, 0, -7], max: [15, 2, -3] }, 'translate');
});

test('SVG: percent and invalid opacity, !important, and the viewBox of a nested svg', () => {
  const svg = (inner, box = 10) => svgToES3D(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}">${inner}</svg>`).text;
  const rect = (attr) => svg(`<rect width="5" height="5" fill="red" ${attr}/>`);
  assert.equal(rect('opacity="50%"'), rect('opacity="0.5"'));
  assert.equal(rect('opacity="junk"'), rect(''));
  assert.equal(svg('<style>.a{fill:red !important}</style><rect class="a" width="5" height="5" style="fill:blue"/>'), rect(''));
  const nested = compile(svg('<svg width="100" height="100" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>', 100));
  const plain = compile(svg('<rect width="100" height="100" fill="red"/>', 100));
  assert.deepEqual(nested.scene.bounds.max.slice(0, 2), plain.scene.bounds.max.slice(0, 2));
});

test('X3D: the XML encoding keeps the material the Classic one keeps, also through USE', async () => {
  const look = '<PhysicalMaterial baseColor="1 0 0" roughness="0.2" metallic="1" transparency="0.5"/>';
  const { text } = await read('a.x3d', `<X3D><Scene><Shape><Appearance DEF="A">${look}</Appearance><Box/></Shape><Transform translation="5 0 0"><Shape><Appearance USE="A"/><Sphere/></Shape></Transform></Scene></X3D>`);
  const { scene, ok } = compile(text);
  assert.ok(ok, text);
  assert.equal(scene.count, 2);
  assert.match(text, /metallic="1"/);
  assert.match(text, /roughness="0.2"/);
  assert.equal(text.match(/<material /g).length, 1);
});

test('X3D: a name that is no ES3D id, or used twice, still gives a valid document', async () => {
  const part = '<Transform DEF="a &amp; b"><Shape><Box/></Shape></Transform>';
  const { text } = await read('a.x3d', `<X3D><Scene>${part}${part}</Scene></X3D>`);
  assert.ok(parse(text).ok, text);
});

test('X3D: the camera looks where the viewpoint is turned', async () => {
  const { text } = await read('a.x3d', '<X3D><Scene><Viewpoint position="0 0 5" orientation="0 1 0 1.5707963"/><Shape><Box/></Shape></Scene></X3D>');
  const [camera] = compile(text).scene.cameras;
  const along = camera.target[0] - camera.position[0];
  assert.ok(along < 0 && Math.abs(camera.target[2] - camera.position[2]) < 1e-3 * Math.abs(along), text);
});

test('X3D: a field that is not a finite number is refused', () => {
  const classicFace = (bad) => `#X3D V4.0 utf8
Shape {
  geometry IndexedFaceSet {
    coord Coordinate { point [ ${bad} 0 0, 1 0 0, 0 1 0, 0 0 1 ] }
    coordIndex [ 1 2 3 -1 ]
  }
}
`;
  const xmlFace = (bad) => `<X3D><Scene><Shape>
<IndexedFaceSet coordIndex="0 1 2 -1">
<Coordinate point="${bad} 0 0 1 0 0 0 1 0"/>
</IndexedFaceSet>
</Shape></Scene></X3D>`;
  for (const bad of ['NaN', 'Infinity']) {
    assert.throws(() => importX3D(classicFace(bad)), /X3D point must be a finite number/, bad);
    assert.throws(() => importX3D(`#X3D V4.0 utf8\nShape { geometry Box { size 3 ${bad} 1 } }\n`), /X3D size must be a finite number/, bad);
    assert.throws(() => importX3D(`#X3D V4.0 utf8\nShape { geometry Box { size ${bad} 1 1 } }\n`), /X3D size must be a finite number/, bad);
    assert.throws(() => importX3D(xmlFace(bad)), /X3D point must be a finite number/, bad);
  }
  const ok = importX3D(classicFace('9'));
  assert.match(ok.text, /positions="9 0 0 1 0 0 0 1 0 0 0 1"/);
  const box = importX3D('#X3D V4.0 utf8\nShape { geometry Box { size 2 3 4 } }\n');
  assert.match(box.text, /size="2 3 4"/);
  const missing = importX3D('#X3D V4.0 utf8\nShape { geometry Box { } }\n');
  assert.match(missing.text, /size="2 2 2"/);
});

test('X3D: a string field may spell NaN or Infinity', () => {
  const classic = importX3D('#X3D V4.0 utf8\nWorldInfo { title "NaN" info [ "Infinity" ] }\nShape { geometry Box { } }\n');
  assert.match(classic.text, /<box size="2 2 2"\/>/);
  const family = importX3D('#X3D V4.0 utf8\nShape { appearance Appearance { fontStyle FontStyle { family "NaN" } } geometry Box { } }\n');
  assert.match(family.text, /<box size="2 2 2"\/>/);
  const xmlTitle = importX3D('<X3D><Scene><WorldInfo title="NaN" info="Infinity"/><Shape><Box/></Shape></Scene></X3D>');
  assert.match(xmlTitle.text, /<box size="2 2 2"\/>/);
  const xmlFamily = importX3D('<X3D><Scene><Shape><Appearance><FontStyle family="NaN"/></Appearance><Box/></Shape></Scene></X3D>');
  assert.match(xmlFamily.text, /<box size="2 2 2"\/>/);
  assert.throws(() => importX3D('#X3D V4.0 utf8\nShape { geometry Sphere { radius NaN } }\n'), /X3D radius must be a finite number/);
  assert.throws(() => importX3D('<X3D><Scene><Shape><Sphere radius="Infinity"/></Shape></Scene></X3D>'), /X3D radius must be a finite number/);
});

test('OBJ: a continued line, and a concave face without triangles outside it', async () => {
  const square = await read('a.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 \\\n 3\n');
  assert.ok(compile(square.text).ok);
  const { text } = await read('a.obj', 'v 0 0 0\nv 4 0 0\nv 1 1 0\nv 0 4 0\nf 1 2 3 4\n');
  const { scene, cache } = compile(text);
  const mesh = cache.mesh(scene.geometries[0], 0);
  const at = (i) => mesh.positions.subarray(i * 3, i * 3 + 2);
  let area = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(mesh.indices[i + k]));
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  const s = scene.matrices[0] * scene.matrices[5];
  assert.ok(Math.abs(area * s - 4) < 1e-3, `area ${area * s}`);
});

test('OBJ: rejects non-finite coordinates and missing face attributes', () => {
  const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\n';
  const invalid = [
    ['vertex coordinate', 'v nope 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n', /OBJ vertex.*finite number/],
    ['texture coordinate', `${vertices}vt NaN 0\nf 1/1 2/1 3/1\n`, /OBJ texture coordinate.*finite number/],
    ['normal coordinate', `${vertices}vn Infinity 0 1\nf 1//1 2//1 3//1\n`, /OBJ normal.*finite number/],
    ['missing texture coordinate', `${vertices}f 1/1 2/1 3/1\n`, /OBJ face references texture coordinate 1/],
    ['missing normal', `${vertices}vn 0 0 1\nf 1//2 2//2 3//2\n`, /OBJ face references normal 2/],
    ['zero texture index', `${vertices}vt 0 0\nf 1/0 2/1 3/1\n`, /OBJ face references texture coordinate 0/],
  ];

  for (const [what, obj, message] of invalid) {
    assert.throws(() => parseOBJ(obj), message, what);
  }
});

test('export notes agree in number', () => {
  const { notes } = exportFormat('<es3d version="1"><box size="1,1,1" radius="0.1"/><box size="2,1,1" radius="0.1"/></es3d>', 'x3dv');
  assert.doesNotMatch(notes.join(' '), /\b(boxs|torusss?|meshs)\b/);
});

test('es3d is the only root element', () => {
  assert.equal(parse('<v3d version="1"><box/></v3d>').ok, false);
  assert.equal(parse('v3d version=1 { box }').ok, false);
});

test('command line: a glTF file cannot read outside its folder, and a stray % is an ordinary name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-'));
  try {
    const gltf = (uri) => JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri, byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 });
    const triangle = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    fs.mkdirSync(path.join(dir, 'model'));
    fs.writeFileSync(path.join(dir, 'secret.bin'), triangle);
    fs.writeFileSync(path.join(dir, 'model', '100%.bin'), triangle);
    fs.writeFileSync(path.join(dir, 'model', 'out.gltf'), gltf('../secret.bin'));
    fs.writeFileSync(path.join(dir, 'model', 'in.gltf'), gltf('100%.bin'));
    const run = (name) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', path.join(dir, 'model', name)], { cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8' });
    assert.notEqual(run('out.gltf').status, 0);
    const inside = run('in.gltf');
    assert.equal(inside.status, 0, inside.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('command line: OpenSCAD import reads nested include/use companions inside its folder and blocks escapes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-scad-inc-'));
  try {
    fs.mkdirSync(path.join(dir, 'proj', 'parts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'secret.scad'), 's = 99;\n');
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'dim.scad'), 's = 4;\n');
    fs.writeFileSync(path.join(dir, 'proj', 'lib.scad'), 'include <parts/dim.scad>\n');
    fs.writeFileSync(path.join(dir, 'proj', 'main.scad'), 'include <lib.scad>\ncube(s);\n');
    fs.writeFileSync(path.join(dir, 'proj', 'escape.scad'), 'include <../secret.scad>\ncube(s);\n');
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'lib.scad'), 'module other() cube(9);\n');
    fs.writeFileSync(path.join(dir, 'proj', 'both.scad'), 'include <lib.scad>\ninclude <parts/lib.scad>\ncube(s); other();\n');
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'helper.scad'), 'module helper() cube(3);\n');
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'used.scad'), 'use <helper.scad>\nhelper();\n');
    fs.writeFileSync(path.join(dir, 'proj', 'nested-use.scad'), 'include <parts/used.scad>\n');
    const stl = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n';
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'gem.stl'), stl);
    fs.writeFileSync(path.join(dir, 'proj', 'parts', 'mesh.scad'), 'import("gem.stl");\n');
    fs.writeFileSync(path.join(dir, 'proj', 'nested-stl.scad'), 'include <parts/mesh.scad>\n');

    const run = (file) =>
      spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', path.join(dir, 'proj', file)], {
        cwd: path.join(import.meta.dirname, '..'),
        encoding: 'utf8',
      });

    const ok = run('main.scad');
    assert.equal(ok.status, 0, ok.stderr);
    const both = run('both.scad');
    assert.equal(both.status, 0, both.stderr);
    assert.match(both.stdout, /size="4 4 4"/, both.stderr);
    assert.match(both.stdout, /size="9 9 9"/, both.stderr);
    const nestedUse = run('nested-use.scad');
    assert.equal(nestedUse.status, 0, nestedUse.stderr);
    assert.match(nestedUse.stdout, /size="3 3 3"/, nestedUse.stderr);
    assert.doesNotMatch(nestedUse.stderr, /Missing included file/);
    const nestedStl = run('nested-stl.scad');
    assert.equal(nestedStl.status, 0, nestedStl.stderr);
    assert.match(nestedStl.stdout, /<mesh\b/, nestedStl.stderr);
    assert.doesNotMatch(nestedStl.stderr, /import\(\) was omitted/);
    assert.match(ok.stdout, /size="4 4 4"/);
    assert.doesNotMatch(ok.stderr, /Missing included file/);

    const esc = run('escape.scad');
    assert.equal(esc.status, 0, esc.stderr);
    assert.doesNotMatch(esc.stdout, /size="99 99 99"/);
    assert.match(esc.stderr, /outside the model's folder/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('command line: OpenSCAD import reads use and STL companions, including file= after other arguments', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-scad-stl-'));
  try {
    const stl = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n';
    fs.writeFileSync(path.join(dir, 'gem.stl'), stl);
    fs.writeFileSync(path.join(dir, 'lib.scad'), 'module part() cube(4);\n');
    fs.writeFileSync(path.join(dir, 'use.scad'), 'use <lib.scad>\npart();\n');
    fs.writeFileSync(path.join(dir, 'plain.scad'), 'import("gem.stl");\n');
    fs.writeFileSync(path.join(dir, 'named.scad'), 'import(convexity=3, file="gem.stl");\n');

    const run = (file) =>
      spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', path.join(dir, file)], {
        cwd: path.join(import.meta.dirname, '..'),
        encoding: 'utf8',
      });

    const used = run('use.scad');
    assert.equal(used.status, 0, used.stderr);
    assert.match(used.stdout, /size="4 4 4"/);
    assert.doesNotMatch(used.stderr, /Missing included file/);

    for (const file of ['plain.scad', 'named.scad']) {
      const imported = run(file);
      assert.equal(imported.status, 0, imported.stderr);
      assert.match(imported.stdout, /<mesh\b/, file);
      assert.doesNotMatch(imported.stderr, /import\(\) was omitted/, file);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('command line: gzipped OpenSCAD import matches unpacked import', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-scad-gz-'));
  try {
    const scad = 'cube(2);\n';
    const plainPath = path.join(dir, 'cube.scad');
    const gzPath = path.join(dir, 'cube.scad.gz');
    fs.writeFileSync(plainPath, scad);
    fs.writeFileSync(gzPath, zlib.gzipSync(scad));
    const run = (file) =>
      spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', file], {
        cwd: path.join(import.meta.dirname, '..'),
        encoding: 'utf8',
      });
    const plain = run(plainPath);
    const gz = run(gzPath);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(gz.status, 0, gz.stderr);
    assert.equal(gz.stdout, plain.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

const quotedObj = 'mtllib "my rock.mtl"\nusemtl red\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const magentaMtl = 'newmtl red\nKd 1 0 1\n';

test('OBJ import chooses the quoted material library over the first companion', async () => {
  const { text } = await importFiles([
    { name: 'rock.obj', bytes: bytes(quotedObj) },
    { name: 'other.mtl', bytes: bytes('newmtl red\nKd 0 1 0\n') },
    { name: 'my rock.mtl', bytes: bytes(magentaMtl) },
  ]);
  assert.match(text, /color="#ff00ff"/);
});

test('OBJ import matches quoted usemtl and newmtl names to their unquoted counterparts', async () => {
  for (const [use, define] of [
    ['"red paint"', 'red paint'],
    ['red paint', "'red paint'"],
    ["'red paint'", '"red paint"'],
    ['red paint', 'red paint'],
  ]) {
    const { text } = await importFiles([
      { name: 'rock.obj', bytes: bytes(quotedObj.replace('usemtl red', `usemtl ${use}`)) },
      { name: 'my rock.mtl', bytes: bytes(magentaMtl.replace('newmtl red', `newmtl ${define}`)) },
    ]);
    assert.match(text, /color="#ff00ff"/, `usemtl ${use} with newmtl ${define}`);
  }
});

const twoMaterials = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nusemtl red\nf 1 2 3\nusemtl blue\nf 2 4 3\n';
const redMtl = 'newmtl red\nKd 1 0 0\n';
const blueMtl = 'newmtl blue\nKd 0 0 1\n';

test('OBJ import reads every named material library regardless of selection order', async () => {
  const red = { name: 'a.mtl', bytes: bytes(redMtl) };
  const blue = { name: 'b.mtl', bytes: bytes(blueMtl) };
  for (const files of [[red, blue], [blue, red]]) {
    const { text } = await importFiles([
      { name: 'mesh.obj', bytes: bytes('mtllib a.mtl b.mtl\n' + twoMaterials) },
      ...files,
    ]);
    assert.match(text, /color="#ff0000"/);
    assert.match(text, /color="#0000ff"/);
  }
});

test('OBJ import keeps available libraries and reports only missing ones', async () => {
  const { text, warnings } = await importFiles([
    { name: 'mesh.obj', bytes: bytes('mtllib "red paint.mtl" missing.mtl\n' + twoMaterials) },
    { name: 'other.mtl', bytes: bytes(blueMtl) },
    { name: 'red paint.mtl', bytes: bytes(redMtl) },
  ]);
  assert.match(text, /color="#ff0000"/);
  assert.doesNotMatch(text, /color="#0000ff"/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /missing\.mtl was not given/);
});

test('command line: OBJ import follows repeated mtllib lines and quoted filenames', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-obj-libraries-'));
  try {
    const file = path.join(dir, 'mesh.obj');
    fs.writeFileSync(file, 'mtllib "red paint.mtl"\r\nmtllib b.mtl\r\n' + twoMaterials);
    fs.writeFileSync(path.join(dir, 'red paint.mtl'), redMtl);
    fs.writeFileSync(path.join(dir, 'b.mtl'), blueMtl);
    const r = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', file], {
      cwd: path.join(import.meta.dirname, '..'),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /color="#ff0000"/);
    assert.match(r.stdout, /color="#0000ff"/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('command line: OBJ import reads a quoted library with a different basename', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-obj-quoted-'));
  try {
    const file = path.join(dir, 'rock.obj');
    fs.writeFileSync(file, quotedObj);
    fs.writeFileSync(path.join(dir, 'my rock.mtl'), magentaMtl);
    const r = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', file], {
      cwd: path.join(import.meta.dirname, '..'),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /color="#ff00ff"/);
    assert.doesNotMatch(r.stderr, /was not given/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('command line: gzipped OBJ import finds companion .mtl with and without mtllib', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-obj-gz-'));
  try {
    const mtl = 'newmtl red\nKd 1 0 0\n';
    const objNoLib = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl red\nf 1 2 3\n';
    const objWithLib = `mtllib cube.mtl\n${objNoLib}`;
    fs.writeFileSync(path.join(dir, 'cube.mtl'), mtl);
    fs.writeFileSync(path.join(dir, 'cube.obj'), objNoLib);
    fs.writeFileSync(path.join(dir, 'cube.obj.gz'), zlib.gzipSync(objNoLib));
    fs.writeFileSync(path.join(dir, 'named.obj.gz'), zlib.gzipSync(objWithLib));
    const run = (file) =>
      spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'import', path.join(dir, file)], {
        cwd: path.join(import.meta.dirname, '..'),
        encoding: 'utf8',
      });
    const plain = run('cube.obj');
    const gzNoLib = run('cube.obj.gz');
    const gzWithLib = run('named.obj.gz');
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(gzNoLib.status, 0, gzNoLib.stderr);
    assert.equal(gzWithLib.status, 0, gzWithLib.stderr);
    assert.match(gzNoLib.stdout, /color="#ff0000"/);
    assert.equal(gzNoLib.stdout, plain.stdout);
    assert.match(gzWithLib.stdout, /color="#ff0000"/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('OpenSCAD: rands, search and division by zero', async () => {
  const programs = {
    'cube(search("c", "abcd")[0]);': 2,
    'cube(len(search("z", "abcd")) + 1);': 1,
    'cube(len(search("a", "abca", 0)[0]));': 2,
    'cube(search(["b"], [["a", 1], ["b", 2]])[0]);': 1,
    'cube(search(7, [[1, 5], [2, 6], [3, 7]], 1, 1)[0]);': 2,
    'cube(1 / 0 > 5 ? 3 : 1);': 3,
    'cube(len(str(-1 / 0)));': 4,
    'cube(atan(1 / 0));': 90,
    'cube(max(1 / 0, 2) == 1 / 0 ? 4 : 1);': 4,
    'r = rands(2, 3, 50); cube(len(r) + (min(r) >= 2 && max(r) < 3 ? 1 : 0));': 51,
    'cube(rands(0, 1, 3, 42) == rands(0, 1, 3, 42) ? 6 : 1);': 6,
    'cube(is_undef(abs("a")) ? 2 : 1);': 2,
  };
  for (const [program, size] of Object.entries(programs)) assert.equal(await cube(program), size, program);
  const { notes } = await read('a.scad', 'cube(rands(1, 2, 1)[0]);');
  assert.ok(notes.some((note) => note.includes('rands()')), notes.join('\n'));
});

test('OpenSCAD: two folders can contain libraries with the same name', async () => {
  const { text, notes } = await importFiles([
    { name: 'main.scad', bytes: bytes('include <a/lib.scad>\ninclude <b/lib.scad>\nalpha(); beta();') },
    { name: 'a/lib.scad', bytes: bytes('include <./parts/size.scad>\nmodule alpha() cube(s);') },
    { name: 'a/parts/size.scad', bytes: bytes('s = 2;') },
    { name: 'b/lib.scad', bytes: bytes('module beta() cube(9);') },
  ]);
  assert.match(text, /size="2 2 2"/, notes.join('\n'));
  assert.match(text, /size="9 9 9"/, notes.join('\n'));
});

test('OpenSCAD: include, use and import stay in the folder of the file that names them', async () => {
  const stl = new TextEncoder().encode('solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n');
  const used = await importFiles([
    { name: 'main.scad', bytes: bytes('include <parts/used.scad>\n') },
    { name: 'parts/used.scad', bytes: bytes('use <helper.scad>\nhelper();') },
    { name: 'parts/helper.scad', bytes: bytes('module helper() cube(3);') },
  ]);
  assert.match(used.text, /size="3 3 3"/, used.notes.join('\n'));
  const imported = await importFiles([
    { name: 'main.scad', bytes: bytes('include <parts/mesh.scad>\n') },
    { name: 'parts/mesh.scad', bytes: bytes('import("gem.stl");') },
    { name: 'parts/gem.stl', bytes: stl },
  ]);
  assert.match(imported.text, /<mesh\b/, imported.notes.join('\n'));
  assert.doesNotMatch(imported.notes.join('\n'), /import\(\) was omitted/);
});

test('OpenSCAD: an included file name may hold spaces and dashes', async () => {
  const files = [
    { name: 'main.scad', bytes: bytes('include <lib/my parts-2 b.scad>\npart();') },
    { name: 'my parts-2 b.scad', bytes: bytes('module part() cube(4);') },
  ];
  const { text, notes } = await importFiles(files);
  assert.match(text, /size="4 4 4"/, notes.join('\n'));
});

test('USD: a stage without metersPerUnit is in centimetres', async () => {
  const { text } = await read('a.usda', '#usda 1.0\ndef Sphere "S" {\n    double radius = 3\n}\n');
  assert.match(text, /unit="cm"/);
});

test('USD: a mesh point or index that is not a finite number is refused', () => {
  const mesh = (points, indices = '1, 2, 3') => `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)
def Mesh "m" {
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [${indices}]
    point3f[] points = [${points}]
}
`;
  const good = '(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)';
  for (const bad of ['nan', 'inf', 'NaN', 'Infinity']) {
    assert.throws(() => importUSD(mesh(`(${bad}, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)`)), /USD mesh "m" has a point that is not a finite number/, bad);
    assert.throws(() => importUSD(mesh(good, `0, ${bad}, 2`)), /USD mesh "m" has a faceVertexIndices value that is not a finite whole number/, bad);
  }
  assert.throws(() => importUSD(mesh(good, '0, 1.5, 2')), /USD mesh "m" has a faceVertexIndices value that is not a finite whole number/);
  const ok = importUSD(mesh(good));
  assert.match(ok.text, /positions="0 0 0 1 0 0 0 1 0 0 0 1"/);
  assert.match(ok.text, /indices="1 2 3"/);
});

test('USD: non-finite shape sizes, transforms, materials and instancer fields are refused', () => {
  const head = '#usda 1.0\n(\n    metersPerUnit = 1\n    upAxis = "Y"\n)\n';
  for (const bad of ['1e400', 'nan', 'inf', 'Infinity']) {
    assert.throws(
      () => importUSD(`${head}def Sphere "S" {\n    double radius = ${bad}\n}\n`),
      /USD prim "S" has a radius value that is not a finite number/,
      `radius=${bad}`,
    );
    assert.throws(
      () => importUSD(`${head}def Sphere "S" {\n    double3 xformOp:translate = (${bad}, 0, 0)\n}\n`),
      /USD prim "S" has a xformOp:translate value that is not a finite number/,
      `translate=${bad}`,
    );
    assert.throws(
      () => importUSD(`${head}def Sphere "S" {\n    float3 xformOp:scale = (1, ${bad}, 1)\n}\n`),
      /USD prim "S" has a xformOp:scale value that is not a finite number/,
      `scale=${bad}`,
    );
    assert.throws(
      () => importUSD(`${head}def Sphere "S" {\n    matrix4d xformOp:transform = ((1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (${bad}, 0, 0, 1))\n}\n`),
      /USD prim "S" has an xformOp:transform value that is not a finite number/,
      `transform=${bad}`,
    );
  }
  const instancer = (extra) => `${head}def Xform "Prototypes" {\n    def Sphere "Proto" {\n        double radius = 1\n    }\n}\ndef PointInstancer "I" {\n    rel prototypes = [</Prototypes/Proto>]\n${extra}\n}\n`;
  assert.throws(
    () => importUSD(instancer('    int[] protoIndices = [0, 0]\n    point3f[] positions = [(0, 0, 0), (nan, 0, 0)]')),
    /USD prim "I" has a positions value that is not a finite number/,
  );
  assert.throws(
    () => importUSD(instancer('    int[] protoIndices = [0]\n    point3f[] positions = [(0, 0, 0)]\n    quath[] orientations = [(1, 0, inf, 0)]')),
    /USD prim "I" has a orientations value that is not a finite number/,
  );
  assert.throws(
    () => importUSD(instancer('    int[] protoIndices = [0]\n    point3f[] positions = [(0, 0, 0)]\n    float3[] scales = [(1, 1e400, 1)]')),
    /USD prim "I" has a scales value that is not a finite number/,
  );
  assert.throws(
    () => importUSD(instancer('    int[] protoIndices = [0, nan]\n    point3f[] positions = [(0, 0, 0), (1, 0, 0)]')),
    /USD prim "I" has a protoIndices value that is not a finite whole number/,
  );
  assert.throws(
    () => importUSD(instancer('    int[] protoIndices = [0.5]\n    point3f[] positions = [(0, 0, 0)]')),
    /USD prim "I" has a protoIndices value that is not a finite whole number/,
  );
  assert.throws(
    () => importUSD(`${head}def Scope "Materials" {\n    def Material "M0" {\n        def Shader "Surface" {\n            color3f inputs:diffuseColor = (nan, 0.5, 0.5)\n        }\n    }\n}\n`),
    /USD prim "M0" has a inputs:diffuseColor value that is not a finite number/,
  );
  assert.throws(
    () => importUSD(`${head}def Scope "Materials" {\n    def Material "M0" {\n        def Shader "Surface" {\n            float inputs:roughness = 1e400\n        }\n    }\n}\n`),
    /USD prim "M0" has a inputs:roughness value that is not a finite number/,
  );
});

test('USD: an empty scalar attribute value is refused while omitted attributes keep defaults', () => {
  assert.throws(
    () => importUSD('#usda 1.0\ndef Cube "c" {\n    double size =\n}\n'),
    /USD prim "c" has a size value that is not a finite number/,
  );
  assert.throws(
    () => importUSD('#usda 1.0\ndef Sphere "s" {\n    double radius =\n}\n'),
    /USD prim "s" has a radius value that is not a finite number/,
  );
  assert.throws(
    () => importUSD('#usda 1.0\ndef Scope "Materials" {\n    def Material "M0" {\n        def Shader "Surface" {\n            float inputs:roughness =\n        }\n    }\n}\n'),
    /USD prim "M0" has a inputs:roughness value that is not a finite number/,
  );
  const explicit = importUSD('#usda 1.0\n(\n    metersPerUnit = 1\n    upAxis = "Y"\n)\ndef Cube "c" {\n    double size = 3\n}\n');
  assert.match(explicit.text, /<box[^>]* size="3 3 3"\/>/);
  const omitted = importUSD('#usda 1.0\n(\n    metersPerUnit = 1\n    upAxis = "Y"\n)\ndef Cube "c" {\n}\n');
  assert.match(omitted.text, /<box[^>]* size="2 2 2"\/>/);
});

test('X3D and USD: a shape with few sides keeps them', async () => {
  const doc = '<es3d version="1"><cylinder radius="1" height="1" segments="6"/><sphere radius="1" segments="48" position="4 0 0"/></es3d>';
  for (const format of ['x3dv', 'usda']) {
    const written = exportFormat(doc, format);
    const { text } = await importFiles([{ name: written.files[0].name, bytes: bytes(written.files[0].data) }]);
    assert.match(text, /<mesh /, format);
    assert.doesNotMatch(text, /<cylinder /, format);
    assert.match(text, /<sphere /, format);
    assert.ok(written.notes.some((note) => note.includes('with flat sides')), written.notes.join('\n'));
  }
});

test('glTF: a sparse accessor replaces the elements it names', async () => {
  const buffer = Buffer.alloc(36 + 4 + 12);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => buffer.writeFloatLE(v, i * 4));
  buffer.writeUInt16LE(1, 36);
  [5, 0, 0].forEach((v, i) => buffer.writeFloatLE(v, 40 + i * 4));
  const position = {
    bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
    sparse: { count: 1, indices: { bufferView: 1, componentType: 5123 }, values: { bufferView: 2 } },
  };
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [position],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 2 },
      { buffer: 0, byteOffset: 40, byteLength: 12 },
    ],
    buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${buffer.toString('base64')}` }],
  };
  const { text } = await read('a.gltf', JSON.stringify(gltf));
  assert.match(text, /positions="0 0 0 5 0 0 0 1 0"/);
});

test('Packed glTF: a shape that starts at size 0 can grow', async () => {
  const { exportPackedGLB } = await import('../src/io/gltf-pack.js');
  const { MeshoptDecoder } = await import('meshoptimizer');
  await MeshoptDecoder.ready;
  const grow = '<animate attr="scale" from="0 0 0" to="1 1 1" dur="2s"/>';
  const sources = [
    `<es3d version="1"><sphere radius="1" position="3 0 0">${grow}</sphere></es3d>`,
    `<es3d version="1"><scatter count="4" seed="1" area="5 5"><sphere radius="1">${grow}</sphere></scatter></es3d>`,
  ];
  for (const source of sources) {
    const bytes = await exportPackedGLB(source);
    const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
    const node = json.nodes.find((x) => x.extensions && x.extensions.EXT_mesh_gpu_instancing);
    const accessor = json.accessors[node.extensions.EXT_mesh_gpu_instancing.attributes.SCALE];
    const view = json.bufferViews[accessor.bufferView].extensions.EXT_meshopt_compression;
    const start = 20 + bytes.readUInt32LE(12) + 8 + view.byteOffset;
    const scales = new Float32Array(accessor.count * 3);
    MeshoptDecoder.decodeGltfBuffer(new Uint8Array(scales.buffer), view.count, view.byteStride, bytes.subarray(start, start + view.byteLength), view.mode);
    assert.equal(json.meshes[node.mesh].weights[0], -1);
    assert.ok(scales.every((v) => v > 0.99), `instances are baked at ${scales}`);
  }
});

test('X3D: a millimetre scene exported to X3D comes back in millimetres', async () => {
  const src = '<es3d version="1" unit="mm"><box size="10 10 10"/></es3d>';
  const { files } = exportFormat(src, 'x3dv');
  assert.match(files[0].data, /UNIT length Millimeters 0\.001/);
  const back = await read('scene.x3dv', files[0].data);
  assert.match(back.text, /<es3d version="1" unit="mm">/);
  assert.match(back.text, /<box [^>]*size="10 10 10"/);
  assert.ok(back.notes.some((note) => /Millimeters/.test(note)), back.notes.join('\n'));
  const xml = await read('scene.x3d', '<?xml version="1.0"?><X3D><head><unit category="length" name="Millimeters" conversionFactor="0.001"/></head><Scene><Shape><Box size="10 10 10"/></Shape></Scene></X3D>');
  assert.match(xml.text, /<es3d version="1" unit="mm">/);
});

/** Bounds of the one imported shape, Classic and XML alike. */
async function x3dBounds(name, text) {
  const { text: es3d } = await read(name, text);
  const scene = compile(es3d);
  assert.ok(scene.ok, `${es3d}\n${scene.diagnostics.map((d) => d.message).join('\n')}`);
  return scene.scene.bounds;
}

function nearBounds(got, min, max) {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(got.min[i] - min[i]) < 1e-4, `min ${got.min} != ${min}`);
    assert.ok(Math.abs(got.max[i] - max[i]) < 1e-4, `max ${got.max} != ${max}`);
  }
}

test('X3D: Transform center is the point rotation turns about', async () => {
  const classic = '#X3D V4.0 utf8\nTransform { center 1 0 0 rotation 0 0 1 1.5707963 children [ Shape { geometry Box { } } ] }\n';
  const xml = '<X3D><Scene><Transform center="1 0 0" rotation="0 0 1 1.5707963"><Shape><Box/></Shape></Transform></Scene></X3D>';
  // Same placement as translate(1,0,0) rotateZ(90) translate(-1,0,0).
  nearBounds(await x3dBounds('center.x3dv', classic), [0, -2, -1], [2, 0, 1]);
  nearBounds(await x3dBounds('center.x3d', xml), [0, -2, -1], [2, 0, 1]);
});

test('X3D: scaleOrientation turns the axes that scale uses', async () => {
  const classic = '#X3D V4.0 utf8\nTransform { scale 2 1 1 scaleOrientation 0 0 1 0.785398 children [ Shape { geometry Box { } } ] }\n';
  const xml = '<X3D><Scene><Transform scale="2 1 1" scaleOrientation="0 0 1 0.785398"><Shape><Box/></Shape></Transform></Scene></X3D>';
  // Same placement as rotateZ(45) scale(2,1,1) rotateZ(-45).
  nearBounds(await x3dBounds('orient.x3dv', classic), [-2, -2, -1], [2, 2, 1]);
  nearBounds(await x3dBounds('orient.x3d', xml), [-2, -2, -1], [2, 2, 1]);
});
