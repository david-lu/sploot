import { MathUtils } from 'three';
import { STEP_UP, stepRise } from '../../monet/src/locomotion';
import { BODY_RADIUS } from './landingGuide';
import { HERO_HEIGHT } from './figureSize';
import { crossesBlock } from './npcs';
import { fixedFooting, NORMAL_EPS, walkable, WALKABLE_Y, type Vec3, type World } from './world';

// Keep the cadence, covering more ground with each hand and foot.
const PACE = 1.3, SPEED = 1.02 * PACE;
/** Seconds from the button press. Physics, limb contacts and sound use
 * the same takeoff, first palm contact and recovery. */
export const WALL_LEAP = { push: 0.10, launch: 0.20, catch: 0.45, apex: 0.51, end: 0.65, reach: 1.8 } as const;
/** Seconds before and after first contact. The speed limit (m/s) is
 * just above a steady glide with the air brake fully open. */
export const WALL_CATCH = { lead: 0.24, end: 0.62, speed: 30 } as const;
const GAP = 0.40, STEP_TIME = 0.30;
// Hands and feet can reach a neighbouring facet without requiring all
// four points to share a plane. A gap still needs a jump or a turn.
const CONTACT_DEPTH = 0.18;
// Keep enough forward reach to see the new slope across a bend.
const MAX_BEND = Math.PI / 5;

export interface WallFace {
  yaw: number;
  /** Radians forward from upright. Zero on a vertical wall. */
  tilt: number;
  distance: number;
}

/** Orthonormal axes along the face, then perpendicular into it. */
export function onWall(pos: Vec3, face: WallFace, left: number, up: number, into = 0): Vec3 {
  const x = Math.sin(face.yaw), z = Math.cos(face.yaw);
  const h = Math.cos(face.tilt), v = Math.sin(face.tilt);
  const forward = v * up + h * into;
  return [pos[0] + x * forward + z * left, pos[1] + h * up - v * into, pos[2] + z * forward - x * left];
}

function probe(world: World, from: Vec3, dir: Vec3) {
  if (world.solid?.fixedHit) return world.solid.fixedHit(from, dir, 1);
  const to: Vec3 = [from[0] + dir[0], from[1] + dir[1], from[2] + dir[2]];
  if (world.solid) {
    const hit = world.solid.sweep(from, to, 0.035, undefined, true);
    return hit && !hit.moving ? hit : null;
  }
  const hit = { fraction: 1, normal: [0, 0, 0] as Vec3 };
  if (!crossesBlock(world, from, to, 0, 0, hit)) return null;
  const point = from.map((v, i) => v + hit.fraction * dir[i]) as Vec3;
  return { normal: hit.normal, point };
}

function faceOf([x, y, z]: Vec3, distance: number): WallFace | null {
  if (y < -NORMAL_EPS || y > WALKABLE_Y + NORMAL_EPS) return null;
  return { yaw: Math.atan2(-x, -z), tilt: Math.asin(Math.max(0, y)), distance };
}

/** A gradual change of grade under the hands can be crossed in stride.
 * A sharp break in the two planes needs the pull-up over the rim. */
export function continuesSlope(face: WallFace, [nx, ny, nz]: Vec3) {
  const facing = -nx * Math.sin(face.yaw) - nz * Math.cos(face.yaw);
  return ny > WALKABLE_Y + NORMAL_EPS && facing > 0 &&
    facing * Math.cos(face.tilt) + ny * Math.sin(face.tilt) > Math.cos(MAX_BEND);
}

/** First look midway between the steepest runnable incline and vertical.
 * Then probe perpendicular to the face at both hands and both boots. */
