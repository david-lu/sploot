import type { Cloud } from './world';
import { random } from './world';

/**
 * The clouds as the Ghibli Cloud blend makes one: a round whole heaped with smaller round blobs, a cauliflower of
 * spheres (its normal map is exactly that: one big sphere, a dozen or two lobes on it, each smooth, creased where they
 * meet), with a clean scalloped outline (its alpha) and only a little feathering at the very edge.
 *
 * Each of the world's cloud boxes becomes such a cluster, inside it: a heap (cumulus) grown from a round core (a row of
 * them down a long box) with lobes on its upper half and smaller lobes on those, a cauliflower; a lens a flattened
 * one, lobed round its rim; a little puff a sphere with a few lobes. Each is cut flat at its cloud's base (the smaller
 * lobes a little lower, so the base isn't ruled), unless it rests on another cloud (the world heaps its tall ones up
 * from several boxes): then it's rounded down into that one, so only the bottom of a heap is flat. They're baked
 * into a distance field (the union of them all, near its surface: 0.5 on it, more inside), which the clouds are
 * drawn from: its slope is the surface's normal, round and smooth as the blend's.
 */

/** An ellipsoid of a cloud, cut flat below `base`. */
export interface Puff { x: number; y: number; z: number; rx: number; ry: number; rz: number; base: number }

/**
 * A card of the Ghibli Cloud blend's (its cloud as it is: one painted card, the camera's way): where its middle is,
 * its half width and height (m), mirrored or not, and the height its cloud's flat base is cut at (-1e9: none). One
 * for each core of a heap (so a big cloud is a few of the blend's clouds, heaped), each lens and each little puff.
 */
export interface Card {
  x: number; y: number; z: number; w: number; h: number; flip: number; base: number;
  /**
   * Its whole cloud's middle and half extents (m): what the cloud's shaded by, as one form (a painter lays a cloud's
   * shadow in as one mass over the whole of it, then the lights; not billow by billow).
   */
  cx: number; cy: number; cz: number; ex: number; ey: number; ez: number;
}

/** The puffs of all the world's clouds (and, into `cards`, the blend's cards for them, from the same shapes). */
/** Which cloud each puff is of, and the form that cloud's shaded by (centre and extent: six numbers a cloud). */
export interface PuffMeta { cloud: number[]; form: number[] }

