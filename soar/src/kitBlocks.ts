/** A local design for a single authored box. The broad side is X. Heights and
 * footprints are in metres, including the outermost ribs and roof hardware.
 * Only these large masses contribute landing sites. The smaller parts that
 * dress them are generated at mesh time by blockDetail.ts. */
export interface Foot { x: number; z: number; w: number; d: number }
type Face = 'plinth' | 'fins' | 'plates' | 'riser' | 'drum' | 'stilts' | 'bridge' | 'head' | 'plant' | 'slope' | 'mantle' | 'spine';
export interface KitBlock extends Foot {
  face: Face;
  y0: number;
  y1: number;
  /** Length cut off each corner, in metres. */
  corner: number;
  /** The inset landing pad of a raked crown. */
  pad?: Foot;
}

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function footprint({ x, z, w, d }: Foot, cut: number): [number, number][] {
  const l = x - w / 2, r = x + w / 2, a = z - d / 2, b = z + d / 2;
  const c = Math.min(cut, Math.min(w, d) * 0.44);
  if (c < 1e-4) return [[l, a], [l, b], [r, b], [r, a]];
  return [[l + c, a], [l, a + c], [l, b - c], [l + c, b], [r - c, b], [r, b - c], [r, a + c], [r - c, a]];
}

/** Six structural arrangements. Independent proportions within each keep
 * two examples of the same arrangement from sharing the same skyline. */
