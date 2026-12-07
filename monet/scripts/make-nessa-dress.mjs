#!/usr/bin/env node
/**
 * Nessa in a brown check pinafore dress over a white blouse with a pussy
 * bow, a black boater on wavy shoulder-length hair, black sandals.
 *
 *   node scripts/make-nessa-dress.mjs public/characters/nessa.glb public/characters/nessa-dress.glb
 *
 * Nessa is made for it: under her crop top and shorts (skin-tight) she's her
 * own body, all skin, so what's made is fitted to her by rays cast at it.
 *
 * - The blouse: her crop top (and the skin between it and her neck) made
 *   white cotton, and a sleeve over each arm: a tube round the arm's bones,
 *   kept clear of it, puffed at the shoulder and full and gathered (rippled
 *   round) down the forearm, drawn in to a cuff at the wrist. A band round
 *   the base of her neck, tied at the front in a big soft bow: two loops out
 *   to either side, drooping a little, and two tails down over her chest,
 *   their ends cut slant.
 * - The pinafore: a fitted bodice (rays cast at her middle from her waist to
 *   under her arms and her neckline, eased over under her bust), two wide
 *   straps up over her shoulders, and from the waist a full gathered skirt,
 *   flaring to mid-calf in straight lines over her hips and thighs, kept clear of her hips and of her thighs as they
 *   swing in a stride, rippled into folds round (fine at the waist, deeper
 *   at the hem), carried by her hips down to where they're fullest and below
 *   that swinging on twelve bone chains (cloth_[LR]Skirt[A-F]1-3, as Sonia's
 *   skirt is; see src/cloth.ts),
 *   all in a woven check of big dark brown and cream blocks (a texture
 *   of its own, made here), its seam down the back.
 * - The hair: a new shell, dark, to her shoulders, wavy, falling in locks
 *   with their ends uneven and flipped out, lying on her head (on her face's
 *   mask and her old hair's cap), open round her face; the old (long,
 *   two-tone, its buns and locks) off, and her earrings, necklace, armbands and belt. Its sides hang on her
 *   hair_[LR]HairB chains, its back on hair_HairA, so it swings.
 * - The hat: a flat black boater, its crown just round her hair where the
 *   brim sits, a wide flat brim.
 * - Her gloved hand made bare: her left hand mirrored for her right.
 * - Her sandals in black leather, their side rings off.
 * - Her shorts (her body there: there's no skin under them) in plain dark
 *   brown, a lining under the dress.
 */
import { loadGlb, readPrim, pieces, subPrim, normals, glbWriter, pngEncode, rayHits, read } from './glb-lib.mjs';

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: node scripts/make-nessa-dress.mjs <nessa.glb> <out.glb>');
  process.exit(1);
}
const [g, bin] = loadGlb(src);
const W = glbWriter(g, bin);

// ---- The skeleton at rest (translations only).
const node = (name) => g.nodes.findIndex((n) => n.name === name);
const parentOf = new Map();
g.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(c, i)));
for (const n of g.nodes) if ((n.rotation && n.rotation.some((x, k) => Math.abs(x - [0, 0, 0, 1][k]) > 1e-6)) || (n.scale && n.scale.some((x) => Math.abs(x - 1) > 1e-6))) throw new Error(`${n.name}: rotated or scaled; this script expects translations only`);
const worldAt = (i) => { const p = [0, 0, 0]; for (let x = i; x !== undefined; x = parentOf.get(x)) (g.nodes[x].translation ?? [0, 0, 0]).forEach((t, k) => (p[k] += t)); return p; };
const skin = g.skins[0];
const jointName = (gl, j) => gl.nodes[gl.skins[0].joints[j]].name;
const joint = (name) => { const j = skin.joints.indexOf(node(name)); if (j < 0) throw new Error(`no joint ${name}`); return j; };
const at = (name) => worldAt(node(name));
if (node('cloth_LSkirtA1') >= 0) throw new Error('already has a skirt');

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = Math.hypot(...a) || 1; return scale(a, 1 / l); };
const lerp = (a, b, t) => a + (b - a) * t;
/** A piecewise-smooth curve through [x, y] keys. */
const curve = (keys) => (x) => {
  if (x <= keys[0][0]) return keys[0][1];
  for (let k = 0; k + 1 < keys.length; k++) if (x <= keys[k + 1][0]) return lerp(keys[k][1], keys[k + 1][1], smooth(keys[k][0], keys[k + 1][0], x));
  return keys[keys.length - 1][1];
};

// ---- Her pieces.
const prims = g.meshes[0].primitives;
const primOf = (name) => { const k = prims.findIndex((p) => g.materials[p.material]?.name === name); if (k < 0) throw new Error(`no ${name} primitive`); return k; };
const BODY = primOf('body'), SKIN = primOf('body_skin'), HAIR = primOf('hair'), FACE = primOf('face');
const body = readPrim(g, bin, prims[BODY]), sk = readPrim(g, bin, prims[SKIN]), face = readPrim(g, bin, prims[FACE]), hairOld = readPrim(g, bin, prims[HAIR]);
const bodyPc = pieces(body.I, body.P.length / 3), skPc = pieces(sk.I, sk.P.length / 3);
/** How much of a piece's weight is on joints matching re. */
const share = (d, vs, re) => { let a = 0, all = 0; for (const v of vs) for (let k = 0; k < 4; k++) { const w = d.W[v * 4 + k]; all += w; if (w && re.test(jointName(g, d.J[v * 4 + k]))) a += w; } return a / all; };
const range = (d, vs, k) => { let lo = Infinity, hi = -Infinity; for (const v of vs) { lo = Math.min(lo, d.P[v * 3 + k]); hi = Math.max(hi, d.P[v * 3 + k]); } return [lo, hi]; };
const trisOf = (d, pc, keep) => { const out = []; for (let t = 0; t < d.I.length; t += 3) if (keep.has(pc.of[d.I[t]])) out.push(t); return out; };

// Her clothes (the body material): the crop top and the shorts kept (her body under the dress), all else off.
let top = -1; const shorts = new Set(), feetBody = new Set();
for (const [p, vs] of bodyPc.all) {
  const [y0, y1] = range(body, vs, 1);
  if (vs.length > 100 && share(body, vs, /^(chest|shoulder|spine)/) > 0.9 && y0 < 2.95 && y1 > 3.35) top = p;
  else if (vs.length > 80 && share(body, vs, /^(hips|upperLeg)/) > 0.9 && y0 < 2.1) shorts.add(p);
  else if (y1 < 0.5) feetBody.add(p);
}
if (top < 0 || shorts.size !== 2) throw new Error(`expected her crop top and her shorts' two halves; found ${top < 0 ? 'no top' : 'a top'}, ${shorts.size} halves`);
// Her skin: her arms, legs, middle, neck and the yoke above her top; her left hand (mirrored for her right, whose glove goes); her feet.
const arm = { L: -1, R: -1 }, legs = new Set(), handL = new Set(), handR = new Set(), feet = new Set();
let middle = -1, yoke = -1, neck = -1;
for (const [p, vs] of skPc.all) {
  const [x0, x1] = range(sk, vs, 0), [y0, y1] = range(sk, vs, 1);
  if (x0 > 1.4) handL.add(p);
  else if (x1 < -1.4) handR.add(p);
  else if (vs.length > 80 && share(sk, vs, /^(upperArm|lowerArm)/) > 0.6) arm[x0 > 0 ? 'L' : 'R'] = p;
  else if (vs.length > 80 && share(sk, vs, /^(upperLeg|lowerLeg)/) > 0.8) legs.add(p);
  else if (y1 < 0.45) feet.add(p); // (her feet, kept)
  else if (share(sk, vs, /^(hips|spine)/) > 0.8) middle = p;
  else if (share(sk, vs, /^neck|^head/) > 0.5) neck = p;
  else if (share(sk, vs, /^chest/) > 0.6 && y0 > 3.25) yoke = p;
}
if (arm.L < 0 || arm.R < 0 || legs.size !== 2 || middle < 0 || yoke < 0 || neck < 0 || !handL.size || !handR.size) throw new Error(`her skin's pieces not as expected: arms ${arm.L},${arm.R}, legs ${legs.size}, middle ${middle}, yoke ${yoke}, neck ${neck}, hands ${handL.size}/${handR.size}`);

