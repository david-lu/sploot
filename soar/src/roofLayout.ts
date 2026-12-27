/** Unstaffed roofs share models and collision shapes with the outposts.
 * Group pieces into working bays, each facing the open part of its roof. */
import { rng } from './kitBlocks';
import { SIZE, type Bay, type Slot } from './outpost';
import type { KindSpec, RoofSite, RuinSection } from './ruins';
import type { Vec3 } from './world';

const pumps: Bay = [['tanks', 0, 0], ['pipes', -1, 2.95], ['generator', 4.65, 0, -1]];
const cooling: Bay = [['turbine', 0, 0], ['turbine', 6.1, 0], ['pipes', 3.05, 4.6]];
const signal: Bay = [['shelter', 0, 0], ['mast', 5, -2.8], ['relay', 5, 1], ['barrier', 0, 5.2]];
const loading: Bay = [['cargo', 0, 0], ['supplies', -3.35, 4.1], ['supplies', 0.25, 4.1]];
const station: Bay = [['tower', 0, 0], ['generator', 4.5, -0.6], ['barrier', 4.9, 1.5]];
const aerial: Bay = [['mast', 0, 0], ['generator', 3, 0], ['pipes', 3, 2.4]];
const uplink: Bay = [['base', 0, 0], ['relay', 4, 0], ['generator', 3.8, 2.6]];
const cabinets: Bay = [['generator', 0, 0], ['pipes', 3.6, 0]];
const storage: Bay = [['supplies', 0, 0], ['supplies', 3.6, 0], ['barrier', 1.8, 2.1]];
const vent: Bay = [['pipes', 0, 0], ['relay', 3, 0]];
const layouts = [
  [pumps, cooling, cabinets, aerial, signal, pumps], [signal, uplink, station, cabinets, aerial, signal],
  [loading, storage, station, pumps, loading, storage], [cooling, cooling, pumps, cabinets, signal, pumps],
  [station, signal, storage, uplink, loading, aerial], [loading, loading, storage, cabinets, station, storage],
];

function bounds([kind, x, z, turn = 0]: Slot) {
  const [a, , b] = SIZE[kind], w = turn % 2 ? b : a, d = turn % 2 ? a : b;
  return { left: x - w / 2, right: x + w / 2, back: z - d / 2, front: z + d / 2 };
}

/** Anchor a bay by its outer corner. Alternate ends of the long side,
 * fitting smaller pairs where a full installation would crowd the yard. */
export function serviceRoof(centre: Vec3, width: number, depth: number, yaw: number, seed: number, terrace: boolean): RoofSite {
  const props: RoofSite['props'] = [], random = rng(seed);
  const plan = layouts[Math.floor(random() * layouts.length)];
  const w = Math.max(width, depth), d = Math.min(width, depth);
  const angle = yaw + (width < depth ? Math.PI / 2 : 0);
  const c = Math.cos(angle), s = Math.sin(angle);
  const xSide = random() < 0.5 ? 1 : -1, zSide = random() < 0.5 ? 1 : -1;
  const placed: ReturnType<typeof bounds>[] = [];
  const limit = terrace ? 1 : Math.min(plan.length, Math.ceil(w * d / 290));
  for (let i = 0; i < limit; i++) {
    const xSign = i % 2 ? -xSide : xSide, zSign = i === 1 || i === 2 || i === 5 ? -zSide : zSide;
    const inset = Math.min(6, Math.max(0, (w - 26) / 4)) * random();
    for (const bay of [plan[i], random() < 0.5 ? cabinets : vent, [['relay', 0, 0]] as Bay]) {
      const boxes = bay.map(bounds);
      // Two inboard service buildings flank the central landing lane
      // on the largest roofs. Leave the shorter edges open for takeoff.
      const u = i < 4 ? -w / 2 + 0.95 + inset - Math.min(...boxes.map(b => b.left))
        : -3.8 - Math.max(...boxes.map(b => b.right));
      const v = i < 4 ? -d / 2 + 0.95 - Math.min(...boxes.map(b => b.back))
        : -0.5 * (Math.min(...boxes.map(b => b.back)) + Math.max(...boxes.map(b => b.front)));
      const row: Slot[] = bay.map(([kind, x, z, turn = 0]) =>
        [kind, xSign * (x + u), zSign * (z + v), (zSign < 0 ? 2 : 0) + turn * xSign * zSign]);
      const spans = row.map(bounds);
      if (spans.some(b => b.left < -w / 2 + 0.8 || b.right > w / 2 - 0.8 ||
        b.back < -d / 2 + 0.8 || b.front > d / 2 - 0.8 ||
        (b.left < 2.5 && b.right > -2.5 && b.back < 2.5 && b.front > -2.5) ||
        placed.some(p => b.left < p.right + 1 && b.right > p.left - 1 &&
          b.back < p.front + 1 && b.front > p.back - 1))) continue;
      placed.push(...spans);
      for (const [kind, x, z, turn = 0] of row) {
        const foot: Vec3 = [centre[0] + c * x + s * z, centre[1], centre[2] + c * z - s * x];
        props.push({ kind, foot, yaw: angle + turn * Math.PI / 2 });
      }
      break;
    }
  }
  return { centre, props };
}

/** Fused towers and arms of the central spire can cover a neighbouring
 * rooftop. Reserve their full width, including the projecting ribs. */
export function roofClearance(sections: RuinSection[], kinds: KindSpec[]) {
  const volumes = sections.flatMap(section => {
    const k = kinds[section.kind], [x, y, z] = section.pos, [sx, sy, sz] = section.scale;
    const a = section.turn * Math.PI / 2, c = Math.cos(a), t = Math.sin(a);
    // One envelope per storey, except the long, irregular spire wings.
    const parts = k.role === 'launch' && k.blocks ? k.blocks : [
      { x: 0, z: 0, w: k.size[0], d: k.size[2], y0: 0, y1: k.size[1] },
    ];
    return parts.map(b => ({
      section, x: x + c * b.x * sx + t * b.z * sz, z: z + c * b.z * sz - t * b.x * sx,
      y0: y + sy * b.y0, y1: y + sy * b.y1, c, t, w: b.w * sx / 2, d: b.d * sz / 2,
    }));
  });
  return (s: RuinSection, site: RoofSite) => {
    const [x, y, z] = site.centre;
    const reach = Math.hypot(kinds[s.kind].size[0] * s.scale[0], kinds[s.kind].size[2] * s.scale[2]);
    const near = volumes.filter(v => v.section !== s && v.y1 > y + 0.01 && v.y0 < y + 10 &&
      Math.abs(v.x - x) < v.w + v.d + reach && Math.abs(v.z - z) < v.w + v.d + reach);
    if (near.length) site.props = site.props.filter(({ kind, foot: [a, , b] }) => {
      const [w, h, d] = SIZE[kind], radius = Math.hypot(w, d) / 2;
      return !near.some(v => v.y0 < y + h &&
        Math.abs(v.c * (a - v.x) - v.t * (b - v.z)) < v.w + radius &&
        Math.abs(v.t * (a - v.x) + v.c * (b - v.z)) < v.d + radius);
    });
    return site.props.length > 0;
  };
}
