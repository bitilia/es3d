#!/usr/bin/env node
// Writes docs/demo/dragon/scene/dragon.es3d: a dragon asleep in a spiral that unfurls
// as the page scrolls, and turns out to be holding the ES3D logo.
//
//   npm run dragon      then: npm run sizes
//
// She is a chain of nested groups. Two poses, asleep and awake, are drawn here as curves;
// each joint gets the bend it has in either pose, and turns from one to the other over its
// own part of the scroll. Everything that moves is an <animate> in the file: the page only
// scrolls. The logo is copied from docs/public/es3d-logo.es3d.
//
// Metres, Y up, she faces +Z. A joint's frame: +Y along the body away from the hips,
// +Z out of her back.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catmullRom } from '../src/geometry/sweep.js';
import { matrixToEuler } from '../src/transform/transform.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs/demo/dragon/scene/dragon.es3d');

// ---------------------------------------------------------------------------
// numbers and vectors

const n = (x, d = 2) => {
  const s = Number(x).toFixed(d).replace(/\.?0+$/, '').replace(/^(-?)0\./, '$1.');
  return s === '-0' || s === '' ? '0' : s;
};
const v3 = (a, d = 2) => a.map((x) => n(x, d)).join(',');
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const mul = (a, k) => a.map((x) => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(...a);
const unit = (a) => mul(a, 1 / (len(a) || 1));
const mix = (a, b, t) => a + (b - a) * t;
const rad = Math.PI / 180;

/** A frame is [X, Y, Z], unit axes in world space. */
const frame = (y, zHint) => {
  const Y = unit(y);
  const Z = unit(sub(zHint, mul(Y, dot(zHint, Y))));
  return [cross(Y, Z), Y, Z];
};
/** Vector or frame B seen from frame A. */
const into = (A, v) => A.map((axis) => dot(axis, v));
const outOf = (A, v) => add(add(mul(A[0], v[0]), mul(A[1], v[1])), mul(A[2], v[2]));
const relative = (A, B) => B.map((axis) => into(A, axis));
/** The frame a share t of the way from A to B, turning about one axis. */
const between = (A, B, t) => {
  const R = relative(A, B); // columns
  const angle = Math.acos(Math.max(-1, Math.min(1, (R[0][0] + R[1][1] + R[2][2] - 1) / 2)));
  if (angle < 1e-4) return A;
  const k = unit([R[1][2] - R[2][1], R[2][0] - R[0][2], R[0][1] - R[1][0]]);
  const c = Math.cos(angle * t), q = Math.sin(angle * t);
  const spin = (v) => add(add(mul(v, c), mul(cross(k, v), q)), mul(k, dot(k, v) * (1 - c)));
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => outOf(A, spin(e)));
};
const euler = (F) => {
  const e = matrixToEuler(Float64Array.from([...F[0], 0, ...F[1], 0, ...F[2], 0, 0, 0, 0, 1]));
  return e.rotation;
};
/** The turn b written so that every angle is the short way round from a. */
const near = (a, b) => b.map((x, i) => x - 360 * Math.round((x - a[i]) / 360));

// ---------------------------------------------------------------------------
// animation

const scroll = (attr, values, times) =>
  `<animate attr="${attr}" values="${values.map((x) => v3(x, attr === 'rotation' ? 1 : 3)).join(';')}" keyTimes="${times.map((t) => n(t, 3)).join(',')}" smooth="true" timeline="scroll"/>`;
/** Holds a until t0, reaches b at t1 and stays. */
const turn = (attr, a, b, t0, t1) => scroll(attr, [a, a, b, b], [0, t0, t1, 1]);
const sway = (amount, dur, begin = 0) =>
  `<animate attr="rotation" values="0,0,0;${v3(amount)};0,0,0;${v3(mul(amount, -1))};0,0,0" dur="${dur}s" begin="${n(begin)}s" smooth="true"/>`;

// ---------------------------------------------------------------------------
// the two poses, as curves

const TORSO = 4.3;
const NECK = 4.7;
const UP = TORSO + NECK;
const TAIL = 12.6;

const polar = (deg, r, x = 0) => [x, Math.sin(deg * rad) * r, Math.cos(deg * rad) * r];
function polarCurve(from, to, r, x = () => 0) {
  const pts = [];
  for (let i = 0; i <= 80; i++) {
    const t = i / 80;
    pts.push(polar(mix(from, to, t), r(t), x(t)));
  }
  return pts;
}
const smooth = (pts) => {
  const f = catmullRom(pts.flat(), false, 24);
  const out = [];
  for (let i = 0; i < f.length; i += 3) out.push([f[i], f[i + 1], f[i + 2]]);
  return out;
};
/** Point at distance s along a curve; past the end it goes straight on. */
function walker(pts) {
  const L = [0];
  for (let i = 1; i < pts.length; i++) L.push(L[i - 1] + len(sub(pts[i], pts[i - 1])));
  return (s) => {
    let i = 1;
    while (i < pts.length - 1 && L[i] < s) i++;
    const t = (s - L[i - 1]) / (L[i] - L[i - 1]);
    return add(pts[i - 1], mul(sub(pts[i], pts[i - 1]), t));
  };
}

