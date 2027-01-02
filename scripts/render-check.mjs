#!/usr/bin/env node
// Reference-image test: do renders look the same everywhere? Draws a set of examples in
// headless Chromium with WebGL2 and WebGPU, and compares each picture with
// test/render/reference/<scene>.png and the two backends with each other. Differences
// go to test/render/out/. Fragments prepared in a worker must match one merged document
// pixel for pixel (test/render/fragments.html). The canvas keeps the background's
// alpha (test/render/background.html).
//
//   npm run test:render                    compare (exit code 1 on a mismatch)
//   npm run test:render -- --update        write new references (from WebGL2)
//   npm run test:render -- --only gearbox  some scenes only
//   npm run test:render -- --url http://127.0.0.1:5173/   use a running dev server
//   npm run test:render -- --gpu           use this machine's GPU
//
// References are drawn by SwiftShader, Chromium's software GPU, so they are the same on
// every machine. Needs Playwright (npm i -D playwright && npx playwright install
// chromium).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REF = path.join(ROOT, 'test/render/reference');
const OUT = path.join(ROOT, 'test/render/out');
const WIDTH = 480;
const HEIGHT = 300;
// pictures: the example they show, the animation time, and whether the key light casts shadows
const SCENES = {
  primitives: { time: 0 },
  materials: { time: 0 },
  gearbox: { time: 2 },
  staircases: { time: 0 },
  logo: { time: 0 },
  compact: { time: 0 },
  'primitives-shadows': { example: 'primitives', time: 0, shadows: true },
  'staircases-shadows': { example: 'staircases', time: 0, shadows: true },
  'forest-shadows': { example: 'forest', time: 0, shadows: true },
};
// this scene is also drawn again after its GPU was lost and given back
const RECOVERY_SCENE = 'primitives-shadows';
// A pixel "differs" when a channel is off by more than PIXEL_TOLERANCE; a
// picture matches while few pixels differ (antialiased edges and sub-pixel
// rasterisation legitimately vary between GPUs) and the mean error is small.
const PIXEL_TOLERANCE = 24;
const MAX_DIFFERING = 0.006; // fraction of pixels
const MAX_MEAN = 1.2; // mean absolute channel error, 0..255
// The materials scene has a fine checkerboard seen at grazing angles, where
// anisotropic filtering decides the colour. GPUs implement it differently (the
// standards only bound it), so that scene gets more room. So does the forest: the
// edges of 2,400 trees are most of the picture, with or without shadows. Losing
// its shadows changes 6.7% of the pixels.
const LIMITS_FOR = {
  materials: { differing: 0.016 },
  'forest-shadows': { differing: 0.035, mean: 1.6 },
};

function args() {
  const a = process.argv.slice(2);
  const o = { update: false, only: null, url: null, gpu: false };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--update') o.update = true;
    else if (a[i] === '--gpu') o.gpu = true;
    else if (a[i] === '--only') o.only = a[++i].split(',');
    else if (a[i] === '--url') o.url = a[++i];
  }
  return o;
}

