import type { Controls, Flyer } from './flight';
import { BOARDING, JUMP_OFF_TIME, type Boarding, type Dismount } from './mounting';
import { BODY_RADIUS, clearFlight } from './landingGuide';
import { hitBlock, type Vec3, type World } from './world';

// The origin is Nessa's seated hip, just behind the shoulders.
export const RIDER_Z = 0.39, RIDER_DROP = 0.20;
const HOVER = 2.32 - RIDER_DROP, REACH = 4.2, BACK = 0.12;
export const SWIM_SPEED = 32, FAST_SWIM = 68;
const KEEP_NEAR = 60;
const RADIUS = 0.94, ACCEL = 12, FAST_ACCEL = 17, REVERSE = 13;
const LIFT_RATIO = 0.8, LIFT_ACCEL = 24;
const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));
const smooth = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// A curved approach. In flight the curve travels with Nessa so she can
// still steer while he swims in from the edge of the picture.
interface Approach {
  start: Vec3; via: Vec3; end: Vec3; from: Vec3;
  duration: number; air: boolean;
}
function along(a: Approach, time: number): Vec3 {
  const t = time * (1.35 + time * (0.3 - 0.65 * time)), u = 1 - t;
  const axis = (i: number) => u * u * a.start[i] + 2 * t * u * a.via[i] + t * t * a.end[i];
  return [axis(0), axis(1), axis(2)];
}

