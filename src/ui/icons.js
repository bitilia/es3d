// Studio's icons: the files of docs/public/icons, drawn in the colour and size of
// the text around them. An icon is decoration; the control it sits in has the name.

import { h } from './dom.js';
import { elementSpec } from '../format/schema.js';

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = '../icons/'; // from Studio's page

/** The icon in the file of that name. */
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `${ICONS}${name}.svg#icon`);
  svg.append(use);
  return svg;
}

/** The icon of an ES3D element, or a dot when there is no such element. */
export const elementIcon = (name) => icon(elementSpec(name) ? name : 'dot');

/** A button that shows only an icon; `title` is its tooltip and its name. */
export function iconButton(name, title, onclick) {
  return h('button', { type: 'button', class: 'icon', title, 'aria-label': title, onclick }, icon(name));
}
