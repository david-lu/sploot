#!/usr/bin/env node
/**
 * Build Fey for Monet and Soar. Her six original hair chains carry the swept
 * fringe and face-framing locks. Seven additional chains carry the long waves
 * down her back. A fitted inner shell closes the gaps in the original
 * head mesh when the hair lifts away.
 *
 * Her clothes carry simple pencil marks on flax, leather and dark cloth.
 * The second source supplies bare feet, fitted and tinted to match her skin.
 * Soar adds the moving shawl at runtime in soar/src/shawl.ts.
 *
 *   node scripts/make-fey.mjs <base.glb> <feet.glb> public/characters/fey.glb
 */
import { loadGlb, readPrim, pieces, subPrim, normals, glbWriter, pngEncode, pngDecode, rayHits, read } from './glb-lib.mjs';
import { gliderFace } from './glider-face.mjs';

const [src, feetSrc, out] = process.argv.slice(2);
if (!src || !feetSrc || !out) {
  console.error('usage: node scripts/make-fey.mjs <base.glb> <feet.glb> <out.glb>');
  process.exit(1);
}
const [g, bin] = loadGlb(src);
g.meshes[0].name = 'Fey';
g.nodes.find(n => n.mesh === 0).name = 'Fey';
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


// ---- The hair chains, moved to lie along the new hair: each from inside her head (its root, pinned to her head) out to where the hair it
// ---- carries ends, its joints evenly along it. (Translations only, as the rest of her: each a step from the one above.)
const CHAINS = {
  hair_HairA: [[0, 4.3, 0.02], [0, 3.99, 0.36]], // (the fringe)
  hair_HairB: [[0, 4.22, -0.3], [0, 3.36, -0.43]], // (the back, to her shoulders)
  hair_LHairA: [[0.29, 4.18, 0.06], [0.35, 3.43, 0.15]], // (in front of her ears, to her collar)
  hair_RHairA: [[-0.29, 4.18, 0.06], [-0.35, 3.43, 0.15]],
  hair_LHairB: [[0.29, 4.18, -0.24], [0.39, 3.41, -0.3]], // (behind her ears)
  hair_RHairB: [[-0.29, 4.18, -0.24], [-0.39, 3.41, -0.3]],
};
const chainJoints = (c) => [`${c}1`, `${c}2`, `${c}3`, `${c}3_end`];
const ibmAll = Float32Array.from(read(g, bin, skin.inverseBindMatrices));
for (const [c, [a, b]] of Object.entries(CHAINS)) {
  chainJoints(c).forEach((name, k) => {
    const n = node(name), want = [0, 1, 2].map((q) => lerp(a[q], b[q], k / 3)), pw = worldAt(parentOf.get(n));
    g.nodes[n].translation = want.map((x, q) => x - pw[q]);
    const j = joint(name);
    ibmAll.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -want[0], -want[1], -want[2], 1], j * 16);
  });
}
// (Round her head: each chain's angle from her front, about her head's middle.)
const ZH0 = -0.1;
const chainList = Object.entries(CHAINS).map(([c, [a, b]]) => ({ c, a, b, phi: Math.atan2(b[0], b[2] - ZH0), ids: chainJoints(c).map(joint) })).sort((p, q) => p.phi - q.phi);
/** A hair vertex's weights: the two chains either side of it round her head (by angle), each by how far along that chain it is (its
 *  joints either side of there; none near the root: that part's on her head), and the rest on her head. */
function chainWeights(p) {
  const phi = Math.atan2(p[0], p[2] - ZH0), n = chainList.length, TAU = 2 * Math.PI;
  let k = n - 1; for (let q = 0; q < n; q++) if (chainList[q].phi <= phi) k = q;
  const c0 = chainList[k], c1 = chainList[(k + 1) % n];
  const span = (((c1.phi - c0.phi) % TAU) + TAU) % TAU || TAU, f = ((((phi - c0.phi) % TAU) + TAU) % TAU) / span;
  const out = []; let head = 1;
  for (const [ch, w] of [[c0, 1 - smooth(0, 1, f)], [c1, smooth(0, 1, f)]]) {
    const ab = sub(ch.b, ch.a), t = Math.min(1, Math.max(0, dot(sub(p, ch.a), ab) / dot(ab, ab)));
    // Hold the part and brow in place and let the ends fan out.
    const s = 0.85 * smooth(0.12, 0.75, t) * smooth(4.06, 3.52, p[1]) * w;
    if (s <= 0) continue;
    const u = t * 3, bi = Math.min(2, Math.floor(u)), fr = u - bi;
    out.push([ch.ids[bi], s * (1 - fr)], [ch.ids[bi + 1], s * fr]);
    head -= s;
  }
  out.push([joint('head'), head]);
  return out;
}

// Seven long sections at the back, each free to bend at eight joints.
// Scale the hanging length of the mesh and its rig together below the crown.
const backRootY = 3.94;
const backHairY = y => y < backRootY ? lerp(backRootY, y, 0.49) : y;
const longHair = [];
const bind = Array.from(ibmAll);
for (let i = -3; i <= 3; i++) {
  const side = i / 3, chain = [];
  let parent = node('head');
  for (let j = 0; j <= 8; j++) {
    const u = j / 8;
    const pos = [side * lerp(0.206, 0.22, u), lerp(backRootY, backHairY(2.18 + 0.188 * side ** 2), u),
      lerp(-0.351 + 0.081 * side ** 2, -0.36, smooth(0, 0.49, u))];
    const id = g.nodes.length;
    g.nodes.push({ name: 'hair_Long' + (i + 3) + '_' + (j === 8 ? 'end' : j), translation: sub(pos, worldAt(parent)) });
    (g.nodes[parent].children ??= []).push(id);
    parentOf.set(id, parent);
    chain.push({ pos, joint: skin.joints.length });
    skin.joints.push(id);
    bind.push(1,0,0,0, 0,1,0,0, 0,0,1,0, -pos[0],-pos[1],-pos[2],1);
    parent = id;
  }
  longHair.push(chain);
}

// ---- Her pieces.
const prims = g.meshes[0].primitives;
const primOf = (name) => { const k = prims.findIndex((p) => g.materials[p.material]?.name === name); if (k < 0) throw new Error(`no ${name} primitive`); return k; };
const BODY = primOf('body'), SKIN = primOf('body_skin'), FACE = primOf('face');
const body = readPrim(g, bin, prims[BODY]), sk = readPrim(g, bin, prims[SKIN]), face = readPrim(g, bin, prims[FACE]);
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
  for (const d of ds) {
    const base = o.P.length / 3;
    for (const k of ['P', 'N', 'UV', 'J', 'W']) for (const value of d[k]) o[k].push(value);
    for (const i of d.I) o.I.push(i + base);
  }
  return { P: Float32Array.from(o.P), N: Float32Array.from(o.N), UV: Float32Array.from(o.UV), J: Uint16Array.from(o.J), W: Float32Array.from(o.W), I: Uint32Array.from(o.I) };
}

// Paint from roots to ends. Each lock gets an off-centre plane of
// shadow, a broken sweep of chalk and a few fine graphite strokes.
// The darker top strip covers the scalp seen between moving sections.
const hairStrips = 6;
// Both temples sweep back into the nape. Use the whole width of the atlas
// here so the strokes continue behind the ears without a seam at each lock.
function roots(u, v, grit) {
  const side = 1 - Math.abs(2 * u - 1);
  const sweep = smooth(0.31, 0.92, v);
  const curve = side * 8 - 2.35 * sweep + 0.27 * Math.sin(11 * v + 7 * side);
  const f = curve + 0.055 * Math.sin(2.3 * curve + 15 * v) + 0.008 * grit;
  const arc = f - Math.floor(f);
  const light = smooth(0.12, 0.2, arc) * smooth(1, 0.38, arc);
  const edge = smooth(0.095, 0.02, Math.min(arc, 1 - arc));
  const stroke = Math.sin(43 * f + 3 * v) + 0.55 * Math.sin(91 * f - 6 * v);
  const chalk = smooth(0.92, 1.4, stroke) * smooth(0.32, 0.55, v) * smooth(0.97, 0.7, v);
  return 142 + 31 * light - 24 * edge + 5 * stroke + 27 * chalk + 4 * grit - 38 * smooth(0.64, 1, v);
}

