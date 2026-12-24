import { createStage } from '../stage.js';
import source from './scene/dragon.es3d?raw';
import { writeHandoff } from '../../site/handoff.js';

// Every movement is in the file, on its scroll timeline. The page only scrolls.
const bar = document.querySelector('#progress');
let shown = -1;
const stage = await createStage(document.querySelector('#view'), {
  playing: true,
  scroll: document.querySelector('#tour'),
  onFrame(dt, s) {
    if (s.progress === shown) return;
    shown = s.progress;
    bar.style.transform = `scaleY(${shown})`;
  },
});

const result = stage.show(source);
if (result.ok) document.querySelector('[data-stat="instances"]').textContent = result.scene.count.toLocaleString('en-US');

document.querySelector('#sleep').addEventListener('click', () => {
  scrollTo({ top: 0, behavior: stage.reducedMotion ? 'auto' : 'smooth' });
});

document.querySelector('#open-studio').addEventListener('click', () => {
  // Studio opens the handed-over document; without storage, fall back to an empty Studio
  const ok = writeHandoff('dragon.es3d', source);
  location.href = ok ? '../../studio/?handoff' : '../../studio/';
});
