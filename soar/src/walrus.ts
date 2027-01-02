import type { Controls, Flyer } from './flight';
import { cameraMove } from './input';
import { BOARD, boardingPath, landingPath, JUMP_OFF_TIME, type Boarding, type Dismount } from './mounting';
import { GRAVITY } from '../../monet/src/locomotion';
import { BODY_RADIUS, clearFlight, roomToLand } from './landingGuide';
import { fits, SKIM_HEIGHT, swimHit, SwimIn } from './walrusApproach';
import { floorBelow, hitBlock, type Vec3, type World } from './world';

// The origin is Fey's seated hip, just behind the shoulders.
export const RIDER_Z = 0.39, RIDER_DROP = 0.10;
const REACH = 4.2, BACK = 0.12;
const CATCH_WIDTH = 1.68, CATCH_LENGTH = 2.36; // half axes, in metres
const GRAB_WIDTH = 1.46, GRAB_LENGTH = 2.24; // body plus a jumping rider's reach
export const SWIM_SPEED = 32, FAST_SWIM = 47.6;
const KEEP_NEAR = 60;
const ACCEL = 12, FAST_ACCEL = 17;
const JUMP_SECTORS = ['leap', 'reach', 'side', 'twist', 'back'] as const;
const HOP_LIFT = 2.65, MAX_HOP_DROP = 2.55, MAX_HOP_SPEED = 2, MAX_HOP_TURN = 0.8;
const LIFT_RATIO = 0.8, LIFT_ACCEL = 24;
const BOUNCE_SPEED = 4, RESTITUTION = 0.82;
const SEAT_FREQUENCY = 8;
const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));
const smooth = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Shared by the skin, paddles, cape and rider. Z is measured in model space.
export const tailSway = (z: number) => smooth(-z / 1.47);
export const TAIL_SWEEP = 0.27, TAIL_KICK = 0.16;

/** One companion. He waits nearby and swims back when called. */
export class Walrus {
  previous: Vec3;
  age = 0;
  beat = 0;
  pitch = 0;
  bank = 0;
  // Positive steering turns to his left. The head and paddles answer
  // first, then the torso rolls, then the back half follows through.
  steer = 0;
  yawRate = 0;
  trim = 0;
  rudder = 0;
  reverse = 0;
  effort = 0;
  braking = 0;
  /** Signed shoulder fold. Positive is the left foreflipper. */
  foreFold = 0;
  tailFold = 0;
  /** Strongest inward speed that produced a bounce this step (m/s). */
  bounceSpeed = 0;
  private bump = 0;
  private skimBase?: number;
  private arrival?: SwimIn;
  private launch = false;
  private seatedAt = -Infinity;
  private seatSpeed = 0;
  private seatSide = 0;
  entry?: {
    kind: Boarding; side: number; move: ReturnType<typeof boardingPath | typeof landingPath>;
    phase: number; previousPhase: number; turn: number; previousTurn: number;
    yawOffset: number; flying: boolean; catching: boolean; impact: number; steepness: number; floor?: number;
    takeoff?: { seat: Vec3; yaw: number };
  };
  departure?: { kind: Dismount; side: number; turn: number; from: Vec3; time: number };

  get cruising() {
    return !this.entry && (Math.hypot(this.velocity[0], this.velocity[2]) > 0.25 || Math.abs(this.yawRate) > 0.03);
  }
  get arriving() { return !!this.arrival; }

  leftBehind(f: Flyer, inView: (seat: Vec3) => boolean) {
    return f.mode !== 'mounted' && !this.arriving && distance(this.seat, f.pos) > KEEP_NEAR && !inView(this.seat);
  }

  // The avatar and the paddle must sample the same instant as the
  // rendered hips, even between simulation steps during a fast push.
  boardPhase(alpha: number) {
    const e = this.entry;
    return e ? e.previousPhase + (e.phase - e.previousPhase) * alpha : 1;
  }

  // Feet leave the roof before her hands lock to the moving surface.
  get follow() {
    const e = this.entry;
    if (!e) return 1;
    if (e.catching) return smooth(e.phase / e.move.seat);
    return smooth((e.phase - BOARD.takeoff) / (BOARD.grip - BOARD.takeoff));
  }

  // Take the load through the hands, then rebound while she is airborne.
  get brace() {
    if (!this.entry || this.entry.catching) return 0;
    const t = this.entry.phase;
    // He keeps sinking through the push, even after her elbows stop
    // folding. His shoulders spring back only once her palms are free.
    const catchLoad = smooth((t - BOARD.grip) / (BOARD.load - BOARD.grip));
    const push = smooth((t - BOARD.grip) / (BOARD.release - BOARD.grip));
    return (0.55 * catchLoad + 0.45 * push) * (1 - smooth((t - BOARD.release) / 0.13));
  }