function hairColour() {
  const strip = 176, width = strip * hairStrips, height = 704;
  const px = new Uint8Array(width * height * 3);
  for (let x = 0; x < width; x++) {
    const phase = Math.floor(x / strip) * 2.39;
    const u = (x % strip + 0.5) / strip;
    for (let y = 0; y < height; y++) {
      const t = (y / height - 0.22) / 0.76;
      const grit = Math.sin(x * 171.4 + y * 53.1) * 43758.54 % 1;
      const f = u + 0.043 * Math.sin(5 * t + phase + u * 2) + 0.004 * Math.sin(12 * t - phase + u * 34);
      const edge = Math.min(u, 1 - u);
      const cut = 0.22 + 0.1 * Math.sin(7 * t + phase) + 0.025 * Math.sin(14 * t);
      const stroke = Math.sin(f * 66 + phase) + 0.6 * Math.sin(f * 180 + 2 * phase);
      const shade = smooth(cut - 0.02, cut, f + 0.014 * stroke + 0.006 * grit);
      const flick = t + 0.11 * f + 0.03 * stroke + 0.015 * grit;
      const chalk = smooth(0.28, 0.32, flick) * smooth(0.48, 0.43, flick);
      let value = 162 + 41 * shade + 34 * chalk + 4 * stroke + 5 * grit;
      value -= 42 * smooth(0.21, 0.03, edge) + 32 * smooth(0.21, 0, t);
      // Broken, overlapping strokes with a pointed exit. Warm white
      // along the lit edge and a thin darker mark in the same direction.
      for (let k = 0; k < 11; k++) {
        const a = phase + 2.17 * k;
        const d = (t - 0.5 - 0.29 * Math.sin(a)) / (0.32 + 0.15 * Math.cos(a));
        if (Math.abs(d) >= 1) continue;
        const pressure = 1 - d * d;
        const path = 0.055 + 0.087 * k + 0.06 * Math.sin(3 * d + a) + 0.0015 * grit;
        const w = (k % 3 === 0 ? 0.022 : 0.01) * pressure;
        const pencil = smooth(w + 0.004, w * 0.38, Math.abs(f - path));
        value += (k % 3 === 0 ? 54 : -88) * pencil * pressure;
      }
      if (t < 0) value = roots((x + 0.5) / width, y / (0.22 * height), grit);
      const i = 3 * (y * width + x);
      px[i] = Math.max(30, Math.min(255, value - 6));
      px[i + 1] = Math.max(33, Math.min(255, value + 1));
      px[i + 2] = Math.max(41, Math.min(255, value + 9));
    }
  }
  return pngEncode(width, height, 3, px);
}

// ---- Textures.
// Raw flax, smoked leather and graphite. The lines vary in width and
// pressure and drift a little off the fold like a second pencil stroke.
const ink = [45, 38, 34], graphite = [59, 58, 55], stone = [127, 116, 95];
const clay = [129, 72, 52], madder = [83, 48, 42], hide = [93, 68, 51];
const flax = [206, 184, 147], sand = [173, 149, 114], slate = [66, 70, 69];
const shade = (rgb, k) => rgb.map((c) => Math.min(255, c * k));
const fract = (x) => x - Math.floor(x);

function fabric(draw, width = 1024, height = 256) {
  const pixels = new Uint8Array(3 * width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width, v = (y + 0.5) / height;
    const drift = 0.002 * Math.sin(31.4 * u) + 0.0017 * Math.sin(75.4 * u + v);
    const rgb = draw(u, v + drift + 0.001 * Math.sin(17 * x + 2 * y));
    const thread = 0.987 + 0.013 * ((x + (y >> 1)) % 2) + 0.014 * Math.cos(2.71 * y + Math.sin(29 * u));
    for (let j = 0; j < 3; j++) pixels[(y * width + x) * 3 + j] = Math.min(255, Math.round(thread * rgb[j]));
  }
  return pngEncode(width, height, 3, pixels);
}

// Open lozenges drawn with a dark stroke and a shorter light return.
function feather(x, y, ground, trim) {
  const a = Math.abs(fract(x) - 0.5) * 2, b = Math.abs(y - 0.5) * 2;
  const d = a + 0.85 * b + 0.024 * Math.sin(29 * x);
  if (b > 0.87) return ink;
  if (Math.abs(d - 0.6) < 0.057 && y > 0.36) return trim;
  if (Math.abs(d - 0.68) < 0.08) return ink;
  if (b > 0.76 && a < 0.86) return trim;
  return ground;
}

function tunic(u, v) {
  if (v > 0.976) return ink;
  if (v > 0.925) return sand;
  if (v > 0.787) return feather(5 * u, (v - 0.787) / 0.138, stone, flax);
  return shade(sand, 0.96 + 0.04 * Math.sin(57 * u + 2 * v));
}

function breeches(u, v) {
  const edge = Math.abs(u - 0.5) - 0.05 - 0.08 * (1 - v);
  if (v > 0.978 || Math.abs(v - 0.858) < 0.012) return ink;
  if (Math.abs(v - 0.939) < 0.009) return sand;
  if (Math.abs(v - 0.91 - 0.005 * Math.sin(72 * u)) < 0.006 && fract(u * 9) < 0.62) return stone;
  if (Math.abs(edge) < 0.006) return ink;
  if (edge < 0) return graphite;
  if (edge < 0.013 && fract(17 * v) < 0.58) return stone;
  return shade(slate, 0.94 + 0.055 * Math.cos(37 * u + 2 * Math.sin(4 * v)));
}

function waist(u, v) {
  const d = Math.min(v, 1 - v);
  if (d < 0.058) return ink;
  if (d < 0.13) return madder;
  if (d < 0.165) return sand;
  const line = fract(u + 0.56 * Math.abs(v - 0.5));
  if (line < 0.032) return madder;
  if (line < 0.06 && v > 0.37) return sand;
  return shade(clay, 0.84 + 0.32 * d);
}

function bracer(u, v) {
  const d = Math.min(v, 1 - v), strap = fract(u * 2 - 2.8 * v);
  if (d < 0.045 || d > 0.096 && d < 0.122 || strap < 0.059) return ink;
  if (d < 0.066 || strap < 0.087 && fract(38 * u) < 0.61) return sand;
  return shade(hide, 0.94 + 0.14 * strap);
}

function puttee(u, v) {
  const d = Math.min(v, 1 - v);
  if (d < 0.013) return ink;
  if (d < 0.068) return feather(5 * u + 0.5, (d - 0.013) / 0.055, stone, sand);
  const turn = fract(11 * v + u);
  return shade(flax, 0.77 + 0.22 * smooth(0, 0.42, turn));
}

// Map each leg around its own centre. Unwrap the inside seam per face
// so the woven border never runs backwards across the back of a thigh.
function wrapUV(d, y0, y1, legs = false) {
  const out = mesh();
  for (let i = 0; i < d.I.length; i += 3) {
    const vs = [...d.I.slice(i, i + 3)];
    const side = vs.reduce((s, v) => s + d.P[v * 3], 0) < 0 ? -1 : 1;
    const us = vs.map((v) => {
      const x = d.P[v * 3], z = d.P[v * 3 + 2] - 0.03;
      if (!legs) return Math.atan2(Math.abs(x), z) / Math.PI;
      return fract(0.25 + Math.atan2(side * x - 0.202, z) / (2 * Math.PI));
    });
    const seam = legs && Math.max(...us) - Math.min(...us) > 0.5;
    const ids = vs.map((v, k) => {
      const p = Array.from(d.P.slice(v * 3, v * 3 + 3));
      const weights = [0, 1, 2, 3].map((j) => [d.J[v * 4 + j], d.W[v * 4 + j]]);
      return out.add(p, [us[k] + (seam && us[k] < 0.5 ? 1 : 0), (y1 - p[1]) / (y1 - y0)], weights);
    });
    out.tri(...ids, Array.from(d.N.slice(vs[0] * 3, vs[0] * 3 + 3)));
  }
  return out.data();
}

