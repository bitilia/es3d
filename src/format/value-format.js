// Formatting of typed values back to text: canonical numbers, quantization,
// number lists, transform lists and a path data minifier (shortest of
// absolute/relative commands, implicit repetition, minimal separators).

import { colorToShortHex } from './colors.js';

/**
 * Shortest decimal representation of x.
 * @param {number} x
 * @param {number|null} precision decimals to keep (quantization), null = exact
 * @param {boolean} compact drop the leading zero ("0.5" -> ".5")
 */
export function formatNumber(x, precision = null, compact = false) {
  if (precision !== null && precision !== undefined) {
    const f = 10 ** precision;
    x = Math.round(x * f) / f;
  }
  if (x === 0 || Object.is(x, -0)) return '0';
  let s = String(x);
  if (s.indexOf('e') >= 0) {
    s = s.replace('e+', 'e');
    // prefer plain notation when it is not longer
    const plain = toPlain(x);
    if (plain && plain.length <= s.length) s = plain;
  }
  if (compact) {
    if (s.startsWith('0.')) s = s.slice(1);
    else if (s.startsWith('-0.')) s = '-' + s.slice(2);
  }
  return s;
}

/**
 * Shortest decimal that converts back to the same float32 value (mesh arrays
 * are float32 data: printing their double expansion would add noise digits).
 */
export function formatFloat32(x, precision = null, compact = false) {
  if (precision !== null && precision !== undefined) return formatNumber(x, precision, compact);
  if (x === 0 || !Number.isFinite(x)) return formatNumber(x, null, compact);
  // toPrecision(9) always round-trips; binary search for the fewest digits
  let lo = 1, hi = 9;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Math.fround(Number(x.toPrecision(mid))) === x) hi = mid;
    else lo = mid + 1;
  }
  return formatNumber(Number(x.toPrecision(lo)), null, compact);
}

function toPlain(x) {
  const abs = Math.abs(x);
  if (abs >= 1e21 || abs < 1e-12) return null;
  let s = abs.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
  // guard against binary noise introduced by toFixed
  if (Number(s) !== abs) return null;
  return (x < 0 ? '-' : '') + s;
}

/** Join numbers with the minimal separators allowed by the SVG path grammar. */
export function joinNumbersMinimal(strs, prevLast = null) {
  let out = '';
  let prev = prevLast;
  for (const s of strs) {
    if (prev === null) out += s;
    else if (s[0] === '-' || (s[0] === '.' && (prev.includes('.') || prev.includes('e')))) out += s;
    else out += ' ' + s;
    prev = s;
  }
  return out;
}

/**
 * Format a flat numeric list.
 * group > 1 writes "x,y,z x,y,z" (points); group === 1 with sep writes "a,b,c" or "a b c".
 */
export function formatNumberList(list, { group = 1, sep = ',', precision = null, compact = false } = {}) {
  const parts = new Array(list.length);
  const fmt = list instanceof Float32Array ? formatFloat32 : formatNumber;
  for (let i = 0; i < list.length; i++) parts[i] = fmt(list[i], precision, compact);
  if (group <= 1) return parts.join(sep);
  const groups = [];
  for (let i = 0; i < parts.length; i += group) groups.push(parts.slice(i, i + group).join(','));
  return groups.join(' ');
}

export function formatColor(c) {
  return colorToShortHex(c);
}

/** Transform ops -> "translate(1,2,3) rotate(0,45,0)" */
export function formatTransformOps(ops, precision = null, compact = false) {
  return ops.map((op) => `${op.fn}(${op.args.map((a) => formatNumber(a, precision, compact)).join(',')})`).join(' ');
}

const EPS = 1e-9;

const near = (a, b, dim) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7 && (dim === 2 || Math.abs(a[2] - b[2]) < 1e-7);
const reflected = (p, about) => [2 * about[0] - p[0], 2 * about[1] - p[1], 2 * about[2] - p[2]];

/**
 * Writes each path command in the shorter of its absolute and relative form. The current point is
 * tracked as a decoder will rebuild it from the rounded numbers, so errors do not add up.
 */