  // Underdamped response to the remaining vertical speed at touchdown.
  // The shoulders sink before the longer, much smaller recovery stroke.
  get dip() {
    const t = this.age - this.seatedAt;
    if (t >= 2 * Math.PI / SEAT_FREQUENCY) return 0;
    return this.seatSpeed * Math.exp(-6 * t) * Math.sin(SEAT_FREQUENCY * t) / SEAT_FREQUENCY;
  }
  get heave() { return 0.064 * Math.sin(this.beat) - 0.066 * this.brace - this.dip - this.bump; }
  get nod() { return this.pitch + 0.032 * Math.sin(this.beat - 0.8) + this.dip * 0.32; }
  // The moving hide and the cloth resting on it follow the same stroke.
  get sweep() { return (0.15 + 0.58 * this.effort) * Math.sin(this.beat - 0.8) + 0.89 * this.rudder; }
  get kick() {
    const swim = (0.21 + 0.57 * this.effort) * Math.sin(2 * this.beat - 1.5) + 0.75 * this.trim;
    const e = this.entry;
    if (e?.kind !== 'tail' || e.catching) return swim;
    const flick = 0.25 - 0.66 * this.brace + 0.88 * smooth((e.phase - BOARD.load) / 0.1);
    return swim + (flick - swim) * this.follow * (1 - smooth((e.phase - BOARD.release) / 0.2));
  }

  private constructor(public seat: Vec3, public yaw: number, readonly velocity: Vec3 = [0, 0, 0]) {
    this.previous = [...seat];
  }

  static summon(f: Flyer, heading: number, inView?: (seat: Vec3) => boolean) {
    const plan = SwimIn.start(f, heading, inView);
    if (!plan) return null;
    const w = new Walrus([...plan.start], plan.yaw);
    w.arrival = plan.swim;
    w.beat = plan.recall?.beat ?? 0;
    w.effort = plan.recall?.effort ?? 1;
    return w;
  }

  withinReach(f: Flyer) {
    const [x, y, z] = this.seat;
    return !this.arrival && !this.launch && Math.abs(f.pos[1] - y) < 2.6
      && Math.hypot(x - f.pos[0], z - f.pos[2]) <= REACH && clearFlight(f.world, f.pos, this.seat);
  }

  /** A jump and a direction pressed together have almost no running
   * momentum yet. Give a short approach its ordinary running takeoff. */
  approachJump(f: Flyer, x: number, z: number) {
    const dx = this.seat[0] - f.pos[0], dz = this.seat[2] - f.pos[2];
    const length = Math.hypot(x, z);
    if (!length || dx * x + dz * z < 0.9 * length * Math.hypot(dx, dz)) return;
    const speed = Math.max(f.runSpeed, Math.hypot(f.vel[0], f.vel[2]));
    f.vel[0] = speed * x / length;
    f.vel[2] = speed * z / length;
    f.yaw = Math.atan2(x, z);
  }

  private relativeVelocity(f: Flyer, side: number): Vec3 {
    const vx = f.vel[0] - this.velocity[0], vz = f.vel[2] - this.velocity[2];
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return [side * (vx * c - vz * s), f.vel[1] - this.velocity[1], vx * s + vz * c];
  }

  private underSide(f: Flyer, at = f.pos) {
    const dx = at[0] - this.seat[0], dz = at[2] - this.seat[2];
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const x = dx * c - dz * s, z = dx * s + dz * c;
    const length = f.mode === 'air' ? 2.32 : 1.46;
    if ((x / 1.55) ** 2 + ((z + 0.18) / length) ** 2 > 1 || !clearFlight(f.world, at, this.seat)) return 0;
    // Leave room to swing out around the shoulder. At the centre use
    // the direction she faces to choose between the two paddles.
    const near = Math.sign(Math.abs(x) > 0.1 ? x : Math.sin(this.yaw - f.yaw)) || 1;
    for (const side of [near, -near]) {
      const origin: Vec3 = [side * x * 100, (at[1] - this.seat[1]) * 100, z * 100];
      const move = boardingPath('flipper', origin, f.mode === 'ground', this.relativeVelocity(f, side));
      let from = at;
      // Sweep the same route as the rider, including the outward flick.
      for (const phase of [0.22, BOARD.grip, BOARD.load, BOARD.release, 0.53, BOARD.apex, BOARD.seat]) {
        const [out, up, along] = move.path(phase);
        const to: Vec3 = [this.seat[0] + (side * out * c + along * s) / 100,
          this.seat[1] + up / 100, this.seat[2] + (along * c - side * out * s) / 100];
        if (!clearFlight(f.world, from, to)) break;
        if (phase === BOARD.seat) return side;
        from = to;
      }
    }
    return 0;
  }