const asleep = {
  up: walker(polarCurve(240, -22, (t) => mix(2.3, 1.85, t))),
  // outside the neck and head all the way round
  tail: walker(polarCurve(240, 470, (t) => 2.3 + 1.25 * Math.min(1, t / 0.34) ** 0.75 + 0.1 * t)),
};
/** On the way: the tail has swung out to her side, clear of the space the neck rises through. */
const swung = { tail: walker(polarCurve(240, 400, (t) => 2.3 + 2.4 * t, (t) => -4.6 * t ** 0.8)) };
const awake = {
  up: walker(smooth([[0, -1.7, -0.55], [0, -0.5, -0.95], [0, 0.9, -0.75], [0, 2.1, -0.4], [0.25, 3.2, -0.75], [0.55, 4.3, -0.65], [0.5, 4.95, 0.15], [0.25, 4.75, 1.05], [0.1, 4.3, 1.6]])),
  tail: walker(smooth([[0, -1.7, -0.55], [-0.15, -2.9, -0.55], [-1.0, -4.1, -0.7], [-2.7, -4.5, -0.6], [-4.3, -3.7, -0.1], [-4.75, -2.1, 0.35], [-3.8, -0.95, 0.5], [-2.7, -1.45, 0.4], [-2.75, -2.45, 0.3], [-3.5, -2.6, 0.25], [-3.65, -2.1, 0.2]])),
};

/** Body radius: along torso and neck, and along the tail. */
const table = (rows) => (s) => {
  let i = 1;
  while (i < rows.length - 1 && rows[i][0] < s) i++;
  const [a, ra] = rows[i - 1], [b, rb] = rows[i];
  const t = Math.min(1, Math.max(0, (s - a) / (b - a)));
  return mix(ra, rb, t * t * (3 - 2 * t));
};
const upRadius = table([[0, 0.6], [1.4, 0.62], [3.1, 0.82], [4.6, 0.55], [6.4, 0.38], [UP, 0.33]]);
const tailRadius = table([[0, 0.6], [2.5, 0.52], [7, 0.3], [TAIL, 0.07]]);

/** Joint positions along s, closer together where the body is thin. */
function stations(total, radius, rings) {
  const s = [0];
  while (s.at(-1) < total - 0.12 * rings) s.push(Math.min(total, s.at(-1) + rings * Math.max(0.15, radius(s.at(-1)) * 0.52)));
  return s;
}

/** Frames of a chain in one pose. The back faces away from the coil, or is carried along. */
function poseFrames(at, s, back) {
  const F = [];
  for (let i = 0; i < s.length - 1; i++) {
    const p = at(s[i]);
    F.push(frame(sub(at(s[i + 1]), p), back ? [0, p[1], p[2]] : i ? F[i - 1][2] : [0, 0, -1]));
  }
  return F;
}

const upS = stations(UP, upRadius, 1);
const tailS = stations(TAIL, tailRadius, 2); // groups nest 64 deep at most, so a tail joint carries two rings
const poses = {
  up: [poseFrames(asleep.up, upS, true), poseFrames(awake.up, upS, false)],
  tail: [poseFrames(asleep.tail, tailS, true), poseFrames(awake.tail, tailS, false), poseFrames(swung.tail, tailS, true)],
};

// When each joint moves, as parts of the scroll
const T_ROOT = [0.2, 0.5];
const upTimes = (s) => [mix(0.2, 0.26, s / UP), mix(0.46, 0.52, s / UP)];
const tailTimes = (s) => [mix(0.07, 0.03, s / TAIL), mix(0.24, 0.2, s / TAIL), mix(0.56, 0.62, s / TAIL)];

// ---------------------------------------------------------------------------
// colours: everything is purple, except the logo

const HIDE = ['#2a0f63', '#35147a', '#431a94', '#5423b0', '#672fcb', '#7c40e0', '#9355ef'];
const materials = [
  ...HIDE.map((c, i) => `<material id="h${i}" color="${c}" roughness=".32" metallic=".15"/>`),
  '<material id="core" color="#240c55" roughness=".5"/>',
  '<material id="belly" color="#c6adf5" roughness=".34"/>',
  '<material id="face" color="#4a1ca3" roughness=".34" metallic=".1"/>',
  '<material id="faceDark" color="#2f1072" roughness=".36"/>',
  '<material id="mouth" color="#1a0638" roughness=".7"/>',
  '<material id="antler" color="#1f0a45" roughness=".22" metallic=".3"/>',
  '<material id="pearl" color="#f3eaff" roughness=".14" emissive="#c9a8ff" emissiveIntensity=".35"/>',
  '<material id="claw" color="#efe4ff" roughness=".25"/>',
  '<material id="rim" color="#32107d" roughness=".45" emissive="#32107d" emissiveIntensity=".25"/>',
  '<material id="petal" color="#6b2bd6" roughness=".5" emissive="#6b2bd6" emissiveIntensity=".25"/>',
  '<material id="silk" color="#a566ff" roughness=".5" emissive="#a566ff" emissiveIntensity=".3"/>',
  '<material id="glow" color="#e2c4ff" roughness=".5" emissive="#d9b4ff" emissiveIntensity=".4"/>',
  '<material id="white" color="#fbf7ff" roughness=".08"/>',
  '<material id="iris" color="#8a3dff" roughness=".1" emissive="#7a2cff" emissiveIntensity=".5"/>',
  '<material id="pupil" color="#12032b" roughness=".05"/>',
  '<material id="spark" color="#ffffff" unlit="true"/>',
];

// ---------------------------------------------------------------------------
// parts used more than once

