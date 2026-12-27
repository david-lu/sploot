import { QUALITY_RANGES } from './quality';
import type { RuinPlan } from './ruins';
import type { Updraft, World } from './world';

/** Keep the actual rideable path and its painted rim clear of buildings.
 * The cell lists include the crowns, roof plant and projecting spire arms. */
function airspace(plan: RuinPlan) {
  const cell = 320;
  type Envelope = { x: number; z: number; w: number; d: number; bottom: number; top: number };
  const grid = new Map<number, Envelope[]>();
  const key = (x: number, z: number) => x * 1024 + z;
  function reserve(box: Envelope) {
    for (let i = Math.floor((box.x - box.w) / cell); i <= Math.floor((box.x + box.w) / cell); i++) {
      for (let j = Math.floor((box.z - box.d) / cell); j <= Math.floor((box.z + box.d) / cell); j++) {
        const id = key(i, j), list = grid.get(id) ?? [];
        list.push(box);
        grid.set(id, list);
      }
    }
  }
  for (const section of plan.sections) {
    const [x, y, z] = section.pos, [sx, sy, sz] = section.scale, kind = plan.kinds[section.kind];
    const a = section.turn * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
    const parts = kind.role === 'launch' && kind.blocks ? kind.blocks : [
      { x: 0, z: 0, w: kind.size[0], d: kind.size[2], y0: 0, y1: kind.size[1] },
    ];
    for (const b of parts) {
      reserve({
        x: x + b.x * sx * c + b.z * sz * s, z: z + b.z * sz * c - b.x * sx * s,
        w: (Math.abs(c) * b.w * sx + Math.abs(s) * b.d * sz) / 2,
        d: (Math.abs(s) * b.w * sx + Math.abs(c) * b.d * sz) / 2,
        bottom: y + b.y0 * sy, top: y + b.y1 * sy,
      });
    }
  }
  function blocked(x: number, y: number, z: number, r: number) {
    for (let i = Math.floor((x - r) / cell); i <= Math.floor((x + r) / cell); i++) {
      for (let j = Math.floor((z - r) / cell); j <= Math.floor((z + r) / cell); j++) {
        const list = grid.get(key(i, j));
        if (!list) continue;
        for (const b of list) {
          const dx = Math.max(0, Math.abs(x - b.x) - b.w), dz = Math.max(0, Math.abs(z - b.z) - b.d);
          const dy = Math.max(0, b.bottom - y, y - b.top);
          if (dx * dx + dz * dz + dy * dy < r * r) return true;
        }
      }
    }
    return false;
  }
  return { blocked, reserve };
}