/** Her skin's texture, the printed logo on her right upper arm painted out: that patch taken from her left arm's, its mirror in the atlas. */
function skinTexture() {
  const im = g.images[g.textures[g.materials[prims[SKIN].material].pbrMetallicRoughness.baseColorTexture.index].source], bv = g.bufferViews[im.bufferView];
  const { W: Wd, H, ch, px } = pngDecode(Buffer.from(bin.buffer, bin.byteOffset + (bv.byteOffset ?? 0), bv.byteLength));
  for (let y = 626; y <= 714; y++) for (let x = 148; x <= 214; x++) for (let k = 0; k < ch; k++) px[(y * Wd + x) * ch + k] = px[(y * Wd + (Wd - 1 - x)) * ch + k];
  return pngEncode(Wd, H, ch, px);
}

// ---- A tube round a limb: along an axis (a function of s, 0..1, giving its middle and two directions across it), each ring kept
// ---- `clear` off the limb's surface (rays cast out from the axis), ridged by `ridge(s, th)`; outside and in, and its ends closed.
function tube(m, set, weights, axis, s0, s1, ROWS, COLS, clear, thick, ridge = () => 0, uvScale = [1, 1]) {
  // (Where a ray finds no limb (a gap in its mesh), as the ring before found it there.)
  const seen = new Map();
  const ring = (s, inset) => Array.from({ length: COLS + 1 }, (_, j) => {
    const th = (2 * Math.PI * j) / COLS, [c, e1, e2] = axis(s), d = add3(scale(e1, Math.cos(th)), scale(e2, Math.sin(th)));
    const hit = far(set, c, d, 0.4), key = `${inset}:${j}`, base = hit || seen.get(key) || 0.08; seen.set(key, base);
    const r = base + clear + ridge(s, th) - inset;
    return m.add(add3(c, scale(d, r)), [(j / COLS) * uvScale[0], (s - s0) / (s1 - s0) * uvScale[1]], weights(add3(c, scale(d, r - clear - ridge(s, th) + inset))));
  });
  const layers = [0, thick].map((inset) => Array.from({ length: ROWS + 1 }, (_, i) => ring(lerp(s0, s1, i / ROWS), inset)));
  const outFrom = (inward) => (q) => { const s = s0, [c] = axis(lerp(s0, s1, 0.5)); const [cc, e1, e2] = axis(lerp(s0, s1, 0.5)); const v = sub(q, cc), along = unit(cross(e1, e2)); const r = sub(v, scale(along, dot(v, along))); return inward ? scale(r, -1) : r; };
  layers.forEach((L, k) => { for (let i = 0; i < ROWS; i++) for (let j = 0; j < COLS; j++) m.quad(L[i][j], L[i][j + 1], L[i + 1][j + 1], L[i + 1][j], outFrom(k === 1)); });
  const [, e1, e2] = axis(s0), along = unit(cross(e1, e2));
  m.rim(layers[0][0], layers[1][0], scale(along, -1));
  m.rim(layers[0][ROWS], layers[1][ROWS], along);
}

// Fit the bare feet to the sandals' bounds and match weights by joint name.
// Join the meshes above the ankle, under the shin wraps.
const CUT = 0.84, LEGEND = 0.86;
const [gb, binB] = loadGlb(feetSrc);
const bPrims = gb.meshes[0].primitives, bSkinPrim = bPrims.find((q) => gb.materials[q.material].name === 'body_skin');
const bSk = readPrim(gb, binB, bSkinPrim);
const bNode = (n) => gb.nodes.findIndex((x) => x.name === n), bParent = new Map();
gb.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => bParent.set(c, i)));
const bAt = (n) => { const p = [0, 0, 0]; for (let x = bNode(n); x !== undefined; x = bParent.get(x)) (gb.nodes[x].translation ?? [0, 0, 0]).forEach((t, k) => (p[k] += t)); return p; };
const bJointName = (j) => gb.nodes[gb.skins[0].joints[j]].name;
const sandalBox = (side) => { const vs = [...feetBody].flatMap((q) => bodyPc.all.get(q)).filter((v) => Math.sign(body.P[v * 3]) === (side === 'L' ? 1 : -1)); return [0, 1, 2].map((k) => range(body, vs, k)); };
const bareFeet = [];
for (const side of ['L', 'R']) {
  const sg = side === 'L' ? 1 : -1;
  const yCutB = lerp(bAt('lowerLeg' + side)[1], bAt('foot' + side)[1], CUT), yCutN = lerp(at('lowerLeg' + side)[1], at('foot' + side)[1], CUT);
  // Compare the foot and sandal bounds, side to side and front to back.
  const fvs = []; for (let v = 0; v < bSk.P.length / 3; v++) if (Math.sign(bSk.P[v * 3]) === sg && bSk.P[v * 3 + 1] < 0.12) fvs.push(v);
  const bx = range(bSk, fvs, 0), bz = range(bSk, fvs, 2), [nx, , nz] = sandalBox(side);
  const sx = (nx[1] - nx[0]) / (bx[1] - bx[0]) * 0.94, sz = (nz[1] - nz[0]) / (bz[1] - bz[0]) * 0.97, sy = yCutN / yCutB;
  const cbx = (bx[0] + bx[1]) / 2, cbz = (bz[0] + bz[1]) / 2, cnx = (nx[0] + nx[1]) / 2, cnz = (nz[0] + nz[1]) / 2;
  // (Up her shin, the foot's shape eases from the foot's box to her leg's own middle.)
  const legX = at('lowerLeg' + side)[0], legZ = at('lowerLeg' + side)[2], bLegX = bAt('lowerLeg' + side)[0], bLegZ = bAt('lowerLeg' + side)[2];
  const move = ([x, y, z]) => {
    const up = smooth(0.12, 0.3, y);
    return [lerp(cnx + (x - cbx) * sx, legX + (x - bLegX) * sx, up), y * sy, lerp(cnz + (z - cbz) * sz, legZ + (z - bLegZ) * sz, up)];
  };
  const keep = []; for (let t = 0; t < bSk.I.length; t += 3) if ([0, 1, 2].every((c) => Math.sign(bSk.P[bSk.I[t + c] * 3]) === sg && bSk.P[bSk.I[t + c] * 3 + 1] < yCutB)) keep.push(t);
  bareFeet.push(subPrim(bSk, keep, (j) => joint(bJointName(j)), move));
}
/** Tint each channel by the ratio of the two legs' average colours. */
function feetTexture() {
  const img = (gl, bn, prim) => { const im = gl.images[gl.textures[gl.materials[prim.material].pbrMetallicRoughness.baseColorTexture.index].source], bv = gl.bufferViews[im.bufferView]; return pngDecode(Buffer.from(bn.buffer, bn.byteOffset + (bv.byteOffset ?? 0), bv.byteLength)); };
  const mean = (d, tex, test) => { const m = [0, 0, 0]; let n = 0; for (let v = 0; v < d.P.length / 3; v++) if (test(v)) { const x = Math.min(tex.W - 1, Math.floor(d.UV[v * 2] * tex.W)), y = Math.min(tex.H - 1, Math.floor(d.UV[v * 2 + 1] * tex.H)); for (let k = 0; k < 3; k++) m[k] += tex.px[(y * tex.W + x) * tex.ch + k]; n++; } return m.map((c) => c / n); };
  const nT = img(g, bin, prims[SKIN]), bT = img(gb, binB, bSkinPrim);
  const legsN = new Set([...legs].flatMap((q) => skPc.all.get(q)));
  const mN = mean(sk, nT, (v) => legsN.has(v) && sk.P[v * 3 + 1] > 0.6 && sk.P[v * 3 + 1] < 1.2), mB = mean(bSk, bT, (v) => bSk.P[v * 3 + 1] > 0.6 && bSk.P[v * 3 + 1] < 1.2 && Math.abs(bSk.P[v * 3]) < 0.5);
  const ratio = mN.map((c, k) => Math.min(1.4, c / mB[k]));
  const px = new Uint8Array(bT.W * bT.H * 3);
  for (let i = 0; i < bT.W * bT.H; i++) for (let k = 0; k < 3; k++) px[i * 3 + k] = Math.min(255, Math.round(bT.px[i * bT.ch + k] * ratio[k]));
  console.log(`  bare feet: skin x ${ratio.map((r) => r.toFixed(2)).join(' ')}`);
  return pngEncode(bT.W, bT.H, 3, px);
}