function contact(world: World, pos: Vec3, aim: number | WallFace, mode: 'grip' | 'uphill' | 'move' = 'grip'): WallFace | null {
  const yaw = typeof aim === 'number' ? aim : aim.yaw;
  const climbing = mode === 'move' && typeof aim !== 'number' ? aim : null;
  const pitch = typeof aim === 'number' ? Math.PI / 8 : climbing ? Math.min(aim.tilt, MAX_BEND) : aim.tilt;
  const x = Math.sin(yaw), z = Math.cos(yaw);
  const hit = probe(world, pos, [x * Math.cos(pitch), -Math.sin(pitch), z * Math.cos(pitch)]);
  if (!hit || (mode === 'uphill' && walkable(hit.normal))) return null;
  const [nx, ny, nz] = hit.normal;
  const flat = Math.hypot(nx, nz);
  if (-(nx * x + nz * z) < flat * 0.72) return null;
  const depth = (p: Vec3) => (pos[0] - p[0]) * nx + (pos[1] - p[1]) * ny + (pos[2] - p[2]) * nz;
  const distance = depth(hit.point);
  if (distance < 0.29 || distance > (typeof aim === 'number' ? 0.52 + 0.4 * ny : 0.82)) return null;
  // The torso crosses the change of grade slightly ahead of the feet.
  // Keep following the terrain until there's support to stand on.
  if (climbing && continuesSlope(climbing, hit.normal))
    return { yaw, tilt: Math.asin(Math.min(1, ny)), distance };
  const face = faceOf(hit.normal, distance);
  if (!face) return null;
  const contacts: Vec3[] = [];
  let across = 0, along = 0;
  for (const side of [-0.32, 0.32]) for (const up of [0.66, -0.52]) {
    const end = probe(world, onWall(pos, face, side, up), [-nx, -ny, -nz]);
    if (!end) return null;
    // When the hands have reached the walkable continuation, don't
    // extrapolate its shallower grade down through the boots.
    const point = climbing && up > 0 && continuesSlope(face, end.normal)
      ? onWall(pos, face, side, up, distance) : end.point;
    const delta = depth(point) - distance;
    across += delta * Math.sign(side);
    along += delta * Math.sign(up);
    contacts.push(point);
  }
  // Fit the climbing plane to the span of her arms and legs. A single
  // triangle can point a very different way from the surrounding rock.
  if (Math.abs(across) + Math.abs(along) < 0.001)
    return contacts.every(p => Math.abs(depth(p) - distance) <= CONTACT_DEPTH) ? face : null;
  const normal = onWall([0, 0, 0], face, across / (4 * 0.32), along / (2 * 1.18), -1);
  const length = Math.hypot(...normal);
  for (let i = 0; i < 3; i++) normal[i] /= length;
  const plane = (p: Vec3) => normal[0] * (pos[0] - p[0]) + normal[1] * (pos[1] - p[1]) + normal[2] * (pos[2] - p[2]);
  const gap = plane(hit.point);
  if (contacts.some(p => Math.abs(plane(p) - gap) > CONTACT_DEPTH)) return null;
  return faceOf(normal, gap) ?? face;
}

// The capsule leans with the wall. An upright clearance check would put
// her legs through every sufficiently inclined surface.
function clear(world: World, pos: Vec3, hip: number, face: WallFace) {
  if (!world.solid) return !world.blocks.some(({ min, max }) => {
    const feet = pos[1] - hip;
    if (max[1] <= feet + 0.001 || min[1] >= feet + HERO_HEIGHT) return false;
    const dx = pos[0] - MathUtils.clamp(pos[0], min[0], max[0]);
    const dz = pos[2] - MathUtils.clamp(pos[2], min[2], max[2]);
    return dx * dx + dz * dz < BODY_RADIUS ** 2;
  });
  // At the transition the rounded heel still has to clear a 45° tread.
  const radius = 0.30, legs = Math.min(0.54, hip - radius * Math.SQRT2);
  return !world.solid.sweep(onWall(pos, face, 0, -legs), onWall(pos, face, 0, 0.50), radius);
}

export function gripWall(world: World, pos: Vec3, hip: number, aim: number, uphill = false) {
  const face = contact(world, pos, aim, uphill ? 'uphill' : 'grip');
  return face && clear(world, pos, hip, face) ? new WallClimb(face, uphill) : null;
}

/** Look back under a lip from outside it, then verify a complete stance
 * below the rim with the same probes as a jumping catch. */
