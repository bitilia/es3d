// Wavefront OBJ export (flattened: OBJ has no instancing) and a fast OBJ parser. The
// exporter is generous to OBJ: trimmed numbers, shared normals and texture coordinates,
// one usemtl per material run.

import { Mesh, computeNormals } from '../geometry/mesh.js';
import { linearToSrgb } from '../format/colors.js';
import { exportableInstances, materialNames, buildExternalScene, InstanceTable } from './external-scene.js';
import { triangulate } from '../path/triangulate.js';
import { decimal } from './text-scan.js';
import { PointIndex, TextWriter, fixed, scaled } from './text-writer.js';

/** Strip a matching pair of quotes around an OBJ or MTL name. */
function unquoteName(name) {
  const quote = name[0];
  if (name.length > 1 && (quote === '"' || quote === "'") && name.endsWith(quote)) {
    return name.slice(1, -1);
  }
  return name;
}

/** All mtllib names in declaration order, keeping spaces inside quoted names. */
export function materialLibraryNames(text) {
  const names = new Set();
  for (const [, line] of text.matchAll(/^[ \t]*mtllib[ \t]+([^\r\n]+)/gm)) {
    for (const [token] of line.matchAll(/"[^"]*"|'[^']*'|\S+/g)) {
      if (token.startsWith('#')) break;
      const name = unquoteName(token);
      if (name) names.add(name);
    }
  }
  return [...names];
}

/**
 * @param {import('../scene/flatten.js').RenderScene} scene
 * @param {(entry:object, lod:number)=>Mesh} meshOf
 * @param {{lod?: number, digits?: number, name?: string, uvs?: 'auto'|boolean}} [opts]
 *        uvs: 'auto' writes texture coordinates only for textured materials
 * @returns {{obj: string, mtl: string, vertices: number, triangles: number}}
 */
