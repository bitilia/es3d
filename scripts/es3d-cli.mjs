#!/usr/bin/env node
// es3d: the command line of the reference implementation.
//
//   npm run es3d -- validate scene.es3d
//   npm run es3d -- fmt scene.es3d -o pretty.es3d
//   npm run es3d -- stats scene.es3d
//   npm run es3d -- glb scene.es3d -o scene.glb
//   npm run es3d -- import drawing.svg -o drawing.es3d
//
// Run it without arguments for every command. "-" reads stdin; text goes to stdout
// without -o. Binary output and OBJ (which writes a .mtl beside the file) need -o.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parse, detectSyntax, formatDiagnostics } from '../src/format/parse.js';
import { serialize } from '../src/format/serializer.js';
import { compile, generateGeometry, elementDiagnostic } from '../src/pipeline.js';
import { exportOBJ, materialLibraryNames } from '../src/io/obj.js';
import { exportSTL } from '../src/io/stl.js';
import { exportSTEP } from '../src/io/step.js';
import { decodedUri, exportGLB } from '../src/io/gltf.js';
import { detectKind, importFiles, exportFormat } from '../src/io/convert.js';
import { exportableInstances } from '../src/io/external-scene.js';
import { optimize, expandProcedural } from '../src/optimize/optimizer.js';

const HELP = `es3d <command> [options] <input>

Commands
  validate   parse, validate, build the scene and its meshes; print diagnostics (exit 1 on errors).
             Repeated warnings are grouped; --json lists every one
  fmt        pretty-print, keeping the syntax (markup, compact or JSON)
  minify     minified markup (short attribute aliases, no comments)
  compact    convert to the compact syntax           (--min for one line)
  markup     convert to the markup syntax            (--min for minified)
  json       convert to the JsonML form              (--pretty for indentation)
  optimize   run the optimizer and print its report to stderr
  expand     replace <repeat>/<scatter> with explicit elements, keeping the input syntax
  obj        export Wavefront OBJ and .mtl; needs -o (--lod <0-3>)
  glb        export glTF binary                     (--lod <0-3>, --instancing, --quantize, --pack)
  stl        export STL for 3D printing, Z-up        (--lod <0-3>, --ascii)
  step       export tessellated STEP (AP242), Z-up  (--lod <0-3>)
  x3d        export X3D Classic (.x3dv)            (--lod <0-3>, --flatten)
  usd        export USD ASCII (.usda)              (--lod <0-3>, --flatten)
  scad       export an OpenSCAD program            (--lod <0-3>, --flatten)
  js         export a three.js module              (--lod <0-3>, --flatten)
  import     convert ES3D (.es3d, .json), SVG, OBJ (+MTL), STL, STEP, glTF, X3D, USDA or OpenSCAD to ES3D:
             SVG shapes are extruded (--size, --depth, --bevel, --flat, --no-strokes, --plate),
             STEP solids become ES3D shapes (boxes, extrusions, revolves, paths; free-form faces a mesh),
             meshes become <mesh> elements (--precision, --smooth, --up y for Y-up STL or STEP),
             OpenSCAD programs become shapes (difference and intersection are kept and noted, not evaluated)
  stats      sizes, element / instance / triangle counts and pipeline timings

Options
  -o, --out <file>   output file (default: stdout for text)
  --precision <n>    round numbers to n decimals when writing text
  --lod <n>          level of detail for mesh export (default 0 = finest)
  --flatten          x3d, usd, scad, js: write triangles instead of primitives
  --instancing       glb: write repeated shapes with EXT_mesh_gpu_instancing
  --quantize         glb: write KHR_mesh_quantization (int16 positions; lossy)
  --pack             glb: the packed demo file (instanced, quantized, meshopt, WebP
                     textures, MSFT_lod, lights, cameras, animation). Needs the
                     optional packages meshoptimizer and sharp; ignores --lod
  --min / --pretty   force minified / pretty output
  --json             validate/stats: machine readable output
  --ascii            STL: write ASCII instead of binary
  --size <n>         import SVG: length of the drawing's longer side (default 10)
  --depth <percent>  import SVG: extrusion depth in % of the size (default 4)
  --bevel <percent>  import SVG: rounded edge radius in % of the size (default 0)
  --flat             import SVG: flat shapes instead of extrusions
  --no-strokes       import SVG: ignore strokes
  --plate            import SVG: add a backing plate
  --smooth <deg>     import meshes: crease angle for computed normals (default 30)
  --up <z|y>         import STL and STEP: the file's up axis (default z)
  -h, --help         this text`;

