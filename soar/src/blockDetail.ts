import { footprint, rng, type KitBlock } from './kitBlocks';

type Point = [number, number];
type Tint = [number, number, number];
/** Every part, from a service rail to an entire concrete pier, is a convex
 * solid. Lower and upper rings have corresponding vertices and planar sides. */
export type Pour = (lower: Point[], y0: number, y1: number, tint: Tint, upper?: Point[]) => void;

const bone: Tint = [1, 0.96, 0.87], chalk: Tint = [1.14, 1.12, 1.07], ash: Tint = [0.64, 0.67, 0.66];
const steel: Tint = [0.22, 0.27, 0.30], well: Tint = [0.055, 0.08, 0.102], iron: Tint = [0.108, 0.143, 0.164];
const enamel: Tint[] = [[0.96, 0.205, 0.052], [0.91, 0.45, 0.095], [0.15, 0.46, 0.5], [0.63, 0.105, 0.05]];

/** Full plate on top, recessed body below. Set the depth from the shorter
 * dimension so narrow annexes and shallow bridges still have a solid core. */
function setback(b: KitBlock) {
  if (b.face === 'spine') return 0;
  const width = Math.min(b.w, b.d);
  return Math.min((b.y1 - b.y0) * 0.36, width * (b.face === 'stilts' ? 0.24 : b.face === 'plinth' ? 0.06 : 0.105));
}
export function coreOf(b: KitBlock, t = 1) {
  const s = setback(b) * t;
  return footprint({ ...b, w: b.w - 2 * s, d: b.d - 2 * s }, Math.max(0, b.corner - s * 0.586));
}