export function exportOBJ(scene, meshOf, { lod = 0, digits = 5, name = 'scene', uvs = 'auto' } = {}) {
  const names = materialNames(scene.materials);
  const v = new TextWriter(1 << 16);
  const vt = new TextWriter();
  const vn = new TextWriter(1 << 14);
  const faces = new TextWriter(1 << 16);
  const normals = new PointIndex();
  const coords = new PointIndex();
  let vCount = 0;
  let triangles = 0;
  let currentMat = -1;
  const m = new Float64Array(16);

  /** The number of a normal or texture coordinate, written when it is new. Four decimals each. */
  const shared = (index, out, keyword, x, y, z) => {
    const known = index.size;
    const i = index.add(scaled(x, 4) || 0, scaled(y, 4) || 0, scaled(z, 4) || 0);
    if (i === known) {
      out.ascii(keyword);
      out.fixed(x, 4);
      out.code(32);
      out.fixed(y, 4);
      if (keyword === 'vn ') {
        out.code(32);
        out.fixed(z, 4);
      }
      out.code(10);
    }
    return i + 1;
  };

  const writeLines = (idx) => {
    for (let k = 0; k < idx.length; k += 2) {
      faces.ascii('l ');
      faces.int(idx[k] + 1 + vCount);
      faces.code(32);
      faces.int(idx[k + 1] + 1 + vCount);
      faces.code(10);
    }
  };

  const writeFaces = (idx, mirrored, texIndex, normalIndex) => {
    for (let k = 0; k < idx.length; k += 3) {
      faces.code(102); // f
      for (let c = 0; c < 3; c++) {
        // a mirrored copy keeps its front faces with the corners the other way around
        const at = idx[k + (mirrored && c ? 3 - c : c)];
        faces.code(32);
        faces.int(at + 1 + vCount);
        faces.code(47);
        if (texIndex) faces.int(texIndex[at]);
        faces.code(47);
        faces.int(normalIndex[at]);
      }
      faces.code(10);
    }
    triangles += idx.length / 3;
  };

  const writePositions = (p, n) => {
    for (let k = 0; k < n; k++) {
      const x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2];
      v.ascii('v ');
      v.fixed(m[0] * x + m[4] * y + m[8] * z + m[12], digits);
      v.code(32);
      v.fixed(m[1] * x + m[5] * y + m[9] * z + m[13], digits);
      v.code(32);
      v.fixed(m[2] * x + m[6] * y + m[10] * z + m[14], digits);
      v.code(10);
    }
  };

  for (const i of exportableInstances(scene)) {
    const entry = scene.geometries[scene.geom[i]];
    const mesh = meshOf(entry, Math.min(lod, entry.lods - 1));
    const n = mesh.vertexCount;
    if (!n) continue;
    for (let k = 0; k < 16; k++) m[k] = scene.matrices[i * 16 + k];
    const mi = scene.mat[i];
    if (mi !== currentMat) {
      faces.text(`usemtl ${names[mi]}\n`);
      currentMat = mi;
    }
    writePositions(mesh.positions, n);
    if (mesh.kind === 'lines') {
      writeLines(mesh.indices);
      vCount += n;
      continue;
    }
    // normal matrix = cofactor (sign-corrected)
    const c00 = m[5] * m[10] - m[6] * m[9], c01 = m[6] * m[8] - m[4] * m[10], c02 = m[4] * m[9] - m[5] * m[8];
    const c10 = m[9] * m[2] - m[10] * m[1], c11 = m[10] * m[0] - m[8] * m[2], c12 = m[8] * m[1] - m[9] * m[0];
    const c20 = m[1] * m[6] - m[2] * m[5], c21 = m[2] * m[4] - m[0] * m[6], c22 = m[0] * m[5] - m[1] * m[4];
    const det = m[0] * c00 + m[1] * c01 + m[2] * c02;
    const sg = det < 0 ? -1 : 1;
    const nr = mesh.normals;
    const normalIndex = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      const a = nr[k * 3], b = nr[k * 3 + 1], c = nr[k * 3 + 2];
      const nx = (c00 * a + c10 * b + c20 * c) * sg, ny = (c01 * a + c11 * b + c21 * c) * sg, nz = (c02 * a + c12 * b + c22 * c) * sg;
      const l = Math.hypot(nx, ny, nz) || 1;
      normalIndex[k] = shared(normals, vn, 'vn ', nx / l, ny / l, nz / l);
    }
    const material = scene.materials[mi];
    let texIndex = null;
    if (uvs === true || (uvs === 'auto' && (material.map || material.normalMap))) {
      texIndex = new Int32Array(n);
      for (let k = 0; k < n; k++) texIndex[k] = shared(coords, vt, 'vt ', mesh.uvs[k * 2], mesh.uvs[k * 2 + 1], 0);
    }
    writeFaces(mesh.indices, det < 0, texIndex, normalIndex);
    vCount += n;
  }
  const out = new TextWriter(v.length + vt.length + vn.length + faces.length + 1024);
  const mtlFile = `${name}.mtl`;
  const mtlRef = /\s/.test(mtlFile) ? `"${mtlFile}"` : mtlFile;
  out.text(`# ES3D export: ${name}\nmtllib ${mtlRef}\n`);
  for (const part of [v, vt, vn, faces]) out.append(part);
  return { obj: out.toString(), mtl: materialLibrary(scene.materials, names), vertices: vCount, triangles };
}

function materialLibrary(materials, names) {
  const mtl = [];
  materials.forEach((mat, i) => {
    const kd = mat.baseColor.slice(0, 3).map((c) => fixed(linearToSrgb(c), 4)).join(' ');
    const ke = mat.emissive.map((c) => fixed(Math.min(1, linearToSrgb(c)), 4)).join(' ');
    mtl.push(`newmtl ${names[i]}`, `Kd ${kd}`, `Ke ${ke}`, `d ${fixed(mat.opacity, 4)}`, `Pr ${fixed(mat.roughness, 4)}`, `Pm ${fixed(mat.metallic, 4)}`, '');
  });
  return mtl.join('\n');
}

