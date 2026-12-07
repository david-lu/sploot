#!/usr/bin/env node
/**
 * Emma in a trench coat over a turtleneck and baggy jeans, with black
 * gloves and Lass's shoes, her hair cut to a bob: her cropped jacket
 * carried on down to just above her knees, belted in at the waist, the whole coat hanging open from
 * collar to hem as Sonia's does, its belt undone, the skirt swinging on eight bone chains of its
 * own (cloth_[LR]Coat[A-D]1-3, as Sonia's coat is, see src/cloth.ts); her
 * suit made loose jeans below the belt and a ribbed black turtleneck above
 * it, with a rolled collar; her gloves black; her sneakers swapped for
 * Lass's oxfords; her green jewel and the ring in her hair taken off.
 *
 *   node scripts/make-emma-trench.mjs public/characters/emma.glb public/characters/lass.glb public/characters/emma-trench.glb
 *
 * The rest of the model is kept as it is; what's added is the coat (one
 * more primitive, body material) and the chains' joints. The skirt is made to
 * the jacket: its hem's outline is found by casting rays at the mesh, one
 * per column, and the skirt starts inside the jacket a little above it,
 * curves out from it over her hips (kept clear of the suit and legs
 * under it, rays cast at those alone) and on down to a level hem, with a
 * lining a little
 * inside it and the hem and front edges closed between the two. The coat
 * is open its whole length: the jacket's fronts are split down the middle
 * (front panel, lapels and collar, buttons, the V under them and the
 * lining, each vertex near the middle doubled, one for each side's
 * triangles) and each half slid round her, away from the front, easing off
 * to nothing by her sides and along the sleeves; the skirt's front edges
 * start where the jacket's are and go on down in one line, a little wider
 * by the hem. The belt hides the seam, undone: from one front edge round
 * the back to the other, its ends closed, no buckle; both follow the
 * jacket's own weights there. Its textures are the jacket's: the outside
 * from the plain part of the back panel's, the lining from its lining's.
 * The waist is drawn in first, so the hem, belt and skirt are measured to
 * it: the jacket was a straight box from chest to hem, so it's taken in
 * (outside and lining together) by most of how far it stands off her body
 * at each angle and height, fully from the hem to above the belt, easing
 * off under her bust, and the turtleneck under it a tenth at the waist.
 * Its hem is 15% of its length shorter than the long coat's (below her
 * knees, at y 1): the collar's top measured, the hem put 15% of the way
 * up from there, and the skirt's rows and chains follow. The closed jacket's front panel had its fold lines and
 * overlap's edge painted into the texture; those are painted out (the
 * band of the atlas where they are, between the pockets, replaced by the
 * plain cloth round it, blurred in; the shade round the V kept, and the
 * buttons, pieces of their own, as they were), so the open coat doesn't
 * show the folds of the closed one. The closed jacket was double-breasted
 * too, its left front over its right: opened, the left front was notched
 * and stepped where the overlap had lain, with a sliver of the overlap's
 * facing on it, all creases on one side only. So the sliver comes off and
 * the left front is made the right's mirror; and the lining's front
 * edges, split at the middle, reached a little past the outside's, a
 * second edge beside the coat's own, so they're put on the outside's.
 *
 * The hair: a bob, a new shell made over the old crown's shape (rays cast
 * at it from inside the head), chin length, a blunt level hem at the jaw
 * and a little shorter at the nape, a full smooth crown, kept off her
 * face; the fringe kept as it was. Its outside, lining and edges take the
 * hair texture; it's weighted to the head and, by how far round and down
 * it is, to the hair_left, hair_right and hair_back chains (their joints
 * moved down into it), so it swings with them.
 *
 * The jacket's own cloth_ chains (one bone each, never simulated: Emma's
 * entry has `cloth: false`) are renamed coat_*, so they stay carried as
 * skinned while the skirt's chains swing.
 *
 * Under the coat: the suit's pieces (found by what carries them and where
 * their textures are in the atlas) cut at the belt line, below it jeans
 * (dark charcoal blue, a little faded where they face forward, by vertex
 * colour; loose: pushed out from each leg's bones, a little at the thigh,
 * to a straight wide leg from above the knee down, wider again at the hems
 * so they hang over her shoes, done before anything is measured against
 * her legs), above
 * it a turtleneck (black knit, its ribs a little texture of its own tiled
 * round her). The suit was a bodysuit of pieces lying over each other (a
 * V of shirt over its chest, its chest over its middle, a band over its
 * hips, its leg line cut high with a crease round each thigh), and every
 * edge and crease of that drew a line; so neither keeps its pieces. Each
 * is made again as one surface over their shape: rings, each as far out
 * as the suit (and the pushed-out legs) at that angle and height, rays
 * cast at it, smoothed; the turtleneck from inside the jeans up to inside
 * its collar, the jeans a tube round her hips from the waist to the
 * crotch forking into a tube round each leg down to the hem (sharing a
 * seam between her legs, her right side the left's mirror), each weighted
 * as the suit nearest it was. The turtleneck has a collar added round her neck (a thick fold from its
 * base up to under her jaw, kept inside the jacket's collar, weighted as
 * the neck is). Her hands and the wrists under her cuffs: black leather
 * gloves. All flat colours of their own but the ribs. The shoes: her
 * sneakers' pieces (everything below the ankle) taken off, and Lass's,
 * from lass.glb with its texture, put on:
 * scaled by how much longer Emma's legs are than Lass's, each foot's joint
 * put on Emma's, and weighted to Emma's joints of the same names.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

const [src, lassSrc, out] = process.argv.slice(2);
if (!src || !lassSrc || !out) {
  console.error('usage: node scripts/make-emma-trench.mjs <emma.glb> <lass.glb> <out.glb>');
  process.exit(1);
}

// ---- A glb: its JSON and its binary chunk.
function loadGlb(path) {
  const file = readFileSync(path);
  let json, data;
  for (let at = 12; at < file.length;) {
    const len = file.readUInt32LE(at), type = file.readUInt32LE(at + 4), body = file.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942) data = Buffer.from(body);
    at += 8 + len;
  }
  return [json, data];
}
const [g, bin] = loadGlb(src), [lass, lassBin] = loadGlb(lassSrc);
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPED = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };
function read(i, gl = g, data = bin) {
  const a = gl.accessors[i], v = gl.bufferViews[a.bufferView], T = TYPED[a.componentType], n = SIZE[a.type];
  if (v.byteStride && v.byteStride !== n * T.BYTES_PER_ELEMENT) throw new Error('interleaved accessors not handled');
  const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return new T(data.buffer.slice(data.byteOffset + off, data.byteOffset + off + a.count * n * T.BYTES_PER_ELEMENT));
}
/** A primitive's vertices and triangles. */
function readPrim(prim, gl = g, data = bin) {
  const at = prim.attributes, r = (i) => read(i, gl, data);
  return { P: r(at.POSITION), N: r(at.NORMAL), UV: r(at.TEXCOORD_0), J: r(at.JOINTS_0), W: r(at.WEIGHTS_0), I: r(prim.indices) };
}
/** Its pieces (connected by triangles): each vertex's piece, and each piece's vertices. */
function pieces(I, nv) {
  const up = Int32Array.from({ length: nv }, (_, i) => i), find = (i) => (up[i] === i ? i : (up[i] = find(up[i])));
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 2; e++) up[find(I[t + e])] = find(I[t + e + 1]);
  const of = Int32Array.from({ length: nv }, (_, i) => find(i)), all = new Map();
  of.forEach((p, v) => { if (!all.has(p)) all.set(p, []); all.get(p).push(v); });
  return { of, all };
}

// ---- The skeleton at rest (translations only, as the bake leaves it).
const node = (name) => g.nodes.findIndex((n) => n.name === name);
const parentOf = new Map();
g.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parentOf.set(c, i)));
for (const n of g.nodes) if ((n.rotation && n.rotation.some((x, k) => Math.abs(x - [0, 0, 0, 1][k]) > 1e-6)) || (n.scale && n.scale.some((x) => Math.abs(x - 1) > 1e-6))) throw new Error(`${n.name}: rotated or scaled; this script expects translations only`);
const worldAt = (i) => { const p = [0, 0, 0]; for (let x = i; x !== undefined; x = parentOf.get(x)) (g.nodes[x].translation ?? [0, 0, 0]).forEach((t, k) => (p[k] += t)); return p; };
const SPINE = node('spine');
if (SPINE < 0 || node('hips') < 0) throw new Error('no spine or hips');
if (node('cloth_LCoatA1') >= 0) throw new Error('already has a trench coat');

// ---- The body (the jacket's material) and rays cast at it.
const body = g.meshes[0].primitives[0];
const bodyData = readPrim(body);
const nvBody = bodyData.P.length / 3, bodyPieces = pieces(bodyData.I, nvBody);
const jointName = (gl, skinJ) => gl.nodes[gl.skins[0].joints[skinJ]].name;
const legJoints = new Set(['upperLegL', 'lowerLegL', 'upperLegR', 'lowerLegR']), footJoints = new Set(['footL', 'toeL', 'footR', 'toeR', 'lowerLegL', 'lowerLegR']);
const legPiece = new Set(), shoePiece = new Set();
for (const [p, vs] of bodyPieces.all) {
  const ys = vs.map((v) => bodyData.P[v * 3 + 1]), top = Math.max(...ys), bottom = Math.min(...ys);
  let onLegs = 0, onFeet = 0, total = 0;
  for (const v of vs) for (let k = 0; k < 4; k++) { const w = bodyData.W[v * 4 + k], n = jointName(g, bodyData.J[v * 4 + k]); total += w; if (legJoints.has(n)) onLegs += w; if (footJoints.has(n)) onFeet += w; }
  if (top - bottom > 1.5 && onLegs > 0.5 * total) legPiece.add(p);
  else if (top < 0.46 && onFeet > 0.9 * total) shoePiece.add(p);
}
if (legPiece.size !== 2) throw new Error(`expected her two legs, found ${legPiece.size} pieces`);

// ---- Her jeans, loose: the suit's legs pushed out from each leg's bones, a little at the thigh, and below it out to a straight leg's width,
// ---- down to hems that hang round the tops of her shoes. (Before anything is measured against her legs: the coat's skirt is kept clear of these.)
const BAGGY = { add: 0.018, leg: 0.13, hem: 0.014 }; // (more out everywhere; at least this far from the bone, from above the knee down; more again at the hems, over her shoes)
{
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const axes = Object.fromEntries(['L', 'R'].map((side) => [side, ['upperLeg', 'lowerLeg', 'foot'].map((n) => worldAt(node(n + side)))]));
  const legVerts = new Set();
  for (const p of legPiece) for (const v of bodyPieces.all.get(p)) legVerts.add(v);
  for (const v of legVerts) {
    let left = 0, right = 0;
    for (let k = 0; k < 4; k++) { const n = jointName(g, bodyData.J[v * 4 + k]), w = bodyData.W[v * 4 + k]; if (/L$/.test(n)) left += w; else if (/R$/.test(n)) right += w; }
    const side = left >= right ? 'L' : 'R', [hip, knee, foot] = axes[side], p = [bodyData.P[v * 3], bodyData.P[v * 3 + 1], bodyData.P[v * 3 + 2]];
    // (The bone's line at this height: hip to knee to ankle.)
    const y = p[1], seg = y > knee[1] ? [hip, knee] : [knee, foot], f = Math.min(1, Math.max(0, (seg[0][1] - y) / (seg[0][1] - seg[1][1])));
    const ax = [seg[0][0] + (seg[1][0] - seg[0][0]) * f, seg[0][2] + (seg[1][2] - seg[0][2]) * f];
    const dx = p[0] - ax[0], dz = p[2] - ax[1], r = Math.hypot(dx, dz);
    if (r < 1e-5) continue;
    const s = (hip[1] - y) / (hip[1] - foot[1]); // (0 at the hip joint, 1 at the ankle)
    const want = Math.max(r + BAGGY.add, BAGGY.leg * smooth(0.15, 0.45, s) + r * (1 - smooth(0.15, 0.45, s))) + BAGGY.hem * smooth(0.82, 0.97, s);
    const r2 = r + (want - r) * smooth(0.02, 0.14, s); // (from below her seat: the skirt hangs from the hips as it did)
    let x = ax[0] + (dx / r) * r2;
    if (side === 'L') x = Math.max(x, 0.012); else x = Math.min(x, -0.012); // (never into the other leg)
    bodyData.P[v * 3] = x; bodyData.P[v * 3 + 2] = ax[1] + (dz / r) * r2;
  }
}
// The rest of the suit, and the gloves, by where their textures are in the atlas (pixels, x0 x1 y0 y1) and what carries them.
const SUIT_AREAS = [
  [402, 822, 475, 694], // round the hips and waist
  [13, 174, 11, 61], [849, 1010, 11, 61], // the tops of the legs
  [499, 627, 418, 564], // the chest, under the jacket
  [429, 556, 717, 759], // the neck
  [474, 549, 165, 268], // what shows between the lapels
];
const NECK_AREA = SUIT_AREAS[4];
const GLOVE_AREAS = [[423, 481, 475, 580], [645, 702, 475, 580], [870, 1010, 606, 690], [850, 1004, 567, 595]]; // (the wrists, under the cuffs)
const HAND = /^(hand|thumb|index|middle|ring|pinky)[123]?[LR]$/, FOREARM = /^(lowerArm|hand|thumb|index|middle|ring|pinky)[123]?[LR]$/;
const uvArea = (vs) => { const u = vs.map((v) => bodyData.UV[v * 2] * 1024), w = vs.map((v) => bodyData.UV[v * 2 + 1] * 1024); return [Math.min(...u), Math.max(...u), Math.min(...w), Math.max(...w)]; };
const within = (a, areas) => areas.some(([x0, x1, y0, y1]) => a[0] >= x0 - 3 && a[1] <= x1 + 3 && a[2] >= y0 - 3 && a[3] <= y1 + 3);
const suitPiece = new Set(), glovePiece = new Set();
let neckPiece = -1;
for (const [p, vs] of bodyPieces.all) {
  if (legPiece.has(p) || shoePiece.has(p)) continue;
  let onHand = 0, onForearm = 0, total = 0;
  for (const v of vs) for (let k = 0; k < 4; k++) { const w = bodyData.W[v * 4 + k], n = jointName(g, bodyData.J[v * 4 + k]); total += w; if (HAND.test(n)) onHand += w; if (FOREARM.test(n)) onForearm += w; }
  const area = uvArea(vs);
  if (onHand > 0.5 * total || (onHand > 0 && onForearm > 0.99 * total && within(area, GLOVE_AREAS))) glovePiece.add(p);
  else if (within(area, SUIT_AREAS)) { suitPiece.add(p); if (within(area, [NECK_AREA])) neckPiece = p; }
}
if (glovePiece.size !== 10 || neckPiece < 0) throw new Error(`expected her two hands and eight wrist pieces, and her neck; found ${glovePiece.size} glove pieces${neckPiece < 0 ? ', no neck' : ''}`);
// (The ring in her hair, off: the pieces on her head alone, up at her left temple.)
const ringPiece = new Set();
for (const [p, vs] of bodyPieces.all) {
  const onHead = vs.every((v) => [0, 1, 2, 3].some((k) => bodyData.W[v * 4 + k] > 0.99 && jointName(g, bodyData.J[v * 4 + k]) === 'head'));
  if (onHead && vs.every((v) => bodyData.P[v * 3 + 1] > 3.95 && bodyData.P[v * 3] > 0.2)) ringPiece.add(p);
}
if (ringPiece.size !== 3) throw new Error(`expected the ring in her hair in three pieces, found ${ringPiece.size}`);

