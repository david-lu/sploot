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
  { kind: PanelPart | DeckPart | 'cowl' | 'duct' | 'single' | 'pair' | 'bank' | 'header' }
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

/** A neighbouring wing can close a recess even when both mounts fit.
 * Keep a full intake depth clear in front of the blades. */
export function blockedBy(unit: Equipment, b: KitBlock) {
  const { mount: [x, y, z], normal: [nx, nz], width, height, depth } = unit;
  if (b.y0 >= y + height || b.y1 <= y) return false;
  const reach = unit.kind === 'grille' ? 2 * depth : depth;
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
  const place = (part: keyof typeof parts, offset: number, bottom: number, w: number, h: number, d: number,
      rotate = false, tint?: Vec3) => {
    const { xyz, faces } = parts[part];
    const vertices: Vec3[] = [];
    // Only lengthen straight sections. The collar, jog and elbow in
    // Plane.008 keep their proportions even on a multi-storey run.
    const extra = part === 'pipe' ? Math.max(0, h - 9 * d) : 0;
    for (let i = 0; i < xyz.length; i += 3) {
      const a = xyz[i] / 10000, b = xyz[i + 1] / 10000;
      const n = part === 'tube' ? depth * 0.49 + d * (xyz[i + 2] / 10000 - 0.5)
        : (d + embed) * xyz[i + 2] / 10000 - embed;
      const lateral = offset + w * (seat === 'left' ? b - 0.5 : rotate ? 0.5 - b : a - 0.5);
      const along = bottom + (h - extra) * (seat === 'left' ? 1 - a : rotate ? a : b)
        + extra * (b < 0.1 ? 0 : b < 0.4 ? 0.28 : b < 0.8 ? 0.56 : 1);
      const u = across ? width / 2 - along : lateral, v = across ? height / 2 + lateral : along;
      vertices.push([x + nz * u + nx * n, y + v, z - nx * u + nz * n]);
    }
    for (const [tone, polygons] of Object.entries(faces)) {
      for (const indices of polygons) face(indices.map(i => vertices[i]), tint ?? enamel[tone]);
    }
  };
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
