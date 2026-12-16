import type { Controls, Flyer } from './flight';
import { cameraMove } from './input';
import { BOARDING, JUMP_OFF_TIME, type Boarding, type Dismount } from './mounting';
import { GRAVITY } from '../../monet/src/locomotion';
import { BODY_RADIUS, clearFlight, roomToLand } from './landingGuide';
import { fits, SKIM_HEIGHT, swimHit, SwimIn } from './walrusApproach';
import { floorBelow, hitBlock, type Vec3, type World } from './world';

// The origin is Fey's seated hip, just behind the shoulders.
const CROWN_RISE = 0.10;
export const RIDER_Z = 0.39, RIDER_DROP = 0.20 - CROWN_RISE;
const REACH = 4.2, BACK = 0.12;
const CATCH_WIDTH = 1.68, CATCH_LENGTH = 2.36; // half axes, in metres
const GRAB_WIDTH = 1.46, GRAB_LENGTH = 2.24; // body plus a jumping rider's reach
export const SWIM_SPEED = 32, FAST_SWIM = 68;
const KEEP_NEAR = 60;
const ACCEL = 12, FAST_ACCEL = 17;
const JUMP_SECTORS = ['leap', 'reach', 'side', 'twist', 'back'] as const;
const HOP_LIFT = 2.65, MAX_HOP_DROP = 2.55, MAX_HOP_SPEED = 2, MAX_HOP_TURN = 0.8;
const LIFT_RATIO = 0.8, LIFT_ACCEL = 24;
const BOUNCE_SPEED = 4, RESTITUTION = 0.82;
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
  private compression = 0;
  entry?: {
    kind: Boarding; side: number; adjust: Vec3; start: number; phase: number; turn: number;
    yawOffset: number; flying: boolean; impact: number; duration: number; floor?: number;
  };
  departure?: { kind: Dismount; side: number; turn: number; from: Vec3; time: number };

  get cruising() {
    return !this.entry && (Math.hypot(this.velocity[0], this.velocity[2]) > 0.25 || Math.abs(this.yawRate) > 0.03);
  }
  get catching() { return this.entry?.flying || this.entry?.kind === 'landing'; }
  get arriving() { return !!this.arrival; }

  leftBehind(f: Flyer, inView: (seat: Vec3) => boolean) {
    return f.mode !== 'mounted' && !this.arriving && distance(this.seat, f.pos) > KEEP_NEAR && !inView(this.seat);
  }

  get seatContact() { return this.entry ? BOARDING[this.entry.kind].seat : 1; }

  // Her feet are still on the roof at the start. Bring both the hip path
  // and the posed skeleton into the moving frame by the first handhold.
  get follow() {
    const e = this.entry;
    if (!e) return 1;
    const from = e.kind === 'flank' ? 0.2 : e.start;
    return smooth((e.phase - from) / Math.max(0.1, BOARDING[e.kind].grip - from));
  }

  // He takes her weight on the catch, then levels out as she moves
  // inboard. A partial climb can join after the first handhold.
  get brace() {
    const e = this.entry;
    if (!e) return 0;
    const { grip, seat } = BOARDING[e.kind];
    const since = (e.phase - Math.max(grip, e.start)) * e.duration;
    return smooth(since / 0.19) * smooth((seat - e.phase) * e.duration / 0.32);
  }

  // The second compression follows her hips. His recovery runs on his
  // own clock, so even a fast vault leaves a slow settling stroke.
  get dip() {
    const t = this.age - this.seatedAt;
    if (t >= 0.79) return 0;
    return this.compression * (smooth(t / 0.16) - 1.12 * smooth((t - 0.16) / 0.35)
      + 0.12 * smooth((t - 0.51) / 0.28));
  }
  get heave() { return 0.064 * Math.sin(this.beat) - 0.046 * this.brace - this.dip - this.bump; }
  get nod() { return this.pitch + 0.032 * Math.sin(this.beat - 0.8) + this.dip * 0.32; }
  // The moving hide and the cloth resting on it follow the same stroke.
  get sweep() { return (0.15 + 0.58 * this.effort) * Math.sin(this.beat - 0.8) + 0.89 * this.rudder; }
  get kick() {
    const swim = (0.21 + 0.57 * this.effort) * Math.sin(2 * this.beat - 1.5) + 0.75 * this.trim;
    const e = this.entry;
    if (e?.kind !== 'rear') return swim;
    // Offer the tail, yield under both hands, then help the first pull.
    const t = e.phase;
    const offer = 0.4 - 0.84 * smooth((t - 0.19) / 0.09) + 0.87 * smooth((t - 0.28) / 0.13);
    return swim + (offer - swim) * smooth((t - e.start) / 0.1) * (1 - smooth((t - 0.41) / 0.18));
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

  private underStart(f: Flyer, at: Vec3) {
    // The full hang takes her hips almost three metres below the seat.
    // Over a low roof, catch the flipper on its way back up.
    const clearance = this.seat[1] - floorBelow(f.world, ...at);
    if (clearance < 3.7) return 0.39;
    return 0.31 * smooth((at[1] - this.seat[1] + 2.76) / 0.8);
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
    const start = this.underStart(f, at);
    for (const side of [near, -near]) {
      let from = at;
      // Sweep the curved route through the hang, swing and knee plant.
      for (const phase of [0.225, 0.36, 0.415, 0.465, 0.565, 0.66, 0.81, 1]) {
        if (phase <= start) continue;
        const [out, up, along] = BOARDING.under.path(phase);
        const to: Vec3 = [this.seat[0] + (side * out * c + along * s) / 100,
          this.seat[1] + up / 100, this.seat[2] + (along * c - side * out * s) / 100];
        if (!clearFlight(f.world, from, to)) break;
        if (phase === 1) return side;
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
   * or on the way down. Sweep in the walrus's frame and start the climb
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

  /** Sweep the relative motion through a band above the back. Clip the
   * time interval by height before finding the closest point in the
   * oval, so a low glide and a vertical drop use the same catch. */
  landed(f: Flyer, height: number) {
    if (this.launch) return false;
    const flying = f.mode === 'flying';
    const high = height + this.heave + (flying ? 0.28 : 0.18);
    const y = f.prevPos[1] - this.previous[1], dy = f.pos[1] - this.seat[1] - y;
    // A level pass can meet the hide itself. When he's coming down
    // from above, let him get underneath her before folding the suit.
    const low = this.arriving && dy > 0 ? 0.36 : flying ? -BACK : 0.24;
    if (y < low || y + dy > high || (!this.arriving && dy > 0.001)) return false;
    const enter = y > high ? (high - y) / dy : 0;
    const exit = y + dy < low ? (low - y) / dy : 1;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const x = f.prevPos[0] - this.previous[0], z = f.prevPos[2] - this.previous[2];
    const dx = f.pos[0] - this.seat[0] - x, dz = f.pos[2] - this.seat[2] - z;
    // Include the roots of the flippers, the crown and the tail stock.
    const side = (x * c - z * s) / CATCH_WIDTH, along = (x * s + z * c + RIDER_Z) / CATCH_LENGTH;
    const across = (dx * c - dz * s) / CATCH_WIDTH, forward = (dx * s + dz * c) / CATCH_LENGTH;
    const closest = -(side * across + along * forward) / Math.max(1e-10, across ** 2 + forward ** 2);
    const t = Math.max(enter, Math.min(exit, closest));
    return (side + t * across) ** 2 + (along + t * forward) ** 2 <= 1 && clearFlight(f.world, f.pos, this.seat);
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
    let kind: Boarding, side = x < -0.01 ? -1 : 1;
    if (under) {
      kind = 'under';
      side = under;
    } else if (flying) {
      // Blend the point of contact with the direction of travel. This
      // distinguishes a cross-body pass from overtaking a moving back.
      const flat = Math.max(1, Math.hypot(f.vel[0], f.vel[2]));
      const across = (f.vel[0] * c - f.vel[2] * s) / flat;
      const ahead = (f.vel[0] * s + f.vel[2] * c) / flat;
      const lateral = x - 1.45 * across, longitudinal = z - 1.45 * ahead;
      kind = Math.abs(lateral) > Math.max(0.62, 0.78 * Math.abs(longitudinal)) ? 'swing'
        : longitudinal > 0.65 ? 'pivot' : 'glide';
      side = lateral < 0 ? -1 : 1;
      const keep = Math.min(0.82, FAST_SWIM / flat);
      this.velocity[0] = f.vel[0] * keep;
      this.velocity[2] = f.vel[2] * keep;
    } else {
      const flank = Math.abs(x) > Math.abs(z) * 0.85;
      kind = !jumping && (f.mode === 'air' || y >= 0) ? 'landing'
        : flank ? (jumping ? 'clamber' : 'flank') : z > 0 ? 'front' : 'rear';
    }
    // A low jump still catches the tail. Higher approaches start partway
    // up the rump so she doesn't dive down to reach a lower handhold.
    const height = smooth((y + 0.86) / 1.22);
    const start = under ? this.underStart(f, f.pos)
      : !jumping ? 0 : kind === 'rear' ? 0.1 + 0.42 * height
      : (kind === 'front' ? 0.35 : 0.01) + height * 0.13;
    const move = BOARDING[kind], origin = move.path(start);
    const adjust: Vec3 = [x * side - origin[0] / 100, y - origin[1] / 100, z - origin[2] / 100];
    const turn = side * move.turn(start);
    // Face the shoulder when he stops off to one side.
    const yawOffset = kind === 'flank' ? side * Math.atan2(-adjust[2], Math.max(0.5, x * side - 0.94))
      : kind === 'front' && !jumping ? wrap(Math.atan2(1.1 * side - x, 1.96 - z) - turn)
      : flying || jumping || under ? wrap(f.yaw - this.yaw - turn) : 0;
    const duration = move.duration * (kind === 'rear' && start ? 0.76 : flying ? 1 - 0.19 * impact : 1);
    const floor = f.mode === 'ground' ? f.pos[1] - f.hip : undefined;
    this.entry = { kind, side, adjust, start, phase: start, turn, yawOffset, flying, impact, duration, floor };
    this.velocity[1] = 0;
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
    if (e) return !this.catching && e.kind !== 'rear' && e.kind !== 'under' && e.phase < 0.66 ? e.side : 0;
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
    const drive = !this.entry ? 1 : this.catching ? smooth((this.entry.phase - 0.25) / 0.5)
      : smooth((this.entry.phase - 0.85) / 0.15);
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
    // During the hoist the web itself yields. Keep the shoulder high
    // enough to swing her clear of his belly.
    const roll = this.entry?.kind === 'under' ? 0.048 : 0.13;
    this.bank += (bank - load * clamp(0.16 * across, roll) - this.bank) * ease(6, dt);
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
    const move = BOARDING[e.kind];
    const rear = e.kind === 'rear';
    const previous = e.phase;
    const t = e.phase = Math.min(1, e.start + f.modeTime / e.duration);
    if (previous < move.seat && t >= move.seat) {
      this.seatedAt = this.age - (t - move.seat) * e.duration;
      this.compression = this.catching ? 0.085 + 0.065 * e.impact : 0.059;
    }
    if (t === 1) { this.entry = undefined; return; }
    // Start at the actual approach point. By the first hand plant every
    // rider is following the authored arc relative to the moving animal.
    const path = move.path(t);
    const approach = e.kind === 'under' ? 0.15 : rear && e.start ? 0.12 : e.kind === 'front' ? (e.start ? 0.2 : 0.31) : 0;
    const align = this.follow;
    const blend = 1 - (approach ? smooth((t - e.start) / approach) : align);
    const lift = e.adjust[1] < 0 && this.catching ? 1 - smooth(t / 0.16) : blend;
    let x = (path[0] / 100 + blend * e.adjust[0]) * e.side, z = path[2] / 100 + blend * e.adjust[2];
    let y = path[1] / 100 + lift * e.adjust[1];
    if (e.kind === 'front' && e.start) {
      // A head-on jump joins the shoulder climb from in front of the
      // tusks. Swing outside the nearer tusk before moving down the neck.
      const arc = smooth(-e.adjust[0]) * Math.sin(Math.PI * blend);
      x += e.side * 0.34 * arc;
      z += 0.56 * arc;
    }
    const face = e.kind === 'front' && !e.start ? 1 - smooth((t - 0.11) / 0.25) : blend;
    e.turn = e.side * move.turn(t) + face * e.yawOffset;
    f.yaw += e.turn;
    if (rear) {
      // Follow the bend at the loaded hand as her weight moves up the spine.
      const hold = -1.81 + 1.68 * smooth((t - 0.33) / 0.41);
      const follow = (1 - blend) * tailSway(hold + RIDER_Z);
      x += TAIL_SWEEP * this.sweep * follow;
      y += TAIL_KICK * this.kick * follow;
      // Her hands stay on the tail until the last pull over the higher crown.
      y -= CROWN_RISE * (1 - blend) * (1 - smooth((t - 0.64) / 0.12));
    }
    const roll = align * this.bank, pitch = align * this.nod;
    const up = x * Math.sin(roll) + y * Math.cos(roll);
    x = x * Math.cos(roll) - y * Math.sin(roll);
    y = up * Math.cos(pitch) - z * Math.sin(pitch);
    z = up * Math.sin(pitch) + z * Math.cos(pitch);
    f.pos[0] += x * Math.cos(this.yaw) + z * Math.sin(this.yaw);
    f.pos[1] += y;
    f.pos[2] += z * Math.cos(this.yaw) - x * Math.sin(this.yaw);
  }
}
