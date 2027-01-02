// File conversion to and from ES3D, for the website, the command line and Node.
//
//   const r = await importFiles([{ name: 'logo.svg', bytes }]);   // → ES3D markup in r.text
//   const out = exportFormat(r.text, 'glb', { baseName: 'logo' });  // → { files: [{ name, data, mime }] }

import { isGzip, unpackGzip } from './compression.js';
import { parse } from '../format/parse.js';
import { serialize } from '../format/serializer.js';
import { isGLB, glbToScene, gltfToScene, exportGLB } from './gltf.js';
import { objToScene, exportOBJ, materialLibraryNames } from './obj.js';
import { isBinarySTL, isAsciiSTL, stlToScene, exportSTL } from './stl.js';
import { parseSTEP, isSTEP, stepToScene, exportSTEP } from './step.js';
import { stepToExact } from './step-exact.js';
import { svgToES3D } from './svg-import.js';
import { sceneToMeshDocument } from './mesh-import.js';
import { compile } from '../pipeline.js';
import { exportableInstances } from './external-scene.js';
import { buildExportModel } from './export-model.js';
import { exportX3D, importX3D } from './x3d.js';
import { exportUSD, importUSD } from './usd.js';
import { exportOpenSCAD } from './openscad.js';
import { importOpenSCAD } from './openscad-import.js';
import { exportThree } from './threejs.js';

/** OBJ and STL repeat every copy's triangles; beyond this the file gets too large for a browser tab. */
const OBJ_TRIANGLE_LIMIT = 4e6;

export const INPUT_KINDS = {
  es3d: 'ES3D text',
  svg: 'SVG drawing',
  obj: 'Wavefront OBJ',
  stl: 'STL',
  gltf: 'glTF (JSON)',
  glb: 'glTF binary (GLB)',
  step: 'STEP',
  x3dv: 'X3D Classic',
  x3d: 'X3D XML',
  usda: 'USD ASCII',
  usdc: 'USD crate',
  usdz: 'USDZ',
  scad: 'OpenSCAD',
};

export const OUTPUT_FORMATS = {
  es3d: { label: 'ES3D markup (.es3d)', ext: '.es3d', mime: 'model/vnd.es3d', text: true },
  'es3d-min': { label: 'ES3D markup, minified (.es3d)', ext: '.es3d', mime: 'model/vnd.es3d', text: true },
  'es3d-compact': { label: 'ES3D compact syntax (.es3d)', ext: '.es3d', mime: 'model/vnd.es3d', text: true },
  json: { label: 'ES3D JSON (.es3d.json)', ext: '.es3d.json', mime: 'application/json', text: true },
  glb: { label: 'glTF binary (.glb)', ext: '.glb', mime: 'model/gltf-binary' },
  obj: { label: 'Wavefront OBJ + MTL (.obj)', ext: '.obj', mime: 'model/obj', text: true },
  stl: { label: 'STL for 3D printing (.stl)', ext: '.stl', mime: 'model/stl' },
  step: { label: 'STEP, tessellated (.step)', ext: '.step', mime: 'model/step', text: true },
  x3dv: { label: 'X3D Classic (.x3dv)', ext: '.x3dv', mime: 'model/x3d+vrml', text: true },
  usda: { label: 'USD ASCII (.usda)', ext: '.usda', mime: 'model/vnd.usda', text: true },
  scad: { label: 'OpenSCAD (.scad)', ext: '.scad', mime: 'text/x-openscad', text: true },
  js: { label: 'three.js module (.js)', ext: '.js', mime: 'text/javascript', text: true },
};

/** Files that only accompany a main file (OBJ materials, glTF buffers and textures). */
const COMPANION = /\.(mtl|bin|png|jpe?g|webp|gif|ktx2|dds|tga|bmp)$/i;
const SCAD = /\.scad$/i;

