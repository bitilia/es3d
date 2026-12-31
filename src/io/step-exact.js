// STEP solids to procedural ES3D, from their exact geometry (step-brep.js). Each shell
// is written as the most direct ES3D it can be:
//
// 1. one shape: a box (sharp, or with every edge rounded at one radius), an
//    <extrude> (a prism), a <cylinder>, <cone>, <sphere>, <torus> or a <revolve>
//    (a turned part);
// 2. else face by face: a flat face is a <path>; a round face bounded by its own
//    circles and meridians (a fillet, a hole wall) is a <revolve>;
// 3. a face ES3D v1 cannot describe (NURBS, or a round face cut along another
//    curve) is tessellated into a <mesh> and counted in the note.
//
// Coordinates stay in the file's unit and frame; a rotation on the outer group turns a
// Z-up file Y-up.

import { parseSTEP, colourMap, ownerIndex, inheritedColour, productName } from './step.js';
import { readBrep, evalSpline, evalSplineSurface } from './step-brep.js';
import { h, Document, Comment } from '../format/ast.js';
import { serialize } from '../format/serializer.js';
import { formatNumber } from '../format/value-format.js';
import { colorToHex } from '../format/colors.js';
import { matrixToEuler } from '../transform/transform.js';
import * as mat4 from '../math/mat4.js';

const TAU = Math.PI * 2;
const DEG = 180 / Math.PI;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => mul(a, 1 / (len(a) || 1));
const neg = (a) => [-a[0], -a[1], -a[2]];
/** angle in (0, 2π] (a whole turn stays a whole turn) */
const turn = (a) => {
  const m = a - TAU * Math.floor(a / TAU);
  return m <= 1e-12 ? TAU : m;
};

const UNIT = { millimetres: 'mm', centimetres: 'cm', metres: 'm', kilometres: 'km', inch: 'in', inches: 'in', foot: 'ft', feet: 'ft' };

// --- placement ---------------------------------------------------------------------------

/**
 * position and rotation of a frame (X, Y, Z axes at origin), and the frame a
 * reader builds back from the rounded angles, for measuring local coordinates.
 */
function placement(origin, X, Y, Z, fmt) {
  const m = [X[0], X[1], X[2], 0, Y[0], Y[1], Y[2], 0, Z[0], Z[1], Z[2], 0, 0, 0, 0, 1];
  const e = matrixToEuler(m);
  const rot = e.rotation.map((a) => {
    const r = Number(formatNumber(a, 6));
    return r === -180 ? 180 : r === 0 ? 0 : r;
  });
  const R = mat4.fromEulerDeg(mat4.createF64(), rot[0], rot[1], rot[2]);
  const attrs = {};
  if (origin.some((v) => v !== 0)) attrs.position = origin.map(fmt).join(',');
  if (rot.some((v) => v !== 0)) attrs.rotation = rot.map((v) => formatNumber(v)).join(',');
  return { attrs, frame: { o: origin, x: [R[0], R[1], R[2]], y: [R[4], R[5], R[6]], z: [R[8], R[9], R[10]] } };
}

const localOf = (frame) => (p) => {
  const d = sub(p, frame.o);
  return [dot(d, frame.x), dot(d, frame.y)];
};

// --- edges as 2D path data ----------------------------------------------------------------

/** Insert knots until every interior knot is full: the Bézier segments of a polynomial spline. */
function bezierSegments(c) {
  const p = c.degree;
  let P = c.points.map((q) => q.slice());
  let U = c.knots.slice();
  const interior = [...new Set(U.slice(p + 1, U.length - p - 1))];
  for (const t of interior) {
    let mult = U.filter((u) => Math.abs(u - t) < 1e-14).length;
    while (mult < p) {
      const k = U.findIndex((u) => u > t) - 1;
      const Q = [];
      for (let i = 0; i < P.length + 1; i++) {
        if (i <= k - p) Q.push(P[i]);
        else if (i > k) Q.push(P[i - 1]);
        else {
          const a = (t - U[i]) / (U[i + p] - U[i]);
          Q.push(add(mul(P[i - 1], 1 - a), mul(P[i], a)));
        }
      }
      P = Q;
      U.splice(k + 1, 0, t);
      mult++;
    }
  }
  const segs = [];
  for (let i = 0; i + p < P.length; i += p) segs.push(P.slice(i, i + p + 1));
  return segs;
}

const polynomial = (c) => !c.weights || c.weights.every((w) => Math.abs(w - c.weights[0]) < 1e-12 * Math.abs(c.weights[0]));

/** Points along an edge, start to end, for curves without an exact form. */
function sampleEdge(e, n = 24) {
  const c = e.curve;
  if (c.kind === 'line') return [e.start, e.end];
  if (c.kind === 'polyline') return e.forward ? c.points : c.points.slice().reverse();
  if (c.kind === 'circle' || c.kind === 'ellipse') {
    const a = c.kind === 'circle' ? c.radius : c.a;
    const b = c.kind === 'circle' ? c.radius : c.b;
    const f = c.frame;
    const param = (p) => {
      const d = sub(p, f.origin);
      return Math.atan2(dot(d, f.y) / b, dot(d, f.x) / a);
    };
    const t0 = param(e.start);
    const t1 = param(e.end);
    const closed = len(sub(e.start, e.end)) < 1e-9 * (a + b);
    const span = closed ? (e.forward ? TAU : -TAU) : e.forward ? turn(t1 - t0) : -turn(t0 - t1);
    const m = Math.max(n, Math.ceil(Math.abs(span) / (Math.PI / 36)));
    const out = [];
    for (let i = 0; i <= m; i++) {
      const t = t0 + (span * i) / m;
      out.push(add(f.origin, add(mul(f.x, a * Math.cos(t)), mul(f.y, b * Math.sin(t)))));
    }
    out[0] = e.start;
    out[m] = e.end;
    return out;
  }
  if (c.kind === 'bspline') {
    const t0 = c.knots[c.degree];
    const t1 = c.knots[c.knots.length - c.degree - 1];
    const m = Math.max(n, c.points.length * 6);
    const out = [];
    for (let i = 0; i <= m; i++) out.push(evalSpline(c, t0 + ((t1 - t0) * i) / m));
    if (!e.forward) out.reverse();
    out[0] = e.start;
    out[m] = e.end;
    return out;
  }
  return null;
}

/**
 * Path data for one edge of a flat face, from the current point (the edge's
 * start) to its end. `exact` is false when the curve was sampled.
 */
function edgeData(e, frame, L, fmt, tol) {
  const c = e.curve;
  const P = (p) => `${fmt(p[0])},${fmt(p[1])}`;
  const end = L(e.end);
  if (c.kind === 'line') return { d: `L${P(end)}`, exact: true };
  if (c.kind === 'polyline') return { d: (e.forward ? c.points.slice(1) : c.points.slice(0, -1).reverse()).map((p) => `L${P(L(p))}`).join(''), exact: true };
  if ((c.kind === 'circle' || c.kind === 'ellipse') && Math.abs(Math.abs(dot(c.frame.z, frame.z)) - 1) < 1e-9) {
    const a = c.kind === 'circle' ? c.radius : c.a;
    const b = c.kind === 'circle' ? c.radius : c.b;
    const f = c.frame;
    const ccw = e.forward === dot(f.z, frame.z) > 0;
    const param = (p) => {
      const d = sub(p, f.origin);
      return Math.atan2(dot(d, f.y) / b, dot(d, f.x) / a);
    };
    const t0 = param(e.start);
    const rot = c.kind === 'circle' ? 0 : Math.atan2(dot(f.x, frame.y), dot(f.x, frame.x)) * DEG;
    const arc = (to, large) => `A${fmt(a)},${fmt(b)} ${c.kind === 'circle' ? 0 : formatNumber(rot, 6)} ${large ? 1 : 0},${ccw ? 1 : 0} ${P(to)}`;
    if (len(sub(e.start, e.end)) <= tol) {
      // a whole circle: two half turns
      const tm = t0 + Math.PI;
      const mid = add(f.origin, add(mul(f.x, a * Math.cos(tm)), mul(f.y, b * Math.sin(tm))));
      return { d: arc(L(mid), false) + arc(end, false), exact: true };
    }
    const t1 = param(e.end);
    const span = ccw === (dot(f.z, frame.z) > 0) ? turn(t1 - t0) : turn(t0 - t1);
    return { d: arc(end, span > Math.PI + 1e-12), exact: true };
  }
  if (c.kind === 'bspline' && polynomial(c) && c.degree <= 3) {
    let segs = bezierSegments(c);
    if (!e.forward) segs = segs.reverse().map((s) => s.slice().reverse());
    const cmd = c.degree === 1 ? 'L' : c.degree === 2 ? 'Q' : 'C';
    return { d: segs.map((s) => cmd + s.slice(1).map((p) => P(L(p))).join(' ')).join(''), exact: true };
  }
  const pts = sampleEdge(e);
  if (!pts) return null;
  return { d: pts.slice(1).map((p) => `L${P(L(p))}`).join(''), exact: false };
}

