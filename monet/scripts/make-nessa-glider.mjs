#!/usr/bin/env node
/**
 * Build Nessa for Soar. Her six original hair chains carry the swept
 * fringe and face-framing locks. Seven additional chains carry the long waves
 * down her back. A fitted inner shell closes the gaps in the original
 * head mesh when the hair lifts away.
 *
 * The rust top, indigo shorts, sash, guards and wraps share woven motifs.
 * Her feet come from Bea, fitted to Nessa and tinted to match her skin.
 * Soar adds the moving shawl at runtime in soar/src/shawl.ts.
 *
 *   node scripts/make-nessa-glider.mjs public/characters/nessa.glb public/characters/nessa-glider.glb [public/characters/bea.glb]
 */
import { loadGlb, readPrim, pieces, subPrim, normals, glbWriter, pngEncode, pngDecode, rayHits, read } from './glb-lib.mjs';
import { gliderFace } from './glider-face.mjs';

const [src, out, beaSrc = src.replace(/nessa\.glb$/, 'bea.glb')] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: node scripts/make-nessa-glider.mjs <nessa.glb> <out.glb> [bea.glb]');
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
// The roots sit under the shorter layers, with the ends fanned across her back.
const longHair = [];
const bind = Array.from(ibmAll);
for (let i = -3; i <= 3; i++) {
  const side = i / 3, chain = [];
  let parent = node('head');
  for (let j = 0; j <= 8; j++) {
    const u = j / 8;
    const pos = [side * lerp(0.233, 0.243, u), lerp(3.94, 2.18 + 0.188 * side ** 2, u),
      lerp(-0.392 + 0.092 * side ** 2, -0.553, smooth(0, 0.49, u))];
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
  for (const d of ds) {
    const base = o.P.length / 3;
    for (const k of ['P', 'N', 'UV', 'J', 'W']) for (const value of d[k]) o[k].push(value);
    for (const i of d.I) o.I.push(i + base);
  }
  return { P: Float32Array.from(o.P), N: Float32Array.from(o.N), UV: Float32Array.from(o.UV), J: Uint16Array.from(o.J), W: Float32Array.from(o.W), I: Uint32Array.from(o.I) };
}

// The top fifth of the texture is the shadow under the part. Each sweep
// uses the rest, with a broad, broken reflection across the crown.
function hairColour() {
  const width = 256, height = 512, px = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x / width, v = y / height;
    const edge = smooth(0.22, 0.48, Math.abs(u - 0.5));
    const band = Math.abs(v - 0.72 + 0.027 * (u - 0.5) ** 2);
    const taper = smooth(0.07, 0.36, u) * smooth(0.93, 0.57, u);
    const glint = 0.01 * taper + 0.012 * Math.max(0, 1 - Math.abs(u - 0.385) * 9, 0.42 - Math.abs(u - 0.68) * 6);
    const shine = 0.22 * Math.exp(-((band / 0.046) ** 2)) + 0.38 * smooth(0.002, 0, band - glint) * taper;
    const tone = v < 0.2 ? 0.74 : 0.9 + 0.1 * smooth(0.3, 0.6, v) - 0.15 * edge + shine;
    [79, 51, 41].forEach((c, k) => { px[(y * width + x) * 3 + k] = Math.round(c * tone + (k ? shine * 13 : 0)); });
  }
  return pngEncode(width, height, 3, px);
}

// ---- Textures.
// A shared palette for the loom, bindings and leatherwork.
const ink = [28, 30, 54], midnight = [37, 45, 80], indigo = [55, 72, 114];
const clay = [176, 67, 39], madder = [120, 44, 36], coral = [226, 114, 60];
const darkHide = [58, 33, 31], hide = [107, 58, 36], ochre = [183, 116, 48];
const flax = [244, 217, 161], honey = [245, 174, 64], jade = [48, 160, 154], sea = [111, 213, 193];
const shade = (rgb, k) => rgb.map((c) => Math.min(255, c * k));
const fract = (x) => x - Math.floor(x);