  /** Catch a rising rider under the belly or a low jump into the flank.
   * A level flyby or a jump away from him stays free. */
  canGrab(f: Flyer) {
    if (this.launch || this.arriving || f.vel[1] < -4) return false;
    const y = f.pos[1] - this.seat[1];
    const dx = f.pos[0] - this.seat[0], dz = f.pos[2] - this.seat[2];
    if (y >= -3.06 && y <= -1.86 && f.vel[1] > 0) {
      const vx = f.vel[0] - this.velocity[0], vz = f.vel[2] - this.velocity[2];
      const speed = Math.hypot(vx, vz);
      return f.vel[1] >= 0.28 * speed && dx * vx + dz * vz <= 0.25 * speed && !!this.underSide(f);
    }
    if (f.mode === 'flying' || y < -0.86 || y > 0.36) return false;
    const d = Math.hypot(dx, dz), speed = Math.hypot(f.vel[0], f.vel[2]);
    if (d < 1 || speed < 0.4 || dx * f.vel[0] + dz * f.vel[2] > -0.55 * speed * d) return false;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const side = dx * c - dz * s, along = dx * s + dz * c + RIDER_Z;
    return (side / 2.04) ** 2 + (along / 3.1) ** 2 <= 1 && clearFlight(f.world, f.pos, this.seat);
  }

  /** A running jump can hit the body before she reaches the handholds,
   * or on the way down. Sweep in the walrus's frame and start the vault
   * at the first contact, even if the step ends past the centreline. */
  grabPoint(f: Flyer): Vec3 | null {
    if (this.canGrab(f)) return f.pos;
    if (this.launch || f.mode !== 'air' || Math.hypot(f.vel[0], f.vel[2]) < 0.4) return null;
    const x = f.prevPos[0] - this.previous[0], z = f.prevPos[2] - this.previous[2];
    const y = f.prevPos[1] - this.previous[1], dy = f.pos[1] - this.seat[1] - y;
    const low = -2.45, high = 0.6;
    if (Math.max(y, y + dy) < low || Math.min(y, y + dy) > high) return null;
    // Don't pull her back when she is jumping away or running parallel.
    if (x * f.vel[0] + z * f.vel[2] >= 0) return null;
    const dx = f.pos[0] - this.seat[0] - x, dz = f.pos[2] - this.seat[2] - z;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const side = (x * c - z * s) / GRAB_WIDTH, along = (x * s + z * c + 0.2) / GRAB_LENGTH;
    const across = (dx * c - dz * s) / GRAB_WIDTH, forward = (dx * s + dz * c) / GRAB_LENGTH;
    // Intersect the time inside the oval with the time within reach vertically.
    const a = across * across + forward * forward, b = side * across + along * forward;
    const discriminant = b * b - a * (side * side + along * along - 1);
    if (b >= 0 || discriminant < 0) return null;
    const root = Math.sqrt(discriminant);
    const t = Math.max((-b - root) / a, y < low ? (low - y) / dy : y > high ? (high - y) / dy : 0);
    const exit = Math.min((-b + root) / a, y + dy < low ? (low - y) / dy : y + dy > high ? (high - y) / dy : 1);
    if (t > exit) return null;
    const at: Vec3 = [this.seat[0] + x + dx * t, this.seat[1] + y + dy * t, this.seat[2] + z + dz * t];
    if (!clearFlight(f.world, f.prevPos, at) || !clearFlight(f.world, at, this.seat)) return null;
    if (y + dy * t <= -1.86 && !this.underSide(f, at)) return null;
    return at;
  }

  /** Slide around the waiting animal on foot. Keep the landing area
   * clear when she's coming down onto its back from a higher roof. */
  walkAround(f: Flyer) {
    const [x, y, z] = this.seat, p = f.pos;
    if (this.arriving || p[1] - f.hip >= y - BACK || p[1] - f.hip + f.height < y - 2) return;
    // Leave space for a standing approach at both ends, especially
    // behind the webbed feet. This only affects Fey on foot.
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const along = Math.max(-1.24, Math.min(0.64, (p[0] - x) * s + (p[2] - z) * c));
    const dx = p[0] - x - along * s, dz = p[2] - z - along * c;
    const d = Math.hypot(dx, dz), radius = 1.29 + BODY_RADIUS;
    if (d >= radius || d < 1e-6) return;
    p[0] += dx * (radius / d - 1);
    p[2] += dz * (radius / d - 1);
    const into = Math.min(0, dx * f.vel[0] + dz * f.vel[2]) / (d * d);
    f.vel[0] -= dx * into;
    f.vel[2] -= dz * into;
  }

  private catchHeight(height: number, flying: boolean) {
    return height + this.heave + (flying ? 0.28 : 0.18);
  }

