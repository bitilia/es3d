// Blubert: a small blue rag doll who lives behind the page. Drawn with ES3D.
//
// His canvas lies under the page panel and is cleared to the background colour, so he
// shows only where he steps out past the panel's edge. Now and then he peeks, waves,
// strolls, sits, hops, tumbles, juggles or rises. With enough room he takes off in a rocket
// (rocket.js), crashes in from the other side and wobbles home. Come close and he hurries
// back; click beside him and he waves.
//
// site.js loads this file only when the browser is idle, motion is allowed and the
// margin is wide enough. Remove that call and he is gone.
//
// ?blubert=all shows every routine in turn; =peek, stroll, sit, hop, tumble, juggle,
// rise, thrown or rocket repeats one; =lean repeats the home page's climb over the top edge
// (leanOverTop, home.js); =off hides him.

import { createStage } from '../../src/render/stage.js';
import { RIM, ROCKET, TALL, parked, pointOf, rocketTransforms, smoke } from './rocket.js';

const HEIGHT = 230; // canvas height in CSS pixels; one world unit is one pixel
const MIN_MARGIN = 96; // room he needs beside the panel
const ROCKET_ROOM = { margin: 220, height: 480 }; // and with the rocket: beside the panel, and in the window

// --- the doll -------------------------------------------------------------------

// Pivots, in pixels: each group turns about its own origin.
const BASE = {
  body: [0, 40, 0], // hips
  legL: [-8, 0, 0],
  legR: [8, 0, 0],
  torso: [0, 0, 0],
  armL: [-18, 34, 0], // shoulders
  armR: [18, 34, 0],
  head: [0, 38, 0], // neck
  eyes: [0, 23, 18],
  stars: [0, 48, 0], // above his head
};

const DOLL = `<es3d version="1">
  <environment background="#e7f3f1" sky="#ffffff" ground="#dfeeea" intensity="0.5"/>
  <controls mode="none"/>
  <light type="directional" direction="-0.25,-0.7,-1" intensity="1.35"/>
  <light type="directional" direction="0.45,-0.15,0.5" intensity="0.4"/>
  <material id="blue" color="#0a4bff" roughness="0.55"/>
  <material id="eye" color="#0b1d4a" roughness="0.3"/>
  <material id="star" color="#ffd23f" emissive="#ffd23f" emissiveIntensity="0.4" roughness="0.5"/>
  <material id="red" color="#ff3131" roughness="0.4"/>
  <material id="green" color="#00bf63" roughness="0.4"/>
  <material id="orange" color="#ff751f" roughness="0.4"/>
  <group id="doll">
    <group id="body" position="${BASE.body}">
      <group id="legL" position="${BASE.legL}">
        <capsule radius="6.5" height="42" position="0,-18,0" material="blue"/>
      </group>
      <group id="legR" position="${BASE.legR}">
        <capsule radius="6.5" height="42" position="0,-18,0" material="blue"/>
      </group>
      <group id="torso">
        <capsule radius="15" height="44" position="0,18,0" material="blue"/>
        <group id="armL" position="${BASE.armL}">
          <capsule radius="5.5" height="34" position="0,-13,0" material="blue"/>
        </group>
        <group id="armR" position="${BASE.armR}">
          <capsule radius="5.5" height="34" position="0,-13,0" material="blue"/>
        </group>
        <group id="head" position="${BASE.head}">
          <sphere radius="19" position="0,20,0" material="blue"/>
          <group id="eyes" position="${BASE.eyes}">
            <sphere radius="2.6" position="-6.5,0,-1" material="eye"/>
            <sphere radius="2.6" position="6.5,0,-1" material="eye"/>
          </group>
          <!-- seen only while he is dazed; parked far below the window otherwise -->
          <group id="stars" position="0,-2000,0">
            <sphere radius="3.2" position="16,0,0" material="star"/>
            <sphere radius="3.2" position="-8,0,13.9" material="star"/>
            <sphere radius="3.2" position="-8,0,-13.9" material="star"/>
          </group>
        </group>
      </group>
    </group>
  </group>
  <!-- for juggling, in the logo's other colours; parked below the window otherwise -->
  <sphere id="ball0" radius="7" segments="24" position="0,-2000,0" material="red"/>
  <sphere id="ball1" radius="7" segments="24" position="0,-2000,0" material="green"/>
  <sphere id="ball2" radius="7" segments="24" position="0,-2000,0" material="orange"/>${ROCKET}
</es3d>`;

// --- matrices (column-major, as setTransforms takes them) ------------------------

const D = Math.PI / 180;

/** T(p) · Ry · Rx · Rz · S(k, k·sy, k) */
function pose(p, rx = 0, ry = 0, rz = 0, sy = 1, k = 1) {
  const [cx, sx, cy, sy_, cz, sz] = [Math.cos(rx * D), Math.sin(rx * D), Math.cos(ry * D), Math.sin(ry * D), Math.cos(rz * D), Math.sin(rz * D)];
  // R = Ry * Rx * Rz
  const m00 = cy * cz + sy_ * sx * sz, m01 = -cy * sz + sy_ * sx * cz, m02 = sy_ * cx;
  const m10 = cx * sz, m11 = cx * cz, m12 = -sx;
  const m20 = -sy_ * cz + cy * sx * sz, m21 = sy_ * sz + cy * sx * cz, m22 = cy * cx;
  return [m00 * k, m10 * k, m20 * k, 0, m01 * sy * k, m11 * sy * k, m21 * sy * k, 0, m02 * k, m12 * k, m22 * k, 0, p[0], p[1], p[2], 1];
}