// ---- Her waist, drawn in: the jacket was a straight box from her chest to its hem (wider at her sides by the hem than under her arms).
// ---- The turtleneck under it is taken in a little round her waist, and the jacket (outside and lining together, so it keeps its
// ---- thickness) taken in by most of what it stands off her there, at each angle and height: a lot at her sides and back, next to nothing
// ---- at her front, where it was already close. Fully from the hem to above the belt, easing off to nothing under her bust; never over
// ---- her arms. Before the hem is measured, so the belt and the skirt are made to the waist as it is now.
const CINCH = { body: 0.1, keep: 0.058, take: 0.92 }; // (the turtleneck's waist this much narrower; the jacket's outside kept this far off it; this much of the rest taken)
{
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const AX = [0, worldAt(node('spine'))[2]]; // (her middle, front to back, at the waist)
  const ARM = /^(shoulder|upperArm|lowerArm|hand|thumb|index|middle|ring|pinky)/;
  const armOf = (v) => { let a = 0; for (let k = 0; k < 4; k++) if (ARM.test(jointName(g, bodyData.J[v * 4 + k]))) a += bodyData.W[v * 4 + k]; return a; };
  const P0 = bodyData.P, I0 = bodyData.I;
  const isSuit = (p) => suitPiece.has(p) && p !== neckPiece, isJacket = (p) => !suitPiece.has(p) && !legPiece.has(p) && !glovePiece.has(p) && !shoePiece.has(p);
  // The turtleneck (and the top of the jeans) round her waist, a little in toward her middle.
  const bodyIn = (y) => smooth(2.5, 2.7, y) * (1 - smooth(2.8, 3.0, y));
  for (const [p, vs] of bodyPieces.all) if (isSuit(p)) for (const v of vs) {
    const f = 1 - CINCH.body * bodyIn(P0[v * 3 + 1]) * (1 - armOf(v));
    P0[v * 3] = AX[0] + (P0[v * 3] - AX[0]) * f; P0[v * 3 + 2] = AX[1] + (P0[v * 3 + 2] - AX[1]) * f;
  }
  // How far out the body (the suit, legs and all) and the jacket's outside are, round her middle, on a grid of angles and heights.
  const trisOf = (keep) => { const out = []; for (let t = 0; t < I0.length; t += 3) { const p = bodyPieces.of[I0[t]]; if (!keep(p)) continue;
    const ys = [0, 1, 2].map((k) => P0[I0[t + k] * 3 + 1]); if (Math.max(...ys) < 2.3 || Math.min(...ys) > 3.15) continue;
    if ([0, 1, 2].some((k) => armOf(I0[t + k]) > 0.5)) continue; out.push(t); } return out; };
  const bodyTris = trisOf((p) => isSuit(p) || legPiece.has(p)), jacketTris = trisOf(isJacket);
  const far = (tris, phi, y) => { // (the furthest hit out along the ray, under half a unit; 0 for none)
    const o = [AX[0], y, AX[1]], d = [Math.sin(phi), 0, Math.cos(phi)]; let best = 0;
    for (const t of tris) {
      const a = I0[t] * 3, b = I0[t + 1] * 3, c = I0[t + 2] * 3;
      const e1 = [P0[b] - P0[a], P0[b + 1] - P0[a + 1], P0[b + 2] - P0[a + 2]], e2 = [P0[c] - P0[a], P0[c + 1] - P0[a + 1], P0[c + 2] - P0[a + 2]];
      const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
      if (Math.abs(det) < 1e-12) continue;
      const f = 1 / det, sv = [o[0] - P0[a], o[1] - P0[a + 1], o[2] - P0[a + 2]], u = f * (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]);
      if (u < 0 || u > 1) continue;
      const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]], w = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]);
      if (w < 0 || u + w > 1) continue;
      const tt = f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]); if (tt > best && tt < 0.5) best = tt;
    }
    return best;
  };
  const NA = 72, Y0 = 2.4, Y1 = 3.1, NY = 36, gy = (k) => Y0 + ((Y1 - Y0) * k) / NY;
  let take = Array.from({ length: NA }, (_, i) => Float64Array.from({ length: NY + 1 }, (_, k) => {
    const phi = (i / NA) * 2 * Math.PI, y = gy(k), rj = far(jacketTris, phi, y), rb = far(bodyTris, phi, y);
    return rj > 0 && rb > 0 ? Math.max(0, rj - rb - CINCH.keep) * CINCH.take : 0;
  }));
  // (Where the jacket isn't, below its hem, as just above it: so its hem is taken in as its body is. Then smoothed, round and down.)
  for (const col of take) for (let k = NY - 1; k >= 0; k--) if (col[k] === 0 && gy(k) < 2.75) col[k] = col[k + 1];
  for (let pass = 0; pass < 4; pass++) take = take.map((col, i) => Float64Array.from(col, (x, k) => {
    const a = take[(i + NA - 1) % NA][k], b = take[(i + 1) % NA][k], up = col[Math.min(NY, k + 1)], dn = col[Math.max(0, k - 1)];
    return (4 * x + a + b + up + dn) / 8;
  }));
  const takeAt = (phi, y) => {
    const x = ((((phi / (2 * Math.PI)) % 1) + 1) % 1) * NA, i = Math.floor(x) % NA, j = (i + 1) % NA, f = x - Math.floor(x);
    const ky = Math.min(NY, Math.max(0, ((y - Y0) / (Y1 - Y0)) * NY)), k = Math.min(NY - 1, Math.floor(ky)), fy = ky - k;
    const c = (col) => col[k] + (col[k + 1] - col[k]) * fy;
    return c(take[i]) * (1 - f) + c(take[j]) * f;
  };
  const jacketIn = (y) => 1 - smooth(2.78, 3.02, y);
  let most = 0;
  for (const [p, vs] of bodyPieces.all) if (isJacket(p)) for (const v of vs) {
    const y = P0[v * 3 + 1], dx = P0[v * 3] - AX[0], dz = P0[v * 3 + 2] - AX[1], r = Math.hypot(dx, dz);
    if (y > 3.05 || r < 1e-5) continue;
    const by = takeAt(Math.atan2(dx, dz), y) * jacketIn(y) * (1 - armOf(v));
    P0[v * 3] = AX[0] + (dx / r) * (r - by); P0[v * 3 + 2] = AX[1] + (dz / r) * (r - by);
    most = Math.max(most, by);
  }
  console.log(`  waist: the jacket taken in by up to ${most.toFixed(3)}, the turtleneck by ${(CINCH.body * 100).toFixed(0)}%`);
}
const P = bodyData.P, I = bodyData.I, JB = bodyData.J, WB = bodyData.W;
const CZ = -0.03; // (The middle the rays are cast from, front to back: the jacket's hem is about round it.)
const near = [];
for (let t = 0; t < I.length; t += 3) {
  const ys = [0, 1, 2].map((k) => P[I[t + k] * 3 + 1]), rs = [0, 1, 2].map((k) => Math.hypot(P[I[t + k] * 3], P[I[t + k] * 3 + 2] - CZ));
  if (Math.max(...ys) > 0.8 && Math.min(...ys) < 2.95 && Math.min(...rs) < 0.6) near.push(t); // (not the arms)
}
const nearLegs = near.filter((t) => { const p = bodyPieces.of[I[t]]; return legPiece.has(p) || suitPiece.has(p); }); // (her suit, legs and hips: what the skirt keeps clear of, not the jacket's own edge)
/** How far out from the middle the mesh's outermost surface is, at height y, angle phi (0: the front, +x her left). */
function cast(phi, y, tris = near) {
  const o = [0, y, CZ], d = [Math.sin(phi), 0, Math.cos(phi)];
  let best = 0;
  for (const t of tris) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const f = 1 / det, s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]];
    const u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
    if (u < 0 || u > 1) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]);
    if (v < 0 || u + v > 1) continue;
    const tt = f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]);
    if (tt > best && tt < 0.6) best = tt;
  }
  return best;
}

// ---- The jacket's hem: at each angle, the height where the outermost surface steps in (the jacket ends), and how far out it is there.
const HEMS = 72;
const hemY = new Float64Array(HEMS), hemR = new Float64Array(HEMS), good = new Uint8Array(HEMS);
for (let i = 0; i < HEMS; i++) {
  const phi = (i / HEMS) * 2 * Math.PI;
  let prev = cast(phi, 2.85);
  for (let y = 2.845; y > 2.3; y -= 0.005) {
    const r = cast(phi, y);
    if (prev - r > 0.025 && y < 2.72 && prev < 0.45) { hemY[i] = y + 0.005; hemR[i] = prev; good[i] = 1; break; }
    prev = r;
  }
}
// (Where an arm got in the way, from the angles either side.)
for (let i = 0; i < HEMS; i++) {
  if (good[i]) continue;
  let a = i, b = i;
  while (!good[(a + HEMS) % HEMS]) a--;
  while (!good[b % HEMS]) b++;
  const f = (i - a) / (b - a), A = (a + HEMS) % HEMS, B = b % HEMS;
  hemY[i] = hemY[A] + (hemY[B] - hemY[A]) * f;
  hemR[i] = hemR[A] + (hemR[B] - hemR[A]) * f;
}
const smooth3 = (arr) => Float64Array.from(arr, (_, i) => (arr[(i + HEMS - 1) % HEMS] + 2 * arr[i] + arr[(i + 1) % HEMS]) / 4);
const hy = smooth3(smooth3(hemY)), hr = smooth3(smooth3(hemR));
const hem = (phi) => {
  const x = (((phi / (2 * Math.PI)) % 1) + 1) % 1 * HEMS, i = Math.floor(x) % HEMS, j = (i + 1) % HEMS, f = x - Math.floor(x);
  return [hy[i] + (hy[j] - hy[i]) * f, hr[i] + (hr[j] - hr[i]) * f];
};

// ---- The coat hangs open, as Sonia's does, the whole way down: the jacket's two fronts slid round her away from the middle, its edges
// ---- this far round from the front (radians), easing off to nothing by her sides, and the skirt's edges going on down from there.
const OPEN_JACKET = 0.4, OPEN_SIDE = Math.PI / 2;
/** Where a point on the jacket goes, the coat open (its side of the front: +1 her left, -1 her right): slid round, its distance out and height kept. */
function openAngle(phi, side) {
  const a = side * phi;
  if (a < -0.25 || a > OPEN_SIDE) return phi;
  return side * (a + OPEN_JACKET * (1 - Math.max(0, a) / OPEN_SIDE));
}

// ---- The skirt's shape.
// Its hem, level, just above her knees (at 1.3): the coat 15% shorter than a full-length one to below them (at 1.0), measured from the top
// of its collar to the hem.
const LONG_HEM = 1.0, SHORTER = 0.15;
let coatTop = 0;
for (const [p, vs] of bodyPieces.all) if (!suitPiece.has(p) && !legPiece.has(p) && !glovePiece.has(p) && !shoePiece.has(p) && !ringPiece.has(p)) for (const v of vs) coatTop = Math.max(coatTop, P[v * 3 + 1]);
const HEM_Y = coatTop - (1 - SHORTER) * (coatTop - LONG_HEM);
const FLARE = 0.16; // how much further out it is for each unit down
const CLEAR = 0.035; // how far it's kept off her hips and legs at rest
const TOP = 0.08; // how far up inside the jacket it starts
const IN = 0.02; // how far inside the jacket's outside it is at the hem (under the belt)
const LINING = 0.012; // the cloth's thickness
const GAP = 0.004; // half the gap at its front, at the top (radians, ~ the cloth's thickness)
const meanHem = hy.reduce((x, y) => x + y, 0) / HEMS;
const COLS = 48, ROWS = Math.round((22 * (meanHem - HEM_Y)) / (meanHem - LONG_HEM)); // columns round it; rows from the jacket's hem down (plus one more up inside the jacket), as close as the full-length coat's 22
const step = 0.01;
/** The skirt's radius at each height (from TOP above the hem down to HEM_Y), at angle phi. */
function profile(phi) {
  const [y0, r0] = hem(phi), n = Math.ceil((y0 - HEM_Y) / step) + 1;
  const ys = Float64Array.from({ length: n }, (_, k) => y0 - ((y0 - HEM_Y) * k) / (n - 1));
  const need = new Float64Array(n);
  let most = 0;
  for (let k = 0; k < n; k++) { most = Math.max(most, cast(phi, ys[k], nearLegs) + CLEAR); need[k] = most; }
  const base = Float64Array.from(ys, (y) => Math.max(r0 - IN + FLARE * (y0 - y), need[ys.indexOf(y)]));
  // (Smoothed down its length, then kept clear again.)
  const w = 8, sm = Float64Array.from(base, (_, k) => { let s = 0, c = 0; for (let q = -w; q <= w; q++) { const x = Math.min(n - 1, Math.max(0, k + q)); s += base[x]; c++; } return Math.max(s / c, need[k], r0 - IN); });
  return (y) => {
    if (y >= y0) return r0 - IN - ((y - y0) / TOP) * 0.012;
    const x = ((y0 - y) / (y0 - HEM_Y)) * (n - 1), k = Math.min(n - 2, Math.floor(x)), f = x - k;
    return sm[k] + (sm[k + 1] - sm[k]) * f;
  };
}
// The front: closed under the belt, opening below it as Sonia's coat hangs open, its edges out over her thighs by the hem.
const OPEN = OPEN_JACKET + 0.12; // half the gap at the skirt's hem (radians round from the front): a little wider than the jacket's
const opening = (i) => (i <= 1 ? OPEN_JACKET : OPEN_JACKET + (OPEN - OPEN_JACKET) * ((i - 1) / (ROWS - 1)) ** 0.8);
/** Column j's angle at row i: the columns spread evenly round from one front edge to the other (u, 0 to 1: her left edge, round the back, to her right). */
const phiAt = (u, i) => { const e = opening(i); return e + (2 * Math.PI - 2 * e) * u; };
const skirtPhi = (j, i) => phiAt(j / COLS, i);
// The skirt's radius at any angle and height, from profiles every 2.5° round.
const PROFILES = 144, profiles = Array.from({ length: PROFILES }, (_, k) => profile((k / PROFILES) * 2 * Math.PI));
const radiusAt = (phi, y) => { const x = ((((phi / (2 * Math.PI)) % 1) + 1) % 1) * PROFILES, k = Math.floor(x) % PROFILES, f = x - Math.floor(x); return profiles[k](y) * (1 - f) + profiles[(k + 1) % PROFILES](y) * f; };
/** Row i's height at an angle: row 0 inside the jacket, row 1 at its hem, the last at the skirt's hem. */
const rowY = (phi, i) => { const [y0] = hem(phi); return i === 0 ? y0 + TOP : y0 + ((HEM_Y - y0) * (i - 1)) / (ROWS - 1); };
// The radii, smoothed round across the columns too.
const radius = Array.from({ length: COLS + 1 }, (_, j) => Array.from({ length: ROWS + 1 }, (_, i) => radiusAt(skirtPhi(j, i), rowY(skirtPhi(j, i), i))));
for (let pass = 0; pass < 2; pass++) {
  const prev = radius.map((c) => c.slice());
  for (let j = 0; j <= COLS; j++) for (let i = 0; i <= ROWS; i++) {
    const a = prev[Math.max(0, j - 1)][i], b = prev[Math.min(COLS, j + 1)][i];
    radius[j][i] = Math.max(prev[j][i], (a + 2 * prev[j][i] + b) / 4);
  }
}
const dirOf = (phi) => [Math.sin(phi), 0, Math.cos(phi)];
const at = (phi, r, y) => { const d = dirOf(phi); return [d[0] * r, y, CZ + d[2] * r]; };
const skirtAt = (j, i, inset = 0) => { const phi = skirtPhi(j, i); return at(phi, radius[j][i] - inset, rowY(phi, i)); };

