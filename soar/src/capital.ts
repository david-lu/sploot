/** Each parcel follows the tangent to a circular street. Its local X is
 * along the street and +Z faces away from the centre. */
import { rng, type KitBlock } from './kitBlocks';
import type { Deck, RuinBox, RuinLayoutOptions, RuinPlan, Style } from './ruins';
import type { Block, World } from './world';
import { fittingBounds } from './roofLayout';

export interface Lot {
  angle: number;
  radius: number;
  seed: number;
  boxes: RuinBox[];
  style: Style;
  damage: number;
}

export const CITY_RADIUS = 1400;
export const WALL_CLEARANCE = 160;

/** Bearing of the first climb relative to the lookout, on the right. */
export const FIRST_CLIMB = -0.66;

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

/** Look out into the scattered towers with the capital at our back.
 * Favour the morning side of the city, with the disc off the flight line. */
export function lookoutSite(plan: Pick<RuinPlan, 'sections' | 'buildings' | 'kinds'>) {
  let site: { x: number; y: number; z: number; yaw: number; building: number; roof: Block } | undefined;
  const shafts = plan.buildings.map(() => 0);
  for (const section of plan.sections) if (section.column) shafts[section.building]++;
  let best = Infinity;
  for (const section of plan.sections) {
    const kind = plan.kinds[section.kind];
    if (!section.column || kind.role !== 'block' || kind.cuts || !Number.isInteger(section.turn)) continue;
    const [cx, , cz] = section.pos, top = plan.buildings[section.building].top;
    const bearing = Math.atan2(cx, cz);
    const score = Math.abs(Math.hypot(cx, cz) - 3450) * 0.7 + 1.3 * Math.abs(top - 510)
      + 560 * Math.abs(Math.abs(bearing - 0.77) - 0.4) + 20 * Math.max(0, 455 - top)
      + (shafts[section.building] > 1 ? 700 : 0);
    if (score >= best) continue;
    for (const roof of section.roofs ?? []) {
      const { min, max } = roof;
      if (Math.abs(max[1] - top) > 0.01 || Math.min(max[0] - min[0], max[2] - min[2]) < 11) continue;
      const x = (min[0] + max[0]) / 2, z = (min[2] + max[2]) / 2;
      if (Math.hypot(x, z) < 3100) continue;
      // A sister tower in the same lot can occupy the foot of the
      // first current. Prefer a roof with open air beyond the facade.
      const yaw = Math.atan2(x, z), s = Math.sin(yaw), c = Math.cos(yaw);
      if (plan.buildings.some((other, i) => i !== section.building &&
        Math.hypot(other.x - x - 140 * s, other.z - z - 140 * c) < 185)) continue;
      best = score;
      site = { x, y: max[1], z, yaw, building: section.building, roof };
      break;
    }
  }
  if (!site) throw new Error('No outer roof for the lookout');
  return site;
}

/** Finish the existing shaft with a sloping shoulder and a compact head.
 * Its old top is fully covered. Only the new head is a roof at this height. */