// --- timing helpers ---------------------------------------------------------------

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, u) => a + (b - a) * u;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** The doll's pose: where he is and how every joint is turned (degrees). */
function restPose() {
  // spin turns him about his hips (a throw); stars > 0 shows the stars circling a dazed head
  return { x: 0, y: -400, lean: 0, face: 0, bob: 0, spin: 0, legL: 0, legR: 0, armL: 0, armR: 0, armLx: 0, armRx: 0, headX: 0, headY: 0, headZ: 0, sit: 0, blink: 1, stars: 0, starTurn: 0 };
}

/**
 * A routine is a list of steps. Each lasts `dur` seconds and sets the pose from its progress `u`
 * (0..1) and the pose it started from. start(from) runs once, before the first frame.
 */
function run(steps) {
  let i = 0;
  let t = 0;
  let from = null;
  return (p, dt) => {
    while (i < steps.length) {
      const s = steps[i];
      if (!from) {
        from = { ...p };
        if (s.start) s.start(from);
      }
      t += dt;
      dt = 0;
      const u = s.dur > 0 ? clamp(t / s.dur) : 1;
      s.set(p, u, from, t);
      if (u < 1) return true;
      t = 0;
      from = null;
      i++;
    }
    return false;
  };
}

/** Blend the listed pose values towards `to` (a value or a function of the start pose). */
const to = (dur, target, ease = smooth) => ({
  dur,
  set(p, u, from) {
    const e = ease(u);
    for (const [k, v] of Object.entries(target)) p[k] = lerp(from[k], typeof v === 'function' ? v(from) : v, e);
  },
});

const wait = (dur) => ({ dur, set() {} });

/** Walk to x at `speed` px/s, turned towards it, legs and arms swinging. */
const walk = (target, speed = 52) => {
  let goal = 0;
  let dir = 1;
  return {
    dur: 0,
    start(from) {
      goal = typeof target === 'function' ? target() : target;
      dir = Math.sign(goal - from.x) || 1;
      this.dur = Math.abs(goal - from.x) / speed;
    },
    set(p, u, from, t) {
      p.x = lerp(from.x, goal, u);
      const phase = t * 9;
      const swing = Math.sin(phase) * 26 * (u < 1 ? 1 : 0);
      p.face = lerp(from.face, 62 * dir, clamp(t * 4));
      p.legL = swing;
      p.legR = -swing;
      p.armLx = -swing * 0.8;
      p.armRx = swing * 0.8;
      p.armL = -8;
      p.armR = 8;
      p.bob = Math.abs(Math.sin(phase)) * 2.2;
      p.headZ = Math.sin(phase * 0.5) * 3;
    },
  };
};

/** Walk to x on unsteady legs, seeing stars: he sways, stops short and staggers on. */
const wobble = (target, speed = 40) => {
  const plain = walk(target, speed);
  return {
    dur: 0,
    start(from) {
      plain.start(from);
      this.dur = plain.dur;
    },
    set(p, u, from, t) {
      plain.set(p, u, from, t);
      const drunk = Math.min(1, t * 2);
      p.x += Math.sin(t * 2.7) * 9 * Math.min(drunk, (1 - u) * 6);
      p.lean = lerp(from.lean, Math.sin(t * 2.7 + 0.8) * 12, drunk);
      p.headZ = Math.sin(t * 4.1) * 14 * drunk;
      p.armL = -28 + Math.sin(t * 3.3) * 18;
      p.armR = 28 + Math.sin(t * 3.3 + 0.9) * 18;
      p.stars = 1;
      p.starTurn = from.starTurn + t * 240;
    },
  };
};

const stand = (dur = 0.35) => to(dur, { face: 0, legL: 0, legR: 0, armLx: 0, armRx: 0, armL: 0, armR: 0, bob: 0, headZ: 0 });

/** Wave the arm on side `s` (+1 right, -1 left) `n` times. */
const wave = (s, n = 3) => ({
  dur: 0.4 + n * 0.42,
  set(p, u, from, t) {
    const key = s > 0 ? 'armR' : 'armL';
    const up = smooth(clamp(t / 0.35));
    // a right arm swings out and up with a positive turn about z, a left one with a negative
    p[key] = s * (150 * up + Math.sin(Math.max(0, t - 0.35) * 15) * 22 * up);
    p.headZ = s * -6 * up;
  },
});

const lower = (s) => to(0.35, { [s > 0 ? 'armR' : 'armL']: 0, headZ: 0 });

const look = (dur = 2.2) => ({
  dur,
  set(p, u) {
    p.headY = Math.sin(u * Math.PI * 2) * 38;
    p.headX = -Math.sin(u * Math.PI) * 8;
  },
});

const hop = (height = 34) => ({
  dur: 0.55,
  set(p, u, from) {
    const air = Math.sin(u * Math.PI);
    p.y = from.y + air * height;
    p.armL = -70 * air;
    p.armR = 70 * air;
    p.legL = p.legR = -18 * air;
    p.bob = -3 * Math.sin(u * Math.PI * 2);
  },
});

// --- juggling: a three-ball cascade ---------------------------------------------------

const BALL = 7; // radius
const BEAT = 0.3; // seconds between throws, the hands taking turns
const HOLD = 1.1; // beats a ball rests in a hand; it is thrown again three beats after the last throw
const THROWS = 18; // the last three go too high
const TOSS = 3.4; // beats a ball takes from the page to his hand
const ARRIVE = [-6.5, -2.8, 3 - HOLD - 1]; // the beat each one gets there; the third joins the pattern in flight

/**
 * How the arm on side `h` (0 left, 1 right) is turned at a beat: thrown inside, caught outside.
 * Held out and still until just before the first throw.
 */
