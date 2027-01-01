import type { DeckPart } from './blockEquipment';

/** A local design for a single authored box. The broad side is X. Heights and
 * footprints are in metres, including the outermost ribs and roof hardware.
 * Only these large masses contribute landing sites. The smaller parts that
 * dress them are generated at mesh time by blockDetail.ts. */
export interface Foot { x: number; z: number; w: number; d: number; round?: boolean }
type Face = 'plinth' | 'fins' | 'plates' | 'riser' | 'drum' | 'stilts' | 'bridge' | 'head' | 'plant' | 'plenum'
  | 'cowl' | 'slope' | 'mantle' | 'spine' | 'transfer' | 'ascent' | 'conduit' | DeckPart | 'access';
export interface KitBlock extends Foot {
  face: Face;
  y0: number;
  y1: number;
  /** Length cut off each corner, in metres. */
  corner: number;
  /** Upper footprint of a raked crown or a transfer between two shafts. */
  pad?: Foot;
  /** Mount the exchanger and both pipe pairs on this rear wall. */
  ports?: boolean;
  /** Depth of the curb available to an intake against this wall. */
  sill?: number;
}

/** Shared by the finishing pours and the machinery clearance test. */
export function roofCourses(b: KitBlock) {
  const { x, z, w, d } = b.pad ?? b;
  const axis: 0 | 1 = w > d ? 0 : 1, span = Math.max(w, d), breadth = Math.min(w, d);
  const count = b.round ? 1 : Math.min(5, Math.max(1, Math.floor(span / 12)));
  const inspection = Math.floor(count / 2);
  const reach = Math.min(5.2, breadth * 0.23), half = Math.min(3.2, span / count * 0.34, breadth * 0.15);
  const offset = span * ((inspection + 0.5) / count - 0.5);
  const covers: Foot[] = [];
  if (count >= 2 && breadth >= 13) for (const s of [-1, 1]) {
    const v = s * (breadth / 2 - reach * 0.66);
    covers.push(axis ? { x: x + v, z: z + offset, w: reach * 0.46, d: 2 * half }
      : { x: x + offset, z: z + v, w: 2 * half, d: reach * 0.46 });
  }
  return { axis, span, breadth, count, inspection, reach, covers };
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
export function designKit(seed: number, w: number, d: number, h: number, style: 'scifi' | 'brutalist', podium: boolean, arrangement?: number): KitBlock[] {
  const r = rng(seed), range = (a: number, b: number) => a + (b - a) * r();
  const blocks: KitBlock[] = [];
  const c = style === 'scifi' ? range(0.08, 0.16) : range(0.018, 0.045);
  const short = Math.min(w, d);
  const full = { x: 0, z: 0, w, d };
  // The broad axis is local X even when the building turns in the city.
  // A setback may slide along it. A wider or deeper floor grows equally
  // about its support on both axes. Side wings keep the same centre depth.
  const part = (f: Foot, u: number, v: number, offset = 0): Foot => ({
    w: f.w * u, d: f.d * v, z: f.z,
    x: u > 1 || v > 1 ? f.x : f.x + offset * f.w * (1 - u) / 2,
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
  const family = w < 14 ? 0 : arrangement ?? Math.floor(r() * 6);
  mass(foot < 0.27 && family !== 0 && family !== 2 ? 'stilts' : foot < 0.52 ? 'plates' : 'plinth', full, 0, base, Math.min(0.065, c));
  const cap = (f: Foot, y: number, top: number, face: Face) => {
    const span = Math.min(f.w, f.d), len = top - y;
    const crown = secondary();
    const head = Math.min(len * 0.24, span * range(0.34, 0.67));
    const neck = Math.min(len * 0.08, span * range(0.09, 0.23));
    if (crown < 0.44) {
      // A raked crown with a flat landing pad on the high side.
      const line = top - Math.min(len * 0.27, span * 0.82);
      mass(face, f, y, line);
      mass('slope', f, line, top, Math.min(c, 0.07));
      blocks[blocks.length - 1].pad = part(f, range(0.54, 0.71), range(0.6, 0.85), hand);
    } else {
      mass(face, f, y, top - head - neck);
      mass('stilts', part(f, 0.94, 0.94), top - head - neck, top - head);
      mass(crown < 0.7 ? 'mantle' : 'head', part(f, 0.94, 0.92), top - head, top);
    }
  };
  // A smaller machine house and mast group stand on a lower roof. Keep
  // them inside the overall height, even where the setback is shallow.
  const plant = (f: Foot, y: number) => {
    const top = y + Math.min((h - y) * 0.93, Math.min(f.w, f.d) * range(0.86, 1.7));
    if (top - y > 3) mass('plant', part(f, 0.61, 0.56, hand * 0.36), y, top, 0.08);
  };
  if (family === 0) {
    // The head is shallow on a tall tower. Its weight comes back
    // through the shaft and into a colonnade centred under the shaft.
    const span = h - base;
    const deck = part(full, 0.96, 1);
    const rise = Math.min(span * 0.16, short * 0.44);
    // Widen the shaft on shallow towers to keep the haunch near 45°.
    const stem = part(full, Math.max(0.59 + shape() * 0.15, (deck.w - 2.2 * rise) / w),
      Math.max(0.66 + shape() * 0.15, (deck.d - 2.2 * rise) / d));
    const crown = Math.min(span * (0.18 + 0.085 * shape()), short * 0.78);
    const neck = h - crown - rise;
    const joint = base + Math.min(span * 0.13, short * 0.28);
    mass('stilts', part(stem, Math.min(w / stem.w, 1.17), Math.min(d / stem.d, 1.14)), base, joint);
    mass(wall, stem, joint, neck);
    transfer(stem, deck, neck, h - crown);
    const roof = h - crown * (variant < 0.42 ? 0.23 : 0.45);
    mass('mantle', deck, h - crown, roof);
    if (variant < 0.42) mass('head', deck, roof, h);
    else {
      const house = part(deck, 0.54, 0.72, -hand * 0.55);
      transfer(house, part(house, 0.75, 0.64, -hand * 0.52), roof, h);
      plant(part(deck, 0.34, 0.76, hand), roof);
    }
  } else if (family === 1) {
    // Two pylons tied together by a solid recessed shear wall.
    const gap = range(0.16, 0.27), left = range(0.35, 0.44), right = 1 - gap - left;
    const a = part(full, left, 0.96, hand), b = part(full, right, range(0.7, 1), -hand);
    const y = base + (h - base) * range(0.67, 0.9);
    if (variant < 0.5) cap(a, base, h, 'riser');
    else {
      // Both piers support the ends of one centred lintel.
      // The lower connecting wall is recessed below the bridge.
      const span = h - base;
      const shoulder = y + (h - y) * 0.3;
      const beam = part(full, 0.95, 0.78);
      mass('riser', a, base, shoulder);
      mass('bridge', beam, shoulder, shoulder + span * 0.052, 0.047);
      mass('plates', part(a, 0.82, 0.72, -hand * 0.5), shoulder + span * 0.052, h);
      plant(part(beam, 0.34, 0.6, -hand), shoulder + span * 0.052);
    }
    mass(wall, b, base, y);
    if (variant < 0.5) plant(b, y);
    else mass('stilts', part(b, 0.84, 0.67), y, y + (h - y) * 0.3);
    const tie = base + (y - base) * range(0.5, 0.78);
    mass('bridge', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.22), d: d * 0.43 }, tie, tie + Math.min(short * 0.3, (y - tie) * 0.75), 0);
    mass('spine', { x: hand * w * (0.5 - left - gap / 2), z: 0, w: w * (gap + 0.34), d: d * 0.39 }, base, variant < 0.5 ? y - 0.18 : tie, 0);
  } else if (family === 2) {
    // One flared foot. The tall pier runs straight to the roof. Let
    // the smaller wing end early to make a single step in silhouette.
    const knee = base + Math.min((h - base) * range(0.12, 0.21), short * 0.6);
    const shaft = part(full, range(0.76, 0.89), range(0.72, 0.88));
    const share = range(0.58, 0.73);
    const pier = part(shaft, share, 1, hand);
    const wing = part(shaft, 1 - share, range(0.68, 0.89), -hand);
    const terrace = knee + (h - knee) * range(0.56, 0.82);
    transfer(full, shaft, base, knee);
    mass(variant < 0.5 ? 'riser' : 'fins', pier, knee, h);
    mass(wall, wing, knee, terrace);
    // Join the recessed wall cores behind the vertical seam.
    mass('spine', { x: pier.x - hand * pier.w / 2, z: 0, w: wing.w * 0.78, d: wing.d * 0.7 }, knee, terrace - 0.18, 0);
    plant(wing, terrace);
  } else if (family === 3) {
    // Radial cooling plant and a straight service pier. Either one
    // can dominate the skyline, with their cores keyed together.
    const main = variant > 0.68 && w < 1.85 * d;
    const width = main ? 0.71 : 0.45;
    const cyl = { ...part(full, width, Math.min(0.98, w * width / d), -hand), round: true };
    const pier = part(full, 1 - width + 0.07, main ? 0.67 : 0.91, hand);
    const shoulder = base + (h - base) * range(0.55, 0.74);
    const top = main ? shoulder : h;
    const step = Math.min((top - base) * 0.26, short * 0.76);
    mass('riser', pier, base, top - step);
    if (main) mass('head', pier, top - step, top);
    else {
      const crown = part(pier, 0.59, 0.66, hand * 0.62);
      transfer(pier, crown, top - step, top - step * 0.5);
      mass('mantle', crown, top - step * 0.5, top);
    }
    mass('drum', cyl, base, main ? h : shoulder, 0);
    plant(main ? pier : part(cyl, 0.8, 0.8), shoulder);
    mass('spine', part(full, 0.28, 0.37, hand * (width - 0.5) * 2.7), base, shoulder - 0.18, 0);
  } else if (family === 4) {
    // A solid keel with two unequal shoulders, one held up on pilotis.
    const wide = variant < 0.58 && short > 12;
    const width = range(0.46, 0.6), a = wide ? (1 - width) / 2 : range(0.18, 0.26), b = 1 - width - a;
    const spine = { x: hand * w * (a - b) / 2, z: 0, w: width * w, d: d * 0.97 };
    let shoulderLimit = h;
    if (wide) {
      // A balanced corbel above the unequal shoulder heights.
      const neck = base + (h - base) * (0.66 + shape() * 0.09);
      const bridge = base + (h - base) * 0.81, roof = base + (h - base) * 0.90;
      shoulderLimit = neck;
      const reach = Math.min((a - 0.035) * w, spine.w * 0.23, (bridge - neck) * 1.1);
      const edge = part(spine, 1 + 2 * reach / spine.w, 1);
      mass('fins', spine, base, neck);
      transfer(spine, edge, neck, bridge);
      mass('head', edge, bridge, roof);
      mass('riser', part(edge, 0.43, 0.73, -hand * 0.51), roof, h);
      plant(part(edge, 0.33, 0.6, hand), roof);
    } else cap(spine, base, h, 'fins');
    for (const side of [-1, 1]) {
      const f = part(full, side < 0 ? a : b, side < 0 ? 0.74 : 0.88, side * hand);
      const y = Math.min(shoulderLimit, base + (h - base) * (side < 0 ? range(0.62, 0.79) : range(0.30, 0.48)));
      const lift = side < 0 ? base + (y - base) * 0.23 : base;
      if (lift > base) mass('stilts', part(f, 0.9, 0.86), base, lift);
      mass('plates', f, lift, y);
      if (side < 0 && !wide) plant(f, y);
      const seam = spine.x + side * hand * spine.w / 2;
      mass('spine', { x: seam, z: 0, w: Math.min(f.w, spine.w * 0.68), d: d * 0.4 }, base, y - 0.18, 0);
    }
  } else {
    // A heavy transfer slab at the setback, a stepped upper citadel.
    const y = base + (h - base) * range(0.43, 0.7), joint = Math.min(short * 0.34, (h - y) * 0.34);
    const tower = part(full, range(0.54, 0.71), range(0.61, 0.88), hand * 0.53);
    const taper = y - joint * 0.48;
    mass(wall, part(full, 0.96, 0.98), base, taper);
    mass('head', full, taper, y);
    const setback = y + Math.min((h - y) * 0.39, short * 0.64);
    transfer(part(full, 0.96, 0.94), tower, y, setback);
    cap(tower, setback, h, 'riser');
  }
  return blocks;
}
