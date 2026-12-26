// What the Save menu writes: kind → files, from the document and its scene.

import { serialize } from '../format/serializer.js';
import { exportOBJ } from '../io/obj.js';
import { exportGLB } from '../io/gltf.js';
import { exportSTL } from '../io/stl.js';
import { exportSTEP } from '../io/step.js';
import { exportFormat } from '../io/convert.js';

const TEXT = 'text/plain';
const GLB = 'model/gltf-binary';

const es3d = (extension, options, mime = TEXT) => ({ compiled, name }) => [[`${name}${extension}`, serialize(compiled.doc, options), mime]];
const glb = (extension, options) => ({ compiled, meshOf, name }) => [[`${name}${extension}`, exportGLB(compiled.scene, meshOf, options), GLB]];

/** Formats the converter writes; its notes say what was approximated. */
const converted = (format) => ({ text, compiled, name, note }) => {
  const out = exportFormat(text, format, { baseName: name, compiled });
  if (out.notes?.length) note(out.notes.join(' '));
  return out.files.slice(0, 1).map((f) => [f.name, f.data, f.mime]);
};

const EXPORTS = {
  'xml-pretty': es3d('.es3d', { syntax: 'xml', pretty: true }),
  'xml-min': es3d('.min.es3d', { syntax: 'xml', pretty: false }),
  'compact-pretty': es3d('.es3d', { syntax: 'compact', pretty: true }),
  'compact-min': es3d('.min.es3d', { syntax: 'compact', pretty: false }),
  json: es3d('.es3d.json', { syntax: 'json', pretty: false }, 'application/json'),
  glb: glb('.glb', {}),
  'glb-inst': glb('.instanced.glb', { instancing: true }),
  'glb-q': glb('.quantized.glb', { instancing: true, quantize: true }),
  obj: ({ compiled, meshOf, name }) => {
    const o = exportOBJ(compiled.scene, meshOf, { name });
    return [[`${name}.obj`, o.obj, TEXT], [`${name}.mtl`, o.mtl, TEXT]];
  },
  stl: ({ compiled, meshOf, name }) => [[`${name}.stl`, exportSTL(compiled.scene, meshOf, { name }).data, 'model/stl']],
  step: ({ compiled, meshOf, name }) => [[`${name}.step`, exportSTEP(compiled.scene, meshOf, { name }).data, 'model/step']],
  x3dv: converted('x3dv'),
  usda: converted('usda'),
  scad: converted('scad'),
  js: converted('js'),
};

/**
 * The files of one export.
 * @param {string} kind a data-export value of the Save menu
 * @param {{text: string, compiled: object, meshOf: Function, name: string, note: (message: string) => void}} source
 * @returns {[name: string, data: string|Uint8Array, mime: string][]}
 */
export function exportFiles(kind, source) {
  return Object.hasOwn(EXPORTS, kind) ? EXPORTS[kind](source) : [];
}

/** Every format's size for the same scene, for the Statistics panel: [label, data] or [label, null, size]. */
export function comparableFiles({ text, compiled, meshOf }) {
  const { doc, scene } = compiled;
  const obj = exportOBJ(scene, meshOf);
  const objSize = obj.obj.length + obj.mtl.length;
  const other = (format) => exportFormat(text, format, { baseName: 'scene', compiled }).files[0].data;
  return [
    ['ES3D (this source)', text],
    ['ES3D minified', serialize(doc, { syntax: 'xml', pretty: false })],
    ['ES3D compact', serialize(doc, { syntax: 'compact', pretty: false })],
    ['glTF binary (GLB)', exportGLB(scene, meshOf)],
    ['GLB + GPU instancing', exportGLB(scene, meshOf, { instancing: true })],
    ['GLB, instanced + quantized', exportGLB(scene, meshOf, { instancing: true, quantize: true })],
    // too large a text to compress here
    objSize < 64e6 ? ['OBJ (+MTL)', obj.obj + obj.mtl] : ['OBJ (+MTL)', null, objSize],
    ['X3D Classic', other('x3dv')],
    ['USD ASCII', other('usda')],
    ['OpenSCAD', other('scad')],
    ['three.js module', other('js')],
  ];
}
