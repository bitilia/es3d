// X3D 4, Classic VRML encoding (ISO/IEC 19775-1:2023 and 19776-2). Files start with
// `#X3D V4.0 utf8`. The XML encoding holds the same graph and is read too.
//
// Geometry (clause 13): Box size is full edge lengths, default 2 2 2. Sphere radius 1.
// Cylinder radius 1 and height 2 along Y; Cone the same, apex up. A Cylinder or Cone
// with one cap off, or with side FALSE, is read as the faces it still draws. An Extrusion's
// crossSection is (x, z) in the Y=0 plane; a straight spine along +Y uses the identity
// frame, and a closed spine repeats its first point (§13.3.5). Faces are
// counter-clockwise from outside unless ccw is FALSE, and a face list need not end in
// −1. An Extrusion is imported as a mesh in the node's own coordinates, a line set as
// polylines.
//
// Fields equal to their default are left out, except creaseAngle 0.8: its default 0
// would facet every edge. X3D has no capsule (open cylinder and two spheres), plane
// (two triangles), full torus or revolve (Extrusion), repeat or scatter (expanded, with
// DEF/USE).
//
// Materials (clause 12): PhysicalMaterial is glTF's model with a linear baseColor.
// metallic and roughness are always written, because their default is 1. transparency
// is 1 − opacity. UnlitMaterial carries the colour as emissiveColor, clamped to 0..1
// and counted in the notes, and is read back as an unlit material. The linear
// emissiveColor of a PhysicalMaterial becomes emissive. A geometry with solid FALSE is drawn on both sides, so
// the importer gives its shape a material with doubleSided.

import * as mat4 from '../math/mat4.js';
import { linearToSrgb, colorToShortHex, emissiveAttrs } from '../format/colors.js';
import { matrixToTransformString } from '../transform/transform.js';
import { DIGITS, METRES_PER_UNIT, n, numList, trsOf, axisAngle, metresPerUnit } from './text-encode.js';
import { decimal, numberEnd } from './text-scan.js';
import { fixedList, intList } from './text-writer.js';
import { repeatCopies, scatterCopies, paint } from './export-model.js';

const NO_OWN = { material: null, color: null };
const UNIT_NAME = { cm: 'Centimeters', mm: 'Millimeters', km: 'Kilometers', in: 'Inches', ft: 'Feet' };

function bool(v) {
  return v ? 'TRUE' : 'FALSE';
}

/** An X3D field, or nothing when the value is the specification default. */
function keep(name, value, fallback) {
  return value === fallback ? '' : ` ${name} ${value}`;
}

function rgb(c) {
  return `${n(c[0])} ${n(c[1])} ${n(c[2])}`;
}

