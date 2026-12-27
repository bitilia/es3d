// ES3D Studio: one document, one 3D view and two ways to edit. In Code the
// source is the document; in Build it is a model of points, planes and
// elements (src/modeller/), written back to the source on the way out.

import { h, $, clear, debounce, formatBytes } from './dom.js';
import { icon } from './icons.js';
import { Editor } from './editor.js';
import { SceneTree } from './scene-tree.js';
import { Inspector } from './inspector.js';
import { StatsPanel } from './stats-panel.js';
import { wireMenus } from './menu.js';
import { exportFiles, comparableFiles } from './exports.js';
import { setAttributeEdit, removeAttributeEdit, deleteElementEdit, appendChildEdit, SNIPPETS } from './text-edits.js';
import { compile, elementDiagnostic, GeometryCache } from '../pipeline.js';
import { parse, detectSyntax } from '../format/parse.js';
import { serialize } from '../format/serializer.js';
import { updateDynamic } from '../scene/flatten.js';
import { pick } from '../scene/picking.js';
import { createRenderer, PROGRESSIVE_BUDGET_MS } from '../render/renderer.js';
import { Camera } from '../render/camera.js';
import { OrbitControls } from '../render/orbit-controls.js';
import { loadFile } from '../io/file-loader.js';
import { pickMainFile } from '../io/convert.js';
import { readHandoff } from '../../docs/site/handoff.js';
import { download } from '../io/download.js';
import { gzip, unpackGzip, isGzip } from '../io/compression.js';
import { optimize } from '../optimize/optimizer.js';
import { openGeometryStore, persistGeometry } from '../cache/geometry-store.js';

/** The site's front page; documents are named by their path from here. */
const SITE = new URL('../', location.href);

const now = () => performance.now();
const MEDIA_TYPE = 'model/vnd.es3d';
const EMPTY = '<es3d version="1">\n  <title>Untitled</title>\n</es3d>\n';
/** Keys that switch a view option while the source is edited. */
const VIEW_KEYS = { s: '#tg-shadows', w: '#tg-wireframe', n: '#tg-normals', b: '#tg-bbox', l: '#tg-lod' };

const isTyping = (el) => Boolean(el) && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['checkbox', 'button', 'color'].includes(el.type)));
const hasComments = (text, syntax) => (syntax === 'compact' ? /^\s*(\/\/|\/\*)/m : syntax === 'json' ? /"#comment"/ : /<!--/).test(text);

function flip(id) {
  const box = $(id);
  box.checked = !box.checked;
  box.dispatchEvent(new Event('change'));
}

export class App {
  constructor() {
    this.params = new URLSearchParams(location.search);
    this.cache = new GeometryCache();
    // meshes kept between visits (IndexedDB); ?nocache keeps nothing. Edits
    // make new records, so wait a little longer before saving than a page does
    this.persist = persistGeometry(this.params.has('nocache') ? null : openGeometryStore(), { delay: 4000 });
    this.holdUntil = 0; // an opened document waits this long at most for its stored meshes
    this.camera = new Camera();
    this.compiled = null;
    this.current = null;
    this.geometryDiagnostics = [];
    this.selectedUid = 0;
    this.selectedPath = null;
    this.playing = !this.params.has('paused');
    this.time = Number(this.params.get('t') || 0);
    this.progress = Math.min(1, Math.max(0, Number(this.params.get('progress') || 0))); // scroll timeline
    this.fileName = 'untitled.es3d';
    /** the open document's path on the site; null for the user's own */
    this.sitePath = null;
    this.loadedBytes = 0;
    this.dirty = true;
    this.frames = 0;
    this.fpsTime = now();
    this.fps = 0;
    this.lastFrame = now();
    this.statsTime = 0;
    this.sceneCameras = [];
    this.tessMs = 0;
    this.mode = 'code';
    /** the Build half, loaded when it is first opened */
    this.modeller = null;
    /** what the Build half draws with; null without a renderer */
    this.view = null;
  }

  // ---------------------------------------------------------------------------
  // setup

  async init() {
    document.body.classList.toggle('minimal', this.params.get('ui') === 'minimal');
    this.editor = new Editor($('#editor'), {
      onChange: () => {
        this.setAddress(null);
        this.scheduleCompile();
      },
      onCursor: (off) => this.selectAtOffset(off),
    });
    this.tree = new SceneTree($('#tree'), { onSelect: (uid) => this.select(uid, { reveal: true }) });
    this.inspector = new Inspector($('#inspector'), {
      onEdit: (el, name, raw) => this.applyEdit(setAttributeEdit(this.current.doc, el, name, raw)),
      onRemove: (el, name) => this.applyEdit(removeAttributeEdit(this.current.doc, el, name)),
      onDelete: (el) => {
        this.selectedUid = 0;
        this.selectedPath = null;
        this.applyEdit(deleteElementEdit(this.current.doc, el));
      },
      onAddChild: (el, kind) => this.applyEdit(appendChildEdit(this.current.doc, el, SNIPPETS[kind])),
      onReveal: (el) => this.editor.reveal(el.start, Math.max(0, el.openEnd - el.start)),
      onSelect: (uid) => this.select(uid, { reveal: true }),
    });
    this.inspector.show(null, null);
    this.stats = new StatsPanel($('#stats'));
    this.scheduleCompile = debounce(() => this.compileNow(false), 220);

    await this.initRenderer();
    this.bindUI();
    await this.loadManifest();
    await this.openFirst();
    requestAnimationFrame((t) => this.frame(t));
  }

