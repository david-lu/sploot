/** Fey's on-foot physics in both games. Metres, seconds, Y up, yaw zero along +Z.
 * Each game resolves the resulting motion against its own surfaces. */
type Vector = [number, number, number];
export const HERO_HEIGHT = 1.7, CROUCH_DROP = 0.42;
export const PHYSICS_STEP = 1 / 120;
export const GRAVITY = 9.81;
export const STEP_UP = 0.4, STEP_DOWN = 0.6;
export const BRAKE = 6.5, SNEAK_SPEED = 2, STEALTH_SPRINT_SPEED = 3;
export const JUMP_SPEED = 5.2, JUMP_LIFT = 0.05;
export const DEFAULT_PACE = { walk: 1.8, run: 3.6, sprint: 6 };

export interface Motion {
  vel: Vector;
  yaw: number;
  braking: boolean;
  walkSpeed: number;
  runSpeed: number;
  sprintSpeed: number;
}

export function pace(m: Motion, walk: boolean, sprint: boolean, sneaking = false) {
  if (sneaking) return sprint ? STEALTH_SPRINT_SPEED : SNEAK_SPEED;
  return sprint ? m.sprintSpeed : walk ? m.walkSpeed : m.runSpeed;
}

/** The camera's right is -X when facing +Z. */
export function cameraMove({ moveForward, moveRight, cameraYaw }: { moveForward: number; moveRight: number; cameraYaw: number }): [number, number] {
  const s = Math.sin(cameraYaw), c = Math.cos(cameraYaw);
  return [s * moveForward - c * moveRight, c * moveForward + s * moveRight];
}

const angle = (d: number) => Math.atan2(Math.sin(d), Math.cos(d));

export function riseOn(n: Vector | undefined, x: number, z: number) {
  return n ? -(x * n[0] + z * n[2]) / n[1] : 0;
}

/** A crouch tap at speed spends the momentum of the approach. Holding
 * sprint through the slide only starts a new stride once it finishes. */
export class GroundStance {
  requested = false;
  amount = 0;
  stealthSprint = false;
  private grade: number | null = null;
  get sliding() { return this.grade !== null; }

  reset() {
    this.requested = false;
    this.amount = 0;
    this.stealthSprint = false;
    this.grade = null;
  }

  canSlide(m: Motion, n?: Vector) {
    const [x, , z] = m.vel;
    return !this.sliding && !this.amount && !m.braking &&
      Math.hypot(x, riseOn(n, x, z), z) >= m.runSpeed + 0.35 * (m.sprintSpeed - m.runSpeed);
  }

  toggle(m: Motion, n?: Vector, allowSlide = true) {
    if (this.sliding) this.grade = null;
    else if (allowSlide && this.canSlide(m, n)) {
      const [x, , z] = m.vel;
      this.grade = riseOn(n, x, z) / Math.hypot(x, z);
      this.requested = false;
    } else this.requested = !this.requested;
  }

  step(sprint: boolean, action: boolean, recovering: boolean, dt: number, roomToStand: () => boolean) {
    const sneak = this.requested && !action && !recovering;
    // A low ceiling alone shouldn't turn an upright sprint into a stealth sprint.
    this.stealthSprint = sneak && sprint;
    const blocked = this.amount > 0 && !sneak && (!this.sliding || action) && !roomToStand();
    if (action && !blocked) this.grade = null;
    this.amount = this.sliding || sneak || blocked ? Math.min(1, this.amount + dt / (this.sliding ? 0.15 : 0.24))
      : action ? 0 : Math.max(0, this.amount - dt / 0.18);
    return { sneaking: sneak || blocked, blocked };
  }

  /** Steer in a shallow arc. Carry speed along the surface across changes
   * of grade, then apply the component of gravity parallel to the ground. */
  coast(m: Motion, wx: number, wz: number, dt: number, n?: Vector) {
    const v = m.vel, speed = Math.hypot(v[0], v[2]) * Math.hypot(1, this.grade!);
    const heading = Math.atan2(v[0], v[2]), input = Math.min(1, Math.hypot(wx, wz));
    const turn = Math.atan2(wx, wz) - heading;
    const aim = heading + Math.sin(turn) * input * 1.25 * dt;
    const x = Math.sin(aim), z = Math.cos(aim);
    const along = speed / Math.hypot(1, riseOn(n, x, z));
    const normal = n?.[1] ?? 1;
    const gravity = GRAVITY * normal * dt;
    const vx = x * along + (n?.[0] ?? 0) * gravity, vz = z * along + (n?.[2] ?? 0) * gravity;
    const vy = riseOn(n, vx, vz);
    const before = Math.hypot(vx, vy, vz);
    const brake = Math.max(0, -Math.cos(turn)) * input;
    const next = Math.min(2.2 * m.sprintSpeed, Math.max(0, before - (2.65 * normal + BRAKE * brake) * dt));
    const scale = next / Math.max(1e-6, before);
    v[0] = vx * scale; v[2] = vz * scale;
    this.grade = vy / Math.max(1e-6, Math.hypot(vx, vz));
    m.yaw += angle(Math.atan2(vx, vz) - m.yaw) * (1 - Math.exp(-12 * dt));
  }

