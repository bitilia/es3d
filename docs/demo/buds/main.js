import { createStage } from '../stage.js';
import { earbudScene, insideScene, layerAt, layers, palette, parts, firstBuild, LID_DUR, OUT_DUR, STEPS } from './scene.js';

const $ = (sel) => document.querySelector(sel);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// ---- what the visitor has chosen

const build = { ...firstBuild };
let source = '';

// Each state is a moment on the document's clock, and how the camera frames it:
// the height it looks at and its distance.
const states = [
  { id: 'closed', name: 'Closed', time: 0, look: 2.1, dist: 15 },
  { id: 'open', name: 'Open', time: LID_DUR, look: 2.65, dist: 18 },
  { id: 'out', name: 'Earbuds out', time: OUT_DUR, look: 2.75, dist: 19 },
];
let state = states[0];

// Azimuth and elevation in degrees.
const angles = [
  { name: 'Front', at: [22, 15] },
  { name: 'Above', at: [14, 48] },
  { name: 'Side', at: [74, 10] },
  { name: 'Back', at: [204, 14] },
];

// ---- the stage

const canvas = $('#view');
let inside = null; // the second stage, once it has started
let turn = null; // a move to one of the angles, while it runs

const stage = await createStage(canvas, {
  playing: false,
  autoOrbit: false,
  onInteract() {
    turn = null;
  },
  onPick(hit) {
    if (hit) setState(states[(states.indexOf(state) + 1) % states.length]);
  },
  onFrame(dt) {
    if (stage.time !== state.time) {
      const step = Math.min(dt, 0.05);
      stage.time = stage.time < state.time ? Math.min(state.time, stage.time + step) : Math.max(state.time, stage.time - step * 1.3);
      frame();
    }
    if (turn) {
      turn.t = Math.min(1, turn.t + dt / 0.6);
      const k = ease(turn.t);
      frame([mix(turn.from[0], turn.to[0], k), mix(turn.from[1], turn.to[1], k)]);
      if (turn.t === 1) turn = null;
    }
  },
});

const mix = (a, b, k) => a + (b - a) * k;
const ease = (t) => t * t * (3 - 2 * t);
const RAD = Math.PI / 180;

/** Where the camera is around the product: azimuth and elevation in degrees. */
function heading() {
  const { position: p, target: t } = stage.camera;
  const [x, y, z] = [p[0] - t[0], p[1] - t[1], p[2] - t[2]];
  return [Math.atan2(x, z) / RAD, Math.asin(y / Math.hypot(x, y, z)) / RAD];
}

/** Frame the product for this moment of the clock, keeping the visitor's angle unless given one. */
function frame([azimuth, elevation] = heading()) {
  const t = stage.time;
  const [a, b, k] = t <= LID_DUR
    ? [states[0], states[1], t / LID_DUR]
    : [states[1], states[2], (t - LID_DUR) / (OUT_DUR - LID_DUR)];
  const look = mix(a.look, b.look, ease(k));
  const dist = mix(a.dist, b.dist, ease(k));
  const flat = dist * Math.cos(elevation * RAD);
  stage.camera.target = [0, look, 0];
  stage.camera.position = [flat * Math.sin(azimuth * RAD), look + dist * Math.sin(elevation * RAD), flat * Math.cos(azimuth * RAD)];
  stage.invalidate();
}

function show(keepCamera = true) {
  const background = hex(getComputedStyle($('.view')).backgroundColor);
  source = earbudScene(build, { background });
  stage.show(source, { keepCamera, time: stage.time });
  // dragging sideways turns the product; a vertical swipe still scrolls the page
  stage.controls.el.style.touchAction = 'pan-y';
  showInside(true);
}

// ---- the earbud taken apart, further down the page

const bench = $('.bench');
const portrait = () => bench.clientWidth < bench.clientHeight * 0.95;
let tall = portrait();

const tags = layers.map((layer) => {
  const el = document.createElement('span');
  el.textContent = layer.name;
  $('#labels').append(el);
  return { layer, el };
});

function showInside(keepCamera = false) {
  if (inside) inside.show(insideScene(build, { tall }), { keepCamera });
}

