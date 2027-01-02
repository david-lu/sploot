/**
 * The wingsuit flyer: walking, jumping, and flying, with no renderer in it
 * (so it can move to sploot's engine as it is). Metres, seconds, y up.
 *
 * Flying, she's a rigid body: a position and velocity, and an attitude (which
 * way her head points and her back faces) with its own turning rate. The air
 * is still. It pushes on her by how she meets it: lift across her back by her
 * angle of attack, a side force when she slips sideways, drag; and it turns
 * her to meet it head on (she weathervanes, in pitch and in yaw), against her
 * own inertia. W and S bend the suit and set the angle of attack she holds.
 * A and D set the bank, and banked she swings her
 * nose into the turn. Each updraft carries her along its centreline
 * and around it, with less spin near the axis. It acts through a force
 * (world.streamAt). Carried up and round by one,
 * her motion climbs and curves, her nose follows it as it follows any change
 * in her motion, and she leans into the curve because she holds her wings
 * level to the load she feels, not to the horizon.
 */

import { BACK_OFF, CHAIN_RANGE, EXECUTE_CHEST, blocked, canSneakAttack, crossesBlock, type Blow, type Gunner, type Gunners, type Target } from './npcs';
import { CROUCH_DROP, HERO_HEIGHT } from './figureSize';
import {
  BRAKE, DEFAULT_PACE, Endurance, GRAVITY as G, PHYSICS_STEP, SNEAK_SPEED, STAMINA as MOVEMENT_STAMINA,
  STAMINA_EPS, STEP_DOWN, STEP_UP, GroundStance, airVelocity, cameraMove, groundVelocity, pace as groundPace,
  riseOn, runningLanding, stepRise, takeOff,
} from '../../monet/src/locomotion';
export { PHYSICS_STEP, SNEAK_SPEED };
import { Inventory } from './inventory';
import { CLIMB_TIME, LOWER_TIME, climbPosition, findLedge, lowerOverEdge, type Climb } from './ledge';
import { continuesSlope, gripWall, WALL_CATCH, WALL_LEAP, type WallClimb } from './wallClimb';
import {
  AIR_BRAKE, AOA_DIVE, AOA_FLARE, AOA_GLIDE, BANK_LEAD, BANK_LIMIT, BANK_MAX, BANK_RESPONSE, BODY_DRAG, BRAKE_DRAG,
  BRAKE_RESPONSE, CAMBER_SPEED, DIVE_CAMBER, FLARE_CAMBER, K_AREA, K_PITCH, K_ROLL, K_SIDE, K_YAW, LEAN_LOAD, RECOVER_TIME,
  SPIN_LAG, STICK, SUIT_OPENS, TORQUE_MAX, TUCK_RESPONSE, TURN_DAMP, TURN_RATE, TURN_SOFT, dragCoefficient, liftCoefficient,
  steepness,
} from './aero';
export { RECOVER_TIME };
import { FLIGHT_SIZE, FlightPath, packFlight } from './flightPath';
import { type Approach, BODY_RADIUS, CLEAR, CUSHION_MAX, ENTRY_BRAKE, FLIGHT_CONTACT, FLIGHT_RADIUS, LAND_EVERY, LAND_LOOK, LAND_SINK, LEDGE, SETTLE_MAX, TIME_COST, clearFlight, clearRunout, entrySpeed, findLanding, roomToLand } from './landingGuide';
import { Ragdoll, type RagName } from './ragdoll';
import { Walrus } from './walrus';
import { type Block, type Footing, type SurfaceHit, type Updraft, type Vec3, type World, blockBelow, fixedBelow, fixedFooting, floorBelow, hitBlock, movingBelow, streamAt, walkable } from './world';

export type Mode = 'ground' | 'air' | 'flying' | 'mounted' | 'crashed';
/** A controlled landing move, or getting up after a crash. */
export type Landing = 'soft' | 'run' | 'roll' | 'brace' | 'fourpoint' | 'getup';
export type RollStyle = 'shoulder' | 'tuck' | 'dive';

export interface Controls {
  /** Signed axes in [-1, 1]. Forward dives in flight, right banks right. */
  moveForward: number;
  moveRight: number;
  /** Sprint on foot, swim fast on the walrus, tuck in the wingsuit. */
  shift: boolean;
  /** Hold for small pitch corrections in the wingsuit. */
  finePitch?: boolean;
  /** Holding the bow uses the input clock and prevents recovery. */
  aimingBow?: boolean;
  /** Slow pace on foot or on the walrus. */
  walk?: boolean;
  /** Pressed this step (an edge, not held). */
  jump: boolean;
  summon?: boolean;
  /** Used only when calling the walrus to keep the start of his swim out of view. */
  inView?: (seat: Vec3) => boolean;
  /** The jump button held (Space or A). It brakes after release and a second press. */
  brake?: boolean;
  /** A separate brake can slow her even while the jump button is still held. */
  brakeTrigger?: boolean;
  /** Which way the camera looks (radians about y; 0 looks along +z), for walking and riding. */
  cameraYaw: number;
  /** Melee pressed this step. During a jump or together with jump, throw a spinning kick. */
  melee?: boolean;
  /**
   * Flying: the camera's right and up (world, unit). With these she's flown by the picture: its up is the up she
   * banks from and turns about, in place of the world's, so A and D turn her path to the left and right of the
   * screen and S and W up and down it, whichever way up or round she is. Without them, up is the world's.
   */
  steer?: [Vec3, Vec3];
  /** Up and down on the walrus or in noclip. */
  rise?: boolean; sink?: boolean;
  /** Noclip: the way the camera looks (world, unit): W goes along it, up or down as it points. Without it, level along cameraYaw. */
  look?: Vec3;
}

/** Noclip: how fast she goes (m/s), with Shift, and with C; and how quickly (1/s) she comes up to it or stops. */
export const NOCLIP_SPEED = 30, NOCLIP_FAST = 180, NOCLIP_SLOW = 4;
const NOCLIP_RESPONSE = 9;
const HEAD_RADIUS = 0.25;
/** Footing tolerances (m) at a seam, on a step, and when catching a ledge on descent. */
const SEAM = 0.12, FOOT_REACH = 0.3;

/** Speeds relative to the landing surface (m/s). */
const RUN_MIN_FORWARD = 3.5, ROLL_SPEED = 46, ROLL_DROP = 8;
const PLANT_SPEED = 1.5, PLANT_DROP = 4.5;
const ROLL_ANGLE = 40 * Math.PI / 180, ROLL_SLOPE = Math.tan(ROLL_ANGLE);
export { FLIGHT_CONTACT, LAND_LOOK };
/** Seconds to gather the suit. Feet-first entries need time to swing the legs underneath her. */
export const LAND_FOLD_LEAD = 0.08, RUN_FOLD_LEAD = 0.30;
const BRACE_LEAD = 0.18;
const CRASH_SPEED = 65, CRASH_DROP = 18;
/** Just above a steady glide with the air brake fully open (m/s). */
export const WALL_CATCH_SPEED = WALL_CATCH.speed;
/** Minimum upward component of a roof contact normal. */
const MIN_ROOF_NORMAL_Y = 0.9;
/** What a bolt costs her (of a health of 1: the sixth knocks her down), how long (s) she has to be left alone before it starts coming back, and how long (s) it takes to come all the way back. */
export const HIT_COST = 0.17, HEAL_AFTER = 2.5, HEAL_TIME = 4;
/**
 * Flying into something is judged by how fast she was going into it: the speed (m/s) along its face's normal, not
 * her airspeed. Under SCRAPE_SPEED it's a graze that costs nothing. Above it, it costs health in proportion, up to
 * IMPACT_COST just short of KNOCKOUT_SPEED. From KNOCKOUT_SPEED on, or once it takes the last of her health, she's
 * knocked out of the sky. Short of that she bounces off with BOUNCE of the speed she hit at, loses some of her speed
 * along the surface (up to SCRAPE_DRAG of it) and keeps flying.
 */
export const SCRAPE_SPEED = 4, KNOCKOUT_SPEED = 28, IMPACT_COST = 0.6;
const BOUNCE = 0.3, SCRAPE_DRAG = 0.25;
/** How far (m) she's set off a surface she's glanced off, so the next sweep starts clear of it. */
const CONTACT_SKIN = 0.02;

/** What flying into something at `closing` m/s (into its face) costs her, of a health of 1. */
export function impactCost(closing: number): number {
  if (closing <= SCRAPE_SPEED) return 0;
  return IMPACT_COST * Math.min(1, (closing - SCRAPE_SPEED) / (KNOCKOUT_SPEED - SCRAPE_SPEED));
}
/** Fractions of a full bar. Climbing costs per vertical metre, combat per
 * move and other movement rates per second. */
export const STAMINA = { ...MOVEMENT_STAMINA, climbPerMetre: 0.12, wallPerMetre: 0.055, wallLeap: 0.16,
  aim: 0.125, attack: 0.07, execute: 0.16 } as const;
const MIN_GRADE = 0.001; // Tolerate numerical noise when crossing a contour.
/** The straight flying kick, in metres from the target and above its roof. */
export const EXECUTE_REACH = 0.95, EXECUTE_HIGH = EXECUTE_CHEST - 0.05;
/**
 * Her combo, a strike after another: each one's clip, how long it takes (s; the clip a little quicker than it
 * was keyed), when in it the blow lands, and from when the next can cut in if it's been asked for. A lunging
 * right, a lunging left, two kicks, a crossing elbow, a crescent and a leaping uppercut.
 * In the air the swoop positions her hips. Each move has its own reach and height (m) and the fraction
 * of the clip where the striking hand or foot crosses the target. Lift (m/s) and forward pitch
 * (radians) shape the jump into the move.
 */
export const ATTACKS = [
  { clip: 'punch1', time: 0.78, hits: 0.26, chain: 0.42, air: { reach: 0.85, high: EXECUTE_CHEST - 0.18, contact: 0.27, lift: 7.6, pitch: 0.58 } },
  { clip: 'punch2', time: 0.78, hits: 0.26, chain: 0.42, air: { reach: 0.85, high: EXECUTE_CHEST - 0.18, contact: 0.28, lift: 7.6, pitch: 0.58 } },
  { clip: 'kick1', time: 0.74, hits: 0.27, chain: 0.44, air: { reach: EXECUTE_REACH, high: EXECUTE_HIGH, contact: 0.34, lift: 9, pitch: 0.35 } },
  { clip: 'kick2', time: 0.66, hits: 0.32, chain: 0.48, air: { reach: 1, high: EXECUTE_CHEST + 0.02, contact: 0.465, lift: 9.5, pitch: 0.18 } },
  { clip: 'elbow', time: 0.62, hits: 0.23, chain: 0.37, air: { reach: 0.44, high: EXECUTE_CHEST - 0.32, contact: 0.38, lift: 7.2, pitch: 0.38 } },
  { clip: 'crescent', time: 0.78, hits: 0.32, chain: 0.49, air: { reach: 0.78, high: EXECUTE_CHEST - 0.4, contact: 0.41, lift: 9.6, pitch: 0.25 } },
  { clip: 'punch3', time: 0.74, hits: 0.28, chain: 0.74, air: { reach: 0.8, high: EXECUTE_CHEST - 0.20, contact: 0.28, lift: 11, pitch: 0.1 } },
] as const;
const RIGHT_CROSS = 0, LEFT_CROSS = 1, FRONT_KICK = 2, SPIN_KICK = 3, ELBOW = 4, CRESCENT = 5, UPPERCUT = 6;
// Both orders alternate sides. Bring the later pair forward on the other
// lead so both combinations are visible against ordinary three-hit enemies.
const LEFT_OPENER = [ELBOW, CRESCENT, FRONT_KICK, SPIN_KICK, RIGHT_CROSS, LEFT_CROSS, UPPERCUT] as const;
/** Air-only moves stay outside the regular seven-hit sequence. */
const RISING_KICK = ATTACKS.length, SIDE_KICK = RISING_KICK + 1, JUMP_KICK = SIDE_KICK + 1;
export const AERIAL_ATTACKS = [
  ...ATTACKS,
  { clip: 'risingKick', time: 0.72, air: { reach: 0.84, high: EXECUTE_CHEST - 0.34, contact: 0.36, lift: 8.8, pitch: 0.24 } },
  { clip: 'sideKick', time: 0.74, air: { reach: 0.94, high: EXECUTE_CHEST, contact: 0.38, lift: 8.6, pitch: 0.15 } },
  { clip: 'jumpKick', time: 0.78, air: { reach: 1.06, high: EXECUTE_CHEST, contact: 0.5, lift: 3.35, pitch: 0.18 } },
] as const;
// Only the second punch and the spinning kick were authored on the left.
function strikesLeft(move: number, mirrored = false) {
  return (move === LEFT_CROSS || move === SPIN_KICK) !== mirrored;
}
function blowFor(move: number): Blow {
  const clip = AERIAL_ATTACKS[move].clip;
  if (clip === 'punch3' || clip === 'risingKick') return 'uppercut';
  return clip === 'punch1' || clip === 'punch2' || clip === 'elbow' ? 'punch' : 'kick';
}
/** Duration of the swoop (s), when she folds the suit (0-1), and her rebound (m/s back and up). */
export const EXECUTE_LONGEST = 2.2, EXECUTE_SHORTEST = 0.7, EXECUTE_FOLD = 0.7;
/** Time to rotate from a head-first dive into the attack, even on a close approach. */
export const EXECUTE_FOLD_TIME = 0.38;
export const EXECUTE_REBOUND = [3.5, 3.2] as const;
/** A flare, a slow knee lift, then a short drive into the kick. Times in seconds, speeds in m/s. */
const FLYBY_BRAKE = 0.32, FLYBY_WINDUP = 0.32, FLYBY_DRIVE = 0.115, FLYBY_SLOW = 3.2, FLYBY_SURGE = 5;
const FLYBY_FINISH = FLYBY_WINDUP * FLYBY_SLOW + FLYBY_DRIVE * FLYBY_SURGE / 2;
const FLYBY_KEEP = 0.6, FLYBY_RECOIL = 2.5;
export const FLYBY_RECOVERY = 0.44;
/** Entry speeds (m/s) for the two-foot dropkick and its maximum launch. */
const DROPKICK_SPEED = 300 / 3.6, DROPKICK_MAX = 450 / 3.6;
/**
 * A chain: after a kill, while she's coming off it and for CHAIN_WINDOW seconds after she's down, F goes for the
 * next. A hop takes the time to wind up plus the travel time, with a push forward and up (m/s) off a roof.
 */
export const CHAIN_WINDOW = 0.9, CHAIN_SPEED = 45, CHAIN_LEAP = [12, 9] as const;
/** On longer crossings, touch down once and spring off the roof into the next strike. */
const CHAIN_STEP_DISTANCE = 4, CHAIN_STEP_SPEED = 7.5;
/** The uppercut's hips turn past 180° this long after impact. Finish that turn before blending. */
const UPPERCUT_TURN = 0.22;

/** Only the outgoing clip and its clock cross a combo boundary, never the whole chain. */
type FollowThrough = { move: number; time: number; mirrored: boolean };
/** The knee leads the windup. Dropkick power is zero for a normal strike and one at full speed. */
export type AirPose = { mirrored: boolean; knee: 'L' | 'R'; dropkick: number };
type Execution = AirPose & {
  on: Vec3; move: number; phase: 'swoop' | 'rebound'; t: number; time: number; from: Vec3; vel: Vec3;
  yaw: number; turn: number; lead: number; previous?: FollowThrough & AirPose & { weight: number };
  /** Hips and takeoff velocity at t = lead. Keep the whole step inside the execution. */
  plant?: { pos: Vec3; vel: Vec3 };
};

/** Time relative to impact. Only the approach is guided. */
type Flyby = {
  t: number; previous: number; duration: number; side: 1 | -1;
  from: Vec3; forward: Vec3; up: Vec3; left: Vec3; dir: Vec3; correction: Vec3;
  distance: number; along: number; pull: number; gain: number; cruise: number; brake: number; power: number;
};

/** Smoothstep and its integral on [0, 1]. The same curve sets both her
 * speed and the distance she covers as she brakes and pushes off. */
const smooth = (u: number) => u * u * (3 - 2 * u);
const integral = (u: number) => u ** 3 * (1 - u / 2);
const flybyRecovery = (t: number) => smooth(Math.max(0, Math.min(1, (t - 0.07) / (FLYBY_RECOVERY - 0.07))));

/** How far off centre (radians) counts as a side approach. Positive yaw is to her left. */
const FLANK_ANGLE = 0.38;
function executionMove(flat: number, rise: number, angle: number, recent: readonly number[]) {
  const turn = Math.abs(angle);
  if (rise > flat * 0.18) return recent[0] === UPPERCUT ? RISING_KICK : UPPERCUT;
  if (rise < -flat * 0.8 || turn > Math.PI * 0.75) return SPIN_KICK;
  if (turn <= FLANK_ANGLE) return FRONT_KICK;
  if (flat < 2.2 && recent[0] !== ELBOW) return ELBOW;
  // After a front kick leave this angle open for a lunging punch.
  if (turn >= Math.PI / 4 && turn < Math.PI / 3 && recent[0] !== FRONT_KICK && !recent.includes(CRESCENT)) return CRESCENT;

  // Prefer a rising kick on a diagonal, a heel on a wide turn, and a lunge
  // in between. Both hands count as the same lunge when ruling out repeats.
  const choices = flat < 2 || turn < Math.PI / 4 ? [RISING_KICK, RIGHT_CROSS, SIDE_KICK]
    : turn > Math.PI * 7 / 12 ? [SIDE_KICK, RISING_KICK, RIGHT_CROSS]
    : flat >= CHAIN_STEP_DISTANCE ? [RIGHT_CROSS, SIDE_KICK, RISING_KICK] : [RIGHT_CROSS, RISING_KICK, SIDE_KICK];
  const move = choices.find(m => !recent.includes(m))!;
  return move === RIGHT_CROSS && angle < 0 ? LEFT_CROSS : move;
}
/** How far (m) a strike reaches in front of her. */
export const REACH = 1.5;
/** Reach to an opponent and length of a free step (m), plus seconds to
 * pivot on the supporting foot before contact. */
const FOOTWORK = {
  punch1: { range: 1.2, stride: 0.72, plant: 0.065 },
  punch2: { range: 1.2, stride: 0.72, plant: 0.065 },
  kick1:  { range: 1.6, stride: 0.54, plant: 0.14 },
  kick2:  { range: 1.5, stride: 0.58, plant: 0.17 },
  elbow:  { range: 1.02, stride: 0.65, plant: 0.075 },
  crescent: { range: 1.3, stride: 0.6, plant: 0.14 },
  punch3: { range: 1.1, stride: 0.7, plant: 0.11 },
} as const;
export type GroundStep = {
  elapsed: number;
  lead: 'L' | 'R'; plantAt: number; gap: number; travel: number; remaining: number;
};
export type GroundAim = GroundStep & { target: Gunner; last: Vec3; retreat: number; extra: number };
type GroundStrike = FollowThrough & { index: number; advancing: boolean };
type GroundAttack = GroundStrike & {
  leftLead: boolean; landed: boolean; sneak: boolean; previous?: GroundStrike; aim?: GroundAim;
  step?: GroundStep & { heading: number };
};
type JumpKick = FollowThrough & {
  hits: number; takeoff: number; heading: number; landed: boolean; queued: boolean; target?: Gunner; previous?: GroundStrike;
};
/** Fraction of a smooth step's remaining distance covered this tick. */
function stepFraction(t: number, dt: number, duration: number) {
  const curve = (u: number) => u >= 1 ? 1 : u * u * (3 - 2 * u);
  if (t >= duration) return 1;
  const from = curve((t - dt) / duration);
  return (curve(t / duration) - from) / (1 - from);
}

/** Speeds in m/s, acceleration and braking times in seconds. */
const LUNGE = { speed: 13, pursuit: 18, push: 0.04, brake: 0.085 };

/** Push off quickly, carry speed across the gap, then brake into the plant.
 * Integrate the velocity ramps so the last tick lands exactly on the mark. */
function lungeFraction(t: number, dt: number, duration: number) {
  if (t >= duration) return 1;
  const push = Math.min(LUNGE.push, duration * 0.25), brake = Math.min(LUNGE.brake, duration * 0.4);
  const left = (time: number) => {
    if (time < push) return duration - (push + brake) / 2 - time * time / (2 * push);
    const remaining = duration - time;
    return remaining < brake ? remaining * remaining / (2 * brake) : remaining - brake / 2;
  };
  return 1 - left(t) / left(t - dt);
}
type GetUp = 'standUp' | 'standUpFront' | 'standUpLeft' | 'standUpRight' | 'standUpSeated' | 'standUpKneeling' | 'standUpFolded';
/** How fast she can turn to the keys as she gets to her feet (radians a second). */
const GETUP_TURN = 6;
/** The shoulders catch rolls and pivots that leave the hips in place. */
const TORSO = ['hips', 'upperArmL', 'upperArmR'] as const;
const PIN_DISTANCE = 0.07, PIN_TIME = 2;
/** Fan out from the preferred direction when looking for a way clear. */
const EXIT_ANGLES = [0, 1, -1, 2, -2, 3, -3, 4].map(turn => turn * Math.PI / 4);
/** Seconds from contact (or the end of a tumble) to full control. A run-out remains steerable. */
export const LANDING_TIME = { soft: 0.48, run: 0.23, roll: 0.62, brace: 0.38, fourpoint: 0.54, getup: 0.95 };
/** The brake starts helping at LAND_FROM metres and has full authority at LAND_FULL.
 * Aim for LAND_SINK m/s at contact. Without a fixed target, allow more sink
 * per metre of height. The guide limits both the flare and the push down onto a roof. */