// ---- Casting rays at her: sets of triangles from both primitives.
function castSet(parts) {
  const P = [], I = [];
  for (const [d, tris] of parts) { const base = P.length / 3, map = new Map(); for (const t of tris) for (let c = 0; c < 3; c++) { const v = d.I[t + c]; if (!map.has(v)) { map.set(v, base + map.size); P.push(d.P[v * 3], d.P[v * 3 + 1], d.P[v * 3 + 2]); } I.push(map.get(v)); } }
  const tris = Array.from({ length: I.length / 3 }, (_, k) => k * 3);
  return { P: Float32Array.from(P), I: Uint32Array.from(I), tris };
}
/** The furthest hit along the ray within `within` (0 for none). */
const far = (set, o, d, within = 0.8) => { let best = 0; for (const t of rayHits(set.P, set.I, set.tris, o, d)) if (t > best && t < within) best = t; return best; };
const topTris = trisOf(body, bodyPc, new Set([top])), shortsTris = trisOf(body, bodyPc, shorts);
const tris = (...ps) => trisOf(sk, skPc, new Set(ps));
const torso = castSet([[body, topTris], [sk, tris(yoke, middle)], [body, shortsTris]]);
// (Her hips and legs for the skirt to clear: as at rest, and her thighs as they swing in a stride, forward, back and out (as far as a walk swings them), turned about her
// hip joints, each vertex as far as its weight on her leg turns it. monet's cloth keeps the skirt's sheet off her legs by points a leg's
// width apart below its pinned top, so between that top and them the skirt is as it was made: there it must clear her thighs as they move,
// or they come through it as she walks. Only the tops of her thighs: further down the sheet's points are pushed off her legs.)
const STRIDE = { forward: 30 * Math.PI / 180, back: 20 * Math.PI / 180, out: 8 * Math.PI / 180, down: 0.4 };
function striding(d, tris, flex, abd) {
  const hip = { L: at('upperLegL'), R: at('upperLegR') }, P = Float32Array.from(d.P);
  for (let v = 0; v < d.P.length / 3; v++) {
    let side = null, w = 0;
    for (let k = 0; k < 4; k++) { const m = /^(upperLeg|lowerLeg|foot|toe)([LR])$/.exec(jointName(g, d.J[v * 4 + k])); if (m && d.W[v * 4 + k] > 0) { side = m[2]; w += d.W[v * 4 + k]; } }
    if (!side) continue;
    const h = hip[side], a = flex * w, b = (side === 'L' ? 1 : -1) * abd * w;
    let dx = d.P[v * 3] - h[0], dy = d.P[v * 3 + 1] - h[1], dz = d.P[v * 3 + 2] - h[2];
    [dz, dy] = [dz * Math.cos(a) - dy * Math.sin(a), dy * Math.cos(a) + dz * Math.sin(a)];
    [dx, dy] = [dx * Math.cos(b) - dy * Math.sin(b), dy * Math.cos(b) + dx * Math.sin(b)];
    P[v * 3] = h[0] + dx; P[v * 3 + 1] = h[1] + dy; P[v * 3 + 2] = h[2] + dz;
  }
  const top = at('upperLegL')[1] - STRIDE.down;
  return [{ ...d, P }, tris.filter((t) => [0, 1, 2].some((c) => d.P[d.I[t + c] * 3 + 1] > top))];
}
const hipsLegs = castSet([[body, shortsTris], [sk, tris(middle, ...legs)],
  ...[[STRIDE.forward, 0], [-STRIDE.back, 0], [STRIDE.forward, STRIDE.out], [-STRIDE.back, STRIDE.out], [0, STRIDE.out]].flatMap(([f, a]) => [striding(body, shortsTris, f, a), striding(sk, tris(...legs), f, a)])]);
/** The weights of the nearest of some vertices, for a point. */
function weigher(parts) {
  const pts = [];
  for (const [d, vs] of parts) for (const v of vs) pts.push([d.P[v * 3], d.P[v * 3 + 1], d.P[v * 3 + 2], [0, 1, 2, 3].map((k) => [d.J[v * 4 + k], d.W[v * 4 + k]])]);
  return (p) => { let best = null, bd = Infinity; for (const q of pts) { const dd = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (dd < bd) { bd = dd; best = q; } } return best[3]; };
}
const torsoWeights = weigher([[body, bodyPc.all.get(top)], [sk, skPc.all.get(yoke)], [sk, skPc.all.get(middle)], [sk, skPc.all.get(neck)]]);

// ---- A new mesh: vertices (place, texture, up to four weights) and triangles wound to face a way.
function mesh() {
  const P = [], UV = [], J = [], Wt = [], I = [];
  const pos = (v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const m = {
    pos,
    add(p, uv, w) {
      const ws = w.filter(([, x]) => x > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4), s = ws.reduce((a, [, x]) => a + x, 0);
      while (ws.length < 4) ws.push([0, 0]);
      P.push(...p); UV.push(...uv); for (const [j, x] of ws) { J.push(j); Wt.push(s ? x / s : 0); }
      return P.length / 3 - 1;
    },
    tri(a, b, c, out) {
      const A = pos(a), n = cross(sub(pos(b), A), sub(pos(c), A));
      if (dot(n, out) >= 0) I.push(a, b, c); else I.push(a, c, b);
    },
    /** A quad a b c d (in turn round it), facing `out` (a direction, or a function of its middle). */
    quad(a, b, c, d, out) {
      const o = typeof out === 'function' ? out(scale(add3(add3(pos(a), pos(b)), add3(pos(c), pos(d))), 0.25)) : out;
      m.tri(a, b, c, o); m.tri(a, c, d, o);
    },
    /** A grid of vertices (cols+1 by rows+1) from f(j, i) → [place, uv, weights], its quads facing `out`. */
    grid(cols, rows, f, out) {
      const ids = Array.from({ length: cols + 1 }, (_, j) => Array.from({ length: rows + 1 }, (_, i) => m.add(...f(j, i))));
      for (let j = 0; j < cols; j++) for (let i = 0; i < rows; i++) m.quad(ids[j][i], ids[j + 1][i], ids[j + 1][i + 1], ids[j][i + 1], out);
      return ids;
    },
    /** A strip joining two rows of vertices (each its own copy, for a crisp edge), facing `out`. */
    rim(a, b, out) {
      const ca = a.map((v) => m.add(pos(v), [UV[v * 2], UV[v * 2 + 1]], [0, 1, 2, 3].map((k) => [J[v * 4 + k], Wt[v * 4 + k]])));
      const cb = b.map((v) => m.add(pos(v), [UV[v * 2], UV[v * 2 + 1]], [0, 1, 2, 3].map((k) => [J[v * 4 + k], Wt[v * 4 + k]])));
      for (let k = 0; k + 1 < ca.length; k++) m.quad(ca[k], ca[k + 1], cb[k + 1], cb[k], out);
    },
    /** Its data, normals by area; where a ring closes (or a grid meets itself) its vertices are doubled, so those at one place whose
     *  surfaces meet smoothly (within 60°) share a normal, and no seam shows; edges made sharp on purpose (rims, at right angles) stay so. */
    data() {
      const Pf = Float32Array.from(P), If = Uint32Array.from(I), N0 = normals(Pf, If), N = Float32Array.from(N0), at = new Map();
      for (let v = 0; v < Pf.length / 3; v++) { const k = `${Math.round(Pf[v * 3] * 1e5)},${Math.round(Pf[v * 3 + 1] * 1e5)},${Math.round(Pf[v * 3 + 2] * 1e5)}`; if (!at.has(k)) at.set(k, []); at.get(k).push(v); }
      for (const vs of at.values()) if (vs.length > 1) for (const v of vs) {
        const n = [0, 0, 0];
        for (const u of vs) if (N0[u * 3] * N0[v * 3] + N0[u * 3 + 1] * N0[v * 3 + 1] + N0[u * 3 + 2] * N0[v * 3 + 2] > 0.5) for (let k = 0; k < 3; k++) n[k] += N0[u * 3 + k];
        const l = Math.hypot(...n) || 1; for (let k = 0; k < 3; k++) N[v * 3 + k] = n[k] / l;
      }
      return { P: Pf, N, UV: Float32Array.from(UV), J: Uint16Array.from(J), W: Float32Array.from(Wt), I: If };
    },
    get size() { return P.length / 3; },
  };
  return m;
}
/** Several primitives' data as one. */
function merge(...ds) {
  const o = { P: [], N: [], UV: [], J: [], W: [], I: [] };
  for (const d of ds) { const base = o.P.length / 3; for (const k of ['P', 'N', 'UV', 'J', 'W']) o[k].push(...d[k]); o.I.push(...[...d.I].map((i) => i + base)); }
  return { P: Float32Array.from(o.P), N: Float32Array.from(o.N), UV: Float32Array.from(o.UV), J: Uint16Array.from(o.J), W: Float32Array.from(o.W), I: Uint32Array.from(o.I) };
}

// ---- The check: a woven check in big blocks, dark brown and cream bands each way: where two brown bands cross, dark brown; two cream, cream;
// ---- one of each, the two woven together (a 2/2 twill, its threads a few pixels wide), a mid brown that's both up close. A repeat is two
// ---- blocks each way.
const TILE = 0.22; // model units a repeat of the texture (two blocks) covers
function check() {
  const S = 256, B = S / 2, PX = 4, px = new Uint8Array(S * S * 3);
  const cream = [214, 197, 168], brown = [72, 45, 33];
  // (A band's edge is a thread or two of the other colour's neighbour, a little ragged, as woven bands' are.)
  const band = (i) => (((i + 2) % S) < B ? brown : cream);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const tx = Math.floor(x / PX), ty = Math.floor(y / PX), warp = (((tx + ty) % 4) + 4) % 4 < 2;
    const c = warp ? band(tx * PX) : band(ty * PX), f = (warp ? x : y) % PX, shade = 0.88 + 0.12 * Math.sin(((f + 0.5) / PX) * Math.PI);
    for (let k = 0; k < 3; k++) px[(y * S + x) * 3 + k] = Math.round(c[k] * shade);
  }
  return pngEncode(S, S, 3, px);
}
/** Hair: fine dark streaks down it. */
function hairStreaks() {
  const Wd = 128, H = 128, px = new Uint8Array(Wd * H * 3);
  const hash = (i) => { let h = (i * 2654435761) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822507) >>> 0; return (h >>> 8) / (1 << 24); };
  for (let y = 0; y < H; y++) for (let x = 0; x < Wd; x++) {
    const streak = 0.75 + 0.35 * hash(x) + 0.15 * Math.sin((x / Wd) * 2 * Math.PI * 9 + y * 0.02), sheen = 1 + 0.35 * Math.exp(-(((y / H) - 0.35) ** 2) / 0.006);
    [44, 33, 30].forEach((c, k) => (px[(y * Wd + x) * 3 + k] = Math.min(255, Math.round(c * streak * sheen))));
  }
  return pngEncode(Wd, H, 3, px);
}

