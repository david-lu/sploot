import type { CollisionGrid } from './collision';
import { normalize, cross, type OrbitControls, type Vec3 } from 'sploot';

import {
  CROUCH_DROP, DEFAULT_PACE, Endurance, GRAVITY, JUMP_LIFT, JUMP_SPEED, PHYSICS_STEP, SNEAK_SPEED, STEP_DOWN, STEP_UP,
  GroundStance, airVelocity, cameraMove, groundVelocity, pace, runningLanding, stepRise, takeOff, type Motion,
} from './locomotion';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Nominal jump height in eye heights. The initial lift is part of the arc. */
export const DEFAULT_JUMP_HEIGHT = (JUMP_LIFT + JUMP_SPEED ** 2 / (2 * GRAVITY)) / 1.5;

/**
 * Soar's movement runs at 120 Hz in metres, with Y up. A captured scene
 * can have any scale or up direction. Project the motion into its level
 * plane and resolve each step against the captured floor and walls.
 */
export class Physics {
  enabled = false;
  grid: CollisionGrid | null = null;
  /**
   * How big the body is: a multiple of the height it was measured at
   * (default 1). Everything follows: eye height, width, step height,
   * walking pace, jump and gravity.
   */
  size = 1;
  /** The eye height measured (at size 1), world units; null until measured (no floor under the camera). */
  private measured: number | null = null;
  /** Eye height over the floor, world units (the measured one times `size`); null until measured. */
  get eyeHeight() {
    return this.measured === null ? null : this.measured * this.size;
  }
  /** Eye height in metres on Fey's rig. The measured height sets the scene scale. */
  eyeMetres = 1.5;
  get metre() { return (this.eyeHeight ?? this.controls.distance * 0.2) / this.eyeMetres; }
  readonly motion: Motion = {
    vel: [0, 0, 0], yaw: 0, braking: false,
    walkSpeed: DEFAULT_PACE.walk, runSpeed: DEFAULT_PACE.run, sprintSpeed: DEFAULT_PACE.sprint,
  };
  walking = false;
  private stance = new GroundStance();
  get crouch() { return this.stance.amount; }
  get stealthSprint() { return this.stance.stealthSprint; }
  get sliding() { return this.stance.sliding; }
  get crouchDrop() { return this.crouch * CROUCH_DROP * this.metre; }
  toggleCrouch() {
    if (this.active && this.eyeHeight && this.controls.mode === 'walk' && !this.inAir) this.stance.toggle(this.motion);
  }
  jumpHeight = DEFAULT_JUMP_HEIGHT;
  gravity = 1;
  private readonly endurance = new Endurance();
  get stamina() { return this.endurance.stamina; }
  private accumulated = 0;
  private pendingJump = false;
  private positioned = false;
  private lastFloor: number | null = null;
  /** Foot clearance and time on the ground for the running jump pose. */
  clearance = 0;
  groundedTime = 0;
  landingSpeed = 0;
  runningLanding = false;
  /** How long the last `step` took, and an average over recent ones (ms). */
  lastMs = 0;
  avgMs = 0;
  private east: Vec3 = [1, 0, 0];
  private north: Vec3 = [0, 0, 1];
  private airborne = false;
  /** Standing on something under the body that the floor's footprint doesn't count (a post, a lip's flat top): see walk. */
  private perched = false;
  /** A hop without physics: how far up it is, its speed and gravity. */
  private hop: { z: number; v: number; g: number } | null = null;
  private resetMotion() {
    this.motion.vel = [0, 0, 0];
    this.motion.braking = false;
    this.endurance.stamina = 1;
    this.stance.reset();
    this.accumulated = this.clearance = this.groundedTime = this.landingSpeed = 0;
    this.runningLanding = false;
    this.pendingJump = this.airborne = this.perched = this.positioned = false;
    this.lastFloor = null;
    this.hop = null;
  }

  constructor(private controls: OrbitControls) {}

  get active() {
    return this.enabled && !!this.grid;
  }

  /** Whether the body is in the air, walking: jumping or falling. */
  get inAir() {
    return this.airborne || !!this.hop;
  }

