import type { RuinPlan } from './ruins';
import type { Updraft } from './world';

/** Keep the actual rideable path and its painted rim clear of buildings.
 * The cell lists include the crowns, bridges and projecting spire arms. */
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

/** Place the approach and gates first. Redistribute the remaining currents
 * into gaps, comparing the whole spiral rather than only its foot. Translate
 * before the spline, cloud caps, search grid or render paths are built. */
export function placeCurrents(paths: Updraft[], fixed: number, plan: RuinPlan, edge: number, rnd: () => number) {
  const { blocked, reserve } = airspace(plan);
  const placed: Updraft[] = [];
  for (const [i, path] of paths.entries()) {
    const points = path.points, [x, , z] = points[0].pos;
    const pinned = i < fixed;
    let best = -1, dx = 0, dz = 0;
    for (let n = 0; n < 256; n++) {
      if (best >= 0 && n > 6) break;
      const angle = n * 2.4, radius = (i === 0 ? 9 : 32) * Math.sqrt(n);
      const u = n === 0 ? x : pinned && n < 40 ? x + Math.cos(angle) * radius : (2 * rnd() - 1) * edge;
      const v = n === 0 ? z : pinned && n < 40 ? z + Math.sin(angle) * radius : (2 * rnd() - 1) * edge;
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
