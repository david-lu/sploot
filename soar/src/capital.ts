/** Each parcel follows the tangent to a circular street. Its local X is
 * along the street and +Z faces away from the centre. */
import { rng, type KitBlock } from './kitBlocks';
import type { Deck, RuinBox, RuinLayoutOptions, RuinPlan, Style } from './ruins';
import type { Block, Vec3, World } from './world';
import type { Slot } from './outpost';
import { keepInstallations } from './roofLayout';

export interface Lot {
  angle: number;
  radius: number;
  seed: number;
  boxes: RuinBox[];
  bridges: number;
  style: Style;
  damage: number;
  /** Link to the preceding podium along this arc, stopping at the avenues. */
  link?: { angle: number; height: number; width: number };
}

export const CITY_RADIUS = 1400;
export const WALL_CLEARANCE = 160;

/** Three arms radiate from the core. The valley between the two
 * western arms stays clear for the climbing route. */
export const SPIRE_ARMS = [0.86, 0.77, 0.68].map((height, i) => ({
  angle: Math.PI / 2 + i * Math.PI * 2 / 3, height,
}));

/** Keep the two opposing gates on the first thermal's
 * axis. The other avenues divide the city into unequal wedges. */
export function avenues(seed: number) {
  const r = rng(seed ^ 0x5ac3);
  return Array.from({ length: 8 }, (_, i) => i * Math.PI / 4 + (i % 4 ? (r() - 0.5) * 0.25 : 0));
}

const pier = { x: 0, z: -2.4, w: 7.6, d: 7.6, corner: 0.55 };

/** Look out into the scattered towers with the capital at our back.
 * Favour the morning side of the city, with the disc off the flight line. */
export function lookoutSite(plan: Pick<RuinPlan, 'sections' | 'buildings' | 'kinds'>) {
  const inset = Math.hypot(pier.w, pier.d) / 2 + 0.25;
  let site: { x: number; y: number; z: number; yaw: number; building: number } | undefined, best = Infinity;
  for (const section of plan.sections) {
    const kind = plan.kinds[section.kind];
    if (!section.column || kind.role !== 'block') continue;
    // On a stepped roof the highest slab may be set well back from the
    // drop. Use the outermost supported corner of the upper two floors.
    let lip = 0;
    const [cx, , cz] = section.pos, top = plan.buildings[section.building].top;
    const bearing = Math.atan2(cx, cz);
    const score = Math.abs(Math.hypot(cx, cz) - 3450) * 0.7 + 1.3 * Math.abs(top - 510)
      + 560 * Math.abs(Math.abs(bearing - 0.77) - 0.4) + (kind.cuts ? 450 : 0);
    if (score >= best) continue;
    for (const { min, max } of section.roofs ?? []) {
      if (max[1] < top - 10 || Math.min(max[0] - min[0], max[2] - min[2]) < 2 * inset) continue;
      const x = cx < 0 ? min[0] + inset : max[0] - inset;
      const z = cz < 0 ? min[2] + inset : max[2] - inset;
      const r = Math.hypot(x, z);
      if (r < 3100 || r <= lip) continue;
      lip = r;
      best = score;
      site = { x: x - pier.z * x / r, y: max[1], z: z - pier.z * z / r, yaw: Math.atan2(x, z), building: section.building };
    }
  }
  if (!site) throw new Error('No outer roof for the lookout');
  return site;
}