// Paint in cloth coordinates. Narrow edging and cross-stitches are woven
// into the texture so a moving seam stays with its garment at every scale.
function fabric(draw, width = 1024, height = 256) {
  const pixels = new Uint8Array(3 * width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x + 0.5) / width, v = (y + 0.5) / height;
    const rgb = draw(u, v);
    const thread = 0.96 + 0.055 * ((x + (y >> 1)) % 2) + 0.024 * Math.cos(2.71 * y + Math.sin(29 * u));
    for (let j = 0; j < 3; j++) pixels[(y * width + x) * 3 + j] = Math.min(255, Math.round(thread * rgb[j]));
  }
  return pngEncode(width, height, 3, pixels);
}

// A row of lozenges between two interlocking flights of feathers.
function feather(x, y, ground, trim) {
  const a = Math.abs(fract(x) - 0.5) * 2, b = Math.abs(y - 0.5) * 2;
  const d = a * 1.45 + b;
  if (b > 0.89) return trim;
  if (b > 0.78) return darkHide;
  if (d < 0.23) return sea;
  if (d < 0.47) return ink;
  if (d < 0.7) return trim;
  if (d < 0.84) return ground;
  if (a > 0.92 && b < 0.17) return honey;
  if (b > Math.abs(1 - a * 1.42) + 0.12) return y > 0.5 ? ochre : flax;
  return ground;
}

function tunic(u, v) {
  if (v > 0.983) return darkHide;
  if (v > 0.956) return honey;
  if (v > 0.921) return fract(u * 48) < 0.59 ? flax : madder;
  if (v > 0.757) return feather(6 * u, (v - 0.757) / 0.164, midnight, honey);
  if (v > 0.73) return jade;
  const fold = Math.abs(v - 0.42 + Math.abs(u - 0.5) * 0.36);
  if (fold < 0.017) return honey;
  if (fold < 0.043) return madder;
  return shade(clay, 0.94 + 0.035 * Math.sin(57 * u + 2 * v) + 0.1 * Math.abs(Math.cos(3 * Math.PI * v)));
}

function breeches(u, v) {
  // A pointed side panel runs from the waistband into the borders.
  const side = Math.abs(u - 0.5), edge = side - 0.045 - 0.12 * (1 - v);
  if (v > 0.977) return ink;
  if (v > 0.956) return flax;
  if (v > 0.913) return clay;
  if (v > 0.769) return feather(u * 8 + 0.5, (v - 0.769) / 0.144, darkHide, honey);
  if (v > 0.748) return honey;
  if (v > 0.721) return madder;
  if (Math.abs(edge) < 0.007) return honey;
  if (edge < 0) {
    const cut = v + side * 1.9;
    if (cut > 0.71) return midnight;
    if (cut > 0.65) return honey;
    if (cut > 0.61) return clay;
    if (cut > 0.54) return sea;
    if (cut > 0.49) return midnight;
    return indigo;
  }
  if (edge < 0.019 && fract(21 * v) < 0.54) return flax;
  const fold = 0.95 + 0.065 * Math.cos(53 * u + 3 * Math.sin(5 * v)) + 0.06 * Math.cos(22 * u - 2 * v);
  return shade(indigo, fold * (0.76 + 0.24 * smooth(0.18, 0.42, v)));
}

function waist(u, v) {
  const d = Math.min(v, 1 - v);
  if (d < 0.052) return darkHide;
  if (d < 0.105) return honey;
  if (d < 0.19) return fract(9 * u) < 0.54 ? flax : madder;
  const chevron = fract(2 * u + Math.abs(v - 0.5));
  if (chevron < 0.12) return coral;
  if (chevron < 0.22) return madder;
  if (chevron < 0.31) return honey;
  return shade(clay, 0.79 + 0.37 * d);
}

function bracer(u, v) {
  const d = Math.min(v, 1 - v);
  if (d < 0.04) return darkHide;
  if (d < 0.084) return honey;
  if (d < 0.162) return jade;
  if (d < 0.185) return flax;
  if (d < 0.235) return darkHide;
  const strap = fract(u * 2 - 2.8 * v);
  if (strap < 0.09) return darkHide;
  if (strap < 0.14) return ochre;
  if (strap < 0.23 && fract(42 * u) > 0.44) return flax;
  return shade(hide, 0.9 + 0.27 * strap);
}