export function gripBelow(world: World, pos: Vec3, hip: number, velocity: Vec3) {
  const speed = Math.hypot(velocity[0], velocity[2]);
  if (!speed) return null;
  const x = velocity[0] / speed, z = velocity[2] / speed;
  const floor = pos[1] - hip;
  const hit = probe(world, [pos[0] + x * 0.56, floor - 0.22, pos[2] + z * 0.56], [-x, 0, -z]);
  if (!hit) return null;
  const plane = faceOf(hit.normal, GAP);
  if (!plane) return null;
  const edge = onWall(hit.point, plane, 0, (floor - hit.point[1]) / Math.cos(plane.tilt));
  const from = onWall(edge, plane, 0, -0.77, -GAP);
  const face = contact(world, from, plane);
  if (!face || !clear(world, from, hip, face)) return null;
  const wall = new WallClimb(face);
  wall.age = 0.3;
  wall.lowered = true;
  return { from, wall };
}

interface Corner {
  start: Vec3;
  edge: Vec3;
  end: Vec3;
  from: WallFace;
  to: WallFace;
  side: number;
  angle: number;
  progress: number;
}

/** An outside turn pivots about the seam. Inside a recess the hips only
 * need to shift between the two stances while the shoulders turn. */
function around(c: Corner, t: number) {
  const { from, to, side, angle } = c;
  const turn = MathUtils.smoothstep(t, 0.16, 0.84);
  const face = {
    yaw: from.yaw + angle * turn,
    tilt: MathUtils.lerp(from.tilt, to.tilt, turn),
    distance: MathUtils.lerp(from.distance, to.distance, turn),
  };
  const pos = c.start.map((v, i) => MathUtils.lerp(v, c.end[i], turn)) as Vec3;
  if (side * angle < 0) {
    const pivot = onWall(c.edge, face, 0, 0, -face.distance);
    const enter = MathUtils.smoothstep(t, 0, 0.36), exit = MathUtils.smoothstep(t, 0.64, 1);
    for (let i = 0; i < 3; i++) pos[i] = MathUtils.lerp(MathUtils.lerp(c.start[i], pivot[i], enter), c.end[i], exit);
  }
  return { pos, face };
}

/** Probe along the tangent from this side and back from beyond the rim.
 * Intersect the two planes to get a pivot independent of mesh topology. */
function cornerAt(world: World, start: Vec3, hip: number, from: WallFace, side: number): Corner | null {
  // The body's fitted plane starts turning as the first hand rounds
  // the edge. Intersect the actual triangles, keeping the pose for the
  // start of the animation.
  const centre = probe(world, start, onWall([0, 0, 0], from, 0, 0, 1));
  const surface = centre && faceOf(centre.normal, from.distance);
  if (!surface) return null;
  const x = side * Math.cos(surface.yaw), z = -side * Math.sin(surface.yaw);
  const q = centre.point;
  const hit = probe(world, start, [x, 0, z]) ??
    probe(world, onWall(q, surface, side * 0.88, 0, 0.17), [-x, 0, -z]);
  if (!hit) return null;
  const adjacent = faceOf(hit.normal, GAP);
  if (!adjacent) return null;
  const [nx, ny, nz] = hit.normal;
  const cross = nx * x + nz * z;
  if (Math.abs(cross) < 0.25) return null;
  const [a, b, d] = hit.point;
  const reach = (nx * (a - q[0]) + ny * (b - q[1]) + nz * (d - q[2])) / cross;
  if (reach < 0 || reach > 0.55) return null;
  const edge = onWall(q, surface, side * reach, 0);
  // Both surfaces need to reach the seam. Don't swing across an opening.
  for (const f of [surface, adjacent]) {
    const p = onWall(edge, f, (f === surface ? -side : side) * 0.06, 0, -0.08);
    const near = probe(world, p, onWall([0, 0, 0], f, 0, 0, 1));
    if (!near || Math.hypot(...near.point.map((v, i) => v - p[i])) > 0.12) return null;
  }
  const end = onWall(edge, adjacent, side * GAP, 0, -GAP);
  const to = contact(world, end, adjacent);
  if (!to) return null;
  const delta = to.yaw - from.yaw, angle = Math.atan2(Math.sin(delta), Math.cos(delta));
  const c = { start, edge, end, from, to, side, angle, progress: 0 };
  for (let i = 1; i <= 10; i++) {
    const { pos, face } = around(c, i / 10);
    if (!clear(world, pos, hip, face)) return null;
  }
  return c;
}

