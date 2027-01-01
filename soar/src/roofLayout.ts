import { detailBlock } from './blockDetail';
import { blockedBy } from './blockEquipment';
import { roofCourses, type Foot } from './kitBlocks';
import { SIZE } from './outpost';
import { bedHeight, bedOffset, houseAspect, machineBed, stationSize, type Machine, type RoofPart, type Station } from './roofConcrete';
import type { KindSpec, RoofSite, RuinSection } from './ruins';
import type { Vec3 } from './world';

const quarter = Math.PI / 2;
type Layout = RoofSite & { concrete: RoofPart[] };
type Fitting = RoofSite['props'][number] | RoofPart;
export function fittingBounds(p: Fitting, angle: number) {
  const [w, h, d] = 'form' in p ? p.size : SIZE[p.kind];
  const c = Math.abs(Math.cos(p.yaw - angle)), s = Math.abs(Math.sin(p.yaw - angle));
  return { halfWidth: (w * c + d * s) / 2, halfDepth: (w * s + d * c) / 2, height: h };
}

interface Feed {
  point: Vec3;
  normal: [number, number];
  machine: Machine;
}

/** Use the very same ports as the wall mesh. Cache local positions per
 * design, since the city uses different scales and turns of each tower. */
export function roofFeeds(k: KindSpec) {
  const ports: Feed[] = [];
  const blocks = k.blocks ?? [];
  for (const [i, b] of blocks.entries()) {
    if (b.face !== 'riser' && b.face !== 'fins' && b.face !== 'plates') continue;
    const machine = b.face === 'fins' ? 'turbine' : b.face === 'riser' ? 'tanks' : 'generator';
    detailBlock(b, k.seed + i * 7919, 0, () => {}, run => {
      ports.push({ point: [run.port[0], run.high, run.port[1]], normal: run.normal, machine });
    }, unit => {
      if (unit.kind !== 'bank' || blocks.some(o => o !== b && blockedBy(unit, o))) return;
      const [x, y, z] = unit.mount;
      ports.push({ point: [x, y + unit.height, z], normal: unit.normal, machine });
    });
  }
  return ports;
}

interface Context {
  feeds?: Feed[];
  round?: boolean;
  clear?: (p: Fitting, aisle?: number) => boolean;
}

/** Search the slab in each of its four local orientations. The roofhouse
 * terminates a vertical service run. A machine may extend either end of
 * its headers, never occupy a free-standing spot across the walking lane. */