/**
 * A thin domed blade in bands of colour. Neighbouring bands share their edge vertices, so the
 * colours meet exactly: nothing lies on top of anything else, and nothing can flicker.
 * @param {string[]} colours materials from the outside in
 * @param {(t: number, u: number) => number[]} at the front surface, u from -1 to 1 across
 * @param {(t: number, band: number) => number} edge how far out (0 to 1) a band starts at t
 * @param {number[]} rows
 */
function blade(colours, at, edge, rows) {
  return colours.map((m, band) => {
    const index = new Map(), points = [], triangles = [];
    const vertex = (p) => {
      const k = v3(p, 4);
      if (!index.has(k)) { index.set(k, points.length); points.push(k); }
      return index.get(k);
    };
    const inner = band === colours.length - 1 ? () => 0 : (t) => edge(t, band + 1);
    for (let i = 0; i + 1 < rows.length; i++) for (const side of [-1, 1]) for (const face of [1, -1]) {
      const [t0, t1] = [rows[i], rows[i + 1]];
      const q = [[t0, inner(t0)], [t0, edge(t0, band)], [t1, edge(t1, band)], [t1, inner(t1)]]
        .map(([t, u]) => { const [x, y, z] = at(t, side * u); return vertex([x, y, z * face]); });
      if (side * face < 0) q.reverse();
      for (const tri of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) if (new Set(tri).size === 3) triangles.push(tri.join(' '));
    }
    return triangles.length ? `<mesh m="${m}" smooth="50" positions="${points.join(' ')}" indices="${triangles.join(' ')}"/>` : '';
  }).join('');
}
const cubic = (a, b, c, d, t) => a.map((_, k) => a[k] * (1 - t) ** 3 + 3 * b[k] * t * (1 - t) ** 2 + 3 * c[k] * t * t * (1 - t) + d[k] * t ** 3);

const BANDS = ['rim', 'petal', 'silk', 'glow'];
function petal() {
  // half the width of the outline at height y
  const side = Array.from({ length: 201 }, (_, i) => (i <= 100
    ? cubic([0, 0], [0.35, 0.12], [1.05, 0.36], [1, 0.62], i / 100)
    : cubic([1, 0.62], [0.95, 0.8], [0.4, 0.92], [0, 1], i / 100 - 1)));
  const width = (y) => {
    if (y <= 0 || y >= 1) return 0;
    const i = side.findIndex((q) => q[1] >= y), [a, b] = [side[i - 1], side[i]];
    return mix(a[0], b[0], (y - a[1]) / (b[1] - a[1]));
  };
  const W = 0.13;
  const spans = [[1, 0, 1], [0.8, 0.05, 0.955], [0.52, 0.15, 0.9], [0.25, 0.28, 0.83]];
  const edge = (y, b) => {
    const [w, y0, y1] = spans[b];
    return b === 0 ? 1 : width(y) ? Math.min(0.97, (w * width((y - y0) / (y1 - y0))) / width(y)) : 0;
  };
  const rows = [...new Set([...Array.from({ length: 21 }, (_, i) => i / 20), ...spans.flatMap(([, a, b]) => [a, b]), 0.025, 0.975, 0.93])].sort((a, b) => a - b);
  return `<group id="petal1">${blade(BANDS, (y, u) => [u * W * width(y), y, 0.034 * width(y) * (1 - u * u)], edge, rows)}
      <sphere r=".018" p="0,.72,0" sc="1,1.5,2.4" m="pearl"/>
    </group>`;
}
function fin() {
  const L = (t) => cubic([-0.5, 0], [-0.35, 0.5], [0.1, 0.85], [0.85, 1.25], t);
  const R = (t) => cubic([0.5, 0], [0.52, 0.4], [0.6, 0.85], [0.85, 1.25], t);
  const at = (t, u) => { const [a, b] = [L(t), R(t)], k = (u + 1) / 2; return [mix(a[0], b[0], k), mix(a[1], b[1], k), 0.06 * (1 - u * u) * (1 - 0.8 * t)]; };
  const edge = (t, b) => (b ? 0.68 * Math.max(0, 1 - (t / 0.8) ** 3) : 1);
  return `<group id="fin">${blade(['rim', 'silk'], at, edge, [0, 0.2, 0.4, 0.55, 0.68, 0.75, 0.8, 0.9, 1])}</group>`;
}

// Scales stop where the belly starts, and the plates stand clear of the body under them.
const ring = (id, count) => `<group id="${id}">
      <sphere r=".86" m="core"/>
      <repeat count="${count}" step="rotateY(22)" t="rotateY(${-11 * (count - 1)})"><use ref="scale"/></repeat>
      <sphere r="1" p="0,.08,-.86" sc=".74,.5,.2" rot="-20,0,0" m="belly"/>
    </group>`;

const parts = `
    <extrude id="scaleShape" d="M0,-.62 C.24,-.5 .34,-.1 .27,.28 C.18,.66 .06,.86 0,1 C-.06,.86 -.18,.66 -.27,.28 C-.34,-.1 -.24,-.5 0,-.62Z" depth=".08" bevel=".04" bevelSegments="2"/>
    <group id="scale"><use ref="scaleShape" p="0,0,.86" rot="17,0,0"/></group>
    ${ring('ringA', 11)}
    ${ring('ringB', 10)}
    ${fin()}
    ${petal()}
    <group id="finger">
      <sweep along="0,0,0 .02,.2,.03 0,.4,.14" smooth="true" r=".075" taper=".7"/>
      <sphere r=".062" p="0,.4,.14"/>
      <sweep along="0,.4,.14 -.01,.52,.27 -.01,.55,.42" smooth="true" r=".056" taper=".75"/>
      <sweep along="-.01,.54,.38 -.01,.57,.52 -.01,.5,.66" smooth="true" r=".05" taper=".05" m="claw"/>
    </group>
`;