// ---- The chains: four a side, joints a third of the way down each, parented to the spine (as the jacket is).
const CHAINS = [['A', 0.06], ['B', 0.19], ['C', 0.31], ['D', 0.44]]; // (how far round from her left front edge: u)
const chainNodes = []; // [side, letter, u, [node index ×4]]
const firstNew = g.nodes.length;
for (const [side, flip] of [['L', false], ['R', true]]) for (const [letter, u0] of CHAINS) {
  const u = flip ? 1 - u0 : u0;
  const pts = [0, Math.round(ROWS / 3), Math.round((2 * ROWS) / 3), ROWS].map((i) => { const phi = phiAt(u, i), y = rowY(phi, i); return at(phi, radiusAt(phi, y), y); });
  const ids = [];
  pts.forEach((p, k) => {
    const name = k < 3 ? `cloth_${side}Coat${letter}${k + 1}` : `cloth_${side}Coat${letter}3_end`;
    const parent = k === 0 ? SPINE : ids[k - 1], pw = worldAt(parent);
    g.nodes.push({ name, translation: p.map((x, c) => x - pw[c]) });
    const id = g.nodes.length - 1;
    (g.nodes[parent].children ??= []).push(id);
    parentOf.set(id, parent);
    ids.push(id);
  });
  chainNodes.push([side, letter, u, ids]);
}
// The jacket's chains: plain bones now.
for (const n of g.nodes) if (/^cloth_(left|right|front|back)_cloth(_end)?$/.test(n.name)) n.name = n.name.replace(/^cloth_(\w+?)_cloth/, 'coat_$1');
// The skin: the new joints, and their inverse bind matrices (the rest's translations, undone).
const skin = g.skins[0];
const oldIbm = read(skin.inverseBindMatrices);
const jointOf = new Map();
for (let n = firstNew; n < g.nodes.length; n++) { jointOf.set(n, skin.joints.length); skin.joints.push(n); }
const ibm = new Float32Array(skin.joints.length * 16);
ibm.set(oldIbm);
for (let k = oldIbm.length / 16; k < skin.joints.length; k++) {
  const w = worldAt(skin.joints[k]);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -w[0], -w[1], -w[2], 1], k * 16);
}

/** A skirt vertex's weights, at u round it (0 to 1) and s down it: the two chains either side of it (not across the front), the two bones either side down each. */
function skirtWeights(u, s) {
  const order = [...chainNodes].sort((a, b) => a[2] - b[2]), us = order.map((c) => c[2]);
  let pick;
  if (u <= us[0]) pick = [[order[0], 1]];
  else if (u >= us[us.length - 1]) pick = [[order[order.length - 1], 1]];
  else for (let k = 0; k + 1 < us.length; k++) if (u >= us[k] && u <= us[k + 1]) { const f = (u - us[k]) / (us[k + 1] - us[k]); pick = [[order[k], 1 - f], [order[k + 1], f]]; break; }
  const t = Math.min(2, Math.max(0, s * 3 - 0.5)), b = Math.min(1, Math.floor(t)), f = t - b;
  const out = [];
  for (const [c, w] of pick) { out.push([jointOf.get(c[3][b]), w * (1 - f)], [jointOf.get(c[3][b + 1]), w * f]); }
  return out;
}
/** A belt vertex's weights: the jacket's, at its nearest vertex near the hem. */
const jacketVerts = [];
for (let v = 0; v < P.length / 3; v++) {
  const y = P[v * 3 + 1], r = Math.hypot(P[v * 3], P[v * 3 + 2] - CZ);
  if (y > 2.45 && y < 2.8 && r < 0.5 && r > 0.18) jacketVerts.push(v);
}
function jacketWeights(p) {
  let best = -1, bd = Infinity;
  for (const v of jacketVerts) { const d = Math.hypot(P[v * 3] - p[0], P[v * 3 + 1] - p[1], P[v * 3 + 2] - p[2]); if (d < bd) { bd = d; best = v; } }
  const out = [];
  for (let k = 0; k < 4; k++) if (WB[best * 4 + k] > 0) out.push([JB[best * 4 + k], WB[best * 4 + k]]);
  return out;
}

// ---- The new primitive.
const pos = [], uv = [], wts = [], tris = [];
const addV = (p, u, w) => {
  pos.push(p); uv.push(u);
  const ws = [...w].filter(([, x]) => x > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = ws.reduce((s, [, x]) => s + x, 0);
  wts.push(ws.map(([j, x]) => [j, x / sum]));
  return pos.length - 1;
};
/** A quad a b c d (in turn round it), its triangles wound to face `out` (a direction, or a function of its middle). */
function quad(a, b, c, d, out) {
  const A = pos[a], B = pos[b], C = pos[c];
  const n = cross(sub(B, A), sub(C, A)), m = [0, 1, 2].map((k) => (pos[a][k] + pos[b][k] + pos[c][k] + pos[d][k]) / 4);
  const o = typeof out === 'function' ? out(m) : out;
  if (dot(n, o) >= 0) tris.push(a, b, c, a, c, d); else tris.push(a, c, b, a, d, c);
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const radial = (m) => [m[0], 0, m[2] - CZ];
const inward = (m) => [-m[0], 0, CZ - m[2]];

// Its texture: the outside from the plain middle of the jacket's back panel, its seam down the skirt's back; the lining from the jacket's.
const OUT_U = [0.212, 0.372], OUT_V = [0.495, 0.585], LIN_U = [0.06, 0.34], LIN_V = [0.700, 0.728];
const outUV = (j, i) => [OUT_U[0] + ((OUT_U[1] - OUT_U[0]) * j) / COLS, OUT_V[0] + ((OUT_V[1] - OUT_V[0]) * i) / ROWS];
const linUV = (j, i) => [LIN_U[0] + ((LIN_U[1] - LIN_U[0]) * j) / COLS, LIN_V[0] + ((LIN_V[1] - LIN_V[0]) * i) / ROWS];
const sOf = (j, i) => { const phi = skirtPhi(j, i), y = rowY(phi, i), y0 = rowY(phi, 0); return (y0 - y) / (y0 - HEM_Y); };

// The outside and the lining.
const outer = [], inner = [];
for (let j = 0; j <= COLS; j++) {
  outer.push([]); inner.push([]);
  for (let i = 0; i <= ROWS; i++) {
    const w = skirtWeights(j / COLS, sOf(j, i));
    outer[j].push(addV(skirtAt(j, i), outUV(j, i), w));
    inner[j].push(addV(skirtAt(j, i, LINING), linUV(j, i), w));
  }
}
for (let j = 0; j < COLS; j++) for (let i = 0; i < ROWS; i++) {
  quad(outer[j][i], outer[j + 1][i], outer[j + 1][i + 1], outer[j][i + 1], radial);
  quad(inner[j][i], inner[j + 1][i], inner[j + 1][i + 1], inner[j][i + 1], inward);
}
// The hem and the front edges, closed between the two (vertices of their own, for a crisp edge).
const rimUV = [0.29, 0.54];
for (let j = 0; j < COLS; j++) {
  const i = ROWS, w0 = skirtWeights(j / COLS, 1), w1 = skirtWeights((j + 1) / COLS, 1);
  const a = addV(skirtAt(j, i), rimUV, w0), b = addV(skirtAt(j + 1, i), rimUV, w1), c = addV(skirtAt(j + 1, i, LINING), rimUV, w1), d = addV(skirtAt(j, i, LINING), rimUV, w0);
  quad(a, b, c, d, [0, -1, 0]);
}
for (const j of [0, COLS]) for (let i = 0; i < ROWS; i++) {
  const phi = skirtPhi(j, i), t = [Math.cos(phi), 0, -Math.sin(phi)], away = j === 0 ? t.map((x) => -x) : t;
  const w0 = skirtWeights(j / COLS, sOf(j, i)), w1 = skirtWeights(j / COLS, sOf(j, i + 1));
  const a = addV(skirtAt(j, i), rimUV, w0), b = addV(skirtAt(j, i + 1), rimUV, w1), c = addV(skirtAt(j, i + 1, LINING), rimUV, w1), d = addV(skirtAt(j, i, LINING), rimUV, w0);
  quad(a, b, c, d, away);
}

// The belt: round the jacket's hem, over the seam, undone: from one front edge round the back to the other, its ends at the coat's edges.
const BELT = { up: 0.065, down: 0.02, out: 0.014, in: 0.022 }, BELT_COLS = 64;
const beltUV = [[0.25, 0.56], [0.275, 0.575]];
const belt = [];
for (let k = 0; k <= BELT_COLS; k++) {
  const phi = OPEN_JACKET + ((2 * Math.PI - 2 * OPEN_JACKET) * k) / BELT_COLS, [y0, r0] = hem(phi);
  const ring = [[r0 - BELT.in, y0 + BELT.up], [r0 + BELT.out, y0 + BELT.up], [r0 + BELT.out, y0 - BELT.down], [r0 - BELT.in, y0 - BELT.down]].map(([r, y]) => at(phi, r, y));
  const w = jacketWeights(at(phi, r0, y0 + 0.02));
  const u = beltUV[0][0] + ((beltUV[1][0] - beltUV[0][0]) * k) / BELT_COLS;
  // (Each face its own vertices: top, outside, bottom.)
  belt.push([[ring[0], ring[1]], [ring[1], ring[2]], [ring[2], ring[3]]].map(([p, q]) => [addV(p, [u, beltUV[0][1]], w), addV(q, [u, beltUV[1][1]], w)]));
}
for (let k = 0; k < BELT_COLS; k++) {
  const faces = [[0, 1, 0], radial, [0, -1, 0]];
  for (let f = 0; f < 3; f++) quad(belt[k][f][0], belt[k + 1][f][0], belt[k + 1][f][1], belt[k][f][1], faces[f]);
}
// (Its ends closed: the outside's edge to the inside's, facing on round past the coat's edge.)
for (const [k, way] of [[0, -1], [BELT_COLS, 1]]) {
  const phi = OPEN_JACKET + ((2 * Math.PI - 2 * OPEN_JACKET) * k) / BELT_COLS, t = [Math.cos(phi), 0, -Math.sin(phi)].map((x) => x * way);
  const ids = [belt[k][0][0], belt[k][0][1], belt[k][2][0], belt[k][2][1]].map((v) => addV(pos[v], uv[v], wts[v]));
  quad(ids[0], ids[1], ids[2], ids[3], t);
}

// Normals: each vertex's faces', by area.
const nrm = pos.map(() => [0, 0, 0]);
for (let t = 0; t < tris.length; t += 3) {
  const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]], n = cross(sub(pos[b], pos[a]), sub(pos[c], pos[a]));
  for (const v of [a, b, c]) for (let k = 0; k < 3; k++) nrm[v][k] += n[k];
}
for (const n of nrm) { const l = Math.hypot(...n) || 1; for (let k = 0; k < 3; k++) n[k] /= l; }