export function serviceRoof(centre: Vec3, width: number, depth: number, yaw: number, seed: number, terrace: boolean,
    building?: Vec3, context: Context = {}): Layout {
  const site: Layout = { centre, props: [], concrete: [] };
  const short = Math.min(width, depth), long = Math.max(width, depth);
  const clear = context.clear ?? (() => true);
  const put = (form: RoofPart['form'], foot: Vec3, size: Vec3, angle: number, group?: number) =>
    site.concrete.push({ form, foot, size, yaw: angle, group });
  const along = yaw + (width < depth ? quarter : 0);
  if (context.round && !terrace) {
    // The deck is already inscribed in the drum. Keep the shaft centred
    // and the perimeter walk continuous. Use a deep court on a broad
    // crown, a transverse row on shallower roofs and a single mast
    // when there is no space for a separate cooling wing.
    const form = short < 14 ? 'repeater' : long > short * 1.5 ? 'chillers' :
      long > short * 1.16 ? 'uplink' : 'relay';
    const [w, h, d] = stationSize(form);
    const scale = Math.min(long * 0.72 / w, short * 0.7 / d, (long - 4) / w, (short - 4) / d, 20 / w, 14 / h);
    // Back the unit onto the closest service run. Try the opposite
    // approach before shrinking to clear an adjacent tower.
    let front = along, bestDistance = Infinity;
    const nx = Math.sin(along), nz = Math.cos(along);
    for (const { point: [x, y, z], normal } of context.feeds ?? []) {
      const side = nx * normal[0] + nz * normal[1];
      if (Math.abs(side) < 0.99) continue;
      const distance = Math.hypot(x - centre[0] - side * nx * d * scale / 2, y - centre[1],
        z - centre[2] - side * nz * d * scale / 2);
      if (distance >= bestDistance) continue;
      bestDistance = distance;
      front = along + (side > 0 ? Math.PI : 0);
    }
    for (const factor of [1, 0.85, 0.7]) {
      const k = scale * factor;
      if (k * w < 4) break;
      const size: Vec3 = [w * k, h * k, d * k];
      for (const angle of [front, front + Math.PI]) {
        if (!clear({ form, foot: centre, size, yaw: angle }, 2)) continue;
        put(form, [...centre], size, angle);
        return site;
      }
    }
    return site;
  }
  if (long < 11 || short < 7) {
    if (short >= 5) {
      const r = short / 2 - 0.72;
      const foot: Vec3 = [centre[0] - Math.sin(along) * r, centre[1], centre[2] - Math.cos(along) * r];
      const size: Vec3 = [long * 0.56, 0.68, 0.65];
      if (clear({ form: 'parapet', size, foot, yaw: along })) put('parapet', foot, size, along);
    }
    return site;
  }

  const margin = Math.min(2.5, short * 0.1), aisle = Math.min(4.8, short * 0.28);
  const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b));
  const form = { turbine: 'intake', tanks: 'exhaust', generator: 'lift' } as const;
  let best: { score: number; angle: number; x: number; z: number; size: Vec3;
    left: number; right: number; machine: Machine } | undefined;
  const feeds = context.feeds ?? [];
  // On a blank slab the long edge takes the service load. A setback
  // backs onto the taller wing. A seed only breaks geometric ties.
  for (let t = 0; t < 4; t++) {
    const turn = (t + (seed & 3)) % 4, angle = yaw + turn * quarter;
    const c = Math.cos(angle), s = Math.sin(angle);
    const w = turn % 2 ? depth : width, d = turn % 2 ? width : depth;
    const local = ([x, , z]: Vec3) => [(x - centre[0]) * c - (z - centre[2]) * s,
      (x - centre[0]) * s + (z - centre[2]) * c];
    const outward = terrace && building ? -local(building)[1] : 0;
    if (outward < -0.01) continue;
    const options = feeds.filter(f => f.normal[0] * s + f.normal[1] * c < -0.99);
    for (const feed of [...options, undefined]) {
      const [u, v] = feed ? local(feed.point) : [0, -d / 2];
      const machine = terrace ? 'generator' : feed?.machine ??
        (short < 16 ? 'generator' : w > d * 1.6 ? 'turbine' : 'tanks');
      const [pitch, , bed] = machineBed(machine);
      const room = w - 2 * margin, available = d - 2 * margin - aisle;
      const sw = Math.min(bed * houseAspect, room * 0.72);
      const sd = Math.min(bed, available, sw * 0.81);
      if (sw < 5.6 || sd < 3.5) continue;
      const capacity = sd < bed ? 0 : Math.floor((room - sw) / pitch);
      // One train per shaft. Limit the number of parallel circuits by
      // the served floor area even if a narrow strip has room for more.
      const target = terrace ? 1 : Math.min(4, Math.ceil(w * d / 490));
      for (let count = Math.min(target, capacity); count >= 0; count--) {
        const span = sw + count * pitch;
        const h = count ? 6 : Math.min(6, sd * 0.72);
        const back = -d / 2 + margin + sd / 2;
        const front = d / 2 - margin - aisle - sd / 2;
        for (let left = 0; left <= count; left++) {
          const right = count - left;
          const lo = -room / 2 + sw / 2 + left * pitch, hi = room / 2 - sw / 2 - right * pitch;
          // Include both extremes so a neighbouring tower can block
          // the ideal alignment without losing the entire installation.
          const rows = [back, clamp(v + sd / 2, back, front), Math.min(back + 3, front), (back + front) / 2];
          for (const x of [clamp(u, lo, hi), lo, hi]) for (const z of rows) {
            const offset = Math.abs(u - x), run = Math.abs(z - sd / 2 - v);
            const cost = offset + 0.62 * run + 0.3 * (z - back) + 0.35 * Math.abs(left - right);
            const score = 4 * count + 3 * w / long + Math.min(5, outward) - cost +
              (feed ? 14 - 0.06 * (centre[1] - feed.point[1]) : 0);
            if (best && score <= best.score + 1e-6) continue;
            const a = x + (right - left) * pitch / 2;
            const foot: Vec3 = [centre[0] + c * a + s * z, centre[1], centre[2] - s * a + c * z];
            if (!clear({ form: form[machine], foot, size: [span, h, sd], yaw: angle }, aisle)) continue;
            best = { score, angle, x, z, left, right, size: [sw, h, sd], machine };
          }
        }
      }
    }
  }
  if (!best) return site;
  const { angle, x, z, size, left, right, machine } = best;
  const c = Math.cos(angle), s = Math.sin(angle);
  const at = (u: number, dz = 0, dy = 0): Vec3 =>
    [centre[0] + c * u + s * (z + dz), centre[1] + dy, centre[2] - s * u + c * (z + dz)];
  // Match the working side of the house to the longer branch. The
  // pressure columns sit beside the tanks, and the low cooling wing
  // faces the longer fan bank. Terraces leave the air above them clear.
  let station: Station | undefined;
  if (left + right > 0) {
    if (machine === 'generator') {
      if (left === 1 && right === 1) station = 'rectifier';
      else station = terrace || left > right ? 'switchroom' : 'repeater';
    }
    if (machine === 'turbine') station = right >= left ? 'scrubber' : 'chillers';
    if (machine === 'tanks') station = left >= right ? 'manifold' : 'pump';
  }
  const foot = at(x);
  const unit = station && stationSize(station);
  if (station && unit && unit[0] <= size[0] && unit[2] <= size[2] &&
      clear({ form: station, foot, size: unit, yaw: angle }, aisle)) {
    put(station, foot, [...unit], angle, 0);
  } else put(form[machine], foot, size, angle, 0);
  const bed = machineBed(machine);
  // Signed distance from the house identifies the supply path. Work
  // from the outside in so a severed end leaves its neighbours in place.
  for (let i = Math.max(left, right); i > 0; i--) for (const side of [-1, 1]) {
    if (i > (side < 0 ? left : right)) continue;
    const u = x + side * (size[0] / 2 + (i - 0.5) * bed[0]);
    put(machine, at(u), bed, angle, i * side);
    site.props.push({ kind: machine, foot: at(u, bedOffset, bedHeight), yaw: angle, group: i * side });
  }
  return site;
}