// ---------------------------------------------------------------------------
// her head: +X forward, +Y up, +Z to her left

/** Scales over the head, small at the nose, lying back towards the neck. */
const SKULL = [[[-0.02, 0.08, 0], [0.56, 0.43, 0.46]], [[0.5, 0.03, 0], [0.52, 0.29, 0.33]], [[0.92, 0, 0], [0.36, 0.19, 0.21]], [[1.14, 0.05, 0], [0.16, 0.125, 0.165]]];
function headScales() {
  // the farthest skin from the axis at x, in direction a (0 = up)
  const skin = (x, a) => {
    const d = [0, Math.cos(a), Math.sin(a)];
    let best = 0;
    for (const [c, r] of SKULL) {
      const q = 1 - ((x - c[0]) / r[0]) ** 2;
      if (q <= 0) continue;
      // ray from (x, .03, 0) along d into the ellipse of this slice
      const oy = 0.03 - c[1];
      const A = (d[1] / r[1]) ** 2 + (d[2] / r[2]) ** 2, B = (oy * d[1]) / r[1] ** 2, C = (oy / r[1]) ** 2 - q;
      const D = B * B - A * C;
      if (D > 0) best = Math.max(best, (-B + Math.sqrt(D)) / A);
    }
    return [x, 0.03 + d[1] * best, d[2] * best];
  };
  // three neat rows from the brow to the nape, each scale tucked under the one in front; the face is smooth
  const out = [];
  for (let i = 0; i < 6; i++) for (const side of [-1, 1, 0]) {
    const x = 0.2 - i * 0.125 - (side ? 0.06 : 0);
    const size = (side ? 0.17 : 0.2) + i * 0.012;
    const a = side * 0.42;
    const p = skin(x, a);
    const e = 0.03;
    const N = unit(cross(sub(skin(x - e, a), skin(x + e, a)), sub(skin(x, a + e), skin(x, a - e))));
    const out1 = dot(N, sub(p, [x, 0.03, 0])) < 0 ? mul(N, -1) : N;
    const back = unit(sub([-1, 0, 0], mul(out1, -out1[0])));
    out.push(`<use ref="scaleShape" p="${v3(add(p, mul(out1, side ? 0.0 : 0.02)), 3)}" rot="${v3(euler(frame(add(back, mul(out1, 0.24)), out1)), 0)}" sc="${n(size)}" m="h${side ? 3 : 5}"/>`);
  }
  return out.join('');
}

