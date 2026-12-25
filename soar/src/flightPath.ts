/**
 * Fey's free flight as a system of differential equations, y' = f(y), for
 * a solver (ode.ts) to integrate: where she goes if her controls stay as
 * they are. The same forces, torques and eased commands as the game's own
 * step in flight.ts, which advances them 1/120 s at a time. Read from here,
 * a whole trajectory costs a few dozen evaluations instead of hundreds of
 * steps, and its error is set by a tolerance instead of by the step.
 * (test/flightPath.test.ts holds the two to each other.)
 *
 * No landing assistance in here: that is a controller on top of the flight.
 */
import { GRAVITY as G } from '../../monet/src/locomotion';
import {
  AIR_BRAKE, AOA_DIVE, AOA_FLARE, AOA_GLIDE, BANK_LEAD, BANK_LIMIT, BANK_MAX, BANK_RESPONSE, BODY_DRAG, BRAKE_RESPONSE,
  CAMBER_SPEED, DIVE_CAMBER, FLARE_CAMBER, K_AREA, K_PITCH, K_ROLL, K_SIDE, K_YAW, LEAN_LOAD, RECOVER_TIME, SPIN_LAG, STICK,
  SUIT_OPENS, TORQUE_MAX, TUCK_RESPONSE, TURN_DAMP, TURN_RATE, TURN_SOFT, dragCoefficient, liftCoefficient, steepness,
} from './aero';
import { Dopri5, type Derivative } from './ode';
import { streamAt, type Vec3, type World } from './world';

/**
 * The state: her position, velocity, the way her body points and the way
 * her back faces (unit vectors), how fast she's turning (rad/s about each
 * world axis), and the commands that follow her controls: the angle of
 * attack held, the effort in the suit, the bank asked for, the turn her
 * bank has built up, the tuck, the air brake, the suit's spread and what's
 * left of coming round from a tumble.
 */
export const POS = 0, VEL = 3, FORWARD = 6, UP = 9, OMEGA = 12;
export const AOA = 15, PITCH = 16, LEAN = 17, SPIN = 18, TUCK = 19, BRAKE = 20, SUIT = 21, RECOVER = 22;
export const FLIGHT_SIZE = 23;

/** Her flight now, as that state. */
export function packFlight(
  out: Float64Array, pos: Vec3, vel: Vec3, forward: Vec3, up: Vec3, omega: Vec3,
  aoa: number, pitch: number, lean: number, spin: number, tuck: number, brake: number, suit: number, recover: number,
) {
  out.set(pos, POS); out.set(vel, VEL); out.set(forward, FORWARD); out.set(up, UP); out.set(omega, OMEGA);
  out[AOA] = aoa; out[PITCH] = pitch; out[LEAN] = lean; out[SPIN] = spin;
  out[TUCK] = tuck; out[BRAKE] = brake; out[SUIT] = suit; out[RECOVER] = recover;
  return out;
}

/** The controls a prediction holds for its whole length. */
export interface Held {
  /** The stick across (right +) and its pitch command after the player's own gains (pull +). */
  right: number;
  pull: number;
  brake: boolean;
  tuck: boolean;
  /** Which way is up for banking and turning: the world's, or the picture's when the camera steers. */
  up: Vec3;
}

/** How tight each part of the state must be for a path good to a few centimetres. */
export const FLIGHT_TOLERANCE = (() => {
  const absolute = new Float64Array(FLIGHT_SIZE).fill(1e-4);
  absolute.fill(0.01, POS, POS + 3);
  absolute.fill(0.01, VEL, VEL + 3);
  absolute.fill(1e-3, OMEGA, OMEGA + 3);
  return { relative: 1e-4, absolute };
})();