let labelled = '';
/** Keep each name beside its layer. */
function label() {
  const w = bench.clientWidth, h = bench.clientHeight;
  const m = inside.camera.viewProj; // of the last frame drawn, so a view that jumps is caught one frame later
  const now = `${inside.progress} ${w} ${h} ${m[0]} ${m[12]} ${m[13]}`;
  if (now === labelled || !w) return;
  labelled = now;
  for (const { layer, el } of tags) {
    const [x, y, z] = layerAt(layer, inside.progress);
    const q = m[3] * x + m[7] * y + m[11] * z + m[15];
    const px = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / q * 0.5 + 0.5) * w;
    const py = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / q * 0.5) * h;
    // pixels per centimetre here, to clear the layer whatever the zoom
    const cm = (h / 2) * Math.hypot(m[1], m[5], m[9]) / q;
    const lead = tall ? 22 : 34;
    // the circuit from the stem hangs on the other side of the row from the rest
    const other = layer.id === 'flex';
    const gap = cm * (other ? 0.3 : layer.reach) + lead;
    el.className = other ? 'left' : tall ? 'side' : 'up';
    el.style.setProperty('--lead', `${lead}px`);
    el.style.transform = other
      ? `translate(${px - gap}px, ${py - 8}px) translateX(-100%)`
      : tall
        ? `translate(${px + gap}px, ${py - 8}px)`
        : `translate(${px}px, ${py - gap}px)`;
    el.style.opacity = inside.progress > STEPS[layer.from] - 0.07 ? 1 : 0;
  }
}

const hex = (rgb) => '#' + rgb.match(/\d+/g).slice(0, 3).map((n) => (+n).toString(16).padStart(2, '0')).join('');

function setState(next) {
  state = next;
  if (reduced.matches) {
    stage.time = state.time;
    frame();
  }
  for (const b of $('#states').children) b.setAttribute('aria-pressed', String(b.dataset.id === state.id));
}

function lookFrom([azimuth, elevation]) {
  if (reduced.matches) return frame([azimuth, elevation]);
  const from = heading();
  // the short way round
  const to = from[0] + ((((azimuth - from[0]) % 360) + 540) % 360) - 180;
  turn = { t: 0, from, to: [to, elevation] };
}

// ---- controls

const button = (label, onClick, attrs = {}) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
  b.addEventListener('click', onClick);
  return b;
};

for (const s of states) $('#states').append(button(s.name, () => setState(s), { 'data-id': s.id }));
for (const a of angles) $('#angles').append(button(a.name, () => lookFrom(a.at)));

for (const part of parts) {
  const row = document.createElement('fieldset');
  row.id = `part-${part.id}`;
  row.innerHTML = `<legend>${part.name}</legend><output></output><div class="swatches"></div>`;
  for (const p of palette) {
    const b = button('', () => choose({ [part.id]: p.id }), { 'aria-label': p.name, title: p.name, 'data-id': p.id });
    b.style.setProperty('--c', p.color);
    b.append(document.createElement('i'));
    row.lastChild.append(b);
  }
  $('#options').append(row);
}

function choose(change) {
  Object.assign(build, change);
  // earbuds inside a closed case would change unseen
  if (state.id === 'closed' && Object.keys(change).some((id) => id !== 'shell')) setState(states[1]);
  paint();
  show();
  measure();
}

/** Bring the page in line with the build. */
function paint() {
  for (const part of parts) {
    const row = $(`#part-${part.id}`);
    row.querySelector('output').textContent = palette.find((p) => p.id === build[part.id]).name;
    for (const b of row.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.id === build[part.id]));
  }
  const shell = palette.find((p) => p.id === build.shell).color;
  const [r, g, b] = [1, 3, 5].map((i) => (parseInt(shell.slice(i, i + 2), 16) / 255) ** 2.2);
  const root = document.documentElement.style;
  root.setProperty('--shell', shell);
  root.setProperty('--on-shell', 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#191817' : '#ffffff');
}

/** The size of the document on screen, plain and gzipped. */
async function measure() {
  const text = source;
  const kB = (n) => `${(n / 1000).toFixed(1)} kB`;
  $('#bytes').textContent = `${kB(new Blob([text]).size)} ES3D file`;
  if (typeof CompressionStream === 'undefined') return;
  const zipped = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  if (text === source) $('#gzip').textContent = `· ${kB(zipped.byteLength)} gzipped`;
}

const pick = (list) => list[Math.floor(Math.random() * list.length)].id;
$('#shuffle').addEventListener('click', () => {
  const next = {};
  for (const part of parts) next[part.id] = pick(palette.filter((p) => p.id !== build[part.id]));
  choose(next);
});
$('#reset').addEventListener('click', () => {
  setState(states[0]);
  Object.assign(build, firstBuild);
  paint();
  show();
  measure();
  lookFrom(angles[0].at);
});
$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(source);
    $('#note').textContent = 'Copied. Paste it into ES3D Studio to open it.';
  } catch {
    $('#note').textContent = 'The browser did not allow copying. Click the button again to retry.';
  }
});

// the studio colour follows the page's theme
const retheme = () => show();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

paint();
setState(state);
show(false); // the first time, the document's own camera and lens
frame(angles[0].at);
measure();

// the product is on screen; now the bench below it
inside = await createStage($('#exploded'), {
  playing: false,
  autoOrbit: false,
  scroll: $('#inside'),
  onFrame: () => label(),
});
showInside();
new ResizeObserver(() => {
  if (portrait() === tall) return;
  tall = !tall;
  showInside();
}).observe(bench);
window.buds = { stage, inside, build, setState, states }; // for tests and the console
