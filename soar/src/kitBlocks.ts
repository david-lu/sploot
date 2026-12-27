/** A local design for a single authored box. The broad side is X. Heights and
 * footprints are in metres, including the outermost ribs and roof hardware.
 * Only these large masses contribute landing sites. The smaller parts that
 * dress them are generated at mesh time by blockDetail.ts. */
export interface Foot { x: number; z: number; w: number; d: number; round?: boolean }
type Face = 'plinth' | 'fins' | 'plates' | 'riser' | 'drum' | 'stilts' | 'bridge' | 'head' | 'plant' | 'slope' | 'mantle' | 'spine' | 'transfer';
export interface KitBlock extends Foot {
  face: Face;
  y0: number;
  y1: number;
  /** Length cut off each corner, in metres. */
  corner: number;
  /** Upper footprint of a raked crown or a transfer between two shafts. */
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

export function footprint({ x, z, w, d, round }: Foot, cut: number): [number, number][] {
  if (round) return Array.from({ length: 16 }, (_, i) => {
    const a = -i * Math.PI / 8;
    return [x + w * Math.cos(a) * 0.5, z + d * Math.sin(a) * 0.5];
  });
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
  // Keep one convex load path through a shift in the tower axis.
  const transfer = (a: Foot, b: Foot, low: number, high: number) => {
    mass('transfer', a, low, high, Math.min(c, 0.085));
    blocks[blocks.length - 1].pad = b;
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

  const shape = rng(seed ^ 1234567);
  const variant = shape();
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
    const top = y + Math.min((h - y) * 0.93, Math.min(f.w, f.d) * range(0.86, 1.7));
    if (top - y > 3) mass('plant', part(f, 0.61, 0.56, hand * 0.36, -0.4), y, top, 0.08);
  };
  if (family === 0) {
    // A broad command deck cantilevered from a narrow, off-centre shaft.
    const stem = part(full, 0.52 + shape() * 0.19, 0.63 + shape() * 0.16, -hand * 0.76, 0.47);
    const span = h - base, neck = base + span * (0.52 + 0.14 * shape());
    const deck = part(full, 0.96, 1, hand);
    const joint = base + Math.min(span * 0.13, short * 0.28);
    mass('stilts', part(full, 0.84, 0.85), base, joint);
    mass(wall, stem, joint, neck);
    transfer(stem, deck, neck, neck + span * 0.115);
    const roof = h - span * (variant < 0.42 ? 0.045 : 0.125);
    mass('mantle', deck, neck + span * 0.115, roof);
    if (variant < 0.42) mass('head', deck, roof, h);
    else {
      const house = part(deck, 0.54, 0.72, -hand * 0.89, -0.5);
      transfer(house, part(house, 0.75, 0.64, -hand, 1), roof, h);
      plant(part(deck, 0.34, 0.76, hand), roof);
    }
  } else if (family === 1) {
    // Two pylons tied together by a solid recessed shear wall.
    const gap = range(0.16, 0.27), left = range(0.35, 0.44), right = 1 - gap - left;
    const a = part(full, left, 0.96, hand), b = part(full, right, range(0.7, 1), -hand, 0.62);
    const y = base + (h - base) * range(0.67, 0.9);
    if (variant < 0.5) cap(a, base, h, 'riser', false);
    else {
      // The two piers exchange loads through a high offset lintel.
      // The lower connecting wall is recessed below the bridge.
      const span = h - base;
      const shoulder = y + (h - y) * 0.3;
      const beam = part(full, 0.89, 0.68, hand, -0.5);
      mass('riser', a, base, shoulder);
      mass('bridge', beam, shoulder, shoulder + span * 0.052, 0.047);
      mass('plates', part(a, 0.82, 0.78, -hand), shoulder + span * 0.052, h);
      plant(part(beam, 0.34, 0.6, -hand), shoulder + span * 0.052);
    }
    mass(wall, b, base, y);
    if (variant < 0.5) plant(b, y);
    else mass('stilts', part(b, 0.84, 0.67, hand, -1), y, y + (h - y) * 0.3);
    const tie = base + (y - base) * range(0.5, 0.78);
    mass('bridge', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.22), d: d * 0.43 }, tie, tie + Math.min(short * 0.3, (y - tie) * 0.75), 0);
    mass('spine', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.34), d: d * 0.39 }, base, variant < 0.5 ? y - 0.18 : tie, 0);
  } else if (family === 2) {
    // Stagger the upper blocks across the entire width on sloped haunches.
    const n = h > short * 5 ? 3 : 2;
    let below = full;
    for (let i = 0; i < n; i++) {
      const y = base + (h - base) * i / n, top = base + (h - base) * (i + 1) / n;
      const joint = y + (top - y) * range(0.22, 0.35);
      const f = part(full, range(0.63, 0.78), range(0.72, 0.96), i % 2 ? hand : -hand, i % 2 ? 0.89 : -0.89);
      transfer(below, f, y, joint);
      mass(i === n - 1 ? 'mantle' : wall, f, joint, top);
      below = f;
    }
  } else if (family === 3) {
    // Radial cooling plant and a straight service pier. Either one
    // can dominate the skyline, with their cores keyed together.
    const main = variant > 0.68 && w < 1.85 * d;
    const width = main ? 0.71 : 0.45;
    const cyl = { ...part(full, width, Math.min(0.98, w * width / d), -hand, 0.25), round: true };
    const pier = part(full, 1 - width + 0.07, main ? 0.67 : 0.91, hand, -0.7);
    const shoulder = base + (h - base) * range(0.55, 0.74);
    const top = main ? shoulder : h;
    const step = Math.min((top - base) * 0.26, short * 0.76);
    mass('riser', pier, base, top - step);
    if (main) mass('head', pier, top - step, top);
    else {
      const crown = part(pier, 0.59, 0.66, hand, 0.68);
      transfer(pier, crown, top - step, top - step * 0.5);
      mass('mantle', crown, top - step * 0.5, top);
    }
    mass('drum', cyl, base, main ? h : shoulder, 0);
    plant(main ? pier : part(cyl, 0.8, 0.8), shoulder);
    mass('spine', part(full, 0.28, 0.37, hand * (width - 0.5) * 2.7), base, shoulder - 0.18, 0);
  } else if (family === 4) {
    // A solid keel with two unequal shoulders, one held up on pilotis.
    const width = range(0.46, 0.6), a = range(0.18, 0.26), b = 1 - width - a;
    const spine = { x: hand * w * (a - b) / 2, z: 0, w: width * w, d: d * 0.97 };
    const wide = variant < 0.58 && short > 12;
    if (wide) {
      // The command bridge reaches out over the lower shoulder.
      const edge = part(full, 1 - a - 0.035, 0.97, hand);
      const neck = base + (h - base) * (0.66 + shape() * 0.09);
      const bridge = base + (h - base) * 0.81, roof = base + (h - base) * 0.90;
      mass('fins', spine, base, neck);
      transfer(spine, edge, neck, bridge);
      mass('head', edge, bridge, roof);
      mass('riser', part(edge, 0.43, 0.73, -hand * 0.83), roof, h);
      plant(part(edge, 0.33, 0.6, hand), roof);
    } else cap(spine, base, h, 'fins', false);
    for (const side of [-1, 1]) {
      const f = part(full, side < 0 ? a : b, side < 0 ? 0.74 : 0.88, side * hand, side);
      const y = base + (h - base) * (side < 0 ? range(0.62, 0.79) : range(0.30, 0.48));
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
    const tower = part(full, range(0.54, 0.71), range(0.61, 0.88), hand * 0.91, -0.55);
    const taper = y - joint * 0.48;
    mass(wall, part(full, 0.96, 0.98), base, taper);
    mass('head', full, taper, y);
    const setback = y + Math.min((h - y) * 0.39, short * 0.64);
    transfer(part(full, 0.96, 0.94), tower, y, setback);
    cap(tower, setback, h, 'riser', false);
  }
  return blocks;
}