/** The equations of her flight in `world` with `held` controls. */
export function flightEquations(world: World, held: Held): Derivative {
  const still = !world.updrafts.length;
  const velocity: Vec3 = [0, 0, 0];
  return (_t, y, out) => {
    const vx = y[VEL], vy = y[VEL + 1], vz = y[VEL + 2];
    // Her axes, kept a proper frame whatever the solver's stage has done to them.
    let fx = y[FORWARD], fy = y[FORWARD + 1], fz = y[FORWARD + 2];
    const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    let ux = y[UP], uy = y[UP + 1], uz = y[UP + 2];
    const along = ux * fx + uy * fy + uz * fz;
    ux -= fx * along; uy -= fy * along; uz -= fz * along;
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    const wx = y[OMEGA], wy = y[OMEGA + 1], wz = y[OMEGA + 2];
    const aoa = y[AOA], pitch = y[PITCH], lean = y[LEAN], spin = y[SPIN];
    const tuck = y[TUCK], brake = y[BRAKE], suit = y[SUIT], recover = y[RECOVER];

    const s = Math.max(Math.sqrt(vx * vx + vy * vy + vz * vz), 0.5);
    const dx = vx / s, dy = vy / s, dz = vz / s;
    const steep = steepness(-vy, s);

    // The air she's in: what a stream adds, and the bend it carries her round.
    let sx = 0, sy = 0, sz = 0, bx = 0, by = 0, bz = 0;
    if (!still) {
      velocity[0] = vx; velocity[1] = vy; velocity[2] = vz;
      const wind = streamAt(world, y[POS], y[POS + 1], y[POS + 2], velocity);
      sx = wind.accel[0]; sy = wind.accel[1]; sz = wind.accel[2];
      bx = wind.bend[0]; by = wind.bend[1]; bz = wind.bend[2];
    }

    // The horizon she banks from: up, across her length, and to her right along it.
    const ax = held.up[0], ay = held.up[1], az = held.up[2];
    const fa = fx * ax + fy * ay + fz * az;
    let hx = ax - fx * fa, hy = ay - fy * fa, hz = az - fz * fa;
    const flat = Math.sqrt(hx * hx + hy * hy + hz * hz), hl = flat || 1;
    hx /= hl; hy /= hl; hz /= hl;
    const gx = fy * hz - fz * hy, gy = fz * hx - fx * hz, gz = fx * hy - fy * hx;
    const push = bx * gx + by * gy + bz * gz;
    const ride = Math.atan((LEAN_LOAD * Math.tanh(push / LEAN_LOAD)) / G);
    const hold = lean + ride * (1 - Math.abs(lean) / BANK_LIMIT);

    // The pilot: the commands ease toward the controls.
    const glide = AOA_GLIDE + (AOA_FLARE - AOA_GLIDE) * steep, dive = AOA_DIVE * (1 - steep);
    const level = Math.max(0, 1 - fa * fa);
    const trim = Math.min(AOA_FLARE, glide + 0.3 * Math.abs(Math.sin(hold)) * level + 0.25 * brake);
    const wanted = trim + ((held.pull > 0 ? AOA_FLARE : dive) - trim) * Math.min(1, Math.abs(held.pull));
    out[AOA] = STICK * (wanted - aoa);
    out[PITCH] = STICK * (held.pull - pitch);
    out[LEAN] = BANK_RESPONSE * (held.right * BANK_MAX - lean);
    out[TUCK] = TUCK_RESPONSE * ((held.tuck ? 1 : 0) - tuck);
    out[BRAKE] = BRAKE_RESPONSE * ((held.brake ? 1 : 0) - brake);
    out[SUIT] = (recover > 0 ? SUIT_OPENS * (1 - recover) ** 2 : SUIT_OPENS) * (1 - suit);
    out[RECOVER] = recover > 0 ? -1 / RECOVER_TIME : 0;

    // How she meets the air, and what it does to her: lift across her back,
    // drag, and the side force of slipping.
    const alpha = Math.atan2(-(dx * ux + dy * uy + dz * uz), dx * fx + dy * fy + dz * fz);
    const slip = Math.asin(Math.max(-1, Math.min(1, dx * rx + dy * ry + dz * rz)));
    const cl = liftCoefficient(alpha);
    const cd = dragCoefficient(cl, alpha, tuck, AIR_BRAKE * brake);
    const q = K_AREA * suit * (1 - 0.55 * tuck) * s * s;
    const camber = pitch * (pitch > 0 ? FLARE_CAMBER : DIVE_CAMBER * (1 - steep));
    const lift = q * (cl + camber * Math.max(0, Math.cos(alpha)) * Math.min(1, CAMBER_SPEED / s));
    const drag = q * cd + BODY_DRAG * s * s * (1 - suit);
    const side = -K_SIDE * (0.3 + 0.7 * suit) * s * s * Math.sin(slip);
    const kl = ux * dx + uy * dy + uz * dz;
    let lx = ux - dx * kl, ly = uy - dy * kl, lz = uz - dz * kl;
    const ll = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
    lx /= ll; ly /= ll; lz /= ll;
    const ks = rx * dx + ry * dy + rz * dz;
    let ex = rx - dx * ks, ey = ry - dy * ks, ez = rz - dz * ks;
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    ex /= el; ey /= el; ez /= el;
    const accelX = lx * lift - dx * drag + ex * side + sx;
    const accelY = ly * lift - dy * drag + ey * side + sy - G;
    const accelZ = lz * lift - dz * drag + ez * side + sz;

    // Her attitude: the air turns her to the angle of attack held and out of
    // any slip, and she rolls to the bank held. The force saturates and the
    // air resists turning.
    const air = Math.max(0.2, Math.min(1.5, (s / 40) ** 2)) * (0.25 + 0.75 * suit);
    const kp = K_PITCH * (aoa - alpha) * air, ky = -K_YAW * slip * air;
    const cosHold = Math.cos(hold), sinHold = Math.sin(hold);
    const tx = hx * cosHold + gx * sinHold, ty = hy * cosHold + gy * sinHold, tz = hz * cosHold + gz * sinHold;
    const rollError = Math.atan2(
      (uy * tz - uz * ty) * fx + (uz * tx - ux * tz) * fy + (ux * ty - uy * tx) * fz, ux * tx + uy * ty + uz * tz);
    const kr = K_ROLL * rollError * Math.min(1, flat * 3);
    let qx = rx * kp + ux * ky + fx * kr, qy = ry * kp + uy * ky + fy * kr, qz = rz * kp + uz * ky + fz * kr;
    const torque = Math.sqrt(qx * qx + qy * qy + qz * qz);
    if (torque > 1e-6) {
      const limit = (TORQUE_MAX * Math.tanh(torque / TORQUE_MAX)) / torque;
      qx *= limit; qy *= limit; qz *= limit;
    }
    const damp = TURN_DAMP * Math.max(0.5, air) * (1 + Math.sqrt(wx * wx + wy * wy + wz * wz) / TURN_SOFT);

    // Banked, all of her is swung round the vertical together: an arcade
    // turn whose rate follows her bank with some momentum.
    const bank = Math.atan2(
      (hy * uz - hz * uy) * fx + (hz * ux - hx * uz) * fy + (hx * uy - hy * ux) * fz, hx * ux + hy * uy + hz * uz) * Math.min(1, flat * 3);
    const turn = BANK_LEAD * Math.sin(lean) + (1 - BANK_LEAD) * Math.sin(bank);
    out[SPIN] = ((-TURN_RATE * turn / Math.sin(BANK_MAX)) * suit * Math.min(1, flat * 2) - spin) / SPIN_LAG;
    const ox = wx + spin * ax, oy = wy + spin * ay, oz = wz + spin * az;

    out[POS] = vx; out[POS + 1] = vy; out[POS + 2] = vz;
    out[VEL] = accelX + spin * (ay * vz - az * vy);
    out[VEL + 1] = accelY + spin * (az * vx - ax * vz);
    out[VEL + 2] = accelZ + spin * (ax * vy - ay * vx);
    out[FORWARD] = oy * fz - oz * fy; out[FORWARD + 1] = oz * fx - ox * fz; out[FORWARD + 2] = ox * fy - oy * fx;
    out[UP] = oy * uz - oz * uy; out[UP + 1] = oz * ux - ox * uz; out[UP + 2] = ox * uy - oy * ux;
    out[OMEGA] = qx - wx * damp + spin * (ay * wz - az * wy);
    out[OMEGA + 1] = qy - wy * damp + spin * (az * wx - ax * wz);
    out[OMEGA + 2] = qz - wz * damp + spin * (ax * wy - ay * wx);
  };
}

/** A reusable solver for her path ahead, with the controls it holds. */
export class FlightPath {
  readonly held: Held = { right: 0, pull: 0, brake: false, tuck: false, up: [0, 1, 0] };
  readonly state = new Float64Array(FLIGHT_SIZE);
  /** Where a caller keeps the state at an event it located. */
  readonly contact = new Float64Array(FLIGHT_SIZE);
  readonly solver: Dopri5;
  /** `longest` (s) bounds the gap between the points a caller gets to inspect. */
  constructor(world: World, longest = 0.25) {
    this.solver = new Dopri5(flightEquations(world, this.held), FLIGHT_SIZE, { ...FLIGHT_TOLERANCE, longest });
  }
}
