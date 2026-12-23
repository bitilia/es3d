// The page chrome both castle pages share (main.js for ES3D, glTF/main.js for
// glTF): the header, chapter navigation and the progress bars. It works with
// or without 3D.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Progress values of the chapter stops, in page order (see keyTimes in the scene). */
const stops = $$('[data-es3d-stop]').map((el) => Number(el.dataset.es3dStop));

const header = $('#site-header');
let scrollQueued = false;
const onScroll = () => {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    header.classList.toggle('is-scrolled', scrollY > 24);
  });
};
addEventListener('scroll', onScroll, { passive: true });
onScroll();

/** Scroll so that a section's stop marker sits in the middle of the viewport: its key view. */
function scrollToSection(section) {
  const marker = $('.stop', section);
  const target = scrollY + marker.getBoundingClientRect().top - innerHeight / 2;
  scrollTo({ top: Math.max(0, target), behavior: reducedMotion.matches ? 'auto' : 'smooth' });
}

// links to a chapter fly to its key view; other in-page links (the skip
// link) keep their usual behaviour
export const menu = $('#mobile-menu');
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const id = link.getAttribute('href').slice(1);
  const section = id && document.getElementById(id);
  if (!section || !$('.stop', section)) return;
  event.preventDefault();
  try {
    if (menu.matches(':popover-open')) menu.hidePopover();
  } catch {
    // no popover support: the menu button does nothing there anyway
  }
  scrollToSection(section);
  history.replaceState(null, '', `#${id}`);
});

// chapter rail: the stop nearest to the camera's progress is the current
// step; the header and phone menus mark the same chapter where they list it
const railLinks = $$('.rail a');
const chapterIds = railLinks.map((a) => a.getAttribute('href').slice(1));
const menuLinks = $$('.site-nav a, .mobile-menu-list a');
let currentStep = -1;
function updateRail(progress) {
  let best = 0;
  for (let i = 1; i < stops.length; i++) if (Math.abs(stops[i] - progress) < Math.abs(stops[best] - progress)) best = i;
  if (best === currentStep) return;
  currentStep = best;
  railLinks.forEach((a, i) => (i === best ? a.setAttribute('aria-current', 'step') : a.removeAttribute('aria-current')));
  const href = `#${chapterIds[best]}`;
  menuLinks.forEach((a) => (a.getAttribute('href') === href ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current')));
}

// without a stage, progress follows the page scroll through the tour
export const tour = $('#tour');
export function pageProgress() {
  const r = tour.getBoundingClientRect();
  const range = r.height - innerHeight;
  return range > 0 ? Math.min(1, Math.max(0, -r.top / range)) : 0;
}

// Progress is set on the two bars that draw it. Set on the root, an
// inherited custom property would restyle the whole page on every frame
// of scrolling.
const progressBars = $$('.progress-line span, .rail-track span');
let shownProgress = -1;
export function showProgress(p) {
  if (Math.abs(p - shownProgress) < 0.0005) return;
  shownProgress = p;
  const value = p.toFixed(4);
  for (const bar of progressBars) bar.style.setProperty('--progress', value);
  updateRail(p);
}

// the chapter rail bows out once the flight is over
new IntersectionObserver(([entry]) => document.body.classList.toggle('past-tour', entry.isIntersecting), { rootMargin: '0px 0px -40% 0px' }).observe($('.made-of'));