// ---- The bodice's surface: how far out it is round her middle (from a line down through her, ZC front to back), at each angle and height:
// ---- her body, a little out, eased over the hollow under her bust and smoothed. Its top edge: her neckline at the front, low under her
// ---- arms, a little higher at the back.
const ZC = 0.03, WAIST = 2.72, BODICE = { off: 0.014, thick: 0.009, ease: 0.35 };
// (Through these heights, then blurred round, so the edge is one smooth curve with no corners.)
const bodiceTop = curve([[0, 3.25], [0.55, 3.22], [1.05, 3.1], [Math.PI / 2, 3.04], [2.1, 3.1], [2.55, 3.19], [Math.PI, 3.22]]);
const TOPS = 360, topTable = (() => {
  const raw = Array.from({ length: TOPS }, (_, k) => bodiceTop(Math.abs(Math.atan2(Math.sin((2 * Math.PI * k) / TOPS), Math.cos((2 * Math.PI * k) / TOPS)))));
  const sigma = 14, w = Array.from({ length: 3 * sigma + 1 }, (_, q) => Math.exp(-(q * q) / (2 * sigma * sigma)));
  return raw.map((_, k) => { let a = 0, b = 0; for (let q = -3 * sigma; q <= 3 * sigma; q++) { const ww = w[Math.abs(q)]; a += ww * raw[(k + q + TOPS) % TOPS]; b += ww; } return a / b; });
})();
const topAt = (phi) => { const x = ((((phi / (2 * Math.PI)) % 1) + 1) % 1) * TOPS, k = Math.floor(x) % TOPS; return lerp(topTable[k], topTable[(k + 1) % TOPS], x - Math.floor(x)); };
const NA = 180, BY0 = 2.5, BY1 = 3.3, NBY = 80, by = (k) => BY0 + ((BY1 - BY0) * k) / NBY;
let bodiceR = Array.from({ length: NA }, (_, i) => {
  const phi = (i / NA) * 2 * Math.PI, d = [Math.sin(phi), 0, Math.cos(phi)];
  const r = Float64Array.from({ length: NBY + 1 }, (_, k) => far(torso, [0, by(k), ZC], d, 0.6));
  for (let k = 0; k <= NBY; k++) if (r[k] === 0) r[k] = r[Math.max(0, k - 1)] || 0.2; // (a miss: as below)
  // (Eased over the hollows: each height at least what's above it, less a slope.)
  return Float64Array.from(r, (x, k) => { let m = x; for (let q = k + 1; q <= NBY; q++) m = Math.max(m, r[q] - BODICE.ease * (by(q) - by(k))); return m + BODICE.off; });
});
for (let pass = 0; pass < 8; pass++) bodiceR = bodiceR.map((col, i) => Float64Array.from(col, (x, k) => (4 * x + bodiceR[(i + NA - 1) % NA][k] + bodiceR[(i + 1) % NA][k] + col[Math.max(0, k - 1)] + col[Math.min(NBY, k + 1)]) / 8));
const bodiceAt = (phi, y) => {
  const x = ((((phi / (2 * Math.PI)) % 1) + 1) % 1) * NA, i = Math.floor(x) % NA, j = (i + 1) % NA, f = x - Math.floor(x);
  const ky = Math.min(NBY, Math.max(0, ((y - BY0) / (BY1 - BY0)) * NBY)), k = Math.min(NBY - 1, Math.floor(ky)), fy = ky - k;
  const c = (col) => col[k] + (col[k + 1] - col[k]) * fy;
  return c(bodiceR[i]) * (1 - f) + c(bodiceR[j]) * f;
};
const ring = (phi, r, y) => [Math.sin(phi) * r, y, ZC + Math.cos(phi) * r];
const radial = (m) => [m[0], 0, m[2] - ZC], inward = (m) => [-m[0], 0, ZC - m[2]];
const cloth = mesh(); // (the bodice, straps and skirt: the check)
{
  const COLS = 180, ROWS = 26, phiOf = (j) => Math.PI + (2 * Math.PI * j) / COLS; // (from the back, round her right, front, left, to the back)
  const yOf = (j, i) => lerp(WAIST, topAt(phiOf(j)), i / ROWS);
  const uvOf = (j, i, phi, y) => [(phiOf(j) - Math.PI) * 0.2 / TILE, (3.3 - y) / TILE];
  const layer = (inset) => cloth.grid(COLS, ROWS, (j, i) => { const phi = phiOf(j), y = yOf(j, i); return [ring(phi, bodiceAt(phi, y) - inset, y), uvOf(j, i, phi, y), torsoWeights(ring(phi, bodiceAt(phi, y) - BODICE.off, y))]; }, inset ? inward : radial);
  const o = layer(0), n = layer(BODICE.thick);
  // (Its top edge and its hem closed between the two.)
  cloth.rim(o.map((c) => c[ROWS]), n.map((c) => c[ROWS]), (m) => [0, 1, 0]);
  cloth.rim(o.map((c) => c[0]), n.map((c) => c[0]), [0, -1, 0]);
}
// The straps: from inside the bodice at her front up over each shoulder and down to inside it at her back, a band lying on the bodice and
// her blouse (rays cast round at them from inside her shoulder).
const STRAP = { x: 0.152, half: 0.036, off: 0.005, thick: 0.008, y: 3.14, z: -0.03, steps: 48 };
const underStraps = (() => { const d = cloth.data(); return castSet([[d, Array.from({ length: d.I.length / 3 }, (_, k) => k * 3)], [body, topTris], [sk, tris(yoke)]]); })();
for (const side of [1, -1]) {
  const cols = [-1, 0, 1].map((e) => side * STRAP.x + e * STRAP.half), rays = [];
  const pt = (x, th, inset) => { const o = [x, STRAP.y, STRAP.z], d = [0, Math.sin(th), Math.cos(th)], r = far(underStraps, o, d, 0.6) || 0.2; return add3(o, scale(d, r + STRAP.off - inset)); };
  const thOf = (k) => -0.05 + ((Math.PI + 0.1) * k) / STRAP.steps;
  for (const inset of [0, STRAP.thick]) {
    const ids = cols.map((x) => Array.from({ length: STRAP.steps + 1 }, (_, k) => { const p = pt(x, thOf(k), inset); return cloth.add(p, [(x + 1) / TILE, (k * 0.012) / TILE], torsoWeights(pt(x, thOf(k), STRAP.off))); }));
    const out = (m) => { const c = [m[0], STRAP.y, STRAP.z], v = sub(m, c); v[0] = 0; return inset ? scale(v, -1) : v; };
    for (let c = 0; c < 2; c++) for (let k = 0; k < STRAP.steps; k++) cloth.quad(ids[c][k], ids[c + 1][k], ids[c + 1][k + 1], ids[c][k + 1], out);
    rays.push(ids);
  }
  // (Its edges, between the two.)
  for (const [c, way] of [[0, -1], [2, 1]]) cloth.rim(rays[0][c], rays[1][c], [way, 0, 0]);
}

