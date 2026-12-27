// Color parsing and validation hints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseColor } from '../src/format/colors.js';
import { parseColorValue } from '../src/format/values.js';
import { ValueError } from '../src/format/value-error.js';

const COLOR_HINT =
  'Colors are written #rgb, #rgba, #rrggbb, #rrggbbaa, rgb(r,g,b), rgba(r,g,b,a) or as a CSS color name.';

test('parseColor accepts 4-digit hex with alpha', () => {
  const c = parseColor('#f00f');
  assert.ok(c);
  assert.equal(c[0], 1);
  assert.equal(c[1], 0);
  assert.equal(c[2], 0);
  assert.equal(c[3], 1);
  assert.deepEqual(parseColor('#ffff'), [1, 1, 1, 1]);
});

test('invalid color hint lists #rgba', () => {
  try {
    parseColorValue('not-a-color');
    assert.fail('expected ValueError');
  } catch (e) {
    assert.ok(e instanceof ValueError);
    assert.equal(e.hint, COLOR_HINT);
  }
});
