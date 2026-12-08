import type { CollisionGrid } from './collision';
import { normalize, cross, type OrbitControls, type Vec3 } from 'sploot';

/**
 * Walking on the scene's collision (see collision.ts), the way SuperSplat's
 * walk mode does it: the camera rides in an upright body that floats a
 * step's height over the floor on a spring, so steps and stairs up to that
 * height lift it smoothly, and slides along walls. Off the edge of a floor
 * it falls; over a hole in the collision (no floor in reach) it stays level.
 * Flying, it's a ball that slides along walls, with no gravity.
 *
 * A scene has no units the viewer knows, so the body is sized from the eye
 * height: how high the camera was over the floor when physics came on (or
 * the scene's collision was ready). The body's radius and the step height
 * are 0.13 of it, as SuperSplat's 0.2 m for 1.5 m, and walking speed, jump
 * height and gravity scale with it too. `size` scales the body from there:
 * 2 is twice as tall (and as wide, and strides and jumps twice as far).
 *
 * Walking, physics moves the camera itself, once a frame (`step`): the keys
 * set a velocity it eases toward (so it starts and stops in a tenth of a
 * second rather than at once, and with little say in the air), Space jumps,
 * and the moves go through the walls.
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
  /** Walking speed, a multiple of the eye height a second. */
  walkSpeed = 2.2;
  /** Running (Shift) is this many times walking speed. */
  runFactor = 2;
  /** Jump height, a multiple of the eye height. */
  jumpHeight = 0.3;
  /**
   * Gravity, a multiple of Earth's (9.8 m/s² for a 1.5 m eye height, so it
   * scales with the body too). Jumps still reach `jumpHeight`; lower is
   * floatier (0.17 is the Moon's), higher falls faster.
   */
  gravity = 1;
  /** How long the last `step` took, and an average over recent ones (ms). */
  lastMs = 0;
  avgMs = 0;
  /** Vertical speed (up), and horizontal velocity (world units a second). */
  private vel = 0;
  private hvel: Vec3 = [0, 0, 0];
  private airborne = false;
  /** Standing on something under the body that the floor's footprint doesn't count (a post, a lip's flat top): see walk. */
  private perched = false;
  /** A hop without physics: how far up it is, its speed and gravity. */
  private hop: { z: number; v: number; g: number } | null = null;
  private jumpAt = -Infinity;
  private lastStepAt = -Infinity;

  constructor(private controls: OrbitControls) {}

  get active() {
    return this.enabled && !!this.grid;
  }

  /** Whether the body is in the air, walking: jumping or falling. */
  get inAir() {
    return this.airborne;
  }

  /** The body's horizontal velocity walking, world units a second (zero otherwise). */
  get velocity(): Vec3 {
    return [this.hvel[0], this.hvel[1], this.hvel[2]];
  }

  private up(): Vec3 {
    return normalize(this.controls.up);
  }

  /** Body radius (and step height), at least a voxel and a half of `grid` (the one walked on, by default). */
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
    const r = this.radius();
    const hits: [number, number][] = [];
    let total = 0;
    for (const [ring, n] of FOOTPRINT) {
      const w = Math.exp(-2 * ring * ring);
      for (let k = 0; k < n; k++) {
        const t = (2 * Math.PI * (k + 0.5 * ring)) / n;
        const s = ring * r * Math.cos(t), u = ring * r * Math.sin(t);
        const p: Vec3 = [0, 1, 2].map((i) => eye[i] + s * a[i] + u * b[i]) as Vec3;
        const d = g.raycast(p, down, max);
        if (d === null || d < 1e-6) continue;
        hits.push([d, w]);
        total += w;
      }
    }
    if (!hits.length) return null;
    hits.sort((p, q) => p[0] - q[0]);
    // From the highest level down: the first whose window (it and a step below) holds enough.
    for (let i = 0; i < hits.length; i++) {
      let sum = 0, wsum = 0;
      for (let j = i; j < hits.length && hits[j][0] <= hits[i][0] + r; j++) {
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
    this.vel = 0;
    return this.eyeHeight;
  }

  /** The body's spheres around an eye: down to a step over the floor walking, the eye alone flying. */
  private spheres(eye: Vec3): Vec3[] {
    const r = this.radius();
    const h = this.eyeHeight;
    if (this.controls.mode !== 'walk' || !h) return [eye];
    const up = this.up();
    const low = h - r - r;  // the lowest centre: its bottom a step (r) over the floor
    const out: Vec3[] = [];
    for (let k = 0; ; k += r) {
      const t = Math.min(k, low);
      out.push([eye[0] - up[0] * t, eye[1] - up[1] * t, eye[2] - up[2] * t]);
      if (t >= low) break;
    }
    return out;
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

  /**
   * Walking, once a frame: move the body by the keys and gravity. Its
   * horizontal velocity eases toward where the keys point (quickly on the
   * ground, slowly in the air) and goes through `resolve`, so walls stop it
   * and it slides along them. Its height floats at the eye height over the
   * floor on a critically damped spring (smoothing over the voxels, easing
   * onto steps); a floor more than a step below, or a jump, makes it
   * airborne, falling under gravity until it's back at the eye height, where
   * the spring takes it, with a small dip, as a landing. Returns whether it
   * moved the camera.
   */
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
    if (!walking || dt <= 0) {
      if (!walking) {
        this.vel = 0; this.hvel = [0, 0, 0]; this.airborne = false;
        this.lastStepAt = performance.now();
        return this.hopStep(dt);
      }
      return false;
    }
    this.hop = null;
    const h = this.eyeHeight!, r = this.radius(), up = this.up();
    const gravity = 9.8 * (h / 1.5) * Math.max(this.gravity, 0.01);  // 9.8 m/s² for a 1.5 m eye height, times `gravity`
    const eye = c.eye();
    const floor = this.floorBelow(eye, h * 4);
    // How far under the eye height the eye is (negative: over it).
    let e = floor === null ? 0 : h - floor;
    if (floor === null) { this.vel = 0; this.airborne = false; }
    // A jump: pressed since the last step, or up to 150 ms before landing.
    const now = performance.now();
    const pressed = c.takeJump();
    if (pressed !== null) this.jumpAt = pressed;
    const fresh = this.jumpAt >= this.lastStepAt || now - this.jumpAt < 150;
    if (fresh && floor !== null && !this.airborne && (Math.abs(e) < r || this.perched)) {
      this.vel = Math.sqrt(2 * gravity * this.jumpHeight * h);
      this.airborne = true;
      this.jumpAt = -Infinity;
    }
    this.lastStepAt = now;
    if (floor !== null && !this.airborne && -e > r) this.airborne = true;  // off an edge

    // Where the keys want to go, along the ground.
    const { move, fast } = c.input();
    const { right, forward } = c.levelAxes();
    const wish: Vec3 = [0, 1, 2].map((i) => move[0] * right[i] + move[2] * forward[i]) as Vec3;
    const wl = Math.hypot(...wish);
    const speed = this.walkSpeed * h * (fast ? this.runFactor : 1);
    if (wl > 0) for (let i = 0; i < 3; i++) wish[i] *= speed / wl;

    const n = Math.max(1, Math.ceil(dt * 240));
    const sdt = dt / n;
    const shift: Vec3 = [0, 0, 0];
    let dz = 0;
    for (let k = 0; k < n; k++) {
      const a = 1 - Math.exp(-(this.airborne ? AIR_ACCEL : GROUND_ACCEL) * sdt);
      for (let i = 0; i < 3; i++) {
        this.hvel[i] += (wish[i] - this.hvel[i]) * a;
        shift[i] += this.hvel[i] * sdt;
      }
      let z = 0;
      if (this.airborne) {
        this.vel -= gravity * sdt;
        z = this.vel * sdt;
        if (this.vel < 0 && e - z >= 0) this.airborne = false;  // landed: the spring takes over
      } else if (floor !== null) {
        this.vel += (SPRING * SPRING * e - 2 * SPRING * this.vel) * sdt;
        z = this.vel * sdt;
      }
      e -= z;
      dz += z;
    }

    // Across: through the walls, sliding along them (and keeping only the speed that's left).
    let at = eye;
    if (Math.hypot(...shift) > h * 1e-6) {
      const to: Vec3 = [eye[0] + shift[0], eye[1] + shift[1], eye[2] + shift[2]];
      at = this.resolve(eye, to);
      const done: Vec3 = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
      if (Math.hypot(...done) < Math.hypot(...shift) * 0.999) this.hvel = done.map((x) => x / dt) as Vec3;
    }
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
      if (rest >= 0) this.vel = Math.min(this.vel, 0);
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
          this.vel = 0;
          this.airborne = false;
          this.perched = true;
        }
      }
    }
    const out: Vec3 = [at[0] + up[0] * dz, at[1] + up[1] * dz, at[2] + up[2] * dz];
    if (Math.hypot(out[0] - eye[0], out[1] - eye[1], out[2] - eye[2]) < h * 1e-6) return false;
    c.setEye(out);
    return true;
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
/** How quickly walking speeds up and slows down, on the ground and in the air (1/s). */
const GROUND_ACCEL = 10;
const AIR_ACCEL = 1.5;
/** How quickly the eye follows the floor (critically damped, rad/s): about 0.4 s to settle. */
const SPRING = 10;