/** Closed-spine point of an Extrusion, ISO/IEC 19775-1:2023 §13.3.5.3. `spine` repeats its first point. */
export function extrusionVertex(spine, sx, sz, index) {
  const nPts = spine.length / 3;
  const at = (i) => [spine[i * 3], spine[i * 3 + 1], spine[i * 3 + 2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const last = nPts - 1;
  const i = index === last ? 0 : index;
  const yAxis = norm(i === 0 ? sub(at(1), at(last - 1)) : sub(at(i + 1), at(i - 1)));
  let zAxis;
  if (i === 0) zAxis = cross(sub(at(1), at(0)), sub(at(last - 1), at(0)));
  else zAxis = cross(sub(at(i + 1), at(i)), sub(at(i - 1), at(i)));
  zAxis = norm(zAxis);
  if (i > 0) {
    const prev = extrusionVertex._z(spine, i - 1);
    if (dot(zAxis, prev) < 0) zAxis = [-zAxis[0], -zAxis[1], -zAxis[2]];
  }
  extrusionVertex._cache = extrusionVertex._cache || new Map();
  const xAxis = norm(cross(yAxis, zAxis));
  const p = at(i);
  return [p[0] + sx * xAxis[0] + sz * zAxis[0], p[1] + sx * xAxis[1] + sz * zAxis[1], p[2] + sx * xAxis[2] + sz * zAxis[2]];
}

extrusionVertex._z = function zOnly(spine, index) {
  const nPts = spine.length / 3;
  const at = (i) => [spine[i * 3], spine[i * 3 + 1], spine[i * 3 + 2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const last = nPts - 1;
  const i = index === last ? 0 : index;
  let z = i === 0 ? cross(sub(at(1), at(0)), sub(at(last - 1), at(0))) : cross(sub(at(i + 1), at(i)), sub(at(i - 1), at(i)));
  z = norm(z);
  if (i > 0 && dot(z, zOnly(spine, i - 1)) < 0) z = [-z[0], -z[1], -z[2]];
  return z;
};

/** Circular spine of a torus or revolve. θ = 0 is +X and the sweep goes toward −Z, matching revolve.js. */
export function circularSpine(radius, segments) {
  const m = Math.max(3, segments | 0);
  const spine = [];
  for (let i = 0; i <= m; i++) {
    const a = ((i % m) / m) * Math.PI * 2;
    spine.push(radius * Math.cos(a), 0, -radius * Math.sin(a));
  }
  return spine;
}

function circle2(radius, segments) {
  const m = Math.max(3, segments | 0);
  const out = [];
  for (let i = 0; i <= m; i++) {
    const a = ((i % m) / m) * Math.PI * 2;
    out.push(radius * Math.cos(a), radius * Math.sin(a));
  }
  return out;
}

function close2(points) {
  const out = points.slice();
  if (out.length >= 2 && (out[0] !== out[out.length - 2] || out[1] !== out[out.length - 1])) out.push(out[0], out[1]);
  return out;
}

function bakeMesh(mesh, matrix) {
  const m = matrix;
  const inv = mat4.createF64();
  if (!mat4.invert(inv, m)) return mesh;
  const p = mesh.positions;
  const srcN = mesh.normals;
  const pos = new Float32Array(p.length);
  const norms = srcN ? new Float32Array(srcN.length) : null;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    pos[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    pos[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    pos[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (norms) {
      const nx = srcN[i], ny = srcN[i + 1], nz = srcN[i + 2];
      let ox = inv[0] * nx + inv[1] * ny + inv[2] * nz;
      let oy = inv[4] * nx + inv[5] * ny + inv[6] * nz;
      let oz = inv[8] * nx + inv[9] * ny + inv[10] * nz;
      const l = Math.hypot(ox, oy, oz) || 1;
      norms[i] = ox / l;
      norms[i + 1] = oy / l;
      norms[i + 2] = oz / l;
    }
  }
  return { kind: mesh.kind, key: `${mesh.key}:baked`, positions: pos, normals: norms, indices: mesh.indices };
}

/**
 * @param {import('./export-model.js').buildExportModel extends Function ? object : object} model
 * @returns {{text: string, notes: string[]}}
 */
export function exportX3D(model) {
  const notes = model.notes.slice();
  const tally = new Map();
  const add = (key, n = 1) => tally.set(key, (tally.get(key) || 0) + n);
  const geos = new Map();
  const apps = new Map();
  let seq = 0;
  const name = (prefix) => `${prefix}${seq++}`;
  let emissiveClamped = 0;

  const appearance = (index) => {
    const hit = apps.get(index);
    if (hit) return `USE ${hit}`;
    const id = name('A');
    apps.set(index, id);
    const m = model.materials[index];
    const c = m.baseColor;
    if (m.unlit) {
      const e = c.map((v) => Math.min(1, Math.max(0, v)));
      return `DEF ${id} Appearance { material UnlitMaterial { emissiveColor ${rgb(e)} } }`;
    }
    const e = m.emissive.map((v) => {
      if (v > 1 || v < 0) emissiveClamped++;
      return Math.min(1, Math.max(0, v));
    });
    const fields = [`baseColor ${rgb(c)}`, `metallic ${n(m.metallic)}`, `roughness ${n(m.roughness)}`];
    if (m.opacity < 0.999) fields.push(`transparency ${n(1 - m.opacity)}`);
    if (e.some((v) => v > 1e-6)) fields.push(`emissiveColor ${rgb(e)}`);
    return `DEF ${id} Appearance { material PhysicalMaterial { ${fields.join(' ')} } }`;
  };

  const define = (key, body) => {
    const hit = geos.get(key);
    if (hit) return `USE ${hit}`;
    const id = name('G');
    geos.set(key, id);
    return `DEF ${id} ${body}`;
  };

  const indexed = (mesh, doubleSided) => {
    const solid = !doubleSided;
    if (mesh.kind === 'lines') {
      const idx = [];
      for (let i = 0; i < mesh.indices.length; i += 2) idx.push(mesh.indices[i], mesh.indices[i + 1], -1);
      return `IndexedLineSet { coord Coordinate { point [ ${numList(mesh.positions)} ] } coordIndex [ ${numList(idx, 16)} ] }`;
    }
    const idx = [];
    for (let i = 0; i < mesh.indices.length; i += 3) idx.push(mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2], -1);
    const normal = mesh.normals ? ` normal Normal { vector [ ${numList(mesh.normals)} ] }` : '';
    return `IndexedFaceSet {${keep('solid', bool(solid), 'TRUE')} coord Coordinate { point [ ${numList(mesh.positions)} ] }${normal} coordIndex [ ${numList(idx, 16)} ] }`;
  };

  const geometryOf = (solid, doubleSided) => {
    const key = `${solid.key}:${doubleSided ? 1 : 0}`;
    if (solid.kind === 'box') {
      const s = solid.size;
      return define(key, `Box {${keep('size', `${n(s[0])} ${n(s[1])} ${n(s[2])}`, '2 2 2')}${keep('solid', bool(!doubleSided), 'TRUE')} }`);
    }
    if (solid.kind === 'sphere') return define(key, `Sphere {${keep('radius', n(solid.radius), '1')}${keep('solid', bool(!doubleSided), 'TRUE')} }`);
    if (solid.kind === 'cylinder') {
      const caps = solid.caps !== false;
      return define(key, `Cylinder {${keep('radius', n(solid.radius), '1')}${keep('height', n(solid.height), '2')}${keep('top', bool(caps), 'TRUE')}${keep('bottom', bool(caps), 'TRUE')}${keep('solid', bool(caps && !doubleSided), 'TRUE')} }`);
    }
    if (solid.kind === 'cone') {
      const caps = solid.caps !== false;
      return define(key, `Cone {${keep('bottomRadius', n(solid.radius), '1')}${keep('height', n(solid.height), '2')}${keep('bottom', bool(caps), 'TRUE')}${keep('solid', bool(caps && !doubleSided), 'TRUE')} }`);
    }
    const extrusion = (o) => {
      const scale = o.scale ? ` scale [ ${o.scale} ]` : '';
      return `Extrusion {${keep('solid', bool(o.solid), 'TRUE')} creaseAngle 0.8${keep('beginCap', bool(o.begin), 'TRUE')}${keep('endCap', bool(o.end), 'TRUE')} crossSection [ ${numList(o.cross)} ] spine [ ${numList(o.spine, 9)} ]${scale} }`;
    };
    if (solid.kind === 'frustum') {
      const cross = circle2(1, solid.segments);
      const h = solid.height;
      const caps = solid.caps !== false;
      return define(key, extrusion({
        solid: caps && !doubleSided,
        begin: caps,
        end: caps,
        cross,
        spine: [0, -h / 2, 0, 0, h / 2, 0],
        scale: `${n(solid.radius)} ${n(solid.radius)} ${n(solid.radiusTop)} ${n(solid.radiusTop)}`,
      }));
    }
    if (solid.kind === 'torus') {
      add('torus');
      return define(key, extrusion({ solid: true, begin: false, end: false, cross: circle2(solid.tube, solid.tubeSegments), spine: circularSpine(solid.radius, solid.segments) }));
    }
    if (solid.kind === 'revolve') {
      add('revolve');
      const cs = [];
      for (let i = 0; i < solid.points.length; i += 2) cs.push(solid.points[i] - 1, solid.points[i + 1]);
      const cross = solid.closed ? close2(cs) : cs;
      const full = solid.angle >= 360 - 1e-6;
      const steps = Math.max(3, solid.segments | 0);
      const spine = [];
      for (let i = 0; i <= steps; i++) {
        const a = (Math.min(solid.angle, 360) * Math.PI / 180) * (full ? (i % steps) / steps : i / steps);
        spine.push(Math.cos(a), 0, -Math.sin(a));
      }
      const cap = !full && solid.closed;
      return define(key, extrusion({ solid: !doubleSided, begin: cap, end: cap, cross, spine }));
    }
    if (solid.kind === 'extrude') {
      const holed = solid.regions.length !== 1 || solid.regions[0].holes.length > 0;
      if (holed) return null;
      add('extrude');
      const loop = solid.regions[0].outer;
      const cs = [];
      for (let i = 0; i < loop.length; i += 2) cs.push(loop[i], -loop[i + 1]);
      return define(key, extrusion({ solid: true, begin: true, end: true, cross: close2(cs), spine: [0, 0, 0, 0, solid.depth, 0] }));
    }
    if (solid.kind === 'plane') {
      add('plane');
      const w = solid.width, d = solid.depth;
      const pos = [-w / 2, 0, d / 2, w / 2, 0, d / 2, w / 2, 0, -d / 2, -w / 2, 0, -d / 2];
      const mesh = { kind: 'mesh', positions: pos, normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] };
      return define(key, indexed(mesh, true));
    }
    return null;
  };

  const meshGeometry = (mesh, doubleSided) => define(`${mesh.key}:${doubleSided ? 1 : 0}`, indexed(mesh, doubleSided));

  const transformOf = (matrix) => {
    if (!matrix) return '';
    const t = trsOf(matrix);
    if (!t || t.identity) return t ? '' : null;
    const parts = [];
    if (!t.noTrans) parts.push(`translation ${n(t.translation[0])} ${n(t.translation[1])} ${n(t.translation[2])}`);
    if (!t.noRot) {
      const a = axisAngle(t.rotation);
      parts.push(`rotation ${n(a.axis[0])} ${n(a.axis[1])} ${n(a.axis[2])} ${n(a.angle)}`);
    }
    if (!t.noScale) parts.push(`scale ${n(t.scale[0])} ${n(t.scale[1])} ${n(t.scale[2])}`);
    return parts.join(' ');
  };

  const lines = [];
  const emit = (node, depth) => {
    if (!node) return;
    const pad = '  '.repeat(depth);
    if (node.kind === 'repeat') {
      add('repeat', node.count);
      for (const acc of repeatCopies(node)) {
        emit({ kind: 'group', matrix: acc, children: node.children, own: node.own }, depth);
      }
      return;
    }
    if (node.kind === 'scatter') {
      add('scatter', node.params.count);
      for (const copy of scatterCopies(node)) {
        const children = copy.material ? node.children.map((c) => paint(c, copy.material, null, model.resolve)) : node.children;
        emit({ kind: 'group', matrix: copy.matrix, children, own: node.own }, depth);
      }
      return;
    }
    if (node.kind === 'group') {
      const fields = transformOf(node.matrix);
      if (fields === null) {
        add('shear');
        for (const c of node.children) emit(bakedUnder(c, node.matrix), depth);
        return;
      }
      const saved = lines.length;
      for (const c of node.children) emit(c, depth + 1);
      const body = lines.splice(saved);
      if (!body.length) return;
      if (!fields) {
        lines.push(...body.map((l) => (l.startsWith('  ') ? l.slice(2) : l)));
        return;
      }
      lines.push(`${pad}Transform { ${fields} children [`);
      lines.push(...body);
      lines.push(`${pad}] }`);
      return;
    }
    emitShape(node, depth);
  };

  const bakedUnder = (node, parent) => {
    const local = node.matrix || null;
    const world = mat4.createF64();
    if (local) mat4.multiply(world, parent, local);
    else world.set(parent);
    if (node.kind === 'shape') {
      const space = mat4.createF64();
      const basis = node.solid.kind === 'mesh' || node.solid.kind === 'lines' ? local : (node.meshMatrix || local);
      if (basis) mat4.multiply(space, parent, basis);
      else space.set(parent);
      const mesh = node.solid.kind === 'mesh' || node.solid.kind === 'lines' ? node.solid : model.bakedMesh(node.entry);
      return { ...node, matrix: null, meshMatrix: null, solid: bakeMesh(mesh, space) };
    }
    if (node.kind === 'repeat') {
      const copies = repeatCopies(node).map((acc) => {
        const m = mat4.createF64();
        mat4.multiply(m, world, acc);
        return { kind: 'group', matrix: null, children: node.children.map((c) => bakedUnder(c, m)), own: NO_OWN };
      });
      return { kind: 'group', matrix: null, children: copies, own: node.own };
    }
    if (node.kind === 'scatter') {
      const copies = scatterCopies(node).map((copy) => {
        const m = mat4.createF64();
        mat4.multiply(m, world, copy.matrix);
        const kids = copy.material ? node.children.map((c) => paint(c, copy.material, null, model.resolve)) : node.children;
        return { kind: 'group', matrix: null, children: kids.map((c) => bakedUnder(c, m)), own: NO_OWN };
      });
      return { kind: 'group', matrix: null, children: copies, own: node.own };
    }
    const children = (node.children || []).map((c) => bakedUnder(c, world));
    return { kind: 'group', matrix: null, children, own: node.own };
  };

  const emitShape = (node, depth) => {
    const pad = '  '.repeat(depth);
    let shape = node;
    let fields = transformOf(shape.matrix);
    if (fields === null) {
      add('shear');
      const mesh = shape.solid.kind === 'mesh' || shape.solid.kind === 'lines' ? shape.solid : model.bakedMesh(shape.entry);
      const baked = bakeMesh(mesh, shape.solid.kind === 'mesh' || shape.solid.kind === 'lines' ? shape.matrix : shape.meshMatrix);
      shape = { ...shape, matrix: null, solid: baked };
      fields = '';
    }
    const app = appearance(shape.material);
    let geom = geometryOf(shape.solid, shape.doubleSided);
    let matrix = shape.matrix;
    if (shape.solid.kind === 'capsule') {
      add('capsule');
      geom = capsule(shape, app);
    } else if (shape.solid.kind === 'extrude' && geom) {
      matrix = composeExtrude(matrix, shape.solid);
      fields = transformOf(matrix);
      if (fields === null && matrix) {
        add('shear');
        const mesh = model.bakedMesh(shape.entry);
        const baked = bakeMesh(mesh, shape.meshMatrix || matrix);
        geom = meshGeometry(baked, shape.doubleSided);
        fields = '';
      }
    } else if (!geom) {
      const mesh = shape.solid.kind === 'mesh' || shape.solid.kind === 'lines' ? shape.solid : model.bakedMesh(shape.entry);
      geom = meshGeometry(mesh, shape.doubleSided);
      if (shape.solid.kind !== 'mesh' && shape.solid.kind !== 'lines') {
        matrix = shape.meshMatrix;
      }
      fields = transformOf(matrix);
      if (fields === null && matrix) {
        const baked = bakeMesh(mesh, matrix);
        geom = meshGeometry(baked, shape.doubleSided);
        fields = '';
      }
    } else {
      fields = transformOf(matrix);
      if (fields === null && matrix) {
        add('shear');
        const mesh = model.bakedMesh(shape.entry);
        const baked = bakeMesh(mesh, shape.meshMatrix || matrix);
        geom = meshGeometry(baked, shape.doubleSided);
        fields = '';
      }
    }
    const inner = shape.solid.kind === 'capsule'
      ? geom
      : `Shape { geometry ${geom} appearance ${app} }`;
    if (!fields) lines.push(`${pad}${inner}`);
    else lines.push(`${pad}Transform { ${fields} children [ ${inner} ] }`);
  };

  function composeExtrude(matrix, solid) {
    const r = mat4.createF64();
    mat4.fromEulerDeg(r, 90, 0, 0);
    if (solid.center) {
      const t = mat4.createF64();
      t[14] = -solid.depth / 2;
      const tr = mat4.createF64();
      mat4.multiply(tr, t, r);
      r.set(tr);
    }
    if (!matrix) return r;
    const out = mat4.createF64();
    mat4.multiply(out, matrix, r);
    return out;
  }

  const capsule = (shape, app) => {
    const r = shape.solid.radius;
    const h = shape.solid.height;
    const mid = h - 2 * r;
    if (mid <= 1e-6) {
      const geom = define(`sphere:${r}`, `Sphere { radius ${n(r)} }`);
      return `Shape { geometry ${geom} appearance ${app} }`;
    }
    const y = h / 2 - r;
    const cyl = define(`capcyl:${r}:${mid}`, `Cylinder { radius ${n(r)} height ${n(mid)} top FALSE bottom FALSE solid FALSE }`);
    const sph = define(`sphere:${r}`, `Sphere { radius ${n(r)} }`);
    return `Group { children [
      Shape { geometry ${cyl} appearance ${app} }
      Transform { translation 0 ${n(y)} 0 children [ Shape { geometry ${sph} appearance ${app} } ] }
      Transform { translation 0 ${n(-y)} 0 children [ Shape { geometry ${sph} appearance ${app} } ] }
    ] }`;
  };

  emit(model.root, 1);
  for (const light of model.lights) {
    const node = lightNode(light, add);
    if (node) lines.push(`  ${node}`);
  }
  for (const camera of model.cameras) lines.push('  ' + cameraNode(camera, add));
  if (model.environment && model.environment.explicit) {
    const s = model.environment.sky || model.environment.background;
    lines.push(`  Background { skyColor [ ${rgb(s)} ] }`);
  }

  if (emissiveClamped) notes.push(`${emissiveClamped.toLocaleString('en-US')} emissive colour${emissiveClamped === 1 ? '' : 's'} clamped to 0..1 (X3D emissiveColor).`);
  const say = (key, text) => { if (tally.get(key)) notes.push(text(tally.get(key))); };
  say('capsule', (k) => `${k.toLocaleString('en-US')} capsule${k === 1 ? '' : 's'} written as an open cylinder and two spheres (X3D has no capsule).`);
  say('torus', (k) => `${k.toLocaleString('en-US')} torus${k === 1 ? '' : 'es'} written as Extrusion (X3D has no torus).`);
  say('revolve', (k) => `${k.toLocaleString('en-US')} revolve${k === 1 ? '' : 's'} written as Extrusion along a circular spine.`);
  say('extrude', (k) => `${k.toLocaleString('en-US')} extrusion${k === 1 ? '' : 's'} written as Extrusion; a +90° rotation about X turns the spine from Y onto Z.`);
  say('plane', (k) => `${k.toLocaleString('en-US')} plane${k === 1 ? '' : 's'} written as two triangles (X3D has no plane primitive).`);
  say('repeat', (k) => `${k.toLocaleString('en-US')} repeated copies expanded into transforms (X3D has no repeat node); the geometry is shared.`);
  say('scatter', (k) => `${k.toLocaleString('en-US')} scattered copies expanded into transforms (X3D has no scatter node); the geometry is shared.`);
  say('shear', (k) => `${k.toLocaleString('en-US')} sheared transform${k === 1 ? '' : 's'} baked into vertices (an X3D Transform is translation, rotation and scale).`);
  say('ambient', (k) => `${k.toLocaleString('en-US')} ambient or hemisphere light${k === 1 ? '' : 's'} omitted (X3D has no such light).`);
  say('range', (k) => `${k.toLocaleString('en-US')} unlimited point or spot light${k === 1 ? '' : 's'} given a radius of 1000000 (X3D lights cut off at their radius).`);

  const head = ['#X3D V4.0 utf8', 'PROFILE Immersive', 'COMPONENT Shape:2'];
  if (model.unit !== 'm') head.push(`UNIT length ${UNIT_NAME[model.unit] || 'Unit'} ${n(metresPerUnit(model.unit))}`);
  const body = lines.join('\n');
  const text = `${head.join('\n')}\nGroup {\n  children [\n${body}\n  ]\n}\n`;
  return { text, notes };
}

function lightNode(light, add) {
  const max = Math.max(light.color[0], light.color[1], light.color[2], 1e-8);
  const col = light.color.map((v) => v / max);
  const intensity = n(max);
  const colour = rgb(col);
  if (light.type === 'ambient' || light.type === 'hemisphere') {
    add('ambient');
    return '';
  }
  if (light.type === 'directional') {
    const d = light.direction;
    return `DirectionalLight { direction ${n(d[0])} ${n(d[1])} ${n(d[2])} color ${colour} intensity ${intensity} global TRUE }`;
  }
  const p = light.position;
  let radius = light.range;
  if (!(radius > 0)) {
    radius = 1e6;
    add('range');
  }
  if (light.type === 'spot') {
    const d = light.direction;
    const cut = Math.acos(Math.min(1, Math.max(-1, light.outer)));
    const beam = Math.acos(Math.min(1, Math.max(-1, light.inner)));
    return `SpotLight { location ${n(p[0])} ${n(p[1])} ${n(p[2])} direction ${n(d[0])} ${n(d[1])} ${n(d[2])} cutOffAngle ${n(cut)} beamWidth ${n(beam)} radius ${n(radius)} color ${colour} intensity ${intensity} }`;
  }
  return `PointLight { location ${n(p[0])} ${n(p[1])} ${n(p[2])} radius ${n(radius)} color ${colour} intensity ${intensity} }`;
}

function cameraNode(camera, add) {
  const eye = camera.position;
  const q = viewQuat(eye, camera.target, camera.up);
  const a = axisAngle(q);
  const ori = `${n(a.axis[0])} ${n(a.axis[1])} ${n(a.axis[2])} ${n(a.angle)}`;
  const pos = `${n(eye[0])} ${n(eye[1])} ${n(eye[2])}`;
  if (camera.type === 'orthographic') {
    const hh = camera.height / 2;
    const hw = hh * (camera.aspect || 1);
    return `OrthoViewpoint { position ${pos} orientation ${ori} fieldOfView [ ${n(-hw)} ${n(-hh)} ${n(hw)} ${n(hh)} ] }`;
  }
  if (camera.aspect && Math.abs(camera.aspect - 1) > 1e-6) add('aspect');
  const fov = ((camera.fov || 45) * Math.PI) / 180;
  return `Viewpoint { position ${pos} orientation ${ori} fieldOfView ${n(fov)} }`;
}

/** Quaternion [x, y, z, w] rotating the default camera (−Z forward, +Y up) onto this view. */
function viewQuat(eye, target, up) {
  // the renderer draws the camera with lookAt, so the export takes its axes from
  // the same matrix: the rotation rows are right, up and back
  const m = mat4.lookAt(mat4.createF64(), eye, target, up);
  return mat4.quatFromRotationMatrix([m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]);
}

const HEADER = /^\s*#X3D[^\n]*\n?/;

/**
 * Read a Classic VRML X3D file into ES3D markup. XML X3D is accepted for the
 * same node subset. USDC-style binary is rejected by the caller.
 * @returns {{text: string, notes: string[]}}
 */
export function importX3D(text) {
  const notes = [];
  const trimmed = String(text).replace(/^\uFEFF/, '');
  if (/^\s*<\?xml|^\s*<X3D[\s>]/i.test(trimmed)) return importX3DXml(trimmed, notes);
  const body = trimmed.replace(HEADER, '');
  const tokens = tokenize(body);
  const ctx = newContext(notes);
  let i = 0;
  const nodes = [];
  while (i < tokens.length) {
    if (tokens[i].t === 'word' && STATEMENTS.has(tokens[i].v)) {
      if (tokens[i].v === 'ROUTE') notes.push('A ROUTE was ignored.');
      const end = skipStatement(tokens, i);
      if (tokens[i].v === 'UNIT') readUnit(tokens.slice(i + 1, end).map((t) => t.v), ctx);
      i = end;
      continue;
    }
    const step = parseNode(tokens, i, ctx.defs);
    if (!step) break;
    nodes.push(step.node);
    i = step.i;
  }
  return { text: documentOf(nodes, ctx), notes };
}

/** Statements that are not nodes. */
const STATEMENTS = new Set(['PROFILE', 'COMPONENT', 'UNIT', 'META', 'ROUTE']);

/** What the writers share: notes, nodes by DEF name, and the materials and ids written so far. */
function newContext(notes) {
  return { notes, defs: new Map(), materials: [], materialIds: new Map(), ids: new Set(), unit: 'm' };
}

/**
 * Read a UNIT statement, given as its words: `length Millimeters 0.001` or the
 * attributes of an XML <unit>. A length unit ES3D knows becomes the document's
 * unit. Any other factor has no ES3D unit, so the lengths stay as written and a
 * note says so.
 */
function readUnit(words, ctx) {
  const [category, name, factorText] = words;
  if (category !== 'length') return;
  const factor = Number(factorText);
  if (!(factor > 0) || !Number.isFinite(factor)) {
    ctx.notes.push(`UNIT length ${name} ${factorText} was ignored: the factor is not a positive number.`);
    return;
  }
  const unit = Object.keys(METRES_PER_UNIT).find((u) => Math.abs(METRES_PER_UNIT[u] - factor) < 1e-9 * factor);
  if (unit) {
    ctx.unit = unit;
    ctx.notes.push(`UNIT length ${name} ${factorText}: lengths are in ${UNIT_WORD[unit]}.`);
  } else {
    ctx.notes.push(`UNIT length ${name} ${factorText} is not a unit ES3D knows; lengths were kept as written.`);
  }
}

const UNIT_WORD = { m: 'metres', cm: 'centimetres', mm: 'millimetres', km: 'kilometres', in: 'inches', ft: 'feet' };

function documentOf(nodes, ctx) {
  const parts = nodes.map((node) => emitEs3d(node, ctx)).filter(Boolean);
  const unit = ctx.unit !== 'm' ? ` unit="${ctx.unit}"` : '';
  return `<es3d version="1"${unit}>\n${[...ctx.materials, ...parts].join('\n')}\n</es3d>\n`;
}

/** The node itself, or the one it names with USE; null when there is none. */
function resolved(node, ctx) {
  if (!node) return null;
  if (node.use) return ctx.defs.get(node.use) || null;
  return node.name ? node : null;
}

/** An ES3D id for a DEF name: X3D allows characters that ES3D ids do not. */
function idFor(name) {
  const id = String(name).replace(/[^A-Za-z0-9_.:-]/g, '_');
  return /^[A-Za-z_]/.test(id) ? id : `_${id}`;
}

/** The id attribute of a node with a DEF; only the first node of a name gets it. */
function idAttr(node, ctx) {
  if (!node.def) return '';
  const id = idFor(node.def);
  if (ctx.ids.has(id)) return '';
  ctx.ids.add(id);
  return ` id="${id}"`;
}

const isSpace = (c) => c === 32 || c === 44 || (c >= 9 && c <= 13);

/** The characters that end a word: spaces, commas, brackets, quotes and comments. */
function endsWord(text, i) {
  const c = text.charCodeAt(i);
  if (c > 125) return /\s/.test(text[i]);
  return isSpace(c) || c === 123 || c === 125 || c === 91 || c === 93 || c === 34 || c === 35;
}

/** The quoted string that starts at i, with its escapes resolved. */
function quoted(text, i) {
  let v = '';
  let j = i + 1;
  while (j < text.length && text[j] !== '"') {
    if (text[j] === '\\') j++;
    v += text[j++] || '';
  }
  return { v, end: j + 1 };
}

/**
 * The numbers between the bracket at i and its end as one token, or null when
 * the list holds anything else. Coordinates and indices are most of a file.
 */
function numericList(text, i) {
  const v = [];
  let at = i + 1;
  for (;;) {
    while (isSpace(text.charCodeAt(at))) at++;
    if (text.charCodeAt(at) === 93) return v.length ? { v, end: at + 1 } : null;
    const end = numberEnd(text, at);
    if (end === at || end >= text.length || !endsWord(text, end)) return null;
    const value = decimal(text, at, end);
    if (!Number.isFinite(value)) throw new Error(`X3D number must be a finite number (found ${text.slice(at, end)}).`);
    v.push(value);
    at = end;
  }
}

function tokenize(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '#') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (c === '"') {
      const { v, end } = quoted(text, i);
      out.push({ t: 'string', v });
      i = end;
    } else if (c === '{' || c === '}' || c === '[' || c === ']') {
      const list = c === '[' ? numericList(text, i) : null;
      out.push(list ? { t: 'list', v: list.v } : { t: c, v: c });
      i = list ? list.end : i + 1;
    } else if (endsWord(text, i)) i++;
    else {
      let end = i + 1;
      while (end < text.length && !endsWord(text, end)) end++;
      if (numberEnd(text, i) === end) {
        const value = decimal(text, i, end);
        if (!Number.isFinite(value)) throw new Error(`X3D number must be a finite number (found ${text.slice(i, end)}).`);
        out.push({ t: 'num', v: value });
      } else out.push({ t: 'word', v: text.slice(i, end) });
      i = end;
    }
  }
  return out;
}

/** The index after a statement: the next statement or node. */
function skipStatement(tokens, i) {
  for (i++; i < tokens.length; i++) {
    const next = tokens[i + 1];
    if (tokens[i].t === 'word' && (STATEMENTS.has(tokens[i].v) || tokens[i].v === 'DEF' || (next && next.t === '{'))) break;
  }
  return i;
}

function parseNode(tokens, i, defs) {
  if (i >= tokens.length || tokens[i].t !== 'word') return null;
  let def = null;
  if (tokens[i].v === 'DEF') {
    def = tokens[i + 1] && tokens[i + 1].v;
    i += 2;
  } else if (tokens[i].v === 'USE') {
    const id = tokens[i + 1] && tokens[i + 1].v;
    return { node: { use: id }, i: i + 2 };
  }
  if (!tokens[i] || tokens[i].t !== 'word') return null;
  const name = tokens[i].v;
  i++;
  if (!tokens[i] || tokens[i].t !== '{') return { node: { name, fields: {}, def }, i };
  i++;
  const fields = {};
  while (i < tokens.length && tokens[i].t !== '}') {
    if (tokens[i].t !== 'word') { i++; continue; }
    const key = tokens[i++].v;
    // Classic X3D may write a list without brackets: it runs on to the next field name.
    const size = FIELD_SIZE[name] && FIELD_SIZE[name][key];
    if (size && size !== 1 && tokens[i] && (tokens[i].t === 'num' || nonFiniteWord(tokens[i]))) {
      if (nonFiniteWord(tokens[i])) refuseNonFinite(tokens[i].v, key);
      const got = takeNumbers(tokens, i, size > 0 ? size : undefined, key);
      fields[key] = got.list;
      i = got.i;
      if (size > 0 && tokens[i] && tokens[i].t === 'num') refuseField(name, key, [...got.list, tokens[i].v]);
      continue;
    }
    if (VEC[key] && tokens[i] && (tokens[i].t === 'num' || nonFiniteWord(tokens[i]))) {
      if (nonFiniteWord(tokens[i])) refuseNonFinite(tokens[i].v, key);
      const got = takeNumbers(tokens, i, VEC[key] || undefined, key);
      fields[key] = VEC[key] === 1 ? got.list[0] : got.list;
      i = got.i;
      if (FIELD_SIZE[name] && FIELD_SIZE[name][key] && tokens[i] && tokens[i].t === 'num') refuseField(name, key, [...got.list, tokens[i].v]);
      continue;
    }
    const value = parseValue(tokens, i, defs);
    fields[key] = value.v;
    if (NUMBER_FIELD.has(key)) checkFiniteField(fields[key], key);
    i = value.i;
    if (FIELD_SIZE[name] && FIELD_SIZE[name][key] && tokens[i] && tokens[i].t === 'num') refuseField(name, key, [value.v, tokens[i].v]);
  }
  if (tokens[i] && tokens[i].t === '}') i++;
  checkFields(name, fields);
  const node = { name, fields, def };
  if (def) defs.set(def, node);
  return { node, i };
}

function parseValue(tokens, i, defs) {
  const tok = tokens[i];
  if (!tok) return { v: null, i };
  if (tok.t === '{') return { v: null, i };
  if (tok.t === 'list') return { v: tok.v, i: i + 1 };
  if (tok.t === '[') {
    i++;
    const list = [];
    while (i < tokens.length && tokens[i].t !== ']') {
      if (tokens[i].t === 'word' && tokens[i + 1] && tokens[i + 1].t === '{') {
        const step = parseNode(tokens, i, defs);
        if (!step) break;
        list.push(step.node);
        i = step.i;
        continue;
      }
      if (tokens[i].t === 'word' && (tokens[i].v === 'DEF' || tokens[i].v === 'USE')) {
        const step = parseNode(tokens, i, defs);
        if (!step) break;
        list.push(step.node);
        i = step.i;
        continue;
      }
      if (tokens[i].t === 'num') list.push(tokens[i++].v);
      else if (tokens[i].t === 'word') list.push(tokens[i++].v);
      else if (tokens[i].t === 'string') list.push(tokens[i++].v);
      else i++;
    }
    if (tokens[i] && tokens[i].t === ']') i++;
    return { v: list, i };
  }
  if (tok.t === 'word' && (tok.v === 'DEF' || tok.v === 'USE' || (tokens[i + 1] && tokens[i + 1].t === '{'))) {
    const step = parseNode(tokens, i, defs);
    return { v: step ? step.node : null, i: step ? step.i : i + 1 };
  }
  if (tok.t === 'num' || tok.t === 'word' || tok.t === 'string') return { v: tok.v, i: i + 1 };
  return { v: null, i: i + 1 };
}

const VEC = {
  translation: 3, rotation: 4, scale: 3, scaleOrientation: 4, size: 3, center: 3, point: 0,
  baseColor: 3, emissiveColor: 3, diffuseColor: 3, color: 3,
  location: 3, direction: 3, position: 3, orientation: 4,
};

/** Fields whose values are numbers. A string field may spell NaN or Infinity. */
const NUMBER_FIELD = new Set([
  ...Object.keys(VEC),
  'radius', 'height', 'bottomRadius', 'topRadius',
  'creaseAngle', 'metallic', 'roughness', 'transparency', 'shininess', 'ambientIntensity',
  'intensity', 'cutOffAngle', 'beamWidth', 'orientation', 'fieldOfView',
  'coordIndex', 'crossSection', 'spine', 'specularColor',
]);

/**
 * How many numbers the fields the importer reads hold. A negative count is a list of tuples of that
 * size, which may be empty. The same name can differ between nodes: an Extrusion has one scale per
 * spine point.
 */
const LIGHT_FIELDS = { color: 3, location: 3, direction: 3, intensity: 1 };
const INDEXED_FIELDS = { coordIndex: -1 };
const FIELD_SIZE = {
  Transform: { translation: 3, rotation: 4, scale: 3, scaleOrientation: 4, center: 3 },
  Box: { size: 3 },
  Sphere: { radius: 1 },
  Cylinder: { radius: 1, height: 1 },
  Cone: { bottomRadius: 1, height: 1 },
  Extrusion: { crossSection: -2, spine: -3, scale: -2 },
  Coordinate: { point: -3 },
  IndexedFaceSet: INDEXED_FIELDS,
  IndexedLineSet: INDEXED_FIELDS,
  Material: { diffuseColor: 3, emissiveColor: 3, transparency: 1 },
  PhysicalMaterial: { baseColor: 3, emissiveColor: 3, metallic: 1, roughness: 1, transparency: 1 },
  UnlitMaterial: { emissiveColor: 3, transparency: 1 },
  DirectionalLight: LIGHT_FIELDS,
  PointLight: LIGHT_FIELDS,
  SpotLight: LIGHT_FIELDS,
  Viewpoint: { position: 3, orientation: 4, fieldOfView: 1 },
  OrthoViewpoint: { position: 3, orientation: 4, fieldOfView: 4 },
};

function refuseField(name, field, value) {
  const size = FIELD_SIZE[name][field];
  const wanted = size === 1 ? 'a finite number' : size > 0 ? `${size} finite numbers` : size === -1 ? 'a list of finite numbers' : `a list of ${-size} finite numbers each`;
  const list = Array.isArray(value) ? value : [value];
  const found = list.slice(0, 8).map((v) => (v === null || typeof v === 'object' ? 'no number' : v)).join(' ') + (list.length > 8 ? ' …' : '');
  throw new Error(`X3D ${name} ${field} must be ${wanted} (found ${found.trim() || 'nothing'}).`);
}

/** A field that is there has to be the numbers it needs; one that is left out takes its X3D default. */
function checkFields(name, fields) {
  const sizes = FIELD_SIZE[name];
  if (!sizes) return;
  for (const field in sizes) {
    const value = fields[field];
    if (value === undefined) continue;
    const size = sizes[field];
    if (size < 0 && value === '') continue;
    if (size === 1 && Array.isArray(value) && value.length === 1) fields[field] = value[0];
    const list = Array.isArray(fields[field]) ? fields[field] : [fields[field]];
    if (size < 0 ? list.length % size : list.length !== size) refuseField(name, field, value);
    for (let i = 0; i < list.length; i++) if (typeof list[i] !== 'number') refuseField(name, field, value);
  }
}

/** NaN and Infinity are words in Classic X3D; a written number can also overflow. */
const NONFINITE_WORD = /^[+-]?(?:NaN|Infinity)$/;

function nonFiniteWord(tok) {
  return tok && tok.t === 'word' && NONFINITE_WORD.test(tok.v);
}

function refuseNonFinite(value, field) {
  throw new Error(`X3D ${field} must be a finite number (found ${value}).`);
}

function checkFiniteValue(value, field) {
  if (typeof value === 'number' && !Number.isFinite(value)) refuseNonFinite(value, field);
  if (typeof value === 'string' && NONFINITE_WORD.test(value)) refuseNonFinite(value, field);
}

function checkFiniteField(value, field) {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object') continue;
      checkFiniteValue(item, field);
    }
    return;
  }
  checkFiniteValue(value, field);
}

