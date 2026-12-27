// Scenes that fit in a post. The first line is a comment, so the whole post is a
// valid ES3D file. `idea` is one change that shows what a number does; `closer` moves
// the camera in on scenes that leave much of the frame empty.

export const FIRST_LINE = '// This post is a 3D scene. Paste it at https://es3d.org/studio/';

export const SCENES = [
  {
    id: 'forest',
    name: 'Forest',
    closer: 0.74,
    source: `es3d version=1
scatter n=900 radius=30 seed=7 randomScale=.6..1.5 {
  cone r=1 h=3 p=0,2.2,0 c=#2e7d32
  cylinder r=.2 h=1.4 c=#6d4c41
}`,
    idea: { label: 'Plant 3,000 trees', from: 'n=900', to: 'n=3000' },
  },
  {
    id: 'planet',
    name: 'Planet',
    closer: 0.72,
    source: `es3d version=1
group rot=18,0,12 {
  sphere r=1 c=#ff751f
  repeat n=60 step=rotate(0,6,0) {
    sphere r=.09 p=1.7,0,0 c=#004aad
  }
}`,
    idea: { label: 'Bigger moons', from: 'r=.09', to: 'r=.25' },
  },
  {
    id: 'sunflower',
    name: 'Sunflower',
    closer: 0.76,
    source: `es3d version=1
group rot=62,0,0 {
  repeat n=320 step=rotate(0,137.5,0)scale(1.009) {
    sphere r=.045 p=.4,0,0 c=#f9a825
  }
}`,
    idea: { label: 'Turn by 137', from: '137.5', to: '137' },
  },
  {
    id: 'stairs',
    name: 'Staircase',
    source: `es3d version=1
cylinder r=.25 h=8 p=0,4,0 c=#0e3d3a
repeat n=50 step=translate(0,.16,0)rotate(0,15,0) {
  box s=2,.1,.65 p=1.2,0,0 c=#ff3131
}`,
    idea: { label: 'Wind it tighter', from: '0,15,0', to: '0,24,0' },
  },
  {
    id: 'dna',
    name: 'DNA',
    source: `es3d version=1
repeat n=28 step=translate(0,.3,0)rotate(0,18,0) {
  sphere r=.24 p=1,0,0 c=#00bf63
  sphere r=.24 p=-1,0,0 c=#004aad
  cylinder r=.06 h=2 rot=0,0,90 c=#c5d5d1
}`,
    idea: { label: 'Untwist it', from: '0,18,0', to: '0,4,0' },
  },
];

/** The longest post X takes from everyone. */
export const X_LIMIT = 280;

/** Length as X counts it: every link is 23 characters, wide characters are 2. */
export function weight(text) {
  const links = text.match(/https?:\/\/\S+/g) || [];
  const rest = links.reduce((t, link) => t.replace(link, ''), text);
  return links.length * 23 + [...rest].reduce((n, c) => n + (c.codePointAt(0) > 0x10ff ? 2 : 1), 0);
}
