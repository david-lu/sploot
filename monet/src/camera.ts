import type { Vec3 } from 'sploot';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const gap = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Soar's on-foot chase, in the scene's units and up direction. Keep the
 * unobstructed orbit separate so a wall never steers the next frame. */
export class ChaseCamera {
  private pivot?: Vec3;
  private orbit?: Vec3;
  private distance = 0;
  private reach = 1;
  private velocity = 0;
  private hold = 0;

  reset() {
    this.pivot = this.orbit = undefined;
    this.reach = 1;
    this.velocity = this.hold = 0;
  }

  follow(target: Vec3, look: Vec3, up: Vec3, distance: number, metre: number, dt: number) {
    if (this.pivot && gap(target, this.pivot) > 4 * metre) this.reset();
    const follow = 1 - Math.exp(-20 * dt);
    const epsilon = 1e-4 * metre;

    // The wheel changes the preferred distance immediately, independently
    // of the delay that keeps us from darting through gaps between walls.
    this.distance = this.orbit ? this.distance + (distance - this.distance) * (1 - Math.exp(-2 * dt)) : distance;
    if (Math.abs(distance - this.distance) < epsilon) this.distance = distance;
    const want = target.map((v, i) => v - look[i] * this.distance) as Vec3;
    let orbit = this.orbit ?? want;
    for (let i = 0; i < 3; i++) orbit[i] += (want[i] - orbit[i]) * follow;
    const chasing = gap(want, orbit) >= epsilon;
    if (!chasing) orbit = want;
    this.orbit = orbit;

    // Follow her laterally right away. Ease the aim and eye together on
    // jumps so changes in vertical speed don't pitch the view.
    const dy = this.pivot ? dot(target, up) - dot(this.pivot, up) : 0;
    let lag = Math.max(-0.25 * metre, Math.min(0.25 * metre, dy * (1 - follow)));
    if (Math.abs(dy) > metre || Math.abs(lag) < epsilon) lag = 0;
    const pivot = target.map((v, i) => v - up[i] * lag) as Vec3;
    this.pivot = pivot;
    const arm = pivot.map((v, i) => v - orbit[i]) as Vec3;
    const length = Math.hypot(...arm);
    const forward = length > epsilon ? arm.map(v => v / length) as Vec3 : look;
    return { pivot, forward, length, moving: this.distance !== distance || chasing || lag !== 0 };
  }

  /** Stop at this frame's clearance. Hold over brief openings, then ease
   * back to the full orbit with Soar's critically damped release. */
  constrain(limit: number, dt: number) {
    if (limit <= this.reach) {
      this.reach = limit;
      this.hold = limit < 1 ? 0.04 : 0;
      this.velocity = 0;
    } else {
      const held = Math.min(this.hold, dt);
      this.hold -= held;
      dt -= held;
      const rate = 17, decay = Math.exp(-rate * dt);
      const gap = this.reach - limit, v = this.velocity + rate * gap;
      this.velocity = (this.velocity - rate * v * dt) * decay;
      this.reach = limit + (gap + v * dt) * decay;
      if (limit - this.reach < 1e-4) {
        this.reach = limit;
        this.velocity = 0;
      }
    }
    return this.reach;
  }
}