const both = (f) => [1, -1].map(f).join('\n');
function head() {
  // Nested shells with room between them: white .2, iris .212, pupil .225, lid .245 to .262
  const cap = (r0, r1, deg) => {
    const p = (r, a) => `${n(r * Math.sin(a * rad), 4)},${n(r * Math.cos(a * rad), 4)}`;
    const arc = (r, from, to) => Array.from({ length: 13 }, (_, i) => p(r, mix(from, to, i / 12))).join(' L');
    return r0 ? `M${arc(r1, 0, deg)} L${arc(r0, deg, 0)}Z` : `M${arc(r1, 0, deg)} L0,${p(r1, deg).split(',')[1]}Z`;
  };
  const eye = (z) => `<group p=".38,.21,${n(z * 0.32)}" rot="0,${z * 48},0">
        <sphere r=".2" m="white"/>
        <revolve d="${cap(0.206, 0.226, 88)}" rot="${z * -90},0,0" m="face"/>
        <group rot="${z * 90},0,0">
          <revolve d="${cap(0, 0.212, 46)}" m="iris"/>
          <revolve d="${cap(0, 0.225, 30)}" sc=".42,1,1.1" m="pupil"/>
          <sphere r=".026" p=".055,.222,${n(z * -0.07)}" m="spark"/>
        </group>
        <group>${turn('rotation', [z * 4, 0, 0], [z * -136, 0, 0], 0.36, 0.46)}<revolve d="${cap(0.25, 0.274, 92)}" rot="${z * 90},0,0" m="face"/></group>
      </group>`;
  const antler = (z) => {
    const P = (x, y, w) => v3([x, y, z * w]);
    return `<sweep along="${P(-0.06, 0.34, 0.2)} ${P(-0.45, 0.85, 0.42)} ${P(-0.65, 1.45, 0.85)} ${P(-0.5, 2.05, 1.12)} ${P(-0.15, 2.5, 1.15)}" smooth="true" r=".115" taper=".16" segments="7"/>
      <sweep along="${P(-0.42, 0.8, 0.4)} ${P(-0.12, 1.12, 0.62)} ${P(0.1, 1.5, 0.66)}" smooth="true" r=".07" taper=".15" segments="7"/>
      <sweep along="${P(-0.64, 1.36, 0.8)} ${P(-0.98, 1.72, 1.02)} ${P(-1.05, 2.2, 1.2)}" smooth="true" r=".066" taper=".15" segments="7"/>
      <sweep along="${P(-0.56, 1.88, 1.06)} ${P(-0.42, 2.2, 1.4)} ${P(-0.32, 2.5, 1.62)}" smooth="true" r=".05" taper=".15" segments="7"/>
      ${[[-0.15, 2.5, 1.15, 0.065], [0.1, 1.5, 0.66, 0.055], [-1.05, 2.2, 1.2, 0.055], [-0.32, 2.5, 1.62, 0.05]].map(([x, y, w, r]) => `<sphere r="${n(r, 3)}" p="${P(x, y, w)}" m="pearl"/>`).join('')}`;
  };
  // a hand fan behind each cheek, shut while she sleeps
  const frill = (z) => {
    const F = frame([-0.94, 0.25, z * 0.35], [0.3, 0.1, z]);
    return `<group name="frill" p="${v3([-0.2, 0.08, z * 0.42])}" rot="${v3(euler(F), 1)}">${[0, 1, 2, 3, 4].map((i) => {
      const L = [0.95, 1.25, 1.4, 1.2, 0.9][i];
      return `<group p="0,0,${n(0.09 * i)}">${turn('rotation', [0, 0, z * (6 - 3 * i)], [0, 0, z * (62 - 31 * i)], 0.38 + i * 0.012, 0.52 + i * 0.012)}${`<use ref="petal1" sc="${n(L * 1.5)},${n(L)},.8"/>`}</group>`;
    }).join('')}</group>`;
  };
  return `<group m="face">
      <sphere r="1" p="-.02,.08,0" sc=".56,.43,.46"/>
      <sphere r="1" p=".5,.03,0" sc=".52,.29,.33"/>
      <sphere r="1" p=".92,0,0" sc=".36,.19,.21"/>
      <sphere r="1" p="1.14,.05,0" sc=".16,.125,.165"/>
      <sphere r="1" p=".42,-.16,0" sc=".72,.1,.29" m="mouth"/>
      <group name="jaw" m="belly"><sphere r="1" p=".4,-.24,0" sc=".72,.15,.27"/><sphere r="1" p=".92,-.19,0" sc=".26,.09,.16"/><sphere r="1" p="-.1,-.2,0" sc=".36,.26,.36"/></group>
      ${headScales()}
${both((z) => `      ${eye(z)}
      <sphere r=".04" p="${v3([1.22, 0.13, z * 0.085])}" sc="1.2,.7,.8" m="mouth"/>
      <cone r=".032" h=".15" p="${v3([0.98, -0.2, z * 0.2])}" rot="180,0,0" m="claw"/>
      <sweep along="${v3([-0.18, -0.06, z * 0.4])} ${v3([0.25, -0.13, z * 0.34])} ${v3([0.7, -0.15, z * 0.31])} ${v3([1.05, -0.09, z * 0.21])}" smooth="true" r=".035" taper=".5" m="faceDark"/>
      <group name="antler" m="antler" p="-.06,.4,0">${turn('scale', [0.24, 0.24, 0.24], [1, 1, 1], 0.28, 0.54)}<group p=".1,-.4,0">${antler(z)}</group></group>
      <group name="whisker" p="${v3([1.02, -0.02, z * 0.22])}">${sway([0, z * 7, 5], 6, 0.4)}<sweep along="${[[0, 0, -0.05], [0.2, 0.02, 0.2], [0.12, -0.2, 0.5], [-0.3, -0.42, 0.72], [-0.85, -0.3, 0.95], [-1.15, 0.08, 1.05], [-1.0, 0.36, 1.0], [-0.78, 0.26, 0.95], [-0.84, 0.12, 0.93]].map(([x, y, w]) => v3([x, y, w * z])).join(' ')}" smooth="true" r=".026" taper=".1" m="h6"/></group>
      ${frill(z)}`)}
    </group>`;
}

// ---------------------------------------------------------------------------
// attachments: wings, arms and logo hang from the chest joint

const iChest = upS.findIndex((s) => s > 2.95);
const chest = [0, 1].map((k) => ({ F: poses.up[k][iChest], p: jointAt(k, iChest) }));

/** World position of an up-chain joint in a pose, from the frames, as the file will place it. */
function jointAt(k, i) {
  let p = (k ? awake : asleep).up(0);
  for (let j = 0; j < i; j++) p = add(p, mul(poses.up[k][j][1], upS[j + 1] - upS[j]));
  return p;
}
const local = (k, w) => into(chest[k].F, sub(w, chest[k].p));

// the logo: in the middle of the coil, then held out in front of her
const LOGO = [[0, 0.02, 0.05], [0, 0.72, 1.75]];
const LOGO_SCALE = [0.3, 0.62];
const logoSource = fs.readFileSync(path.join(ROOT, 'docs/public/es3d-logo.es3d'), 'utf8');
const letters = [...logoSource.matchAll(/<extrude[\s\S]*?\/>/g)].map((m) => m[0].replace(/\s+/g, ' '));

function logo() {
  const face = (k) => euler(relative(chest[k].F, frame(k ? [0, 0.985, -0.17] : [0, 1, 0], [0, 0, 1])));
  const a = face(0), b = near(a, face(1));
  return `<group id="logo" name="logo" p="${v3(local(0, LOGO[0]))}">${turn('position', local(0, LOGO[0]), local(1, LOGO[1]), 0.4, 0.74)}${turn('rotation', a, b, 0.12, 0.6)}${turn('scale', [LOGO_SCALE[0], LOGO_SCALE[0], LOGO_SCALE[0]], [LOGO_SCALE[1], LOGO_SCALE[1], LOGO_SCALE[1]], 0.5, 0.8)}
      <group>${sway([1.5, 0, 3.2], 5)}<group p="0,0,-.11">${letters.join('')}</group></group>
    </group>`;
}

