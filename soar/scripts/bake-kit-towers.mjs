// Bakes the "Sci-Fi Skyscrapers Kit II" models (Building1.obj .. Building13.obj) into the towers the ruined city
// stands whole among its generated ones (see `model` in src/ruins.ts):
//
//   node scripts/bake-kit-towers.mjs "<folder with the kit's .obj files>"
//
// writes public/city/towers/towers.bin (each tower's triangles) and src/kitTowers.ts (each one's size, its roof,
// and the boxes she collides with and lands on).
//
// The kit's faces aren't wound consistently, and a good many are buried inside other parts. So each model is drawn
// from 82 directions into a depth buffer, and a face is kept only if it's seen, turned to face the side it's seen
// from (both, drawn twice, if it's seen from both).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/bake-kit-towers.mjs <kit folder>'); process.exit(1); }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PPM = 14;       // pixels a metre, in the visibility passes
const PIECE = 16;     // the tallest a collision box is, where the walls aren't plumb
const round = (v, q = 100) => Math.round(v * q) / q;

function read(n) {
  const text = fs.readFileSync(path.join(dir, `Building${n}.obj`), 'utf8');
  const v = [], T = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) { const p = line.split(/\s+/); v.push(+p[1], +p[2], +p[3]); }
    else if (line.startsWith('f ')) {
      const i = line.trim().split(/\s+/).slice(1).map(s => { const k = parseInt(s, 10); return k < 0 ? v.length / 3 + k : k - 1; });
      for (let k = 1; k + 1 < i.length; k++) T.push(i[0], i[k], i[k + 1]);
    }
  }
  // (Its foot's middle at the origin.)
  const min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9];
  for (let i = 0; i < v.length; i += 3) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], v[i + a]); max[a] = Math.max(max[a], v[i + a]); }
  const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2;
  for (let i = 0; i < v.length; i += 3) { v[i] -= cx; v[i + 1] -= min[1]; v[i + 2] -= cz; }
  return { v: Float64Array.from(v), T: Int32Array.from(T), size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/** Which faces can be seen, and from which side: [front, back] counts of the views each was seen in. */
function visibility({ v, T }) {
  const nt = T.length / 3, front = new Uint16Array(nt), back = new Uint16Array(nt);
  const N = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
    N[t * 3] = (v[b + 1] - v[a + 1]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c + 1] - v[a + 1]);
    N[t * 3 + 1] = (v[b + 2] - v[a + 2]) * (v[c] - v[a]) - (v[b] - v[a]) * (v[c + 2] - v[a + 2]);
    N[t * 3 + 2] = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a]);
  }
  const views = [[0, 90], [0, -90]];
  for (const el of [-35, -10, 15, 40, 65]) for (let k = 0; k < 16; k++) views.push([k * 22.5 + (el === 15 ? 0 : 7), el]);
  const nv = v.length / 3, P = new Float64Array(nv * 3);
  for (const [azd, eld] of views) {
    const az = azd * Math.PI / 180, el = eld * Math.PI / 180, ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    const R = [ca, 0, -sa], F = [ce * sa, se, ce * ca], U = [-se * sa, ce, -se * ca];
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let i = 0; i < nv; i++) {
      const x = v[i * 3], y = v[i * 3 + 1], z = v[i * 3 + 2];
      const px = x * R[0] + z * R[2], py = x * U[0] + y * U[1] + z * U[2];
      P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = x * F[0] + y * F[1] + z * F[2];
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    const W = Math.ceil((x1 - x0) * PPM) + 2, H = Math.ceil((y1 - y0) * PPM) + 2;
    const zb = new Float32Array(W * H).fill(-1e9), id = new Int32Array(W * H).fill(-1);
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      const ax = (P[a] - x0) * PPM, ay = (P[a + 1] - y0) * PPM, bx = (P[b] - x0) * PPM, by = (P[b + 1] - y0) * PPM, cx = (P[c] - x0) * PPM, cy = (P[c + 1] - y0) * PPM;
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(den) < 1e-9) continue;
      const u0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), u1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
      const w0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), w1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = w0; y <= w1; y++) for (let x = u0; x <= u1; x++) {
        const l0 = ((by - cy) * (x + 0.5 - cx) + (cx - bx) * (y + 0.5 - cy)) / den, l1 = ((cy - ay) * (x + 0.5 - cx) + (ax - cx) * (y + 0.5 - cy)) / den, l2 = 1 - l0 - l1;
        if (l0 < 0 || l1 < 0 || l2 < 0) continue;
        const z = l0 * P[a + 2] + l1 * P[b + 2] + l2 * P[c + 2], j = y * W + x;
        if (z > zb[j]) { zb[j] = z; id[j] = t; }
      }
    }
    const seen = new Uint8Array(nt);
    for (let j = 0; j < id.length; j++) if (id[j] >= 0) seen[id[j]] = 1;
    for (let t = 0; t < nt; t++) if (seen[t]) {
      const facing = N[t * 3] * F[0] + N[t * 3 + 1] * F[1] + N[t * 3 + 2] * F[2];
      if (facing > 0) front[t]++; else back[t]++;
    }
  }
  return { front, back };
}