  /** A wall can take away the remaining speed during collision resolution. */
  afterMove(m: Motion) {
    if (this.sliding && Math.hypot(m.vel[0], m.vel[2]) * Math.hypot(1, this.grade!) <= SNEAK_SPEED) this.grade = null;
  }
}

/** Accelerate toward a desired velocity. A fast landing carries momentum over several strides. */
export function groundVelocity(m: Motion, wx: number, wz: number, dt: number, turn = 1 - Math.exp(-12 * dt)) {
  const v = m.vel, speed = Math.hypot(v[0], v[2]), wish = Math.hypot(wx, wz);
  m.braking = speed > m.sprintSpeed + 0.3 || (m.braking && speed > Math.max(wish, 1) + 0.3);
  if (m.braking) {
    const k = Math.max(0, speed - BRAKE * dt) / speed;
    v[0] *= k; v[2] *= k;
    if (wish > 0) {
      const now = Math.atan2(v[0], v[2]), d = angle(Math.atan2(wx, wz) - now);
      const heading = now + Math.max(-0.6 * dt, Math.min(0.6 * dt, d)), n = Math.hypot(v[0], v[2]);
      v[0] = Math.sin(heading) * n; v[2] = Math.cos(heading) * n;
    }
  } else {
    const a = 1 - Math.exp(-10 * dt);
    v[0] += (wx - v[0]) * a;
    v[2] += (wz - v[2]) * a;
  }
  const next = Math.hypot(v[0], v[2]);
  if (next > 0.3) m.yaw += angle(Math.atan2(v[0], v[2]) - m.yaw) * turn;
  return next;
}

/** Rise or settle onto steps without snapping the camera. */
export function stepRise(delta: number, velocity: Vector, dt: number) {
  const limit = Math.max(3, Math.hypot(velocity[0], velocity[2]) * 1.2) * dt;
  return Math.max(-limit, Math.min(limit, delta));
}

/** The small initial rise is collision checked by the caller, as is the rest of the arc. */
export function takeOff(m: Motion, height = 1, gravity = 1) {
  m.vel[1] = JUMP_SPEED * Math.sqrt(height * gravity);
  return JUMP_LIFT * height;
}

const STILL: Vector = [0, 0, 0];

/** Keep takeoff momentum. Only forward/back input along the launch heading steers in midair. */
export function airVelocity(m: Motion, forward: number, dt: number, acceleration = STILL, gravity = 1) {
  const v = m.vel, drag = 0.0032 * Math.hypot(v[0], v[1], v[2]);
  v[0] += (acceleration[0] - v[0] * drag) * dt;
  v[1] += (acceleration[1] - GRAVITY * gravity - v[1] * drag) * dt;
  v[2] += (acceleration[2] - v[2] * drag) * dt;
  v[0] += Math.sin(m.yaw) * forward * 2 * dt;
  v[2] += Math.cos(m.yaw) * forward * 2 * dt;
}

export function runningLanding(m: Motion) {
  return m.vel[0] * Math.sin(m.yaw) + m.vel[2] * Math.cos(m.yaw) >= 0.9 * m.runSpeed;
}

export const STAMINA = { idle: 0.36, walk: 0.24, run: 0.12, air: 0.04, sprint: 0.16, resume: 0.20 } as const;
export const STAMINA_EPS = 1e-9;

export class Endurance {
  private left = 1;
  private exhausted = false;
  get canSprint() { return !this.exhausted; }
  get stamina() { return this.left; }
  set stamina(value: number) {
    this.left = value < STAMINA_EPS ? 0 : value > 1 - STAMINA_EPS ? 1 : value;
    if (this.left === 0) this.exhausted = true;
    else if (this.left + STAMINA_EPS >= STAMINA.resume) this.exhausted = false;
  }

  step(m: Motion, dt: number, grounded: boolean, sprinting: boolean, recover = true) {
    if (!sprinting && this.left === 1) return;
    const speed = Math.hypot(m.vel[0], m.vel[2]);
    if (sprinting && speed > 0.1) this.stamina -= STAMINA.sprint * dt;
    else if (recover) {
      const running = speed > (Math.max(m.walkSpeed, SNEAK_SPEED) + m.runSpeed) / 2;
      const rate = !grounded ? STAMINA.air : speed < 0.1 ? STAMINA.idle : running ? STAMINA.run : STAMINA.walk;
      this.stamina += rate * dt;
    }
  }
}
