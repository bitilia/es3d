// Fast reading of the numbers in text formats.

const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i); // exact doubles

/**
 * The number written in text from `start` to `end`.
 *
 * Plain decimals (the common case) are converted with one exact division,
 * which gives the same correctly rounded double as Number(); anything else
 * (exponents, very long mantissas) goes through Number().
 */
export function decimal(text, start, end) {
  let k = start;
  const sign = text.charCodeAt(k);
  if (sign === 45 || sign === 43) k++;
  let mantissa = 0, scale = 0, dot = false, digits = 0;
  for (; k < end; k++) {
    const c = text.charCodeAt(k);
    if (c >= 48 && c <= 57) {
      if (mantissa > 9e14) return +text.slice(start, end);
      mantissa = mantissa * 10 + (c - 48);
      digits++;
      if (dot) scale++;
    } else if (c === 46 && !dot) dot = true;
    else return +text.slice(start, end);
  }
  if (!digits || scale > 22) return +text.slice(start, end);
  const v = scale ? mantissa / POW10[scale] : mantissa;
  return sign === 45 ? -v : v;
}

export const isDigit = (c) => c >= 48 && c <= 57;

/** The index after the digits that start at i. */
function skipDigits(text, i) {
  while (isDigit(text.charCodeAt(i))) i++;
  return i;
}

/**
 * The index after the number that starts at i ("-1", "2.5", ".5", "1e-3"),
 * or i when there is none. An exponent without digits is not part of it.
 */
export function numberEnd(text, i) {
  const first = text.charCodeAt(i);
  const start = first === 43 || first === 45 ? i + 1 : i;
  let at = skipDigits(text, start);
  let digits = at - start;
  if (text.charCodeAt(at) === 46) {
    const end = skipDigits(text, at + 1);
    digits += end - at - 1;
    at = end;
  }
  if (!digits) return i;
  const e = text.charCodeAt(at);
  if (e !== 69 && e !== 101) return at;
  const next = text.charCodeAt(at + 1);
  const exponent = next === 43 || next === 45 ? at + 2 : at + 1;
  const end = skipDigits(text, exponent);
  return end > exponent ? end : at;
}
