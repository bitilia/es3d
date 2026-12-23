// The textures of a material, in the order of their shader bindings. Both backends
// read this table, so a new kind of texture is added in one place.

/**
 * prop: the material's attribute; usage: how the texture cache decodes it;
 * has: the packMaterial() option that says it is there; name: field of the binding;
 * sampler: the GLSL uniform; flat: stand-in is the flat normal instead of white.
 */
export const MATERIAL_TEXTURES = [
  { prop: 'map', name: 'map', usage: 'color', has: 'hasMap', sampler: 'uMap' },
  { prop: 'normalMap', name: 'normalMap', usage: 'normal', has: 'hasNormalMap', sampler: 'uNormalMap', flat: true },
  { prop: 'metallicRoughnessMap', name: 'mrMap', usage: 'linear', has: 'hasMrMap', sampler: 'uMrMap' },
  { prop: 'occlusionMap', name: 'occlusionMap', usage: 'linear', has: 'hasOcclusionMap', sampler: 'uOcclusionMap' },
  { prop: 'emissiveMap', name: 'emissiveMap', usage: 'color', has: 'hasEmissiveMap', sampler: 'uEmissiveMap' },
];

const NO_TEXTURES = { list: MATERIAL_TEXTURES.map(() => null), has: {}, key: '' };

/**
 * The GPU textures of a material that are ready now; downloads may still be under way.
 * @param {object} material
 * @param {import('./texture-cache.js').TextureCache} textures
 * @param {(pixels: object, srgb: boolean) => object} upload makes a GPU texture
 * @returns {{list: (object|null)[], has: Record<string, boolean>, key: string}} key: which are there
 */
export function readyTextures(material, textures, upload) {
  if (!MATERIAL_TEXTURES.some((t) => material[t.prop])) return NO_TEXTURES;
  const has = {};
  const list = MATERIAL_TEXTURES.map((t) => {
    const entry = material[t.prop] ? textures.get(material[t.prop], t.usage) : null;
    if (entry && entry.status === 'ready' && !entry.gpu) entry.gpu = upload(entry.pixels, t.usage === 'color');
    const gpu = entry?.gpu || null;
    has[t.has] = Boolean(gpu);
    return gpu;
  });
  return { list, has, key: list.map((gpu) => (gpu ? 1 : 0)).join('') };
}
