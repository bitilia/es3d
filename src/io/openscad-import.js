// OpenSCAD import. The program is read here, not run by the OpenSCAD binary.
//
// Positional parameters are in the order of the OpenSCAD sources (primitives.cc,
// LinearExtrudeNode.cc and others). An omitted r2 stays 1; a named r sets both radii.
// linear_extrude's height defaults to 100. Angles are in degrees. $fn sets segments;
// without it a curve stays an exact ES3D solid.
//
// Primitives, extrusions, modules, functions, for, if and affine transforms are
// evaluated. difference, intersection, hull, minkowski and offset have no ES3D
// equivalent: their children are kept and noted, except that a flat difference becomes
// holes in the outline.
//
// OpenSCAD is Z-up. Every solid is turned −90° about X, (x, y, z) → (x, z, −y), the
// inverse of what the exporter writes.

import * as mat4 from '../math/mat4.js';
import { matrixToTransformString } from '../transform/transform.js';
import { colorToShortHex, parseColor } from '../format/colors.js';
import { mulberry32 } from '../math/random.js';
import { DIGITS, n } from './text-encode.js';
import { decimal, isDigit } from './text-scan.js';
import { fixedList, intList } from './text-writer.js';
import { parseSTL, weldTriangles } from './stl.js';

const UNDEF = Symbol('undef');
const RX90 = (() => { const m = mat4.createF64(); mat4.fromEulerDeg(m, 90, 0, 0); return m; })();
const RXM90 = (() => { const m = mat4.createF64(); mat4.fromEulerDeg(m, -90, 0, 0); return m; })();

/**
 * @param {string} text
 * @param {{files?: {name: string, bytes: Uint8Array}[]}} [opts]
 * @returns {{text: string, notes: string[]}}
 */
export function importOpenSCAD(text, { files = [] } = {}) {
  const tally = new Map();
  const add = (key, k = 1) => tally.set(key, (tally.get(key) || 0) + k);
  const missing = new Set();
  const unknown = new Set();
  const lib = new Map();
  for (const f of files) lib.set(companionPath(f.name), f);

  const prog = parseProgram(text);
  stamp(prog.body, '');
  const base = new Scope(null);
  base.vars.set('$fn', 0);
  base.vars.set('$fa', 12);
  base.vars.set('$fs', 2);
  base.vars.set('PI', Math.PI);
  const leaves = [];
  const env = { add, missing, unknown, lib, base, files: [], seed: 1, depth: 0, copies: 0, only: [], onlySeen: false };
  try {
    execute(prog.body, childScope(base), leaves, env);
  } catch (e) {
    if (e instanceof RangeError) throw new Error('The OpenSCAD program recurses too deeply to read here.');
    throw e;
  }
  const produced = env.onlySeen ? env.only : leaves;
  const flats = produced.filter((leaf) => leaf.dim === 2).length;
  if (flats) add('flat', flats);

  const notes = [];
  const say = (key, one, many) => {
    const k = tally.get(key);
    if (k) notes.push(`${k.toLocaleString('en-US')} ${k === 1 ? one : many}`);
  };
  say('difference', 'difference was not subtracted; its solids are all in the scene.', 'differences were not subtracted; their solids are all in the scene.');
  say('intersection', 'intersection was not clipped; its solids are all in the scene.', 'intersections were not clipped; their solids are all in the scene.');
  say('hull', 'hull was not computed; the children are in the scene instead.', 'hulls were not computed; the children are in the scene instead.');
  say('minkowski', 'minkowski sum was not computed; the children are in the scene instead.', 'minkowski sums were not computed; the children are in the scene instead.');
  say('offset', 'offset was not applied.', 'offsets were not applied.');
  say('resize', 'resize was not applied.', 'resizes were not applied.');
  say('projection', 'projection was left as the original solid.', 'projections were left as the original solids.');
  say('flat-diff', 'flat difference was written as holes in the first outline, without clipping overlaps.', 'flat differences were written as holes in the first outline, without clipping overlaps.');
  say('twist', 'extrusion dropped a twist or taper.', 'extrusions dropped a twist or taper.');
  say('direction', 'extrusion did not run along +Z; it was given that length along Z.', 'extrusions did not run along +Z; they were given that length along Z.');
  say('sweep', 'rotate_extrude with a negative angle was swept the other way.', 'rotate_extrude calls with a negative angle were swept the other way.');
  say('flat', 'flat shape was imported as a surface.', 'flat shapes were imported as surfaces.');
  say('disabled', 'object was disabled with * or %.', 'objects were disabled with * or %.');
  say('only', 'show-only subtree was kept and the rest of the file was left out.', 'show-only subtrees were kept and the rest of the file was left out.');
  say('rands', 'rands() call was given repeatable numbers, which are not the ones OpenSCAD picks.', 'rands() calls were given repeatable numbers, which are not the ones OpenSCAD picks.');
  say('text', 'text() was omitted (there is no font).', 'text() calls were omitted (there is no font).');
  say('import-skip', 'import() was omitted (only STL companions are read).', 'import() calls were omitted (only STL companions are read).');
  if (missing.size) notes.push(`Missing included file${missing.size === 1 ? '' : 's'}: ${[...missing].join(', ')}.`);
  if (unknown.size) notes.push(`Unknown module${unknown.size === 1 ? '' : 's'}: ${[...unknown].join(', ')}.`);

  const markup = emitDocument(produced.filter((leaf) => leaf.dim === 3 || leaf.dim === 2));
  return { text: markup, notes };
}