class PathWriter {
  constructor(precision, dim) {
    this.dim = dim;
    this.fmt = (v) => formatNumber(v, precision, true);
    this.q = (v) => (precision === null || precision === undefined ? v : Math.round(v * 10 ** precision) / 10 ** precision);
    this.out = '';
    this.lastCmd = '';
    this.lastNum = null;
    this.cur = [0, 0, 0]; // current point
    this.start = [0, 0, 0]; // start of the subpath
    this.prevC2 = null; // reflected control point candidates
    this.prevQ1 = null;
    this.prevType = '';
  }

  /** A point's rounded coordinates, always three. */
  point(x, y, z) {
    return [this.q(x), this.q(y), this.q(z || 0)];
  }

  /** The numbers to write for a list of points: absolute, and relative to the current point. */
  forms(points) {
    const { q, dim, cur } = this;
    const abs = [];
    const rel = [];
    for (const p of points) {
      for (let k = 0; k < dim; k++) {
        abs.push(p[k]);
        rel.push(q(p[k] - cur[k]));
      }
    }
    return [abs, rel];
  }

  /** The shorter of two forms, the absolute one when they are equally long. */
  pick(absCmd, absNums, relNums) {
    const a = absNums.map(this.fmt).join(' ');
    const r = relNums.map(this.fmt).join(' ');
    return r.length < a.length ? [absCmd.toLowerCase(), relNums] : [absCmd, absNums];
  }

  emit(cmd, nums) {
    const strs = nums.map(this.fmt);
    const last = this.lastCmd;
    // a repeated command (other than moveto/closepath) can omit its letter, and
    // so can a lineto directly after a moveto of the same relativity
    const omit = (cmd === last && cmd !== 'M' && cmd !== 'm') || (last === 'M' && cmd === 'L') || (last === 'm' && cmd === 'l');
    this.out += omit ? joinNumbersMinimal(strs, this.lastNum) : cmd + joinNumbersMinimal(strs, null);
    if (strs.length) this.lastNum = strs[strs.length - 1];
    this.lastCmd = cmd;
  }

  /** The point a decoder reads from nums[at...], given whether the command was relative. */
  decoded(nums, at, relative) {
    const { cur, dim } = this;
    const p = [nums[at], nums[at + 1], dim === 3 ? nums[at + 2] : 0];
    if (relative) for (let k = 0; k < dim; k++) p[k] += cur[k];
    return p;
  }

  moveTo(s) {
    if (s.implicit) return;
    const [abs, rel] = this.forms([this.point(s.x, s.y, s.z)]);
    const [cmd, nums] = this.out === '' ? ['M', abs] : this.pick('M', abs, rel);
    this.emit(cmd, nums);
    const p = this.decoded(nums, 0, cmd === 'm');
    if (this.dim === 2) p[2] = cmd === 'm' ? this.cur[2] : this.q(s.z || 0);
    this.cur = p;
    this.start = p;
    this.prevType = 'M';
  }

  lineTo(s) {
    const { q, dim, cur } = this;
    const p = this.point(s.x, s.y, s.z);
    const sameX = Math.abs(p[0] - cur[0]) < EPS;
    const sameY = Math.abs(p[1] - cur[1]) < EPS;
    const next = cur.slice();
    if (dim === 2 && sameX !== sameY) {
      // horizontal or vertical: one number
      const k = sameY ? 0 : 1;
      const [cmd, nums] = this.pick(sameY ? 'H' : 'V', [p[k]], [q(p[k] - cur[k])]);
      this.emit(cmd, nums);
      next[k] = cmd === 'h' || cmd === 'v' ? cur[k] + nums[0] : nums[0];
    } else {
      const [cmd, nums] = this.pick('L', ...this.forms([p]));
      this.emit(cmd, nums);
      const d = this.decoded(nums, 0, cmd === 'l');
      for (let k = 0; k < dim; k++) next[k] = d[k];
    }
    this.cur = next;
    this.prevType = 'L';
  }

  cubicTo(s) {
    const { dim, cur } = this;
    const p1 = this.point(s.x1, s.y1, s.z1);
    const p2 = this.point(s.x2, s.y2, s.z2);
    const p = this.point(s.x, s.y, s.z);
    // S implies the first control point: the last one reflected after another
    // cubic, else the current point
    const implied = this.prevType === 'C' ? reflected(this.prevC2, cur) : cur;
    const smooth = near(implied, p1, dim);
    const [cmd, nums] = this.pick(smooth ? 'S' : 'C', ...this.forms(smooth ? [p2, p] : [p1, p2, p]));
    this.emit(cmd, nums);
    const relative = cmd === 'c' || cmd === 's';
    const end = this.decoded(nums, nums.length - dim, relative);
    this.prevC2 = this.decoded(nums, nums.length - 2 * dim, relative);
    this.cur = end;
    this.prevType = 'C';
  }