export function designKit(seed: number, w: number, d: number, h: number, style: 'scifi' | 'brutalist', podium: boolean): KitBlock[] {
  const r = rng(seed), range = (a: number, b: number) => a + (b - a) * r();
  const blocks: KitBlock[] = [];
  const c = style === 'scifi' ? range(0.08, 0.16) : range(0.018, 0.045);
  const short = Math.min(w, d);
  const full = { x: 0, z: 0, w, d };
  // A child rectangle placed within its parent. Offsets of ±1 are flush.
  const part = (f: Foot, u: number, v: number, dx = 0, dz = 0): Foot => ({
    w: f.w * u, d: f.d * v, x: f.x + dx * f.w * (1 - u) / 2, z: f.z + dz * f.d * (1 - v) / 2,
  });
  const mass = (face: Face, f: Foot, y0: number, y1: number, chamfer = c) => {
    blocks.push({ ...f, face, y0, y1, corner: Math.min(f.w, f.d) * chamfer });
  };
  const hand = r() < 0.5 ? -1 : 1;
  const wall = r() < 0.5 ? 'fins' : 'plates';

  if (podium || h < short * 1.12 || h < 18) {
    // Lift a massive lid above a colonnade. A shallow block can be a
    // lintel across an avenue, so always leave a solid roof at full size.
    const y = h * range(0.14, 0.32);
    mass(r() < 0.66 ? 'stilts' : 'plinth', part(full, 0.95, 0.94), 0, y);
    mass(h > short * 0.7 ? wall : 'plinth', full, y, h * 0.89);
    mass('head', full, h * 0.89, h, 0.035);
    return blocks;
  }

  const base = Math.min(h * range(0.10, 0.25), short * range(0.65, 1.35));
  const secondary = rng(seed ^ 0xd176975);
  const foot = secondary();
  const family = w < 14 ? 0 : Math.floor(r() * 6);
  mass(foot < 0.27 && family !== 0 && family !== 2 ? 'stilts' : foot < 0.52 ? 'plates' : 'plinth', full, 0, base, Math.min(0.065, c));
  const cap = (f: Foot, y: number, top: number, face: Face, flare = true) => {
    const span = Math.min(f.w, f.d), len = top - y;
    const crown = secondary();
    const head = Math.min(len * 0.24, span * range(0.34, 0.67));
    const neck = Math.min(len * 0.08, span * range(0.09, 0.23));
    const foot = flare ? part(f, range(0.83, 0.94), range(0.82, 0.96), hand * 0.65) : f;
    if (crown < 0.44) {
      // A raked crown with a flat landing pad on the high side.
      const line = top - Math.min(len * 0.27, span * 0.82);
      mass(face, foot, y, line);
      mass('slope', foot, line, top, Math.min(c, 0.07));
      blocks[blocks.length - 1].pad = part(foot, range(0.54, 0.71), range(0.6, 0.85), hand, -0.85);
    } else {
      mass(face, foot, y, top - head - neck);
      mass('stilts', part(foot, 0.94, 0.94), top - head - neck, top - head);
      mass(crown < 0.7 ? 'mantle' : 'head', flare ? f : part(f, 0.94, 0.92), top - head, top);
    }
  };
  // A smaller machine house and mast group stand on a lower roof. Keep
  // them inside the overall height, even where the setback is shallow.
  const plant = (f: Foot, y: number) => {
    const top = y + Math.min((h - y) * 0.86, Math.min(f.w, f.d) * range(0.6, 1.45));
    if (top - y > 3) mass('plant', part(f, 0.5, 0.44, hand * 0.36, -0.4), y, top, 0.08);
  };
  if (family === 0) {
    // A switchyard on pylons, a long uninterrupted shaft, a projecting head.
    const y = base + (h - base) * range(0.08, 0.21);
    mass('stilts', part(full, 0.88, 0.86), base, y);
    cap(full, y, h, wall);
  } else if (family === 1) {
    // Two pylons tied together by a solid recessed shear wall.
    const gap = range(0.12, 0.23), left = range(0.39, 0.51), right = 1 - gap - left;
    const a = part(full, left, 0.96, hand), b = part(full, right, range(0.7, 1), -hand, 0.62);
    const y = base + (h - base) * range(0.67, 0.9);
    cap(a, base, h, 'riser', false);
    mass(wall, b, base, y);
    plant(b, y);
    const tie = base + (y - base) * range(0.5, 0.78);
    mass('bridge', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.22), d: d * 0.43 }, tie, tie + Math.min(short * 0.3, (y - tie) * 0.75), 0);
    mass('spine', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.34), d: d * 0.39 }, base, y - 0.18, 0);
  } else if (family === 2) {
    // Deep open service levels separate offset armoured superblocks.
    const n = h > short * 5 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const y = base + (h - base) * i / n, top = base + (h - base) * (i + 1) / n;
      const joint = y + Math.min((top - y) * range(0.1, 0.23), short * 0.48);
      mass('stilts', part(full, 0.82, 0.78), y, joint);
      mass(i === n - 1 ? 'mantle' : wall, part(full, range(0.76, 1), range(0.78, 1), i % 2 ? hand : -hand), joint, top);
    }
  } else if (family === 3) {
    // Cooling drums embedded in a deep rectangular spine.
    const tall = part(full, 0.54, 0.94, hand, -1), side = part(full, 0.46, 0.78, -hand, 0.86);
    const y = base + (h - base) * range(0.58, 0.83);
    const step = Math.min((h - base) * 0.24, short * 0.78);
    mass('riser', tall, base, h - step);
    mass('mantle', tall, h - step, h);
    mass('drum', side, base, y, 0.28);
    plant(side, y);
    mass('spine', part(full, 0.38, 0.52), base, y - 0.18, 0);
  } else if (family === 4) {
    // A solid keel with two unequal shoulders, one held up on pilotis.
    const width = range(0.46, 0.6), a = range(0.18, 0.26), b = 1 - width - a;
    const spine = { x: hand * w * (a - b) / 2, z: 0, w: width * w, d: d * 0.97 };
    cap(spine, base, h, 'fins', false);
    for (const side of [-1, 1]) {
      const f = part(full, side < 0 ? a : b, side < 0 ? 0.74 : 0.88, side * hand, side);
      const y = base + (h - base) * (side < 0 ? range(0.68, 0.85) : range(0.34, 0.58));
      const lift = side < 0 ? base + (y - base) * 0.23 : base;
      if (lift > base) mass('stilts', part(f, 0.9, 0.86), base, lift);
      mass('plates', f, lift, y);
      if (side < 0) plant(f, y);
      const seam = spine.x + side * hand * spine.w / 2;
      mass('spine', { x: seam, z: 0, w: Math.min(f.w, spine.w * 0.68), d: d * 0.4 }, base, y - 0.18, 0);
    }
  } else {
    // A heavy transfer slab at the setback, a stepped upper citadel.
    const y = base + (h - base) * range(0.43, 0.7), joint = Math.min(short * 0.34, (h - y) * 0.34);
    mass(wall, part(full, 0.95, 0.95), base, y - joint * 0.48);
    mass('head', full, y - joint * 0.48, y);
    cap(part(full, range(0.62, 0.8), range(0.7, 0.9), hand * 0.86, -0.55), y, h, 'riser', false);
  }
  return blocks;
}
