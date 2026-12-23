// Every link of the website leads somewhere: pages, files, the headings they
// point at, and the documents that links open in Studio.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pageHtml } from '../docs/site/vite-plugin-site.js';
import { PAGES } from '../docs/site/pages.js';
import { ALL_ELEMENT_NAMES } from '../src/format/schema.js';

const DOCS = path.join(process.cwd(), 'docs');
const PUBLIC = path.join(DOCS, 'public');
const ORIGIN = 'https://site.test/';
/** Files the build writes. */
const BUILT = /^(sitemap\.xml|images\/[\w-]+\.(jpg|png))$/;

const isFile = (file) => fs.existsSync(file) && fs.statSync(file).isFile();
const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'examples/manifest.json'), 'utf8'));
const pages = new Map(PAGES.map(({ file }) => [file, pageHtml(fs.readFileSync(path.join(DOCS, file), 'utf8'), file)]));

/** The file a path of the site is served from, or null. */
function servedFrom(sitePath) {
  const wanted = sitePath === '' || sitePath.endsWith('/') ? `${sitePath}index.html` : sitePath;
  return [path.join(DOCS, wanted), path.join(PUBLIC, wanted)].find(isFile) || null;
}

/** What is wrong with a link, or null. */
function problemOf(url) {
  const sitePath = decodeURIComponent(url.pathname.slice(1));
  if (!servedFrom(sitePath) && !BUILT.test(sitePath)) return 'no such file';
  const file = url.searchParams.get('file');
  if (file !== null && !servedFrom(file)) return `Studio cannot find ${file}`;
  const example = url.searchParams.get('example');
  if (example !== null && !manifest.examples.some((e) => e.id === example)) return `no example ${example}`;
  const target = pages.get(`${sitePath}index.html`);
  const id = decodeURIComponent(url.hash.slice(1));
  if (target && id && !target.includes(`id="${id}"`)) return `no #${id} on that page`;
  return null;
}

test('every link and file address on every page leads somewhere', () => {
  const broken = [];
  let checked = 0;
  for (const [file, html] of pages) {
    const base = new URL(file.replace(/index\.html$/, ''), ORIGIN);
    const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|pre|code)\b[^>]*>[\s\S]*?<\/\1>/g, '');
    for (const [, address] of markup.matchAll(/\s(?:href|src|poster)="([^"]*)"/g)) {
      const url = new URL(address.replaceAll('&amp;', '&'), base);
      if (url.origin !== base.origin) continue;
      checked++;
      const problem = problemOf(url);
      if (problem) broken.push(`${file}: ${address}: ${problem}`);
    }
  }
  assert.deepEqual([...new Set(broken)], []);
  assert.ok(checked > 500, `only ${checked} links were found`);
});

test('every example of the gallery is a file Studio can open', () => {
  for (const { id, file } of manifest.examples) assert.ok(isFile(path.join(PUBLIC, 'examples', file)), id);
});

test('every icon in use is an SVG file that <use> can draw', () => {
  const iconFile = (name) => path.join(PUBLIC, 'icons', `${name}.svg`);
  const used = [...ALL_ELEMENT_NAMES, 'dot', 'up', 'down', 'close', 'error', 'warning', 'expanded', 'collapsed'];
  for (const name of used) assert.ok(isFile(iconFile(name)), `there is no icon ${name}.svg`);
  const files = fs.readdirSync(path.join(PUBLIC, 'icons'), { recursive: true }).filter((f) => f.endsWith('.svg'));
  for (const file of files) assert.match(fs.readFileSync(path.join(PUBLIC, 'icons', file), 'utf8'), /^<svg id="icon" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="/, file);
});