/** Two bones from a shoulder to a hand, the elbow towards a pole. */
function arm(x) {
  const L1 = 1.28, L2 = 1.3;
  const pose = (k) => {
    const S = k ? [x * 0.66, 1.72, 0.12] : add(chest[0].p, outOf(chest[0].F, into(chest[1].F, sub([x * 0.66, 1.72, 0.12], chest[1].p))));
    const H = k ? [x * 1.62, -0.44, 1.5] : [x * 0.7, -0.3, 0.2];
    const pole = k ? [x * 1.3, -0.6, -0.1] : [x * 0.8, 0.2, 0.9];
    const d = sub(H, S);
    const D = Math.min(len(d), (L1 + L2) * 0.985);
    const c = (L1 * L1 + D * D - L2 * L2) / (2 * L1 * D);
    const u = unit(d);
    const w = unit(sub(pole, mul(u, dot(pole, u))));
    const E = add(S, add(mul(u, L1 * c), mul(w, L1 * Math.sqrt(Math.max(0, 1 - c * c)))));
    const upper = frame(sub(E, S), w);
    const fore = frame(sub(add(S, mul(u, D)), E), w);
    // palms up under the letters, fingers curling round their front; shut over them at first
    const hand = k ? frame([x * -0.5, 0.12, 0.8], [0.0, 1, -0.2]) : frame([x * -0.45, 0.75, 0.3], [x * -1, 0.1, -0.2]);
    return { S, upper, fore, hand };
  };
  const A = pose(0), B = pose(1);
  const pair = (f) => {
    const a = euler(f(A, 0));
    return [a, near(a, euler(f(B, 1)))];
  };
  const [u0, u1] = pair((q, k) => relative(chest[k].F, q.upper));
  const [f0, f1] = pair((q) => relative(q.upper, q.fore));
  const [h0, h1] = pair((q) => relative(q.fore, q.hand));
  const s1 = into(chest[1].F, sub(B.S, chest[1].p));
  const plates = (L, r0, r1, count) => Array.from({ length: count }, (_, i) => {
    const t = (i + 0.4) / count;
    const r = mix(r0, r1, t);
    return `<use ref="ring${i % 2 ? 'B' : 'A'}" p="0,${n(L * t)},0" sc="${n(r, 3)}" m="h${2 + Math.round(t * 2)}"/>`;
  }).join('');
  const T = [0.5, 0.82];
  return `<group name="arm${x > 0 ? 'R' : 'L'}" p="${v3(s1)}">${turn('rotation', u0, u1, ...T)}
      <sphere r=".36" sc="1,1.15,1" m="h2"/>
      ${plates(L1, 0.3, 0.2, 9)}
      <group p="0,${L1},0">${turn('rotation', f0, f1, ...T)}
        <sphere r=".215" m="h3"/><sweep along="0,0,-.02 0,-.12,.3 0,-.3,.5" smooth="true" r=".1" taper=".05" m="claw"/>
        ${plates(L2, 0.2, 0.13, 11)}
        <group name="hand${x > 0 ? 'R' : 'L'}" p="0,${L2},0" sc="1.3" m="h4">${turn('rotation', h0, h1, 0.58, 0.86)}
          <sphere r=".17" p="0,.08,0" sc="1.2,1.15,.7"/>
          ${[-0.14, -0.045, 0.05, 0.14].map((fx, i) => `<use ref="finger" p="${n(fx)},.16,0" rot="0,0,${n(-fx * 130)}" sc="${[0.86, 1, 0.98, 0.84][i]}"/>`).join('')}
          <use ref="finger" p="${n(x * 0.15)},.02,.02" rot="0,0,${-x * 68}" sc=".75"/>
        </group>
      </group>
    </group>`;
}