/** In the page: resolves when Studio has had nothing left to draw for a while. */
function settled() {
  const app = window.es3d;
  let quiet = 0;
  return new Promise((resolve) => {
    const check = () => {
      const { stats, textures } = app.renderer || {};
      const loading = textures && [...textures.entries.values()].some((e) => e.status === 'pending');
      quiet = !app.renderer || (!app.dirty && !app.holdUntil && !loading && !stats.refining) ? quiet + 1 : 0;
      if (quiet > 15) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
}

/**
 * The page has drawn everything, and its picture has arrived. A WebGPU frame reaches the page through
 * a copy that finishes later; without waiting for it a slow machine photographs an empty canvas.
 */
async function drawnCompletely(page) {
  await page.evaluate(settled);
  await page.evaluate(() => window.es3d.renderer.finish());
}

/**
 * Draw test/render/fragments.html in both modes with every backend and
 * require identical pictures. Returns the number of failures.
 */
async function checkFragments(launchFor, backends, compare) {
  const { execFileSync } = await import('node:child_process');
  const stageDir = path.join(OUT, 'stage');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-stage.mjs')], { env: { ...process.env, ES3D_STAGE_OUT: stageDir }, stdio: 'ignore' });
  const vite = await import('vite');
  const server = await vite.createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { port: 5196, strictPort: false, hmr: false, watch: null } });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  let failed = 0;
  try {
    for (const b of backends) {
      const browser = await launchFor(b);
      if (!browser) {
        console.log(`fragments ${b.id}: not available, skipped`);
        continue;
      }
      const shots = {};
      const results = {};
      try {
        // 'grow' is the set again, after the geometry pool has grown several times
        for (const mode of ['set', 'merged', 'grow']) {
          const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
          const q = new URLSearchParams({ mode: mode === 'grow' ? 'set' : mode, renderer: b.id, stage: '/test/render/out/stage/es3d-stage.min.js' });
          if (mode === 'grow') q.set('grow', '1');
          await page.goto(`${base}test/render/fragments.html?${q}`);
          await page.waitForFunction(() => window.__result, null, { timeout: 120000 });
          results[mode] = await page.evaluate(() => window.__result);
          shots[mode] = await page.locator('#viewport').screenshot({ type: 'png' });
          fs.writeFileSync(path.join(OUT, `fragments-${mode}-${b.id}.png`), shots[mode]);
          await page.close();
        }
      } finally {
        await browser.close();
      }
      const errors = [...results.set.errors, ...results.merged.errors, ...results.grow.errors];
      if (errors.length || results.set.kind !== b.id) {
        console.log(`fragments ${b.id.padEnd(7)}        skipped: ${errors[0] || results.set.kind}`);
        if (results.set.kind === b.id) failed++;
        continue;
      }
      /** Compare one run with the merged picture; `problems` are extra failed conditions. */
      const against = async (mode, label, problems, notes) => {
        const r = await compare(shots[mode], shots.merged);
        const exact = !r.sizeMismatch && r.differing === 0 && r.mean === 0;
        const ok = exact && problems.length === 0;
        if (!ok) failed++;
        if (!exact && r.diff) fs.writeFileSync(path.join(OUT, `fragments-${mode === 'set' ? '' : `${mode}-`}${b.id}-diff.png`), Buffer.from(r.diff, 'base64'));
        const verdict = [exact ? 'identical' : `${(r.differing * 100).toFixed(3)}% pixels differ`, ...(problems.length ? problems : notes)].join(', ');
        console.log(`${`fragments ${b.id} ${label}`.padEnd(34)} ${ok ? 'ok  ' : 'FAIL'} ${verdict}`);
      };
      const workers = results.set.workers;
      await against('set', 'vs merged', workers === 3 ? [] : [`only ${workers} of 3 tiles compiled in the worker`], ['tiles compiled in the worker']);
      // the same set after the pool grew several times (buffers grown by a GPU-side copy)
      const g = results.grow.grow || { growths: 0, poolBytes: 0, reuploadedBytes: NaN };
      const growProblems = [];
      if (g.growths < 3) growProblems.push(`the pool grew only ${g.growths} times`);
      if (g.reuploadedBytes !== 0) growProblems.push(`${(g.reuploadedBytes / 2 ** 20).toFixed(1)} MB uploaded twice`);
      await against('grow', 'grown vs merged', growProblems, [`pool grew ${g.growths} times to ${(g.poolBytes / 2 ** 20).toFixed(1)} MB, no byte uploaded twice`]);
    }
  } finally {
    await server.close();
  }
  return failed;
}

/**
 * Draw test/render/background.html with every backend and require the canvas to keep
 * the background's alpha. WebGL2 is drawn straight into the canvas and again through
 * the backend's own framebuffer; WebGPU through the readback canvas, which headless
 * browsers can show. Returns the number of failures.
 */
async function checkBackground(launchFor, backends) {
  const vite = await import('vite');
  const server = await vite.createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { port: 5198, strictPort: false, hmr: false, watch: null } });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  let failed = 0;
  try {
    for (const b of backends) {
      const browser = await launchFor(b);
      if (!browser) {
        console.log(`background ${b.id}: not available, skipped`);
        continue;
      }
      try {
        const runs = b.id === 'webgl2' ? [['canvas', ''], ['framebuffer', '&fbo=1']] : [['readback', '&present=readback']];
        for (const [label, query] of runs) {
          const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
          await page.goto(`${base}test/render/background.html?renderer=${b.id}${query}`);
          await page.waitForFunction(() => window.__result, null, { timeout: 120000 });
          const r = await page.evaluate(() => window.__result);
          await page.close();
          const ok = r.kind === b.id && r.failures.length === 0;
          if (!ok) failed++;
          console.log(`${`background ${b.id} ${label}`.padEnd(34)} ${ok ? 'ok  ' : 'FAIL'} ${ok ? `${Object.keys(r.cases).length} cases` : r.failures.slice(0, 5).join('; ')}`);
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
  return failed;
}

/** In a page, which decodes PNGs: how many pixels of two pictures differ, and where. */
async function pictureDifference([a, b, tol]) {
  const load = (src) => new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMismatch: true };
  const w = ia.width, h = ia.height;
  const px = (im) => {
    const c = new OffscreenCanvas(w, h).getContext('2d');
    c.drawImage(im, 0, 0);
    return c.getImageData(0, 0, w, h).data;
  };
  const da = px(ia), db = px(ib);
  const diff = new OffscreenCanvas(w, h);
  const dc = diff.getContext('2d');
  const out = dc.createImageData(w, h);
  let sum = 0, differing = 0;
  for (let i = 0; i < da.length; i += 4) {
    let m = 0;
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(da[i + k] - db[i + k]);
      sum += d;
      if (d > m) m = d;
    }
    if (m > tol) differing++;
    // grey copy of the picture, differing pixels in red
    const g = (da[i] + da[i + 1] + da[i + 2]) / 9;
    out.data[i] = m > tol ? 255 : g;
    out.data[i + 1] = m > tol ? 40 : g;
    out.data[i + 2] = m > tol ? 40 : g;
    out.data[i + 3] = 255;
  }
  dc.putImageData(out, 0, 0);
  const blob = await diff.convertToBlob({ type: 'image/png' });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { mean: sum / ((da.length / 4) * 3), differing: differing / (da.length / 4), diff: btoa(bin) };
}

/** Compare two PNGs in `page`. */
async function compareIn(page, a, b) {
  const url = (png) => `data:image/png;base64,${png.toString('base64')}`;
  return page.evaluate(pictureDifference, [url(a), url(b), PIXEL_TOLERANCE]);
}

/** Playwright, or an explanation of how to get it. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    console.error('Playwright is not installed. Run:\n  npm i -D playwright && npx playwright install chromium');
    return process.exit(1);
  }
}

/** The site at `url`, or built and served from a temporary folder. */
async function openSite(url) {
  if (url) return { base: url.endsWith('/') ? url : `${url}/`, close: async () => {} };
  const vite = await import('vite');
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-render-'));
  console.log('building the pages…');
  await vite.build({ logLevel: 'warn', build: { outDir, emptyOutDir: true, sourcemap: false } });
  const server = await vite.preview({ logLevel: 'error', build: { outDir }, preview: { port: 4192, strictPort: false } });
  return {
    base: server.resolvedUrls.local[0],
    async close() {
      await new Promise((r) => server.httpServer.close(r));
      fs.rmSync(outDir, { recursive: true, force: true });
    },
  };
}

/** The backends, each with the browsers that may draw with it. */
function backendChoices(gpu) {
  const HARDWARE = ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist'];
  const SWIFTSHADER_WEBGPU = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'];
  // Playwright's own Chromium has no D3D12 shader compiler on Windows, so it
  // finds a WebGPU adapter there but cannot create a device; an installed
  // Chrome or Edge can.
  const hardware = [{ args: HARDWARE }, { args: HARDWARE, channel: 'chrome' }, { args: HARDWARE, channel: 'msedge' }];
  return [
    { id: 'webgl2', choices: gpu ? hardware : [{ args: [] }] },
    { id: 'webgpu', choices: gpu ? hardware : [{ args: SWIFTSHADER_WEBGPU }, ...hardware] },
  ];
}

/** In the page: whether WebGPU gives a device here. */
async function hasWebGPU() {
  try {
    const adapter = navigator.gpu && (await navigator.gpu.requestAdapter());
    const device = adapter && (await adapter.requestDevice());
    if (device) device.destroy();
    return Boolean(device);
  } catch {
    return false;
  }
}

/** The first browser that can draw with a backend, or null. */
async function launchFor(pw, base, { id, choices }) {
  for (const choice of choices) {
    let browser;
    try {
      browser = await pw.chromium.launch(choice);
    } catch {
      continue; // that browser is not installed
    }
    if (id !== 'webgpu') return browser;
    const page = await browser.newPage();
    await page.goto(base); // navigator.gpu needs a secure context such as localhost, not about:blank
    const ok = await page.evaluate(hasWebGPU);
    await page.close();
    if (ok) {
      if (choice.channel) console.log(`${id}: drawing with the installed ${choice.channel}`);
      return browser;
    }
    await browser.close();
  }
  return null;
}

/** In the page: take the GPU away from the renderer, and give it back. */
async function loseGpu() {
  const { backend } = window.es3d.renderer;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  if (backend.gl) {
    const lose = backend.gl.getExtension('WEBGL_lose_context');
    lose.loseContext();
    await pause(100);
    lose.restoreContext();
  } else {
    backend.device.destroy();
  }
  await pause(500);
}

/** Pictures of one scene: {picture, recovered?}, or null when the backend did not start. */
async function drawScene(browser, base, id, scene) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  try {
    const { example = scene, time, shadows } = SCENES[scene];
    const q = new URLSearchParams({ example, renderer: id, ui: 'minimal', t: String(time), shadows: shadows ? 'on' : 'off', paused: '' });
    if (id === 'webgpu') q.set('present', 'readback'); // headless WebGPU canvases are not composited
    await page.goto(`${base}studio/?${q}`);
    // drawn, with every level of detail and texture in place
    await page.waitForFunction(() => window.__es3dReady || window.__es3dError, null, { timeout: 60000 });
    await drawnCompletely(page);
    const label = await page.$eval('#backend-label', (el) => el.textContent);
    if (!/WebGL2|WebGPU/.test(label)) {
      console.log(`${scene.padEnd(12)} ${id.padEnd(7)} skipped: ${label}`);
      return null;
    }
    const capture = () => page.locator('#viewport').screenshot({ type: 'png' });
    const picture = await capture();
    if (scene !== RECOVERY_SCENE) return { picture };
    await page.evaluate(loseGpu);
    await drawnCompletely(page);
    return { picture, recovered: await capture() };
  } finally {
    await page.close();
  }
}

