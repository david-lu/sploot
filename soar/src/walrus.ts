import type { Controls, Flyer } from './flight';
import { cameraMove } from './input';
import { BOARDING, JUMP_OFF_TIME, type Boarding, type Dismount } from './mounting';
import { BODY_RADIUS, clearFlight } from './landingGuide';
import { fits, SwimIn } from './walrusApproach';
import { hitBlock, type Vec3, type World } from './world';

// The origin is Fey's seated hip, just behind the shoulders.
export const RIDER_Z = 0.39, RIDER_DROP = 0.20;
const REACH = 4.2, BACK = 0.12;
const CATCH_WIDTH = 1.68, CATCH_LENGTH = 2.36; // half axes, in metres
export const SWIM_SPEED = 32, FAST_SWIM = 68;
const KEEP_NEAR = 60;
const ACCEL = 12, FAST_ACCEL = 17;
const JUMP_SECTORS = ['leap', 'reach', 'side', 'twist', 'back'] as const;
const LIFT_RATIO = 0.8, LIFT_ACCEL = 24;
const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));
const smooth = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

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
  private bump = 0;
  private arrival?: SwimIn;
  private launch = false;
  entry?: {
    kind: Boarding; side: number; adjust: Vec3; phase: number; turn: number;
    yawOffset: number; flying: boolean; impact: number;
  };
  departure?: { kind: Dismount; side: number; height: number };

  get cruising() {
    return !this.entry && (Math.hypot(this.velocity[0], this.velocity[2]) > 0.25 || Math.abs(this.yawRate) > 0.03);
  }
  get catching() { return this.entry?.flying || this.entry?.kind === 'landing'; }
  get arriving() { return !!this.arrival; }

  leftBehind(f: Flyer, inView: (seat: Vec3) => boolean) {
    return f.mode !== 'mounted' && !this.arriving && distance(this.seat, f.pos) > KEEP_NEAR && !inView(this.seat);
  }

  get dip() {
    if (!this.entry) return 0;
    const contact = this.entry.flying ? 0.48 : this.catching ? 0.36 : 0.8;
    const t = (this.entry.phase - contact) / (1 - contact);
    const depth = this.catching ? 0.19 + 0.09 * this.entry.impact : 0.09;
    return t <= 0 ? 0 : depth * Math.sin(2 * Math.PI * t) * (1 - t);
  }
  get heave() { return 0.064 * Math.sin(this.beat) - this.dip - this.bump; }
  get nod() { return this.pitch + 0.032 * Math.sin(this.beat - 0.8) + this.dip * 0.54; }
  // The moving hide and the cloth resting on it follow the same stroke.
  get sweep() { return (0.15 + 0.58 * this.effort) * Math.sin(this.beat - 0.8) + 0.89 * this.rudder; }
  get kick() { return (0.21 + 0.57 * this.effort) * Math.sin(2 * this.beat - 1.5) + 0.75 * this.trim; }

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

  board(f: Flyer) {
    this.arrival = undefined;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const dx = f.pos[0] - this.seat[0], dz = f.pos[2] - this.seat[2], y = f.pos[1] - this.seat[1];
    const x = dx * c - dz * s, z = dx * s + dz * c;
    const flying = f.mode === 'flying';
    const impact = flying ? smooth((Math.hypot(...f.vel) - 8) / 66) : 0;
    let kind: Boarding, side = x < -0.01 ? -1 : 1;
    if (flying) {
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
      kind = f.mode === 'air' || y >= 0 ? 'landing'
        : Math.abs(x) > Math.abs(z) * 0.85 ? 'flank' : z > 0 ? 'front' : 'rear';
    }
    const move = BOARDING[kind], start = move.path(0);
    const adjust: Vec3 = [x * side - start[0] / 100, y - start[1] / 100, z - start[2] / 100];
    const turn = side * move.turn(0);
    const yawOffset = flying ? wrap(f.yaw - this.yaw - turn) : 0;
    this.entry = { kind, side, adjust, phase: 0, turn, yawOffset, flying, impact };
    this.velocity[1] = 0;
  }

  leave() {
    this.entry = undefined;
    this.launch = true;
  }

  jumpOff(f: Flyer, c: Controls) {
    // Jump where the player points, choosing the pose relative to the moving back.
    const angle = c.moveForward || c.moveRight ? Math.atan2(...cameraMove(c)) : this.yaw;
    // Only the pose snaps to an octant. Preserve the exact stick direction
    // and lock the leading side for the whole push, even if the view turns.
    const turn = wrap(angle - this.yaw);
    const kind = JUMP_SECTORS[Math.round(Math.abs(turn) * 4 / Math.PI)];
    const side = turn < 0 ? -1 : 1;
    const kick = kind === 'leap' && Math.hypot(f.vel[0], f.vel[2]) > 5 ? 1.4 : 5.5;
    this.departure = { kind, side, height: this.seat[1] };
    f.vel[0] += kick * Math.sin(angle);
    f.vel[2] += kick * Math.cos(angle);
    f.vel[1] = Math.max(0, f.vel[1]) + 5.8;
    // A backward spring keeps her facing the animal. On a vault she
    // turns into the jump, including any speed inherited from the ride.
    if (kind !== 'back' && Math.hypot(f.vel[0], f.vel[2]) > 0.5) f.yaw = Math.atan2(f.vel[0], f.vel[2]);
  }

  /** Float over a parapet or a raised roof seam without cancelling
   * the whole stroke. A wall or a low ceiling still blocks the move. */
  private skim(world: World, axis: number) {
    const p = this.seat, [x, y, z] = p;
    if (hitBlock(world, x, y + 0.43, z, 0.38)) return false;
    const prevX = axis === 0 ? this.previous[0] : x;
    const prevZ = axis === 2 ? this.previous[2] : z;
    for (let dy = 0.09; dy <= 0.74 - this.bump; dy += 0.09) {
      if (hitBlock(world, prevX, y + dy + 0.43, prevZ, 0.38)) break;
      if (!fits(world, [x, y + dy, z])) continue;
      p[1] += dy;
      this.bump += dy;
      return true;
    }
    return false;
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
    for (let i = 0; i < 3; i++) {
      if (Math.abs(v[i]) < 0.005) { v[i] = 0; continue; }
      const start = p[i];
      p[i] += v[i] * dt;
      if (!fits(f.world, p) && !(i !== 1 && this.skim(f.world, i))) {
        p[i] = start;
        v[i] = 0;
      }
    }
    return amount ? Math.atan2(x, z) : null;
  }

  /** The approach and the pilot feed the same yaw, roll, pitch and stroke
   * dynamics. Animate from the resulting motion, even against a wall. */
  step(f: Flyer, c: Controls, dt: number) {
    if (dt <= 0) return;
    const riding = f.mode === 'mounted', p = this.seat, v = this.velocity;
    this.age += dt;
    this.bump *= Math.exp(-11 * dt);
    if (this.departure && (f.mode !== 'air' || f.modeTime >= JUMP_OFF_TIME)) this.departure = undefined;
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
    this.pitch += (-0.68 * this.trim - this.pitch) * ease(5, dt);
    this.bank += (bank - this.bank) * ease(6, dt);
    this.rudder += (this.yawRate / rate - this.rudder) * ease(4, dt);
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
    const duration = move.duration * (1 - 0.19 * e.impact);
    const t = e.phase = Math.min(1, f.modeTime / duration);
    if (t === 1) { this.entry = undefined; return; }
    // Start at the actual approach point. By the first hand plant every
    // rider is following the authored arc relative to the moving animal.
    const path = move.path(t);
    const close = e.kind === 'flank' && e.adjust[0] < -0.4;
    const blend = 1 - smooth(t / (close ? 0.235 : e.flying ? 0.37 : this.catching ? 0.28 : 0.31));
    const lift = e.adjust[1] < 0 && this.catching ? 1 - smooth(t / 0.16) : blend;
    let x = (path[0] / 100 + blend * e.adjust[0]) * e.side, z = path[2] / 100 + blend * e.adjust[2];
    let y = path[1] / 100 + lift * e.adjust[1];
    e.turn = e.side * move.turn(t) + blend * e.yawOffset;
    f.yaw += e.turn;
    // Follow the same roll and pitch as the animated back by the first
    // palm plant, without rotating the incoming position on contact.
    if (this.catching) {
      const align = smooth(t / 0.28), roll = align * this.bank, pitch = align * this.nod;
      const up = x * Math.sin(roll) + y * Math.cos(roll);
      x = x * Math.cos(roll) - y * Math.sin(roll);
      y = up * Math.cos(pitch) - z * Math.sin(pitch);
      z = up * Math.sin(pitch) + z * Math.cos(pitch);
    }
    f.pos[0] += x * Math.cos(this.yaw) + z * Math.sin(this.yaw);
    f.pos[1] += y;
    f.pos[2] += z * Math.cos(this.yaw) - x * Math.sin(this.yaw);
  }
}