/** A flat face as a <path> in its plane. */
function planarFace(face, fmt, tol) {
  const s = face.surface.frame;
  const z = face.sense ? s.z : neg(s.z);
  const { attrs, frame } = placement(s.origin, s.x, cross(z, s.x), z, fmt);
  const L = localOf(frame);
  const subpaths = [];
  let exact = true;
  for (const loop of face.loops) {
    if (!loop.edges.length) continue;
    let d = `M${fmt(L(loop.edges[0].start)[0])},${fmt(L(loop.edges[0].start)[1])}`;
    for (const e of loop.edges) {
      const seg = edgeData(e, frame, L, fmt, tol);
      if (!seg) return null;
      d += seg.d;
      exact = exact && seg.exact;
    }
    subpaths.push(`${d}Z`);
  }
  if (!subpaths.length) return null;
  attrs.d = subpaths.join(' ');
  if (subpaths.length > 1) attrs.fillRule = 'evenodd';
  return { el: h('path', attrs), exact };
}

// --- faces of revolution ---------------------------------------------------------------------

/** Where a point is on a surface of revolution: azimuth u, and v (height, or latitude on spheres and tori). */
function revolutionCoords(s) {
  const f = s.frame;
  return (p) => {
    const d = sub(p, f.origin);
    const hgt = dot(d, f.z);
    const x = dot(d, f.x);
    const y = dot(d, f.y);
    const rho = Math.hypot(x, y);
    const u = Math.atan2(y, x);
    if (s.kind === 'sphere') return { u, v: Math.atan2(hgt, rho), rho, h: hgt };
    if (s.kind === 'torus') return { u, v: Math.atan2(hgt, rho - s.major), rho, h: hgt };
    return { u, v: hgt, rho, h: hgt };
  };
}

/** A point along an edge at fraction t (0 start, 1 end). */
function edgeAt(e, t) {
  const pts = sampleEdge(e, 8);
  if (!pts) return null;
  const x = t * (pts.length - 1);
  const i = Math.min(pts.length - 2, Math.floor(x));
  const f = x - i;
  return add(mul(pts[i], 1 - f), mul(pts[i + 1], f));
}

/** The CCW interval from a to b that holds probe: [start, span]. */
function intervalHolding(a, b, probe) {
  const s1 = turn(b - a);
  return turn(probe - a) < s1 ? [a, s1] : [b, turn(a - b)];
}

const sameAzimuth = (a, b) => Math.abs(Math.sin(a - b)) < 1e-7 && Math.cos(a - b) > 0;
/** The different values of a list, to nine decimals. */
const distinct = (values) => [...new Set(values.map((v) => Number(v.toFixed(9))))];

/** Whether an edge runs along a circle about the axis of the face's surface. */
function isParallel(c, f, at, tol) {
  return c.kind === 'circle' && Math.abs(Math.abs(dot(c.frame.z, f.z)) - 1) < 1e-7 && at(c.frame.origin).rho <= tol * 10;
}

/** Whether an edge from a to b through m stays at one azimuth, on a curve the surface has there. */
function isMeridian(c, s, a, b, m, onAxis) {
  const line = c.kind === 'line' && (s.kind === 'cylinder' || s.kind === 'cone');
  const arc = c.kind === 'circle' && (s.kind === 'sphere' || s.kind === 'torus') && Math.abs(dot(c.frame.z, s.frame.z)) < 1e-7;
  if (!line && !arc) return false;
  return (onAxis(a) || onAxis(b) || sameAzimuth(a.u, b.u)) && (onAxis(m) || sameAzimuth(m.u, (onAxis(a) ? b : a).u));
}

/**
 * The bounds of a face sorted into parallels, meridians and poles, with
 * whether it closes on itself around the axis (seamU) and across it (seamV).
 * Null when an edge runs any other way.
 */
function revolutionBounds(face, at, tol) {
  const s = face.surface;
  const f = s.frame;
  const bounds = { parallels: [], meridians: [], poles: [], seamU: false, seamV: false };
  const { parallels, meridians, poles } = bounds;
  const circles = new Set();
  const onAxis = (p) => p.rho <= tol * 10;
  for (const loop of face.loops) {
    if (loop.vertex) poles.push(at(loop.vertex));
    for (const e of loop.edges) {
      const c = e.curve;
      const closed = len(sub(e.start, e.end)) <= tol;
      if (closed && c.kind === 'line') continue;
      if (isParallel(c, f, at, tol)) {
        const ccw = e.forward === dot(c.frame.z, f.z) > 0;
        const u0 = at(e.start).u;
        const u1 = at(e.end).u;
        const open = ccw ? [u0, turn(u1 - u0)] : [u1, turn(u0 - u1)];
        parallels.push({ e, v: at(edgeAt(e, 0.5)).v, closed, interval: closed ? null : open });
        const key = `${c.frame.origin.map((x) => x.toFixed(9))}:${c.radius.toFixed(9)}`;
        if (c.seam || (circles.has(key) && closed)) bounds.seamV = true;
        circles.add(key);
        continue;
      }
      const a = at(e.start);
      const b = at(e.end);
      const m = at(edgeAt(e, 0.5));
      if (!isMeridian(c, s, a, b, m, onAxis)) return null;
      meridians.push({ e, u: onAxis(a) ? b.u : a.u, a, b, m });
      if (c.seam) bounds.seamU = true;
    }
  }
  // two meridians at one azimuth walked both ways are the seam of a whole turn
  if (meridians.some((m, i) => meridians.slice(i + 1).some((o) => sameAzimuth(m.u, o.u)))) bounds.seamU = true;
  return bounds;
}

/** The azimuths a face covers as [start, span], or null when its bounds do not say. */
function azimuthRange(face, { parallels, meridians, seamU }, at) {
  const whole = [0, TAU];
  if (seamU || parallels.some((p) => p.closed)) return whole;
  if (parallels.length) return parallels.reduce((best, p) => (p.interval[1] > best[1] ? p.interval : best), parallels[0].interval);
  if (meridians.length < 2) return whole;
  const us = distinct(meridians.map((m) => m.u));
  const probe = us.length === 2 ? interiorProbe(face, meridians[0].e, at) : null;
  return probe && intervalHolding(us[0], us[1], probe.u);
}

/** The latitudes a face of a torus covers as [start, span], or null. */
function torusLatitudes(face, { parallels, meridians, seamV }, at) {
  const arcs = meridians.filter((m) => !m.e.curve.seam);
  if (seamV || (!arcs.length && parallels.length < 2)) return [-Math.PI, TAU];
  if (arcs.length) return intervalHolding(arcs[0].a.v, arcs[0].b.v, arcs[0].m.v);
  const vs = distinct(parallels.map((p) => p.v));
  const probe = vs.length === 2 ? interiorProbe(face, parallels[0].e, at) : null;
  return probe && intervalHolding(vs[0], vs[1], probe.v);
}

