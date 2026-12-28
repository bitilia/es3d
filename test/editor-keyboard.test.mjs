import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '../src/ui/editor.js';

function key(key, shiftKey = false) {
  return { key, shiftKey, prevented: false, preventDefault() { this.prevented = true; } };
}

function editor() {
  const instance = Object.create(Editor.prototype);
  instance.input = {
    value: '  one\n  two',
    selectionStart: 0,
    selectionEnd: 11,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
    setRangeText(text, start, end) { this.value = this.value.slice(0, start) + text + this.value.slice(end); },
    dispatchEvent() {},
  };
  return instance;
}

test('Escape lets Tab and Shift+Tab use native focus navigation', () => {
  const previous = globalThis.document;
  globalThis.document = { execCommand: () => false };
  try {
    const ed = editor();
    ed.keydown(key('Escape'));
    for (const shift of [false, true]) {
      const tab = key('Tab', shift);
      ed.keydown(tab);
      assert.equal(tab.prevented, false);
    }
    assert.equal(ed.input.value, '  one\n  two');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('Tab indents and Shift+Tab outdents a selection in editing mode', () => {
  const previous = globalThis.document;
  globalThis.document = { execCommand: () => false };
  try {
    const ed = editor();
    const tab = key('Tab');
    ed.keydown(tab);
    assert.equal(tab.prevented, true);
    assert.equal(ed.input.value, '    one\n    two');
    const back = key('Tab', true);
    ed.keydown(back);
    assert.equal(back.prevented, true);
    assert.equal(ed.input.value, '  one\n  two');
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