  // Crossfade from a passing approach at 30° to an overhead one at
  // 75°. A rider matching his horizontal speed drops straight onto him.
  landingSteepness(f: Flyer) {
    const across = Math.hypot(f.vel[0] - this.velocity[0], f.vel[2] - this.velocity[2]);
    const angle = Math.atan2(this.velocity[1] - f.vel[1], across);
    // He can match the dive so closely that she barely moves relative
    // to his back. She still needs to flare out of the head-first pose.
    const dive = f.mode === 'flying' ? Math.asin(clamp(-f.bodyForward[1], 1)) : 0;
    return smooth((Math.max(angle, dive) - Math.PI / 6) / (Math.PI / 4));
  }

  /** How close a descending rider is to meeting the moving back. This
   * only anticipates the pose. The swept contact below decides when to board. */
  landingLead(f: Flyer, height: number) {
    if (this.launch) return 0;
    const flying = f.mode === 'flying', lead = flying ? 0.23 : 0.36;
    const y = f.pos[1] - this.seat[1], [vx, vy, vz] = this.relativeVelocity(f, 1);
    const low = flying ? -BACK : 0.24;
    if (vy > 0 || y < low) return 0;
    const fallTime = (gap: number) => flying ? gap / Math.max(0.1, -vy)
      : (Math.sqrt(vy * vy + 2 * GRAVITY * gap) + vy) / GRAVITY;
    const enter = fallTime(Math.max(0, y - this.catchHeight(height, flying)));
    if (enter >= lead) return 0;
    // Only consider horizontal approaches while she will still be high
    // enough to land. A dive past his side should leave the suit open.
    const exit = Math.min(lead, fallTime(y - low));
    const dx = f.pos[0] - this.seat[0], dz = f.pos[2] - this.seat[2];
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const x = (dx * c - dz * s) / CATCH_WIDTH, z = (dx * s + dz * c + RIDER_Z) / CATCH_LENGTH;
    const across = vx / CATCH_WIDTH, along = vz / CATCH_LENGTH;
    const speed = Math.hypot(across, along);
    const nearest = speed ? -(x * across + z * along) / (speed * speed) : 0;
    const t = Math.max(enter, Math.min(exit, nearest));
    const miss = Math.hypot(x + across * t, z + along * t);
    const horizontal = Math.max(0, Math.hypot(x, z) - 1) / Math.max(0.1, speed);
    return smooth(1 - Math.max(enter, horizontal) / lead) * smooth((1 - miss) / 0.25);
  }

  /** Sweep the relative motion through a band above the back. Use the
   * first contact, even on a fast pass ending across the centreline. */
  landingPoint(f: Flyer, height: number): Vec3 | null {
    if (this.launch) return null;
    const flying = f.mode === 'flying';
    const high = this.catchHeight(height, flying);
    const y = f.prevPos[1] - this.previous[1], dy = f.pos[1] - this.seat[1] - y;
    // A level pass can meet the hide itself. When he's coming down
    // from above, let him get underneath her before folding the suit.
    const low = this.arriving && dy > 0 ? 0.36 : flying ? -BACK : 0.24;
    if (y < low || y + dy > high || (!this.arriving && dy > 0.001)) return null;
    const enter = y > high ? (high - y) / dy : 0;
    const exit = y + dy < low ? (low - y) / dy : 1;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const x = f.prevPos[0] - this.previous[0], z = f.prevPos[2] - this.previous[2];
    const dx = f.pos[0] - this.seat[0] - x, dz = f.pos[2] - this.seat[2] - z;
    // Include the roots of the flippers, the crown and the tail stock.
    const side = (x * c - z * s) / CATCH_WIDTH, along = (x * s + z * c + RIDER_Z) / CATCH_LENGTH;
    const across = (dx * c - dz * s) / CATCH_WIDTH, forward = (dx * s + dz * c) / CATCH_LENGTH;
    const a = across * across + forward * forward, b = side * across + along * forward;
    const d = side * side + along * along - 1;
    // When the step starts inside the band, keep travelling up to the
    // closest point instead of pulling her back to the previous frame.
    let t = enter === 0 && d <= 0 && a > 0 ? Math.max(0, Math.min(exit, -b / a)) : enter;
    if ((a * t + 2 * b) * t + d > 0) {
      const discriminant = b * b - a * d;
      if (!a || discriminant < 0) return null;
      t = (-b - Math.sqrt(discriminant)) / a;
      if (t < enter || t > exit) return null;
    }
    const at: Vec3 = [this.seat[0] + x + t * dx, this.seat[1] + y + t * dy, this.seat[2] + z + t * dz];
    return clearFlight(f.world, f.prevPos, at) && clearFlight(f.world, at, this.seat) ? at : null;
  }

