// The ES3D website is static HTML. Vite expands these directives when it serves or
// builds a page:
//
//   <!--#set var="page" value="home" -->
//   <!--#include virtual="top.html" -->                          docs/site/partials
//   <!--#include file="docs/public/es3d-logo.es3d" escape -->     any project file, escaped
//   <!--#echo var="VERSION" -->                                   also LAST_MODIFIED
//   <!--#markdown file="docs/SPEC.md" toc="2" -->
//   <!--#examples -->
//   <!--#subpages of="demo" also="examples" label="Demos" -->     navigation flyout, from pages.js
//   <!--#releases -->                                             the release history (releases.js)
//   <!--#filesize of="docs/public/es3d-logo.es3d" -->            size line: ES3D file, gzipped
//   <!--#filesize of="demo/ashby" part="gzip" -->                one figure: es3d or gzip
//
// Sizes come from docs/site/sizes.json (`npm run sizes`). Every page in
// docs/site/pages.js gets a canonical link, preview tags and JSON-LD, added to what it
// already has. The build writes sitemap.xml. Links between the Markdown documents
// become links between these pages; other repository files link to GitHub.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, tableOfContents, escapeHtml } from './markdown.js';
import { sizeHtml, formatBytes } from './filesize.js';
import { releaseHistory } from './releases.js';
import { PREVIEW_IMAGES, breadcrumbItems, childPages, pageDir, pageFor, pageUrl, previewImage, siteDate, siteDateTime, sitemapXml } from './pages.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.resolve(HERE, '..');
const ROOT = path.resolve(DOCS, '..');
const PARTIALS = path.join(HERE, 'partials');
const PUBLIC = path.join(DOCS, 'public');
export const REPO_URL = 'https://github.com/bitilia/es3d';

/** Markdown files that have their own page. Values are site paths; '' is the home page. */
const DOC_PAGES = {
  'docs/SPEC.md': 'spec/',
  'docs/REFERENCE.md': 'reference/',
  'docs/STAGE.md': 'stage/',
  'docs/benchmark-devices.md': 'benchmark-devices/',
  'README.md': '',
};

/** Directory of a Markdown file's page, or null when that file is not a page. */
function hostDir(doc) {
  const page = DOC_PAGES[doc];
  if (page === undefined) return null;
  return page.replace(/\/$/, '');
}

function asDir(file) {
  if (file.endsWith('/index.html')) return file.slice(0, -'index.html'.length);
  if (file.endsWith('.html')) return `${file.slice(0, -'.html'.length)}/`;
  return file;
}

/** A repository path that the site serves, or null when it stays a GitHub link. */
function toSitePath(rel) {
  if (DOC_PAGES[rel] !== undefined) return DOC_PAGES[rel];
  if (rel.startsWith('docs/images/')) return `images/${rel.slice('docs/images/'.length)}`;
  if (rel.startsWith('docs/demo/')) {
    const rest = rel.slice('docs/'.length);
    return rest.endsWith('.html') ? asDir(rest) : rest;
  }
  if (rel.startsWith('docs/public/')) return rel.slice('docs/public/'.length);
  if (rel.startsWith('public/')) return rel.slice('public/'.length);
  return null;
}

/** Path from one site directory to another. `fromDir` is '' at the site root. */
function relUrl(fromDir, target) {
  const from = (fromDir || '').replace(/\/$/, '');
  const isDir = target === '' || target.endsWith('/');
  const to = isDir ? target.replace(/\/$/, '') : target;
  let rel = path.posix.relative(from || '.', to || '.');
  if (!rel) rel = '.';
  if (isDir) rel = rel === '.' ? './' : (rel.endsWith('/') ? rel : `${rel}/`);
  return rel;
}


function attrsOf(s) {
  const out = {};
  for (const m of s.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) out[m[1]] = m[2] === undefined ? true : m[2];
  return out;
}

