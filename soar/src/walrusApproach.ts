import type { Flyer } from './flight';
import { clearFlight } from './landingGuide';
import { crossesBlock } from './npcs';
import { hitBlock, type SurfaceHit, type Vec3, type World } from './world';

const HOVER = 2.12;
export const SKIM_HEIGHT = 0.72;
const BELLY = 0.94, HEAD = 0.38, BELLY_Y = -1.02, HEAD_Y = 0.43;
const { sin, cos, hypot, PI } = Math;
const distance = (a: Vec3, b: Vec3) => hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Swim and ride with the same two round colliders. Sweep both spheres
// on approach, including when the wingsuit travels a metre in one step.
export function fits(w: World, [x, y, z]: Vec3) {
  return y >= (w.bottom ?? 0) + HOVER && !hitBlock(w, x, y + BELLY_Y, z, BELLY)
    && !hitBlock(w, x, y + HEAD_Y, z, HEAD);
}

/** Earliest contact of the two spheres or the lower limit of the sky. */
export function swimHit(w: World, a: Vec3, b: Vec3) {
  const floor = (w.bottom ?? 0) + HOVER;
  let first: Pick<SurfaceHit, 'fraction' | 'normal' | 'depth'> | null = null;
  if (b[1] <= floor && b[1] < a[1]) {
    first = { fraction: Math.max(0, (a[1] - floor) / (a[1] - b[1])), normal: [0, 1, 0] };
  }
  function sweep(dy: number, r: number) {
    // Block queries start at the bottom of the sphere, Rapier at its centre.
    const y = w.solid ? dy : dy - r;
    const from: Vec3 = [a[0], a[1] + y, a[2]], to: Vec3 = [b[0], b[1] + y, b[2]];
    if (w.solid) {
      const hit = w.solid.sweep(from, to, r, undefined, true);
      if (hit && (!first || hit.fraction < first.fraction)) first = hit;
    } else {
      const hit = first ?? { fraction: 1, normal: [0, 0, 0] as Vec3 };
      if (crossesBlock(w, from, to, r, 2 * r, hit)) first = hit;
    }
  }
  sweep(BELLY_Y, BELLY);
  sweep(HEAD_Y, HEAD);
  return first;
}

function clearSwim(w: World, a: Vec3, b: Vec3) {
  const clear = (dy: number, r: number) =>
    clearFlight(w, [a[0], a[1] + dy, a[2]], [b[0], b[1] + dy, b[2]], r);
  return b[1] >= (w.bottom ?? 0) + HOVER && clear(BELLY_Y, BELLY) && clear(HEAD_Y, HEAD);
}

// The swim ends at the goal, beside a smoothed point on foot. Its far end
// stays where it is in the world, so he heads for wherever she is now
// without copying her movement. Only a wingsuit intercept carries the
// whole curve along with Fey's instantaneous position and velocity.
interface Course {
  ground: Vec3 | null;
  goal: Vec3;
  /** From the goal back to the far end of the curve. */
  reach: Vec3;
  bend: Vec3;
  travel: number;
  rise: number;
  riseTime: number;
  swimTime: number;
  duration: number;
  elapsed: number;
}

/** How much of the swim is left, easing to rest at the goal. */
function remaining(route: Course, elapsed: number) {
  const time = Math.max(0, Math.min(1, (elapsed - route.riseTime) / route.swimTime));
  return 1 - time * (1.35 + time * (0.3 - 0.65 * time));
}

function sample(route: Course, f: Flyer, ahead: number): Vec3 {
  const elapsed = route.elapsed + ahead;
  const u = remaining(route, elapsed), t = 1 - u;
  const axis = (i: number) => (route.ground ? route.ground[i] : f.pos[i] + f.vel[i] * ahead)
    + (route.goal[i] + u * (route.reach[i] + 2 * t * route.bend[i]));
  // Clear a nearby lip before travelling across it. Raising the middle
  // of a long curve to clear the first few centimetres can send him skyward.
  let y = axis(1);
  if (route.rise) {
    const h = Math.max(0, Math.min(1, elapsed / route.riseTime, (route.duration - elapsed) / route.riseTime));
    y += route.rise * h * h * (3 - 2 * h);
  }
  return [axis(0), y, axis(2)];
}

function openCourse(f: Flyer, start: Vec3, route: Course) {
  let prev = start;
  // Only project the next part of a long flight. A bank can change the
  // rest of her path completely. Check each actual step again below.
  const horizon = route.ground ? route.duration : Math.min(route.duration, 34 / Math.max(1, hypot(...f.vel)));
  const steps = Math.ceil((hypot(...route.reach) + hypot(...route.bend)) / 3) + 2;
  function clearTo(time: number) {
    const p = sample(route, f, time);
    const ground = route.ground;
    if (ground && p[1] < ground[1] + 2.9 && hypot(p[0] - ground[0], p[2] - ground[2]) < 1.9) return false;
    if (!clearSwim(f.world, prev, p)) return false;
    prev = p;
    return true;
  }
  // Sweep each leg separately so a chord doesn't cut through the lip.
  const up = Math.min(horizon, route.riseTime), across = Math.min(horizon, route.duration - route.riseTime);
  if (up && !clearTo(up)) return false;
  for (let i = 1; i <= steps && across > up; i++) {
    if (!clearTo(up + (across - up) * i / steps)) return false;
  }
  return across === horizon || clearTo(horizon);
}