export function addLookout(plan: RuinPlan, blocks: Block[], site: ReturnType<typeof lookoutSite>): World['spawn'] {
  const { x, y, z, yaw, building } = site;
  const c = Math.cos(yaw), s = Math.sin(yaw), height = 8;
  const at = (u: number, v: number): Vec3 => [x + c * u + s * v, y + height, z + c * v - s * u];
  const cap = { x: 0, z: 0, w: 8.6, d: 12.6, corner: 0.55 };
  const kind = plan.kinds.length;
  plan.kinds.push({
    id: Math.max(...plan.kinds.map(k => k.id)) + 1, role: 'block', system: 'monolith', family: 0,
    style: 'brutalist', plan: 'rect', size: [cap.w, height, cap.d], seed: 41, roof: height,
    blocks: [
      { ...pier, face: 'plates', y0: 0, y1: 3.2 },
      { ...pier, face: 'transfer', pad: cap, y0: 3.2, y1: 7.1 },
      { ...cap, face: 'head', y0: 7.1, y1: height },
    ],
    decks: [{ min: [-3.9, -6.15], max: [3.9, 6.15], y: height }],
  });
  // Two conservative landing rectangles inside the turned slab.
  const roofs = [-3, 3].map((v): Block => {
    const [a, h, b] = at(0, v);
    return { kind: 'rock', min: [a - 2.12, y, b - 2.12], max: [a + 2.12, h, b + 2.12] };
  });
  plan.sections.push({ kind, building, column: false, pos: [x, y, z], turn: yaw * 2 / Math.PI, scale: [1, 1, 1], roofs });
  plan.buildings[building].top = Math.max(plan.buildings[building].top, y + height);
  blocks.push(...roofs);

  // Keep the footing clear of the host's plant.
  for (const roof of plan.roofSites ?? []) {
    if (Math.abs(roof.centre[1] - y) > 10) continue;
    keepInstallations(roof, ({ foot: [a, , b] }) => Math.hypot(a - x, b - z) > 15);
  }
  const kit: Slot[] = [
    // Two matched generator sets over the supporting pier. Pipe returns
    // sit behind them, controls facing the clear cross aisle.
    ['pipes', -1.85, -4.95], ['pipes', 1.85, -4.95],
    ['generator', -1.85, -2.62], ['generator', 1.85, -2.62],
    // Light the spares rack from across the runway. Guard the open side.
    ['supplies', -2.92, 0.5, 1],
    ['mast', 3, -0.2, -1], ['barrier', 3.45, 3.35, -1],
  ];
  plan.roofSites = (plan.roofSites ?? []).filter(roof => roof.props.length);
  plan.roofSites.push({ centre: at(0, 0), props: kit.map(([kind, u, v, turn = 0]) =>
    ({ kind, foot: at(u, v), yaw: yaw + turn * Math.PI / 2 })) });
  return { pos: at(0, 4.4), yaw };
}

