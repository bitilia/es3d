// WebGPU rendering backend, built like the WebGL2 one: shared vertex and index buffers,
// one instance buffer, explicit bind group layouts and a cache of pipeline variants.
// Each batch is one drawIndexed call with firstInstance.

import { meshShader, LINE_WGSL, DEPTH_WGSL, SHADOW_WGSL } from '../shaders/wgsl.js';
import { FRAME_BYTES, MATERIAL_FLOATS, MAX_CASCADES, packMaterial, packOverlay, lightTypes, clearColor } from '../lighting.js';
import { MATERIAL_TEXTURES, readyTextures } from '../material-textures.js';
import { VERTEX_BYTES } from '../geometry-pool.js';
import { buildMips } from '../textures.js';

const SAMPLE_COUNT = 4;
const DEPTH_FORMAT = 'depth24plus';
/** A device lost this often without drawing a frame in between is not asked for again. */
const MAX_RESTARTS = 3;

const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const VERTEX_LAYOUTS = [
  {
    arrayStride: VERTEX_BYTES,
    stepMode: 'vertex',
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
    ],
  },
  {
    arrayStride: 64,
    stepMode: 'instance',
    attributes: [
      { shaderLocation: 3, offset: 0, format: 'float32x4' },
      { shaderLocation: 4, offset: 16, format: 'float32x4' },
      { shaderLocation: 5, offset: 32, format: 'float32x4' },
      { shaderLocation: 6, offset: 48, format: 'float32x4' },
    ],
  },
];

const pow2 = (n, min) => {
  let c = min;
  while (c < n) c *= 2;
  return c;
};

/** Culling and winding of a batch's pipeline. */
const cullOf = (batch) => ({ cull: batch.doubleSided ? 'none' : 'back', frontFace: batch.mirrored ? 'cw' : 'ccw' });

/** A render pass that sets a pipeline or material only when it changes. */
class DrawPass {
  constructor(pass) {
    this.pass = pass;
    this.pipeline = null;
    this.material = null;
  }

  setPipeline(pipeline) {
    if (pipeline === this.pipeline) return;
    this.pass.setPipeline(pipeline);
    this.pipeline = pipeline;
  }

  setMaterial(group) {
    if (group === this.material) return;
    this.pass.setBindGroup(1, group);
    this.material = group;
  }

  /** One instanced draw. */
  draw({ range, count, firstInstance }) {
    this.pass.drawIndexed(range.indexCount, count, range.firstIndex, 0, firstInstance);
  }
}