/** Options that take no value. */
const FLAGS = {
  '-h': (o) => { o.help = true; },
  '--help': (o) => { o.help = true; },
  '--instancing': (o) => { o.instancing = true; },
  '--quantize': (o) => { o.quantize = true; },
  '--pack': (o) => { o.pack = true; },
  '--min': (o) => { o.min = true; },
  '--pretty': (o) => { o.pretty = true; },
  '--json': (o) => { o.json = true; },
  '--ascii': (o) => { o.ascii = true; },
  '--flatten': (o) => { o.flatten = true; },
  '--flat': (o) => { o.svg.depth = 0; },
  '--no-strokes': (o) => { o.svg.strokes = false; },
  '--plate': (o) => { o.svg.base = true; },
};

/** Options with a value; `value` is the next argument and `number(...)` reads it as a checked number. */
const VALUED = {
  '-o': (o, { value }) => { o.out = value; },
  '--out': (o, { value }) => { o.out = value; },
  '--precision': (o, { number }) => { o.precision = number(0, 20, true); },
  '--lod': (o, { number }) => { o.lod = number(0, 3, true); },
  '--size': (o, { number }) => { o.svg.size = number(Number.MIN_VALUE); },
  '--depth': (o, { number }) => { o.svg.depth = number(0) / 100; },
  '--bevel': (o, { number }) => { o.svg.bevel = number(0) / 100; },
  '--smooth': (o, { number }) => { o.mesh.smooth = number(0, 180); },
  '--up': (o, { value }) => {
    const up = value.toLowerCase();
    if (up !== 'y' && up !== 'z') fail(`--up needs y or z, not '${up}'`);
    o.stl.up = up;
  },
};

/** A number option: a typo fails instead of silently becoming NaN (and being ignored). */
function checkedNumber(option, s, min = -Infinity, max = Infinity, integer = false) {
  const n = Number(s);
  if (s.trim() === '' || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    fail(`${option} needs ${integer ? 'an integer' : 'a number'}${min > -Infinity ? ` from ${min}` : ''}${max < Infinity ? ` to ${max}` : ''}, not '${s}'`);
  }
  return n;
}

function parseArgs(argv) {
  const o = { cmd: null, input: null, out: null, precision: null, lod: 0, instancing: false, quantize: false, pack: false, min: false, pretty: false, json: false, ascii: false, flatten: false, svg: {}, mesh: {}, stl: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (Object.hasOwn(FLAGS, a)) FLAGS[a](o);
    else if (Object.hasOwn(VALUED, a)) {
      if (i + 1 >= argv.length) fail(`${a} needs a value`);
      const value = argv[++i];
      VALUED[a](o, { value, number: (...limits) => checkedNumber(a, value, ...limits) });
    } else if (a.startsWith('-') && a !== '-') fail(`unknown option ${a}`);
    else if (!o.cmd) o.cmd = a;
    else if (!o.input) o.input = a;
    else fail(`unexpected argument ${a}`);
  }
  return o;
}

function fail(msg, code = 2) {
  process.stderr.write(`es3d: ${msg}\n`);
  process.exit(code);
}

function readInput(file) {
  let bytes;
  try {
    bytes = file === '-' ? fs.readFileSync(0) : fs.readFileSync(file);
  } catch (e) {
    fail(`cannot read ${file}: ${e.code === 'ENOENT' ? 'no such file' : e.message}`);
  }
  const gzipped = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (gzipped) {
    try {
      bytes = zlib.gunzipSync(bytes);
    } catch (e) {
      fail(`cannot unpack ${file}: ${e.message}`, 1);
    }
  }
  return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), gzipped };
}

