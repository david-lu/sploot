import { HERO_HEIGHT } from './figureSize';
import { crossesBlock } from './npcs';
import { fixedBelow, type Vec3, type World } from './world';

export const BODY_RADIUS = 0.35, FLIGHT_RADIUS = 0.5;
/** Heights above the surface at contact and when clearing a leading edge. */
export const FLIGHT_CONTACT = 0.74, CLEAR = 1.5;
export const LAND_LOOK = 4, LAND_EVERY = 0.25, LEDGE = 4.5;

export function roomToLand(world: World, x: number, floor: number, z: number, height = HERO_HEIGHT) {
  if (world.solid) return world.solid.canStand(x, floor, z, height, BODY_RADIUS);
  return !world.blocks.some(b => b.max[1] > floor && b.min[1] < floor + height
    && x > b.min[0] - BODY_RADIUS && x < b.max[0] + BODY_RADIUS
    && z > b.min[2] - BODY_RADIUS && z < b.max[2] + BODY_RADIUS);
}

/** Sweep the suit between samples, including thin walls and the underside
 * of overhangs. The box sweep takes the bottom, Rapier takes the centre. */
export function clearFlight(world: World, a: Vec3, b: Vec3) {
  const r = FLIGHT_RADIUS + 0.05;
  if (world.solid) return world.solid.loadedAround?.(b, r) !== false && !world.solid.sweep(a, b, r);
  return !crossesBlock(world, [a[0], a[1] - r, a[2]], [b[0], b[1] - r, b[2]], r, 2 * r);
}

/** At the actual first contact, check the whole run-out in the direction
 * she'll be moving. Require concrete underfoot even when props have tops. */
export function clearRunout(world: World, contact: Vec3, v: Vec3, distance: number) {
  const [x, y, z] = contact;
  const speed = Math.hypot(v[0], v[2]);
  const dx = speed ? v[0] / speed : 0, dz = speed ? v[2] / speed : 1;
  if (world.solid?.loadedAround?.(contact, distance + HERO_HEIGHT) === false || !roomToLand(world, x, y, z)) return false;
  const endX = x + distance * dx, endZ = z + distance * dz;
  const base = y + 0.02;
  if (world.solid) {
    const centre = base + HERO_HEIGHT / 2;
    if (world.solid.sweep([x, centre, z], [endX, centre, endZ], BODY_RADIUS, HERO_HEIGHT)) return false;
  } else if (crossesBlock(world, [x, base, z], [endX, base, endZ], BODY_RADIUS, HERO_HEIGHT)) return false;

  for (let i = -1; i <= distance; i += 0.5) {
    for (const side of [-0.8, 0, 0.8]) {
      const u = x + dx * i + dz * side, w = z + dz * i - dx * side;
      const top = world.solid ? world.solid.floorBelow(u, y + 0.4, w, true) : fixedBelow(world, u, y + 0.4, w);
      if (top === null || Math.abs(top - y) > 0.25) return false;
    }
  }
  return true;
}

/** Steering can aim a little ahead of or behind the predicted first contact.
 * Keep the lowest point before impact so a flare never flashes a marker
 * that will go out of sight again as she dips below the roof. */
export interface Approach { aim: Vec3 | null; contact: Vec3; lowest: number; cost: number }
const LANES = [0, 0.06, -0.06, 0.12, -0.12, 0.2, -0.2, 0.3, -0.3, 0.42, -0.42];

// Aim for a 3 m/s sink. Charge one second in flight as much as one second
// accelerating at 5 m/s², so a long detour doesn't win just by being slow.
export const LAND_SINK = 3, TIME_COST = 5 ** 2;

/** Minimum integral of acceleration squared for an arrival after t seconds.
 * The vertical cubic has specified height and sink at both ends. Sideways
 * we start at rest and leave the final velocity free. Integrating dv/dt =
 * -drag*v² gives forward distance x(t) and dx/dt while braking. */