  board(f: Flyer, jumping = false) {
    this.arrival = undefined;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const dx = f.pos[0] - this.seat[0], dz = f.pos[2] - this.seat[2], y = f.pos[1] - this.seat[1];
    const x = dx * c - dz * s, z = dx * s + dz * c;
    const under = y <= -1.86 && (jumping || f.mode === 'ground') ? this.underSide(f) : 0;
    const flying = !under && f.mode === 'flying';
    const impact = flying ? smooth((Math.hypot(...f.vel) - 8) / 66)
      : !jumping && f.mode === 'air' ? smooth((this.velocity[1] - f.vel[1] - 3) / 15) : 0;
    // Keep the approach side for mirroring, including direct landings
    // anywhere inside the swept band above his back.
    const side = under || (x < -0.01 ? -1 : 1);
    const kind: Boarding = under ? 'flipper'
      : (x / 0.86) ** 2 + ((z + 0.18) / 1.13) ** 2 <= 1 && y > -0.3 ? 'back'
      : Math.abs(x) > Math.abs(z) * 0.85 ? 'flank' : z > 0 ? 'head' : 'tail';
    const catching = kind === 'back' || (!jumping && f.mode !== 'ground');
    // Stay on his stroke, including any climb or dive. The rider takes
    // up their relative motion and steering fades in as she settles.
    const steepness = catching ? this.landingSteepness(f) : 0;
    const from: Vec3 = [x * side * 100, y * 100, z * 100];
    const floor = !catching && f.mode === 'ground' ? f.pos[1] - f.hip : undefined;
    // A grounded rider pushes from the roof, independent of his swim.
    const takeoff = floor !== undefined ? { seat: [...this.seat] as Vec3, yaw: this.yaw } : undefined;
    const [vx,,vz] = f.vel;
    const velocity: Vec3 = takeoff ? [side * (vx * c - vz * s), 0, vx * s + vz * c] : this.relativeVelocity(f, side);
    const move = catching ? landingPath(from, velocity, flying, impact) : boardingPath(kind, from, floor !== undefined, velocity);
    const phase = move.start, facing = side * move.turn(phase);
    const yawOffset = wrap(f.yaw - this.yaw - facing);
    // The first carry interpolates from here. Start on her incoming
    // heading, including the offset that unwinds as the hands plant.
    const turn = facing + yawOffset;
    this.entry = { kind, side, move, phase, previousPhase: phase, turn, previousTurn: turn,
      yawOffset, flying, catching, impact, steepness, floor, takeoff };
  }

  leave() {
    this.entry = undefined;
    this.launch = true;
  }

  /** Aim just beyond the silhouette. The landing needs a supported step
   * in the camera direction, even when the seat is still over a roof. */
  private hopSpeed(f: Flyer, turn: number, dx: number, dz: number, along: number) {
    if (Math.hypot(...this.velocity) > MAX_HOP_SPEED || Math.abs(this.yawRate) > MAX_HOP_TURN
      || f.altitude - f.hip > MAX_HOP_DROP) return 0;
    // Leave a little room for the walrus to coast under her.
    const facing = Math.cos(turn), coast = 0.23 * Math.max(0, along);
    const distance = 2.1 + (facing > 0 ? 0.65 : 1) * facing * facing + coast;
    const [x, y, z] = this.seat;
    const px = x + dx * distance, pz = z + dz * distance;
    const floor = floorBelow(f.world, px, y, pz);
    const drop = y - f.hip - floor;
    if (drop < 0.35 || drop > MAX_HOP_DROP || !roomToLand(f.world, px, floor, pz)) return 0;
    for (const sign of [-1, 1]) {
      const step = floorBelow(f.world, px + sign * dx * BODY_RADIUS, y, pz + sign * dz * BODY_RADIUS);
      if (Math.abs(step - floor) > 0.35) return 0;
    }
    const time = (HOP_LIFT + Math.sqrt(HOP_LIFT ** 2 + 2 * GRAVITY * drop)) / GRAVITY;
    const mid: Vec3 = [(x + px) / 2, y + (HOP_LIFT - GRAVITY * time / 4) * time / 2, (z + pz) / 2];
    if (!clearFlight(f.world, this.seat, mid) || !clearFlight(f.world, mid, [px, floor + f.hip, pz])) return 0;
    return distance / time;
  }

  jumpOff(f: Flyer, { cameraYaw }: Controls, fighting: boolean) {
    // Only the animation snaps to an octant. Lock it to the view at takeoff.
    const turn = wrap(cameraYaw - this.yaw);
    const x = Math.sin(cameraYaw), z = Math.cos(cameraYaw);
    const along = f.vel[0] * x + f.vel[2] * z;
    const hop = fighting ? 0 : this.hopSpeed(f, turn, x, z, along);
    const kind = hop ? 'hop' : JUMP_SECTORS[Math.round(Math.abs(turn) * 4 / Math.PI)];
    const side = turn < 0 ? -1 : 1;
    this.departure = { kind, side, turn, from: [...this.seat], time: 0 };
    // Carry speed along the camera heading. A sideways or backward swim
    // must still let her clear the back in the direction she's looking.
    const speed = hop || Math.max(5.5, along + 1.4);
    f.vel[0] = speed * x;
    f.vel[2] = speed * z;
    f.vel[1] = hop ? HOP_LIFT : Math.max(0, f.vel[1]) + 5.8;
    f.yaw = wrap(cameraYaw);
  }