/**
 * Rewrite a link found in the Markdown file `doc` (path in the repository) for a page in `fromDir`;
 * without it, for that document's own page.
 */
export function siteLink(href, doc, fromDir) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return href;
  const [p, hash] = href.split('#');
  const rel = path.posix.normalize(path.posix.join(path.posix.dirname(doc), p));
  const target = toSitePath(rel);
  if (target === null) return `${REPO_URL}/blob/HEAD/${rel}${hash ? `#${hash}` : ''}`;
  const from = fromDir !== undefined ? fromDir : hostDir(doc);
  const url = from === null ? (target || './') : relUrl(from, target);
  return hash ? `${url}#${hash}` : url;
}

/**
 * Wrap each section that starts with a heading of `level` in a fold: <details class="fold"> with
 * the heading as its summary. The heading keeps its id; site.js opens the fold a link points into.
 */
export function foldSections(html, level) {
  const starts = [];
  for (const m of html.matchAll(/<h([1-6])\b/g)) if (Number(m[1]) <= level) starts.push({ at: m.index, level: Number(m[1]) });
  if (!starts.length) return html;
  let out = html.slice(0, starts[0].at);
  starts.forEach((s, i) => {
    const part = html.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : html.length);
    if (s.level !== level) {
      out += part;
      return;
    }
    const end = `</h${level}>`;
    const close = part.indexOf(end) + end.length;
    out += `<details class="fold">\n<summary>${part.slice(0, close)}</summary>\n${part.slice(close).trim()}\n</details>\n`;
  });
  return out;
}

function parseToc(spec) {
  if (spec === true) return [2, 2];
  const [a, b] = String(spec).split('-').map(Number);
  return [a || 2, b || a || 2];
}

/**
 * Recorded sizes of a file or demo scene ({es3d, gzip}). Keys are repository
 * paths ("docs/public/examples/04-forest.es3d") or demo names ("demo/ashby").
 */
export function sizesOf(key) {
  const all = JSON.parse(fs.readFileSync(path.join(HERE, 'sizes.json'), 'utf8'));
  const s = all[key];
  if (!s) throw new Error(`site: no recorded size for '${key}'. Run: npm run sizes`);
  return s;
}

/** A recorded size as HTML: the whole line, or one figure. */
function sizeFigure(key, part = 'line') {
  const s = sizesOf(key);
  switch (part) {
    case 'line':
      return `<span class="filesize">${sizeHtml(s)}</span>`;
    case 'es3d':
    case 'gzip':
      return escapeHtml(formatBytes(s[part]));
    default:
      throw new Error(`site: unknown filesize part '${part}'`);
  }
}

function examplesGallery(root = '') {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'examples/manifest.json'), 'utf8'));
  const rows = manifest.examples.map((ex) => {
    const sizes = sizesOf(`docs/public/examples/${ex.file}`);
    const thumb = fs.existsSync(path.join(PUBLIC, 'thumbs', `${ex.id}.jpg`))
      ? `<img src="${root}thumbs/${ex.id}.jpg" width="240" height="150" alt="${escapeHtml(ex.title)}" loading="lazy">`
      : `<span class="no-thumb">no picture</span>`;
    const studio = `${root}studio/?file=examples/${encodeURIComponent(ex.file)}`;
    return `<tr>
  <td class="thumb"><a href="${studio}">${thumb}</a></td>
  <td><b><a href="${studio}">${escapeHtml(ex.title)}</a></b><br>
  ${escapeHtml(ex.description || '')}<br>
  <span class="filesize">${sizeHtml(sizes)}</span><br>
  <small>File: <a href="${root}examples/${encodeURIComponent(ex.file)}">${escapeHtml(ex.file)}</a></small></td>
</tr>`;
  });
  return `<div class="table-wrap"><table class="gallery">\n<tbody>\n${rows.join('\n')}\n</tbody></table></div>`;
}