export class WebGPUBackend {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{present?: 'canvas'|'readback'}} [opts] 'readback' renders offscreen and
   *   copies pixels into a 2D canvas (headless testing, screenshots without a swap chain)
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.present = opts.present || 'canvas';
    this.kind = 'webgpu';
    this.zeroToOne = true;
    this.lost = false;
    this.disposed = false;
    this.restarts = 0;
    this.resourceEpoch = 0; // bumps when a new device replaced a lost one
    this.info = '';
    this.errors = [];
    this.clear = new Float32Array(4);
    this.forgetResources();
  }

  /** Everything a device owns, before it has made any of it. */
  forgetResources() {
    this.pipelines = new Map();
    this.meshModules = new Map();
    this.materialBindings = new Map();
    this.overlayBindings = new Map();
    this.poolGeneration = -1;
    this.vertexBuffer = null;
    this.indexBuffer = null;
    this.instanceBuffer = null;
    this.shadowInstances = [];
    this.shadowMap = null;
    this.msaa = null;
    this.depth = null;
    this.offscreen = null;
    this.readBuffer = null;
    this.readPending = null;
    this.gpuBytes = 0;
  }

  async init() {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter is available.');
    const info = adapter.info || {};
    this.info = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'WebGPU adapter';
    const device = await adapter.requestDevice();
    this.device = device;
    this.maxTextureSize = device.limits.maxTextureDimension2D;
    device.lost.then((reason) => this.deviceLost(device, reason));
    device.onuncapturederror = (e) => {
      this.errors.push(e.error && e.error.message ? e.error.message : String(e));
    };
    this.configureCanvas();
    this.createLayouts();
    await this.createModules();
    this.createFrameResources();
  }

  /** The browser took the device away (a driver reset, a sleeping laptop): start again on a new one. */
  async deviceLost(device, { message }) {
    if (this.disposed || device !== this.device) return;
    this.lost = true;
    this.errors.push(`WebGPU device lost: ${message}`);
    while (this.restarts < MAX_RESTARTS && !this.disposed) {
      this.restarts++;
      this.forgetResources();
      try {
        await this.init();
        if (this.disposed) {
          this.device.destroy();
          return;
        }
        this.lost = false;
        this.resourceEpoch++;
        return;
      } catch (e) {
        this.errors.push(`WebGPU restart failed: ${e.message}`);
      }
    }
  }

  configureCanvas() {
    this.canvasUsed = true;
    if (this.present === 'readback') {
      this.format = 'rgba8unorm';
      this.ctx2d = this.canvas.getContext('2d');
      if (!this.ctx2d) throw new Error('Cannot create a 2D context for WebGPU readback presentation.');
      return;
    }
    const context = this.canvas.getContext('webgpu');
    if (!context) {
      this.canvasUsed = false;
      throw new Error('Cannot create a WebGPU canvas context.');
    }
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    // colours are written already encoded as sRGB and tone mapped to 0..1: pin the
    // colour space and standard range so HDR and wide-gamut screens show them unchanged
    // opaque while the background is: the page is not read behind the canvas
    this.alphaMode = 'opaque';
    this.applyConfiguration();
  }

  applyConfiguration() {
    this.context.configure({ device: this.device, format: this.format, alphaMode: this.alphaMode, colorSpace: 'srgb', toneMapping: { mode: 'standard' } });
  }

  /**
   * The canvas shows its alpha only while the background is not opaque. Configured again
   * only when that changes, not per frame; the readback canvas always keeps its alpha.
   */
  useAlphaMode(background) {
    if (this.present === 'readback') return;
    const mode = background.length > 3 && background[3] < 1 ? 'premultiplied' : 'opaque';
    if (mode === this.alphaMode) return;
    this.alphaMode = mode;
    this.applyConfiguration();
  }

  createLayouts() {
    const { device } = this;
    const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const uniform = { binding: 0, visibility: both, buffer: { type: 'uniform' } };
    this.frameLayout = device.createBindGroupLayout({
      entries: [
        uniform,
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    this.materialLayout = device.createBindGroupLayout({
      entries: [
        uniform,
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ...MATERIAL_TEXTURES.map((_, i) => ({ binding: 2 + i, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } })),
      ],
    });
    this.lightLayout = device.createBindGroupLayout({ entries: [uniform] });
    this.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, this.materialLayout] });
    // the depth pre-pass reads only the frame group, the shadow pass only the light's matrix
    this.depthLayout = device.createPipelineLayout({ bindGroupLayouts: [this.frameLayout] });
    this.shadowLayout = device.createPipelineLayout({ bindGroupLayouts: [this.lightLayout] });
  }

  /** Compile the fixed shaders, and one mesh shader so that a broken compiler shows here. */
  async createModules() {
    const { device } = this;
    device.pushErrorScope('validation');
    this.lineModule = device.createShaderModule({ code: LINE_WGSL, label: 'es3d lines' });
    this.depthModule = device.createShaderModule({ code: DEPTH_WGSL, label: 'es3d depth' });
    this.shadowModule = device.createShaderModule({ code: SHADOW_WGSL, label: 'es3d shadows' });
    const modules = { mesh: this.meshModule(0, '0'), lines: this.lineModule, depth: this.depthModule, shadows: this.shadowModule };
    for (const [name, module] of Object.entries(modules)) {
      const { messages } = await module.getCompilationInfo();
      const errors = messages.filter((m) => m.type === 'error').map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
      if (errors.length) throw new Error(`WGSL ${name} shader error: ${errors.join('; ')}`);
    }
    const error = await device.popErrorScope();
    if (error) throw new Error(`WebGPU initialisation error: ${error.message}`);
  }

  createFrameResources() {
    const { device } = this;
    const uniformUsage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.frameBuffer = device.createBuffer({ size: FRAME_BYTES, usage: uniformUsage });
    this.lightBuffers = Array.from({ length: MAX_CASCADES }, () => device.createBuffer({ size: 64, usage: uniformUsage }));
    this.lightGroups = this.lightBuffers.map((buffer) => device.createBindGroup({ layout: this.lightLayout, entries: [{ binding: 0, resource: { buffer } }] }));
    this.shadowSampler = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    this.ensureShadowMap(1); // the frame group always has one bound
    this.sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 8,
    });
    this.whiteTex = this.createTexture({ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }, true);
    this.flatNormalTex = this.createTexture({ width: 1, height: 1, data: new Uint8Array([128, 128, 255, 255]) }, false);
    this.matData = new Float32Array(MATERIAL_FLOATS);
  }

  /** The depth texture array with one layer per cascade, and the frame's bind group around it. */
  ensureShadowMap(size) {
    if (this.shadowMap && this.shadowMap.size === size) return;
    if (this.shadowMap) this.shadowMap.texture.destroy();
    const texture = this.device.createTexture({
      size: [size, size, MAX_CASCADES],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const layers = Array.from({ length: MAX_CASCADES }, (_, layer) => texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1 }));
    this.shadowMap = { size, texture, layers };
    this.frameBindGroup = this.device.createBindGroup({
      layout: this.frameLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameBuffer } },
        { binding: 1, resource: texture.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: this.shadowSampler },
      ],
    });
  }

  createTexture(px, srgb) {
    const levels = px.width > 1 || px.height > 1 ? buildMips(px) : [px];
    const tex = this.device.createTexture({
      size: [px.width, px.height],
      format: srgb ? 'rgba8unorm-srgb' : 'rgba8unorm',
      mipLevelCount: levels.length,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    levels.forEach((lv, i) => {
      const data = lv.data instanceof Uint8Array ? lv.data : new Uint8Array(lv.data.buffer, lv.data.byteOffset, lv.data.byteLength);
      this.device.queue.writeTexture({ texture: tex, mipLevel: i }, data, { bytesPerRow: lv.width * 4, rowsPerImage: lv.height }, [lv.width, lv.height]);
      this.gpuBytes += lv.width * lv.height * 4;
    });
    return { texture: tex, view: tex.createView() };
  }

  destroyTexture(t) {
    t.texture.destroy();
  }

  /** The shader module for a material's feature flags under the frame's lights, compiled on first use. */
  meshModule(flags, lights) {
    const key = `${flags}|${lights}`;
    let m = this.meshModules.get(key);
    if (!m) {
      m = this.device.createShaderModule({ code: meshShader(flags, lights), label: `es3d mesh ${key}` });
      this.meshModules.set(key, m);
    }
    return m;
  }

  /** A pipeline of this kind and state, made on first use. */
  cachedPipeline(key, describe) {
    let p = this.pipelines.get(key);
    if (!p) this.pipelines.set(key, (p = this.device.createRenderPipeline({ label: key, ...describe() })));
    return p;
  }

  meshPipeline({ cull, frontFace, blend, flags, lights }) {
    return this.cachedPipeline(`mesh|${cull}|${frontFace}|${blend}|${flags}|${lights}`, () => {
      const module = this.meshModule(flags, lights);
      return {
        layout: this.pipelineLayout,
        vertex: { module, entryPoint: 'vs_main', buffers: VERTEX_LAYOUTS },
        fragment: { module, entryPoint: 'fs_main', targets: [this.colorTarget(blend)], constants: { alphaOne: blend ? 0 : 1 } },
        primitive: { topology: 'triangle-list', cullMode: cull, frontFace },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: !blend, depthCompare: 'less-equal' },
        multisample: { count: SAMPLE_COUNT },
      };
    });
  }

  /** Lines of the scene and of the overlays; `entry` is the vertex shader. */
  linePipeline({ entry = 'vs_line', blend, depthCompare = 'less-equal' }) {
    return this.cachedPipeline(`${entry}|${blend}|${depthCompare}`, () => ({
      layout: this.pipelineLayout,
      vertex: { module: this.lineModule, entryPoint: entry, buffers: VERTEX_LAYOUTS },
      fragment: { module: this.lineModule, entryPoint: 'fs_line', targets: [this.colorTarget(blend)], constants: { alphaOne: blend ? 0 : 1 } },
      primitive: { topology: 'line-list' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: !blend, depthCompare },
      multisample: { count: SAMPLE_COUNT },
    }));
  }

  colorTarget(blend) {
    return { format: this.format, blend: blend ? ALPHA_BLEND : undefined };
  }

  /** Depth-only pipeline of the pre-pass, with the colour pass's culling. */
  depthPipeline({ cull, frontFace }) {
    return this.cachedPipeline(`depth|${cull}|${frontFace}`, () => ({
      layout: this.depthLayout,
      vertex: { module: this.depthModule, entryPoint: 'vs_depth', buffers: VERTEX_LAYOUTS },
      fragment: { module: this.depthModule, entryPoint: 'fs_depth', targets: [{ format: this.format, writeMask: 0 }] },
      primitive: { topology: 'triangle-list', cullMode: cull, frontFace },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal' },
      multisample: { count: SAMPLE_COUNT },
    }));
  }

  shadowPipeline() {
    return this.cachedPipeline('shadow', () => ({
      layout: this.shadowLayout,
      vertex: { module: this.shadowModule, entryPoint: 'vs_shadow', buffers: VERTEX_LAYOUTS },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 2, depthBiasSlopeScale: 1.5 },
    }));
  }

  ensureTargets() {
    const w = this.canvas.width, h = this.canvas.height;
    if (this.targetW === w && this.targetH === h && this.msaa) return;
    if (this.msaa) this.msaa.destroy();
    if (this.depth) this.depth.destroy();
    this.msaa = this.device.createTexture({ size: [w, h], sampleCount: SAMPLE_COUNT, format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.depth = this.device.createTexture({ size: [w, h], sampleCount: SAMPLE_COUNT, format: DEPTH_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.msaaView = this.msaa.createView();
    this.depthView = this.depth.createView();
    if (this.present === 'readback') {
      if (this.offscreen) this.offscreen.destroy();
      if (this.readBuffer && !this.readPending) this.readBuffer.destroy();
      this.offscreen = this.device.createTexture({ size: [w, h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      this.offscreenView = this.offscreen.createView();
      this.readStride = Math.ceil((w * 4) / 256) * 256;
      this.readBuffer = this.device.createBuffer({ size: this.readStride * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    this.targetW = w;
    this.targetH = h;
  }

  /** Copy the offscreen frame into the 2D canvas (readback presentation). */
  readback(encoder) {
    if (this.readPending) return false;
    const w = this.targetW, h = this.targetH;
    encoder.copyTextureToBuffer({ texture: this.offscreen }, { buffer: this.readBuffer, bytesPerRow: this.readStride }, [w, h]);
    // belongs to the frame being copied, not to a later one drawn while the copy is in flight
    this.readStraight = this.frameStraight;
    return true;
  }

  startReadback() {
    const buf = this.readBuffer;
    const w = this.targetW, h = this.targetH, stride = this.readStride;
    const straight = this.readStraight;
    this.readPending = buf.mapAsync(GPUMapMode.READ).then(() => {
      const raw = new Uint8Array(buf.getMappedRange());
      const px = new Uint8ClampedArray(w * h * 4);
      if (straight) {
        // the frame holds premultiplied colour; putImageData takes straight alpha
        for (let y = 0; y < h; y++) {
          for (let x = 0, s = y * stride, d = y * w * 4; x < w; x++, s += 4, d += 4) {
            const a = raw[s + 3];
            if (a === 0 || a === 255) {
              px[d] = raw[s];
              px[d + 1] = raw[s + 1];
              px[d + 2] = raw[s + 2];
            } else {
              px[d] = Math.min(255, Math.round((raw[s] * 255) / a));
              px[d + 1] = Math.min(255, Math.round((raw[s + 1] * 255) / a));
              px[d + 2] = Math.min(255, Math.round((raw[s + 2] * 255) / a));
            }
            px[d + 3] = a;
          }
        }
      } else {
        for (let y = 0; y < h; y++) px.set(raw.subarray(y * stride, y * stride + w * 4), y * w * 4);
      }
      buf.unmap();
      this.ctx2d.putImageData(new ImageData(px, w, h), 0, 0);
      this.readPending = null;
      // A frame drawn while this copy was in flight was not copied. A page that
      // draws only on change may draw nothing more, so show that frame now.
      if (!this.lastFrameCopied && this.offscreen && !this.lost) {
        const encoder = this.device.createCommandEncoder();
        this.readback(encoder);
        this.device.queue.submit([encoder.finish()]);
        this.lastFrameCopied = true;
        this.startReadback();
      }
    }, () => {}); // the device was lost: the next one draws again
  }

  /**
   * Upload geometry appended to the pool since the last sync. A new generation (reset, repack)
   * uploads everything. A pool that only grew gets a larger buffer, a copy on the GPU, and only the
   * new data.
   */
  syncPool(pool) {
    if (this.lost) return 0;
    const d = this.device;
    const vBytes = pool.vertexCapacityBytes;
    const iBytes = pool.indexCapacityBytes;
    const vUsage = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const iUsage = GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    let uploaded = 0;
    if (pool.generation !== this.poolGeneration || !this.vertexBuffer) {
      if (this.vertexBuffer) this.vertexBuffer.destroy();
      if (this.indexBuffer) this.indexBuffer.destroy();
      this.vertexBuffer = d.createBuffer({ size: pow2(vBytes, 1 << 16), usage: vUsage });
      this.indexBuffer = d.createBuffer({ size: pow2(iBytes, 1 << 16), usage: iUsage });
      this.poolGeneration = pool.generation;
      pool.uploadedVertices = 0;
      pool.uploadedIndices = 0;
    } else {
      let encoder = null;
      const grow = (old, bytes, usage, keep) => {
        const next = d.createBuffer({ size: pow2(bytes, 1 << 16), usage });
        if (keep > 0) {
          encoder ||= d.createCommandEncoder();
          encoder.copyBufferToBuffer(old, 0, next, 0, keep);
        }
        return next;
      };
      const oldV = this.vertexBuffer.size < vBytes ? this.vertexBuffer : null;
      const oldI = this.indexBuffer.size < iBytes ? this.indexBuffer : null;
      if (oldV) this.vertexBuffer = grow(oldV, vBytes, vUsage, pool.uploadedVertices * VERTEX_BYTES);
      if (oldI) this.indexBuffer = grow(oldI, iBytes, iUsage, pool.uploadedIndices * 4);
      // the copy is queued before the writes below, so the new data lands after it;
      // destroying a buffer waits for submitted work that reads it
      if (encoder) d.queue.submit([encoder.finish()]);
      if (oldV) oldV.destroy();
      if (oldI) oldI.destroy();
    }
    const p = pool.pending();
    if (p.vertexEnd > p.vertexStart) {
      pool.forEachVertices(p.vertexStart, p.vertexEnd, (first, src) => {
        d.queue.writeBuffer(this.vertexBuffer, first * VERTEX_BYTES, src.buffer, src.byteOffset, src.byteLength);
        uploaded += src.byteLength;
      });
    }
    if (p.indexEnd > p.indexStart) {
      pool.forEachIndices(p.indexStart, p.indexEnd, (first, src) => {
        d.queue.writeBuffer(this.indexBuffer, first * 4, src.buffer, src.byteOffset, src.byteLength);
        uploaded += src.byteLength;
      });
    }
    pool.markUploaded();
    return uploaded;
  }

  /** Write the frame's instance matrices, into a larger buffer when they do not fit. */
  uploadInstances(data, count) {
    this.instanceBuffer = this.writeInstances(this.instanceBuffer, data, count);
    return count * 64;
  }

  writeInstances(old, data, count) {
    const bytes = Math.max(64, count * 64);
    let buffer = old;
    if (!old || old.size < bytes) {
      if (old) old.destroy();
      buffer = this.device.createBuffer({ size: pow2(bytes, 64 * 256), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    }
    if (count) this.device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, count * 64);
    return buffer;
  }

  materialGroup(buffer, textures) {
    return this.device.createBindGroup({
      layout: this.materialLayout,
      entries: [
        { binding: 0, resource: { buffer } },
        { binding: 1, resource: this.sampler },
        ...MATERIAL_TEXTURES.map((t, i) => ({ binding: 2 + i, resource: (textures[i] || (t.flat ? this.flatNormalTex : this.whiteTex)).view })),
      ],
    });
  }

  /**
   * Uniform buffer and textures of a material. A double-sided geometry with a single-sided
   * material has a second one.
   */
  materialBinding(material, textures, doubleSided) {
    let record = this.materialBindings.get(material);
    if (!record) this.materialBindings.set(material, (record = {}));
    const side = doubleSided || material.doubleSided ? 'double' : 'single';
    const ready = readyTextures(material, textures, (pixels, srgb) => this.createTexture(pixels, srgb));
    const old = record[side];
    if (old && old.key === ready.key) return old;
    if (old) old.buffer.destroy();
    packMaterial(this.matData, material, { ...ready.has, doubleSided: side === 'double' });
    const buffer = this.materialBuffer();
    record[side] = { key: ready.key, buffer, bindGroup: this.materialGroup(buffer, ready.list), flags: this.matData[10] };
    return record[side];
  }

  /** A uniform buffer with what matData holds. */
  materialBuffer() {
    const buffer = this.device.createBuffer({ size: MATERIAL_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, this.matData);
    return buffer;
  }

  overlayBinding(name, rgba) {
    let b = this.overlayBindings.get(name);
    if (b) return b;
    packOverlay(this.matData, rgba);
    b = this.materialGroup(this.materialBuffer(), []);
    this.overlayBindings.set(name, b);
    return b;
  }

  releaseMaterials(keep) {
    for (const [m, rec] of this.materialBindings) {
      if (keep.has(m)) continue;
      for (const b of Object.values(rec)) b.buffer.destroy();
      this.materialBindings.delete(m);
    }
  }

  /** What this backend renders with (Renderer.caps). */
  get caps() {
    return {
      msaaSamples: SAMPLE_COUNT,
      anisotropy: 8,
      maxTextureSize: this.maxTextureSize || 0,
      colorSpace: 'srgb',
    };
  }

  resize(width, height) {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  /** Draw the cascades that changed (shadows.js). */
  encodeShadows(encoder, { size, cascades }) {
    this.ensureShadowMap(size);
    cascades.forEach(({ draw, viewProj }, i) => {
      if (!draw) return;
      this.shadowInstances[i] = this.writeInstances(this.shadowInstances[i], draw.instanceData, draw.instanceCount);
      this.device.queue.writeBuffer(this.lightBuffers[i], 0, viewProj);
      const pass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: this.shadowMap.layers[i], depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      pass.setBindGroup(0, this.lightGroups[i]);
      const drawing = this.beginDrawing(pass, this.shadowInstances[i]);
      drawing.setPipeline(this.shadowPipeline());
      for (const b of draw.batches) drawing.draw(b);
      pass.end();
    });
  }

  beginDrawing(pass, instances) {
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setIndexBuffer(this.indexBuffer, 'uint32');
    pass.setVertexBuffer(1, instances);
    return new DrawPass(pass);
  }

  /** @param {object} ctx {background:[r,g,b,a], textures, overlayColors, cubeRange, shadows} */
  render(draw, frameData, ctx) {
    if (this.lost) return;
    this.restarts = 0;
    const { queue } = this.device;
    this.useAlphaMode(ctx.background);
    this.ensureTargets();
    const clear = clearColor(this.clear, ctx.background);
    // the readback copy turns this frame's bytes into straight alpha when the background is not opaque
    if (this.present === 'readback') this.frameStraight = clear[3] < 1;
    queue.writeBuffer(this.frameBuffer, 0, frameData.buffer, frameData.byteOffset, frameData.byteLength);
    this.uploadInstances(draw.instanceData, draw.instanceCount);
    const encoder = this.device.createCommandEncoder();
    if (ctx.shadows) this.encodeShadows(encoder, ctx.shadows);
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.msaaView,
          resolveTarget: this.present === 'readback' ? this.offscreenView : this.context.getCurrentTexture().createView(),
          clearValue: { r: clear[0], g: clear[1], b: clear[2], a: clear[3] },
          loadOp: 'clear',
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: { view: this.depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    pass.setBindGroup(0, this.frameBindGroup);
    const drawing = this.beginDrawing(pass, this.instanceBuffer);
    if (draw.depthPrepass) this.drawDepth(draw.batches, drawing);
    this.drawSurfaces(draw.batches, lightTypes(frameData), ctx.textures, drawing);
    this.drawOverlays(draw.overlays, ctx, drawing);
    pass.end();
    const copied = this.present === 'readback' && this.readback(encoder);
    queue.submit([encoder.finish()]);
    if (copied) this.startReadback();
    this.lastFrameCopied = copied;
  }

  /**
   * Depth pre-pass (frame-builder.js depthPrepass): the opaque surfaces' depth with the colour
   * pass's culling, so the colour pass shades each pixel once and draws the same picture.
   */
  drawDepth(batches, drawing) {
    for (const b of batches) {
      if (!b.prepass) continue;
      drawing.setPipeline(this.depthPipeline(cullOf(b)));
      drawing.draw(b);
    }
  }

  /** The colour pass. Batches arrive sorted by pipeline state, then material. */
  drawSurfaces(batches, lights, textures, drawing) {
    for (const b of batches) {
      const binding = this.materialBinding(b.material, textures, b.doubleSided);
      const blend = b.transparent;
      drawing.setPipeline(b.kind === 'lines' ? this.linePipeline({ blend }) : this.meshPipeline({ ...cullOf(b), blend, flags: binding.flags, lights }));
      drawing.setMaterial(binding.bindGroup);
      drawing.draw(b);
    }
  }

  /** Wireframe, normals, bounding boxes and the selection, on top of the scene. */
  drawOverlays({ wireframe, normals, bbox, selection }, { overlayColors, cubeRange }, drawing) {
    const boxes = (overlay) => (overlay && overlay.count ? [{ ...overlay, range: cubeRange }] : []);
    const lines = (name, list, options) => {
      if (!list.length) return;
      drawing.setPipeline(this.linePipeline({ blend: true, ...options }));
      drawing.setMaterial(this.overlayBinding(name, overlayColors[name]));
      for (const o of list) drawing.draw(o);
    };
    lines('wireframe', wireframe);
    lines('normals', normals, { entry: 'vs_normals' });
    lines('bbox', boxes(bbox));
    lines('selection', boxes(selection), { depthCompare: 'always' });
  }

  async finish() {
    await this.device.queue.onSubmittedWorkDone();
    if (this.readPending) await this.readPending;
    if (this.present === 'readback' && !this.lastFrameCopied && this.offscreen) {
      // the latest frame was rendered while an older readback was in flight
      const encoder = this.device.createCommandEncoder();
      this.readback(encoder);
      this.device.queue.submit([encoder.finish()]);
      this.startReadback();
      await this.readPending;
      this.lastFrameCopied = true;
    }
  }

  dispose() {
    this.disposed = true;
    if (!this.device) return;
    // destroying the device frees everything made with it
    this.device.destroy();
  }
}