const hold = (up: number) => ({ left: 0, up, rest: up, lift: 0 });

// The higher hand and opposite foot take the weight of the next move.
function stance(lead: number) {
  return {
    hands: [1, -1].map(s => hold(s === lead ? 0.14 : -0.10)),
    feet: [1, -1].map(s => hold(s === lead ? -0.14 : 0.15)),
  };
}

interface Leap {
  start: Vec3;
  end: Vec3;
  from: WallFace;
  to: WallFace;
  left: number;
  up: number;
  lead: number;
  landing: ReturnType<typeof stance>;
  time: number;
}

/** Integrate a brief push against the wall followed by a decelerating
 * ascent. A traverse also needs a vertical arc to land at the same height. */
function jumpArc(j: Leap, time: number) {
  const { push, launch, apex } = WALL_LEAP;
  const t = MathUtils.clamp((time - push) / (apex - push), 0, 1);
  const peak = (launch - push) / (apex - push);
  const travel = t < peak ? t * t / peak : 1 - (1 - t) ** 2 / (1 - peak);
  const arc = 4 * t * (1 - t);
  const out = 0.15 * arc;
  const delta = j.to.yaw - j.from.yaw;
  const face = {
    yaw: j.from.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * travel,
    tilt: MathUtils.lerp(j.from.tilt, j.to.tilt, travel),
    distance: MathUtils.lerp(j.from.distance, j.to.distance, travel) + out,
  };
  const line = j.start.map((v, i) => MathUtils.lerp(v, j.end[i], travel)) as Vec3;
  return { face, pos: onWall(line, face, 0, 0.25 * Math.abs(j.left) * arc, -out) };
}

export class WallClimb {
  age = 0;
  /** Motion at impact, in the wall's frame. Negative age is a preview. */
  flightCatch?: { strength: number; lead: number; hook: number; rise: number; dive: number; plunge: number };
  release = false;
  lowered = false;
  corner: Corner | null = null;
  leap: Leap | null = null;
  private holds = stance(-1);
  get hands() { return this.holds.hands; }
  get feet() { return this.holds.feet; }
  private swing = 0;
  private phase = 0;
  planted = false;

  constructor(public face: WallFace, readonly uphill = false) {}

  /** A tired grip can give even on a slow approach. Freeze the load at
   * contact so climbing or spending stamina won't replay the slip. */
  fromFlight([x, y, z]: Vec3, stamina: number, timeToHit = 0, reaching?: number) {
    const speed = MathUtils.smoothstep(Math.hypot(x, y, z) / WALL_CATCH.speed, 0.5, 1);
    const tired = 1 - MathUtils.smoothstep(stamina, 0, 0.35);
    // Resolve the approach against the fitted plane. A level flight into
    // a leaning facade carries momentum up the face, even with zero vy.
    const { yaw, tilt } = this.face;
    const lateral = x * Math.cos(yaw) - z * Math.sin(yaw);
    const forward = x * Math.sin(yaw) + z * Math.cos(yaw);
    const into = forward * Math.cos(tilt) - y * Math.sin(tilt);
    const up = forward * Math.sin(tilt) + y * Math.cos(tilt);
    const angle = Math.atan2(lateral, Math.max(0, into));
    const elevation = Math.atan2(up, Math.hypot(lateral, into));
    const lead = reaching ?? (angle > 0.12 ? 1 : -1);
    // Mirror the holds too, so the next stride frees the lower hand.
    this.swing = lead > 0 ? 1 : 0;
    this.holds = stance(lead);
    if (timeToHit) this.age = -timeToHit;
    this.flightCatch = {
      strength: speed + (1 - speed) * tired, lead,
      hook: MathUtils.smoothstep(angle * lead, 0.1, 0.55),
      rise: MathUtils.smoothstep(elevation, 0.04, 0.31),
      dive: MathUtils.smoothstep(-elevation, 0.26, 0.72),
      // Once the path is steeper than the ordinary dive, carry the heels
      // up behind her until she catches almost straight down the wall.
      plunge: MathUtils.smoothstep(-elevation, 0.72, 1.33),
    };
  }

