// Shadows of the key light: the brightest directional light. Backend-independent, like
// the frame builder. The view is cut into up to three cascades, each an orthographic
// depth map seen from the light, finer near the camera. A cascade is drawn again only
// when its matrix, the scene or the level of detail changed, so orbiting a still scene
// that fits in one cascade draws its shadows once.

import * as mat4 from '../math/mat4.js';
import { DEFAULT_LIGHTS, MAX_CASCADES, MAX_LIGHTS } from './lighting.js';
import { FrameBuilder } from './frame-builder.js';

/** Depth range one cascade covers: its far end is at most this many times its near end. */
const CASCADE_RATIO = 4;
/** Texels around a cascade that the filter may read. */
const BORDER = 4;

const luminance = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Index of the light that casts shadows, or -1. */
export function keyLight(lights) {
  const list = lights && lights.length ? lights : DEFAULT_LIGHTS;
  let best = -1;
  let brightest = 0;
  for (let i = 0; i < Math.min(list.length, MAX_LIGHTS); i++) {
    if (list[i].type !== 'directional') continue;
    const l = luminance(list[i].color);
    if (l > brightest) {
      brightest = l;
      best = i;
    }
  }
  return best;
}

/** Light-space box of world bounds: {min, max} along the light's right, up and backward axes. */
function boundsInView(view, bounds) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const p = [0, 0, 0];
  for (let i = 0; i < 8; i++) {
    mat4.transformPoint(p, view, bounds[i & 1 ? 'max' : 'min'][0], bounds[i & 2 ? 'max' : 'min'][1], bounds[i & 4 ? 'max' : 'min'][2]);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  return { min, max };
}

/** Nearest and farthest depth of the bounds in front of the camera. */
function depthRange(camera, bounds) {
  const box = boundsInView(camera.view, bounds);
  const far = Math.max(Math.min(-box.min[2], camera.currentFar), 1e-3);
  return { near: Math.min(Math.max(-box.max[2], camera.currentNear), far), far };
}

/** The sphere around the part of the view between two depths. */
function sliceSphere(camera, near, far) {
  const aspect = camera.aspect || 1;
  const V = camera.view;
  const at = (z) => [camera.position[0] - V[2] * z, camera.position[1] - V[6] * z, camera.position[2] - V[10] * z];
  if (camera.type === 'orthographic') {
    const h = (camera.orthoHeight * camera.extentScale(aspect)) / 2;
    return { center: at((near + far) / 2), radius: Math.hypot(h, h * aspect, (far - near) / 2) };
  }
  const t = Math.tan(camera.verticalFov(aspect) / 2);
  const corner = t * t * (1 + aspect * aspect); // squared distance of a corner from the axis, at depth 1
  const z = Math.min(far, ((near + far) / 2) * (1 + corner));
  return { center: at(z), radius: Math.sqrt((far - z) ** 2 + far * far * corner) };
}

/** Depths that separate the cascades, nearest first. */
export function cascadeSplits(near, far) {
  const start = Math.max(near, far / CASCADE_RATIO ** MAX_CASCADES);
  const count = Math.min(MAX_CASCADES, Math.max(1, Math.ceil(Math.log(far / start) / Math.log(CASCADE_RATIO) - 1e-6)));
  return Array.from({ length: count }, (_, i) => [i ? start * (far / start) ** (i / count) : near, start * (far / start) ** ((i + 1) / count)]);
}

/**
 * One axis of a cascade: the scene's own extent where that is smaller, else the slice's,
 * in steps of whole texels so that edges do not crawl while the camera moves.
 */
function fitAxis(center, radius, min, max, size) {
  if (max - min <= radius * 2) {
    const pad = ((max - min) * BORDER) / (size - 2 * BORDER) + 1e-4;
    return [min - pad, max + pad];
  }
  const texel = (radius * 2) / (size - 2 * BORDER);
  const start = (Math.floor((center - radius) / texel) - BORDER) * texel;
  return [start, start + size * texel];
}

/** The light as the frame builder sees a camera: orthographic, `size` pixels across. */
function lightCamera(view, viewProj, extent, size) {
  return {
    type: 'orthographic',
    position: [0, 0, 0],
    aspect: 1,
    view,
    viewProj,
    verticalFov: () => 0,
    pixelsPerUnit: () => size / extent,
  };
}

/**
 * The cascades for a view: light matrices and the world size of a texel.
 * @param {number[]} direction of the light
 * @param {import('./camera.js').Camera} camera updated for the frame
 * @param {{min:number[], max:number[]}} bounds of the scene
 * @param {number} size texels along a side
 * @param {boolean} zeroToOne WebGPU depth range
 */
