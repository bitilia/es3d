"""Sculpts the Buds earbud shell: a signed distance field of smoothly blended solids,
cut on a parting plane into a front shell and a back shell, meshed evenly, and written as
two ES3D <mesh> elements plus the outlines and placements the scene needs. Centimetres.

Needs numpy and scikit-image. Writes docs/demo/buds/shell.js unless a path is given."""
import json, sys
import numpy as np
from skimage.measure import find_contours

D = np.array([-.87, .30, .39]); D /= np.linalg.norm(D)      # the way the nozzle points
SEAM = .16                                                  # parting plane: p.D = SEAM
STEM_A, STEM_B = np.array([.27, 0, -.03]), np.array([.33, -1.93, .0])

def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * h * k / 6
def ellipsoid(p, c, r):
    q = p - c; k0 = np.linalg.norm(q / r, axis=-1); k1 = np.linalg.norm(q / (np.array(r) ** 2), axis=-1)
    return k0 * (k0 - 1) / np.maximum(k1, 1e-9)
def cone(p, a, b, ra, rb):                                    # round cone
    ab = b - a; L = np.linalg.norm(ab); u = ab / L; q = p - a
    y = q @ u; x = np.linalg.norm(q - y[..., None] * u, axis=-1)
    s = (ra - rb) / L; c = np.sqrt(1 - s * s); k = -s * x + c * y
    d = x * c + y * s - ra
    d = np.where(k < 0, np.hypot(x, y) - ra, d)
    return np.where(k > c * L, np.hypot(x, y - L) - rb, d)
def stem(p):                                                  # a flattened capsule, wider front to back
    ab = STEM_B - STEM_A; L = np.linalg.norm(ab); u = ab / L; q = p - STEM_A
    y = q @ u; r = q - y[..., None] * u
    k = np.clip((y + .05) / .62, 0, 1); k = k * k * (3 - 2 * k); down = np.clip(y / L, 0, 1)
    wide = .18 + (.325 - .055 * down - .18) * k; thin = .15 + (.262 - .034 * down - .15) * k
    over = np.maximum(np.maximum(-y, y - (L - .06)), 0)
    k = np.sqrt((np.abs(r[..., 0]) / thin) ** 2.4 + (np.abs(r[..., 2]) / wide) ** 2.4 + 1e-12) ** (2 / 2.4)
    side = (k - 1) * thin
    return np.where(over > 0, np.hypot(np.maximum(side + .06, 0), over) - .06, side)
def sdf(p):
    p = np.asarray(p, float)
    head = ellipsoid(p, np.array([.05, .02, -.02]), [.52, .60, .60])
    front = cone(p, D * .22, D * .74, .50, .27)
    d = smin(head, front, .30)
    noz = cone(p, D * .6, D * 1.02, .25, .215)
    d = smin(d, noz, .16)
    d = smin(d, stem(p), .34)
    dent = ellipsoid(p, np.array([.70, -1.05, .02]), [.20, .46, .20])   # where a fingertip squeezes
    d = -smin(-d, dent, .10)
    return np.maximum(d, p @ D - .98)                           # the nozzle is cut flat
def grad(p, e=1e-4):
    g = np.stack([sdf(p + e * v) - sdf(p - e * v) for v in np.eye(3)], -1)
    return g / np.linalg.norm(g, axis=-1, keepdims=True)
def onto(p, n=8):
    for _ in range(n): p = p - sdf(p)[:, None] * grad(p) * .9
    return p

AROUND = 40
def ring(o, n, c, up):
    """The skin where the plane (o, n) cuts it: AROUND points, by rays from c in that plane."""
    n = n / np.linalg.norm(n); c = c - ((c - o) @ n) * n
    e1 = up - (up @ n) * n; e1 /= np.linalg.norm(e1); e2 = np.cross(n, e1)
    a = np.linspace(0, 2 * np.pi, AROUND, endpoint=False); u = np.cos(a)[:, None] * e1 + np.sin(a)[:, None] * e2
    lo, hi = np.zeros(AROUND), np.full(AROUND, 0.)
    while (sdf(c + u * hi[:, None]) < 0).any(): hi = np.where(sdf(c + u * hi[:, None]) < 0, hi + .01, hi)
    lo = np.maximum(hi - .011, 0)
    for _ in range(18):
        m = (lo + hi) / 2; k = sdf(c + u * m[:, None]) < 0; lo, hi = np.where(k, m, lo), np.where(k, hi, m)
    return c + u * lo[:, None]

