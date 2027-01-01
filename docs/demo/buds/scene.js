// Buds: a pair of earbuds in a charging case, in centimetres, and one earbud taken apart.
//
// The case is a stadium in plan, so its body, lid and lining are each one cross-section
// swept around that outline (a sweep's profile is written height,outward). The earbud's
// skin blends an egg, a nozzle and a stem into one surface that no single shape describes,
// so it is the document's one sculpted part: two meshes, cut on the parting line
// (shell.js, written by scripts/make_bud.py). Everything inside it is shapes again.
//
// The colours are materials and nothing else, so a new combination is a new document that
// reuses every mesh of the last one.

import { ALONG_NOZZLE, BACK, FRONT, HEAD_WELLS, NOZZLE, ON_SKIN, SEAL, STEM_WELLS } from './shell.js';

export const LID_DUR = 0.8; // the lid is open
export const OUT_DUR = 1.9; // the earbuds are out

// The four letters of the ES3D logo, in order. Red, green and blue are deepened; orange is
// the logo's own #ff751f, the one bright colour. Then two neutrals. `paint` is the material
// that looks like `color` under the studio lights, which lighten a colour and warm an orange.
export const palette = [
  { id: 'red', name: 'Red', color: '#a3282c', paint: '#8a1b20' },
  { id: 'green', name: 'Green', color: '#17684a', paint: '#0f523a' },
  { id: 'blue', name: 'Blue', color: '#123c7c', paint: '#0d2f68' },
  { id: 'orange', name: 'Orange', color: '#ff751f', paint: '#fc5a06' },
  { id: 'chalk', name: 'Chalk', color: '#f3f1ec' },
  { id: 'graphite', name: 'Graphite', color: '#2b2c2f' },
];

export const parts = [
  { id: 'shell', name: 'Case' },
  { id: 'buds', name: 'Earbuds' },
  { id: 'tips', name: 'Ear tips' },
];

export const firstBuild = { shell: 'blue', buds: 'chalk', tips: 'orange' };

const entry = (id) => palette.find((p) => p.id === id) || palette[0];
const paintOf = (id) => entry(id).paint || entry(id).color;