// ---------------------------------------------------------------------------
// parsing

function parseMtl(text) {
  const mats = new Map();
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    const k = parts[0];
    if (k === 'newmtl') {
      cur = { name: unquoteName(parts.slice(1).join(' ')), color: [0.8, 0.8, 0.8, 1], metallic: 0, roughness: 0.5, opacity: 1, emissive: [0, 0, 0, 1] };
      mats.set(cur.name, cur);
    } else if (cur) {
      const nums = parts.slice(1).map(Number);
      if (k === 'Kd') cur.color = [nums[0], nums[1], nums[2], 1];
      else if (k === 'Ke') cur.emissive = [nums[0], nums[1], nums[2], 1];
      else if (k === 'd') cur.opacity = nums[0];
      else if (k === 'Tr') cur.opacity = 1 - nums[0];
      else if (k === 'Pr') cur.roughness = nums[0];
      else if (k === 'Pm') cur.metallic = nums[0];
      else if (k === 'Ns') cur.roughness = Math.sqrt(2 / (nums[0] + 2));
    }
  }
  return mats;
}

/** The cross product of the edges ab and bc of a corner, written into out. */
function cornerNormal(p, a, b, c, out) {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[b * 3], vy = p[c * 3 + 1] - p[b * 3 + 1], vz = p[c * 3 + 2] - p[b * 3 + 2];
  out[0] = uy * vz - uz * vy;
  out[1] = uz * vx - ux * vz;
  out[2] = ux * vy - uy * vx;
  return out;
}

/** The polygon's normal (Newell), or null when it turns the same way at every corner and a fan of triangles is right. */
function concaveNormal(p, refs) {
  const count = refs.length;
  const normal = [0, 0, 0];
  const corners = refs.map((r, i) => cornerNormal(p, refs[(i + count - 1) % count], r, refs[(i + 1) % count], []));
  for (let i = 1; i + 1 < count; i++) {
    const t = cornerNormal(p, refs[0], refs[i], refs[i + 1], []);
    for (let k = 0; k < 3; k++) normal[k] += t[k];
  }
  const size = Math.hypot(...normal);
  const reflex = corners.some((c) => c[0] * normal[0] + c[1] * normal[1] + c[2] * normal[2] < -1e-9 * size * size);
  return reflex ? normal : null;
}

/** Add the triangles of a face: a fan, or cut along its outline when it has a corner that points inwards. */
function addFace(group, refs) {
  const normal = refs.length > 3 ? concaveNormal(group.p, refs) : null;
  if (normal) {
    // seen along the axis the face looks most towards, counter-clockwise
    const axis = normal.reduce((best, v, k) => (Math.abs(v) > Math.abs(normal[best]) ? k : best), 0);
    const [u, v] = normal[axis] > 0 ? [(axis + 1) % 3, (axis + 2) % 3] : [(axis + 2) % 3, (axis + 1) % 3];
    const cut = triangulate(refs.flatMap((r) => [group.p[r * 3 + u], group.p[r * 3 + v]]));
    if (cut && cut.length) {
      for (const i of cut) group.idx.push(refs[i]);
      return;
    }
  }
  for (let k = 2; k < refs.length; k++) group.idx.push(refs[0], refs[k - 1], refs[k]);
}

/**
 * Parse OBJ text (and optional MTL text) into meshes grouped by material.
 * Faces are scanned character by character and corners are de-duplicated
 * through per-position linked lists, so large files parse without per-corner
 * string allocations.
 * @returns {{groups: {material: string, mesh: Mesh}[], materials: Map, stats: object}}
 */
