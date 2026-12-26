// JSON source offsets and Studio inspector edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, formatDiagnostics } from '../src/format/parse.js';
import { setAttributeEdit, removeAttributeEdit, deleteElementEdit, appendChildEdit, SNIPPETS } from '../src/ui/text-edits.js';

const apply = (src, edit) => src.slice(0, edit.start) + edit.text + src.slice(edit.end);

const SAMPLE = `[\n  "es3d",\n  { "version": "1" },\n  ["sphere", { "radius": "1" }]\n]\n`;

function sphereOf(doc) {
  return [...doc.root.children].find((c) => c.name === 'sphere');
}

test('JSON parser records source offsets on elements and attributes', () => {
  const doc = parse(SAMPLE);
  assert.ok(doc.ok, formatDiagnostics(doc));
  const sphere = sphereOf(doc);
  assert.ok(sphere.start >= 0 && sphere.end > sphere.start);
  assert.equal(SAMPLE.slice(sphere.start, sphere.end), '["sphere", { "radius": "1" }]');
  const radius = sphere.attrNode('radius');
  assert.equal(SAMPLE.slice(radius.valueStart, radius.valueEnd), '1');
  assert.equal(SAMPLE.slice(radius.nameStart, radius.nameEnd), 'radius');
  assert.ok(doc.lineIndex);
});

test('JSON diagnostics report a line and column', () => {
  const src = `[\n  "es3d",\n  { "version": "1" },\n  ["sphere", { "raduis": "1" }]\n]\n`;
  const doc = parse(src);
  const err = doc.diagnostics.find((d) => d.code === 'E_UNKNOWN_ATTRIBUTE');
  assert.ok(err);
  assert.equal(err.line, 4);
  assert.ok(err.column > 1);
});

test('inspector edits keep a JSON document valid', () => {
  const doc = parse(SAMPLE);
  assert.ok(doc.ok, formatDiagnostics(doc));
  const sphere = sphereOf(doc);

  const changed = apply(SAMPLE, setAttributeEdit(doc, sphere, 'radius', '2'));
  const afterChange = parse(changed);
  assert.ok(afterChange.ok, formatDiagnostics(afterChange) + '\n' + changed);
  assert.equal(afterChange.syntax, 'json');
  assert.equal(sphereOf(afterChange).attr('radius'), '2');

  const added = apply(SAMPLE, appendChildEdit(doc, doc.root, SNIPPETS.box));
  const afterAdd = parse(added);
  assert.ok(afterAdd.ok, formatDiagnostics(afterAdd) + '\n' + added);
  assert.equal(afterAdd.syntax, 'json');
  assert.ok([...afterAdd.root.children].some((c) => c.name === 'box'));
  assert.ok([...afterAdd.root.children].some((c) => c.name === 'sphere'));

  const deleted = apply(SAMPLE, deleteElementEdit(doc, sphere));
  const afterDelete = parse(deleted);
  assert.ok(afterDelete.ok, formatDiagnostics(afterDelete) + '\n' + deleted);
  assert.equal(afterDelete.syntax, 'json');
  assert.equal([...afterDelete.root.children].filter((c) => c.name === 'sphere').length, 0);
});

test('JSON inspector can add and remove an attribute', () => {
  const src = '["es3d", {"version": "1"}, ["sphere", {"radius": "1"}]]';
  const doc = parse(src);
  const sphere = sphereOf(doc);
  const withPos = apply(src, setAttributeEdit(doc, sphere, 'position', '0,1,0'));
  const added = parse(withPos);
  assert.ok(added.ok, formatDiagnostics(added) + '\n' + withPos);
  assert.equal(sphereOf(added).attr('position'), '0,1,0');

  const removed = apply(src, removeAttributeEdit(doc, sphere, 'radius'));
  const after = parse(removed);
  assert.ok(after.ok, formatDiagnostics(after) + '\n' + removed);
  assert.equal(sphereOf(after).attr('radius'), undefined);
});

test('JSON inspector edits an element that has no attribute object', () => {
  const src = '["es3d", {"version": "1"}, ["box"]]';
  const doc = parse(src);
  const box = [...doc.root.children].find((c) => c.name === 'box');
  const next = apply(src, setAttributeEdit(doc, box, 'size', '2'));
  const again = parse(next);
  assert.ok(again.ok, formatDiagnostics(again) + '\n' + next);
  assert.equal([...again.root.children].find((c) => c.name === 'box').attr('size'), '2');
});

test('JSON inspector adds a child to a minified document', () => {
  const src = '["es3d",{"version":"1"}]';
  const doc = parse(src);
  const next = apply(src, appendChildEdit(doc, doc.root, SNIPPETS.box));
  const again = parse(next);
  assert.ok(again.ok, formatDiagnostics(again) + '\n' + next);
  assert.equal(again.root.children[0].name, 'box');
});

test('JSON inspector deletes one of two children and keeps valid JSON', () => {
  const src = '[\n  "es3d",\n  {"version":"1"},\n  ["sphere", {"radius":"1"}],\n  ["box", {"size":"1"}]\n]\n';
  const doc = parse(src);
  const sphere = [...doc.root.children].find((c) => c.name === 'sphere');
  const box = [...doc.root.children].find((c) => c.name === 'box');
  for (const el of [sphere, box]) {
    const next = apply(src, deleteElementEdit(doc, el));
    const again = parse(next);
    assert.ok(again.ok, formatDiagnostics(again) + '\n' + next);
    assert.equal([...again.root.children].some((c) => c.name === el.name), false);
  }
});