  /** Trace each moving limb back to the rock at its actual target. */
  holdDepth(world: World, pos: Vec3, left: number, up: number) {
    const face = this.face;
    if (this.age < 0 || this.leap || this.corner || !world.solid?.fixedHit) return face.distance;
    const from = onWall(pos, face, left, up);
    const dir = onWall([0, 0, 0], face, 0, 0, 1);
    const hit = world.solid.fixedHit(from, dir, face.distance + CONTACT_DEPTH);
    if (!hit) return face.distance;
    const [x, y, z] = hit.point;
    return Math.max(face.distance - CONTACT_DEPTH, Math.hypot(x - from[0], y - from[1], z - from[2]));
  }

  get load() { return (this.swing ? -1 : 1) * (1 - 2 * MathUtils.smoothstep(this.phase, 0.24, 1)); }
  get drive() { return -Math.sin(2 * Math.PI * this.phase); }

  /** Find the farthest reachable grip before committing. Only the takeoff
   * and landing need holds. The body still has to clear the entire path. */
  push(world: World, start: Vec3, hip: number, left: number, up: number) {
    const length = Math.hypot(left, up);
    left = length ? left / length : 0;
    up = length ? up / length : 1;
    const lead = Math.abs(left) > 0.2 ? Math.sign(left) : this.hands[0].up < this.hands[1].up ? 1 : -1;
    const from = this.face;
    for (let range = WALL_LEAP.reach; range >= 0.28; range -= 0.10) {
      const aim = onWall(start, from, left * range, up * range);
      const to = contact(world, aim, from);
      // A sideways jump commits to the requested span. A missing face
      // there means free flight, even if a shorter reach could hang on.
      if (!to && range === WALL_LEAP.reach && left &&
          (!up || !contact(world, onWall(start, from, left * range, 0), from))) return 'open';
      if (!to) continue;
      const end = onWall(aim, to, 0, 0, to.distance - GAP);
      to.distance = GAP;
      const jump = { start, end, from, to, left, up, lead, time: 0, landing: stance(lead) };
      let free = true;
      for (let i = 1; i <= 16; i++) {
        const t = MathUtils.lerp(WALL_LEAP.push, WALL_LEAP.apex, i / 16);
        const at = jumpArc(jump, t);
        if (!clear(world, at.pos, hip, at.face)) { free = false; break; }
      }
      if (!free) continue;
      this.leap = jump;
      return 'jump';
    }
    return 'blocked';
  }

  private jump(world: World, j: Leap, hip: number, dt: number) {
    j.time += dt;
    const next = jumpArc(j, j.time);
    if (!clear(world, next.pos, hip, next.face)) return null;
    this.face = next.face;
    if (j.time >= WALL_LEAP.end - 1e-8) {
      this.holds = j.landing;
      this.phase = 0;
      this.swing = j.lead > 0 ? 1 : 0;
      this.leap = null;
      this.planted = true;
    }
    return { ...next, grounded: false, distance: 0 };
  }

  private stride(left: number, up: number, dt: number) {
    if (!dt || (Math.hypot(left, up) < 1e-6 && !this.phase)) return;
    const previous = this.phase;
    // Shorter, staggered steps keep the limbs from crossing on a traverse.
    const duration = STEP_TIME / (1 + 0.34 * Math.abs(left) / (SPEED * dt));
    const stagger = 1 - Math.min(1, Math.abs(up) / (SPEED * dt));
    this.phase = Math.min(1, previous + dt / duration);
    // Subtract the hips' actual movement from every planted target. Only
    // the limb in transit can retarget on a stop or change of direction.
    const transfer = (h: ReturnType<typeof hold>, moving: boolean, start: number, end: number) => {
      h.left -= left;
      h.up -= up;
      if (!moving || this.phase <= start || previous >= end) return;
      const before = MathUtils.smoothstep(previous, start, end);
      const after = MathUtils.smoothstep(this.phase, start, end);
      const weight = after >= 1 ? 1 : (after - before) / (1 - before);
      const lead = duration * (1 - 0.5 * (end - start)) / dt;
      h.left = MathUtils.lerp(h.left, left * lead, weight);
      h.up = MathUtils.lerp(h.up, up * lead + h.rest * stagger, weight);
      h.lift = Math.sin(Math.PI * after);
    };
    for (const i of [0, 1]) {
      transfer(this.hands[i], i === this.swing, 0, 0.83);
      transfer(this.feet[i], i !== this.swing, 0.14, 1);
    }
    if (this.phase >= 1 - 1e-8) {
      this.planted = true;
      this.phase = 0;
      this.swing = 1 - this.swing;
    }
  }