export function cityRings(seed: number, radius: number, o: RuinLayoutOptions): Lot[] {
  const lots: Lot[] = [], roads = avenues(seed), scale = radius / CITY_RADIUS;
  // Compare even the buried part of the buildings from the same floor.
  const ceiling = Math.min(332, (o.launch.top + o.floor) / 2);
  const roof = (share: number) => Math.floor(ceiling * share / 4) * 4;
  const block = (lot: Lot, x: number, w: number, d: number, top: number, base = o.floor) => {
    lot.boxes.push({ min: [x - w / 2, base, -d / 2], max: [x + w / 2, top, d / 2] });
  };

  // Subdivide each arc independently. Use its inner radius to fit even
  // the deepest corners between the two bounding rays. Vary frontages
  // and setbacks within the arc, keeping the circular flight lanes open.
  function ring(at: number, depth: number, spacing: number, lane: number, viaduct = 0, wall = false) {
    const inner = at - depth / 2, margin = Math.asin(lane / 2 / inner);
    for (const [ward, start] of roads.entries()) {
      const arc = (roads[ward + 1] ?? 2 * Math.PI) - start - 2 * margin;
      const key = Math.imul(seed, 65537) + at * 1000 + ward * 32;
      const layout = rng(key ^ 0x7e21);
      const count = Math.max(wall ? 3 : 1, Math.round(arc * at / spacing + layout() - 0.5));
      const weights = Array.from({ length: count }, () => wall ? 1 : 0.68 + 0.64 * layout());
      const step = arc / weights.reduce((a, b) => a + b, 0);
      let angle = start + margin, previous = angle;
      for (let i = 0; i < count; i++) {
        const span = step * weights[i], r = rng(key + i);
        const d = depth * scale * (wall ? 1 : 0.34 + 0.51 * r());
        const w = 2 * inner * scale * Math.tan(span / 2) * (wall ? 0.985 : 0.42 + 0.46 * r());
        const offset = (r() - 0.5) * (depth * scale - d);
        const lot: Lot = {
          angle: angle + span / 2, radius: at * scale + (viaduct ? 0 : offset),
          seed: key + i, boxes: [], bridges: 0, style: r() < 0.5 ? 'brutalist' : 'scifi', damage: 0.68,
        };
        angle += span;
        lots.push(lot);
        if (wall) {
          // Low parapets hold the edge together between the paired gate towers.
          const gate = i === 0 || i === count - 1, top = roof(0.24);
          block(lot, 0, w, d, top);
          if (gate || r() < 0.65) block(lot, 0, w * (gate ? 0.48 : 0.76), d * 0.68,
            roof(gate ? 0.65 : 0.31 + 0.19 * r()), top);
          lot.damage = gate ? 0.32 : 0.65;
          continue;
        }

        // Low halls, vertical blades, asymmetric twins and towers rising
        // from a shared plinth. The tallest accents favour the inner rings.
        const h = roof((0.29 + 0.71 * r() ** 1.5) * (1.08 - at / 4000));
        const side = r() < 0.5 ? -1 : 1, shape = r();
        if (viaduct) {
          // A concrete viaduct follows the chords between podiums, low
          // enough to leave the towers and their damaged tops independent.
          const height = roof(viaduct);
          const base = Math.min(Math.floor(h * 0.69), height + Math.round(h * (0.08 + 0.17 * r())));
          if (i) lot.link = { angle: lot.angle - previous, height, width: 24 * scale };
          previous = lot.angle;
          block(lot, 0, w, d, base);
          if (shape < 0.31 && w > 68 * scale) {
            block(lot, side * w * 0.22, w * 0.37, d * 0.72, h, base);
            block(lot, -side * w * 0.26, w * 0.28, d * 0.59, Math.round(base + (h - base) * 0.58), base);
          } else {
            const width = w * (0.36 + 0.49 * r());
            block(lot, side * (w - width) * 0.32, width, d * (0.36 + 0.51 * r()), h, base);
          }
        } else if (shape < 0.22) {
          block(lot, 0, w, d, roof(0.07 + 0.21 * r()));
        } else if (shape < 0.51 && w > 66 * scale) {
          block(lot, side * w * 0.29, w * 0.42, d, h);
          block(lot, -side * w * 0.34, w * 0.32, d * 0.76, Math.round(h * (0.45 + r() * 0.38)));
          lot.bridges = 1;
        } else if (shape < 0.72) {
          const terrace = Math.round(h * (0.27 + r() * 0.28));
          block(lot, 0, w, d, terrace);
          if (w > 95 * scale && r() < 0.45) {
            block(lot, side * w * 0.22, w * 0.37, d * 0.72, h, terrace);
            block(lot, -side * w * 0.26, w * 0.28, d * 0.59, Math.round(h * 0.78), terrace);
          } else block(lot, 0, w * (0.43 + 0.36 * r()), d * 0.69, h, terrace);
        } else {
          block(lot, 0, w * (0.57 + r() * 0.43), d, h);
        }
      }
    }
  }
  ring(430, 116, 114, 112);
  ring(648, 130, 138, 122, 0.14);
  ring(886, 112, 142, 130);
  ring(1110, 138, 160, 144, 0.09);
  ring(1355, 84, 172, 176, 0, true);
  return lots;
}

/** The low end of each wing fans into a group of buildings. Each has
 * its own ground footprint and crown. Keep the tops back from the
 * main shafts so their roofs and the west approach stay usable. */