/** The pages below a navigation entry: a button and a panel that site.js opens beside it. */
function subpagesFlyout({ of, also, label }, env) {
  const pages = [...childPages(of), ...(also ? also.split(' ').map((dir) => pageFor(`${dir}/index.html`)) : [])];
  const id = `subpages-${of}`;
  const links = pages.map((p) => {
    const dir = pageDir(p.file);
    const current = env.PAGE_DIR === dir ? ' aria-current="page"' : '';
    return `<li><a href="${env.ROOT || ''}${dir}/" data-subpage${current}>${escapeHtml(p.name)}</a></li>`;
  });
  return `<button class="flyout-toggle" type="button" aria-expanded="false" aria-controls="${id}" aria-label="${escapeHtml(label)}: pages"></button>`
    + `<div class="flyout" id="${id}"><ul>${links.join('')}</ul></div>`;
}

/** Expand the directives in one page. */
export function expandPage(html, vars = {}) {
  const env = {
    LAST_MODIFIED: siteDate(),
    LAST_MODIFIED_TIME: siteDateTime(),
    VERSION: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
    ROOT: '',
    HOME: './',
    ...vars,
  };
  const ids = new Set();
  const expand = (src, depth) => {
    if (depth > 8) throw new Error('site: includes nested too deeply');
    return src.replace(/<!--#(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*-->/g, (m, cmd, rest) => {
      const a = attrsOf(rest);
      switch (cmd) {
        case 'set':
          env[a.var] = a.value;
          return '';
        case 'echo':
          return escapeHtml(env[a.var] ?? '');
        case 'include': {
          const file = a.virtual ? path.join(PARTIALS, a.virtual) : path.join(ROOT, a.file);
          const text = fs.readFileSync(file, 'utf8');
          return a.escape ? escapeHtml(text.replace(/\s+$/, '')) : expand(text, depth + 1);
        }
        case 'markdown': {
          const doc = a.file;
          const md = fs.readFileSync(path.join(ROOT, doc), 'utf8');
          const from = Object.hasOwn(env, 'PAGE_DIR') ? env.PAGE_DIR : undefined;
          const { html: body, headings } = renderMarkdown(md, { linkMap: (href) => siteLink(href, doc, from), ids, timings: a.timings === 'true' });
          let toc = '';
          if (a.toc) {
            const [lo, hi] = parseToc(a.toc);
            toc = `<details class="fold toc"><summary>Contents</summary>\n${tableOfContents(headings, lo, hi)}\n</details>\n`;
          }
          const folded = a.fold ? foldSections(body, Number(a.fold)) : body;
          // the contents sit directly under the document title
          const h1 = /<h1[^>]*>[\s\S]*?<\/h1>/.exec(folded);
          const out = h1 ? folded.slice(0, h1.index + h1[0].length) + '\n' + toc + folded.slice(h1.index + h1[0].length) : toc + folded;
          return `<div class="doc">\n${out}\n</div>`;
        }
        case 'subpages':
          return subpagesFlyout(a, env);
        case 'examples':
          return examplesGallery(env.ROOT || '');
        case 'releases':
          return releaseHistory();
        case 'filesize':
          return sizeFigure(a.of, a.part);
        default:
          throw new Error(`site: unknown directive <!--#${cmd}-->`);
      }
    });
  };
  let out = expand(html, 0);
  // on a page listed in a flyout, that link is the page and the one above it only leads to it
  const inFlyout = out.includes('data-subpage aria-current="page"');
  if (env.page) out = out.replaceAll(`data-nav="${env.page}"`, `aria-current="${inFlyout ? 'true' : 'page'}"`);
  return out;
}

const unescapeHtml = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]);

/**
 * Add a page's canonical link and link-preview tags before </head>. A tag the
 * page already has is left as it is. `file` is the page relative to docs/.
 */
