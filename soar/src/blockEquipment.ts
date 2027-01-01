import parts from './blockParts.json';
import type { KitBlock } from './kitBlocks';
import type { Cut } from './ruins';
import type { Vec3 } from './world';

/** A complete installation in a wall's local frame. The mount is the
 * bottom centre on the surface of the panel, before embedding the back. */
interface Mount {
  mount: Vec3;
  normal: [number, number];
  width: number;
  height: number;
  depth: number;
}

type Seat = 'sill' | 'left' | 'right';
const deckParts = ['compressor', 'cooler', 'aerial', 'switchgear', 'rack', 'regulator', 'trunk', 'vessel',
  'terminal', 'hatch', 'feeder', 'powerPack'] as const;
export type DeckPart = typeof deckParts[number];
const deckFaces = new Set<string>(deckParts);
export const isDeckPart = (face: string): face is DeckPart => deckFaces.has(face);
// The rear exchanger spans two fifths of the housing. Reserve its
// projection on the curb before fitting the whole assembly to a roof.
export const rearClearance = 0.4 * parts.exchanger.reach, coilHeight = 0.4 * parts.exchanger.rise;

// Both the pipe pair and the low feed underneath it use the same socket.
export function rearSocket(b: KitBlock, side: number) {
  return { x: b.x + side * b.w * 0.317, z: b.z - b.d / 2, depth: b.w * 0.074 };
}

export type PanelPart = 'shutter' | 'filter' | 'exchanger' | 'brace';
export type Equipment = Mount & (
  { kind: 'grille'; seat: Seat } |
  { kind: 'coolingLoop' | 'coolingRiser'; mirrored: boolean } |
  { kind: PanelPart | DeckPart | 'filterBank' | 'cowl' | 'duct' | 'single' | 'pair' | 'bank' | 'header' }
);

/** Scale a rigid casting uniformly to clear all three sides of its bay.
 * Doors and filter stacks start at the bottom. Centre the units which
 * span a joint or sit across an inlet on the axis of that opening. */
export function fitPanel(kind: PanelPart, slot: Mount, minimum = kind === 'shutter' ? 2.4 : kind === 'exchanger' ? 3 : 1.25): Equipment | undefined {
  const { rise, reach } = parts[kind];
  const width = Math.min(slot.width, slot.height / rise, slot.depth / reach);
  if (width < minimum) return;
  const height = width * rise;
  const [x, y, z] = slot.mount;
  const lift = kind === 'brace' || kind === 'exchanger' ? (slot.height - height) / 2 : 0;
  return { kind, width, height, depth: width * reach, mount: [x, y + lift, z], normal: slot.normal };
}

/** A raked intake has two bearing faces. Run its long axis along the
 * longest usable inside edge of a clear wall recess. The returns give
 * the continuous depth of the perpendicular surfaces bordering it. */
export function fitGrille(slot: Mount, returns: Partial<Record<Seat, number>>): Equipment | undefined {
  const { mount: [x, y, z], normal: [nx, nz], width, height, depth } = slot;
  const { rise, reach } = parts.grille;
  let best: Equipment | undefined, longest = 0;
  for (const seat of ['sill', 'left', 'right'] as const) {
    const vertical = seat !== 'sill';
    const bearing = Math.min(depth, returns[seat] ?? 0);
    const length = Math.min(vertical ? height : width, (vertical ? width : height) / rise, bearing / reach);
    if (length < 1.25 || length <= longest) continue;
    const w = vertical ? length * rise : length, h = vertical ? length : length * rise;
    const offset = (width - w) / 2 * (seat === 'left' ? -1 : seat === 'right' ? 1 : 0);
    best = { kind: 'grille', seat, width: w, height: h, depth: length * reach,
      mount: [x + nz * offset, y + (vertical ? (height - h) / 2 : 0), z - nx * offset], normal: slot.normal };
    longest = length;
  }
  return best;
}

