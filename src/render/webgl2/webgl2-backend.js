// WebGL2 rendering backend.
//
// One VAO, one vertex and one index buffer (GeometryPool), one instance buffer per
// frame. Each batch is one drawElementsInstanced call, with the instance attribute
// pointers moved to its first instance: WebGL2 has no firstInstance. Mesh programs are
// specialised per material features and lights, and compiled on first use.
//
// Frames use 4x multisampling like the WebGPU backend. The canvas is asked for it; a
// browser that grants fewer samples gets our own 4x framebuffer, resolved into the
// canvas at the cost of two full-screen copies per frame.

import { meshVertexShader, meshFragmentShader, TEXTURE_FLAGS, LINE_VS, NORMAL_VS, LINE_FS, DEPTH_VS, DEPTH_FS, SHADOW_VS, SHADOW_FS } from '../shaders/glsl.js';
import { FRAME_BYTES, MATERIAL_FLOATS, MAX_CASCADES, packMaterial, packOverlay, lightTypes, clearColor } from '../lighting.js';
import { MATERIAL_TEXTURES, readyTextures } from '../material-textures.js';
import { VERTEX_BYTES } from '../geometry-pool.js';

export const MSAA_SAMPLES = 4;
const ANISOTROPY = 8;
/** Texture unit of the shadow map; the materials' textures come before it. */
const SHADOW_UNIT = MATERIAL_TEXTURES.length;

function compile(gl, type, src, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`WebGL2 ${label} shader compile error: ${log}`);
  }
  return sh;
}

function program(gl, vs, fs, label) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs, label + ' vertex'));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs, label + ' fragment'));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`WebGL2 ${label} link error: ${gl.getProgramInfoLog(p)}`);
  const frameIdx = gl.getUniformBlockIndex(p, 'Frame');
  if (frameIdx !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, frameIdx, 0);
  const matIdx = gl.getUniformBlockIndex(p, 'Material');
  if (matIdx !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, matIdx, 1);
  gl.useProgram(p);
  const bindSampler = (name, unit) => {
    const loc = gl.getUniformLocation(p, name);
    if (loc) gl.uniform1i(loc, unit);
  };
  MATERIAL_TEXTURES.forEach((tex, unit) => bindSampler(tex.sampler, unit));
  bindSampler('uShadowMap', SHADOW_UNIT);
  // draws without blending leave the canvas opaque (see DrawState.blend)
  p.alphaOne = gl.getUniformLocation(p, 'uAlphaOne');
  if (p.alphaOne) gl.uniform1f(p.alphaOne, 1);
  return p;
}

/** Ask a lost context back, and wait for it. */
async function restoreContext(gl, canvas) {
  const ext = gl.getExtension('WEBGL_lose_context');
  if (!ext) throw new Error('WebGL2 context is lost.');
  const settled = new AbortController();
  try {
    await new Promise((resolve, reject) => {
      const lost = () => reject(new Error('WebGL2 context is lost.'));
      canvas.addEventListener('webglcontextrestored', () => resolve(), { signal: settled.signal });
      canvas.addEventListener('webglcontextlost', lost, { signal: settled.signal });
      ext.restoreContext();
    });
  } finally {
    settled.abort();
  }
  if (gl.isContextLost()) throw new Error('WebGL2 context is lost.');
}

