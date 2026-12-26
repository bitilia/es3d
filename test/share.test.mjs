// The share page: every scene it offers is a valid file that fits in a post.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile } from '../src/pipeline.js';
import { FIRST_LINE, SCENES, X_LIMIT, weight } from '../docs/share/scenes.js';

for (const { id, source, idea } of SCENES) {
  test(`share page: ${id} compiles and fits in a post, before and after its suggested change`, () => {
    assert.ok(source.includes(idea.from), 'the suggested change finds its text');
    for (const scene of [source, source.replace(idea.from, idea.to)]) {
      const post = `${FIRST_LINE}\n${scene}`;
      const { ok, diagnostics } = compile(post);
      assert.ok(ok);
      assert.deepEqual(diagnostics, []);
      assert.ok(weight(post) <= X_LIMIT, `${weight(post)} characters`);
    }
    assert.ok(fs.existsSync(new URL(`../docs/share/thumbs/${id}.jpg`, import.meta.url)));
  });
}

test('share page: a link counts as 23 characters and an emoji as 2', () => {
  assert.equal(weight('a https://es3d.org/studio/ b'), 27);
  assert.equal(weight('\u{1F332}'), 2);
});

test('share page: icons are drawn in the page, and nothing is loaded from another site', () => {
  const html = fs.readFileSync(new URL('../docs/share/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /(?:src|srcset|data)="(?:https?:)?\/\//);
  assert.doesNotMatch(html, /<link[^>]+href="(?:https?:)?\/\//);
});