// A trimmed glide covers about 3 m per metre of altitude. At a 1,300 m
// spacing, even a 2.5:1 glide from 1,800 m has over 1,200 m left on
// arrival, above the ordinary towers. Leave room for bends and steering.
const LEG = 1300;
type Point = { x: number; z: number };
function crossings(start: Updraft, fixed: Updraft[], count: number, edge: number, rnd: () => number,
  blocked: ReturnType<typeof airspace>['blocked'], inView: (x: number, z: number, r: number) => boolean) {
  const candidates: (Point & { gap: number; reachable: boolean })[] = [];
  for (let i = 0; i < 6800; i++) {
    const x = (2 * rnd() - 1) * edge, z = (2 * rnd() - 1) * edge;
    // The broadest column has a 108 m rim and up to 23 m of sway.
    if (x * x + z * z < 800 ** 2 || inView(x, z, 135)) continue;
    if (fixed.some(p => (p.points[0].pos[0] - x) ** 2 + (p.points[0].pos[2] - z) ** 2 < 300 ** 2)) continue;
    // Allow for the full swing of a column, its wisps and the space
    // between samples, over the entire climb.
    let clear = true;
    for (let y = 0; y <= 2700; y += 90) if (blocked(x, y, z, 194)) { clear = false; break; }
    if (clear) candidates.push({ x, z, gap: Infinity, reachable: false });
  }
  const placed: Point[] = [];
  function reach({ x, z }: Point) {
    for (const p of candidates) {
      const dx = p.x - x, dz = p.z - z, d2 = dx * dx + dz * dz;
      p.gap = Math.min(p.gap, d2);
      if (p.reachable || d2 > LEG ** 2 || p.gap < 650 ** 2) continue;
      // Crossing a twisting current midway through a glide can throw
      // Fey off course. Require a clear approach from at least one stop.
      let clear = true;
      for (let i = 3; i <= 7; i++) {
        if (blocked(x + dx * i / 10, 1800 - i * 40, z + dz * i / 10, 90)) { clear = false; break; }
      }
      p.reachable = clear;
    }
  }
  const [x, , z] = start.points.at(-1)!.pos;
  reach({ x, z });
  function extend(target?: Point) {
    let best = -Infinity, next: Point | undefined;
    for (const p of candidates) {
      if (!p.reachable || p.gap < 650 ** 2) continue;
      const score = target ? -((p.x - target.x) ** 2 + (p.z - target.z) ** 2) : p.gap;
      if (score > best) { best = score; next = p; }
    }
    if (!next) return false;
    placed.push(next);
    reach(next);
    return true;
  }
  // Grow connected chains to the sides and corners. Each new stop can
  // be reached from an earlier one in either direction. Then fill gaps.
  for (const u of [-1, 0, 1]) for (const v of [-1, 0, 1]) {
    if (!u && !v) continue;
    const target = { x: u * edge, z: v * edge };
    for (let i = 0; i < 12 && placed.length < count && !placed.some(p => (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 560 ** 2); i++) {
      if (!extend(target)) break;
    }
  }
  while (placed.length < count) if (!extend()) break;
  return placed;
}

/** Place the approach and gates first. Redistribute the remaining currents
 * into gaps, comparing the whole spiral rather than only its foot. Translate
 * before the spline, cloud caps, search grid or render paths are built. */
export function placeCurrents(paths: Updraft[], fixed: number, plan: RuinPlan, edge: number, rnd: () => number, spawn: World['spawn']) {
  const { blocked, reserve } = airspace(plan);
  // Leave about 20 degrees either side of the lookout clear of wind trails.
  // Glides can cross this sector freely. The first climb can curl underneath.
  const s = Math.sin(spawn.yaw), c = Math.cos(spawn.yaw);
  const slope = 0.36, margin = Math.hypot(1, slope);
  const inView = (x: number, z: number, r: number, climbY?: number) => {
    const ahead = x * s + z * c;
    if (ahead <= 0 || ahead > QUALITY_RANGES.wispDraw + r) return false;
    const side = Math.abs(x * c - z * s);
    if (climbY !== undefined) return climbY > spawn.pos[1] - 0.5 * ahead && side < 0.25 * ahead + r;
    return side < slope * ahead + margin * r;
  };
  const placed: Updraft[] = [];
  let stops: Point[] = [];
  for (const [i, path] of paths.entries()) {
    const points = path.points, [x, , z] = points[0].pos;
    if (i === fixed && path.crossing) {
      const start = placed.find(p => p.crossing) ?? placed[0];
      stops = crossings(start, placed, paths.slice(fixed).filter(p => p.crossing).length, edge, rnd, blocked, inView);
    }
    if (stops.length && i === fixed + stops.length) {
      // Lay out the remaining spirals around the two-way glides. A
      // slanted jet can pass well clear at its foot but bisect a flight.
      const poles = placed.filter(p => p.crossing).map(p => p.points.at(-1)!.pos);
      for (const [j, [x, , z]] of poles.entries()) for (let k = 0; k < j; k++) {
        const dx = poles[k][0] - x, dz = poles[k][2] - z;
        if (dx * dx + dz * dz > (LEG + 100) ** 2) continue;
        for (let t = 2; t <= 8; t++) reserve({
          x: x + dx * t / 10, z: z + dz * t / 10, w: 90, d: 90, bottom: 1320, top: 1830,
        });
      }
    }
    const stop = i >= fixed && path.crossing ? stops[i - fixed] : undefined;
    if (path.crossing && i >= fixed && !stop) continue;
    const pinned = i < fixed || !!stop;
    let best = -1, dx = 0, dz = 0;
    for (let n = 0; n < (stop ? 1 : 256); n++) {
      if (best >= 0 && n > 6) break;
      const angle = n * 2.4, radius = (i === 0 || path.crossing ? 9 : 32) * Math.sqrt(n);
      // A blocked first climb must stay within reach of the roof, even
      // after the other landmarks would have switched to a map-wide search.
      const local = n === 0 || (pinned && n < 40) || path.crossing;
      const u = stop ? stop.x : local ? x + Math.cos(angle) * radius : (2 * rnd() - 1) * edge;
      const v = stop ? stop.z : local ? z + Math.sin(angle) * radius : (2 * rnd() - 1) * edge;
      const a = u - x, b = v - z;
      if (!pinned && u * u + v * v < 690 ** 2) continue;
      let gap = Infinity;
      for (const other of placed) {
        const p = other.points[0].pos;
        gap = Math.min(gap, (u - p[0]) ** 2 + (v - p[2]) ** 2);
      }
      if (gap <= best || gap < (pinned ? 300 : 500) ** 2) continue;
      let clear = true;
      for (let j = 0; j < points.length; j += 2) {
        const { pos: [px, y, pz], width } = points[j];
        if (Math.max(Math.abs(px + a), Math.abs(pz + b)) > edge + 120 ||
            (!stop && inView(px + a, pz + b, width, path.crossing ? y : undefined)) ||
            blocked(px + a, y, pz + b, width + 23)) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      dx = a; dz = b; best = gap;
      // Preserve small groups around local landmarks, but spend a few
      // alternatives on windless stretches of the outer map.
      if (pinned || n >= 6 || (n === 0 && gap > 730 ** 2)) break;
    }
    if (best < 0) continue;
    for (const { pos } of points) { pos[0] += dx; pos[2] += dz; }
    // Samples are at most 12 m apart in height. Reserve a short stretch
    // at a time so a banking spiral can pass above another current.
    for (let j = 0; j < points.length; j += 4) {
      const { pos: [x, y, z], width } = points[j];
      reserve({ x, z, w: width, d: width, bottom: y - 24, top: y + 24 });
    }
    placed.push(path);
  }
  return placed;
}