// ---- The skirt: gathered at the waist, flaring to mid-calf, kept clear of her hips and legs, folds round it deeper toward the hem.
const SKIRT = { hem: 0.86, top: 0.05, flare: 0.66, clear: 0.045, thick: 0.008, folds: 24, fold0: 0.006, fold1: 0.034 };
const SCOLS = 192, SROWS = 40;
const sOf = (i) => (i === 0 ? -SKIRT.top / (WAIST - SKIRT.hem) : (i - 1) / (SROWS - 1)); // (0 at the waist, 1 at the hem; row 0 up inside the bodice)
const skirtY = (i) => WAIST - (WAIST - SKIRT.hem) * sOf(i);
const skirtPhi = (j) => Math.PI + (2 * Math.PI * j) / SCOLS;
/** How far out her hips and legs are at an angle, at each row, plus the clearance (kept as far out as any row above). */
const needCols = Array.from({ length: SCOLS + 1 }, (_, j) => { const phi = skirtPhi(j), d = [Math.sin(phi), 0, Math.cos(phi)]; let most = 0; return Array.from({ length: SROWS + 1 }, (_, i) => { if (i > 0) most = Math.max(most, far(hipsLegs, [0, skirtY(i), ZC], d, 0.7) + SKIRT.clear); return most; }); });
// Where the skirt leaves her hips: down to where they're fullest (on average round her, above where her legs part) it rests on them and is
// carried by them; below, it hangs on its chains. (monet's cloth takes over a vertex with any weight on a chain, wholly, so a skirt hung
// from the waist swings at the waist, and swung in a little, comes in through her hips just under it: there's little room there.)
const hipsRest = castSet([[body, shortsTris], [sk, tris(middle, ...legs)]]);
const hipsFull = (() => {
  const rest = hipsRest, N = 24;
  let best = [0, WAIST];
  for (let y = WAIST; y > WAIST - 0.7; y -= 0.01) {
    if (far(rest, [0, y, ZC], [0, 0, 1], 0.7) < 0.1) break; // (her legs part)
    let sum = 0; for (let k = 0; k < N; k++) { const phi = (2 * Math.PI * k) / N; sum += far(rest, [0, y, ZC], [Math.sin(phi), 0, Math.cos(phi)], 0.7); }
    if (sum / N > best[0]) best = [sum / N, y];
  }
  return best[1];
})();
// Its shape, as a gathered skirt hangs: straight from the waistband down to the hem, in straight lines between what it rests on, as a
// string pulled taut over her: the outer hull, down each column, of the room her hips and thighs need (as they swing, needCols, and its
// folds' depth). So it never comes back in under a bump (her hips, the tops of her thighs) to follow her shape, nor stands out off her
// in a bell: a petticoat's shape, either way, and read as a bulge.
const hullCols = Array.from({ length: SCOLS + 1 }, (_, j) => {
  const phi = skirtPhi(j), pts = [[0, bodiceAt(phi, WAIST) - 0.004]];
  for (let i = 1; i <= SROWS; i++) pts.push([WAIST - skirtY(i), needCols[j][i] + SKIRT.fold0 + (SKIRT.fold1 - SKIRT.fold0) * sOf(i)]);
  pts.push([WAIST - SKIRT.hem, Math.max(SKIRT.flare, pts[pts.length - 1][1])]);
  // (Its upper hull, down from the waistband: each point kept only if the line from the one before to the next doesn't pass outside it.)
  const hull = [];
  for (const q of pts) {
    while (hull.length >= 2) { const [a, b] = hull.slice(-2); if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) >= 0) hull.pop(); else break; }
    hull.push(q);
  }
  return (y) => { const d = WAIST - y; for (let k = 1; k < hull.length; k++) if (d <= hull[k][0]) return lerp(hull[k - 1][1], hull[k][1], (d - hull[k - 1][0]) / (hull[k][0] - hull[k - 1][0] || 1)); return hull[hull.length - 1][1]; };
});
const baseR = (j, i) => {
  const phi = skirtPhi(j), s = sOf(i), y = skirtY(i);
  if (s <= 0) return bodiceAt(phi, y) - BODICE.thick - 0.004;
  return Math.max(hullCols[j](y), needCols[j][i] + SKIRT.fold0 + (SKIRT.fold1 - SKIRT.fold0) * s);
};
const foldAt = (j, i) => { const s = Math.max(0, sOf(i)), a = SKIRT.fold0 + (SKIRT.fold1 - SKIRT.fold0) * s ** 0.8; const phi = skirtPhi(j); return i === 0 ? 0 : a * (1 + 0.25 * Math.sin(3 * phi + 2 * s)) * Math.sin(SKIRT.folds * phi + 0.6 * Math.sin(2 * phi)); }; // (eight columns to a fold; uneven a little round)
const skirtR = Array.from({ length: SCOLS + 1 }, (_, j) => Array.from({ length: SROWS + 1 }, (_, i) => baseR(j, i)));
for (let pass = 0; pass < 2; pass++) { const prev = skirtR.map((c) => c.slice()); for (let j = 0; j <= SCOLS; j++) for (let i = 1; i <= SROWS; i++) skirtR[j][i] = Math.max(baseR(j, i), (prev[(j + SCOLS - 1) % SCOLS][i] + 2 * prev[j][i] + prev[(j + 1) % SCOLS][i]) / 4); }
const skirtAt = (j, i, inset = 0) => ring(skirtPhi(j), skirtR[j][i] + foldAt(j, i) - inset, skirtY(i));

// The chains: six a side, from the front round to the back, a joint a third of the way down each, hung from her hips.
const HIPS = node('hips'), firstNew = g.nodes.length, chains = []; // [angle, [node ×4]]
for (const [side, sign] of [['L', 1], ['R', -1]]) for (let k = 0; k < 6; k++) {
  const phi = sign * ((k + 0.5) * Math.PI) / 6, j = Math.round((((phi - Math.PI) / (2 * Math.PI)) % 1 + 1) % 1 * SCOLS), ids = [];
  [0, Math.round(SROWS / 3), Math.round((2 * SROWS) / 3), SROWS].forEach((i, q) => {
    const p = ring(phi, skirtR[j][i], skirtY(i)), parent = q === 0 ? HIPS : ids[q - 1], pw = worldAt(parent);
    g.nodes.push({ name: q < 3 ? `cloth_${side}Skirt${'ABCDEF'[k]}${q + 1}` : `cloth_${side}Skirt${'ABCDEF'[k]}3_end`, translation: p.map((x, c) => x - pw[c]) });
    const id = g.nodes.length - 1;
    (g.nodes[parent].children ??= []).push(id); parentOf.set(id, parent); ids.push(id);
  });
  chains.push([((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), ids]);
}
chains.sort((a, b) => a[0] - b[0]);
const ibmOld = read(g, bin, skin.inverseBindMatrices), jointOf = new Map();
for (let n = firstNew; n < g.nodes.length; n++) { jointOf.set(n, skin.joints.length); skin.joints.push(n); }
const ibm = new Float32Array(skin.joints.length * 16);
ibm.set(ibmOld);
for (let k = ibmOld.length / 16; k < skin.joints.length; k++) { const w = worldAt(skin.joints[k]); ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -w[0], -w[1], -w[2], 1], k * 16); }
/** A skirt vertex's weights: on her hips down to where they're fullest; below, the two chains either side of its angle, the two joints
 *  either side of how far down it is. */
