/**
 * A coat's or a skirt's proxy sheet: a grid of points made from its bone
 * chains (cloth_*, see dynamics.ts), fine enough that a leg can't pass
 * between them, and the mesh carried by the grid instead of the chains.
 *
 * Each chain is split into rows about a leg's width apart, from the top of
 * the mesh it carries to its hem, and between two chains that the mesh joins
 * (a triangle with corners on each) go as many columns more as keep the
 * points that far apart across. (A chain joins at most two others, the two
 * it shares most of the mesh with: the sheet's left and right. So an open
 * coat's front stays open, and a triangle where three chains meet doesn't
 * join chains across it.) Each point is put on the mesh, and follows the
 * animation as the mesh there does: by the mesh's own weights, interpolated
 * across the triangle it's on.
 *
 * Each point is a skinning slot of its own, added after the model's; every
 * vertex the chains carried is weighed instead to the four corners of the
 * grid's cell it's in (where it lies across the cell, bilinearly). A point's
 * slot is its animated weights' blend, moved as the point's frame (its place,
 * down its column, across its row) is moved from where the animation puts it
 * (see dynamics.ts): with the grid where the animation puts it, the mesh
 * is as it was.
 */
import { invert, type SkinnedModel } from './rig';

const CLOTH = /^cloth_/;

export interface ClothGrid {
  /** The model with the grid's slots added and the cloth weighed to them (a copy: the one given is unchanged). */
  model: SkinnedModel;
  /** The first of the grid's slots in `model.slots`. */
  base: number;
  /** How many points. */
  count: number;
  /** Each point's row (0: the top, pinned) and the points above, below, beside (-1: none). */
  row: Int32Array;
  up: Int32Array;
  down: Int32Array;
  left: Int32Array;
  right: Int32Array;
  /** Each point in bind space, and the (up to) 4 slots and weights it follows the animation by. */
  bind: Float32Array;
  slot: Int32Array;
  weight: Float32Array;
  /** Edges: pairs of points, their lengths at rest (model units), and whether they're down a column (kept their length) or across a row (kept no longer). */
  edges: Int32Array;
  length: Float32Array;
  across: Uint8Array;
  /** Each point at rest, model space. */
  rest: Float32Array;
  /** The points' spacing, model units. */
  spacing: number;
}

/**
 * The grid for `model`'s cloth chains (null if it has none), the points
 * `spacing` apart (model units), from the joints' matrices at rest and the
 * slots' (`restWorld`, `restSkin`).
 */