function numericWord(word) {
  if (NONFINITE_WORD.test(word)) return true;
  const end = numberEnd(word, 0);
  return end > 0 && end === word.length;
}

function takeNumbers(tokens, i, count, field) {
  const list = [];
  const limit = count || 1e9;
  while (list.length < limit && tokens[i]) {
    if (tokens[i].t === 'num') {
      if (!Number.isFinite(tokens[i].v)) refuseNonFinite(tokens[i].v, field);
      list.push(tokens[i++].v);
      continue;
    }
    if (nonFiniteWord(tokens[i])) refuseNonFinite(tokens[i].v, field);
    break;
  }
  return { list, i };
}

function numAttr(list, count) {
  if (typeof list === 'number') {
    if (!Number.isFinite(list)) refuseNonFinite(list, 'number');
    return [list];
  }
  if (!Array.isArray(list)) return null;
  const nums = [];
  for (const v of list) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) refuseNonFinite(v, 'number');
      nums.push(v);
    } else if (typeof v === 'string' && NONFINITE_WORD.test(v)) refuseNonFinite(v, 'number');
  }
  return nums.slice(0, count);
}

const GROUPS = new Set(['Transform', 'Group', 'Anchor', 'Collision', 'Switch', 'Billboard']);
const LIGHTS = new Set(['DirectionalLight', 'PointLight', 'SpotLight']);
const SETTINGS = new Set(['WorldInfo', 'Background', 'NavigationInfo']);

