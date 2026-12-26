/** One sortie from a staffed roof. Metres, seconds, Y up. */
import type { Gunner } from './npcs';
import type { Vec3 } from './world';

export const JET_SPEED = 36, JET_ACCEL = 12;
const LIFT = 5, LAND = 4, STAND_OFF = 15, HOVER_HEIGHT = 8;
const APPROACH_HEIGHT = 13; // clear the tower and antennae before descending
const SETTLE_HEIGHT = 5;    // over a place beside her, before the boots go down
const TOUCH = 0.9;          // m/s still going as the boots meet the slab: set down, not eased onto it
const THROUGH = 1.4;        // m/s still going over the place it comes down on: it goes on down, not stops there first

export interface Jetpack {
  /** Up off the slab, after her, down to a place beside her (`settle`, then `land` with a `spot`), or back over its post and down onto it. */
  phase: 'launch' | 'chase' | 'settle' | 'return' | 'land';
  vel: Vec3;
  age: number;
  launchY: number;
  /** Where it's coming down, when that isn't its own post. */
  spot?: Vec3;
  /** Seconds it has hung over her since she came down. */
  hover?: number;
}

export function takeOff(y: number): Jetpack {
  return { phase: 'launch', vel: [0, 0, 0], age: 0, launchY: y };
}

/** Brake early enough to stop at the chosen distance (or arrive still doing `touch`). A single acceleration
 * limit applies to both speed changes and turns, even if she doubles back. */
function steer(vel: Vec3, dx: number, dy: number, dz: number, gap: number, speed: number, dt: number, touch = 0) {
  const d = Math.hypot(dx, dy, dz), left = Math.max(0, d - gap);
  const scale = Math.min(speed, Math.max(touch, Math.min(1.8 * left, Math.sqrt(1.6 * JET_ACCEL * left)))) / Math.max(d, 0.001);
  const x = dx * scale - vel[0], y = dy * scale - vel[1], z = dz * scale - vel[2];
  const k = Math.min(1, JET_ACCEL * dt / Math.max(1e-6, Math.hypot(x, y, z)));
  vel[0] += x * k; vel[1] += y * k; vel[2] += z * k;
}

/** Lift straight up, follow the last visible position, then either come down at a
 * place chosen beside her, or fly back over the original post and lower the boots
 * to the slab. True on touchdown. */
export function flyJet(g: Gunner, jet: Jetpack, dt: number, clear: (from: Vec3, to: Vec3) => boolean): boolean {
  const v = jet.vel, [x, y, z] = g.pos, [hx, hy, hz] = g.roofStart;
  if (g.pinned) { v.fill(0); return false; }
  jet.age += dt;
  if (jet.phase === 'launch') {
    if (y >= jet.launchY + 4) jet.phase = 'chase';
    else steer(v, 0, 5, 0, 0, LIFT, dt);
  }
  if (jet.phase === 'chase') {
    const [tx, ty, tz] = g.at;
    const dx = tx - x, dz = tz - z;
    if (g.lastSeen?.mode === 'ground') {
      // Brake short horizontally but keep climbing even when she lands right underneath.
      const approach = 1 - STAND_OFF / Math.max(STAND_OFF, Math.hypot(dx, dz));
      steer(v, dx * approach, ty + HOVER_HEIGHT - y, dz * approach, 0, JET_SPEED, dt);
    } else steer(v, dx, ty - y, dz, STAND_OFF, JET_SPEED, dt);
  }
  if (jet.phase === 'settle' && jet.spot) {
    const [sx, sy, sz] = jet.spot, above = sy + SETTLE_HEIGHT;
    if (Math.hypot(sx - x, above - y, sz - z) < 0.3) jet.phase = 'land';
    else steer(v, sx - x, above - y, sz - z, 0, JET_SPEED, dt, THROUGH);
  }
  if (jet.phase === 'return') {
    const above = hy + APPROACH_HEIGHT;
    if (Math.hypot(hx - x, above - y, hz - z) < 0.18) jet.phase = 'land';
    else steer(v, hx - x, above - y, hz - z, 0, JET_SPEED, dt, THROUGH);
  }
  if (jet.phase === 'land') {
    const [lx, ly, lz] = jet.spot ?? g.roofStart;
    if (Math.hypot(lx - x, ly - y, lz - z) < Math.max(0.04, 1.5 * TOUCH * dt)) {
      g.pos = [lx, ly, lz];
      return true;
    }
    steer(v, lx - x, ly - y, lz - z, 0, LAND, dt, TOUCH);
  }

  const next: Vec3 = [x + v[0] * dt, y + v[1] * dt, z + v[2] * dt];
  if (clear(g.pos, next)) g.pos = next;
  else {
    // Climb over a parapet rather than sliding sideways through the wall.
    const up: Vec3 = [x, y + LIFT * dt, z];
    v.fill(0);
    if (clear(g.pos, up)) { g.pos = up; v[1] = LIFT; }
  }
  return false;
}