function unpackedName(name) {
  if (/\.svgz$/i.test(name)) return name.replace(/\.svgz$/i, '.svg');
  if (/\.gz$/i.test(name)) return name.slice(0, -3);
  return name;
}

/** ES3D input as text (markup, compact or JSON). */
function es3dInput(bytes) {
  return new TextDecoder('utf-8').decode(bytes);
}

function write(opts, data) {
  if (opts.out) {
    fs.writeFileSync(opts.out, data);
    const n = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    process.stderr.write(`wrote ${opts.out} (${n.toLocaleString('en-US')} bytes)\n`);
  } else if (typeof data === 'string') {
    process.stdout.write(data.endsWith('\n') ? data : data + '\n');
  } else {
    fail('binary output needs -o <file>');
  }
}

function report(doc) {
  return formatDiagnostics(doc);
}

/** Parse and validate, or exit with the diagnostics. */
function parsed(input) {
  const doc = parse(input);
  if (!doc.ok) {
    process.stderr.write(report(doc) + '\n');
    process.exit(1);
  }
  const warnings = formatDiagnostics(doc.warnings || [], doc.lineIndex);
  if (warnings) process.stderr.write(warnings + '\n\n');
  return doc;
}

/** Generate LOD 0 meshes and add their diagnostics to a compile result. */
function withGeometry(r) {
  if (!r.scene || !r.cache) return r;
  generateGeometry(r, 0);
  const extra = r.cache.takeDiagnostics().map((d) => elementDiagnostic(r.doc, d));
  if (!extra.length) return r;
  const diagnostics = [...r.diagnostics, ...extra];
  return { ...r, diagnostics, ok: diagnostics.every((d) => d.severity !== 'error') };
}

function diagnosticsJSON(r) {
  return JSON.stringify({ ok: r.ok, diagnostics: r.diagnostics.map((d) => d.toJSON()) }, null, 2);
}

function compiled(input, json = false) {
  const r = withGeometry(compile(input));
  if (!r.ok && !json) {
    process.stderr.write(formatDiagnostics(r) + '\n');
    process.exit(1);
  }
  return r;
}

/** External buffers of a .gltf file, read from next to it. */
function gltfCompanions(gltfPath, bytes) {
  if (gltfPath === '-') return [];
  let json;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return [];
  }
  const out = [];
  for (const b of json.buffers || []) {
    if (!b.uri || b.uri.startsWith('data:')) continue;
    const name = decodedUri(b.uri);
    const dir = path.resolve(path.dirname(gltfPath));
    const file = path.resolve(dir, name);
    // a model may only name files in its own folder
    const inside = path.relative(dir, file);
    if (inside.startsWith('..') || path.isAbsolute(inside)) {
      process.stderr.write(`warning: buffer ${b.uri} is outside the model's folder and was not read\n`);
      continue;
    }
    if (fs.existsSync(file)) out.push({ name, bytes: new Uint8Array(fs.readFileSync(file)) });
  }
  return out;
}

const sizes = (data) => {
  const b = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return { raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length, brotli: zlib.brotliCompressSync(b).length };
};