// The square grate sits flat on a wall. Fit its castings to the
// available setback and keep both pipes in one mounting rectangle.
// A cut to either end takes the entire circuit with it.
const grilleShare = 0.61, valveShare = 0.31;
export function wallCooling(slot: Mount, mirrored = false): Equipment | undefined {
  const { width, height, depth, mount: [x, y, z] } = slot;
  if (width > 2 * height) {
    const h = Math.min(height, width / 5.3, depth * parts.grate.rise / parts.grate.reach, 5);
    if (h < 1.15 || width > 13 * h) return;
    return { kind: 'filterBank', normal: slot.normal, mount: [x, y + (height - h) / 2, z],
      width, height: h, depth: h * parts.grate.reach / parts.grate.rise };
  }
  const w = Math.min(width, height / 2.55, depth / (grilleShare * parts.grate.reach), 12);
  if (w < 2.7) return;
  // A long lift needs larger bores. Feed the underside of a full grate
  // from a distribution box, leaving room for the brackets along the run.
  const span = Math.min(w, depth / parts.grate.reach);
  if (height > 5.2 * w && span >= 2.7) {
    const h = Math.min(height, span * 15);
    return { kind: 'coolingRiser', mirrored, normal: slot.normal, mount: [x, y + height - h, z],
      width: span, height: h, depth: span * parts.grate.reach };
  }
  const h = Math.min(height, w * 9);
  return { kind: 'coolingLoop', mirrored, normal: slot.normal, mount: [x, y + height - h, z],
    width: w, height: h, depth: w * grilleShare * parts.grate.reach };
}

/** A neighbouring wing can close a recess even when both mounts fit.
 * Keep a full intake depth clear in front of the blades. */
export function blockedBy(unit: Equipment, b: KitBlock) {
  const { mount: [x, y, z], normal: [nx, nz], width, height, depth } = unit;
  if (b.y0 >= y + height || b.y1 <= y) return false;
  const vent = unit.kind === 'grille' || unit.kind === 'filterBank' ||
    unit.kind === 'coolingLoop' || unit.kind === 'coolingRiser';
  const reach = vent ? 2 * depth : depth;
  const x1 = x + nx * reach, z1 = z + nz * reach;
  const top = b.pad ?? b;
  // A branch meeting its socket exactly can differ by a few ulps after
  // conversion from the two centres. Only a positive overlap obstructs it.
  const dx = Math.abs(nz) * width / 2 - 1e-7, dz = Math.abs(nx) * width / 2 - 1e-7;
  return Math.min(b.x - b.w / 2, top.x - top.w / 2) < Math.max(x, x1) + dx &&
    Math.max(b.x + b.w / 2, top.x + top.w / 2) > Math.min(x, x1) - dx &&
    Math.min(b.z - b.d / 2, top.z - top.d / 2) < Math.max(z, z1) + dz &&
    Math.max(b.z + b.d / 2, top.z + top.d / 2) > Math.min(z, z1) - dz;
}

const enamel: Record<string, Vec3> = {
  shadow: [0.15, 0.16, 0.18],
  steel: [0.39, 0.44, 0.48],
  iron: [0.24, 0.26, 0.29],
  blade: [0.73, 0.78, 0.8],
  rim: [1.06, 1.05, 1.01],
};