function emitEs3d(node, ctx) {
  if (!node) return '';
  if (node.use) {
    const id = idFor(node.use);
    if (ctx.ids.has(id)) return `<use ref="${id}"/>`;
    ctx.notes.push(`USE ${node.use} was omitted: nothing of that name was imported.`);
    return '';
  }
  if (GROUPS.has(node.name)) return emitGroup(node, ctx);
  if (node.name === 'Shape') {
    const { geometry, appearance } = node.fields || {};
    // geometry USE G names a node defined earlier; draw that geometry here too
    const geom = resolved(geometry, ctx);
    return geom ? emitGeom(geom, idAttr(node, ctx), shapeStyle(appearance, geom, ctx), ctx) : '';
  }
  if (isGeom(node.name)) return emitGeom(node, idAttr(node, ctx), shapeStyle(null, node, ctx), ctx);
  if (LIGHTS.has(node.name)) return emitLight(node, idAttr(node, ctx));
  if (node.name === 'Viewpoint' || node.name === 'OrthoViewpoint') return emitCamera(node, idAttr(node, ctx), ctx);
  if (!SETTINGS.has(node.name)) ctx.notes.push(`${node.name} was omitted.`);
  return '';
}

function emitGroup(node, ctx) {
  const f = node.fields || {};
  if (node.name !== 'Transform' && node.name !== 'Group') ctx.notes.push(`<${node.name}> was written as a group.`);
  const id = idAttr(node, ctx);
  const body = listNodes(f.children).map((c) => emitEs3d(c, ctx)).filter(Boolean).join('\n');
  return `<group${id}${x3dTransform(f)}>\n${body}\n</group>`;
}