/** The xz bounds of what of a triangle lies between two heights (nothing: undefined). */
function slabBounds(tri, lo, hi, out) {
  let poly = tri;
  for (const [y, keepAbove] of [[lo, true], [hi, false]]) {
    const next = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], ina = keepAbove ? a[1] >= y : a[1] <= y, inb = keepAbove ? b[1] >= y : b[1] <= y;
      if (ina) next.push(a);
      if (ina !== inb) { const t = (y - a[1]) / (b[1] - a[1]); next.push([a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]); }
    }
    poly = next;
    if (poly.length < 3) return false;
  }
  for (const p of poly) { out[0] = Math.min(out[0], p[0]); out[1] = Math.min(out[1], p[2]); out[2] = Math.max(out[2], p[0]); out[3] = Math.max(out[3], p[2]); }
  return true;
}

/** The boxes that stand for a tower: split at its big level faces (roofs, soffits), and where its walls lean. */
function boxes(tris, size) {
  // Level faces, by height: the area of those facing up, and of those facing down.
  const BIN = 0.25, nb = Math.ceil(size[1] / BIN) + 1, up = new Float64Array(nb), down = new Float64Array(nb);
  for (const t of tris) {
    const [a, b, c] = t.p, ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    if (l < 1e-9 || Math.abs(ny / l) < 0.94) continue;
    const bin = Math.min(nb - 1, Math.round((a[1] + b[1] + c[1]) / 3 / BIN));
    (ny > 0 ? up : down)[bin] += l / 2;
  }
  const need = Math.max(20, 0.05 * size[0] * size[2]);
  const levels = (hist) => {
    const out = [];
    for (let i = 0; i < nb; i++) {
      // (A level's faces, within half a metre of it.)
      const area = hist[i] + (hist[i - 1] ?? 0) + (hist[i + 1] ?? 0);
      if (area < need || hist[i] < (hist[i - 1] ?? 0) || hist[i] < (hist[i + 1] ?? 0)) continue;
      const last = out[out.length - 1];
      if (last && i * BIN - last.y < 1.5) { if (area > last.area) { last.y = i * BIN; last.area = area; } } else out.push({ y: i * BIN, area });
    }
    return out;
  };
  const ups = levels(up).filter(l => l.y > 2), downs = levels(down).filter(l => l.y > 2);
  const roof = ups.length ? ups[ups.length - 1].y : size[1];
  const cuts = [...new Set([0, ...ups.map(l => l.y), ...downs.map(l => l.y).filter(y => y < roof - 1), roof])].sort((a, b) => a - b)
    .filter((y, i, all) => i === 0 || y - all[i - 1] > 1 || y === roof);
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], n = Math.max(1, Math.ceil((b - a) / PIECE));
    let run;
    for (let k = 0; k < n; k++) {
      const lo = a + ((b - a) * k) / n, hi = a + ((b - a) * (k + 1)) / n, bb = [1e9, 1e9, -1e9, -1e9];
      for (const t of tris) if (t.y1 > lo + 0.15 && t.y0 < hi - 0.15) slabBounds(t.p, lo + 0.15, hi - 0.15, bb);
      if (bb[0] > bb[2]) { run = undefined; continue; }
      // (Plumb through this piece and the last: one box.)
      if (run && [0, 1, 2, 3].every(j => Math.abs(run.bb[j] - bb[j]) < 1)) {
        run.hi = hi;
        run.bb = [Math.min(run.bb[0], bb[0]), Math.min(run.bb[1], bb[1]), Math.max(run.bb[2], bb[2]), Math.max(run.bb[3], bb[3])];
      } else out.push(run = { lo, hi, bb });
    }
  }
  // (Two boxes one on the other with the same sides: one.)
  const merged = [];
  for (const b of out) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.hi - b.lo) < 0.01 && [0, 1, 2, 3].every(j => Math.abs(last.bb[j] - b.bb[j]) < 0.5)) last.hi = b.hi;
    else merged.push({ ...b });
  }
  return { roof, boxes: merged.filter(b => b.bb[2] - b.bb[0] >= 3 && b.bb[3] - b.bb[1] >= 3) };
}