/** Every scene with one backend: scene to pictures. */
async function drawScenes(pw, base, backend, scenes) {
  const browser = await launchFor(pw, base, backend);
  const drawn = {};
  if (!browser) {
    console.log(`${backend.id}: not available in this Chromium, skipped`);
    return drawn;
  }
  try {
    for (const scene of scenes) {
      const pictures = await drawScene(browser, base, backend.id, scene);
      if (pictures) drawn[scene] = pictures;
    }
  } finally {
    await browser.close();
  }
  return drawn;
}

/** Compare two pictures of a scene and report it; whether they match. */
async function check(compare, scene, what, a, b) {
  const r = await compare(a, b);
  const { differing = MAX_DIFFERING, mean = MAX_MEAN } = LIMITS_FOR[scene] || {};
  const ok = !r.sizeMismatch && r.differing <= differing && r.mean <= mean;
  if (!ok && r.diff) fs.writeFileSync(path.join(OUT, `${scene}-${what.replaceAll(' ', '-')}-diff.png`), Buffer.from(r.diff, 'base64'));
  const found = r.sizeMismatch ? 'size differs' : `${(r.differing * 100).toFixed(2)}% pixels differ, mean error ${r.mean.toFixed(2)}`;
  console.log(`${`${scene} ${what}`.padEnd(42)} ${ok ? 'ok  ' : 'FAIL'} ${found}`);
  return ok;
}