export const LAND_FROM = 70;
const LAND_FULL = 25, SINK_PER_M = 0.35, CUSHION = 30;
const SETTLE = 10;

/** Total speed and downward speed in m/s. Check the impact before choosing a landing move. */
export function landingFor(speed: number, drop: number, fromFlight = true): Exclude<Landing, 'getup'> | 'crash' {
  if (speed >= CRASH_SPEED || drop >= CRASH_DROP) return 'crash';
  const forward = Math.sqrt(Math.max(0, speed * speed - drop * drop));
  // A hand plant needs nearly still hips. A vertical drop with no travel
  // to roll through is absorbed on both boots, even with the suit open.
  if (forward <= PLANT_SPEED && drop <= PLANT_DROP) return drop < 2.5 ? 'soft' : 'fourpoint';
  if (forward < RUN_MIN_FORWARD) return 'brace';
  // Once she has room to carry a roll, a steep flight path can load
  // the landing leg too much for a stride even below the hard fall limit.
  const steep = fromFlight && drop > PLANT_DROP && drop >= forward * ROLL_SLOPE;
  return steep || speed >= ROLL_SPEED || drop > ROLL_DROP ? 'roll' : 'run';
}

function rollFor(speed: number, drop: number): RollStyle {
  if (speed < 28 || drop > 12) return 'tuck';
  return speed >= ROLL_SPEED && drop < 6 ? 'dive' : 'shoulder';
}

/** Speed left on her feet after folding the suit, in m/s. */
function runoutSpeed(landing: Landing, roll: RollStyle, horizontal: number, indoors = false) {
  if (indoors && landing === 'run') return Math.min(8, 0.22 * horizontal);
  const pace = landing === 'roll' ? { tuck: 6, shoulder: 8.5, dive: 9 }[roll]
    : landing === 'run' ? Math.min(8, 5 + 0.08 * horizontal) : 0;
  return Math.min(horizontal, pace);
}

