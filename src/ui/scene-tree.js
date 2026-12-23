// Scene tree: the document's element hierarchy with summaries, instance
// counts and selection. Expansion state survives re-parses (keyed by path).

import { h, clear } from './dom.js';
import { elementIcon, icon } from './icons.js';
import { valueOf, elementSpec } from '../format/schema.js';
import { colorToHex } from '../format/colors.js';

const fmt = (v) => (Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : String(Number(v.toFixed(3))));

const radiusOf = (el) => `r=${fmt(valueOf(el, 'radius'))}`;
const radiusAndHeight = (el) => `${radiusOf(el)} h=${fmt(valueOf(el, 'height'))}`;
const pathName = (el, v) => (v.path ? `path=${v.path}` : '');
const textStart = (el) => (el.text ? el.text.trim().slice(0, 40) : '');

/** Per element: what its row says after the name, from the element and its values. */
const SUMMARIES = {
  box(el) {
    const s = valueOf(el, 'size');
    return s.every((x) => x === s[0]) ? fmt(s[0]) : s.map(fmt).join('×');
  },
  sphere: radiusOf,
  capsule: radiusAndHeight,
  cylinder: radiusAndHeight,
  cone: radiusAndHeight,
  torus: (el) => `${radiusOf(el)} t=${fmt(valueOf(el, 'tube'))}`,
  use: (el, v) => (v.ref ? `of ${v.ref}` : ''),
  repeat: (el, v) => (v.count !== undefined ? `×${v.count}` : ''),
  scatter(el, v) {
    if (v.grid) return `×${v.grid[0] * v.grid[1]} grid`;
    return v.count !== undefined ? `×${v.count}` : '';
  },
  lod: (el, v) => (v.distances ? `${v.distances.length + 1} levels` : ''),
  light: (el, v) => v.type || '',
  camera: (el) => valueOf(el, 'type'),
  gear: (el) => `${valueOf(el, 'teeth')} teeth`,
  extrude: pathName,
  revolve: pathName,
  path: pathName,
  sweep: pathName,
  mesh: (el, v) => (v.positions ? `${Math.floor(v.positions.length / 3)} verts` : ''),
  title: textStart,
  desc: textStart,
};

/** A few words about an element: its size, count or target. */
export function summarize(el) {
  return Object.hasOwn(SUMMARIES, el.name) ? SUMMARIES[el.name](el, el.values || {}) : '';
}

export class SceneTree {
  constructor(container, { onSelect } = {}) {
    this.container = container;
    this.onSelect = onSelect || null;
    this.expanded = new Map(); // path -> bool
    this.rows = new Map(); // uid -> row element
    this.selected = 0;
    this.limit = new Map(); // path -> children shown
  }

  pathOf(el) {
    const parts = [];
    for (let e = el; e && e.parent; e = e.parent) parts.unshift(e.parent.children.filter((c) => c.type === 'element').indexOf(e));
    return parts.join('/');
  }

  isExpanded(el, depth) {
    const p = this.pathOf(el);
    if (this.expanded.has(p)) return this.expanded.get(p);
    if (el.name === 'defs') return false;
    return depth < 2;
  }

  setDocument(doc) {
    this.doc = doc;
    clear(this.container);
    this.rows.clear();
    if (!doc || !doc.root) return;
    const list = h('div', { class: 'tree', role: 'tree' });
    const add = (el, depth, into) => {
      const kids = el.children.filter((c) => c.type === 'element');
      const open = this.isExpanded(el, depth);
      const spec = elementSpec(el.name);
      const color = el.values && el.values.color ? colorToHex(el.values.color) : null;
      const row = h(
        'div',
        {
          class: 'tree-row' + (el.uid === this.selected ? ' selected' : '') + (spec ? '' : ' unknown'),
          role: 'treeitem',
          style: { paddingLeft: `${6 + depth * 14}px` },
          title: spec ? spec.desc : 'Unknown element',
          onclick: (e) => {
            e.stopPropagation();
            this.select(el.uid, true);
          },
        },
        h(
          'span',
          {
            class: 'tree-toggle' + (kids.length ? '' : ' leaf'),
            onclick: (e) => {
              e.stopPropagation();
              if (!kids.length) return;
              this.expanded.set(this.pathOf(el), !open);
              this.setDocument(this.doc);
            },
          },
          kids.length ? icon(open ? 'expanded' : 'collapsed') : null,
        ),
        h('span', { class: 'tree-icon' }, elementIcon(el.name)),
        h('span', { class: 'tree-name' }, el.name),
        el.values && el.values.id !== undefined ? h('span', { class: 'tree-id' }, '#' + el.values.id) : null,
        color ? h('span', { class: 'swatch', style: { background: color } }) : null,
        h('span', { class: 'tree-summary' }, summarize(el)),
      );
      this.rows.set(el.uid, row);
      into.append(row);
      if (kids.length && open) {
        const p = this.pathOf(el);
        const max = this.limit.get(p) || 300;
        kids.slice(0, max).forEach((k) => add(k, depth + 1, into));
        if (kids.length > max) {
          into.append(
            h(
              'div',
              {
                class: 'tree-row tree-more',
                style: { paddingLeft: `${20 + (depth + 1) * 14}px` },
                onclick: () => {
                  this.limit.set(p, max + 1000);
                  this.setDocument(this.doc);
                },
              },
              `… ${kids.length - max} more`,
            ),
          );
        }
      }
    };
    add(doc.root, 0, list);
    this.container.append(list);
  }

  /** Select an element; expands its ancestors. */
  select(uid, notify = false) {
    this.selected = uid;
    const el = this.doc && this.doc.byUid.get(uid);
    if (el) {
      let changed = false;
      for (let p = el.parent; p; p = p.parent) {
        const path = this.pathOf(p);
        if (this.expanded.get(path) !== true && !(p.name !== 'defs' && !this.expanded.has(path) && this.depthOf(p) < 2)) {
          this.expanded.set(path, true);
          changed = true;
        }
      }
      if (changed || !this.rows.has(uid)) this.setDocument(this.doc);
    }
    for (const [u, row] of this.rows) row.classList.toggle('selected', u === uid);
    const row = this.rows.get(uid);
    if (row) row.scrollIntoView({ block: 'nearest' });
    if (notify && this.onSelect) this.onSelect(uid);
  }

  depthOf(el) {
    let d = 0;
    for (let p = el.parent; p; p = p.parent) d++;
    return d;
  }
}