  /** Float over a parapet or a raised roof seam without cancelling
   * the whole stroke. A wall or a low ceiling still blocks the move. */
  private skim(world: World, end: Vec3) {
    const [x, y, z] = end;
    if (hitBlock(world, x, y + 0.43, z, 0.38)) return false;
    const [prevX, , prevZ] = this.seat;
    // The visible bob settles quickly, but a slope is still the same
    // obstacle. Share one allowance until he clears it.
    const base = this.skimBase ?? y;
    const room = SKIM_HEIGHT - Math.max(this.bump, y - base);
    for (let dy = 0.09; dy <= room + 1e-6; dy += 0.09) {
      if (hitBlock(world, prevX, y + dy + 0.43, prevZ, 0.38)) break;
      if (!fits(world, [x, y + dy, z])) continue;
      end[1] += dy;
      this.skimBase = base;
      this.bump += dy;
      return true;
    }
    return false;
  }

  /** Spend the rest of the step travelling along or away from the surface.
   * A corner can bring a second face into reach during that same step. */
  private move(world: World, dt: number) {
    const p = this.seat, v = this.velocity;
    for (let i = 0; i < 3; i++) if (Math.abs(v[i]) < 0.005) v[i] = 0;
    for (let pass = 0; pass < 3 && dt > 0; pass++) {
      if (!v[0] && !v[1] && !v[2]) break;
      const end: Vec3 = [p[0] + v[0] * dt, p[1] + v[1] * dt, p[2] + v[2] * dt];
      const hit = swimHit(world, p, end);
      // A cast along a wall can report the face we just pushed off at
      // time zero. Let a clear step away finish without lifting the seat.
      const clear = hit && fits(world, end);
      if (!hit || (hit.fraction === 0 && clear)
          || (!clear && Math.abs(hit.normal[1]) < 0.99 && v[1] > -BOUNCE_SPEED && this.skim(world, end))) {
        for (let i = 0; i < 3; i++) p[i] = end[i];
        break;
      }
      const n = hit.normal;
      const inward = Math.max(0, -(v[0] * n[0] + v[1] * n[1] + v[2] * n[2]));
      const travel = dt * hit.fraction;
      // A shallow cast can start slightly inside a triangle. Give the
      // next sweep room to slide without pushing off level ground.
      const clearance = hit.depth === undefined ? 0 : Math.max(0, hit.depth + 0.005);
      // A fast brush can have very little speed into the wall. Cancel
      // only that component, leaving the entire sideways stroke intact.
      const rebound = inward >= BOUNCE_SPEED ? RESTITUTION * inward : 0;
      if (rebound) this.bounceSpeed = Math.max(this.bounceSpeed, inward);
      for (let i = 0; i < 3; i++) {
        p[i] += v[i] * travel + clearance * n[i];
        v[i] += n[i] * (inward + rebound);
      }
      dt -= travel;
    }
  }

  /** Move in the camera's frame while the body banks into the new heading.
   * Lift is independent so looking down at a roof never costs altitude. */
  private fly(f: Flyer, c: Controls | null, drive: number, dt: number) {
    const p = this.seat, v = this.velocity;
    const lift = Number(!!c?.rise) - Number(!!c?.sink);
    const top = c?.shift ? FAST_SWIM : c?.walk ? SWIM_SPEED / 2 : SWIM_SPEED;
    const adjust = (speed: number, goal: number, accel: number, drag: number) => {
      if (!goal) {
        // A long buoyant coast, ending at a definite hover. Opposite
        // thrust can still brake hard when a roof comes up quickly.
        const coast = Math.abs(speed) * Math.exp(-drag * dt * drive) - 2.8 * dt * drive;
        return Math.sign(speed) * Math.max(0, coast);
      }
      if (speed * goal < 0) speed += clamp(-speed, accel * drive * dt);
      if (speed * goal < 0 || Math.abs(goal) < Math.abs(speed)) {
        const to = speed * goal < 0 ? 0 : goal;
        const next = speed + (to - speed) * ease(8, dt * drive);
        return Math.abs(next) < 0.09 ? 0 : next;
      }
      return speed + clamp(goal - speed, accel * drive * dt);
    };
    const [x, z] = c ? cameraMove(c) : [0, 0];
    const amount = Math.hypot(x, z);
    if (amount) {
      const dx = x / amount, dz = z / amount;
      const along = v[0] * dx + v[2] * dz;
      const speed = adjust(along, top * Math.min(1, amount), c?.shift ? FAST_ACCEL : ACCEL, 1.05);
      const slip = (v[0] * dz - v[2] * dx) * Math.exp(-6 * drive * dt);
      v[0] = speed * dx + slip * dz;
      v[2] = speed * dz - slip * dx;
    } else {
      // Preserve the line of the glide even as the head finishes turning.
      const flat = Math.hypot(v[0], v[2]);
      const coast = flat ? adjust(flat, 0, ACCEL, 1.05) / flat : 0;
      v[0] *= coast;
      v[2] *= coast;
    }
    v[1] = adjust(v[1], top * LIFT_RATIO * lift, LIFT_ACCEL, 1.85);
    this.move(f.world, dt);
    if (this.skimBase !== undefined && (v[1] > 0 || p[1] <= this.skimBase
        || fits(f.world, [p[0], this.skimBase, p[2]]))) this.skimBase = undefined;
    return amount ? Math.atan2(x, z) : null;
  }