/** The lowest and highest v among the bounds: heights on cylinders and cones, latitudes on spheres. */
function heightRange(kind, { parallels, meridians, poles }, tol) {
  const vs = [...parallels.map((p) => p.v), ...meridians.flatMap((m) => [m.a.v, m.b.v]), ...poles.map((p) => p.v)];
  if (kind === 'sphere' && !vs.length) vs.push(-Math.PI / 2, Math.PI / 2);
  if (kind === 'sphere' && poles.length === 1 && !parallels.length && !meridians.length) vs.push(-poles[0].v);
  if (vs.length < 2) return null;
  const range = [Math.min(...vs), Math.max(...vs)];
  return range[1] - range[0] <= tol ? null : range;
}

/**
 * A face of a cylinder, cone, sphere or torus bounded only along its own
 * circles (parallels) and meridians: the ranges of u and v it covers.
 * Null when an edge runs any other way.
 */
function revolutionPatch(face, tol) {
  const at = revolutionCoords(face.surface);
  const bounds = revolutionBounds(face, at, tol);
  const around = bounds && azimuthRange(face, bounds, at);
  if (!around) return null;
  const [u0, uSpan] = around;
  if (face.surface.kind === 'torus') {
    const across = torusLatitudes(face, bounds, at);
    return across && { u0, uSpan, v0: across[0], v1: across[0] + across[1] };
  }
  const range = heightRange(face.surface.kind, bounds, tol);
  return range && { u0, uSpan, v0: range[0], v1: range[1] };
}

/** Coordinates of a point just inside the face, beside the middle of edge e. */
function interiorProbe(face, e, at) {
  const p0 = edgeAt(e, 0.45);
  const p1 = edgeAt(e, 0.55);
  const m = edgeAt(e, 0.5);
  if (!p0 || !p1 || !m) return null;
  const s = face.surface;
  const f = s.frame;
  // the outward normal at m
  const d = sub(m, f.origin);
  const radial = unit(sub(d, mul(f.z, dot(d, f.z))));
  let n;
  if (s.kind === 'cylinder') n = radial;
  else if (s.kind === 'cone') n = unit(sub(mul(radial, Math.cos(s.semiAngle)), mul(f.z, Math.sin(s.semiAngle))));
  else if (s.kind === 'sphere') n = unit(d);
  else n = unit(sub(d, mul(radial, s.major)));
  if (!face.sense) n = neg(n);
  const t = unit(sub(p1, p0));
  const inward = unit(cross(n, t));
  const step = Math.max(len(sub(p1, p0)), 1e-9);
  return at(add(m, mul(inward, step)));
}

/** The profile of a patch in (radius, height) about its axis: a line or an arc. */
function patchProfile(s, v0, v1) {
  if (s.kind === 'cylinder') return { kind: 'line', a: [s.radius, v0], b: [s.radius, v1] };
  if (s.kind === 'cone') {
    const r = (v) => Math.max(0, s.radius + v * Math.tan(s.semiAngle));
    return { kind: 'line', a: [r(v0), v0], b: [r(v1), v1] };
  }
  const c = s.kind === 'sphere' ? [0, 0] : [s.major, 0];
  const r = s.kind === 'sphere' ? s.radius : s.minor;
  const pt = (v) => [c[0] + r * Math.cos(v), c[1] + r * Math.sin(v)];
  return { kind: 'arc', centre: c, radius: r, a: pt(v0), b: pt(v1), span: v1 - v0, v0 };
}

function profileData(p, fmt, move = true) {
  const P = (q) => `${fmt(Math.max(0, q[0]))},${fmt(q[1])}`;
  const head = move ? `M${P(p.a)}` : '';
  if (p.kind === 'line') return `${head}L${P(p.b)}`;
  const arc = (to, large) => `A${fmt(p.radius)},${fmt(p.radius)} 0 ${large ? 1 : 0},1 ${P(to)}`;
  if (p.span >= TAU - 1e-9) {
    const mid = [p.centre[0] + p.radius * Math.cos(p.v0 + Math.PI), p.centre[1] + p.radius * Math.sin(p.v0 + Math.PI)];
    return `${head}${arc(mid, false)}${arc(p.b, false)}`;
  }
  return `${head}${arc(p.b, p.span > Math.PI + 1e-12)}`;
}

/** A face of revolution as an open <revolve> through the angle it spans. */
function revolveFace(face, fmt, tol) {
  const patch = revolutionPatch(face, tol);
  if (!patch) return null;
  const s = face.surface;
  const f = s.frame;
  const X = add(mul(f.x, Math.cos(patch.u0)), mul(f.y, Math.sin(patch.u0)));
  const { attrs } = placement(f.origin, X, f.z, cross(X, f.z), fmt);
  attrs.d = profileData(patchProfile(s, patch.v0, patch.v1), fmt);
  if (patch.uSpan < TAU - 1e-9) attrs.angle = formatNumber(patch.uSpan * DEG, 6);
  return { el: h('revolve', attrs), exact: true };
}

// --- whole solids ----------------------------------------------------------------------------

const parallelDir = (a, b) => Math.abs(Math.abs(dot(a, b)) - 1) < 1e-7;
const REVOLUTION = new Set(['cylinder', 'cone', 'sphere', 'torus']);

/** A shell that is one sphere or one torus. */
function primitiveSolid(shell, fmt, tol) {
  if (shell.faces.length !== 1) return null;
  const face = shell.faces[0];
  const s = face.surface;
  if (s.kind !== 'sphere' && s.kind !== 'torus') return null;
  const patch = revolutionPatch(face, tol);
  if (!patch || patch.uSpan < TAU - 1e-9) return null;
  if (s.kind === 'sphere') {
    if (patch.v1 - patch.v0 < Math.PI - 1e-7) return null;
    const attrs = { radius: fmt(s.radius) };
    if (s.frame.origin.some((v) => v !== 0)) attrs.position = s.frame.origin.map(fmt).join(',');
    return h('sphere', attrs);
  }
  if (patch.v1 - patch.v0 < TAU - 1e-7) return null;
  const { attrs } = placement(s.frame.origin, s.frame.x, s.frame.z, cross(s.frame.x, s.frame.z), fmt);
  return h('torus', { ...attrs, radius: fmt(s.major), tube: fmt(s.minor) });
}

/** The axis of a turned part, pointing up (or along the first axis it has a part of), so the profile reads bottom to top. */
function turningAxis(face, tol) {
  const O = face.surface.frame.origin;
  let Z = face.surface.frame.z;
  const lead = [Z[2], Z[1]].find((v) => Math.abs(v) > 1e-9) ?? Z[0];
  if (lead < 0) Z = neg(Z);
  return {
    O,
    Z,
    holds: (p) => len(cross(sub(p, O), Z)) <= tol * 10,
    height: (p) => dot(sub(p, O), Z),
  };
}

/** The profile in (radius, height) of a face that is a whole turn about the axis, or null. */
function turnedSegment(face, axis, tol) {
  const s = face.surface;
  if (!parallelDir(s.frame.z, axis.Z) || !axis.holds(s.frame.origin)) return null;
  const patch = revolutionPatch(face, tol);
  if (!patch || patch.uSpan < TAU - 1e-9) return null;
  const p = patchProfile(s, patch.v0, patch.v1);
  // the face's own axis may point the other way or start elsewhere
  const flip = dot(s.frame.z, axis.Z) < 0 ? -1 : 1;
  const shift = axis.height(s.frame.origin);
  const map = (q) => [q[0], shift + flip * q[1]];
  if (p.kind === 'line') return { kind: 'line', a: map(p.a), b: map(p.b) };
  return { kind: 'arc', centre: map(p.centre), radius: p.radius, a: map(p.a), b: map(p.b), ccw: flip > 0, span: p.span };
}

/** The profile of a flat disc or ring across the axis, or null. */
function flatSegment(face, axis) {
  if (!parallelDir(face.surface.frame.z, axis.Z)) return null;
  const curves = face.loops.flatMap((loop) => loop.edges.map((e) => e.curve));
  if (!curves.length || !curves.every((c) => c.kind === 'circle' && parallelDir(c.frame.z, axis.Z) && axis.holds(c.frame.origin))) return null;
  const radii = curves.map((c) => c.radius);
  const hgt = axis.height(face.surface.frame.origin);
  return { kind: 'line', a: [radii.length > 1 ? Math.min(...radii) : 0, hgt], b: [Math.max(...radii), hgt] };
}

