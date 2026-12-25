import { GRAVITY } from '../../monet/src/locomotion';
import { HERO_HEIGHT } from './figureSize';
import { blocked, crossesBlock } from './npcs';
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
export function clearFlight(world: World, a: Vec3, b: Vec3, r = FLIGHT_RADIUS + 0.05) {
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
export interface Approach { aim: Vec3 | null; via?: Vec3; contact: Vec3; lowest: number; cost: number }
const LANES = [0, 0.06, -0.06, 0.12, -0.12, 0.2, -0.2, 0.3, -0.3, 0.42, -0.42];

// Aim for a 3 m/s sink. Charge one second in flight as much as one second
// accelerating at 5 m/s², so a long detour doesn't win just by being slow.
export const LAND_SINK = 3, TIME_COST = 5 ** 2;
/** The most the flare can lift her and the most the guide pushes her down onto a roof (m/s²). */
export const CUSHION_MAX = 2.5 * GRAVITY, SETTLE_MAX = 2 * GRAVITY;
/** Average sink of an unhurried descent (m/s). */
const EASY_SINK = 13;

/** Whether she can lose this height in t seconds and still touch down at
 * LAND_SINK. The descent is a cubic in time, so its hardest push down is
 * at the start and its hardest flare at the end. */
export function canDescend(t: number, height: number, sink: number) {
  const mean = height / t;
  return 6 * mean - 4 * sink - 2 * LAND_SINK <= SETTLE_MAX * t
    && 6 * mean - 2 * sink - 4 * LAND_SINK <= CUSHION_MAX * t;
}
/** Leave enough time to fold and stop in the first room. */
export const ENTRY_SPEED = 13, ENTRY_BRAKE = 12;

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
type Predict = (aim: Vec3, via?: Vec3) => Approach | null;

/** Locate the face of a building, including a thin wall between probes.
 * The block world has a boolean sweep, so bisect its first crossing. */
function firstWall(world: World, p: Vec3, end: Vec3) {
  if (world.solid) {
    const hit = world.solid.sweep(p, end, FLIGHT_RADIUS);
    return hit && Math.abs(hit.normal[1]) < 0.8 ? hit.fraction : null;
  }
  if (clearFlight(world, p, end)) return null;
  let lo = 0, hi = 1;
  for (let i = 0; i < 10; i++) {
    const t = (lo + hi) / 2;
    if (clearFlight(world, p, [p[0] + (end[0] - p[0]) * t, p[1] + (end[1] - p[1]) * t,
      p[2] + (end[2] - p[2]) * t])) lo = t;
    else hi = t;
  }
  return hi;
}

/** Search across the facade at the height she'll reach, including the
 * storeys below the first slab seen by a downward cast. The opening and
 * the floor behind it are separate constraints on the same trajectory. */
function windowLanding(world: World, p: Vec3, v: Vec3, drag: number, predict: Predict) {
  const speed = Math.hypot(v[0], v[2]), dx = v[0] / speed, dz = v[2] / speed;
  const reach = Math.log1p(drag * speed * LAND_LOOK) / drag;
  const at = (d: number, y: number, side: number): Vec3 => [p[0] + d * dx + side * dz, y, p[2] + d * dz - side * dx];
  const drop = Math.max(0, -v[1]);
  const projected = p[1] - drop * reach / speed;
  const face = firstWall(world, p, at(reach, projected, 0))
    ?? firstWall(world, p, at(reach, p[1], 0))
    // A centred ray can pass right through a window. Look for its frame.
    ?? firstWall(world, p, at(reach, projected, reach * 0.1))
    ?? firstWall(world, p, at(reach, projected, -reach * 0.1));
  if (face === null) return null;
  const depth = face * reach + FLIGHT_RADIUS;
  if (depth < 2) return null;
  const arrival = entrySpeed(speed, depth);
  const time = 2 * depth / (speed + arrival);
  const inside = Math.max(2, Math.min(8, arrival * 0.16));
  const expected = p[1] - (drop + LAND_SINK) * time / 2;
  const openings: { via: Vec3; aim: Vec3; cost: number }[] = [];
  const width = Math.min(12, 0.45 * depth, 0.45 * time * depth);
  const through = (d: number, y: number, side: number) => at(d, y, side * d / depth);
  // A tower window can give the suit only centimetres of lateral play.
  // Find both jambs with rays, then sweep the full suit down the centre.
  const centre = (side: number, y: number) => {
    const open = (s: number) => !blocked(world, through(depth - 1, y, s), through(depth + 1, y, s));
    if (!open(side)) return null;
    const edge = (sign: number) => {
      let lo = 0, hi = 1.4;
      if (open(side + sign * hi)) return hi;
      for (let n = 0; n < 7; n++) {
        const mid = (lo + hi) / 2;
        if (open(side + sign * mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    const right = edge(1), left = edge(-1);
    if (right + left < 2 * FLIGHT_RADIUS) return null;
    return side + (right - left) / 2;
  };
  for (let i = 0; i <= Math.floor(width / 0.6) * 2; i++) {
    const side = Math.ceil(i / 2) * 0.6 * (i % 2 ? 1 : -1);
    const [x, , z] = through(depth + 2, 0, side);
    let ceiling = Math.min(p[1] - FLIGHT_CONTACT, expected + 6);
    for (let layer = 0; layer < 5; layer++) {
      const floor = fixedBelow(world, x, ceiling, z);
      if (floor <= (world.bottom ?? -Infinity) || floor < expected - 10) break;
      ceiling = floor - 0.7;
      // Skip slab undersides and open roofs, handled by the regular search.
      if (fixedBelow(world, x, floor + HERO_HEIGHT, z) > floor + 0.15
        || fixedBelow(world, x, floor + 12, z) < floor + HERO_HEIGHT) continue;
      for (const offset of [1.1, 1.4, 1.85, 2.25, 2.65]) {
        const y = floor + offset;
        const mid = centre(side, y);
        if (mid === null) continue;
        const aim = through(depth + inside, floor, mid);
        if (Math.abs(fixedBelow(world, aim[0], floor + 0.4, aim[2]) - floor) > 0.25) continue;
        const via = through(depth + 0.35, y, mid);
        if (openings.some(o => Math.abs(o.aim[1] - floor) < 0.1 && Math.hypot(via[0] - o.via[0], via[2] - o.via[2]) < 0.15)) break;
        if (!clearFlight(world, through(depth - 1, y, mid), through(depth + 2, y, mid))) continue;
        const cost = approachCost(time, p[1] - y, drop, speed, mid / depth, drag).cost;
        openings.push({ via, aim, cost });
        break;
      }
    }
  }
  openings.sort((a, b) => a.cost - b.cost);
  let best: Approach | null = null;
  for (const { aim, via } of openings.slice(0, 8)) {
    const hit = predict(aim, via);
    if (hit && (!best || hit.cost < best.cost)) best = hit;
  }
  return best;
}

/** v² = u² - 2as, with the same braking limit as the flight controller. */
export function entrySpeed(speed: number, distance: number) {
  return Math.min(speed, Math.sqrt(Math.max(ENTRY_SPEED ** 2, speed ** 2 - 2 * ENTRY_BRAKE * distance)));
}

/** Sample to locate roofs, then solve d(cost)/dt = 0 inside each continuous
 * stretch. The endpoints remain candidates when the minimum is off the roof.
 * Rank the finalists by the integral along their actual flight paths. */
export function findLanding(world: World, p: Vec3, v: Vec3, drag: number, predict: Predict): Approach | null {
  const speed = Math.hypot(v[0], v[2]);
  if (speed < 3 || v[1] > 3) return null;
  const interior = windowLanding(world, p, v, drag, predict);
  if (interior) return interior;
  // Keep to an easy descent whenever one is in reach. Too high or too
  // late for that, plunge and flare as hard as the suit allows.
  const easy = (t: number, height: number) => height <= EASY_SINK * t;
  return roofLanding(world, p, v, drag, predict, easy)
    ?? roofLanding(world, p, v, drag, predict, (t, height) => !easy(t, height) && canDescend(t, height, -v[1]));
}

function roofLanding(world: World, p: Vec3, v: Vec3, drag: number, predict: Predict, inReach: (t: number, height: number) => boolean) {
  const speed = Math.hypot(v[0], v[2]);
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
      if (y <= (world.bottom ?? -Infinity) || !inReach(t, height)) { last = -Infinity; continue; }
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