// ---- What she wears under the coat: her suit's legs and hips as jeans, its top as a turtleneck, its hands as black gloves.
// ---- And Lass's shoes for Emma's: her sneakers taken off, Lass's oxfords (from Lass's own model and texture) put on.
// (The suit cut at her waist, under the belt: below, jeans; above, the turtleneck.)
const WAIST = 2.6;
const keepTris = [], jeansTris = [], topTris = [], gloveTris = [];
for (let t = 0; t < bodyData.I.length; t += 3) {
  const p = bodyPieces.of[bodyData.I[t]];
  const y = (bodyData.P[bodyData.I[t] * 3 + 1] + bodyData.P[bodyData.I[t + 1] * 3 + 1] + bodyData.P[bodyData.I[t + 2] * 3 + 1]) / 3;
  if (legPiece.has(p)) jeansTris.push(t);
  else if (suitPiece.has(p)) (y < WAIST ? jeansTris : topTris).push(t);
  else if (glovePiece.has(p)) gloveTris.push(t);
  else if (!shoePiece.has(p) && !ringPiece.has(p)) keepTris.push(t);
}
/** A primitive from some of a primitive's triangles (its vertices compacted), joints mapped by `joint`, positions by `move`. */
function subPrim(d, tris, joint = (j) => j, move = (p) => p) {
  const map = new Map(), at = (v) => { if (!map.has(v)) map.set(v, map.size); return map.get(v); };
  const I = new Uint32Array(tris.length * 3);
  tris.forEach((t, k) => { for (let c = 0; c < 3; c++) I[k * 3 + c] = at(d.I[t + c]); });
  const n = map.size, P = new Float32Array(n * 3), N = new Float32Array(n * 3), UV = new Float32Array(n * 2), J = new Uint16Array(n * 4), W = new Float32Array(n * 4);
  for (const [v, i] of map) {
    P.set(move([d.P[v * 3], d.P[v * 3 + 1], d.P[v * 3 + 2]]), i * 3);
    N.set(d.N.subarray(v * 3, v * 3 + 3), i * 3); UV.set(d.UV.subarray(v * 2, v * 2 + 2), i * 2);
    for (let k = 0; k < 4; k++) { J[i * 4 + k] = d.W[v * 4 + k] > 0 ? joint(d.J[v * 4 + k]) : 0; W[i * 4 + k] = d.W[v * 4 + k]; }
  }
  return { P, N, UV, J, W, I };
}
const primsToAdd = []; // [data, material]
// The jacket opened: its fronts split down the middle (each vertex near it doubled, one for each side's triangles, so a triangle across
// the middle goes whole with its side) and slid apart
// round her (openAngle), easing back along the sleeves to where they were by the elbows; the back and all else stay as they are.
function openJacket(d, tris) {
  const map = new Map(), P2 = [], N2 = [], UV2 = [], J2 = [], W2 = [], I2 = [];
  const ease = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const moved = (v, side) => {
    const x = d.P[v * 3], y = d.P[v * 3 + 1], z = d.P[v * 3 + 2];
    if (y < 2.4 || y > 3.66) return [[x, y, z], [...d.N.subarray(v * 3, v * 3 + 3)]];
    const phi = Math.atan2(x, z - CZ), r = Math.hypot(x, z - CZ), turn = (openAngle(phi, side) - phi) * (1 - ease(0.42, 0.6, Math.abs(x)));
    const c = Math.cos(turn), sn = Math.sin(turn), nx = d.N[v * 3], nz = d.N[v * 3 + 2];
    return [[Math.sin(phi + turn) * r, y, CZ + Math.cos(phi + turn) * r], [nx * c + nz * sn, d.N[v * 3 + 1], -nx * sn + nz * c]];
  };
  for (const t of tris) {
    const side = d.P[d.I[t] * 3] + d.P[d.I[t + 1] * 3] + d.P[d.I[t + 2] * 3] >= 0 ? 1 : -1;
    for (let c = 0; c < 3; c++) {
      const v = d.I[t + c], seam = Math.abs(d.P[v * 3]) < 0.05 && d.P[v * 3 + 2] > CZ, key = seam ? v * 2 + (side > 0 ? 1 : 0) : v * 2;
      if (!map.has(key)) {
        const [p, n] = moved(v, seam ? side : d.P[v * 3] >= 0 ? 1 : -1);
        map.set(key, P2.length / 3);
        P2.push(...p); N2.push(...n); UV2.push(d.UV[v * 2], d.UV[v * 2 + 1]);
        for (let k = 0; k < 4; k++) { J2.push(d.J[v * 4 + k]); W2.push(d.W[v * 4 + k]); }
      }
      I2.push(map.get(key));
    }
  }
  return { P: Float32Array.from(P2), N: Float32Array.from(N2), UV: Float32Array.from(UV2), J: Uint16Array.from(J2), W: Float32Array.from(W2), I: Uint32Array.from(I2) };
}
const bodyKept = openJacket(bodyData, keepTris);
/** Each skin joint's fellow on her other side (shoulderL for shoulderR, hair_left_ for hair_right_, itself for her middle's). */
const mirrorJoint = (() => {
  const names = g.skins[0].joints.map((j) => g.nodes[j].name), index = new Map(names.map((n, i) => [n, i]));
  const across = (n) => (/L$/.test(n) ? n.slice(0, -1) + 'R' : /R$/.test(n) ? n.slice(0, -1) + 'L' : /left/.test(n) ? n.replace('left', 'right') : /right/.test(n) ? n.replace('right', 'left') : n);
  return names.map((n) => { const j = index.get(across(n)); if (j === undefined) throw new Error(`no joint across from ${n}`); return j; });
})();
// The closed jacket was double-breasted, her left front lapped over her right: her left front's edge ran out across her middle and
// back (a notch, and a step in it where the overlap's edge had lain, from under the lapel down to the lower button), with a sliver of
// the overlap's facing on it. Opened, all that was creases and edges on one side only. So the sliver (the one piece of the jacket's
// front the split leaves with no fellow on her other side) is taken off, and the front it lay on made again as its fellow mirrored
// across her middle (its weights to the joints of the other side, its texture the same).
let bodyCoat;
{
  const K = bodyKept, nv = K.P.length / 3, { of, all } = pieces(K.I, nv);
  const box = new Map([...all].map(([p, vs]) => [p, [0, 1, 2].flatMap((k) => [Math.min(...vs.map((v) => K.P[v * 3 + k])), Math.max(...vs.map((v) => K.P[v * 3 + k]))])]));
  const fellow = (p) => { const b = box.get(p), m = [-b[1], -b[0], ...b.slice(2)]; return [...box].find(([q, c]) => q !== p && c.every((x, k) => Math.abs(x - m[k]) < 0.02))?.[0]; };
  const oneSided = (b) => b[0] > 0 || b[1] < 0;
  const slivers = [...box].filter(([p, b]) => oneSided(b) && b[5] > 0.1 && b[3] < 3.1 && b[2] > 2.6 && fellow(p) === undefined).map(([p]) => p);
  if (slivers.length !== 1) throw new Error(`expected one sliver of the overlap on the jacket's front, found ${slivers.length}`);
  const s = box.get(slivers[0]);
  const under = [...box].filter(([p, b]) => p !== slivers[0] && oneSided(b) && b[0] <= s[0] + 0.02 && b[1] >= s[1] - 0.02 && b[2] <= s[2] + 0.02 && b[3] >= s[3] - 0.02 && fellow(p) !== undefined)
    .sort((a, b) => all.get(b[0]).length - all.get(a[0]).length)[0]?.[0];
  if (under === undefined) throw new Error('the front the overlap lay on: not found');
  const other = fellow(under);
  const P = [...K.P], N = [...K.N], UV = [...K.UV], J = [...K.J], W = [...K.W], I = [], copy = new Map();
  for (const v of all.get(other)) {
    copy.set(v, P.length / 3);
    P.push(-K.P[v * 3], K.P[v * 3 + 1], K.P[v * 3 + 2]); N.push(-K.N[v * 3], K.N[v * 3 + 1], K.N[v * 3 + 2]); UV.push(K.UV[v * 2], K.UV[v * 2 + 1]);
    for (let k = 0; k < 4; k++) { J.push(K.W[v * 4 + k] > 0 ? mirrorJoint[K.J[v * 4 + k]] : 0); W.push(K.W[v * 4 + k]); }
  }
  for (let t = 0; t < K.I.length; t += 3) {
    const p = of[K.I[t]];
    if (p === other) I.push(copy.get(K.I[t]), copy.get(K.I[t + 2]), copy.get(K.I[t + 1])); // (mirrored, so wound the other way)
    if (p !== slivers[0] && p !== under) I.push(K.I[t], K.I[t + 1], K.I[t + 2]);
  }
  console.log(`  the overlap: a sliver of ${all.get(slivers[0]).length} vertices off; her ${s[0] > 0 ? 'left' : 'right'} front (${all.get(under).length} vertices) made her other's (${all.get(other).length}) mirrored`);
  // The lining's front edges, split at the middle, reached a little past the outside's (which ended off the middle): a second edge
  // beside the coat's own, from under the lapels down to the hem. So each lining vertex on an open edge there, inside the outside, is
  // put on the outside's front edge (the nearest point of it), and the two edges are one.
  const key = (v) => `${Math.round(P[v * 3] * 1e4)},${Math.round(P[v * 3 + 1] * 1e4)},${Math.round(P[v * 3 + 2] * 1e4)}`;
  const uses = new Map(), pair = (a, b) => { const x = key(a), y = key(b); return x < y ? x + '|' + y : y + '|' + x; };
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) { const k = pair(I[t + e], I[t + (e + 1) % 3]); uses.set(k, (uses.get(k) ?? 0) + 1); }
  const panel = new Set([...all.get(other), ...copy.values()]), at = (v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const inFront = (v) => Math.abs(P[v * 3]) < 0.16 && P[v * 3 + 2] > 0.1 && P[v * 3 + 1] > 2.5 && P[v * 3 + 1] < 2.95;
  const edge = [], loose = new Set();
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = I[t + e], b = I[t + (e + 1) % 3];
    if (uses.get(pair(a, b)) !== 1 || !inFront(a) || !inFront(b)) continue;
    if (panel.has(a) && panel.has(b)) edge.push([at(a), at(b)]); else if (!panel.has(a) && !panel.has(b)) { loose.add(key(a)); loose.add(key(b)); }
  }
  const onEdge = (p) => { let best = null, bd = Infinity; for (const [a, b] of edge) { const ab = sub(b, a), t = Math.min(1, Math.max(0, dot(sub(p, a), ab) / dot(ab, ab))), q = a.map((x, k) => x + ab[k] * t), d = Math.hypot(...sub(p, q)); if (d < bd) { bd = d; best = q; } } return [best, bd]; };
  const snapped = new Map();
  for (const k of loose) {
    const p = k.split(',').map((x) => x / 1e4), [q, d] = onEdge(p);
    if (q && d < 0.07 && Math.hypot(p[0], p[2] - CZ) < Math.hypot(q[0], q[2] - CZ) - 0.004) snapped.set(k, q); // (only what's inside the outside)
  }
  for (let v = 0; v < P.length / 3; v++) { const q = snapped.get(key(v)); if (q) P.splice(v * 3, 3, ...q); }
  console.log(`  the lining's front edges: ${snapped.size} points put on the outside's (${edge.length} edges of it)`);
  const whole = { P: Float32Array.from(P), N: Float32Array.from(N), UV: Float32Array.from(UV), J: Uint16Array.from(J), W: Float32Array.from(W), I: Uint32Array.from(I) };
  bodyCoat = subPrim(whole, Array.from({ length: I.length / 3 }, (_, k) => k * 3)); // (the vertices left unused, off)
}
const lin = (c) => (c / 255) ** 2.2;
const flat = (name, rgb) => { g.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: [...rgb.map(lin), 1], metallicFactor: 0, roughnessFactor: 1 } }); return g.materials.length - 1; };

// Gloves: black leather.
primsToAdd.push([subPrim(bodyData, gloveTris), flat('gloves', [28, 26, 26])]);

