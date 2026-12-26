// The share page. What is in the text field is the post, and also the file that is drawn beside it.

import { createStage } from '../../src/render/stage.js';
import { compile } from '../../src/pipeline.js';
import { writeHandoff } from '../site/handoff.js';
import { FIRST_LINE, SCENES, X_LIMIT, weight } from './scenes.js';
import forestThumb from './thumbs/forest.jpg';
import planetThumb from './thumbs/planet.jpg';
import sunflowerThumb from './thumbs/sunflower.jpg';
import stairsThumb from './thumbs/stairs.jpg';
import dnaThumb from './thumbs/dna.jpg';

const THUMBS = {
  forest: forestThumb,
  planet: planetThumb,
  sunflower: sunflowerThumb,
  stairs: stairsThumb,
  dna: dnaThumb,
};

const $ = (id) => document.getElementById(id);
const post = $('post');
const SITE = 'https://es3d.org/';
const TITLE = 'This post is a 3D scene';
const PALETTE = ['#ff3131', '#00bf63', '#004aad', '#ff751f', '#0b6e75', '#f9a825', '#7b3fe4', '#e84393', '#2e7d32'];

let scene = SCENES[0];
let stage = null;

const query = (base, params) => `${base}?${Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;

/** Where each button goes. Reddit shows indented lines as code, so nothing in the scene is taken for formatting. */
const NETS = {
  reddit: (t) => query('https://www.reddit.com/submit', { type: 'TEXT', title: TITLE, text: `${t.replace(/^/gm, '    ')}\n\nPaste it into [ES3D Studio](${SITE}studio/) to see it.` }),
  x: (t) => query('https://x.com/intent/tweet', { text: t }),
  bluesky: (t) => query('https://bsky.app/intent/compose', { text: t }),
  mastodon: (t) => `https://share.joinmastodon.org/#text=${encodeURIComponent(t)}`,
  whatsapp: (t) => query('https://wa.me/', { text: t }),
  email: (t) => query('mailto:', { subject: TITLE, body: t }),
  hackernews: () => query('https://news.ycombinator.com/submitlink', { u: SITE, t: 'ES3D: 3D scenes you can write by hand' }),
  linkedin: () => query('https://www.linkedin.com/sharing/share-offsite/', { url: SITE }),
};

/** After every change: the links, the count, and the picture if the text is a scene. */
function update({ keepCamera = true } = {}) {
  const text = post.value;
  for (const a of document.querySelectorAll('a.net')) a.href = NETS[a.dataset.net](text);

  const n = weight(text);
  $('count').textContent = n > X_LIMIT ? `${n - X_LIMIT} too long for X` : `${n} of ${X_LIMIT}`;
  $('count').classList.toggle('over', n > X_LIMIT);

  const { ok, diagnostics } = compile(text);
  const first = diagnostics.find((d) => d.severity === 'error');
  $('problem').textContent = ok ? '' : `${first?.line ? `Line ${first.line}: ` : ''}${first?.message ?? 'This is not a scene yet.'} The picture shows the last version that worked.`;
  if (ok) draw(text, keepCamera);

  $('try').textContent = scene.idea.label;
  $('try').disabled = !text.includes(scene.idea.from);
  for (const b of $('scenes').children) b.setAttribute('aria-pressed', String(b.dataset.id === scene.id));
}

function draw(text, keepCamera) {
  if (!stage) return;
  stage.show(text, { keepCamera });
  if (keepCamera || !scene.closer) return;
  const { position, target } = stage.camera;
  stage.camera.position = position.map((v, i) => target[i] + (v - target[i]) * scene.closer);
}

function choose(next) {
  scene = next;
  post.value = `${FIRST_LINE}\n${scene.source}`;
  update({ keepCamera: false });
}

for (const s of SCENES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'scene';
  b.dataset.id = s.id;
  const img = Object.assign(new Image(120, 90), { src: THUMBS[s.id], alt: '' });
  b.append(img, s.name);
  b.addEventListener('click', () => choose(s));
  $('scenes').append(b);
}

post.addEventListener('input', () => update());
$('try').addEventListener('click', () => {
  post.value = post.value.replace(scene.idea.from, scene.idea.to);
  update();
});
$('shuffle').addEventListener('click', () => {
  const pool = PALETTE.toSorted(() => Math.random() - 0.5);
  const seen = new Map();
  post.value = post.value.replace(/#[0-9a-f]{6}\b/gi, (c) => seen.get(c) ?? (seen.set(c, pool[seen.size % pool.length]), seen.get(c)));
  update();
});
$('studio').addEventListener('click', () => {
  if (writeHandoff(`${scene.id}.es3d`, post.value)) location.href = '../studio/?handoff=1';
});

// --- copying: the note next to a button tells eyes and screen readers the same
const timers = new WeakMap();
async function copy(button, text) {
  const tip = button.nextElementSibling;
  clearTimeout(timers.get(button));
  let said = 'Copied';
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    said = 'Copying was not allowed';
  }
  tip.textContent = '';
  requestAnimationFrame(() => (tip.textContent = said));
  timers.set(button, setTimeout(() => (tip.textContent = ''), 2500));
}
$('copy-post').addEventListener('click', (e) => copy(e.currentTarget, post.value));
$('copy-link').addEventListener('click', (e) => copy(e.currentTarget, $('link').value));
$('link').addEventListener('focus', () => $('link').select());

const device = document.querySelector('[data-net="device"]');
if (navigator.canShare?.({ text: 'x' })) {
  device.hidden = false;
  device.addEventListener('click', () => navigator.share({ title: TITLE, text: post.value }).catch(() => {})); // closed without sharing
}

choose(SCENES.find((s) => s.id === new URLSearchParams(location.search).get('scene')) ?? scene);

try {
  stage = await createStage($('view').querySelector('canvas'), { shadows: true });
  draw(post.value, false);
  $('status').hidden = true;
} catch {
  $('status').textContent = 'This browser cannot draw the scene. The post still works.';
}