const brass = mesh(), stones = mesh(), fringe = mesh();
const leather = mesh(), wraps = mesh(), sash = mesh(), bands = mesh(), cord = mesh(), toggle = mesh();
// The forearm guards: along her forearm from a little above her wrist two thirds of the way up to her elbow.
for (const side of ['L', 'R']) {
  const E = at('lowerArm' + side), H = at('hand' + side), along = unit(sub(H, E));
  const e1 = unit(cross(along, [0, 0, 1])), e2 = cross(along, e1);
  const axis = (s) => [add3(E, scale(sub(H, E), s)), e1, e2];
  const set = castSet([[sk, tris(arm[side])]]), w = weigher([[sk, skPc.all.get(arm[side])]]);
  tube(leather, set, w, axis, 0.34, 0.94, 32, 40, 0.01, 0.008, (s, th) => {
    const t = (s - 0.34) / 0.6, edge = Math.min(t, 1 - t);
    return 0.005 + (edge < 0.18 ? 0.01 : 0.005 * fract(th / Math.PI - 2.8 * t));
  });
}
// Woven bands round her upper arms, a hand below her shoulders.
for (const side of ['L', 'R']) {
  const S = at('upperArm' + side), E = at('lowerArm' + side), along = unit(sub(E, S));
  const e1 = unit(cross(along, [0, 0, 1])), e2 = cross(along, e1);
  const axis = (s) => [add3(S, scale(sub(E, S), s)), e1, e2];
  const set = castSet([[sk, tris(arm[side])]]), w = weigher([[sk, skPc.all.get(arm[side])]]);
  tube(bands, set, w, axis, 0.36, 0.47, 6, 40, 0.006, 0.006, () => 0, [1, 1]);
}
// A horn toggle on a low cord. Keep its inlay attached as the neck bends.
let pin, neckWeight;
{
  const set = castSet([[sk, tris(neck, yoke)]]), w = weigher([[sk, skPc.all.get(neck)]]), Y = 3.43, ZN = -0.05, COLS = 48, SEG = 8, T = 0.009;
  const rN = Array.from({ length: COLS + 1 }, (_, j) => { const th = (2 * Math.PI * j) / COLS, d = [Math.sin(th), 0, Math.cos(th)]; let m = 0; for (let y = Y - 0.04; y <= Y + 0.04; y += 0.01) m = Math.max(m, far(set, [0, y, ZN], d, 0.4)); return m + T + 0.004; });
  // (Dipping a little at the front.)
  const cen = (j) => { const th = (2 * Math.PI * j) / COLS; return [Math.sin(th) * rN[j], Y - 0.05 * Math.max(0, Math.cos(th)) ** 3, ZN + Math.cos(th) * rN[j]]; };
  const rings = Array.from({ length: COLS + 1 }, (_, j) => { const c = cen(j), tan = unit(sub(cen((j + 1) % COLS), cen((j + COLS - 1) % COLS))), a = [0, 1, 0], b = unit(cross(tan, a)), a2 = cross(b, tan); return Array.from({ length: SEG }, (_, k) => { const al = (2 * Math.PI * k) / SEG; return cord.add(add3(c, add3(scale(a2, Math.cos(al) * T), scale(b, Math.sin(al) * T))), [0.5, 0.5], w(c)); }); });
  for (let j = 0; j < COLS; j++) for (let k = 0; k < SEG; k++) { const mid = cen(j); cord.quad(rings[j][k], rings[j][(k + 1) % SEG], rings[j + 1][(k + 1) % SEG], rings[j + 1][k], (q) => sub(q, cen(j))); }
  // The toggle: a short horn bar across her throat.
  const c = add3(cen(0), [0, -0.012, 0.018]), L = 0.075, R0 = 0.016, K = 16;
  pin = add3(c, [0, 0, R0]);
  neckWeight = w(cen(0));
  const ids = [];
  for (let a = 0; a <= 8; a++) { ids.push([]); for (let k = 0; k <= K; k++) { const x = (a / 8 - 0.5) * L, r = R0 * Math.sqrt(Math.max(0.05, 1 - (2 * a / 8 - 1) ** 6)), al = (2 * Math.PI * k) / K; ids[a].push(toggle.add([c[0] + x, c[1] + Math.cos(al) * r, c[2] + Math.sin(al) * r], [0.5, 0.5], neckWeight)); } }
  for (let a = 0; a < 8; a++) for (let k = 0; k < K; k++) toggle.quad(ids[a][k], ids[a][k + 1], ids[a + 1][k + 1], ids[a + 1][k], (q) => [0, q[1] - c[1], q[2] - c[2]]);
}
// The shin wraps: cloth wound round each shin from her ankle to under her knee, a ridge where each turn laps over the last.
for (const leg of legs) {
  const vs = skPc.all.get(leg), side = range(sk, vs, 0)[0] > 0 ? 'L' : 'R', K = at('lowerLeg' + side), F = at('foot' + side);
  const along = unit(sub(F, K)), e1 = [1, 0, 0], e2 = unit(cross(along, e1));
  const axis = (s) => [add3(K, scale(sub(F, K), s)), e1, e2];
  // Fit the wrap over the leg and the new ankle.
  const foot = bareFeet[side === 'L' ? 0 : 1];
  const set = castSet([[sk, tris(leg)], [foot, Array.from({ length: foot.I.length / 3 }, (_, k) => k * 3)]]), w = weigher([[sk, vs]]);
  const TURN = 0.8 / 11;
  // (Flat at its two ends, tucked in, so no lap's step shows at an edge.)
  const ridge = (s, th) => { const u = ((s - 0.12) / TURN + th / (2 * Math.PI)) % 1; return 0.009 * smooth(0, 0.18, u) * (1 - smooth(0.6, 1, u)) * smooth(0.12, 0.17, s) * (1 - smooth(0.87, 0.92, s)); };
  tube(wraps, set, w, axis, 0.12, 0.92, 76, 40, 0.008, 0.007, ridge);
}
// The sash: a band round the top of her shorts.
{
  const shortsVs = [...shorts].flatMap((p) => bodyPc.all.get(p)), top = Math.max(...shortsVs.map((v) => body.P[v * 3 + 1]));
  const set = castSet([[body, shortsTris], [sk, tris(middle)]]), w = weigher([[body, shortsVs], [sk, skPc.all.get(middle)]]);
  const y0 = top - 0.112, y1 = top + 0.024, ZS = 0.0;
  const axis = (s) => [[0, lerp(y1, y0, s), ZS], [0, 0, 1], [1, 0, 0]];
  // Ease the wrap in at the waist but bridge small gaps between the panels.
  const COLS = 72, rmax = Array.from({ length: COLS + 1 }, (_, j) => { const th = (2 * Math.PI * j) / COLS, d = [Math.sin(th), 0, Math.cos(th)]; let m = 0; for (let y = y0; y <= y1 + 1e-9; y += 0.01) m = Math.max(m, far(set, [0, y, ZS], d, 0.6)); return m; });
  const rows = [0, 0.055, 0.15, 0.25, 0.5, 0.72, 0.85, 0.945, 1];
  const L = [0, 0.01].map((inset) => rows.map((s) => Array.from({ length: COLS + 1 }, (_, j) => {
    const th = 2 * Math.PI * j / COLS, d = [Math.sin(th), 0, Math.cos(th)];
    const y = lerp(y1, y0, s) - 0.018 * Math.sin(th + 0.34);
    const waist = far(set, [0, y, ZS], d, 0.6) || rmax[j];
    const pleat = 0.004 * Math.sin(Math.PI * s) + 0.004 * Math.sin(5 * Math.PI * s) ** 2;
    const r = lerp(waist, rmax[j], 0.12) + 0.012 + pleat - inset;
    return sash.add([d[0] * r, y, ZS + d[2] * r], [(j / COLS) * 12, s], w([d[0] * waist, y, ZS + d[2] * waist]));
  })));
  L.forEach((rs, k) => { for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < COLS; j++) sash.quad(rs[i][j], rs[i][j + 1], rs[i + 1][j + 1], rs[i + 1][j], (q) => (k ? [-q[0], 0, -(q[2] - ZS)] : [q[0], 0, q[2] - ZS])); });
  sash.rim(L[0][0], L[1][0], [0, 1, 0]);
  sash.rim(L[0][rows.length - 1], L[1][rows.length - 1], [0, -1, 0]);
  // A lenticular clasp and polished turquoise inlay. The smaller studs
  // share the same skin weights as the weave beneath them.
  function stud(part, centre, radii, weights, sides) {
    const [rx, ry, rz] = radii;
    part.grid(sides, 6, (i, j) => {
      const a = 2 * Math.PI * i / sides, b = Math.PI * (j / 6 - 0.5);
      const p = [rx * Math.cos(a) * Math.cos(b), ry * Math.sin(a) * Math.cos(b), rz * Math.sin(b)];
      return [add3(centre, p), [i / sides, j / 6], weights];
    }, (p) => sub(p, centre));
  }
  // A smaller matching setting on the horn toggle, just above the collar.
  stud(brass, pin, [0.027,0.026,0.01], neckWeight, 8);
  stud(stones, add3(pin, [0,0,0.009]), [0.016,0.018,0.008], neckWeight, 8);
  const y = (y0 + y1) / 2 - 0.007, z = rmax[0] + 0.023, buckle = w([0, y, z]);
  stud(brass, [0,y,z], [0.093,0.081,0.023], buckle, 8);
  stud(stones, [0,y,z + 0.017], [0.056,0.053,0.018], buckle, 8);
  stud(brass, [0,y,z + 0.034], [0.018,0.028,0.007], buckle, 4);
  for (let i = -7; i <= 7; i++) {
    if (Math.abs(i) < 2) continue;
    const th = 2 * Math.PI * i / COLS, r = rmax[(COLS + i) % COLS] + 0.012;
    const p = [r * Math.sin(th), y - 0.021 * Math.sin(th), r * Math.cos(th)];
    stud(i % 2 ? stones : brass, p, [0.011,0.014,0.011], w(p), 8);
  }

  // A pair of overlapping pointed ends fall over the left hip. Cast each
  // row onto the shorts so both tabs bend with the thigh.
  const hip = castSet([[body, shortsTris]]), follow = weigher([[body, shortsVs]]);
  for (const layer of [0,1]) {
    fringe.grid(14, 24, (j, i) => {
      const u = j / 14, t = i / 24, a = 0.06 + 0.39 * layer + 0.35 * t + 0.7 * (u - 0.5);
      const y = y0 + 0.025 - t * (0.318 - 0.097 * layer + (0.062 - 0.12 * Math.abs(u - 0.5)) * t ** 5);
      const origin = [0.19, y, 0.03], dir = [Math.sin(a),0,Math.cos(a)];
      const r = far(hip, origin, dir, 0.37);
      const lift = 0.017 + 0.014 * layer + 0.004 * Math.sin(u * 3 * Math.PI) + 0.018 * t ** 4;
      const p = add3(origin, scale(dir, r));
      return [add3(p, scale(dir, lift)), [u,t], follow(p)];
    }, [0.5,0,1]);
  }

  console.log(`  sash: ${y0.toFixed(2)} to ${y1.toFixed(2)}`);
}

