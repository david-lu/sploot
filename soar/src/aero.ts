/**
 * Fey's aerodynamics in the wingsuit: the coefficients and rates her flight
 * is made of. The game's step (flight.ts) and the equations of motion a
 * prediction integrates (flightPath.ts) both read them from here, so a
 * predicted path is a path she can actually fly.
 */
import { GRAVITY } from '../../monet/src/locomotion';

// Per unit mass: 0.5 · air density · wing area / mass.
export const K_AREA = 0.0045;
export const CL_SLOPE = 2.6; // per radian
export const CD0 = 0.07;
export const CD_INDUCED = 0.33;
export const AOA_DIVE = -0.36, AOA_GLIDE = 0.22, AOA_FLARE = 0.6;
/** Extra lift coefficient from bowing the suit down or cupping it to pull up. */
export const DIVE_CAMBER = 1.2, FLARE_CAMBER = 1.8;
/** Above this speed (m/s), the extra pitch rate from camber stops increasing. */
export const CAMBER_SPEED = 90;
/** How fast (1/s) her pitch and bank commands follow the stick. */
export const STICK = 14, BANK_RESPONSE = 9;
export const BANK_MAX = 1.15;
/** The air brake's extra drag coefficient. */
export const AIR_BRAKE = 1.3;
export const BRAKE_DRAG = K_AREA * (CD0 + AIR_BRAKE);
/** How fast (1/s) the tuck and the air brake follow their keys, and the suit opens. */
export const TUCK_RESPONSE = 4, BRAKE_RESPONSE = 5, SUIT_OPENS = 6;

/** How long she takes to come round in the air after a tumble (s): limbs gathered in, the suit spread again. */
export const RECOVER_TIME = 1.8;
/** How fast a full bank turns her, beyond the lift's turn (radians a second). */
export const TURN_RATE = 1.02;
/** Share of the turn driven by the requested bank while her body rolls into it. */
export const BANK_LEAD = 0.35;
/** How long that turn's rate takes to follow the bank (s): the momentum in a turn. */
export const SPIN_LAG = 0.12;
/** The side force when she slips sideways through the air, per unit mass and (m/s)² and radian of slip: what makes her go where she points. */
export const K_SIDE = 0.03;
/** Her attitude's stiffness (1/s²) in pitch (toward the angle of attack held), yaw (into the airflow) and roll (toward the bank held), and its damping (1/s). */
export const K_PITCH = 95, K_YAW = 55, K_ROLL = 75, TURN_DAMP = 13;
/** The most turning force on her (rad/s²; it saturates toward this), and the turning rate (rad/s) past which the air's resistance to it grows steeply. */
export const TORQUE_MAX = 60, TURN_SOFT = 5;
/** The most the sideways load of a stream leans her (m/s² of it counted). */
export const LEAN_LOAD = 1.2 * GRAVITY;
/** The steepest she'll bank, the keys and a stream's lean together. */
export const BANK_LIMIT = 1.3;
/** Her body's own drag with the suit closed, per unit mass and (m/s)². */
export const BODY_DRAG = 0.0032;

/** Lift by her angle of attack (radians). Past the stall it falls away to a flat plate's. */
export function liftCoefficient(alpha: number) {
  const aa = Math.abs(alpha);
  const facing = Math.max(0, Math.cos(alpha));
  return Math.sign(alpha) * (aa < 0.6 ? CL_SLOPE * aa : Math.max(0.4, CL_SLOPE * 0.6 - (aa - 0.6) * 3)) * facing;
}

/** Drag from her body, the lift she makes, the brake (its coefficient as open as it is) and the stall. */
export function dragCoefficient(cl: number, alpha: number, tuck: number, brake: number) {
  return CD0 * (1 - 0.4 * tuck) + CD_INDUCED * cl * cl + brake + 1.1 * Math.max(0, Math.sin(alpha) ** 2 - Math.sin(0.6) ** 2);
}

/** How far past a 27° descent her path is, 0 to 1 at straight down. Steeper, she holds her nose higher to pull out. */
export function steepness(sink: number, speed: number) {
  return Math.max(0, sink / speed - 0.45) / 0.55;
}