function stats(input, opts) {
  const t0 = performance.now();
  const r = compiled(input, opts.json);
  if (!r.ok) {
    process.exitCode = 1;
    return diagnosticsJSON(r);
  }
  const t1 = performance.now();
  const meshOf = (e, l) => r.cache.mesh(e, l);
  const lods = [0, 1, 2, 3].map((lod) => {
    let tris = 0;
    for (const i of exportableInstances(r.scene)) {
      const e = r.scene.geometries[r.scene.geom[i]];
      const m = meshOf(e, Math.min(lod, e.lods - 1));
      if (m.kind === 'triangles') tris += m.primitiveCount;
    }
    return tris;
  });
  const t2 = performance.now();
  const elements = new Map();
  for (const el of r.doc.byUid.values()) elements.set(el.name, (elements.get(el.name) || 0) + 1);
  const out = {
    syntax: r.doc.syntax,
    size: sizes(input),
    elements: Object.fromEntries([...elements].sort((a, b) => b[1] - a[1])),
    instances: r.scene.count,
    uniqueGeometries: r.scene.geometries.length,
    materials: r.scene.materials.length,
    lights: r.scene.lights.length,
    cameras: r.scene.cameras.length,
    trianglesPerLod: lods,
    bounds: r.scene.bounds,
    // single cold run (includes JIT warm-up); see npm run bench for steady-state figures
    timingsMs: { parse: r.timings.parse, build: r.timings.build, flatten: r.timings.flatten, total: t1 - t0, geometryAllLods: t2 - t1 },
    diagnostics: r.diagnostics.length,
  };
  if (opts.json) return JSON.stringify(out, null, 2);
  const kb = (n) => (n < 1e4 ? `${n} B` : n < 1e7 ? `${(n / 1e3).toFixed(1)} kB` : `${(n / 1e6).toFixed(2)} MB`);
  const f = (n) => n.toLocaleString('en-US');
  const b = out.bounds;
  return [
    `syntax        ${out.syntax}`,
    `size          ${kb(out.size.raw)} (gzip ${kb(out.size.gzip)}, brotli ${kb(out.size.brotli)})`,
    `elements      ${Object.entries(out.elements).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `instances     ${f(out.instances)} from ${f(out.uniqueGeometries)} unique geometries, ${out.materials} materials, ${out.lights} lights, ${out.cameras} cameras`,
    `triangles     ${lods.map((t, i) => `LOD${i} ${f(t)}`).join('  ')}`,
    `bounds        [${b.min.map((v) => +v.toFixed(3)).join(', ')}] .. [${b.max.map((v) => +v.toFixed(3)).join(', ')}]`,
    `timings       (cold) parse ${out.timingsMs.parse.toFixed(2)} ms, build ${out.timingsMs.build.toFixed(2)} ms, flatten ${out.timingsMs.flatten.toFixed(2)} ms, meshes (all LODs) ${out.timingsMs.geometryAllLods.toFixed(1)} ms`,
    `diagnostics   ${out.diagnostics}`,
  ].join('\n');
}

/** Run a conversion step; its error message ends the program. */
async function orFail(work, describe = (e) => e.message) {
  try {
    return await work();
  } catch (e) {
    return fail(describe(e), 1);
  }
}

const meshReader = (r) => (e, l) => r.cache.mesh(e, Math.min(l, e.lods - 1));
/** Base name of the output file without its extension. */
const outName = (opts, ext, fallback) => (opts.out ? path.basename(opts.out).replace(ext, '') : fallback);

/** Write the document again as text in another syntax. */
function rewrite(opts, text, syntax, pretty) {
  write(opts, serialize(parsed(text), { syntax, pretty, precision: textPrecision(opts) }));
}

function validateCommand(opts, text) {
  const r = withGeometry(compile(text));
  const errors = r.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = r.diagnostics.length - errors;
  if (opts.json) console.log(diagnosticsJSON(r));
  else {
    const found = formatDiagnostics(r);
    if (found) process.stderr.write(found + '\n\n');
    console.log(`${opts.input}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}${errors ? '' : `, ${r.scene.count.toLocaleString('en-US')} instance${r.scene.count === 1 ? '' : 's'}`}`);
  }
  // not process.exit: output going into a pipe may still be on its way
  process.exitCode = errors ? 1 : 0;
}

function textPrecision(opts) {
  return Number.isFinite(opts.precision) ? opts.precision : null;
}

function optimizeCommand(opts, text) {
  const out = optimize(parsed(text), { precision: textPrecision(opts) });
  for (const p of out.report) process.stderr.write(`${p.pass}: ${p.detail}\n`);
  write(opts, out.text);
}

function objCommand(opts, text) {
  if (!opts.out) fail('OBJ needs -o <file> (the .mtl is written next to it)');
  const r = compiled(text);
  const o = exportOBJ(r.scene, meshReader(r), { lod: opts.lod, name: outName(opts, /\.obj$/i, 'scene') });
  write(opts, o.obj);
  const mtl = opts.out.replace(/\.obj$/i, '') + '.mtl';
  fs.writeFileSync(mtl, o.mtl);
  process.stderr.write(`wrote ${mtl}\n${o.vertices.toLocaleString('en-US')} vertices, ${o.triangles.toLocaleString('en-US')} triangles\n`);
}

async function packedGlb(opts, text) {
  compiled(text);
  const { exportPackedGLB } = await orFail(
    () => import('../src/io/gltf-pack.js'),
    (e) => `glb --pack needs the optional packages meshoptimizer and sharp (npm install meshoptimizer sharp): ${e.message}`,
  );
  const stdin = opts.input === '-';
  const baseDir = stdin ? '' : path.dirname(path.resolve(opts.input));
  const sourceName = stdin ? 'stdin' : `${path.basename(path.dirname(opts.input))}/${path.basename(opts.input)}`;
  return orFail(() => exportPackedGLB(text, { baseDir, sourceName }));
}

async function glbCommand(opts, text) {
  if (opts.pack) {
    write(opts, await packedGlb(opts, text));
    return;
  }
  const r = compiled(text);
  write(opts, exportGLB(r.scene, meshReader(r), { lod: opts.lod, instancing: opts.instancing, quantize: opts.quantize }));
}

async function stlCommand(opts, text) {
  if (!opts.ascii && !opts.out) fail('binary STL needs -o <file> (or use --ascii)');
  const r = compiled(text);
  const out = await orFail(() => exportSTL(r.scene, meshReader(r), { lod: opts.lod, binary: !opts.ascii, name: outName(opts, /\.stl$/i, 'es3d') }));
  write(opts, out.data);
  process.stderr.write(`${out.triangles.toLocaleString('en-US')} triangles\n`);
}

async function stepCommand(opts, text) {
  const r = compiled(text);
  const name = outName(opts, /\.stp$/i, 'es3d').replace(/\.step$/i, '');
  const out = await orFail(() => exportSTEP(r.scene, meshReader(r), { lod: opts.lod, name }));
  write(opts, out.data);
  process.stderr.write(`${out.triangles.toLocaleString('en-US')} triangles\n`);
}

/** x3d, usd, scad and js: the formats that keep the scene's structure. */
const structured = (format) => async (opts, text) => {
  const r = compiled(text);
  const baseName = outName(opts, /\.[^.]+$/, 'scene');
  const out = await orFail(() => exportFormat(text, format, { baseName, lod: opts.lod, compiled: r, structure: opts.flatten ? 'flatten' : 'keep' }));
  write(opts, out.files[0].data);
  for (const note of out.notes || []) process.stderr.write(`${note}\n`);
};

/** The STL path named by an OpenSCAD `import()` call, positional or `file=`. */
function scadImportFile(args) {
  const named = /\bfile\s*=\s*["']([^"'\r\n]+)["']/.exec(args);
  if (named) return named[1].trim();
  const first = /^\s*["']([^"'\r\n]+)["']/.exec(args);
  return first ? first[1].trim() : '';
}

/** Companion files (`include`, `use`, and STL `import()`) read beside an OpenSCAD program. */
function scadCompanions(scadPath, bytes) {
  if (scadPath === '-') return [];
  const rootDir = path.resolve(path.dirname(scadPath));
  const out = [];
  const visited = new Set([path.resolve(scadPath)]);
  const queue = [{ file: path.resolve(scadPath), text: new TextDecoder().decode(bytes) }];
  const refPatterns = [
    { rx: /\b(?:include|use)\s*<([^>\r\n]+)>/g, file: (m) => m[1].trim() },
    { rx: /\bimport\s*\(([^)]*)\)/g, file: (m) => scadImportFile(m[1]) },
  ];
  while (queue.length) {
    const cur = queue.shift();
    const curDir = path.dirname(cur.file);
    for (const { rx, file } of refPatterns) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(cur.text))) {
        const raw = file(m);
        if (!raw) continue;
        const resolved = path.resolve(curDir, raw);
        const inside = path.relative(rootDir, resolved);
        if (inside.startsWith('..') || path.isAbsolute(inside)) {
          process.stderr.write(`warning: companion ${raw} is outside the model's folder and was not read\n`);
          continue;
        }
        if (visited.has(resolved) || !fs.existsSync(resolved)) continue;
        visited.add(resolved);
        const fileBytes = new Uint8Array(fs.readFileSync(resolved));
        out.push({ name: inside, bytes: fileBytes });
        if (/\.scad$/i.test(resolved)) {
          queue.push({ file: resolved, text: new TextDecoder().decode(fileBytes) });
        }
      }
    }
  }
  return out;
}