// Jeans: dark, muted denim, nearly charcoal but still blue, a little faded where it faces forward (the fronts of the thighs and knees, as worn jeans are).
// They're made again, as one surface: the suit's hips were a bodysuit's (its leg line cut high over her hips, a band over its top, a
// crease round each thigh where her legs went in under it, bits of pockets), and every piece's edge and every crease of it drew a line.
// So: a tube round her hips from the waist down to her crotch, forking there into a tube round each leg down to its hem, each ring as
// far out as the jeans are (her suit's hips, its top and the pushed-out legs: the furthest surface, rays cast at them), smoothed round
// and down. At the crotch each leg's ring is its half of the hips' ring and, across between her legs, a seam on her middle that the
// two legs share. Her left side is made and her right mirrored from it. Weighted as the suit's hips and legs nearest them were.
const JEANS = { top: 2.62, hip: 0.03, leg: 0.05, cols: 32, passes: 3 };
/** The furthest hit along d from o, among some triangles (offsets into M.I) of M, under `most`; 0 for none. (Or the nearest.) */
function furthest(M, list, o, d, most = 0.6, nearest = false) {
  let best = 0;
  for (const t of list) {
    const a = M.I[t] * 3, b = M.I[t + 1] * 3, c = M.I[t + 2] * 3;
    const e1 = [M.P[b] - M.P[a], M.P[b + 1] - M.P[a + 1], M.P[b + 2] - M.P[a + 2]], e2 = [M.P[c] - M.P[a], M.P[c + 1] - M.P[a + 1], M.P[c + 2] - M.P[a + 2]];
    const h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const f = 1 / det, sv = [o[0] - M.P[a], o[1] - M.P[a + 1], o[2] - M.P[a + 2]], u = f * dot(sv, h);
    if (u < 0 || u > 1) continue;
    const q = cross(sv, e1), v = f * dot(d, q);
    if (v < 0 || u + v > 1) continue;
    const tt = f * dot(e2, q); if (tt > 0 && tt < most && (nearest ? !best || tt < best : tt > best)) best = tt;
  }
  return best;
}
const jeans = (() => {
  const D = bodyData, tri = (t) => [0, 1, 2].map((k) => [D.P[D.I[t + k] * 3], D.P[D.I[t + k] * 3 + 1], D.P[D.I[t + k] * 3 + 2]]);
  const sideways = (t) => { const [a, b, c] = tri(t), n = cross(sub(b, a), sub(c, a)); return Math.abs(n[1]) < 0.8 * Math.hypot(...n); };
  const legL = [...legPiece].find((p) => bodyPieces.all.get(p).reduce((s, v) => s + D.P[v * 3], 0) > 0);
  const hull = [], ownLeg = [];
  for (let t = 0; t < D.I.length; t += 3) {
    const p = bodyPieces.of[D.I[t]], ys = tri(t).map((q) => q[1]);
    if (p === legL) ownLeg.push(t);
    if ((legPiece.has(p) || (suitPiece.has(p) && p !== neckPiece)) && Math.min(...ys) < JEANS.top + 0.1 && Math.max(...ys) > 1.8 && sideways(t)) hull.push(t);
  }
  const [hipJ, kneeJ, footJ] = ['upperLegL', 'lowerLegL', 'footL'].map((n) => worldAt(node(n)));
  const axis = (y) => { const seg = y > kneeJ[1] ? [hipJ, kneeJ] : [kneeJ, footJ], f = Math.min(1, Math.max(0, (seg[0][1] - y) / (seg[0][1] - seg[1][1]))); return [seg[0][0] + (seg[1][0] - seg[0][0]) * f, y, seg[0][2] + (seg[1][2] - seg[0][2]) * f]; };
  const zMid = worldAt(node('hips'))[2];
  // (The crotch: the lowest of what's above a ray up between her legs, under her hips. The hems: the legs' lowest.)
  const under = []; for (let t = 0; t < D.I.length; t += 3) { const p = bodyPieces.of[D.I[t]]; if (legPiece.has(p) || (suitPiece.has(p) && p !== neckPiece)) under.push(t); }
  let crotch = Infinity, hem = Infinity;
  for (const p of legPiece) for (const v of bodyPieces.all.get(p)) hem = Math.min(hem, D.P[v * 3 + 1]);
  for (let z = zMid - 0.1; z <= zMid + 0.1; z += 0.01) { const t = furthest(D, under, [0, 1.5, z], [0, 1, 0], 1.2, true); if (t) crotch = Math.min(crotch, 1.5 + t); }
  if (!(crotch < 2.4)) throw new Error('the jeans: no crotch found');
  // The left leg's ring at the crotch: out from its axis at each angle to the jeans, or to her middle if that's nearer (the seam).
  const ML = JEANS.cols, dir = (j) => [Math.sin((2 * Math.PI * j) / ML), 0, Math.cos((2 * Math.PI * j) / ML)];
  const a0 = axis(crotch), fork = [];
  for (let j = 0; j < ML; j++) {
    const d = dir(j), hit = furthest(D, hull, a0, d), plane = d[0] < -1e-9 ? a0[0] / -d[0] : Infinity;
    fork.push(plane < hit || !hit ? { t: plane, mid: true } : { t: hit, mid: false });
  }
  if (fork.every((f) => !f.mid) || fork.every((f) => f.mid)) throw new Error('the jeans: no seam at the crotch');
  // (Round from the front of her middle: the seam's last point before the outside, the outside, the seam's first after it.)
  const startJ = fork.findIndex((f, j) => f.mid && !fork[(j + 1) % ML].mid);
  const ring = Array.from({ length: ML }, (_, k) => (startJ + k) % ML); // ring[0]: the front of her middle
  const outer = ring.findIndex((j, k) => k > 0 && fork[j].mid); // ring[outer]: the back of her middle
  const forkAt = (j) => { const d = dir(j); return [a0[0] + d[0] * fork[j].t, crotch, a0[2] + d[2] * fork[j].t]; };
  const hipCols = ring.slice(0, outer + 1); // (her middle's front, round her left side, her middle's back)
  // The hips: rows from the crotch up to the waist, each column out from her middle toward its point at the crotch.
  const nh = Math.max(2, Math.round((JEANS.top - crotch) / JEANS.hip)), hy = (k) => crotch + ((JEANS.top - crotch) * k) / nh;
  const hdir = hipCols.map((j, c) => { const p = forkAt(j), x = c === 0 || c === hipCols.length - 1 ? 0 : p[0], z = p[2] - zMid, l = Math.hypot(x, z); return [x / l, 0, z / l]; });
  let hr = Array.from({ length: nh + 1 }, (_, k) => hipCols.map((j, c) => (k === 0 ? Math.hypot(c === 0 || c === hipCols.length - 1 ? 0 : forkAt(j)[0], forkAt(j)[2] - zMid) : furthest(D, hull, [0, hy(k), zMid], hdir[c]))));
  for (let c = 0; c < hipCols.length; c++) for (let k = 1; k <= nh; k++) if (!hr[k][c]) hr[k][c] = hr[k - 1][c];
  for (let pass = 0; pass < JEANS.passes; pass++) hr = hr.map((row, k) => (k === 0 ? row : row.map((x, c) => {
    const l = row[Math.max(0, c - 1)], r = row[Math.min(row.length - 1, c + 1)], up = hr[Math.min(nh, k + 1)][c], dn = hr[k - 1][c];
    return (4 * x + l + r + up + dn) / 8;
  })));
  // The leg: rows from the crotch down to the hem, each column out from the leg's axis at its angle to the leg's own surface.
  const nl = Math.max(2, Math.round((crotch - hem - 0.004) / JEANS.leg)), ly = (k) => crotch - ((crotch - hem - 0.004) * k) / nl;
  let lr = Array.from({ length: nl + 1 }, (_, k) => Array.from({ length: ML }, (_, j) => (k === 0 ? fork[j].t : furthest(D, ownLeg, axis(ly(k)), dir(j)))));
  for (let j = 0; j < ML; j++) for (let k = 1; k <= nl; k++) if (!lr[k][j]) lr[k][j] = lr[k - 1][j];
  for (let pass = 0; pass < JEANS.passes; pass++) lr = lr.map((row, k) => (k === 0 ? row : row.map((x, j) => (4 * x + row[(j + ML - 1) % ML] + row[(j + 1) % ML] + lr[Math.min(nl, k + 1)][j] + lr[k - 1][j]) / 8)));
  // The vertices (her left half), then the triangles, faced out.
  const P = [], from = [], I = [];
  const add = (p, src) => { P.push(p); from.push(src); return P.length - 1; };
  const hipId = Array.from({ length: nh + 1 }, (_, k) => hipCols.map((j, c) => (k === 0 ? null : add([hdir[c][0] * hr[k][c], hy(k), zMid + hdir[c][2] * hr[k][c]], 'all'))));
  const legId = Array.from({ length: nl + 1 }, (_, k) => Array.from({ length: ML }, (_, j) => { if (k > 0) { const a = axis(ly(k)), d = dir(j); return add([a[0] + d[0] * lr[k][j], ly(k), a[2] + d[2] * lr[k][j]], 'leg'); } return null; }));
  for (let j = 0; j < ML; j++) { const p = forkAt(j); if (fork[j].mid) p[0] = 0; legId[0][j] = add(p, 'all'); }
  hipCols.forEach((j, c) => (hipId[0][c] = legId[0][j]));
  const face = (a, b, c, d, mid) => { const n = cross(sub(P[b], P[a]), sub(P[c], P[a])), o = sub(P[a], mid(P[a])); if (dot(n, o) >= 0) I.push(a, b, c, a, c, d); else I.push(a, c, b, a, d, c); };
  const hipMid = (p) => [0, p[1], zMid], legMid = (p) => axis(p[1]);
  for (let k = 0; k < nh; k++) for (let c = 0; c + 1 < hipCols.length; c++) face(hipId[k][c], hipId[k][c + 1], hipId[k + 1][c + 1], hipId[k + 1][c], hipMid);
  for (let k = 0; k < nl; k++) for (let j = 0; j < ML; j++) face(legId[k][j], legId[k][(j + 1) % ML], legId[k + 1][(j + 1) % ML], legId[k + 1][j], legMid);
  // Her right half: the left mirrored, sharing what's on her middle.
  const nLeft = P.length, twin = [];
  for (let v = 0; v < nLeft; v++) { if (Math.abs(P[v][0]) < 1e-7) { P[v][0] = 0; twin.push(v); } else { twin.push(P.length); P.push([-P[v][0], P[v][1], P[v][2]]); from.push(from[v] === 'leg' ? 'legR' : from[v]); } }
  const nLeftTris = I.length;
  for (let t = 0; t < nLeftTris; t += 3) I.push(twin[I[t]], twin[I[t + 2]], twin[I[t + 1]]);
  // Normals from the faces; weights from the four nearest of the suit's hips' and the legs' vertices (a leg's own, for its rows).
  const Nn = P.map(() => [0, 0, 0]);
  for (let t = 0; t < I.length; t += 3) { const n = cross(sub(P[I[t + 1]], P[I[t]]), sub(P[I[t + 2]], P[I[t]])); for (let q = 0; q < 3; q++) for (let k = 0; k < 3; k++) Nn[I[t + q]][k] += n[k]; }
  const srcAll = [...new Set(jeansTris.flatMap((t) => [D.I[t], D.I[t + 1], D.I[t + 2]]))];
  const srcLeg = { leg: srcAll.filter((v) => bodyPieces.of[v] === legL), legR: srcAll.filter((v) => legPiece.has(bodyPieces.of[v]) && bodyPieces.of[v] !== legL) };
  const J = new Uint16Array(P.length * 4), W = new Float32Array(P.length * 4);
  P.forEach((p, v) => {
    const pool = from[v] === 'all' ? srcAll : srcLeg[from[v]];
    const near = pool.map((u) => [u, Math.hypot(D.P[u * 3] - p[0], D.P[u * 3 + 1] - p[1], D.P[u * 3 + 2] - p[2])]).sort((x, y) => x[1] - y[1]).slice(0, 4);
    const sum = new Map();
    for (const [u, dd] of near) { const s = 1 / (dd * dd + 1e-6); for (let k = 0; k < 4; k++) { const w = D.W[u * 4 + k]; if (w > 0) sum.set(D.J[u * 4 + k], (sum.get(D.J[u * 4 + k]) ?? 0) + w * s); } }
    const best = [...sum].sort((x, y) => y[1] - x[1]).slice(0, 4), tot = best.reduce((s, [, w]) => s + w, 0);
    best.forEach(([j, w], k) => { J[v * 4 + k] = j; W[v * 4 + k] = w / tot; });
  });
  console.log(`  jeans: hips ${nh + 1} rings (crotch ${crotch.toFixed(3)} to ${JEANS.top}), legs ${nl + 1} rings of ${ML} down to ${hem.toFixed(3)}, ${fork.filter((f) => f.mid).length - 2} points on the seam between her legs; ${P.length} vertices, ${I.length / 3} triangles`);
  return { P: Float32Array.from(P.flat()), N: Float32Array.from(Nn.flatMap((n) => { const l = Math.hypot(...n) || 1; return n.map((x) => x / l); })), UV: new Float32Array(P.length * 2), J, W, I: Uint32Array.from(I) };
})();
jeans.C = Float32Array.from({ length: jeans.N.length }, (_, k) => { const nz = jeans.N[k - (k % 3) + 2]; return 0.72 + 0.28 * Math.max(0, nz); }); // (glTF's colours stay within 0-1)
primsToAdd.push([jeans, flat('jeans', [56, 65, 82])]); // (sRGB about 48 56 71 where it's faded least, 56 65 82 where most)

// The turtleneck: the suit's top in black knit, ribbed (its own little texture, tiled round her), and a rolled collar round her neck.
const RIBS = 40; // round her
const neckVerts = bodyPieces.all.get(neckPiece);
const neckMid = (() => { let x = 0, z = 0; for (const v of neckVerts) { x += bodyData.P[v * 3]; z += bodyData.P[v * 3 + 2]; } return [x / neckVerts.length, z / neckVerts.length]; })();
const ribU = (p) => ((Math.atan2(p[0] - neckMid[0], p[2] - neckMid[1]) / (2 * Math.PI) + 1) % 1) * (RIBS / 2); // (the texture has two ribs across)