// A round belly, centred under the rider. Turning in place, sweeping a
// flipper or nodding the tusks never changes clearance around a corner.
function fits(w: World, [x, y, z]: Vec3) {
  return y >= (w.bottom ?? 0) + HOVER && !hitBlock(w, x, y - 1.02, z, RADIUS)
    && !hitBlock(w, x, y + 0.43, z, 0.38);
}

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
  private arrival?: Approach;
  private launch = false;
  entry?: { kind: Boarding; side: number; adjust: Vec3; phase: number; turn: number };
  departure?: { kind: Dismount; side: number; push: Vec3 };

  get cruising() {
    return !this.entry && (Math.hypot(this.velocity[0], this.velocity[2]) > 0.25 || Math.abs(this.yawRate) > 0.03);
  }
  get arriving() { return !!this.arrival; }

  leftBehind(f: Flyer, inView: (seat: Vec3) => boolean) {
    return f.mode !== 'mounted' && !this.arriving && distance(this.seat, f.pos) > KEEP_NEAR && !inView(this.seat);
  }

  get dip() {
    if (!this.entry) return 0;
    const land = this.entry.kind === 'landing';
    const t = (this.entry.phase - (land ? 0.18 : 0.8)) / (land ? 0.82 : 0.2);
    return t <= 0 ? 0 : (land ? 0.19 : 0.09) * Math.sin(2 * Math.PI * t) * (1 - t);
  }
  get heave() { return 0.064 * Math.sin(this.beat) - this.dip - this.bump; }
  get nod() { return this.pitch + 0.032 * Math.sin(this.beat - 0.8) + this.dip * 0.54; }

  private constructor(public seat: Vec3, public yaw: number, readonly velocity: Vec3 = [0, 0, 0]) {
    this.previous = [...seat];
  }

  static summon(f: Flyer, heading: number, inView?: (seat: Vec3) => boolean) {
    const old = f.walrus;
    const [x, y, z] = f.pos, [vx, vy, vz] = f.vel;
    const air = f.mode !== 'ground' && f.altitude > HOVER + 1;
    const floor = y - Math.min(f.hip, f.altitude);
    const angle = air && Math.hypot(vx, vz) > 1 ? Math.atan2(vx, vz) : heading;
    const s = Math.sin(angle), c = Math.cos(angle);
    const offset = (side: number, up: number, ahead: number): Vec3 =>
      [x + c * side + s * ahead, y + up, z - s * side + c * ahead];

    // If she can see him turn around, start from his actual position.
    // Otherwise swim in from behind the edge of the camera's frustum.
    const recall = old && (inView?.(old.seat) ?? true);
    for (const lane of [-0.32, 0.32, -0.96, 0.96, -1.6, 1.6, Math.PI]) {
      const side = Math.sign(lane);
      const end = air ? offset(0, -0.5, 0)
        : offset(Math.sin(lane) * 3.15, floor + HOVER - y, Math.cos(lane) * 3.15);
      if (!fits(f.world, end) || !clearFlight(f.world, f.pos, end)) continue;
      for (const height of [0, 6, 16]) {
        const start: Vec3 = recall ? [...old.seat] : offset(side * (air ? 11 : 15),
          air ? -5 + height : 4 + height, -7 - height);
        if (!recall && inView?.(start)) continue;
        const span = distance(start, end);
        const via = air ? offset(side * 2.4, -3.5, 4.8)
          : offset(side * 5.4, 2.3 + height, 7.4 * Math.cos(lane));
        if (recall) {
          for (const i of [0, 2]) via[i] = (end[i] + start[i]) / 2;
          via[1] = Math.max(start[1], end[1]) + height + Math.min(1, span * 0.12);
        }
        const duration = air ? Math.max(0.6, Math.min(1.88, (f.altitude - 3) / Math.max(1, -vy + 6)))
          : Math.max(1.12, Math.min(6, 0.6 + span / 7.8));
        const route = { start, via, end, from: [...f.pos] as Vec3, duration, air };
        const yaw = recall ? old.yaw : Math.atan2(via[0] - start[0] + (air ? vx * 0.25 : 0), via[2] - start[2] + (air ? vz * 0.25 : 0));
        if (!fits(f.world, start)) continue;
        // Try another side or come over the roof if this lane is blocked.
        // In the air we check the moving path as we swim it.
        if (!air) {
          let clear = true;
          const n = Math.ceil((distance(start, via) + distance(via, end)) * 4);
          for (let i = 1; i <= n; i++) {
            if (!fits(f.world, along(route, i / n))) { clear = false; break; }
          }
          if (!clear) continue;
        }
        const w = new Walrus([...start], yaw);
        w.arrival = route;
        w.beat = recall ? old.beat : 0;
        w.effort = recall ? old.effort : 1;
        return w;
      }
    }
    return null;
  }

  private approach(f: Flyer, route: Approach, dt: number) {
    const t = Math.min(1, this.age / route.duration), target = along(route, t);
    // Look into the bend, including the last slow arc as he pulls up.
    const ahead = along(route, Math.min(1, t + 0.24 / route.duration));
    let dx = ahead[0] - target[0], dz = ahead[2] - target[2];
    if (route.air) {
      const lead = Math.min(0.24, Math.max(0, route.duration - this.age));
      dx += f.vel[0] * lead;
      dz += f.vel[2] * lead;
      for (let i = 0; i < 3; i++) target[i] += f.pos[i] + f.vel[i] * dt - route.from[i];
    }
    const v = this.velocity, p = this.seat;
    for (let i = 0; i < 3; i++) v[i] = (target[i] - p[i]) / dt;
    if (t === 1) {
      this.arrival = undefined;
      if (!route.air) v.fill(0);
    }
    if (!fits(f.world, target)) {
      this.arrival = undefined;
      v.fill(0);
      return 0;
    }
    for (let i = 0; i < 3; i++) p[i] = target[i];
    return Math.hypot(dx, dz) < 0.005 ? 0 : clamp(wrap(Math.atan2(dx, dz) - this.yaw) * 2.7, 1);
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
    if (p[1] - f.hip >= y - BACK || p[1] - f.hip + f.height < y - 2) return;
    // Leave space for a standing approach at both ends, especially
    // behind the webbed feet. This only affects Nessa on foot.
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

  /** Intersect the whole relative step with the oval back. A fast glide
   * can cross it in one tick. Never catch her from underneath. */
  landed(f: Flyer, height: number) {
    // Meet her soles as the back rises. Leave a little room for her to
    // fold her knees on a feet-first landing before her full weight settles.
    if (f.mode === 'air') height += this.heave + 0.115;
    const before = f.prevPos[1] - this.previous[1] - height + BACK;
    const after = f.pos[1] - this.seat[1] - height + BACK;
    if (this.launch || before < 0 || after > 0 || before <= after) return false;
    const t = before / (before - after);
    const offset = (i: number) => (f.prevPos[i] - this.previous[i]) * (1 - t) + (f.pos[i] - this.seat[i]) * t;
    const dx = offset(0), dz = offset(2), s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    return ((dx * c - dz * s) / 1.1) ** 2 + ((dx * s + dz * c + RIDER_Z) / 1.26) ** 2 <= 1
      && clearFlight(f.world, f.pos, this.seat);
  }

  board(f: Flyer) {
    this.arrival = undefined;
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    const dx = f.pos[0] - this.seat[0], dz = f.pos[2] - this.seat[2], y = f.pos[1] - this.seat[1];
    const x = dx * c - dz * s, z = dx * s + dz * c;
    const kind = y >= 0 || f.mode === 'flying' ? 'landing'
      : Math.abs(x) > Math.abs(z) * 0.85 ? 'flank' : z > 0 ? 'front' : 'rear';
    const side = x < -0.01 ? -1 : 1;
    const start = BOARDING[kind].path(0);
    const adjust: Vec3 = [x * side - start[0] / 100, y - start[1] / 100, z - start[2] / 100];
    this.entry = { kind, side, adjust, phase: 0, turn: side * BOARDING[kind].turn(0) };
    // Carry some momentum through a wingsuit landing, even on a waiting mount.
    if (f.mode === 'flying') {
      const keep = Math.min(0.82, FAST_SWIM / Math.max(1, Math.hypot(f.vel[0], f.vel[2])));
      this.velocity[0] = f.vel[0] * keep;
      this.velocity[2] = f.vel[2] * keep;
    }
    this.velocity[1] = 0;
  }

  leave() {
    this.entry = undefined;
    this.launch = true;
  }

  jumpOff(f: Flyer, c: Controls) {
    const kind = Math.abs(c.moveRight) > 0.35 ? 'side' : c.moveForward < 0 ? 'back' : 'leap';
    const side = c.moveRight > 0 ? -1 : 1;
    const angle = this.yaw + (kind === 'side' ? side * Math.PI / 2 : kind === 'back' ? Math.PI : 0);
    const kick = kind === 'leap' && Math.hypot(f.vel[0], f.vel[2]) > 5 ? 1.4 : 5.5;
    const push: Vec3 = [kick * Math.sin(angle), 5.8, kick * Math.cos(angle)];
    this.departure = { kind, side, push };
    f.vel[0] += push[0];
    f.vel[2] += push[2];
    f.vel[1] = Math.max(0, f.vel[1]) + push[1];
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

  /** Signed thrust along his own heading. Reverse through a stop, with
   * independent lift and no gravity or residual sink when hovering. */
  private fly(f: Flyer, c: Controls | null, drive: number, dt: number) {
    const p = this.seat, v = this.velocity;
    const forward = clamp(c?.moveForward ?? 0, 1);
    const lift = Number(!!c?.rise) - Number(!!c?.sink) || (c?.swimLift ?? 0);
    const top = c?.shift ? FAST_SWIM : SWIM_SPEED;
    const thrust = (forward < 0 ? REVERSE : top) * forward;
    const adjust = (speed: number, goal: number, accel: number, drag: number) => {
      if (!goal) {
        // A long buoyant coast, ending at a definite hover. Opposite
        // thrust can still brake hard when a roof comes up quickly.
        const coast = Math.abs(speed) * Math.exp(-drag * dt * drive) - 2.8 * dt * drive;
        return Math.sign(speed) * Math.max(0, coast);
      }
      if (speed * goal < 0 || Math.abs(goal) < Math.abs(speed)) {
        const to = speed * goal < 0 ? 0 : goal;
        const next = speed + (to - speed) * ease(8, dt * drive);
        return Math.abs(next) < 0.09 ? 0 : next;
      }
      return speed + clamp(goal - speed, accel * drive * dt);
    };
    const s = Math.sin(this.yaw), co = Math.cos(this.yaw);
    const along = v[0] * s + v[2] * co, across = v[0] * co - v[2] * s;
    const speed = adjust(along, thrust, c?.shift ? FAST_ACCEL : ACCEL, 1.05);
    // Keep a little slip through broad turns. The same damping lets us
    // glide along a wall without sticking to the contact point.
    const slip = across * Math.exp(-10 * drive * dt);
    v[0] = speed * s + slip * co;
    v[2] = speed * co - slip * s;
    // Opposite lift pushes through the last bit of vertical momentum.
    // Letting go still gives him the full coast into a hover.
    if (v[1] * lift < 0) v[1] += clamp(-v[1], LIFT_ACCEL * drive * dt);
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
    const drive = !this.entry ? 1 : this.entry.kind === 'landing' ? smooth((this.entry.phase - 0.25) / 0.5)
      : smooth((this.entry.phase - 0.85) / 0.15);
    const turn = arrival ? this.approach(f, arrival, dt) : riding ? -c.moveRight * drive : 0;
    // Limit the angular rate, with a broader turning circle at full tilt.
    const rate = 2.04 - 0.81 * smooth(before / FAST_SWIM);
    this.steer += (turn - this.steer) * ease(11, dt);
    this.yawRate += (rate * this.steer - this.yawRate) * ease(7, dt);
    this.yaw += this.yawRate * dt;
    if (!arrival && (riding || before > 0)) this.fly(f, riding ? c : null, drive, dt);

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
    const t = e.phase = Math.min(1, f.modeTime / move.duration);
    if (t === 1) { this.entry = undefined; return; }
    // Start at the actual approach point. By the first hand plant every
    // rider is following the authored arc relative to the moving animal.
    const path = move.path(t);
    const close = e.kind === 'flank' && e.adjust[0] < -0.4;
    const blend = 1 - smooth(t / (close ? 0.235 : e.kind === 'landing' ? 0.28 : 0.31));
    const x = (path[0] / 100 + blend * e.adjust[0]) * e.side, z = path[2] / 100 + blend * e.adjust[2];
    e.turn = e.side * move.turn(t);
    f.yaw += e.turn;
    f.pos[0] += x * Math.cos(this.yaw) + z * Math.sin(this.yaw);
    f.pos[1] += path[1] / 100 + blend * e.adjust[1];
    f.pos[2] += z * Math.cos(this.yaw) - x * Math.sin(this.yaw);
  }
}