/** The files that an OBJ, glTF, or OpenSCAD file refers to, read from next to it. */
function companionsOf(input, name, bytes) {
  const kind = detectKind(name, bytes);
  if (kind === 'gltf') return gltfCompanions(input, bytes);
  if (kind === 'scad') return scadCompanions(input, bytes);
  if (kind !== 'obj' || input === '-') return [];
  const text = new TextDecoder().decode(bytes);
  const names = materialLibraryNames(text);
  const dir = path.resolve(path.dirname(input));
  const files = [];
  for (const library of names) {
    const file = path.resolve(dir, library);
    const inside = path.relative(dir, file);
    if (inside.startsWith('..') || path.isAbsolute(inside) || !fs.existsSync(file)) continue;
    files.push({ name: library.split(/[\\/]/).pop(), bytes: new Uint8Array(fs.readFileSync(file)) });
  }
  if (!files.length) {
    const fallback = name.replace(/\.obj$/i, '') + '.mtl';
    const file = path.join(dir, fallback);
    if (fs.existsSync(file)) files.push({ name: fallback, bytes: new Uint8Array(fs.readFileSync(file)) });
  }
  return files;
}

async function importCommand(opts, bytes, gzipped = false) {
  const rawName = opts.input === '-' ? 'stdin' : path.basename(opts.input);
  const name = gzipped ? unpackedName(rawName) : rawName;
  const files = [{ name, bytes }, ...companionsOf(opts.input, name, bytes)];
  const mesh = { ...opts.mesh };
  if (Number.isFinite(opts.precision)) mesh.precision = opts.precision;
  const r = await orFail(() => importFiles(files, { svg: opts.svg, mesh, stl: opts.stl }));
  for (const n of r.notes) process.stderr.write(`${n}\n`);
  for (const w of r.warnings) process.stderr.write(`warning: ${w}\n`);
  write(opts, r.text);
}