/** Hold a scene's pictures against the reference and each other. Returns the number of failures. */
async function checkScene(compare, scene, shots) {
  const refFile = path.join(REF, `${scene}.png`);
  if (!fs.existsSync(refFile)) {
    console.log(`${scene.padEnd(12)} no reference (run with --update)`);
    return 1;
  }
  const ref = fs.readFileSync(refFile);
  const results = [];
  for (const [id, { picture, recovered }] of Object.entries(shots)) {
    results.push(await check(compare, scene, `${id} vs reference`, ref, picture));
    if (recovered) results.push(await check(compare, scene, `${id} after a lost GPU`, picture, recovered));
  }
  if (shots.webgl2 && shots.webgpu) results.push(await check(compare, scene, 'webgpu vs webgl2', shots.webgl2.picture, shots.webgpu.picture));
  return results.filter((ok) => !ok).length;
}

async function main() {
  const opts = args();
  if (opts.gpu && opts.update) {
    console.error('References are drawn on SwiftShader; --update ignores --gpu.');
    opts.gpu = false;
  }
  const pw = await loadPlaywright();
  const site = await openSite(opts.url);
  fs.mkdirSync(REF, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  const scenes = Object.keys(SCENES).filter((s) => !opts.only || opts.only.includes(s));
  const backends = backendChoices(opts.gpu);
  let failed = 0;
  try {
    const drawn = await Promise.all(backends.map((b) => drawScenes(pw, site.base, b, scenes)));
    const browser = await pw.chromium.launch();
    const page = await browser.newPage();
    const compare = (a, b) => compareIn(page, a, b);

    // fragments: host + prepared tiles against the merged document, exactly
    if (!opts.only || opts.only.includes('fragments')) failed += await checkFragments((b) => launchFor(pw, site.base, b), backends, compare);
    if (!opts.only || opts.only.includes('background')) failed += await checkBackground((b) => launchFor(pw, site.base, b), backends);

    for (const scene of scenes) {
      const shots = Object.fromEntries(backends.map((b, i) => [b.id, drawn[i][scene]]).filter(([, shot]) => shot));
      for (const [id, { picture }] of Object.entries(shots)) fs.writeFileSync(path.join(OUT, `${scene}-${id}.png`), picture);
      if (!opts.update) failed += await checkScene(compare, scene, shots);
      else if (shots.webgl2) {
        fs.writeFileSync(path.join(REF, `${scene}.png`), shots.webgl2.picture);
        console.log(`${scene.padEnd(12)} reference written`);
      }
    }
    await browser.close();
  } finally {
    await site.close();
  }
  if (failed) console.log(`\n${failed} comparison(s) failed; pictures and diffs are in ${path.relative(ROOT, OUT)}/`);
  process.exit(failed ? 1 : 0);
}

main();