  /** Start making room before a jumping rider reaches the paddle. */
  private boardingSide(f: Flyer) {
    const e = this.entry;
    if (e) return !e.catching && e.kind === 'flank' && e.phase < BOARD.apex ? e.side : 0;
    if (this.departure?.kind === 'hop' && Math.abs(Math.sin(this.departure.turn)) > 0.4) return this.departure.side;
    if (this.arriving || this.launch || (f.mode !== 'ground' && f.mode !== 'air')) return 0;
    const dx = f.pos[0] - this.seat[0], dy = f.pos[1] - this.seat[1], dz = f.pos[2] - this.seat[2];
    if (dy < -1.8 || dy > 0.45) return 0;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const side = dx * c - dz * s, along = dx * s + dz * c;
    if (Math.abs(along) > 1.35 || Math.abs(side) < 1) return 0;
    const closing = -Math.sign(side) * (f.vel[0] * c - f.vel[2] * s);
    // Allow one sweep of lead at up to a sprint, even on a short hop.
    const reach = 2.05 + 0.2 * Math.max(0, Math.min(f.sprintSpeed, closing));
    return Math.abs(side) < reach ? Math.sign(side) : 0;
  }

  /** The approach and the pilot feed the same yaw, roll, pitch and stroke
   * dynamics. Animate from the resulting motion, even against a wall. */
  step(f: Flyer, c: Controls, dt: number) {
    this.bounceSpeed = 0;
    if (dt <= 0) return;
    const riding = f.mode === 'mounted', p = this.seat, v = this.velocity;
    this.age += dt;
    this.bump *= Math.exp(-11 * dt);
    // Keep the push on its own clock while the suit starts to open.
    // For a short hop, hold the flippers clear through touchdown.
    if (this.departure) {
      this.departure.time += dt;
      const limit = this.departure.kind === 'hop' ? 1.1 : JUMP_OFF_TIME;
      if (!f.walrusJump || this.departure.time >= limit) this.departure = undefined;
    }
    if (this.launch && (f.mode === 'ground' || Math.hypot(p[0] - f.pos[0], p[2] - f.pos[2]) > REACH)) this.launch = false;
    for (let i = 0; i < 3; i++) this.previous[i] = p[i];
    const before = Math.hypot(...v);
    const arrival = this.arrival;
    const drive = !this.entry ? 1 : this.entry.catching ? smooth((this.entry.phase - 0.25) / 0.5)
      : smooth((this.entry.phase - BOARD.seat) / (1 - BOARD.seat));
    let turn = 0;
    if (arrival) {
      const { done, heading } = arrival.advance(f, p, v, dt);
      if (done) this.arrival = undefined;
      if (heading !== null) turn = clamp(wrap(heading - this.yaw) * 2.7, 1);
    } else if (riding || before > 0) {
      const heading = this.fly(f, riding ? c : null, drive, dt);
      // Start levelling before his nose reaches the requested direction.
      if (heading !== null) turn = clamp((wrap(heading - this.yaw) - 0.18 * this.yawRate) * 2.7, 1) * drive;
    }
    // Limit the angular rate, with a broader turning circle at full tilt.
    const rate = 2.04 - 0.81 * smooth(before / FAST_SWIM);
    this.steer += (turn - this.steer) * ease(11, dt);
    this.yawRate += (rate * this.steer - this.yawRate) * ease(7, dt);
    this.yaw += this.yawRate * dt;

    const flat = Math.hypot(v[0], v[2]), speed = Math.hypot(flat, v[1]);
    const forward = Math.sin(this.yaw) * v[0] + Math.cos(this.yaw) * v[2];
    const bank = -this.yawRate / rate * (0.22 + 0.41 * smooth(flat / 18));
    const incline = clamp(Math.atan2(v[1], flat + 4) / 0.71, 1);
    this.reverse += (smooth(-forward / 6) - this.reverse) * ease(6, dt);
    this.trim += (incline - this.trim) * ease(9, dt);
    // Load the shoulder she's actually on. The long body pitches less
    // than it rolls, and both lag her motion across the back.
    const load = this.brace;
    const dx = f.pos[0] - this.previous[0], dz = f.pos[2] - this.previous[2];
    const across = dx * Math.cos(this.yaw) - dz * Math.sin(this.yaw);
    const along = dx * Math.sin(this.yaw) + dz * Math.cos(this.yaw);
    this.pitch += (-0.68 * this.trim + load * clamp(0.06 * along, 0.065) - this.pitch) * ease(5, dt);
    // Keep the shoulder high enough for her to clear the paddle.
    const roll = this.entry?.kind === 'flipper' ? 0.048 : 0.13;
    // The first hip loads one shoulder before the other heel settles.
    // Carry the roll back through centre during the upward stroke.
    const rock = this.dip > 0 ? 1.5 * this.seatSide * this.dip * Math.cos(SEAT_FREQUENCY * (this.age - this.seatedAt)) : 0;
    this.bank += (bank - load * clamp(0.16 * across, roll) - rock - this.bank) * ease(6, dt);
    this.rudder += (this.yawRate / rate - this.rudder) * ease(4, dt);
    const side = this.boardingSide(f);
    this.foreFold += clamp(side - this.foreFold, dt / (side ? 0.18 : 0.32));
    const overTail = this.departure?.kind === 'hop' && Math.cos(this.departure.turn) < -0.55;
    this.tailFold += clamp(Number(overTail) - this.tailFold, dt / (overTail ? 0.3 : 0.4));
    this.braking += (smooth((before - speed) / (dt * 74)) - this.braking) * ease(9, dt);
    const pull = Math.min(1, speed / 48 + 0.24 * Math.abs(this.steer) + 0.18 * Math.abs(this.trim));
    this.effort += (pull - this.effort) * ease(4, dt);
    this.beat += (2.1 + 5.9 * this.effort) * dt;
  }