/** The case interior is not a choice: it is the shell's own hue, very light. */
export function interiorOf(id) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(entry(id).color.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const l = 0.83, s = Math.min(0.5, d / (1 - Math.abs(max + min - 1) || 1));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const at = (k) => l - c / 2 + c * Math.min(1, Math.max(0, Math.abs(((h + k) % 6) - 3) - 1));
  return '#' + [at(0), at(4), at(2)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

const materials = (build, open = false) => `
  <material id="shell" color="${paintOf(build.shell)}" roughness="0.34"/>
  <material id="inside" color="${interiorOf(build.shell)}" roughness="0.5"/>
  <material id="buds" color="${paintOf(build.buds)}" roughness="0.24"${open ? ' doubleSided="true"' : ''}/>
  <material id="tips" color="${paintOf(build.tips)}" roughness="0.62"/>
  <material id="steel" color="#cfd0d2" metallic="1" roughness="0.3"/>
  <material id="gold" color="#e0b060" metallic="1" roughness="0.32"/>
  <material id="copper" color="#c8703c" metallic="1" roughness="0.35"/>
  <material id="black" color="#121315" roughness="0.5"/>
  <material id="lens" color="#07080a" roughness="0.1"/>
  <material id="grille" color="#3a3b3e" metallic="0.7" roughness="0.5" normalMap="bumps(16,1.4)"/>`;

// a tip is an oval mushroom of silicone; it pushes onto the nozzle
const TIP = `<revolve id="tip" segments="96" material="tips" scale="1.07,1,0.94" d="M0.47,0.66 C0.535,0.84 0.48,1.1 0.33,1.21 C0.27,1.255 0.2,1.25 0.185,1.18 L0.18,0.98 L0.225,0.93 L0.25,0.8 L0.29,0.8 L0.27,1 C0.36,1 0.44,0.88 0.435,0.67 Q0.45,0.63 0.47,0.66 Z"/>`;
const GRILLE = `<group id="grilleCap"><cylinder material="grille" radius="0.168" height="0.03" position="0,0.95,0"/><torus material="steel" radius="0.165" tube="0.012" position="0,0.965,0"/></group>`;
// what shows on the skin
const SLOT = (on, w, h, material = 'black') => `<group transform="${ON_SKIN[on]}"><capsule material="${material}" radius="${w}" height="${h}" rotation="90,0,0" scale="1,1,0.2"/></group>`;
const FRONT_HALF = `<group id="frontHalf">${FRONT.replace('<mesh', '<mesh material="buds"')}${SLOT('topVent', 0.045, 0.26, 'grille')}${SLOT('sensor', 0.075, 0.24, 'lens')}</group>`;
const BACK_HALF = `<group id="backHalf">${BACK.replace('<mesh', '<mesh material="buds"')}
      ${SLOT('vent', 0.06, 0.34, 'grille')}${SLOT('mic', 0.03, 0.17, 'grille')}
      <group transform="${ON_SKIN.press}"><capsule material="grille" radius="0.012" height="0.36" rotation="90,0,0" scale="1,1,0.4"/></group>
      <cylinder material="gold" radius="0.055" height="0.02" position="0.33,-1.925,0.12"/>
      <cylinder material="gold" radius="0.055" height="0.02" position="0.33,-1.925,-0.12"/></group>`;

// the plan outline of the case, radius 1.3 around a straight run of 3.5
const AROUND = 'M-1.75,0,1.3 L1.75,0,1.3 C2.468,0,1.3 3.05,0,0.718 3.05,0,0 C3.05,0,-0.718 2.468,0,-1.3 1.75,0,-1.3 L-1.75,0,-1.3 C-2.468,0,-1.3 -3.05,0,-0.718 -3.05,0,0 C-3.05,0,0.718 -2.468,0,1.3 -1.75,0,1.3 Z';
const PLAN = 'M-1.75,-1.17 H1.75 A1.17,1.17 0 0 1 1.75,1.17 H-1.75 A1.17,1.17 0 0 1 -1.75,-1.17 Z';

/**
 * The product: the case and the pair.
 * @param {{shell: string, buds: string, tips: string}} build palette ids
 * @param {{background?: string}} [opts] the flat colour behind the product: the page's own
 */
export function earbudScene(build = firstBuild, { background = '#d6d3cd' } = {}) {
  const fly = `begin="${LID_DUR}s" dur="${(OUT_DUR - LID_DUR).toFixed(1)}s" repeat="1" easing="ease-in-out"`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<es3d version="1" unit="cm">
  <title>Buds</title>
  <environment background="${background}" sky="#ffffff" ground="#4a4743" intensity="0.72" exposure="0.84"/>
  <camera position="4.6,5.2,13.6" target="0,2.35,0" fov="28"/>
  <controls zoom="false" pan="false" minPolar="25" maxPolar="115"/>
  <!-- the studio: a key overhead, a tall strip each side built from stacked lights, a near softbox -->
  <light type="directional" direction="0.42,-0.9,-0.5" intensity="0.95" color="#fffaf2"/>
  <light type="directional" direction="-0.95,-0.42,-0.3" intensity="0.16"/>
  <light type="directional" direction="-0.95,-0.2,-0.3" intensity="0.16"/>
  <light type="directional" direction="-0.95,0.02,-0.3" intensity="0.16"/>
  <light type="directional" direction="0.95,-0.3,-0.1" intensity="0.2" color="#eaf0ff"/>
  <light type="directional" direction="0.95,-0.08,-0.1" intensity="0.2" color="#eaf0ff"/>
  <light type="directional" direction="0.1,-0.35,0.95" intensity="0.6"/>
  <light type="point" position="-3.5,8,8" intensity="26"/>
${materials(build)}

  <defs>
    ${TIP}
    ${GRILLE}
    ${FRONT_HALF}
    ${BACK_HALF}
    <group id="bud">
      <use ref="frontHalf"/><use ref="backHalf"/>
      <polyline material="black" points="${SEAL}" closed="true" smooth="true" radius="0.03"/>
      <group transform="${ALONG_NOZZLE}"><use ref="tip"/><use ref="grilleCap"/></group>
    </group>
  </defs>

  <group name="case">
    <sweep material="shell" along="${AROUND}" d="M0,-1.3 L0,-0.95 C0,-0.36 0.42,0 1.5,0.02 C2.1,0.03 2.6,0.02 3.05,0 Q3.1,0 3.1,-0.05 L3.1,-0.09 Q3.1,-0.14 3.05,-0.14 L1.6,-0.14 L0.6,-0.6 L0.3,-1.3 Z"/>
    <!-- the wells, cut to the earbud's own outline: one step for the head, one for the stem -->
    <extrude material="inside" position="0,2.6,0" rotation="-90,0,0" depth="0.4" bevel="0.035" bevelSegments="4" fillRule="evenodd" d="${PLAN} ${HEAD_WELLS}"/>
    <extrude material="inside" position="0,1.25,0" rotation="-90,0,0" depth="1.36" bevel="0.05" bevelSegments="4" fillRule="evenodd" d="M-1.75,-0.8 H1.75 A0.8,0.8 0 0 1 1.75,0.8 H-1.75 A0.8,0.8 0 0 1 -1.75,-0.8 Z ${STEM_WELLS}"/>
    <box material="black" size="4.6,0.04,1" position="0,1.24,0"/>
    <capsule material="lamp" radius="0.035" height="0.16" position="0,2.45,1.3" rotation="0,0,90"/>
    <cylinder material="steel" radius="0.11" height="1.7" position="0,3.11,-1.27" rotation="0,0,90"/>
    <capsule material="steel" radius="0.17" height="0.96" rotation="0,0,90" scale="0.1,1,1"/>
    <capsule material="black" radius="0.12" height="0.86" rotation="0,0,90" scale="0.2,1,1"/>

    <group position="0,3.12,-1.25">
      <animate attr="rotation" from="0,0,0" to="-102,0,0" dur="${LID_DUR}s" repeat="1" easing="ease-in-out"/>
      <group position="0,0,1.25">
        <sweep material="shell" along="${AROUND}" d="M0.04,0 L0.25,0 C1.12,0 1.58,-0.3 1.58,-1.3 L1.5,-1.3 C1.5,-0.38 1.04,-0.1 0.25,-0.1 L0.04,-0.1 Q0,-0.1 0,-0.06 L0,-0.04 Q0,0 0.04,0 Z"/>
        <sweep material="inside" along="${AROUND}" d="M0.03,-0.095 L0.25,-0.095 C1.03,-0.095 1.49,-0.38 1.49,-1.3 L1.42,-1.3 C1.42,-0.45 0.98,-0.17 0.25,-0.17 L0.03,-0.17 Z"/>
      </group>
    </group>
  </group>
  <material id="lamp" color="#ffffff" emissive="#eafff2" emissiveIntensity="0.9"/>

  <group name="earbuds">
    <group position="1.42,3.22,0">
      <animate attr="position" values="1.42,3.22,0; 1.42,5.1,0; 1.3,5.32,0.7" keyTimes="0,0.75,1" ${fly}/>
      <animate attr="rotation" values="0,0,0; 0,0,0; 0,34,-7" keyTimes="0,0.7,1" ${fly}/>
      <use ref="bud"/>
    </group>
    <group position="-1.42,3.22,0">
      <animate attr="position" values="-1.42,3.22,0; -1.42,5.1,0; -1.2,5.32,0.7" keyTimes="0,0.75,1" ${fly}/>
      <animate attr="rotation" values="0,0,0; 0,0,0; 0,78,6" keyTimes="0,0.7,1" ${fly}/>
      <use ref="bud" scale="-1,1,1"/>
    </group>
  </group>
</es3d>`;
}

// ---- one earbud, taken apart

/** Progress of the page's scroll at each step of its text. */
export const STEPS = [0, 0.25, 0.5, 0.75, 1];

// Every layer slides along the nozzle's axis: how far at each step. `at` is where the layer
// sits on that axis when closed and `reach` its size around it, for its label, which shows from
// step `from`.
export const layers = [
  { id: 'tip', name: 'Silicone tip', at: 1, reach: 0.5, slide: [0, 1.25, 2.9, 4.2, 4.95], from: 1 },
  { id: 'mesh', name: 'Acoustic mesh', at: 0.95, reach: 0.2, slide: [0, 0.45, 1.85, 3.0, 3.7], from: 1 },
  { id: 'front', name: 'Front shell', at: 0.5, reach: 0.5, slide: [0, 0, 1.4, 2.35, 2.95], from: 2 },
  { id: 'driver', name: 'Driver', at: 0.2, reach: 0.43, slide: [0, 0, 0.62, 1.4, 1.75], from: 2 },
  { id: 'seal', name: 'Seal', at: 0.16, reach: 0.5, slide: [0, 0, 0.2, 0.9, 1.15], from: 3 },
  { id: 'board', name: 'Main board', at: -0.02, reach: 0.43, slide: [0, 0, 0, 0.5, 0.65], from: 3 },
  { id: 'battery', name: 'Battery', at: -0.22, reach: 0.4, slide: [0, 0, 0, -0.1, 0], from: 3 },
  { id: 'flex', name: 'Antenna strip', at: 0, reach: 0.12, slide: [0, 0, 0, -0.35, -0.75], from: 4 },
  { id: 'back', name: 'Stem', at: -0.3, reach: 0.62, slide: [0, 0, 0, -1.1, -1.9], from: 4 },
];

const DRIVER = `
      <cylinder material="black" radius="0.42" height="0.05" position="0,0.2,0"/>
      <torus material="steel" radius="0.4" tube="0.022" position="0,0.225,0"/>
      <torus material="black" radius="0.315" tube="0.045" position="0,0.222,0"/>
      <revolve material="film" d="M0,0.3 C0.09,0.3 0.15,0.27 0.175,0.232 L0.28,0.24 L0.28,0.22 L0,0.22 Z"/>
      <torus material="copper" radius="0.18" tube="0.013" position="0,0.24,0"/>
      <cylinder material="steel" radius="0.27" height="0.13" position="0,0.12,0"/>
      <repeat count="10" step="rotateY(36)"><cylinder material="grille" radius="0.03" height="0.01" position="0.345,0.172,0"/></repeat>`;
const BOARD = `
      <cylinder material="mask" radius="0.42" height="0.03" position="0,-0.02,0"/>
      <repeat count="28" step="rotateY(12.857)"><box material="gold" size="0.035,0.006,0.02" position="0.392,-0.003,0"/></repeat>
      <box material="chip" size="0.27,0.045,0.27" position="-0.06,0.015,0.05"/>
      <box material="steel" size="0.2,0.04,0.13" position="0.16,0.013,-0.22" radius="0.008"/>
      <box material="chip" size="0.11,0.03,0.11" position="0.25,0.01,0.03"/>
      <box material="chip" size="0.09,0.03,0.14" position="-0.28,0.01,-0.13"/>
      <repeat count="5" step="translate(0.055,0,0)"><box material="part" size="0.03,0.022,0.018" position="-0.12,0.006,-0.13"/></repeat>
      <repeat count="4" step="translate(0,0,0.05)"><box material="part" size="0.018,0.022,0.03" position="0.13,0.006,0.02"/></repeat>
      <repeat count="6" step="translate(0.05,0,0)"><box material="part" size="0.028,0.02,0.016" position="-0.15,0.006,0.25"/></repeat>
      <box material="black" size="0.2,0.05,0.06" position="0.14,0.017,0.3" radius="0.01"/>`;
const BATTERY = `
      <revolve material="steel" d="M0,-0.08 L0.35,-0.08 Q0.375,-0.08 0.375,-0.105 L0.375,-0.305 Q0.375,-0.33 0.35,-0.33 L0,-0.33 Z"/>
      <cylinder material="wrap" radius="0.381" height="0.15" position="0,-0.215,0"/>
      <cylinder material="black" radius="0.3" height="0.004" position="0,-0.079,0"/>
      <cylinder material="steel" radius="0.27" height="0.006" position="0,-0.078,0"/>
      <box material="copper" size="0.1,0.006,0.32" position="0.05,-0.073,0.2"/>`;
// the stem's flexible circuit stands in the stem, so it is placed in the earbud's own axes
const FLEX = `
      <box material="film" size="0.3,1.3,0.012" position="0.31,-1.05,0"/>
      <polyline material="gold" radius="0.011" points="0.2,-0.46,0.012 0.2,-1.3,0.012 0.255,-1.3,0.012 0.255,-0.55,0.012 0.31,-0.55,0.012 0.31,-1.3,0.012 0.365,-1.3,0.012 0.365,-0.55,0.012 0.42,-0.55,0.012 0.42,-1.36,0.012"/>
      <box material="steel" size="0.18,0.13,0.08" position="0.31,-1.56,0.04" radius="0.012"/>
      <cylinder material="black" radius="0.018" height="0.01" position="0.35,-1.56,0.081" rotation="90,0,0"/>
      <box material="chip" size="0.12,0.09,0.05" position="0.31,-1.42,0.03"/>
      <box material="film" size="0.012,0.36,0.24" position="0.44,-1.0,0"/>
      <cylinder material="gold" radius="0.045" height="0.16" position="0.33,-1.78,0.1"/>
      <cylinder material="gold" radius="0.045" height="0.16" position="0.33,-1.78,-0.1"/>
      <box material="black" size="0.34,0.05,0.34" position="0.33,-1.7,0"/>`;

// Views of the exploded earbud, one per step, all from the same side.
const EYE = [-0.36, 0.2, 0.91];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => v.map((x) => x / Math.hypot(...v));
const FOV = 24;

const wideView = { up: [0, 1, 0], aspect: 1.5, look: [[-0.75, -0.55, 0], [-1.3, -0.1, 0.1], [-1.75, 0, 0.3], [-2, 0.1, 0.4], [-1.75, 0.1, 0.35]], dist: [8.4, 8.2, 9.4, 11.8, 14] };

// A portrait screen tilts the camera until the layers climb it, keeps them in its upper
// two thirds, above the text, and leaves room for the names on their right.
const tallView = (() => {
  const up = [-0.72, 0.69, 0], dist = [15.5, 18, 21.8, 25.6, 28.4];
  const right = unit(cross(up, EYE)), above = unit(cross(EYE, right));
  const slides = (id) => layers.find((l) => l.id === id).slide;
  const look = dist.map((d, i) => {
    const tall = 2 * d * Math.tan((FOV / 2) * (Math.PI / 180));
    return NOZZLE.map((n, k) => (n * (1.25 + slides('tip')[i] + slides('back')[i]) + [0.33, -1.93, 0][k]) / 2 - above[k] * tall * 0.16 + right[k] * tall * (i ? 0.05 : 0));
  });
  return { up, aspect: 0.5, look, dist };
})();

/**
 * One earbud on a scroll timeline: whole at 0, every layer apart at 1.
 * @param {{shell: string, buds: string, tips: string}} build
 * @param {{background?: string, tall?: boolean}} [opts] tall: composed for a portrait screen
 */
export function insideScene(build = firstBuild, { background = '#1a1a1c', tall = false } = {}) {
  const v = tall ? tallView : wideView;
  const n = (x) => +x.toFixed(3);
  const keys = `keyTimes="${STEPS.join(',')}" timeline="scroll"`;
  const eyes = v.look.map((t, i) => t.map((x, k) => n(x + EYE[k] * v.dist[i])).join(','));
  const looks = v.look.map((t) => t.map(n).join(','));
  const slide = (id) => `<animate attr="position" values="${layers.find((l) => l.id === id).slide.map((s) => NOZZLE.map((d) => n(d * s)).join(',')).join('; ')}" ${keys}/>`;
  const layer = (id, content, turned = true) => `
  <group name="${id}">${slide(id)}${turned ? `<group transform="${ALONG_NOZZLE}">${content}</group>` : content}</group>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<es3d version="1" unit="cm">
  <title>Inside an earbud</title>
  <environment background="${background}" sky="#ffffff" ground="#26272b" intensity="0.55" exposure="0.95"/>
  <camera position="${eyes[0]}" target="${looks[0]}" up="${v.up.join(',')}" fov="${FOV}" aspect="${v.aspect}">
    <animate attr="position" values="${eyes.join('; ')}" ${keys}/>
    <animate attr="target" values="${looks.join('; ')}" ${keys}/>
  </camera>
  <controls mode="scroll"/>
  <light type="directional" direction="0.5,-0.85,-0.45" intensity="1.1" color="#fffaf2"/>
  <light type="directional" direction="0.75,-0.1,-0.65" intensity="0.35"/>
  <light type="directional" direction="0.75,0.12,-0.65" intensity="0.3"/>
  <light type="directional" direction="-0.9,-0.2,0.5" intensity="0.75" color="#dfe8ff"/>
  <light type="directional" direction="-0.5,-0.1,-0.85" intensity="0.25"/>
${materials(build, true)}
  <material id="film" color="#c98a3a" roughness="0.35"/>
  <material id="mask" color="#12392c" roughness="0.4"/>
  <material id="chip" color="#1b1c1f" roughness="0.55"/>
  <material id="part" color="#c9b28c" roughness="0.5"/>
  <material id="wrap" color="#2f6fb5" roughness="0.4"/>
  <defs>${TIP}${GRILLE}${FRONT_HALF}${BACK_HALF}</defs>
${layer('tip', '<use ref="tip"/>')}${layer('mesh', '<use ref="grilleCap"/>')}${layer('front', '<use ref="frontHalf"/>', false)}${layer('driver', DRIVER)}
${layer('seal', `<polyline material="black" points="${SEAL}" closed="true" smooth="true" radius="0.03"/>`, false)}${layer('board', BOARD)}${layer('battery', BATTERY)}${layer('flex', FLEX, false)}${layer('back', '<use ref="backHalf"/>', false)}
</es3d>`;
}

/** Where a layer's middle is at a point of the scroll, for its label. */
export function layerAt(layer, progress) {
  const x = Math.min(0.9999, Math.max(0, progress)) * (STEPS.length - 1);
  const i = Math.floor(x);
  const s = layer.at + layer.slide[i] + (layer.slide[i + 1] - layer.slide[i]) * (x - i);
  const p = NOZZLE.map((d) => d * s);
  // the flexible circuit and the stem hang below the axis
  if (layer.id === 'flex') return [p[0] + 0.31, p[1] - 1.25, p[2]];
  if (layer.id === 'back') return [p[0], p[1] + 0.1, p[2]];
  return p;
}