export function fitCascades(direction, camera, bounds, size, zeroToOne) {
  const view = mat4.create();
  mat4.lookAt(view, [0, 0, 0], direction, [0, 1, 0]);
  const box = boundsInView(view, bounds);
  const depth = box.max[2] - box.min[2];
  const pad = depth * 0.01 + 1e-3;
  const { near, far } = depthRange(camera, bounds);
  const cascades = [];
  for (const [from, to] of cascadeSplits(near, far)) {
    const { center, radius: exact } = sliceSphere(camera, from, to);
    const radius = 2 ** (Math.ceil(Math.log2(exact) * 8) / 8); // in steps, so the texel size rarely changes
    const c = mat4.transformPoint([0, 0, 0], view, ...center);
    const [left, right] = fitAxis(c[0], radius, box.min[0], box.max[0], size);
    const [bottom, top] = fitAxis(c[1], radius, box.min[1], box.max[1], size);
    const proj = mat4.create();
    mat4.ortho(proj, left, right, bottom, top, -box.max[2] - pad, -box.min[2] + pad, zeroToOne);
    const viewProj = mat4.create();
    mat4.multiply(viewProj, proj, view);
    const extent = Math.max(right - left, top - bottom);
    cascades.push({ viewProj, sample: sampleMatrix(viewProj, zeroToOne), texel: extent / size, camera: lightCamera(view, viewProj, extent, size) });
    // this one already holds the whole scene
    if (left <= box.min[0] && right >= box.max[0] && bottom <= box.min[1] && top >= box.max[1]) break;
  }
  return cascades;
}

/** World to shadow map coordinates: x, y and depth in 0..1. */
function sampleMatrix(viewProj, zeroToOne) {
  const toUnit = mat4.create();
  toUnit[0] = 0.5;
  toUnit[5] = zeroToOne ? -0.5 : 0.5; // WebGPU's textures start at the top
  toUnit[10] = zeroToOne ? 1 : 0.5;
  toUnit[12] = 0.5;
  toUnit[13] = 0.5;
  toUnit[14] = zeroToOne ? 0 : 0.5;
  toUnit[15] = 1;
  return mat4.multiply(mat4.create(), toUnit, viewProj);
}

/** What the rows of a scene or a scene set depend on, as one string. */
function sceneVersion(scene) {
  if (!scene.parts) return String(scene.version);
  return `${scene.version}:${scene.drawnParts().map((p) => p.scene.version).join(',')}`;
}

export class Shadows {
  constructor() {
    this.builders = Array.from({ length: MAX_CASCADES }, () => new FrameBuilder());
    this.reset();
  }

  /** Draw every cascade again: another scene, or new GPU resources. */
  reset() {
    this.keys = new Array(MAX_CASCADES).fill('');
    this.scene = null;
  }

  /**
   * The cascades of a frame. Those with a `draw` have to be drawn again.
   * @param {object} p
   * @param {object} p.scene RenderScene or SceneSet
   * @param {import('./camera.js').Camera} p.camera updated for the frame
   * @param {string} p.lodKey which alternatives of the scene's <lod> elements are shown
   * @param {number} p.size texels along a side
   * @param {boolean} p.zeroToOne
   * @param {number} p.viewportHeight in the pixels levels of detail are chosen by
   * @param {object} p.options the renderer's options
   * @returns {{light: number, size: number, cascades: object[], pixel: number, orthographic: boolean,
   *   refining: number, drawCalls: number}|null}
   */
  update({ scene, camera, pool, meshOf, lodKey, size, zeroToOne, viewportHeight, options }) {
    const light = keyLight(scene.lights);
    if (light < 0) return null;
    if (scene !== this.scene) this.reset();
    this.scene = scene;
    const lights = scene.lights && scene.lights.length ? scene.lights : DEFAULT_LIGHTS;
    const cascades = fitCascades(lights[light].direction, camera, scene.bounds, size, zeroToOne);
    const content = `${sceneVersion(scene)}|${lodKey}|${options.lodBias}|${options.autoLod}|${options.fixedLod}|${size}`;
    const pixel = 1 / camera.pixelsPerUnit(1, viewportHeight);
    const out = { light, size, cascades, pixel, orthographic: camera.type === 'orthographic', refining: 0, drawCalls: 0 };
    cascades.forEach((cascade, i) => {
      const key = `${content}|${cascade.viewProj.join(',')}`;
      if (key === this.keys[i]) return;
      const draw = this.builders[i].build({
        scene,
        camera: cascade.camera,
        eye: camera.position,
        viewportHeight: size,
        meshOf,
        pool,
        options: { casters: true, lodBias: options.lodBias, autoLod: options.autoLod, fixedLod: options.fixedLod, tessellationBudget: options.tessellationBudget },
      });
      cascade.draw = draw;
      out.drawCalls += draw.batches.length;
      out.refining += draw.stats.refining;
      this.keys[i] = draw.stats.refining ? '' : key; // coarser stand-ins: draw it again when they are refined
    });
    return out;
  }
}