// A whistle partway through a jump still belongs to the roof. Over a
// drop, stay near the call until the suit opens instead of aiming far below.
function groundAnchor(f: Flyer): Vec3 {
  const [x, y, z] = f.pos;
  const altitude = f.altitude;
  const onRoof = f.mode === 'air' && altitude <= HOVER + 1;
  return [x, onRoof || altitude < f.hip ? y - altitude + f.hip : y, z];
}

// Move the goal with her and leave him where he is. The rest of the
// curve then closes the new gap in the time that's left.
function followGround(route: Course, ground: Vec3, f: Flyer, dt: number) {
  const blend = 1 - Math.exp(-10 * dt), left = remaining(route, route.elapsed);
  // Hold the last support height from takeoff to touchdown.
  for (const i of f.mode === 'ground' ? [0, 1, 2] : [0, 2]) {
    const step = (f.pos[i] - ground[i]) * blend;
    ground[i] += step;
    if (left > 0) route.reach[i] -= step / left;
  }
}

const offset = ([x,y,z]: Vec3, angle: number, radius: number, height: number): Vec3 =>
  [x + radius * sin(angle), y + height, z + radius * cos(angle)];

// Pick a space beside her on the roof, or bring the back up underneath
// the suit. A wall can rule out the centre without ruling out a flank.
function meetings(f: Flyer, centre: Vec3, heading: number, air: boolean) {
  const spots: Vec3[] = [];
  const add = (p: Vec3) => {
    if (fits(f.world, p) && clearFlight(f.world, f.pos, p)) spots.push(p);
  };
  const dy = air ? -0.52 : HOVER - f.hip;
  if (air) add(offset(centre, 0, 0, dy));
  for (const radius of air ? [1.05] : [3.15, 2.1]) {
    for (let i = 0; i < 16; i++) {
      const angle = heading + i * PI / 8;
      add(offset(centre, angle, radius, dy));
    }
    if (spots.length) break;
  }
  return spots;
}

// Fan out in azimuth and elevation independently of the meeting point.
// Shorter radii fit narrow walkways. A vertical start works in a shaft.
function* starts(f: Flyer, centre: Vec3, heading: number, air: boolean) {
  const first = Math.floor((f.modeTime + (f.walrus?.age ?? 0)) * 2) % 16;
  const radius = air ? 13 : 16;
  for (const height of air ? [-5, 0, 6, -11, 12] : [4, HOVER - f.hip, 12, -6]) {
    for (let i = 0; i < 16; i++) {
      const angle = heading + (first + 5 + i * 7) * PI / 8;
      yield offset(centre, angle, radius, height);
    }
  }
  for (const height of [14, -14]) yield offset(centre, 0, 0, height);
  for (let i = 0; i < 16; i++) yield offset(centre, heading + i * PI / 8, 8, air ? 0 : HOVER - f.hip);
}

function plot(f: Flyer, heading: number, current?: Vec3, inView?: (point: Vec3) => boolean) {
  const air = f.mode === 'flying';
  const ground = air ? null : groundAnchor(f), centre = ground ?? f.pos;
  const angle = air && hypot(f.vel[0], f.vel[2]) > 1 ? Math.atan2(f.vel[0], f.vel[2]) : heading;
  const goals = meetings(f, centre, angle, air);
  if (!goals.length) return;
  const [x, y, z] = centre;
  const intercept = air ? Math.max(0.55, Math.min(1.85, (f.altitude - 3) / Math.max(1, -f.vel[1] + 6))) : 0;
  for (const start of current ? [current] : starts(f, centre, angle, air)) {
    if (!current && (inView?.(start) || !fits(f.world, start))) continue;
    const origin: Vec3 = [start[0] - x, start[1] - y, start[2] - z];
    const side = origin[0] * cos(angle) - origin[2] * sin(angle) < 0 ? -1 : 1;
    const behind = origin[0] * sin(angle) + origin[2] * cos(angle) < -0.5 * hypot(origin[0], origin[2]);
    // Prefer a spot in view just ahead of her. Coming from behind,
    // swing wide of the runner before turning in towards her shoulder.
    if (!air) {
      const preferred = offset(centre, angle + side * PI / 8, 3.15, HOVER - f.hip);
      goals.sort((a, b) => distance(preferred, a) - distance(preferred, b));
    }
    const turn = angle + side * (behind && !air ? 1.35 : -0.26);
    const course = (end: Vec3, bend: Vec3, rise = 0) => {
      const goal: Vec3 = [end[0] - x, end[1] - y, end[2] - z];
      const reach: Vec3 = [start[0] - end[0], start[1] - end[1], start[2] - end[2]];
      const span = hypot(...reach), travel = span + 2 * hypot(...bend);
      const swimTime = air ? intercept : Math.min(6, Math.max(current ? 0.65 : 2.25,
        0.6 + span / 7.8, travel / 16));
      // Smoothstep peaks at 1.5 times the average speed. Keep any
      // extra lift below 6 m/s, independent of the time to intercept.
      const riseTime = rise ? Math.max(0.26, Math.abs(rise) / 4) : 0;
      const route = { ground, goal, reach, bend, travel, rise, riseTime, swimTime, duration: swimTime + 2 * riseTime, elapsed: 0 };
      if (openCourse(f, start, route)) return { start, route };
    };
    const straight: Vec3 = [0,0,0];
    for (const end of goals) {
      const bend = offset(straight, turn, Math.min(distance(start, end) * 0.45, 7), air ? -1.2 : 1.6);
      const direct = course(end, bend) ?? course(end, straight);
      if (direct) return direct;
      if (!current) continue;
      const skim = course(end, straight, 0.3) ?? course(end, straight, SKIM_HEIGHT);
      if (skim) return skim;
    }
    if (!current) continue;
    // A visible companion needs a way around from his actual position.
    // Try different meeting spots and lateral bends before a large climb.
    for (const reach of [3, 6, 16, 32]) {
      for (const end of goals) {
        const across = Math.atan2(end[0] - start[0], end[2] - start[2]) + PI / 2;
        const around = course(end, offset(straight, across, reach, 0)) ?? course(end, offset(straight, across, -reach, 0));
        if (around) return around;
      }
    }
    for (const rise of [2, 5, 9, 16]) {
      for (const end of goals) {
        const over = course(end, straight, rise) ?? (air && course(end, straight, -rise));
        if (over) return over;
      }
    }
  }
}