/** Losing a machine or its bed removes the downstream run. The other
 * side of the house remains live. Legacy crowns have no raised beds. */
export function keepInstallations(site: RoofSite & { concrete?: RoofPart[] }, accepts: (p: Fitting) => boolean) {
  const failed = new Set<number>();
  const accept = (p: Fitting) => {
    if (accepts(p)) return true;
    if (p.group !== undefined) failed.add(p.group);
    return false;
  };
  const linked = site.concrete?.some(p => p.group === 0);
  if (site.concrete) site.concrete = site.concrete.filter(accept);
  site.props = site.props.filter(accept);
  if (!failed.size) return;
  const supplied = (p: Fitting) => {
    if (p.group === undefined) return true;
    if (!linked) return !failed.has(p.group);
    for (let i = p.group; i !== 0; i -= Math.sign(i)) if (failed.has(i)) return false;
    return !failed.has(0);
  };
  if (site.concrete) site.concrete = site.concrete.filter(supplied);
  site.props = site.props.filter(supplied);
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
  return (s: RuinSection, [x, y, z]: Vec3) => {
    const reach = Math.hypot(kinds[s.kind].size[0] * s.scale[0], kinds[s.kind].size[2] * s.scale[2]);
    const near = volumes.filter(v => v.section !== s && v.y1 > y + 0.01 && v.y0 < y + 14 &&
      Math.abs(v.x - x) < v.w + v.d + reach && Math.abs(v.z - z) < v.w + v.d + reach);
    // On terraces include the taller parts of this very section.
    const angle = s.turn * quarter, c = Math.cos(angle), t = Math.sin(angle);
    const covers: Foot[] = [];
    for (const b of kinds[s.kind].blocks ?? []) {
      const y1 = s.pos[1] + b.y1 * s.scale[1], y0 = s.pos[1] + b.y0 * s.scale[1];
      if (Math.abs(y1 - y) < 0.01) covers.push(...roofCourses(b).covers);
      if (y1 <= y + 0.01 || y0 >= y + 14) continue;
      const end = b.pad ?? b;
      const l = Math.min(b.x - b.w / 2, end.x - end.w / 2), r = Math.max(b.x + b.w / 2, end.x + end.w / 2);
      const back = Math.min(b.z - b.d / 2, end.z - end.d / 2), front = Math.max(b.z + b.d / 2, end.z + end.d / 2);
      const u = (r + l) * s.scale[0] / 2, v = (back + front) * s.scale[2] / 2;
      near.push({ section: s, x: s.pos[0] + c * u + t * v, z: s.pos[2] - t * u + c * v,
        y0, y1, c, t, w: (r - l) * s.scale[0] / 2, d: (front - back) * s.scale[2] / 2 });
    }
    return (p: Fitting, aisle = 0) => {
      const [px, bottom, pz] = p.foot;
      // Flush lids can lie in the access lane. Nothing can sit on them.
      if (covers.length) {
        const { halfWidth, halfDepth } = fittingBounds(p, angle);
        const dx = px - s.pos[0], dz = pz - s.pos[2];
        const u = c * dx - t * dz, v = t * dx + c * dz;
        if (covers.some(o => Math.abs(u - o.x * s.scale[0]) < halfWidth + o.w * s.scale[0] / 2 + 0.4 &&
          Math.abs(v - o.z * s.scale[2]) < halfDepth + o.d * s.scale[2] / 2 + 0.4)) return false;
      }
      if (!near.length) return true;
      const [w, h, depth] = 'form' in p ? p.size : SIZE[p.kind];
      const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
      const a = px + sin * aisle / 2, b = pz + cos * aisle / 2, d = depth + aisle;
      return !near.some(v => {
        if (v.y0 >= bottom + h || v.y1 <= bottom) return false;
        const dx = a - v.x, dz = b - v.z;
        const u = Math.abs(v.c * cos + v.t * sin), r = Math.abs(v.t * cos - v.c * sin);
        return Math.abs(v.c * dx - v.t * dz) < v.w + (w * u + d * r) / 2 &&
          Math.abs(v.t * dx + v.c * dz) < v.d + (w * r + d * u) / 2 &&
          Math.abs(cos * dx - sin * dz) < w / 2 + v.w * u + v.d * r &&
          Math.abs(sin * dx + cos * dz) < d / 2 + v.w * r + v.d * u;
      });
    };
  };
}
