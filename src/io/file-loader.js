// File loading for ES3D Studio: detects the type from magic bytes and extension,
// unpacks gzip, and converts foreign formats with the converter page's importers, so
// they can be edited like any other document. Several files may be given at once:
// the main document plus companions such as an OBJ's .mtl, a glTF's .bin or an OpenSCAD include.

import { isGzip, unpackGzip } from './compression.js';
import { detectKind, importFiles, INPUT_KINDS, pickMainFile } from './convert.js';

/** One File, or every file of a FileList or array. */
function asList(fileOrFiles) {
  if (!fileOrFiles) return [];
  if (typeof fileOrFiles.arrayBuffer === 'function') return [fileOrFiles];
  return Array.from(fileOrFiles);
}

async function readOne(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  const originalSize = bytes.length;
  let name = file.name || 'untitled.es3d';
  let note = '';
  if (isGzip(bytes)) {
    bytes = await unpackGzip(bytes, name);
    name = name.replace(/\.svgz$/i, '.svg').replace(/\.gz$/i, '');
    note = `decompressed from ${originalSize.toLocaleString('en-US')} gzip bytes`;
  }
  return { name, bytes, originalSize, note };
}

/**
 * @param {File|{name:string, arrayBuffer:()=>Promise<ArrayBuffer>}|Iterable<File|{name:string, arrayBuffer:()=>Promise<ArrayBuffer>}>} fileOrFiles
 *   the document, or the document plus companions (.mtl, .bin, included OpenSCAD files)
 * @returns {Promise<{name:string, kind:string, text?:string, bytes:Uint8Array, originalSize:number, note?:string}>}
 */
export async function loadFile(fileOrFiles) {
  const incoming = asList(fileOrFiles);
  if (!incoming.length) throw new Error('No file was given.');
  const list = [];
  for (const file of incoming) list.push(await readOne(file));
  const main = pickMainFile(list);
  const { name, bytes, originalSize } = main;
  let note = main.note;
  const kind = detectKind(name, bytes) || 'es3d';
  if (kind === 'es3d') return { name, kind, text: new TextDecoder('utf-8').decode(bytes), bytes, originalSize, note };
  const r = await importFiles(list.map((f) => ({ name: f.name, bytes: f.bytes })));
  const said = [...r.warnings, ...r.notes];
  const warn = said.length ? ` (${said.join(' ')})` : '';
  return { name, kind, bytes, originalSize, text: r.text, note: (note ? note + '; ' : '') + `converted from ${INPUT_KINDS[kind]} to ES3D${warn}` };
}