const WORLD_UP: Vec3 = [0, 1, 0];
/** Seconds between solutions of her path ahead. */
const PATH_EVERY = 0.125;
const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: Vec3): Vec3 => { const l = len(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The outward normal of the face of a block nearest a point: the way out of it the shortest way. */
function nearestFace(b: Block, at: Vec3): Vec3 {
  let best = Infinity, n: Vec3 = [0, 1, 0];
  for (let c = 0; c < 3; c++) for (const s of [-1, 1]) {
    const d = s < 0 ? at[c] - b.min[c] : b.max[c] - at[c];
    if (d < best) { best = d; n = [0, 0, 0]; n[c] = s; }
  }
  return n;
}
/** v turned about a unit axis by an angle. */
const spun = (v: Vec3, k: Vec3, a: number): Vec3 => {
  const c = Math.cos(a), s = Math.sin(a), kv = dot(k, v) * (1 - c), x = cross(k, v);
  return [v[0] * c + x[0] * s + k[0] * kv, v[1] * c + x[1] * s + k[1] * kv, v[2] * c + x[2] * s + k[2] * kv];
};
const mix = (a: Vec3, sa: number, b: Vec3, sb: number): Vec3 => [a[0] * sa + b[0] * sb, a[1] * sa + b[1] * sb, a[2] * sa + b[2] * sb];
const ease = (x: number, to: number, rate: number, dt: number) => x + (to - x) * (1 - Math.exp(-rate * dt));

/** Match the get-up and heading to the last pose before freeing the ragdoll.
 * Read both shoulders and hips. The pelvis can face up while she's still on one shoulder. */
function getUpFor(points: Ragdoll['points']): { clip: GetUp; yaw: number } {
  const line = (a: RagName, b: RagName) => norm(mix(points[a].p, 1, points[b].p, -1));
  const up = line('neck', 'hips');
  const across = mix(line('upperArmL', 'upperArmR'), 1, line('upperLegL', 'upperLegR'), 1);
  const front = norm(cross(across, up)), left = cross(up, front);
  if (up[1] > 0.55 || (up[1] > 0.38 && front[1] > 0.55)) {
    // A raised chest with both feet ahead on the floor is a seated start.
    const feet = mix(mix(points.footL.p, 0.5, points.footR.p, 0.5), 1, points.hips.p, -1);
    const sitting = feet[1] > -0.34 && feet[0] * front[0] + feet[2] * front[2] > 0.09;
    return { clip: sitting ? 'standUpSeated' : 'standUpKneeling', yaw: Math.atan2(front[0], front[2]) };
  }
  // Match the line from hips to head. In the side poses her head is along ±x.
  const head = Math.atan2(up[0], up[2]);
  if (Math.abs(left[1]) > Math.abs(front[1])) {
    const onLeft = left[1] < 0;
    return { clip: onLeft ? 'standUpLeft' : 'standUpRight', yaw: head + (onLeft ? -1 : 1) * Math.PI / 2 };
  }
  if (front[1] < 0) {
    const thighs = mix(line('lowerLegL', 'upperLegL'), 0.5, line('lowerLegR', 'upperLegR'), 0.5);
    const folded = up[1] < -0.25 || dot(thighs, front) > 0.6;
    return { clip: folded ? 'standUpFolded' : 'standUpFront', yaw: head };
  }
  return { clip: 'standUp', yaw: Math.atan2(-up[0], -up[2]) };
}

export class Flyer {
  mode: Mode = 'ground';
  walrus: Walrus | null = null;
  walrusCooldown = 0;
  walrusJump = false;
  /** The hips. */
  pos: Vec3 = [0, 0, 0];
  vel: Vec3 = [0, 0, 0];
  /** Heading about y (0 faces +z). */
  yaw = 0;
  /** Independent gains for manual pitch. The glide and landing guide use neither. */
  diveStrength = 1;
  flareStrength = 1;
  /** The angle of attack the pilot's holding (the keys, eased). */
  aoa = AOA_GLIDE;
  /** Signed effort in the suit. Positive pulls up, negative pushes over. */
  private pitch = 0;
  get work() { return Math.abs(this.pitch); }
  /** The strike she's making (which of the combo, how far into it, whether it's landed), whether the next is asked for, and, on the step one lands, where and which way. */
  opponents?: Gunners;
  attack: GroundAttack | null = null;
  jumpKick: JumpKick | null = null;
  private attackNext: Controls | null = null;
  /** Switch sides at contact so queuing or cancelling a windup never spends a turn. */
  private nextLeft = false;
  strike: { at: Vec3; dir: Vec3; move: number; blow: Blow; dropkick: number; target?: Gunner; reach?: number; sneak?: boolean } | null = null;
  /** Her health (0-1): what a bolt takes some of, and what's left before one knocks her down. And how long (s) since she was last hit. */
  health = 1;
  hurt = 99;
  private readonly endurance = new Endurance();
  get stamina() { return this.endurance.stamina; }
  set stamina(value: number) { this.endurance.stamina = value; }
  get canSprint() { return this.endurance.canSprint; }
  get canDrawBow() { return this.endurance.canSprint; }
  get canAttack() { return this.stamina + STAMINA_EPS >= STAMINA.attack; }
  get canAffordExecution() { return this.stamina + STAMINA_EPS >= STAMINA.execute; }
  /** The way the last thing that hurt her was going (a unit vector, world), and how hard it was (0-1): what she flinches from. */
  hitDir: Vec3 = [0, 0, 1];
  hitPower = 0;
  /** Each time she's flown into something since main last took them: how fast she was going into it (m/s), what it cost her, and whether it knocked her out. */
  readonly bumps: { speed: number; cost: number; down: boolean }[] = [];
  /** The bend the streams are carrying her round (m/s², toward its inside): what she leans into. */
  bend: Vec3 = [0, 0, 0];
  lean = 0;
  /** Her bank as it is (about her own length, from the horizon), and the angle of attack and sideslip she's actually at. */
  bank = 0;
  /** Extra roll about her length for the landing guide's turn, in radians. */
  guideBank = 0;
  get visualBank() { return this.bank + this.guideBank; }
  alpha = 0;
  slip = 0;
  /** How fast her body's turning (radians a second, about each world axis). */
  omega: Vec3 = [0, 0, 0];
  /** The lean a stream's sideways push puts her in (radians, + right).*/
  ride = 0;
  /** How fast her bank's turning her (radians a second). */
  spin = 0;
  /** How strongly the current carries her (0-1) and its acceleration (m/s²). */
  nearLine = 0;
  stream: Vec3 = [0, 0, 0];
  tuck = 0;
  /** The air brake, 0 (off) to 1 (spread full into the wind), eased. */
  airBrake = 0;
  /** The wingsuit's spread, 0 (closed) to 1 (open), eased. */
  suit = 0;
  /** Strength of the assisted approach, eased from 0 to 1. */
  landAssist = 0;
  /** The assisted target or the current flight path's intersection. If only
   * the floor beneath her is known, landIn stays infinite. */
  touchdown: Vec3 | null = null;
  landHeight = Infinity;
  landIn = Infinity;
  /** Seconds to imminent contact, or Infinity. Independent of the brake’s distant target. */
  contactIn = Infinity;
  landAs: ReturnType<typeof landingFor> = 'soft';
  /** Descent below horizontal in radians, held through the recovery.
   * Use the incoming velocity relative to the surface, before braking. */
  landingAngle = 0;
  get foldLead() {
    if (this.landAs === 'run') return RUN_FOLD_LEAD;
    if (this.landAs === 'brace') return BRACE_LEAD;
    // An almost vertical roll starts with the boots underneath her.
    return this.landAs === 'roll' ? LAND_FOLD_LEAD + 0.17 * this.rollGather : LAND_FOLD_LEAD;
  }
  get rollGather() { return smooth(Math.max(0, Math.min(1, (this.landingAngle - 0.52) / 0.32))); }
  /** Turn into the travel direction unless she's dropping almost straight down. */
  get landingYaw() {
    const [vx, , vz] = this.vel;
    return Math.hypot(vx, vz) > 1 ? Math.atan2(vx, vz) : this.yaw;
  }
  /** What to correct before contact, for the HUD. */
  landingWarning: 'speed' | 'descent' | 'clearance' | null = null;
  /** The spot she's coming in on, once the auto-lander's found it on her path: held to while Space is. */
  private landingPlan: Approach | null = null;
  /** The solver that reads her path ahead, made the first time it's wanted. */
  private path?: FlightPath;
  private nextPathScan = 0;
  private pathFor = false;
  /** Where the last solution came down, and how long from now. */
  private pathSpot: Vec3 | null = null;
  private pathIn = Infinity;
  /** Seconds to the frame. Keep the suit gathered until she plants inside. */
  get windowIn() {
    const via = this.landingPlan?.via;
    if (!via || this.mode !== 'flying') return Infinity;
    const [vx, , vz] = this.vel;
    return ((via[0] - this.pos[0]) * vx + (via[2] - this.pos[2]) * vz) / Math.max(1, vx * vx + vz * vz);
  }
  /** Debug only. Never expose the unverified HUD projection or an uphill target. */
  get landingMarker() {
    const plan = this.landingPlan;
    if (!plan || this.mode !== 'flying') return null;
    return Math.min(this.pos[1], plan.lowest) >= plan.contact[1] + FLIGHT_CONTACT ? plan.contact : null;
  }
  private nextLandingScan = 0;
  private checkedProps?: number;
  private movingTarget = false;
  private foothold: Footing | null = null;
  /** Accumulated yaw from the floor alone, across physics and render ticks. */
  rideYaw = 0;
  get riding() { return this.foothold !== null; }
  get rideNormal() { return this.foothold?.normal; }

  private movingSupport() {
    const [x, y, z] = this.pos, feet = y - this.hip;
    const spot = movingBelow(this.world, x, feet + 0.05, z);
    return spot && Math.abs(spot.point[1] - feet) < 0.05 ? spot : null;
  }

  /** Sample the plane after any turn or flex of the support this tick.
   * The contact from the previous tick may face a different direction. */
  get groundNormal() {
    if (this.mode !== 'ground') return;
    const [x, y, z] = this.pos;
    const n = this.movingSupport()?.normal ?? this.world.solid?.footContact?.(x, y - this.hip, z)?.normal;
    return n && walkable(n) ? n : undefined;
  }
  /** The body's axes in the world while flying: where its head points and where its back faces. */
  bodyForward: Vec3 = [0, 0, 1];
  bodyUp: Vec3 = [0, 1, 0];
  /** Local vertical wind speed (m/s). */
  lift = 0;
  /** The strongest updraft here and its local share of peak strength (0-1). */
  updraft: Updraft | null = null;
  updraftShare = 0;
  airspeed = 0;
  /** Walk cycle phase (in strides), and how long in the current mode. */
  stride = 0;
  modeTime = 0;
  /** Hips over the soles, standing (m; set from the character once it's loaded). */
  hip = 0.95;
  /** 0 standing to 1 crouched. Keep pos at standing hip height for the foot probes. */
  private stance = new GroundStance();
  get crouch() { return this.stance.amount; }
  /** A strike needs full collision height even when it will finish low. */
  get wantsCrouch() { return this.stance.requested && !this.braking && !this.flightLanding && !this.busy; }
  get stealthSprint() { return this.stance.stealthSprint; }
  get sliding() { return this.stance.sliding; }
  private get freeToSlide() { return !this.busy && !this.flightLanding && !this.attack && !this.jumpKick && !this.execution; }
  get canSlide() {
    return this.mode === 'ground' && !this.noclip && this.freeToSlide && this.stance.canSlide(this, this.groundNormal);
  }
  toggleCrouch() {
    if (this.wall) this.wall.release = true;
    if (this.mode === 'ground' && !this.noclip) this.stance.toggle(this, this.groundNormal, this.freeToSlide);
  }
  get height() { return HERO_HEIGHT - CROUCH_DROP * this.crouch; }
  /** Walking, running and sprinting pace (m/s; set from the character's clips). */
  walkSpeed = DEFAULT_PACE.walk;
  runSpeed = DEFAULT_PACE.run;
  sprintSpeed = DEFAULT_PACE.sprint;
  /** Where the hips were before the last step: the picture's drawn between that and pos (renderPos), so it doesn't stutter at the frame rate. */
  prevPos: Vec3 = [0, 0, 0];
  renderPos: Vec3 | null = null;
  /** How far the picture is from the step before (0) to the last one (1). */
  renderAlpha = 1;
  /** Holds the lip in world space until her weight is on the upper floor. */
  climb: Climb | null = null;
  wall: WallClimb | null = null;
  /** A reachable hold while jumping or braking in flight. Only the pose anticipates the catch. */
  wallReach: WallClimb | null = null;
  private reachingHand?: number;
  /** Only a deliberate takeoff reaches for a wall. Consumed at the first catch. */
  private jumpAim: number | null = null;
  get climbing() { return !!(this.wall || this.climb); }
  get climbHeading() { return (this.climb?.lower?.wall ?? this.wall)?.face.yaw; }
  /** How the last touchdown went (by its speed): a crouch, running it out, or a roll; and its speed (m/s). */
  landing: Landing = 'soft';
  rollStyle: RollStyle = 'shoulder';
  /** A short landing with no request to keep moving. Commit to the
   * hands on the approach, then allow a stride out of the shoulder turn. */
  rollStop = false;
  landSpeed = 0;
  /** Braking on her feet (a landing's speed being shed). */
  braking = false;
  /** How hard she came down at the last touchdown (m/s, down). */
  landDrop = 0;
  /** Why the last flight ended, for the HUD. */
  message = '';
  /** How long she's been tumbling. */
  crashTimer = 0;
  /** The heading the player's asked her to come round on (the keys, while she tumbles), if any; and, getting up, the one to turn to as she stands. */
  comeRound: number | null = null;
  /** How many times she's been lost below the world's bottom (and put back). */
  lost = 0;
  /** How long she's lain still, tumbling over (s). */
  stillFor = 0;
  private tumbleAnchor: { pose: Ragdoll['points']; time: number } | null = null;
  /** Last position under player control, before the tumble can carry her into a gap. */
  private crashFrom: Vec3 | null = null;
  /** The ragdoll while she's tumbling (built by the character, from where her joints are), and how fast she was going when she hit. */
  ragdoll: Ragdoll | null = null;
  crashVel: Vec3 = [0, 0, 0];
  /** The impact plane keeps the whole flying pose on the approach side when the ragdoll takes over. */
  crashSurface: Pick<SurfaceHit, 'point' | 'normal'> | null = null;
  /** Coming round in the air after a tumble: from 1 (just woken, still limp) down to 0 (flying again). */
  recover = 0;
  /** Held through the recovery, even when the player turns her as she stands. */
  getUpClip: GetUp = 'standUp';
  /**
   * An execution under way (execute): the keys aren't hers till it's done. Swooping (from where she was, going as
   * she was, along a curve that comes in at the gunner's chest), the suit folded and the strike thrown as she comes;
   * then off it, dropping onto its roof. `on` is where the gunner stands (its feet: the gunner's own array).
   */
  execution: Execution | null = null;
  flyby: Flyby | null = null;
  /** Keep the target pinned through the impact tick, then resume ordinary flight. */
  get executing() { return !!this.execution || (this.flyby !== null && this.flyby.t <= 0); }
  /** Completed hits in the current aerial chain. */
  chainCount = 0;
  /** Remember landed moves across separate dives, even after the chain window ends. */
  private recentExecutions: number[] = [];
  /** Seconds into the attack clip, aligned to contact even on a short hop. Negative before the windup. */
  get executionTime() {
    const e = this.execution;
    if (!e) return 0;
    const a = AERIAL_ATTACKS[e.move];
    const contact = a.air.contact * a.time;
    if (e.phase === 'rebound') return contact + e.t;
    if (!this.chainCount) return contact + e.t - e.time;
    // The running step already supplies the windup. Enter the clip with the shoulder
    // drawn back or the knee raised, skipping the standing stance and preparatory step.
    const span = e.time - e.lead, u = Math.max(0, e.t - e.lead) / span;
    if (e.plant && a.clip !== 'kick2') {
      const wind = a.clip.startsWith('punch') ? 0.1 : 0.15;
      return contact - wind * (1 - u * u);
    }
    // Short hops and the full spin use the complete windup.
    return u * (contact + (u - 1) * Math.min(span - contact, contact));
  }
  /** How strongly the flying kick or its follow-up is posed, from windup through recovery. */
  get kick() {
    const e = this.execution;
    if (!e) return 0;
    if (e.phase === 'rebound') {
      const hold = AERIAL_ATTACKS[e.move].clip === 'punch3' ? UPPERCUT_TURN : 0.08;
      return Math.max(0, 1 - Math.max(0, e.t - hold) / 0.28);
    }
    if (!this.chainCount) return Math.min(1, Math.max(0, this.executionTime / 0.16));
    const start = e.previous?.weight ?? 0;
    return start + (1 - start) * Math.min(1, e.t / 0.2);
  }
  /** How long (s) since the last execution was done (she's down off it): for chaining the next. */
  sinceExecution = 99;
  /** Estimated seconds to the roof beneath a descending rebound. */
  get reboundLandingIn() {
    const sink = -this.vel[1];
    if (sink <= 0) return Infinity;
    const gap = Math.max(0, this.altitude - this.hip);
    return (Math.sqrt(sink * sink + 2 * G * gap) - sink) / G;
  }
  /** Keep the chain window open even if she needs a moment to recover stamina. */
  get canChain() {
    return this.execution?.phase === 'rebound' || (!this.execution && this.sinceExecution < CHAIN_WINDOW && (this.mode === 'ground' || this.mode === 'air'));
  }
  get canExecute() {
    return this.canAffordExecution && !this.noclip && (this.canChain || (this.mode === 'flying' && !this.executing));
  }

  /** A controlled landing protects her briefly without losing an airborne pursuer. */
  get gunnerTarget(): Target {
    const busy = this.mode === 'ground' && this.busy;
    const mode = this.noclip || (busy && this.landing === 'getup') ? 'crashed' : this.mode === 'mounted' ? 'flying' : this.mode;
    const crouch = mode === 'ground' ? this.crouch : 0;
    const pos: Vec3 = crouch ? [this.pos[0], this.pos[1] - CROUCH_DROP * crouch, this.pos[2]] : this.pos;
    // Sliding lowers the target without granting the stealth of a quiet step.
    return { pos, vel: this.vel, mode, landing: busy && mode === 'ground', crouch: this.sliding ? 0 : crouch, executing: this.executing };
  }

  /**
   * Noclip: a tool for looking round, set with setNoclip. She goes where the keys say (W along the camera's look,
   * A and D to its sides, E or Space up, Q down; Shift fast, C slow) and through anything: nothing's solid to her,
   * nothing pulls on her (gravity, the updrafts), nothing hurts her, and the cloud at the bottom of the world
   * doesn't send her back. `vel` is still how she's moving.
   */
  noclip = false;

  constructor(readonly world: World) {
    this.checkpoint = world.spawn;
    this.respawn();
  }

  /** Where you start again after a crash or R: the tower, or the last sky platform you landed on. */
  checkpoint: { pos: Vec3; yaw: number };
  /** Distinguish a fresh spawn from a landing, even at the same position. */
  spawnId!: symbol;
  /** The sky platforms landed on so far (indices into world.blocks). */
  readonly landed = new Set<number>();
  readonly inventory = new Inventory();
  /** The platform just landed on, for the HUD (cleared once it's shown). */
  justLanded: Block | null = null;

  /**
   * Put her here, as she was (a shared link's place): flying, going this fast
   * this way (at a glide's speed if she wasn't moving), or on her feet.
   */
  placeAt(pos: Vec3, yaw: number, flying: boolean, vel: Vec3) {
    this.respawn();
    this.pos = [...pos]; this.prevPos = [...pos];
    this.yaw = yaw;
    this.bodyForward = [Math.sin(yaw), 0, Math.cos(yaw)];
    if (!flying) return;
    this.vel = len(vel) > 5 ? [...vel] : [Math.sin(yaw) * 58, -14, Math.cos(yaw) * 58];
    this.openSuit();
    this.suit = 1;
  }

  /** Back to the tower, the checkpoint too. */
  toTower() {
    this.checkpoint = this.world.spawn;
    this.respawn();
  }

  respawn() {
    this.spawnId = Symbol();
    this.walrus = null;
    this.walrusCooldown = 0;
    this.walrusJump = false;
    this.foothold = null;
    this.clearLandingTarget();
    this.landingWarning = null;
    this.climb = null;
    this.wall = null;
    this.stance.reset();
    this.health = 1; this.hurt = 99;
    this.stamina = 1;
    const s = this.checkpoint;
    this.pos = [s.pos[0], s.pos[1] + this.hip, s.pos[2]];
    this.vel = [0, 0, 0];
    this.yaw = s.yaw;
    this.airBrake = this.recover = this.airspeed = 0;
    this.bank = 0; this.lean = 0; this.aoa = AOA_GLIDE; this.suit = 0; this.tuck = 0; this.omega = [0, 0, 0];
    this.bodyForward = [Math.sin(this.yaw), 0, Math.cos(this.yaw)];
    this.bodyUp = [0, 1, 0];
    this.prevPos = [...this.pos];
    this.renderPos = null;
    this.ragdoll?.dispose(); this.ragdoll = null;
    this.endChain();
    this.recentExecutions.length = 0;
    this.nextLeft = false;
    this.attack = null; this.jumpKick = null; this.attackNext = null; this.strike = null;
    this.landing = 'soft'; this.landSpeed = this.landDrop = this.landingAngle = 0;
    this.rollStop = false;
    this.justLanded = null;
    this.contactIn = Infinity;
    this.braking = false;
    this.modeTime = 0;
    this.setMode('ground');
  }

  /**
   * Noclip on or off. On, she's taken from whatever she was doing (flying, walking, out cold) and hangs in the air
   * where she is. Off, she's let go there, from rest: she falls, and the suit opens as from any fall (or she's on
   * her feet, if there's a floor just under her).
   */
  setNoclip(on: boolean) {
    if (on === this.noclip) return;
    this.walrus = null;
    this.walrusJump = false;
    this.foothold = null;
    this.clearLandingTarget();
    this.climb = null;
    this.wall = null;
    this.noclip = on;
    this.ragdoll?.dispose(); this.ragdoll = null;
    this.endChain(); this.attack = null; this.jumpKick = null; this.strike = null;
    this.bank = 0; this.lean = 0; this.tuck = 0; this.airBrake = 0; this.omega = [0, 0, 0]; this.recover = 0;
    this.bodyForward = [Math.sin(this.yaw), 0, Math.cos(this.yaw)]; this.bodyUp = [0, 1, 0];
    this.landing = 'soft';
    this.vel = [0, 0, 0];
    this.setMode('air');
  }

  /** A step of noclip: the keys' way at the speed asked, eased to; no world. */
  private ghost(c: Controls, dt: number) {
    if (this.mode !== 'air') this.setMode('air');
    const look: Vec3 = c.look ?? [Math.sin(c.cameraYaw), 0, Math.cos(c.cameraYaw)];
    // (To the side: level, to the look's right. Looking straight up or down, the camera's heading's.)
    const flat = Math.hypot(look[0], look[2]);
    const right: Vec3 = flat > 1e-3 ? [-look[2] / flat, 0, look[0] / flat] : [-Math.cos(c.cameraYaw), 0, Math.sin(c.cameraYaw)];
    const f = c.moveForward, s = c.moveRight, u = (c.rise || c.brake ? 1 : 0) - (c.sink ? 1 : 0);
    const want: Vec3 = [look[0] * f + right[0] * s, look[1] * f + u, look[2] * f + right[2] * s];
    const l = len(want), amount = Math.min(1, Math.hypot(f, s, u));
    const speed = l > 1e-6 ? (c.shift ? NOCLIP_FAST : c.walk ? NOCLIP_SLOW : NOCLIP_SPEED) * amount / l : 0;
    const k = 1 - Math.exp(-NOCLIP_RESPONSE * dt);
    for (let i = 0; i < 3; i++) {
      this.vel[i] += (want[i] * speed - this.vel[i]) * k;
      // (Stopped is stopped: no creeping on at a millimetre a second.)
      if (!speed && Math.abs(this.vel[i]) < 1e-3) this.vel[i] = 0;
      this.pos[i] += this.vel[i] * dt;
    }
    // (She faces the way she's going, across the ground; hanging still or going straight up, the way she did.)
    if (Math.hypot(this.vel[0], this.vel[2]) > 1) this.yaw = Math.atan2(this.vel[0], this.vel[2]);
    this.bodyForward = [Math.sin(this.yaw), 0, Math.cos(this.yaw)]; this.bodyUp = [0, 1, 0];
    this.airspeed = len(this.vel);
    this.stream = [0, 0, 0]; this.bend = [0, 0, 0]; this.lift = 0; this.updraft = null; this.updraftShare = 0; this.nearLine = 0;
    this.recover = 0;
    this.suit = ease(this.suit, 0, 4, dt);
  }

  private endChain() {
    this.execution = null;
    this.flyby = null;
    this.chainCount = 0;
    this.sinceExecution = 99;
  }

  /** Find a foothold about a third of the way across, beside the robot falling away from her. */
  private chainPlant(aim: number, distance: number, duration: number, roof: number): Execution['plant'] {
    const x = Math.sin(aim), z = Math.cos(aim), turn = aim - this.yaw;
    const side = (Math.sin(turn) < 0 ? -1 : 1) * Math.max(0, 1.1 - 2.5 * Math.abs(Math.sin(turn)));
    const offsets = side && Math.cos(turn) > 0 ? [side, 0] : [0];
    for (const offset of offsets) {
      const px = this.pos[0] + x * distance + z * offset, pz = this.pos[2] + z * distance - x * offset;
      const floor = floorBelow(this.world, px, this.pos[1], pz, -0.25);
      const drop = this.pos[1] - floor - this.hip;
      if (drop >= 0 && drop < 1.6 && Math.abs(floor - roof) < 0.5) {
        // A short approach with a long follow-through must still move forward throughout the step.
        const speed = Math.min(CHAIN_STEP_SPEED, 2 * distance / duration);
        return { pos: [px, floor + this.hip, pz], vel: [x * speed, 0, z * speed] };
      }
    }
  }

  /** Fly past on the nearer side. The kick travels mostly across her flight
   * path, so the whole leg is visible from behind even in a dive. */
  private startFlyby(on: Vec3) {
    const speed = len(this.vel);
    if (speed < 1) return false;
    const forward = norm(this.vel), across = cross(this.bodyUp, forward);
    const left: Vec3 = len(across) > 1e-4 ? norm(across) : [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
    const up = norm(cross(forward, left));
    const chest = mix(on, 1, this.pos, -1);
    chest[1] += EXECUTE_CHEST;
    const side = dot(left, chest) >= 0 ? 1 : -1;
    const dir = norm(mix(left, side * 0.88, forward, 0.475));
    const travel = mix(chest, 1, dir, -AERIAL_ATTACKS[SIDE_KICK].air.reach);
    const distance = len(travel), along = dot(travel, forward);
    if (along <= 0) return false;

    // Reserve the final metre for the knee lift and extension. Shorten the
    // braking ramp on a close pass so she never has to double back.
    const cruise = Math.max(speed, 20, distance / (EXECUTE_LONGEST - FLYBY_WINDUP - FLYBY_BRAKE));
    const approach = Math.max(0, distance - FLYBY_FINISH);
    const brake = Math.min(FLYBY_BRAKE, 2 * approach / (cruise + FLYBY_SLOW));
    const duration = (approach - brake * (cruise + FLYBY_SLOW) / 2) / cruise + brake + FLYBY_WINDUP;
    // Approach just wide of boot reach, then drive the hips across the gap.
    const pull = side * Math.min(0.62, 0.16 * distance);
    const correction = mix(mix(travel, 1, forward, -along), 1, left, -pull);
    this.endChain();
    this.flyby = { t: -duration, previous: -duration, duration, side, left, up, forward, dir, from: [...this.pos],
      correction, distance, along, pull, cruise, brake, gain: speed * FLYBY_KEEP - FLYBY_RECOIL,
      power: 0.65 + 0.35 * Math.min(1, speed / DROPKICK_MAX) };
    this.clearLandingTarget();
    return true;
  }

  private flybyStep(pass: Flyby, c: Controls, dt: number) {
    pass.previous = pass.t;
    if (pass.t >= 0) {
      // Add only this tick's speed gain. The pilot has control again as
      // soon as the kick lands and can brake to forgo the acceleration.
      pass.t += dt;
      if (c.brakeTrigger || (c.brake && this.brakeArmed)) pass.gain = 0;
      const gain = pass.gain * (flybyRecovery(pass.t) - flybyRecovery(pass.previous));
      for (let i = 0; i < 3; i++) this.vel[i] += pass.forward[i] * gain;
      if (pass.t >= FLYBY_RECOVERY) this.flyby = null;
      this.fly(c, dt);
      return;
    }

    const before: Vec3 = [...this.vel];
    pass.t = Math.min(0, pass.t + dt);
    // Integrate the smooth change in speed backwards from contact. Even
    // starting within boot reach gets the full windup, with less travel.
    const remaining = -pass.t, scale = Math.min(1, pass.distance / FLYBY_FINISH);
    const drive = Math.max(0, 1 - remaining / FLYBY_DRIVE);
    const braking = Math.max(0, remaining - FLYBY_WINDUP);
    const brake = pass.brake ? Math.min(1, braking / pass.brake) : 0;
    const speed = scale * (FLYBY_SLOW + FLYBY_SURGE * smooth(drive))
      + (pass.cruise - FLYBY_SLOW) * smooth(brake);
    const toGo = scale * (remaining * FLYBY_SLOW + FLYBY_SURGE * FLYBY_DRIVE * (0.5 - integral(drive)))
      + (pass.cruise - FLYBY_SLOW) * (pass.brake * integral(brake) + Math.max(0, braking - pass.brake));

    // Ease the lateral correction separately, with no sideways drift at either end.
    const u = 1 - toGo / pass.distance, shift = smooth(u), rate = 6 * u * (1 - u);
    const push = pass.pull * smooth(drive), thrust = pass.pull * 6 * drive * (1 - drive) / FLYBY_DRIVE;
    for (let i = 0; i < 3; i++) {
      const along = pass.forward[i] * pass.along;
      this.pos[i] = pass.from[i] + along * u + pass.correction[i] * shift + pass.left[i] * push;
      this.vel[i] = (along + pass.correction[i] * rate) * speed / pass.distance;
    }
    this.bodyForward = norm(this.vel);
    this.bodyUp = norm(cross(this.bodyForward, pass.left));
    if (Math.hypot(this.bodyForward[0], this.bodyForward[2]) > 0.25) this.yaw = Math.atan2(this.vel[0], this.vel[2]);
    this.omega = [0, 0, 0]; this.spin = this.bank = this.lean = 0;
    this.tuck = ease(this.tuck, 0, 10, dt);
    // Keep the sideways push out of her flight frame.
    for (let i = 0; i < 3; i++) this.vel[i] += pass.left[i] * thrust;
    this.airBrake = ease(this.airBrake, braking < pass.brake && remaining > 0.2 ? 1 : 0, 16, dt);
    this.airspeed = len(this.vel);
    this.checkApproach();
    this.flightContact(dt, before);
    if (this.mode !== 'flying' || pass.t < 0) return;
    this.strike = { at: [...this.pos], dir: pass.dir, move: SIDE_KICK, blow: 'kick', dropkick: 0 };
    this.airspeed = FLYBY_RECOIL;
    for (let i = 0; i < 3; i++) this.vel[i] = pass.forward[i] * this.airspeed;
  }

  /** A flying guard gets a passing strike. Rooftop strikes can chain into leaps. */
  execute(on: Vec3, targetYaw?: number, airborne = false): boolean {
    if (!this.canExecute) return false;
    if (airborne && this.mode === 'flying') {
      if (!this.startFlyby(on)) return false;
      this.stamina -= STAMINA.execute;
      return true;
    }
    const dx = on[0] - this.pos[0], dz = on[2] - this.pos[2], flat = Math.hypot(dx, dz);
    const rise = on[1] + EXECUTE_CHEST - this.pos[1], chaining = this.canChain;
    const aim = flat > 1e-3 ? Math.atan2(dx, dz) : this.yaw;
    // Read her facing before she turns. Rebound velocity points back from the last hit.
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const delta = wrap(aim - this.yaw);
    // Both directions are equally short directly behind her. Pick the same foot across the yaw seam.
    const turn = Math.abs(delta) > Math.PI - 1e-6 ? Math.PI : delta;
    let angle = turn;
    if (!chaining) {
      // Only the opening dive uses the robot's exposed flank or the flight direction.
      const flank = targetYaw === undefined ? 0 : wrap(aim + Math.PI - targetYaw);
      if (Math.abs(flank) > Math.PI / 4) angle = flank;
      else if (Math.hypot(this.vel[0], this.vel[2]) >= 1) angle = wrap(aim - Math.atan2(this.vel[0], this.vel[2]));
    }
    // A same-level target's chest is above standing hip height even when she's already on its roof.
    const climb = chaining && on[1] + this.hip <= this.pos[1] + 0.01 ? Math.min(0, rise) : rise;
    // Lock in the speed before the guided swoop brakes. The two-foot variant
    // shares the front kick's contact clock, never the next jump's momentum.
    const speed = len(this.vel);
    const dropkick = chaining || speed < DROPKICK_SPEED ? 0
      : 0.6 + 0.4 * Math.min(1, (speed - DROPKICK_SPEED) / (DROPKICK_MAX - DROPKICK_SPEED));
    const move = dropkick ? FRONT_KICK : executionMove(flat, climb, angle, this.recentExecutions);
    const a = AERIAL_ATTACKS[move], clip = a.clip;
    // Straight follow-ups can strike with either leg. Keep the outside limb
    // on a flank and turn over the matching shoulder for a rear attack.
    const mirrored = dropkick ? angle < -FLANK_ANGLE : clip === 'kick1' ? this.nextLeft
      : clip === 'sideKick' || clip === 'risingKick' || clip === 'crescent' || clip === 'elbow' ? angle < 0
      : chaining && clip === 'kick2' && turn < 0;
    let time: number, vel: Vec3, plant: Execution['plant'];
    let lead = this.execution && AERIAL_ATTACKS[this.execution.move].clip === 'punch3' ? Math.max(0, UPPERCUT_TURN - this.execution.t) : 0;
    if (chaining) {
      // Recheck at takeoff in case the marked robot has moved out of reach.
      const d = Math.hypot(flat, rise);
      if (d > CHAIN_RANGE) return false;
      let travel = d;
      const x = Math.sin(aim), z = Math.cos(aim);
      if (this.mode === 'ground') vel = [x * CHAIN_LEAP[0], a.air.lift, z * CHAIN_LEAP[0]];
      else {
        // Carry her sideways and upward momentum through the turn without moving away from the next robot.
        const away = Math.min(0, x * this.vel[0] + z * this.vel[2]);
        vel = [this.vel[0] - x * away, Math.max(0, this.vel[1]), this.vel[2] - z * away];
        if (flat >= CHAIN_STEP_DISTANCE) {
          const step = (flat - a.air.reach) * 0.32, duration = Math.max(lead + 0.22, 0.3);
          plant = this.chainPlant(aim, step, duration, on[1]);
          if (plant) {
            lead = duration;
            // A late press can catch her already descending.
            vel[1] = Math.max(this.vel[1], -2 * (this.pos[1] - plant.pos[1]) / lead);
            travel -= step;
          }
        }
      }
      time = plant ? 0.25 + travel / CHAIN_SPEED : Math.max(a.air.contact * a.time + 0.08, 0.3 + travel / CHAIN_SPEED);
      if (a.clip === 'kick2') time += 0.09; // Room for the airborne turn.
      this.setMode('air');
    } else {
      const d = Math.hypot(dx, on[1] - this.pos[1], dz);
      time = Math.min(EXECUTE_LONGEST, Math.max(EXECUTE_SHORTEST - 0.16 * dropkick, (d / Math.max(speed, 25)) * 1.25));
      this.chainCount = 0;
      vel = [...this.vel];
      // A fast dive triggered just above a roof mustn't overshoot the contact height.
      const drop = this.pos[1] - (on[1] + a.air.high);
      vel[1] = Math.max(vel[1], -2 * Math.max(0, drop) / time);
    }
    const old = this.execution;
    const previous = old ? { move: old.move, mirrored: old.mirrored, knee: old.knee, dropkick: old.dropkick, time: this.executionTime, weight: this.kick } : undefined;
    // A punch can carry the knee already raised in flight. A step or kick sets a new lead.
    const knee = old && !plant && clip.startsWith('punch') ? old.knee : strikesLeft(move, mirrored) ? 'L' : 'R';
    this.execution = { on, move, phase: 'swoop', t: 0, time: time + lead, from: [...this.pos], vel, yaw: this.yaw, turn, mirrored, knee, dropkick, lead, previous, plant };
    this.flyby = null;
    this.attack = null; this.jumpKick = null; this.attackNext = null; this.strike = null; this.sinceExecution = 99;
    this.stamina -= STAMINA.execute;
    return true;
  }

  /** Where her hips are at contact, closer for a punch than a kick. */
  private executeSpot(): Vec3 {
    const e = this.execution!, on = e.on;
    let dx = e.from[0] - on[0], dz = e.from[2] - on[2];
    const l = Math.hypot(dx, dz);
    if (l < 1e-3) { dx = -Math.sin(e.yaw); dz = -Math.cos(e.yaw); } else { dx /= l; dz /= l; }
    const { clip, air: { reach, high } } = AERIAL_ATTACKS[e.move];
    // The chase camera is directly behind a dive. Come in slightly to one
    // side so the rising boot clears the shawl in that view.
    if (clip === 'risingKick' && !this.chainCount) {
      const s = e.mirrored ? -0.5 : 0.5, c = Math.cos(Math.PI / 6);
      [dx, dz] = [dx * c - dz * s, dz * c + dx * s];
    }
    const distance = e.dropkick ? 0.86 : reach;
    return [on[0] + dx * distance, on[1] + high, on[2] + dz * distance];
  }

  /**
   * Follow a Hermite curve into the strike. Count it once at contact, then rebound onto the roof
   * under her own weight unless she chains straight into the next leap.
   */
  private executeStep(dt: number) {
    const e = this.execution!;
    e.t += dt;
    if (e.phase === 'swoop') {
      // Both arcs meet with the same velocity as she passes over the planted foot.
      const down = e.t < e.lead ? e.plant : undefined, start = down ? undefined : e.plant;
      const from = start?.pos ?? e.from, vel = start?.vel ?? e.vel, offset = start ? e.lead : 0;
      const T = down ? e.lead : e.time - offset, u = Math.min(1, (e.t - offset) / T);
      const spot = this.executeSpot(), to = down?.pos ?? spot;
      const ax = spot[0] - e.on[0], az = spot[2] - e.on[2], al = Math.hypot(ax, az) || 1;
      // On a short hop, limit both ends of the curve so she doesn't pass the target and double back.
      const limit = 1.5 * Math.hypot(to[0] - from[0], to[2] - from[2]) / T;
      const launch = Math.min(1, limit / Math.max(1, Math.hypot(vel[0], vel[2])));
      const arrive = Math.min(16 + 22 * e.dropkick, start ? 0.8 * limit : limit);
      const end: Vec3 = down?.vel ?? [(-ax / al) * arrive, -4, (-az / al) * arrive];
      const u2 = u * u, u3 = u2 * u, h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
      const d00 = 6 * u2 - 6 * u, d10 = 3 * u2 - 4 * u + 1, d01 = -6 * u2 + 6 * u, d11 = 3 * u2 - 2 * u;
      for (let i = 0; i < 3; i++) {
        const v0 = i === 1 ? vel[i] : vel[i] * launch;
        this.pos[i] = h00 * from[i] + h10 * v0 * T + h01 * to[i] + h11 * end[i] * T;
        this.vel[i] = (d00 * from[i] + d10 * v0 * T + d01 * to[i] + d11 * end[i] * T) / T;
      }
      if (start) {
        // Build lift as the knee extends. The extra arc has zero slope at both ends,
        // preserving the running step and the velocity into the strike.
        const arc = u * (1 - u), lift = 2 * AERIAL_ATTACKS[e.move].air.lift;
        const drive = 0.65 + 0.7 * u;
        this.pos[1] += lift * T * arc * arc * drive;
        this.vel[1] += lift * arc * (2 * (1 - 2 * u) * drive + 0.7 * arc);
      }
      const v = this.vel, s = len(v) || 1;
      this.airspeed = s;
      // Turn out of the last strike along the short arc, finishing before contact.
      const aim = Math.atan2(-ax, -az), turn = Math.min(1, e.t / (e.plant ? e.lead : e.time * EXECUTE_FOLD));
      const angle = this.chainCount ? e.turn : Math.atan2(Math.sin(aim - e.yaw), Math.cos(aim - e.yaw));
      this.yaw = e.yaw + angle * turn * turn * (3 - 2 * turn);
      // (Her body along her path, back up: as she flies.)
      const f: Vec3 = [v[0] / s, v[1] / s, v[2] / s];
      this.bodyForward = f;
      this.bodyUp = norm(cross(f, [Math.cos(this.yaw), 0, -Math.sin(this.yaw)]));
      this.bank = this.guideBank = 0; this.lean = 0; this.omega = [0, 0, 0];
      this.tuck = Math.min(1, Math.max(0, (u - 0.3) / 0.3));
      if (this.mode === 'flying' && (u >= EXECUTE_FOLD || T - e.t <= EXECUTE_FOLD_TIME)) this.setMode('air');
      if (down || u < 1) return;
      const dir: Vec3 = [-ax / al, 0, -az / al];
      this.strike = { at: [...this.pos], dir, move: e.move, blow: blowFor(e.move), dropkick: e.dropkick };
      if (!e.dropkick) this.nextLeft = !strikesLeft(e.move, e.mirrored);
      this.recentExecutions.unshift(e.move === LEFT_CROSS ? RIGHT_CROSS : e.move);
      if (this.recentExecutions.length > 2) this.recentExecutions.pop();
      this.chainCount++;
      this.vel = [-dir[0] * EXECUTE_REBOUND[0], EXECUTE_REBOUND[1], -dir[2] * EXECUTE_REBOUND[0]];
      this.tuck = 0;
      e.phase = 'rebound'; e.t = 0;
      return;
    }
    // Off it, and down.
    this.yaw = Math.atan2(e.on[0] - this.pos[0], e.on[2] - this.pos[2]);
    this.fall({ moveForward: 0, moveRight: 0, shift: false, jump: false, cameraYaw: this.yaw }, dt);
    if (this.mode !== 'air' || e.t > 4) { this.execution = null; this.sinceExecution = 0; }
  }

  private setMode(m: Mode) {
    this.jumpAim = null;
    this.wallReach = null;
    if (m === this.mode) return;
    if (m !== 'flying') this.walrusJump = this.mode === 'mounted' && m === 'air';
    if (this.mode === 'mounted') this.walrus?.leave();
    this.stance.reset();
    if (m !== 'air') this.jumpKick = null;
    if (m !== 'flying') this.flyby = null;
    this.mode = m; this.modeTime = 0;
  }

  /** Height of the hips above whatever is under them. */
  get altitude() {
    const [x, y, z] = this.pos;
    const floor = floorBelow(this.world, x, y, z);
    return y - (this.mode === 'ground' || this.mode === 'air' ? this.supportAcrossProps(floor, y) : floor);
  }
  /** The control hint and the simulation use the same clearance above a roof. */
  get canOpenSuit() { return this.mode === 'air' && !this.noclip && !this.climbing && this.altitude > 6; }
  private get canBoard() {
    return !this.noclip && this.mode !== 'crashed' && !this.busy && !this.attack && !this.jumpKick && !this.execution && !this.flyby;
  }
  get canSummon() { return !this.walrusCooldown && this.canBoard; }
  get canMount() { return !!this.walrus && this.canBoard && this.walrus.withinReach(this); }

  /** The same button can still board the walrus, open the wingsuit or brake while aiming. */
  acceptsJumpPress(aimingBow = false) {
    return !aimingBow || this.mode === 'air' || this.mode === 'flying' || this.canMount;
  }

  private catchWalrus(height: number) {
    if (!this.walrus || !this.canBoard) return false;
    const landing = this.walrus.landingPoint(this, height);
    const contact = landing ?? this.walrus.grabPoint(this);
    if (!contact) return false;
    this.pos = contact;
    this.mount(!landing);
    return true;
  }

  private mount(jumping = false) {
    const walrus = this.walrus!;
    walrus.board(this, jumping);
    this.endChain();
    this.foothold = null;
    this.braking = false;
    this.landingWarning = null;
    this.airBrake = this.tuck = this.bank = this.lean = 0;
    this.setMode('mounted');
    walrus.carry(this);
  }

  private rideWalrus(c: Controls) {
    this.walrus!.carry(this);
    if (!c.jump || this.walrus!.entry) return;
    // Keep the escape jump while enemies are engaged or a hit is fresh.
    const enemies = this.opponents;
    const fighting = this.hurt < HEAL_AFTER || this.sinceExecution < CHAIN_WINDOW || !!c.melee
      || !!enemies?.awake.some(g => g.hostile && !g.down && !g.pinned)
      || !!enemies?.bolts.length || !!enemies?.missiles.length;
    this.walrus!.jumpOff(this, c, fighting);
    this.setMode('air');
    this.jumpAim = this.yaw;
  }
  get canJumpKick() {
    return this.canAttack && this.mode === 'air' && !this.noclip && !this.climbing && !this.execution && !this.jumpKick
      && this.altitude <= this.hip + 1.8 && this.reboundLandingIn >= 0.27;
  }

  private updateStamina(dt: number, sprinting: boolean) {
    if (this.mode !== 'crashed') this.endurance.step(this, dt, this.mode === 'ground', sprinting,
      !this.attack && !this.jumpKick && !this.executing);
  }

  step(c: Controls, dt: number, others: readonly Ragdoll[] = []) {
    // Down through the cloud at the bottom of the world, she's lost: back where she last started from.
    if (!this.noclip && this.world.bottom !== undefined && this.pos[1] < this.world.bottom) { this.lost++; this.respawn(); }
    // Draw from the same step even if several gunners are tumbling with her.
    Ragdoll.stepAll(dt, this.ragdoll ? [this.ragdoll, ...others] : others, this.world.solid?.rapier);
    this.prevPos = [...this.pos];
    // Keep the chosen entry through touchdown, even if the stick moves
    // while the palms are reaching for the ground.
    const rollingIn = this.mode === 'flying' && this.landAs === 'roll' && this.rollStyle === 'tuck' && Number.isFinite(this.contactIn);
    this.contactIn = Infinity;
    // Once she's reached out, steering through centre mustn't swap hands.
    this.reachingHand = this.wallReach?.flightCatch?.lead;
    this.wallReach = null;
    // (Her health, coming back once she's been left alone a moment.)
    this.hurt += dt;
    if (this.hurt > HEAL_AFTER && this.mode !== 'crashed') this.health = Math.min(1, this.health + dt / HEAL_TIME);
    if (this.mode !== 'ground' || this.busy) { this.attack = null; this.attackNext = null; this.strike = null; }
    this.modeTime += dt;
    if (this.walrusCooldown > 0) {
      this.walrusCooldown -= dt;
      if (this.walrusCooldown < 1e-8) this.walrusCooldown = 0;
    }
    if (this.noclip) { this.ghost(c, dt); return; }
    if (c.summon && this.canSummon) {
      const called = Walrus.summon(this, c.cameraYaw, c.inView);
      if (called) {
        this.walrus = called;
        this.walrusCooldown = 10;
      }
    }
    this.walrus?.step(this, c, dt);
    // Walk in the surface's frame. Move the old foothold first, including
    // the turn and the flex at that triangle, then apply her own stride.
    const ride = this.foothold;
    const carried = ride?.at(0);
    if (carried) {
      this.pos[0] = carried[0]; this.pos[1] = carried[1] + this.hip; this.pos[2] = carried[2];
      const turn = ride?.turn?.(0) ?? 0;
      if (turn) {
        this.yaw += turn;
        this.rideYaw += turn;
        const [x, , z] = this.vel, cos = Math.cos(turn), sin = Math.sin(turn);
        this.vel[0] = x * cos + z * sin;
        this.vel[2] = z * cos - x * sin;
        c = { ...c, cameraYaw: c.cameraYaw + turn };
      }
    }
    const st = streamAt(this.world, this.pos[0], this.pos[1], this.pos[2], this.vel);
    this.stream = st.accel; this.bend = st.bend; this.lift = st.lift; this.updraft = st.updraft; this.updraftShare = st.share; this.nearLine = st.line;
    this.sinceExecution += dt;
    if (this.chainCount && !this.execution && !this.canChain) this.endChain();
    let stride: { sprinting: boolean; ascent: number } | undefined;
    const onWall = this.wall;
    if (c.jump && !this.acceptsJumpPress(c.aimingBow)) c = { ...c, jump: false };
    // A stationary press still climbs on from the ground. Directional
    // jumps get a real takeoff and only board if they reach the animal.
    if (c.jump && !c.melee && this.mode === 'ground' && !c.moveForward && !c.moveRight && this.canMount) this.mount();
    else if (this.flyby) this.flybyStep(this.flyby, c, dt);
    else if (onWall) this.wallStep(onWall, c, dt);
    else if (this.climb) this.climbStep(this.climb, dt);
    else if (this.execution) this.executeStep(dt);
    else switch (this.mode) {
      case 'ground': stride = this.walk(c, dt); break;
      case 'air': this.fall(c, dt); break;
      case 'flying':
        this.fly(c, dt);
        if (this.landAs !== 'roll' || this.rollStyle !== 'tuck') this.rollStop = false;
        else if (!rollingIn) this.rollStop = (this.landingAngle >= ROLL_ANGLE || !!c.brakeTrigger) &&
          Math.hypot(c.moveForward, c.moveRight) < 0.1;
        break;
      case 'mounted': this.rideWalrus(c); break;
      case 'crashed': this.tumble(c, dt); break;
    }
    if (stride && stride.ascent > 0) this.stamina -= STAMINA.climbPerMetre * stride.ascent;
    else if (!onWall && !this.wall && (!c.aimingBow || stride?.sprinting)) this.updateStamina(dt, !!stride?.sprinting);
    if (this.mode === 'ground') {
      this.foothold = this.movingSupport();
    } else {
      // A jump or a step over the edge keeps the motion of the launch point.
      if (ride && carried && this.mode !== 'mounted' && dt > 0) {
        for (let i = 0; i < 3; i++) this.vel[i] += (carried[i] - ride.point[i]) / dt;
      }
      this.foothold = null;
    }
    if (this.mode !== 'flying') this.clearLandingTarget();
    // (On her feet the suit's pose is gone in a moment: arms spread while she runs would read as a T-pose.)
    // (Coming round after a tumble, it opens slowly: she gathers herself first.)
    this.updateSuit(dt);
  }

  private updateSuit(dt: number) {
    this.recover = this.mode === 'flying' ? Math.max(0, this.recover - dt / RECOVER_TIME) : 0;
    const opening = this.recover > 0 ? SUIT_OPENS * (1 - this.recover) ** 2 : this.walrusJump ? 12 : SUIT_OPENS;
    this.suit = ease(this.suit, this.mode === 'flying' ? 1 : 0, this.mode === 'flying' ? opening : this.mode === 'ground' || this.climbing ? 16 : 4, dt);
  }

  /** Flight landings have an entry from prone. Ordinary jumps keep their own landing stride. */
  get flightLanding() {
    return this.mode === 'ground' && this.landSpeed > 0 && this.modeTime < LANDING_TIME[this.landing];
  }

  /** A planted hand holds her only through impact. She can move as soon as she pushes off. */
  get busy() {
    if (this.climbing || this.mode === 'mounted') return true;
    if (this.landing === 'soft') return this.flightLanding && this.modeTime < 0.19;
    return this.landing !== 'run' && this.mode === 'ground' && this.modeTime < LANDING_TIME[this.landing];
  }

  /** The marker and the press use the same short, clear approach. */
  sneakTarget(c: Controls): Gunner | null {
    if (this.mode !== 'ground' || this.noclip || this.busy || this.attack || this.jumpKick || c.jump ||
        !this.stance.requested || !this.crouch || (c.shift && this.canSprint) || !this.canAffordExecution) return null;
    const target = this.opponents?.meleeTarget(this.pos, this.hip, this.keyed(c) ?? this.yaw);
    return target && canSneakAttack(target, this.pos) && this.roomToStand() ? target : null;
  }

  private startAttack(c: Controls, prior?: GroundAttack, sneakTarget?: Gunner | null) {
    if (!this.canAttack) return;
    this.stamina -= sneakTarget ? STAMINA.execute : STAMINA.attack;
    const index = prior ? prior.index + 1 : 0;
    const leftLead = prior?.leftLead ?? this.nextLeft;
    const move = sneakTarget ? ELBOW : leftLead ? LEFT_OPENER[index] : index;
    const mirrored = strikesLeft(move) !== this.nextLeft;
    const previous = prior && { index: prior.index, advancing: prior.advancing, move: prior.move, time: prior.time, mirrored: prior.mirrored };
    const direction = this.keyed(c), advancing = !!sneakTarget || direction !== null;
    const a: GroundAttack = { index, advancing, leftLead, move, mirrored, time: 0, landed: false, sneak: !!sneakTarget, previous };
    if (!advancing) {
      this.vel[0] = this.vel[2] = 0;
      this.braking = false;
    }
    this.attack = a;
    this.attackNext = null;
    const heading = direction ?? this.yaw;
    const target = sneakTarget ?? this.opponents?.meleeTarget(this.pos, this.hip, heading, advancing);
    const m = ATTACKS[move], step = FOOTWORK[m.clip];
    const lead = this.nextLeft ? 'R' : 'L';
    if (!target) {
      // A moving opener already has a full walking or running stride.
      // Time the subsequent steps to the plant for each strike.
      if (!advancing || !prior) return;
      let gap = step.stride * Math.min(1, Math.hypot(c.moveForward, c.moveRight));
      // Leave room for the lead boot beyond the hips at a roof edge.
      const x = this.pos[0] + Math.sin(heading) * (gap + 0.6), z = this.pos[2] + Math.cos(heading) * (gap + 0.6);
      const feet = this.pos[1] - this.hip;
      if (Math.abs(floorBelow(this.world, x, feet + STEP_UP, z) - feet) > STEP_UP) gap = 0;
      a.step = { heading, elapsed: 0, lead, plantAt: m.hits - step.plant, gap, travel: 0, remaining: gap };
      return;
    }
    const gap = advancing ? Math.max(0, Math.hypot(target.pos[0] - this.pos[0], target.pos[2] - this.pos[2]) - step.range) : 0;
    // Only retime the windup. Leave the pivot and contact intact. Both
    // ramps cover half as much ground as travelling at peak speed.
    const windup = m.hits - step.plant;
    const drive = (LUNGE.push + LUNGE.brake) / 2 + gap / LUNGE.speed;
    const plantAt = advancing ? Math.max(windup * 0.78, drive) : windup;
    a.aim = { target, last: [...target.pos], retreat: 0, elapsed: 0, extra: plantAt - windup,
      lead, plantAt, gap, travel: 0, remaining: gap };
  }

  /** Follow one moving opponent until the blow lands. Hand control back after
   * contact without carrying lunge speed into the ordinary landing brake. */
  private approachOpponent(aim: GroundAim, step: typeof FOOTWORK[keyof typeof FOOTWORK], advancing: boolean, dt: number) {
    const g = aim.target, p = this.pos;
    this.braking = false;
    this.vel[0] = this.vel[2] = 0;
    const dx = g.pos[0] - p[0], dz = g.pos[2] - p[2], d = Math.hypot(dx, dz);
    if (g.down > 0 || g.pinned || Math.abs(g.pos[1] - (p[1] - this.hip)) > 0.4 || d < 0.01) return;
    const turn = Math.atan2(dx, dz) - this.yaw;
    this.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * stepFraction(aim.elapsed, dt, Math.min(0.15, aim.plantAt));
    if (!advancing || aim.elapsed - dt >= aim.plantAt || dt <= 0) return;
    // Allow for backpedalling up to contact, including the last fraction
    // of the swing when her foot is already planted.
    const radial = ((g.pos[0] - aim.last[0]) * dx + (g.pos[2] - aim.last[2]) * dz) / (d * dt);
    aim.last = [...g.pos];
    aim.retreat = ease(aim.retreat, Math.min(BACK_OFF, Math.max(0, radial)), 30, dt);
    const gap = Math.max(0, d - step.range + aim.retreat * (aim.plantAt + step.plant - aim.elapsed));
    // Leave headroom above the normal burst to catch a retreating target.
    const advance = Math.min(gap * lungeFraction(aim.elapsed, dt, aim.plantAt), LUNGE.pursuit * dt, Math.max(0, d - 0.96));
    this.advanceStep(aim, dx / d, dz / d, advance, gap, dt);
  }

  /** Both an aimed lunge and a free step stop on the last solid footing. */
  private advanceStep(step: GroundStep, dx: number, dz: number, advance: number, gap: number, dt: number) {
    const p = this.pos;
    if (advance > 0) {
      const x = p[0] + dx * advance, z = p[2] + dz * advance, feet = p[1] - this.hip;
      const floor = floorBelow(this.world, x, feet + STEP_UP, z);
      if (Math.abs(floor - feet) > STEP_UP || !this.roomToLand(x, floor, z)) return;
      this.vel[0] = dx * advance / dt;
      this.vel[2] = dz * advance / dt;
    }
    const x = p[0], z = p[2];
    this.moveFeet(dt);
    const moved = Math.hypot(p[0] - x, p[2] - z);
    step.travel += moved;
    step.remaining = Math.max(0, gap - moved);
  }

  /** Report the work done by the player, excluding motion of the floor. */
  private walk(c: Controls, dt: number) {
    if (this.busy) {
      // A roll carries her back onto her feet at a run. A planted hand stops her sooner.
      this.braking = this.landing === 'roll';
      // At the shoulder, either follow the roll into the next stride
      // or finish braking by the time the second boot comes down.
      if (this.rollStop && this.modeTime >= 0.19 && this.modeTime < 0.26 &&
          Math.hypot(c.moveForward, c.moveRight) >= 0.1) this.rollStop = false;
      const stopping = this.braking && this.rollStop && this.modeTime >= 0.26;
      const hs = Math.hypot(this.vel[0], this.vel[2]);
      const brake = stopping ? hs / Math.max(dt, 0.44 - this.modeTime + dt) : this.braking ? BRAKE : BRAKE * 1.3;
      const k = Math.max(0, hs - brake * dt) / Math.max(hs, 1e-6);
      this.vel[0] *= k; this.vel[2] *= k;
      // Turn into held input as her weight comes onto her feet.
      const want = this.landing === 'getup' && this.modeTime > LANDING_TIME.getup * 0.55 ? this.keyed(c) : null;
      if (want !== null) {
        let d = want - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += Math.max(-GETUP_TURN * dt, Math.min(GETUP_TURN * dt, d));
      }
      this.moveFeet(dt);
      return;
    }
    let [wx, wz] = cameraMove(c);
    const wl = Math.hypot(wx, wz);
    const n = wl || this.vel[0] || this.vel[2] ? this.groundNormal : undefined;
    const rise = riseOn(n, wx, wz);
    // A held sprint can resume on the level without a second press.
    const uphill = rise > MIN_GRADE * wl;
    if (uphill && c.shift) c = { ...c, shift: false };
    // Jumps and strikes bring her up. Under a low beam she has to
    // finish crossing before she can stand, even if she toggles crouch off.
    if (c.melee && !this.canAttack) c = { ...c, melee: false };
    const sneakTarget = c.melee ? this.sneakTarget(c) : null;
    const recovering = this.attack?.sneak && this.attack.landed;
    const action = c.jump || c.melee || (this.attack && !recovering) || this.jumpKick;
    const slideJump = this.sliding && c.jump;
    const stance = this.stance.step(c.shift && this.canSprint, !!action, this.braking || this.flightLanding,
      dt, () => this.roomToStand());
    if (stance.blocked && action) c = { ...c, jump: false, melee: false };
    // Melee: a strike, and pressed again while one's under way, the next of the combo as soon as this one's landed.
    this.strike = null;
    if (this.sliding) {
      this.stance.coast(this, wx, wz, dt, n);
      this.moveFeet(dt);
      this.stance.afterMove(this);
      return;
    }
    if (this.jumpKick) {
      const k = this.jumpKick;
      k.time += dt;
      // Carry a running approach through the plant. A standing kick only
      // picks up forward speed when her support foot leaves the roof.
      this.moveFeet(dt);
      if (k.time >= k.takeoff || this.mode === 'air') {
        k.takeoff = k.time;
        this.launchKick(k);
        this.vel[1] = AERIAL_ATTACKS[k.move].air.lift;
        this.rise(0.015);
        this.setMode('air');
      }
      return;
    }
    // Accept either button first when the two presses straddle a frame.
    if (c.jump && (!this.attack ? c.melee : (this.attack.aim?.elapsed ?? this.attack.time) < 0.08)) {
      this.startJumpKick(c);
      return;
    }
    if (c.melee) {
      if (!this.attack) this.startAttack(c, undefined, sneakTarget);
      // Remember the direction at the press, even if the key is released before the link.
      else this.attackNext = { ...c };
    }
    if (this.attack) {
      const a = this.attack, m = ATTACKS[a.move];
      const aim = a.aim;
      if (aim) {
        aim.elapsed += dt;
        // Meet the authored plant at normal playback speed, even for a
        // short, accelerated windup. The rest of the strike runs in real time.
        const u = Math.min(1, aim.elapsed / aim.plantAt);
        a.time = aim.elapsed - aim.extra * u * (1 + u - u * u);
        if (!a.landed) this.approachOpponent(aim, FOOTWORK[m.clip], a.advancing, dt);
      } else {
        a.time += dt;
        if (a.step && !a.landed && dt > 0) {
          const s = a.step, turn = s.heading - this.yaw;
          s.elapsed = a.time;
          this.braking = false;
          this.vel[0] = this.vel[2] = 0;
          this.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * stepFraction(s.elapsed, dt, s.plantAt);
          if (s.elapsed - dt < s.plantAt) {
            const advance = s.remaining * stepFraction(s.elapsed, dt, s.plantAt);
            this.advanceStep(s, Math.sin(s.heading), Math.cos(s.heading), advance, s.remaining, dt);
          }
        }
      }
      if (!a.landed && a.time >= m.hits) {
        a.landed = true;
        this.nextLeft = !strikesLeft(a.move, a.mirrored);
        // The standing haymaker lands at shoulder height. The lunge reaches higher.
        const punch = m.clip === 'punch1' || m.clip === 'punch2';
        const height = punch ? (a.advancing ? 0.47 : 1.14 - this.hip) : m.clip === 'elbow' ? 0.36 : 0.25;
        this.strike = { at: [this.pos[0], this.pos[1] + height, this.pos[2]], dir: [Math.sin(this.yaw), 0, Math.cos(this.yaw)],
          move: a.move, blow: blowFor(a.move), dropkick: 0, target: aim?.target, sneak: a.sneak };
      }
      if ((aim || a.step) && a.time < m.hits + 0.04) return;
      // A moving opener may have spent the rest of the bar sprinting since the press.
      if (this.attackNext && !this.canAttack) this.attackNext = null;
      if (this.attackNext?.jump && a.time >= m.chain) {
        this.startJumpKick(c);
        return;
      }
      if (this.attackNext && a.time >= m.chain && a.index + 1 < ATTACKS.length) {
        this.startAttack(this.attackNext, a);
        return;
      }
      if (a.time >= m.time) { this.attack = null; this.attackNext = null; }
      else if (!a.advancing || a.index > 0 && a.time < m.time - 0.18) return;
    }
    // Step through a moving strike. A targeted approach has already
    // closed the gap and planted before it reaches this recovery stride.
    const sprint = c.shift && this.canSprint && !stance.blocked;
    const pace = groundPace(this, !!c.walk, sprint, stance.sneaking);
    const opener = this.attack?.index === 0 ? this.attack : null;
    const speed = !this.attack ? pace : opener ? Math.min(this.sprintSpeed, pace * (opener.landed ? 1 : 1.28)) : pace * 0.65;
    // Cap keyboard diagonals without turning a slight tilt into a full run.
    // Pace is distance along the surface. Project the requested heading
    // onto it without turning a traverse toward the fall line.
    const scale = rise && !this.attack ? speed * Math.min(wl, 1) / Math.hypot(wl, rise) : speed / Math.max(1, wl);
    wx *= scale; wz *= scale;
    // A tap with F gets a push off the back foot too. Keep an existing
    // running start and respect the stick's magnitude.
    if (opener && wl > 0 && c.melee && !opener.aim && opener.time <= dt) {
      const push = Math.max(0, 0.8 - Math.hypot(this.vel[0], this.vel[2]) / Math.hypot(wx, wz));
      this.vel[0] += wx * push; this.vel[2] += wz * push;
    }
    // A recoil can move her backwards while she keeps facing the opponent.
    const turn = !wl && this.canChain ? 0 : opener && !opener.landed ? stepFraction(opener.time, dt, 0.16) : undefined;
    let nhs = slideJump ? Math.hypot(this.vel[0], this.vel[2]) : groundVelocity(this, wx, wz, dt, turn);
    // A sprint carried in from level ground must also respect the cap.
    const vertical = riseOn(n, this.vel[0], this.vel[2]);
    if (!slideJump && !this.attack && !this.braking && vertical > MIN_GRADE * nhs) {
      const limit = this.runSpeed / Math.hypot(nhs, vertical);
      if (limit < 1) {
        this.vel[0] *= limit; this.vel[2] *= limit;
        nhs *= limit;
      }
    }
    // Stride length grows with pace: about 1.4 m walking, 2.6 running.
    this.stride += (nhs * dt) / (1.1 + nhs * 0.23);
    const [x, , z] = this.pos;
    this.moveFeet(dt, stance.sneaking && !action);
    if (c.jump && !this.attack) {
      const aim = this.keyed(c) ?? this.yaw;
      if (this.tryClimb(aim)) return;
      if (this.canMount) this.walrus!.approachJump(this, wx, wz);
      this.rise(takeOff(this));
      this.setMode('air');
      this.jumpAim = aim;
    }
    if (this.mode !== 'ground') return;
    // Continue an uphill stride onto a steeper face. Approaching a wall
    // on level ground still requires a deliberate jump.
    if (uphill && !action && !stance.sneaking && !this.foothold &&
        this.tryWall(Math.atan2(wx, wz), c)) return;
    // Only count travel up the support plane. A lift, a step up a kerb
    // or running into a wall must not drain climbing stamina.
    const dx = this.pos[0] - x, dz = this.pos[2] - z;
    const gain = riseOn(n, dx, dz);
    const distance = Math.hypot(dx, dz);
    const ascent = gain > MIN_GRADE * distance && distance > 0.1 * dt ? gain : 0;
    const sprinting = sprint && !this.braking && Math.min(1, wl) * pace > (stance.sneaking ? SNEAK_SPEED : this.runSpeed);
    return { sprinting, ascent };
  }

  private tryWall(aim: number, c: Controls) {
    if (!this.canSprint || c.aimingBow || c.sink) return false;
    const wall = gripWall(this.world, this.pos, this.hip, aim, this.mode === 'ground');
    if (!wall) return false;
    if (this.mode === 'air' && this.vel[1] >= 0.8) {
      this.wallReach = wall;
      return false;
    }
    if (this.mode === 'flying') wall.fromFlight(this.vel, this.stamina, 0, this.reachingHand);
    this.endChain();
    this.wall = wall;
    this.landingWarning = null;
    this.airBrake = this.tuck = this.bank = this.lean = 0;
    this.yaw = wall.face.yaw;
    this.braking = false;
    this.landing = 'soft';
    this.landSpeed = this.landDrop = 0;
    this.vel = [0, 0, 0];
    this.setMode('air');
    return true;
  }

  /** Kick off along the requested heading in the wall's horizontal
   * frame. A release with no jump just clears the surface. */
  private leaveWall(heading?: number) {
    this.wall = null;
    this.modeTime = 0;
    const kick = heading !== undefined;
    const yaw = heading ?? this.yaw + Math.PI;
    const push = kick ? 4.8 : 0.65;
    this.vel = [Math.sin(yaw) * push, kick ? 4.6 : 0, Math.cos(yaw) * push];
    if (kick) this.jumpAim = this.yaw = yaw;
  }

  private wallStep(wall: WallClimb, c: Controls, dt: number) {
    // Don't interpret the input that took her off the roof as an
    // immediate pull-up (or a controller's still-held crouch as drop).
    if (wall.lowered) {
      if (c.moveForward > 0 || c.sink) c = { ...c, moveForward: Math.min(0, c.moveForward), sink: false };
      else wall.lowered = false;
    }
    if (wall.release || c.sink || (!this.stamina && !wall.leap)) return this.leaveWall();
    const jump = c.jump && !wall.leap && !wall.corner;
    if (jump && c.moveForward < 0) {
      return this.leaveWall(this.yaw + Math.atan2(-c.moveRight, c.moveForward));
    }
    // Transfer onto a reachable lip when the hands arrive. Never charge
    // for a jump that's blocked or already within pulling distance.
    const reaching = wall.leap ? wall.leap.time >= WALL_LEAP.catch && wall.leap.up > 0
      : c.moveForward > 0 || (jump && !c.moveRight);
    if (reaching && !wall.corner && this.tryClimb(this.yaw)) return;
    if (jump && this.stamina >= STAMINA.wallLeap) {
      const result = wall.push(this.world, this.pos, this.hip, -c.moveRight, c.moveForward);
      if (result !== 'blocked') this.stamina -= STAMINA.wallLeap;
      if (result === 'open') return this.leaveWall(this.yaw - Math.sign(c.moveRight) * Math.PI / 2);
    }
    const leap = wall.leap;
    const next = wall.step(this.world, this.pos, this.hip, -c.moveRight, c.moveForward, dt);
    if (!next) return this.leaveWall();
    this.yaw = next.face.yaw;
    this.pos = next.pos;
    if (dt > 0) for (let i = 0; i < 3; i++) this.vel[i] = (this.pos[i] - this.prevPos[i]) / dt;
    if (!leap) this.stamina -= next.distance * STAMINA.wallPerMetre;
    if (next.grounded) {
      this.wall = null;
      this.vel = [0, 0, 0];
      this.setMode('ground');
      this.touchedDown();
    } else if (!this.stamina && !wall.leap) this.leaveWall();
  }

  private tryClimb(aim: number) {
    if (this.foothold) return false;
    const c = findLedge(this.world, this.pos, this.hip, aim, this.vel[1], this.wall?.face);
    if (!c || (this.wall && continuesSlope(this.wall.face, c.normal))) return false;
    const [x, y, z] = c.edge;
    const [tx, , tz] = climbPosition(c, this.hip, 1);
    // Check the space she pulls through as well as where she stands.
    // Raise the capsule until its round heel is tangent to the landing plane.
    const pad = BODY_RADIUS * (1 / c.normal[1] - 1);
    if (!this.roomToLand(x, y + pad, z) || !this.roomToLand(tx, c.floor + pad, tz)
      || hitBlock(this.world, this.pos[0], y + 0.5, this.pos[2], 0.25)) return false;
    this.endChain();
    this.wall = null;
    this.climb = c;
    this.braking = false;
    this.landing = 'soft';
    this.landSpeed = this.landDrop = 0;
    this.vel = [0, c.rise, 0];
    this.yaw = c.yaw;
    this.setMode('air');
    return true;
  }

  private climbStep(c: Climb, dt: number) {
    c.previous = c.time;
    if (c.lower) {
      c.time = Math.max(0, c.time - dt / LOWER_TIME);
      this.pos = climbPosition(c, this.hip);
      this.yaw = c.yaw + c.lower.turn * smooth(Math.min(1, Math.max(0, (c.time - 0.66) / 0.34)));
      if (!c.time) {
        this.climb = null;
        this.wall = c.lower.wall;
        this.yaw = this.wall.face.yaw;
        this.vel = [0, 0, 0];
      } else if (dt > 0) for (let i = 0; i < 3; i++) this.vel[i] = (this.pos[i] - this.prevPos[i]) / dt;
      return;
    }
    c.time = Math.min(1, c.time + dt / CLIMB_TIME);
    this.pos = climbPosition(c, this.hip);
    if (c.time === 1) {
      this.climb = null;
      this.vel = [0, 0, 0];
      this.setMode('ground');
      this.touchedDown();
    } else if (dt > 0) {
      for (let i = 0; i < 3; i++) this.vel[i] = (this.pos[i] - this.prevPos[i]) / dt;
    }
  }

  /** The front of a step can be a short steep bevel. Look one foot
   * ahead for a walkable tread, then measure its rise at the actual
   * rim. A continuous steep incline has no such tread. */
  private stepTread(dx: number, dz: number) {
    const solid = this.world.solid, length = Math.hypot(dx, dz);
    if (!solid?.footContact || !length || this.foothold) return;
    const [x, y, z] = this.pos, feet = y - this.hip;
    const ux = dx / length, uz = dz / length;
    const end = BODY_RADIUS;
    const tread = solid.footContact(x + ux * end, feet + STEP_UP, z + uz * end, end);
    if (!tread || !walkable(tread.normal)) return;
    const grade = riseOn(tread.normal, ux, uz);
    const height = (d: number) => tread.point[1] + (d - end) * grade;
    let lo = 0, hi = end;
    for (let i = 0; i < 8; i++) {
      const d = (lo + hi) / 2;
      const hit = solid.footContact(x + ux * d, height(d), z + uz * d, 0.02);
      if (hit && walkable(hit.normal)) hi = d;
      else lo = d;
    }
    const rim = height(hi);
    if (rim <= feet || rim > feet + STEP_UP + 0.002) return;
    return rim;
  }

  /** A planted foot can span a short patch of steeper triangles on
   * rounded stone. Require a walkable landing within one stride and a
   * net grade no greater than 45°. A long steep face still stops her. */
  private crossesBevel(n: Vec3, floor: number) {
    const length = Math.hypot(n[0], n[2]);
    if (!length) return false;
    const span = 2 * BODY_RADIUS;
    const [x, , z] = this.pos;
    const uphill = this.vel[0] * n[0] + this.vel[2] * n[2] < 0;
    const step = uphill ? span : -span;
    return fixedFooting(this.world, x - n[0] * step / length, floor + step / 2,
      z - n[2] * step / length, span / 2);
  }

  /** A hip-height ball misses a slab just above the foot probe. Sweep the
   * rest of her height before crossing its rim, sliding along the face. */
  private moveAcross(dt: number, reach: number) {
    const p = this.pos, v = this.vel, solid = this.world.solid;
    const dx = v[0] * dt, dz = v[2] * dt;
    if (solid && (dx || dz)) {
      const height = this.height - reach, y = p[1] - this.hip + reach + height / 2;
      const sweep = (pad: number) => solid.sweep([p[0], y + pad / 2, p[2]],
        [p[0] + dx, y + pad / 2, p[2] + dz], BODY_RADIUS, height - pad);
      let hit = sweep(0);
      // A rounded heel hits an uphill tread before the centre crosses
      // the step. Clear the tangent to a 45° slope, keeping headroom fixed.
      if (hit && this.mode === 'ground' && hit.point[1] < p[1] - this.hip + reach + BODY_RADIUS
          && this.stepTread(dx, dz) !== undefined) {
        hit = sweep(BODY_RADIUS * (Math.SQRT2 - 1) + 0.002);
      }
      if (hit) {
        const [x, , z] = hit.normal, flat = x * x + z * z;
        const into = v[0] * x + v[2] * z;
        if (flat > 1e-6 && into < 0) {
          p[0] += dx * hit.fraction; p[2] += dz * hit.fraction;
          v[0] -= x * into / flat; v[2] -= z * into / flat;
          dt *= 1 - hit.fraction;
        }
      }
    }
    p[0] += v[0] * dt; p[2] += v[2] * dt;
  }

  /** The centre ray can slip through a crack that the upright body cannot.
   * Use the same support for touchdown, walking and wingsuit clearance. */
  private supportAcrossProps(floor: number, from: number) {
    const [x, y, z] = this.pos;
    if (floor >= y - this.hip - STEP_DOWN) return floor;
    return this.world.solid?.propGapFloor?.(x, from, z, BODY_RADIUS, floor) ?? floor;
  }

  /** A slide can meet a second face at a corner, or a step can raise her
   * head into a low ceiling. Check the final column before taking the step. */
  private footing(reach: number, margin: number) {
    const p = this.pos, feet = p[1] - this.hip, solid = this.world.solid;
    const below = this.mode === 'ground' ? floorBelow(this.world, p[0], feet + reach, p[2], margin)
      : fixedBelow(this.world, p[0], feet + reach, p[2], margin);
    let floor = this.supportAcrossProps(below, feet + reach);
    // A height ray alone turns a steep face into a staircase of tiny
    // risers. Stop at its foot, or slide down it if she arrives from above.
    if (solid?.footContact && floor >= feet - STEP_DOWN && floor <= feet + reach + 0.01) {
      const n = solid.footContact(p[0], floor, p[2], 0.015)?.normal;
      if (n && !walkable(n) && !(this.mode === 'ground' && this.crossesBevel(n, floor))) {
        const [x, y, z] = this.prevPos;
        if (this.mode === 'ground' && (p[0] - x) * n[0] + (p[2] - z) * n[2] < -1e-6) {
          const step = this.stepTread(p[0] - x, p[2] - z);
          if (step === undefined) {
            p[0] = x; p[2] = z;
            this.vel[0] = this.vel[2] = 0;
            return y - this.hip;
          }
          floor = step;
        } else {
          if (feet > floor) return -Infinity;
          const distance = (floor - feet) * n[1];
          const into = Math.min(0, dot(this.vel, n));
          for (let i = 0; i < 3; i++) {
            p[i] += distance * n[i];
            this.vel[i] -= into * n[i];
          }
          return -Infinity;
        }
      }
    }
    const head = Math.max(feet, floor) + this.height;
    if (!solid || !solid.blocked([p[0], feet + reach + 0.01, p[2]], [p[0], head - 0.001, p[2]])) return floor;

    // Stay on the approach side. If she started inside the slab (e.g. an
    // old save), recover onto its top only where there's room to stand.
    const [x, y, z] = this.prevPos;
    const previous = floorBelow(this.world, x, y - this.hip + this.height - 0.02, z);
    if (previous > feet + reach && !this.roomToLand(x, previous, z)) return floor;
    p[0] = x; p[2] = z;
    this.vel[0] = this.vel[2] = 0;
    return previous;
  }

  /** Moves along the ground, kept out of the blocks' sides, falling off an edge. */
  private moveFeet(dt: number, sneaking = false) {
    const p = this.pos;
    this.moveAcross(dt, STEP_UP);
    this.walrus?.walkAround(this);
    this.pushOut();
    const feet = p[1] - this.hip;
    // (Across the seam between two blocks side by side she's on one or the other: a little past a block's edge
    // still counts as on it. Shrunk instead, the seam was a gap she dropped into for an instant, running.)
    const floor = this.footing(STEP_UP, SEAM);
    // A drop she can step down (a step on a roof, a kerb) she steps down, running on; only more than that is a fall.
    if (floor < feet - STEP_DOWN) {
      if (sneaking && this.canSprint && !this.foothold) {
        this.climb = lowerOverEdge(this.world, p, this.hip, this.yaw, this.vel);
        if (this.climb) this.vel = [0, 0, 0];
      }
      this.vel[1] = 0;
      this.setMode('air');
    }
    else {
      // (Onto a step up or down she rises or settles over a moment, quicker the faster she's going: not all at
      // once, which jolted her and the camera with her.)
      const to = floor + this.hip;
      p[1] = this.foothold ? to : p[1] + stepRise(to - p[1], this.vel, dt);
      this.vel[1] = 0;
    }
  }

  /** Out of any block whose side we're in (sideways only: tops are floors). */
  private pushOut() {
    const p = this.pos, r = BODY_RADIUS;
    if (this.world.solid) {
      // (The buildings' own walls: out of the one her middle's in, sideways, and no faster into it.)
      const out = this.world.solid.pushOut(p[0], p[1], p[2], r);
      if (!out) return;
      p[0] += out[0]; p[2] += out[1];
      const l = Math.hypot(out[0], out[1]) || 1, into = (this.vel[0] * out[0] + this.vel[2] * out[1]) / l;
      if (into < 0) { this.vel[0] -= (into * out[0]) / l; this.vel[2] -= (into * out[1]) / l; }
      return;
    }
    for (const b of this.world.blocks) {
      const feet = p[1] - this.hip;
      if (feet >= b.max[1] - 0.3 || feet + this.height <= b.min[1]) continue;
      if (p[0] <= b.min[0] - r || p[0] >= b.max[0] + r || p[2] <= b.min[2] - r || p[2] >= b.max[2] + r) continue;
      const pen = [p[0] - (b.min[0] - r), b.max[0] + r - p[0], p[2] - (b.min[2] - r), b.max[2] + r - p[2]];
      const i = pen.indexOf(Math.min(...pen));
      if (i === 0) { p[0] = b.min[0] - r; this.vel[0] = Math.min(0, this.vel[0]); }
      if (i === 1) { p[0] = b.max[0] + r; this.vel[0] = Math.max(0, this.vel[0]); }
      if (i === 2) { p[2] = b.min[2] - r; this.vel[2] = Math.min(0, this.vel[2]); }
      if (i === 3) { p[2] = b.max[2] + r; this.vel[2] = Math.max(0, this.vel[2]); }
    }
  }

  /** Stop at the underside, including on the first few centimetres of takeoff. */
  private rise(by: number) {
    const [x, y, z] = this.pos, head = y - this.hip + HERO_HEIGHT;
    let room = Infinity;
    if (this.world.solid) {
      // Sweep up from the hips so a low beam is still found if she just
      // moved under its edge. Leave space beside a wall she's jumping up.
      const top = head + by - HEAD_RADIUS;
      const hit = this.world.solid.sweep(this.pos, [x, top, z], HEAD_RADIUS);
      if (hit && hit.normal[1] < -0.01) room = hit.point[1] - head;
    } else {
      for (const b of this.world.blocks) {
        if (b.min[1] < head || x <= b.min[0] - BODY_RADIUS || x >= b.max[0] + BODY_RADIUS
          || z <= b.min[2] - BODY_RADIUS || z >= b.max[2] + BODY_RADIUS) continue;
        room = Math.min(room, b.min[1] - head);
      }
    }
    if (room <= by) {
      by = Math.max(0, room - 0.001);
      this.vel[1] = 0;
    }
    this.pos[1] += by;
  }

  /** Compress on the support foot before leaving the roof. A kick during
   * an existing jump skips the push and never changes the vertical velocity. */
  private startJumpKick(c: Controls) {
    // Jump pressed just after melee converts the paid windup into the kick.
    if (!this.attack || this.attack.landed) this.stamina -= STAMINA.attack;
    else if (this.attack.sneak) this.stamina += STAMINA.execute - STAMINA.attack;
    const ground = this.mode === 'ground', move = AERIAL_ATTACKS[JUMP_KICK];
    const plant = 0.09, takeoff = ground ? plant : 0;
    const windup = move.time * move.air.contact;
    const hits = ground ? windup : Math.min(windup - plant, this.reboundLandingIn * 0.6);
    const heading = this.keyed(c) ?? this.yaw;
    const target = this.opponents?.meleeTarget(this.pos, ground ? this.hip : this.altitude, heading) ?? undefined;
    const old = this.attack;
    const previous = old?.landed ? { index: old.index, advancing: old.advancing, move: old.move, time: old.time, mirrored: old.mirrored } : undefined;
    this.endChain();
    this.jumpKick = { move: JUMP_KICK, time: 0, mirrored: this.nextLeft, hits, takeoff, heading, target, previous, landed: false, queued: false };
    this.attack = null; this.attackNext = null; this.braking = false;
    if (target) this.vel[0] = this.vel[2] = 0;
    else if (!ground) this.launchKick(this.jumpKick);
  }

  private launchKick(k: JumpKick) {
    if (k.target) return;
    const speed = Math.max(this.runSpeed, Math.hypot(this.vel[0], this.vel[2]));
    this.vel[0] = Math.sin(k.heading) * speed; this.vel[2] = Math.cos(k.heading) * speed;
  }

  private aimJumpKick(k: JumpKick, dt: number) {
    const g = k.target;
    if (g && !g.down && !g.pinned && dt > 0) {
      const dx = g.pos[0] - this.pos[0], dz = g.pos[2] - this.pos[2];
      const d = Math.hypot(dx, dz);
      if (d > 0.01) k.heading = Math.atan2(dx, dz);
      // Ease out of the approach over the final part of the swing. Only
      // steer horizontally so walls, the jump arc and the landing stay physical.
      const gap = Math.max(0, d - AERIAL_ATTACKS[k.move].air.reach);
      const advance = Math.min(14 * dt, gap * stepFraction(k.time - k.takeoff, dt, k.hits - k.takeoff));
      this.vel[0] = Math.sin(k.heading) * advance / dt;
      this.vel[2] = Math.cos(k.heading) * advance / dt;
    }
    const turn = k.heading - this.yaw;
    this.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * stepFraction(k.time - k.takeoff, dt, Math.min(0.16, k.hits - k.takeoff));
  }

  /** In the air with the suit shut: a jump or a fall. Space opens it; it opens by itself once you're falling fast. */
  private fall(c: Controls, dt: number) {
    const v = this.vel, S = this.stream;
    if (c.melee && this.canJumpKick) this.startJumpKick(c);
    const k = this.jumpKick;
    // Let the jump reach its apex before gripping a tall face. A reachable
    // lip gets the normal pull-up first. Walking off a roof never arms a grab.
    const speed = Math.hypot(v[0], v[2]);
    if (this.jumpAim !== null && !this.execution && !k && !(c.jump && this.canOpenSuit)) {
      // Keep reaching for ledges through the descent, even when the
      // jump button and stick have been released. Never reach backwards
      // for the surface she just kicked away from.
      const wish = this.keyed(c);
      const aim = wish !== null && Math.cos(wish - this.jumpAim) > 0 ? wish : this.jumpAim;
      if (this.tryClimb(aim)) return;
      if (v[1] < 3.1 && v[1] > -6 && speed < 10 && this.tryWall(aim, c)) return;
    }
    airVelocity(this, c.moveForward, dt, S);
    if (k) {
      k.time += dt;
      if (!k.landed) this.aimJumpKick(k, dt);
      else if (c.melee) k.queued = true;
    }
    this.moveFeet2(dt);
    if (k && this.mode === 'air' && !k.landed && k.time >= k.hits) {
      k.landed = true;
      this.nextLeft = !k.mirrored;
      const [x, y, z] = this.pos;
      this.strike = { at: [x, y - 0.09, z], dir: [Math.sin(this.yaw), 0, Math.cos(this.yaw)],
        move: k.move, blow: 'kick', dropkick: 0, reach: 0.9, target: k.target };
      // Don't coast through a retreating target at the closing speed.
      if (k.target) {
        const brake = 1.4 / Math.max(1.4, Math.hypot(v[0], v[2]));
        v[0] *= brake; v[2] *= brake;
      }
    }
    if (k?.queued && this.mode === 'ground' && !this.busy) this.startAttack(c);
    // Unfold once the feet clear the walrus. A second tap can open it
    // immediately, and low jumps still need room above the roof.
    if ((c.jump || v[1] < -9 || (this.walrusJump && this.modeTime >= 0.4)) && this.canOpenSuit) this.openSuit();
  }

  /** Movement and landing for a jump or a fall. */
  private moveFeet2(dt: number) {
    const p = this.pos;
    this.moveAcross(dt, FOOT_REACH);
    const dy = this.vel[1] * dt;
    if (dy > 0) this.rise(dy);
    else p[1] += dy;
    this.pushOut();
    const feet = p[1] - this.hip;
    if (this.catchWalrus(this.hip)) return;
    let floor = this.footing(FOOT_REACH + Math.max(0, -dy), -0.05);
    const contact = this.movingContact(this.hip, dt);
    if (contact && contact.gap <= 0 && contact.floor > floor) {
      floor = contact.floor;
      this.vel = contact.relative;
    }
    if (this.vel[1] <= 0 && feet <= floor) {
      const speed = len(this.vel), drop = -this.vel[1];
      const how = landingFor(speed, drop, false);
      if (how === 'crash') return this.crashLanding(floor, this.hip, speed);
      // She only needed the forward speed to clear his head or tail.
      // Catch her weight on the leading foot instead of running on.
      if (this.walrusJump && this.walrus?.departure?.kind === 'hop' && !this.jumpKick && drop <= ROLL_DROP) {
        this.vel[0] *= 0.35;
        this.vel[2] *= 0.35;
      }
      // Ordinary jumps keep their own upright landing and stride. A harder
      // fall can still fold into a brace or roll in the direction of travel.
      this.landing = drop <= ROLL_DROP && how !== 'roll' ? (runningLanding(this) ? 'run' : 'soft') : how;
      this.rollStop = false;
      if (this.landing === 'roll') this.rollStyle = rollFor(speed, drop);
      this.landDrop = drop; this.landSpeed = 0;
      this.landingAngle = Math.atan2(drop, Math.hypot(this.vel[0], this.vel[2]));
      p[1] = floor + this.hip; this.vel[1] = 0;
      this.setMode('ground');
      this.touchedDown();
    } else if (dy < 0 && !this.jumpKick && !this.execution) {
      // On a hard fall without the suit, gather the feet just before impact.
      // Preview only over a continuous floor. The actual hit still decides the move.
      const [vx, vy, vz] = this.vel;
      const drop = Math.sqrt(vy * vy + 2 * G * (feet - floor));
      const t = (drop + vy) / G;
      if (t < BRACE_LEAD && drop > ROLL_DROP && landingFor(Math.hypot(vx, drop, vz), drop, false) === 'brace'
        && Math.abs(fixedBelow(this.world, p[0] + vx * t, feet, p[2] + vz * t) - floor) < 0.05) {
        this.landAs = 'brace';
        this.landingAngle = Math.atan2(drop, Math.hypot(vx, vz));
        this.contactIn = t;
      }
    }
  }

  /** Only a controlled touchdown earns a platform checkpoint. */
  private touchedDown() {
    // Match travel to the pose. Hand plants stay put, a tuck covers less
    // ground than a dive, and an ordinary upright jump keeps its own gait.
    if (this.landSpeed > 0 || this.landing === 'roll' || this.landing === 'brace') {
      const v = this.vel, hs = Math.hypot(v[0], v[2]);
      const out = runoutSpeed(this.landing, this.rollStyle, hs, !!this.landingPlan?.via);
      this.yaw = this.landingYaw;
      const keep = Math.min(1, out / Math.max(hs, 1e-3));
      v[0] *= keep; v[2] *= keep;
    }
    // Continue braking over the next steps even if she is already below sprint speed.
    this.braking = this.landing === 'run' || this.landing === 'roll';
    const p = this.pos;
    const b = blockBelow(this.world, p[0], p[1] - this.hip + 0.05, p[2]);
    if (!b || b.kind !== 'platform') return;
    const i = this.world.blocks.indexOf(b);
    if (!this.landed.has(i)) { this.landed.add(i); this.justLanded = b; }
    this.checkpoint = { pos: [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2], yaw: this.yaw };
  }

  private tuckArmed = false;
  private brakeArmed = false;

  private openSuit() {
    this.tuckArmed = false;
    this.brakeArmed = false;
    this.nextLandingScan = 0;
    this.aoa = AOA_GLIDE; this.settle();
    this.setMode('flying');
  }

  /** Her attitude as the suit opens: head toward where she's going (and where she faced), back up, not turning. */
  private settle() {
    this.pitch = 0;
    const v = this.vel, h: Vec3 = [Math.sin(this.yaw), 0, Math.cos(this.yaw)];
    const f = norm([v[0] + h[0] * 6, v[1], v[2] + h[2] * 6]);
    // (Head down, her back faces the way she was heading.)
    const a: Vec3 = [h[0] * 0.3, 1, h[2] * 0.3], k = dot(a, f);
    this.bodyForward = f;
    this.bodyUp = norm([a[0] - f[0] * k, a[1] - f[1] * k, a[2] - f[2] * k]);
    this.omega = [0, 0, 0]; this.spin = 0; this.lean = 0; this.bank = 0;
  }

  /** Her flight as the state the equations of motion advance (flightPath.ts). */
  flightState(out = new Float64Array(FLIGHT_SIZE)) {
    return packFlight(out, this.pos, this.vel, this.bodyForward, this.bodyUp, this.omega,
      this.aoa, this.pitch, this.lean, this.spin, this.tuck, this.airBrake, this.suit, this.recover);
  }

  private clearLandingTarget() {
    this.landAssist = this.guideBank = this.nextLandingScan = this.nextPathScan = 0;
    this.touchdown = this.pathSpot = null;
    this.landingPlan = null;
    this.landHeight = this.landIn = Infinity;
    this.movingTarget = false;
  }

  /** Predict the next surface she meets with the controls held as they
   * are, by integrating her equations of motion. The brake separately
   * searches for clear approaches to roofs and interior floors. */
  private aimLanding(guided: boolean, c: Controls, dt: number) {
    const p = this.pos, w = this.world, none = w.bottom ?? -Infinity;
    // The brake uses a wider search for static roofs. Still predict moving
    // surfaces at the time of arrival, since we can't hold a point on them.
    const project = !guided || !!(w.movingFloor && p[1] + LEDGE >= w.movingFloor.minHeight);
    // Her path changes little in an eighth of a second. Between solutions,
    // count down to the same point. A moving surface is followed every step.
    this.nextPathScan = project && this.pathFor === guided ? this.nextPathScan - dt : 0;
    if (this.nextPathScan > 0 && this.pathSpot && !this.movingTarget) {
      this.touchdown = this.pathSpot;
      this.landHeight = p[1] - this.pathSpot[1];
      this.landIn = this.pathIn = Math.max(0, this.pathIn - dt);
      return;
    }
    const following = this.movingTarget;
    this.touchdown = null; this.landHeight = this.landIn = Infinity;
    this.movingTarget = false;
    if (project && (this.nextPathScan <= 0 || following)) {
      this.nextPathScan = PATH_EVERY; this.pathFor = guided; this.pathSpot = null;
      const path = this.path ??= new FlightPath(w);
      const pull = -c.moveForward;
      path.held.right = c.moveRight;
      path.held.pull = pull * (pull > 0 ? this.flareStrength : this.diveStrength) * (c.finePitch ? 1 / 3 : 1);
      path.held.brake = guided;
      path.held.tuck = c.shift && this.tuckArmed;
      path.held.up = c.steer ? c.steer[1] : WORLD_UP;
      const solver = path.solver.start(0, this.flightState(path.state));
      // The floor under a point of the path, looking down from above the
      // higher end of its step, so a steep path can't step through a roof.
      let top = p[1] + LEDGE, fixed = -Infinity;
      const floor = (t: number, y: Float64Array) => {
        fixed = fixedBelow(w, y[0], top, y[2]);
        const skin = movingBelow(w, y[0], top, y[2], t);
        return skin ? Math.max(fixed, skin.point[1]) : fixed;
      };
      const clearance = (t: number, y: Float64Array) => y[1] - floor(t, y) - FLIGHT_CONTACT;
      let was = p[1];
      while (solver.step(LAND_LOOK)) {
        const y = solver.y;
        top = Math.max(y[1], was) + LEDGE;
        was = y[1];
        const fl = floor(solver.t, y);
        if (fl >= top - 0.05) break;
        if (fl > y[1] - FLIGHT_CONTACT) {
          const t = solver.crossing(clearance, path.contact, 1e-3);
          const at = floor(t, path.contact);
          this.movingTarget = at > fixed;
          if (guided && !this.movingTarget) break;
          if (at > none) {
            this.touchdown = this.pathSpot = [path.contact[0], at, path.contact[2]];
            this.landHeight = p[1] - at; this.landIn = this.pathIn = t;
          }
          return;
        }
        if (hitBlock(w, y[0], y[1], y[2], FLIGHT_RADIUS)) break;
      }
    }
    const fl = floorBelow(w, p[0], p[1], p[2]);
    if (fl > none) this.landHeight = p[1] - fl;
  }

  private fly(c: Controls, dt: number) {
    const v = this.vel;
    // The auto-lander. Holding Space with somewhere to land coming up (low
    // over it, or about to meet it), she gets ready to land: wings level,
    // the sink brought down the nearer she gets, and at the last a flare that
    // trades her speed for lift, so she touches down on her feet, gently. Only
    // while Space is held: let go and she's flying as before.
    if (!c.brake || c.jump) this.brakeArmed = true;
    const braking = !!(c.brakeTrigger || (c.brake && this.brakeArmed));
    this.aimLanding(braking, c, dt);
    const before: Vec3 = [...v];
    // Ignore the last trace of camera easing. Deliberate steering hands
    // control back to the player and cancels the old prediction at once.
    if (!braking || this.movingTarget || Math.hypot(c.moveRight, c.moveForward) > 0.06 || c.shift) {
      this.landingPlan = null;
      this.nextLandingScan = 0;
    } else {
      // While hands-off, fly relative to the horizon. The chase camera's
      // changing tilt mustn't steer her away from the simulated path.
      c = { ...c, moveRight: 0, moveForward: 0, steer: undefined };
      this.nextLandingScan -= dt;
      if (this.nextLandingScan <= 0 || this.checkedProps !== this.world.solid?.propRevision) {
        this.checkedProps = this.world.solid?.propRevision;
        const predict = (aim: Vec3 | null, via?: Vec3) => this.predictApproach(c, aim, via);
        if (this.landingPlan) this.landingPlan = predict(this.landingPlan.aim, this.landingPlan.via);
        if (!this.landingPlan && this.landHeight >= CLEAR) this.landingPlan = findLanding(this.world, this.pos, v, BRAKE_DRAG, predict);
        // She may already be over the landing spot, especially during a
        // near-vertical drop. Test the unsteered brake before giving up.
        if (!this.landingPlan && this.landHeight < LAND_FULL) this.landingPlan = predict(null);
        this.nextLandingScan = 0.125;
      }
      this.touchdown = this.landingMarker;
    }
    const guideRate = this.advanceFlight(c, dt, braking, this.landingPlan?.aim ?? null, this.landingPlan?.via);
    // The guide already turned the velocity. Show half the coordinated bank
    // in the pose without steering twice. Positive yaw turns to her left.
    const bank = -0.5 * Math.atan(Math.hypot(before[0], before[2]) * guideRate / G);
    this.guideBank = ease(this.guideBank, bank, BANK_RESPONSE, dt);
    this.checkApproach();
    this.flightContact(dt, before, c);
  }

  /** Fly a private copy all the way to first contact. Use the same fixed
   * step, wind, brake, limited turn and flare as actual play. Never step
   * gameplay (crashes, checkpoints, etc.) while testing a route. */
  private predictApproach(c: Controls, aim: Vec3 | null, via?: Vec3): Approach | null {
    const w = this.world;
    if (w.solid?.loadedAround?.(this.pos, FLIGHT_RADIUS) === false
      || (aim && w.solid?.loadedAround?.(aim, HERO_HEIGHT) === false)) return null;
    const sim = new Flyer(this.world);
    sim.mode = 'flying';
    sim.pos = [...this.pos]; sim.vel = [...this.vel]; sim.omega = [...this.omega];
    sim.bodyForward = this.bodyForward; sim.bodyUp = this.bodyUp;
    sim.lean = this.lean; sim.spin = this.spin; sim.ride = this.ride;
    sim.aoa = this.aoa; sim.pitch = this.pitch; sim.tuck = this.tuck;
    sim.airBrake = this.airBrake; sim.landAssist = this.landAssist;
    sim.suit = this.suit; sim.recover = this.recover;
    const dt = PHYSICS_STEP, p = sim.pos, v = sim.vel;
    const forward = Math.max(1e-3, Math.hypot(v[0], v[2]));
    const rightX = v[2] / forward, rightZ = -v[0] / forward;
    let lowest = p[1], cost = 0;
    for (let step = 0; step < 6 / dt; step++) {
      lowest = Math.min(lowest, p[1]);
      const from: Vec3 = [...p];
      const vx = v[0], vy = v[1], vz = v[2];
      const wind = streamAt(this.world, ...p, v);
      sim.stream = wind.accel; sim.bend = wind.bend;
      if (!aim) sim.landHeight = p[1] - fixedBelow(w, ...p);
      sim.advanceFlight(c, dt, true, aim, via);
      sim.updateSuit(dt);
      // Integrate the same vertical and lateral effort as the continuous
      // model, this time including the suit, wind and actual steering.
      const sideways = rightX * (v[0] - vx) + rightZ * (v[2] - vz);
      cost += TIME_COST * dt + ((v[1] - vy) ** 2 + sideways ** 2) / dt;
      if (!clearFlight(w, from, p) || (aim && p[1] < aim[1] - LEDGE)) return null;
      if (movingBelow(w, p[0], p[1] + LEDGE, p[2], step * dt)) return null;
      if (v[1] >= 0) continue;
      const floor = fixedBelow(w, p[0], from[1], p[2]);
      if (p[1] > floor + FLIGHT_CONTACT) continue;
      if (via && (v[0] * (p[0] - via[0]) + v[2] * (p[2] - via[2])) <= 0) return null;
      if (floor <= (w.bottom ?? -Infinity) || (aim && Math.abs(floor - aim[1]) > 0.25)) return null;
      const speed = len(v), drop = -v[1], landing = landingFor(speed, drop);
      if (landing === 'crash') return null;
      const contact: Vec3 = [p[0], floor, p[2]];
      const out = runoutSpeed(landing, rollFor(speed, drop), Math.hypot(v[0], v[2]), !!via);
      const stopping = out * out / (2 * BRAKE);
      const runway = via ? Math.ceil(2 * (stopping + 0.3)) / 2 : Math.ceil(stopping + 0.5);
      // A hard arrival adds the effort of absorbing excess speed during
      // the fold. Unsafe impacts and short runways never enter the ranking.
      cost += ((drop - LAND_SINK) ** 2 + Math.max(0, speed - ROLL_SPEED) ** 2) / BRACE_LEAD;
      return clearRunout(w, contact, v, runway) ? { aim, via, contact, lowest, cost } : null;
    }
    return null;
  }

  private advanceFlight(c: Controls, dt: number, braking: boolean, aim: Vec3 | null, via?: Vec3) {
    const p0 = this.pos, v = this.vel, hs0 = Math.max(Math.hypot(v[0], v[2]), 1e-3), drop0 = -v[1];
    const lock = this.movingTarget && braking ? this.touchdown : aim;
    const ahead = lock ? ((lock[0] - p0[0]) * v[0] + (lock[2] - p0[2]) * v[2]) / hs0 : 0;
    const aside = lock ? ((lock[0] - p0[0]) * v[2] - (lock[2] - p0[2]) * v[0]) / hs0 : 0;
    if (lock) { this.landHeight = p0[1] - lock[1]; this.landIn = Math.max(0, ahead / hs0); }
    const h = this.landHeight;
    const low = Math.min(1, Math.max(0, (LAND_FROM - h) / (LAND_FROM - LAND_FULL)));
    const soon = Math.min(1, Math.max(0, (LAND_LOOK - this.landIn) / (LAND_LOOK - 1.5)));
    this.landAssist = ease(this.landAssist, braking ? Math.max(low, soon) : 0, 4, dt);
    const la = this.landAssist;
    // A bounded heading correction, around world up even if the camera is
    // banked. The stick wins, and releasing the brake cuts steering instantly.
    const entry = via ? ((via[0] - p0[0]) * v[0] + (via[2] - p0[2]) * v[2]) / hs0 : 0;
    const error = via && entry > 1
      ? Math.atan2((via[0] - p0[0]) * v[2] - (via[2] - p0[2]) * v[0], entry * hs0)
      : aim && ahead > 1 ? Math.atan2(aside, ahead) : 0;
    const gain = entry > 1 ? Math.max(6, 2 * hs0 / entry) : 6;
    const guideRate = Math.max(-1.15, Math.min(1.15, error * gain)) * (1 - Math.abs(c.moveRight));
    // (The sink she's let have here: LAND_SINK at the surface, more the higher she is.)
    const sinkTo = -(LAND_SINK + SINK_PER_M * Math.max(0, h));
    // Track a fixed roof in both directions. Over a moving surface or lifting
    // across a raised lip, keep the flare relative to the surface below.
    let want = sinkTo, both = 0, approachTime = 0;
    // Meet the opening at a controlled sink, then aim at the floor inside.
    let entryBrake = 0;
    if (via && entry > 0) {
      const speed = entrySpeed(hs0, entry);
      approachTime = Math.max(0.1, 2 * entry / (hs0 + speed));
      entryBrake = Math.min(ENTRY_BRAKE, (hs0 - speed) / approachTime);
      want = (via[1] - p0[1]) / approachTime;
      both = 1;
    } else if (lock && (this.movingTarget || ahead > 1)) {
      // Once over the whale, a higher point ahead can be the same back
      // rising into the glide. Holding ledge clearance there stalls the suit.
      const over = this.movingTarget
        ? movingBelow(this.world, p0[0], p0[1] + .5, p0[2])
        : floorBelow(this.world, p0[0], p0[1] + .5, p0[2]) >= lock[1] - .1;
      const clear = over ? 0 : CLEAR;
      if (aim && (over || h > CLEAR)) {
        // Invert the same quadratic drag law used to choose the approach.
        // Stay above the lip until the roof extends under the suit.
        const goal = over ? FLIGHT_CONTACT : CLEAR;
        approachTime = Math.max(0.12, Math.expm1(BRAKE_DRAG * ahead) / (BRAKE_DRAG * hs0));
        want = (goal - h) / approachTime;
      } else want = Math.max(sinkTo, (clear - h) / Math.max(this.landIn - LAND_EVERY, 0.3));
      both = h > clear ? 1 : 0;
    }
    if (h > FLIGHT_CONTACT && h < SETTLE) both = Math.max(both, 1 - h / SETTLE);
    // The pilot: the angle of attack and the bank held ease toward the keys.
    // Left alone in a steep dive (just jumped, say), she pulls out by herself.
    const s = Math.max(len(v), 0.5);
    const steep = steepness(-v[1], s);
    const glide = AOA_GLIDE + (AOA_FLARE - AOA_GLIDE) * steep;
    // Flatten the suit as she approaches vertical so a held dive keeps its heading.
    const dive = AOA_DIVE * (1 - steep);
    // The stick: across (right +) and up (pull +).
    const sx = c.moveRight, sy = -c.moveForward;
    // Which way is up, for banking and turning. By herself it's the world's: she banks from the horizon and
    // turns about the vertical. But that one fixed axis is a pole: nose straight up there's no horizon to bank
    // from, and tipping over the top the horizon's "up" swaps sides under her, so she half-rolls to find it
    // and everything hung on it (her bank, her turn) swaps with it. Flown by the camera, up is the picture's
    // instead: carried round with her path through a climb or a loop, never swapping, and level with the
    // world's whenever she's flying level. So she banks and turns by the screen, whichever way up she is.
    const A: Vec3 = c.steer ? c.steer[1] : [0, 1, 0];
    this.lean = ease(this.lean, sx * BANK_MAX, BANK_RESPONSE, dt);
    // Banked, she pulls harder too, so the turn is tight rather than a slide.
    // (Round the horizon, that is: climbing or diving steeply there's no turn to pull into.)
    const along0 = dot(this.bodyForward, A), level = Math.max(0, 1 - along0 * along0);
    // (Leant into a line's bend as much as into a turn of her own: either way she's banked, and pulls.)
    const pull = 0.3 * Math.abs(Math.sin(this.lean + this.ride * (1 - Math.abs(this.lean) / BANK_LIMIT))) * level;
    let held = Math.min(AOA_FLARE, glide + pull + 0.25 * this.airBrake);
    // (Landing, she raises her nose as far as it takes to hold her sink to what it's let be. The keys still
    // work on top: W pushes over, S flares further.)
    held += (AOA_FLARE - held) * la * Math.min(1, Math.max(0, (want - v[1]) / 6));
    held -= (held - AOA_GLIDE * 0.3) * la * both * Math.min(1, Math.max(0, (v[1] - want) / 6));
    const pitch = sy * (sy > 0 ? this.flareStrength : this.diveStrength) * (c.finePitch ? 1 / 3 : 1);
    const aoaTo = held + ((pitch > 0 ? AOA_FLARE : dive) - held) * Math.min(1, Math.abs(pitch));
    this.aoa = ease(this.aoa, aoaTo, STICK, dt);
    this.pitch = ease(this.pitch, pitch, STICK, dt);
    // (Shift still held from a sprint off the edge doesn't tuck as the suit opens.)
    if (!c.shift) this.tuckArmed = true;
    this.tuck = ease(this.tuck, c.shift && this.tuckArmed ? 1 : 0, TUCK_RESPONSE, dt);
    this.airBrake = ease(this.airBrake, braking ? 1 : 0, BRAKE_RESPONSE, dt);

    // How she meets the air (still air: the airflow is her own motion): the
    // angle of attack is how far it comes from under her, the slip how far
    // from her side.
    let f = this.bodyForward, u = this.bodyUp;
    const r = cross(f, u);
    const d: Vec3 = [v[0] / s, v[1] / s, v[2] / s];
    const alpha = Math.atan2(-dot(d, u), dot(d, f));
    const slip = Math.asin(Math.max(-1, Math.min(1, dot(d, r))));
    this.alpha = alpha; this.slip = slip;

    // Lift across her back, drag, and the side force of slipping. The suit's
    // area shrinks as it opens and as she tucks; past the stall the lift
    // falls away and she's a flat plate.
    const open = this.suit * (1 - 0.55 * this.tuck);
    const facing = Math.max(0, Math.cos(alpha));
    const cl = liftCoefficient(alpha);
    // (The air brake: everything spread flat into the wind, a lot more drag.)
    // (Landing and sinking faster than she's let, she eases the brake off: the speed's kept to flare with.)
    // A timed descent is different. It sinks faster than its average for
    // most of the way, and its arrival time assumes the brake stays open.
    const sinking = approachTime ? 0 : Math.min(1, Math.max(0, (want - v[1]) / 6));
    const cd = dragCoefficient(cl, alpha, this.tuck, AIR_BRAKE * this.airBrake * (1 - 0.6 * la * sinking));
    const q = K_AREA * open * s * s;
    // The body's own drag, falling before the suit's open.
    const body = BODY_DRAG * s * s * (1 - this.suit);
    // The fabric bends before her whole body turns. Keep that lift independent
    // of trim so she can flare even at the top of the automatic pullout.
    const camber = this.pitch * (this.pitch > 0 ? FLARE_CAMBER : DIVE_CAMBER * (1 - steep));
    const L = q * (cl + camber * facing * Math.min(1, CAMBER_SPEED / s));
    const D = q * cd + body, side = -K_SIDE * (0.3 + 0.7 * this.suit) * s * s * Math.sin(slip);
    const kl = dot(u, d), liftDir = norm([u[0] - d[0] * kl, u[1] - d[1] * kl, u[2] - d[2] * kl]);
    const ks = dot(r, d), sideDir = norm([r[0] - d[0] * ks, r[1] - d[1] * ks, r[2] - d[2] * ks]);
    // The wind pulls her toward the local flow velocity (world.streamAt).
    const S = this.stream;
    for (let i = 0; i < 3; i++) v[i] += (liftDir[i] * L - d[i] * D + sideDir[i] * side + S[i] - (i === 1 ? G : 0)) * dt;
    // The landing's last flare: close in, sinking faster than she's let, the
    // suit's held up by the speed she sheds for it (a flare's trade: speed for
    // lift). Or lifted over a roof's edge she'd otherwise clip.
    const close = la * Math.min(1, Math.max(0, 1 - h / CUSHION));
    let correction = 0;
    if (approachTime && dt > 0) {
      // Initial acceleration of the cubic through the current height and
      // velocity and the desired touchdown height and sink. Subtract what
      // the wings already supplied, then respect the normal flare limits.
      const accel = (6 * want + 4 * drop0 + 2 * LAND_SINK) / approachTime;
      const needed = accel - (v[1] + drop0) / dt;
      correction = Math.max(-SETTLE_MAX, Math.min(CUSHION_MAX, needed)) * la * (1 - Math.abs(sy));
    } else if (close > 0 && v[1] < want) {
      correction = Math.min(CUSHION_MAX, (want - v[1]) * 6) * close;
    } else if (both > 0 && v[1] > want + 0.5) correction = -Math.min(SETTLE_MAX, (v[1] - want) * 2) * la * both;
    v[1] += correction * dt;
    if (correction > 0) {
      const hs = Math.hypot(v[0], v[2]), shed = Math.max(0, hs - correction * 0.6 * dt) / Math.max(hs, 1e-6);
      if (hs > 12) { v[0] *= shed; v[2] *= shed; }
    }

    // Spread the suit early for a confined landing. Count the speed she's
    // already shed through drag and flaring towards the requested braking.
    if (entryBrake > 0) {
      const hs = Math.hypot(v[0], v[2]);
      const scale = Math.min(1, Math.max(0, hs0 - entryBrake * dt) / Math.max(hs, 1e-6));
      v[0] *= scale; v[2] *= scale;
    }

    // Her attitude. The air turns her to meet it at the angle of attack she
    // holds (about her right) and with no slip (about her back): the faster
    // the air, the harder.
    const air = Math.max(0.2, Math.min(1.5, (s / 40) ** 2)) * (0.25 + 0.75 * this.suit);
    const tq: Vec3 = [0, 0, 0];
    const kp = K_PITCH * (this.aoa - alpha) * air, ky = -K_YAW * slip * air;
    for (let i = 0; i < 3; i++) tq[i] += r[i] * kp + u[i] * ky;
    // Her bank is from the horizon, about her own length (what the camera
    // and her arms go by too). The bank she holds is the keys' and, with it,
    // the lean of a rider in a bend: pushed sideways by a stream (a line
    // carrying her round its curve), she leans to where gravity and that push
    // together feel straight down her front, atan(push / g). (Nose straight
    // up or down there's no horizon to bank from: the hold fades with it.)
    const fa = dot(f, A), across: Vec3 = [A[0] - f[0] * fa, A[1] - f[1] * fa, A[2] - f[2] * fa];
    const flat = len(across);
    const uH = norm(across), rH = cross(f, uH);
    this.bank = Math.atan2(dot(cross(uH, u), f), dot(uH, u)) * Math.min(1, flat * 3);
    // (The bend's own pull, that is: not each nudge back toward the line's middle as she drifts a metre either
    // side of it. Leaning to every one of those, she weaves across the line, wider each time, and off it.)
    const push = dot(this.bend, rH);
    this.ride = Math.atan((LEAN_LOAD * Math.tanh(push / LEAN_LOAD)) / G);
    // (The keys' bank in full; a stream's lean fills what room that leaves.)
    // (Landing, she holds her wings level to the horizon: only the keys bank her.)
    const hold = this.lean + this.ride * (1 - Math.abs(this.lean) / BANK_LIMIT) * (1 - la);
    const uTo = mix(uH, Math.cos(hold), rH, Math.sin(hold));
    const rollErr = Math.atan2(dot(cross(u, uTo), f), dot(u, uTo));
    for (let i = 0; i < 3; i++) tq[i] += f[i] * K_ROLL * rollErr * Math.min(1, flat * 3);
    // Turning against the air damps out.
    // Both with diminishing returns. The turning force saturates: far from
    // where the air and the pilot want her, it pushes no harder than
    // TORQUE_MAX (tanh: all of it when small, levelling off). And the air's
    // resistance grows with the square of her turning rate past TURN_SOFT, so
    // each bit more force buys less rate. Together they cap how fast she can
    // be spun, by anything, without a hard limit anywhere.
    const tl = len(tq), sat = tl > 1e-6 ? (TORQUE_MAX * Math.tanh(tl / TORQUE_MAX)) / tl : 1;
    const w = this.omega, damp = TURN_DAMP * Math.max(0.5, air) * (1 + len(w) / TURN_SOFT);
    for (let i = 0; i < 3; i++) w[i] += (tq[i] * sat - w[i] * damp) * dt;
    const wl = len(w);
    if (wl > 1e-6) {
      const ax: Vec3 = [w[0] / wl, w[1] / wl, w[2] / wl], ang = wl * dt;
      f = norm(spun(f, ax, ang));
      u = spun(u, ax, ang);
      const k = dot(u, f);
      u = norm([u[0] - f[0] * k, u[1] - f[1] * k, u[2] - f[2] * k]);
    }
    // Banked, she comes round: an arcade turn on top of what the tilted lift
    // does, all of her swung about the vertical together (her motion, her
    // attitude, her turning), so it costs no speed and makes no slip. Only the
    // pilot's lean leads the turn. A stream has to bank her before she turns.
    const turn = BANK_LEAD * Math.sin(this.lean) + (1 - BANK_LEAD) * Math.sin(this.bank);
    const ask = (-TURN_RATE * turn / Math.sin(BANK_MAX)) * this.suit * Math.min(1, flat * 2);
    this.spin += (ask - this.spin) * (1 - Math.exp(-dt / SPIN_LAG));
    const Y = A, turned = this.spin * dt;
    f = spun(f, Y, turned); u = spun(u, Y, turned);
    { const t = spun(v, Y, turned); v[0] = t[0]; v[1] = t[1]; v[2] = t[2]; } this.omega = spun(w, Y, turned);
    const guide = guideRate * dt;
    if (guide) {
      const up: Vec3 = [0, 1, 0];
      f = spun(f, up, guide); u = spun(u, up, guide);
      this.omega = spun(this.omega, up, guide);
      const travel = spun(v, up, guide);
      v[0] = travel[0]; v[2] = travel[2];
    }
    this.bodyForward = f; this.bodyUp = u;
    // (Her heading, for the camera and for when she's on her feet again.)
    if (Math.hypot(f[0], f[2]) > 0.25) this.yaw = Math.atan2(f[0], f[2]);
    this.airspeed = s;

    const p = this.pos;
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
    return guideRate;
  }

  private boxContact(from: Vec3, to: Vec3) {
    const base = ([x, y, z]: Vec3): Vec3 => [x, y - FLIGHT_RADIUS, z];
    const hit = { fraction: 1, normal: [0, 0, 0] as Vec3, moving: false };
    return crossesBlock(this.world, base(from), base(to), FLIGHT_RADIUS, 2 * FLIGHT_RADIUS, hit) ? hit : null;
  }

  /** Look one flare ahead. Only the actual collision can take a hold,
   * so steering away or letting go immediately cancels the reach. */
  private reachForWall(before: Vec3, dt: number) {
    const p = this.pos, v = this.vel;
    // A braking glide can cross the speed limit in the last few metres.
    // Project the measured change in speed only as far as first contact.
    const speed = Math.hypot(...v);
    const rate = dt > 0 ? (speed - Math.hypot(...before)) / dt : 0;
    if (speed > WALL_CATCH_SPEED && speed + rate * WALL_CATCH.lead > WALL_CATCH_SPEED) return;
    const ahead = (t: number): Vec3 => [p[0] + t * v[0], p[1] + t * v[1], p[2] + t * v[2]];
    const to = ahead(WALL_CATCH.lead);
    const hit = this.world.solid ? this.world.solid.sweep(p, to, FLIGHT_RADIUS) : this.boxContact(p, to);
    if (!hit || hit.moving || hit.normal[1] >= MIN_ROOF_NORMAL_Y) return;
    const time = hit.fraction * WALL_CATCH.lead;
    if (speed + rate * time > WALL_CATCH_SPEED) return;
    // In a bank her current heading can still be too oblique even though
    // she will be facing into the wall by contact. Extrapolate the turn
    // over the same short interval. The actual grab uses impact velocity.
    const delta = Math.atan2(v[0] * before[2] - v[2] * before[0], v[0] * before[0] + v[2] * before[2]);
    const turn = dt > 0 ? Math.max(-0.5, Math.min(0.5, delta * time / dt)) : 0;
    const yaw = Math.atan2(v[0], v[2]) + turn;
    const wall = gripWall(this.world, ahead(time), this.hip, yaw);
    if (!wall) return;
    const forward = Math.hypot(v[0], v[2]);
    wall.fromFlight([forward * Math.sin(yaw), v[1], forward * Math.cos(yaw)], this.stamina, time, this.reachingHand);
    this.wallReach = wall;
  }

  /** Guided passes and free flight use the same swept collisions and landing rules. */
  private flightContact(dt: number, before: Vec3, controls?: Controls) {
    const p = this.pos, v = this.vel;
    // A single step can carry her through both sides of a thin wall. Stop
    // at first contact, preserving the incoming velocity for the tumble.
    const surface = this.world.solid?.sweep(this.prevPos, p, FLIGHT_RADIUS);
    // On a moving surface, test the whole step against the current skin.
    // A rising back can already overlap the start of the sweep.
    const contact = this.movingContact(FLIGHT_CONTACT, dt);
    const landingOnSkin = surface?.moving && contact && contact.gap <= 0;
    const hit = this.world.solid ? null : hitBlock(this.world, ...p, FLIGHT_RADIUS);
    const side = hit && (this.prevPos[1] < hit.max[1] + FLIGHT_RADIUS || v[1] >= 0);
    const impact = surface && !landingOnSkin ? surface : null;
    // Box worlds use a feet-based sweep. Stop at the same point of
    // contact as the mesh sweep, even if the full step overshoots a hold.
    const box = side ? this.boxContact(this.prevPos, p) : null;
    const fraction = impact?.fraction ?? box?.fraction ?? 1;
    if (fraction < 1) for (let i = 0; i < 3; i++) p[i] = this.prevPos[i] + (p[i] - this.prevPos[i]) * fraction;

    // The held jump button asks for a grip at a controlled speed. The
    // separate brake trigger alone still aims for a landing.
    const wall = impact && (impact.moving || impact.normal[1] < MIN_ROOF_NORMAL_Y || v[1] >= 0);
    const reach = controls?.brake && !impact?.moving;
    if ((wall || side) && reach && Math.hypot(...v) <= WALL_CATCH_SPEED
        && this.tryWall(Math.atan2(v[0], v[2]), controls)) return;
    if (wall) return this.bump(impact.normal, impact.moving ? 'Flew into the sky whale' : 'Flew into a wall', impact);
    if (side) {
      return this.bump(box?.normal ?? nearestFace(hit, this.prevPos),
        hit.kind === 'platform' ? 'Flew into the side of a platform' : hit.kind === 'tower' ? 'Flew into the tower' : 'Flew into a rock');
    }

    if (this.catchWalrus(FLIGHT_CONTACT)) return;
    if (reach && !surface && !contact && this.canSprint && !controls.aimingBow && !controls.sink)
      this.reachForWall(before, dt);
    // A rising back can meet her even as she levels off. Use the approach
    // relative to that part of the skin for the fold, impact and run-out.
    if (contact) {
      const { floor, relative, gap } = contact;
      const t = Math.max(0, gap / -relative[1]);
      this.checkApproach(relative);
      if (t === 0) {
        if (this.landAs !== 'crash') this.vel = relative;
        return this.touchDownFlying(floor);
      }
      if (t < this.foldLead && this.landAs !== 'crash' &&
          movingBelow(this.world, p[0] + v[0] * t, p[1] + LEDGE, p[2] + v[2] * t, t)) this.contactIn = t;
      return;
    }
    // Probe down from the start of the descent. A low pass on the way up stays in flight.
    if (v[1] >= 0) return;
    const floor = fixedBelow(this.world, p[0], this.prevPos[1], p[2]);
    const gap = p[1] - floor - FLIGHT_CONTACT;
    if (gap > 0 && (surface || hit)) return this.bump(surface?.normal ?? [0, 1, 0], 'Clipped a roof edge', surface);

    // Check the projected foothold before folding, then check again at actual contact (t = 0).
    // Account for acceleration into the surface. Projecting with the
    // current sink rate alone starts the knee swing late on a shallow pass.
    const acceleration = dt > 0 ? Math.max(0, (before[1] - v[1]) / dt) : 0;
    const t = gap <= 0 ? 0 : 2 * gap / (Math.sqrt(v[1] ** 2 + 2 * acceleration * gap) - v[1]);
    if (t >= RUN_FOLD_LEAD || floor <= (this.world.bottom ?? -Infinity)) return;
    // A steepening approach can cross the roll threshold mid-stride. Project
    // this step's acceleration to contact, keeping the actual impact check at t = 0.
    if (t > 0 && this.landAs !== 'crash') {
      const hs0 = Math.hypot(before[0], before[2]), drop0 = -before[1];
      const hs = Math.hypot(v[0], v[2]);
      const forward = Math.max(0, hs + (hs - hs0) * t / dt);
      const drop = Math.max(0, -v[1] + (-v[1] - drop0) * t / dt);
      const speed = Math.hypot(forward, drop);
      const predicted = landingFor(speed, drop);
      if (predicted !== 'crash') {
        this.landAs = predicted;
        this.landingAngle = Math.atan2(drop, forward);
        this.rollStyle = rollFor(speed, drop);
      }
    }
    if (t >= this.foldLead) return;
    const x = p[0] + v[0] * t, z = p[2] + v[2] * t;
    const top = t > 0 ? fixedBelow(this.world, x, p[1], z) : floor;
    if (Math.abs(top - floor) > 0.05) return;
    if (this.landAs !== 'crash' && !this.roomToLand(x, top, z)) {
      this.landAs = 'crash';
      this.landingWarning = 'clearance';
    }
    if (t === 0) return this.touchDownFlying(floor);
    if (this.landAs !== 'crash') this.contactIn = t;
  }

  private movingContact(height: number, dt: number) {
    if (!this.world.movingFloor || dt <= 0) return null;
    const [x, y, z] = this.pos;
    const skin = movingBelow(this.world, x, y + LEDGE, z);
    if (!skin) return null;
    const floor = skin.point[1];
    const clearance = this.mode === 'flying' ? FLIGHT_RADIUS : 0;
    const gap = (y - floor) * skin.normal[1] - Math.max(height * skin.normal[1], clearance);
    if (gap > LAND_FROM) return null;
    const was = skin.at(-dt);
    const relative = mix(this.vel, 1, mix(skin.point, 1, was, -1), -1 / dt);
    // Measure the descent into the slope. Don't pull someone up through
    // the belly or catch a jump that is still leaving the skin.
    const closing = -dot(relative, skin.normal);
    if (closing <= 0 || gap + closing * dt < -0.08) return null;
    relative[1] = -closing;
    return { floor, relative, gap };
  }

  /** Use the same surface-relative speeds for the warning, fold and impact.
   * A bank or a sideways approach only changes how she gathers the suit. */
  private checkApproach(v = this.vel) {
    const speed = len(v), drop = -v[1];
    this.landingAngle = Math.atan2(Math.max(0, drop), Math.hypot(v[0], v[2]));
    this.landAs = landingFor(speed, drop);
    this.rollStyle = rollFor(speed, drop);
    this.landingWarning = this.landAs !== 'crash' ? null : speed >= CRASH_SPEED ? 'speed' : 'descent';
  }

  /** Only check the upper part of the standing capsule. A step at her feet is fine. */
  private roomToStand() {
    const [x, y, z] = this.pos, base = this.height - 2 * BODY_RADIUS;
    return this.roomToLand(x, y - this.hip + base, z, HERO_HEIGHT - base);
  }

  private roomToLand(x: number, floor: number, z: number, height = HERO_HEIGHT) {
    return roomToLand(this.world, x, floor, z, height);
  }

  /** The same approach the HUD and pose use, with room to stand at the actual point of contact. */
  private touchDownFlying(floor: number) {
    const p = this.pos, v = this.vel, speed = len(v);
    const how = this.landAs;
    if (how === 'crash') return this.crashLanding(floor, FLIGHT_CONTACT, speed);
    this.landDrop = Math.max(0, -v[1]);
    p[1] = floor + this.hip; v[1] = 0;
    // The grounded collider is taller than the pose. Don't interpolate that change into a visible hop.
    this.prevPos[1] = p[1];
    this.landing = how;
    this.landSpeed = speed;
    this.message = '';
    this.setMode('ground');
    this.touchedDown();
  }

  /**
   * Hitting something: she goes limp, a ragdoll (the character builds it
   * from where her joints are, carrying this velocity: `ragdoll`), tumbles,
   * and comes round (wake).
   */
  /**
   * Hit by a gunner's bolt (going at `by` m/s). She can take a few: each
   * costs her some health (HIT_COST of it) and a shove, and it comes back by
   * itself when she's been left alone a moment. One that takes the last of
   * it knocks her down, wherever she is: in the air she tumbles out of the
   * sky, on her feet she's bowled over. (Not while she's already down, or
   * getting up.) Returns whether it knocked her down.
   */
  shot(by: Vec3, cost = HIT_COST, shove = 2.5, why?: [string, string]): boolean {
    if (this.noclip || this.mode === 'crashed' || (this.mode === 'ground' && this.busy)) return false;
    const l = len(by) || 1;
    this.health = Math.max(0, this.health - cost);
    this.hurt = 0;
    this.hitDir = [by[0] / l, by[1] / l, by[2] / l];
    this.hitPower = Math.min(1, cost / 0.4);
    if (this.health > 1e-6) {
      // (In the air, a shove. On her feet, none: she'd be turned to walk the way she was pushed. She flinches instead: character.ts.)
      if (this.mode !== 'ground') for (let i = 0; i < 3; i++) this.vel[i] += (by[i] / l) * shove;
      return false;
    }
    const push = Math.max(shove, this.mode === 'ground' ? 5 : 9);
    for (let i = 0; i < 3; i++) this.vel[i] += (by[i] / l) * push;
    if (this.mode === 'ground') this.vel[1] = Math.max(this.vel[1], 2.5);
    this.crash(this.mode === 'ground' ? why?.[0] ?? 'Shot' : why?.[1] ?? 'Shot down');
    return true;
  }
  /** Knocked out of the sky, however she's flying. */
  knock(why: string) { if (this.mode === 'flying') this.crash(why); }

  /**
   * Flown into something that isn't part of the world (a gunner, a mech), `away` (m, across the ground) the way
   * and distance that takes her clear of it: judged as any other impact, by how fast she was going into it.
   */
  ram(why: string, away: readonly [number, number]) {
    if (this.mode !== 'flying') return;
    const l = Math.hypot(away[0], away[1]);
    const n: Vec3 = l > 1e-6 ? [away[0] / l, 0, away[1] / l] : norm([-this.vel[0], 0, -this.vel[2]]);
    this.pos[0] += away[0]; this.pos[2] += away[1];
    this.bump(n, why);
  }

  /**
   * Flying into a surface whose face points along `n`: the speed into it decides (impactCost, KNOCKOUT_SPEED).
   * A hard enough hit, or one that takes the last of her health, knocks her out (crash); anything less she
   * bounces off and flies on, a little slower along it.
   */
  private bump(n: Vec3, why: string, surface: Flyer['crashSurface'] = null) {
    const v = this.vel, closing = -dot(v, n), cost = impactCost(closing);
    if (cost > 0) {
      this.health = Math.max(0, this.health - cost);
      this.hurt = 0;
      this.hitDir = [...n];
      this.hitPower = Math.min(1, cost / 0.4);
    }
    const down = closing >= KNOCKOUT_SPEED || (cost > 0 && this.health <= 1e-6);
    if (closing > 0) this.bumps.push({ speed: closing, cost, down });
    if (down) return this.crash(why, surface);
    if (closing > 0) {
      const keep = 1 - SCRAPE_DRAG * Math.min(1, closing / KNOCKOUT_SPEED);
      for (let i = 0; i < 3; i++) v[i] = (v[i] + n[i] * closing) * keep + n[i] * closing * BOUNCE;
    }
    for (let i = 0; i < 3; i++) this.pos[i] += n[i] * CONTACT_SKIN;
  }

  private crashLanding(floor: number, height: number, speed = 0) {
    this.pos[1] = floor + height;
    const why = speed >= CRASH_SPEED ? `Hit the ground at ${Math.round(speed * 3.6)} km/h` : 'Crash landing';
    this.crash(why, { point: [this.pos[0], floor, this.pos[2]], normal: [0, 1, 0] });
  }

  private crash(why: string, surface: Flyer['crashSurface'] = null) {
    this.climb = null;
    this.wall = null;
    this.endChain();
    this.attack = null; this.strike = null;
    this.message = why;
    this.crashVel = [...this.vel];
    this.crashFrom = [...this.prevPos];
    this.crashSurface = surface;
    this.ragdoll?.dispose(); this.ragdoll = null;
    this.crashTimer = 0; this.stillFor = 0; this.tumbleAnchor = null; this.comeRound = null;
    this.setMode('crashed');
  }

  /** Ragdolling: the body stepped, followed; then up again, on her feet or flying. */
  /** The way the keys point (a heading: W along the camera's look, S back toward it, A and D to its sides), or null with none held. */
  private keyed(c: Controls): number | null {
    if (!c.moveForward && !c.moveRight) return null;
    return Math.atan2(...cameraMove(c));
  }

  private tumble(c: Controls, dt: number) {
    this.crashTimer += dt;
    // Which way she comes round is the player's to choose: the way the keys
    // last pointed while she tumbled (by the camera, as on foot). With no
    // key touched, she picks for herself.
    this.comeRound = this.keyed(c) ?? this.comeRound;
    const r = this.ragdoll;
    if (!r) {
      // (No body yet, or no character to build one from: a short pause, then back to the checkpoint.)
      if (this.crashTimer > 2) this.respawn();
      return;
    }
    const was = this.pos;
    this.pos = r.centre;
    if (!this.pos.every(Number.isFinite)) {
      this.pos = was;
      this.finishTumble();
      return this.restoreNearby(was);
    }
    this.vel = [(this.pos[0] - was[0]) / dt, (this.pos[1] - was[1]) / dt, (this.pos[2] - was[2]) / dt];
    const pinned = this.pinned(r);
    this.stillFor = r.speed(dt) < 0.4 ? this.stillFor + dt : 0;
    if (this.altitude > 15) {
      if (this.crashTimer > 2.2) this.wake('flying', pinned);
    } else if (pinned || this.stillFor >= 0.125) this.wake('ground', pinned);
  }

  /** Track the full excursion during contact. Slow sliding and rocking
   * restart the clock even if she ends up back where she started. */
  private pinned(r: Ragdoll) {
    if (!r.touchingScenery) {
      this.tumbleAnchor = null;
      return false;
    }
    const pose = r.points, anchor = this.tumbleAnchor;
    if (!anchor || TORSO.some(n => len(mix(pose[n].p, 1, anchor.pose[n].p, -1)) > PIN_DISTANCE)) {
      this.tumbleAnchor = { pose, time: this.crashTimer };
      return false;
    }
    return this.crashTimer - anchor.time >= PIN_TIME;
  }

  /** A sprawled body can fit under a beam or against a wall where the
   * upright body can't. Check nearby footholds on the same side first. */
  private standingSpot(reach: number): Vec3 | null {
    const p = this.pos;
    for (let ring = 0; ring * 0.5 <= reach; ring++) {
      const count = ring ? 12 : 1;
      for (let i = 0; i < count; i++) {
        const angle = i * 2 * Math.PI / count;
        const x = p[0] + Math.sin(angle) * ring * 0.5, z = p[2] + Math.cos(angle) * ring * 0.5;
        const below = floorBelow(this.world, x, p[1] + 0.5, z);
        const floor = ring ? below : this.supportAcrossProps(below, p[1] + 0.5);
        if (!reach && floor > p[1] + 0.02) continue;
        if (floor < p[1] - HERO_HEIGHT || !this.roomToLand(x, floor, z)) continue;
        if (ring && blocked(this.world, p, [x, p[1], z])) continue;
        if (this.canStepFrom(x, floor, z)) return [x, floor + this.hip, z];
      }
    }
    return null;
  }

  /** An upright capsule can fit in a sealed pocket. Check for a free step
   * with the same clearance above low obstacles as walking. */
  private canStepFrom(x: number, floor: number, z: number) {
    const solid = this.world.solid, height = HERO_HEIGHT - STEP_UP;
    const y = floor + STEP_UP + (solid ? height / 2 : 0);
    const from: Vec3 = [x, y, z];
    // In a narrow passage a step may only fit parallel to the walls.
    const step = 0.25;
    const wall = solid?.pushOut(x, y, z, BODY_RADIUS + step);
    const along = wall ? Math.atan2(...wall) + Math.PI / 2 : 0;
    for (const turn of EXIT_ANGLES) {
      const angle = along + turn;
      const to: Vec3 = [x + step * Math.sin(angle), y, z + step * Math.cos(angle)];
      if (solid ? !solid.sweep(from, to, BODY_RADIUS, height) : !crossesBlock(this.world, from, to, BODY_RADIUS, height)) return true;
    }
    return false;
  }

  /** Push off the face she actually hit. A mesh hitBlock only describes
   * the probe itself, so its box can't tell us which way the wall faces. */
  private flightExit(ahead: number, overlap: boolean): [number, number] | null {
    const p = this.pos, solid = this.world.solid;
    if (solid) {
      const out = solid.pushOut(...p, 5);
      if (overlap) {
        const away = out ? Math.atan2(...out) : ahead + Math.PI;
        // A corner can need a diagonal. Try short moves first.
        for (const step of [FLIGHT_RADIUS + 0.05, 0.8, 1.5, 3, 5]) {
          for (const turn of EXIT_ANGLES) {
            const angle = away + turn;
            const dx = Math.sin(angle), dz = Math.cos(angle);
            const q: Vec3 = [p[0] + dx * step, p[1], p[2] + dz * step];
            if (solid.blocked(p, q) || solid.touches(...q, FLIGHT_RADIUS)) continue;
            this.pos = q;
            this.prevPos = [...q];
            return [dx, dz];
          }
        }
      }
      if (out) {
        const d = Math.hypot(...out);
        return [out[0] / d, out[1] / d];
      }
      const hit = solid.sweep(p, [p[0] + Math.sin(ahead) * 32, p[1] - 9.6, p[2] + Math.cos(ahead) * 32], 4);
      if (!hit) return null;
      const [x, , z] = hit.normal, length = Math.hypot(x, z);
      return length > 0.1 ? [x / length, z / length] : null;
    }

    let near = hitBlock(this.world, ...p, overlap ? FLIGHT_RADIUS : 5);
    for (let d = 8; !near && d <= 32; d += 8) near = hitBlock(this.world, p[0] + Math.sin(ahead) * d, p[1] - d * 0.3, p[2] + Math.cos(ahead) * d, 4);
    let n: [number, number] | null = null;
    if (near) {
      // (Its nearest side, of those she's outside of or closest to.)
      const pen = [p[0] - near.min[0], near.max[0] - p[0], p[2] - near.min[2], near.max[2] - p[2]].map((d) => Math.abs(d));
      const i = pen.indexOf(Math.min(...pen));
      n = i === 0 ? [-1, 0] : i === 1 ? [1, 0] : i === 2 ? [0, -1] : [0, 1];
      if (overlap) {
        const axis = i < 2 ? 0 : 2, gap = FLIGHT_RADIUS + 0.05;
        p[axis] = i % 2 ? near.max[axis] + gap : near.min[axis] - gap;
        this.prevPos = [...p];
      }
    }
    return n;
  }

  /** The push off one wall can still leave the chosen heading aimed at
   * another. Check the glide while the suit opens, trying nearby headings
   * first. Stop above the floor so a landing doesn't rule out flight. */
  private recoveryVelocity(p: Vec3, v: Vec3, floor: number): Vec3 | null {
    if (hitBlock(this.world, ...p, FLIGHT_RADIUS)) return null;
    const t = RECOVER_TIME;
    const y = Math.max(p[1] + t * (v[1] - G * t / 2), floor + FLIGHT_CONTACT);
    for (const turn of EXIT_ANGLES) {
      const [vx, , vz] = spun(v, [0, 1, 0], turn);
      if (!clearFlight(this.world, p, [p[0] + vx * t, y, p[2] + vz * t], FLIGHT_RADIUS)) continue;
      return [vx, v[1], vz];
    }
    return null;
  }

  /** When she can't get up or glide out, put her clear of the obstruction
   * without animating a get-up through the wall. Try the end of the tumble
   * first, then the place she was just before impact. */
  private restoreNearby(last: Vec3) {
    const yaw = this.comeRound ?? this.yaw;
    const glide: Vec3 = [6 * Math.sin(yaw), -3, 6 * Math.cos(yaw)];
    for (const origin of [last, this.crashFrom]) {
      if (!origin || !origin.every(Number.isFinite)) continue;
      const [cx, cy, cz] = origin;
      // Stay on the same level if possible. A low beam or a container
      // can also have a clear surface just above where she's caught.
      for (const y of [cy, cy + 3, cy + 6]) for (const radius of [0, 1, 2, 3, 4, 6, 8]) {
        for (const turn of radius ? EXIT_ANGLES : [0]) {
          const x = cx + radius * Math.sin(turn), z = cz + radius * Math.cos(turn);
          const p: Vec3 = [x, y, z];
          if (this.world.solid?.loadedAround?.(p, HERO_HEIGHT) === false) continue;
          const floor = floorBelow(this.world, x, y + 0.5, z);
          if (y - floor <= 6) {
            if (this.roomToLand(x, floor, z) && this.canStepFrom(x, floor, z)) {
              this.yaw = yaw;
              return this.resumeOnFoot([x, floor + this.hip, z], 'soft');
            }
          } else {
            const v = this.recoveryVelocity(p, glide, floor);
            if (v) return this.resumeFlight(p, v);
          }
        }
      }
    }
    this.respawn();
  }

  private finishTumble() {
    this.ragdoll?.dispose(); this.ragdoll = null;
    this.health = 1;
    this.stamina = 1;
    this.message = '';
  }

  /** Normal recovery happens in place. Keep simulating a moving body if
   * there's no room yet. Only a pinned body can be moved to another spot. */
  private wake(to: 'flying' | 'ground', pinned = false) {
    if (to === 'ground' || pinned) {
      // Her hips can hang over an edge while the roof supports her.
      const reach = !pinned ? 0 : to === 'ground' ? 4 : 1;
      const spot = this.standingSpot(reach);
      if (spot) {
        if (this.ragdoll) {
          const recovery = getUpFor(this.ragdoll.points);
          this.getUpClip = recovery.clip;
          this.yaw = recovery.yaw;
        }
        this.finishTumble();
        return this.resumeOnFoot(spot, 'getup');
      }
      if (to === 'ground') {
        if (!pinned) return;
        this.finishTumble();
        return this.restoreNearby(this.pos);
      }
    }

    const overlap = !!hitBlock(this.world, ...this.pos, FLIGHT_RADIUS);
    if (overlap && !pinned) return;
    const last: Vec3 = [...this.pos], v: Vec3 = [...this.vel];
    const hs = Math.hypot(v[0], v[2]);
    const ahead = this.comeRound ?? (hs > 1 ? Math.atan2(v[0], v[2]) : this.yaw);
    const n = this.flightExit(ahead, overlap);
    // Keep the player's heading where possible, sliding along a wall if needed.
    if (this.comeRound !== null) {
      let dx = Math.sin(this.comeRound), dz = Math.cos(this.comeRound);
      if (n) {
        const into = Math.min(0, dx * n[0] + dz * n[1]);
        dx += n[0] * (0.25 - into); dz += n[1] * (0.25 - into);
        const l = Math.hypot(dx, dz); dx /= l; dz /= l;
      }
      const go = Math.max(hs, 16);
      v[0] = dx * go; v[2] = dz * go;
    } else if (n) {
      v[0] = n[0] * 14; v[2] = n[1] * 14;
    }
    const floor = floorBelow(this.world, ...this.pos);
    const flight = this.recoveryVelocity(this.pos, v, floor) ??
      this.recoveryVelocity(this.pos, [6 * Math.sin(ahead), -3, 6 * Math.cos(ahead)], floor);
    if (!flight && !pinned) return;
    this.finishTumble();
    if (!flight) return this.restoreNearby(last);
    this.resumeFlight(this.pos, flight);
  }

  private resumeFlight(spot: Vec3, velocity: Vec3) {
    this.pos = spot;
    this.prevPos = [...spot];
    this.vel = velocity;
    if (Math.hypot(velocity[0], velocity[2]) > 1) this.yaw = Math.atan2(velocity[0], velocity[2]);
    this.suit = 0;
    this.openSuit();
    this.recover = 1;
  }

  private resumeOnFoot(spot: Vec3, landing: 'soft' | 'getup') {
    this.pos = spot;
    this.prevPos = [...this.pos];
    this.vel = [0, 0, 0];
    this.landing = landing; this.landDrop = this.landSpeed = 0;
    this.setMode('ground');
  }
}