function skirtWeights(phi, s, y) {
  if (y >= hipsFull) return [[joint('hips'), 1]];
  const a = ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), n = chains.length;
  let k = n - 1; for (let q = 0; q < n; q++) if (chains[q][0] <= a) k = q;
  const c0 = chains[k], c1 = chains[(k + 1) % n], span = (((c1[0] - c0[0]) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), f = ((((a - c0[0]) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / span;
  const t = Math.min(2, Math.max(0, s * 3 - 0.5)), b = Math.min(1, Math.floor(t)), g2 = t - b, out = [];
  for (const [c, w] of [[c0, 1 - f], [c1, f]]) out.push([jointOf.get(c[1][b]), w * (1 - g2)], [jointOf.get(c[1][b + 1]), w * g2]);
  return out;
}
{
  // (Its texture's u: it's a rectangle of cloth, gathered in at the waist, so its grain hangs straight down each column: u by the length of
  // cloth round its hem, folds and all, from the seam down its back, the same all the way up; the checks crowded into the gathers above.)
  const us = Array.from({ length: SROWS + 1 }, (_, i) => { const u = [0]; for (let j = 1; j <= SCOLS; j++) u.push(u[j - 1] + Math.hypot(...sub(skirtAt(j, i), skirtAt(j - 1, i))) / TILE); return u; });
  const layer = (inset) => cloth.grid(SCOLS, SROWS, (j, i) => [skirtAt(j, i, inset), [us[SROWS][j], (3.3 - skirtY(i)) / TILE], skirtWeights(skirtPhi(j), Math.max(0, sOf(i)), skirtY(i))], inset ? inward : radial);
  const o = layer(0), n = layer(SKIRT.thick);
  cloth.rim(o.map((c) => c[SROWS]), n.map((c) => c[SROWS]), [0, -1, 0]);
}

// ---- The blouse: her crop top and the skin above it, white; and the sleeves.
const blouse = mesh();
const ARM_AXIS = { L: [at('upperArmL'), at('handL')], R: [at('upperArmR'), at('handR')] };
// The sleeve's radius along the arm (x out from her middle): puffed at the shoulder, full down the forearm, drawn in to the cuff.
const SLEEVE = { from: 0.2, to: 1.375, cuff: [1.355, 1.466], cuffR: 0.078, clear: 0.016, folds: 11 };
const sleeveR = curve([[0.2, 0.115], [0.31, 0.138], [0.5, 0.124], [0.82, 0.13], [1.2, 0.168], [1.29, 0.155], [1.375, 0.072]]);
const sleeveFold = curve([[0.2, 0], [0.3, 0.05], [0.45, 0.015], [0.8, 0.03], [1.2, 0.065], [1.33, 0.04], [1.375, 0]]);
for (const side of ['L', 'R']) {
  const sign = side === 'L' ? 1 : -1, [A, H] = ARM_AXIS[side], axis = (x) => { const t = (x - A[0] * sign) / (H[0] * sign - A[0] * sign); return [sign * x, lerp(A[1], H[1], t), lerp(A[2], H[2], t)]; };
  const armSet = castSet([[sk, tris(arm[side])]]), armW = weigher([[sk, skPc.all.get(arm[side])]]);
  const dirOf = (th) => [0, Math.cos(th), Math.sin(th)]; // (0: up, a quarter: her front)
  const armR = (x, th) => far(armSet, axis(Math.max(x, 0.25)), dirOf(th), 0.3);
  const ROWS = 64, COLS = 48, xOf = (i) => lerp(SLEEVE.from, SLEEVE.to, i / ROWS), thOf = (j) => (2 * Math.PI * j) / COLS;
  const rr = Array.from({ length: COLS + 1 }, (_, j) => Array.from({ length: ROWS + 1 }, (_, i) => { const x = xOf(i), th = thOf(j); return Math.max(sleeveR(x) * (1 + sleeveFold(x) * Math.sin(SLEEVE.folds * th + 3 * x)), armR(x, th) + SLEEVE.clear); }));
  const out = (m) => { const c = axis(Math.abs(m[0])); return [0, m[1] - c[1], m[2] - c[2]]; };
  blouse.grid(COLS, ROWS, (j, i) => { const x = xOf(i), th = thOf(j), c = axis(x), d = dirOf(th); return [add3(c, scale(d, rr[j][i])), [j / COLS, i / ROWS], armW(add3(c, scale(d, armR(x, th))))]; }, out);
  // The cuff: a band round her wrist, rounded, closing the sleeve's end.
  const sec = [[0, 0.6], [0.15, 0.95], [0.5, 1], [0.85, 0.95], [1, 0.6], [1, 0.2], [0, 0.2]]; // (along the cuff, out: inner radius to cuffR)
  const cols = Array.from({ length: COLS + 1 }, (_, j) => {
    const th = thOf(j), d = dirOf(th);
    return sec.map(([a, b]) => { const x = lerp(SLEEVE.cuff[0], SLEEVE.cuff[1], a), inner = armR(x, th) + 0.004, c = axis(x); return blouse.add(add3(c, scale(d, lerp(inner, SLEEVE.cuffR, b))), [0.5, 0.5], armW(add3(c, scale(d, armR(x, th))))); });
  });
  // (Each face out of the section: away from its middle, along the arm and out from it.)
  const xc = (SLEEVE.cuff[0] + SLEEVE.cuff[1]) / 2, rc = SLEEVE.cuffR - 0.02;
  const cuffOut = (m) => { const c = axis(Math.abs(m[0])), v = [0, m[1] - c[1], m[2] - c[2]], r = Math.hypot(v[1], v[2]) || 1; return add3([sign * (Math.abs(m[0]) - xc) * 3, 0, 0], scale(v, (r - rc) / r)); };
  for (let j = 0; j < COLS; j++) for (let s = 0; s < sec.length; s++) { const s2 = (s + 1) % sec.length; blouse.quad(cols[j][s], cols[j + 1][s], cols[j + 1][s2], cols[j][s2], cuffOut); }
}
// The band round her neck and the bow.
const NECK_Z = -0.04, BAND = { y0: 3.39, y1: 3.49, off: 0.012, thick: 0.016 };
const neckSet = castSet([[sk, tris(neck, yoke)], [body, topTris]]);
const neckR = (th, y) => far(neckSet, [0, y, NECK_Z], [Math.sin(th), 0, Math.cos(th)], 0.4);
let knot;
{
  const COLS = 48, thOf = (j) => (2 * Math.PI * j) / COLS;
  const rN = Array.from({ length: COLS + 1 }, (_, j) => { let m = 0; for (let y = BAND.y0; y <= BAND.y1 + 1e-9; y += 0.01) m = Math.max(m, neckR(thOf(j), y)); return m + BAND.off; });
  const sec = [[0, 0], [BAND.thick, 0], [BAND.thick + 0.004, 0.3], [BAND.thick + 0.004, 0.7], [BAND.thick, 1], [0, 1]]; // (out, up)
  const cols = Array.from({ length: COLS + 1 }, (_, j) => sec.map(([o, u]) => { const th = thOf(j), p = [Math.sin(th) * (rN[j] + o), lerp(BAND.y0, BAND.y1, u), NECK_Z + Math.cos(th) * (rN[j] + o)]; return blouse.add(p, [0.5, 0.5], torsoWeights([Math.sin(th) * rN[j], p[1], NECK_Z + Math.cos(th) * rN[j]])); }));
  const yc = (BAND.y0 + BAND.y1) / 2;
  const bandOut = (m) => { const v = [m[0], 0, m[2] - NECK_Z], r = Math.hypot(v[0], v[2]) || 1, th = Math.atan2(m[0], m[2] - NECK_Z), rc = rN[Math.round(((th / (2 * Math.PI)) % 1 + 1) % 1 * COLS)] + BAND.thick / 2; return add3(scale(v, (r - rc) / r), [0, (m[1] - yc) * 0.3, 0]); };
  for (let j = 0; j < COLS; j++) for (let s = 0; s < sec.length; s++) { const s2 = (s + 1) % sec.length; blouse.quad(cols[j][s], cols[j + 1][s], cols[j + 1][s2], cols[j][s2], bandOut); }
  knot = [0, BAND.y0 + 0.012, NECK_Z + rN[0] + BAND.thick + 0.022];
}
/** A flattened tube along a path: at each point its width along `wide` (w), its thickness across; its ends closed. */
function ribbon(m, path, weights) {
  const SEG = 12, rings = [], centres = [];
  path.forEach(({ p, wide, w, t }, k) => {
    const tan = unit(sub(path[Math.min(path.length - 1, k + 1)].p, path[Math.max(0, k - 1)].p)), a = unit(sub(wide, scale(tan, dot(wide, tan)))), b = cross(tan, a);
    rings.push(Array.from({ length: SEG }, (_, s) => { const al = (2 * Math.PI * s) / SEG; return m.add(add3(p, add3(scale(a, (Math.cos(al) * w) / 2), scale(b, (Math.sin(al) * t) / 2))), [0.5, 0.5], weights(p)); }));
    centres.push(p);
  });
  for (let k = 0; k + 1 < rings.length; k++) for (let s = 0; s < SEG; s++) {
    const mid = scale(add3(centres[k], centres[k + 1]), 0.5);
    m.quad(rings[k][s], rings[k][(s + 1) % SEG], rings[k + 1][(s + 1) % SEG], rings[k + 1][s], (q) => sub(q, mid));
  }
  for (const [k, k2] of [[0, 1], [rings.length - 1, rings.length - 2]]) {
    const c = m.add(centres[k], [0.5, 0.5], weights(centres[k])), away = sub(centres[k], centres[k2]);
    for (let s = 0; s < SEG; s++) m.tri(c, rings[k][s], rings[k][(s + 1) % SEG], away);
  }
}
const BOW = { loop: 0.15, depth: 0.06, wide: 0.115, pinch: 0.035, droop: 0.3, thick: 0.014, tail: 0.46, tailWide: 0.078, spread: 0.08 };
{
  const bowW = (p) => torsoWeights([p[0] * 0.5, Math.min(p[1], 3.44), NECK_Z + 0.08]);
  // The loops: out to each side and back, drooping; the ribbon's width up and down, pinched at the knot.
  for (const s of [1, -1]) {
    const e1 = [s * Math.cos(BOW.droop), -Math.sin(BOW.droop), 0], e2 = [0, 0, 1], N = 40, path = [];
    for (let k = 0; k <= N; k++) {
      const t = 0.03 + (0.94 * k) / N, ang = 2 * Math.PI * t;
      const p = add3(knot, add3(scale(e1, (BOW.loop / 2) * (1 - Math.cos(ang))), scale(e2, (BOW.depth / 2) * Math.sin(ang))));
      path.push({ p, wide: cross(e1, e2).map((x) => x * s), w: BOW.pinch + (BOW.wide - BOW.pinch) * (1 - Math.cos(ang)) / 2, t: BOW.thick });
    }
    ribbon(blouse, path, bowW);
  }
  // The tails: down from the knot over her chest, a little apart, their ends cut slant.
  const front = castSet([[cloth.data(), Array.from({ length: cloth.data().I.length / 3 }, (_, k) => k * 3)], [body, topTris], [sk, tris(yoke)]]);
  for (const s of [1, -1]) {
    const N = 30, path = [];
    let z = knot[2];
    for (let k = 0; k <= N; k++) {
      const u = k / N, x = s * (0.012 + BOW.spread * u ** 1.2), y = knot[1] - 0.02 - BOW.tail * u - 0.015 * s * u ** 6;
      const surf = far(front, [x, y, -0.4], [0, 0, 1], 1.2) - 0.4;
      z = Math.max(surf + 0.022, u < 0.15 ? knot[2] - 0.01 * (u / 0.15) : -1);
      path.push({ p: [x, y, z], wide: [1, 0, 0], w: BOW.tailWide * (0.8 + 0.25 * u), t: BOW.thick * 0.9 });
    }
    ribbon(blouse, path, bowW);
  }
  // The knot.
  const K = 10, R = [0.03, 0.026, 0.02], ids = [];
  for (let a = 0; a <= K; a++) { ids.push([]); for (let b = 0; b <= K; b++) { const th = (Math.PI * a) / K, ph = (2 * Math.PI * b) / K, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)]; ids[a].push(blouse.add(add3(knot, [d[0] * R[0], d[1] * R[1], d[2] * R[2]]), [0.5, 0.5], bowW(knot))); } }
  for (let a = 0; a < K; a++) for (let b = 0; b < K; b++) blouse.quad(ids[a][b], ids[a + 1][b], ids[a + 1][b + 1], ids[a][b + 1], (q) => sub(q, knot));
}

// ---- The hair: a shell lying on her head, hanging to her shoulders, wavy, flipped out at the ends, open round her face. Her face is a mask,
// ---- open behind her ears and over her crown (her old hair closed it), so the shell is laid on what's there: on the mask itself (forehead,
// ---- temples, ears, cheeks) and, where the mask is open, on the inside of her old hair's cap (the pieces on her head alone: not its buns or
// ---- locks). Its edges lie on her skin, so there's no gap at them to see into her head through.
const HAIRS = { wide: 3.92, side: 3.47, back: 3.37, gap: 0.004, thick: 0.04, edge: 0.3, taper: 0.06, wave: 0.016, waveLen: 0.21, locks: 13, lockDepth: 0.024, tips: 0.07, flip: 0.06 };
// (Its hem at her sides and nape; how far off her head its inside is; how thick it is, and how much of that at its front edges; how far it's
// drawn in under her ears; its waves' depth and length down it; how many locks round her head it falls in, how deep the grooves between them
// are, and how much longer a lock's middle hangs than the groove beside it; how far its ends flip out.)
const HAT = { brim: 4.1, height: 0.16, ease: 0.012, width: 0.2, thick: 0.016, tilt: 5 * Math.PI / 180 }; // (the hat's: see below)
const hairPc = pieces(hairOld.I, hairOld.P.length / 3);
const faceSet = castSet([[face, Array.from({ length: face.I.length / 3 }, (_, k) => k * 3)]]);
const capPieces = new Set([...hairPc.all].filter(([, vs]) => vs.length >= 60 && share(hairOld, vs, /^head$/) > 0.95).map(([p]) => p));
const capSet = castSet([[hairOld, trisOf(hairOld, hairPc, capPieces)]]);
const near = (set, o, d) => { let best = Infinity; for (const t of rayHits(set.P, set.I, set.tris, o, d)) if (t > 1e-4 && t < best) best = t; return best === Infinity ? 0 : best; };
const ZH = -0.1, deg = Math.PI / 180;
const roundFromFront = (phi) => Math.abs(Math.atan2(Math.sin(phi), Math.cos(phi)));
// Where round her head a lock is: its 0..1 across, 0 and 1 the grooves; and how far into the lock's middle (0 at a groove, 1 at its middle;
// round in the groove too, not a crease, which would catch the light in a hard line like a seam).
const lockAt = (phi) => (phi * HAIRS.locks) / (2 * Math.PI);
const lockFull = (phi) => Math.abs(Math.sin(Math.PI * lockAt(phi))) ** 1.2;
// (Each lock ends at a point, its middle longest; the hem at her sides and nape is where the grooves end.)
const hemY = (phi) => lerp(HAIRS.side, HAIRS.back, smooth(100 * deg, 170 * deg, roundFromFront(phi))) + HAIRS.tips * (0.35 - Math.abs(Math.sin(Math.PI * lockAt(phi))) ** 1.5);
const opening = curve([[3.9, 62 * deg], [4.04, 58 * deg], [4.13, 38 * deg], [4.22, 0]]);
// The hat, tilted back a little about the middle of its brim (front up); the hair is kept under its crown, in its frame.
const tiltHat = (p, way = 1) => { const y = p[1] - HAT.brim, z = p[2] - ZH, c = Math.cos(HAT.tilt), sn = way * Math.sin(HAT.tilt); return [p[0], HAT.brim + y * c + z * sn, ZH - y * sn + z * c]; };
const hair = mesh();
const hairPts = [];
{
  const CAP = 14, HANG = 26, COLS = 156, NR = CAP + HANG, TOPY = Math.max(...Array.from({ length: hairOld.P.length / 3 }, (_, v) => hairOld.P[v * 3 + 1]));
  const ringY = (i, phi) => (i <= CAP ? HAIRS.wide + (TOPY - HAIRS.wide) * Math.cos(((Math.PI / 2) * i) / CAP) : lerp(HAIRS.wide, hemY(phi), (i - CAP) / HANG));
  const colPhi = (j, i) => { const e = opening(ringY(i, Math.PI)); return e + ((2 * Math.PI - 2 * e) * j) / COLS; };
  const rayOf = (j, i) => {
    const phi = colPhi(j, i);
    if (i <= CAP) { const th = ((Math.PI / 2) * i) / CAP; return [[0, HAIRS.wide, ZH], [Math.sin(th) * Math.sin(phi), Math.cos(th), Math.sin(th) * Math.cos(phi)]]; }
    return [[0, ringY(i, phi), ZH], [Math.sin(phi), 0, Math.cos(phi)]];
  };
  // Her head along each ray: the mask's outside (her ears and all), else the old cap's inside; 0 for neither.
  const headAt = (j, i) => { const [o, d] = rayOf(j, i), f = far(faceSet, o, d, 0.6); return f > 0 ? f : near(capSet, o, d); };
  // The inside of the shell: on her head over the crown (where a ray finds nothing, as its neighbours); hanging from its widest, drawn in
  // under her ears and flipped out at the ends, waved; never inside her face.
  const Rin = [];
  for (let j = 0; j <= COLS; j++) {
    Rin.push([]);
    for (let i = 0; i <= CAP; i++) Rin[j].push(headAt(j, i));
  }
  for (let i = 0; i <= CAP; i++) for (let j = 0; j <= COLS; j++) if (Rin[j][i] === 0) { let a = j, b = j; while (a > 0 && Rin[a][i] === 0) a--; while (b < COLS && Rin[b][i] === 0) b++; Rin[j][i] = Math.max(Rin[a][i], Rin[b][i]) || (i ? Rin[j][i - 1] : 0.3); }
  const head = Rin.map((c) => c.slice());
  // (Smoothed over her head, never into it: first raised to the highest of her head near each point, then blurred, then kept off her head.
  // Smoothing alone, kept off her head, would keep every narrow ridge in it (where her old cap's halves meet, say), and the hair would
  // carry it as a crease from her crown to its ends.)
  const clampJ = (j) => Math.min(COLS, Math.max(0, j)), clampI = (i) => Math.min(CAP, Math.max(0, i));
  for (let j = 0; j <= COLS; j++) for (let i = 1; i <= CAP; i++) { let m = 0; for (let dj = -5; dj <= 5; dj++) for (let di = -1; di <= 1; di++) m = Math.max(m, head[clampJ(j + dj)][clampI(i + di)]); Rin[j][i] = m; }
  for (let pass = 0; pass < 10; pass++) { const prev = Rin.map((c) => c.slice()); for (let j = 0; j <= COLS; j++) for (let i = 1; i <= CAP; i++) Rin[j][i] = (4 * prev[j][i] + prev[clampJ(j - 1)][i] + prev[clampJ(j + 1)][i] + prev[j][i - 1] + prev[j][clampI(i + 1)]) / 8; }
  for (let j = 0; j <= COLS; j++) for (let i = 1; i <= CAP; i++) Rin[j][i] = Math.max(Rin[j][i], head[j][i]);
  const push = Array.from({ length: COLS + 1 }, () => new Array(NR + 1).fill(0));
  for (let j = 0; j <= COLS; j++) {
    for (let i = 0; i <= CAP; i++) Rin[j][i] += HAIRS.gap;
    let need = 0;
    for (let i = CAP + 1; i <= NR; i++) {
      const phi = colPhi(j, i), h = (i - CAP) / HANG, lock = smooth(0, 0.5, h), [o, d] = rayOf(j, i);
      need = Math.max(need, far(faceSet, o, d, 0.6) + HAIRS.gap);
      const r = Rin[j][CAP] - HAIRS.taper * smooth(0, 0.6, h) + HAIRS.flip * smooth(0.6, 1, h) ** 2
        + HAIRS.wave * lock * Math.sin((2 * Math.PI * (HAIRS.wide - ringY(i, phi))) / HAIRS.waveLen + 3 * phi + 1.6 * Math.sin(Math.PI * lockAt(phi) / 2))
        + HAIRS.lockDepth * smooth(0, 0.45, h) * (lockFull(phi) - 1);
      Rin[j].push(r);
      push[j][i] = Math.max(0, need - r);
    }
  }
  // (Pushed out where it would be inside her face, her ears say; the push raised to the most near it and blurred, so the hair swells over
  // her ears rather than stepping out at their edge, a ridge down to its ends.)
  {
    const cj = (j) => Math.min(COLS, Math.max(0, j)), ci = (i) => Math.min(NR, Math.max(CAP + 1, i));
    let P2 = push.map((c, j) => c.map((_, i) => { if (i <= CAP) return 0; let m = 0; for (let dj = -6; dj <= 6; dj++) for (let di = -2; di <= 2; di++) m = Math.max(m, push[cj(j + dj)][ci(i + di)]); return m; }));
    for (let pass = 0; pass < 12; pass++) { const prev = P2; P2 = prev.map((c, j) => c.map((v, i) => (i <= CAP ? 0 : (4 * v + prev[cj(j - 1)][i] + prev[cj(j + 1)][i] + prev[j][ci(i - 1)] + prev[j][ci(i + 1)]) / 8))); }
    for (let j = 0; j <= COLS; j++) for (let i = CAP + 1; i <= NR; i++) Rin[j][i] += Math.max(P2[j][i], push[j][i]);
  }
  const thickAt = (j) => HAIRS.thick * (HAIRS.edge + (1 - HAIRS.edge) * smooth(0, 9, Math.min(j, COLS - j)));
  // (Pressed flat under the hat's crown: nothing above a little under its top, in the hat's frame.)
  const limit = HAT.brim + HAT.height - 0.022;
  const posAt = (j, i, outer) => {
    const [o, d] = rayOf(j, i), p = add3(o, scale(d, Rin[j][i] + (outer ? thickAt(j) : 0))), q = tiltHat(p, -1), lim = limit - (outer ? 0 : 0.012);
    return q[1] > lim ? tiltHat([q[0], lim, q[2]]) : p;
  };
  const HEAD = joint('head'), CH = { L: joint('hair_LHairB1'), R: joint('hair_RHairB1'), B: joint('hair_HairA1') };
  // (The head's alone down past the brim; then more and more the chains', so it swings below the hat, not through it.)
  const hairWeights = (phi, i) => { const hang = 0.8 * smooth(CAP + 2, NR, i), back = smooth(115 * deg, 160 * deg, roundFromFront(phi)); return [[HEAD, 1 - hang], [Math.sin(phi) >= 0 ? CH.L : CH.R, hang * (1 - back)], [CH.B, hang * back]]; };
  const outward = (m) => (m[1] < HAIRS.wide ? [m[0], 0, m[2] - ZH] : [m[0], m[1] - (HAIRS.wide - 0.1), m[2] - ZH]); // (out from her head: level where it hangs, so the waves' slopes don't turn it)
  const uvOf = (j, i) => [(j / COLS) * 10, i / NR];
  const o = [], n = [];
  for (let j = 0; j <= COLS; j++) { o.push([]); n.push([]); for (let i = 0; i <= NR; i++) { const w = hairWeights(colPhi(j, i), i); o[j].push(hair.add(posAt(j, i, true), uvOf(j, i), w)); n[j].push(hair.add(posAt(j, i, false), uvOf(j, i), w)); hairPts.push(posAt(j, i, true)); } }
  for (let j = 0; j < COLS; j++) for (let i = 0; i < NR; i++) {
    const q = [o[j][i], o[j + 1][i], o[j + 1][i + 1], o[j][i + 1]], r = [n[j][i], n[j + 1][i], n[j + 1][i + 1], n[j][i + 1]];
    if (i === 0) { hair.tri(q[0], q[2], q[3], outward(hair.pos(q[2]))); hair.tri(r[0], r[3], r[2], scale(outward(hair.pos(r[2])), -1)); continue; }
    hair.quad(...q, outward); hair.quad(...r, (m) => scale(outward(m), -1));
  }
  hair.rim(o.map((c) => c[NR]), n.map((c) => c[NR]), [0, -1, 0]);
  for (const [j, way] of [[0, -1], [COLS, 1]]) {
    const firstOpen = Array.from({ length: NR }, (_, i) => i).find((i) => opening(ringY(i + 1, Math.PI)) > 1e-6) ?? NR;
    const phi = colPhi(j, NR), t = [Math.cos(phi) * way, 0, -Math.sin(phi) * way];
    hair.rim(o[j].slice(firstOpen), n[j].slice(firstOpen), t);
  }
  const ins = Rin.flatMap((c, j) => c.slice(0, CAP + 1).map((r, i) => r - head[j][i] - HAIRS.gap));
  console.log(`  hair: its inside ${Math.max(...ins).toFixed(3)} at most off her head over the crown (old cap pieces ${capPieces.size})`);
}

// ---- The hat: a flat boater, its crown just round all of her hair and face above its brim (in its own frame), its brim wide and flat.
const hat = mesh();
{
  const above = [];
  for (const p of hairPts) above.push(tiltHat(p, -1));
  for (let v = 0; v < face.P.length / 3; v++) above.push(tiltHat([face.P[v * 3], face.P[v * 3 + 1], face.P[v * 3 + 2]], -1));
  const pts = above.filter((q) => q[1] > HAT.brim - HAT.thick - 0.01);
  const z0 = Math.min(...pts.map((q) => q[2])), z1 = Math.max(...pts.map((q) => q[2])), cz = (z0 + z1) / 2;
  let rx = Math.max(...pts.map((q) => Math.abs(q[0]))) + HAT.ease, rz = (z1 - z0) / 2 + HAT.ease;
  const out = Math.max(...pts.map((q) => Math.hypot(q[0] / rx, (q[2] - cz) / rz)));
  if (out > 1) { rx *= out; rz *= out; } // (an ellipse round them all, not just their box)
  rx += 0.004; rz += 0.004;
  const crownTop = HAT.brim + HAT.height, HEAD = [[joint('head'), 1]];
  const N = 96, ell = (th, grow, k = 1) => [Math.sin(th) * (rx * k + grow), Math.cos(th) * (rz * k + grow) + cz];
  // Its outline, as (grow out from the crown's ellipse, height[, shrink]): up the crown's side, round its top edge, across its top; then the brim.
  const crown = [[0, HAT.brim - 0.004], [0.004, crownTop - 0.03], [-0.006, crownTop - 0.004], [-0.03, crownTop], [0, crownTop, 0.5], [0, crownTop, 0]];
  const brim = [[-0.004, HAT.brim - HAT.thick], [HAT.width - 0.01, HAT.brim - HAT.thick], [HAT.width, HAT.brim - HAT.thick / 2], [HAT.width - 0.01, HAT.brim], [0, HAT.brim + 0.002]];
  for (const prof of [crown, brim]) {
    const ids = Array.from({ length: N + 1 }, (_, j) => prof.map(([gr, y, k]) => { const th = (2 * Math.PI * j) / N, [x, z] = ell(th, gr, k); return hat.add(tiltHat([x, y, z]), [0.5, 0.5], HEAD); }));
    for (let j = 0; j < N; j++) for (let s = 0; s + 1 < prof.length; s++) {
      const th = (2 * Math.PI * (j + 0.5)) / N, side = [Math.sin(th), 0, Math.cos(th)], up = prof[s + 1][1] === prof[s][1];
      const o = prof === crown ? (up ? [0, 1, 0] : side) : s === 0 ? [0, -1, 0] : s === 3 ? [0, 1, 0] : side;
      hat.quad(ids[j][s], ids[j + 1][s], ids[j + 1][s + 1], ids[j][s + 1], o);
    }
  }
  console.log(`  hat: crown ${(2 * rx).toFixed(3)} by ${(2 * rz).toFixed(3)}, ${HAT.brim.toFixed(2)} to ${crownTop.toFixed(3)}; brim ${HAT.width}`);
}

// ---- Her right hand: her left, mirrored (her own right is gloved).
const mirrorJoint = (j) => joint(jointName(g, j).replace(/L$/, 'R'));
const rightHand = subPrim(sk, tris(...handL), mirrorJoint, (p) => [-p[0], p[1], p[2]]);
for (let v = 0; v < rightHand.N.length; v += 3) rightHand.N[v] = -rightHand.N[v];
for (let t = 0; t < rightHand.I.length; t += 3) [rightHand.I[t + 1], rightHand.I[t + 2]] = [rightHand.I[t + 2], rightHand.I[t + 1]];

// ---- Her sandals, as they are (they join her legs to her feet), in black leather: the rings and pins on their sides (the part of the
// ---- atlas above its straps': rings, pins and their caps) off.
const sandalTris = [];
{
  let rings = 0;
  for (const p of feetBody) {
    const vs = bodyPc.all.get(p), [y0, y1] = range(body, vs, 1);
    if (Math.max(...vs.map((v) => body.UV[v * 2 + 1])) < 92 / 1024) { rings++; continue; }
    if (vs.length <= 5 && y0 > 0.27 && y1 < 0.39) continue; // (the tabs on the ankle strap the rings hung from)
    sandalTris.push(...trisOf(body, bodyPc, new Set([p])));
  }
  if (rings !== 24) throw new Error(`expected her sandals' four rings in 24 pieces (rings, pins, caps), found ${rings}`);
}

// ---- The primitives.
const keepSkin = [];
for (let t = 0; t < sk.I.length; t += 3) { const p = skPc.of[sk.I[t]]; if (!handR.has(p) && p !== yoke) keepSkin.push(t); }
const white = W.material('blouse', [240, 238, 232]);
const tooth = W.material('check', [255, 255, 255], check());
const hairMat = W.material('hair', [255, 255, 255], hairStreaks());
const hatMat = W.material('hat', [26, 24, 25]);
const blouseTorso = merge(subPrim(body, topTris), subPrim(sk, tris(yoke)));
const newPrims = [
  W.primOf(merge(subPrim(sk, keepSkin), rightHand), prims[SKIN].material),
  // (Her shorts are her body there, no skin under them, so they stay: plain, the check's dark brown, as a lining under the dress would
  // be. Not her gym shorts' bright blue, which showed if the skirt, swinging as she ran, came in past them for a moment.)
  W.primOf(subPrim(body, shortsTris), W.material('lining', [52, 36, 30])),
  W.primOf(merge(blouseTorso, blouse.data()), white),
  W.primOf(cloth.data(), tooth),
  W.primOf(hair.data(), hairMat),
  W.primOf(hat.data(), hatMat),
];
newPrims.push(W.primOf(subPrim(body, sandalTris), W.material('sandals', [30, 25, 24])));
g.meshes[0].primitives = prims.filter((_, k) => k !== BODY && k !== SKIN && k !== HAIR).concat(newPrims);
skin.inverseBindMatrices = W.addAccessor(ibm, 'MAT4', 5126);
W.save(out);
const count = (d) => d.I.length / 3;
console.log(`  skirt: on her hips down to ${hipsFull.toFixed(2)}, where they're fullest`);
console.log(`${out}: bodice, straps and skirt ${count(cloth.data())} triangles (${chains.length} chains, hem at ${SKIRT.hem}); blouse ${count(blouse.data())} + her top; hair ${count(hair.data())}; hat ${count(hat.data())}`);
