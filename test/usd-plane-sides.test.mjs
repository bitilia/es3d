// Issue #225: an ES3D plane is drawn on both sides, and a USD Plane has to say so.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFormat } from '../src/io/convert.js';

const doc = (body) => `<es3d version="1">${body}</es3d>`;

test('USD export: a Plane is double-sided, native and flattened', () => {
  const src = doc('<plane size="2,2"/>');
  const keep = exportFormat(src, 'usda').files[0].data;
  assert.match(keep, /def Plane "[^"]+" \{[^}]*uniform bool doubleSided = 1/);
  assert.match(exportFormat(src, 'usda', { structure: 'flatten' }).files[0].data, /uniform bool doubleSided = 1/);
  assert.doesNotMatch(exportFormat(doc('<box/>'), 'usda').files[0].data, /doubleSided/);
});