export function spireBuildings(seed: number, s: number, floor: number, top: number): Lot[] {
  const lots: Lot[] = [];
  const tower = (angle: number, x: number, radius: number, w: number, d: number, height: number) => {
    const key = Math.imul(seed, 104729) + 3109 * (lots.length + 1);
    const r = rng(key);
    const roof = Math.round(top * height * (0.89 + 0.21 * r()));
    const box = (width: number, depth: number, y0: number, y1: number): RuinBox => ({
      min: [(x - width / 2) * s, y0, -depth * s / 2],
      max: [(x + width / 2) * s, y1, depth * s / 2],
    });
    const shoulder = Math.round(roof * (0.34 + r() * 0.32));
    const boxes = [box(w, d, floor, shoulder),
      box(w * (0.62 + r() * 0.21), d * (0.64 + r() * 0.22), shoulder, roof)];
    lots.push({ angle, radius: radius * s, seed: key, boxes, bridges: 0,
      style: r() < 0.55 ? 'brutalist' : 'scifi', damage: 0 });
  };
  for (const { angle, height } of SPIRE_ARMS) {
    // Stagger the two sides, then step down to the end of the arm.
    for (const side of [-1, 1]) {
      tower(angle, side * 2.19, 4.25, 2.05, 2.02, height * (0.36 + side * 0.035));
      tower(angle, side * 1.95, 6.28, 1.92, 1.98, height * (0.24 - side * 0.04));
      tower(angle, side * 2.35, 8.1, 1.83, 1.62, height * (0.16 + side * 0.03));
    }
    tower(angle, 0, 7.54, 2.79, 2.56, height * 0.33);
    tower(angle, 0, 9.65, 1.92, 1.61, height * 0.17);
  }
  // Gatehouses beside the ascent. The entrance remains open to the west.
  for (const side of [-1, 1]) {
    tower(-Math.PI / 2, side * 2.1, 6.77, 1.61, 2.16, 0.23);
    tower(-Math.PI / 2, side * 1.72, 8.93, 2.0, 2.08, 0.13);
  }
  return lots;
}

/** The core and each of the three bundled arms stand on their own
 * foundations. The arms share one mesh, scaled from ground level. */
export function citadelShaft(s: number, h: number, below: number) {
  const core: KitBlock[] = [], wing: KitBlock[] = [];
  const stage = (blocks: KitBlock[], face: KitBlock['face'], z: number, w: number, d: number, low: number, high: number) => {
    blocks.push({ face, x: 0, z: z * s, w: w * s, d: d * s, y0: low * h, y1: high * h, corner: Math.min(w, d) * s * 0.18 });
  };
  stage(core, 'fins', 0, 6.2, 6.2, 0, 0.35);
  stage(core, 'plates', 0, 4.55, 4.55, 0.35, 0.57);
  stage(core, 'fins', 0, 3.1, 3.1, 0.57, 0.74);
  stage(core, 'riser', 0, 1.94, 1.94, 0.74, 0.88);
  stage(core, 'fins', 0, 1.08, 1.08, 0.88, 1);

  // A stepped skyline along each arm, with distinct crowns and deep
  // vertical joints between the shafts.
  stage(wing, 'fins', 2.66, 3.8, 3.5, 0, 0.62);
  stage(wing, 'plates', 2.44, 3.12, 3.06, 0.62, 0.81);
  stage(wing, 'fins', 2.1, 2.32, 2.24, 0.81, 0.95);
  stage(wing, 'riser', 1.89, 1.23, 1.17, 0.95, 1);
  stage(wing, 'plates', 4.98, 3.08, 2.86, 0, 0.44);
  stage(wing, 'fins', 4.84, 2.62, 2.47, 0.44, 0.68);
  stage(wing, 'mantle', 4.84, 2.5, 2.28, 0.68, 0.715);
  stage(wing, 'riser', 4.62, 1.41, 1.4, 0.715, 0.79);
  stage(wing, 'fins', 6.96, 2.56, 2.45, 0, 0.36);
  stage(wing, 'plates', 6.86, 2.16, 2.04, 0.36, 0.51);
  stage(wing, 'head', 6.86, 2.1, 1.98, 0.51, 0.534);
  stage(wing, 'riser', 6.66, 1.24, 1.24, 0.534, 0.578);
  for (const block of wing) {
    if (block.y0 > 0) block.y0 += below;
    block.y1 += below;
  }
  return { core, wing };
}

/** On the west side the buttress itself forms a climbing route. Each
 * pitch costs at most 66% of a full bar before the initial jump. The
 * top of each course is the footing for the next, even at distant LOD. */