export function puffsOf(clouds: readonly Cloud[], seed = 11, cards?: Card[], meta?: PuffMeta): Puff[] {
  const rnd = random(seed);
  const out: Puff[] = [];
  const range = (a: number, b: number) => a + (b - a) * rnd();
  // (Which boxes rest on another: the world heaps its tall clouds up from several, and only the bottom of a heap is
  // flat. Found by a grid over the ground, so it's not every box against every other.)
  const CELL = 400, grid = new Map<string, number[]>();
  const cellsOf = (b: Cloud, f: (key: string) => void) => {
    for (let i = Math.floor(b.min[0] / CELL); i <= Math.floor(b.max[0] / CELL); i++)
      for (let k = Math.floor(b.min[2] / CELL); k <= Math.floor(b.max[2] / CELL); k++) f(i + ',' + k);
  };
  clouds.forEach((b, n) => cellsOf(b, (key) => { const l = grid.get(key); if (l) l.push(n); else grid.set(key, [n]); }));
  const restsOnOne = (b: Cloud) => {
    const fw = (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]), gap = 0.4 * (b.max[1] - b.min[1]) + 20;
    let found = false;
    const seen = new Set<number>();
    cellsOf(b, (key) => {
      if (found) return;
      for (const n of grid.get(key) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        const o = clouds[n];
        if (o === b || o.min[1] >= b.min[1] || o.max[1] < b.min[1] - gap) continue;
        const ox = Math.min(b.max[0], o.max[0]) - Math.max(b.min[0], o.min[0]), oz = Math.min(b.max[2], o.max[2]) - Math.max(b.min[2], o.min[2]);
        if (ox > 0 && oz > 0 && ox * oz > 0.25 * fw) { found = true; return; }
      }
    });
    return found;
  };
  let ci = -1;
  for (const b of clouds) {
    ci++;
    // (The puffs since the last cloud began are that one's.)
    if (meta) while (meta.cloud.length < out.length) meta.cloud.push(ci - 1);
    const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1], d = b.max[2] - b.min[2];
    const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
    if (meta) {
      if (b.form) meta.form.push(...b.form.centre, ...b.form.extent);
      else if (b.shape === 'ball') meta.form.push(cx, b.min[1] + 0.45 * h, cz, Math.max(w / 2, 1), Math.max(h / 2, 1), Math.max(d / 2, 1));
      else if (b.shape === 'lens') { const t = Math.max(h, 30) / 2; meta.form.push(cx, b.min[1] + t, cz, Math.max(w / 2, 1), t, Math.max(d / 2, 1)); }
      else { const H0 = Math.max(h, 0.55 * Math.min(w / 2, d / 2)); meta.form.push(cx, b.min[1] + 0.35 * H0, cz, Math.max(w / 2, 1), 0.65 * H0, Math.max(d / 2, 1)); }
    }
    // (Resting on another cloud: rounded below, into it, rather than flat.)
    const base = b.shape !== 'lens' && restsOnOne(b) ? -1e9 : b.min[1];
    const floor = b.min[1];
    const a = w / 2, c = d / 2, s = Math.min(a, c);
    // (The form it's shaded by: its formation's, if it's part of one sculpted whole; else its own box's.)
    const formOf = (cy0: number, ey0: number) => b.form
      ? { cx: b.form.centre[0], cy: b.form.centre[1], cz: b.form.centre[2], ex: b.form.extent[0], ey: b.form.extent[1], ez: b.form.extent[2] }
      : { cx, cy: cy0, cz, ex: Math.max(a, 1), ey: ey0, ez: Math.max(c, 1) };
    if (b.shape === 'ball') {
      // A ball: one round puff exactly its box's size, and one card of the blend's cloud over it (the sculpted
      // formations are built of these, big, middling and small).
      const ry = h / 2, y = b.min[1] + ry;
      out.push({ x: cx, y, z: cz, rx: a, ry, rz: c, base: -1e9 });
      cards?.push({ x: cx, y, z: cz, w: Math.max(a, c) * 1.3, h: ry * 1.3, flip: rnd() < 0.5 ? -1 : 1, base: -1e9, ...formOf(y - 0.1 * ry, ry) });
      // Smaller balls scattered over it, half sunk in, and smaller again on those: no big ball shows bare, and its
      // outline's a cauliflower's. (As flat as it is.)
      const flat = Math.min(1, ry / Math.max(Math.min(a, c), 1));
      const scatter = (px: number, py: number, pz: number, ra: number, rb: number, rc: number, depth: number) => {
        const rm = Math.min(ra, rc);
        if (rm < 45) return;
        const n = depth === 0 ? 12 + Math.floor(rnd() * 6) : 4 + Math.floor(rnd() * 3);
        for (let i = 0; i < n; i++) {
          const ang = rnd() * Math.PI * 2, el = Math.asin(range(-0.35, 1));
          const dx = Math.cos(ang) * Math.cos(el), dy = Math.sin(el), dz = Math.sin(ang) * Math.cos(el);
          const r = rm * range(0.26, 0.44), o = range(0.7, 0.92);
          const qx = px + dx * ra * o, qy = py + dy * rb * o, qz = pz + dz * rc * o, qb = r * Math.max(flat, 0.45);
          out.push({ x: qx, y: qy, z: qz, rx: r, ry: qb, rz: r, base: -1e9 });
          if (depth === 0) scatter(qx, qy, qz, r, qb, r, 1);
        }
      };
      scatter(cx, y, cz, a, ry, c, 0);
      continue;
    }
    if (b.shape === 'lens') {
      // A lens: a flattened body, and flattened lobes round its rim and over its top.
      const t = Math.max(h, 30) / 2, cy = floor + t;
      out.push({ x: cx, y: cy, z: cz, rx: a * 0.85, ry: t * 0.9, rz: c * 0.85, base: -1e9 });
      cards?.push({ x: cx, y: cy + t * 0.2, z: cz, w: Math.max(a, c) * 1.05, h: t * 2.2, flip: rnd() < 0.5 ? -1 : 1, base: -1e9, ...formOf(cy, t) });
      const n = Math.max(5, Math.min(16, Math.round((a + c) / (0.35 * s + 20))));
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 + range(-0.2, 0.2), r = range(0.28, 0.4) * s;
        out.push({ x: cx + Math.cos(ang) * a * 0.72, y: cy + range(-0.1, 0.3) * t, z: cz + Math.sin(ang) * c * 0.72, rx: r, ry: r * 0.5, rz: r, base: -1e9 });
      }
      continue;
    }
    // A heap, grown as the blend's cloud is shaped: a round core (or a row of them, along a long box), lobes on each
    // core's upper half, smaller lobes on each of those, each nearly half out of the one it grows from, upward and
    // outward; a cauliflower. As tall as it's broad, at the least (its box can be a slab).
    const H = Math.max(h, 0.55 * s);
    const lean = (dx: number, dy: number, dz: number) => { const l = Math.hypot(dx, dy, dz) || 1; return [dx / l, dy / l, dz / l]; };
    const grow = (x: number, y: number, z: number, r: number, depth: number, ux: number, uy: number, uz: number) => {
      out.push({ x, y, z, rx: r, ry: r, rz: r, base: base - r * 0.08 * depth });
      // (A card for each core, as big as the core and its lobes: the blend's cloud fills about four fifths of its
      // card. Raised a little, as the lobes grow up.)
      // (A card for each core and each sizeable lobe on its upper side, so a cloud's a heap of the blend's clouds, big
      // below and smaller up its top, as a cumulus is; stood on the base, which fades it out softly there.)
      if (cards && (depth === 0 || (depth === 1 && ((ux === 0 && uz === 0) || (uy > 0.3 && r >= 40))))) {
        const k = depth === 0 ? 1.55 : 1.45;
        const yc = Math.max(y + r * 0.25, floor + r * 0.8);
        cards.push({ x, y: yc, z, w: r * k, h: r * k, flip: rnd() < 0.5 ? -1 : 1, base, ...formOf(floor + 0.35 * H, 0.65 * H) });
      }
      // (Nothing smaller than the field can show: a lobe under 15 m isn't grown.)
      if (depth >= 2 || r < 30) return;
      // (A core all but covered: lobes round its sides as well as over its top, so no bare ball shows; on a lobe, a
      // few smaller ones, out the way it grew.)
      const n = depth === 0 ? 10 + Math.floor(rnd() * 5) : 3 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 * (depth === 0 ? 2.618 : 1) + range(-0.4, 0.4);
        const el = depth === 0 ? range(-0.25, 1.25) : range(0.1, 1.3);
        const w0 = depth === 0 ? 0 : 0.7;
        const [dx, dy, dz] = lean(Math.cos(ang) * Math.cos(el) + ux * w0, Math.sin(el) + uy * w0, Math.sin(ang) * Math.cos(el) + uz * w0);
        const rc = r * (depth === 0 ? range(0.34, 0.5) : range(0.4, 0.56));
        const at = r * range(0.74, 0.9);
        if (rc < 15) continue;
        let cy = y + dy * at;
        // (Not above the box's top, much: what would be is pulled in.)
        if (cy + rc > floor + H * 1.08) cy = floor + H * 1.08 - rc;
        grow(x + dx * at, cy, z + dz * at, rc, depth + 1, dx, Math.max(dy, 0), dz);
      }
    };
    if (s < 45) {
      // (A little puff: a sphere and a few lobes.)
      const r = Math.max(14, Math.min(s, H) * 0.95);
      grow(cx, floor + r * 0.45, cz, r, 1, 0, 1, 0);
      continue;
    }
    // (The cores: as round as the box is narrow, a row of them down a long one, a little out of line.)
    const rCore = Math.min(s * 0.62, H * 0.62);
    const long = a >= c ? 0 : 2, L = Math.max(a, c) - rCore * 0.7;
    const nCore = Math.max(1, Math.min(8, Math.round((2 * L) / (rCore * 1.25)) + 1));
    for (let k = 0; k < nCore; k++) {
      const t = nCore === 1 ? 0 : (k / (nCore - 1)) * 2 - 1;
      const r = rCore * range(0.72, 1.1) * (1 - 0.22 * Math.abs(t));
      const along = t * L + range(-0.15, 0.15) * rCore, side = range(-0.38, 0.38) * s;
      const x = cx + (long === 0 ? along : side), z = cz + (long === 0 ? side : along);
      grow(x, floor + r * range(0.3, 0.45), z, r, 0, 0, 1, 0);
    }
  }
  if (meta) while (meta.cloud.length < out.length) meta.cloud.push(ci);
  return out;
}