/** The segments end to end as one profile, starting at the axis when one touches it; null when they do not join up. */
function chainSegments(segments, tol) {
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol * 10;
  const atAxis = (p) => p[0] <= tol * 10;
  const left = segments.slice();
  const start = left.findIndex((sg) => atAxis(sg.a) || atAxis(sg.b));
  let cur = left.splice(Math.max(0, start), 1)[0];
  if (atAxis(cur.b) && !atAxis(cur.a)) cur = reverseSegment(cur);
  const chain = [cur];
  while (left.length) {
    const end = chain[chain.length - 1].b;
    const i = left.findIndex((sg) => same(sg.a, end) || same(sg.b, end));
    if (i < 0) return null;
    const next = left.splice(i, 1)[0];
    chain.push(same(next.a, end) ? next : reverseSegment(next));
  }
  const first = chain[0].a;
  const last = chain[chain.length - 1].b;
  const touchesAxis = atAxis(first) && atAxis(last);
  return touchesAxis || same(first, last) ? { chain, touchesAxis } : null;
}

/** A profile of disc, wall, disc as a cylinder or frustum, or null. */
function turnedCylinder([d0, wall, d1], { origin, X, Z }, fmt, tol) {
  if (Math.abs(d0.a[1] - d0.b[1]) > tol || Math.abs(d1.a[1] - d1.b[1]) > tol) return null;
  const height = Math.abs(wall.b[1] - wall.a[1]);
  const { attrs } = placement(add(origin, mul(Z, height / 2)), X, Z, cross(X, Z), fmt);
  const [bottom, top] = wall.a[1] < wall.b[1] ? [wall.a[0], wall.b[0]] : [wall.b[0], wall.a[0]];
  const taper = Math.abs(bottom - top) <= tol ? {} : { radiusTop: fmt(top) };
  return { el: h('cylinder', { ...attrs, radius: fmt(bottom), ...taper, height: fmt(height) }), kind: 'cylinder' };
}

/** A profile of a disc and a slope as a cone, or null. */
function turnedCone(chain, { origin, X, Z }, fmt, tol) {
  const flat = chain.find((sg) => Math.abs(sg.a[1] - sg.b[1]) <= tol);
  const slope = chain.find((sg) => sg !== flat);
  if (!flat || !slope) return null;
  const height = Math.abs(slope.a[1] - slope.b[1]);
  const apexUp = Math.max(slope.a[1], slope.b[1]) > flat.a[1];
  const Y = apexUp ? Z : neg(Z);
  const { attrs } = placement(add(origin, mul(Z, height / 2)), X, Y, cross(X, Y), fmt);
  const radius = Math.max(...chain.flatMap((sg) => [sg.a[0], sg.b[0]]));
  return { el: h('cone', { ...attrs, radius: fmt(radius), height: fmt(height) }), kind: 'cone' };
}

/** Path data of a chained profile, with heights measured from `base`. */
function chainData(chain, base, fmt) {
  const P = (q) => `${fmt(Math.max(0, q[0]))},${fmt(q[1] - base)}`;
  const pieces = chain.map((sg) => {
    if (sg.kind === 'line') return `L${P(sg.b)}`;
    return `A${fmt(sg.radius)},${fmt(sg.radius)} 0 ${Math.abs(sg.span) > Math.PI + 1e-12 ? 1 : 0},${sg.ccw ? 1 : 0} ${P(sg.b)}`;
  });
  return `M${P(chain[0].a)}${pieces.join('')}`;
}

/**
 * A turned part: every face a whole turn about one axis, or a flat ring or disc across it. Written
 * as a cylinder, a cone or a <revolve> of the profile in (radius, height).
 */
function revolvedSolid(shell, fmt, tol) {
  const axisFace = shell.faces.find((fc) => REVOLUTION.has(fc.surface.kind));
  if (!axisFace) return null;
  const axis = turningAxis(axisFace, tol);
  const { O, Z } = axis;
  const segments = [];
  for (const face of shell.faces) {
    let segment = null;
    if (REVOLUTION.has(face.surface.kind)) segment = turnedSegment(face, axis, tol);
    else if (face.surface.kind === 'plane') segment = flatSegment(face, axis);
    if (!segment) return null;
    segments.push(segment);
  }
  const profile = chainSegments(segments, tol);
  if (!profile) return null;
  const { chain, touchesAxis } = profile;
  // a frame on the axis at the lowest height
  const base = Math.min(...chain.flatMap((sg) => [sg.a[1], sg.b[1]]));
  const frame = { origin: add(O, mul(Z, base)), X: unit(Math.abs(Z[0]) < 0.9 ? cross([0, 1, 0], Z) : cross(Z, [0, 0, 1])), Z };
  if (touchesAxis && chain.every((sg) => sg.kind === 'line')) {
    let simple = null;
    if (chain.length === 3) simple = turnedCylinder(chain, frame, fmt, tol);
    else if (chain.length === 2) simple = turnedCone(chain, frame, fmt, tol);
    if (simple) return simple;
  }
  const { attrs } = placement(frame.origin, frame.X, Z, cross(frame.X, Z), fmt);
  return { el: h('revolve', { ...attrs, d: chainData(chain, base, fmt) + (touchesAxis ? '' : 'Z') }), kind: 'revolve' };
}

function reverseSegment(sg) {
  return sg.kind === 'line' ? { ...sg, a: sg.b, b: sg.a } : { ...sg, a: sg.b, b: sg.a, ccw: !sg.ccw };
}

/** Whether a face runs straight along direction d. */
function isWall(s, d) {
  if (s.kind === 'plane') return Math.abs(dot(s.frame.z, d)) < 1e-7;
  if (s.kind === 'cylinder') return parallelDir(s.frame.z, d);
  return s.kind === 'extrusion' && parallelDir(s.dir, d);
}

/** Whether the faces other than the caps are walls whose edges lie in a cap or cross straight between them. */
function wallsJoinCaps(shell, cap, other, d, depth, tol) {
  const H = (p) => dot(sub(p, cap.surface.frame.origin), d);
  const joins = (e) => {
    if (e.curve.kind === 'line' && parallelDir(e.curve.dir, d)) return true;
    const h0 = H(e.start);
    const h1 = H(e.end);
    return (Math.abs(h0) <= tol && Math.abs(h1) <= tol) || (Math.abs(h0 - depth) <= tol && Math.abs(h1 - depth) <= tol);
  };
  return shell.faces.every((fc) => fc === cap || fc === other || (isWall(fc.surface, d) && fc.loops.every((loop) => loop.edges.every(joins))));
}

/** Whether the far cap is the near one moved by the depth. */
function sameOutline(cap, other, offset, tol) {
  const corners = (fc) => fc.loops.flatMap((l) => l.edges.map((e) => e.start));
  const near = corners(cap);
  const far = corners(other);
  return near.length === far.length && far.every((p) => near.some((q) => len(sub(add(q, offset), p)) <= tol * 10));
}

function isRectangle(edges) {
  if (edges.length !== 4 || !edges.every((e) => e.curve.kind === 'line')) return false;
  const dirs = edges.map((e) => unit(sub(e.end, e.start)));
  return dirs.every((dir, i) => Math.abs(dot(dir, dirs[(i + 1) % 4])) < 1e-7);
}

function boxOf(edges, d, depth, fmt) {
  const p = edges.map((e) => e.start);
  const ex = unit(sub(p[1], p[0]));
  const centre = add(mul(add(p[0], p[2]), 0.5), mul(d, depth / 2));
  const { attrs } = placement(centre, ex, cross(d, ex), d, fmt);
  return { el: h('box', { ...attrs, size: [len(sub(p[1], p[0])), len(sub(p[3], p[0])), depth].map(fmt).join(',') }), kind: 'box' };
}

