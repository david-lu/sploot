import type { CollisionGrid } from './collision';
import type { OrbitControls } from './controls';
import { normalize, cross, type Vec3 } from './math';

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
 * are 0.13 of it, as SuperSplat's 0.2 m for 1.5 m.
 */
export class Physics {
  enabled = false;
  grid: CollisionGrid | null = null;
  /** Eye height over the floor, world units; null until measured (no floor under the camera). */
  eyeHeight: number | null = null;
  private vel = 0;

  constructor(private controls: OrbitControls) {}

  get active() {
    return this.enabled && !!this.grid;
  }

  private up(): Vec3 {
    return normalize(this.controls.up);
  }

  /** Body radius (and step height). */
  private radius() {
    const v = this.grid!.voxel;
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
    this.eyeHeight = this.floorBelow(this.controls.eye(), reach);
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

  /** Where a move of the eye from `from` to `to` ends up: stopped by walls, sliding along them. */
  resolve(from: Vec3, to: Vec3): Vec3 {
    if (!this.active) return to;
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...d);
    if (len < 1e-12) return to;
    // Already in something (just turned on, or a gap in the collision): let it out.
    if (this.hits(from)) return to;
    const r = this.radius();
    const n = Math.min(Math.ceil(len / (r * 0.5)), 64);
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
   * Walking: float the eye at its height over the floor. Small changes (up
   * to a step either way) follow a critically damped spring, which smooths
   * over the voxels and eases onto steps and landings; a floor further below
   * than that is a drop, and the body falls under gravity until it's near.
   * Returns whether it moved the camera.
   */
  step(dt: number): boolean {
    if (!this.active || this.controls.mode !== 'walk' || !this.eyeHeight) {
      this.vel = 0;
      return false;
    }
    const h = this.eyeHeight;
    const eye = this.controls.eye();
    const floor = this.floorBelow(eye, h * 4);
    if (floor === null) {
      this.vel = 0;
      return false;
    }
    const r = this.radius();
    const gravity = 9.8 * (h / 1.5);  // 9.8 m/s² for a 1.5 m eye height
    // How far under the eye height the eye is (negative: over it), moved in short steps.
    let e = h - floor, moved = 0;
    const n = Math.max(1, Math.ceil(dt * 240));
    const sdt = dt / n;
    for (let i = 0; i < n; i++) {
      let dz: number;
      if (-e > r) {
        this.vel -= gravity * sdt;
        dz = Math.max(this.vel * sdt, e);
      } else {
        this.vel += (SPRING * SPRING * e - 2 * SPRING * this.vel) * sdt;
        dz = this.vel * sdt;
      }
      moved += dz;
      e -= dz;
    }
    if (Math.abs(moved) < h * 1e-6) return false;
    const up = this.up();
    this.controls.setEye([eye[0] + up[0] * moved, eye[1] + up[1] * moved, eye[2] + up[2] * moved]);
    return true;
  }
}

/** The footprint the floor is averaged over: rings (as a share of the body's radius) and rays on each. */
const FOOTPRINT: [number, number][] = [[0, 1], [0.5, 6], [1, 12]];
/** The share of the footprint's weight a level needs to hold the body up. */
const SUPPORT = 0.3;
/** How quickly the eye follows the floor (critically damped, rad/s): about 0.4 s to settle. */
const SPRING = 10;
