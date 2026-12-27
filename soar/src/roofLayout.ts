/** Unstaffed roofs share models and collision shapes with the outposts.
 * Group pieces into working bays, each facing the open part of its roof. */
import { rng } from './kitBlocks';
import { propFootprint, SIZE, type Bay } from './outpost';
import type { KindSpec, RoofSite, RuinSection } from './ruins';
import type { Vec3 } from './world';

const pumps: Bay = [['tanks', 0, 0], ['pipes', -0.95, 2.95], ['generator', 4.3, 0.35, -1]];
const cooling: Bay = [['turbine', 0, 0], ['turbine', 6.1, 0], ['pipes', 3.05, 4.6]];
const signal: Bay = [['shelter', 0, 0], ['mast', 5, -2.8], ['relay', 5, 0.1], ['barrier', 5.2, 3.9, -1]];
const loading: Bay = [['cargo', 0, 0], ['supplies', -3.1, 4.35], ['supplies', 0.85, 4.88, 1]];
const station: Bay = [['tower', 0, 0], ['generator', 4.5, -0.6], ['barrier', 4.9, 1.5]];
const aerial: Bay = [['mast', 0, 0], ['generator', 3, 0], ['pipes', 3, 2.4]];
const uplink: Bay = [['base', 0, 0], ['relay', 4, 0], ['generator', 3.8, 2.6]];
const cabinets: Bay = [['generator', 0, 0], ['pipes', 3.6, 0]];
const storage: Bay = [['supplies', 0, 0], ['supplies', 3.84, 0.33, 2], ['barrier', -2.78, 0.56, 1]];
const stores: Bay = [['supplies', 0, 0], ['supplies', 0.24, 3.15, 2]];
const vent: Bay = [['pipes', 0, 0], ['relay', 3, 0]];
const layouts = [
  [pumps, cooling, cabinets, signal, aerial, pumps], [signal, uplink, aerial, station, cabinets, signal],
  [loading, storage, loading, station, pumps, storage], [cooling, cooling, pumps, cabinets, signal, pumps],
  [station, signal, aerial, loading, storage, uplink], [loading, loading, storage, cabinets, station, storage],
];

const quarter = Math.PI / 2;
interface Pad { x: number; z: number; w: number; d: number }

/** Keep the machinery on its mounting axes. Pallets are handled separately
 * and can sit a few degrees off square. Measure the whole group after that
 * turn so its outermost corner still has to fit on intact concrete. */
function prepare(bay: Bay, random: () => number) {
  let left = Infinity, right = -Infinity, back = Infinity, front = -Infinity;
  const parts = bay.map(([kind, x, z, turn = 0]) => {
    const yaw = turn * quarter + (kind === 'supplies' ? (random() - 0.5) * 0.27 : 0);
    const { halfWidth, halfDepth } = propFootprint(kind, yaw);
    left = Math.min(left, x - halfWidth);
    right = Math.max(right, x + halfWidth);
    back = Math.min(back, z - halfDepth);
    front = Math.max(front, z + halfDepth);
    return { kind, x, z, yaw };
  });
  for (const p of parts) {
    p.x -= (left + right) / 2;
    p.z -= (back + front) / 2;
  }
  return { parts, w: (right - left) / 2, d: (front - back) / 2 };
}

/** A main installation with attached wings and, on larger roofs, a smaller
 * yard across the landing strip. Work in the long axis of the finished slab. */
export function serviceRoof(centre: Vec3, width: number, depth: number, yaw: number, seed: number, terrace: boolean): RoofSite {
  const props: RoofSite['props'] = [], random = rng(seed);
  const plan = layouts[Math.floor(random() * layouts.length)];
  const w = Math.max(width, depth), d = Math.min(width, depth);
  const angle = yaw + (width < depth ? quarter : 0);
  const c = Math.cos(angle), s = Math.sin(angle);
  const xSide = random() < 0.5 ? 1 : -1, zSide = random() < 0.5 ? 1 : -1;
  const pads: Pad[] = [];
  const limit = terrace ? 1 : Math.min(plan.length, Math.ceil(w * d / 290));
  const split = Math.min(3, Math.ceil(limit * 0.6));
  const margin = Math.min(2.25, 0.8 + d * 0.036);
  const xMax = w / 2 - margin, zMax = d / 2 - margin;
  let anchor: Pad | undefined;
  for (let i = 0; i < limit; i++) {
    const side = i < split ? 1 : -1;
    if (i === split) anchor = undefined;
    const primary = plan[i], freight = primary === loading || primary === storage;
    const gap = 1.8 + 1.25 * random(), stagger = (random() - 0.5) * 2.4;
    const targetX = -side * w * (0.08 + random() * 0.2);
    const targetZ = -side * d * (0.15 + random() * 0.19);
    const elbow = i === 2 || i === 5;
    for (const bay of [primary, freight ? stores : random() < 0.5 ? cabinets : vent, [['relay', 0, 0]] as Bay]) {
      const group = prepare(bay, random);
      // Try an aligned extension, or turn the wing to form an L with the
      // main bank. Leave room to walk between banks and sprint off one end.
      const fit = (x: number, z: number, turn: number) => {
        const a = turn % 2 ? group.d : group.w, b = turn % 2 ? group.w : group.d;
        if (a > xMax || b > zMax) return;
        x = Math.max(-xMax + a, Math.min(xMax - a, x));
        z = Math.max(-zMax + b, Math.min(zMax - b, z));
        if (x + a > -2.6 && Math.abs(z) < b + 2.6) return;
        if (pads.some(p => Math.abs(x - p.x) < a + p.w + 1.5 && Math.abs(z - p.z) < b + p.d + 1.5)) return;
        const pad = { x, z, w: a, d: b };
        pads.push(pad);
        anchor ??= pad;
        const cos = Math.round(Math.cos(turn * quarter)), sin = Math.round(Math.sin(turn * quarter));
        for (const p of group.parts) {
          const u = xSide * (x + cos * p.x + sin * p.z), v = zSide * (z + cos * p.z - sin * p.x);
          const foot: Vec3 = [centre[0] + c * u + s * v, centre[1], centre[2] + c * v - s * u];
          props.push({ kind: p.kind, foot, yaw: angle + (zSide < 0 ? Math.PI : 0) + (turn * quarter + p.yaw) * xSide * zSide });
        }
        return true;
      };
      const facing = side > 0 ? 0 : 2;
      if (anchor) {
        const { x, z, w: a, d: b } = anchor;
        const along = (dir: number) => fit(x + dir * (a + gap + group.w), z + side * (group.d - b) + stagger, facing);
        const bend = () => fit(x + side * (group.d - a), z + side * (b + gap + group.w), side);
        if ((elbow && bend()) || along(side) || along(-side) || (!elbow && bend())) break;
      }
      // On a narrow setback use the sheltered end. Tight roofs can take a
      // compact pair even if a full wing wouldn't leave a landing lane.
      const z = -side * Math.max(Math.abs(targetZ), group.d + 2.75);
      if (fit(targetX, z, facing) || fit(-targetX, z, facing) ||
          fit(-xMax, targetZ, 1) || fit(-xMax, targetZ, facing) ||
          fit(targetX, -z, 2 - facing)) break;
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