def loft(rings, cap=None):
    V = np.vstack(rings); F = []; i = np.arange(AROUND); j = (i + 1) % AROUND
    for r in range(len(rings) - 1):
        a, b = r * AROUND, (r + 1) * AROUND
        F += [np.c_[a + i, a + j, b + j], np.c_[a + i, b + j, b + i]]
    if cap is not None:
        V = np.vstack([V, cap]); b = (len(rings) - 1) * AROUND; F.append(np.c_[b + i, b + j, np.full(AROUND, len(V) - 1)])
    F = np.stack(F, 1).reshape(-1, 3) if cap is None else np.vstack(F)
    m = np.array([(V[F].mean(1))[k] for k in range(len(F))]); fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    k = len(F) // 2                                              # skin decides: outwards along the gradient
    skin = np.abs(sdf(m)) < .02
    s = np.median((fn * grad(m)).sum(1)[skin]); print('faces', 'in, turned out' if s < 0 else 'out')
    if s < 0: F = F[:, ::-1]
    return V, F

def inward(P, d):
    I = grad(P); I -= (I @ D)[:, None] * D; return P - d * I / np.linalg.norm(I, axis=1, keepdims=True)
UP = np.array([0, 1., 0]); GAP = .006; WALL = .05; LIP = .15

def front():
    P0 = ring(D * (SEAM + GAP), D, D * SEAM, UP); W = inward(P0, WALL)
    s = [SEAM + GAP, .25, .34, .43, .52, .61, .70, .79, .88, .965]
    R = [ring(D * x, D, D * x, UP) for x in s]; E = inward(R[-1], .05)
    return loft([W + D * LIP, W] + R + [E, inward(R[-1], .05) - D * .12]), P0
def back():
    o = D * (SEAM - GAP); y0 = -.80
    h = np.cross(D, UP); h /= np.linalg.norm(h); hinge = np.linalg.lstsq(np.array([D, UP, h]), np.array([SEAM - GAP, y0, 0]), rcond=None)[0]
    n0, n1 = D, UP; w = np.arccos(n0 @ n1)                      # fan from the seam round the back of the head to the stem
    P0 = ring(o, D, D * SEAM, UP); W = inward(P0, WALL); R = [W - D * LIP, W, P0]
    t = np.linspace(0, 1, 18)[1:]; prev = P0.mean(0)
    for x in t:
        n = (np.sin((1 - x) * w) * n0 + np.sin(x * w) * n1) / np.sin(w)
        R.append(ring(hinge, n, prev, np.cross(h, n))); prev = R[-1].mean(0)
    for y in (-1.0, -1.2, -1.4, -1.6, -1.78, -1.87, -1.905, -1.922, -1.929):
        R.append(ring(np.array([0, y, 0]), UP, prev, np.cross(h, UP))); prev = R[-1].mean(0)
    return loft(R, cap=prev + [0, -.001, 0]), P0

def num(x, d):
    s = '%.*f' % (d, x)
    s = s.rstrip('0').rstrip('.')
    if s in ('-0', '', '0'): return '0'
    return s.replace('0.', '.', 1) if s.startswith(('0.', '-0.')) else s
def xml(id, V, F):
    j = lambda A, d: ' '.join(num(x, d) for x in A.ravel())
    return f'<mesh id="{id}" smooth="50" positions="{j(V, 3)}" indices="{" ".join(map(str, F.ravel()))}"/>'

def outline(y, grow, n=28):
    """The earbud's outline at a height, grown by a clearance: an SVG path in x,-z for an extrusion laid flat."""
    h = .01; X = np.arange(-1.3, 1.1, h); Z = np.arange(-1.1, 1.1, h)
    G = np.stack(np.meshgrid(X, [y], Z, indexing='ij'), -1)[:, 0]
    c = max(find_contours(sdf(G), grow), key=len) * h + [X[0], Z[0]]
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(c, axis=0), axis=1))]; t = np.linspace(0, s[-1], n, endpoint=False)
    q = np.c_[np.interp(t, s, c[:, 0]), -np.interp(t, s, c[:, 1])]
    w = np.roll(q, -1, 0)
    if (q[:, 0] * w[:, 1] - q[:, 1] * w[:, 0]).sum() > 0: q = q[::-1]
    return q