/** The outline of a cap extruded by the depth, in a frame on the cap whose +Z points into the solid. */
function extrusionOf(cap, loops, d, depth, fmt, tol) {
  const s = cap.surface.frame;
  const { attrs, frame } = placement(s.origin, s.x, cross(d, s.x), d, fmt);
  const L = localOf(frame);
  const subpaths = [];
  let exact = true;
  for (const loop of loops) {
    const start = L(loop.edges[0].start);
    let data = `M${fmt(start[0])},${fmt(start[1])}`;
    for (const e of loop.edges) {
      const seg = edgeData(e, frame, L, fmt, tol);
      if (!seg) return null;
      data += seg.d;
      exact = exact && seg.exact;
    }
    subpaths.push(`${data}Z`);
  }
  const out = { ...attrs, d: subpaths.join(' '), depth: fmt(depth) };
  if (subpaths.length > 1) out.fillRule = 'evenodd';
  return { el: h('extrude', out), kind: 'extrude', exact };
}

/**
 * A prism: two flat caps with the same outline, one moved along their normal, and straight walls
 * between them. A box when the outline is a rectangle, else an <extrude>.
 */
function prismSolid(shell, fmt, tol) {
  const planes = shell.faces.filter((fc) => fc.surface.kind === 'plane');
  for (const cap of planes) {
    // into the solid
    const d = cap.sense ? neg(cap.surface.frame.z) : cap.surface.frame.z;
    const caps = planes.filter((fc) => parallelDir(fc.surface.frame.z, d));
    if (caps.length !== 2) continue;
    const other = caps.find((fc) => fc !== cap);
    const depth = dot(sub(other.surface.frame.origin, cap.surface.frame.origin), d);
    if (depth <= tol || !wallsJoinCaps(shell, cap, other, d, depth, tol) || !sameOutline(cap, other, mul(d, depth), tol)) continue;
    const loops = cap.loops.filter((l) => l.edges.length);
    if (loops.length === 1 && isRectangle(loops[0].edges)) return boxOf(loops[0].edges, d, depth, fmt);
    return extrusionOf(cap, loops, d, depth, fmt, tol);
  }
  return null;
}

// --- faces ES3D cannot describe: tessellated from the exact surface ------------------------------

/** Parameters of a surface point, and the point of parameters, for tessellation. */
function parametrisation(s) {
  const f = s.frame;
  if (s.kind === 'plane') {
    return { uv: (p) => [dot(sub(p, f.origin), f.x), dot(sub(p, f.origin), f.y)], xyz: ([u, v]) => add(f.origin, add(mul(f.x, u), mul(f.y, v))), periodic: [false, false] };
  }
  if (REVOLUTION.has(s.kind)) {
    const at = revolutionCoords(s);
    return {
      uv: (p) => {
        const c = at(p);
        return [c.u, c.v];
      },
      xyz: ([u, v]) => {
        const dir = add(mul(f.x, Math.cos(u)), mul(f.y, Math.sin(u)));
        if (s.kind === 'cylinder') return add(f.origin, add(mul(f.z, v), mul(dir, s.radius)));
        if (s.kind === 'cone') return add(f.origin, add(mul(f.z, v), mul(dir, s.radius + v * Math.tan(s.semiAngle))));
        if (s.kind === 'sphere') return add(f.origin, add(mul(f.z, s.radius * Math.sin(v)), mul(dir, s.radius * Math.cos(v))));
        return add(f.origin, add(mul(f.z, s.minor * Math.sin(v)), mul(dir, s.major + s.minor * Math.cos(v))));
      },
      periodic: [true, s.kind === 'torus'],
    };
  }
  if (s.kind === 'bspline') {
    const u0 = s.U[s.du];
    const u1 = s.U[s.U.length - s.du - 1];
    const v0 = s.V[s.dv];
    const v1 = s.V[s.V.length - s.dv - 1];
    const xyz = ([u, v]) => evalSplineSurface(s, Math.min(u1, Math.max(u0, u)), Math.min(v1, Math.max(v0, v)));
    const G = 16;
    const grid = [];
    for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) {
      const uv = [u0 + ((u1 - u0) * i) / G, v0 + ((v1 - v0) * j) / G];
      grid.push([uv, xyz(uv)]);
    }
    // nearest grid point, then Gauss-Newton on the distance
    const uv = (p) => {
      let best = grid[0];
      for (const g of grid) if (len(sub(g[1], p)) < len(sub(best[1], p))) best = g;
      let [u, v] = best[0];
      const hu = (u1 - u0) * 1e-6;
      const hv = (v1 - v0) * 1e-6;
      for (let k = 0; k < 12; k++) {
        const q = xyz([u, v]);
        const r = sub(p, q);
        const su = mul(sub(xyz([u + hu, v]), q), 1 / hu);
        const sv = mul(sub(xyz([u, v + hv]), q), 1 / hv);
        const a = dot(su, su), b = dot(su, sv), c = dot(sv, sv);
        const det = a * c - b * b;
        if (Math.abs(det) < 1e-30) break;
        const du = (c * dot(su, r) - b * dot(sv, r)) / det;
        const dv = (a * dot(sv, r) - b * dot(su, r)) / det;
        u = Math.min(u1, Math.max(u0, u + du));
        v = Math.min(v1, Math.max(v0, v + dv));
        if (Math.abs(du) < hu && Math.abs(dv) < hv) break;
      }
      return [u, v];
    };
    return { uv, xyz, periodic: [false, false] };
  }
  return null;
}

function area2(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a / 2;
}

/** One outline from an outer ring and holes, joined by bridges (for ear clipping). */
function bridgeHoles(outer, holes) {
  let ring = outer.slice();
  const sorted = holes.slice().sort((a, b) => Math.max(...b.map((p) => p.uv[0])) - Math.max(...a.map((p) => p.uv[0])));
  for (const hole of sorted) {
    let hi = 0;
    for (let i = 1; i < hole.length; i++) if (hole[i].uv[0] > hole[hi].uv[0]) hi = i;
    const hp = hole[hi].uv;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const q = ring[i].uv;
      if (q[0] < hp[0]) continue;
      const dd = Math.hypot(q[0] - hp[0], q[1] - hp[1]);
      if (dd < bestD && !crossesRing(hp, q, ring, hole)) {
        bestD = dd;
        best = i;
      }
    }
    if (best < 0) {
      for (let i = 0; i < ring.length; i++) {
        const q = ring[i].uv;
        const dd = Math.hypot(q[0] - hp[0], q[1] - hp[1]);
        if (dd < bestD) {
          bestD = dd;
          best = i;
        }
      }
    }
    const holeRun = [...hole.slice(hi), ...hole.slice(0, hi + 1)];
    ring = [...ring.slice(0, best + 1), ...holeRun, ...ring.slice(best)];
  }
  return ring;
}

function crossesRing(a, b, ring, hole) {
  const segs = [ring, hole];
  for (const r of segs) {
    for (let i = 0; i < r.length; i++) {
      const p = r[i].uv;
      const q = r[(i + 1) % r.length].uv;
      if ((p === a || q === a || p === b || q === b)) continue;
      const o = (x, y, z) => (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]);
      const d1 = o(a, b, p), d2 = o(a, b, q), d3 = o(p, q, a), d4 = o(p, q, b);
      if (d1 * d2 < 0 && d3 * d4 < 0) return true;
    }
  }
  return false;
}