function listNodes(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter((v) => v && (v.name || v.use));
  if (value.name || value.use) return [value];
  return [];
}

function isGeom(name) {
  return name === 'Box' || name === 'Sphere' || name === 'Cylinder' || name === 'Cone' || name === 'Extrusion' || name === 'IndexedFaceSet' || name === 'IndexedLineSet';
}

function x3dMatrix(f) {
  const full = (list, count) => {
    const nums = numAttr(Array.isArray(list) ? list : null, count);
    return nums && nums.length >= count ? nums : null;
  };
  const t = full(f.translation, 3);
  const s = full(f.scale, 3);
  const r = full(f.rotation, 4);
  const c = full(f.center, 3);
  const so = full(f.scaleOrientation, 4);
  if (!t && !s && !r) return null;
  // X3D places a point by T * C * R * SR * S * SR^-1 * C^-1.
  const out = mat4.createF64();
  const apply = (m) => {
    const next = mat4.createF64();
    mat4.multiply(next, out, m);
    out.set(next);
  };
  const shift = (x, y, z) => {
    const m = mat4.createF64();
    m[12] = x;
    m[13] = y;
    m[14] = z;
    return m;
  };
  const turn = (rot) => {
    const m = mat4.createF64();
    const q = quatFromAxis(rot[0], rot[1], rot[2], rot[3]);
    mat4.fromQuat(m, q[0], q[1], q[2], q[3]);
    return m;
  };
  if (t) apply(shift(t[0], t[1], t[2]));
  if (c) apply(shift(c[0], c[1], c[2]));
  if (r) apply(turn(r));
  if (s) {
    if (so) apply(turn(so));
    const sm = mat4.createF64();
    sm[0] = s[0];
    sm[5] = s[1];
    sm[10] = s[2];
    apply(sm);
    if (so) apply(turn([so[0], so[1], so[2], -so[3]]));
  }
  if (c) apply(shift(-c[0], -c[1], -c[2]));
  return out;
}