// ---- The scalp closes the open back of the face mesh under the swept layers.
// Tuck the tips of the ears against the head beneath the side locks.
for (let i = 0; i < face.P.length; i += 3) {
  const x = face.P[i];
  if (Math.abs(x) > 0.26 && face.P[i + 2] < 0.08) {
    face.P[i] = Math.sign(x) * (0.26 + (Math.abs(x) - 0.26) * 0.32);
  }
}
const HAIRS = { wide: 3.92, side: 3.724, back: 3.678, gap: 0.002, thick: 0.009, edge: 0.4, taper: 0.05, wave: 0.002, waveLen: 0.21, locks: 7, lockDepth: 0.006, tips: 0.028, flip: 0.003 };
// (Its hem at her sides and nape; how far off her head its inside is; how thick it is, and how much of that at its front edges; how far it's
// drawn in under her ears; its waves' depth and length down it; how many locks round her head it falls in, how deep the grooves between them
// are, and how much longer a lock's middle hangs than the groove beside it; how far its ends flip out.)
const faceSet = castSet([[face, Array.from({ length: face.I.length / 3 }, (_, k) => k * 3)]]);
const ZH = -0.1, deg = Math.PI / 180;
const roundFromFront = (phi) => Math.abs(Math.atan2(Math.sin(phi), Math.cos(phi)));
// Where round her head a lock is: its 0..1 across, 0 and 1 the grooves; and how far into the lock's middle (0 at a groove, 1 at its middle;
// round in the groove too, not a crease, which would catch the light in a hard line like a seam).
const lockAt = (phi) => (phi * HAIRS.locks) / (2 * Math.PI);
const lockFull = (phi) => Math.abs(Math.sin(Math.PI * lockAt(phi))) ** 1.2;
// (Each lock ends at a point, its middle longest; the hem at her sides and nape is where the grooves end.)
const hemY = (phi) => lerp(HAIRS.side, HAIRS.back, smooth(100 * deg, 170 * deg, roundFromFront(phi))) + HAIRS.tips * (0.35 - Math.abs(Math.sin(Math.PI * lockAt(phi))) ** 1.5);
// Leave the forehead visible between the two sides of the part.
const openingCurve = curve([[3.66, 64 * deg], [3.83, 61 * deg], [3.98, 48 * deg],
  [4.065, 34 * deg], [4.11, 14 * deg], [4.138, 0]]);
