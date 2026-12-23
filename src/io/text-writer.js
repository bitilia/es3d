// Fast text output for files with many numbers. A mesh has hundreds of thousands of
// coordinates, and a string for each costs more than the rest of the export, so
// TextWriter puts the digits straight into bytes. The text is exactly that of toFixed
// (`fixed`) and rounding (`rounded`), without trailing zeros.

const POW10 = Array.from({ length: 16 }, (_, i) => 10 ** i);
const INT = 2147483647;
const ZERO = 48;
const MINUS = 45;
const POINT = 46;
/** The characters of 00 to 99. */
const PAIRS = Uint8Array.from({ length: 200 }, (_, i) => ZERO + (i % 2 ? (i >> 1) % 10 : Math.floor(i / 20)));
/** The longest number the digit writers produce: sign, ten digits, point, fifteen decimals. */
const LONGEST = 32;

/** Trimmed fixed-point number: toFixed without trailing zeros; '0' for values that are not finite. */
export function fixed(v, digits) {
  if (!Number.isFinite(v)) return '0';
  const s = v.toFixed(digits);
  if (s.indexOf('.') < 0) return s === '-0' ? '0' : s;
  let e = s.length;
  while (s.charCodeAt(e - 1) === ZERO) e--;
  if (s.charCodeAt(e - 1) === POINT) e--;
  return e === 2 && s.charCodeAt(0) === MINUS && s.charCodeAt(1) === ZERO ? '0' : s.slice(0, e);
}

/**
 * v · 10^digits as the integer toFixed(digits) shows, or NaN when too large to be exact. The
 * product is rounded and toFixed is not, so a value next to a half goes through toFixed.
 */
export function scaled(v, digits) {
  const p = POW10[digits];
  const a = Math.abs(v) * p;
  if (!(a < 1e15)) return NaN;
  let r = Math.floor(a);
  const part = a - r;
  if (Math.abs(part - 0.5) <= a * 2.3e-16) r = Math.round(Number(Math.abs(v).toFixed(digits)) * p);
  else if (part > 0.5) r++;
  return v < 0 && r ? -r : r;
}

export class TextWriter {
  constructor(capacity = 4096) {
    this.bytes = new Uint8Array(capacity);
    this.length = 0;
  }

  /** Make room for `extra` more bytes. */
  reserve(extra) {
    const need = this.length + extra;
    if (need <= this.bytes.length) return;
    const grown = new Uint8Array(Math.max(need, this.bytes.length * 2));
    grown.set(this.bytes.subarray(0, this.length));
    this.bytes = grown;
  }

  /** One ASCII character, by its code. */
  code(c) {
    if (this.length === this.bytes.length) this.reserve(1);
    this.bytes[this.length++] = c;
  }

  text(s) {
    this.reserve(s.length * 3);
    this.length += new TextEncoder().encodeInto(s, this.bytes.subarray(this.length)).written;
  }

  /** A short ASCII string, such as a keyword or a separator. */
  ascii(s) {
    this.reserve(s.length);
    for (let i = 0; i < s.length; i++) this.bytes[this.length++] = s.charCodeAt(i);
  }

  /** A whole number. */
  int(v) {
    if (v >= 0 && v <= INT) {
      this.reserve(LONGEST);
      this.digits(v | 0, 1);
    } else this.ascii(String(v));
  }

  /** The digits of a 31-bit integer, padded with zeros to `width`. Room must be reserved. */
  digits(v, width) {
    let count = width;
    while (count < 10 && v >= POW10[count]) count++;
    const { bytes } = this;
    let at = this.length + count;
    this.length = at;
    // two digits at a time from a table: half the divisions
    for (; count > 1; count -= 2) {
      const q = (v / 100) | 0;
      const pair = (v - q * 100) * 2;
      bytes[--at] = PAIRS[pair + 1];
      bytes[--at] = PAIRS[pair];
      v = q;
    }
    if (count) bytes[--at] = ZERO + v;
  }