export function taperLookout(plan: Pick<RuinPlan, 'sections' | 'kinds'>, site: ReturnType<typeof lookoutSite>) {
  const section = plan.sections.find(s => s.roofs?.includes(site.roof))!;
  const kind = plan.kinds[section.kind];
  let [sx, sy, sz] = section.scale;
  const [x, y, z] = section.pos, angle = section.turn * Math.PI / 2;
  const c = Math.round(Math.cos(angle)), s = Math.round(Math.sin(angle));
  const u = ((site.x - x) * c - (site.z - z) * s) / sx;
  const v = ((site.x - x) * s + (site.z - z) * c) / sz;
  const h = kind.size[1];
  const high = kind.blocks!.filter(b => b.face !== 'plant' && Math.abs(b.y1 - h) < 0.01);
  const distance = (b: KitBlock) => Math.hypot((b.pad ?? b).x - u, (b.pad ?? b).z - v);
  const cap = high.sort((a, b) => distance(a) - distance(b))[0];
  const { w, d, x: cx, z: cz } = cap.pad ?? cap;
  // A slender shaft needs no broad shelf underneath its head. Reduce
  // the free-standing tower and its landings together about its axis.
  const fit = Math.min(1, 43 / Math.max(w * sx, d * sz));
  if (fit < 1 && !plan.sections.some(p => p !== section && p.building === site.building && p.column)) {
    sx *= fit; sz *= fit;
    section.scale = [sx, sy, sz];
    for (const floor of section.roofs!) for (const point of [floor.min, floor.max]) {
      point[0] = x + (point[0] - x) * fit;
      point[2] = z + (point[2] - z) * fit;
    }
  }
  const crown = { x: cx, z: cz, w: 10.8 / sx, d: 9.6 / sz };
  const seat = h - Math.min(h * 0.28, (24 + 1.25 * Math.max(w * sx, d * sz)) / sy);
  const neck = h - Math.min(6.2 / sy, (h - seat) * 0.3);
  const ratio = seat / h, corner = Math.min(crown.w, crown.d) * 0.065;
  const blocks = kind.blocks!.map(b => ({ ...b, y0: b.y0 * ratio, y1: b.y1 * ratio }));
  const shoulder = { x: cx, z: cz, w: crown.w + 0.34 * (w - crown.w), d: crown.d + 0.34 * (d - crown.d) };
  const low = seat + 0.27 * (neck - seat), highAt = neck - 0.18 * (neck - seat);
  blocks.push({ face: 'transfer', x: cx, z: cz, w, d, corner: cap.corner, pad: shoulder, y0: seat, y1: low },
    { face: 'fins', ...shoulder, corner, y0: low, y1: highAt },
    { face: 'transfer', ...shoulder, corner, pad: crown, y0: highAt, y1: neck },
    { face: 'mantle', ...crown, corner, y0: neck, y1: h });
  const decks = kind.decks.filter(dk => dk.y < h - 0.01).map(dk => ({ ...dk, y: dk.y * ratio }));
  const halfW = 4.97 / sx, halfD = 4.37 / sz;
  decks.push({ min: [cx - halfW, cz - halfD], max: [cx + halfW, cz + halfD], y: h });
  section.kind = plan.kinds.length;
  plan.kinds.push({ ...kind, id: Math.max(...plan.kinds.map(k => k.id)) + 1, blocks, decks });
  for (const floor of section.roofs!) {
    if (floor !== site.roof) {
      floor.max[1] = y + (floor.max[1] - y) * ratio;
      continue;
    }
    site.x = x + c * cx * sx + s * cz * sz;
    site.z = z + c * cz * sz - s * cx * sx;
    const dx = Math.abs(c * halfW * sx + s * halfD * sz), dz = Math.abs(c * halfD * sz - s * halfW * sx);
    floor.min[0] = site.x - dx; floor.max[0] = site.x + dx;
    floor.min[2] = site.z - dz; floor.max[2] = site.z + dz;
  }
}

/** Pick a footing after construction. The player adapts to the occupied
 * roof, so the generator never needs to reserve or clear a route. */