function jugglingArm(h, beat) {
  const a = (((beat - h) / 2) % 1) * Math.PI * 2;
  const k = smooth(clamp((beat + 2) / 2));
  return { x: -60 - 16 * k * Math.sin(a), z: (h ? 1 : -1) * (48 - 10 * k * Math.cos(a)) };
}

/** Where a ball in that hand is, from the point between his feet. */
function inHand(h, beat) {
  const arm = jugglingArm(h, beat);
  const down = 31 * Math.cos(arm.z * D);
  const shoulder = h ? BASE.armR : BASE.armL;
  return [
    shoulder[0] + 31 * Math.sin(arm.z * D),
    BASE.body[1] + shoulder[1] - down * Math.cos(arm.x * D) + BALL,
    -down * Math.sin(arm.x * D) + 4,
  ];
}

/** A point on an arc from a to b that rises `height` above the straight line. */
const arc = (a, b, height, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u) + 4 * height * u * (1 - u), lerp(a[2], b[2], u)];

/**
 * Ball i at a beat, or null once it has come down on his head. `source` is where the balls are
 * tossed in from. Ball i is thrown at beats i, i + 3, i + 6 and so on.
 */
function juggledBall(i, beat, source) {
  const n = i + 3 * Math.floor((beat - i) / 3); // its last throw
  const since = beat - n;
  const catchAt = n + 3 - HOLD;
  if (n < 0) {
    // not thrown yet: on its way in, then waiting in the hand
    const u = clamp((beat - (ARRIVE[i] - TOSS)) / TOSS);
    return u < 1 ? arc(source, inHand(i % 2, ARRIVE[i]), 105, u) : inHand(i % 2, beat);
  }
  if (n >= THROWS - 3) {
    const u = since / 2.8;
    return u < 1 ? arc(inHand(n % 2, n), [0, 117 + BALL, 0], 106, u) : null;
  }
  const u = since / (3 - HOLD);
  return u < 1 ? arc(inHand(n % 2, n), inHand((n + 1) % 2, catchAt), 98, u) : inHand((n + 1) % 2, beat);
}

// --- the stage ----------------------------------------------------------------------

/**
 * Start the doll. Resolves to a function that removes him.
 * @param {{only?: string}} [opts] only: a routine name to repeat, or 'all' for each in turn
 */