  /**
   * The document the address asks for: one handed over by another page, a
   * file of the site (?file=examples/04-forest.es3d) or an example by its id,
   * else the model Build kept or the first example.
   */
  async openFirst() {
    const build = this.params.get('mode') === 'build';
    const example = this.params.get('example');
    const file = this.params.get('file');
    const handoff = this.params.has('handoff') ? readHandoff() : null;
    if (this.params.has('handoff') && !handoff) this.toast('The converted document could not be handed over (browser storage is unavailable). Download it on the converter page and open it here.', 'error', 0);
    if (handoff) await this.openFile(new File([handoff.text], handoff.name || 'converted.es3d'));
    else if (build && !file && !example) return this.setMode('build', { saved: true });
    else if (!(await (file ? this.loadUrl(file) : example && this.loadExample(example)))) await this.loadExample(this.examples[0]?.id);
    if (build) await this.setMode('build');
    return undefined;
  }

  async initRenderer() {
    const backend = this.params.get('renderer') || this.params.get('backend') || 'auto';
    const present = this.params.get('present') || 'canvas';
    let canvas = $('#viewport');
    try {
      this.renderer = await createRenderer(canvas, { backend, present });
      this.renderer.options.tessellationBudget = PROGRESSIVE_BUDGET_MS;
      this.renderer.options.shadows = this.params.get('shadows') !== 'off';
      $('#tg-shadows').checked = this.renderer.options.shadows;
    } catch (e) {
      this.renderer = null;
      this.toast(`Renderer unavailable: ${e.message}`, 'error', 0);
      $('#backend-label').textContent = 'no GPU renderer';
      return;
    }
    if (this.renderer.canvas) canvas = this.renderer.canvas;
    this.canvas = canvas;
    this.seenDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.gpuEpoch = this.renderer.backend.resourceEpoch || 0;
    const label = this.renderer.kind === 'webgpu' ? 'WebGPU' : 'WebGL2';
    $('#backend-label').textContent = label;
    $('#backend-label').title = `${label}: ${this.renderer.info}${this.renderer.fallbackReason ? `\nWebGPU unavailable: ${this.renderer.fallbackReason}` : ''}`;
    this.controls = new OrbitControls(canvas, this.camera);
    this.controls.onChange = () => {
      this.dirty = true;
      $('#camera-select').value = 'free';
    };
    this.view = this.modelView();
    this.controls.onClick = (x, y, e) => (this.mode === 'build' ? this.modeller.clickScene(x, y, e) : this.pickAt(x, y));
    this.controls.onDoubleClick = (x, y) => {
      if (this.mode === 'build') return;
      const hit = this.rayPick(x, y);
      if (hit) this.controls.focus(hit.point);
    };
    this.renderer.textures.onReady = () => (this.dirty = true);
    this.renderer.textures.onError = (entry, err) => {
      this.geometryDiagnostics.push({ severity: 'warning', code: 'W_TEXTURE', message: `Texture '${entry.spec.key}' could not be loaded: ${err.message}`, element: null, phase: 'render' });
      this.refreshDiagnostics();
    };
    this.cache.onDiagnostic = (d) => {
      this.geometryDiagnostics.push(d);
      this.refreshDiagnosticsSoon();
    };
    this.refreshDiagnosticsSoon = debounce(() => this.refreshDiagnostics(), 100);
    const ro = new ResizeObserver(() => (this.dirty = true));
    ro.observe(canvas.parentElement);
  }

  /** The view as the Build half uses it: the shared renderer, camera and mesh cache. */
  modelView() {
    const app = this;
    return {
      camera: this.camera,
      renderer: this.renderer,
      get result() {
        return app.compiled && { scene: app.compiled.scene, doc: app.compiled.doc, cache: app.cache };
      },
      show: (text) => app.showScene(compile(text, { cache: app.cache, time: app.time, progress: app.progress })),
      invalidate: () => (app.dirty = true),
    };
  }

  bindUI() {
    wireMenus();
    this.bindFiles();
    this.bindView();
    $('#mode-code').addEventListener('click', () => this.setMode('code'));
    $('#mode-build').addEventListener('click', () => this.setMode('build'));
    $('#btn-undo').addEventListener('click', () => (this.mode === 'build' ? this.modeller.undo() : this.editor.history('undo')));
    $('#btn-redo').addEventListener('click', () => (this.mode === 'build' ? this.modeller.redo() : this.editor.history('redo')));
    $('#btn-format').addEventListener('click', () => this.reformat());
    $('#btn-convert').addEventListener('click', () => this.convertSyntax());
    $('#btn-optimize').addEventListener('click', () => this.runOptimize());
    $('#btn-compare').addEventListener('click', () => this.compareFormats());
    $('#diag-head').addEventListener('click', () => this.showProblems($('#diagnostics').classList.contains('collapsed')));
    window.addEventListener('keydown', (e) => this.key(e));
    this.bindDrop();
    document.querySelectorAll('.splitter').forEach((s) => this.bindSplitter(s));
  }

