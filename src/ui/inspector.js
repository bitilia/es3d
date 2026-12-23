// Object / property inspector: shows the selected element's attributes with
// typed widgets; edits are turned into minimal source text edits by the app.

import { h, clear, formatCount } from './dom.js';
import { iconButton } from './icons.js';
import { elementSpec, valueOf, CONTAINERS } from '../format/schema.js';
import { colorToHex } from '../format/colors.js';
import { formatAttrValue } from '../format/serializer.js';
import { widgetFor, SNIPPETS } from './text-edits.js';
import { summarize } from './scene-tree.js';

function defaultRaw(elName, canonical, spec) {
  const d = spec.default;
  if (d === undefined) {
    switch (spec.type) {
      case 'vec3':
        return '0,0,0';
      case 'color':
        return '#ffffff';
      case 'bool':
        return 'true';
      case 'transform':
        return 'translate(0,0,0)';
      case 'number':
      case 'angle':
        return '1';
      case 'ref':
        return '';
      default:
        return '';
    }
  }
  const fake = { name: elName, values: { [canonical]: d } };
  return formatAttrValue(fake, canonical, '', { normalize: true, pretty: true, precision: null });
}

export class Inspector {
  /**
   * @param {HTMLElement} container
   * @param {object} handlers {onEdit(el, name, raw), onRemove(el, name), onDelete(el), onAddChild(el, kind), onReveal(el), onSelect(uid)}
   */
  constructor(container, handlers = {}) {
    this.container = container;
    this.h = handlers;
  }

  empty(message) {
    clear(this.container).append(h('div', { class: 'insp-empty' }, message));
  }

  /**
   * @param {import('../format/ast.js').Document} doc
   * @param {import('../format/ast.js').Element} el
   * @param {{instances?: number, geometry?: object, diagnostics?: object[]}} info
   */
  show(doc, el, info = {}) {
    clear(this.container);
    if (!el) return this.empty('Select an element in the scene tree or click an object in the viewport.');
    const spec = elementSpec(el.name);
    const parts = [this.header(el), spec && h('p', { class: 'insp-desc' }, spec.desc), ...this.facts(el, info)];
    if (spec) parts.push(this.attributes(doc, el, spec, info.diagnostics || []), this.addAttribute(el, spec), this.addChild(el, spec));
    this.container.append(...parts.filter(Boolean));
  }

  header(el) {
    const id = el.values && el.values.id;
    return h(
      'div',
      { class: 'insp-head' },
      h('div', { class: 'insp-title' }, h('code', {}, `<${el.name}>`), id !== undefined ? h('span', { class: 'insp-id' }, '#' + id) : null, h('span', { class: 'insp-summary' }, summarize(el))),
      h(
        'div',
        { class: 'insp-actions' },
        h('button', { class: 'small', title: 'Show this element in the source', onclick: () => this.h.onReveal && this.h.onReveal(el) }, 'Source'),
        el.parent ? h('button', { class: 'small danger', title: 'Delete this element', onclick: () => this.h.onDelete && this.h.onDelete(el) }, 'Delete') : null,
      ),
    );
  }

  /** Lines about how the element is drawn. */
  facts(el, { instances, geometry: g }) {
    const lines = [];
    const add = (...content) => lines.push(h('div', { class: 'insp-meta' }, ...content));
    if (instances !== undefined) add(`${formatCount(instances)} rendered instance${instances === 1 ? '' : 's'}`);
    if (g) add(`Geometry: ${formatCount(g.triangles)} triangles at full detail, ${g.lods} level${g.lods === 1 ? '' : 's'} of detail${g.shared > 1 ? `, shared by ${formatCount(g.shared)} instances` : ''}`);
    if (el.name === 'use' && el.target) {
      const select = (e) => {
        e.preventDefault();
        if (this.h.onSelect) this.h.onSelect(el.target.uid);
      };
      add('Instance of ', h('a', { href: '#', onclick: select }, `#${el.values.ref} <${el.target.name}>`));
    }
    return lines;
  }

  attributes(doc, el, spec, diagnostics) {
    const index = el.attrIndex || {};
    const table = h('div', { class: 'insp-attrs' });
    for (const [name, a] of Object.entries(index)) {
      const diag = diagnostics.findLast((d) => a && d.offset >= a.nameStart && d.offset <= a.valueEnd + 1);
      table.append(this.row(doc, el, name, spec.attrs[name], diag));
    }
    const known = Object.values(index);
    for (const a of el.attrs) {
      if (!known.includes(a)) table.append(h('div', { class: 'insp-row bad' }, h('label', {}, a.name), h('span', { class: 'insp-error' }, 'unknown attribute')));
    }
    if (el.text !== null && el.text !== undefined && spec.children === 'text') {
      table.append(h('div', { class: 'insp-row' }, h('label', {}, 'text'), h('span', { class: 'insp-text' }, el.text.trim())));
    }
    return table;
  }