export async function startBlubert(opts = {}) {
  const panel = document.querySelector('.site');
  if (!panel) return () => {};
  const box = document.createElement('div');
  box.className = 'blubert';
  box.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  box.append(canvas);
  document.body.append(box);

  const p = restPose();
  let routine = null;
  const showcase = opts.only || null;
  let next = 0;
  let idleUntil = performance.now() + (showcase ? 800 : rand(3000, 7000));
  let blinkAt = performance.now() + rand(1500, 4000);
  let side = 1;
  let pointer = { x: -1e4, y: -1e4 };
  let dirty = true;
  let floor = 0;
  let held = []; // positions of the balls he is juggling, by number
  const rocket = parked();
  const clouds = smoke();
  let tall = false; // the canvas fills the window while the rocket is out
  let time = 0;
  let loose = []; // balls that bounce and roll away: { i, at, v }

  const stage = await createStage(canvas, {
    background: true,
    interactive: false,
    geometryStore: false,
    changeBudget: 2,
    onFrame: (dt) => frame(dt),
  });
  stage.show(DOLL);
  const cam = stage.camera;
  cam.type = 'orthographic';
  cam.fit = 'height';
  cam.orthoHeight = HEIGHT;
  cam.position = [0, HEIGHT / 2, 600];
  cam.target = [0, HEIGHT / 2, 0];
  cam.up = [0, 1, 0];
  cam.near = 1;
  cam.far = 1500;

  /** The canvas as tall as the window, or its strip along the bottom. Changed while nothing shows. */
  const view = () => {
    const h = tall ? window.innerHeight : HEIGHT;
    if (cam.orthoHeight === h) return;
    box.classList.toggle('blubert-tall', tall);
    cam.orthoHeight = h;
    cam.position = [0, h / 2, 600];
    cam.target = [0, h / 2, 0];
    dirty = true;
  };

  // where things are on screen, in the doll's units (pixels from the window's centre)
  const layout = () => {
    const r = panel.getBoundingClientRect();
    const w = window.innerWidth;
    return {
      left: r.left - w / 2,
      right: r.right - w / 2,
      margin: Math.min(r.left, w - r.right),
      // at the end of the page the panel stops above the window's bottom edge:
      // he stands on that edge then, so he is hidden behind the panel whole
      floor: Math.max(0, window.innerHeight - r.bottom),
      covered: r.bottom >= window.innerHeight - 2,
      w,
    };
  };
  const edge = (L, s) => (s > 0 ? L.right : L.left);
  const behind = (L, s) => edge(L, s) - s * 46;
  const out = (L, s) => edge(L, s) + s * Math.min(L.margin * 0.5, 120);

  const routines = {
    // leans out past the edge, waves, leans back
    peek(L, s) {
      const x0 = edge(L, s) - s * 18;
      return run([
        to(0, { x: x0, y: 0, face: 0, lean: 0 }),
        to(0.7, { lean: -s * 24, headZ: -s * 10 }),
        wait(0.25),
        wave(s, 3),
        lower(s),
        wait(0.4),
        to(0.6, { lean: 0, headZ: 0 }),
        to(0, { y: -400 }),
      ]);
    },
    // walks into the margin, looks around, waves, walks back
    stroll(L, s) {
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0 }),
        walk(() => out(layout(), s)),
        stand(),
        look(2.4),
        wave(s, 2),
        lower(s),
        walk(() => behind(layout(), s)),
        stand(0.1),
        to(0, { y: -400 }),
      ]);
    },
    // walks out and sits down at the bottom of the window, swinging his legs
    sit(L, s) {
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0 }),
        walk(() => out(layout(), s)),
        stand(),
        to(0.6, { sit: 1, y: -24, legL: -82, legR: -82, armL: -20, armR: 20 }),
        {
          dur: 3.2,
          set(q, u, from, t) {
            q.legL = -82 + Math.sin(t * 5) * 14;
            q.legR = -82 - Math.sin(t * 5) * 14;
            q.headX = -12 + Math.sin(t * 1.3) * 4;
            q.headY = Math.sin(t * 0.9) * 18;
          },
        },
        to(0.5, { sit: 0, y: 0, legL: 0, legR: 0, armL: 0, armR: 0, headX: 0, headY: 0 }),
        walk(() => behind(layout(), s)),
        stand(0.1),
        to(0, { y: -400 }),
      ]);
    },
    // walks out and hops twice
    hop(L, s) {
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0 }),
        walk(() => out(layout(), s)),
        stand(),
        hop(),
        wait(0.15),
        hop(42),
        wait(0.3),
        wave(s, 2),
        lower(s),
        walk(() => behind(layout(), s), 70),
        stand(0.1),
        to(0, { y: -400 }),
      ]);
    },
    // walks out, trips over, lies there for a moment, gets up and dusts off
    tumble(L, s) {
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0 }),
        walk(() => out(layout(), s), 64),
        to(0.35, { lean: -s * 92, y: 8, armL: -60, armR: 60, legL: 20, legR: -10, face: 0 }, (u) => u * u),
        to(0.18, { y: 0 }),
        wait(1.1),
        to(0.8, { lean: 0, armL: 0, armR: 0, legL: 0, legR: 0 }),
        { dur: 0.9, set(q, u, from, t) { q.armRx = Math.sin(t * 18) * 25; q.armR = -30; q.armL = 10; } },
        to(0.25, { armRx: 0, armR: 0, armL: 0 }),
        look(1.4),
        walk(() => behind(layout(), s)),
        stand(0.1),
        to(0, { y: -400 }),
      ]);
    },
    // three balls are tossed to him from behind the page; he juggles them, throws too high,
    // and they come down on his head one after another
    juggle(L, s) {
      const lead = TOSS - ARRIVE[0] + 1; // beats before the first throw: the balls come one at a time
      const last = THROWS + 2.2; // just after the third bump
      let bumpAt = -Infinity;
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0 }),
        walk(() => out(layout(), s)),
        stand(),
        // hands out, ready
        to(0.3, { armLx: jugglingArm(0, -lead).x, armRx: jugglingArm(1, -lead).x, armL: jugglingArm(0, -lead).z, armR: jugglingArm(1, -lead).z, headY: -s * 30 }),
        {
          dur: (lead + last) * BEAT,
          start() {
            bumpAt = -Infinity;
          },
          set(q, u, from, t) {
            const beat = t / BEAT - lead;
            // just inside the page's edge, so each ball is seen from the start of its rise
            const source = [edge(layout(), s) - s * (BALL + 3) - q.x, 30, 20];
            for (let i = 0; i < 3; i++) {
              if (loose.some((b) => b.i === i)) continue;
              const at = juggledBall(i, beat, source);
              if (at) {
                held[i] = [q.x + at[0], at[1], at[2]];
              } else {
                // off his head and back towards the page
                held[i] = null;
                loose.push({ i, at: [q.x, 117 + BALL, 0], v: [-s * (75 + 25 * (i % 2)), 130, 95] });
                bumpAt = beat;
              }
            }
            // the hands rest once the last ball is in the air, and he watches it come
            const done = smooth(clamp((beat - (THROWS - 1)) / 1.2));
            const [l, r] = [jugglingArm(0, beat), jugglingArm(1, beat)];
            q.armLx = lerp(l.x, 0, done);
            q.armRx = lerp(r.x, 0, done);
            q.armL = lerp(l.z, -22, done);
            q.armR = lerp(r.z, 22, done);
            q.legL = Math.sin(beat * Math.PI) * 5;
            q.legR = -q.legL;
            const bump = Math.exp(-(beat - bumpAt) * 2.2);
            const settled = smooth(clamp((beat + 1) / 1.5));
            q.headY = lerp(-s * 30, Math.sin(beat * Math.PI) * 9, settled);
            q.headX = lerp(-14 - 14 * smooth(clamp(beat - (THROWS - 4))), 24, bump);
            q.bob = Math.abs(Math.sin(beat * Math.PI)) * 1.6 - 6 * bump;
          },
        },
        // seeing stars
        {
          dur: 1.5,
          set(q, u, from, t) {
            const fade = Math.min(1, t * 4, (1.5 - t) * 4);
            q.stars = fade;
            q.starTurn = t * 280;
            q.headX = lerp(from.headX, 0, clamp(t * 5));
            q.headY = 0;
            q.headZ = Math.sin(t * 6) * 13 * fade;
            q.lean = Math.sin(t * 3) * 5 * fade;
            q.legL = q.legR = q.bob = 0;
          },
        },
        // well, almost: a shrug
        to(0.25, { stars: 0, lean: 0, armL: -72, armR: 72, armLx: -20, armRx: -20, headZ: -s * 14, bob: 3 }),
        wait(0.55),
        stand(0.3),
        walk(() => behind(layout(), s), 70),
        stand(0.1),
        to(0, { y: -400 }),
      ]);
    },
    // flung out from behind the middle of the page: he flies over the panel's
    // edge, spinning and flailing, lands in a heap, gets up dazed with stars
    // circling his head, shakes it off and runs back
    thrown(L, s) {
      const x0 = behind(L, s) - s * 160;
      return run([
        to(0, { x: x0, y: 0, lean: 0, face: 0, spin: 0 }),
        {
          dur: 1.05,
          start(from) {
            this.x1 = out(layout(), s);
          },
          set(q, u, from, t) {
            q.x = lerp(from.x, this.x1, u);
            // an arc that ends with him lying on his side (hips 16 px off the ground)
            q.y = lerp(0, -24, u) + 4 * 92 * u * (1 - u);
            q.spin = -s * 450 * u; // a turn and a quarter: he lands on his side
            q.armL = -95 + Math.sin(t * 24) * 45;
            q.armR = 95 + Math.sin(t * 24 + 1.3) * 45;
            q.legL = Math.sin(t * 19) * 45;
            q.legR = -Math.sin(t * 19) * 45;
            q.headZ = Math.sin(t * 17) * 20;
          },
        },
        // the same pose, written as a quarter turn
        to(0, { spin: -s * 90, armL: -30, armR: 30, legL: 15, legR: -10, headZ: 0 }),
        to(0.16, { y: -12 }, (u) => 1 - (1 - u) * (1 - u)),
        to(0.18, { y: -24 }, (u) => u * u),
        wait(0.9),
        to(0.75, { spin: 0, y: 0, armL: 0, armR: 0, legL: 0, legR: 0 }),
        // dazed: he sways, his head rolls, and stars go round
        {
          dur: 2.8,
          set(q, u, from, t) {
            const fade = Math.min(1, t * 3, (2.8 - t) * 3);
            q.stars = fade;
            q.starTurn = t * 260;
            q.lean = Math.sin(t * 2.6) * 7 * fade;
            q.headZ = Math.sin(t * 5) * 15 * fade;
            q.headX = Math.cos(t * 5) * 9 * fade;
            q.armL = -10 + Math.sin(t * 2.6) * 8;
            q.armR = 10 + Math.sin(t * 2.6) * 8;
          },
        },
        to(0.1, { stars: 0, lean: 0, headX: 0, headZ: 0, armL: 0, armR: 0 }),
        // shakes it off
        { dur: 0.5, set(q, u) { q.headY = Math.sin(u * Math.PI * 6) * 28 * (1 - u); } },
        walk(() => behind(layout(), s), 165),
        stand(0.05),
        to(0, { y: -400 }),
      ]);
    },
    // slides a rocket out, climbs in through its nose and takes off; a little later it crashes in
    // from the other side of the page. He crawls out, wobbles home, and the rocket slides away
    rocket(L, s) {
      const c = -s; // where it crashes
      const r = rocket;
      const spot = edge(L, s) + s * 120;
      const gap = clamp(L.margin * 0.35, 70, 130); // between the page and the nose of the wreck
      const wreck = edge(L, c) + c * (gap + TALL);
      const inside = (up) => pointOf(r, up);
      let nextPuff = 0;
      /** A cloud every `every` seconds. */
      const puffs = (t, every, make) => {
        if (t < nextPuff) return;
        nextPuff = t + every;
        make();
      };
      const step = (dur, set, start) => ({ dur, set, start: (from) => { nextPuff = 0; if (start) start(from); } });
      const lid = (dur, open) => {
        let was = 0;
        return step(dur, (q, u) => { r.open = lerp(was, open, smooth(u)); }, () => { was = r.open; });
      };
      tall = true;
      return run([
        to(0, { x: behind(L, s), y: 0, lean: 0, face: 0 }),
        // the rocket slides out from behind the page and rocks to a stop
        step(1.5, (q, u, from, t) => {
          const e = 1 - (1 - u) ** 3;
          r.x = lerp(edge(L, s) - s * 90, spot, e);
          r.y = 0;
          r.tilt = s * 9 * Math.sin(u * 14) * (1 - u);
          puffs(t, 0.16, () => u < 0.7 && clouds.puff([r.x - s * 40, 8], [-s * 40, 20], 0.7, 0.7));
        }, () => Object.assign(r, parked(), { hinge: s })),
        walk(() => edge(layout(), s) + s * 27),
        stand(0.25),
        to(0.35, { headX: -24, headY: s * 34 }),
        lid(0.4, 1),
        // a crouch, and up over the rim
        to(0.22, { bob: -9, legL: -24, legR: -24, armLx: 30, armRx: 30, headX: 0, headY: 0 }),
        step(0.95, (q, u, from) => {
          q.y = u < 0.55 ? (RIM + 52) * Math.sin((u / 0.55) * (Math.PI / 2)) : lerp(RIM + 52, 6, ((u - 0.55) / 0.45) ** 2);
          q.x = lerp(from.x, spot, smooth(clamp((u - 0.18) / 0.4)));
          q.bob = 0;
          q.armLx = q.armRx = 0;
          // arms up, or they would not fit through the rim
          q.armL = -165 * smooth(clamp(u * 4));
          q.armR = 165 * smooth(clamp(u * 4));
          q.legL = Math.sin(u * 20) * 24 * (1 - u);
          q.legR = -q.legL;
        }),
        to(0, { y: -400, armL: 0, armR: 0, legL: 0, legR: 0 }),
        // he lands inside: the rocket gives, the lid falls shut, his face comes to the window
        step(0.55, (q, u) => {
          r.squash = 1 - 0.13 * Math.sin(u * Math.PI * 3) * (1 - u);
          r.open = 1 - smooth(clamp(u * 1.8));
          r.aboard = u > 0.3;
        }),
        wait(0.35),
        // it coughs, shakes and lights
        step(1.2, (q, u, from, t) => {
          r.fire = u < 0.35 ? Math.max(0, Math.sin(t * 22)) * 0.4 : smooth((u - 0.35) / 0.65);
          r.tilt = Math.sin(t * 46) * 2.4 * u;
          r.squash = 1 - 0.09 * u + Math.sin(t * 60) * 0.012;
          puffs(t, 0.1, () => {
            const d = Math.random() < 0.5 ? -1 : 1;
            clouds.puff([r.x + d * 26, 8], [d * rand(60, 130), rand(5, 30)], 1.1 + u, 1);
          });
        }),
        // up it goes, wobbling
        step(2.5, (q, u, from, t) => {
          const up = window.innerHeight + 120;
          r.fire = 1;
          r.squash = lerp(0.91, 1.07, clamp(u * 5));
          r.y = up * u ** 2.1;
          r.x = spot + Math.sin(t * 4.6) * 24 * clamp(u * 3);
          r.tilt = -Math.cos(t * 4.6) * 13 * clamp(u * 3);
          puffs(t, 0.075, () => clouds.puff(pointOf(r, -40), [rand(-25, 25), -50], 1.5 + 0.7 * u, 1));
        }),
        step(0, () => Object.assign(r, parked(), { hinge: c })),
        wait(2),
        // in from the other side, nose first
        step(0.95, (q, u, from, t) => {
          const w = window.innerWidth;
          const high = Math.min(window.innerHeight * 0.6, 460);
          r.aboard = true;
          r.fire = 0.55 + Math.sin(t * 40) * 0.3;
          r.x = lerp(c * (w / 2 + 40), wreck + c * 46, u);
          r.y = lerp(high, 48, u ** 1.7);
          r.tilt = c * (lerp(82, 122, u) + Math.sin(t * 19) * 9 * (1 - u));
          puffs(t, 0.07, () => clouds.puff(pointOf(r, -26), [c * 60, 25], 1.5, 1));
        }, () => { side = c; }),
        // the crash: a burst of dust, a bounce, and it skids to rest on its side
        step(0.85, (q, u) => {
          r.fire = 0;
          r.x = wreck + c * 46 * (1 - u) ** 2;
          r.y = 42 + Math.abs(Math.sin(u * Math.PI * 2)) * 46 * (1 - u) ** 1.5;
          r.tilt = c * (86 + 36 * Math.cos(u * 9) * (1 - u) ** 2);
          r.squash = 1 - 0.24 * Math.max(0, 1 - u * 5);
        }, () => {
          const nose = pointOf(r, TALL);
          for (let i = 0; i < 9; i++) clouds.puff([nose[0] + rand(-30, 30), 10], [rand(-150, 150), rand(30, 150)], rand(1.2, 2.2), rand(0.8, 1.3));
        }),
        step(0.7, (q, u, from, t) => {
          puffs(t, 0.3, () => clouds.puff(pointOf(r, 4), [c * 12, 40], 0.8, 1.1));
        }),
        // the lid pops up, and out he crawls
        step(0.3, (q, u) => {
          r.open = Math.min(1, u * 1.25) - 0.15 * Math.sin(u * Math.PI);
          r.tilt = c * (86 + 3 * Math.sin(u * Math.PI));
        }),
        step(1.5, (q, u, from, t) => {
          r.aboard = false;
          const pull = u + Math.sin(u * Math.PI * 6) * 0.03; // in heaves
          [q.x, q.y] = inside(lerp(-6, RIM + 78, pull));
          q.y = Math.max(lerp(q.y, 16, clamp(u * 1.4 - 0.4)), 16);
          q.lean = r.tilt;
          q.armL = -150 + Math.sin(t * 11) * 22;
          q.armR = 150 + Math.sin(t * 11) * 22;
          q.legL = Math.sin(t * 13) * 14;
          q.legR = -q.legL;
        }),
        wait(0.3),
        to(0.8, { lean: 0, y: 0, armL: -12, armR: 12, legL: 0, legR: 0 }),
        // dazed
        {
          dur: 1.5,
          set(q, u, from, t) {
            const fade = Math.min(1, t * 3);
            q.stars = fade;
            q.starTurn = t * 260;
            q.lean = Math.sin(t * 2.6) * 9 * fade;
            q.headZ = Math.sin(t * 5) * 15 * fade;
            q.headX = Math.cos(t * 5) * 9 * fade;
          },
        },
        // home, behind the middle of the page
        wobble(() => behind(layout(), c) - c * 30),
        to(0, { y: -400, stars: 0, lean: 0, headX: 0, headZ: 0, armL: 0, armR: 0, armLx: 0, armRx: 0, legL: 0, legR: 0, bob: 0 }),
        wait(0.5),
      ]);
    },
    // rises from below the window in the margin, waves, sinks again
    rise(L, s) {
      return run([
        to(0, { x: out(L, s), y: -150, lean: 0, face: 0 }),
        to(1.1, { y: 0 }),
        look(1.6),
        wave(-s, 3),
        lower(-s),
        to(0.9, { y: -150 }, (u) => u * u),
        to(0, { y: -400 }),
      ]);
    },
  };

  // the balls fall where they are and roll back behind the page
  const dropBalls = () => {
    held.forEach((at, i) => at && loose.push({ i, at: [...at], v: [-side * (60 + 30 * i), 40, 0] }));
    held = [];
  };

  const rollBalls = (dt) => {
    const L = layout();
    const step = Math.min(dt, 0.04);
    loose = loose.filter((b) => {
      b.v[1] -= 900 * step;
      for (let k = 0; k < 3; k++) b.at[k] += b.v[k] * step;
      if (b.at[2] > 30) b.v[2] = 0;
      if (b.at[1] < BALL) {
        b.at[1] = BALL;
        b.v[1] = Math.abs(b.v[1]) > 60 ? -b.v[1] * 0.55 : 0;
      }
      return (b.at[0] - edge(L, side)) * side > -BALL * 2; // gone once the page covers it
    });
  };

  // Left alone, the rocket slides out of the window on its side of the page.
  let gliding = 0;
  const slideAway = (dt) => {
    const step = Math.min(dt, 0.04);
    if (!gliding) clouds.puff(pointOf(rocket, 0), [-side * 30, 40], 1.4, 1);
    gliding += step;
    rocket.fire = 0;
    rocket.open = Math.max(0, rocket.open - step * 3);
    rocket.x += side * Math.min(gliding * 330, 520) * step;
    if (rocket.y > 0 && Math.abs(rocket.tilt) < 45) rocket.y = Math.max(0, rocket.y - 300 * step);
    if (Math.random() < step * 9) clouds.puff([rocket.x - side * 30, 8], [-side * 30, 25], 0.8, 0.8);
    if (Math.abs(rocket.x) > window.innerWidth / 2 + TALL + 30) {
      Object.assign(rocket, parked());
      gliding = 0;
    }
  };

  // he hurries back behind the panel
  const flee = () => {
    dropBalls();
    return run([
      to(0.15, { sit: 0, y: 0, lean: 0, spin: 0, stars: 0, legL: 0, legR: 0, headX: 0, headY: 0 }),
      hop(22),
      walk(() => behind(layout(), side), 150),
      stand(0.05),
      to(0, { y: -400 }),
    ]);
  };

  const begin = () => {
    const L = layout();
    if (L.margin < MIN_MARGIN) return;
    side = Math.random() < 0.5 ? -1 : 1;
    // rising from below the window needs the panel to reach the window's edge
    const roomy = L.margin >= ROCKET_ROOM.margin && window.innerHeight >= ROCKET_ROOM.height;
    const fits = (n) => (n !== 'rise' || L.covered) && (n !== 'rocket' || (L.covered && roomy));
    const all = Object.keys(routines).filter(fits);
    let names = L.covered ? ['peek', 'peek', 'stroll', 'stroll', 'sit', 'hop', 'tumble', 'juggle', 'thrown', 'rise', 'rocket'].filter(fits) : all;
    if (showcase === 'all') names = [all[next++ % all.length]];
    else if (routines[showcase] && fits(showcase)) names = [showcase];
    floor = L.floor;
    routine = routines[pick(names)](L, side);
  };

  const ballPose = (i) => {
    const b = loose.find((l) => l.i === i);
    const at = b ? b.at : held[i];
    return pose(at ? [at[0], at[1] + floor, at[2]] : [0, -2000, 0]);
  };

  const apply = () => {
    stage.setTransforms([
      ['doll', pose([p.x, p.y + floor, 0], 0, p.face, p.lean)],
      ['body', pose([BASE.body[0], BASE.body[1] + p.bob, 0], 0, 0, p.spin)],
      ['legL', pose(BASE.legL, p.legL)],
      ['legR', pose(BASE.legR, p.legR)],
      ['armL', pose(BASE.armL, p.armLx, 0, p.armL)],
      ['armR', pose(BASE.armR, p.armRx, 0, p.armR)],
      ['head', pose(BASE.head, p.headX, p.headY, p.headZ)],
      ['eyes', pose(BASE.eyes, 0, 0, 0, p.blink)],
      ['stars', p.stars > 0.01 ? pose([BASE.stars[0], BASE.stars[1] + (1 - p.stars) * 12, 0], 0, p.starTurn) : pose([0, -2000, 0])],
      ['ball0', ballPose(0)],
      ['ball1', ballPose(1)],
      ['ball2', ballPose(2)],
      ...rocketTransforms(rocket, pose, floor, time),
      ...clouds.transforms(pose, floor),
    ]);
  };

  function frame(dt) {
    const now = performance.now();
    time += dt;
    // follow the panel's bottom edge while the page scrolls
    if (routine || loose.length || p.y > -100) {
      const f = layout().floor;
      if (f !== floor) {
        floor = f;
        dirty = true;
      }
    }
    if (loose.length) {
      rollBalls(dt);
      dirty = true;
    }
    const out = rocket.y > -1000;
    if (out || tall) dirty = true;
    if (out && (!routine || routine.fleeing)) slideAway(dt);
    const cloudy = clouds.tick(dt);
    if (tall && !routine && !out && !cloudy) tall = false;
    if (!routine && !loose.length && !tall && now > idleUntil) begin();
    view();
    if (routine) {
      // too close: back behind the panel
      const L = layout();
      const sx = p.x + L.w / 2;
      const sy = window.innerHeight - (p.y + floor + 60);
      if (p.y > -60 && Math.hypot(pointer.x - sx, pointer.y - sy) < 85 && !routine.fleeing) {
        routine = flee();
        routine.fleeing = true;
      }
      if (!routine(p, dt)) {
        routine = null;
        idleUntil = now + (showcase ? 1200 : rand(9000, 22000));
      }
      dirty = true;
    }
    // a blink now and then, while he is in view
    if (p.y > -100 && now > blinkAt) {
      const k = (now - blinkAt) / 140;
      p.blink = k < 1 ? 1 - Math.sin(k * Math.PI) * 0.9 : 1;
      if (k >= 1) blinkAt = now + rand(2000, 5000);
      dirty = true;
    }
    if (dirty) {
      apply();
      dirty = false;
    }
  }

  const onMove = (e) => {
    pointer = { x: e.clientX, y: e.clientY };
  };
  const onClick = (e) => {
    if (routine && !routine.fleeing) return;
    const L = layout();
    const sx = p.x + L.w / 2;
    if (p.y > -60 && Math.abs(e.clientX - sx) < 60 && e.clientY > window.innerHeight - floor - 160 && e.clientY < window.innerHeight - floor) {
      routine = run([hop(30), wave(side, 2), lower(side), walk(() => behind(layout(), side)), stand(0.1), to(0, { y: -400 })]);
    }
  };
  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('click', onClick);
  apply();

  return () => {
    removeEventListener('pointermove', onMove);
    removeEventListener('click', onClick);
    stage.dispose();
    box.remove();
  };
}