function puttee(u, v) {
  const d = Math.min(v, 1 - v);
  if (d < 0.015) return darkHide;
  if (d < 0.031) return honey;
  if (d < 0.097) return feather(6 * u + 0.5, (d - 0.031) / 0.066, midnight, flax);
  if (d < 0.129) return clay;
  if (d < 0.15) return darkHide;
  const turn = fract(11 * v + u);
  return shade([228, 206, 170], 0.81 + 0.19 * smooth(0, 0.37, turn));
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

// ---- Bare feet. Hers are mostly sandal (her skin there is only what shows between the straps), so they're Bea's (bare: same skeleton),
// ---- each fitted to where her sandal was: as long and as wide as it, on the ground, up to her ankle; their weights carried over by
// ---- joint name; in Bea's own skin texture, tinted to Nessa's skin. Bea's leg is cut, and Nessa's, a little above the ankle, the join
// ---- under the bottom of her shin wraps.
const CUT = 0.84, LEGEND = 0.86; // (how far down from knee to ankle Bea's feet start, and Nessa's legs stop)
const [gb, binB] = loadGlb(beaSrc);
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
  // (Bea's foot below her ankle, and Nessa's sandal: their boxes, side to side and front to back.)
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
/** Bea's skin texture tinted to Nessa's: each channel by the ratio of their legs' average colours there. */
function feetTexture() {
  const img = (gl, bn, prim) => { const im = gl.images[gl.textures[gl.materials[prim.material].pbrMetallicRoughness.baseColorTexture.index].source], bv = gl.bufferViews[im.bufferView]; return pngDecode(Buffer.from(bn.buffer, bn.byteOffset + (bv.byteOffset ?? 0), bv.byteLength)); };
  const mean = (d, tex, test) => { const m = [0, 0, 0]; let n = 0; for (let v = 0; v < d.P.length / 3; v++) if (test(v)) { const x = Math.min(tex.W - 1, Math.floor(d.UV[v * 2] * tex.W)), y = Math.min(tex.H - 1, Math.floor(d.UV[v * 2 + 1] * tex.H)); for (let k = 0; k < 3; k++) m[k] += tex.px[(y * tex.W + x) * tex.ch + k]; n++; } return m.map((c) => c / n); };
  const nT = img(g, bin, prims[SKIN]), bT = img(gb, binB, bSkinPrim);
  const legsN = new Set([...legs].flatMap((q) => skPc.all.get(q)));
  const mN = mean(sk, nT, (v) => legsN.has(v) && sk.P[v * 3 + 1] > 0.6 && sk.P[v * 3 + 1] < 1.2), mB = mean(bSk, bT, (v) => bSk.P[v * 3 + 1] > 0.6 && bSk.P[v * 3 + 1] < 1.2 && Math.abs(bSk.P[v * 3]) < 0.5);
  const ratio = mN.map((c, k) => Math.min(1.4, c / mB[k]));
  const px = new Uint8Array(bT.W * bT.H * 3);
  for (let i = 0; i < bT.W * bT.H; i++) for (let k = 0; k < 3; k++) px[i * 3 + k] = Math.min(255, Math.round(bT.px[i * bT.ch + k] * ratio[k]));
  console.log(`  bare feet: Bea's, her skin x ${ratio.map((r) => r.toFixed(2)).join(' ')}`);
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
  // (Fitted over her leg and, at its bottom, Bea's ankle, which is her ankle now.)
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

// ---- The fitted layer underneath the long hair and swept fringe. Her face is a mask,
// ---- open behind her ears and over her crown (her old hair closed it), so the shell is laid on what's there: on the mask itself (forehead,
// ---- temples, ears, cheeks) and, where the mask is open, on the inside of her old hair's cap (the pieces on her head alone: not its buns or
// ---- locks). Its edges lie on her skin, so there's no gap at them to see into her head through.
const HAIRS = { wide: 3.92, side: 3.714, back: 3.678, gap: 0.003, thick: 0.016, edge: 0.4, taper: 0.05, wave: 0.002, waveLen: 0.21, locks: 7, lockDepth: 0.006, tips: 0.028, flip: 0.003 };
// (Its hem at her sides and nape; how far off her head its inside is; how thick it is, and how much of that at its front edges; how far it's
// drawn in under her ears; its waves' depth and length down it; how many locks round her head it falls in, how deep the grooves between them
// are, and how much longer a lock's middle hangs than the groove beside it; how far its ends flip out.)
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
// Leave the forehead visible between the two sides of the part.
const openingCurve = curve([[3.66, 64 * deg], [3.83, 61 * deg], [3.98, 48 * deg],
  [4.065, 37 * deg], [4.14, 22 * deg], [4.18, 0]]);
// (Shut outright where it's nearly shut: a sliver of a window at the parting showed her head through it.)
const opening = (y) => { const e = openingCurve(y); return e < 12 * deg ? 0 : e; };
const hair = mesh(), scalp = mesh();
{
  const CAP = 14, HANG = 12, COLS = 156, NR = CAP + HANG, TOPY = Math.max(...Array.from({ length: hairOld.P.length / 3 }, (_, v) => hairOld.P[v * 3 + 1]));
  const ringY = (i, phi) => (i <= CAP ? HAIRS.wide + (TOPY - HAIRS.wide) * Math.cos(((Math.PI / 2) * i) / CAP) : lerp(HAIRS.wide, hemY(phi), (i - CAP) / HANG));
  const colPhi = (j, i) => { const e = opening(ringY(i, Math.PI)); return e + ((2 * Math.PI - 2 * e) * j) / COLS; };
  const rayOf = (j, i) => {
    const phi = colPhi(j, i);
    if (i <= CAP) { const th = ((Math.PI / 2) * i) / CAP; return [[0, HAIRS.wide, ZH], [Math.sin(th) * Math.sin(phi), Math.cos(th), Math.sin(th) * Math.cos(phi)]]; }
    return [[0, ringY(i, phi), ZH], [Math.sin(phi), 0, Math.cos(phi)]];
  };
  // Her head along each ray: the mask's outside (her ears and all), else the old cap's inside; 0 for neither.
  // (Her old cap stood well off her skull, under its volume of hair: drawn in, so the underlayer lies close.)
  const headAt = (j, i) => { const [o, d] = rayOf(j, i), f = far(faceSet, o, d, 0.6); return f > 0 ? f : near(capSet, o, d) * 0.805; };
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
  // (Pushed out where it would be inside her face, her ears say; the push raised to the most near it and blurred, so the hair swells over
  // her ears rather than stepping out at their edge, a ridge down to its ends.)
  {
    const cj = (j) => Math.min(COLS, Math.max(0, j)), ci = (i) => Math.min(NR, Math.max(CAP + 1, i));
    let P2 = push.map((c, j) => c.map((_, i) => { if (i <= CAP) return 0; let m = 0; for (let dj = -6; dj <= 6; dj++) for (let di = -2; di <= 2; di++) m = Math.max(m, push[cj(j + dj)][ci(i + di)]); return m; }));
    for (let pass = 0; pass < 12; pass++) { const prev = P2; P2 = prev.map((c, j) => c.map((v, i) => (i <= CAP ? 0 : (4 * v + prev[cj(j - 1)][i] + prev[cj(j + 1)][i] + prev[j][ci(i - 1)] + prev[j][ci(i + 1)]) / 8))); }
    for (let j = 0; j <= COLS; j++) for (let i = CAP + 1; i <= NR; i++) Rin[j][i] += Math.max(P2[j][i], push[j][i]);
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
  const uvOf = (j, i) => [j / COLS, 0.04 + 0.1 * i / NR];
  const o = [], n = [];
  for (let j = 0; j <= COLS; j++) { o.push([]); n.push([]); for (let i = 0; i <= NR; i++) { const w = hairWeights(posAt(j, i, true)); o[j].push(hair.add(posAt(j, i, true), uvOf(j, i), w)); n[j].push(hair.add(posAt(j, i, false), uvOf(j, i), w)); } }
  for (let j = 0; j < COLS; j++) for (let i = 0; i < NR; i++) {
    const q = [o[j][i], o[j + 1][i], o[j + 1][i + 1], o[j][i + 1]], r = [n[j][i], n[j + 1][i], n[j + 1][i + 1], n[j][i + 1]];
    if (i === 0) { hair.tri(q[0], q[2], q[3], outward(hair.pos(q[2]))); hair.tri(r[0], r[3], r[2], scale(outward(hair.pos(r[2])), -1)); continue; }
    hair.quad(...q, outward); hair.quad(...r, (m) => scale(outward(m), -1));
  }
  hair.rim(o.map((c) => c[NR]), n.map((c) => c[NR]), [0, -1, 0]);
  // Her scalp, under it: where her old hair covered her head, her face's mask is open (over her crown, behind her ears, down the back
  // of her head to her shoulders), so when the hair swings away from her head in the wind there'd be nothing there. A shell just inside the
  // hair's, on her head alone, from her crown down onto her neck; hair-dark.
  {
    const neckSet = castSet([[sk, tris(neck, yoke)], [face, Array.from({ length: face.I.length / 3 }, (_, k) => k * 3)]]);
    const HEADJ = joint('head'), NECKJ = joint('neck'), sc = [];
    for (let j = 0; j <= COLS; j++) {
      sc.push([]);
      const [oh, dh] = rayOf(j, NR), neckHem = far(neckSet, oh, dh, 0.6) || 0.105;
      for (let i = 0; i <= NR; i++) {
        const [o2, d2] = rayOf(j, i), h = Math.max(0, (i - CAP) / HANG);
        const under = far(neckSet, o2, d2, 0.6);
        let r = i <= CAP ? Rin[j][i] - 0.006 : lerp(Rin[j][CAP] - 0.006, neckHem + 0.008, smooth(0, 0.76, h));
        r = Math.min(r, Rin[j][i] - 0.004); if (under > 0) r = Math.max(r, under + 0.006);
        const k = 0.88 * smooth(0.14, 1, h);
        sc[j].push(scalp.add(add3(o2, scale(d2, r)), uvOf(j, i), [[HEADJ, 1 - k], [NECKJ, k]]));
      }
    }
    for (let j = 0; j < COLS; j++) for (let i = 0; i < NR; i++) {
      if (i === 0) { scalp.tri(sc[j][0], sc[j + 1][1], sc[j][1], outward(scalp.pos(sc[j + 1][1]))); continue; }
      scalp.quad(sc[j][i], sc[j + 1][i], sc[j + 1][i + 1], sc[j][i + 1], outward);
    }
  }
  for (const [j, way] of [[0, -1], [COLS, 1]]) {
    const firstOpen = Array.from({ length: NR }, (_, i) => i).find((i) => opening(ringY(i + 1, Math.PI)) > 1e-6) ?? NR;
    const phi = colPhi(j, NR), t = [Math.cos(phi) * way, 0, -Math.sin(phi) * way];
    hair.rim(o[j].slice(firstOpen), n[j].slice(firstOpen), t);
  }
  const ins = Rin.flatMap((c, j) => c.slice(0, CAP + 1).map((r, i) => r - head[j][i] - HAIRS.gap));
  console.log(`  hair: its inside ${Math.max(...ins).toFixed(3)} at most off her head over the crown (old cap pieces ${capPieces.size})`);
}

// Shape broad, tapered sections along smooth curves. The width follows
// the scalp before the ends turn away from the cheeks or the shoulders.
{
  function lock(path, width, depth, taper, weights = chainWeights) {
    const steps = (path.length - 1) * 4, sides = 20;
    // Fit the crown to the head and draw the longer sections closer
    // together as they reach the narrower part of the shawl.
    const fitted = path.map(([x, y, z]) => {
      const crown = smooth(3.58, 4.26, y);
      const fall = smooth(3.84, 3.23, y);
      return [x * (0.913 - 0.091 * fall), HAIRS.wide + (y - HAIRS.wide) * (0.92 - 0.036 * crown),
        ZH + (z - ZH) * (0.951 + 0.049 * fall)];
    });
    width *= 0.858;
    depth *= 0.826;
    const centre = (t) => {
      const u = t * (path.length - 1), i = Math.floor(u), x = u - i;
      const p = (k) => fitted[Math.max(0, Math.min(path.length - 1, i + k))];
      return [0, 1, 2].map((j) => {
        const a = p(-1)[j], b = p(0)[j], c = p(1)[j], d = p(2)[j];
        return b + 0.5 * x * (c - a + x * (2 * a - 5 * b + 4 * c - d + x * (3 * (b - c) + d - a)));
      });
    };
    let prev, wide, prevCentre;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, p = centre(t);
      const tangent = unit(sub(centre(Math.min(1, t + 0.005)), centre(Math.max(0, t - 0.005))));
      const radial = [p[0], Math.max(0, p[1] - HAIRS.wide), p[2] - ZH];
      // Transport the last section around the bend, gradually realigning
      // its broad side to the scalp.
      let across = unit(cross(tangent, radial));
      if (wide) {
        if (dot(across, wide) < 0) across = scale(across, -1);
        across = add3(wide, scale(across, 0.3));
      }
      const normal = unit(cross(across, tangent));
      wide = unit(cross(tangent, normal));
      const r = (0.42 + 0.58 * smooth(0, 0.16, t)) * (1 - smooth(taper, 1, t)) ** 0.57;
      const ring = [];
      for (let j = 0; j < sides; j++) {
        const a = j / sides * Math.PI * 2;
        const offset = add3(scale(wide, width * Math.sin(a)), scale(normal, depth * Math.cos(a)));
        const q = add3(p, scale(offset, r));
        const v = 0.72 + 0.54 * (q[1] - 4.11 + 0.51 * q[0] ** 2);
        ring.push(hair.add(q, [0.5 + 0.48 * Math.sin(a), Math.max(0.24, v)], weights(p, q)));
      }
      if (prev) for (let j = 0; j < sides; j++) {
        const k = (j + 1) % sides;
        const outward = sub(scale(add3(hair.pos(prev[j]), hair.pos(prev[k])), 0.5), prevCentre);
        if (i === steps) hair.tri(prev[j], prev[k], ring[j], outward);
        else hair.quad(prev[j], prev[k], ring[k], ring[j], outward);
      }
      prevCentre = p;
      prev = ring;
    }
  }

  // The seven sections flow from the crown to a shallow V at the hips.
  // Share the motion of neighbouring chains across each section so a turn
  // fans out the tips without opening gaps at the roots.
  longHair.forEach((_, i) => {
    const side = (i - 3) / 3, a = Math.abs(side);
    const weights = (p, q) => {
      const w = smooth(4.04, 3.61, p[1]);
      // End the head blend before mixing chains so each vertex uses at most four joints.
      const mix = Math.min(0.46, 4 * Math.abs(q[0] - p[0])) * smooth(3.61, 3.34, p[1]);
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
    const path = [
      [-0.05 + 0.054 * side, 4.287, 0.01],
      [-0.033 + 0.122 * side, 4.34 - 0.023 * a, -0.132],
      [0.238 * side, 4.238 - 0.042 * a, -0.35 + 0.069 * a ** 2],
      [0.32 * side, 4.054, -0.494 + 0.139 * a ** 2],
      [0.345 * side, 3.87, -0.521 + 0.144 * a ** 2],
      [0.319 * side, 3.62, -0.508 + 0.098 * a ** 2],
      [0.305 * side, 3.39, -0.531 + 0.06 * a ** 2],
      [0.308 * side, 3.12, -0.573 + 0.03 * a ** 2],
      [0.322 * side, 2.81, -0.621 + 0.032 * a ** 2],
      [0.332 * side - 0.024, 2.52 + 0.16 * a, -0.613 + 0.041 * a ** 2],
      [0.307 * side - 0.012, 2.24 + 0.271 * a, -0.591 + 0.025 * a],
      [0.313 * side + 0.043 * (1 - a) + 0.071 * side ** 5, 2.025 + 0.36 * a ** 1.35, -0.61 + 0.027 * a],
    ];
    lock(path, 0.106, 0.063, 0.67, weights);
  });

  for (const sign of [-1, 1]) {
    const sweep = (path, width, depth, taper) =>
      lock(path.map(([x, y, z]) => [sign * x, y, z]), width, depth, taper);
    // The sides tuck behind the ears and merge into the longer layers.
    sweep([[0.01,4.306,-0.029],[0.192,4.294,-0.089],[0.332,4.154,-0.149],
      [0.371,3.97,-0.19],[0.369,3.746,-0.223],[0.369,3.605,-0.264],
      [0.393,3.491,-0.332]], 0.168, 0.065, 0.51);
    sweep([[0.02,4.297,0.013],[0.181,4.293,0.051],[0.33,4.154,0.01],
      [0.378,3.98,-0.003],[0.384,3.747,-0.017],[0.396,3.586,-0.048],
      [0.455,3.504,-0.062]], 0.147, 0.062, 0.56);
    // One long point frames each cheek.
    sweep([[0.189,4.192,0.114],[0.277,4.079,0.127],[0.321,3.938,0.149],
      [0.335,3.766,0.153],[0.308,3.565,0.168],[0.27,3.444,0.183],
      [0.301,3.361,0.222]], 0.086, 0.049, 0.45);
  }

  // A high swept part on her right with a lower, shorter point over the brow.
  lock([[-0.149,4.226,0.049],[-0.052,4.323,0.098],[0.093,4.342,0.146],
    [0.215,4.244,0.196],[0.297,4.102,0.201],[0.388,3.987,0.164],
    [0.489,3.931,0.117]], 0.162, 0.078, 0.52);
  lock([[-0.1,4.184,0.045],[-0.085,4.272,0.147],[0.014,4.234,0.243],
    [0.134,4.103,0.304],[0.222,4.031,0.291],[0.329,3.995,0.238]], 0.092, 0.049, 0.43);
  lock([[-0.039,4.239,0.07],[-0.166,4.294,0.108],[-0.259,4.205,0.178],
    [-0.314,4.064,0.194],[-0.363,3.947,0.158],[-0.446,3.876,0.11]], 0.137, 0.067, 0.47);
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
  W.primOf(portrait.mask, W.material('portrait', [255, 255, 255], portrait.portrait)),
  W.primOf(portrait.details, prims[FACE].material),
  W.primOf(merge(subPrim(sk, keepSkin), rightHand), W.material('skin', [255, 255, 255], skinTexture())),
  W.primOf(wrapUV(subPrim(body, topTris), ...range(body, bodyPc.all.get(top), 1)), W.material('top', [255, 255, 255], fabric(tunic))),
  W.primOf(wrapUV(subPrim(body, shortsTris), ...range(body, [...shorts].flatMap((p) => bodyPc.all.get(p)), 1), true), W.material('shorts', [255, 255, 255], fabric(breeches))),
  W.primOf(bands.data(), W.material('armbands', [255, 255, 255], fabric((u, v) => feather(u * 7, v, midnight, honey), 512, 64))),
  W.primOf(cord.data(), W.material('cord', [74, 58, 46])),
  W.primOf(toggle.data(), W.material('toggle', [217, 199, 160])),
  W.primOf(sash.data(), W.material('sash', [255, 255, 255], fabric(waist, 128, 128))),
  W.primOf(leather.data(), W.material('guards', [255, 255, 255], fabric(bracer, 512, 256))),
  W.primOf(wraps.data(), W.material('wraps', [255, 255, 255], fabric(puttee, 512, 512))),
  W.primOf(merge(hair.data(), scalp.data()), W.material('hair', [255, 255, 255], hairColour())),
  W.primOf(merge(...bareFeet), W.material('feet', [255, 255, 255], feetTexture())),
  W.primOf(brass.data(), W.material('hammered brass', [238, 163, 65])),
  W.primOf(stones.data(), W.material('turquoise', [56, 186, 171])),
  W.primOf(fringe.data(), W.material('woven ends', [255, 255, 255], fabric((u,v) => {
    const d = Math.min(u, 1-u);
    if (d < 0.04 || v > 0.965) return honey;
    if (d < 0.095 || v > 0.91) return madder;
    if (v < 0.27) return clay;
    if (v > 0.87) return jade;
    return feather((v - 0.27) * 5, (u - 0.095) / 0.81, midnight, honey);
  }, 128, 256))),
];
g.meshes[0].primitives = newPrims;
skin.inverseBindMatrices = W.addAccessor(Float32Array.from(bind), 'MAT4', 5126);
W.save(out);
const count = (d) => d.I.length / 3;
console.log(`${out}: hair ${count(hair.data())} triangles on ${chainList.length + longHair.length} chains; guards ${count(leather.data())}; wraps ${count(wraps.data())}; sash ${count(sash.data())}`);