function x3dTransform(f) {
  const m = x3dMatrix(f);
  if (!m) return '';
  const text = matrixToTransformString(m, (v) => n(v));
  return text ? ` transform="${text}"` : '';
}

function quatFromAxis(x, y, z, angle) {
  const l = Math.hypot(x, y, z) || 1;
  const h = angle / 2;
  const s = Math.sin(h);
  return [(x / l) * s, (y / l) * s, (z / l) * s, Math.cos(h)];
}

/**
 * The appearance of a shape. X3D `solid FALSE` draws both sides of every face, which ES3D says with
 * `doubleSided` on the material, so such a geometry gets a material that has it. A geometry that
 * leaves `solid` at its default keeps the plain appearance.
 */
function shapeStyle(appearance, geom, ctx) {
  const bothSides = !!geom.fields && geom.fields.solid === 'FALSE';
  return materialAttrs(appearance, ctx, bothSides);
}

/** The material attribute for a shape drawn on both sides: the appearance's numbers plus `doubleSided`. */
function bothSidesMaterial(bits, ctx) {
  const text = [...bits, 'doubleSided="true"'].join(' ');
  let id = ctx.materialIds.get(text);
  if (!id) {
    // a node of the file may already have the name
    for (let k = ctx.materials.length; !id || ctx.ids.has(id) || ctx.defs.has(id); k++) id = `m${k}`;
    ctx.ids.add(id);
    ctx.materialIds.set(text, id);
    ctx.materials.push(`<material id="${id}" ${text}/>`);
  }
  return ` material="${id}"`;
}

/** The emissiveColor of a material, null when it is left out. Anything but three numbers is refused. */
function emissiveOf(mat) {
  const value = mat.fields.emissiveColor;
  if (value === undefined) return null;
  const list = Array.isArray(value) ? value : [value];
  if (list.length !== 3 || !list.every(Number.isFinite)) {
    throw new Error(`X3D ${mat.name} emissiveColor must be 3 finite numbers (found ${list.join(' ')}).`);
  }
  return list;
}

/** The attributes that give a shape its appearance: a colour, or a <material> when there is more to say. */
function materialAttrs(appearance, ctx, bothSides = false) {
  const holder = resolved(appearance, ctx);
  const mat = holder && holder.fields ? resolved(holder.fields.material, ctx) : null;
  // both sides need a material even when the shape has no appearance; its colour stays the default
  if (!mat || !mat.fields) return bothSides ? bothSidesMaterial([], ctx) : '';
  const f = mat.fields;
  if (mat.name === 'Material') ctx.notes.push('A Phong Material was read as a colour (X3D Material is not the glTF model).');
  const physical = mat.name === 'PhysicalMaterial';
  const emissive = emissiveOf(mat);
  const unlit = mat.name === 'UnlitMaterial';
  // a Phong Material with no diffuse colour, as line sets have, is its emissive colour
  const glows = physical || (!unlit && !!f.diffuseColor);
  let base = numAttr(physical ? f.baseColor : f.baseColor || f.diffuseColor || f.emissiveColor, 3);
  if (!base || base.length < 3) {
    if (!physical && !unlit) return bothSides ? bothSidesMaterial([], ctx) : '';
    base = [1, 1, 1];
  }
  const numberOr = (v, fallback) => (typeof v === 'number' ? v : fallback);
  const color = `color="${colorToShortHex(base.map((v) => linearToSrgb(v)))}"`;
  const metallic = numberOr(f.metallic, physical ? 1 : 0);
  const roughness = numberOr(f.roughness, physical ? 1 : 0.5);
  const opacity = 1 - numberOr(f.transparency, 0);
  const bits = [color];
  if (Math.abs(metallic) >= 1e-6) bits.push(`metallic="${n(metallic)}"`);
  if (Math.abs(roughness - 0.5) >= 1e-6) bits.push(`roughness="${n(roughness)}"`);
  if (opacity <= 0.999) bits.push(`opacity="${n(opacity)}"`);
  if (glows && emissive) bits.push(...emissiveAttrs(emissive));
  if (unlit) bits.push('unlit="true"');
  if (bothSides) return bothSidesMaterial(bits, ctx);
  if (bits.length === 1) return ` ${color}`;
  const text = bits.join(' ');
  let id = ctx.materialIds.get(text);
  if (!id) {
    // a node of the file may already have the name
    for (let k = ctx.materials.length; !id || ctx.ids.has(id) || ctx.defs.has(id); k++) id = `m${k}`;
    ctx.ids.add(id);
    ctx.materialIds.set(text, id);
    ctx.materials.push(`<material id="${id}" ${text}/>`);
  }
  return ` material="${id}"`;
}