// (Shut outright where it's nearly shut: a sliver of a window at the parting showed her head through it.)
const opening = (y) => { const e = openingCurve(y); return e < 12 * deg ? 0 : e; };
const hair = mesh(), scalp = mesh();
{
  const CAP = 14, HANG = 12, COLS = 156, NR = CAP + HANG;
  // Parameterize the part along the arc of the fringe.
  const TOPY = 4.36;
  const ringY = (i, phi) => (i <= CAP ? HAIRS.wide + (TOPY - HAIRS.wide) * Math.cos(((Math.PI / 2) * i) / CAP) : lerp(HAIRS.wide, hemY(phi), (i - CAP) / HANG));
  const colPhi = (j, i) => { const e = opening(ringY(i, Math.PI)); return e + ((2 * Math.PI - 2 * e) * j) / COLS; };
  const rayOf = (j, i) => {
    const phi = colPhi(j, i);
    if (i <= CAP) { const th = ((Math.PI / 2) * i) / CAP; return [[0, HAIRS.wide, ZH], [Math.sin(th) * Math.sin(phi), Math.cos(th), Math.sin(th) * Math.cos(phi)]]; }
    return [[0, ringY(i, phi), ZH], [Math.sin(phi), 0, Math.cos(phi)]];
  };
  // Use a smooth dome where the original face mask ends, following the
  // forehead wherever it projects beyond the dome.
  const Rin = Array.from({ length: COLS + 1 }, (_, j) =>
    Array.from({ length: CAP + 1 }, (_, i) => {
      const [o, d] = rayOf(j, i);
      const dome = 0.264 + 0.027 * d[1] ** 2 + 0.009 * d[2] ** 2;
      return Math.max(dome, far(faceSet, o, d, 0.6));
    }));
  const head = Rin.map((c) => c.slice());
  // Smooth the envelope over the forehead while keeping it outside the mask.
  const clampJ = (j) => Math.min(COLS, Math.max(0, j)), clampI = (i) => Math.min(CAP, Math.max(0, i));
  for (let j = 0; j <= COLS; j++) for (let i = 1; i <= CAP; i++) { let m = 0; for (let dj = -2; dj <= 2; dj++) for (let di = -1; di <= 1; di++) m = Math.max(m, head[clampJ(j + dj)][clampI(i + di)]); Rin[j][i] = m; }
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
  // Blend the extra room around each ear in gradually from the temple.
  {
    const cj = (j) => Math.min(COLS, Math.max(0, j)), ci = (i) => Math.min(NR, Math.max(CAP + 1, i));
    let P2 = push.map((c, j) => c.map((_, i) => { if (i <= CAP) return 0; let m = 0; for (let dj = -6; dj <= 6; dj++) for (let di = -2; di <= 2; di++) m = Math.max(m, push[cj(j + dj)][ci(i + di)]); return m; }));
    for (let pass = 0; pass < 12; pass++) { const prev = P2; P2 = prev.map((c, j) => c.map((v, i) => (i <= CAP ? 0 : (4 * v + prev[cj(j - 1)][i] + prev[cj(j + 1)][i] + prev[j][ci(i - 1)] + prev[j][ci(i + 1)]) / 8))); }
    for (let j = 0; j <= COLS; j++) for (let i = CAP + 1; i <= NR; i++) Rin[j][i] += Math.max(P2[j][i] * smooth(CAP, CAP + 5, i), push[j][i]);
  }
  // (Where the shell closes round her head (over her fringe and crown) its two edge columns are one seam: the same radius, as smoothing
  // each from one side left them apart, and full thickness, as an edge framing her face is thinned.)
  const shut = (i) => opening(ringY(i, Math.PI)) === 0;
  for (let i = 0; i <= NR; i++) if (shut(i)) { const r = (Rin[0][i] + Rin[COLS][i]) / 2; Rin[0][i] = Rin[COLS][i] = r; }
  const thickAt = (j, i) => HAIRS.thick * (shut(i) ? 1 : HAIRS.edge + (1 - HAIRS.edge) * smooth(0, 9, Math.min(j, COLS - j)));
  const posAt = (j, i, outer) => {
    const [o, d] = rayOf(j, i);
    return add3(o, scale(d, Rin[j][i] + (outer ? thickAt(j, i) : 0)));
  };
  const hairWeights = (p) => chainWeights(p);
  const outward = (m) => (m[1] < HAIRS.wide ? [m[0], 0, m[2] - ZH] : [m[0], m[1] - (HAIRS.wide - 0.1), m[2] - ZH]); // (out from her head: level where it hangs, so the waves' slopes don't turn it)
  const uvOf = (j, i) => [j / COLS, 0.01 + 0.194 * i / NR];
  const o = [], n = [];
  for (let j = 0; j <= COLS; j++) { o.push([]); n.push([]); for (let i = 0; i <= NR; i++) { const w = hairWeights(posAt(j, i, true)); o[j].push(hair.add(posAt(j, i, true), uvOf(j, i), w)); n[j].push(hair.add(posAt(j, i, false), uvOf(j, i), w)); } }
  for (let j = 0; j < COLS; j++) for (let i = 0; i < NR; i++) {
    const q = [o[j][i], o[j + 1][i], o[j + 1][i + 1], o[j][i + 1]], r = [n[j][i], n[j + 1][i], n[j + 1][i + 1], n[j][i + 1]];
    if (i === 0) { hair.tri(q[0], q[2], q[3], outward(hair.pos(q[2]))); hair.tri(r[0], r[3], r[2], scale(outward(hair.pos(r[2])), -1)); continue; }
    hair.quad(...q, outward); hair.quad(...r, (m) => scale(outward(m), -1));
  }
  hair.rim(o.map((c) => c[NR]), n.map((c) => c[NR]), [0, -1, 0]);
  // The face ends behind the ears. Keep the entire cranium on the head
  // bone. Fitting the underside to the neck by raycast leaves holes at the
  // jaw and stretches the skull when the neck bends away from it.
  {
    const skull = joint('head');
    const centre = [0, HAIRS.wide, ZH];
    const sc = Array.from({ length: COLS + 1 }, (_, j) => {
      const phi = colPhi(j, CAP);
      return Array.from({ length: NR + 1 }, (_, i) => {
        let p;
        if (i <= CAP) {
          const [o, d] = rayOf(j, i);
          p = add3(o, scale(d, Rin[j][i] - 0.006));
        } else {
          // Round the nape down and in, ending the last ring inside the neck.
          const a = 1.49 * (i - CAP) / HANG;
          const r = (Rin[j][CAP] - 0.006) * Math.cos(a);
          p = [r * Math.sin(phi), HAIRS.wide - 0.281 * Math.sin(a),
            ZH + 0.05 * Math.sin(a) ** 2 + r * Math.cos(phi)];
        }
        return scalp.add(p, uvOf(j, i), [[skull, 1]]);
      });
    });
    for (let j = 0; j < COLS; j++) {
      scalp.tri(sc[j][0], sc[j + 1][1], sc[j][1], [0, 1, 0]);
      for (let i = 1; i < NR; i++) {
        scalp.quad(sc[j][i], sc[j + 1][i], sc[j + 1][i + 1], sc[j][i + 1], p => sub(p, centre));
      }
    }
  }
  for (const [j, way] of [[0, -1], [COLS, 1]]) {
    const firstOpen = Array.from({ length: NR }, (_, i) => i).find((i) => opening(ringY(i + 1, Math.PI)) > 1e-6) ?? NR;
    const phi = colPhi(j, NR), t = [Math.cos(phi) * way, 0, -Math.sin(phi) * way];
    hair.rim(o[j].slice(firstOpen), n[j].slice(firstOpen), t);
  }
  const ins = Rin.flatMap((c, j) => c.slice(0, CAP + 1).map((r, i) => r - head[j][i] - HAIRS.gap));
  console.log(`  hair: its inside ${Math.max(...ins).toFixed(3)} at most off her head over the crown`);
}