const chunks = [], meta = [];
let offset = 0;
for (let n = 1; n <= 13; n++) {
  const m = read(n), { front, back } = visibility(m), nt = m.T.length / 3;
  // The faces seen, each turned to where it's seen from.
  const tris = [];
  let hidden = 0, both = 0, turned = 0;
  for (let t = 0; t < nt; t++) {
    const p = [0, 1, 2].map(k => { const i = m.T[t * 3 + k] * 3; return [m.v[i], m.v[i + 1], m.v[i + 2]]; });
    const f = front[t], b = back[t];
    if (!f && !b) { hidden++; continue; }
    const two = Math.min(f, b) >= 4;
    if (two) both++;
    if (f >= b || two) tris.push({ p });
    if (b > f || two) { tris.push({ p: [p[0], p[2], p[1]] }); if (!two) turned++; }
  }
  for (const t of tris) { t.y0 = Math.min(t.p[0][1], t.p[1][1], t.p[2][1]); t.y1 = Math.max(t.p[0][1], t.p[1][1], t.p[2][1]); }
  const { roof, boxes: bx } = boxes(tris, m.size);
  // Welded, in centimetres.
  const index = new Map(), verts = [], idx = [];
  for (const t of tris) for (const p of t.p) {
    const q = p.map(c => Math.round(c * 100)), key = q.join(',');
    let i = index.get(key);
    if (i === undefined) { i = verts.length / 3; index.set(key, i); verts.push(...q); }
    idx.push(i);
  }
  if (verts.length / 3 > 65535) throw new Error(`Building${n}: too many vertices for 16-bit indices`);
  const vb = Buffer.from(Int16Array.from(verts).buffer), ib = Buffer.from(Uint16Array.from(idx).buffer);
  chunks.push(vb, ib);
  meta.push({
    name: `Building${n}`, size: m.size.map(c => round(c)), roof: round(roof),
    verts: verts.length / 3, tris: idx.length / 3, at: offset,
    boxes: bx.map(b => ({ min: [round(b.bb[0]), round(b.bb[1])], max: [round(b.bb[2]), round(b.bb[3])], y0: round(b.lo), y1: round(b.hi) })),
  });
  offset += vb.length + ib.length;
  console.log(`Building${n}: ${nt} faces, ${hidden} never seen, ${turned} turned over, ${both} two-sided -> ${idx.length / 3}; roof ${round(roof)} of ${round(m.size[1])}; ${bx.length} boxes`);
}
fs.mkdirSync(path.join(root, 'public/city/towers'), { recursive: true });
fs.writeFileSync(path.join(root, 'public/city/towers/towers.bin'), Buffer.concat(chunks));
const ts = `// Generated by scripts/bake-kit-towers.mjs from the "Sci-Fi Skyscrapers Kit II" models: do not edit.
/**
 * The kit's towers, stood whole in the ruined city: each one's size (metres; the middle of its foot at the origin),
 * its roof (the highest broad level face: the mast and the like stand above it), where its triangles are in
 * public/city/towers/towers.bin (16-bit centimetres, then 16-bit indices, from \`at\`), and the boxes that stand
 * for it (each from y0 to y1): what she collides with, and each one's top somewhere to land.
 */
export interface KitTower {
  name: string; size: [number, number, number]; roof: number; verts: number; tris: number; at: number;
  boxes: { min: [number, number]; max: [number, number]; y0: number; y1: number }[];
}
export const KIT_TOWERS: KitTower[] = [
${meta.map(m => '  ' + JSON.stringify(m)).join(',\n')}
] as KitTower[];
`;
fs.writeFileSync(path.join(root, 'src/kitTowers.ts'), ts);
console.log(`towers.bin ${(offset / 1e6).toFixed(2)} MB`);