/** GL state that carries over from one draw to the next, so it is set only when it changes. */
class DrawState {
  constructor(gl) {
    this.gl = gl;
    this.program = null;
    this.blending = false;
    this.cull = null;
    this.binding = null;
    gl.cullFace(gl.BACK);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  use(program) {
    if (this.program === program) return;
    this.gl.useProgram(program);
    this.program = program;
    if (program.alphaOne) this.gl.uniform1f(program.alphaOne, this.blending ? 0 : 1);
  }

  /** @param {'none'|'ccw'|'cw'} cull winding of the front faces, or no culling */
  setCull(cull) {
    if (this.cull === cull) return;
    const gl = this.gl;
    if (cull === 'none') gl.disable(gl.CULL_FACE);
    else {
      gl.enable(gl.CULL_FACE);
      gl.frontFace(cull === 'cw' ? gl.CW : gl.CCW);
    }
    this.cull = cull;
  }

  /** Blended surfaces do not write depth. */
  blend(on) {
    if (this.blending === on) return;
    const gl = this.gl;
    if (on) {
      gl.enable(gl.BLEND);
      // the canvas holds premultiplied colour: colour is weighted by the source alpha,
      // alpha accumulates as a over the alpha already there
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else gl.disable(gl.BLEND);
    // without blending the alpha of the material, its texture or its opacity does not
    // make the canvas see-through: only blended draws lower it
    if (this.program && this.program.alphaOne) gl.uniform1f(this.program.alphaOne, on ? 0 : 1);
    gl.depthMask(!on);
    this.blending = on;
  }

  material(binding) {
    if (this.binding === binding) return;
    const gl = this.gl;
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, binding.ubo);
    binding.textures.forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
    this.binding = binding;
  }
}

/** Culling of a batch: none for double-sided surfaces, else by its winding. */
const cullOf = (batch) => {
  if (batch.doubleSided) return 'none';
  return batch.mirrored ? 'cw' : 'ccw';
};

export class WebGL2Backend {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'webgl2';
    this.zeroToOne = false;
    this.gl = null;
    this.vertexCapacity = 0;
    this.indexCapacity = 0;
    this.instanceCapacity = 0;
    this.poolGeneration = -1;
    this.materialUbos = new Map();
    this.overlayUbos = new Map();
    this.gpuBytes = 0;
    this.lost = false;
    this.resourceEpoch = 0;
    this.info = '';
    this.clear = new Float32Array(4);
  }

  async init() {
    // the canvas keeps its alpha, so a transparent background shows the page; it holds
    // premultiplied colour, which is what blended surfaces write
    const gl = this.canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      depth: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    if (gl.isContextLost()) await restoreContext(gl, this.canvas);
    this._onLost = (e) => {
      e.preventDefault();
      this.lost = true;
    };
    this._onRestored = () => {
      try {
        this.rebuildResources();
        this.lost = false;
        this.resourceEpoch++;
      } catch {
        this.lost = true;
      }
    };
    this.canvas.addEventListener('webglcontextlost', this._onLost);
    this.canvas.addEventListener('webglcontextrestored', this._onRestored);
    this.rebuildResources();
  }

