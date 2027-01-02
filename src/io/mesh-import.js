// Tessellated scenes (OBJ, STL, glTF imports) as ES3D documents: a <mesh> definition
// per distinct mesh, a <use> per instance, a <material> per material. Valid ES3D but
// not procedural, so about as large as the source.

import { h, Document } from '../format/ast.js';
import { serialize } from '../format/serializer.js';
import { formatNumber, formatFloat32 } from '../format/value-format.js';
import { matrixToTransformString } from '../transform/transform.js';
import { linearToSrgb, colorToHex } from '../format/colors.js';
import { weldMap } from '../geometry/mesh.js';
import { materialNames } from './external-scene.js';
import { TextWriter, intList } from './text-writer.js';

/**
 * Decimals that keep coordinates to `relative` of the scene size (e.g. 1e-5), at most `max`.
 * The default cap of 9 suits positions in scene units; mesh positions that an instance scales up pass no cap.
 */
export function decimalsFor(bounds, relative, max = 9) {
  const size = Math.max(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  if (!(size > 0) || !Number.isFinite(size)) return 5;
  return Math.max(0, Math.min(max, Math.ceil(-Math.log10(size * relative))));
}

/**
 * Largest axis scale of the instances of each geometry, or 1 for a geometry without instances.
 * Mesh positions are in the mesh's own space; this scale turns their rounding error into scene units.
 */
function instanceScales(scene) {
  const scales = new Float64Array(scene.geometries.length);
  const m = scene.matrices;
  for (let i = 0; i < scene.count; i++) {
    const o = i * 16;
    const sx = Math.hypot(m[o], m[o + 1], m[o + 2]);
    const sy = Math.hypot(m[o + 4], m[o + 5], m[o + 6]);
    const sz = Math.hypot(m[o + 8], m[o + 9], m[o + 10]);
    const s = Math.max(sx, sy, sz);
    if (s > scales[scene.geom[i]]) scales[scene.geom[i]] = s;
  }
  for (let g = 0; g < scales.length; g++) if (!(scales[g] > 0) || !Number.isFinite(scales[g])) scales[g] = 1;
  return scales;
}

/** Numbers rounded to `decimals` places and separated by spaces, as formatNumber writes them. */
function roundedList(values, decimals) {
  const out = new TextWriter(values.length * (decimals + 4) + 64);
  const f = 10 ** decimals;
  const tiny = f * 1e-6; // below a millionth formatNumber may use an exponent
  for (let i = 0; i < values.length; i++) {
    if (i) out.code(32);
    const r = Math.round(values[i] * f);
    if ((r !== 0 && Math.abs(r) < tiny) || !out.decimal(r, decimals)) out.ascii(formatNumber(values[i], decimals));
  }
  return out.toString();
}

/** Merge vertices with equal positions (when neither normals nor UVs are written, they are redundant). */
function welded(mesh) {
  const map = weldMap(mesh.positions);
  const n = mesh.vertexCount;
  const remap = new Int32Array(n).fill(-1);
  let unique = 0;
  for (let i = 0; i < n; i++) if (remap[map[i]] < 0) remap[map[i]] = unique++;
  if (unique === n) return { positions: mesh.positions, indices: mesh.indices };
  const positions = new Float32Array(unique * 3);
  for (let i = 0; i < n; i++) {
    const r = remap[map[i]] * 3;
    positions[r] = mesh.positions[i * 3];
    positions[r + 1] = mesh.positions[i * 3 + 1];
    positions[r + 2] = mesh.positions[i * 3 + 2];
  }
  const indices = new Uint32Array(mesh.indices.length);
  for (let i = 0; i < indices.length; i++) indices[i] = remap[map[mesh.indices[i]]];
  return { positions, indices };
}

/**
 * @param {import('../scene/flatten.js').RenderScene} scene
 * @param {(entry: object, lod: number) => import('../geometry/mesh.js').Mesh} meshOf
 * @param {string} [title]
 * @param {{digits?: number|null|'auto', normals?: boolean, uvs?: boolean|'auto', smooth?: number, relative?: number}} [opts]
 *        digits: decimals for positions ('auto' = relative precision of the scene size, counting the scale of each mesh's instances; null = exact float32);
 *        normals: false omits them, and the reader recomputes them with the crease angle `smooth`;
 *        uvs: 'auto' writes texture coordinates only when they are not all zero
 * @returns {string} ES3D markup
 */
export function sceneToMeshDocument(scene, meshOf, title = 'Imported mesh', { digits = 'auto', normals = true, uvs = 'auto', smooth = 30, relative = 1e-5 } = {}) {
  const decimals = digits === 'auto' ? decimalsFor(scene.bounds, relative) : digits;
  // A mesh drawn `scale` times larger needs that many more decimals than the scene size alone gives.
  // Those decimals are not capped at 9: a large scale can need more to keep the finished positions within the tolerance.
  const scales = digits === 'auto' ? instanceScales(scene) : null;
  const meshDecimals = (gi) => (scales && scales[gi] !== 1 ? decimalsFor(scene.bounds, relative / scales[gi], Infinity) : decimals);
  const positionList = (values, d) => (d === null ? Array.from(values, (v) => formatFloat32(v)).join(' ') : roundedList(values, d));
  const names = materialNames(scene.materials);
  const defs = h('defs');
  scene.materials.forEach((m, i) => {
    const attrs = { id: names[i], color: colorToHex([linearToSrgb(m.baseColor[0]), linearToSrgb(m.baseColor[1]), linearToSrgb(m.baseColor[2]), 1]) };
    if (m.metallic) attrs.metallic = formatNumber(m.metallic, 3);
    if (m.roughness !== 0.5) attrs.roughness = formatNumber(m.roughness, 3);
    if (m.opacity < 1) attrs.opacity = formatNumber(m.opacity, 3);
    if (m.alphaMode === 'mask') {
      attrs.alphaMode = 'mask';
      if (m.alphaCutoff !== 0.5) attrs.alphaCutoff = formatNumber(m.alphaCutoff, 3);
    } else if (m.alphaMode === 'blend') attrs.alphaMode = 'blend';
    else if (m.alphaMode === 'opaque' && m.opacity < 1) attrs.alphaMode = 'opaque';
    const peak = Math.max(...m.emissive);
    if (peak > 0) {
      // emissive is stored linear and pre-multiplied by its intensity
      const k = peak > 1 ? 1 / peak : 1;
      attrs.emissive = colorToHex([linearToSrgb(m.emissive[0] * k), linearToSrgb(m.emissive[1] * k), linearToSrgb(m.emissive[2] * k), 1]);
      if (peak > 1) attrs.emissiveIntensity = formatNumber(peak, 3);
    }
    if (m.doubleSided) attrs.doubleSided = 'true';
    if (m.unlit) attrs.unlit = 'true';
    defs.appendChild(h('material', attrs));
  });
  const meshIds = new Map();
  scene.geometries.forEach((entry, gi) => {
    const mesh = meshOf(entry, 0);
    if (mesh.kind !== 'triangles' || !mesh.vertexCount) return;
    const id = `mesh${gi}`;
    meshIds.set(gi, id);
    const writeUvs = uvs === true || (uvs === 'auto' && mesh.uvs.some((v) => v !== 0));
    const data = !normals && !writeUvs ? welded(mesh) : mesh;
    const attrs = { id, positions: positionList(data.positions, meshDecimals(gi)) };
    if (normals) attrs.normals = roundedList(mesh.normals, 2);
    if (writeUvs) attrs.uvs = roundedList(mesh.uvs, 4);
    attrs.indices = intList(data.indices);
    if (!normals && smooth !== 30) attrs.smooth = formatNumber(smooth, 2);
    defs.appendChild(h('mesh', attrs));
  });
  const root = h('es3d', { version: '1' }, h('title', {}, String(title)), defs);
  const m = new Float64Array(16);
  for (let i = 0; i < scene.count; i++) {
    const id = meshIds.get(scene.geom[i]);
    if (!id) continue;
    for (let k = 0; k < 16; k++) m[k] = scene.matrices[i * 16 + k];
    const attrs = { ref: id, material: names[scene.mat[i]] };
    const t = matrixToTransformString(m, (v) => formatNumber(v, 6));
    if (t) attrs.transform = t;
    root.appendChild(h('use', attrs));
  }
  return serialize(new Document({ root, syntax: 'xml' }), { pretty: true });
}