// Shape broad, tapered sections along smooth curves. The width follows
// the scalp before the ends turn away from the cheeks or the shoulders.
{
  let nextStrip = 0;
  // Each layer specifies the start and end along its parent, then
  // breadth and sideways sweep in half-widths, and lift in half-depths.
  function lock(path, width, depth, taper, layers, weights = chainWeights, fitY = y => y) {
    const strip = nextStrip++ % hairStrips;
    const steps = (path.length - 1) * 5;
    // Fit the crown to the head and draw the longer sections closer
    // together as they reach the narrower part of the shawl.
    const fitted = path.map(([x, y, z]) => {
      const crown = smooth(3.58, 4.26, y);
      const fall = smooth(3.84, 3.23, y);
      return [x * (0.817 - 0.072 * fall), fitY(HAIRS.wide + (y - HAIRS.wide) * (0.92 - 0.15 * crown)),
        ZH + (z - ZH) * lerp(z > 0 ? 0.934 : 0.82, 1, fall)];
    });
    width *= 0.78;
    depth *= 0.54;
    const centre = (t) => {
      const u = t * (path.length - 1), i = Math.floor(u), x = u - i;
      const p = (k) => fitted[Math.max(0, Math.min(path.length - 1, i + k))];
      return [0, 1, 2].map((j) => {
        const a = p(-1)[j], b = p(0)[j], c = p(1)[j], d = p(2)[j];
        return b + 0.5 * x * (c - a + x * (2 * a - 5 * b + 4 * c - d + x * (3 * (b - c) + d - a)));
      });
    };
    // The smaller sections peel away from the same curve. Sample the
    // moving frame once so their roots and tips follow the same bones.
    const frames = [];
    let wide;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, p = centre(t);
      const tangent = unit(sub(centre(Math.min(1, t + 0.005)), centre(Math.max(0, t - 0.005))));
      const radial = [p[0], Math.max(0, p[1] - HAIRS.wide), p[2] - ZH];
      let across = unit(cross(tangent, radial));
      if (wide) {
        if (dot(across, wide) < 0) across = scale(across, -1);
        across = add3(wide, scale(across, 0.3));
      }
      const normal = unit(cross(across, tangent));
      wide = unit(cross(tangent, normal));
      const r = (0.42 + 0.58 * smooth(0, 0.16, t)) * (1 - smooth(taper, 1, t)) ** 0.78;
      frames.push({ p, normal, wide, r });
    }

    // A broad section with a blade of hair breaking off near the end,
    // and occasional finer strands that describe the outside silhouette.
    function section(first, last, breadth, drift, lift, stripIndex) {
      const main = breadth === 1;
      const sides = main ? 16 : 8;
      const start = Math.round(first * steps), end = Math.round(last * steps);
      let prev, prevCentre;
      for (let i = start; i <= end; i++) {
        const { p, normal, wide, r } = frames[i];
        const t = (i - start) / (end - start);
        const arch = Math.sin(Math.PI * t);
        const extent = main ? r : breadth * (0.04 + arch ** 0.84) * (1.26 - 0.96 * t);
        const spread = drift * (0.16 + 0.68 * arch + 0.4 * t);
        const rise = lift * (0.22 + 0.66 * arch + 0.32 * t);
        const mid = add3(p, add3(scale(wide, width * spread), scale(normal, depth * rise)));
        const ring = [];
        for (let j = 0; j < sides; j++) {
          const a = j / sides * Math.PI * 2;
          const across = Math.sin(a);
          const offset = add3(scale(wide, width * across), scale(normal, depth * Math.cos(a)));
          const q = i === end ? mid : add3(mid, scale(offset, extent));
          const u = (stripIndex + 0.5 + 0.48 * across) / hairStrips;
          ring.push(hair.add(q, [u, 0.22 + 0.76 * t], weights(p, q)));
        }
        if (prev) for (let j = 0; j < sides; j++) {
          const k = (j + 1) % sides;
          const out = sub(scale(add3(hair.pos(prev[j]), hair.pos(prev[k])), 0.5), prevCentre);
          if (i === end) hair.tri(prev[j], prev[k], ring[j], out);
          else hair.quad(prev[j], prev[k], ring[k], ring[j], out);
        }
        prevCentre = mid;
        prev = ring;
      }
    }
    section(0, 1, 1, 0, 0, strip);
    for (const [i, s] of layers.entries()) section(...s, (strip + i + 2) % hairStrips);
  }

  // The seven sections flow from the crown to a shallow V on her back.
  // Share the motion of neighbouring chains across each section so a turn
  // fans out the tips without opening gaps at the roots.
  longHair.forEach((_, i) => {
    const side = (i - 3) / 3, a = Math.abs(side);
    const weights = (p, q) => {
      const w = smooth(4.04, backHairY(3.61), p[1]);
      // End the head blend before mixing chains so each vertex uses at most four joints.
      const mix = Math.min(0.46, 4 * Math.abs(q[0] - p[0])) * smooth(backHairY(3.61), backHairY(3.34), p[1]);
      const along = (j, fraction) => {
        const bones = longHair[j];
        const u = Math.max(0, Math.min(8, 8 * (bones[0].pos[1] - p[1]) / (bones[0].pos[1] - bones[8].pos[1])));
        const lo = Math.min(7, Math.floor(u)), f = u - lo;
        return [[bones[lo].joint, fraction * (1 - f)], [bones[lo + 1].joint, fraction * f]];
      };
      const next = i + Math.sign(q[0] - p[0]);
      if (!longHair[next] || !mix) return [[joint('head'), 1 - w], ...along(i, w)];
      return [[joint('head'), 1 - w], ...along(i, w * (1 - mix)), ...along(next, w * mix)];
    };
    // Alternate the bends below the shoulders and let each lock end
    // at a different height, keeping the outer tips swept down.
    const drift = Math.sin(i * 2.4 - 1.2);
    const end = [0.217, 0.09, 0.165, 0, 0.083, 0.24, 0.186][i];
    const path = [
      [-0.05 + 0.054 * side, 4.287, 0.01],
      [-0.033 + 0.122 * side, 4.34 - 0.023 * a, -0.132],
      [0.238 * side, 4.238 - 0.042 * a, -0.35 + 0.069 * a ** 2],
      [0.32 * side, 4.054, -0.494 + 0.139 * a ** 2],
      [0.345 * side, 3.87, -0.521 + 0.144 * a ** 2],
      [0.319 * side, 3.62, -0.412 + 0.061 * a ** 2],
      [0.305 * side, 3.39, -0.36 + 0.01 * a ** 2],
      [0.308 * side + 0.019 * drift, 3.12, -0.35],
      [0.322 * side + 0.021 * drift, 2.81, -0.37],
      [0.332 * side - 0.024 - 0.024 * drift, 2.52 + 0.16 * a, -0.376],
      [0.307 * side - 0.012 - 0.026 * drift, 2.24 + 0.25 * a, -0.365],
      [0.326 * side + 0.041 * (1 - a) + 0.064 * side ** 5 + 0.029 * drift, 2.025 + end, -0.359],
    ];
    const layers = [[0.31, 0.88 + 0.06 * drift, 0.3, 0.85 * (i % 2 ? 1 : -1), 1.22]];
    if (i === 1 || i === 5) layers.push([0.14, 0.76 + 0.06 * side, 0.51, -1.28 * side, 1.36]);
    if (i === 3) layers.push([0.28, 0.8, 0.47, 0.94, 1.38]);
    if (a === 1) layers.push([0.31, 0.79 + 0.045 * side, 0.077, side * 1.43, 0.69]);
    lock(path, 0.106, 0.063, 0.65 + 0.045 * drift, layers, weights, backHairY);
  });

  for (const sign of [-1, 1]) {
    const sweep = (path, width, depth, taper, layers) =>
      lock(path.map(([x, y, z]) => [sign * x, y, z]), width, depth, taper, layers);
    // The sides tuck behind the ears and merge into the longer layers.
    sweep([[0.01,4.306,-0.029],[0.192,4.294,-0.089],[0.332,4.154,-0.149],
      [0.371,3.97,-0.19],[0.365,3.768,-0.22],[0.373,3.619,-0.291],
      [0.401,3.506,-0.389]], 0.168, 0.065, 0.48,
      [[0.34, 0.89, 0.31, -0.81 * sign, 1.31]]);
    sweep([[0.02,4.297,0.013],[0.181,4.293,0.051],[0.33,4.154,0.01],
      [0.38,3.98,0.008],[0.4,3.755,-0.013],[0.403,3.619,-0.07],
      [0.42,3.514,-0.174]], 0.147, 0.062, 0.52,
      [[0.23, 0.91, 0.28, 0.48 * sign, 1.1], [0.31, 0.83, 0.064, -0.74 * sign, 1.13]]);
    // One long point frames each cheek.
    sweep([[0.189,4.192,0.114],[0.277,4.079,0.127],[0.321,3.938,0.149],
      [0.33,3.766,0.15],[0.29,3.565,0.167],[0.272,3.471,0.19],
      [0.303,3.412 + 0.024 * sign,0.22]], 0.081, 0.046, 0.47,
      [[0.11, 0.89, 0.3, -0.92 * sign, 0.96], [0.24, 0.82, 0.08, 0.74 * sign, 0.87]]);
  }

  // A high swept part on her right with a lower, shorter point over the brow.
  lock([[-0.149,4.226,0.049],[-0.048,4.317,0.096],[0.095,4.323,0.144],
    [0.215,4.244,0.196],[0.297,4.102,0.201],[0.388,3.987,0.164],
    [0.473,3.936,0.103]], 0.162, 0.078, 0.46,
    [[0.14, 0.89, 0.32, -0.71, 1.05], [0.17, 0.88, 0.084, -0.73, 1.34]]);
  lock([[-0.152,4.203,0.063],[-0.094,4.296,0.169],[0.014,4.234,0.243],
    [0.134,4.103,0.304],[0.222,4.031,0.291],[0.315,3.986,0.248]], 0.092, 0.049, 0.45,
    [[0.13, 0.9, 0.22, 0.9, 1.1], [0.23, 0.78, 0.07, 1.21, 1.17]]);
  lock([[-0.034,4.257,0.086],[-0.162,4.307,0.139],[-0.259,4.205,0.178],
    [-0.314,4.064,0.194],[-0.363,3.947,0.158],[-0.452,3.879,0.088]], 0.137, 0.067, 0.45,
    [[0.09, 0.86, 0.3, -0.67, 1.15], [0.25, 0.91, 0.07, -0.95, 1.15]]);

  // Short underlayers stay with the head when the outer hair blows back.
  // Overlap the rim of each ear, then turn the ends in towards the neck.
  const anchored = () => [[joint('head'), 1]];
  for (const sign of [-1, 1]) {
    const tuck = (path, width, depth, layers) =>
      lock(path.map(([x, y, z]) => [sign * x, y, z]), width, depth, 0.55, layers, anchored);
    tuck([[0.28,4.06,0.043],[0.33,3.91,0.055],[0.349,3.78,0.044],
      [0.32,3.668,-0.012],[0.253,3.627,-0.111],[0.155,3.616,-0.158]],
      0.092, 0.042, [[0.24, 0.88, 0.28, -0.8 * sign, 1.08]]);
    tuck([[0.301,4.03,-0.047],[0.35,3.876,-0.064],[0.352,3.74,-0.082],
      [0.292,3.67,-0.138],[0.202,3.656,-0.208],[0.139,3.69,-0.258]],
      0.114, 0.055, [[0.31, 0.95, 0.24, 0.83 * sign, 1.12]]);
    tuck([[0.246,4.1,-0.198],[0.31,3.93,-0.218],[0.293,3.793,-0.233],
      [0.225,3.743,-0.271],[0.127,3.732,-0.309],[0.047,3.765,-0.337]],
      0.117, 0.05, [[0.22, 0.87, 0.26, -0.86 * sign, 1.24]]);
  }
}