const fileKey = (name) => String(name || '').replace(/\\/g, '/').replace(/^\.\//, '');
const baseName = (name) => {
  const key = fileKey(name);
  return key.slice(key.lastIndexOf('/') + 1);
};

/** Names a .scad file asks for with include, use or import(). */
function scadRefs(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');
  const refs = [];
  for (const m of src.matchAll(/\b(?:include|use)\s*<([^>]+)>/g)) refs.push(m[1].trim());
  for (const m of src.matchAll(/\bimport\s*\(([^)]*)\)/g)) {
    const named = /\bfile\s*=\s*(['"])(.*?)\1/.exec(m[1]);
    const first = named || /(['"])(.*?)\1/.exec(m[1]);
    if (first) refs.push(first[2]);
  }
  return refs;
}

function namesFile(file, refs) {
  const key = fileKey(file.name);
  const base = baseName(key);
  return refs.some((ref) => {
    const want = fileKey(ref);
    return key === want || base === baseName(want) || key.endsWith('/' + want);
  });
}

/**
 * The document among files given together: skip companions, and when several
 * OpenSCAD files are present take the program that the others do not name.
 * File order does not decide that. If more than one file could be the program,
 * the first remaining file is kept.
 */
export function pickMainFile(files) {
  const list = Array.from(files || []);
  const pool = list.filter((f) => !COMPANION.test(f.name || ''));
  const candidates = pool.length ? pool : list;
  const scads = candidates.filter((f) => SCAD.test(f.name || ''));
  if (scads.length > 1) {
    const refs = [];
    for (const f of scads) {
      const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes || []);
      refs.push(...scadRefs(new TextDecoder('utf-8').decode(bytes)));
    }
    const programs = scads.filter((f) => !namesFile(f, refs));
    if (programs.length) return programs[0];
  }
  return candidates[0];
}

const decode = (bytes) => new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');

/**
 * The kind of a file, from its content first and its extension second.
 * @returns {keyof INPUT_KINDS | null}
 */
export function detectKind(name, bytes) {
  if (isGLB(bytes)) return 'glb';
  const ext = ((/\.([a-z0-9]+)$/i.exec(name) || [])[1] || '').toLowerCase();
  const head = decode(bytes.subarray(0, 4096));
  if (isSTEP(head)) return 'step';
  if (isBinarySTL(bytes) && !['es3d', 'svg', 'obj', 'gltf'].includes(ext)) return 'stl';
  // markup, compact, or the JsonML form (["es3d", {...}, ...])
  const es3dText = /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<es3d[\s>/]/.test(head) || /^\s*((\/\/[^\n]*|\/\*[\s\S]*?\*\/)\s*)*es3d\b/.test(head) || /^\s*\[\s*"es3d"/.test(head);
  if (ext === 'es3d' || es3dText) return 'es3d';
  if (ext === 'svg' || /<svg[\s>/]/.test(head)) return 'svg';
  if (ext === 'stl' || isAsciiSTL(bytes)) return 'stl';
  if (ext === 'gltf' || /^\s*\{[\s\S]*"asset"\s*:/.test(head)) return 'gltf';
  if (ext === 'obj' || /^\s*(#[^\n]*\n\s*)*(mtllib|o|g|v|vt|vn|f|usemtl|s)\s/.test(head)) return 'obj';
  if (ext === 'x3dv' || /^#X3D\b/.test(head)) return 'x3dv';
  if (ext === 'x3d' || /<X3D[\s>]/i.test(head)) return 'x3d';
  if (ext === 'usda' || /^#usda\b/.test(head)) return 'usda';
  if (ext === 'usdc' || ext === 'usdz') return ext;
  if (ext === 'scad') return 'scad';
  if (ext === 'step' || ext === 'stp' || ext === 'p21') return 'step';
  return null;
}

/** {name, bytes} for each file: a File or Blob is read, a {name, bytes} object passes through. */
async function readFiles(files) {
  return Promise.all(Array.from(files || [], async (f) => {
    // a File has a bytes() method of its own (Blob.bytes), so test for data, not the name
    if (f && f.bytes && typeof f.bytes === 'object') return f;
    if (f && typeof f.arrayBuffer === 'function') return { name: f.name || 'file', bytes: new Uint8Array(await f.arrayBuffer()) };
    throw new TypeError('importFiles takes {name, bytes} objects or File objects.');
  }));
}

/** Options of the importers, with their defaults. */
export const IMPORT_DEFAULTS = {
  svg: { size: 10, depth: 0.04, bevel: 0, strokes: true, base: false },
  mesh: { precision: 'auto', normals: 'auto', uvs: true, smooth: 30 },
  stl: { up: 'z' },
};

const plural = (n, one = '', many = 's') => (n === 1 ? one : many);
const TEXTURE_FILE = /\.(png|jpe?g|webp|gif|tga|bmp)$/i;

function importSvg({ main, svgOpts, warnings, notes }) {
  const r = svgToES3D(decode(main.bytes), { name: main.name, ...svgOpts });
  warnings.push(...r.warnings);
  const { fills, strokes, materials } = r.stats;
  notes.push(`${fills} filled shape${plural(fills)} extruded, ${strokes} stroke${plural(strokes)} turned into tubes, ${materials} material${plural(materials)}.`);
  return r.text;
}

function importObj({ main, companions, warnings, meshDocument }) {
  const text = decode(main.bytes);
  const libraries = companions.filter((f) => /\.mtl$/i.test(f.name));
  const names = materialLibraryNames(text);
  const sources = [];
  for (const name of names) {
    const wanted = name.split(/[\\/]/).pop().toLowerCase();
    const file = libraries.find((f) => f.name.toLowerCase() === wanted);
    if (file) sources.push(decode(file.bytes));
    else warnings.push(`The material library ${name} was not given. Select the .obj and .mtl files together to keep the materials.`);
  }
  if (!sources.length && libraries.length) sources.push(decode(libraries[0].bytes));
  const mtl = sources.join('\n');
  if (companions.some((f) => TEXTURE_FILE.test(f.name)) || /^\s*map_/m.test(mtl)) warnings.push('Textures are not converted; the materials keep their base colors.');
  return meshDocument(objToScene(text, mtl), /^vn\s/m.test(text));
}

const turned = (up) => (up === 'z' ? '; turned from Z-up to Y-up' : '');

function importStl({ main, stlOpts, meshOpts, warnings, notes, meshDocument }) {
  const s = stlToScene(main.bytes, { up: stlOpts.up, smooth: meshOpts.smooth });
  const { degenerate, format, triangles, vertices } = s.info;
  if (degenerate) warnings.push(`${degenerate} degenerate triangle${plural(degenerate)} (with two identical corners) ${plural(degenerate, 'was', 'were')} dropped.`);
  notes.push(`${format === 'binary' ? 'Binary' : 'ASCII'} STL with ${triangles.toLocaleString('en-US')} triangles, welded to ${vertices.toLocaleString('en-US')} vertices${turned(stlOpts.up)}.`);
  return meshDocument(s, false);
}

function importStep({ main, title, stlOpts, meshOpts, warnings, notes, meshDocument }) {
  // a B-rep (what CAD tools export) becomes ES3D shapes; tessellated STEP stays a mesh
  const doc = parseSTEP(main.bytes);
  const exact = stepToExact(doc, { up: stlOpts.up, name: title });
  if (exact) {
    notes.push(exact.note);
    return exact.text;
  }
  const s = stepToScene(doc, { up: stlOpts.up, smooth: meshOpts.smooth });
  const { curved, triangles, meshes } = s.info;
  if (curved) warnings.push(`${curved} curved face${plural(curved)} skipped. ES3D tessellates planar faces, circles and cylinders; re-export other curved solids as tessellated STEP or STL to keep them.`);
  const unit = s.info.unit ? ` Coordinates are in ${s.info.unit} and were not rescaled.` : ' The file does not name a length unit; coordinates were used as written.';
  notes.push(`STEP with ${triangles.toLocaleString('en-US')} triangles in ${meshes} mesh${plural(meshes, '', 'es')}${turned(stlOpts.up)}.${unit}`);
  return meshDocument(s, false);
}

const SUPPORTED_GLTF_EXTENSIONS = new Set(['KHR_mesh_quantization', 'EXT_mesh_gpu_instancing', 'KHR_materials_unlit']);

/** What a glTF file holds that an ES3D mesh document cannot. */
function gltfWarnings({ skipped, scene, json }) {
  const out = [];
  if (skipped.textures) out.push(`Textures are not converted (${skipped.textures} textured material${plural(skipped.textures)}); the materials keep their base colors.`);
  if (skipped.points) out.push(`${skipped.points} point cloud primitive${plural(skipped.points, ' was', 's were')} skipped.`);
  const lines = scene.geometries.filter((g) => g.kind === 'lines').length;
  if (lines) out.push(`${lines} line primitive${plural(lines, ' was', 's were')} skipped (ES3D meshes hold triangles).`);
  if ((json.skins || []).length || (json.animations || []).length) out.push('Skins and animations are not converted; the model is shown in its rest pose.');
  const unsupported = (json.extensionsRequired || []).filter((e) => !SUPPORTED_GLTF_EXTENSIONS.has(e));
  if (unsupported.length) out.push(`The file requires extensions that are not supported: ${unsupported.join(', ')}.`);
  return out;
}

function importGltf({ kind, main, companions, warnings, meshDocument }) {
  const resources = Object.fromEntries(companions.map((f) => [f.name, f.bytes]));
  const s = kind === 'glb' ? glbToScene(main.bytes) : gltfToScene(decode(main.bytes), resources);
  warnings.push(...gltfWarnings(s));
  const hasNormals = (s.json.meshes || []).some((m) => m.primitives.some((p) => p.attributes && p.attributes.NORMAL !== undefined));
  return meshDocument(s, hasNormals);
}

/** An importer that writes ES3D itself and says in notes what it did. */
const direct = (read) => ({ main, companions, notes }) => {
  const imported = read(decode(main.bytes), companions);
  notes.push(...imported.notes);
  return imported.text;
};

function rejectUsdc() {
  throw new Error('USDC and USDZ are not read here. This tool reads and writes USDA text; convert a crate with usdcat if you have the USD tools.');
}

/** Per input kind: its file as ES3D text, with warnings and notes added to the lists given. */
const IMPORTERS = {
  es3d: ({ main }) => decode(main.bytes),
  svg: importSvg,
  obj: importObj,
  stl: importStl,
  step: importStep,
  gltf: importGltf,
  glb: importGltf,
  x3dv: direct((text) => importX3D(text)),
  x3d: direct((text) => importX3D(text)),
  usda: direct((text) => importUSD(text)),
  usdc: rejectUsdc,
  usdz: rejectUsdc,
  scad: direct((text, companions) => importOpenSCAD(text, { files: companions })),
};

/**
 * Convert input files into an ES3D document.
 * @param {Iterable<{name: string, bytes: Uint8Array}|Blob>} files the main file plus companions
 *   (.mtl, .bin): {name, bytes} objects, or the File objects of an <input type="file">
 *   or a drop (a FileList works too), which are read here
 * @param {{svg?: object, mesh?: object, stl?: object}} [opts] see IMPORT_DEFAULTS
 * @returns {Promise<{kind: string, name: string, title: string, text: string, warnings: string[], notes: string[]}>}
 */
export async function importFiles(files, opts = {}) {
  files = await readFiles(files);
  if (!files.length) throw new Error('No file was given.');
  const list = [];
  for (const f of files) {
    let bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes);
    let name = f.name || 'untitled';
    if (isGzip(bytes)) {
      bytes = await unpackGzip(bytes, name);
      name = name.replace(/\.svgz$/i, '.svg').replace(/\.gz$/i, '');
    }
    list.push({ name, bytes });
  }
  const main = pickMainFile(list);
  const companions = list.filter((f) => f !== main);
  const kind = detectKind(main.name, main.bytes);
  if (!kind) throw new Error(`${main.name}: unknown file type. The converter reads SVG, OBJ, STL, STEP (.step, .stp, .p21), glTF (.gltf, .glb), X3D (.x3d, .x3dv), USDA, OpenSCAD (.scad) and ES3D (.es3d, .json) files.`);
  const title = main.name.replace(/\.[^.]+$/, '') || 'untitled';
  const svgOpts = { ...IMPORT_DEFAULTS.svg, ...opts.svg };
  const meshOpts = { ...IMPORT_DEFAULTS.mesh, ...opts.mesh };
  const stlOpts = { ...IMPORT_DEFAULTS.stl, ...opts.stl };
  const warnings = [];
  const notes = [];
  /** Write an imported triangle scene as an ES3D document. */
  const meshDocument = (s, sourceHasNormals) => {
    const normals = meshOpts.normals === 'auto' ? sourceHasNormals : !!meshOpts.normals;
    const digits = meshOpts.precision === 'exact' ? null : meshOpts.precision;
    if (!normals) notes.push(`Normals are not stored; viewers compute them with a ${meshOpts.smooth}° crease angle.`);
    return sceneToMeshDocument(s.scene, s.meshOf, title, { digits, normals, uvs: meshOpts.uvs ? 'auto' : false, smooth: meshOpts.smooth });
  };
  const text = IMPORTERS[kind]({ kind, main, companions, title, svgOpts, meshOpts, stlOpts, warnings, notes, meshDocument });
  return { kind, name: main.name, title, text, warnings, notes };
}

/** Parse and validate ES3D text; throws with the first diagnostics on errors. */
function validDocument(source) {
  const doc = parse(source);
  if (!doc.ok) throw new Error(describeErrors(doc.diagnostics, doc.lineIndex));
  return doc;
}

function describeErrors(diagnostics, lineIndex) {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const shown = errors.slice(0, 3).map((d) => d.format(lineIndex)).join('\n\n');
  return `The ES3D document has ${errors.length} error${errors.length === 1 ? '' : 's'}:\n\n${shown}${errors.length > 3 ? `\n\n… and ${errors.length - 3} more` : ''}`;
}

/** The forms of ES3D itself: how each one is serialized. */
const TEXT_FORMS = {
  es3d: { syntax: 'xml', pretty: true, comments: true },
  'es3d-min': { syntax: 'xml', pretty: false },
  'es3d-compact': { syntax: 'compact', pretty: true, comments: true },
  json: { syntax: 'json', pretty: true, comments: true },
};

/** Formats that keep the scene's structure (export-model.js). */
const TREE_WRITERS = { x3dv: exportX3D, usda: exportUSD, scad: exportOpenSCAD, js: exportThree };

const count = (n) => n.toLocaleString('en-US');

function writeTree(format, compiled, meshOf, lod, structure) {
  const model = buildExportModel(compiled, meshOf, {
    lod,
    structure: structure === 'flatten' ? 'flatten' : 'keep',
    // X3D and USD solids are always round: they have no number of sides.
    roundOnly: format === 'x3dv' || format === 'usda',
  });
  if (model.meshTriangles > OBJ_TRIANGLE_LIMIT) {
    throw new Error(`At this level of detail the scene has ${count(model.meshTriangles)} triangles, too many for this file (limit ${count(OBJ_TRIANGLE_LIMIT)}). Choose a coarser detail.`);
  }
  return TREE_WRITERS[format](model);
}

/** Refuse an OBJ file too large to be of use, before writing it. */
function checkObjSize(scene, meshOf, lod) {
  let triangles = 0;
  for (const i of exportableInstances(scene)) {
    const m = meshOf(scene.geometries[scene.geom[i]], lod);
    if (m.kind === 'triangles') triangles += m.primitiveCount;
  }
  if (triangles > OBJ_TRIANGLE_LIMIT) {
    throw new Error(`At this level of detail the scene has ${count(triangles)} triangles, too many for an OBJ file (limit ${count(OBJ_TRIANGLE_LIMIT)}). Choose a coarser detail, or glTF, which stores repeated shapes once.`);
  }
}

/**
 * Write an ES3D document in another format.
 * @param {string|Uint8Array} source ES3D text
 * @param {keyof OUTPUT_FORMATS} format
 * @param {{baseName?: string, lod?: number, compiled?: object, instancing?: boolean, structure?: 'keep'|'flatten'}} [opts]
 *        compiled: an existing compile() result for the same source (saves compiling twice).
 *        structure applies to X3D, USD, OpenSCAD and three.js: keep (the default) writes
 *        primitives and the target's own reuse; flatten writes the same triangles as glTF and OBJ.
 * @returns {{files: {name: string, data: Uint8Array|string, mime: string}[], triangles?: number, notes?: string[]}}
 */
export function exportFormat(source, format, { baseName = 'scene', lod = 0, compiled = null, instancing = true, structure = 'keep' } = {}) {
  const spec = OUTPUT_FORMATS[format];
  if (!spec) throw new Error(`Unknown output format ${format}.`);
  const name = baseName + spec.ext;
  const one = (data) => ({ files: [{ name, data, mime: spec.mime }] });
  if (TEXT_FORMS[format]) return one(serialize(validDocument(source), TEXT_FORMS[format]));
  const r = compiled || compile(source);
  if (!r.ok) throw new Error(describeErrors(r.diagnostics, r.doc && r.doc.lineIndex));
  const meshOf = (e, l) => r.cache.mesh(e, Math.min(l, e.lods - 1));
  if (TREE_WRITERS[format]) {
    const { text, notes } = writeTree(format, r, meshOf, lod, structure);
    return { ...one(text), notes };
  }
  switch (format) {
    case 'glb':
      return one(exportGLB(r.scene, meshOf, { lod, instancing }));
    case 'stl':
    case 'step': {
      const write = format === 'stl' ? exportSTL : exportSTEP;
      const { data, triangles } = write(r.scene, meshOf, { lod, name: baseName, maxTriangles: OBJ_TRIANGLE_LIMIT });
      return { ...one(data), triangles };
    }
    default: {
      checkObjSize(r.scene, meshOf, lod);
      const { obj, mtl, triangles } = exportOBJ(r.scene, meshOf, { lod, name: baseName });
      const { files } = one(obj);
      return { files: [...files, { name: `${baseName}.mtl`, data: mtl, mime: 'text/plain' }], triangles };
    }
  }
}
