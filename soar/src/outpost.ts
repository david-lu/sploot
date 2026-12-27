import { random, type Block, type Vec3 } from './world';

// Placement bounds in metres. The individual contact surfaces fit inside these.
export const SIZE = {
  cargo: [10.5, 5.5, 5.2], generator: [3.2, 2.88, 2], relay: [2, 4.1, 2],
  base: [3.5, 2.5, 3.5], chest: [1.9, 0.8, 1.2],
  shelter: [7.2, 4.4, 8.4], tower: [4.8, 10, 4.8], turbine: [5.6, 4.1, 6.2],
  tanks: [5.4, 4.6, 3.1], pipes: [3.2, 1.35, 2.1], mast: [1.8, 7.6, 1.8],
  barrier: [4.4, 1.2, 1], supplies: [3.3, 2, 2.3], fence: [8, 2.5, 0.8],
} satisfies Record<string, Vec3>;
export type PropKind = keyof typeof SIZE;

/** Half extents on the roof axes, including pallets left at a slight angle. */
export function propFootprint(kind: PropKind, yaw: number) {
  const [w, , d] = SIZE[kind], c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  return { halfWidth: (w * c + d * s) / 2, halfDepth: (w * s + d * c) / 2 };
}

// Cross sections shared by the metalwork and its collision hulls.
export function shelterProfile(inset: number) {
  const a = 3.49 - inset, b = 4.12 - inset;
  return [[-a, 0], [a, 0], [a, 2.74], [a - 1.25, b], [1.3, b],
    [0.97, b - 0.29], [-a + 1.16, b - 0.29], [-a, 2.74]];
}
export const BARRIER_PROFILE = [[-0.5, 0], [0.5, 0], [0.5, 0.21], [0.238, 0.58], [0.171, 1.2],
  [-0.171, 1.2], [-0.238, 0.58], [-0.5, 0.21]];
export const CARGO_DECK = 5.32;

// Local metres and quarter turns. +Z is the main entrance, the origin
// is the open yard. Pieces in a bay share the first piece's placement.
export type Slot = [kind: PropKind, x: number, z: number, turn?: number];
export type Bay = [Slot, ...Slot[]];
interface Plan { name: string; crew: number; stores: Bay; bays: Bay[]; communications?: boolean }

// Leave the inward face of the case and the lane down the middle clear.
// The back row and the case share a loading apron, even on a mirrored site.
function stores(side: number, deep = false): Bay {
  const rack: Bay = [
    ['chest', side * 6.6, 8.1, 2], ['supplies', side * 10, 8.1, 2],
    ['supplies', side * 13.6, 8.1, 2], ['supplies', side * 13.6, 10.8, 2],
  ];
  if (deep) rack.push(['supplies', side * 10, 10.8, 2]);
  return rack;
}

function gatehouse(side: number): Bay {
  return [['tower', side * 8.9, 8.75, -side], ['generator', side * 13.4, 9.75, 2]];
}

const plans: Plan[] = [
  {
    name: 'Freight depot', crew: 4, stores: stores(-1, true),
    bays: [
      // Parallel freight doors open onto the loading aisle. Keep the short
      // ends free, with the sorting stacks against the opposite wall.
      [['cargo', -9.7, -13.65], ['cargo', -9.7, -7.8]],
      [['shelter', 10.9, -11.95]],
      [['supplies', 2.8, -14.2, 1], ['supplies', 2.8, -10.5, 1]],
      [['shelter', -11.2, 0.35, 1]],
      [['supplies', 12.9, -3.85, -1], ['supplies', 12.9, -0.25, -1],
        ['supplies', 10.15, -3.85, -1], ['supplies', 10.15, -0.25, -1]],
      gatehouse(1),
      [['mast', -2.4, -15.35], ['barrier', 0, -16.9]],
    ],
  },
  {
    name: 'Barracks', crew: 4, stores: stores(-1), communications: true,
    bays: [
      // Two dormitories share a forecourt with a perpendicular service bay.
      [['shelter', -3.4, -12.35], ['shelter', -11.15, -12.35]],
      [['shelter', -11.2, 0, 1]],
      [['cargo', 8.65, -13.85], ['mast', 2.05, -13.85]],
      [['tanks', 11.85, -7.6], ['pipes', 10.1, -4.65], ['generator', 13.65, -4.65]],
      gatehouse(1),
      [['supplies', 13.65, -1.95, -1], ['barrier', 11.8, 0.72]],
    ],
  },
  {
    name: 'Signal station', crew: 2, stores: stores(1), communications: true,
    bays: [
      // The service cabinets and lights flank the communications block.
      [['cargo', -1.8, -12.8], ['mast', -8.55, -12.8], ['mast', 4.95, -12.8]],
      [['shelter', -11.1, -3.35, 1]],
      [['generator', 10.9, -11.1], ['generator', 10.9, -13.55],
        ['pipes', 14.35, -12.3, -1]],
      [['tanks', 12.5, -4.3, -1], ['pipes', 9.55, -4.3, -1]],
      [['shelter', -10.65, 7.75, 2], ['supplies', -5.55, 8.25, 1]],
      [['mast', 13.7, 0.35, -1], ['barrier', 10.18, 0.35]],
    ],
  },
  {
    name: 'Power plant', crew: 3, stores: stores(1),
    bays: [
      // A row of intakes, a tank farm and a separate pair of generators.
      [['turbine', -4.35, -12.35], ['turbine', -10.62, -12.35]],
      [['tanks', 1.22, -12.38, -1], ['pipes', 1.22, -8.39]],
      [['tanks', 5.03, -12.38, -1], ['pipes', 5.03, -8.39]],
      [['generator', 10.65, -12.55], ['generator', 14.2, -12.55],
        ['pipes', 12.4, -9.99], ['mast', 12.4, -15.45]],
      [['shelter', 11.2, -1.95, -1]],
      [['generator', -12.4, -3.82, 1], ['generator', -12.4, -0.24, 1],
        ['pipes', -9.82, -2.03, 1], ['mast', -14.8, -2.03, 1]],
      gatehouse(-1),
    ],
  },
];

// The fence panels meet at their end posts. The short returns at the gate
// frame a 6.5 m lane. Both side walls have a separate pedestrian exit.
export const perimeter: Bay[] = [
  [['fence', -4, -18], ['fence', -12, -18]],
  [['fence', 4, -18], ['fence', 12, -18]],
];
for (const s of [-1, 1]) {
  perimeter.push(
    [['fence', s * 16.4, -6, -s], ['fence', s * 16.4, -14, -s], ['barrier', s * 16.4, 0.2, -s]],
    [['barrier', s * 5.8, 14], ['barrier', s * 3.75, 11.3, 1], ['mast', s * 5.45, 12.3, 2]],
    [['fence', s * 12, 14, 2], ['fence', s * 16.4, 10, -s]],
  );
}

/** Staffing and architecture share a building seed, independent of
 * animation, patrols, streaming order and the current surviving crew. */
export function outpost(block: Block) {
  const rnd = random(Math.imul(Math.round(block.min[0] * 10), 73856093) ^ Math.round(block.min[2] * 10));
  return { plan: plans[Math.floor(rnd() * plans.length)], turn: Math.floor(rnd() * 4), mirror: rnd() < 0.5 ? -1 : 1 };
}

export function capacity(kind: string) {
  // The turntable, relay and loot each occur at most once per roof.
  return Math.max(1, ...plans.map(p =>
    [p.stores, ...p.bays, ...perimeter].flat().filter(([item]) => item === kind).length));
}