/** Commands that read an ES3D document; `import` reads other files and gets the bytes. */
const COMMANDS = {
  validate: validateCommand,
  fmt(opts, text) {
    // keep the input's syntax: markup, compact or JSON
    const detected = detectSyntax(text);
    rewrite(opts, text, detected === 'compact' || detected === 'json' ? detected : 'xml', !opts.min);
  },
  minify: (opts, text) => rewrite(opts, text, 'xml', false),
  compact: (opts, text) => rewrite(opts, text, 'compact', !opts.min),
  markup: (opts, text) => rewrite(opts, text, 'xml', !opts.min),
  xml: (opts, text) => rewrite(opts, text, 'xml', !opts.min),
  json: (opts, text) => rewrite(opts, text, 'json', opts.pretty),
  optimize: optimizeCommand,
  expand: (opts, text) => write(opts, expandProcedural(parsed(text), { precision: textPrecision(opts) })),
  obj: objCommand,
  glb: glbCommand,
  stl: stlCommand,
  step: stepCommand,
  x3d: structured('x3dv'),
  usd: structured('usda'),
  scad: structured('scad'),
  js: structured('js'),
  stats: (opts, text) => console.log(stats(text, opts)),
};

async function main() {
  // output piped into head & co.: stop quietly when the reader goes away
  process.stdout.on('error', (e) => {
    if (e.code === 'EPIPE') process.exit(0);
    throw e;
  });
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.cmd) {
    console.log(HELP);
    process.exit(opts.cmd || opts.help ? 0 : 2);
  }
  const importing = opts.cmd === 'import';
  if (!importing && !Object.hasOwn(COMMANDS, opts.cmd)) fail(`unknown command '${opts.cmd}' (try --help)`);
  if (!opts.input) fail(`${opts.cmd}: missing input file (use - for stdin)`);
  const { bytes, gzipped } = readInput(opts.input);
  if (importing) await importCommand(opts, bytes, gzipped);
  else await COMMANDS[opts.cmd](opts, es3dInput(bytes));
}

main().catch((e) => fail(e.stack || e.message, 1));
