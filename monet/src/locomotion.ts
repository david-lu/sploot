/** Fey's on-foot physics in both games. Metres, seconds, Y up, yaw zero along +Z.
 * Each game resolves the resulting motion against its own surfaces. */
type Vector = [number, number, number];
export const HERO_HEIGHT = 1.7, CROUCH_DROP = 0.42;
export const PHYSICS_STEP = 1 / 120;
export const GRAVITY = 9.81;
export const STEP_UP = 0.4, STEP_DOWN = 0.6;
export const BRAKE = 6.5, SNEAK_SPEED = 2;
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

export function pace(m: Motion, walk: boolean, sprint: boolean) {
  return sprint ? m.sprintSpeed : walk ? m.walkSpeed : m.runSpeed;
}

/** Sprinting temporarily raises her. Jumping releases the crouch. A low ceiling overrides both. */
export function crouchStep(current: number, requested: boolean, sprint: boolean, action: boolean, dt: number, roomToStand: () => boolean) {
  const sneak = requested && !sprint && !action;
  const blocked = current > 0 && !sneak && !roomToStand();
  const amount = sneak || blocked ? Math.min(1, current + dt / 0.24)
    : action ? 0 : Math.max(0, current - dt / 0.18);
  return { amount, sneaking: sneak || blocked, blocked };
}

/** The camera's right is -X when facing +Z. */
export function cameraMove({ moveForward, moveRight, cameraYaw }: { moveForward: number; moveRight: number; cameraYaw: number }): [number, number] {
  const s = Math.sin(cameraYaw), c = Math.cos(cameraYaw);
  return [s * moveForward - c * moveRight, c * moveForward + s * moveRight];
}

const angle = (d: number) => Math.atan2(Math.sin(d), Math.cos(d));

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