// The collar: a thick fold round the neck, from its base up to under her jaw.
const collar = { P: [], N: [], UV: [], J: [], W: [], I: [] };
const BASE_COLLAR = 3.4; // (the collar's base)
let collarRing; // (round the neck's middle: each angle's way out, the neck's reach, the collar's outside)
{
  const neckTris = [];
  for (let t = 0; t < bodyData.I.length; t += 3) if (bodyPieces.of[bodyData.I[t]] === neckPiece) neckTris.push(t);
  const faceParts = g.meshes[0].primitives.map((pr, k) => [k, g.materials[pr.material]?.name]).filter(([, n]) => /face/.test(n ?? ''));
  const face = faceParts.map(([k]) => readPrim(g.meshes[0].primitives[k]));
  const rayHit = (o, d, P, I, list, beyond = 0) => {
    let best = Infinity;
    for (const t of list) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const f = 1 / det, sv = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]], u = f * dot(sv, h);
      if (u < 0 || u > 1) continue;
      const q = cross(sv, e1), v = f * dot(d, q);
      if (v < 0 || u + v > 1) continue;
      const tt = f * dot(e2, q);
      if (tt > beyond && tt < best) best = tt;
    }
    return best;
  };
  const others = []; for (let t = 0; t < bodyData.I.length; t += 3) if (bodyPieces.of[bodyData.I[t]] !== neckPiece && !topTris.includes(t)) others.push(t);
  const BASE = BASE_COLLAR, LIP = 0.045, N = 48;
  const ring = [];
  for (let k = 0; k <= N; k++) {
    const phi = (k / N) * 2 * Math.PI, d = [Math.sin(phi), 0, Math.cos(phi)];
    // (The neck's reach this way, at every height the collar covers; how far out the jacket's collar is, which it must stay inside; and her jaw.)
    let rn = 0, rc = Infinity;
    for (let y = BASE; y <= 3.6; y += 0.02) {
      const n = 2 - rayHit([neckMid[0] + d[0] * 2, y, neckMid[1] + d[2] * 2], d.map((x) => -x), bodyData.P, bodyData.I, neckTris);
      if (n > -1) rn = Math.max(rn, n);
    }
    for (let y = BASE; y < 3.56; y += 0.02) rc = Math.min(rc, rayHit([neckMid[0], y, neckMid[1]], d, bodyData.P, bodyData.I, others, rn + 0.01));
    let jaw = 3.62;
    for (const fd of face) for (let v = 0; v < fd.P.length / 3; v++) {
      const x = fd.P[v * 3] - neckMid[0], y = fd.P[v * 3 + 1], z = fd.P[v * 3 + 2] - neckMid[1];
      if (Math.hypot(x, z) < rn + LIP + 0.03 && Math.abs(Math.atan2(Math.sin(Math.atan2(x, z) - phi), Math.cos(Math.atan2(x, z) - phi))) < 0.35) jaw = Math.min(jaw, y);
    }
    ring.push({ phi, d, rn, ro: Math.min(rn + LIP, rc - 0.012), top: Math.min(3.6, jaw - 0.012) });
  }
  // (Its cross-section, inner bottom round to inner top: r from the neck, y up.)
  const section = (c) => { const t = c.ro - c.rn, h = c.top - BASE; return [[0.004, 0], [t - 0.012, 0], [t, 0.012], [t, h - 0.03], [t - 0.006, h - 0.01], [t - 0.02, h], [0.004, h]].map(([r, y]) => [c.rn + r, BASE + y]); };
  const neckW = (p) => { let best = -1, bd = Infinity; for (const v of neckVerts) { const dd = Math.hypot(bodyData.P[v * 3] - p[0], bodyData.P[v * 3 + 1] - p[1], bodyData.P[v * 3 + 2] - p[2]); if (dd < bd) { bd = dd; best = v; } } return [...bodyData.J.subarray(best * 4, best * 4 + 4)].map((j, k) => [j, bodyData.W[best * 4 + k]]); };
  const ids = ring.map((c) => section(c).map(([r, y]) => {
    const p = [neckMid[0] + c.d[0] * r, y, neckMid[1] + c.d[2] * r];
    collar.P.push(p); collar.UV.push([((c.phi / (2 * Math.PI)) * RIBS) / 2, 0.5]);
    const w = neckW(p); collar.J.push(w.map(([j]) => j)); collar.W.push(w.map(([, x]) => x));
    return collar.P.length - 1;
  }));
  for (let k = 0; k < N; k++) for (let s = 0; s < ids[k].length - 1; s++) {
    const a = ids[k][s], b = ids[k + 1][s], c = ids[k + 1][s + 1], dI = ids[k][s + 1];
    const A = collar.P[a], B = collar.P[b], C = collar.P[c], D = collar.P[dI];
    // (Facing out of the section: its segment turned a quarter, round the neck's way at that angle.)
    const dr = Math.hypot(D[0] - neckMid[0], D[2] - neckMid[1]) - Math.hypot(A[0] - neckMid[0], A[2] - neckMid[1]), dy = D[1] - A[1];
    const out = [ring[k].d[0] * dy, -dr, ring[k].d[2] * dy];
    const n = cross(sub(B, A), sub(C, A));
    if (dot(n, out) >= 0) collar.I.push(a, b, c, a, c, dI); else collar.I.push(a, c, b, a, dI, c);
  }
  const nrmC = collar.P.map(() => [0, 0, 0]);
  for (let t = 0; t < collar.I.length; t += 3) { const [a, b, c] = [collar.I[t], collar.I[t + 1], collar.I[t + 2]], n = cross(sub(collar.P[b], collar.P[a]), sub(collar.P[c], collar.P[a])); for (const v of [a, b, c]) for (let q = 0; q < 3; q++) nrmC[v][q] += n[q]; }
  collar.N = nrmC.map((n) => { const l = Math.hypot(...n) || 1; return n.map((x) => x / l); });
  collarRing = ring;
  console.log(`  collar: neck ${Math.min(...ring.map((c) => c.rn)).toFixed(3)}-${Math.max(...ring.map((c) => c.rn)).toFixed(3)} out, ${Math.min(...ring.map((c) => c.ro - c.rn)).toFixed(3)}-${Math.max(...ring.map((c) => c.ro - c.rn)).toFixed(3)} thick, top ${Math.min(...ring.map((c) => c.top)).toFixed(3)}-${Math.max(...ring.map((c) => c.top)).toFixed(3)}`);
}
// The turtleneck's body: one surface round her, not the suit's top. That was pieces lying over each other (its chest over its middle,
// and over both the V of shirt that showed between the closed jacket's lapels), and every piece's edge drew a line across her front
// and every fold between them a crease. So it's made again, as the collar is: rings round the neck's middle, at the collar's angles,
// each as far out as the furthest of those pieces at that angle and height (ledges and shoulder tops, facing up or down, left out:
// a ray along a shoulder runs out to her arm), smoothed round and down; tucked a little inside the jeans wherever they are (so their
// waistband is the one edge there), and at the top closing in to inside the collar. Weighted as the suit's top nearest it was.
const TUBE = { y0: 2.5, y1: 3.36, rows: 29, tuck: 0.012, flat: 0.8, passes: 4 };
const tube = (() => {
  const D = bodyData, ring = collarRing.slice(0, -1), NC = ring.length, nr = TUBE.rows + 1;
  const sideways = (t) => { const a = D.I[t] * 3, b = D.I[t + 1] * 3, c = D.I[t + 2] * 3, n = cross(sub([D.P[b], D.P[b + 1], D.P[b + 2]], [D.P[a], D.P[a + 1], D.P[a + 2]]), sub([D.P[c], D.P[c + 1], D.P[c + 2]], [D.P[a], D.P[a + 1], D.P[a + 2]])); return Math.abs(n[1]) < TUBE.flat * Math.hypot(...n); };
  const ofNeck = (t) => bodyPieces.of[D.I[t]] === neckPiece;
  const topSet = topTris.filter((t) => !ofNeck(t) && sideways(t));
  const jeansSet = []; for (let t = 0; t < jeans.I.length; t += 3) if ([0, 1, 2].some((k) => jeans.P[jeans.I[t + k] * 3 + 1] > TUBE.y0 - 0.1)) jeansSet.push(t);
  const far = (list, d, y) => { // (the furthest hit out from the neck's middle along d, under half a unit; 0 for none)
    const o = [neckMid[0], y, neckMid[1]]; let best = 0;
    for (const t of list) {
      const a = D.I[t] * 3, b = D.I[t + 1] * 3, c = D.I[t + 2] * 3;
      const e1 = [D.P[b] - D.P[a], D.P[b + 1] - D.P[a + 1], D.P[b + 2] - D.P[a + 2]], e2 = [D.P[c] - D.P[a], D.P[c + 1] - D.P[a + 1], D.P[c + 2] - D.P[a + 2]];
      const h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const f = 1 / det, sv = [o[0] - D.P[a], o[1] - D.P[a + 1], o[2] - D.P[a + 2]], u = f * dot(sv, h);
      if (u < 0 || u > 1) continue;
      const q = cross(sv, e1), v = f * dot(d, q);
      if (v < 0 || u + v > 1) continue;
      const tt = f * dot(e2, q); if (tt > best && tt < 0.5) best = tt;
    }
    return best;
  };
  const ys = Array.from({ length: nr }, (_, k) => TUBE.y0 + ((TUBE.y1 - TUBE.y0) * k) / TUBE.rows);
  const jr = ys.map((y) => ring.map((c) => furthest(jeans, jeansSet, [neckMid[0], y, neckMid[1]], c.d, 0.5)));
  let r = ys.map((y, k) => ring.map((c, i) => Math.max(far(topSet, c.d, y), jr[k][i])));
  // (Where a ray found nothing, as the row below; at the bottom, as the row above.)
  for (let i = 0; i < NC; i++) { for (let k = 1; k < nr; k++) if (!r[k][i]) r[k][i] = r[k - 1][i]; for (let k = nr - 2; k >= 0; k--) if (!r[k][i]) r[k][i] = r[k + 1][i]; }
  if (r.some((row) => row.some((x) => !x))) throw new Error('the turtleneck: a column with nothing to wrap');
  for (let pass = 0; pass < TUBE.passes; pass++) r = r.map((row, k) => row.map((x, i) => (4 * x + row[(i + NC - 1) % NC] + row[(i + 1) % NC] + r[Math.min(nr - 1, k + 1)][i] + r[Math.max(0, k - 1)][i]) / 8));
  r = r.map((row, k) => row.map((x, i) => (jr[k][i] ? Math.min(x, jr[k][i] - TUBE.tuck) : x)));
  // (Up to the collar: halfway in at its base, then inside it.)
  r.push(ring.map((c, i) => (r[nr - 1][i] + c.ro) / 2), ring.map((c) => c.rn + 0.012));
  ys.push(BASE_COLLAR - 0.004, BASE_COLLAR + 0.012);
  // The rings, then quads between them (faced out from the neck's middle), then normals and weights.
  const P = [], I = [];
  ys.forEach((y, k) => ring.forEach((c, i) => P.push([neckMid[0] + c.d[0] * r[k][i], y, neckMid[1] + c.d[2] * r[k][i]])));
  const id = (k, i) => k * NC + (i % NC);
  for (let k = 0; k + 1 < ys.length; k++) for (let i = 0; i < NC; i++) {
    const a = id(k, i), b = id(k, i + 1), c = id(k + 1, i + 1), d = id(k + 1, i);
    const n = cross(sub(P[b], P[a]), sub(P[c], P[a])), m = P[a];
    if (dot(n, [m[0] - neckMid[0], 0, m[2] - neckMid[1]]) >= 0) I.push(a, b, c, a, c, d); else I.push(a, c, b, a, d, c);
  }
  const Nn = P.map(() => [0, 0, 0]);
  for (let t = 0; t < I.length; t += 3) { const n = cross(sub(P[I[t + 1]], P[I[t]]), sub(P[I[t + 2]], P[I[t]])); for (let q = 0; q < 3; q++) for (let k = 0; k < 3; k++) Nn[I[t + q]][k] += n[k]; }
  // (Weights: the four nearest of the suit's top's vertices, the neck's among them, blended by how near.)
  const from = [...new Set(topTris.flatMap((t) => [D.I[t], D.I[t + 1], D.I[t + 2]]))];
  const J = new Uint16Array(P.length * 4), W = new Float32Array(P.length * 4);
  P.forEach((p, v) => {
    const near = from.map((u) => [u, Math.hypot(D.P[u * 3] - p[0], D.P[u * 3 + 1] - p[1], D.P[u * 3 + 2] - p[2])]).sort((x, y) => x[1] - y[1]).slice(0, 4);
    const sum = new Map();
    for (const [u, dd] of near) { const s = 1 / (dd * dd + 1e-6); for (let k = 0; k < 4; k++) { const w = D.W[u * 4 + k]; if (w > 0) sum.set(D.J[u * 4 + k], (sum.get(D.J[u * 4 + k]) ?? 0) + w * s); } }
    const best = [...sum].sort((x, y) => y[1] - x[1]).slice(0, 4), tot = best.reduce((s, [, w]) => s + w, 0);
    best.forEach(([j, w], k) => { J[v * 4 + k] = j; W[v * 4 + k] = w / tot; });
  });
  console.log(`  turtleneck: ${ys.length} rings of ${NC} round her, ${Math.min(...r.flat()).toFixed(3)}-${Math.max(...r.flat()).toFixed(3)} out (the suit's top's ${topSet.length} triangles wrapped; tucked into the jeans)`);
  return { P: Float32Array.from(P.flat()), N: Float32Array.from(Nn.flatMap((n) => { const l = Math.hypot(...n) || 1; return n.map((x) => x / l); })), J, W, I: Uint32Array.from(I) };
})();
// (And the suit's neck, under the collar, kept as it was.)
const neckSkin = subPrim(bodyData, topTris.filter((t) => bodyPieces.of[bodyData.I[t]] === neckPiece));
// The turtleneck's body, its neck and the collar together, ribbed round her (vertices on the back's seam doubled, so no triangle spans it).
const knit = (() => {
  const P = [], N = [], UV = [], J = [], W = [], I = [];
  const add = (p, n, u, j, w) => { P.push(...p); N.push(...n); UV.push(u, 0.5); J.push(...j); W.push(...w); return P.length / 3 - 1; };
  const tri = (pts) => {
    // (u round her, unwrapped across the back: a triangle's corners kept within half a turn of each other.)
    let us = pts.map((q) => q.u);
    const span = RIBS / 2;
    if (Math.max(...us) - Math.min(...us) > span / 2) us = us.map((u) => (u < span / 2 ? u + span : u));
    I.push(...pts.map((q, k) => add(q.p, q.n, us[k], q.j, q.w)));
  };
  for (const top of [tube, neckSkin]) for (let t = 0; t < top.I.length; t += 3) tri([0, 1, 2].map((c) => { const v = top.I[t + c], p = [...top.P.subarray(v * 3, v * 3 + 3)]; return { p, n: [...top.N.subarray(v * 3, v * 3 + 3)], u: ribU(p), j: [...top.J.subarray(v * 4, v * 4 + 4)], w: [...top.W.subarray(v * 4, v * 4 + 4)] }; }));
  for (let t = 0; t < collar.I.length; t += 3) tri([0, 1, 2].map((c) => { const v = collar.I[t + c], p = collar.P[v]; return { p, n: collar.N[v], u: ribU(p), j: [...collar.J[v], 0, 0, 0, 0].slice(0, 4), w: [...collar.W[v], 0, 0, 0, 0].slice(0, 4) }; }));
  return { P: Float32Array.from(P), N: Float32Array.from(N), UV: Float32Array.from(UV), J: Uint16Array.from(J), W: Float32Array.from(W), I: Uint32Array.from(I) };
})();
g.images.push({ bufferView: -1, mimeType: 'image/png', name: 'turtleneck ribs', _bytes: ribTexture() });
g.textures.push({ source: g.images.length - 1 });
g.materials.push({ name: 'turtleneck', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1, baseColorTexture: { index: g.textures.length - 1 } } });
primsToAdd.push([knit, g.materials.length - 1]);

// Lass's shoes: her pieces wholly below her ankles, scaled by her legs' length to Emma's, her feet's joints put on Emma's (at the ground).
const lassAt = (name) => { const par = new Map(); lass.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => par.set(c, i))); const p = [0, 0, 0]; for (let x = lass.nodes.findIndex((n) => n.name === name); x !== undefined; x = par.get(x)) (lass.nodes[x].translation ?? [0, 0, 0]).forEach((t, k) => (p[k] += t)); return p; };
const emmaAt = (name) => worldAt(node(name));
const SHOE_SCALE = (emmaAt('upperLegL')[1] - emmaAt('footL')[1]) / (lassAt('upperLegL')[1] - lassAt('footL')[1]);
const emmaJoint = (lassJ) => { const name = jointName(lass, lassJ), n = node(name), j = skin.joints.indexOf(n); if (j < 0) throw new Error(`Emma has no ${name}`); return j; };
const lassImages = new Map(); // Lass's image index → Emma's material for it
for (const prim of lass.meshes[0].primitives) {
  const d = readPrim(prim, lass, lassBin), lp = pieces(d.I, d.P.length / 3), keep = new Set();
  for (const [p, vs] of lp.all) if (Math.max(...vs.map((v) => d.P[v * 3 + 1])) < 0.32) keep.add(p);
  const tris = [];
  for (let t = 0; t < d.I.length; t += 3) if (keep.has(lp.of[d.I[t]])) tris.push(t);
  if (!tris.length) continue;
  const move = (p) => { const side = p[0] >= 0 ? 'L' : 'R', a = lassAt(`foot${side}`), b = emmaAt(`foot${side}`); return [b[0] + (p[0] - a[0]) * SHOE_SCALE, p[1] * SHOE_SCALE, b[2] + (p[2] - a[2]) * SHOE_SCALE]; };
  const mat = lass.materials[prim.material], src = lass.textures[mat.pbrMetallicRoughness.baseColorTexture.index].source;
  if (!lassImages.has(src)) {
    const im = lass.images[src], v = lass.bufferViews[im.bufferView];
    const bytes = lassBin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    g.images.push({ bufferView: -1, mimeType: im.mimeType, name: `lass ${im.name}`, _bytes: bytes });
    g.textures.push({ source: g.images.length - 1 });
    g.materials.push({ name: 'shoes', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1, baseColorTexture: { index: g.textures.length - 1 } } });
    lassImages.set(src, g.materials.length - 1);
  }
  primsToAdd.push([subPrim(d, tris, emmaJoint, move), lassImages.get(src)]);
}