// The source is baked once by scripts/bake-block-parts.py. Keep the
// small, flat faces in the building draw with the other service runs.
export function drawEquipment(unit: Equipment, cutters: { cut: Cut }[],
    face: (points: Vec3[], tint: Vec3) => void) {
  const { mount: [x, y, z], normal: [nx, nz], width, height, depth, kind } = unit;
  // Check the full mounting rectangle against the cladding cutters, not
  // just the pipe centres. Losing either socket takes the whole run.
  const onDeck = kind === 'cowl' || isDeckPart(kind);
  const embed = onDeck ? 0 : 0.1 * depth;
  const x0 = x - nx * embed, z0 = z - nz * embed, x1 = x + nx * depth, z1 = z + nz * depth;
  const seat = unit.kind === 'grille' ? unit.seat : undefined;
  const bearing = seat && seat !== 'sill' ? embed : 0;
  const dx = Math.abs(nz) * (width / 2 + bearing), dz = Math.abs(nx) * (width / 2 + bearing);
  const under = seat === 'sill' || kind === 'shutter' || kind === 'brace' || onDeck ? 0.1 * depth : 0;
  const over = kind === 'brace' ? embed : 0;
  if (cutters.some(({ cut: c }) => c.y0 < y + height + over && c.y1 > y - under &&
    c.x0 < Math.max(x0, x1) + dx && c.x1 > Math.min(x0, x1) - dx &&
    c.z0 < Math.max(z0, z1) + dz && c.z1 > Math.min(z0, z1) - dz)) return;

  // Lay out a header as a bank turned through 90 degrees. Its foot is
  // the collector on the right. Keep the winding and outward axis intact.
  const across = kind === 'header';
  const mirror = 'mirrored' in unit && unit.mirrored;
  const place = (part: keyof typeof parts, offset: number, bottom: number, w: number, h: number, d: number,
      rotate = false, tint?: Vec3) => {
    const { xyz, faces } = parts[part];
    const vertices: Vec3[] = [];
    // Only lengthen straight sections. The collar, jog and elbow in
    // Plane.008 keep their proportions even on a multi-storey run.
    const jog = part === 'offsetPipe';
    const barrel = jog ? d / parts.offsetPipe.reach : w;
    const extra = jog ? Math.max(0, h - barrel * parts.offsetPipe.rise) :
      part === 'pipe' ? Math.max(0, h - 9 * d) : 0;
    for (let i = 0; i < xyz.length; i += 3) {
      const a = xyz[i] / 10000, b = xyz[i + 1] / 10000;
      const n = part === 'tube' || jog ? depth * 0.49 + d * (xyz[i + 2] / 10000 - 0.5)
        : (d + embed) * xyz[i + 2] / 10000 - embed;
      // Plane.037 ends with a straight horizontal stub. Extend only its
      // last section to the grille. Keep the bends and both bores alike.
      const lateral = jog ? offset - w / 2 + (a === 1 ? w : a * barrel) :
        offset + w * (seat === 'left' ? b - 0.5 : rotate ? 0.5 - b : a - 0.5);
      const stretch = jog ? (b < 0.2 ? 0 : b < 0.7 ? 0.46 : 1) :
        (b < 0.1 ? 0 : b < 0.4 ? 0.28 : b < 0.8 ? 0.56 : 1);
      const along = bottom + (h - extra) * (seat === 'left' ? 1 - a : rotate ? a : b) + extra * stretch;
      const u = across ? width / 2 - along : mirror ? -lateral : lateral;
      const v = across ? height / 2 + lateral : along;
      vertices.push([x + nz * u + nx * n, y + v, z - nx * u + nz * n]);
    }
    for (const [tone, polygons] of Object.entries(faces)) {
      for (const indices of polygons) {
        const points = indices.map(i => vertices[i]);
        face(mirror ? points.reverse() : points, tint ?? enamel[tone]);
      }
    }
  };
  if (kind === 'coolingRiser') {
    const rise = width * parts.grate.rise, box = width * 0.75;
    const foot = box * parts.junction.rise, centre = -0.09 * width;
    place('grate', 0, height - rise, width, rise, depth);
    place('junction', centre, 0, box, foot, box * parts.junction.reach);
    const start = foot * 0.72, end = height - rise + width * 0.08;
    for (const side of [-1, 1]) {
      const bore = width * (side < 0 ? 0.135 : 0.098);
      place('tube', centre + side * width * 0.16, start, bore, end - start, bore, false,
        side < 0 ? enamel.steel : enamel.blade);
    }
    const brackets = Math.ceil((end - start) / (width * 3));
    for (let i = 1; i <= brackets; i++) {
      place('saddle', centre, start + (end - start) * i / (brackets + 1) - width * 0.04,
        width * 0.61, width * 0.08, depth * 0.84);
    }
    return;
  }
  if (kind === 'coolingLoop') {
    const grate = width * grilleShare, rise = grate * parts.grate.rise;
    const valve = width * valveShare, base = valve * parts.valve.rise;
    place('grate', (width - grate) / 2, height - rise, grate, rise, depth);
    place('valve', (valve - width) / 2, 0, valve, base, valve * parts.valve.reach);
    // The outer line climbs past the inner elbow to the high port.
    // Both penetrate the top flange and end inside the near jamb.
    const start = base * 0.84, end = width / 2 - grate * 0.94;
    const line = (foot: number, port: number, bore: number, tint: Vec3) => {
      const left = width * foot;
      place('offsetPipe', (left + end) / 2, start, end - left,
        height - port * rise - start, width * bore, false, tint);
    };
    line(-0.45, 0.24, 0.068, enamel.steel);
    line(-0.31, 0.68, 0.054, enamel.blade);
    // One wall shoe on each straight section, clear of the doglegs.
    const free = height - base - rise;
    for (const [t, x] of [[0.19, -0.35], [0.81, -0.256]]) {
      place('saddle', x * width, base + t * free, width * 0.28, width * 0.065, depth * 0.76);
    }
    return;
  }
  if (kind === 'filterBank') {
    const grille = height / parts.grate.rise, filters = height * 0.44 / parts.cartridges.rise;
    place('grate', (grille - width) / 2, 0, grille, height, depth);
    place('cartridges', (width - filters) / 2, height * 0.28, filters, height * 0.44, filters * parts.cartridges.reach);
    const length = width - grille - filters + height * 0.14, centre = (grille - filters) / 2;
    for (const y of [0.39, 0.61]) {
      place('tube', centre, (y - 0.065) * height, length, height * 0.13, height * 0.13, true, y < 0.5 ? enamel.steel : enamel.blade);
    }
    const brackets = Math.max(1, Math.floor(length / (height * 2.8)));
    for (let i = 1; i <= brackets; i++) {
      place('saddle', centre + length * (i / (brackets + 1) - 0.5), height * 0.24,
        height * 0.14, height * 0.52, depth * 0.79);
    }
    return;
  }
  if (kind !== 'pair' && kind !== 'single' && kind !== 'bank' && !across) {
    place(kind, 0, 0, width, height, depth, seat === 'right');
    return;
  }
  if (kind === 'bank' || across) {
    // Supply and return share a collector at each end. A smaller takeoff
    // leaves the same foot and turns through the wall before the far end.
    const span = across ? height : width, length = across ? width : height;
    const socket = span * 0.22;
    const foot = across ? socket : span * parts.junction.rise;
    const start = foot * 0.55, end = length - socket * 0.55;
    place(across ? 'duct' : 'junction', 0, 0, span, foot, depth);
    place('saddle', -span * 0.115, length - socket, span * 0.77, socket, depth);
    const bore = Math.min(span * 0.25, depth * 0.7);
    place('tube', -span * 0.27, start, bore, end - start, bore, false, enamel.iron);
    place('tube', span * 0.043, start, bore * 0.8, end - start, bore * 0.8);
    place('pipe', span * 0.32, start, bore * 0.78, length * 0.83 - start, depth * 0.81);
    // Bolt the lines back into the wall at intervals along the run.
    const supports = Math.min(6, Math.max(1, Math.floor(length / (span * 3))));
    for (let j = 1; j <= supports; j++) {
      const t = j / (supports + 1), full = t < 0.8;
      place('saddle', full ? 0 : -span * 0.115, length * t - span * 0.04,
        span * (full ? 0.94 : 0.73), span * 0.08, depth * 0.93, false, enamel.rim);
    }
    return;
  }
  // Free wall runs have a manifold at the foot and elbows returning
  // through the wall. Only the corner solver may install a sloped intake.
  const foot = width * 0.18;
  place('duct', 0, 0, width * 0.93, foot, depth);
  const diameter = Math.min(depth * 0.81, width * 0.22);
  if (kind === 'single') {
    place('duct', 0.19 * width, foot * 0.8, width * 0.46, height - foot * 0.8, depth * 0.82, true);
    place('pipe', -0.22 * width, foot * 0.57, diameter, height - foot, depth * 0.88);
    return;
  }
  for (const u of [-0.17, 0.17]) {
    const end = height - (u > 0 ? width * 0.32 : 0);
    place('pipe', u * width, foot * 0.57, diameter, end - foot * 0.57, depth * 0.88);
    place('saddle', u * width, end - diameter * 0.72, diameter * 1.34, diameter * 0.72, depth * 0.21);
  }
  place('saddle', 0, height * 0.39, width * 0.64, width * 0.063, depth * 0.93, false, enamel.iron);
}