  carry(f: Flyer) {
    for (let i = 0; i < 3; i++) {
      f.vel[i] = this.velocity[i];
      f.pos[i] = this.seat[i];
    }
    f.yaw = this.yaw;
    const e = this.entry;
    if (!e) return;
    const { move } = e;
    e.previousPhase = e.phase;
    e.previousTurn = e.turn;
    const t = e.phase = Math.min(1, move.start + f.modeTime / move.duration);
    if (e.previousPhase < move.seat && t >= move.seat) {
      this.seatedAt = this.age - (t - move.seat) * move.duration;
      this.seatSpeed = move.seatSpeed;
      this.seatSide = e.side;
    }
    if (t === 1) { this.entry = undefined; return; }
    const path = move.path(t);
    const align = this.follow;
    // Once the boot leaves the roof, meet the moving handhold. Both
    // position and velocity match the swimmer by the time she grips.
    let yaw = this.yaw;
    if (e.takeoff && align < 1) {
      yaw += (1 - align) * wrap(e.takeoff.yaw - this.yaw);
      for (let i = 0; i < 3; i++) f.pos[i] += (1 - align) * (e.takeoff.seat[i] - this.seat[i]);
    }
    let x = path[0] * e.side / 100, y = path[1] / 100, z = path[2] / 100;
    const face = e.floor === undefined ? align : smooth(t / BOARD.grip);
    e.turn = e.side * move.turn(t) + (1 - face) * e.yawOffset + (yaw - this.yaw);
    f.yaw += e.turn;
    if (move.contact[2] < -RIDER_Z * 100) {
      // Let a hold aft of the shoulders follow the swimming stroke.
      const hold = align * tailSway(move.contact[2] / 100 + RIDER_Z) * (1 - smooth((t - BOARD.release) / 0.16));
      x += TAIL_SWEEP * this.sweep * hold;
      y += TAIL_KICK * this.kick * hold;
    }
    const roll = align * this.bank, pitch = align * this.nod;
    const up = x * Math.sin(roll) + y * Math.cos(roll);
    x = x * Math.cos(roll) - y * Math.sin(roll);
    y = up * Math.cos(pitch) - z * Math.sin(pitch);
    z = up * Math.sin(pitch) + z * Math.cos(pitch);
    f.pos[0] += x * Math.cos(yaw) + z * Math.sin(yaw);
    f.pos[1] += y;
    f.pos[2] += z * Math.cos(yaw) - x * Math.sin(yaw);
  }
}