  /** The body's horizontal velocity walking, world units a second (zero otherwise). */
  get velocity(): Vec3 {
    const [x, , z] = this.motion.vel, m = this.metre;
    return this.east.map((v, i) => (x * v + z * this.north[i]) * m) as Vec3;
  }

  private up(): Vec3 {
    return normalize(this.controls.up);
  }

  /** Body radius, at least a voxel and a half of `grid` (the one walked on, by default). */
  radius(grid = this.grid) {
    const v = grid!.voxel;
    return Math.max(this.eyeHeight ? this.eyeHeight * 0.13 : 3 * v, 1.5 * v);
  }

  /**
   * How far below `eye` the floor is, smoothed over the body's footprint:
   * rays down from the eye and from two rings around it, out to the body's
   * radius, averaged with more weight in the middle. So as the body slides
   * over the voxels the floor rises and falls gradually rather than a voxel
   * at a time, and a step becomes a short ramp as the body walks onto it.
   * The floor is the highest level that holds up enough of the footprint
   * (SUPPORT of its weight, counting what's up to a step below it): a lone
   * bump or a stray solid voxel doesn't lift the body, and a ledge holds it
   * until most of the footprint is past the edge; rays through a hole, or
   * past an edge to the ground far below, are left out. Up to `max`; null
   * if no ray finds a floor.
   */
  floorBelow(eye: Vec3, max: number): number | null {
    const g = this.grid;
    if (!g) return null;
    const up = this.up(), down: Vec3 = [-up[0], -up[1], -up[2]];
    const ref: Vec3 = Math.abs(up[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const a = normalize(cross(up, ref)), b = cross(a, up);
    // Keep eye coordinates at standing height, even when the ray starts under a low ceiling.
    const r = this.radius(), drop = this.crouchDrop;
    const hits: [number, number][] = [];
    let total = 0;
    for (const [ring, n] of FOOTPRINT) {
      const w = Math.exp(-2 * ring * ring);
      for (let k = 0; k < n; k++) {
        const t = (2 * Math.PI * (k + 0.5 * ring)) / n;
        const s = ring * r * Math.cos(t), u = ring * r * Math.sin(t);
        const p: Vec3 = [0, 1, 2].map((i) => eye[i] - up[i] * drop + s * a[i] + u * b[i]) as Vec3;
        const d = g.raycast(p, down, max - drop);
        if (d === null || d < 1e-6) continue;
        hits.push([d + drop, w]);
        total += w;
      }
    }
    if (!hits.length) return null;
    hits.sort((p, q) => p[0] - q[0]);
    // From the highest level down: the first whose window (it and a step below) holds enough.
    const step = this.eyeHeight ? Math.max(r, STEP_UP * this.metre) : r;
    for (let i = 0; i < hits.length; i++) {
      let sum = 0, wsum = 0;
      for (let j = i; j < hits.length && hits[j][0] <= hits[i][0] + step; j++) {
        sum += hits[j][0] * hits[j][1];
        wsum += hits[j][1];
      }
      if (wsum >= SUPPORT * total || i === hits.length - 1) return sum / wsum;
    }
    return null;
  }

  /** Measure the eye height from where the camera is now (null if there's no floor under it). */
  measure() {
    const b = this.controls.bounds;
    const reach = b ? b.radius * 2 : 1e3;
    // (At the size the body is now: its height at size 1.)
    const h = this.floorBelow(this.controls.eye(), reach);
    this.measured = h === null ? null : h / this.size;
    this.resetMotion();
    return this.eyeHeight;
  }

  /** The body's spheres around an eye: down to a step over the floor walking, the eye alone flying. */
  private spheres(eye: Vec3): Vec3[] {
    const r = this.radius();
    const h = this.eyeHeight;
    if (this.controls.mode !== 'walk' || !h) return [eye];
    const up = this.up();
    const low = Math.max(0, h - r - STEP_UP * this.metre);
    const out: Vec3[] = [];
    for (let k = this.crouchDrop; ; k += r) {
      const t = Math.min(k, low);
      out.push([eye[0] - up[0] * t, eye[1] - up[1] * t, eye[2] - up[2] * t]);
      if (t >= low) break;
    }
    return out;
  }

  /** Test only the space above her head, so a step at her feet cannot trap her. */
  private roomToStand(eye: Vec3, up: Vec3) {
    const r = this.radius();
    for (let t = 0; t < this.crouchDrop; t += r) {
      const p: Vec3 = [eye[0] - t * up[0], eye[1] - t * up[1], eye[2] - t * up[2]];
      if (this.grid!.sphere(p, r)) return false;
    }
    return true;
  }

  private hits(eye: Vec3, push?: Vec3) {
    const g = this.grid!, r = this.radius();
    let hit = false;
    for (const c of this.spheres(eye)) if (g.sphere(c, r, push)) { hit = true; if (!push) return true; }
    return hit;
  }

  /** How deep the body is in solid voxels around an eye (0: clear). */
  private depth(eye: Vec3) {
    const w: Vec3 = [0, 0, 0];
    return this.hits(eye, w) ? Math.hypot(...w) : 0;
  }

  /** Where a move of the eye from `from` to `to` ends up: stopped by walls, sliding along them. */
  resolve(from: Vec3, to: Vec3): Vec3 {
    if (!this.active) return to;
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...d);
    if (len < 1e-12) return to;
    const r = this.radius();
    const n = Math.min(Math.ceil(len / (r * 0.5)), 64);
    // Already in something (just turned on, or a bump the floor's average
    // let it settle onto): it may move in any way that doesn't go deeper.
    let deep = this.depth(from);
    if (deep > 0) {
      let p = from;
      for (let i = 0; i < n; i++) {
        const q: Vec3 = [p[0] + d[0] / n, p[1] + d[1] / n, p[2] + d[2] / n];
        const dq = this.depth(q);
        if (dq > deep + r * 1e-3) break;
        p = q;
        deep = dq;
      }
      return p;
    }
    const walking = this.controls.mode === 'walk' && !!this.eyeHeight;
    const up = this.up();
    let p = from;
    for (let i = 0; i < n; i++) {
      let s: Vec3 = [d[0] / n, d[1] / n, d[2] / n];
      let q: Vec3 = [p[0] + s[0], p[1] + s[1], p[2] + s[2]];
      if (!this.hits(q)) { p = q; continue; }
      // Blocked: slide along the wall (walking, a wall is upright).
      const w: Vec3 = [0, 0, 0];
      this.hits(q, w);
      if (walking) {
        const k = w[0] * up[0] + w[1] * up[1] + w[2] * up[2];
        w[0] -= k * up[0]; w[1] -= k * up[1]; w[2] -= k * up[2];
      }
      const wl = Math.hypot(...w);
      if (wl < 1e-12) break;
      const nn: Vec3 = [w[0] / wl, w[1] / wl, w[2] / wl];
      const into = s[0] * nn[0] + s[1] * nn[1] + s[2] * nn[2];
      if (into < 0) s = [s[0] - into * nn[0], s[1] - into * nn[1], s[2] - into * nn[2]];
      q = [p[0] + s[0], p[1] + s[1], p[2] + s[2]];
      if (this.hits(q)) break;
      p = q;
    }
    return p;
  }

  /** Advance the fixed clock, retaining fractional ticks between rendered frames. */
  step(dt: number): boolean {
    const t0 = performance.now();
    const moved = this.walk(dt);
    this.lastMs = performance.now() - t0;
    this.avgMs += (this.lastMs - this.avgMs) * 0.05;
    return moved;
  }

  /**
   * Without physics, Space still jumps: a hop straight up and back down to
   * where it started, `jumpHeight` of the eye height (or, never measured,
   * of the distance to the target), in HOP_TIME.
   */
  private hopStep(dt: number): boolean {
    const c = this.controls;
    if (c.takeJump() !== null && !this.hop && c.enabled) {
      const height = this.jumpHeight * (this.eyeHeight ?? c.distance);
      this.hop = { z: 0, v: (4 * height) / HOP_TIME, g: (8 * height) / HOP_TIME ** 2 };
    }
    const h = this.hop;
    if (!h || dt <= 0) return false;
    h.v -= h.g * dt;
    let dz = h.v * dt;
    if (h.z + dz <= 0) {
      dz = -h.z;
      this.hop = null;
    } else h.z += dz;
    const up = this.up(), eye = c.eye();
    c.setEye([eye[0] + up[0] * dz, eye[1] + up[1] * dz, eye[2] + up[2] * dz]);
    return true;
  }

  private walk(dt: number): boolean {
    const c = this.controls;
    const walking = this.active && c.mode === 'walk' && !!this.eyeHeight;
    c.driven = walking;
    if (!walking) {
      if (this.positioned) this.resetMotion();
      return this.hopStep(dt);
    }
    if (!c.enabled || dt <= 0) return false;
    this.hop = null;
    const up = this.up(), { forward } = c.levelAxes();
    const ref: Vec3 = Math.abs(up[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    this.east = normalize(cross(up, ref));
    this.north = cross(this.east, up);
    const cameraYaw = Math.atan2(dot(forward, this.east), dot(forward, this.north));
    if (!this.positioned) { this.motion.yaw = cameraYaw; this.positioned = true; }
    const { move, fast } = c.input();
    const [x, z] = cameraMove({ moveRight: move[0], moveForward: move[2], cameraYaw });
    if (c.takeJump() !== null) this.pendingJump = true;
    const from = c.eye();
    let at = from;
    this.accumulated += dt;
    while (this.accumulated + 1e-12 >= PHYSICS_STEP) {
      at = this.tick(at, up, x, z, move[2], fast);
      this.pendingJump = false;
      this.accumulated -= PHYSICS_STEP;
    }
    if (Math.hypot(at[0] - from[0], at[1] - from[1], at[2] - from[2]) < this.eyeHeight! * 1e-8) return false;
    c.setEye(at);
    return true;
  }

  private tick(eye: Vec3, up: Vec3, x: number, z: number, forward: number, shift: boolean): Vec3 {
    const dt = PHYSICS_STEP, m = this.metre, h = this.eyeHeight!, body = this.motion;
    const gravity = Math.max(this.gravity, 0.01);
    const wasGrounded = !this.airborne;
    const sprint = shift && this.endurance.canSprint;
    const jump = this.pendingJump && this.jumpHeight > 0;
    const slideJump = this.sliding && jump;
    const stance = this.stance.step(sprint, jump || !wasGrounded, body.braking, dt, () => this.roomToStand(eye, up));
    const speed = pace(body, this.walking, sprint && !stance.blocked, stance.sneaking);
    const amount = Math.hypot(x, z), factor = speed / Math.max(1, amount);
    const coasting = this.sliding;
    if (!wasGrounded) airVelocity(body, forward, dt, undefined, gravity);
    else if (coasting) this.stance.coast(body, x, z, dt);
    else if (!slideJump) groundVelocity(body, x * factor, z * factor, dt);

    // Keep only the velocity that survived wall sliding.
    const v = body.vel, reach = Math.hypot(v[0], v[2]) * dt * m;
    let at = eye;
    if (reach > h * 1e-8) {
      const to = eye.map((e, i) => e + (v[0] * this.east[i] + v[2] * this.north[i]) * dt * m) as Vec3;
      at = this.resolve(eye, to);
      const done: Vec3 = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
      if (Math.hypot(...done) < reach * 0.999) {
        v[0] = dot(done, this.east) / (dt * m);
        v[2] = dot(done, this.north) / (dt * m);
      }
    }
    const floor = this.floorBelow(at, h * 4);
    const feet = dot(at, up) - h;
    // A hole in a scan is not evidence of a bottomless drop. Keep a known
    // floor through a jump, and stay level over gaps with no measured floor.
    if (floor !== null) this.lastFloor = dot(at, up) - floor;
    else if (wasGrounded) this.lastFloor = feet;
    const gap = (feet - (this.lastFloor ?? feet)) / m;
    let dz = 0;
    if (wasGrounded) {
      this.groundedTime += dt;
      if (gap > STEP_DOWN) this.airborne = true;
      else dz = stepRise(-gap, v, dt);
      if (jump && !stance.blocked && (floor !== null || this.perched)) {
        dz += takeOff(body, this.jumpHeight / DEFAULT_JUMP_HEIGHT, gravity);
        this.airborne = true;
      }
    } else {
      dz = v[1] * dt;
      if (v[1] <= 0 && gap + dz <= 0) {
        dz = -gap;
        this.landingSpeed = -v[1];
        this.runningLanding = body.braking = runningLanding(body);
        v[1] = 0;
        this.airborne = false;
        this.groundedTime = 0;
      }
    }
    dz *= m;
    // Up and down, not into anything: a head hitting a ceiling stops rising,
    // and the body settles onto a bump rather than into it.
    const along = (p: Vec3, z: number): Vec3 => [p[0] + up[0] * z, p[1] + up[1] * z, p[2] + up[2] * z];
    const clear = (z: number) => !this.hits(along(at, z));
    this.perched = false;
    if (dz !== 0 && !clear(dz) && clear(0)) {
      let ok = 0;
      for (let k = 1; k <= 4; k++) if (clear(dz * (1 - 2 ** -k))) ok = dz * (1 - 2 ** -k); else break;
      const rest = dz - ok;
      dz = ok;
      if (rest >= 0) v[1] = Math.min(v[1], 0);
      else {
        // Coming down onto something the floor doesn't count, as it holds
        // up too little of the footprint (a rock's lip, a post): the body's
        // spheres rest on it, so without this it would hang there in the
        // air, its fall stopped and never landing. A ball on an edge rolls
        // off it: the rest of the move slides along the contact, out and
        // down, gravity still pulling. On something flat (or wedged), it
        // stands on it, and can jump from it.
        const base = along(at, ok);
        const w: Vec3 = [0, 0, 0];
        this.hits(along(base, rest), w);
        const wl = Math.hypot(...w);
        let slid = false;
        if (wl > 1e-12) {
          const n: Vec3 = [w[0] / wl, w[1] / wl, w[2] / wl];
          const k = n[0] * up[0] + n[1] * up[1] + n[2] * up[2];
          if (Math.sqrt(Math.max(1 - k * k, 0)) > SLIP) {
            const into = rest * k;  // (the move, rest × up, along n)
            const t: Vec3 = [0, 1, 2].map((i) => up[i] * rest - into * n[i]) as Vec3;
            const to: Vec3 = [base[0] + t[0], base[1] + t[1], base[2] + t[2]];
            if (!this.hits(to)) { at = to; slid = true; }
          }
        }
        if (!slid) {
          this.landingSpeed = Math.max(0, -v[1]);
          this.runningLanding = body.braking = runningLanding(body);
          v[1] = this.groundedTime = 0;
          this.airborne = false;
          this.perched = true;
        }
      }
    }
    if (this.airborne) {
      this.groundedTime = 0;
      this.stance.reset();
    } else if (coasting) this.stance.afterMove(body);
    this.clearance = Math.max(0, gap + dz / m);
    const sprinting = wasGrounded && !this.airborne && !coasting && sprint && !body.braking &&
      Math.min(1, amount) * speed > (stance.sneaking ? SNEAK_SPEED : body.runSpeed);
    this.endurance.step(body, dt, !this.airborne, sprinting);
    return along(at, dz);
  }
}

/** How long a hop without physics lasts (s). */
const HOP_TIME = 0.6;

/** The footprint the floor is averaged over: rings (as a share of the body's radius) and rays on each. */
const FOOTPRINT: [number, number][] = [[0, 1], [0.5, 6], [1, 12]];
/** The share of the footprint's weight a level needs to hold the body up. */
const SUPPORT = 0.3;
/** How far from flat (the sine of its tilt) what the body comes down on is to be slid off, not stood on: about 10°. */
const SLIP = 0.17;