/** A wing is a hand fan: petals on one hub, stacked while shut. */
function wing(x) {
  const BLADES = 10;
  const STEP = 0.1; // each petal turns in a plane of its own
  const root1 = [x * 0.5, 1.95, -1.0];
  const hub1 = [x * 1.45, 2.7, -1.6];
  const shutAt = (i) => mix(128, 174, i / (BLADES - 1));
  /** The frame with normal Z in which the shut fan points along d. */
  const pointing = (d, Z) => {
    const F = frame(d, Z);
    const a = -x * -151 * rad;
    return frame(add(mul(F[1], Math.cos(a)), mul(F[0], -Math.sin(a))), Z);
  };
  // Asleep the shut fan lies on her flank. It swings out round the arm, then behind her, then opens.
  const Fs = pointing([0, -0.45, 0.9], [-x, 0, 0]);
  const Fm = pointing([x * 0.75, -0.66, 0], [-x * 0.7, 0, 0.7]);
  const Fa = frame([0, 1, 0.1], [x * -0.3, -0.1, 1]);
  // One bone from the shoulder to the fan; the fan turns on its end, so the two never part.
  const root = into(chest[1].F, sub(root1, chest[1].p));
  const rootShut = add(chest[0].p, outOf(chest[0].F, root));
  const L0 = len(sub(hub1, root1));
  const B = [
    frame(sub([x * 1.5, 1.2, -1.7], rootShut), [x, 0, 0]),
    frame(sub([x * 1.9, 2.1, -1.6], root1), [x, 0, 0]),
    frame(sub(hub1, root1), [x, 0, 0]),
  ];
  // Euler angles blended straight would swing wide through her arms, so the turn is sampled on the shortest arc.
  const keyed = (rel) => {
    const values = [euler(rel[0])], times = [0];
    const push = (e, t) => { values.push(near(values.at(-1), e)); times.push(t); };
    push(euler(rel[0]), 0.42);
    [[0, 0.42, 0.53], [1, 0.53, 0.64]].forEach(([k, t0, t1]) => {
      for (let i = 1; i <= 8; i++) push(euler(between(rel[k], rel[k + 1], i / 8)), mix(t0, t1, i / 8));
    });
    push(values.at(-1), 1);
    return `<animate attr="rotation" values="${values.map((e) => v3(e, 1)).join(';')}" keyTimes="${times.map((t) => n(t, 4)).join(',')}" timeline="scroll"/>`;
  };
  const bone = [0, 1, 2].map((k) => relative(chest[k ? 1 : 0].F, B[k]));
  const fan = [Fs, Fm, Fa].map((F, k) => relative(B[k], F));
  const blades = Array.from({ length: BLADES }, (_, i) => {
    const t = i / (BLADES - 1);
    const L = 3.1 + 2.7 * Math.sin(Math.PI * (0.18 + 0.62 * (1 - t))) ** 1.3;
    const w = mix(1.18, 1.5, t);
    return `<group p="0,0,${n(-STEP * i)}">${turn('rotation', [0, 0, -x * shutAt(i)], [0, 0, -x * mix(6, 140, t ** 0.92)], 0.56 + 0.008 * (BLADES - i), 0.72 + 0.008 * (BLADES - i))}<use ref="petal1" sc="${n(L * w)},${n(L)},1"/></group>`;
  }).join('\n        ');
  return `<group p="${v3(root)}">${keyed(bone)}
      <sweep along="0,-.2,0 0,${n(L0 * 0.5)},-.1 0,${n(L0)},0" smooth="true" r=".2" taper=".55" m="h3"/>
      <group name="wing${x > 0 ? 'R' : 'L'}" p="0,${n(L0)},0">${keyed(fan)}
      <group>${sway([1.6, x * 2.2, 0], 7)}
        <group>${turn('scale', [0.6, 0.6, 0.6], [1, 1, 1], 0.5, 0.74)}
        <sphere r=".17" p="0,0,-.45" sc="1,1,3.4" m="pearl"/>
        ${blades}
        </group>
      </group>
  </group>
    </group>`;
}

// ---------------------------------------------------------------------------
// the chains

/** Nested joints; `extra(i)` adds what hangs from joint i. */
function chain(kind, s, radius, times, extra) {
  const [A, B] = poses[kind];
  const tail = kind === 'tail';
  const total = s.at(-1);
  let open = '', close = '';
  for (let i = 0; i < s.length - 1; i++) {
    const prev = (k) => (i ? poses[kind][k][i - 1] : poses.up[k][0]);
    const a = euler(relative(prev(0), A[i]));
    const b = near(a, euler(relative(prev(1), B[i])));
    const mid = (s[i] + s[i + 1]) / 2;
    const up = i ? `p="0,${n(s[i] - s[i - 1], 3)},0"` : '';
    const u = mid / total;
    const [t0, t1, t2] = times(mid);
    const side = tail && near(a, euler(relative(i ? poses.tail[2][i - 1] : poses.up[0][0], poses.tail[2][i])));
    open += `<group ${up}>${tail ? scroll('rotation', [a, a, side, near(side, b), near(side, b)], [0, t0, t1, t2, 1]) : turn('rotation', a, b, t0, t1)}`;
    close += '</group>';
    // a slow wave runs down her on the clock
    if (i % 7 === 3) {
      open += `<group>${sway(tail ? [0, 0, 1.6 + 3.4 * u] : [1.1, 0, 1.3], tail ? 8 : 6, tail ? u * 3 : 0)}`;
      close += '</group>';
    }
    const rings = tail ? 2 : 1;
    for (let k = 0; k < rings; k++) {
      const y = ((k + 0.5) / rings) * (s[i + 1] - s[i]);
      const at = s[i] + y, w = at / total, c = i * rings + k, rr = radius(at);
      // darkest over the hips, paler towards the tip of the tail and up the neck, banded
      const shade = Math.min(6, Math.max(0, Math.round((tail ? 0.6 + 5.6 * w : 0.6 + 3 * w) + (c % 4 === 0 ? 1.4 : 0))));
      // scales lie towards the tail
      open += `<use ref="ring${c % 2 ? 'B' : 'A'}" p="0,${n(y, 3)},0"${tail ? '' : ' rot="0,0,180"'} sc="${n(rr, 3)}" m="h${shade}"/>`;
      const crest = tail ? 0.34 + 0.5 * Math.sin(Math.PI * Math.min(1, w * 1.1)) + (0.5 * Math.max(0, w - 0.72)) / 0.28 : 0.42 + 0.42 * Math.sin(Math.PI * w) + 0.25 * w;
      if (c % 2 === 0 && !(tail && w > 0.95)) open += `<use ref="fin" p="0,${n(y, 3)},${n(rr * 0.86)}" rot="${tail ? '90,90,0' : '90,-90,0'}" sc="${n(crest * 0.72)},${n(crest)},1">${turn('scale', [crest * 0.6, crest * 0.3, 1], [crest * 0.72, crest, 1], ...(tail ? [0.06, 0.3] : [0.3, 0.52]))}</use>`;
    }
    open += extra(i);
    open += '\n';
  }
  return open + close;
}