/** Sides of the fixed tessellation a partial cylinder or cone is written with. */
const ROUND_SIDES = 48;

/**
 * A filled disc of `radius` at height `y`, as a mesh: `up` faces +Y (a top), else −Y (a bottom).
 * The rim points are those of a cylinder or cone with `segments` ROUND_SIDES, so the disc meets the side.
 */
function discMesh(radius, y, up) {
  const pos = [0, y, 0];
  const index = [];
  for (let i = 0; i <= ROUND_SIDES; i++) {
    const ph = ((i % ROUND_SIDES) / ROUND_SIDES) * Math.PI * 2;
    pos.push(radius * Math.cos(ph), y, -radius * Math.sin(ph));
  }
  for (let i = 0; i < ROUND_SIDES; i++) {
    if (up) index.push(0, i + 1, i + 2);
    else index.push(0, i + 2, i + 1);
  }
  return `<mesh positions="${fixedList(pos, DIGITS)}" indices="${intList(index)}"/>`;
}

/**
 * A cylinder or cone that X3D draws with one cap only, or without its side: ES3D's single `caps`
 * flag cannot say that, so the faces that remain are written, the side with a fixed tessellation
 * that the caps' rim matches. The radius and height stay those of the file.
 */
function roundFaces(kind, radius, height, topRadius, top, bottom, side, id, style) {
  const parts = [];
  if (side) parts.push(`<${kind} radius="${n(radius)}" height="${n(height)}" segments="${ROUND_SIDES}" caps="false"/>`);
  if (top) parts.push(discMesh(topRadius, height / 2, true));
  if (bottom) parts.push(discMesh(radius, -height / 2, false));
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0].replace('<mesh', `<mesh${id}${style}`);
  return `<group${id}${style}>\n${parts.join('\n')}\n</group>`;
}

function emitGeom(node, id, style, ctx) {
  const f = node.fields || {};
  if (node.name === 'Box') {
    const s = numAttr(f.size, 3) || [2, 2, 2];
    return `<box${id}${style} size="${n(s[0])} ${n(s[1])} ${n(s[2])}"/>`;
  }
  if (node.name === 'Sphere') {
    const r = typeof f.radius === 'number' ? f.radius : 1;
    return `<sphere${id}${style} radius="${n(r)}"/>`;
  }
  if (node.name === 'Cylinder') {
    const r = typeof f.radius === 'number' ? f.radius : 1;
    const h = typeof f.height === 'number' ? f.height : 2;
    const top = f.top !== 'FALSE';
    const bottom = f.bottom !== 'FALSE';
    if (f.side !== 'FALSE' && top === bottom) {
      return `<cylinder${id}${style} radius="${n(r)}" height="${n(h)}"${top ? '' : ' caps="false"'}/>`;
    }
    return roundFaces('cylinder', r, h, r, top, bottom, f.side !== 'FALSE', id, style);
  }
  if (node.name === 'Cone') {
    const r = typeof f.bottomRadius === 'number' ? f.bottomRadius : 1;
    const h = typeof f.height === 'number' ? f.height : 2;
    const caps = f.bottom !== 'FALSE';
    if (f.side !== 'FALSE') {
      return `<cone${id}${style} radius="${n(r)}" height="${n(h)}"${caps ? '' : ' caps="false"'}/>`;
    }
    return roundFaces('cone', r, h, 0, false, caps, false, id, style);
  }
  if (node.name === 'Extrusion') return emitExtrusion(node, id, style, ctx);
  if (node.name === 'IndexedFaceSet' || node.name === 'IndexedLineSet') return emitIndexed(node, id, style, ctx);
  ctx.notes.push(`${node.name} was omitted.`);
  return '';
}

function emitExtrusion(node, id, style, ctx) {
  const f = node.fields || {};
  const cross = numAttr(f.crossSection, 1e9) || [];
  const spine = numAttr(f.spine, 1e9) || [];
  if (cross.length < 4 || spine.length < 6) {
    ctx.notes.push('An Extrusion had no cross section to import.');
    return '';
  }
  const mesh = tessellateExtrusion(cross, spine, numAttr(f.scale, 1e9), f.beginCap !== 'FALSE', f.endCap !== 'FALSE');
  ctx.notes.push('An Extrusion was imported as a mesh.');
  return `<mesh${id}${style} positions="${fixedList(mesh.positions, DIGITS)}" indices="${intList(mesh.indices)}"/>`;
}

/** Spine cross-section product. A spine along Y uses the identity frame from §13.3.5; a closed spine uses extrusionVertex. */
function tessellateExtrusion(cross, spine, scale, beginCap, endCap) {
  const loop = [];
  for (let i = 0; i + 1 < cross.length; i += 2) loop.push([cross[i], cross[i + 1]]);
  if (loop.length > 1 && Math.hypot(loop[0][0] - loop[loop.length - 1][0], loop[0][1] - loop[loop.length - 1][1]) < 1e-8) loop.pop();
  const pts = [];
  for (let i = 0; i + 2 < spine.length; i += 3) pts.push([spine[i], spine[i + 1], spine[i + 2]]);
  const closed = pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1], pts[0][2] - pts[pts.length - 1][2]) < 1e-6;
  const alongY = pts.every((p) => Math.abs(p[0]) < 1e-6 && Math.abs(p[2]) < 1e-6);
  const ringsN = closed ? pts.length - 1 : pts.length;
  const atScale = (i) => {
    if (!scale || scale.length < 2) return [1, 1];
    return scale.length >= pts.length * 2 ? [scale[i * 2], scale[i * 2 + 1]] : [scale[0], scale[1]];
  };
  const place = (i, sx, sz) => {
    const sc = atScale(i);
    const x = sx * sc[0];
    const z = sz * sc[1];
    const p = pts[i];
    if (alongY) return [p[0] + x, p[1], p[2] + z];
    if (closed) return extrusionVertex(spine, x, z, i);
    return openExtrusionPoint(pts, x, z, i);
  };
  const positions = [];
  const rings = [];
  for (let i = 0; i < ringsN; i++) {
    const ring = [];
    for (const [sx, sz] of loop) {
      const p = place(i, sx, sz);
      ring.push(positions.length / 3);
      positions.push(p[0], p[1], p[2]);
    }
    rings.push(ring);
  }
  // Signed area of the cross section in its (x, z) plane. The wall order
  // follows it, so a clockwise outline and a counter-clockwise one both
  // face outward.
  let area = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    area += p[0] * q[1] - q[0] * p[1];
  }
  const ccw = area > 0;
  const indices = [];
  const segs = closed ? rings.length : rings.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = rings[i];
    const b = rings[closed ? (i + 1) % rings.length : i + 1];
    for (let j = 0; j < a.length; j++) {
      const j2 = (j + 1) % a.length;
      if (ccw) indices.push(a[j], b[j], b[j2], a[j], b[j2], a[j2]);
      else indices.push(a[j], a[j2], b[j2], a[j], b[j2], b[j]);
    }
  }
  const fan = (ring, flip) => {
    for (let j = 1; j < ring.length - 1; j++) indices.push(ring[0], ...(flip ? [ring[j + 1], ring[j]] : [ring[j], ring[j + 1]]));
  };
  if (!closed && beginCap) fan(rings[0], !ccw);
  if (!closed && endCap) fan(rings[rings.length - 1], ccw);
  return { positions, indices };
}