// ---- A bob: her hair cut to her jaw all round, a little shorter at the nape, full over the crown, its horns and tufts gone. A new shell, as
// ---- the coat's skirt is made, over her old hair's crown: rings round her head, each as far out as the old hair at that height (just
// ---- outside it) down to where it's widest, then hanging nearly straight (taken in a little toward a blunt, level hem) and kept outside
// ---- her face and ears; open at the front to her hairline and down past her cheeks; a lining a little inside it, the hem and front
// ---- edges closed between. Her fringe (its four locks) kept as it was; the old crown, horns, tufts and side locks gone. Its texture the
// ---- hair's own plain streaked part (the lining, its darker middle). The side and back hang on her hair_left/right/back chains, moved to
// ---- hang down them, so they swing; the crown is the head's.
const HAIR = { top: 4.33, wide: 3.9, side: 3.55, nape: 3.61, out: 0.006, thick: 0.022, clear: 0.012, taper: 0.05, napeTaper: 0.11, slim: 0.08 };
// (Its hem's height at her sides and nape; how far outside the old hair it sits, how thick it is and how far it's kept off her face; how much
// it's taken in toward the hem, and more at the nape; and how much slimmer than the old hair it is from her temples down: that puffed out.)
const hairIdx = g.meshes[0].primitives.findIndex((pr) => g.materials[pr.material]?.name === 'hairstyle');
const hairOld = readPrim(g.meshes[0].primitives[hairIdx]), hairPieces = pieces(hairOld.I, hairOld.P.length / 3);
let bob;
{
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const deg = Math.PI / 180, ZH = -0.12; // (the line down through her head the rings are round)
  // Her old hair's pieces: the crown (the most vertices), the fringe (the locks on the front-hair chains, over her forehead), the rest off.
  const crown = [...hairPieces.all].sort((a, b) => b[1].length - a[1].length)[0][0];
  const onFront = (vs) => { let f = 0, all = 0; for (const v of vs) for (let k = 0; k < 4; k++) { const w = hairOld.W[v * 4 + k]; all += w; if (/^hair_front_hair_[ab]$/.test(jointName(g, hairOld.J[v * 4 + k]))) f += w; } return f / all; };
  const fringe = new Set([...hairPieces.all].filter(([p, vs]) => p !== crown && onFront(vs) > 0.2 && vs.every((v) => hairOld.P[v * 3 + 2] > -0.05)).map(([p]) => p));
  if (fringe.size !== 4) throw new Error(`expected her fringe in four locks, found ${fringe.size}`);
  const faceData = readPrim(g.meshes[0].primitives.find((pr) => g.materials[pr.material]?.name === 'face_skin'));
  const trisOf = (d, keep = () => true) => { const out = []; for (let t = 0; t < d.I.length; t += 3) if (keep(t)) out.push(t); return out; };
  const crownTris = trisOf(hairOld, (t) => hairPieces.of[hairOld.I[t]] === crown), faceTris = trisOf(faceData);
  /** The furthest hit out along a ray from o in direction dir (within 0.8). */
  const cast = (d, tris, o, dir) => {
    const P = d.P, I = d.I; let best = 0;
    for (const t of tris) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const h = [dir[1] * e2[2] - dir[2] * e2[1], dir[2] * e2[0] - dir[0] * e2[2], dir[0] * e2[1] - dir[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
      if (Math.abs(det) < 1e-12) continue;
      const f = 1 / det, sv = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]], u = f * (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]);
      if (u < 0 || u > 1) continue;
      const q = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]], w = f * (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]);
      if (w < 0 || u + w > 1) continue;
      const tt = f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]); if (tt > best && tt < 0.8) best = tt;
    }
    return best;
  };
  const round = (phi) => Math.min(phi, 2 * Math.PI - phi); // (how far round from her front)
  const hemY = (phi) => HAIR.side + (HAIR.nape - HAIR.side) * smooth(100 * deg, 170 * deg, round(phi));
  // The front opening: closed over the crown, her hairline across her forehead and down to her temples, then straight down past her cheeks.
  const opening = (y) => (y > 4.13 ? 0 : y > 4.05 ? (40 * deg * (4.13 - y)) / 0.08 : y > 3.97 ? 40 * deg + (18 * deg * (4.05 - y)) / 0.08 : 58 * deg);
  // The rings: over the crown, rays out from the middle of her head at its widest, from straight up round to level (so the dome is even);
  // then level rays from her head's line, down to the hem.
  const CAP = 14, HANG = 9, COLS_H = 64, NR = CAP + HANG;
  const ringY = (i, phi) => (i <= CAP ? HAIR.wide + (HAIR.top - HAIR.wide) * Math.cos(((Math.PI / 2) * i) / CAP) : HAIR.wide + ((hemY(phi) - HAIR.wide) * (i - CAP)) / HANG);
  const colPhi = (j, i) => { const e = opening(ringY(i, Math.PI)); return e + ((2 * Math.PI - 2 * e) * j) / COLS_H; };
  const rayOf = (j, i) => {
    const phi = colPhi(j, i);
    if (i <= CAP) { const th = ((Math.PI / 2) * i) / CAP; return [[0, HAIR.wide, ZH], [Math.sin(th) * Math.sin(phi), Math.cos(th), Math.sin(th) * Math.cos(phi)]]; }
    return [[0, ringY(i, phi), ZH], [Math.sin(phi), 0, Math.cos(phi)]];
  };
  const faceNeed = (j, i) => { const [o, d] = rayOf(j, i); return cast(faceData, faceTris, o, d) + HAIR.thick + HAIR.clear; };
  // Each ring's radius: the old crown's, just outside it, a little slimmer from her temples down (it puffed out); below its widest, that
  // taken in a little toward the hem (more at the nape); outside her face and ears, and once pushed out by them, hanging on down from there.
  const R = [];
  for (let j = 0; j <= COLS_H; j++) {
    R.push([]);
    let need = 0;
    for (let i = 0; i <= NR; i++) {
      const phi = colPhi(j, i), y = ringY(i, phi), [o, d] = rayOf(j, i);
      let r;
      if (i <= CAP) { const hit = cast(hairOld, crownTris, o, d); r = hit > 0 ? hit + HAIR.out : 0; }
      else r = R[j][CAP] - (HAIR.taper + HAIR.napeTaper * smooth(90 * deg, 160 * deg, round(phi))) * ((i - CAP) / HANG) ** 1.3;
      if (i <= CAP && r > 0) r *= 1 - HAIR.slim * smooth(4.12, 3.85, y);
      need = i >= CAP ? Math.max(need, faceNeed(j, i)) : faceNeed(j, i);
      R[j].push(r > 0 ? Math.max(r, need) : 0);
    }
  }
  // (Where a ray missed the old crown, near its front edge: as the ring either side, or the one above.)
  for (let i = 1; i <= CAP; i++) for (let j = 0; j <= COLS_H; j++) if (R[j][i] === 0) {
    let a = j, b = j; while (a > 0 && R[a][i] === 0) a--; while (b < COLS_H && R[b][i] === 0) b++;
    R[j][i] = Math.max(R[a][i], R[b][i]) || R[j][i - 1];
  }
  // (Smoothed round each ring and down each column, kept off her face.)
  for (let pass = 0; pass < 3; pass++) {
    const prev = R.map((c) => c.slice());
    for (let j = 0; j <= COLS_H; j++) for (let i = 1; i <= NR; i++) {
      const l = prev[Math.max(0, j - 1)][i], rr = prev[Math.min(COLS_H, j + 1)][i], up = prev[j][i - 1], dn = prev[j][Math.min(NR, i + 1)];
      R[j][i] = Math.max((4 * prev[j][i] + l + rr + (i > CAP ? up + dn : 0)) / (i > CAP ? 8 : 6), faceNeed(j, i));
    }
  }
  /** How thick it is at column j: thinner toward its front edges, so they're fine edges, not slabs. */
  const thickAt = (j) => HAIR.thick * (0.35 + 0.65 * smooth(0, 3, Math.min(j, COLS_H - j)));
  /** A point on the shell, inset from its outside. */
  const posAt = (j, i, inset = 0) => { const [o, d] = rayOf(j, i), r = Math.max(0, R[j][i] - inset); return [o[0] + d[0] * r, o[1] + d[1] * r, o[2] + d[2] * r]; };
  // Her hair chains moved to hang down the bob: each side's from beside her temple to the hem, the back's down the back of her head.
  const chainAt = { left: [Math.PI / 2], right: [-Math.PI / 2], back: [Math.PI] };
  const moved = new Map();
  for (const [name, [phi]] of Object.entries(chainAt)) {
    const rAt = (y) => cast(hairOld, crownTris, [0, y, ZH], [Math.sin(phi), 0, Math.cos(phi)]) + HAIR.out - HAIR.thick / 2, top = HAIR.wide + 0.04, bottom = hemY(phi) + 0.02;
    const root = [Math.sin(phi) * rAt(top), top, ZH + Math.cos(phi) * rAt(top)], end = [Math.sin(phi) * (rAt(HAIR.wide) - HAIR.taper), bottom, ZH + Math.cos(phi) * (rAt(HAIR.wide) - HAIR.taper)];
    const r = node(`hair_${name}_hair`), e = node(`hair_${name}_hair_end`), pw = worldAt(parentOf.get(r));
    g.nodes[r].translation = root.map((x, k) => x - pw[k]); g.nodes[e].translation = end.map((x, k) => x - root[k]);
    moved.set(r, root); moved.set(e, end);
  }
  for (const [n, w] of moved) { const k = skin.joints.indexOf(n); if (k >= 0) ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -w[0], -w[1], -w[2], 1], k * 16); }
  const jointIdx = (n) => skin.joints.indexOf(node(n)), HEAD = jointIdx('head'), CH = { left: jointIdx('hair_left_hair'), right: jointIdx('hair_right_hair'), back: jointIdx('hair_back_hair') };
  /** A vertex's weights: the head's over the crown; down the hanging part more and more its chains', the sides' or the back's by how far round it is. */
  const hairWeights = (phi, i) => {
    const hang = 0.85 * smooth(CAP - 3, NR, i), a = round(phi), back = smooth(115 * deg, 160 * deg, a), side = Math.sin(phi) >= 0 ? CH.left : CH.right;
    return [[HEAD, 1 - hang], [side, hang * (1 - back)], [CH.back, hang * back]].filter(([, w]) => w > 1e-4);
  };
  // The shell: outside and lining, then the hem and the front edges between them. (The fringe's own vertices first, as they were.)
  const fr = subPrim(hairOld, trisOf(hairOld, (t) => fringe.has(hairPieces.of[hairOld.I[t]])));
  const hp = [...fr.P], hn = [...fr.N], huv = [...fr.UV], hj = [...fr.J], hw = [...fr.W], hi = [...fr.I];
  const add = (p, uv, w) => { const ws = w.slice(0, 4); while (ws.length < 4) ws.push([0, 0]); hp.push(...p); hn.push(0, 0, 0); huv.push(...uv); for (const [jj, x] of ws) { hj.push(jj); hw.push(x); } return hp.length / 3 - 1; };
  const shellStart = hi.length;
  const tri = (a, b, c, out) => {
    const A = hp.slice(a * 3, a * 3 + 3), B = hp.slice(b * 3, b * 3 + 3), Cc = hp.slice(c * 3, c * 3 + 3), n = cross(sub(B, A), sub(Cc, A));
    if (dot(n, out) >= 0) hi.push(a, b, c); else hi.push(a, c, b);
  };
  const quadH = (a, b, c, d, out) => { tri(a, b, c, out); tri(a, c, d, out); };
  const mid = (a, b, c, d) => [0, 1, 2].map((k) => (hp[a * 3 + k] + hp[b * 3 + k] + hp[c * 3 + k] + hp[d * 3 + k]) / 4);
  const outward = (m) => [m[0], m[1] - (HAIR.wide - 0.1), m[2] - ZH];
  const OUT_UV = [[0.2, 0.8], [0.05, 0.3]], IN_UV = [[0.3, 0.7], [0.42, 0.6]], RIM_UV = [0.5, 0.22];
  const outer = [], inner = [];
  for (let j = 0; j <= COLS_H; j++) {
    outer.push([]); inner.push([]);
    for (let i = 0; i <= NR; i++) {
      const phi = colPhi(j, i), w = hairWeights(phi, i), u = j / COLS_H, v = i / NR;
      outer[j].push(add(posAt(j, i), [OUT_UV[0][0] + (OUT_UV[0][1] - OUT_UV[0][0]) * u, OUT_UV[1][0] + (OUT_UV[1][1] - OUT_UV[1][0]) * v], w));
      inner[j].push(add(posAt(j, i, thickAt(j)), [IN_UV[0][0] + (IN_UV[0][1] - IN_UV[0][0]) * u, IN_UV[1][0] + (IN_UV[1][1] - IN_UV[1][0]) * v], w));
    }
  }
  for (let j = 0; j < COLS_H; j++) for (let i = 0; i < NR; i++) {
    const o = [outer[j][i], outer[j + 1][i], outer[j + 1][i + 1], outer[j][i + 1]], n = [inner[j][i], inner[j + 1][i], inner[j + 1][i + 1], inner[j][i + 1]];
    if (i === 0) { tri(o[0], o[2], o[3], outward(mid(...o))); tri(n[0], n[3], n[2], outward(mid(...n)).map((x) => -x)); continue; } // (the top: one point)
    quadH(...o, outward(mid(...o))); quadH(...n, outward(mid(...n)).map((x) => -x));
  }
  // The hem, and the front edges down from her hairline (vertices of their own, for a crisp edge).
  for (let j = 0; j < COLS_H; j++) {
    const i = NR, w0 = hairWeights(colPhi(j, i), i), w1 = hairWeights(colPhi(j + 1, i), i), at = (jj, inset) => posAt(jj, i, inset);
    quadH(add(at(j, 0), RIM_UV, w0), add(at(j + 1, 0), RIM_UV, w1), add(at(j + 1, thickAt(j + 1)), RIM_UV, w1), add(at(j, thickAt(j)), RIM_UV, w0), [0, -1, 0]);
  }
  for (const j of [0, COLS_H]) for (let i = 1; i < NR; i++) {
    const p0 = colPhi(j, i), p1 = colPhi(j, i + 1);
    if (opening(ringY(i, Math.PI)) < 1e-6 && opening(ringY(i + 1, Math.PI)) < 1e-6) continue; // (closed there: over the crown)
    const at = (ii, inset) => posAt(j, ii, inset), w0 = hairWeights(p0, i), w1 = hairWeights(p1, i + 1);
    const t = [Math.cos(p0), 0, -Math.sin(p0)], away = j === 0 ? t.map((x) => -x) : t;
    quadH(add(at(i, 0), RIM_UV, w0), add(at(i + 1, 0), RIM_UV, w1), add(at(i + 1, thickAt(j)), RIM_UV, w1), add(at(i, thickAt(j)), RIM_UV, w0), away);
  }
  // The shell's normals, by area (the fringe keeps its own).
  for (let t = shellStart; t < hi.length; t += 3) {
    const [a, b, c] = [hi[t], hi[t + 1], hi[t + 2]], A = hp.slice(a * 3, a * 3 + 3), n = cross(sub(hp.slice(b * 3, b * 3 + 3), A), sub(hp.slice(c * 3, c * 3 + 3), A));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) hn[v * 3 + k] += n[k];
  }
  for (let v = fr.P.length / 3; v < hp.length / 3; v++) { const l = Math.hypot(hn[v * 3], hn[v * 3 + 1], hn[v * 3 + 2]) || 1; for (let k = 0; k < 3; k++) hn[v * 3 + k] /= l; }
  bob = { P: Float32Array.from(hp), N: Float32Array.from(hn), UV: Float32Array.from(huv), J: Uint16Array.from(hj), W: Float32Array.from(hw), I: Uint32Array.from(hi) };
  const rs = R.flat().filter((x) => x > 0);
  console.log(`  bob: ${(hi.length - shellStart) / 3} triangles over her crown and down to ${HAIR.side} (nape ${HAIR.nape}), ${Math.min(...rs).toFixed(3)}-${Math.max(...rs).toFixed(3)} out; her fringe's ${fringe.size} locks kept, ${hairPieces.all.size - 1 - fringe.size} other pieces off; the ring off`);
}