export function linkPreview(html, file) {
  const page = pageFor(file);
  if (!page || page.sitemap === false) return html;
  const title = /<title>([^<]*)<\/title>/.exec(html);
  const description = /<meta name="description" content="([^"]*)"/.exec(html);
  const url = pageUrl(page);
  const image = previewImage(page);
  const attr = (v) => escapeHtml(unescapeHtml(v));
  const tags = [];
  if (!/<link rel="canonical"/.test(html)) tags.push(`<link rel="canonical" href="${url}">`);
  const meta = (kind, key, value) => {
    if (value !== undefined && !html.includes(`${kind}="${key}"`)) tags.push(`<meta ${kind}="${key}" content="${value}">`);
  };
  meta('property', 'og:type', 'website');
  meta('property', 'og:site_name', 'ES3D');
  if (title) meta('property', 'og:title', attr(title[1].replace(/ - ES3D$/, '')));
  if (description) meta('property', 'og:description', description[1]);
  meta('property', 'og:url', url);
  meta('property', 'og:image', image.url);
  meta('property', 'og:image:width', String(image.width));
  meta('property', 'og:image:height', String(image.height));
  meta('property', 'og:image:alt', attr(image.alt));
  meta('property', 'og:locale', 'en_GB');
  meta('name', 'twitter:card', 'summary_large_image');
  meta('name', 'twitter:image', image.url);
  meta('name', 'twitter:image:alt', attr(image.alt));
  if (!tags.length) return html;
  return html.replace(/\s*<\/head>/, (end) => `\n${tags.join('\n')}${end}`);
}

const ORG_ID = 'https://es3d.org/#organization';
const SITE_ID = 'https://es3d.org/#website';
const SITE_DESCRIPTION = 'ES3D (Extensible Scalable 3D) is a file format for 3D scenes you can write by hand, with a free converter, a browser editor and a WebGPU/WebGL2 renderer.';
const YOUTUBE_CHANNEL = 'https://www.youtube.com/@es3dfile';

/** Raster wordmark. Both sides are at least 112px, which is Google's minimum for a logo. */
const LOGO = {
  '@type': 'ImageObject',
  url: 'https://es3d.org/logo.png',
  contentUrl: 'https://es3d.org/logo.png',
  width: 1216,
  height: 384,
};

function organizationNode() {
  return {
    '@type': 'Organization',
    '@id': ORG_ID,
    name: 'ES3D',
    url: 'https://es3d.org/',
    description: SITE_DESCRIPTION,
    logo: LOGO,
    sameAs: ['https://github.com/bitilia/es3d', 'https://www.npmjs.com/package/@es3d/es3d', YOUTUBE_CHANNEL],
  };
}

function websiteNode() {
  return {
    '@type': 'WebSite',
    '@id': SITE_ID,
    url: 'https://es3d.org/',
    name: 'ES3D',
    alternateName: 'Extensible Scalable 3D',
    description: SITE_DESCRIPTION,
    publisher: { '@id': ORG_ID },
    inLanguage: 'en',
  };
}

function jsonLd(data) {
  return JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
}