/** The tail ends in a flower of petals that opens last. */
const tailTip = () =>
  [0, 1, 2, 3, 4, 5]
    .map((i) => `<group name="tailflower" p="0,.1,0" rot="0,${i * 60},0"><group>${turn('rotation', [4, 0, 0], [i % 2 ? 62 : 40, 0, 0], 0.5, 0.78)}<use ref="petal1" sc="${i % 2 ? '1.6,.95,.95' : '1.9,1.25,1.25'}"/></group></group>`)
    .join('');

const lastUp = upS.length - 2;
const headAnim = (() => {
  // the neck's last joint against the way she looks: tucked in, at you, down at the logo, at you again
  const F = [poses.up[0][lastUp], poses.up[1][lastUp]];
  const look = (k, y, z) => euler(relative(F[k], frame(y, z)));
  const s = [-34, 0, 0];
  const you = near(s, look(1, [0.18, -0.12, 1], [0, 1, 0.2]));
  const down = near(you, look(1, [-0.05, -0.92, 0.8], [0, 0.7, 0.9]));
  const soft = near(down, look(1, [0.12, -0.55, 1], [0.12, 1, 0.5]));
  return scroll('rotation', [s, s, you, you, down, down, soft], [0, 0.28, 0.46, 0.62, 0.76, 0.88, 1]);
})();

const mane = [0, 1, 2, 3, 4].map((i) => {
  const z = (i - 2) * 0.13;
  return `<group name="mane" p="-.3,${n(0.36 - Math.abs(z) * 0.5)},${n(z)}" rot="0,${n(z * -110, 0)},${[-8, 6, 16, 6, -8][i]}"><group>${turn('scale', [0.2, 0.2, 0.2], [1, 1, 1], 0.3, 0.56)}<group>${sway([0, 5, 7], 5 + i * 0.4, i * 0.5)}<sweep d="M-.09,0 C-.09,.03 .09,.03 .09,0 C.09,-.03 -.09,-.03 -.09,0Z" along="0,0,0 -.45,.2,.03 -.95,.02,-.05 -1.45,.26,.03 -1.95,.08,-.02 -2.4,.3,0" smooth="true" taper=".04" m="h${[5, 6, 5, 6, 5][i]}"/></group></group></group>`;
}).join('');

const upChain = chain('up', upS, upRadius, upTimes, (i) => {
  if (i === iChest) return `${wing(1)}\n${wing(-1)}\n${arm(1)}\n${arm(-1)}\n${logo()}`;
  if (i === lastUp) return `<group name="head" p="0,${n(upS.at(-1) - upS[lastUp])},0">${headAnim}<group t="rotate(120,1,1,1) scale(1.3)">${head()}${mane}</group></group>`;
  return '';
});
const tailChain = chain('tail', tailS, tailRadius, tailTimes, (i) => (i === tailS.length - 2 ? tailTip() : ''));

// ---------------------------------------------------------------------------
// the camera: one view per paragraph of the page (data-es3d-stop)

const STOPS = [0, 0.2, 0.46, 0.64, 0.84, 1];
const VIEWS = [
  // eye, target, field of view
  [[13, 1.5, 6], [0, 0, 0], 30],
  [[7.9, -1.5, 9.1], [-0.6, -0.1, 1.0], 39],
  [[4.6, 4.7, 8.2], [0.1, 4.1, 1.1], 36],
  [[7.5, 0.5, 19.5], [0, 1.2, 0], 40],
  [[0.6, 2.4, 11.6], [-0.9, 2.15, 0.8], 43],
  [[-2.8, 0.6, 21], [0, 1.25, 0], 38],
];
const cam = (k) => scroll(['position', 'target'][k], VIEWS.map((v) => v[k]), STOPS);

const root = [asleep.up(0), awake.up(0)];
const rootF = [0, 1].map((k) => euler(poses.up[k][0]));

const doc = `<es3d version="1" unit="m">
  <title>Brood</title>
  <desc>A dragon asleep in a spiral. She unfurls as the page scrolls. Written by scripts/make-dragon.mjs.</desc>
  <environment background="#d9cbfb" sky="#f1eaff" ground="#6a45c0" intensity=".55"/>
  <camera position="${v3(VIEWS[0][0])}" target="${v3(VIEWS[0][1])}" fov="${VIEWS[0][2]}" aspect="1.6">
    ${cam(0)}
    ${cam(1)}
    <animate attr="fov" values="${VIEWS.map((v) => v[2]).join(';')}" keyTimes="${STOPS.join(',')}" timeline="scroll"/>
  </camera>
  <controls mode="scroll"/>
  <light name="key" type="directional" direction="-.5,-.8,-.65" color="#fff6ff" intensity="1.25"/>
  <light name="rim" type="directional" direction=".7,-.1,.75" color="#c79bff" intensity="1.1"/>
  <light name="fill" type="directional" direction=".5,.6,-.6" color="#b58cff" intensity=".35"/>

  <defs>
    ${materials.join('\n    ')}
${parts}
  </defs>

  <group name="dragon">
    <group>${sway([0, 1.6, 1.2], 9)}
      <group name="hips" p="${v3(root[0])}">${turn('position', root[0], root[1], ...T_ROOT)}${turn('rotation', rootF[0], near(rootF[0], rootF[1]), ...T_ROOT)}
<group name="body">
${upChain}
</group>
<group name="tail">
${tailChain}
</group>
      </group>
    </group>
  </group>
</es3d>
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, doc);
console.log(`wrote ${path.relative(ROOT, OUT)}: ${(doc.length / 1024).toFixed(1)} kB, ${upS.length - 1} + ${tailS.length - 1} joints`);