export function buildCloth(model: SkinnedModel, restWorld: Float32Array, restSkin: Float32Array, spacing: number): ClothGrid | null {
  const J = model.joints, P = model.positions, B = model.bones, W = model.weights, T = model.indices, nv = P.length / 3;
  if (!(spacing > 0)) return null;

  // Each cloth joint's chain (its topmost cloth ancestor), and each chain's joints with a slot, top down.
  const chainOf = J.map((_, j) => { let r = -1; for (let x = j; x >= 0 && CLOTH.test(J[x].name); x = J[x].parent) r = x; return r; });
  const hasSlot = new Set(model.slots.map((s) => s.joint));
  const roots = [...new Set(chainOf.filter((r) => r >= 0))];
  if (!roots.length) return null;
  const chainIndex = new Map(roots.map((r, i) => [r, i]));
  const depthOf = (j: number) => { let d = 0; for (let x = j; x !== chainOf[j]; x = J[x].parent) d++; return d; };
  const joints = roots.map((r) => J.map((_, j) => j).filter((j) => chainOf[j] === r && hasSlot.has(j)).sort((a, b) => depthOf(a) - depthOf(b)));
  const at = (j: number) => [restWorld[j * 16 + 12], restWorld[j * 16 + 13], restWorld[j * 16 + 14]];

  // The mesh at rest: each vertex where it is, how much of it the chains carry, and which chain most.
  const X = new Float32Array(nv * 3), cloth = new Float32Array(nv), dom = new Int32Array(nv).fill(-1);
  const per = new Float32Array(roots.length);
  for (let v = 0; v < nv; v++) {
    per.fill(0);
    for (let k = 0; k < 4; k++) {
      const wt = W[v * 4 + k];
      if (!wt) continue;
      const s = B[v * 4 + k], o = s * 16, r = chainOf[model.slots[s].joint];
      for (let c = 0; c < 3; c++) X[v * 3 + c] += wt * (restSkin[o + c] * P[v * 3] + restSkin[o + 4 + c] * P[v * 3 + 1] + restSkin[o + 8 + c] * P[v * 3 + 2] + restSkin[o + 12 + c]);
      if (r >= 0) { cloth[v] += wt; per[chainIndex.get(r)!] += wt; }
    }
    let best = 0;
    for (let c = 0; c < roots.length; c++) if (per[c] > best) { best = per[c]; dom[v] = c; }
  }
  const vx = (v: number) => [X[v * 3], X[v * 3 + 1], X[v * 3 + 2]];

  // Which chains the mesh joins: by how many of its edges run from one's vertices to the other's; each keeps the two it shares most.
  const shared = new Map<number, number>();
  for (let t = 0; t < T.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = dom[T[t + e]], b = dom[T[t + (e + 1) % 3]];
      if (a < 0 || b < 0 || a === b) continue;
      const key = Math.min(a, b) * roots.length + Math.max(a, b);
      shared.set(key, (shared.get(key) ?? 0) + 1);
    }
  const nc = roots.length;
  const best2 = Array.from({ length: nc }, (_, a) => [...Array(nc).keys()]
    .filter((b) => b !== a && shared.has(Math.min(a, b) * nc + Math.max(a, b)))
    .sort((b, c) => shared.get(Math.min(a, c) * nc + Math.max(a, c))! - shared.get(Math.min(a, b) * nc + Math.max(a, b))!)
    .slice(0, 2));
  const pairs: [number, number][] = [];
  for (let a = 0; a < nc; a++) for (const b of best2[a]) if (a < b && best2[b].includes(a)) pairs.push([a, b]);
  // (Garments: chains joined, directly or not.)
  const garment = Array.from({ length: nc }, (_, i) => i);
  const find = (i: number): number => (garment[i] === i ? i : (garment[i] = find(garment[i])));
  for (const [a, b] of pairs) garment[find(a)] = find(b);

  // Each chain's line: its joints, then on past the last, as far as the mesh it carries goes (the last bone's way on, or, one bone, toward that mesh's middle).
  const mine = roots.map((_, c) => { const out: number[] = []; for (let v = 0; v < nv; v++) if (dom[v] === c) out.push(v); return out; });
  const lines = joints.map((js, c) => {
    const pts = js.map(at);
    if (!pts.length) return pts;
    const last = pts[pts.length - 1];
    let d = pts.length > 1 ? sub(last, pts[pts.length - 2]) : sub(mean(mine[c].map(vx)), last);
    const l = Math.hypot(d[0], d[1], d[2]);
    if (l > 0) {
      d = d.map((x) => x / l);
      const reach = Math.max(0, ...mine[c].map((v) => dot(sub(vx(v), last), d)));
      if (reach > 0) pts.push(last.map((x, k) => x + d[k] * reach));
    }
    return pts;
  });
  // ...from its root (where it hangs from the body, pinned) to as far as its mesh goes (where its vertices are nearest it).
  const span = lines.map((pts, c) => {
    let hi = 0;
    for (const v of mine[c]) hi = Math.max(hi, nearestOnLine(pts, vx(v)));
    return [0, hi > 0 ? hi : lineLength(pts)];
  });

  // The rows: as many in each garment as its longest chain needs, the same share of the way down each chain.
  const rowsOf = new Map<number, number>();
  for (let c = 0; c < nc; c++) rowsOf.set(find(c), Math.max(rowsOf.get(find(c)) ?? 1, Math.ceil((span[c][1] - span[c][0]) / spacing)));
  const rows = (c: number) => rowsOf.get(find(c))!;
  const chainPoint = (c: number, i: number) => pointOnLine(lines[c], span[c][0] + (span[c][1] - span[c][0]) * (i / rows(c)));

  // The columns: each chain's, and between two joined chains as many as keep the points a spacing apart.
  type Column = { guess: number[][]; tris: Set<number>; nbrs: number[]; roots: [number, number, number] };
  const columns: Column[] = [];
  const chainCol = roots.map((_, c) => {
    columns.push({ guess: Array.from({ length: rows(c) + 1 }, (_, i) => chainPoint(c, i)), tris: new Set([c]), nbrs: [], roots: [c, c, 0] });
    return columns.length - 1;
  });
  const join = (a: number, b: number) => { columns[a].nbrs.push(b); columns[b].nbrs.push(a); };
  for (const [a, b] of pairs) {
    const ga = columns[chainCol[a]].guess, gb = columns[chainCol[b]].guess;
    const between = Math.max(...ga.map((p, i) => Math.ceil(Math.hypot(...sub(p, gb[i])) / spacing))) - 1;
    let prev = chainCol[a];
    for (let k = 1; k <= between; k++) {
      const f = k / (between + 1);
      columns.push({ guess: ga.map((p, i) => p.map((x, c) => x + (gb[i][c] - x) * f)), tris: new Set([a, b]), nbrs: [], roots: [a, b, f] });
      join(prev, columns.length - 1);
      prev = columns.length - 1;
    }
    join(prev, chainCol[b]);
  }
  // And at a garment's open edge (a coat's front), on out from the last chain, away from its neighbour, as far as the mesh it carries goes.
  roots.forEach((_, c) => {
    const col = columns[chainCol[c]];
    if (col.nbrs.length !== 1) return;
    const nb = columns[col.nbrs[0]].guess;
    const away = col.guess.map((p, i) => { const d = sub(p, nb[i]), l = Math.hypot(d[0], d[1], d[2]); return l > 0 ? d.map((x) => x / l) : [0, 0, 0]; });
    let reach = 0;
    for (const v of mine[c]) {
      const x = vx(v);
      let i = 0;
      col.guess.forEach((p, k) => { if (Math.hypot(...sub(x, p)) < Math.hypot(...sub(x, col.guess[i]))) i = k; });
      reach = Math.max(reach, dot(sub(x, col.guess[i]), away[i]));
    }
    const more = Math.ceil(reach / spacing - 0.25);
    let prev = chainCol[c];
    for (let k = 1; k <= more; k++) {
      columns.push({ guess: col.guess.map((p, i) => p.map((x, q) => x + away[i][q] * reach * (k / more))), tris: new Set([c]), nbrs: [], roots: [c, c, 0] });
      join(prev, columns.length - 1);
      prev = columns.length - 1;
    }
  });

  // The points, each put on the nearest of the mesh's triangles its chains carry, and given the mesh's weights there.
  const triChains: number[] = [];
  for (let t = 0; t < T.length; t += 3) triChains.push(dom[T[t]], dom[T[t + 1]], dom[T[t + 2]]);
  const ids: number[][] = [];
  let count = 0;
  for (const col of columns) ids.push(col.guess.map(() => count++));
  const row = new Int32Array(count), up = new Int32Array(count).fill(-1), down = new Int32Array(count).fill(-1);
  const left = new Int32Array(count).fill(-1), right = new Int32Array(count).fill(-1);
  const bind = new Float32Array(count * 3), rest = new Float32Array(count * 3);
  const slot = new Int32Array(count * 4), weight = new Float32Array(count * 4);
  const owner = new Int32Array(count), garmentOf = new Int32Array(count);
  const sums = new Map<number, number>();
  const triBox = boxes(T.length / 3, (t, c) => vx(T[t * 3 + c]), 3);
  columns.forEach((col, ci) => {
    // (The triangles it may sit on: those with a corner on its chains, or on either side's.)
    const tris: number[] = [];
    for (let t = 0; t < T.length / 3; t++) if (col.tris.has(triChains[t * 3]) || col.tris.has(triChains[t * 3 + 1]) || col.tris.has(triChains[t * 3 + 2])) tris.push(t);
    col.guess.forEach((p, i) => {
      const id = ids[ci][i];
      row[id] = i;
      garmentOf[id] = find([...col.tris][0]);
      if (i > 0) up[id] = ids[ci][i - 1];
      if (i + 1 < col.guess.length) down[id] = ids[ci][i + 1];
      if (col.nbrs[0] !== undefined) left[id] = ids[col.nbrs[0]][i];
      if (col.nbrs[1] !== undefined) right[id] = ids[col.nbrs[1]][i];
      sums.clear();
      if (i === 0) {
        // (The top row: the chains' roots, or between two, following them as they do.)
        const [ca, cb, f] = col.roots;
        const slotOf = (c: number) => model.slots.findIndex((x) => x.joint === joints[c][0]);
        const sa = slotOf(ca), sb = slotOf(cb);
        if (sa >= 0 && sb >= 0) {
          sums.set(sa, 1 - f);
          sums.set(sb, (sums.get(sb) ?? 0) + f);
          const m = new Float32Array(16);
          for (const [s, w] of sums) for (let k = 0; k < 16; k++) m[k] += w * restSkin[s * 16 + k];
          const b = apply(invert(m), p);
          for (let k = 0; k < 3; k++) bind[id * 3 + k] = b[k];
        }
      }
      let bestD = sums.size ? -1 : Infinity, bestT = -1, bestB = [1, 0, 0];
      // (A triangle whose box is further off than the nearest found so far can't be nearer: skipped, unmeasured.)
      if (!sums.size) for (const t of tris) {
        if (boxDist(triBox, t, p) > bestD + 1e-9) continue;
        const b = closestOnTriangle(p, vx(T[t * 3]), vx(T[t * 3 + 1]), vx(T[t * 3 + 2]));
        if (b.d < bestD) { bestD = b.d; bestT = t; bestB = b.bary; }
      }
      for (let c = 0; c < 3; c++) {
        const v = bestT >= 0 ? T[bestT * 3 + c] : -1;
        if (v < 0) continue;
        for (let k = 0; k < 3; k++) bind[id * 3 + k] += bestB[c] * P[v * 3 + k];
        for (let k = 0; k < 4; k++) if (W[v * 4 + k]) sums.set(B[v * 4 + k], (sums.get(B[v * 4 + k]) ?? 0) + bestB[c] * W[v * 4 + k]);
      }
      const top = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 4), total = top.reduce((s, [, w]) => s + w, 0) || 1;
      top.forEach(([s, w], k) => { slot[id * 4 + k] = s; weight[id * 4 + k] = w / total; });
      // (Its slot's joint: the cloth joint it follows most, so the mesh's parts are cut as before.)
      owner[id] = model.slots[(top.find(([s]) => CLOTH.test(J[model.slots[s].joint].name)) ?? top[0] ?? [0])[0]].joint;
      for (let k = 0; k < 4; k++) {
        const s = slot[id * 4 + k], w = weight[id * 4 + k], o = s * 16, b = [bind[id * 3], bind[id * 3 + 1], bind[id * 3 + 2]];
        if (w) for (let c = 0; c < 3; c++) rest[id * 3 + c] += w * (restSkin[o + c] * b[0] + restSkin[o + 4 + c] * b[1] + restSkin[o + 8 + c] * b[2] + restSkin[o + 12 + c]);
      }
    });
  });

  // The edges: down each column, and across between neighbouring columns.
  const edges: number[] = [], across: number[] = [];
  columns.forEach((col, ci) => {
    for (let i = 0; i + 1 < col.guess.length; i++) { edges.push(ids[ci][i], ids[ci][i + 1]); across.push(0); }
    for (const o of col.nbrs) if (o > ci) for (let i = 0; i < col.guess.length; i++) { edges.push(ids[ci][i], ids[o][i]); across.push(1); }
  });
  const length = Float32Array.from({ length: edges.length / 2 }, (_, e) => dist(rest, edges[e * 2], edges[e * 2 + 1]));

  // The cells: each pair of neighbouring columns, row by row.
  const cells: number[] = [];
  columns.forEach((col, ci) => {
    for (const o of col.nbrs) if (o > ci) for (let i = 0; i + 1 < col.guess.length; i++) cells.push(ids[ci][i], ids[o][i], ids[o][i + 1], ids[ci][i + 1]);
  });

  // Every vertex the chains carry, weighed to the corners of the cell it's in (or, a chain alone, the two points it's between).
  const base = model.slots.length;
  const bones = new Uint16Array(B), weights = new Float32Array(W);
  const corner = [0, 0, 0, 0], cw = [0, 0, 0, 0];
  // (A cell lies inside the box round its corners, so one whose box is further off than a cell already fitted can't be the nearest:
  // skipped, unfitted. The bound is the cell with the nearest box, fitted first; then they're tried in order as ever, so a tie goes to the
  // same one. With a fine mesh, tens of thousands of vertices, fitting each to every cell took seconds.)
  const cellBox = boxes(cells.length / 4, (q, c) => pt(rest, cells[q * 4 + c]), 4);
  for (let v = 0; v < nv; v++) {
    if (!(cloth[v] > 0)) continue;
    const p = vx(v), g = find(dom[v]);
    let bound = Infinity, nearest = -1, nearestBox = Infinity;
    for (let q = 0; q < cells.length; q += 4) if (garmentOf[cells[q]] === g) { const b = boxDist(cellBox, q / 4, p); if (b < nearestBox) { nearestBox = b; nearest = q; } }
    if (nearest >= 0) bound = inCell(rest, cells[nearest], cells[nearest + 1], cells[nearest + 2], cells[nearest + 3], p).d;
    let bestD = Infinity;
    for (let q = 0; q < cells.length; q += 4) {
      if (garmentOf[cells[q]] !== g) continue;
      if (boxDist(cellBox, q / 4, p) > Math.min(bound, bestD) + 1e-9) continue;
      const r = inCell(rest, cells[q], cells[q + 1], cells[q + 2], cells[q + 3], p);
      if (r.d < bestD) {
        bestD = r.d;
        for (let k = 0; k < 4; k++) corner[k] = cells[q + k];
        cw[0] = (1 - r.s) * (1 - r.t); cw[1] = r.s * (1 - r.t); cw[2] = r.s * r.t; cw[3] = (1 - r.s) * r.t;
      }
    }
    // (A chain with no neighbour: along its column.)
    if (bestD === Infinity) {
      const col = ids[chainCol[dom[v]]];
      for (let i = 0; i + 1 < col.length; i++) {
        const a = col[i], b = col[i + 1], ab = sub(pt(rest, b), pt(rest, a)), bb = dot(ab, ab);
        const s = bb > 0 ? clamp01(dot(sub(p, pt(rest, a)), ab) / bb) : 0, d = Math.hypot(...sub(p, pt(rest, a).map((x, k) => x + ab[k] * s)));
        if (d < bestD) { bestD = d; corner[0] = a; corner[1] = b; corner[2] = corner[3] = a; cw[0] = 1 - s; cw[1] = s; cw[2] = cw[3] = 0; }
      }
    }
    if (bestD === Infinity) continue;
    for (let k = 0; k < 4; k++) { bones[v * 4 + k] = base + corner[k]; weights[v * 4 + k] = cw[k]; }
  }

  const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const grid: SkinnedModel = { ...model, slots: [...model.slots, ...Array.from(owner, (joint) => ({ joint, ibm: identity }))], bones, weights };
  return { model: grid, base, count, row, up, down, left, right, bind, slot, weight, edges: Int32Array.from(edges), length, across: Uint8Array.from(across), rest, spacing };
}