function plainText(html) {
  return unescapeHtml(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Questions from the FAQ: each is a fold, the question its summary, for FAQPage markup. */
function faqEntities(html) {
  const questions = [];
  for (const m of html.matchAll(/<details class="fold faq-item">\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)) {
    const name = plainText(m[1]);
    const text = plainText(m[2]);
    if (name && text) questions.push({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } });
  }
  return questions.length ? questions : null;
}

function breadcrumbNode(url, items) {
  return {
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumb`,
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

/**
 * JSON-LD for a page: the organization, the site, the page and a breadcrumb trail; the FAQ is also
 * an FAQPage. A page with structured data of its own only gains the breadcrumbs.
 */
export function structuredData(html, file) {
  const page = pageFor(file);
  if (!page || page.sitemap === false) return html;
  const url = pageUrl(page);
  const title = /<title>([^<]*)<\/title>/.exec(html);
  const description = /<meta name="description" content="([^"]*)"/.exec(html);
  const name = title ? unescapeHtml(title[1]).replace(/ - ES3D$/, '') : (page.name || 'ES3D');
  const crumbs = breadcrumbItems(page, name);
  const blocks = [];
  if (!html.includes('application/ld+json')) {
    const image = previewImage(page);
    const faq = file === 'faq/index.html' ? faqEntities(html) : null;
    const graph = [
      organizationNode(),
      websiteNode(),
      {
        '@type': faq ? ['WebPage', 'FAQPage'] : 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name,
        ...(description ? { description: unescapeHtml(description[1]) } : {}),
        isPartOf: { '@id': SITE_ID },
        publisher: { '@id': ORG_ID },
        inLanguage: 'en',
        dateModified: siteDateTime(),
        primaryImageOfPage: { '@type': 'ImageObject', url: image.url, width: image.width, height: image.height },
        ...(faq ? { mainEntity: faq } : {}),
        ...(crumbs.length > 1 ? { breadcrumb: { '@id': `${url}#breadcrumb` } } : {}),
      },
    ];
    if (crumbs.length > 1) graph.push(breadcrumbNode(url, crumbs));
    blocks.push({ '@context': 'https://schema.org', '@graph': graph });
  } else {
    const extra = [];
    if (!html.includes(ORG_ID)) extra.push(organizationNode(), websiteNode());
    if (crumbs.length > 1 && !html.includes('BreadcrumbList')) extra.push(breadcrumbNode(url, crumbs));
    if (extra.length) blocks.push({ '@context': 'https://schema.org', '@graph': extra });
  }
  if (!blocks.length) return html;
  const scripts = blocks.map((b) => `<script type="application/ld+json">\n${jsonLd(b)}\n</script>`).join('\n');
  return html.replace(/\s*<\/head>/, (end) => `\n${scripts}${end}`);
}

/**
 * The 404 page is served at any depth, so its links start from the site's base path: "" at a domain
 * root, "/<repository>" on a GitHub Pages project site. The website workflow passes it in.
 */
function basePath() {
  return (process.env.SITE_BASE_PATH || '').replace(/\/+$/, '');
}

/** A page as it is served; `file` is relative to docs/. Shared partials use ROOT, so a page in a folder still reaches the site root. */
export function pageHtml(html, file) {
  const dir = path.posix.dirname(file || '.');
  const pageDir = dir === '.' ? '' : dir;
  const root = pageDir ? `${pageDir.split('/').map(() => '..').join('/')}/` : '';
  const out = structuredData(linkPreview(expandPage(html, { ROOT: root, HOME: root || './', PAGE_DIR: pageDir }), file), file);
  return file === '404.html' ? out.replace(/<head>/, `<head>\n<base href="${basePath()}/">`) : out;
}

export default function sitePlugin() {
  return {
    name: 'es3d-site',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => pageHtml(html, ctx?.filename ? path.relative(DOCS, ctx.filename).split(path.sep).join('/') : ''),
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml() });
      for (const file of Object.keys(PREVIEW_IMAGES)) {
        this.emitFile({ type: 'asset', fileName: `images/${file}`, source: fs.readFileSync(path.join(DOCS, 'images', file)) });
      }
    },
    configureServer(server) {
      // the dev server answers for the files the build writes
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        const image = /^\/images\/([\w.-]+)$/.exec(url);
        if (url === '/sitemap.xml') {
          res.setHeader('Content-Type', 'application/xml');
          res.end(sitemapXml());
        } else if (image && PREVIEW_IMAGES[image[1]]) {
          res.setHeader('Content-Type', 'image/jpeg');
          res.end(fs.readFileSync(path.join(DOCS, 'images', image[1])));
        } else {
          next();
        }
      });
      const watched = [PARTIALS, DOCS, path.join(ROOT, 'README.md')];
      server.watcher.add(watched);
      server.watcher.on('change', (file) => {
        if (watched.some((w) => file.startsWith(w))) server.ws.send({ type: 'full-reload' });
      });
    },
  };
}
