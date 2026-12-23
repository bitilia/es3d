// Backend-independent work per frame: LOD switches, frustum culling, level-of-detail
// selection and batching. Visible instances with the same geometry, level, material and
// mirroring become ONE instanced draw. Their matrices go into one Float32Array,
// uploaded in one write.

import { colorToLinear } from '../format/colors.js';
import { FINER_LEVEL } from '../geometry/geometry-cache.js';

// A level is used only while its surface stays within this many pixels of the
// true shape. Each geometry carries that distance in canonical units
// (lodDeviation); the frame scales it by the instance and the projection.
export const SURFACE_ERROR_PX = 1;

// Math.hypot is variadic, and V8 builds an argument list for every call: ~10 MB of
// garbage per frame at 1e5 instances. Scene distances are nowhere near the overflow it
// protects against.
function length3(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

/**
 * Per-frame constants for `instancePixelsPerUnit`.
 * `ppuFactor` is F = viewportHeight / (2 tan(verticalFov / 2)) for a perspective
 * camera, or the constant scale for an orthographic one. `cornerStretch` is
 * 1/cos^2 of the angle to the frustum's corner.
 */
export function lodFrameConstants(camera, viewportHeight) {
  const aspect = camera.aspect || 1;
  const tanV = Math.tan(camera.verticalFov(aspect) / 2);
  return {
    orthographic: camera.type === 'orthographic',
    ppuFactor: camera.pixelsPerUnit(1, viewportHeight),
    view: camera.view,
    cornerStretch: 1 + tanV * tanV * (1 + aspect * aspect),
  };
}

/**
 * Largest projected size, in CSS pixels, of a unit length at the centre of an instance's bounding
 * sphere, `d` away from the eye. A flat image plane stretches by up to d^2/z^2 off axis. That is
 * limited to its value at the frustum's corners, also used when the centre is at or behind the eye.
 * Orthographic views do not stretch. Allocation-free: it runs once per instance.
 */
export function instancePixelsPerUnit(k, cx, cy, cz, d) {
  if (k.orthographic) return k.ppuFactor;
  const V = k.view;
  const z = -(V[2] * cx + V[6] * cy + V[10] * cz + V[14]);
  const stretch = z > 0 ? Math.min((d * d) / (z * z), k.cornerStretch) : k.cornerStretch;
  return (k.ppuFactor * stretch) / Math.max(d, 1e-6);
}

/**
 * The level to draw while `lod` is not generated yet: the nearest coarser
 * level that exists, else the nearest finer one, else the coarsest level
 * (the cheapest to generate now).
 */
function standIn(meshes, lod) {
  for (let l = lod + 1; l < meshes.length; l++) if (meshes[l]) return l;
  for (let l = lod - 1; l >= 0; l--) if (meshes[l]) return l;
  return meshes.length - 1;
}

/** Longest column of an instance matrix: a conservative world scale. */
function axisScale(M, i) {
  const o = i * 16;
  let m = 0;
  for (let c = 0; c < 3; c++) {
    const s = length3(M[o + c * 4], M[o + c * 4 + 1], M[o + c * 4 + 2]);
    if (s > m) m = s;
  }
  return m || 1;
}

/**
 * Coarsest level whose chordal error projects to at most one pixel. `deviation[level]` is in
 * canonical units, `pixelsPerUnit` the projected size of one before `scale`. `bias` above 1
 * tightens the budget.
 */
export function selectLod(deviation, lods, scale, pixelsPerUnit, bias) {
  if (!(lods > 1) || !deviation) return 0;
  const budget = SURFACE_ERROR_PX / (bias > 0 ? bias : 1);
  const k = scale * pixelsPerUnit;
  let lod = 0;
  const last = Math.min(lods, deviation.length) - 1;
  for (let level = last; level >= 1; level--) {
    if (deviation[level] * k <= budget) {
      lod = level;
      break;
    }
  }
  return lod;
}

/**
 * The level to draw where level 0 projects to more than the budget (a
 * close-up): 0 while level 0 passes, else FINER_LEVEL + i for the coarsest
 * finer level `finer[i]` that passes, else the finest one there is.
 */
export function selectFiner(deviation0, finer, scale, pixelsPerUnit, bias) {
  if (!finer) return 0;
  const budget = SURFACE_ERROR_PX / (bias > 0 ? bias : 1);
  const k = scale * pixelsPerUnit;
  if (deviation0 * k <= budget) return 0;
  for (let i = 0; i < finer.length; i++) if (finer[i] * k <= budget) return FINER_LEVEL + i;
  return FINER_LEVEL + finer.length - 1;
}

function planesFrom(m) {
  // rows of the column-major view-projection matrix
  const r = (i) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const r0 = r(0), r1 = r(1), r3 = r(3), r2 = r(2);
  const planes = [
    [r3[0] + r0[0], r3[1] + r0[1], r3[2] + r0[2], r3[3] + r0[3]],
    [r3[0] - r0[0], r3[1] - r0[1], r3[2] - r0[2], r3[3] - r0[3]],
    [r3[0] + r1[0], r3[1] + r1[1], r3[2] + r1[2], r3[3] + r1[3]],
    [r3[0] - r1[0], r3[1] - r1[1], r3[2] - r1[2], r3[3] - r1[3]],
    [r3[0] - r2[0], r3[1] - r2[1], r3[2] - r2[2], r3[3] - r2[3]],
  ];
  for (const p of planes) {
    const l = Math.hypot(p[0], p[1], p[2]) || 1;
    p[0] /= l;
    p[1] /= l;
    p[2] /= l;
    p[3] /= l;
  }
  return planes;
}

/** Whether a bounding sphere lies entirely outside one of the frustum planes. */
function outsideFrustum(planes, cx, cy, cz, rad) {
  for (let k = 0; k < 5; k++) {
    const pl = planes[k];
    if (pl[0] * cx + pl[1] * cy + pl[2] * cz + pl[3] < -rad) return true;
  }
  return false;
}

/** Whether a surface of this material casts shadows: solid and lit. */
function castsShadow(material) {
  return Boolean(material) && !material.transparent && !material.unlit && material.alphaMode !== 'mask';
}

/** Which alternative of every <lod> is shown, as a short hash. */
function switchKey({ active, visible }) {
  let hash = 0;
  for (let s = 0; s < active.length; s++) hash = (Math.imul(hash, 31) + active[s] * 2 + visible[s]) | 0;
  return `${active.length}:${hash};`;
}

/** Number of rows whose element is selected, in the parts that can be. */
function countSelected(parts, selection) {
  let count = 0;
  if (!selection || !selection.size) return count;
  for (const part of parts) {
    if (!part.selectable) continue;
    const P = part.scene;
    for (let i = 0; i < P.count; i++) if (selection.has(P.uid[i])) count++;
  }
  return count;
}

/**
 * Give every batch its mesh, pool range and pipeline flags. Once the frame's tessellation budget is
 * spent, a missing level is drawn with a stand-in and refined later: the first frame comes at once.
 * Each frame generates at least one.
 */
function resolveMeshes(batches, meshOf, pool, budget) {
  const progressive = budget >= 0 && budget < Infinity;
  const start = progressive ? performance.now() : 0;
  const totals = { refining: 0, triangles: 0, prepassTriangles: 0 };
  let generated = 0;
  const overBudget = () => progressive && generated > 0 && performance.now() - start >= budget;
  const levelToDraw = (entry, lod) => {
    const have = entry.meshes;
    const isFiner = lod >= FINER_LEVEL;
    const missing = isFiner ? !entry.finer[lod - FINER_LEVEL] : progressive && have && !have[lod];
    if (!missing) return lod;
    if (!overBudget()) {
      generated++;
      return lod;
    }
    totals.refining++;
    // a finer level not made yet is drawn as level 0 (or its stand-in) until it is
    if (isFiner) return have[0] ? 0 : standIn(have, 0);
    return standIn(have, lod);
  };
  for (const b of batches) {
    const mesh = meshOf(b.entry, levelToDraw(b.entry, b.lod));
    b.mesh = mesh;
    b.kind = mesh.kind;
    b.range = pool.meshRange(mesh);
    b.doubleSided = !!(b.entry.doubleSided || b.material.doubleSided);
    b.transparent = b.material.transparent;
    // opaque surfaces whose fragments all write depth go into the depth pre-pass;
    // an alpha-masked material discards some, so its depth comes from the colour pass only
    b.prepass = b.kind === 'triangles' && !b.transparent && b.material.alphaMode !== 'mask';
    if (b.kind === 'triangles') {
      const t = (b.range.indexCount / 3) * b.count;
      totals.triangles += t;
      if (b.prepass) totals.prepassTriangles += t;
    }
  }
  return totals;
}

/** Draw order: opaque by pipeline then material, then transparent. */
function compareBatches(a, b) {
  if (a.transparent !== b.transparent) return a.transparent ? 1 : -1;
  if (a.kind !== b.kind) return a.kind === 'triangles' ? -1 : 1;
  if (a.doubleSided !== b.doubleSided) return a.doubleSided ? 1 : -1;
  if (a.mirrored !== b.mirrored) return a.mirrored ? 1 : -1;
  return a.mi - b.mi;
}

/** Edge and normal lines of the triangle batches, as far as the options ask for them. */
function lineOverlays(order, pool, options) {
  const wireframe = [];
  const normals = [];
  if (options.wireframe || options.normals) {
    for (const b of order) {
      if (b.kind !== 'triangles') continue;
      if (options.wireframe) wireframe.push({ range: pool.edgeRange(b.mesh), firstInstance: b.firstInstance, count: b.count, mirrored: b.mirrored });
      if (options.normals) normals.push({ range: pool.normalRange(b.mesh), firstInstance: b.firstInstance, count: b.count });
    }
  }
  return { wireframe, normals };
}

/** Write the matrix that puts a unit cube around row r of a scene: world * T(centre) * S(size). */
function writeBoxMatrix(data, o, P, r, bounds) {
  const { min, max } = bounds;
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2;
  const sx = Math.max(max[0] - min[0], 1e-4), sy = Math.max(max[1] - min[1], 1e-4), sz = Math.max(max[2] - min[2], 1e-4);
  const m = P.matrices.subarray(r * 16, r * 16 + 16);
  for (let k = 0; k < 3; k++) {
    data[o + k] = m[k] * sx;
    data[o + 4 + k] = m[4 + k] * sy;
    data[o + 8 + k] = m[8 + k] * sz;
    data[o + 12 + k] = m[k] * cx + m[4 + k] * cy + m[8 + k] * cz + m[12 + k];
  }
  data[o + 3] = 0;
  data[o + 7] = 0;
  data[o + 11] = 0;
  data[o + 15] = 1;
}

export class FrameBuilder {
  constructor() {
    this.instanceData = new Float32Array(16 * 1024);
    this.keys = new Int32Array(1024);
    this.lods = new Uint8Array(1024);
    this.last = null;
    this.lastSignature = '';
  }

  ensure(n) {
    if (this.instanceData.length < n * 16) {
      let cap = this.instanceData.length / 16;
      while (cap < n) cap *= 2;
      this.instanceData = new Float32Array(cap * 16);
    }
    if (this.keys.length < n) {
      let cap = this.keys.length;
      while (cap < n) cap *= 2;
      this.keys = new Int32Array(cap);
      this.lods = new Uint8Array(cap);
    }
  }

  /** Explicit <lod> switch states for the eye's position. */
  lodStates(scene, camPos, dist) {
    const sw = scene.lodSwitches;
    const active = new Int32Array(sw.length);
    const visible = new Uint8Array(sw.length);
    for (let s = 0; s < sw.length; s++) {
      const w = sw[s];
      const d = dist(w.pos);
      let c = 0;
      while (c < w.distances.length && d >= w.distances[c]) c++;
      active[s] = c;
      visible[s] = w.parent < 0 ? 1 : visible[w.parent] && active[w.parent] === w.parentChild ? 1 : 0;
    }
    return { active, visible };
  }

  /**
   * Cull every row, choose its level of detail and put it into a batch. this.keys then holds each
   * row's batch, or -1. Rows are numbered across the parts: part k's row r is base(k) + r.
   */
  assignBatches(parts, scene, camera, viewportHeight, options, eye) {
    const camPos = camera.position;
    const dist = (c) => Math.hypot(c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]);
    const planes = options.culling === false ? null : planesFrom(camera.viewProj);
    const keys = this.keys;
    const lods = this.lods;
    const batchMap = new Map();
    const batches = [];
    const geometries = scene.geometries;
    const materials = scene.materials;
    const nMat = Math.max(1, materials.length);
    const casts = options.casters ? Array.from(materials, castsShadow) : null;
    const lodHistogram = [0, 0, 0, 0];
    let finer = 0; // instances drawn finer than level 0 (counted in lodHistogram[0] too)
    let visible = 0;
    let culled = 0;
    const bias = options.lodBias || 1;
    const fixedLod = options.autoLod === false ? options.fixedLod || 0 : -1;
    // pixels per world unit: depth based for perspective, constant for orthographic
    const lodK = lodFrameConstants(camera, viewportHeight);

    /** The level of detail of row r, whose bounding sphere is centred at (cx, cy, cz). */
    const levelOf = (entry, matrices, r, cx, cy, cz) => {
      if (!(entry.lods > 1)) return 0;
      if (fixedLod >= 0) return Math.min(fixedLod, entry.lods - 1);
      const d = length3(cx - camPos[0], cy - camPos[1], cz - camPos[2]);
      const ppu = instancePixelsPerUnit(lodK, cx, cy, cz, d);
      const scale = axisScale(matrices, r);
      const lod = selectLod(entry.lodDeviation, entry.lods, scale, ppu, bias);
      // a close-up where even level 0 is over the budget: a finer level, made on demand
      if (lod === 0 && entry.finerDeviation && !casts) return selectFiner(entry.lodDeviation[0], entry.finerDeviation, scale, ppu, bias);
      return lod;
    };

    let lodKey = '';
    let base = 0;
    for (const part of parts) {
      const P = part.scene;
      const gm = part.geomMap;
      const mm = part.matMap;
      const pn = P.count;
      const sw = this.lodStates(P, eye, dist);
      lodKey += switchKey(sw);
      const S = P.spheres;
      for (let r = 0; r < pn; r++) {
        const i = base + r;
        keys[i] = -1;
        const ln = P.lodNode[r];
        if (ln >= 0 && !(sw.visible[ln] && sw.active[ln] === P.lodChild[r])) continue;
        const mi = mm ? mm[P.mat[r]] : P.mat[r];
        if (casts && !casts[mi]) continue;
        const cx = S[r * 4], cy = S[r * 4 + 1], cz = S[r * 4 + 2];
        if (planes && outsideFrustum(planes, cx, cy, cz, S[r * 4 + 3])) {
          culled++;
          continue;
        }
        const gi = gm ? gm[P.geom[r]] : P.geom[r];
        const entry = geometries[gi];
        if (casts && entry.kind === 'lines') continue;
        const lod = levelOf(entry, P.matrices, r, cx, cy, cz);
        lods[i] = lod;
        if (lod >= FINER_LEVEL) {
          lodHistogram[0]++;
          finer++;
        } else lodHistogram[lod]++;
        const mirrored = P.flags[r] & 1;
        const key = ((gi * 16 + lod) * nMat + mi) * 2 + mirrored;
        let b = batchMap.get(key);
        if (b === undefined) {
          b = batches.length;
          batchMap.set(key, b);
          batches.push({ gi, entry, lod, mi, material: materials[mi], mirrored: !!mirrored, count: 0, firstInstance: 0, depth: 0, instances: null });
        }
        batches[b].count++;
        keys[i] = b;
        visible++;
      }
      base += pn;
    }
    return { batches, visible, culled, lodHistogram, finer, lodKey };
  }

  /**
   * Write the matrices of the visible rows, contiguously per batch and
   * transparent rows back to front. Sorts `order` so that the farthest
   * transparent batches come first. Returns the number of rows written.
   */
  writeInstances(parts, batches, order, camPos) {
    let offset = 0;
    for (const b of order) {
      b.firstInstance = offset;
      offset += b.count;
      b.cursor = b.firstInstance;
    }
    const keys = this.keys;
    const data = this.instanceData;
    const transparent = []; // {M, r, b, depth}: drawn back to front after the opaque rows
    let base = 0;
    for (const part of parts) {
      const P = part.scene;
      const M = P.matrices;
      const S = P.spheres;
      for (let r = 0; r < P.count; r++) {
        const k = keys[base + r];
        if (k < 0) continue;
        const b = batches[k];
        if (b.transparent) {
          transparent.push({ M, r, b, depth: -length3(S[r * 4] - camPos[0], S[r * 4 + 1] - camPos[1], S[r * 4 + 2] - camPos[2]) });
          continue;
        }
        const o = b.cursor++ * 16;
        for (let j = 0; j < 16; j++) data[o + j] = M[r * 16 + j];
      }
      base += P.count;
    }
    if (transparent.length) {
      transparent.sort((a, b) => a.depth - b.depth);
      for (const t of transparent) {
        const b = t.b;
        const o = b.cursor++ * 16;
        for (let j = 0; j < 16; j++) data[o + j] = t.M[t.r * 16 + j];
        b.depth = Math.max(b.depth, -t.depth);
      }
      // farthest transparent batches first
      const opaque = order.filter((b) => !b.transparent);
      const transp = order.filter((b) => b.transparent).sort((a, b) => b.depth - a.depth);
      order.length = 0;
      order.push(...opaque, ...transp);
    }
    return offset;
  }

  /** Write a box around every row that `wanted(part, r, key)` accepts, from instance row `first` on. */
  writeBoxes(parts, geometries, first, wanted) {
    let offset = first;
    let base = 0;
    for (const part of parts) {
      const P = part.scene;
      for (let r = 0; r < P.count; r++) {
        if (!wanted(part, r, this.keys[base + r])) continue;
        const entry = geometries[part.geomMap ? part.geomMap[P.geom[r]] : P.geom[r]];
        writeBoxMatrix(this.instanceData, offset * 16, P, r, entry.bounds);
        offset++;
      }
      base += P.count;
    }
    return { firstInstance: first, count: offset - first };
  }

  /**
   * @param {object} p
   * @param {import('../scene/flatten.js').RenderScene} p.scene
   * @param {import('./camera.js').Camera} p.camera (matrices already updated)
   * @param {number} p.viewportHeight
   * @param {(entry:object, lod:number)=>object} p.meshOf
   * @param {import('./geometry-pool.js').GeometryPool} p.pool
   * @param {number[]} [p.eye] position <lod> distances are measured from (default: the camera's)
   * @param {object} p.options {casters: only what casts shadows, autoLod, fixedLod, culling, lodBias, bbox, wireframe, normals, selection:Set<number>,
   *   tessellationBudget: ms of mesh generation per frame before levels are drawn coarser and refined later}
   */
  build(p) {
    const { scene, camera, pool, meshOf, options, eye = camera.position } = p;
    // A SceneSet draws several instance tables (the host and the fragments,
    // scene-set.js); a RenderScene is one part whose indices need no map.
    const parts = scene.parts ? scene.drawnParts() : [{ scene, geomMap: null, matMap: null, selectable: true }];
    let n = 0;
    for (const part of parts) n += part.scene.count;
    // reserve instance rows for: batches (<= n), bounding boxes (<= n), selection boxes
    const sel = options.selection;
    const selCount = countSelected(parts, sel);
    this.ensure(n + (options.bbox ? n : 0) + selCount + 64);

    const { batches, visible, culled, lodHistogram, finer, lodKey } = this.assignBatches(parts, scene, camera, p.viewportHeight, options, eye);
    const { refining, triangles, prepassTriangles } = resolveMeshes(batches, meshOf, pool, options.tessellationBudget);
    const order = batches.slice().sort(compareBatches);
    let offset = this.writeInstances(parts, batches, order, camera.position);

    const overlays = { ...lineOverlays(order, pool, options), bbox: null, selection: null };
    if (options.bbox) {
      overlays.bbox = this.writeBoxes(parts, scene.geometries, offset, (part, r, key) => key >= 0);
      offset += overlays.bbox.count;
    }
    if (selCount) {
      // hidden level-of-detail alternatives are not highlighted
      const highlighted = (part, r, key) => part.selectable && sel.has(part.scene.uid[r]) && (key >= 0 || part.scene.lodNode[r] < 0);
      overlays.selection = this.writeBoxes(parts, scene.geometries, offset, highlighted);
      offset += overlays.selection.count;
    }

    const result = {
      batches: order,
      overlays,
      instanceData: this.instanceData,
      instanceCount: offset,
      prepassTriangles,
      lodKey,
      depthPrepass: false, // set by the renderer: depthPrepass()
      lights: scene.lights,
      environment: scene.environment,
      stats: {
        instances: n,
        visible,
        culled,
        batches: order.length,
        drawCalls: order.length + overlays.wireframe.length + overlays.normals.length + (overlays.bbox ? 1 : 0) + (overlays.selection ? 1 : 0),
        triangles,
        lodHistogram,
        finer,
        refining,
      },
    };
    this.last = result;
    return result;
  }
}

/**
 * Whether to draw the depth of the opaque surfaces first, so the colour pass shades each covered
 * pixel once. The picture is the same: the colour pass keeps its order and its less-or-equal test,
 * and both compute the position with one invariant expression. Worth it only while the pre-pass has
 * no more triangles than the buffer has pixels.
 * @param {{prepassTriangles?: number}} draw result of FrameBuilder.build
 * @param {number} pixels width × height of the drawing buffer
 */
export function depthPrepass(draw, pixels) {
  const t = draw.prepassTriangles || 0;
  return t > 0 && t <= pixels;
}

/** Environment defaults in linear space for the shaders. */
export function environmentUniforms(env) {
  const sky = colorToLinear(env.sky);
  const ground = colorToLinear(env.ground);
  return { sky, ground, intensity: env.intensity, exposure: env.exposure, background: env.background };
}