  rebuildResources() {
    const gl = this.gl;
    if ('drawingBufferColorSpace' in gl) gl.drawingBufferColorSpace = 'srgb';
    const granted = gl.getParameter(gl.SAMPLES) || 0;
    this.direct = granted >= MSAA_SAMPLES;
    this.samples = this.direct ? granted : Math.min(MSAA_SAMPLES, gl.getParameter(gl.MAX_SAMPLES) || 0);
    if (!this.direct) {
      this.fbo = gl.createFramebuffer();
      this.colorRb = gl.createRenderbuffer();
      this.depthRb = gl.createRenderbuffer();
      // A multisample resolve needs identical formats, and an opaque canvas is RGB8,
      // RGBA8 or BGRA8 depending on the driver. So samples are resolved into an RGBA8
      // buffer, and that is copied to the canvas. The canvas keeps its alpha too.
      this.resolveFbo = gl.createFramebuffer();
      this.resolveRb = gl.createRenderbuffer();
    } else {
      this.fbo = this.colorRb = this.depthRb = this.resolveFbo = this.resolveRb = null;
    }
    this.targetSize = [0, 0];
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.info = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');

    this.poolGeneration = -1;
    this.vertexCapacity = 0;
    this.indexCapacity = 0;
    this.instanceCapacity = 0;
    this.materialUbos = new Map();
    this.overlayUbos = new Map();
    this.meshPrograms = new Map();
    this.shadowMap = null;
    this.gpuBytes = 0;

    this.lineProgram = program(gl, LINE_VS, LINE_FS, 'line');
    this.normalProgram = program(gl, NORMAL_VS, LINE_FS, 'normals');
    this.depthProgram = program(gl, DEPTH_VS, DEPTH_FS, 'depth');
    this.shadowProgram = program(gl, SHADOW_VS, SHADOW_FS, 'shadow');
    this.lightLocation = gl.getUniformLocation(this.shadowProgram, 'uLightViewProj');

    this.vertexBuffer = gl.createBuffer();
    this.indexBuffer = gl.createBuffer();
    this.instanceBuffer = gl.createBuffer();
    this.shadowInstances = gl.createBuffer();
    this.frameUbo = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
    gl.bufferData(gl.UNIFORM_BUFFER, FRAME_BYTES, gl.DYNAMIC_DRAW);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    for (let k = 0; k < 3; k++) gl.enableVertexAttribArray(k);
    this.bindVertexAttributes();
    for (let k = 0; k < 4; k++) {
      gl.enableVertexAttribArray(3 + k);
      gl.vertexAttribDivisor(3 + k, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bindVertexArray(null);

    this.whiteTex = this.createTexture({ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }, true);
    this.flatNormalTex = this.createTexture({ width: 1, height: 1, data: new Uint8Array([128, 128, 255, 255]) }, false);
    this.matData = new Float32Array(MATERIAL_FLOATS);
  }

  createTexture(px, srgb) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, px.width, px.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, px.data instanceof Uint8Array ? px.data : new Uint8Array(px.data.buffer, px.data.byteOffset, px.data.byteLength));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (px.width > 1) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, ANISOTROPY);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    this.gpuBytes += px.width * px.height * 4 * (px.width > 1 ? 1.33 : 1);
    return t;
  }

  destroyTexture(t) {
    this.gl.deleteTexture(t);
  }

  /** Point the VAO's vertex attributes at the vertex buffer bound to ARRAY_BUFFER. */
  bindVertexAttributes() {
    const gl = this.gl;
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_BYTES, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX_BYTES, 12);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, VERTEX_BYTES, 24);
  }

  /**
   * Upload geometry appended to the pool since the last sync. A new generation (reset, repack,
   * rebuilt context) uploads everything. A pool that only grew gets a larger buffer, a copy on the
   * GPU, and only the new data.
   */
  syncPool(pool) {
    const gl = this.gl;
    const vBytes = pool.vertexCapacityBytes;
    const iBytes = pool.indexCapacityBytes;
    let uploaded = 0;
    if (pool.generation !== this.poolGeneration) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, vBytes, gl.STATIC_DRAW);
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, iBytes, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      this.vertexCapacity = vBytes;
      this.indexCapacity = iBytes;
      this.poolGeneration = pool.generation;
      pool.uploadedVertices = 0;
      pool.uploadedIndices = 0;
    } else {
      if (vBytes > this.vertexCapacity) this.growVertices(vBytes, pool.uploadedVertices * VERTEX_BYTES);
      if (iBytes > this.indexCapacity) this.growIndices(iBytes, pool.uploadedIndices * 4);
    }
    const p = pool.pending();
    if (p.vertexEnd > p.vertexStart) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      pool.forEachVertices(p.vertexStart, p.vertexEnd, (first, data) => {
        gl.bufferSubData(gl.ARRAY_BUFFER, first * VERTEX_BYTES, data);
        uploaded += data.byteLength;
      });
    }
    if (p.indexEnd > p.indexStart) {
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      pool.forEachIndices(p.indexStart, p.indexEnd, (first, data) => {
        gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, first * 4, data);
        uploaded += data.byteLength;
      });
      gl.bindVertexArray(null);
    }
    pool.markUploaded();
    return uploaded;
  }

  /** A larger vertex buffer that starts with the first `keep` bytes of the old one. */
  growVertices(bytes, keep) {
    const gl = this.gl;
    const old = this.vertexBuffer;
    this.vertexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    gl.bindVertexArray(this.vao);
    this.bindVertexAttributes();
    gl.bindVertexArray(null);
    this.copyBuffer(old, this.vertexBuffer, keep);
    gl.deleteBuffer(old);
    this.vertexCapacity = bytes;
  }

  /** The same for indices. WebGL2 types a buffer on its first bind, so it goes through the VAO. */
  growIndices(bytes, keep) {
    const gl = this.gl;
    const old = this.indexBuffer;
    this.indexBuffer = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.copyBuffer(old, this.indexBuffer, keep);
    gl.deleteBuffer(old);
    this.indexCapacity = bytes;
  }

  /** Copy the first `bytes` of one buffer into another, on the GPU. */
  copyBuffer(from, to, bytes) {
    if (bytes <= 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.COPY_READ_BUFFER, from);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, to);
    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, bytes);
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
  }

  uploadInstances(data, count) {
    const gl = this.gl;
    const bytes = count * 64;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    if (bytes > this.instanceCapacity) {
      let cap = Math.max(this.instanceCapacity, 64 * 256);
      while (cap < bytes) cap *= 2;
      gl.bufferData(gl.ARRAY_BUFFER, cap, gl.DYNAMIC_DRAW);
      this.instanceCapacity = cap;
    }
    if (bytes) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * 16));
    return bytes;
  }

  /**
   * Uniform buffer and textures of a material. A double-sided geometry with a single-sided
   * material has a second one. One object per combination, so DrawState sees what stays bound.
   */
  materialBinding(material, textures, doubleSided) {
    let record = this.materialUbos.get(material);
    if (!record) this.materialUbos.set(material, (record = {}));
    const side = doubleSided || material.doubleSided ? 'double' : 'single';
    const ready = readyTextures(material, textures, (pixels, srgb) => this.createTexture(pixels, srgb));
    let binding = record[side];
    if (binding && binding.key === ready.key) return binding;
    const gl = this.gl;
    packMaterial(this.matData, material, { ...ready.has, doubleSided: side === 'double' });
    const ubo = binding ? binding.ubo : gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, this.matData, gl.STATIC_DRAW);
    const stand = (t) => (t.flat ? this.flatNormalTex : this.whiteTex);
    binding = { key: ready.key, ubo, flags: this.matData[10], textures: MATERIAL_TEXTURES.map((t, i) => ready.list[i] || stand(t)) };
    record[side] = binding;
    return binding;
  }

  overlayUbo(name, rgba) {
    let u = this.overlayUbos.get(name);
    if (!u) {
      u = this.gl.createBuffer();
      this.overlayUbos.set(name, u);
      packOverlay(this.matData, rgba);
      this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, u);
      this.gl.bufferData(this.gl.UNIFORM_BUFFER, this.matData, this.gl.STATIC_DRAW);
    }
    return u;
  }

  /** Free uniform buffers of materials that are no longer used. */
  releaseMaterials(keep) {
    for (const [m, record] of this.materialUbos) {
      if (keep.has(m)) continue;
      for (const b of Object.values(record)) this.gl.deleteBuffer(b.ubo);
      this.materialUbos.delete(m);
    }
  }

  /** Point the instance attributes at row `first` of a buffer of matrices. */
  setInstanceOffset(first, buffer = this.instanceBuffer) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const base = first * 64;
    for (let k = 0; k < 4; k++) gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, 64, base + k * 16);
  }

  resize(width, height) {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  /** What this backend renders with (Renderer.caps). */
  get caps() {
    const gl = this.gl;
    return {
      msaaSamples: this.samples,
      anisotropy: this.aniso ? Math.min(ANISOTROPY, gl.getParameter(this.aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1,
      maxTextureSize: this.maxTextureSize,
      colorSpace: gl.drawingBufferColorSpace || 'srgb',
    };
  }

  /** The program for a material's feature flags under the frame's lights, compiled on first use. */
  meshProgram(flags, lights) {
    const key = `${flags}|${lights}`;
    let p = this.meshPrograms.get(key);
    if (!p) {
      p = program(this.gl, meshVertexShader((flags & TEXTURE_FLAGS) !== 0), meshFragmentShader(flags, lights), 'mesh');
      this.meshPrograms.set(key, p);
    }
    return p;
  }

  /** The multisampled framebuffer frames are drawn into without a multisampled canvas. */
  ensureTarget() {
    if (this.direct) return;
    const gl = this.gl;
    const w = this.canvas.width, h = this.canvas.height;
    if (this.targetSize[0] === w && this.targetSize[1] === h) return;
    this.targetSize = [w, h];
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.colorRb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depthRb);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT24, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.colorRb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depthRb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.resolveRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.resolveFbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.resolveRb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Resolve the multisampled frame into the canvas. */
  present(w, h) {
    if (this.direct) return;
    const gl = this.gl;
    const blit = (from, to) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    };
    blit(this.fbo, this.resolveFbo);
    blit(this.resolveFbo, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** The depth texture array with one layer per cascade, and the framebuffer that draws into it. */
  ensureShadowMap(size) {
    if (this.shadowMap && this.shadowMap.size === size) return;
    this.releaseShadowMap();
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + SHADOW_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, size, size, MAX_CASCADES);
    for (const [name, value] of [
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
      [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, name, value);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.shadowMap = { size, texture, fbo };
  }

  releaseShadowMap() {
    if (!this.shadowMap) return;
    this.gl.deleteTexture(this.shadowMap.texture);
    this.gl.deleteFramebuffer(this.shadowMap.fbo);
    this.shadowMap = null;
  }

  /** Draw the cascades that changed (shadows.js). */
  renderShadows({ size, cascades }) {
    this.ensureShadowMap(size);
    if (!cascades.some((c) => c.draw)) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowMap.fbo);
    gl.viewport(0, 0, size, size);
    gl.bindVertexArray(this.vao);
    const state = new DrawState(gl);
    state.use(this.shadowProgram);
    state.setCull('none');
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    cascades.forEach(({ draw, viewProj }, layer) => {
      if (!draw) return;
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.shadowMap.texture, 0, layer);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(this.lightLocation, false, viewProj);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shadowInstances);
      gl.bufferData(gl.ARRAY_BUFFER, draw.instanceData.subarray(0, draw.instanceCount * 16), gl.DYNAMIC_DRAW);
      for (const b of draw.batches) this.drawBatch(b, this.shadowInstances);
    });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** One instanced draw. */
  drawBatch({ kind, range, firstInstance, count }, instances) {
    const gl = this.gl;
    this.setInstanceOffset(firstInstance, instances);
    gl.drawElementsInstanced(kind === 'triangles' ? gl.TRIANGLES : gl.LINES, range.indexCount, gl.UNSIGNED_INT, range.firstIndex * 4, count);
  }

  /**
   * @param {object} draw result of FrameBuilder.build
   * @param {Float32Array} frameData packed frame uniforms
   * @param {object} ctx {background:[r,g,b,a], textures, overlayColors, cubeRange, shadows}
   */
  render(draw, frameData, ctx) {
    if (this.lost) return;
    if (ctx.shadows) this.renderShadows(ctx.shadows);
    this.beginFrame(frameData, ctx.background);
    this.uploadInstances(draw.instanceData, draw.instanceCount);
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    const state = new DrawState(gl);
    if (draw.depthPrepass) this.drawDepth(draw.batches, state);
    this.drawSurfaces(draw.batches, lightTypes(frameData), ctx.textures, state);
    this.drawOverlays(draw.overlays, ctx, state);
    state.blend(false);
    gl.bindVertexArray(null);
    this.present(this.canvas.width, this.canvas.height);
  }

  /** Clear the target and upload the frame's uniforms. */
  beginFrame(frameData, background) {
    const gl = this.gl;
    this.ensureTarget();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.direct ? null : this.fbo);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const clear = clearColor(this.clear, background);
    gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frameData);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frameUbo);
  }

  /**
   * Depth pre-pass (frame-builder.js depthPrepass): the opaque surfaces' depth with the colour
   * pass's culling, so the colour pass shades each pixel once and draws the same picture.
   */
  drawDepth(batches, state) {
    const gl = this.gl;
    gl.colorMask(false, false, false, false);
    state.use(this.depthProgram);
    for (const b of batches) {
      if (!b.prepass) continue;
      state.setCull(cullOf(b));
      this.drawBatch(b);
    }
    gl.colorMask(true, true, true, true);
  }

  /** The colour pass. Batches arrive sorted by pipeline state, then material. */
  drawSurfaces(batches, lights, textures, state) {
    for (const b of batches) {
      const lines = b.kind === 'lines';
      const binding = this.materialBinding(b.material, textures, b.doubleSided);
      state.use(lines ? this.lineProgram : this.meshProgram(binding.flags, lights));
      state.setCull(lines ? 'none' : cullOf(b));
      state.blend(b.transparent);
      state.material(binding);
      this.drawBatch(b);
    }
  }

  /** Wireframe, normals, bounding boxes and the selection, on top of the scene. */
  drawOverlays({ wireframe, normals, bbox, selection }, { overlayColors, cubeRange }, state) {
    const gl = this.gl;
    const boxes = (overlay) => (overlay && overlay.count ? [{ ...overlay, range: cubeRange }] : []);
    const lines = (program, name, list) => {
      if (!list.length) return;
      state.setCull('none');
      state.blend(true);
      state.use(program);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, this.overlayUbo(name, overlayColors[name]));
      state.binding = null;
      for (const o of list) this.drawBatch(o);
    };
    lines(this.lineProgram, 'wireframe', wireframe);
    lines(this.normalProgram, 'normals', normals);
    lines(this.lineProgram, 'bbox', boxes(bbox));
    gl.disable(gl.DEPTH_TEST);
    lines(this.lineProgram, 'selection', boxes(selection));
    gl.enable(gl.DEPTH_TEST);
  }

  /** Block until the GPU has finished (benchmarks). */
  async finish() {
    this.gl.finish();
    // a 1-pixel read forces completion on implementations where finish() is a no-op
    const px = new Uint8Array(4);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, px);
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    if (this._onLost) this.canvas.removeEventListener('webglcontextlost', this._onLost);
    if (this._onRestored) this.canvas.removeEventListener('webglcontextrestored', this._onRestored);
    this._onLost = this._onRestored = null;
    if (gl.isContextLost()) return;
    gl.deleteBuffer(this.vertexBuffer);
    gl.deleteBuffer(this.indexBuffer);
    gl.deleteBuffer(this.instanceBuffer);
    gl.deleteBuffer(this.frameUbo);
    this.releaseMaterials(new Set());
    this.releaseShadowMap();
    gl.deleteBuffer(this.shadowInstances);
    for (const u of this.overlayUbos.values()) gl.deleteBuffer(u);
    for (const p of this.meshPrograms.values()) gl.deleteProgram(p);
    for (const p of [this.lineProgram, this.normalProgram, this.depthProgram, this.shadowProgram]) gl.deleteProgram(p);
    if (this.whiteTex) gl.deleteTexture(this.whiteTex);
    if (this.flatNormalTex) gl.deleteTexture(this.flatNormalTex);
    gl.deleteVertexArray(this.vao);
    if (!this.direct) {
      gl.deleteFramebuffer(this.fbo);
      gl.deleteRenderbuffer(this.colorRb);
      gl.deleteRenderbuffer(this.depthRb);
      gl.deleteFramebuffer(this.resolveFbo);
      gl.deleteRenderbuffer(this.resolveRb);
    }
  }
}