function openExtrusionPoint(pts, sx, sz, index) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const y = index <= 0 ? norm(sub(pts[1], pts[0])) : index >= pts.length - 1 ? norm(sub(pts[pts.length - 1], pts[pts.length - 2])) : norm(sub(pts[index + 1], pts[index - 1]));
  const ref = Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const xAxis = norm(cross(y, ref));
  const zAxis = norm(cross(xAxis, y));
  const p = pts[index];
  return [p[0] + sx * xAxis[0] + sz * zAxis[0], p[1] + sx * xAxis[1] + sz * zAxis[1], p[2] + sx * xAxis[2] + sz * zAxis[2]];
}

function faceIndices(index, ccw) {
  const faces = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 3) {
      for (let k = 1; k < cur.length - 1; k++) {
        if (ccw) faces.push(cur[0], cur[k], cur[k + 1]);
        else faces.push(cur[0], cur[k + 1], cur[k]);
      }
    }
    cur = [];
  };
  for (const v of index) {
    if (v < 0) flush();
    else cur.push(v);
  }
  if (cur.length) flush();
  return faces;
}

function lineStrips(coord, index) {
  const strips = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 2) {
      const pts = [];
      for (const i of cur) {
        const o = i * 3;
        if (o + 2 < coord.length) pts.push(coord[o], coord[o + 1], coord[o + 2]);
      }
      if (pts.length >= 6) strips.push(pts);
    }
    cur = [];
  };
  for (const v of index) {
    if (v < 0) flush();
    else cur.push(v);
  }
  if (cur.length) flush();
  return strips;
}

function emitIndexed(node, id, style, ctx) {
  const f = node.fields || {};
  const holder = resolved(f.coord, ctx);
  const coord = numAttr(holder && holder.fields ? holder.fields.point : f.point, 1e9);
  const index = numAttr(f.coordIndex, 1e9) || [];
  return indexedMarkup(node.name, coord, index, f.ccw !== 'FALSE', id, style, ctx);
}

function indexedMarkup(name, coord, index, ccw, id, style, ctx) {
  if (!coord || coord.length < 3) {
    ctx.notes.push(`An ${name} had no coordinates.`);
    return '';
  }
  if (name === 'IndexedLineSet') {
    const strips = lineStrips(coord, index);
    if (!strips.length) {
      ctx.notes.push('An IndexedLineSet had no lines.');
      return '';
    }
    ctx.notes.push('An IndexedLineSet was imported as polylines.');
    const one = (pts, withId) => `<polyline${withId ? id : ''}${style} points="${fixedList(pts, DIGITS)}"/>`;
    if (strips.length === 1) return one(strips[0], true);
    return `<group${id}>\n${strips.map((pts) => one(pts, false)).join('\n')}\n</group>`;
  }
  const faces = faceIndices(index, ccw);
  ctx.notes.push('An IndexedFaceSet was imported as a mesh.');
  return `<mesh${id}${style} positions="${fixedList(coord, DIGITS)}" indices="${intList(faces)}"/>`;
}

function emitLight(node, id) {
  const f = node.fields || {};
  const type = node.name === 'DirectionalLight' ? 'directional' : node.name === 'SpotLight' ? 'spot' : 'point';
  const color = numAttr(f.color, 3);
  const pos = numAttr(f.location, 3);
  const dir = numAttr(f.direction, 3);
  const parts = [`type="${type}"`];
  if (color) parts.push(`color="${colorToShortHex(color.slice(0, 3).map((v) => linearToSrgb(v)))}"`);
  if (typeof f.intensity === 'number' && f.intensity !== 1) parts.push(`intensity="${n(f.intensity)}"`);
  if (pos) parts.push(`position="${pos.map(n).join(' ')}"`);
  if (dir) parts.push(`direction="${dir.map(n).join(' ')}"`);
  return `<light${id} ${parts.join(' ')}/>`;
}

function emitCamera(node, id, ctx) {
  const f = node.fields || {};
  const pos = numAttr(f.position, 3) || [0, 0, 10];
  const turn = numAttr(f.orientation, 4);
  const attrs = [`position="${pos.map(n).join(' ')}"`];
  if (turn && turn.length === 4 && turn[3]) {
    const m = mat4.createF64();
    mat4.fromQuat(m, ...quatFromAxis(...turn));
    // the view looks along the turned −Z, with the turned +Y up
    attrs.push(`target="${pos.map((v, k) => n(v - m[8 + k])).join(' ')}"`);
    if (Math.abs(m[5] - 1) > 1e-9) attrs.push(`up="${n(m[4])} ${n(m[5])} ${n(m[6])}"`);
  }
  const fov = f.fieldOfView;
  if (node.name === 'OrthoViewpoint') {
    const [, low = -1, , high = 1] = numAttr(fov, 4) || [];
    attrs.push('type="orthographic"', `height="${n(high > low ? high - low : 2)}"`);
  } else if (typeof fov === 'number' && fov > 0) attrs.push(`fov="${+Math.max(1, Math.min(179, (fov * 180) / Math.PI)).toFixed(3)}"`);
  ctx.notes.push('A viewpoint was imported as a camera looking along its orientation.');
  return `<camera${id} ${attrs.join(' ')}/>`;
}

// --- XML encoding ---------------------------------------------------------------

/** Attributes that are text whatever they look like. */
const TEXT_ATTRS = new Set(['DEF', 'USE', 'containerField', 'class', 'title', 'description', 'info', 'url']);
/** The field a child node belongs to, when it does not say so itself. */
const FIELD_OF = { Appearance: 'appearance', Coordinate: 'coord', Material: 'material', PhysicalMaterial: 'material', UnlitMaterial: 'material' };

/** Read the XML encoding: its elements become the nodes the Classic encoding gives. */
function importX3DXml(text, notes) {
  notes.push('XML X3D was read with the same node subset as Classic VRML.');
  const tags = parseXml(text);
  const named = (list, name) => list.find((t) => t.name.toLowerCase() === name);
  const root = named(tags, 'x3d') || { children: tags };
  const scene = named(root.children, 'scene') || root;
  const ctx = newContext(notes);
  const head = named(root.children, 'head');
  for (const t of head ? head.children : []) {
    if (t.name.toLowerCase() === 'unit') readUnit([t.attrs.category, t.attrs.name, t.attrs.conversionFactor], ctx);
  }
  const nodes = scene.children.filter((t) => t.name !== 'ROUTE' && t.name !== 'head').map((t) => xmlNode(t, ctx.defs));
  return { text: documentOf(nodes, ctx), notes };
}

function xmlNode({ name, attrs, children }, defs) {
  if (attrs.USE) return { use: attrs.USE, kind: name };
  const fields = {};
  for (const [key, raw] of Object.entries(attrs)) if (!TEXT_ATTRS.has(key)) fields[key] = xmlValue(raw, key);
  checkFields(name, fields);
  const node = { name, fields, def: attrs.DEF || null };
  if (attrs.DEF) defs.set(attrs.DEF, node);
  const nested = [];
  for (const child of children) {
    const field = isGeom(child.name) && name === 'Shape' ? 'geometry' : FIELD_OF[child.name];
    if (field) fields[field] = xmlNode(child, defs);
    else nested.push(xmlNode(child, defs));
  }
  if (nested.length) fields.children = nested;
  return node;
}

/** An attribute as the value the Classic encoding gives: a number, a list of numbers, TRUE or FALSE, or text. */
function xmlValue(raw, key) {
  const text = raw.trim();
  if (/^(true|false)$/i.test(text)) return text.toUpperCase();
  const words = text.split(/[\s,]+/).filter(Boolean);
  const list = words.map(Number);
  if (NUMBER_FIELD.has(key) && words.length && words.every(numericWord)) {
    for (let i = 0; i < list.length; i++) {
      if (!Number.isFinite(list[i])) refuseNonFinite(words[i], key);
    }
    return list.length === 1 && !VEC[key] ? list[0] : list;
  }
  if (!list.length || !list.every(Number.isFinite)) return raw;
  return list.length === 1 && !VEC[key] ? list[0] : list;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] || all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function parseXml(text) {
  const out = [];
  const stack = [{ children: out }];
  // a > inside a quoted value does not end the tag
  const re = /<!--[\s\S]*?-->|<(\/?)([A-Za-z0-9:_-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (const [all, close, name, rest] of text.matchAll(re)) {
    if (all.startsWith('<!--')) continue;
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const node = { name, attrs: attrsOf(rest), children: [] };
    stack[stack.length - 1].children.push(node);
    if (!rest.trimEnd().endsWith('/')) stack.push(node);
  }
  return out;
}

function attrsOf(raw) {
  const attrs = {};
  for (const m of raw.matchAll(/([A-Za-z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
  return attrs;
}