// --- over the top of the page (home page) -------------------------------------------

const TOP_HEIGHT = 150; // canvas height in CSS pixels, from the top of the window
const TOP_SCALE = 0.6; // smaller: the gap above the page is about 32 px

/**
 * Blubert climbs up behind the page's top edge, leans over and looks around, then loses his grip
 * and falls back. The canvas lies under the panel, so only what rises above the edge shows. Once
 * per visit, most of the time, while the page is scrolled to the top.
 * @param {{force?: boolean}} [opts] force: every load (?blubert=lean)
 */
export async function leanOverTop(opts = {}) {
  const param = new URLSearchParams(location.search).get('blubert');
  if (param === 'off') return;
  const force = opts.force || param === 'lean';
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!force) {
    if (reduced) return;
    let seen = false;
    try {
      seen = sessionStorage.getItem('es3d-blubert-top') === '1';
      sessionStorage.setItem('es3d-blubert-top', '1');
    } catch {
      // no storage: he may lean over again on the next load
    }
    if (seen || Math.random() > 0.85) return;
  }
  const panel = document.querySelector('.site');
  if (!panel || window.scrollY > 4 || panel.getBoundingClientRect().top < 16) return;

  const box = document.createElement('div');
  box.className = 'blubert blubert-top';
  box.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  box.append(canvas);
  document.body.append(box);

  const K = TOP_SCALE;
  const p = restPose();
  let x = 0;
  let finished = false;
  // y is his feet, measured from the page's top edge; his shoulders sit at 70 units
  const reach = -70 * K;
  const routine = run([
    to(0, { y: -170, armL: 0, armR: 0 }),
    wait(0.2),
    // up behind the edge, arms reaching for it
    to(0.6, { y: reach, armL: -168, armR: 168, headX: -6 }, (u) => 1 - (1 - u) * (1 - u)),
    // leans over and looks around the page
    {
      dur: 2.6,
      set(q, u, from, t) {
        q.y = reach + Math.sin(t * 2.2) * 1.2;
        q.headY = Math.sin(t * 1.7) * 32;
        q.headX = -10 - Math.max(0, Math.sin(t * 1.1)) * 10;
        q.lean = Math.sin(t * 1.3) * 4;
      },
    },
    // the grip slips...
    to(0.22, { y: reach + 4, headX: 8, headY: 0, lean: 0 }),
    // ...and he falls back, hands flailing above the edge
    {
      dur: 0.95,
      set(q, u, from, t) {
        q.y = from.y - 300 * u * u;
        q.armL = -168 + Math.sin(t * 32) * 42;
        q.armR = 168 + Math.sin(t * 32 + 1.4) * 42;
        q.headZ = Math.sin(t * 21) * 18;
        q.lean = Math.sin(t * 9) * 12;
      },
    },
  ]);

  const stage = await createStage(canvas, {
    background: true,
    interactive: false,
    geometryStore: false,
    onFrame: (dt) => {
      if (finished) return;
      const r = panel.getBoundingClientRect();
      // scrolled away from the top: he drops out of sight
      if (r.top < 8) p.y = -400;
      x = r.left + r.width * 0.7 - window.innerWidth / 2;
      const going = routine(p, dt);
      const edge = TOP_HEIGHT - r.top;
      stage.setTransforms([
        ['doll', pose([x, edge + p.y, 0], 0, p.face, p.lean, 1, K)],
        ['body', pose([BASE.body[0], BASE.body[1] + p.bob, 0], 0, 0, p.spin)],
        ['legL', pose(BASE.legL, p.legL)],
        ['legR', pose(BASE.legR, p.legR)],
        ['armL', pose(BASE.armL, p.armLx, 0, p.armL)],
        ['armR', pose(BASE.armR, p.armRx, 0, p.armR)],
        ['head', pose(BASE.head, p.headX, p.headY, p.headZ)],
        ['eyes', pose(BASE.eyes, 0, 0, 0, p.blink)],
        ['stars', pose([0, -2000, 0])],
      ]);
      if (!going || p.y < -350) {
        finished = true;
        // done: give back the canvas and its GPU context
        setTimeout(() => {
          stage.dispose();
          box.remove();
        }, 50);
      }
    },
  });
  stage.show(DOLL);
  const cam = stage.camera;
  cam.type = 'orthographic';
  cam.fit = 'height';
  cam.orthoHeight = TOP_HEIGHT;
  cam.position = [0, TOP_HEIGHT / 2, 600];
  cam.target = [0, TOP_HEIGHT / 2, 0];
  cam.up = [0, 1, 0];
  cam.near = 1;
  cam.far = 1500;
}