export function parseOBJ(text, mtlText = '') {
  // a backslash at the end of a line continues it
  if (text.includes('\\')) text = text.replace(/\\\r?\n/g, ' ');
  const pos = [];
  const nrm = [];
  const tex = [];
  const groups = new Map();
  let group = null;
  const groupList = [];
  const useGroup = (name) => {
    group = groups.get(name);
    if (!group) {
      group = { material: name, id: groupList.length, p: [], n: [], t: [], idx: [], lines: [], hasNormals: true, hasUV: true };
      groups.set(name, group);
      groupList.push(group);
    }
  };
  useGroup('default');
  // corner de-duplication: for every position index a linked list of the
  // (group, texcoord, normal) combinations already emitted
  let head = new Int32Array(1024).fill(-1);
  let cap = 1024;
  let nextE = new Int32Array(cap), gE = new Int32Array(cap), tE = new Int32Array(cap), nE = new Int32Array(cap), outE = new Int32Array(cap);
  let entries = 0;
  const growEntries = () => {
    cap *= 2;
    const grow = (a) => {
      const b = new Int32Array(cap);
      b.set(a);
      return b;
    };
    nextE = grow(nextE);
    gE = grow(gE);
    tE = grow(tE);
    nE = grow(nE);
    outE = grow(outE);
  };
  const corner = (v, t, n, hasT, hasN) => {
    if (v < 0) v = pos.length / 3 + v + 1;
    if (t < 0) t = tex.length / 2 + t + 1;
    if (n < 0) n = nrm.length / 3 + n + 1;
    if (v < 1 || v > pos.length / 3) throw new Error(`OBJ face references vertex ${v}, but only ${pos.length / 3} are defined.`);
    if (hasT && (t < 1 || t > tex.length / 2)) throw new Error(`OBJ face references texture coordinate ${t}, but only ${tex.length / 2} are defined.`);
    if (hasN && (n < 1 || n > nrm.length / 3)) throw new Error(`OBJ face references normal ${n}, but only ${nrm.length / 3} are defined.`);
    if (v > head.length) {
      let len = head.length;
      while (len < v) len *= 2;
      const h = new Int32Array(len).fill(-1);
      h.set(head);
      head = h;
    }
    for (let e = head[v - 1]; e >= 0; e = nextE[e]) {
      if (gE[e] === group.id && tE[e] === t && nE[e] === n) return outE[e];
    }
    const idx = group.p.length / 3;
    group.p.push(pos[(v - 1) * 3], pos[(v - 1) * 3 + 1], pos[(v - 1) * 3 + 2]);
    if (n) group.n.push(nrm[(n - 1) * 3], nrm[(n - 1) * 3 + 1], nrm[(n - 1) * 3 + 2]);
    else {
      group.hasNormals = false;
      group.n.push(0, 0, 0);
    }
    if (t) group.t.push(tex[(t - 1) * 2], tex[(t - 1) * 2 + 1]);
    else {
      group.hasUV = false;
      group.t.push(0, 0);
    }
    if (entries === cap) growEntries();
    gE[entries] = group.id;
    tE[entries] = t;
    nE[entries] = n;
    outE[entries] = idx;
    nextE[entries] = head[v - 1];
    head[v - 1] = entries++;
    return idx;
  };
  let i = 0;
  const L = text.length;
  const readFloats = (start, end, out, count, kind) => {
    let k = start;
    for (let c = 0; c < count; c++) {
      while (k < end && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) k++;
      let e = k;
      while (e < end && text.charCodeAt(e) !== 32 && text.charCodeAt(e) !== 9) e++;
      const value = k < e ? decimal(text, k, e) : 0;
      if (!Number.isFinite(value)) throw new Error(`OBJ ${kind} must contain only finite numbers.`);
      out.push(value);
      k = e;
    }
  };
  // signed integer scanner for face records; `at` is the cursor
  let at = 0;
  const int = (end) => {
    let sign = 1;
    if (text.charCodeAt(at) === 45) {
      sign = -1;
      at++;
    }
    let v = 0;
    let digits = 0;
    for (let c = text.charCodeAt(at); at < end && c >= 48 && c <= 57; c = text.charCodeAt(++at)) {
      v = v * 10 + (c - 48);
      digits++;
    }
    return digits ? sign * v : 0;
  };
  // the corners of one face / line record, as output indices
  const refs = [];
  const readRefs = (start, end) => {
    refs.length = 0;
    at = start;
    for (;;) {
      while (at < end && (text.charCodeAt(at) === 32 || text.charCodeAt(at) === 9)) at++;
      if (at >= end) break;
      const v = int(end);
      let t = 0, n = 0, hasT = false, hasN = false;
      if (text.charCodeAt(at) === 47) {
        at++;
        if (at < end && text.charCodeAt(at) !== 47 && text.charCodeAt(at) !== 32 && text.charCodeAt(at) !== 9) {
          t = int(end);
          hasT = true;
        }
        if (text.charCodeAt(at) === 47) {
          at++;
          n = int(end);
          hasN = true;
        }
      }
      const c = text.charCodeAt(at);
      if (at < end && c !== 32 && c !== 9) throw new Error(`Invalid OBJ vertex reference near "${text.slice(start, Math.min(end, start + 40))}".`);
      refs.push(corner(v, t, n, hasT, hasN));
    }
  };
  while (i < L) {
    let e = text.indexOf('\n', i);
    if (e < 0) e = L;
    let s = i;
    while (s < e && (text.charCodeAt(s) === 32 || text.charCodeAt(s) === 9)) s++;
    const c0 = text.charCodeAt(s);
    const c1 = text.charCodeAt(s + 1);
    let end = e;
    if (text.charCodeAt(end - 1) === 13) end--;
    if (c0 === 118) {
      // v, vn, vt
      if (c1 === 32 || c1 === 9) readFloats(s + 2, end, pos, 3, 'vertex');
      else if (c1 === 110) readFloats(s + 3, end, nrm, 3, 'normal');
      else if (c1 === 116) readFloats(s + 3, end, tex, 2, 'texture coordinate');
    } else if (c0 === 102 && (c1 === 32 || c1 === 9)) {
      readRefs(s + 2, end);
      addFace(group, refs);
    } else if (c0 === 108 && (c1 === 32 || c1 === 9)) {
      readRefs(s + 2, end);
      for (let k = 0; k + 1 < refs.length; k++) group.lines.push(refs[k], refs[k + 1]);
    } else if (text.startsWith('usemtl', s)) {
      useGroup(unquoteName(text.slice(s + 6, end).trim()) || 'default');
    }
    i = e + 1;
  }
  const result = [];
  let triangles = 0;
  for (const g of groups.values()) {
    if (g.idx.length) {
      let mesh;
      if (g.hasNormals) {
        mesh = new Mesh({ positions: Float32Array.from(g.p), normals: Float32Array.from(g.n), uvs: Float32Array.from(g.t), indices: Uint32Array.from(g.idx) });
      } else {
        mesh = computeNormals(Float32Array.from(g.p), Uint32Array.from(g.idx), 30, g.hasUV ? Float32Array.from(g.t) : null);
      }
      result.push({ material: g.material, mesh });
      triangles += g.idx.length / 3;
    }
    if (g.lines.length) {
      result.push({ material: g.material, mesh: new Mesh({ positions: Float32Array.from(g.p), indices: Uint32Array.from(g.lines), kind: 'lines' }) });
    }
  }
  return { groups: result, materials: mtlText ? parseMtl(mtlText) : new Map(), stats: { vertices: pos.length / 3, triangles } };
}

/** Parse OBJ into a RenderScene (one identity instance per material group). */
export function objToScene(text, mtlText = '') {
  const parsed = parseOBJ(text, mtlText);
  const matIndex = new Map();
  const materials = [];
  const geometries = [];
  const instances = new InstanceTable();
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const g of parsed.groups) {
    let mi = matIndex.get(g.material);
    if (mi === undefined) {
      mi = materials.length;
      matIndex.set(g.material, mi);
      const m = parsed.materials.get(g.material);
      materials.push(m ? { ...m } : { name: g.material });
    }
    geometries.push({ mesh: g.mesh });
    instances.push(geometries.length - 1, mi, I);
  }
  return { ...buildExternalScene({ geometries, materials, instances }), parsed };
}