/** A call lasts until he has met the moving player or run out of clear
 * routes. Replot from his real position on suit changes or a blockage. */
export class SwimIn {
  private retry = 0;
  private blocked = 0;
  private lookAhead = 0;
  private constructor(private route: Course) {}

  static start(f: Flyer, heading: number, inView?: (point: Vec3) => boolean) {
    const old = f.walrus;
    const recall = old && (inView?.(old.seat) ?? true) ? old : null;
    const plan = plot(f, heading, recall?.seat, inView);
    if (!plan) return;
    const { start, route } = plan;
    const ahead = sample(route, f, 0.18);
    const yaw = recall?.yaw ?? Math.atan2(ahead[0] - start[0], ahead[2] - start[2]);
    return { start, yaw, recall, swim: new SwimIn(route) };
  }

  advance(f: Flyer, seat: Vec3, velocity: Vec3, dt: number) {
    const wait = () => {
      velocity.fill(0);
      this.blocked += dt;
      return { done: this.blocked > 2, heading: null };
    };
    // Plot and take the first step in the same frame. Otherwise a newly
    // opened suit advances twice relative to the start of the curve.
    const changeCourse = this.route.ground ? f.mode === 'flying' : f.mode !== 'flying';
    this.retry -= dt;
    if (this.blocked || changeCourse) {
      if (this.blocked && this.retry > 0) return wait();
      const plan = plot(f, f.yaw, seat);
      this.retry = 0.18;
      if (!plan) return wait();
      this.route = plan.route;
      this.lookAhead = 0;
    }
    const route = this.route;
    if (route.ground) followGround(route, route.ground, f, dt);
    const target = sample(route, f, dt);
    // Plot again if she gets too far ahead of the course he planned, or
    // on a discontinuity in her position during a flight. The peak
    // derivative of the easing curve is less than 1.4.
    const limit = (Math.max(24, 1.5 * route.travel / route.swimTime) + (route.ground ? 0 : hypot(...f.vel))) * dt;
    const remain = route.duration - route.elapsed;
    const next = route.elapsed < route.riseTime ? route.riseTime - route.elapsed
      : remain > route.riseTime ? remain - route.riseTime : remain;
    const ahead = sample(route, f, Math.min(0.24, next));
    // Look far enough round the next bend to turn away from a wall
    // before he's pressed against it. Always sweep the immediate step.
    this.lookAhead -= dt;
    const obstructed = this.lookAhead <= 0 && !clearSwim(f.world, seat, ahead);
    if (this.lookAhead <= 0) this.lookAhead = 0.1;
    if (obstructed || distance(seat, target) > limit
        || !clearSwim(f.world, seat, target) || (remain <= dt && !clearFlight(f.world, f.pos, target))) {
      return wait();
    }
    this.blocked = 0;
    route.elapsed += dt;
    const done = route.elapsed >= route.duration;
    const dx = ahead[0] - seat[0], dz = ahead[2] - seat[2];
    for (let i = 0; i < 3; i++) {
      velocity[i] = done && route.ground ? 0 : (target[i] - seat[i]) / dt;
      seat[i] = target[i];
    }
    return { done, heading: hypot(dx, dz) < 0.005 ? null : Math.atan2(dx, dz) };
  }
}
