// Behaviour shared by the pages built from the site partials. Each part only
// adds to a page that already works without script.

const SCROLLER = 'data-scroll-focus';

/**
 * A code block or table wider than the column scrolls sideways, and a keyboard can only scroll what
 * it can focus. What overflows gets a tab stop (a table also a name) and loses it when a wider
 * window shows it whole.
 */
function focusableScrollers(root = document) {
  const boxes = root.querySelectorAll('main pre, main .table-wrap');
  if (!boxes.length || typeof ResizeObserver !== 'function') return;
  const update = (el) => {
    const scrolls = el.scrollWidth > el.clientWidth + 1;
    if (scrolls && !el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '0');
      el.setAttribute(SCROLLER, '');
      if (el.classList.contains('table-wrap')) {
        el.setAttribute('role', 'region');
        el.setAttribute('aria-label', tableName(el));
      }
    } else if (!scrolls && el.hasAttribute(SCROLLER)) {
      for (const a of ['tabindex', SCROLLER, 'role', 'aria-label']) el.removeAttribute(a);
    }
  };
  const ro = new ResizeObserver((entries) => entries.forEach((e) => update(e.target)));
  boxes.forEach((el) => ro.observe(el));
}

/**
 * "Table: <the heading above it>", numbered when one heading has several
 * tables ("Table 2 of 2: ..."), so each name is different.
 */
function tableName(wrap) {
  const isHeading = (el) => /^H[1-6]$/.test(el.tagName);
  const isTable = (el) => el.classList.contains('table-wrap');
  let heading = null;
  let index = 1;
  for (let el = wrap.previousElementSibling; el && !heading; el = el.previousElementSibling) {
    if (isHeading(el)) heading = el;
    else if (isTable(el)) index++;
  }
  let count = index;
  for (let el = wrap.nextElementSibling; el && !isHeading(el); el = el.nextElementSibling) if (isTable(el)) count++;
  const name = heading ? heading.textContent.trim() : document.title;
  return count > 1 ? `Table ${index} of ${count}: ${name}` : `Table: ${name}`;
}

/**
 * On a phone the site navigation folds behind a Menu button that names the
 * current page. Without this script the links are all listed instead.
 */
function phoneMenu() {
  const nav = document.querySelector('.nav');
  const button = nav && nav.querySelector('.nav-toggle');
  if (!button) return;
  const current = nav.querySelector('a[aria-current]');
  const label = button.querySelector('.nav-toggle-current');
  if (current && label) {
    const name = current.firstChild.textContent.trim();
    label.textContent = name;
    button.setAttribute('aria-label', `Menu, current page: ${name}`);
  }
  const setOpen = (open) => {
    nav.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
  };
  nav.classList.add('collapsible');
  button.addEventListener('click', () => setOpen(!nav.classList.contains('open')));
  nav.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('open')) {
      setOpen(false);
      button.focus();
    }
  });
}

/**
 * On wide screens a navigation entry with pages below it shows them beside it: on hover with a
 * mouse, or with its arrow button from a keyboard or by touch. The entry itself stays a link.
 */
function flyouts() {
  const nav = document.querySelector('.nav');
  if (!nav) return;
  let open = null; // { item, pinned }
  let timer = 0;
  let waiting = null; // what the pointer has set off, not done yet
  const cancel = () => {
    clearTimeout(timer);
    waiting = null;
  };
  const later = (run, ms) => {
    cancel();
    waiting = () => later(run, ms);
    timer = setTimeout(() => {
      waiting = null;
      run();
    }, ms);
  };
  const close = () => {
    cancel();
    if (!open) return;
    open.item.classList.remove('flyout-open');
    open.item.querySelector('.flyout-toggle').setAttribute('aria-expanded', 'false');
    open = null;
  };
  const show = (item, pinned) => {
    cancel();
    if (open && open.item === item) {
      open.pinned ||= pinned;
      return;
    }
    close();
    item.classList.add('flyout-open');
    item.querySelector('.flyout-toggle').setAttribute('aria-expanded', 'true');
    open = { item, pinned };
  };
  for (const button of nav.querySelectorAll('.flyout-toggle')) {
    const item = button.closest('li');
    // a short wait, so that a pointer passing by opens nothing and one cutting a corner keeps the panel
    item.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch') return;
      later(() => show(item, false), 90);
    });
    item.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return;
      cancel();
      if (open && !open.pinned) later(close, 220);
    });
    button.addEventListener('click', () => {
      if (open && open.item === item && open.pinned) close();
      else show(item, true);
    });
    item.addEventListener('focusout', (e) => {
      if (open && open.item === item && e.relatedTarget && !item.contains(e.relatedTarget)) close();
    });
  }
  // while the pointer heads for the open panel, the entries it crosses do not close or replace it
  let lastX = 0;
  nav.addEventListener('pointermove', (e) => {
    if (open && waiting && e.clientX > lastX) waiting();
    lastX = e.clientX;
  });
  nav.classList.add('has-flyouts');
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open) return;
    const { item } = open;
    const inside = item.querySelector('.flyout').contains(document.activeElement);
    close();
    if (inside) item.querySelector('.flyout-toggle').focus();
  });
  document.addEventListener('pointerdown', (e) => {
    if (open && !open.item.contains(e.target)) close();
  });
}

/**
 * Blubert, a rag doll who peeks out from behind the page now and then (blubert.js).
 * Loaded once the page is idle, and only with motion allowed and enough
 * margin beside the panel for him to stand in.
 */
function blubert() {
  const param = new URLSearchParams(location.search).get('blubert');
  if (param === 'off') return;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const panel = document.querySelector('.site');
  if (!panel || (reduced && !param)) return;
  const roomy = () => window.innerWidth - panel.getBoundingClientRect().width >= 2 * 96;
  let started = false;
  const start = () => {
    if (started || !roomy()) return;
    started = true;
    removeEventListener('resize', start);
    import('./blubert.js').then((m) => m.startBlubert({ only: param })).catch(() => {});
  };
  const whenIdle = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(start, { timeout: 5000 }) : setTimeout(start, 2000));
  const later = () => setTimeout(whenIdle, param ? 0 : 2500);
  if (document.readyState === 'complete') later();
  else addEventListener('load', later, { once: true });
  // a window made wider later gets him too
  addEventListener('resize', start, { passive: true });
}

/**
 * A link to something inside a closed fold (an element of the reference, a
 * question of the FAQ) opens that fold first, so the target can be seen.
 */
function openFoldsForLinks() {
  const reveal = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id && document.getElementById(id);
    if (!target) return;
    let opened = false;
    for (let el = target; el; el = el.parentElement) {
      if (el.tagName === 'DETAILS' && !el.open) {
        el.open = true;
        opened = true;
      }
    }
    if (opened) target.scrollIntoView();
  };
  addEventListener('hashchange', reveal);
  reveal();
}

focusableScrollers();
phoneMenu();
flyouts();
openFoldsForLinks();
blubert();