  quadraticTo(s) {
    const { dim, cur } = this;
    const p1 = this.point(s.x1, s.y1, s.z1);
    const p = this.point(s.x, s.y, s.z);
    const implied = this.prevType === 'Q' ? reflected(this.prevQ1, cur) : null;
    const smooth = implied !== null && near(implied, p1, dim);
    const [cmd, nums] = this.pick(smooth ? 'T' : 'Q', ...this.forms(smooth ? [p] : [p1, p]));
    this.emit(cmd, nums);
    const relative = cmd === 'q' || cmd === 't';
    const end = this.decoded(nums, nums.length - dim, relative);
    this.prevQ1 = smooth ? implied : this.decoded(nums, 0, relative);
    this.cur = end;
    this.prevType = 'Q';
  }

  arcTo(s) {
    const { fmt, cur } = this;
    const head = [s.rx, s.ry, s.rot, s.large, s.sweep];
    const [abs, rel] = [[this.q(s.x), this.q(s.y)], [this.q(this.q(s.x) - cur[0]), this.q(this.q(s.y) - cur[1])]];
    const [cmd, nums] = this.pick('A', [...head, ...abs], [...head, ...rel]);
    const repeated = cmd === this.lastCmd;
    // arc flags can be packed: radii, rotation, then flags without separators
    const radii = joinNumbersMinimal(nums.slice(0, 3).map(fmt), repeated ? this.lastNum : null);
    const end = joinNumbersMinimal([fmt(nums[5]), fmt(nums[6])], null);
    this.out += `${repeated ? '' : cmd}${radii} ${nums[3]}${nums[4]}${end}`;
    this.lastCmd = cmd;
    this.lastNum = fmt(nums[6]);
    this.cur = cmd === 'a' ? [cur[0] + nums[5], cur[1] + nums[6], cur[2]] : [abs[0], abs[1], cur[2]];
    this.prevType = 'A';
  }

  close() {
    this.out += 'Z';
    this.lastCmd = 'Z';
    this.lastNum = null;
    this.cur = this.start;
    this.prevType = 'Z';
  }
}

const PATH_WRITERS = { M: 'moveTo', L: 'lineTo', C: 'cubicTo', Q: 'quadraticTo', A: 'arcTo', Z: 'close' };

/**
 * Serialize absolute path segments (from parsePathData) as compact path data.
 * @param {object[]} segments
 * @param {{precision?: number|null, minify?: boolean, dim?: 2|3}} opts
 */
export function formatPathData(segments, { precision = null, minify = true, dim = 2 } = {}) {
  if (!minify) return formatPathPretty(segments, (v) => formatNumber(v, precision, minify), dim);
  const writer = new PathWriter(precision, dim);
  for (const s of segments) if (PATH_WRITERS[s.c]) writer[PATH_WRITERS[s.c]](s);
  return writer.out;
}

function formatPathPretty(segments, fmt, dim) {
  const parts = [];
  const pt = (x, y, z) => (dim === 3 ? `${fmt(x)},${fmt(y)},${fmt(z || 0)}` : `${fmt(x)},${fmt(y)}`);
  for (const s of segments) {
    switch (s.c) {
      case 'M':
        if (!s.implicit) parts.push('M' + pt(s.x, s.y, s.z));
        break;
      case 'L':
        parts.push('L' + pt(s.x, s.y, s.z));
        break;
      case 'C':
        parts.push(`C${pt(s.x1, s.y1, s.z1)} ${pt(s.x2, s.y2, s.z2)} ${pt(s.x, s.y, s.z)}`);
        break;
      case 'Q':
        parts.push(`Q${pt(s.x1, s.y1, s.z1)} ${pt(s.x, s.y, s.z)}`);
        break;
      case 'A':
        parts.push(`A${fmt(s.rx)},${fmt(s.ry)} ${fmt(s.rot)} ${s.large},${s.sweep} ${pt(s.x, s.y)}`);
        break;
      case 'Z':
        parts.push('Z');
        break;
      default:
        break;
    }
  }
  return parts.join(' ');
}