// ---- Her right hand: her left, mirrored (her own right is gloved).
const mirrorJoint = (j) => joint(jointName(g, j).replace(/L$/, 'R'));
const rightHand = subPrim(sk, tris(...handL), mirrorJoint, (p) => [-p[0], p[1], p[2]]);
for (let v = 0; v < rightHand.N.length; v += 3) rightHand.N[v] = -rightHand.N[v];
for (let t = 0; t < rightHand.I.length; t += 3) [rightHand.I[t + 1], rightHand.I[t + 2]] = [rightHand.I[t + 2], rightHand.I[t + 1]];

// ---- Her sandals, as they are (they join her legs to her feet), in brown leather: the rings and pins on their sides (the part of the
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
const legBottom = { L: lerp(at('lowerLegL')[1], at('footL')[1], LEGEND), R: lerp(at('lowerLegR')[1], at('footR')[1], LEGEND) };
for (let t = 0; t < sk.I.length; t += 3) {
  const p = skPc.of[sk.I[t]];
  if (handR.has(p) || feet.has(p)) continue;
  if (legs.has(p) && [0, 1, 2].some((c) => sk.P[sk.I[t + c] * 3 + 1] < legBottom[sk.P[sk.I[t] * 3] > 0 ? 'L' : 'R'])) continue;
  keepSkin.push(t);
}
const portrait = gliderFace(face, joint('head'));
const newPrims = [
  W.primOf(portrait.mask, W.material('portrait', [255, 255, 255], portrait.texture)),
  W.primOf(portrait.details, prims[FACE].material),
  W.primOf(merge(subPrim(sk, keepSkin), rightHand), W.material('skin', [255, 255, 255], skinTexture())),
  W.primOf(wrapUV(subPrim(body, topTris), ...range(body, bodyPc.all.get(top), 1)), W.material('top', [255, 255, 255], fabric(tunic))),
  W.primOf(wrapUV(subPrim(body, shortsTris), ...range(body, [...shorts].flatMap((p) => bodyPc.all.get(p)), 1), true), W.material('shorts', [255, 255, 255], fabric(breeches))),
  W.primOf(bands.data(), W.material('armbands', [255, 255, 255], fabric((u, v) => feather(u * 7, v, slate, sand), 512, 64))),
  W.primOf(cord.data(), W.material('cord', [74, 58, 46])),
  W.primOf(toggle.data(), W.material('toggle', [190, 171, 139])),
  W.primOf(sash.data(), W.material('sash', [255, 255, 255], fabric(waist, 128, 128))),
  W.primOf(leather.data(), W.material('guards', [255, 255, 255], fabric(bracer, 512, 256))),
  W.primOf(wraps.data(), W.material('wraps', [255, 255, 255], fabric(puttee, 512, 512))),
  W.primOf(merge(hair.data(), scalp.data()), W.material('hair', [255, 255, 255], hairColour())),
  W.primOf(merge(...bareFeet), W.material('feet', [255, 255, 255], feetTexture())),
  W.primOf(brass.data(), W.material('hammered brass', [177, 137, 84])),
  W.primOf(stones.data(), W.material('turquoise', [72, 108, 95])),
  W.primOf(fringe.data(), W.material('woven ends', [255, 255, 255], fabric((u,v) => {
    const d = Math.min(u, 1-u);
    if (d < 0.04 || v > 0.965) return sand;
    if (d < 0.095 || v > 0.91) return madder;
    if (v < 0.27) return clay;
    if (v > 0.87) return stone;
    return feather((v - 0.27) * 5, (u - 0.095) / 0.81, slate, sand);
  }, 128, 256))),
];
g.meshes[0].primitives = newPrims;
// Keep only the materials and base colour images the finished mesh uses.
// The GLB writer will omit the unused images' binary data as well.
function compact(entries, refs, key) {
  const indices = new Map();
  for (const ref of refs) {
    const old = ref[key];
    if (!indices.has(old)) indices.set(old, indices.size);
    ref[key] = indices.get(old);
  }
  return [...indices.keys()].map(i => entries[i]);
}
g.materials = compact(g.materials, newPrims, 'material');
const maps = g.materials.map(m => m.pbrMetallicRoughness.baseColorTexture).filter(Boolean);
g.textures = compact(g.textures, maps, 'index');
g.images = compact(g.images, g.textures, 'source');
skin.inverseBindMatrices = W.addAccessor(Float32Array.from(bind), 'MAT4', 5126);
W.save(out);
const count = (d) => d.I.length / 3;
console.log(`${out}: hair ${count(hair.data())} triangles on ${chainList.length + longHair.length} chains; guards ${count(leather.data())}; wraps ${count(wraps.data())}; sash ${count(sash.data())}`);