def bezier(q):
    m = (np.roll(q, -1, 0) - np.roll(q, 1, 0)) / 6; r = lambda p: f'{num(p[0], 3)},{num(p[1], 3)}'
    k = len(q); return f'M{r(q[0])} ' + ' '.join(f'C{r(q[i] + m[i])} {r(q[(i+1)%k] - m[(i+1)%k])} {r(q[(i+1)%k])}' for i in range(k)) + ' Z'

def seat(origin, direction):
    """Where a ray from inside meets the skin, and its normal there."""
    o = np.array(origin, float); u = np.array(direction, float); u /= np.linalg.norm(u); t = 0
    while sdf((o + u * t)[None])[0] < 0: t += .002
    p = o + u * t; return p, grad(p[None])[0]

if __name__ == '__main__':
    out = {}
    for id, make in (('front', front), ('back', back)):
        (V, F), loops = make(); out[id] = xml(id, V, F); print(id, len(V), 'verts', len(F), 'tris', len(out[id]), 'bytes', V.min(0).round(2), V.max(0).round(2))
    holes = {k: outline(y, g) for k, y, g in (('head', -.22, .02), ('neck', -.63, .025))}
    X = 1.42                                                     # each earbud stands this far from the middle of the case
    both = {k: bezier(q + [X, 0]) + ' ' + bezier(q * [-1, 1] - [X, 0]) for k, q in holes.items()}
    a = np.linspace(0, 2 * np.pi, 48); e1 = np.cross(D, UP); e1 /= np.linalg.norm(e1); e2 = np.cross(D, e1)
    for x in (.3, .2, .1, 0, -.1, -.2, -.3, -.4):
        r = max(r for r in np.arange(0, .7, .01) if (sdf(D * x + r * (np.cos(a)[:, None] * e1 + np.sin(a)[:, None] * e2)) < -.055).all())
        print('room inside at', x, 'radius', round(r, 2))
    def quat(R):
        w = np.sqrt(max(0, 1 + np.trace(R))) / 2
        return [round(float(v), 4) for v in ((R[2, 1] - R[1, 2]) / 4 / w, (R[0, 2] - R[2, 0]) / 4 / w, (R[1, 0] - R[0, 1]) / 4 / w, w)]
    def place(k, o, d, along):
        p, n = seat(o, d); z = np.array(along, float); z -= (z @ n) * n; z /= np.linalg.norm(z); x = np.cross(n, z)
        return f"translate({','.join(num(v, 3) for v in p)}) quat({','.join(num(v, 4) for v in quat(np.stack([x, n, z], 1)))})"
    axis = np.cross(UP, D); axis /= np.linalg.norm(axis); t = np.arccos(D @ UP) / 2
    q = [round(float(v), 4) for v in (*(axis * np.sin(t)), np.cos(t))]
    seats = {'vent': ([.05, .1, 0], [.9, .5, .15], [0, .2, 1]), 'sensor': ([-.15, 0, .1], [-.1, .1, 1], [-.3, 1, 0]),
             'topVent': ([-.1, .1, 0], [-.35, 1, -.15], [-1, 0, .4]), 'mic': ([.32, -1.66, 0], [.75, 0, .7], [0, 1, 0]), 'press': ([.3, -1.05, 0], [1, 0, .02], [0, 1, 0])}
    places = {k: place(k, *v) for k, v in seats.items()}
    gasket = ' '.join(','.join(num(v, 3) for v in p) for p in list(inward(loops, .035)[::2]) + [inward(loops, .035)[0]])
    js = f"""// Written by make_bud.py: do not edit by hand. The earbud's sculpted shell in centimetres, and
// the measurements the scene takes from it.

/** The way the nozzle points, and the turn that lays a part's y axis along it. */
export const NOZZLE = {json.dumps([round(float(v), 4) for v in D])};
export const ALONG_NOZZLE = 'quat({','.join(num(v, 4) for v in q)})';
/** The two halves, cut on the parting line. */
export const FRONT = `{out['front']}`;
export const BACK = `{out['back']}`;
/** Outlines of the two wells in the case, for an extrusion laid flat: around the heads, and around the stems. */
export const HEAD_WELLS = '{both['head']}';
export const STEM_WELLS = '{both['neck']}';
/** Places on the skin: y points out of it. */
export const ON_SKIN = {json.dumps(places, indent=2)};
/** The seal's path, just inside the parting line. */
export const SEAL = '{gasket}';
"""
    dest = sys.argv[1] if len(sys.argv) > 1 else 'docs/demo/buds/shell.js'
    open(dest, 'w').write(js); print(dest, len(js))