export function approachCost(t: number, height: number, sink: number, speed: number, lane: number, drag: number) {
  const distance = Math.log1p(drag * speed * t) / drag;
  const side = lane * distance, sideRate = lane * speed / (1 + drag * speed * t);
  const mean = (sink + LAND_SINK) / 2, error = height - mean * t;
  const change = (sink - LAND_SINK) ** 2;
  const offset = 12 * error ** 2 + 3 * side ** 2;
  const rate = -24 * mean * error + 6 * side * sideRate;
  const cost = TIME_COST * t + change / t + offset / t ** 3;
  const derivative = TIME_COST - change / t ** 2 + rate / t ** 3 - 3 * offset / t ** 4;
  return { distance, cost, derivative };
}

type Candidate = { aim: Vec3; cost: number; lane: number; entry: boolean };

/** Sample to locate roofs, then solve d(cost)/dt = 0 inside each continuous
 * stretch. The endpoints remain candidates when the minimum is off the roof.
 * Rank the finalists by the integral along their actual flight paths. */
export function findLanding(world: World, p: Vec3, v: Vec3, drag: number, predict: (aim: Vec3) => Approach | null): Approach | null {
  const speed = Math.hypot(v[0], v[2]);
  if (speed < 3 || v[1] > 3) return null;
  const candidates: Candidate[] = [], top = p[1] - FLIGHT_CONTACT;
  for (const lane of LANES) {
    const dx = (v[0] + lane * v[2]) / speed, dz = (v[2] - lane * v[0]) / speed;
    const at = (d: number, y: number): Vec3 => [p[0] + dx * d, y, p[2] + dz * d];
    let last = -Infinity;
    for (let t = LAND_EVERY; t <= LAND_LOOK; t += LAND_EVERY) {
      if (Math.abs(lane) > 0.45 * t) continue;
      const distance = Math.log1p(drag * speed * t) / drag;
      const x = p[0] + dx * distance, z = p[2] + dz * distance;
      // Only allow the existing flare above a lip straight ahead. Even
      // then it needs a verified approach and stays hidden from below.
      const ceiling = lane === 0 && v[1] >= -4 && t >= 1 ? p[1] + LEDGE : top;
      const y = fixedBelow(world, x, ceiling, z);
      const height = top - y;
      if (y <= (world.bottom ?? -Infinity) || height > 13 * t) { last = -Infinity; continue; }
      const model = (time: number) => approachCost(time, height, -v[1], speed, lane, drag);
      const end = model(t);
      const entry = Math.abs(last - y) >= 0.1;
      candidates.push({ aim: [x, y, z], cost: end.cost, lane, entry });
      let lo = t - LAND_EVERY, hi = t;
      if (!entry && end.derivative > 0 && model(lo).derivative < 0) {
        // Bisection stays inside the bracket even on a very short roof.
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) * 0.5;
          if (model(mid).derivative < 0) lo = mid;
          else hi = mid;
        }
        const best = model((lo + hi) * 0.5);
        const aim = at(best.distance, y);
        if (Math.abs(fixedBelow(world, aim[0], ceiling, aim[2]) - y) < 0.1) {
          candidates.push({ aim, cost: best.cost, lane, entry: false });
        }
      }
      last = y;
    }
  }

  // Try the optimum and the near boundary of each approach. Defer spots
  // close to a drop or behind a wall. A curved approach can still clear it,
  // so the straight cast only changes priority.
  candidates.sort((a, b) => a.cost - b.cost);
  const lanes = new Set<number>(), first: Candidate[] = [], rest: Candidate[] = [], deferred: Candidate[] = [];
  for (const q of candidates) {
    const [x, y, z] = q.aim;
    const scale = 6 / Math.hypot(x - p[0], z - p[2]);
    const runway = fixedBelow(world, x + (x - p[0]) * scale, y + 0.4, z + (z - p[2]) * scale);
    if (Math.abs(runway - y) > 0.25 || !clearFlight(world, p, [x, y + FLIGHT_CONTACT, z])) {
      deferred.push(q);
      continue;
    }
    (lanes.has(q.lane) && !q.entry ? rest : first).push(q);
    lanes.add(q.lane);
  }
  let best: Approach | null = null, trials = 0, safe = 0;
  for (const { aim } of [...first, ...rest, ...deferred]) {
    if (!roomToLand(world, ...aim)) continue;
    const hit = predict(aim);
    if (hit) {
      if (!best || hit.cost < best.cost) best = hit;
      if (++safe >= 3) break;
    }
    if (++trials >= LANES.length + 2) break;
  }
  return best;
}