  private move(world: World, pos: Vec3, hip: number, across: number, rise: number, dt: number) {
    const p = onWall(pos, this.face, across, rise);
    const face = contact(world, p, this.face, 'move');
    if (!face) return null;
    // A new triangle can enter a hand probe in one frame. Turn the body
    // at climbing speed while the limb targets still sample the rock.
    const turn = face.yaw - this.face.yaw;
    face.yaw = this.face.yaw + MathUtils.clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -4 * dt, 4 * dt);
    const standing = face.tilt > Math.PI / 4 + NORMAL_EPS;
    const gap = standing ? hip - STEP_UP + 0.04 : GAP;
    const adjust = MathUtils.clamp(face.distance - gap, -2 * dt, 2 * dt);
    let next = onWall(p, face, 0, 0, adjust);
    face.distance -= adjust;
    let grounded = false;
    if (rise < 0 || standing) {
      // Her hips sit lower while leaning. Use the walking step height
      // to find support as she straightens out at the base of an incline.
      const feet = next[1] - hip;
      const floor = fixedFooting(world, next[0], feet, next[2], STEP_UP);
      if (floor && (standing || feet <= floor.point[1])) {
        next[1] += stepRise(floor.point[1] - feet, [0, 0, 0], dt);
        grounded = true;
      }
    }
    if (!clear(world, next, hip, face)) {
      // Allow room for the boots on the previous grade while the body
      // leans into the new one. Stay within reach of the holds.
      const out = 2 * dt;
      if (grounded || face.distance + adjust + out > GAP + CONTACT_DEPTH) return null;
      next = onWall(p, face, 0, 0, -out);
      if (!clear(world, next, hip, face)) return null;
      face.distance += adjust + out;
    }
    return { pos: next, face, grounded, across, rise, distance: Math.hypot(across, rise) };
  }

  private turn(c: Corner, pos: Vec3, dt: number) {
    this.stride(0, 0, dt);
    c.progress = Math.min(1, c.progress + PACE * dt / (0.55 + 0.34 * Math.abs(c.angle)));
    const next = around(c, c.progress);
    this.face = next.face;
    if (c.progress === 1) {
      this.corner = null;
      this.planted = true;
    }
    const distance = Math.hypot(...next.pos.map((v, i) => v - pos[i]));
    return { ...next, grounded: false, distance, across: c.side * distance, rise: 0 };
  }

  step(world: World, pos: Vec3, hip: number, left: number, up: number, dt: number) {
    this.age += dt;
    if (this.flightCatch && this.age >= WALL_CATCH.end) this.flightCatch = undefined;
    this.planted = false;
    if (this.corner) return this.turn(this.corner, pos, dt);
    if (this.leap) return this.jump(world, this.leap, hip, dt);
    // A jumping catch has to absorb the impact. On foot the stride continues.
    const pace = this.uphill ? 1 : MathUtils.smoothstep(this.age, 0.09, 0.26);
    const distance = SPEED * dt * pace / Math.max(1, Math.hypot(left, up));
    const across = left * distance, rise = up * distance;
    // A failed reach doesn't invalidate the previous stance. The
    // shoulder probes can straddle two faces while the hips are secure.
    const move = (x: number, y: number) => this.move(world, pos, hip, x, y, dt);
    let next = move(across, rise);
    if (!next && across) {
      if (rise) next = move(across, 0);
      if (!next) {
        this.corner = cornerAt(world, pos, hip, this.face, Math.sign(across));
        if (this.corner) return this.turn(this.corner, pos, dt);
        if (rise) next = move(0, rise);
      }
    }
    if (!next) next = { pos, face: this.face, distance: 0, across: 0, rise: 0, grounded: false };
    this.face = next.face;
    this.stride(next.across, next.rise, dt);
    return next;
  }
}
