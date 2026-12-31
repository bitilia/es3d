// Blubert's rocket (blubert.js, routine "rocket"): its parts, and where they are at any moment.
//
// Its origin is on the ground between the fins and it stands along +Y. One unit is one pixel. The
// nose is a lid on a hinge: he climbs in and out through it.

export const TALL = 168; // from the ground to the tip
export const RIM = 112; // the hull ends here and the nose begins
export const GIRTH = 42; // the hull's largest radius
const PUFFS = 18;
const AWAY = [0, -2000, 0]; // far below the window

const puffs = Array.from({ length: PUFFS }, (_, i) => `<sphere id="puff${i}" radius="10" segments="16" position="${AWAY}" material="smoke"/>`).join('\n  ');

export const ROCKET = `
  <material id="hull" color="#fff4e2" roughness="0.4"/>
  <material id="glass" color="#8fd3f5" roughness="0.15"/>
  <material id="fire" color="#ff8a1f" emissive="#ff5a00" emissiveIntensity="0.35" roughness="0.6"/>
  <material id="core" color="#ffd84a" emissive="#ffb300" emissiveIntensity="0.35" roughness="0.6"/>
  <material id="smoke" color="#f4f7f7" roughness="0.95"/>
  <!-- the rocket; parked below the window otherwise -->
  <group id="rocket" position="${AWAY}">
    <revolve d="M0 14 L20 14 C32 26 42 44 ${GIRTH} 66 C42 84 37 100 31 ${RIM} L0 ${RIM} Z" segments="40" material="hull"/>
    <torus radius="36" tube="3.4" position="0,38,0" material="red"/>
    <cylinder radius="27" height="1.6" position="0,${RIM},0" material="eye"/>
    <cylinder radius="15" height="12" position="0,10,0" material="eye"/>
    <group id="flame" position="${AWAY}">
      <cone radius="15" height="46" position="0,-23,0" rotation="180,0,0" material="fire"/>
      <cone radius="8" height="27" position="0,-13,9" rotation="180,0,0" material="core"/>
    </group>
    <repeat count="4" step="rotateY(90)">
      <extrude d="M33 50 C54 38 62 20 62 0 C54 8 40 14 24 18 Z" depth="7" bevel="2" center="true" material="red"/>
    </repeat>
    <torus radius="17" tube="4" position="0,76,40" rotation="90,0,0" material="orange"/>
    <sphere radius="16.5" position="0,76,35" scale="1,1,0.6" material="glass"/>
    <!-- his face at the window, while he is aboard -->
    <group id="pilot" position="${AWAY}">
      <sphere radius="13" position="0,73,42" scale="1,1,0.5" material="blue"/>
      <sphere radius="2.3" position="-5,75,48.5" material="eye"/>
      <sphere radius="2.3" position="5,75,48.5" material="eye"/>
    </group>
    <group id="nose" position="0,${RIM},0">
      <revolve d="M0 0 L31 0 C26 20 15 42 0 ${TALL - RIM} Z" segments="40" material="red"/>
      <sphere radius="5" position="0,${TALL - RIM},0" material="star"/>
    </group>
  </group>
  ${puffs}`;

/** Where the rocket is and what it does. tilt turns it about its foot (degrees, + to the left). */
export const parked = () => ({ x: 0, y: -2000, tilt: 0, squash: 1, open: 0, fire: 0, aboard: false, hinge: 1 });

/**
 * A point of the rocket, `up` along its axis and `across` it, in the window.
 * @param {ReturnType<typeof parked>} r
 */
export function pointOf(r, up, across = 0) {
  const a = (r.tilt * Math.PI) / 180;
  return [r.x + across * Math.cos(a) - up * Math.sin(a), r.y + across * Math.sin(a) + up * Math.cos(a)];
}

/** Clouds that swell, rise and shrink away. */
export function smoke() {
  let all = [];
  let last = 0;
  return {
    /** One cloud at [x, y], drifting with [vx, vy]; `size` 1 is a cloud of 10 px. */
    puff(at, v, size = 1, life = 0.9) {
      const i = last++ % PUFFS;
      all = all.filter((c) => c.i !== i);
      all.push({ i, at: [...at], v, size, life, age: 0 });
    },
    tick(dt) {
      for (const c of all) {
        c.age += dt;
        const slow = Math.exp(-2.4 * dt);
        c.v = [c.v[0] * slow, c.v[1] * slow + 14 * dt];
        c.at = [c.at[0] + c.v[0] * dt, Math.max(c.at[1] + c.v[1] * dt, 4)];
      }
      all = all.filter((c) => c.age < c.life);
      return all.length > 0;
    },
    clear() {
      all = [];
    },
    /** What setTransforms takes. */
    transforms(pose, floor) {
      return Array.from({ length: PUFFS }, (_, i) => {
        const c = all.find((x) => x.i === i);
        if (!c) return [`puff${i}`, pose(AWAY)];
        const u = c.age / c.life;
        const k = c.size * Math.min(1, 0.35 + u * 3) * (1 - u * u);
        return [`puff${i}`, pose([c.at[0], c.at[1] + floor, 60], 0, 0, 0, 1, Math.max(k, 0.01))];
      });
    },
  };
}

/** The rocket's groups, for setTransforms. */
export function rocketTransforms(r, pose, floor, time) {
  const flicker = 1 + Math.sin(time * 47) * 0.14 + Math.sin(time * 31) * 0.1;
  // the lid turns about its rim, on the side `hinge` points to
  const a = (-r.hinge * r.open * 118 * Math.PI) / 180;
  const h = r.hinge * 31;
  return [
    ['rocket', pose([r.x, r.y + floor, 0], 0, 0, r.tilt, r.squash)],
    ['nose', pose([h - h * Math.cos(a), RIM - h * Math.sin(a), 0], 0, 0, (a * 180) / Math.PI)],
    ['flame', r.fire > 0.02 ? pose([0, 6, 0], 0, 0, 0, flicker * r.fire, 0.5 + r.fire * 0.5) : pose(AWAY)],
    ['pilot', r.aboard ? pose([0, 0, 0]) : pose(AWAY)],
  ];
}