function companionPath(name, parent = '') {
  const parts = parent.split('/').slice(0, -1);
  for (const part of String(name).replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function companion(file, env) {
  const path = companionPath(file, env.files.at(-1) ?? env.lookupFrom);
  if (env.lib.has(path)) return path;
  // A browser file picker may only supply the name, without its directory.
  return path.split('/').pop();
}

/** Remember which file a statement came from, so later include, use and import lookups stay in that folder. */
function stamp(node, file) {
  if (!node || node === NOTHING || node.from !== undefined) return;
  node.from = file;
  if (Array.isArray(node)) {
    for (const stmt of node) stamp(stmt, file);
    return;
  }
  stamp(node.body, file);
  stamp(node.else, file);
  stamp(node.child, file);
}

function emitDocument(leaves) {
  const solids = [];
  for (const leaf of leaves) {
    const solid = leaf.dim === 2 ? promote2D(leaf) : leaf;
    if (!solid) continue;
    const matrix = toEs(solid);
    solids.push({ solid, matrix, color: leaf.color, key: JSON.stringify(solid.shape) });
  }
  const counts = new Map();
  for (const { key } of solids) counts.set(key, (counts.get(key) || 0) + 1);
  const defs = new Map();
  let seq = 0;
  const lines = [];
  const defLines = [];
  for (const s of solids) {
    const { key } = s;
    const attrs = {};
    if (s.color) attrs.color = s.color;
    const transform = matrixToTransformString(s.matrix, (v) => n(v));
    if (transform) attrs.transform = transform;
    if (counts.get(key) > 1) {
      if (!defs.has(key)) {
        const id = `s${seq++}`;
        defs.set(key, id);
        defLines.push(shapeTag(s.solid.shape, { id }));
      }
      attrs.ref = defs.get(key);
      lines.push(shapeTag(null, attrs, 'use'));
    } else lines.push(shapeTag(s.solid.shape, attrs));
  }
  const body = [];
  if (defLines.length) body.push(`<defs>\n${defLines.map((l) => '  ' + l).join('\n')}\n</defs>`);
  body.push(...lines);
  return `<es3d version="1">\n${body.map((l) => '  ' + l).join('\n')}\n</es3d>\n`;
}

function promote2D(leaf) {
  if (leaf.kind === 'square') {
    return { dim: 3, matrix: leaf.matrix, shape: { kind: 'plane', width: leaf.w, depth: leaf.h }, color: leaf.color, axis: 'y' };
  }
  const baked = bakeProfile([leaf], leaf.matrix);
  if (!baked) return null;
  return { dim: 3, matrix: leaf.matrix, shape: { kind: 'path', d: baked.d, fillRule: baked.evenodd ? 'evenodd' : '' }, color: leaf.color, axis: 'z' };
}

/** OpenSCAD Z-up matrix to an ES3D matrix. Cylinders and planes also swap their local axis. */
function toEs(solid) {
  const local = solid.axis === 'y' ? RX90 : mat4.createF64();
  return mul(mul(RXM90, solid.matrix), local);
}

function shapeTag(shape, attrs, name) {
  const a = { ...attrs };
  if (shape) Object.assign(a, shapeAttrs(shape));
  const body = Object.entries(a).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
  return `<${name || shape.kind}${body ? ' ' + body : ''}/>`;
}

function shapeAttrs(shape) {
  const seg = (v) => (v ? String(v) : '');
  if (shape.kind === 'box') return { size: shape.size.map((v) => n(v)).join(' ') };
  if (shape.kind === 'sphere') return { radius: n(shape.radius), segments: seg(shape.segments) };
  if (shape.kind === 'cylinder') {
    const a = { radius: n(shape.radius), height: n(shape.height), segments: seg(shape.segments) };
    if (Math.abs(shape.radiusTop - shape.radius) > 1e-9) a.radiusTop = n(shape.radiusTop);
    return a;
  }
  if (shape.kind === 'cone') return { radius: n(shape.radius), height: n(shape.height), segments: seg(shape.segments) };
  if (shape.kind === 'plane') return { size: `${n(shape.width)} ${n(shape.depth)}` };
  if (shape.kind === 'torus') return { radius: n(shape.radius), tube: n(shape.tube), arc: shape.arc < 360 - 1e-6 ? n(shape.arc) : '', segments: seg(shape.segments), tubeSegments: seg(shape.tubeSegments) };
  if (shape.kind === 'extrude') return { d: shape.d, depth: n(shape.depth), center: shape.center ? 'true' : '', fillRule: shape.fillRule || '' };
  if (shape.kind === 'revolve') return { d: shape.d, angle: shape.angle < 360 - 1e-6 ? n(shape.angle) : '', segments: seg(shape.segments), fillRule: shape.fillRule || '' };
  if (shape.kind === 'path') return { d: shape.d, fillRule: shape.fillRule || '' };
  if (shape.kind === 'polygon') return { points: shape.points.map((v) => n(v)).join(' ') };
  if (shape.kind === 'mesh') return { positions: fixedList(shape.positions, DIGITS), indices: intList(shape.indices) };
  return {};
}

function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// --- execution ----------------------------------------------------------------

/** The most copies one file's loops may make, and the longest range. */
const MAX_LOOP = 100000;
const MAX_MODULE_DEPTH = 1000;

/**
 * Statements with the text of every include in its place, as OpenSCAD reads
 * them; a file that includes itself is read once.
 */
function withIncludes(stmts, env) {
  if (!stmts.some((s) => s.t === 'include' && s.kind === 'include')) return stmts;
  return stmts.flatMap((stmt) => {
    if (stmt.t !== 'include' || stmt.kind !== 'include') return [stmt];
    return readFile(stmt.file, env, (body) => withIncludes(body, env)) || [];
  });
}

/** Run `work` on the statements of a companion file; null when it is missing or already being read. */
function readFile(file, env, work) {
  const path = companion(file, env);
  const hit = env.lib.get(path);
  if (!hit) env.missing.add(file);
  if (!hit || env.files.includes(path)) return null;
  env.files.push(path);
  const body = parseProgram(new TextDecoder('utf-8').decode(hit.bytes)).body;
  stamp(body, path);
  const result = work(body);
  env.files.pop();
  return result;
}

/** use <file>: its modules and functions, which see the file's own variables. */
function useFile(stmt, scope, env) {
  readFile(stmt.file, env, (body) => {
    const own = new Scope(env.base);
    execute(body.filter((s) => s.t !== 'call' && s.t !== 'for' && s.t !== 'if' && s.t !== 'modified'), own, [], env);
    for (const table of ['modules', 'functions']) for (const [name, def] of own[table] || []) scope.define(table, name, def);
  });
}

/**
 * Run statements in one scope. Modules and functions can be used before they
 * are defined. A variable has one value in a scope: the last one given,
 * worked out where the first one stands.
 */
function execute(stmts, scope, out, env) {
  const body = withIncludes(stmts, env);
  const last = new Map();
  for (const stmt of body) {
    if (stmt.t === 'module') scope.define('modules', stmt.name, { ...stmt, scope });
    else if (stmt.t === 'function') scope.define('functions', stmt.name, { ...stmt, scope });
    else if (stmt.t === 'assign') last.set(stmt.name, stmt.expr);
  }
  for (const stmt of body) {
    if (stmt.t === 'assign') {
      if (!last.has(stmt.name)) continue;
      scope.vars.set(stmt.name, evalExpr(last.get(stmt.name), scope, env));
      last.delete(stmt.name);
    } else if (stmt.t !== 'module' && stmt.t !== 'function') evalStmt(stmt, scope, out, env);
  }
}

/** Per kind of statement: run it. Modules, functions and assignments are handled by `execute`. */
const STATEMENTS = {
  block: (stmt, scope, out, env) => execute(stmt.body, childScope(scope), out, env),
  include: (stmt, scope, out, env) => useFile(stmt, scope, env),
  for: evalFor,
  let: (stmt, scope, out, env) => evalStmt(stmt.body, letScope(stmt.bindings, scope, env), out, env),
  if: (stmt, scope, out, env) => evalStmt(truthy(evalExpr(stmt.cond, scope, env)) ? stmt.body : stmt.else, scope, out, env),
  modified: evalModified,
  call: evalCall,
};

function evalStmt(stmt, scope, out, env) {
  if (!stmt) return;
  const prev = env.lookupFrom;
  if (stmt.from !== undefined) env.lookupFrom = stmt.from;
  try {
    if (stmt.t === 'module' || stmt.t === 'function' || stmt.t === 'assign') execute([stmt], childScope(scope), out, env);
    else if (Object.hasOwn(STATEMENTS, stmt.t)) STATEMENTS[stmt.t](stmt, scope, out, env);
  } finally {
    env.lookupFrom = prev;
  }
}

/** * and % leave a statement out, ! keeps only it, and # only highlights it. */
function evalModified(stmt, scope, out, env) {
  if (stmt.mod === '*' || stmt.mod === '%') env.add('disabled');
  else if (stmt.mod === '!') {
    const kept = [];
    evalStmt(stmt.body, scope, kept, env);
    env.onlySeen = true;
    for (const leaf of kept) env.only.push(leaf);
    env.add('only');
  } else evalStmt(stmt.body, scope, out, env);
}

/** A scope with the bindings of a let; each one sees those before it. */
function letScope(bindings, scope, env) {
  const inner = childScope(scope);
  for (const b of bindings) inner.vars.set(b.name, evalExpr(b.expr, inner, env));
  return inner;
}

/** Call visit(scope) for every combination of a for's bindings, or every step of the C style. */
function eachStep(loop, scope, env, visit) {
  const step = (inner) => {
    if (++env.copies > MAX_LOOP) throw new Error(`An OpenSCAD for-loop expands past ${MAX_LOOP} copies.`);
    visit(inner);
  };
  if (loop.next) {
    let inner = letScope(loop.bindings, scope, env);
    while (truthy(evalExpr(loop.cond, inner, env))) {
      step(inner);
      const values = loop.next.map((b) => [b.name, evalExpr(b.expr, inner, env)]);
      inner = childScope(inner);
      for (const [name, value] of values) inner.vars.set(name, value);
    }
    return;
  }
  const bind = (i, outer) => {
    if (i === loop.bindings.length) {
      step(outer);
      return;
    }
    const { name, expr } = loop.bindings[i];
    for (const value of iterable(evalExpr(expr, outer, env))) {
      const inner = childScope(outer);
      inner.vars.set(name, value);
      bind(i + 1, inner);
    }
  };
  bind(0, scope);
}

function evalFor(stmt, scope, out, env) {
  if (stmt.name === 'intersection_for') env.add('intersection');
  env.copies = 0;
  eachStep(stmt, scope, env, (inner) => evalStmt(stmt.body, inner, out, env));
}

function evalCall(stmt, scope, out, env) {
  const args = mapParams(stmt.name, bindArgs(stmt.args, scope, env), scope);
  const inner = childScope(scope);
  for (const [name, value] of Object.entries(args)) if (name.startsWith('$')) inner.vars.set(name, value);
  builtin(stmt.name, args, stmt.child, inner, out, env);
}

const withMatrix = (scope, m) => {
  const s = childScope(scope);
  s.matrix = mul(scope.matrix, m);
  return s;
};

/** A module that moves its children by the matrix its arguments give. */
const placing = (matrix) => ({ args, child, scope, out, env }) => evalStmt(child, withMatrix(scope, matrix(args)), out, env);
/** A module whose children are kept as they are. */
const passing = ({ child, scope, out, env }) => evalStmt(child, scope, out, env);
/** An operation ES3D cannot say: the children are kept and the notes name it. */
const unsupported = (call) => {
  call.env.add(call.name);
  passing(call);
};

function difference({ name, child, scope, out, env }) {
  const parts = [];
  evalStmt(child, scope, parts, env);
  if (name === 'difference' && parts.length && parts.every((p) => p.dim === 2)) {
    env.add('flat-diff');
    const baked = bakeProfile(parts, scope.matrix);
    if (baked) out.push({ dim: 2, kind: 'poly', matrix: scope.matrix, loops: baked.loops || [], d: baked.d, evenodd: true, color: scope.color });
    return;
  }
  env.add(name);
  for (const part of parts) out.push(part);
}

/** The built-in modules; each gets {name, args, child, scope, out, env}. */
const BUILTINS = {
  union: passing,
  group: passing,
  render: passing,
  difference,
  intersection: difference,
  hull: unsupported,
  minkowski: unsupported,
  offset: unsupported,
  resize: unsupported,
  projection: unsupported,
  translate: placing((args) => {
    const v = arg(args, 'v', [0, 0, 0]);
    refuseNonFiniteSize(v, 'translate vector');
    return translation(...vec3(v));
  }),
  rotate: placing((args) => rotationOf(args)),
  scale: placing((args) => scaleOf(arg(args, 'v', 1))),
  mirror: placing((args) => {
    const v = arg(args, 'v', [0, 0, 1]);
    refuseNonFiniteSize(v, 'mirror vector');
    return mirrorOf(vec3(v));
  }),
  multmatrix: placing((args) => matrixOf(arg(args, 'm', null))),
  color({ args, child, scope, out, env }) {
    const s = childScope(scope);
    s.color = colorOf(args) || scope.color;
    evalStmt(child, s, out, env);
  },
  linear_extrude: ({ args, child, scope, out, env }) => extrude(args, child, scope, out, env),
  rotate_extrude: ({ args, child, scope, out, env }) => revolve(args, child, scope, out, env),
  cube: ({ args, scope, out }) => cube(args, scope, out),
  sphere: ({ args, scope, out }) => sphere(args, scope, out),
  cylinder: ({ args, scope, out }) => cylinder(args, scope, out),
  square: ({ args, scope, out }) => square(args, scope, out),
  circle: ({ args, scope, out }) => circle(args, scope, out),
  polygon: ({ args, scope, out }) => polygon(args, scope, out),
  polyhedron: ({ args, scope, out }) => polyhedron(args, scope, out),
  text: ({ env }) => env.add('text'),
  import: ({ args, scope, out, env }) => importMesh(args, scope, out, env),
  echo: passing,
  assert: passing,
  children: ({ args, scope, out, env }) => childrenOf(args, scope, out, env),
};

function builtin(name, args, child, scope, out, env) {
  if (Object.hasOwn(BUILTINS, name)) BUILTINS[name]({ name, args, child, scope, out, env });
  else userModule(name, args, child, scope, out, env);
}

function userModule(name, args, child, scope, out, env) {
  const mod = scope.find('modules', name);
  if (!mod) {
    env.unknown.add(name);
    return;
  }
  if (env.depth >= MAX_MODULE_DEPTH) throw new Error(`OpenSCAD module ${name} recurses more than ${MAX_MODULE_DEPTH} deep.`);
  env.depth++;
  // the body sees the names where the module was defined, and is placed where it is called
  const inner = childScope(mod.scope, scope);
  bindParams(mod.params, (p) => args[p.name], inner, env);
  inner.children = { list: childList(child), scope };
  inner.vars.set('$children', inner.children.list.length);
  evalStmt(mod.body, inner, out, env);
  env.depth--;
}

/** Give each parameter its argument, else its default, else undef. */
function bindParams(params, given, inner, env) {
  params.forEach((p, i) => {
    let value = given(p, i);
    if (value === undefined) value = p.def ? evalExpr(p.def, inner, env) : UNDEF;
    inner.vars.set(p.name, value);
  });
}

function cube(args, scope, out) {
  let size = arg(args, 'size', [1, 1, 1]);
  refuseNonFiniteSize(size, 'cube size');
  if (typeof size === 'number') size = [size, size, size];
  size = vec3(size);
  if (size.some((v) => !(v > 0))) return;
  const center = truthy(args.center);
  const m = center ? scope.matrix : mul(scope.matrix, translation(size[0] / 2, size[1] / 2, size[2] / 2));
  out.push({ dim: 3, matrix: m, shape: { kind: 'box', size }, color: scope.color, axis: 'z' });
}

function sphere(args, scope, out) {
  const found = lookupRadius(args, 'd', 'r');
  const r = found === undefined ? 1 : found;
  if (!(r > 0)) return;
  const fn = fragments(r, scope);
  out.push({ dim: 3, matrix: scope.matrix, shape: { kind: 'sphere', radius: r, segments: explicitFn(scope) ? fn : 0 }, color: scope.color, axis: 'z' });
}

function cylinder(args, scope, out) {
  if (typeof args.h === 'number' && !Number.isFinite(args.h)) throw new Error('OpenSCAD cylinder height must be a finite number.');
  const h = typeof args.h === 'number' && Number.isFinite(args.h) ? args.h : 1;
  const r = lookupRadius(args, 'd', 'r');
  const bottomNamed = lookupRadius(args, 'd1', 'r1');
  const topNamed = lookupRadius(args, 'd2', 'r2');
  let r1 = 1;
  let r2 = 1;
  if (r !== undefined) { r1 = r; r2 = r; }
  if (bottomNamed !== undefined) r1 = bottomNamed;
  if (topNamed !== undefined) r2 = topNamed;
  if (!(h > 0) || r1 < 0 || r2 < 0 || (r1 === 0 && r2 === 0)) return;
  const center = truthy(args.center);
  const m = center ? scope.matrix : mul(scope.matrix, translation(0, 0, h / 2));
  const fn = explicitFn(scope) ? fragments(Math.max(r1, r2), scope) : 0;
  if (r1 === 0) {
    out.push({ dim: 3, matrix: mul(m, rotationXYZ(180, 0, 0)), shape: { kind: 'cone', radius: r2, height: h, segments: fn }, color: scope.color, axis: 'y' });
    return;
  }
  if (r2 === 0) {
    out.push({ dim: 3, matrix: m, shape: { kind: 'cone', radius: r1, height: h, segments: fn }, color: scope.color, axis: 'y' });
    return;
  }
  out.push({ dim: 3, matrix: m, shape: { kind: 'cylinder', radius: r1, radiusTop: r2, height: h, segments: fn }, color: scope.color, axis: 'y' });
}

function square(args, scope, out) {
  let size = arg(args, 'size', [1, 1]);
  refuseNonFiniteSize(size, 'square size');
  if (typeof size === 'number') size = [size, size];
  const w = num(size[0], 1), h = num(size[1], w);
  if (!(w > 0) || !(h > 0)) return;
  const center = truthy(args.center);
  const m = center ? scope.matrix : mul(scope.matrix, translation(w / 2, h / 2, 0));
  out.push({ dim: 2, kind: 'square', w, h, matrix: m, color: scope.color });
}

function circle(args, scope, out) {
  const found = lookupRadius(args, 'd', 'r');
  const r = found === undefined ? 1 : found;
  if (!(r > 0)) return;
  out.push({ dim: 2, kind: 'circle', r, fn: fragments(r, scope), matrix: scope.matrix, color: scope.color });
}

function polygon(args, scope, out) {
  const points = asList(arg(args, 'points', []));
  const paths = args.paths !== undefined ? asList(args.paths).map(asList) : null;
  const loops = [];
  const use = paths || [points.map((_, i) => i)];
  for (const path of use) {
    const loop = [];
    for (const index of path) {
      const p = points[index | 0];
      if (Array.isArray(p)) loop.push(num(p[0], 0), num(p[1], 0));
    }
    if (loop.length >= 6) loops.push(loop);
  }
  if (!loops.length) return;
  out.push({ dim: 2, kind: 'poly', loops, matrix: scope.matrix, color: scope.color, evenodd: loops.length > 1 });
}

function polyhedron(args, scope, out) {
  const pts = asList(arg(args, 'points', []));
  const faces = asList(args.faces !== undefined ? args.faces : args.triangles || []);
  const positions = [];
  for (const p of pts) positions.push(num(p[0], 0), num(p[1], 0), num(p[2], 0));
  const indices = [];
  for (const face of faces) {
    const idx = asList(face).map((v) => v | 0);
    if (idx.length < 3) continue;
    const rev = idx.slice().reverse();
    for (let i = 1; i < rev.length - 1; i++) indices.push(rev[0], rev[i], rev[i + 1]);
  }
  if (indices.length < 3) return;
  out.push({ dim: 3, matrix: scope.matrix, shape: { kind: 'mesh', positions, indices }, color: scope.color, axis: 'z' });
}

function extrude(args, child, scope, out, env) {
  const height = extrusionLength(args, env);
  const center = truthy(args.center);
  const twist = num(args.twist, 0);
  const scale = args.scale === undefined || args.scale === UNDEF ? 1 : args.scale;
  const scaleFlat = typeof scale === 'number' ? Math.abs(scale - 1) < 1e-9 : Array.isArray(scale) && scale.every((v) => Math.abs(num(v, 1) - 1) < 1e-9);
  if (Math.abs(twist) > 1e-9 || !scaleFlat) env.add('twist');
  const parts = [];
  evalStmt(child, scope, parts, env);
  const flat = parts.filter((p) => p.dim === 2);
  if (!flat.length || !(height > 0)) return;
  if (flat.length === 1 && flat[0].kind === 'circle') {
    const c = circleFrame(flat[0], scope.matrix);
    if (c) {
      const m = mul(scope.matrix, translation(c.x, c.y, center ? 0 : height / 2));
      out.push({ dim: 3, matrix: m, shape: { kind: 'cylinder', radius: c.r, radiusTop: c.r, height, segments: explicitFn(scope) ? flat[0].fn : 0 }, color: scope.color, axis: 'y' });
      return;
    }
  }
  if (flat.length === 1 && flat[0].kind === 'square') {
    const s = squareFrame(flat[0], scope.matrix);
    if (s) {
      const moved = translation(s.x, s.y, center ? 0 : height / 2);
      const local = Math.abs(s.angle) > 1e-9 ? mul(moved, rotationXYZ(0, 0, s.angle)) : moved;
      out.push({ dim: 3, matrix: mul(scope.matrix, local), shape: { kind: 'box', size: [s.w, s.h, height] }, color: scope.color, axis: 'z' });
      return;
    }
  }
  const baked = bakeProfile(flat, scope.matrix);
  if (!baked) return;
  out.push({ dim: 3, matrix: scope.matrix, shape: { kind: 'extrude', d: baked.d, depth: height, center, fillRule: baked.evenodd ? 'evenodd' : '' }, color: scope.color, axis: 'z' });
}

/** OpenSCAD's linear_extrude height vector: v sets the direction, height its length, and a negative Z is dropped. */
function extrusionLength(args, env) {
  if (typeof args.height === 'number' && !Number.isFinite(args.height)) throw new Error('OpenSCAD linear_extrude height must be a finite number.');
  const hasV = Array.isArray(args.v);
  const hasH = typeof args.height === 'number' && Number.isFinite(args.height);
  let dir = hasV ? [num(args.v[0], 0), num(args.v[1], 0), num(args.v[2], 0)] : [0, 0, 1];
  let scalar = hasV ? 1 : 100;
  if (hasH) {
    scalar = args.height;
    const l = Math.hypot(dir[0], dir[1], dir[2]);
    if (l > 1e-12) dir = dir.map((c) => c / l);
  }
  const vec = dir.map((c) => c * scalar);
  if (vec[2] < 0) vec[2] = 0;
  if (Math.abs(vec[0]) > 1e-8 || Math.abs(vec[1]) > 1e-8) env.add('direction');
  return Math.hypot(vec[0], vec[1], vec[2]);
}

function revolve(args, child, scope, out, env) {
  let angle = 360;
  let start = 180;
  if (typeof args.angle === 'number' && Number.isFinite(args.angle)) {
    angle = args.angle;
    start = 0;
    if (angle <= -360 || angle > 360) angle = 360;
  }
  if (typeof args.start === 'number' && Number.isFinite(args.start)) start = args.start;
  if (angle < 0 && angle > -360) env.add('sweep');
  angle = Math.min(360, Math.abs(angle));
  if (angle < 1e-9) return;
  const turned = angle < 360 - 1e-6 && Math.abs(start) > 1e-9;
  const frame = turned ? mul(scope.matrix, rotationXYZ(0, 0, start)) : scope.matrix;
  const parts = [];
  evalStmt(child, scope, parts, env);
  const flat = parts.filter((p) => p.dim === 2);
  if (flat.length === 1 && flat[0].kind === 'circle' && angle >= 360 - 1e-6) {
    const c = circleFrame(flat[0], scope.matrix);
    if (c && Math.abs(c.y) < 1e-6 && c.x > c.r) {
      out.push({ dim: 3, matrix: frame, shape: { kind: 'torus', radius: c.x, tube: c.r, arc: 360, segments: explicitFn(scope) ? fragments(c.x, scope) : 0, tubeSegments: explicitFn(scope) ? flat[0].fn : 0 }, color: scope.color, axis: 'y' });
      return;
    }
  }
  const baked = bakeProfile(flat, scope.matrix);
  if (!baked) return;
  out.push({ dim: 3, matrix: frame, shape: { kind: 'revolve', d: baked.d, angle, segments: explicitFn(scope) ? fragments(1, scope) : 0, fillRule: baked.evenodd ? 'evenodd' : '' }, color: scope.color, axis: 'y' });
}

function importMesh(args, scope, out, env) {
  const file = String(arg(args, 'file', ''));
  const hit = env.lib.get(companion(file, env));
  if (!hit || !/\.stl$/i.test(hit.name)) { env.add('import-skip'); return; }
  const parsed = parseSTL(hit.bytes);
  const welded = weldTriangles(parsed.positions);
  out.push({ dim: 3, matrix: scope.matrix, shape: { kind: 'mesh', positions: Array.from(welded.positions), indices: Array.from(welded.indices) }, color: scope.color, axis: 'z' });
}

/** The children given to the module being run: evaluated where they were written, placed where they are used. */
function childrenOf(args, scope, out, env) {
  const { list, scope: written } = scope.children;
  const pick = args.index === undefined ? list.map((_, i) => i) : iterable(args.index);
  for (const i of pick) if (list[i]) evalStmt(list[i], childScope(written, scope), out, env);
}

function childList(stmt) {
  if (!stmt) return [];
  if (stmt.t !== 'block') return [stmt];
  // assignments and definitions among the children are not children themselves
  const names = stmt.body.filter((s) => s.t === 'assign' || s.t === 'module' || s.t === 'function');
  const list = stmt.body.filter((s) => !names.includes(s));
  return names.length ? list.map((s) => ({ t: 'block', body: [...names, s] })) : list;
}

// --- 2D profiles --------------------------------------------------------------

function bakeProfile(parts, frame) {
  const subs = [];
  let evenodd = false;
  for (const part of parts) {
    if (part.evenodd) evenodd = true;
    if (part.kind === 'circle') {
      const c = circleFrame(part, frame);
      if (!c) continue;
      subs.push(circlePath(c.x, c.y, c.r));
    } else if (part.kind === 'square') {
      const rel = relative(frame, part.matrix);
      const w = part.w / 2, h = part.h / 2;
      const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => apply(rel, x, y, 0));
      subs.push(loopPath(corners.map((p) => [p[0], p[1]])));
    } else if (part.kind === 'poly') {
      if (part.d && sameMatrix(part.matrix, frame)) subs.push(part.d);
      else {
        const rel = relative(frame, part.matrix);
        for (const loop of part.loops || []) {
          const pts = [];
          for (let i = 0; i < loop.length; i += 2) {
            const p = apply(rel, loop[i], loop[i + 1], 0);
            pts.push([p[0], p[1]]);
          }
          subs.push(loopPath(pts));
        }
        if (part.evenodd) evenodd = true;
      }
    }
  }
  if (!subs.length) return null;
  return { d: subs.join(' '), evenodd: evenodd || subs.length > 1 && parts.length > 1, loops: null };
}

function circleFrame(node, frame) {
  const rel = relative(frame, node.matrix);
  if (!planar(rel)) return null;
  const c = apply(rel, 0, 0, 0);
  const px = apply(rel, node.r, 0, 0);
  const py = apply(rel, 0, node.r, 0);
  const rx = Math.hypot(px[0] - c[0], px[1] - c[1]);
  const ry = Math.hypot(py[0] - c[0], py[1] - c[1]);
  if (!(rx > 1e-9) || Math.abs(rx - ry) > 1e-4 * rx) return null;
  return { x: c[0], y: c[1], r: rx };
}

function squareFrame(node, frame) {
  const rel = relative(frame, node.matrix);
  if (!planar(rel)) return null;
  const o = apply(rel, 0, 0, 0);
  const px = apply(rel, 1, 0, 0);
  const py = apply(rel, 0, 1, 0);
  if (Math.abs(px[2] - o[2]) > 1e-6 || Math.abs(py[2] - o[2]) > 1e-6) return null;
  const ax = px[0] - o[0], ay = px[1] - o[1];
  const bx = py[0] - o[0], by = py[1] - o[1];
  const sx = Math.hypot(ax, ay);
  const sy = Math.hypot(bx, by);
  if (!(sx > 1e-9) || !(sy > 1e-9)) return null;
  if (Math.abs(ax * bx + ay * by) > 1e-6 * sx * sy) return null;
  let angle = Math.atan2(ay, ax) * 180 / Math.PI;
  if (Math.abs(Math.abs(angle) - 180) < 1e-6) angle = 0;
  return { x: o[0], y: o[1], w: node.w * sx, h: node.h * sy, angle };
}

function circlePath(x, y, r) {
  return `M ${n(x + r)} ${n(y)} A ${n(r)} ${n(r)} 0 1 1 ${n(x - r)} ${n(y)} A ${n(r)} ${n(r)} 0 1 1 ${n(x + r)} ${n(y)} Z`;
}

function loopPath(pts) {
  if (pts.length < 3) return '';
  let d = `M ${n(pts[0][0])} ${n(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += ` L ${n(pts[i][0])} ${n(pts[i][1])}`;
  return d + ' Z';
}

function planar(m) {
  const z = apply(m, 0, 0, 1);
  const o = apply(m, 0, 0, 0);
  return Math.abs(z[0] - o[0]) < 1e-6 && Math.abs(z[1] - o[1]) < 1e-6 && Math.abs(o[2]) < 1e-6 && Math.abs(z[2] - o[2] - 1) < 1e-4 || Math.abs(z[2] - o[2]) > 0.5 && Math.abs(o[2]) < 1e-6 && Math.abs(z[0] - o[0]) < 1e-6 && Math.abs(z[1] - o[1]) < 1e-6;
}

function sameMatrix(a, b) {
  for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > 1e-8) return false;
  return true;
}

// --- values -------------------------------------------------------------------

/** Names, and where solids go. The maps for modules and functions are made when a scope defines one. */
class Scope {
  /**
   * @param {Scope|null} parent the scope around it in the text, where names are looked up
   * @param {Scope|null} caller the scope it is run from: gives the placement, the colour and $variables
   */
  constructor(parent, caller = parent) {
    this.parent = parent;
    this.caller = caller;
    this.vars = new Map();
    this.modules = null;
    this.functions = null;
    this.matrix = caller ? caller.matrix : mat4.createF64();
    this.color = caller ? caller.color : null;
    this.children = parent ? parent.children : { list: [], scope: this };
  }

  define(table, name, value) {
    if (!this[table]) this[table] = new Map();
    this[table].set(name, value);
  }

  /** The module or function a name stands for here, or null. */
  find(table, name) {
    for (let s = this; s; s = s.parent) if (s[table] && s[table].has(name)) return s[table].get(name);
    return null;
  }

  /** The value of a variable. A $variable comes from the callers, any other from the text around it. */
  value(name) {
    const link = name[0] === '$' ? 'caller' : 'parent';
    for (let s = this; s; s = s[link]) if (s.vars.has(name)) return s.vars.get(name);
    return UNDEF;
  }
}

const childScope = (parent, caller = parent) => new Scope(parent, caller);

function bindArgs(args, scope, env) {
  const named = {};
  const positional = [];
  for (const a of args) {
    const value = evalExpr(a.expr, scope, env);
    if (a.name) named[a.name] = value;
    else positional.push(value);
  }
  named['#n'] = positional.length;
  for (let i = 0; i < positional.length; i++) named['#' + i] = positional[i];
  return named;
}

function mapParams(name, values, scope) {
  const out = {};
  for (const [k, v] of Object.entries(values)) if (!k.startsWith('#')) out[k] = v;
  const order = PARAMS[name] || (scope.find('modules', name)?.params.map((p) => p.name));
  const count = values['#n'] || 0;
  if (order) {
    let p = 0;
    for (let i = 0; i < count; i++) {
      while (p < order.length && out[order[p]] !== undefined) p++;
      if (p < order.length) out[order[p++]] = values['#' + i];
    }
  }
  if (name === 'linear_extrude' && out.height === undefined && out.h !== undefined) out.height = out.h;
  if (name === 'rotate_extrude' && out.angle === undefined && out.a !== undefined) out.angle = out.a;
  return out;
}

function arg(args, name, fallback) {
  if (args[name] !== undefined && args[name] !== UNDEF) return args[name];
  return fallback;
}

function lookupRadius(args, dName, rName) {
  if (typeof args[dName] === 'number') {
    if (!Number.isFinite(args[dName])) throw new Error(`OpenSCAD ${dName} must be a finite number.`);
    return args[dName] / 2;
  }
  if (typeof args[rName] === 'number') {
    if (!Number.isFinite(args[rName])) throw new Error(`OpenSCAD ${rName} must be a finite number.`);
    return args[rName];
  }
  return undefined;
}

/** A size that is present as a number, or as a vector of them, must be finite. */
function refuseNonFiniteSize(size, label) {
  const parts = typeof size === 'number' ? [size] : Array.isArray(size) ? size : [];
  for (const v of parts) {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`OpenSCAD ${label} must be a finite number.`);
  }
}

function explicitFn(scope) {
  const fn = scope.value('$fn');
  return typeof fn === 'number' && fn > 0;
}

function fragments(r, scope) {
  const fn = num(scope.value('$fn'), 0);
  if (fn > 0) return Math.max(3, Math.min(512, Math.round(fn)));
  const fa = num(scope.value('$fa'), 12) || 12;
  const fs = num(scope.value('$fs'), 2) || 2;
  return Math.max(5, Math.min(512, Math.ceil(Math.max(Math.min(360 / fa, (Math.abs(r) * 2 * Math.PI) / fs), 5))));
}

function colorOf(args) {
  const c = args.c !== undefined ? args.c : args['#0'];
  const alpha = args.alpha !== undefined ? num(args.alpha, 1) : null;
  let rgba = null;
  if (typeof c === 'string') rgba = parseColor(c);
  else if (Array.isArray(c)) {
    rgba = [num(c[0], 0), num(c[1], 0), num(c[2], 0), c.length > 3 ? num(c[3], 1) : 1];
  }
  if (!rgba) return null;
  if (alpha != null) rgba[3] = alpha;
  return colorToShortHex(rgba);
}

function rotationOf(args) {
  const a = args.a !== undefined ? args.a : args['#0'];
  const v = args.v;
  refuseNonFiniteSize(a, 'rotate angle');
  refuseNonFiniteSize(v, 'rotate axis');
  if (Array.isArray(a)) return rotationXYZ(num(a[0], 0), num(a[1], 0), num(a[2], 0));
  const deg = num(a, 0);
  const axis = v ? vec3(v) : [0, 0, 1];
  const m = mat4.createF64();
  const rad = deg * Math.PI / 180;
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const x = axis[0] / l, y = axis[1] / l, z = axis[2] / l;
  const s = Math.sin(rad), c = Math.cos(rad), t = 1 - c;
  m[0] = t * x * x + c; m[4] = t * x * y - s * z; m[8] = t * x * z + s * y;
  m[1] = t * x * y + s * z; m[5] = t * y * y + c; m[9] = t * y * z - s * x;
  m[2] = t * x * z - s * y; m[6] = t * y * z + s * x; m[10] = t * z * z + c;
  return m;
}

function rotationXYZ(x, y, z) {
  const m = mat4.createF64();
  mat4.fromEulerDeg(m, x, y, z);
  return m;
}

function scaleOf(v) {
  refuseNonFiniteSize(v, 'scale factor');
  const s = typeof v === 'number' ? [v, v, v] : vec3(v, 1);
  const m = mat4.createF64();
  m[0] = s[0]; m[5] = s[1]; m[10] = s[2];
  return m;
}

function mirrorOf(n) {
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  const x = n[0] / l, y = n[1] / l, z = n[2] / l;
  const m = mat4.createF64();
  m[0] = 1 - 2 * x * x; m[4] = -2 * x * y; m[8] = -2 * x * z;
  m[1] = -2 * y * x; m[5] = 1 - 2 * y * y; m[9] = -2 * y * z;
  m[2] = -2 * z * x; m[6] = -2 * z * y; m[10] = 1 - 2 * z * z;
  return m;
}

function matrixOf(v) {
  refuseNonFiniteSize(v, 'multmatrix entry');
  const rows = asList(v);
  const m = mat4.createF64();
  for (let r = 0; r < 4; r++) {
    const row = asList(rows[r] || [0, 0, 0, r === 3 ? 1 : 0]);
    refuseNonFiniteSize(row, 'multmatrix entry');
    for (let c = 0; c < 4; c++) m[c * 4 + r] = num(row[c], r === c ? 1 : 0);
  }
  return m;
}

function translation(x, y, z) {
  const m = mat4.createF64();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

function mul(a, b) {
  const o = mat4.createF64();
  mat4.multiply(o, a, b);
  return o;
}

function relative(frame, child) {
  const inv = mat4.createF64();
  mat4.invert(inv, frame);
  return mul(inv, child);
}

function apply(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function vec3(v, fallback = 0) {
  if (typeof v === 'number') return [v, v, v];
  if (!Array.isArray(v)) return [fallback, fallback, fallback];
  return [num(v[0], fallback), num(v[1], fallback), num(v[2], fallback)];
}

function num(v, fallback) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function truthy(v) {
  if (v === UNDEF || v == null || v === false) return false;
  if (typeof v === 'number') return v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.length > 0;
  return !!v;
}

function iterable(v) {
  if (v && v.range) return rangeValues(v.start, v.step, v.end);
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [...v];
  return v === undefined || v === UNDEF ? [] : [v];
}

function rangeValues(start, step, end) {
  if (!Number.isFinite(start) || !Number.isFinite(step) || !Number.isFinite(end) || step === 0) return [];
  const n = Math.floor((end - start) / step + 1e-9);
  if (n > MAX_LOOP) throw new Error(`An OpenSCAD range is longer than ${MAX_LOOP}.`);
  const out = [];
  for (let i = 0; i <= n; i++) out.push(start + i * step);
  return out;
}

function asList(v) {
  if (v && v.range) return rangeValues(v.start, v.step, v.end);
  return Array.isArray(v) ? v : [];
}

const PREC = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

const AXES = { x: 0, y: 1, z: 2 };
const isNum = (v) => typeof v === 'number';
const isRange = (v) => !!(v && v.range);

function itemAt(v, i) {
  if (typeof v === 'string') return v[i] !== undefined ? v[i] : UNDEF;
  return Array.isArray(v) && v[i] !== undefined ? v[i] : UNDEF;
}

function negated(v) {
  if (isNum(v)) return -v;
  return Array.isArray(v) ? v.map(negated) : UNDEF;
}

/** Per kind of expression: its value. `ev` evaluates a part of it in the same scope. */
const EVALUATORS = {
  num: (expr) => expr.v,
  str: (expr) => expr.v,
  data: (expr) => expr.v,
  bool: (expr) => expr.v,
  undef: () => UNDEF,
  id: (expr, ev, scope) => scope.value(expr.v),
  list: (expr, ev) => expr.items.map(ev),
  range: (expr, ev) => ({ range: true, start: num(ev(expr.start), 0), step: expr.step ? num(ev(expr.step), 1) : 1, end: num(ev(expr.end), 0) }),
  unary(expr, ev) {
    const v = ev(expr.v);
    if (expr.op === '!') return !truthy(v);
    return expr.op === '-' ? negated(v) : v;
  },
  ternary: (expr, ev) => ev(truthy(ev(expr.cond)) ? expr.body : expr.else),
  index(expr, ev) {
    const v = ev(expr.v);
    const i = ev(expr.i);
    return isNum(i) ? itemAt(v, Math.trunc(i)) : UNDEF;
  },
  dot: (expr, ev) => itemAt(ev(expr.v), AXES[expr.name]),
  call: (expr, ev, scope, env) => callFn(expr, scope, env),
  apply: (expr, ev, scope, env) => callValue(ev(expr.fn), expr.args, scope, env),
  fn: (expr, ev, scope) => ({ fn: true, params: expr.params, expr: expr.expr, scope }),
  let: (expr, ev, scope, env) => evalExpr(expr.body, letScope(expr.bindings, scope, env), env),
  bin(expr, ev) {
    const l = ev(expr.l);
    // the right side is not looked at when the left one decides
    if (expr.op === '&&') return truthy(l) && truthy(ev(expr.r));
    if (expr.op === '||') return truthy(l) || truthy(ev(expr.r));
    return binOp(expr.op, l, ev(expr.r));
  },
  comp(expr, ev, scope, env) {
    const out = [];
    env.copies = 0;
    for (const item of expr.items) generate(item, scope, env, out);
    return out;
  },
};

function evalExpr(expr, scope, env) {
  if (!expr) return UNDEF;
  return EVALUATORS[expr.t](expr, (e) => evalExpr(e, scope, env), scope, env);
}

/** Add what one element of a list stands for: for, if, let and each give any number of items. */
function generate(item, scope, env, out) {
  switch (item.t) {
    case 'gen-for':
      eachStep(item, scope, env, (inner) => generate(item.body, inner, env, out));
      break;
    case 'gen-if': {
      const branch = truthy(evalExpr(item.cond, scope, env)) ? item.body : item.else;
      if (branch) generate(branch, scope, env, out);
      break;
    }
    case 'gen-let':
      generate(item.body, letScope(item.bindings, scope, env), env, out);
      break;
    case 'gen-each': {
      const inner = [];
      generate(item.body, scope, env, inner);
      for (const v of inner) {
        if (Array.isArray(v) || isRange(v)) for (const x of asList(v)) out.push(x);
        else out.push(v);
      }
      break;
    }
    default:
      out.push(evalExpr(item, scope, env));
  }
}

/** Operators on two numbers. */
const NUMBER_OPS = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  // dividing by zero gives inf or nan, as in OpenSCAD
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '^': (a, b) => a ** b,
};
const COMPARISONS = {
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
};

function binOp(op, l, r) {
  if (op === '==') return sameVal(l, r);
  if (op === '!=') return !sameVal(l, r);
  if (COMPARISONS[op]) return typeof l === typeof r && (isNum(l) || typeof l === 'string') ? COMPARISONS[op](l, r) : UNDEF;
  if (isNum(l) && isNum(r)) return NUMBER_OPS[op](l, r);
  if (op === '*') return product(l, r);
  if (op === '/' && Array.isArray(l) && isNum(r)) return l.map((v) => binOp(op, v, r));
  if ((op === '+' || op === '-') && Array.isArray(l) && Array.isArray(r)) return l.slice(0, r.length).map((v, i) => binOp(op, v, r[i]));
  return UNDEF;
}

const dotProduct = (a, b) => a.reduce((sum, v, i) => sum + num(v, 0) * num(b[i], 0), 0);

/** A number scales a list; two vectors give the dot product; a matrix applies to a vector or a matrix. */
function product(l, r) {
  if (isNum(l) && Array.isArray(r)) return r.map((v) => binOp('*', l, v));
  if (Array.isArray(l) && isNum(r)) return l.map((v) => binOp('*', v, r));
  if (!Array.isArray(l) || !Array.isArray(r) || !l.length || !r.length) return UNDEF;
  const rowsLeft = Array.isArray(l[0]), rowsRight = Array.isArray(r[0]);
  if (rowsLeft) return l.map((row) => product(row, r));
  if (l.length !== r.length) return UNDEF;
  if (!rowsRight) return dotProduct(l, r);
  return r[0].map((_, k) => dotProduct(l, r.map((row) => row[k])));
}

function sameVal(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameVal(v, b[i]));
  if (isRange(a) && isRange(b)) return a.start === b.start && a.step === b.step && a.end === b.end;
  return a === b;
}

const toRadians = (v) => (v * Math.PI) / 180;
const toDegrees = (v) => (v * 180) / Math.PI;

function lengthOf(v) {
  if (typeof v === 'string') return v.length;
  return Array.isArray(v) || isRange(v) ? asList(v).length : UNDEF;
}

function crossOf(u, v) {
  const a = vec3(u), b = vec3(v);
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** A value as str() and echo() show it: numbers to six digits, text inside a list in quotes. */
function shown(v, nested = false) {
  if (v === UNDEF) return 'undef';
  if (Number.isNaN(v)) return 'nan';
  if (isNum(v) && !Number.isFinite(v)) return v < 0 ? '-inf' : 'inf';
  if (isNum(v)) return String(Number(v.toPrecision(6)));
  if (typeof v === 'string') return nested ? `"${v}"` : v;
  if (Array.isArray(v)) return `[${v.map((x) => shown(x, true)).join(', ')}]`;
  if (isRange(v)) return `[${shown(v.start)} : ${shown(v.step)} : ${shown(v.end)}]`;
  return String(v.fn ? 'function' : v);
}

/** The value a table of [key, value] rows gives for a key, in between by straight lines. */
function lookupTable(key, table) {
  const rows = asList(table).filter((row) => isNum(row[0]) && isNum(row[1])).sort((a, b) => a[0] - b[0]);
  if (!isNum(key) || !rows.length) return UNDEF;
  const above = rows.findIndex((row) => row[0] >= key);
  if (above < 0) return rows[rows.length - 1][1];
  if (above === 0) return rows[0][1];
  const [k0, v0] = rows[above - 1], [k1, v1] = rows[above];
  return v0 + ((v1 - v0) * (key - k0)) / (k1 - k0);
}

/** A function of numbers, inf and nan included; anything else gives undef. */
const numeric = (fn) => (...args) => (args.length >= fn.length && args.every(isNum) ? fn(...args) : UNDEF);

/** Whether the value to find is this entry of a table, or the entry's column `column`. */
function isMatch(wanted, entry, column) {
  if (column === 0 && sameVal(wanted, entry)) return true;
  return Array.isArray(entry) && column < entry.length && sameVal(wanted, entry[column]);
}

/**
 * search(): where a value stands in a list, or where each character of a text
 * or each item of a list does. One match gives its index and a limit of 0
 * gives them all; with any limit but 1, every item gets a list of its own.
 */
function search(wanted, table, limit = 1, column = 0) {
  const entries = typeof table === 'string' ? [...table] : asList(table);
  const most = limit > 0 ? limit : Infinity;
  const placesOf = (value) => {
    const places = [];
    for (let i = 0; i < entries.length && places.length < most; i++) if (isMatch(value, entries[i], column)) places.push(i);
    return places;
  };
  if (isNum(wanted)) return placesOf(wanted);
  const isText = typeof wanted === 'string';
  if (!isText && !Array.isArray(wanted)) return UNDEF;
  const found = [...wanted].map(placesOf);
  if (limit !== 1) return found;
  // a character that is nowhere is left out; an item of a list keeps its place
  return isText ? found.flat() : found.map((places) => (places.length ? places[0] : places));
}

/** Functions that need the state of the run. */
const RUN_FUNCTIONS = {
  /** Repeatable numbers from our own generator: OpenSCAD's differ, and without a seed they differ on every run. */
  rands(env, low, high, count, seed) {
    if (![low, high, count].every(Number.isFinite)) return UNDEF;
    if (count > MAX_LOOP) throw new Error(`rands() asks for more than ${MAX_LOOP} numbers.`);
    env.add('rands');
    const random = mulberry32(Number.isFinite(seed) ? Math.round(seed * 1000) : env.seed++);
    return Array.from({ length: Math.max(0, Math.floor(count)) }, () => low + (high - low) * random());
  },
};

/** The built-in functions. Angles are in degrees. */
const FUNCTIONS = {
  sin: numeric((a) => Math.sin(toRadians(a))),
  cos: numeric((a) => Math.cos(toRadians(a))),
  tan: numeric((a) => Math.tan(toRadians(a))),
  asin: numeric((v) => toDegrees(Math.asin(clamp1(v)))),
  acos: numeric((v) => toDegrees(Math.acos(clamp1(v)))),
  atan: numeric((v) => toDegrees(Math.atan(v))),
  atan2: numeric((y, x) => toDegrees(Math.atan2(y, x))),
  abs: numeric((v) => Math.abs(v)),
  ceil: numeric((v) => Math.ceil(v)),
  floor: numeric((v) => Math.floor(v)),
  // halves go away from zero
  round: numeric((v) => Math.sign(v) * Math.round(Math.abs(v))),
  sqrt: numeric((v) => Math.sqrt(v)),
  pow: numeric((a, b) => a ** b),
  ln: numeric((v) => Math.log(v)),
  log: numeric((v) => Math.log10(v)),
  exp: numeric((v) => Math.exp(v)),
  sign: numeric((v) => Math.sign(v)),
  min: (...args) => extreme(args, (a, b) => a < b),
  max: (...args) => extreme(args, (a, b) => a > b),
  search,
  len: lengthOf,
  norm: (v) => (Array.isArray(v) ? Math.hypot(...v.map((x) => num(x, 0))) : 0),
  cross: crossOf,
  concat: (...args) => args.flat(),
  str: (...args) => args.map((v) => shown(v)).join(''),
  chr: (...args) => args.flatMap(iterable).map((v) => String.fromCodePoint(num(v, 32))).join(''),
  ord: (v) => (typeof v === 'string' && v ? v.codePointAt(0) : UNDEF),
  lookup: lookupTable,
  is_undef: (v) => v === undefined || v === UNDEF,
  is_num: isNum,
  is_bool: (v) => typeof v === 'boolean',
  is_string: (v) => typeof v === 'string',
  is_list: (v) => Array.isArray(v),
  is_function: (v) => !!(v && v.fn),
};

function callFn({ name, args }, scope, env) {
  if (Object.hasOwn(FUNCTIONS, name)) return FUNCTIONS[name](...args.map((a) => evalExpr(a.expr, scope, env)));
  if (Object.hasOwn(RUN_FUNCTIONS, name)) return RUN_FUNCTIONS[name](env, ...args.map((a) => evalExpr(a.expr, scope, env)));
  return callValue(scope.find('functions', name) || scope.value(name), args, scope, env);
}

/** Call a named function or a function value. */
function callValue(fn, args, scope, env) {
  if (!fn || !fn.params) return UNDEF;
  const given = bindArgs(args, scope, env);
  const inner = childScope(fn.scope, scope);
  bindParams(fn.params, (p, i) => (given[p.name] !== undefined ? given[p.name] : given[`#${i}`]), inner, env);
  return evalExpr(fn.expr, inner, env);
}

/** A value a rounding error outside [-1, 1], put back; one further out stays, and has no angle. */
function clamp1(v) {
  return Math.abs(v) > 1 && Math.abs(v) < 1 + 1e-12 ? Math.sign(v) : v;
}

function extreme(args, better) {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  if (!values.length || !values.every(isNum)) return UNDEF;
  return values.reduce((best, v) => (better(v, best) ? v : best));
}

// --- parser -------------------------------------------------------------------

function parseProgram(text) {
  const p = new Parser(lex(text));
  const body = [];
  while (!p.end()) body.push(p.stmt());
  return { body };
}

const MODIFIERS = new Set(['*', '!', '#', '%']);
const NOTHING = { t: 'block', body: [] };

class Parser {
  constructor(tokens) {
    this.toks = tokens;
    this.i = 0;
  }

  cur() { return this.toks[this.i]; }
  end() { return this.cur().t === 'eof'; }
  is(t, v) {
    const c = this.toks[this.i];
    return c.t === t && (v === undefined || c.v === v);
  }

  eat(t, v) {
    if (!this.is(t, v)) this.fail(`expected ${v || t}`);
    return this.toks[this.i++];
  }

  /** Whether the next token is this one, which is then passed. */
  take(t, v) {
    const hit = this.is(t, v);
    if (hit) this.i++;
    return hit;
  }

  fail(msg) { throw new Error(`OpenSCAD line ${this.cur().line}: ${msg}`); }

  stmt() {
    if (this.take('punct', ';')) return NOTHING;
    if (this.is('punct', '{')) return this.block();
    if (this.is('punct') && MODIFIERS.has(this.cur().v)) return { t: 'modified', mod: this.eat('punct').v, body: this.stmt() };
    if (!this.is('id')) this.fail(`unexpected ${this.cur().v || this.cur().t}`);
    const word = this.cur().v;
    return Object.hasOwn(KEYWORDS, word) ? KEYWORDS[word](this) : this.assignOrCall();
  }

  assignOrCall() {
    const name = this.eat('id').v;
    if (this.take('punct', '=')) {
      const expr = this.expr();
      this.take('punct', ';');
      return { t: 'assign', name, expr };
    }
    const args = this.is('punct', '(') ? this.args() : [];
    let child = null;
    if (this.startsStmt()) child = this.stmt();
    else this.take('punct', ';');
    return { t: 'call', name, args, child };
  }

  startsStmt() {
    if (this.is('punct')) return this.is('punct', '{') || MODIFIERS.has(this.cur().v);
    return this.is('id') && !this.is('id', 'else');
  }

  block() {
    this.eat('punct', '{');
    const body = [];
    while (!this.is('punct', '}') && !this.end()) body.push(this.stmt());
    this.eat('punct', '}');
    return { t: 'block', body };
  }

  include() {
    const kind = this.eat('id').v;
    const file = this.eat('file').v;
    this.take('punct', ';');
    return { t: 'include', kind, file };
  }

  module() {
    this.eat('id', 'module');
    const name = this.eat('id').v;
    const params = this.is('punct', '(') ? this.params() : [];
    return { t: 'module', name, params, body: this.stmt() };
  }

  fn() {
    this.eat('id', 'function');
    const name = this.eat('id').v;
    const params = this.params();
    this.eat('punct', '=');
    const expr = this.expr();
    this.take('punct', ';');
    return { t: 'function', name, params, expr };
  }

  forStmt() {
    const name = this.eat('id').v;
    return { t: 'for', name, ...this.forHead(), body: this.stmt() };
  }

  /** (i = list, …), or (i = start; condition; i = next) as lists allow. */
  forHead() {
    this.eat('punct', '(');
    const head = { bindings: this.bindings(), cond: null, next: null };
    if (this.take('punct', ';')) {
      head.cond = this.expr();
      this.eat('punct', ';');
      head.next = this.bindings();
    }
    this.eat('punct', ')');
    return head;
  }

  condition() {
    this.eat('id', 'if');
    this.eat('punct', '(');
    const cond = this.expr();
    this.eat('punct', ')');
    return cond;
  }

  ifStmt() {
    const cond = this.condition();
    const body = this.stmt();
    return { t: 'if', cond, body, else: this.take('id', 'else') ? this.stmt() : null };
  }

  letHead() {
    this.eat('id');
    this.eat('punct', '(');
    const bindings = this.bindings();
    this.eat('punct', ')');
    return bindings;
  }

  letStmt() {
    return { t: 'let', bindings: this.letHead(), body: this.stmt() };
  }

  bindings() {
    const list = [];
    while (this.is('id')) {
      const name = this.eat('id').v;
      this.eat('punct', '=');
      list.push({ name, expr: this.expr() });
      if (!this.take('punct', ',')) break;
    }
    return list;
  }

  /** Items in round brackets, separated by commas; a last comma is allowed. */
  bracketed(item) {
    this.eat('punct', '(');
    const list = [];
    while (!this.is('punct', ')')) {
      list.push(item());
      if (!this.take('punct', ',')) break;
    }
    this.eat('punct', ')');
    return list;
  }

  params() {
    return this.bracketed(() => {
      const name = this.eat('id').v;
      return { name, def: this.take('punct', '=') ? this.expr() : null };
    });
  }

  args() {
    return this.bracketed(() => {
      const next = this.toks[this.i + 1];
      if (!this.is('id') || next.t !== 'punct' || next.v !== '=') return { name: null, expr: this.expr() };
      const name = this.eat('id').v;
      this.eat('punct', '=');
      return { name, expr: this.expr() };
    });
  }

  expr() {
    const cond = this.binary(1);
    if (!this.take('punct', '?')) return cond;
    const body = this.expr();
    this.eat('punct', ':');
    return { t: 'ternary', cond, body, else: this.expr() };
  }

  /** Operators that bind at least as tightly as `min`. */
  binary(min) {
    let left = this.unary();
    while (this.is('punct') && PREC[this.cur().v] >= min) {
      const op = this.eat('punct').v;
      left = { t: 'bin', op, l: left, r: this.binary(PREC[op] + 1) };
    }
    return left;
  }

  unary() {
    if (this.is('punct', '!') || this.is('punct', '+') || this.is('punct', '-')) {
      const op = this.eat('punct').v;
      return { t: 'unary', op, v: this.unary() };
    }
    const base = this.postfix(this.primary());
    // a power binds tighter than a sign before it, and to the right
    return this.take('punct', '^') ? { t: 'bin', op: '^', l: base, r: this.unary() } : base;
  }

  postfix(v) {
    for (;;) {
      if (this.take('punct', '.')) v = { t: 'dot', v, name: this.eat('id').v };
      else if (this.take('punct', '[')) {
        v = { t: 'index', v, i: this.expr() };
        this.eat('punct', ']');
      } else if (this.is('punct', '(')) v = { t: 'apply', fn: v, args: this.args() };
      else return v;
    }
  }

  primary() {
    const { t, v } = this.cur();
    if (t === 'num' || t === 'str' || t === 'data') {
      this.i++;
      return { t, v };
    }
    if (t === 'id') {
      if (Object.hasOwn(WORDS, v)) return WORDS[v](this);
      this.i++;
      return this.is('punct', '(') ? { t: 'call', name: v, args: this.args() } : { t: 'id', v };
    }
    if (this.is('punct', '[')) return this.list();
    if (!this.take('punct', '(')) this.fail(`unexpected ${v || t}`);
    const e = this.expr();
    this.eat('punct', ')');
    return e;
  }

  list() {
    this.eat('punct', '[');
    const items = [];
    while (!this.is('punct', ']')) {
      items.push(this.element());
      if (items.length === 1 && this.take('punct', ':')) return this.range(items[0]);
      if (!this.take('punct', ',')) break;
    }
    this.eat('punct', ']');
    return { t: items.some((e) => e.t.startsWith('gen-')) ? 'comp' : 'list', items };
  }

  range(start) {
    const second = this.expr();
    const third = this.take('punct', ':') ? this.expr() : null;
    this.eat('punct', ']');
    return third ? { t: 'range', start, step: second, end: third } : { t: 'range', start, step: null, end: second };
  }

  /** An item of a list: an expression, or for, if, let or each. */
  element() {
    if (this.is('id', 'for')) {
      this.eat('id');
      return { t: 'gen-for', ...this.forHead(), body: this.element() };
    }
    if (this.is('id', 'if')) {
      const cond = this.condition();
      const body = this.element();
      return { t: 'gen-if', cond, body, else: this.take('id', 'else') ? this.element() : null };
    }
    if (this.is('id', 'let')) return { t: 'gen-let', bindings: this.letHead(), body: this.element() };
    if (this.take('id', 'each')) return { t: 'gen-each', body: this.element() };
    if (this.is('punct', '(') && this.toks[this.i + 1].t === 'id' && GENERATORS.has(this.toks[this.i + 1].v)) {
      this.eat('punct', '(');
      const inner = this.element();
      this.eat('punct', ')');
      return inner;
    }
    return this.expr();
  }
}

const GENERATORS = new Set(['for', 'if', 'each']);

/** Words that start a statement of their own. */
const KEYWORDS = {
  include: (p) => p.include(),
  use: (p) => p.include(),
  module: (p) => p.module(),
  function: (p) => p.fn(),
  for: (p) => p.forStmt(),
  intersection_for: (p) => p.forStmt(),
  if: (p) => p.ifStmt(),
  let: (p) => p.letStmt(),
  assign: (p) => p.letStmt(),
};

/** echo(…) or assert(…) before an expression: the expression alone is the value. */
function checkedExpr(p) {
  p.eat('id');
  p.args();
  const ends = p.end() || (p.is('punct') && !['[', '(', '-', '+', '!'].includes(p.cur().v));
  return ends ? { t: 'undef' } : p.expr();
}

const constant = (node) => (p) => {
  p.eat('id');
  return node;
};

/** Words that mean something of their own in an expression. */
const WORDS = {
  undef: constant({ t: 'undef' }),
  true: constant({ t: 'bool', v: true }),
  false: constant({ t: 'bool', v: false }),
  nan: constant({ t: 'num', v: NaN }),
  inf: constant({ t: 'num', v: Infinity }),
  let: (p) => ({ t: 'let', bindings: p.letHead(), body: p.expr() }),
  function(p) {
    p.eat('id');
    const params = p.params();
    return { t: 'fn', params, expr: p.expr() };
  },
  echo: checkedExpr,
  assert: checkedExpr,
};

const ESCAPES = { n: '\n', t: '\t' };
const isIdStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
/** Two-character operators; every other sign is one token. */
const PAIRS = new Set(['==', '!=', '<=', '>=', '&&', '||']);
/** After these a bracket is an index, not a list. */
const INDEXABLE = new Set(['id', 'num', 'str', 'data']);

/** The index after the spaces and comments that start at i. */
function skipBlank(text, i) {
  for (;;) {
    const c = text.charCodeAt(i);
    if (c === 32 || (c >= 9 && c <= 10) || c === 13) i++;
    else if (c === 47 && text.charCodeAt(i + 1) === 47) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else return i;
  }
}

/** The index after the number that starts at i, without a sign; i when there is none. */
function unsignedEnd(text, i) {
  let at = i;
  while (isDigit(text.charCodeAt(at))) at++;
  const whole = at > i;
  if (text.charCodeAt(at) === 46 && (whole || isDigit(text.charCodeAt(at + 1)))) {
    at++;
    while (isDigit(text.charCodeAt(at))) at++;
  }
  if (at === i) return i;
  const e = text.charCodeAt(at);
  if (e !== 69 && e !== 101) return at;
  at++;
  const sign = text.charCodeAt(at);
  if (sign === 43 || sign === 45) at++;
  while (isDigit(text.charCodeAt(at))) at++;
  return at;
}

/**
 * A list of plain numbers, or of such lists, as one value: a polyhedron's points and faces are
 * nearly all of its file. Null when it holds anything else, which the parser then reads as
 * expressions.
 */
function plainList(text, i, depth = 3) {
  const v = [];
  let at = skipBlank(text, i + 1);
  while (text.charCodeAt(at) !== 93) {
    let end;
    if (text.charCodeAt(at) === 91) {
      const inner = depth ? plainList(text, at, depth - 1) : null;
      if (!inner) return null;
      v.push(inner.v);
      ({ end } = inner);
    } else {
      const from = text.charCodeAt(at) === 45 ? at + 1 : at;
      end = unsignedEnd(text, from);
      if (end === from) return null;
      v.push(decimal(text, at, end));
    }
    at = skipBlank(text, end);
    const c = text.charCodeAt(at);
    if (c === 44) at = skipBlank(text, at + 1);
    else if (c !== 93) return null;
  }
  return v.length ? { v, end: at + 1 } : null;
}

/** The string that starts at i, with its escapes resolved. */
function quoted(text, i) {
  let v = '';
  let j = i + 1;
  while (j < text.length && text[j] !== '"') {
    if (text[j] === '\\') {
      const e = text[j + 1] || '';
      v += ESCAPES[e] || e;
      j += 2;
    } else v += text[j++];
  }
  return { t: 'str', v, end: j + 1 };
}

/** The <file name> that starts at i, taken as written: it may hold spaces. */
function fileName(text, i) {
  const close = text.indexOf('>', i);
  const end = close < 0 ? text.length : close;
  return { t: 'file', v: text.slice(i + 1, end).trim(), end: end + 1 };
}

/** The token that starts at i, after the token `prev`. */
function tokenAt(text, i, prev) {
  const c = text.charCodeAt(i);
  if (c === 34) return quoted(text, i);
  if (c === 60 && prev && prev.t === 'id' && (prev.v === 'include' || prev.v === 'use')) return fileName(text, i);
  if (isDigit(c) || c === 46) {
    const end = unsignedEnd(text, i);
    if (end > i) return { t: 'num', v: decimal(text, i, end), end };
  }
  if (isIdStart(c)) {
    let end = i + 1;
    while (isIdStart(text.charCodeAt(end)) || isDigit(text.charCodeAt(end))) end++;
    return { t: 'id', v: text.slice(i, end), end };
  }
  if (c === 91 && !(prev && (INDEXABLE.has(prev.t) || prev.v === ')' || prev.v === ']'))) {
    const list = plainList(text, i);
    if (list) return { t: 'data', v: list.v, end: list.end };
  }
  const pair = text.slice(i, i + 2);
  const v = PAIRS.has(pair) ? pair : text[i];
  return { t: 'punct', v, end: i + v.length };
}

function lex(text) {
  const toks = [];
  let line = 1;
  let counted = 0;
  /** The line of index i; indexes only grow. */
  const lineAt = (i) => {
    for (let at = text.indexOf('\n', counted); at >= 0 && at < i; at = text.indexOf('\n', counted)) {
      line++;
      counted = at + 1;
    }
    return line;
  };
  let i = skipBlank(text, 0);
  while (i < text.length) {
    const { t, v, end } = tokenAt(text, i, toks[toks.length - 1]);
    i = Math.min(end, text.length);
    toks.push({ t, v, line: lineAt(i) });
    i = skipBlank(text, i);
  }
  toks.push({ t: 'eof', v: '', line: lineAt(text.length) });
  return toks;
}

// Positional names, required then optional, in the order Parameters::parse lists them.
const PARAMS = {
  cube: ['size', 'center'],
  sphere: ['r', 'd'],
  cylinder: ['h', 'r1', 'r2', 'center', 'r', 'd', 'd1', 'd2'],
  square: ['size', 'center'],
  circle: ['r', 'd'],
  polygon: ['points', 'paths', 'convexity'],
  polyhedron: ['points', 'faces', 'convexity'],
  translate: ['v'],
  rotate: ['a', 'v'],
  scale: ['v'],
  mirror: ['v'],
  multmatrix: ['m'],
  color: ['c', 'alpha'],
  linear_extrude: ['height', 'v', 'scale', 'center', 'twist', 'slices', 'segments', 'convexity', 'h'],
  rotate_extrude: ['angle', 'start', 'convexity', 'a'],
  import: ['file', 'layer', 'convexity', 'origin', 'scale'],
  children: ['index'],
  text: ['text', 'size', 'font'],
  offset: ['r'],
  projection: ['cut'],
  resize: ['newsize', 'auto', 'convexity'],
  surface: ['file', 'center', 'convexity'],
};