  bindFiles() {
    $('#btn-open').addEventListener('click', () => $('#file-input').click());
    $('#file-input').addEventListener('change', async (e) => {
      if (e.target.files.length) await this.openFile(e.target.files);
      e.target.value = '';
    });
    $('#btn-new').addEventListener('click', () => this.openFile(new File([EMPTY], 'untitled.es3d')));
    $('#btn-example').addEventListener('click', () => this.setMode('build', { house: true }));
    $('#examples').addEventListener('click', (e) => e.target.dataset.example && this.loadExample(e.target.dataset.example));
    $('#export-menu').addEventListener('click', (e) => {
      const kind = e.target.closest('[data-export]')?.dataset.export;
      if (kind) this.exportAs(kind);
    });
    const name = $('#file-name');
    name.addEventListener('change', () => this.setFileName(name.value.trim() || 'untitled'));
    name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());
  }

  setFileName(name) {
    this.fileName = name.replace(/(\.es3d)?$/i, '.es3d');
    $('#file-name').value = this.fileName;
  }

  bindView() {
    const option = (id, apply) =>
      $(id).addEventListener('change', (e) => {
        apply(e.target);
        this.dirty = true;
      });
    const setting = (key) => (box) => {
      if (this.renderer) this.renderer.options[key] = box.checked;
    };
    for (const key of ['shadows', 'wireframe', 'normals', 'bbox']) option(`#tg-${key}`, setting(key));
    option('#tg-lod', setting('autoLod'));
    option('#tg-play', (box) => (this.playing = box.checked));
    option('#tg-limits', () => this.configureControls());
    option('#quality', (select) => {
      this.cache.setQuality(Number(select.value));
      // every mesh is regenerated at the new quality, so none of the packed ones is reused
      if (this.compiled && this.renderer) this.renderer.setScene(this.compiled.scene, (en, lod) => this.cache.mesh(en, lod), { keepGeometry: false });
    });
    $('#tg-play').checked = this.playing;
    $('#scroll-progress').value = String(this.progress);
    $('#scroll-progress').addEventListener('input', (e) => {
      this.progress = Number(e.target.value);
      this.updateAnimation();
    });
    $('#camera-select').addEventListener('change', (e) => this.useCamera(e.target.value));
    $('#btn-frame').addEventListener('click', () => (this.mode === 'build' ? this.modeller.frameModel() : this.frameAll()));
  }

  /** Shortcuts, outside text fields except for saving. */
  key(e) {
    const command = e.ctrlKey || e.metaKey;
    if (command && e.key === 's') {
      e.preventDefault();
      this.exportAs('source');
      return;
    }
    if (isTyping(e.target)) return;
    // Space on a button presses the button
    if (e.key === ' ' && !e.target.closest?.('button, a, summary, input')) {
      e.preventDefault();
      flip('#tg-play');
    } else if (this.mode === 'build') this.modeller.key(e);
    else if (command || e.altKey) return;
    else if (Object.hasOwn(VIEW_KEYS, e.key)) flip(VIEW_KEYS[e.key]);
    else if (e.key === 'f') this.frameAll();
    else if (e.key === 'Escape') this.select(0);
  }

  /** A file dropped anywhere is opened. */
  bindDrop() {
    const overlay = $('#drop-overlay');
    let depth = 0;
    const enter = (by) => {
      depth = Math.max(0, depth + by);
      overlay.classList.toggle('show', depth > 0);
    };
    window.addEventListener('dragenter', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      e.preventDefault();
      enter(1);
    });
    window.addEventListener('dragleave', () => enter(-1));
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      enter(-Infinity);
      if (e.dataTransfer.files.length) await this.openFile(e.dataTransfer.files);
    });
  }

  /** Side panels are resized by dragging the bar beside them, or with the arrow keys on it. */
  bindSplitter(bar) {
    const layout = $('#layout');
    const left = bar.dataset.side === 'left';
    const set = (x) => {
      const rect = layout.getBoundingClientRect();
      const width = left ? x - rect.left : rect.right - x;
      layout.style.setProperty(`--${bar.dataset.side}`, `${Math.max(260, Math.min(rect.width * (left ? 0.6 : 0.45), width))}px`);
      this.dirty = true;
    };
    bar.addEventListener('pointerdown', (e) => {
      bar.setPointerCapture(e.pointerId);
      const move = (ev) => set(ev.clientX);
      bar.addEventListener('pointermove', move);
      bar.addEventListener('lostpointercapture', () => bar.removeEventListener('pointermove', move), { once: true });
    });
    bar.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -24, ArrowRight: 24 }[e.key];
      if (!step) return;
      e.preventDefault();
      set(bar.getBoundingClientRect().left + step);
    });
  }

  // ---------------------------------------------------------------------------
  // Code and Build

  /**
   * Switch how the document is edited.
   * @param {'code'|'build'} mode
   * @param {{saved?: boolean, house?: boolean, fresh?: boolean}} [open] what Build starts from,
   *   when not the document: the model this browser kept, or the example house.
   *   fresh: the document was just opened, so there is nothing to undo to
   */
  async setMode(mode, open = {}) {
    const start = open.saved || open.house;
    if (mode === this.mode && !start) return;
    if (mode === 'build') {
      if (!this.modeller) {
        const { Modeller } = await import('../modeller/app.js');
        this.modeller = window.modeller = new Modeller(this);
      }
      this.scheduleCompile.cancel();
      if (start) {
        const model = this.modeller.startWith(open);
        this.editor.setValue(model.text, 'xml');
        this.setFileName(model.name);
      } else if (!this.enterBuild(open.fresh)) return;
      this.showMode('build');
      this.modeller.show(Boolean(start || open.fresh));
    } else {
      const before = this.editor.value;
      const { text, edited } = this.modeller.leave();
      this.showMode('code');
      if (edited) {
        this.editor.replaceRange(0, before.length, text);
        if (hasComments(before, this.editor.syntax)) this.toast('Building rewrote the source, and its comments are gone from it. Undo brings them back.', 'warning', 9000);
      }
      this.compileNow(false);
    }
  }

  showMode(mode) {
    this.mode = mode;
    document.body.dataset.mode = mode;
    this.setAddress(this.sitePath);
    for (const m of ['code', 'build']) $(`#mode-${m}`).setAttribute('aria-pressed', String(m === mode));
    $('#stale').classList.remove('show');
    $('#hud').textContent = '';
    $('#camera-select').value = 'free';
    if (this.renderer) this.renderer.selection = new Set();
    if (mode === 'code') for (const id of ['#btn-undo', '#btn-redo']) $(id).disabled = false;
    this.configureControls();
    this.dirty = true;
  }

  /** Read the source into the Build half. A source with errors stays in Code, where they are shown. */
  enterBuild(fresh) {
    try {
      this.modeller.enter(this.editor.value, { fresh, syntax: this.editor.syntax });
      return true;
    } catch {
      this.toast('Fix the errors in the source first: Build needs a scene it can read.', 'error');
      this.showProblems(true);
      return false;
    }
  }

  /** The document as text, whichever half is editing it. */
  sourceText() {
    return this.mode === 'build' ? this.modeller.currentText() : this.editor.value;
  }

  /** The document without the marks Build draws on it, and its meshes. */
  cleanScene() {
    if (this.mode !== 'build') return { compiled: this.compiled, cache: this.cache };
    const cache = new GeometryCache();
    return { compiled: compile(this.sourceText(), { cache }), cache };
  }

  showProblems(open) {
    $('#diagnostics').classList.toggle('collapsed', !open);
    $('#diag-head').setAttribute('aria-expanded', String(open));
  }

  // ---------------------------------------------------------------------------
  // documents

  async loadManifest() {
    try {
      const res = await fetch(new URL('examples/manifest.json', SITE));
      this.examples = (await res.json()).examples;
    } catch {
      this.examples = [];
    }
    clear($('#examples')).append(...this.examples.map((e) => h('button', { type: 'button', 'data-example': e.id, title: e.description }, e.title)));
  }

  async loadExample(id) {
    const ex = this.examples.find((e) => e.id === id);
    if (ex) return this.loadUrl(`examples/${ex.file}`);
    if (id) this.toast(`There is no example called ${id}.`, 'error');
    return false;
  }

  /** Open a file by its path on the site, or by its full address; whether it could be read. */
  async loadUrl(path) {
    const url = new URL(path, SITE);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // a host that answers a missing file with a page of its own
      if ((res.headers.get('content-type') || '').startsWith('text/html')) throw new Error('there is no such file');
      const opened = await this.openFile(new File([await res.arrayBuffer()], decodeURIComponent(url.pathname.split('/').pop())));
      if (opened) this.setAddress(path);
      return opened;
    } catch (e) {
      this.toast(`Could not load ${path}: ${e.message}`, 'error');
      return false;
    }
  }

  /**
   * Keep the address on the document that is open, so that it can be shared
   * and reloaded: the file's path, or none once the document is the user's own.
   */
  setAddress(path) {
    this.sitePath = path;
    const url = new URL(location.href);
    for (const key of ['file', 'example', 'handoff', 'mode']) url.searchParams.delete(key);
    if (path) url.searchParams.set('file', path);
    if (this.mode === 'build') url.searchParams.set('mode', 'build');
    url.search = url.search.replaceAll('%2F', '/');
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }

  /** Open a file, or a main file with its companions, as the user's own document; whether it could be read. */
  async openFile(fileOrFiles) {
    const files = fileOrFiles && typeof fileOrFiles.arrayBuffer === 'function' ? [fileOrFiles] : Array.from(fileOrFiles || []);
    let file = files[0];
    let r;
    try {
      const unpacked = [];
      for (const f of files) {
        let bytes = new Uint8Array(await f.arrayBuffer());
        let name = f.name || 'untitled.es3d';
        if (isGzip(bytes)) {
          bytes = await unpackGzip(bytes, name);
          name = name.replace(/\.svgz$/i, '.svg').replace(/\.gz$/i, '');
        }
        unpacked.push({ name, bytes, file: f });
      }
      file = (pickMainFile(unpacked) || unpacked[0] || {}).file;
      r = await loadFile(files);
    } catch (e) {
      const msg = e?.message || String(e);
      const prefix = file?.name && !msg.includes(file.name) ? `Could not open ${file.name}` : 'Could not open';
      this.toast(`${prefix}: ${msg}`, 'error');
      return false;
    }
    const text = r.text;
    this.setAddress(null);
    this.setFileName(r.name.replace(/\.(es3d|obj|glb|gltf|stl|svg|svgz|json|step|stp|p21|x3d|x3dv|usda|usdc|usdz|scad)$/i, ''));
    this.loadedBytes = r.originalSize;
    if (r.note) this.toast(`${r.name}: ${r.note}`);
    this.selectedUid = 0;
    this.selectedPath = null;
    this.editor.setValue(text, detectSyntax(text));
    if (this.mode === 'build') {
      if (this.enterBuild(true)) {
        this.modeller.show(true);
        return true;
      }
      this.showMode('code');
    }
    this.compileNow(true);
    return true;
  }

  /** Draw a compiled document; the previous one stays when it has errors. */
  showScene(res) {
    if (!res.ok || !res.scene) return false;
    this.compiled = res;
    if (this.renderer) this.renderer.setScene(res.scene, (e, lod) => this.cache.mesh(e, lod));
    this.sceneCameras = res.scene.cameras.slice();
    $('#scroll-wrap').hidden = !res.scene.animation.scroll;
    this.configureControls();
    this.dirty = true;
    return true;
  }

  compileNow(isNew) {
    this.scheduleCompile.cancel();
    const text = this.editor.value;
    this.geometryDiagnostics = [];
    const res = compile(text, { cache: this.cache, time: this.time, progress: this.progress });
    this.current = res;
    if (res.doc) this.editor.setSyntax(res.doc.syntax === 'binary' ? 'xml' : res.doc.syntax);
    $('#syntax-label').textContent = res.doc ? { xml: 'markup', compact: 'compact', json: 'JSON', binary: 'binary' }[res.doc.syntax] : '';
    $('#btn-convert').textContent = res.doc && res.doc.syntax === 'compact' ? 'To markup' : 'To compact';
    if (this.showScene(res)) {
      this.populateCameras();
      if (isNew) {
        if (this.sceneCameras.length) this.useCamera('0');
        else this.frameAll();
        this.holdUntil = now() + 50;
        this.persist.restore(this.cache).finally(() => {
          this.holdUntil = 0;
          this.dirty = true;
        });
      }
      this.tessMs = 0;
      $('#stale').classList.remove('show');
    } else if (this.compiled) {
      $('#stale').classList.add('show');
    }
    if (res.doc && res.doc.root) {
      this.tree.setDocument(res.doc);
      this.restoreSelection();
    } else {
      this.tree.setDocument(null);
    }
    this.refreshDiagnostics();
    this.updateSourceStats(text);
  }

  allDiagnostics() {
    const res = this.current;
    if (!res) return [];
    const geo = this.geometryDiagnostics.map((d) => elementDiagnostic(res.doc, d));
    return [...res.diagnostics, ...geo];
  }

  refreshDiagnostics() {
    const list = this.allDiagnostics();
    this.editor.setDiagnostics(list.map((d) => ({ offset: d.offset, length: d.length, severity: d.severity, line: d.line })));
    const panel = $('#diag-list');
    clear(panel);
    const errors = list.filter((d) => d.severity === 'error').length;
    const warnings = list.length - errors;
    $('#diag-count').textContent = list.length ? `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}` : 'No problems';
    $('#diag-count').className = errors ? 'has-errors' : warnings ? 'has-warnings' : 'ok';
    for (const d of list) {
      const loc = d.line > 0 ? `${d.line}:${d.column}` : d.path || '';
      const item = h(
        'div',
        { class: `diag diag-${d.severity}`, title: d.format(this.current && this.current.doc ? this.current.doc.lineIndex : null) },
        h('span', { class: 'diag-icon' }, icon(d.severity === 'error' ? 'error' : 'warning')),
        h('span', { class: 'diag-title' }, d.title),
        h('span', { class: 'diag-loc' }, loc),
        h('div', { class: 'diag-msg' }, d.message, d.suggestion ? h('span', { class: 'diag-sug' }, ` Did you mean: ${d.suggestion}?`) : null),
        d.hint ? h('div', { class: 'diag-hint' }, d.hint) : null,
      );
      if (d.offset >= 0) item.addEventListener('click', () => this.editor.reveal(d.offset, d.length));
      panel.append(item);
    }
    if (errors) this.showProblems(true);
  }

  async updateSourceStats(text) {
    const res = this.current;
    const bytes = new TextEncoder().encode(text).length;
    const syntaxNames = { xml: 'markup', compact: 'compact', json: 'JSON', binary: 'binary' };
    const base = {
      syntax: res && res.doc ? syntaxNames[res.doc.syntax] || res.doc.syntax : '–',
      sourceBytes: bytes,
      loadedBytes: this.loadedBytes,
      elements: res && res.doc ? res.doc.elementCount : 0,
      parseMs: res ? res.timings.parse : null,
      buildMs: res ? res.timings.build : null,
      flattenMs: res ? res.timings.flatten : null,
      gzipBytes: null,
    };
    const c = this.compiled;
    if (c && c.ok) {
      Object.assign(base, {
        shapes: c.graph.stats.shapes,
        instances: c.scene.count,
        geometries: c.scene.geometries.length,
        materials: c.scene.materials.length,
        lights: c.scene.lights.length,
        cameras: c.scene.cameras.length,
        animated: c.scene.dynamic.length,
      });
    }
    this.stats.compare = null;
    this.stats.update(base);
    const token = (this.statsToken = (this.statsToken || 0) + 1);
    const g = await gzip(text);
    if (token === this.statsToken) this.stats.update({ gzipBytes: g.length });
  }

  // ---------------------------------------------------------------------------
  // editing

  applyEdit(edit) {
    if (!edit) return;
    this.editor.replaceRange(edit.start, edit.end, edit.text);
    this.compileNow(false);
  }

  reformat() {
    const res = this.current;
    if (!res || !res.doc || !res.doc.root) return this.toast('Fix the syntax errors before formatting.', 'error');
    const text = serialize(res.doc, { syntax: res.doc.syntax, pretty: true });
    this.editor.replaceRange(0, this.editor.value.length, text);
    this.compileNow(false);
  }

  convertSyntax() {
    const res = this.current;
    if (!res || !res.doc || !res.doc.root) return this.toast('Fix the syntax errors before converting.', 'error');
    const target = res.doc.syntax === 'compact' ? 'xml' : 'compact';
    const before = this.editor.value.length;
    const text = serialize(res.doc, { syntax: target, pretty: true });
    this.editor.replaceRange(0, before, text);
    this.editor.setSyntax(target);
    this.compileNow(false);
    this.toast(`Converted to ${target === 'compact' ? 'compact' : 'markup'} syntax: from ${formatBytes(before)} to ${formatBytes(text.length)}`);
  }

  runOptimize() {
    const res = this.current;
    if (!res || !res.ok) return this.toast('The document must be valid before it can be optimised.', 'error');
    let out;
    try {
      out = optimize(res.doc);
    } catch (e) {
      return this.toast(`Optimiser failed: ${e.message}`, 'error');
    }
    const before = this.editor.value.length;
    if (!out.report.length) return this.toast('The optimiser found nothing to improve.');
    this.editor.replaceRange(0, before, out.text);
    this.compileNow(false);
    const pct = ((1 - out.text.length / before) * 100).toFixed(1);
    this.toast(h('div', {}, h('strong', {}, `Optimised: from ${formatBytes(before)} to ${formatBytes(out.text.length)} (${pct}% smaller)`), h('ul', {}, ...out.report.map((r) => h('li', {}, r.detail)))), 'info', 9000);
  }

  // ---------------------------------------------------------------------------
  // selection

  pathOf(el) {
    const parts = [];
    for (let e = el; e && e.parent; e = e.parent) parts.unshift(e.parent.children.filter((c) => c.type === 'element').indexOf(e));
    return parts;
  }

  elementAtPath(path) {
    let el = this.current && this.current.doc && this.current.doc.root;
    for (const i of path || []) {
      if (!el) return null;
      el = el.children.filter((c) => c.type === 'element')[i];
    }
    return el || null;
  }

  restoreSelection() {
    if (!this.selectedPath) return;
    const el = this.elementAtPath(this.selectedPath);
    if (el && el.name === this.selectedName) this.select(el.uid, { keepEditor: true });
    else this.select(0);
  }

  selectAtOffset(off) {
    const doc = this.current && this.current.doc;
    if (!doc || !doc.root) return;
    let best = null;
    const visit = (el) => {
      if (off >= el.start && off <= el.end) {
        best = el;
        for (const c of el.children) if (c.type === 'element') visit(c);
      }
    };
    visit(doc.root);
    if (best && best.uid !== this.selectedUid) this.select(best.uid, { keepEditor: true });
  }

  /** uids of rendered instances that belong to an element. */
  selectionUids(el) {
    const set = new Set();
    const add = (e) => {
      set.add(e.uid);
      for (const c of e.children) if (c.type === 'element') add(c);
    };
    add(el);
    let inDefs = false;
    for (let p = el; p; p = p.parent) if (p.name === 'defs') inDefs = true;
    if (inDefs && this.current && this.current.doc) {
      const doc = this.current.doc;
      const anc = new Set();
      for (let p = el; p; p = p.parent) anc.add(p);
      for (const e of doc.byUid.values()) if (e.name === 'use' && e.target && anc.has(e.target)) set.add(e.uid);
    }
    return set;
  }

  select(uid, opts = {}) {
    this.selectedUid = uid;
    const doc = this.current && this.current.doc;
    const el = uid && doc ? doc.byUid.get(uid) : null;
    if (!el) {
      this.selectedPath = null;
      if (this.renderer) this.renderer.selection = new Set();
      this.tree.select(0);
      this.inspector.show(null, null);
      this.dirty = true;
      return;
    }
    this.selectedPath = this.pathOf(el);
    this.selectedName = el.name;
    const uids = this.selectionUids(el);
    if (this.renderer) this.renderer.selection = uids;
    this.tree.select(uid);
    const info = { diagnostics: this.allDiagnostics().filter((d) => d.offset >= el.start && d.offset <= el.end) };
    const c = this.compiled;
    if (c && c.scene && doc === c.doc) {
      let n = 0;
      for (let i = 0; i < c.scene.count; i++) if (uids.has(c.scene.uid[i])) n++;
      info.instances = n;
      const node = c.graph && this.findGeometry(el);
      if (node) info.geometry = node;
    }
    this.inspector.show(doc, el, info);
    if (opts.reveal && !opts.keepEditor) this.editor.reveal(el.start, Math.max(0, el.openEnd - el.start), false);
    this.dirty = true;
  }

  findGeometry(el) {
    const c = this.compiled;
    const entry = [...c.scene.geometries].find((g) => g.owner === el);
    if (!entry) return null;
    const mesh = this.cache.mesh(entry, 0);
    const gi = c.scene.geometries.indexOf(entry);
    let shared = 0;
    for (let i = 0; i < c.scene.count; i++) if (c.scene.geom[i] === gi) shared++;
    return { triangles: mesh.kind === 'triangles' ? mesh.primitiveCount : 0, lods: entry.lods, shared };
  }

  rayPick(x, y) {
    const c = this.compiled;
    if (!c || !this.canvas) return null;
    const ray = this.camera.ray(x, y, this.canvas.clientWidth, this.canvas.clientHeight, this.renderer.backend.zeroToOne);
    const lods = this.renderer.frames.lodStates(c.scene, this.camera.position, (p) => Math.hypot(p[0] - this.camera.position[0], p[1] - this.camera.position[1], p[2] - this.camera.position[2]));
    const visible = (i) => {
      const ln = c.scene.lodNode[i];
      return ln < 0 || (lods.visible[ln] && lods.active[ln] === c.scene.lodChild[i]);
    };
    return pick(c.scene, (e, lod) => this.cache.mesh(e, lod), ray.origin, ray.dir, visible);
  }

  pickAt(x, y) {
    const hit = this.rayPick(x, y);
    this.select(hit ? hit.uid : 0, { reveal: true });
  }

  // ---------------------------------------------------------------------------
  // camera

  populateCameras() {
    const sel = $('#camera-select');
    const prev = sel.value;
    clear(sel).append(h('option', { value: 'free' }, 'Free camera'), ...this.sceneCameras.map((c, i) => h('option', { value: String(i) }, c.name || `Camera ${i + 1}`)));
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  /** The document's <controls> limits for the free camera (never its mode: Studio always orbits). */
  configureControls() {
    if (!this.controls) return;
    const c = this.compiled;
    const limited = this.mode === 'code' && $('#tg-limits').checked;
    const spec = c && c.scene && limited ? c.scene.controls : null;
    const world = () => (this.compiled ? { scene: this.compiled.scene, meshOf: (e, lod) => this.cache.mesh(e, lod) } : null);
    this.controls.configure(spec, { world, ignoreMode: true });
  }

  /** Re-evaluate animations at the current time and scroll progress; scene cameras follow theirs. */
  updateAnimation() {
    const c = this.compiled;
    if (!c || !c.scene || !c.scene.dynamic.length) return;
    updateDynamic(c.scene, c.graph, this.time, this.progress);
    this.sceneCameras = c.scene.cameras.slice();
    const v = $('#camera-select').value;
    if (v !== 'free' && this.sceneCameras[Number(v)]) this.camera.fromSpec(this.sceneCameras[Number(v)]);
    this.dirty = true;
  }

  useCamera(v) {
    if (v === 'free' || !this.sceneCameras[Number(v)]) return;
    this.camera.fromSpec(this.sceneCameras[Number(v)]);
    $('#camera-select').value = v;
    this.dirty = true;
  }

  frameAll() {
    if (this.compiled && this.compiled.scene) {
      this.camera.type = 'perspective';
      this.camera.near = null;
      this.camera.far = null;
      this.camera.frame(this.compiled.scene.bounds);
    }
    $('#camera-select').value = 'free';
    this.dirty = true;
  }

  // ---------------------------------------------------------------------------
  // export

  baseName() {
    return this.fileName.replace(/\.[^.]+$/, '') || 'scene';
  }

  exportAs(kind) {
    const name = this.baseName();
    if (kind === 'copy') return this.copySource();
    if (kind === 'png') return this.screenshot(`${name}.png`);
    if (this.mode === 'build') this.modeller.warnUnused();
    if (kind === 'source') return download(`${name}.es3d`, this.sourceText(), MEDIA_TYPE);
    const { compiled, cache } = this.cleanScene();
    if (!compiled?.ok) return this.toast('Fix the errors in the document before exporting.', 'error');
    try {
      const files = exportFiles(kind, { text: this.sourceText(), compiled, name, meshOf: (e, lod) => cache.mesh(e, lod), note: (message) => this.toast(message) });
      for (const file of files) download(...file);
    } catch (e) {
      this.toast(e.message, 'error');
    }
    return undefined;
  }

  async copySource() {
    try {
      await navigator.clipboard.writeText(this.sourceText());
      this.toast('The ES3D source is on the clipboard.');
    } catch {
      this.toast('The browser did not allow copying. Select the source and copy it yourself.', 'error');
    }
  }

  screenshot(name) {
    if (!this.renderer) return;
    // the document alone, without the marks Build draws on it
    if (this.mode === 'build') this.view.show(this.sourceText());
    // the picture has full detail, even while the view is still refining
    const budget = this.renderer.options.tessellationBudget;
    this.renderer.options.tessellationBudget = Infinity;
    this.renderNow();
    this.renderer.options.tessellationBudget = budget;
    const finish = () => this.canvas.toBlob((b) => b && download(name, b, 'image/png'), 'image/png');
    if (this.renderer.kind === 'webgpu') this.renderer.finish().then(finish);
    else finish();
    if (this.mode === 'build') this.modeller.updatePreview();
  }

  async compareFormats() {
    const c = this.compiled;
    if (!c || !c.ok) return;
    const btn = $('#btn-compare');
    btn.disabled = true;
    btn.textContent = 'Measuring…';
    await new Promise((r) => setTimeout(r, 20));
    try {
      const items = comparableFiles({ text: this.editor.value, compiled: c, meshOf: (e, lod) => this.cache.mesh(e, lod) });
      const out = [];
      for (const [label, data, size] of items) {
        if (data === null) {
          out.push({ label, raw: size, gzip: null });
          continue;
        }
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
        out.push({ label, raw: bytes.length, gzip: (await gzip(bytes)).length });
      }
      this.stats.compare = out;
      this.stats.render();
    } catch (e) {
      this.toast(`Comparison failed: ${e.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Compare formats';
    }
  }

  // ---------------------------------------------------------------------------
  // frame loop

  renderNow() {
    if (!this.renderer || !this.canvas) return;
    const parent = this.canvas.parentElement;
    const w = parent.clientWidth, hgt = parent.clientHeight;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${hgt}px`;
    this.renderer.render(this.camera, { width: w, height: hgt, dpr: Math.min(window.devicePixelRatio || 1, 2), time: this.time });
  }

  frame(t) {
    requestAnimationFrame((tt) => this.frame(tt));
    const dt = Math.min(0.1, (t - this.lastFrame) / 1000);
    this.lastFrame = t;
    const c = this.compiled;
    if (c && c.scene && c.scene.animation.time && this.playing) {
      this.time += dt;
      this.updateAnimation();
    }
    if (this.renderer) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (this.seenDpr !== dpr) {
        this.seenDpr = dpr;
        this.dirty = true;
      }
      const epoch = this.renderer.backend.resourceEpoch || 0;
      if (this.gpuEpoch !== epoch) {
        this.gpuEpoch = epoch;
        this.dirty = true;
      }
    }
    if (this.renderer && (this.dirty || this.params.has('continuous')) && !(this.holdUntil && t < this.holdUntil)) {
      this.dirty = false;
      const before = this.cache.stats.generateMs;
      this.renderNow();
      this.tessMs += this.cache.stats.generateMs - before;
      this.frames++;
      // Build's helper lines change with every edit and are not worth keeping
      if (this.mode === 'code') this.persist.changed(this.cache);
      // levels drawn coarser than wanted: refine them on the next frame
      if (this.renderer.stats.refining) this.dirty = true;
    }
    if (this.mode === 'build' && this.renderer) this.modeller.placeHandles();
    if (t - this.fpsTime >= 1000) {
      this.fps = (this.frames * 1000) / (t - this.fpsTime);
      this.frames = 0;
      this.fpsTime = t;
    }
    if (t - this.statsTime > 300 && this.renderer && this.mode === 'code') {
      this.statsTime = t;
      this.updateRenderStats();
    }
  }

  updateRenderStats() {
    const s = this.renderer.stats;
    const c = this.compiled;
    let genV = 0, genT = 0, equivalentTriangles = 0, equivalentBytes = 0;
    if (c && c.scene) {
      const tri = new Map();
      for (const e of c.scene.geometries) {
        for (const m of e.meshes || []) {
          if (!m) continue;
          genV += m.vertexCount;
          if (m.kind === 'triangles') genT += m.primitiveCount;
        }
      }
      for (let i = 0; i < c.scene.count; i++) {
        const e = c.scene.geometries[c.scene.geom[i]];
        let r = tri.get(e);
        if (r === undefined) {
          const m = e.meshes && e.meshes[0];
          r = m ? [m.kind === 'triangles' ? m.primitiveCount : 0, m.vertexCount, m.indices.length] : [0, 0, 0];
          tri.set(e, r);
        }
        equivalentTriangles += r[0];
        equivalentBytes += r[1] * 32 + r[2] * 4;
      }
    }
    const srcBytes = this.stats.data.sourceBytes || 1;
    // frames are drawn only on change, so a still scene has no frame rate to show
    const rate = this.fps >= 1 ? `${this.fps.toFixed(0)} fps` : 'idle';
    $('#hud').textContent = `${rate} · ${s.cpuMs.toFixed(2)} ms · ${s.drawCalls || 0} draws · ${(s.triangles || 0).toLocaleString('en-US')} tris`;
    this.stats.update({
      backend: `${this.renderer.kind === 'webgpu' ? 'WebGPU' : 'WebGL2'}`,
      fps: this.fps,
      frameMs: s.cpuMs,
      drawCalls: s.drawCalls,
      triangles: s.triangles,
      visible: s.visible,
      culled: s.culled,
      lodHistogram: s.lodHistogram,
      finer: s.finer,
      geometryBytes: s.geometryBytes,
      instanceBytes: s.instanceBytes,
      genVertices: genV,
      genTriangles: genT,
      equivalentTriangles,
      expansion: equivalentBytes / srcBytes,
      tessMs: this.tessMs,
    });
  }

  // ---------------------------------------------------------------------------

  toast(message, kind = 'info', ms = 4500) {
    const el = h('div', { class: `toast toast-${kind}` }, message);
    el.addEventListener('click', () => el.remove());
    const stack = $('#toasts');
    stack.append(el);
    // a tall stack would cover the controls
    while (stack.children.length > 4) stack.firstChild.remove();
    if (ms) setTimeout(() => el.remove(), ms);
  }
}