  addAttribute(el, spec) {
    const missing = Object.keys(spec.attrs).filter((k) => !Object.hasOwn(el.attrIndex || {}, k));
    if (!missing.length) return null;
    const sel = h('select', { class: 'small' }, h('option', { value: '' }, 'Add attribute…'), ...missing.map((k) => h('option', { value: k, title: spec.attrs[k].desc }, k)));
    sel.addEventListener('change', () => {
      const k = sel.value;
      if (k && this.h.onEdit) this.h.onEdit(el, k, defaultRaw(el.name, k, spec.attrs[k]));
    });
    return h('div', { class: 'insp-add' }, sel);
  }

  addChild(el, spec) {
    const canHold = Array.isArray(spec.children) && (CONTAINERS.includes(el.name) || ['scene', 'es3d', 'defs'].includes(el.name));
    if (!canHold) return null;
    const sel = h('select', { class: 'small' }, h('option', { value: '' }, 'Add child…'), ...Object.keys(SNIPPETS).map((k) => h('option', { value: k }, k)));
    sel.addEventListener('change', () => sel.value && this.h.onAddChild && this.h.onAddChild(el, sel.value));
    return h('div', { class: 'insp-add' }, sel);
  }

  row(doc, el, name, aspec, diag) {
    const a = el.attrIndex[name];
    const raw = a ? a.value : '';
    const widget = widgetFor(el.name, name);
    const commit = (value) => {
      if (value !== raw) this.h.onEdit && this.h.onEdit(el, name, value);
    };
    let input;
    if (widget === 'bool') {
      input = h('input', { type: 'checkbox', checked: raw.trim() === 'true' });
      input.addEventListener('change', () => commit(input.checked ? 'true' : 'false'));
    } else if (widget === 'enum') {
      input = h('select', {}, ...aspec.values.map((v) => h('option', { value: v, selected: v === raw.trim() }, v)));
      if (!aspec.values.includes(raw.trim())) input.prepend(h('option', { value: raw, selected: true }, raw));
      input.addEventListener('change', () => commit(input.value));
    } else if (widget === 'color') {
      const v = el.values && el.values[name];
      const pick = h('input', { type: 'color', value: v ? colorToHex([v[0], v[1], v[2], 1]) : '#ffffff' });
      const text = h('input', { type: 'text', value: raw, spellcheck: false });
      let t = 0;
      pick.addEventListener('input', () => {
        text.value = pick.value;
        clearTimeout(t);
        t = setTimeout(() => commit(pick.value), 120);
      });
      text.addEventListener('change', () => commit(text.value));
      input = h('span', { class: 'insp-color' }, pick, text);
    } else {
      input = h('input', { type: 'text', value: raw, spellcheck: false });
      input.addEventListener('change', () => commit(input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          // keep the key's default action away from the editor that receives the edit
          e.preventDefault();
          input.blur();
          return;
        }
        if (widget === 'number' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const n = Number(input.value);
          if (!Number.isFinite(n)) return;
          e.preventDefault();
          const step = e.shiftKey ? 1 : e.altKey ? 0.01 : 0.1;
          const nv = Math.round((n + (e.key === 'ArrowUp' ? step : -step)) * 1e6) / 1e6;
          if (aspec && aspec.min !== undefined && nv < aspec.min) return;
          input.value = String(nv);
          commit(input.value);
        }
      });
    }
    const label = h('label', { title: aspec ? aspec.desc : '' }, name, a && a.name !== name ? h('span', { class: 'insp-alias' }, ` (${a.name})`) : null);
    const remove = iconButton('close', `Remove ${name}`, () => this.h.onRemove && this.h.onRemove(el, name));
    const row = h('div', { class: 'insp-row' + (diag ? ' bad' : '') }, label, input, remove);
    if (diag) row.append(h('div', { class: 'insp-error' }, diag.message));
    if (aspec && aspec.default !== undefined && el.values && el.values[name] !== undefined) {
      const def = valueOf({ name: el.name, values: {} }, name);
      if (def !== undefined && JSON.stringify(def) === JSON.stringify(el.values[name])) row.classList.add('is-default');
    }
    return row;
  }
}