export function detailBlock(b: KitBlock, seed: number, accent: number, lod: number, pour: Pour) {
  const { face, y0, y1, w, d, x, z } = b, h = y1 - y0, width = Math.min(w, d);
  const r = rng(seed), near = lod === 0, mid = lod < 2, signal = enamel[accent % enamel.length];
  const edge = coreOf(b, 0), core = coreOf(b), depth = setback(b);
  const plate = (a: number, end: number, t: number, tint: Tint) => pour(coreOf(b, t), a, end, tint);
  const ribs = face === 'fins', head = face === 'head', drum = face === 'drum', base = face === 'plinth';
  const cast = r() < 0.52 ? bone : r() < 0.48 ? ash : chalk;
  if (face === 'spine') {
    pour(core, y0, y1, steel);
    return;
  }
  if (b.pad) {
    // A sheared, flat-topped wedge, with a pair of cast rails flanking a
    // recessed sloping face. Both rings have exactly parallel edges.
    const f = b.pad, y = (t: number) => y0 + h * t;
    const ring = (p: typeof f, k: number) => footprint({ ...p, w: p.w * k, d: p.d * k }, b.corner * k);
    pour(edge, y0, y(0.09), steel);
    pour(ring(b, 0.93), y(0.09), y(0.91), cast, ring(f, 0.93));
    const rail = (p: typeof f, s: number) => footprint({ ...p, x: p.x + p.w * 0.38 * s, w: p.w * 0.084, d: p.d * 0.995 }, 0);
    for (const s of [-1, 1]) pour(rail(b, s), y(0.09), y(0.91), chalk, rail(f, s));
    pour(ring(f, 0.92), y(0.91), y(0.961), well);
    pour(ring(f, 1), y(0.961), y1, ash);
    if (mid) {
      const slat = (t: number, s: number) => {
        const u = (t - 0.09) / 0.82, l = (1 - u) * d + u * f.d;
        return footprint({ x: x + (f.x - x) * u, z: z + (f.z - z) * u + s * l * 0.47,
          w: ((1 - u) * w + u * f.w) * 0.42, d: l * 0.04 }, 0);
      };
      for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
        const t = 0.25 + i * 0.08;
        pour(slat(t, s), y(t), y(t + 0.04), steel, slat(t + 0.04, s));
      }
    }
    return;
  }

  if (face === 'plant') {
    const stem = (u: number, v: number, diameter: number, low: number, high: number, tint: Tint) =>
      pour(footprint({ x: x + w * u, z: z + d * v, w: width * diameter, d: width * diameter }, width * diameter * 0.26), y0 + h * low, y0 + h * high, tint);
    plate(y0, y0 + h * 0.09, 0, ash);
    plate(y0 + h * 0.09, y0 + h * 0.21, 1, iron);
    plate(y0 + h * 0.21, y0 + h * 0.26, 0.25, cast);
    for (const u of [-0.24, 0, 0.24]) {
      const height = u === 0 ? 1 : u > 0 ? 0.64 : 0.78;
      stem(u, 0, 0.11, 0.26, height * 0.65, steel);
      stem(u, 0, 0.035, height * 0.65, height, ash);
      if (near) stem(u, 0, 0.13, 0.31, 0.34, signal);
    }
    return;
  }

  if (face === 'stilts') {
    // Stacks of bearing plates and a recessed lift core, lit through the gaps.
    const t = Math.min(h * 0.13, width * 0.047);
    pour(core, y0, y1 - t, iron);
    plate(y1 - t, y1, 0, ash);
    for (const along of [true, false]) {
      const length = along ? w : d, span = along ? d : w;
      const n = Math.min(9, Math.max(2, Math.round(length / (width * 0.26))));
      for (const s of [-1, 1]) for (let i = 0; i < n; i++) {
        if (!along && (i === 0 || i === n - 1)) continue;
        const u = (length - 2 * Math.max(b.corner, depth * 0.47)) * (i / (n - 1) - 0.5);
        const v = s * (span / 2 - depth * 0.51);
        const post = (size: number) => footprint({ x: x + (along ? u : v), z: z + (along ? v : u), w: size, d: size }, 0);
        pour(post(depth * 0.51), y0, y1 - t, i === 0 || i === n - 1 ? cast : steel);
        if (near) pour(post(depth * 0.73), y1 - 1.9 * t, y1 - t, ash);
      }
    }
    return;
  }

  const lid = Math.min(h * (head ? 0.17 : 0.058), width * (head ? 0.065 : 0.042));
  const sill = Math.min(h * 0.14, width * 0.075);
  const low = y0 + sill, high = y1 - lid, height = high - low;
  // The spine is visible in reveals, between the vertical piers and in the
  // shadow line immediately under the roof. Keep these recesses at all LODs.
  pour(core, y0, high, well);
  pour(edge, high, y1, head ? chalk : ash);
  if (head || drum || base) {
    plate(y0, low, 0.18, steel);
    if (mid) plate(y0 + sill * 0.35, low - sill * 0.08, 0, cast);
  } else {
    plate(y0 + sill * 0.08, low, 0.18, ash);
  }

  const bias = (r() - 0.5) * 0.22, middle = 0.32 + r() * 0.37;
  const levels = Math.min(6, Math.max(1, Math.round(height / (width * (drum ? 0.91 : 1.6)))));
  const band = Math.min(height / levels * 0.05, width * 0.04);
  const side = Math.floor(r() * 2);
  // Each wall has a local coordinate system. U, V are fractions of its
  // length and height. N runs from the recessed core out to the block limit.
  for (let i = 0; i < core.length; i++) {
    const [ax, az] = core[i], [bx, bz] = core[(i + 1) % core.length];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    const point = (u: number, n: number): Point => [ax + dx * u - dz / L * n * depth, az + dz * u + dx / L * n * depth];
    const panel = (u: number, v: number, left: number, right: number, n: number, tint: Tint, back = -0.025, topN = n) => {
      if (v <= u || right <= left) return;
      const ring = (out: number) => [point(left, back), point(right, back), point(right, out), point(left, out)];
      pour(ring(n), low + height * u, low + height * v, tint, topN === n ? undefined : ring(topN));
    };
    if (dx && dz) {
      // Folded corner guards, with a narrow dark channel down the middle.
      if (L > width * 0.06 && mid) {
        panel(0.013, 0.976, 0.06, 0.42, 0.82, ash);
        panel(0.013, 0.976, 0.58, 0.94, 0.82, ash);
      }
      continue;
    }
    const primary = (dx === 0 ? 0 : 1) === side;
    const joint = Math.min(0.019, band / height);
    const gap = Math.min(0.018, 0.09 / L);
    const racks = (a: number, b: number, u: number, v: number, n: number) => {
      if (!mid) return;
      const count = Math.max(3, Math.min(near ? 18 : 5, Math.round((v - u) * height / 1.3)));
      for (let j = 0; j < count; j++) {
        const start = u + (v - u) * j / count;
        panel(start, start + (v - u) * 0.42 / count, a, b, n, steel);
      }
    };
    if (face === 'mantle') {
      // Broad armoured cheeks flanking a deep horizontal intake. The
      // backslope of each cheek catches a strip of sky under the shoulder.
      for (const [a, b] of [[0, 0.17], [0.83, 1]]) {
        panel(0.015, 0.31, a, b, 0.18, cast, -0.025, 1);
        panel(0.31, 0.965, a, b, 1, cast);
      }
      panel(0.04, 0.26, 0.18, 0.82, 0.46, steel);
      panel(0.31, 0.69, 0.18, 0.82, 0.78, cast);
      panel(0.882, 0.965, 0.18, 0.82, 0.82, ash);
      if (mid) {
        racks(0.225, 0.775, 0.7, 0.875, 0.6);
        for (const a of [0.19, 0.77]) panel(0.37, 0.84, a, a + 0.04, 0.89, ash);
        panel(0.16, 0.21, 0.24, 0.52, 0.53, signal, 0.43);
      }
      continue;
    }
    if (head || face === 'bridge') {
      // Deep horizontal vision slit under a projecting command deck.
      panel(0, 0.18, 0, 1, 0.74, ash);
      panel(0.37, 0.93, 0.01, 0.99, 0.98, cast);
      for (const u of [0, 0.88]) panel(0.13, 0.38, u, u + 0.12, 0.9, cast);
      if (mid) {
        const n = Math.min(16, Math.max(4, Math.round(L / 2.5)));
        for (let j = 1; j < n; j++) panel(0.18, 0.37, j / n - 0.013, j / n + 0.013, 0.45, steel);
        panel(0.94, 0.98, 0.02, 0.98, 0.87, steel);
        if (primary) panel(0.48, 0.82, 0.1, 0.17, 1, signal, 0.95);
      }
      continue;
    }
    if (base) {
      // Battered feet. Leave a tall, dark intake between paired buttresses.
      const n = Math.min(8, Math.max(2, Math.round(L / (width * 0.34))));
      const a = primary ? 0.18 : 0;
      for (let j = 0; j < n; j++) {
        const left = a + (1 - a) * j / n, right = left + (1 - a) / n;
        panel(0, 0.98, left + gap, right - gap, 1, cast, -0.02, 0.46);
        if (mid) panel(0.81, 0.97, left + gap * 1.4, right - gap * 1.4, 0.8, ash, 0.4);
      }
      if (primary) racks(0.02, a - 0.01, 0.08, 0.91, 0.28);
      continue;
    }

    if (face === 'plates' && !primary && L > width * 0.64) {
      // An armoured run with a battered underside and framed vents near
      // the top, opposite the narrow vertical trenches.
      const n = Math.min(4, Math.max(1, Math.round(height / width)));
      for (let j = 0; j < n; j++) {
        const y = (v: number) => (j + v) / n;
        panel(y(0.014), y(0.16), 0.03, 0.97, 0.26, ash, -0.02, 0.93);
        panel(y(0.16), y(0.81), 0.03, 0.97, 0.93, cast);
        panel(y(0.92), y(0.985), 0.03, 0.97, 0.93, cast);
        if (mid) {
          for (const u of [0.1, 0.84]) panel(y(0.12), y(0.955), u, u + 0.06, 1, ash, 0.61);
          racks(0.17, 0.83, y(0.814), y(0.918), 0.57);
          panel(y(0.19), y(0.212), 0.18, 0.35, 0.96, signal, 0.8);
        }
      }
      continue;
    }
    const slot = drum ? 0.22 : primary ? (ribs ? 0.34 : 0.26) : 0.13;
    const a = 0.5 + bias - slot / 2, b = a + slot;
    const screen = face === 'riser' ? !primary : ribs && primary;
    if (screen) {
      // Deep full-height fins run past the floor joints in one piece.
      const n = Math.min(13, Math.max(4, Math.round(L / (width * 0.095))));
      for (let j = 0; j < n; j++) panel(0, 0.991, (j + 0.04) / n, (j + 0.65) / n, 1, j % 4 ? ash : bone);
      if (mid) {
        panel(0.045, 0.075, 0, 1, 0.63, steel);
        panel(0.87, 0.89, 0, 1, 0.65, steel);
      }
      continue;
    }

    for (const [left, right] of [[0, a], [b, 1]]) {
      const n = drum || primary ? levels : Math.ceil(levels * 0.5);
      for (let j = 0; j < n; j++) {
        const y = j / n, top = (j + 1) / n - joint;
        const ext = left === 0 ? 0.84 : 0.95;
        panel(y, top, left, right, ext, (j + i) % 4 === 1 ? bone : cast);
        if (near) {
          // Fine formwork scoring, broken up by a single painted index.
          const s = left + (right - left) * (left === 0 ? 0.21 : 0.79);
          panel(y, top, s, s + gap, ext + 0.013, ash, ext - 0.05);
          if (primary && left === 0 && j === n - 1) {
            panel(top - 0.18 / n, top - 0.035 / n, 0.025, 0.061, ext + 0.02, signal, ext - 0.05);
            for (let k = 0; k < 3; k++) panel(top - (0.06 + k * 0.028) / n, top - (0.05 + k * 0.028) / n, 0.072, 0.12, ext + 0.02, steel, ext - 0.03);
          }
        }
      }
      // Spines kick out at the foot, then die back into the mass.
      if (mid && !drum) {
        const u = left === 0 ? a - 0.056 : b;
        panel(0.015, 0.78, u, u + 0.056, 1, chalk, 0.76);
        panel(0.78, 0.85, u, u + 0.056, 1, chalk, 0.76, 0.78);
      }
    }
    // Exposed service trench. Vents and paired trunk lines stay grouped in
    // one narrow recess so most of the concrete is a quiet, unbroken plane.
    if (mid) {
      const trunk = (u: number, v: number, n: number, tint: Tint) => panel(0.008, 0.99, a + slot * u, a + slot * v, n, tint);
      trunk(0.04, 0.16, 0.47, steel);
      trunk(0.79, 0.94, 0.53, ash);
      if (near) {
        trunk(0.23, 0.31, 0.23, ash);
        racks(a + slot * 0.36, b - slot * 0.28, middle, middle + 0.22, 0.37);
        racks(a + slot * 0.36, b - slot * 0.28, 0.03, 0.19, 0.34);
      }
      for (let j = 1; j <= levels; j++) {
        const t = (j - 0.25) / levels;
        panel(t, t + 1.55 * joint, a, b, 0.7, j === levels && primary ? signal : steel);
      }
    }
    if (drum) for (let j = 1; j < levels; j++) {
      panel(j / levels - 2.2 * joint, j / levels + 0.55 * joint, 0, 1, 1, ash, 0.49);
    }
  }
}