  /** The integer r divided by 10^digits, without trailing zeros. False when it is out of range. */
  decimal(r, digits) {
    const a = Math.abs(r);
    const p = POW10[digits];
    const whole = Math.floor(a / p);
    if (!(a < 1e15 && whole <= INT && digits <= 9)) return false;
    this.reserve(LONGEST);
    if (r < 0) this.bytes[this.length++] = MINUS;
    this.digits(whole, 1);
    const part = a - whole * p;
    if (part === 0) return true;
    this.bytes[this.length++] = POINT;
    this.digits(part, digits);
    while (this.bytes[this.length - 1] === ZERO) this.length--;
    return true;
  }

  /** The same text as fixed(v, digits). */
  fixed(v, digits) {
    if (!this.decimal(scaled(v, digits), digits)) this.ascii(fixed(v, digits));
  }

  /** Numbers in fixed notation, with a separator between them. */
  fixedList(values, digits, separator = ' ') {
    for (let i = 0; i < values.length; i++) {
      if (i) this.ascii(separator);
      this.fixed(values[i], digits);
    }
  }

  /** Whole numbers with a separator between them. */
  intList(values, separator = ' ') {
    for (let i = 0; i < values.length; i++) {
      if (i) this.ascii(separator);
      this.int(values[i]);
    }
  }

  /** Append what another writer holds. */
  append(other) {
    this.reserve(other.length);
    this.bytes.set(other.bytes.subarray(0, other.length), this.length);
    this.length += other.length;
  }

  toString() {
    return new TextDecoder().decode(this.bytes.subarray(0, this.length));
  }
}

/** Numbers in fixed notation as one string. */
export function fixedList(values, digits, separator = ' ') {
  const out = new TextWriter(values.length * 10 + LONGEST);
  out.fixedList(values, digits, separator);
  return out.toString();
}

/** Whole numbers as one string. */
export function intList(values, separator = ' ') {
  const out = new TextWriter(values.length * 7 + LONGEST);
  out.intList(values, separator);
  return out.toString();
}

/** Points as "(x, y, z), (x, y, z)", with the brackets given. */
export function pointList(values, digits, open, close) {
  const out = new TextWriter(values.length * 12 + LONGEST);
  for (let i = 0; i < values.length; i += 3) {
    if (i) out.ascii(', ');
    out.ascii(open);
    for (let k = 0; k < 3; k++) {
      if (k) out.ascii(', ');
      out.fixed(values[i + k], digits);
    }
    out.ascii(close);
  }
  return out.toString();
}

/**
 * Numbers points in the order they are first seen, so that equal ones share a
 * number: a hash table over three coordinates, without string keys.
 */
export class PointIndex {
  constructor(capacity = 1024) {
    this.size = 0;
    this.points = new Float64Array(capacity * 3);
    this.table = new Int32Array(capacity * 2).fill(-1);
  }

  slot(x, y, z) {
    SCRATCH[0] = x;
    SCRATCH[1] = y;
    SCRATCH[2] = z;
    let h = 0;
    for (let i = 0; i < 6; i++) h = Math.imul(h ^ WORDS[i], 0x9e3779b1) ^ (h >>> 15);
    h ^= h >>> 13;
    const mask = this.table.length - 1;
    for (let at = h & mask; ; at = (at + 1) & mask) {
      const i = this.table[at];
      if (i < 0) return at;
      if (this.points[i * 3] === x && this.points[i * 3 + 1] === y && this.points[i * 3 + 2] === z) return at;
    }
  }

  grow() {
    const points = new Float64Array(this.points.length * 2);
    points.set(this.points);
    this.points = points;
    this.table = new Int32Array(this.table.length * 2).fill(-1);
    for (let i = 0; i < this.size; i++) this.table[this.slot(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])] = i;
  }

  /** The number of a point; a new one gets the next number. */
  add(x, y, z) {
    // −0 and 0 are the same place
    x += 0;
    y += 0;
    z += 0;
    if (this.size * 3 === this.points.length) this.grow();
    const at = this.slot(x, y, z);
    if (this.table[at] >= 0) return this.table[at];
    const i = this.size++;
    this.table[at] = i;
    this.points[i * 3] = x;
    this.points[i * 3 + 1] = y;
    this.points[i * 3 + 2] = z;
    return i;
  }
}

const SCRATCH = new Float64Array(3);
const WORDS = new Int32Array(SCRATCH.buffer);
