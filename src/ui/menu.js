// Drop-down menus: a button with data-menu="<id>" opens that popover below
// itself. The browser closes it on a click outside; this adds placement and
// the keys of a menu (arrows, Home, End, Escape, Tab).

const ITEMS = 'button:not(:disabled), a[href], input, select';

const itemsOf = (menu) => [...menu.querySelectorAll(ITEMS)].filter((el) => el.offsetParent !== null);

/** Below the button, moved to stay inside the window. */
function place(button, menu) {
  const b = button.getBoundingClientRect();
  const gap = 4;
  menu.style.maxHeight = `${Math.max(120, innerHeight - b.bottom - 3 * gap)}px`;
  menu.style.top = `${b.bottom + gap}px`;
  menu.style.left = `${Math.max(2 * gap, Math.min(b.left, innerWidth - menu.offsetWidth - 2 * gap))}px`;
}

function moveFocus(menu, key) {
  const items = itemsOf(menu);
  const at = items.indexOf(document.activeElement);
  const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[key];
  items.at(next % items.length)?.focus();
}

function wire(button) {
  const menu = document.getElementById(button.dataset.menu);
  const open = () => menu.matches(':popover-open');
  let wasOpen = false;
  button.setAttribute('aria-expanded', 'false');
  // pressing the button closes an open menu first, so the click must not open it again
  button.addEventListener('pointerdown', () => (wasOpen = open()));
  button.addEventListener('click', (e) => {
    const close = e.detail ? wasOpen : open();
    wasOpen = false;
    if (close) return menu.hidePopover();
    menu.showPopover();
    place(button, menu);
    if (!e.detail) moveFocus(menu, 'Home');
  });
  button.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (!open()) button.click();
    else moveFocus(menu, 'Home');
  });
  menu.addEventListener('toggle', () => button.setAttribute('aria-expanded', String(open())));
  menu.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the page's single-letter shortcuts are not for the menu
    if (e.key === 'Tab') menu.hidePopover();
    if (e.target.tagName === 'SELECT' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    moveFocus(menu, e.key);
  });
  // a command closes the menu; the checkboxes of a data-stay menu leave it open
  menu.addEventListener('click', (e) => {
    if (!('stay' in menu.dataset) && e.target.closest('button, a')) menu.hidePopover();
  });
}

export function wireMenus(root = document) {
  root.querySelectorAll('[data-menu]').forEach(wire);
}