/** How much the union's smoothed where puffs meet (in the field's units, of 255). */
const SMOOTH = 18;

/** The baked field: a 3D texture's data (y fastest, then x, then z), its size, and the box it covers. */
export interface PuffField { data: Uint8Array; nx: number; ny: number; nz: number; min: [number, number, number]; max: [number, number, number]; band: number }

/**
 * The puffs baked into a distance field at about `voxel` metres: 0.5 on the surface of their union, falling to 0
 * outside it and rising to 1 inside it over `band` (two voxels) either way.
 */
export function bakePuffs(puffs: readonly Puff[], voxel = 22, maxDims: [number, number, number] = [480, 224, 480]): PuffField {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of puffs) {
    min[0] = Math.min(min[0], p.x - p.rx); max[0] = Math.max(max[0], p.x + p.rx);
    min[1] = Math.min(min[1], Math.max(p.y - p.ry, p.base)); max[1] = Math.max(max[1], p.y + p.ry);
    min[2] = Math.min(min[2], p.z - p.rz); max[2] = Math.max(max[2], p.z + p.rz);
  }
  const pad = voxel * 4;
  for (let i = 0; i < 3; i++) { min[i] -= pad; max[i] += pad; }
  const nx = Math.min(maxDims[0], Math.ceil((max[0] - min[0]) / voxel));
  const ny = Math.min(maxDims[1], Math.ceil((max[1] - min[1]) / voxel));
  const nz = Math.min(maxDims[2], Math.ceil((max[2] - min[2]) / voxel));
  const vx = (max[0] - min[0]) / nx, vy = (max[1] - min[1]) / ny, vz = (max[2] - min[2]) / nz;
  const band = 2 * Math.max(vx, vy, vz);
  const data = new Uint8Array(nx * ny * nz);
  const k255 = 255 / (2 * band);
  for (const p of puffs) {
    const ex = p.rx + band, ey = p.ry + band, ez = p.rz + band, rm = Math.min(p.rx, p.ry, p.rz);
    const i0 = Math.max(0, Math.floor((p.x - ex - min[0]) / vx - 0.5)), i1 = Math.min(nx - 1, Math.ceil((p.x + ex - min[0]) / vx - 0.5));
    const k0 = Math.max(0, Math.floor((p.z - ez - min[2]) / vz - 0.5)), k1 = Math.min(nz - 1, Math.ceil((p.z + ez - min[2]) / vz - 0.5));
    const j0 = Math.max(0, Math.floor((Math.max(p.y - ey, p.base - band) - min[1]) / vy - 0.5)), j1 = Math.min(ny - 1, Math.ceil((p.y + ey - min[1]) / vy - 0.5));
    if (j1 < j0) continue;
    for (let k = k0; k <= k1; k++) {
      const z = min[2] + (k + 0.5) * vz, qz = (z - p.z) / p.rz;
      for (let i = i0; i <= i1; i++) {
        const x = min[0] + (i + 0.5) * vx, qx = (x - p.x) / p.rx;
        const h2 = qx * qx + qz * qz;
        // (Columns wholly outside its band: nothing.)
        if (h2 > (1 + band / rm) * (1 + band / rm)) continue;
        const col = (k * nx + i) * ny;
        for (let j = j0; j <= j1; j++) {
          const y = min[1] + (j + 0.5) * vy, qy = (y - p.y) / p.ry;
          // (The ellipsoid's distance, near enough near its surface; cut flat at the base.)
          let sd = (Math.sqrt(h2 + qy * qy) - 1) * rm;
          const below = p.base - y;
          if (below > sd) sd = below;
          const v = 127.5 - sd * k255;
          if (v <= 0) continue;
          // (A smooth union, a little: the creases where lobes meet softened, not gone, as the blend's are.)
          const o = col + j, old = data[o], nv = v >= 255 ? 255 : v;
          const hh = Math.max(0, Math.min(1, 0.5 + (nv - old) / (2 * SMOOTH)));
          const u = old + (nv - old) * hh + SMOOTH * hh * (1 - hh);
          if (u > old) data[o] = u >= 255 ? 255 : u | 0;
        }
      }
    }
  }
  return { data, nx, ny, nz, min, max, band };
}