// ---- The open fronts' cloth: the jacket's front panel was painted for the coat done up, its left front over its right (the overlap's edge
// ---- down from the V past the buttons to the hem, shaded either side, and the buttons' shadows). Opened, those lines would run down the
// ---- middle of each half. So they're painted out of the atlas where the panel alone uses it (its triangles drawn in its UVs): down the
// ---- middle, from under the V to the hem, between the pockets, the cloth there becomes plain cloth (a wide blur of it, leaving out what's
// ---- far off it: the lines), eased in at the edges; the panel's own shading and seams elsewhere, and the dark round the V, stay.
const PAINT = { band: [430, 600, 262, 402], blur: 22, off: 0.03, dark: 0.33, feather: 10 }; // (atlas pixels u0 u1 v0 v1; how far round the cloth's colour is taken; how far off it a line is; darker than this is the shade round the V; the edges eased over this many texels)
{
  const panel = [...bodyPieces.all].find(([, vs]) => vs.length > 150 && within(uvArea(vs), [[360, 665, 160, 402]]))?.[0];
  if (panel === undefined) throw new Error("expected the jacket's front panel in the atlas at 360-665, 160-402");
  const texOf = (m) => g.textures[g.materials[m].pbrMetallicRoughness.baseColorTexture.index].source;
  const im = g.images[texOf(body.material)], view = g.bufferViews[im.bufferView];
  const { W, H, ch, px } = pngDecode(Buffer.from(bin.buffer, bin.byteOffset + (view.byteOffset ?? 0), view.byteLength));
  const [u0, u1, v0, v1] = PAINT.band.map((x) => Math.round((x * W) / 1024)), bw = u1 - u0, bh = v1 - v0;
  // The panel's texels in the band (its triangles, a texel either side for the filtering).
  const mask = new Uint8Array(bw * bh);
  for (let t = 0; t < bodyData.I.length; t += 3) {
    if (bodyPieces.of[bodyData.I[t]] !== panel) continue;
    const q = [0, 1, 2].map((k) => [bodyData.UV[bodyData.I[t + k] * 2] * W - u0, bodyData.UV[bodyData.I[t + k] * 2 + 1] * H - v0]);
    const area = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = Math.max(0, Math.floor(Math.min(...q.map((p) => p[1]))) - 1); y <= Math.min(bh - 1, Math.ceil(Math.max(...q.map((p) => p[1]))) + 1); y++)
      for (let x = Math.max(0, Math.floor(Math.min(...q.map((p) => p[0]))) - 1); x <= Math.min(bw - 1, Math.ceil(Math.max(...q.map((p) => p[0]))) + 1); x++) {
        const cx = x + 0.5, cy = y + 0.5;
        const b1 = ((q[1][0] - cx) * (q[2][1] - cy) - (q[2][0] - cx) * (q[1][1] - cy)) / area, b2 = ((q[2][0] - cx) * (q[0][1] - cy) - (q[0][0] - cx) * (q[2][1] - cy)) / area, b3 = 1 - b1 - b2;
        if (Math.min(b1, b2, b3) > -1.5 / Math.sqrt(Math.abs(area))) mask[y * bw + x] = 1;
      }
  }
  const at = (x, y) => ((v0 + y) * W + u0 + x) * ch, lum = (o) => (0.3 * px[o] + 0.59 * px[o + 1] + 0.11 * px[o + 2]) / 255;
  /** A box blur of the band's colour over the texels `use` marks (each channel and their count), of radius r. */
  const blur = (use, r) => {
    const acc = new Float64Array(bw * bh * 4), out = new Float64Array(bw * bh * 4), tmp = new Float64Array(bw * bh * 4);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (use[y * bw + x]) { const o = at(x, y); for (let k = 0; k < 3; k++) acc[(y * bw + x) * 4 + k] = px[o + k]; acc[(y * bw + x) * 4 + 3] = 1; }
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) for (let k = 0; k < 4; k++) { let s2 = 0; for (let d = -r; d <= r; d++) { const xx = x + d; if (xx >= 0 && xx < bw) s2 += acc[(y * bw + xx) * 4 + k]; } tmp[(y * bw + x) * 4 + k] = s2; }
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) for (let k = 0; k < 4; k++) { let s2 = 0; for (let d = -r; d <= r; d++) { const yy = y + d; if (yy >= 0 && yy < bh) s2 += tmp[(yy * bw + x) * 4 + k]; } out[(y * bw + x) * 4 + k] = s2; }
    return out;
  };
  // The plain cloth's colour round each texel: a wide blur of the panel's texels, leaving out (three rounds) those far off it, the lines.
  const estLum = (e, i) => (0.3 * e[i * 4] + 0.59 * e[i * 4 + 1] + 0.11 * e[i * 4 + 2]) / e[i * 4 + 3] / 255;
  let cloth = mask.map((m, i) => (m && lum(at(i % bw, Math.floor(i / bw))) > PAINT.dark ? 1 : 0)), est;
  for (let round = 0; round < 3; round++) {
    est = blur(cloth, PAINT.blur);
    cloth = cloth.map((c, i) => (c && est[i * 4 + 3] && Math.abs(lum(at(i % bw, Math.floor(i / bw))) - estLum(est, i)) < PAINT.off ? 1 : 0));
  }
  est = blur(cloth, PAINT.blur);
  // Every texel of the panel's in the band takes it (but the dark round the V, left as it is), eased in over its edges.
  let painted = 0;
  for (let i = 0; i < bw * bh; i++) {
    const x = i % bw, y = Math.floor(i / bw), o = at(x, y);
    if (!mask[i] || !est[i * 4 + 3] || lum(o) <= PAINT.dark) continue;
    const f = Math.min(1, Math.min(x, bw - 1 - x, y) / PAINT.feather);
    for (let k = 0; k < 3; k++) px[o + k] = Math.round(px[o + k] * (1 - f) + (est[i * 4 + k] / est[i * 4 + 3]) * f);
    painted++;
  }
  im._bytes = pngEncode(W, H, ch, px);
  delete im.bufferView;
  console.log(`  open fronts: ${painted} of the panel's texels down its middle made plain cloth`);
}

// ---- Into the buffer: the new primitive's accessors, and the skin's matrices.
const chunks = [bin];
let length = bin.length;
function addView(typed, target) {
  const pad = (4 - (length % 4)) % 4;
  if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
  const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  g.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: buf.length, ...(target ? { target } : {}) });
  chunks.push(buf); length += buf.length;
  return g.bufferViews.length - 1;
}
function addAccessor(typed, type, componentType, target, extra = {}) {
  g.accessors.push({ bufferView: addView(typed, target), componentType, count: typed.length / SIZE[type], type, ...extra });
  return g.accessors.length - 1;
}
const fpos = Float32Array.from(pos.flat()), mn = [0, 1, 2].map((k) => Math.min(...pos.map((p) => p[k]))), mx = [0, 1, 2].map((k) => Math.max(...pos.map((p) => p[k])));
const joints = new Uint16Array(pos.length * 4), weights = new Float32Array(pos.length * 4);
wts.forEach((ws, v) => ws.forEach(([j, w], k) => { joints[v * 4 + k] = j; weights[v * 4 + k] = w; }));
g.meshes[0].primitives.push({
  attributes: {
    POSITION: addAccessor(fpos, 'VEC3', 5126, 34962, { min: mn, max: mx }),
    NORMAL: addAccessor(Float32Array.from(nrm.flat()), 'VEC3', 5126, 34962),
    TEXCOORD_0: addAccessor(Float32Array.from(uv.flat()), 'VEC2', 5126, 34962),
    JOINTS_0: addAccessor(joints, 'VEC4', 5123, 34962),
    WEIGHTS_0: addAccessor(weights, 'VEC4', 5126, 34962),
  },
  indices: addAccessor(Uint32Array.from(tris), 'SCALAR', 5125, 34963),
  material: body.material,
});
const bounds = (P) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { mn[i % 3] = Math.min(mn[i % 3], P[i]); mx[i % 3] = Math.max(mx[i % 3], P[i]); } return { min: mn, max: mx }; };
const primOf = (d, material) => ({
  attributes: {
    POSITION: addAccessor(d.P, 'VEC3', 5126, 34962, bounds(d.P)),
    NORMAL: addAccessor(d.N, 'VEC3', 5126, 34962),
    TEXCOORD_0: addAccessor(d.UV, 'VEC2', 5126, 34962),
    JOINTS_0: addAccessor(d.J, 'VEC4', 5123, 34962),
    WEIGHTS_0: addAccessor(d.W, 'VEC4', 5126, 34962),
    ...(d.C ? { COLOR_0: addAccessor(d.C, 'VEC3', 5126, 34962) } : {}),
  },
  indices: addAccessor(d.I, 'SCALAR', 5125, 34963),
  material,
});
g.meshes[0].primitives[0] = primOf(bodyCoat, body.material);
// (Her green jewel taken off.)
g.meshes[0].primitives[hairIdx] = primOf(bob, g.meshes[0].primitives[hairIdx].material);
g.meshes[0].primitives = g.meshes[0].primitives.filter((pr) => g.materials[pr.material]?.name !== 'obj_stone');
for (const [d, m] of primsToAdd) g.meshes[0].primitives.push(primOf(d, m));
for (const im of g.images) if (im._bytes) { im.bufferView = addView(im._bytes); delete im._bytes; }
skin.inverseBindMatrices = addAccessor(ibm, 'MAT4', 5126);

// ---- Only what's used: the accessors the primitives and the skin point at, and their views and the images' (the body's old ones go).
const usedAcc = new Set([skin.inverseBindMatrices]);
for (const m of g.meshes) for (const pr of m.primitives) { Object.values(pr.attributes).forEach((a) => usedAcc.add(a)); if (pr.indices !== undefined) usedAcc.add(pr.indices); }
const accMap = new Map([...usedAcc].sort((a, b) => a - b).map((a, k) => [a, k]));
const usedViews = new Set([...usedAcc].map((a) => g.accessors[a].bufferView).concat(g.images.map((im) => im.bufferView)));
const whole = Buffer.concat(chunks), packed = [];
let packedLength = 0;
const viewMap = new Map();
for (const v of [...usedViews].sort((a, b) => a - b)) {
  const bv = g.bufferViews[v], pad = (4 - (packedLength % 4)) % 4;
  if (pad) { packed.push(Buffer.alloc(pad)); packedLength += pad; }
  packed.push(whole.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
  viewMap.set(v, { ...bv, byteOffset: packedLength });
  packedLength += bv.byteLength;
}
g.bufferViews = [...viewMap.values()];
const viewIndex = new Map([...viewMap.keys()].map((v, k) => [v, k]));
g.accessors = [...accMap.keys()].map((a) => ({ ...g.accessors[a], bufferView: viewIndex.get(g.accessors[a].bufferView) }));
for (const m of g.meshes) for (const pr of m.primitives) { for (const k in pr.attributes) pr.attributes[k] = accMap.get(pr.attributes[k]); if (pr.indices !== undefined) pr.indices = accMap.get(pr.indices); }
skin.inverseBindMatrices = accMap.get(skin.inverseBindMatrices);
for (const im of g.images) im.bufferView = viewIndex.get(im.bufferView);
{ const pad = (4 - (packedLength % 4)) % 4; if (pad) { packed.push(Buffer.alloc(pad)); packedLength += pad; } }
g.buffers[0].byteLength = packedLength;

// ---- A little PNG: two ribs of black knit across, each a soft ridge.
function ribTexture() {
  const W = 64, H = 4, px = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ridge = 0.5 + 0.5 * Math.cos(((x + 0.5) / W) * 4 * Math.PI), o = (y * W + x) * 3;
    [26, 25, 28].forEach((c, k) => (px[o + k] = Math.round(c + (52 - 26) * ridge ** 1.5 * (k === 2 ? 1.05 : 1))));
  }
  return pngEncode(W, H, 3, px);
}
/** A PNG of 8-bit RGB (3) or RGBA (4) pixels, rows unfiltered. */
function pngEncode(W, H, ch, px) {
  const raw = Buffer.alloc((W * ch + 1) * H);
  for (let y = 0; y < H; y++) Buffer.from(px.buffer, px.byteOffset + y * W * ch, W * ch).copy(raw, y * (W * ch + 1) + 1);
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'latin1'), data]), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(body)); return Buffer.concat([len, body, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** A PNG's pixels (8-bit RGB or RGBA, not interlaced, as the atlases are): { W, H, ch, px }. */
function pngDecode(buf) {
  let at = 8, W = 0, H = 0, ch = 0; const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') { W = data.readUInt32BE(0); H = data.readUInt32BE(4); if (data[8] !== 8 || data[12] !== 0 || ![2, 6].includes(data[9])) throw new Error('only 8-bit RGB(A), not interlaced'); ch = data[9] === 6 ? 4 : 3; }
    if (type === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), px = new Uint8Array(W * H * ch), stride = W * ch;
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, b = y > 0 ? px[o - stride + x] : 0, c = x >= ch && y > 0 ? px[o - stride + x - ch] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[o + x] = (row[x] + pred) & 255;
    }
  }
  return { W, H, ch, px };
}

// ---- The glb.
let json = Buffer.from(JSON.stringify(g), 'utf8');
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const binAll = Buffer.concat(packed);
const header = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
header.write('glTF', 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + binAll.length, 8);
jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
bh.writeUInt32LE(binAll.length, 0); bh.writeUInt32LE(0x004e4942, 4);
writeFileSync(out, Buffer.concat([header, jh, json, bh, binAll]));
console.log(`${out}: coat ${pos.length} vertices, ${tris.length / 3} triangles; ${chainNodes.length} chains; hem ${hy[0].toFixed(3)} (front) to ${hy[HEMS / 2].toFixed(3)} (back), skirt to ${HEM_Y.toFixed(3)} (collar's top ${coatTop.toFixed(3)}; ${ROWS} rows)`);
console.log(`  gloves ${gloveTris.length}, jeans ${jeans.I.length / 3}, turtleneck ${tube.I.length / 3} + neck ${neckSkin.I.length / 3} + collar ${collar.I.length / 3} triangles (suit ${suitPiece.size} pieces); her shoes off (${shoePiece.size} pieces); Lass's on, ×${SHOE_SCALE.toFixed(3)}`);