/** Ear clipping in (u, v), cutting at the shortest 3D diagonal; returns index triples into ring. */
function clipEars(ring) {
  const n = ring.length;
  let idx = ring.map((_, i) => i);
  if (area2(ring.map((p) => p.uv)) < 0) idx.reverse();
  const tris = [];
  const o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => o(a, b, p) > 0 && o(b, c, p) > 0 && o(c, a, p) > 0;
  let guard = n * n;
  while (idx.length > 3 && guard-- > 0) {
    let best = -1;
    let bestLen = Infinity;
    for (let k = 0; k < idx.length; k++) {
      const a = idx[(k + idx.length - 1) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
      if (o(ring[a].uv, ring[b].uv, ring[c].uv) <= 0) continue;
      if (idx.some((m) => m !== a && m !== b && m !== c && inside(ring[m].uv, ring[a].uv, ring[b].uv, ring[c].uv))) continue;
      const l = len(sub(ring[a].p, ring[c].p));
      if (l < bestLen) {
        bestLen = l;
        best = k;
      }
    }
    if (best < 0) break;
    const m = idx.length;
    tris.push([idx[(best + m - 1) % m], idx[best], idx[(best + 1) % m]]);
    idx.splice(best, 1);
  }
  for (let k = 1; k + 1 < idx.length; k++) tris.push([idx[0], idx[k], idx[k + 1]]);
  return tris;
}

/** Cells of the parameter grid for a surface: few along straight directions, more where it curves. */
function gridSteps(s, box, chord) {
  const angleStep = (r) => Math.min(Math.PI / 12, 2 * Math.acos(Math.max(-1, 1 - chord / Math.max(r, chord))));
  const du = box.max[0] - box.min[0];
  const dv = box.max[1] - box.min[1];
  const n = (span, step) => Math.max(1, Math.min(720, Math.ceil(span / step)));
  if (s.kind === 'cylinder') return [n(du, angleStep(s.radius)), 1];
  if (s.kind === 'cone') {
    const r = Math.max(Math.abs(s.radius + box.min[1] * Math.tan(s.semiAngle)), Math.abs(s.radius + box.max[1] * Math.tan(s.semiAngle)));
    return [n(du, angleStep(r)), 1];
  }
  if (s.kind === 'sphere') return [n(du, angleStep(s.radius)), n(dv, angleStep(s.radius))];
  if (s.kind === 'torus') return [n(du, angleStep(s.major + s.minor)), n(dv, angleStep(s.minor))];
  if (s.kind === 'bspline') return [Math.max(4, (s.U.length - 2 * s.du - 1) * 6), Math.max(4, (s.V.length - 2 * s.dv - 1) * 6)];
  return [1, 1];
}

/** The part of a polygon inside the cell [u0, u1] × [v0, v1] (Sutherland–Hodgman). */
function clipToCell(poly, u0, u1, v0, v1) {
  let out = poly;
  const edges = [
    [(q) => q[0] >= u0, 0, u0],
    [(q) => q[0] <= u1, 0, u1],
    [(q) => q[1] >= v0, 1, v0],
    [(q) => q[1] <= v1, 1, v1],
  ];
  for (const [inside, k, c] of edges) {
    if (!out.length) break;
    const next = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      const b = out[(i + 1) % out.length];
      const ia = inside(a);
      const ib = inside(b);
      if (ia) next.push(a);
      if (ia !== ib) {
        const t = (c - a[k]) / (b[k] - a[k]);
        const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        q[k] = c;
        next.push(q);
      }
    }
    out = next;
  }
  return out;
}

/**
 * The simple regions of a clipped cell. Clipping an outline with bridged holes can leave zero-width
 * corridors, so the outline is cut where it touches itself, empty loops are dropped and each hole
 * is bridged again. Returns rings of {uv, p} ready for ear clipping.
 */
function cellRegions(cell, su, sv) {
  const key = (q) => `${Math.round(q[0] / su)},${Math.round(q[1] / sv)}`;
  const loops = [];
  const stack = [];
  const at = new Map();
  for (const q of cell) {
    const k = key(q);
    if (at.has(k)) {
      const from = at.get(k);
      const loop = stack.splice(from + 1);
      for (const r of loop) at.delete(key(r));
      loops.push([stack[from], ...loop]);
      continue;
    }
    at.set(k, stack.length);
    stack.push(q);
  }
  if (stack.length) loops.push(stack);
  const tiny = su * sv * 1e3;
  const kept = loops.filter((l) => l.length >= 3 && Math.abs(area2(l)) > tiny);
  const outers = kept.filter((l) => area2(l) > 0);
  const holes = kept.filter((l) => area2(l) < 0);
  const inside = (q, ring) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a[1] > q[1] !== b[1] > q[1] && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  };
  return outers.map((outer) => {
    const mine = holes.filter((hole) => inside(hole[0], outer));
    const ring = (l) => l.map((uv) => ({ uv, p: [uv[0], uv[1], 0] }));
    return mine.length ? bridgeHoles(ring(outer), mine.map(ring)) : ring(outer);
  });
}

/** Keep uv within half a turn of the point before it, on the side of the seam the loop is on. */
function unwrap(uv, prev, periodic) {
  for (let k = 0; k < 2; k++) {
    if (!periodic[k]) continue;
    while (uv[k] - prev[k] > Math.PI) uv[k] -= TAU;
    while (uv[k] - prev[k] < -Math.PI) uv[k] += TAU;
  }
}

/** A loop's sampled points with their parameters on the surface, or null when an edge cannot be sampled. */
function loopRing(loop, par) {
  const ring = [];
  let prev = null;
  for (const e of loop.edges) {
    const pts = sampleEdge(e, 16);
    if (!pts) return null;
    for (const p of pts.slice(0, -1)) {
      const uv = par.uv(p);
      if (prev) unwrap(uv, prev, par.periodic);
      ring.push({ uv, p });
      prev = uv;
    }
  }
  return ring;
}

const ringArea = (ring) => area2(ring.map((q) => q.uv));

/** Move a hole that was unwrapped a whole turn away from the outline inside it. */
function alignHoles(outer, holes, periodic) {
  for (let k = 0; k < 2; k++) {
    if (!periodic[k]) continue;
    const lo = Math.min(...outer.map((q) => q.uv[k]));
    const hi = Math.max(...outer.map((q) => q.uv[k]));
    for (const hole of holes) {
      const mid = hole.reduce((sum, q) => sum + q.uv[k], 0) / hole.length;
      let shift = 0;
      if (mid < lo) shift = Math.ceil((lo - mid) / TAU) * TAU;
      else if (mid > hi) shift = -Math.ceil((mid - hi) / TAU) * TAU;
      if (shift) for (const q of hole) q.uv = k === 0 ? [q.uv[0] + shift, q.uv[1]] : [q.uv[0], q.uv[1] + shift];
    }
  }
}

/** The region a face's loops bound in its surface's parameters, as one polygon with its holes bridged; null when there is none. */
function parameterRegion(face, par) {
  const rings = [];
  for (const loop of face.loops) {
    if (!loop.edges.length) continue;
    const ring = loopRing(loop, par);
    if (!ring) return null;
    if (ring.length >= 3) rings.push(ring);
  }
  if (!rings.length) return null;
  rings.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
  const outer = rings[0];
  if (ringArea(outer) < 0) outer.reverse();
  const holes = rings.slice(1).map((r) => (ringArea(r) > 0 ? r.slice().reverse() : r));
  alignHoles(outer, holes, par.periodic);
  return (holes.length ? bridgeHoles(outer, holes) : outer).map((q) => q.uv);
}

/**
 * Triangles of a face from its exact surface: its loops are mapped to the surface's parameters, the
 * region is cut along a grid fine enough for the curvature, and each cell is triangulated there and
 * mapped back.
 */
function tessellateFace(face, chord) {
  const par = parametrisation(face.surface);
  const poly = par && parameterRegion(face, par);
  if (!poly) return null;
  const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  for (const q of poly) {
    for (let k = 0; k < 2; k++) {
      box.min[k] = Math.min(box.min[k], q[k]);
      box.max[k] = Math.max(box.max[k], q[k]);
    }
  }
  const [nu, nv] = gridSteps(face.surface, box, chord);
  const positions = [];
  const indices = [];
  const ids = new Map();
  const su = (box.max[0] - box.min[0]) * 1e-9 || 1e-12;
  const sv = (box.max[1] - box.min[1]) * 1e-9 || 1e-12;
  const uvs = [];
  const vert = (uv) => {
    const key = `${Math.round(uv[0] / su)},${Math.round(uv[1] / sv)}`;
    if (!ids.has(key)) {
      uvs.push(uv);
      ids.set(key, positions.push(par.xyz(uv)) - 1);
    }
    return ids.get(key);
  };
  const addRing = (ring) => {
    for (const q of ring) q.p = par.xyz(q.uv);
    for (const corners of clipEars(ring)) {
      const [a, b, c] = corners.map((k) => vert(ring[k].uv));
      if (a === b || b === c || a === c) continue;
      // counter-clockwise in (u, v) faces along the surface normal; the face may face the other way
      if (face.sense) indices.push(a, b, c);
      else indices.push(a, c, b);
    }
  };
  const line = (k, i, n) => box.min[k] + ((box.max[k] - box.min[k]) * i) / n;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const cell = clipToCell(poly, line(0, i, nu), line(0, i + 1, nu), line(1, j, nv), line(1, j + 1, nv));
      if (cell.length < 3 || Math.abs(area2(cell)) <= su * sv) continue;
      for (const ring of cellRegions(cell, su, sv)) addRing(ring);
    }
  }
  if (!indices.length) return null;
  return { positions, indices: closeTJunctions(indices, uvs, positions, par, su, sv) };
}