function apply(m: ArrayLike<number>, p: number[]) {
  return [0, 1, 2].map((c) => m[c] * p[0] + m[4 + c] * p[1] + m[8 + c] * p[2] + m[12 + c]);
}
function sub(a: number[], b: number[]) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: number[], b: number[]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function mean(ps: number[][]) {
  return ps.length ? [0, 1, 2].map((k) => ps.reduce((s, p) => s + p[k], 0) / ps.length) : [0, 0, 0];
}
/** Boxes round `n` shapes of `k` corners each (min x y z, max x y z). */
function boxes(n: number, corner: (i: number, c: number) => number[], k: number) {
  const out = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) { out[i * 6 + a] = Infinity; out[i * 6 + 3 + a] = -Infinity; }
    for (let c = 0; c < k; c++) { const q = corner(i, c); for (let a = 0; a < 3; a++) { out[i * 6 + a] = Math.min(out[i * 6 + a], q[a]); out[i * 6 + 3 + a] = Math.max(out[i * 6 + 3 + a], q[a]); } }
  }
  return out;
}
/** How far `p` is from box `i` (0 inside it). */
function boxDist(b: Float32Array, i: number, p: number[]) {
  let d = 0;
  for (let a = 0; a < 3; a++) { const e = Math.max(b[i * 6 + a] - p[a], 0, p[a] - b[i * 6 + 3 + a]); d += e * e; }
  return Math.sqrt(d);
}
function pt(a: Float32Array, i: number) {
  return [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
}
function dist(a: Float32Array, i: number, j: number) {
  return Math.hypot(a[i * 3] - a[j * 3], a[i * 3 + 1] - a[j * 3 + 1], a[i * 3 + 2] - a[j * 3 + 2]);
}
function clamp01(x: number) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function lineLength(pts: number[][]) {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(...sub(pts[i], pts[i - 1]));
  return l;
}
/** How far along the polyline (from its start) its nearest point to `p` is. */
function nearestOnLine(pts: number[][], p: number[]) {
  let best = Infinity, at = 0, l = 0;
  for (let i = 1; i < pts.length; i++) {
    const ab = sub(pts[i], pts[i - 1]), bb = dot(ab, ab), len = Math.sqrt(bb);
    const s = bb > 0 ? clamp01(dot(sub(p, pts[i - 1]), ab) / bb) : 0;
    const d = Math.hypot(...sub(p, pts[i - 1].map((x, k) => x + ab[k] * s)));
    if (d < best) { best = d; at = l + s * len; }
    l += len;
  }
  return at;
}
/** The point `s` along the polyline. */
function pointOnLine(pts: number[][], s: number) {
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(...sub(pts[i], pts[i - 1]));
    if (s <= len || i === pts.length - 1) { const f = len > 0 ? Math.min(s / len, 1) : 0; return pts[i - 1].map((x, k) => x + (pts[i][k] - x) * f); }
    s -= len;
  }
  return pts[0].slice();
}
/** The nearest point to `p` on triangle abc: its barycentric coordinates and distance (Ericson). */
function closestOnTriangle(p: number[], a: number[], b: number[], c: number[]) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const out = (u: number, v: number, w: number) => ({ bary: [u, v, w], d: Math.hypot(...[0, 1, 2].map((k) => a[k] * u + b[k] * v + c[k] * w - p[k])) });
  if (d1 <= 0 && d2 <= 0) return out(1, 0, 0);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return out(0, 1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return out(1 - v, v, 0); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return out(0, 0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return out(1 - w, 0, w); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return out(0, 1 - w, w); }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return out(1 - v - w, v, w);
}
/** Where `p` lies across the cell a b c d (corners in turn; s from a to b, t from a to d), each 0-1, and how far it is from there (Gauss-Newton on the bilinear patch). */
function inCell(r: Float32Array, a: number, b: number, c: number, d: number, p: number[]) {
  const A = pt(r, a), Bp = pt(r, b), C = pt(r, c), D = pt(r, d);
  const at = (s: number, t: number) => [0, 1, 2].map((k) => (1 - s) * (1 - t) * A[k] + s * (1 - t) * Bp[k] + s * t * C[k] + (1 - s) * t * D[k]);
  let s = 0.5, t = 0.5;
  for (let it = 0; it < 8; it++) {
    const q = at(s, t), e = sub(q, p);
    const ds = [0, 1, 2].map((k) => (1 - t) * (Bp[k] - A[k]) + t * (C[k] - D[k]));
    const dt = [0, 1, 2].map((k) => (1 - s) * (D[k] - A[k]) + s * (C[k] - Bp[k]));
    const a11 = dot(ds, ds), a12 = dot(ds, dt), a22 = dot(dt, dt), b1 = -dot(ds, e), b2 = -dot(dt, e);
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-12) break;
    s = clamp01(s + (b1 * a22 - b2 * a12) / det);
    t = clamp01(t + (a11 * b2 - a12 * b1) / det);
  }
  return { s, t, d: Math.hypot(...sub(at(s, t), p)) };
}