export function roofSpawn(plan: RuinPlan, site: ReturnType<typeof lookoutSite>): World['spawn'] {
  const { x, y, z, yaw, roof } = site, s = Math.sin(yaw), c = Math.cos(yaw);
  const climbX = Math.sin(yaw + FIRST_CLIMB), climbZ = Math.cos(yaw + FIRST_CLIMB);
  const fixtures: { x: number; z: number; w: number; d: number; h: number }[] = [];
  for (const p of plan.sections) {
    if (p.column || p.building !== site.building || Math.abs(p.pos[1] - y) > 0.01) continue;
    const [w, h, d] = plan.kinds[p.kind].size, turned = Math.abs(p.turn % 2) === 1;
    fixtures.push({ x: p.pos[0], z: p.pos[2], w: (turned ? d * p.scale[2] : w * p.scale[0]) / 2,
      d: (turned ? w * p.scale[0] : d * p.scale[2]) / 2, h: h * p.scale[1] });
  }
  for (const group of plan.roofSites ?? []) for (const p of group.props) {
    if (Math.abs(p.foot[1] - y) > 0.01 || Math.hypot(p.foot[0] - x, p.foot[2] - z) > 16) continue;
    const { halfWidth: w, halfDepth: d, height: h } = fittingBounds(p, 0);
    fixtures.push({ x: p.foot[0], z: p.foot[2], w, d, h });
  }
  const gap = (a: number, b: number, h: number) => Math.min(4, ...fixtures.map(p => p.h < h ? 4 :
    Math.hypot(Math.max(0, Math.abs(p.x - a) - p.w), Math.max(0, Math.abs(p.z - b) - p.d))));
  let best = -Infinity, start: World['spawn'] | undefined;
  for (let a = roof.min[0] + 1; a < roof.max[0] - 1; a += 0.25) {
    for (let b = roof.min[2] + 1; b < roof.max[2] - 1; b += 0.25) {
      const room = gap(a, b, 0);
      if (room < 0.85) continue;
      const distance = Math.hypot(a - x - s * 3, b - z - c * 3);
      let score = Math.min(room, 1.8) - distance;
      // Keep roof equipment clear of the view and the step toward the first climb.
      for (let t = 1; t <= 3; t++) {
        score -= 3 * Math.max(0, 0.75 - gap(a + t * s, b + t * c, 0));
        score -= 3 * Math.max(0, 0.75 - gap(a + t * climbX, b + t * climbZ, 0));
      }
      // Keep the initial third-person view out of a wall or air intake.
      for (let t = 1; t <= 4; t++) score -= 3 * Math.max(0, 0.95 - gap(a - t * s, b - t * c, 1 + 0.44 * t));
      if (score > best) { best = score; start = { pos: [a, y, b], yaw }; }
    }
  }
  if (!start) throw new Error('No footing on the starting roof');
  return start;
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
  function ring(at: number, depth: number, spacing: number, lane: number, podium = 0, wall = false) {
    const inner = at - depth / 2, margin = Math.asin(lane / 2 / inner);
    for (const [ward, start] of roads.entries()) {
      const arc = (roads[ward + 1] ?? 2 * Math.PI) - start - 2 * margin;
      const key = Math.imul(seed, 65537) + at * 1000 + ward * 32;
      const layout = rng(key ^ 0x7e21);
      const count = Math.max(wall ? 3 : 1, Math.round(arc * at / spacing + layout() - 0.5));
      const weights = Array.from({ length: count }, () => wall ? 1 : 0.68 + 0.64 * layout());
      const step = arc / weights.reduce((a, b) => a + b, 0);
      let angle = start + margin;
      for (let i = 0; i < count; i++) {
        const span = step * weights[i], r = rng(key + i);
        const d = depth * scale * (wall ? 1 : 0.34 + 0.51 * r());
        const w = 2 * inner * scale * Math.tan(span / 2) * (wall ? 0.985 : 0.42 + 0.46 * r());
        const offset = (r() - 0.5) * (depth * scale - d);
        const lot: Lot = {
          angle: angle + span / 2, radius: at * scale + (podium ? 0 : offset),
          seed: key + i, boxes: [], style: r() < 0.5 ? 'brutalist' : 'scifi', damage: 0.68,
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
        if (podium) {
          // The low podiums follow the same arc, with gaps between lots.
          const height = roof(podium);
          const base = Math.min(Math.floor(h * 0.69), height + Math.round(h * (0.08 + 0.17 * r())));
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
    lots.push({ angle, radius: radius * s, seed: key, boxes,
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