/**
 * Neighbouring cells can meet with a vertex of one lying on an edge of the
 * other, which shows as pinholes. Triangles without area go, and a triangle
 * with vertices on its edges is fanned from its centre through them.
 */
function closeTJunctions(indices, uvs, positions, par, su, sv) {
  // a lookup grid of 64 × 64 cells over the face's parameters
  let lo = [Infinity, Infinity];
  let hi = [-Infinity, -Infinity];
  for (const q of uvs) {
    lo = [Math.min(lo[0], q[0]), Math.min(lo[1], q[1])];
    hi = [Math.max(hi[0], q[0]), Math.max(hi[1], q[1])];
  }
  const cu = (hi[0] - lo[0]) / 64 || 1;
  const cv = (hi[1] - lo[1]) / 64 || 1;
  const grid = new Map();
  uvs.forEach((q, i) => {
    const k = `${Math.floor((q[0] - lo[0]) / cu)},${Math.floor((q[1] - lo[1]) / cv)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  const eps = Math.hypot(su, sv) * 1e3;
  const onEdge = (a, b) => {
    const A = uvs[a];
    const B = uvs[b];
    const d = [B[0] - A[0], B[1] - A[1]];
    const L2 = d[0] * d[0] + d[1] * d[1];
    const found = [];
    const [i0, i1] = [Math.floor((Math.min(A[0], B[0]) - lo[0]) / cu), Math.floor((Math.max(A[0], B[0]) - lo[0]) / cu)];
    const [j0, j1] = [Math.floor((Math.min(A[1], B[1]) - lo[1]) / cv), Math.floor((Math.max(A[1], B[1]) - lo[1]) / cv)];
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        for (const v of grid.get(`${i},${j}`) || []) {
          if (v === a || v === b) continue;
          const P = uvs[v];
          const t = ((P[0] - A[0]) * d[0] + (P[1] - A[1]) * d[1]) / L2;
          if (t <= 1e-9 || t >= 1 - 1e-9) continue;
          if (Math.abs((P[0] - A[0]) * d[1] - (P[1] - A[1]) * d[0]) / Math.sqrt(L2) > eps) continue;
          found.push([t, v]);
        }
      }
    }
    return found.sort((x, y) => x[0] - y[0]).map(([, v]) => v);
  };
  const out = [];
  for (let k = 0; k < indices.length; k += 3) {
    const t = [indices[k], indices[k + 1], indices[k + 2]];
    const [A, B, C] = t.map((i) => uvs[i]);
    const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    if (Math.abs(area) <= su * sv) continue;
    const ring = [];
    for (let e = 0; e < 3; e++) {
      for (const v of [t[e], ...onEdge(t[e], t[(e + 1) % 3])]) if (!ring.includes(v)) ring.push(v);
    }
    if (ring.length === 3) {
      out.push(...t);
      continue;
    }
    const mid = [(A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3];
    uvs.push(mid);
    const c = positions.push(par.xyz(mid)) - 1;
    for (let i = 0; i < ring.length; i++) out.push(c, ring[i], ring[(i + 1) % ring.length]);
  }
  return out;
}

// --- the document --------------------------------------------------------------------------

function digitsFor(extent) {
  return Math.min(12, Math.max(0, Math.ceil(-Math.log10(Math.max(extent, 1e-9) * 1e-7))));
}

/** Largest distance of a vertex from the origin. */
function extentOf(shells) {
  const edges = shells.flatMap((sh) => sh.faces.flatMap((fc) => fc.loops.flatMap((l) => l.edges)));
  return edges.reduce((extent, e) => Math.max(extent, len(e.start), len(e.end)), 0);
}

/**
 * A box with every edge and corner rounded at one radius: six planes in three parallel pairs,
 * twelve quarter cylinders along the edges and eight sphere octants at the corners, all of that
 * radius. Written as one <box> with the radius. Null for any other shell, such as a box with
 * only some edges rounded.
 */
function roundedBoxSolid(shell, fmt, tol) {
  const faces = shell.faces;
  if (!shell.closed || faces.length !== 26) return null;
  const planes = faces.filter((fc) => fc.surface.kind === 'plane');
  const rounds = faces.filter((fc) => fc.surface.kind === 'cylinder');
  const corners = faces.filter((fc) => fc.surface.kind === 'sphere');
  if (planes.length !== 6 || rounds.length !== 12 || corners.length !== 8) return null;
  if (!faces.every((fc) => fc.loops.length === 1)) return null;
  const radius = rounds[0].surface.radius;
  const sameRadius = (fc) => Math.abs(fc.surface.radius - radius) <= tol;
  if (!(radius > tol) || !rounds.every(sameRadius) || !corners.every(sameRadius)) return null;

  // the three pairs of opposite planes give the box axes, sizes and centre
  const outward = (fc) => (fc.sense ? fc.surface.frame.z : neg(fc.surface.frame.z));
  const pairs = [];
  for (const plane of planes) {
    const pair = pairs.find((pr) => parallelDir(outward(pr[0]), outward(plane)));
    if (pair) pair.push(plane);
    else pairs.push([plane]);
  }
  if (pairs.length !== 3 || !pairs.every((pr) => pr.length === 2)) return null;
  const axes = [];
  let centre = [0, 0, 0];
  for (const [a, b] of pairs) {
    const n = outward(a);
    if (dot(n, outward(b)) > -1 + 1e-7) return null;
    const ha = dot(a.surface.frame.origin, n);
    const hb = dot(b.surface.frame.origin, n);
    const half = Math.abs(ha - hb) / 2;
    if (half <= radius + tol) return null;
    axes.push({ n, half });
    centre = add(centre, mul(n, (ha + hb) / 2));
  }
  if (!axes.every((ax, i) => Math.abs(dot(ax.n, axes[(i + 1) % 3].n)) < 1e-7)) return null;

  // every round sits on the edge of two planes, every corner where three rounds meet
  const offset = (p, ax) => dot(sub(p, centre), ax.n);
  const onEdge = (p, along) => axes.every((ax) => ax === along || Math.abs(Math.abs(offset(p, ax)) - (ax.half - radius)) <= tol * 10);
  for (const fc of rounds) {
    const along = axes.find((ax) => parallelDir(fc.surface.frame.z, ax.n));
    if (!along || !onEdge(fc.surface.frame.origin, along)) return null;
  }
  if (!corners.every((fc) => onEdge(fc.surface.frame.origin, null))) return null;
  // each edge and corner once: no two rounds on the same edge
  const place = (p) => axes.map((ax) => Math.sign(offset(p, ax))).join(',');
  if (new Set(rounds.map((fc) => `${axes.indexOf(axes.find((ax) => parallelDir(fc.surface.frame.z, ax.n)))}:${place(fc.surface.frame.origin)}`)).size !== 12) return null;
  if (new Set(corners.map((fc) => place(fc.surface.frame.origin))).size !== 8) return null;

  // a right-handed frame: X along the axis nearest the file's X, then Y, and Z = X × Y
  const pick = (dir, taken) => {
    const ax = axes.filter((a) => !taken.includes(a)).sort((a, b) => Math.abs(dot(b.n, dir)) - Math.abs(dot(a.n, dir)))[0];
    return { ...ax, n: dot(ax.n, dir) < 0 ? neg(ax.n) : ax.n };
  };
  const X = pick([1, 0, 0], []);
  const Y = pick([0, 1, 0], [axes.find((a) => parallelDir(a.n, X.n))]);
  const Z = axes.find((a) => !parallelDir(a.n, X.n) && !parallelDir(a.n, Y.n));
  const { attrs } = placement(centre, X.n, Y.n, cross(X.n, Y.n), fmt);
  return { el: h('box', { ...attrs, size: [X.half, Y.half, Z.half].map((v) => fmt(2 * v)).join(','), radius: fmt(radius) }), kind: 'box' };
}

/** A closed shell as one shape {el, kind, exact?}, or null when it has to be written face by face. */
function wholeSolid(shell, fmt, tol) {
  const primitive = primitiveSolid(shell, fmt, tol);
  if (primitive) return { el: primitive, kind: primitive.name };
  return shell.closed ? roundedBoxSolid(shell, fmt, tol) || revolvedSolid(shell, fmt, tol) || prismSolid(shell, fmt, tol) : null;
}

/** A face as one ES3D shape {el, exact}, or null. */
function exactFace(face, fmt, tol) {
  if (face.surface.kind === 'plane') return planarFace(face, fmt, tol);
  return REVOLUTION.has(face.surface.kind) ? revolveFace(face, fmt, tol) : null;
}

const SHAPE_NAMES = { box: ['box', 'boxes'], extrude: ['extrusion', 'extrusions'], revolve: ['revolve', 'revolves'], path: ['flat face', 'flat faces'], mesh: ['mesh', 'meshes'], torus: ['torus', 'tori'] };

/** What the shapes are, and how much of the file they say exactly. */
function describeStats(stats) {
  const summary = Object.entries(stats.shapes)
    .map(([k, n]) => `${n} ${(SHAPE_NAMES[k] || [k, `${k}s`])[n === 1 ? 0 : 1]}`)
    .join(', ');
  const { faces, tessellated, approximate, skipped } = stats;
  let coverage = `All ${faces} faces are ES3D shapes${approximate ? ` (${approximate} with edges sampled: rational splines)` : ''}; nothing is a mesh.`;
  if (tessellated) {
    const what = tessellated === 1 ? ' is a free-form or cross-cut surface ES3D cannot describe, so it is' : 's are free-form or cross-cut surfaces ES3D cannot describe, so they are';
    coverage = `${stats.exact + approximate} of ${faces} faces are ES3D shapes; ${tessellated} face${what} tessellated from the exact surface into a mesh.`;
  }
  const left = skipped ? ` ${skipped} face${skipped === 1 ? ' has' : 's have'} no surface or bounds that can be read and ${skipped === 1 ? 'was' : 'were'} left out.` : '';
  return { summary, coverage: coverage + left };
}

/** CAD kernels name an unnamed part after its kind; the file name says more. */
function titleOf(product, name) {
  if (product && !/^(compound|solid|shell|body|part|unnamed)\s*\d*$/i.test(product.trim())) return product;
  return String(name).replace(/\.(step|stp|p21)$/i, '') || product || 'step';
}

/**
 * Convert a STEP file with a boundary representation to procedural ES3D.
 * @param {string|Uint8Array} input
 * @param {{up?: 'z'|'y', name?: string}} [opts]
 * @returns {{text: string, note: string, stats: {shells: number, faces: number, exact: number, tessellated: number, shapes: object}}|null}
 *   null when the file has no B-rep faces (a tessellated STEP file)
 */
export function stepToExact(input, { up = 'z', name = '' } = {}) {
  const doc = input.entities ? input : parseSTEP(input);
  const { shells, tol } = readBrep(doc.entities);
  if (!shells.length || shells.every((s) => !s.faces.length)) return null;
  const extent = extentOf(shells);
  const digits = digitsFor(Math.max(extent * 2, 1e-6));
  const fmt = (v) => formatNumber(v, digits);

  const colours = colourMap(doc.entities);
  const owners = ownerIndex(doc.entities);
  const materials = new Map();
  const materialFor = (rgba) => {
    const hex = colorToHex(rgba || [0.78, 0.8, 0.82, 1]);
    if (!materials.has(hex)) materials.set(hex, `c${hex.slice(1, 7)}`);
    return materials.get(hex);
  };

  const stats = { shells: shells.length, faces: 0, exact: 0, tessellated: 0, approximate: 0, skipped: 0, shapes: {} };
  const count = (k) => (stats.shapes[k] = (stats.shapes[k] || 0) + 1);
  const tally = (exact, faces) => {
    if (exact === false) stats.approximate += faces;
    else stats.exact += faces;
  };

  /** Write a shell face by face: shapes where ES3D has one, and one mesh for the rest. */
  const addFaces = (g, shell) => {
    const mesh = { positions: [], indices: [] };
    for (const face of shell.faces) {
      const out = exactFace(face, fmt, tol);
      if (out) {
        const colour = colours.get(face.id);
        if (colour) out.el.setAttr('material', materialFor(colour));
        g.appendChild(out.el);
        count(out.el.name);
        tally(!!out.exact, 1);
        continue;
      }
      const t = tessellateFace(face, extent * 5e-4);
      if (!t) {
        stats.skipped++;
        continue;
      }
      const base = mesh.positions.length;
      for (const p of t.positions) mesh.positions.push(p);
      for (const i of t.indices) mesh.indices.push(base + i);
      stats.tessellated++;
    }
    if (!mesh.indices.length) return;
    g.appendChild(h('mesh', { positions: mesh.positions.map((p) => p.map(fmt).join(' ')).join(' '), indices: mesh.indices.join(' '), smooth: '30' }));
    count('mesh');
  };

  const groups = shells.map((shell) => {
    const g = h('group', { material: materialFor(inheritedColour(colours, owners, [shell.id])) });
    if (shell.name) g.setAttr('name', shell.name);
    // a mapped item or an assembly occurrence places the shell
    if (shell.matrix) {
      const m = shell.matrix;
      const axis = (i) => {
        const v = [m[i], m[i + 1], m[i + 2]];
        const s = Math.hypot(v[0], v[1], v[2]) || 1;
        return { v: [v[0] / s, v[1] / s, v[2] / s], s };
      };
      const x = axis(0), y = axis(4), z = axis(8);
      // a rotation cannot mirror: a left-handed frame is turned with its z axis reversed, and z scales by -1
      if (mat4.determinant3(m) < 0) {
        z.v = z.v.map((c) => -c);
        z.s = -z.s;
      }
      for (const [k, v] of Object.entries(placement([m[12], m[13], m[14]], x.v, y.v, z.v, fmt).attrs)) g.setAttr(k, v);
      if (Math.abs(x.s - 1) > 1e-9 || Math.abs(y.s - 1) > 1e-9 || Math.abs(z.s - 1) > 1e-9) {
        const same = Math.abs(x.s - y.s) < 1e-9 && Math.abs(y.s - z.s) < 1e-9;
        g.setAttr('scale', same ? fmt(x.s) : [x.s, y.s, z.s].map(fmt).join(','));
      }
    }
    stats.faces += shell.faces.length;
    const solid = wholeSolid(shell, fmt, tol);
    if (solid) {
      g.appendChild(solid.el);
      count(solid.kind);
      tally(solid.exact, shell.faces.length);
    } else addFaces(g, shell);
    return g;
  });

  // nothing in the file could be read as a surface (unbounded faces): the triangle path says why
  if (stats.skipped === stats.faces) return null;
  const title = titleOf(productName(doc.entities), name);
  const rootAttrs = { version: '1' };
  if (UNIT[doc.unit]) rootAttrs.unit = UNIT[doc.unit];
  const root = h('es3d', rootAttrs, h('title', {}, title));
  for (const [hex, id] of materials) root.appendChild(h('material', { id, color: hex }));
  const holder = up === 'z' ? root.appendChild(h('group', { name: 'z-up', rotation: '-90,0,0' })) : root;
  for (const g of groups) holder.appendChild(g);
  const { summary, coverage } = describeStats(stats);
  const comment = new Comment(` Converted from STEP: ${summary}. `);
  const text = serialize(new Document({ root, syntax: 'xml', leading: [comment] }), { pretty: true, comments: true });
  const unitNote = doc.unit ? ` Coordinates are in ${doc.unit} and were not rescaled.` : ' The file does not name a length unit; coordinates were used as written.';
  return { text, note: `STEP B-rep: ${summary}. ${coverage}${unitNote}${up === 'z' ? ' Turned from Z-up to Y-up by the outer group.' : ''}`, stats };
}