export function westAscent(s: number, base: number, terrace: number, headAt: number, top: number) {
  const summit = s * 0.2;
  const entry = Math.min(12, terrace - 12);
  const flight = (floor: number, from: number, to: number, outer: number, inner: number, wide: number, narrow: number, back = 0) => {
    const count = Math.ceil((to - from) / 12);
    const weights = Array.from({ length: count }, (_, i) => i % 8 === 7 ? 2.5 : 1);
    const depth = (outer - inner) / weights.reduce((a, b) => a + b, 0);
    const blocks: KitBlock[] = [], decks: Deck[] = [];
    let radius = outer;
    for (let i = 0; i < count; i++) {
      const y0 = from - floor + (to - from) * i / count, y1 = from - floor + (to - from) * (i + 1) / count;
      const next = radius - depth * weights[i], width = wide + (narrow - wide) * i / count;
      const end = back && i === count - 1 ? inner : back;
      blocks.push({ face: 'ascent', x: -(radius + end) / 2, z: 0, w: radius - end, d: width, y0, y1, corner: width * 0.09 });
      decks.push({ min: [-radius, -width * 0.34], max: [-next, width * 0.34], y: y1, thick: y1 - y0 });
      radius = next;
    }
    return { blocks, decks };
  };
  const podium = flight(base, entry, terrace, 11 * s, 9.5 * s, s, 0.8 * s, 8.5 * s);
  podium.blocks.unshift({ face: 'fins', x: -10 * s, z: 0, w: 3 * s, d: 1.22 * s, y0: 0, y1: entry - base, corner: 0.14 * s });
  podium.decks.unshift({ min: [-11.5 * s, -0.36 * s], max: [-11 * s, 0.36 * s], y: entry - base });
  // Only the gatehouse roof spans the space between the two flights.
  podium.blocks.push({ face: 'plates', x: -8.65 * s, z: 0, w: 1.7 * s, d: 1.48 * s, y0: 0, y1: terrace - base, corner: 0.1 * s });
  podium.decks.push({ min: [-9.5 * s, -0.56 * s], max: [-7.8 * s, 0.56 * s], y: terrace - base });
  const shaft = flight(terrace, terrace, headAt, 7.8 * s, 0.64 * s, 0.72 * s, 0.25 * s);
  // The sides of the stair are a stepped wing of their own. Each pair
  // of piers opens onto a landing. Keep the centre free for the climb.
  const steps = shaft.blocks.length;
  for (let i = 0; i < 7; i++) {
    const t = (i + 1) / 8, step = shaft.blocks[Math.floor(t * steps)];
    const x = step.x - step.w / 2, w = s * (1.46 - 0.63 * t), d = s * (1.27 - 0.84 * t);
    for (const sign of [-1, 1]) {
      const z = sign * (step.d * 0.38 + d / 2), y = step.y1;
      const pier = { x, z, w, d, corner: d * 0.15 };
      shaft.blocks.push(
        { ...pier, face: i % 2 ? 'plates' : 'fins', y0: 0, y1: y - s },
        { ...pier, face: 'riser', w: w * 0.79, d: d * 0.82, y0: y - s, y1: y - 0.18 * s },
        { ...pier, face: 'head', w: w * 0.77, d: d * 0.8, y0: y - 0.18 * s, y1: y },
      );
    }
  }
  // Continue the west spine and its flanking piers to the ground.
  for (const b of shaft.blocks) if (b.y0 === 0) podium.blocks.push({ ...b, y1: terrace - base });
  const last = (top - headAt) / Math.ceil((top - headAt) / 12);
  const head = flight(headAt, headAt, top - last, 0.64 * s, summit, 0.25 * s, 0.19 * s);
  const neck = top - headAt - last;
  head.blocks.push(
    { face: 'fins', x: 0, z: 0, w: 2 * summit, d: 2 * summit, y0: 0, y1: neck, corner: 0.08 * s },
    { face: 'ascent', x: 0, z: 0, w: 2 * summit, d: 2 * summit, y0: neck, y1: top - headAt, corner: 0.2 * summit },
  );
  head.decks.unshift({ min: [-summit, -summit * 0.8], max: [summit, summit * 0.8], y: top - headAt });
  return { podium, shaft, head };
}
