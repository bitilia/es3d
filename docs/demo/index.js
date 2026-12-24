import { createStage } from './stage.js';
import { villageScene } from './ashby/scene.js';
import { giftScene, loadGift } from './parcel/scene.js';
import { bikeScene } from './spoke/scene.js';
import dragonScene from './dragon/scene/dragon.es3d?raw';

// The size lines are in the HTML already (docs/site/sizes.json); this only draws the previews.
const jobs = [
  ['#ashby-view', villageScene(), { playing: true, orbitSpeed: 0.06 }],
  ['#parcel-view', loadGift().then((models) => giftScene('red', models)), { playing: false, orbitSpeed: 0.18 }],
  ['#spoke-view', bikeScene('signal'), { playing: true, orbitSpeed: 0.15 }],
  ['#dragon-view', dragonScene, { playing: true, autoOrbit: false }, 1],
];

for (const [sel, source, opts, progress] of jobs) {
  const canvas = document.querySelector(sel);
  Promise.all([createStage(canvas, { ...opts, interactive: false }), Promise.resolve(source)])
    .then(([stage, doc]) => {
      stage.show(doc);
      // Brood is posed by scroll progress: here she stays awake, whatever this page does
      if (progress !== undefined) stage.progress = progress;
    })
    .catch((err) => console.error(err));
}
