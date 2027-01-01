/**
 * Each crew patrols its own rooftop. One soldier on a staffed base can
 * lift off with a jetpack and keep attacking from above after she lands.
 * It returns to its post when it loses her or she crashes.
 *
 * They only notice her in front of them, and recognise her more quickly up close and slower while she's crouched
 * (noticeRate). Each investigates a glimpse,
 * and shares a confirmed sighting with its crew. They search their roof
 * along her last visible bearing and course. With her in sight a gunner fires a burst of
 * bolts, each roughly at where she'll be if she holds her course. A bolt takes a
 * second or two to arrive, so turning, diving or pulling up while they're on
 * their way makes them miss: the answer to being aimed at is to move, not
 * to wait. A bolt that finds her knocks her down (in the air she tumbles
 * out of the sky; on her feet she's bowled over), and she comes round as
 * from any crash. They shoot at her wherever she is, in the air or on her
 * feet, but not while she's down.
 *
 * What each carries is its `kind` (ROSTERS). Besides the rifle there's a shotgun
 * that has to close with her, a marksman's slow, heavy single shot, and a blade
 * that runs her down and cuts. Every fourth carries a heavy weapon: a grenadier's
 * lobbed shells, or a launcher. One of
 * those locks on for longer, then fires a missile, only ever
 * one of its own in the air at a time. A missile chases her for a few seconds,
 * then loses her and carries on at its last turn rate. A hard turn can make it overshoot,
 * and anything solid it meets on the way (a wall, a roof,
 * the ground) sets it off. It goes off on her too, or near her, and the blast
 * reaches a few metres. Once its own has gone off, the soldier can lock on
 * again.
 *
 * On foot they find their way with the navigation grid (nav.ts): round cargo,
 * up stairs, onto crates, across gaps and off ledges. When she's on foot
 * and out of sight, half a crew's rifles go to where she was last seen
 * while the rest cover from the roof's edge. A crew in contact radios the
 * crews within earshot, who come to look for themselves. The mechs on the
 * broadest roofs (mech.ts) share that radio and fire through the same bolts
 * and missiles.
 *
 * Only nearby rooftop crews and active jetpack soldiers take a step.
 * Sight lines and bolts are tested against only the blocks in the grid
 * cells they pass through.
 */
import { floorBelow, type Solid, type Block, type SurfaceHit, type Vec3, type World } from './world';
import { crossesBlock, key } from './blockGrid';
export { crossesBlock } from './blockGrid';
import { outpost } from './outpost';
import type { Foot } from './kitBlocks';
import { GUNNER_HEIGHT, GUNNER_SCALE } from './figureSize';
import { flyJet, takeOff, type Jetpack } from './jetpack';
import { LEAP_WINDUP, NavGrid, Search, blockProbe, landingTime, leapAt, solidProbe, type Leap, type Route } from './nav';

/** How far (m) a gunner can see and shoot. */
export const GUNNER_RANGE = 280;
/** Seconds to recognise her at 100 m, and seconds to lose a full meter behind cover. */
export const DETECTION_TIME = 3, FORGET_TIME = 2;
/** Metres for immediate recognition, and seconds to search after losing sight. */
export const INSTANT_RANGE = 4, SEARCH_TIME = 30;

/** Seconds of clear sight from a cold start, standing in plain view. Re-evaluate the rate as she moves. */
export function detectionTime(distance: number): number {
  if (distance <= INSTANT_RANGE) return 0;
  return DETECTION_TIME * Math.sqrt((distance - INSTANT_RANGE) / (100 - INSTANT_RANGE));
}

/**
 * Where an enemy can notice her: anywhere within SIGHT[0] (rad) either side of the way it faces, and more slowly
 * out toward SIGHT[1], the edge of its eye. Beyond that she's behind it, and its suspicion doesn't build at all,
 * however close she is or however she stands.
 */
export const SIGHT = [Math.PI / 3, Math.PI / 2] as const;
/** Crouched on the ground she's noticed at this share of the rate she is standing. */
export const CROUCHED = 0.5;

/**
 * How much of a full meter of suspicion an enemy builds a second with her in sight (Infinity: at once; 0: never).
 * The rate falls with her distance (see detectionTime), with how far she is to the side of where it faces (nothing
 * behind it: see SIGHT), and while she crouches (CROUCHED). Bearing is taken across `up` (it can look up or down
 * without turning). `ahead` is the way it faces, square to `up`.
 */
export function noticeRate(eye: Vec3, ahead: Vec3, up: Vec3, target: Target, distance = Math.hypot(target.pos[0] - eye[0], target.pos[1] - eye[1], target.pos[2] - eye[2])): number {
  const to: Vec3 = [target.pos[0] - eye[0], target.pos[1] - eye[1], target.pos[2] - eye[2]];
  const lift = to[0] * up[0] + to[1] * up[1] + to[2] * up[2];
  const flat: Vec3 = [to[0] - up[0] * lift, to[1] - up[1] * lift, to[2] - up[2] * lift], across = Math.hypot(...flat);
  // (Straight over or under it, she's in view.)
  const cos = across < 1e-3 ? 1 : (flat[0] * ahead[0] + flat[1] * ahead[1] + flat[2] * ahead[2]) / across;
  const off = Math.acos(Math.max(-1, Math.min(1, cos)));
  if (off >= SIGHT[1]) return 0;
  const view = off <= SIGHT[0] ? 1 : 1 - (off - SIGHT[0]) / (SIGHT[1] - SIGHT[0]);
  const crouch = target.mode === 'ground' ? target.crouch ?? 0 : 0;
  const stance = 1 - (1 - CROUCHED) * crouch;
  const time = detectionTime(distance);
  return time === 0 ? Infinity : view * stance / time;
}

/** The way a soldier faces, flat, for noticeRate. */
export const gunnerAhead = (g: Gunner): Vec3 => { const yaw = turningYaw(g); return [Math.sin(yaw), 0, Math.cos(yaw)]; };
export const UP: Vec3 = [0, 1, 0];

/** How long (s) a burst takes to charge, with her in sight the whole time. */
export const AIM_TIME = 0.9;
/** How fast (m/s) a bolt flies, and how long (s) it lasts. */
export const BOLT_SPEED = 168, BOLT_LIFE = 2.2;
/** How near (m) her a bolt has to pass to hit. */
export const HIT_RADIUS = 1.4;
/** During executions, shots scatter by metres even up close. Only a close pass counts
 * as a hit, so the last metre of the swoop doesn't put her inside an automatic hit. */
const EXECUTE_SCATTER = 6;
export const EXECUTE_HIT_RADIUS = 0.5;
/** A burst: how many bolts, and the time (s) between them. Then the wait (s) before it can start another. */
export const BURST = 4, BURST_GAP = 0.16, RELOAD = 1.5;
/** How far (radians) a bolt can be off the aim: they're not marksmen. */
export const SPREAD = 0.024;
/**
 * And as games have it, most of a burst misses on purpose (the bolts whizzing past her are the warning): only
 * HIT_CHANCE of bursts can hit at all (less from far off: none in two at SIGHTED metres and beyond), and even then
 * the first WALK_IN bolts of it miss, walking in on her. A bolt that's meant to miss goes MISS_BY metres (between
 * the two) wide of where she'll be, round her any way.
 */
export const HIT_CHANCE = 0.4, WALK_IN = 2, MISS_BY = [2.2, 5] as const;
/** Further off they're worse shots: the scatter as much again for every FAR metres, and her speed misjudged by up to MISLEAD of it at SIGHTED metres and beyond (so the lead's off). */
export const FAR = 100, MISLEAD = 0.35, SIGHTED = 200;
/** How high (m) above its feet a gunner's weapon is. */
export const MUZZLE = 1.5 * GUNNER_SCALE;
/** How fast (m/s) they walk on patrol and run to get a shot, and how wide (m) one is. */
export const WALK = 1.4, RUN = 4.6, GIRTH = 0.45 * GUNNER_SCALE;
/** How fast (m/s) one backs away from her on its own roof: slower than she runs, so she can close with it and strike. */
export const BACK_OFF = 2.4;
/** How far (m) in from its roof's edge a gunner keeps. */
const EDGE = 1.2;
/** Largest change in floor height a robot can step across, in metres. */
const STEP_HEIGHT = 0.7;
/** Health points and damage per hit. REEL and the recoverable fall animation use seconds. */
export const GUNNER_HP = 3, REEL = 0.7, DOWN = 12;
export const GUNNER_DAMAGE = {
  strike: 1, arrow: 1, headshot: GUNNER_HP, sneak: GUNNER_HP, execution: GUNNER_HP,
  // What their own side does to them: a bolt that finds one, a marksman's beam, and a blast from near (`blast`) or further off (`shock`).
  bolt: 1, beam: GUNNER_HP, blast: GUNNER_HP, shock: 1,
} as const;
/** The share of a blast's reach inside which it kills a soldier outright. Further out it staggers and costs one health. */
export const BLAST_LETHAL = 0.5;
/**
 * How a soldier keeps its own side out of its fire. It won't shoot along a line that passes within LANE (m) of
 * another soldier, as far as CARRY (m) past where it's aiming: each shot's own line, wherever its scatter or a
 * meant miss would send it (it tries another, and with none clear holds its fire). With a launcher or shells it won't fire at all while it or anyone of its own is inside
 * BLAST_CLEAR of a blast's reach from where the round would land (she can still bring them into it afterwards),
 * and it backs off to open the range.
 */
export const LANE = 0.9, CARRY = 12, BLAST_CLEAR = 1.25;
type HitKind = keyof typeof GUNNER_DAMAGE;
export type Blow = 'punch' | 'kick' | 'uppercut';
/** Keep a stagger within a follow-up step. A lethal hit hands motion to the ragdoll. */
const KNOCKBACK = {
  punch:    { push: 1.05, lift: 0.045, time: 0.17 },
  kick:     { push: 1.6,  lift: 0.12,  time: 0.21 },
  uppercut: { push: 1.3,  lift: 0.43,  time: 0.35 },
};
type Knockback = { x: number; z: number; elapsed: number; time: number; peak: number };
/** Which of them carry a launcher: every this many'th. */
export const ROCKET_EVERY = 4;
/** How long (s) a launcher takes to lock on, with her in sight the whole time, and how long (s) after its missile's gone before it can lock on again. */
export const LOCK_TIME = 1.6, MISSILE_RELOAD = 3;
/**
 * A missile's speed (m/s): as it leaves the tube; then about hers (PACE of it: a little quicker, so flying straight
 * away it closes on her slowly, and a dive outruns it), but never under SLOWEST or over FASTEST; and how quickly
 * (m/s²) it changes speed to keep that.
 */
export const MISSILE_LAUNCH = 16, MISSILE_PACE = 1.08, MISSILE_SLOWEST = 28, MISSILE_FASTEST = 85, MISSILE_ACCEL = 18;
/** The tightest turn a missile can make (m, its radius): much wider than hers, so a hard turn leaves it going wide. */
export const MISSILE_RADIUS = 110;
/** How it's steered: how many times her bearing's swing it turns at, and how hard it turns toward her besides (1/s). */
const NAV = 3.5, PURSUE = 0.6;
/** Seconds from launch until it loses track of her, and until it goes off by itself. */
export const MISSILE_TRACK_TIME = 6, MISSILE_FUEL = 18;
/** How near her (m) a missile goes off, and how far (m) its blast reaches. */
export const MISSILE_HIT = 1.6, BLAST_RADIUS = 8;
/** What a missile costs her (of a health of 1): going off on her, and at most from a blast near her (less the further off). */
export const MISSILE_COST = 0.5, BLAST_COST = 0.35;
/**
 * An execution: how near (m) a gunner has to be for her to swoop on it from the air, how far off the way she's going
 * it can be (the cosine of the angle: about 55 degrees), and how far above her it can stand (m).
 */
export const EXECUTE_RANGE = 70, EXECUTE_CONE = 0.57, EXECUTE_ABOVE = 6;
/** Follow-up leaps only reach nearby crew. Measure to the same chest height as the marker (m). */
export const CHAIN_RANGE = 8, EXECUTE_CHEST = 1.2 * GUNNER_SCALE;
/** Targeting distance for a planted strike or a jump kick, in metres. */
export const MELEE_RANGE = 3.5;
/** A moving ground attack can drive farther in the direction of the input. */
export const LUNGE_RANGE = 5.5;
/** A roof's crew: at most this many, one for every ROOF_EACH square metres, at least CREW_APART metres apart on a flat roof at spawn. */
export const CREW = 4, ROOF_EACH = 700, CREW_APART = 6;
/**
 * Who's in each full crew, roof by roof in turn. One or two on a small roof are plain rifles. Every fourth soldier
 * anywhere (ROCKET_EVERY) carries a heavy weapon instead, a launcher and a grenadier's by turns.
 */
export const ROSTERS: readonly (readonly Kind[])[] = [
  ['rifle', 'rifle', 'rifle'],
  ['rifle', 'shotgun', 'blade'],
  ['marksman', 'rifle', 'blade'],
  ['shotgun', 'rifle', 'rifle'],
];
export const HEAVIES: readonly Kind[] = ['rocket', 'grenadier'];
/** Spacing in metres around the leader, along an edge and when passing each other. */
const PATROL_RADIUS = 4, POST_GAP = 2.5, PERSONAL_SPACE = 1.3;
/** How clear of the others (m) one posted to a roof later is stood, and how far apart the rings of places tried for it are. */
const POST_APART = 4, POST_RING = 5;
/** The grid they're kept in (m to a cell): the ones in the cells round her are awake. */
const CELL = GUNNER_RANGE;
/** Seconds of recovery on the roof and time between airborne bursts. */
const JET_REST = 10, JET_RELOAD = 3.2;

/** How far (m) a crew in contact is heard by other crews, and how long (s) the call takes to reach them. */
export const RADIO_RANGE = 180, RADIO_DELAY = 1.2;
/** What a soldier carries. Its place in the crew decides (ROSTERS). */
export type Kind = 'rifle' | 'rocket' | 'shotgun' | 'marksman' | 'grenadier' | 'blade';
/** A crew asked for by name: this roof, these soldiers, and whether one of its rifles flies. */
export interface Post { block: Block; kinds: readonly Kind[]; jetpack?: boolean }
/**
 * A gun that fires bolts: seconds to take aim and to reload, bolts in a burst and the gap between them (s), pellets
 * to a shot and how far each strays (radians), the bolt's speed (m/s) and life (s), the share of her health one
 * costs (none given: the usual, flight.ts HIT_COST), and how often a burst is meant to hit from close by.
 */
export interface Firearm { aim: number; reload: number; burst: number; gap: number; pellets: number; spread: number; speed: number; life: number; cost?: number; sure: number; /** Each shot is charged from nothing. */ fresh?: boolean; /** Its shot is a beam: drawn as one line from the gun to as far as it has got. */ beam?: boolean }
/**
 * The rifle walks a burst in. The shotgun throws a pattern that's gone in under 50 m, so it has to close: every
 * pellet that finds her counts, so it's worst point-blank and thins out as the pattern opens.
 * The marksman's shot is a laser: far faster than any bolt, true and heavy, and charged from nothing every time.
 * Five seconds with its sighting laser on her the whole while (npcsView.ts draws it from `aim`), and the charge
 * drains whenever it loses her.
 */
export const FIREARMS: Partial<Record<Kind, Firearm>> = {
  rifle: { aim: AIM_TIME, reload: RELOAD, burst: BURST, gap: BURST_GAP, pellets: 1, spread: SPREAD, speed: BOLT_SPEED, life: BOLT_LIFE, sure: HIT_CHANCE },
  shotgun: { aim: 0.55, reload: 2.1, burst: 1, gap: 0, pellets: 7, spread: 0.06, speed: 110, life: 0.42, cost: 0.04, sure: 0.7 },
  marksman: { aim: 5, reload: 1.5, burst: 1, gap: 0, pellets: 1, spread: 0.003, speed: 900, life: 0.36, cost: 0.5, sure: 0.75, fresh: true, beam: true },
};
/** How far a firearm's bolts carry (m). */
export const reach = (f: Firearm) => f.speed * f.life;
/**
 * A grenadier's shell: lobbed at SHELL_SPEED under SHELL_GRAVITY, fused to go off where she should be by then
 * (or on whatever it meets first). Seconds to aim and reload, the furthest it's thrown, and the blast: its reach (m)
 * and the share of her health it costs at the centre.
 */
export const SHELL_SPEED = 46, SHELL_GRAVITY = 14, SHELL_AIM = 1.3, SHELL_RELOAD = 3.4, SHELL_RANGE = 130, SHELL_BLAST = 6.5, SHELL_COST = 0.3;
/**
 * A blow at arm's length. It starts once she's on foot inside `start` (m), and lands `hit` seconds in on whatever is
 * still within `reach` and in front of it. `time` is the whole stroke, `rest` the pause after it, `cost` the share of
 * her health it takes. Every soldier has one: the blade's cut, and for the rest a jab with the weapon in their hands,
 * quicker and lighter. So nobody backs away from her: up close they hit, and otherwise they keep shooting.
 */
export interface Melee { start: number; reach: number; hit: number; time: number; rest: number; cost: number }
export const BLADE: Melee = { start: 1.9, reach: 2.4, hit: 0.45, time: 0.85, rest: 0.7, cost: 0.34 };
export const JAB: Melee = { start: 1.8, reach: 2.2, hit: 0.32, time: 0.7, rest: 1, cost: 0.2 };
export const meleeOf = (kind: Kind): Melee => kind === 'blade' ? BLADE : JAB;
/** The blade runs at her at this pace (m/s). */
export const CHARGE = 5.6;
/** Who closes with her on foot: the blade and the shotgun always, half the rifles, the rest never. */
const HUNTS: Record<Kind, 'always' | 'some' | 'never'> = { blade: 'always', shotgun: 'always', rifle: 'some', rocket: 'never', marksman: 'never', grenadier: 'never' };
/** Seconds between shots, for the reloading pose. */
export const reloadTime = (kind: Kind) => FIREARMS[kind]?.reload ?? (kind === 'grenadier' ? SHELL_RELOAD : kind === 'blade' ? BLADE.rest : MISSILE_RELOAD);
/** How far (m) from itself a soldier will set out for her on foot, and the longest (s) it keeps at it. */
export const HUNT_RANGE = 140, HUNT_TIME = 90;
/** Her hips above her feet, near enough: a sighting is of her middle, a route is to where she stands. */
const HIPS = 0.9;
/** Seconds a searcher looks round one place before it moves on to the next, and how far on (m) each next place is. */
const LOOK_ROUND = 4, SEARCH_STRIDE = 10;
/** Seconds a pilot in the air keeps on to where it last saw her, and looks, before it turns for home. */
export const PILOT_SEARCH = 8;
/**
 * A pilot lands by her once she's down: after hovering HOVER seconds within LAND_WITHIN (m) of her, at a clear
 * place LAND_OFF (m) from her. On foot it takes off again for her if she flies, or is more than SORTIE (m)
 * off or CLIMB (m) above or below. After a landing by her it's ready again in JET_HOP seconds. With nobody
 * left to fight it flies home, unless home is within JET_HOME (m) on the same level: then it walks.
 */
export const HOVER = 1.2, LAND_WITHIN = 32, LAND_OFF = 10, SORTIE = 40, CLIMB = 8, JET_HOP = 3, JET_HOME = 25;
/** Path search cells looked at each step, across every soldier, and rows of a navigation tile sampled. */
const SEARCH_CELLS = 250, NAV_ROWS = 4;
/** Cells a search on patrol looks at, at most: on foot, about its own roof. */
const PATROL_CELLS = 1500;
/** Beyond this (m) from her a crew walks the old straight lines: there's no one to see the difference. */
const NAV_RANGE = 300;

type Sighting = {
  pos: Vec3; vel: Vec3; mode: string; confirmed: boolean; lostFor: number; scanYaw?: number; side?: number;
  /** Goes to where she was rather than covering from the edge. Undecided until it's first needed. */
  hunt?: boolean;
  /** Where she was when no way to her could be found. Worth another try once she's moved on. */
  noWay?: Vec3;
  /** Seconds spent on this hunt. */
  chase?: number;
  /** Seconds looking round where it is now, and how many places it has looked. */
  swept?: number; stops?: number;
  /** Where on its roof it first stood to look: the crew's line shifts along the edge from there. */
  base?: [number, number];
};

/** What a soldier is doing, in the order it's decided. */
export type Mind = 'held' | 'strike' | 'charge' | 'hunt' | 'reposition' | 'investigate' | 'engage' | 'search' | 'return' | 'guard' | 'patrol';

/** The way to a goal: the route, how far along it is, and what it was planned for. */
interface Path { route: Route; at: number; goal: [number, number, number]; dropped: number; revision: number; direct: boolean }

export interface Gunner {
  /** A firearm (FIREARMS), a launcher (one missile at a time), a grenadier's shells or a blade. */
  kind: Kind;
  /** Seconds into a blow at arm's length (null: none in progress), and until it can start another. */
  swing: number | null; rest: number;
  /** Its missile in the air (null: none: it can lock on again once its reload's done). */
  missile: Missile | null;
  /** World position at the boots. */
  pos: Vec3;
  /** First footing on this slab, kept still while the crew patrols. */
  roofStart: Vec3;
  block: Block;
  /** Its place on patrol relative to the crew's centre (x, z). */
  offset: [number, number];
  /** The pack stays on its owner. Flight starts and ends on this roof. */
  jetpack?: boolean;
  jet: Jetpack | null;
  jetReady: number;
  /** Where it means to face, in radians about y (0 along +z): the way it's going, or her. (Backing off, it faces the other way.) */
  yaw: number;
  /** Where it does face: turned toward `yaw` at TURN_SPEED, never all at once. It's seen, sees and fires this way. */
  face: number;
  /** The burst's charge (0-1), and the time (s) until it can start another. */
  aim: number; cool: number;
  /** Suspicion rises from 0 to 1. Once hostile it remembers her until this drains completely. */
  detection: number; hostile: boolean;
  /** Raw line of sight, independent of recognition, and where it's aiming. */
  sees: boolean; at: Vec3;
  /** (Until it looks again, s.) */
  look: number;
  /** How long ago (s) it last fired. */
  since: number;
  /**
   * Where it's walking or running to (x, z, and the height of the floor there when that isn't its own;
   * null: standing), how fast it's going (m/s), and how long (s) it'll stand before its next patrol.
   */
  goal: [number, number, number?] | null; speed: number; wait: number;
  /** Standing about, how long (s) until it looks off another way (see glance). */
  glance: number;
  /** Word of her from its crew or the radio that it hasn't taken in yet, and how long (s) until it does (see HEED). */
  news: { seen: Sighting; in: number } | null;
  /** What it decided to do this step. */
  mind: Mind;
  /** Its way to the goal through the navigation grid, the search for one, and when (s) it last asked. */
  path: Path | null; plan: { search: Search; goal: [number, number, number] } | null; planned: number;
  /** A hop in progress: its arc and the time into it (negative while it crouches to spring). */
  leap: { arc: Leap; t: number } | null;
  /** Seconds left absorbing a landing, of how many. */
  land: number; landFor: number;
  /** Turning on the spot to face the way it's about to go: seconds left, of how many, from which facing (rad), and when (s) the last such turn ended. */
  turn: number; turnFor: number; turnFrom: number; turned: number;
  /** Down off its roof with no way back up: it guards where it is. */
  stranded: boolean;
  /** The speed it'll pick up again once it has a route. */
  pace: number;
  /** Its own last glimpse or the crew's latest report. A search can outlast the red arc. */
  lastSeen: Sighting | null;
  /** Bolts left in the burst it's firing, and the time (s) to the next; and whether this burst may hit at all. */
  burst: number; gap: number; meant?: boolean;
  /** Health persists until reset. At zero the body stays down and the rig takes over. */
  hp: number; lastHit?: HitKind; reel: number; down: number;
  /** Extra launch from a high-speed execution (0–1), held until the rig takes over. */
  launch: number;
  blow: Blow;
  knockback: Knockback | null;
  /** Being executed. Keep the contact point still while continuing to fire. */
  pinned?: boolean;
}

/** A retreat reverses the stride and keeps the soldier facing the player. */
export const backingUp = (g: Gunner) => g.sees && g.speed === BACK_OFF;
/** Where it means to face: the way it's going (or round about, backing off), or her. */
export const meantYaw = (g: Gunner) => g.yaw + (backingUp(g) ? Math.PI : 0);
/** Where it faces. */
export const facingYaw = (g: Gunner) => g.face;
/**
 * How fast (rad/s) a soldier turns: steadily about its rounds, quicker with her about or on the run. Nothing it does
 * turns it at once: `face` comes round to where it means to face at this rate. It won't step while it faces more than
 * STEP_OFF (rad) off its way, and slows short of that; it lays no aim on her, nor fires, more than FIRE_OFF off her.
 */
export const TURN_SPEED = { calm: 3, hurried: 5.5 }, STEP_OFF = 0.7, FIRE_OFF = 0.3;
const off = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
/**
 * A soldier faces the way it goes. Setting off, or doubling back, somewhere ABOUT_FACE (rad) or more off the way it
 * faces, it first turns there on the spot, which takes TURN_TIME[0] seconds and TURN_TIME[1] more per radian (and
 * TURN_CALM times as long at a walk). Anything less its stride carries round as it goes. It doesn't
 * turn so for a step round a crewmate or along a wall, nor twice within TURN_REST seconds. (Sent somewhere else while
 * it turns, it turns on from where it had got to.)
 */
export const ABOUT_FACE = 1, TURN_TIME = [0.24, 0.13], TURN_CALM = 1.4, TURN_REST = 0.5;
/**
 * Each soldier is its own (0..1, the same for whoever is posted to that spot): how soon it takes in word of her
 * (HEED), how briskly it walks its rounds (STROLL), so a crew doesn't all go at once, nor all the same way.
 */
export const temper = (g: Gunner) => { const h = Math.sin(g.roofStart[0] * 12.9898 + g.roofStart[2] * 78.233) * 43758.5453; return h - Math.floor(h); };
/** Seconds before word from the crew or the radio is acted on: the first, and up to the second more (see temper). */
export const HEED = [0.15, 0.65];
/** Its pace on its rounds, a share of WALK: the first, and up to the second more (see temper). */
export const STROLL = [0.85, 0.15];
const stroll = (g: Gunner) => WALK * (STROLL[0] + STROLL[1] * temper(g));
/** How far (m) from its place by the patrol's leader it may wander, and how far it's let fall behind before it hurries. */
const LOITER = 2.5, LAG = 6;
/** The patrol's leader goes from where it is to somewhere this far (m) off, give or take, on its roof. */
const HOP = [3, 10];
/** How fast it's walking (m/s): its speed, but nothing while it turns to face the way it means to go. */
export const striding = (g: Gunner) => g.turn > 0 ? 0 : g.speed;
/** Where it faces (it's turned toward turnTarget). */
export const turningYaw = (g: Gunner) => g.face;
/** How fast it can come round just now, in radians a second (see TURN_SPEED). */
export const turnRate = (g: Gunner) =>
  g.sees || g.hostile || !!g.jet || g.speed > WALK || g.reel > 0 || g.swing !== null ? TURN_SPEED.hurried : TURN_SPEED.calm;
/** A step of its turning: toward where it means to face (eased, in a turn on the spot), never quicker than turnRate. */
export function comeRound(g: Gunner, dt: number) {
  const most = turnRate(g) * dt, by = turnTarget(g) - g.face;
  const face = g.face + Math.max(-most, Math.min(most, Math.atan2(Math.sin(by), Math.cos(by))));
  g.face = Math.atan2(Math.sin(face), Math.cos(face));
}
/** Where it means to face, part-way through such a turn (the turn eased in and out) and otherwise. */
function turnTarget(g: Gunner) {
  const to = meantYaw(g);
  if (g.turn <= 0) return to;
  const u = 1 - g.turn / g.turnFor, by = to - g.turnFrom;
  return to - Math.atan2(Math.sin(by), Math.cos(by)) * (1 - u * u * (3 - 2 * u));
}

/** Within 60° of a roof guard's back she can take it unawares (she's out of its sight there anyway: see SIGHT).
 * A guard that has already recognised her keeps tracking her. */
function inBlindSpot(g: Gunner, from: Vec3) {
  if (g.jet || g.hostile) return false;
  const dx = g.pos[0] - from[0], dz = g.pos[2] - from[2], yaw = facingYaw(g);
  return dx * Math.sin(yaw) + dz * Math.cos(yaw) > 0.5 * Math.hypot(dx, dz);
}

export function canSneakAttack(g: Gunner, from: Vec3) {
  return !g.down && !g.pinned && g.reel <= 0 && !g.sees && inBlindSpot(g, from);
}

/** `cost`: the share of her health it takes (none given: the usual). */
export interface Bolt { pos: Vec3; vel: Vec3; life: number; cost?: number; age?: number; beam?: Beam; /** Whose it is: it can't hit its own firer. */ by?: Gunner }
/** A marksman's shot, for drawing: from its gun to as far as it has got, and (once it has stopped) how long ago. */
export interface Beam { owner: Gunner; from: Vec3; to: Vec3; age: number; live: boolean }
/** How long a beam hangs in the air after it lands (s). */
export const BEAM_FADE = 0.3;
/** A grenadier's shell in the air, and the seconds left on its fuse. */
export interface Shell { pos: Vec3; vel: Vec3; fuse: number; by?: Gunner }
/** A blade's cut landing on her: the way it drives her (m/s), and what it costs. */
export interface Cut { by: Vec3; cost: number; from: Vec3; kind: Kind }
/** The turn vector is the angular velocity of the flight direction in world space (rad/s). */
export interface Missile { pos: Vec3; vel: Vec3; turn: Vec3; age: number; owner: { missile: Missile | null; cool: number }; /** Other than a soldier's. */ warhead?: Warhead }
/**
 * A missile unlike a soldier's (a mech's: mech.ts). The speed it leaves at and the least and most it flies at
 * (m/s), the tightest circle it can turn (m), how long it follows her (s), what it costs her on her and beside
 * her, how far its blast reaches (m), and how big it's drawn.
 */
export interface Warhead { launch: number; slowest: number; fastest: number; radius: number; track: number; cost: number; beside: number; blast: number; size: number }
/**
 * A missile going off: where, whether it was on her, and what it does to her: the share of her health it costs
 * (0: out of reach) and the shove (m/s, away from it).
 */
export interface Blast { pos: Vec3; direct: boolean; hurt: number; push: Vec3; size?: number }
/** A crash clears contact. During the protected part of a landing, pilots can still track her. */
export interface Target { pos: Vec3; vel: Vec3; mode: string; landing?: boolean; executing?: boolean; crouch?: number }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Whether anything's in the way between two points (a block, or the ground). Only the blocks in the grid cells the line passes over are tried. */
export function blocked(world: World, a: Vec3, b: Vec3): boolean {
  // (Where the buildings' own walls are what's solid, it's those that are in the way or aren't: a gunner doesn't
  // see her, and a bolt doesn't pass, through a wall that's there to look at.)
  if (world.solid) return a[1] < (world.bottom ?? 0) || b[1] < (world.bottom ?? 0) || world.solid.blocked(a, b);
  return a[1] < 0 || b[1] < 0 || crossesBlock(world, a, b);
}

type GunnerStart = Pick<Gunner, 'kind' | 'block' | 'pos' | 'offset' | 'yaw' | 'cool' | 'look' | 'wait'>;

function atStart(start: GunnerStart): Gunner {
  const [x, y, z] = start.pos;
  return {
    ...start, face: start.yaw, pos: [x, y, z], roofStart: start.pos, offset: [...start.offset], missile: null, jet: null, jetReady: 0,
    detection: 0, hostile: false, aim: 0, sees: false, at: [x, y + MUZZLE, z + 1], since: 99,
    goal: null, speed: 0, glance: 2 + start.wait, news: null, lastSeen: null, burst: 0, gap: 0, meant: false, swing: null, rest: 0,
    mind: 'patrol', path: null, plan: null, planned: -9, leap: null, land: 0, landFor: 0, turn: 0, turnFor: 0, turnFrom: 0, turned: -9, stranded: false, pace: 0,
    hp: GUNNER_HP, lastHit: undefined, reel: 0, down: 0, launch: 0, blow: 'punch', knockback: null, pinned: false,
  };
}

function forget(g: Gunner) {
  g.news = null;
  if (g.lastSeen) { g.lastSeen = null; g.goal = null; g.speed = 0; g.stranded = false; }
  g.swing = null;
  g.sees = g.hostile = false;
  g.detection = g.aim = g.burst = 0;
}

/** Copy both vectors. The player can reuse them and each robot searches independently. */
function remember(g: Gunner, from: Pick<Target, 'pos' | 'vel' | 'mode'>, confirmed: boolean) {
  const seen = g.lastSeen ??= { pos: [0, 0, 0], vel: [0, 0, 0], mode: from.mode, confirmed, lostFor: 0 };
  if (seen.lostFor) {
    g.goal = null; g.speed = 0;
    seen.lostFor = 0; seen.scanYaw = seen.side = undefined; seen.swept = seen.stops = 0; seen.base = undefined;
  }
  // On the wing she can't be walked to, however near she passes. Once she's down again, think again.
  if (from.mode === 'flying' || (from.mode === 'ground' && seen.mode !== 'ground' && !seen.hunt)) seen.hunt = seen.noWay = undefined;
  seen.confirmed ||= confirmed;
  seen.mode = from.mode;
  for (let i = 0; i < 3; i++) {
    g.at[i] = seen.pos[i] = from.pos[i];
    seen.vel[i] = from.vel[i];
  }
}

function turnTowards(g: Gunner, yaw: number, maxTurn: number) {
  const delta = yaw - g.yaw;
  g.yaw += Math.max(-maxTurn, Math.min(maxTurn, Math.atan2(Math.sin(delta), Math.cos(delta))));
}

export class Gunners {
  readonly gunners: Gunner[] = [];
  /** Keep airborne members awake even after the player leaves their home grid cell. */
  private readonly airborne = new Set<Gunner>();
  private readonly starts: GunnerStart[] = [];
  private readonly startSeed: number;
  readonly bolts: Bolt[] = [];
  /** The marksmen's shots, to draw: each from its gun to as far as it has got, kept a moment after it lands. */
  readonly beams: Beam[] = [];
  readonly missiles: Missile[] = [];
  readonly shells: Shell[] = [];
  /** Cuts that landed on her this step, and where a blade began a swing. */
  readonly cuts: Cut[] = [];
  readonly swings: Vec3[] = [];
  /** What the bolt that found her this step costs her (undefined: the usual). */
  struckCost: number | undefined;
  /** Surface contacts this step, separate from hits on the player. */
  readonly boltImpacts: Pick<SurfaceHit, 'point' | 'normal'>[] = [];
  private readonly boltContact = { fraction: 1, normal: [0, 0, 0] as Vec3 };
  /** The missiles that went off in the last step (cleared at the start of each). */
  readonly blasts: Blast[] = [];
  /** Origins this step, including projectiles that immediately hit a surface. */
  readonly shots: Vec3[] = [];
  readonly launches: Vec3[] = [];
  /** The gunners that have been put on top of their buildings (where the buildings' own walls are what's solid). */
  private topped = new WeakSet<Gunner>();
  /** Only the few on the same roof move together. */
  private crews = new Map<Block, Gunner[]>();
  get rooftops(): ReadonlyMap<Block, readonly Gunner[]> { return this.crews; }
  /** When (s, this.clock) each not yet on top of its building is next tried. */
  private retry = new WeakMap<Gunner, number>();
  private clock = 0;
  /** This step, the soldier being moved stepped round something in its way, off the line it means to take. */
  private aside = false;
  /** Where they can walk and leap. Made on the first step, from whatever is solid by then. */
  nav: NavGrid | null = null;
  private navFor: unknown;
  /** Soldiers waiting on a path search, first come first served. */
  private planning: Gunner[] = [];
  private lastTarget: Vec3 = [0, 0, 0];
  /** The latest confirmed sighting by anyone, for the crews in earshot of whoever made it. */
  private alert: { seen: Sighting; from: Vec3; crew: Block; since: number; at: number } | null = null;
  /**
   * Whether the buildings' own walls are what they stand on (set before the walls are in: main.ts, with a city).
   * Then one not yet put on top of its building isn't anywhere yet: not drawn, and it does nothing (grounded).
   */
  onWalls = false;

  /** A roof guard needs its building to be loaded before it can appear. */
  grounded(g: Gunner): boolean { return !this.onWalls || this.topped.has(g); }
  /** The gunners thought about last step: the ones in the grid cells round her. */
  awake: Gunner[] = [];
  private awakeCell?: number;
  /** Shots fired, and shots that found her. */
  fired = 0; hits = 0; launched = 0; killed = 0;
  /** Times one of their own rounds or blasts hurt one of them. */
  friendly = 0;
  private cells = new Map<number, Gunner[]>();
  private heavies = 0;
  private seed: number;
  private rnd = () => (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;

  /**
   * One crew to a rooftop, away from the tower she starts on and the platforms she lands on. Or, given `posts`,
   * exactly the crews asked for on exactly those roofs (the rogues' gallery posts its platform this way).
   */
  /** Whether the crews make camp on their roofs (rooftops.ts). Not where they've been posted by name. */
  readonly camps: boolean;
  /** Roof equipment shared by the crew and camp placement tests. */
  readonly machinery = new Map<Block, Foot[]>();

  constructor(readonly world: World, count = 150, seed = 23, apart = 60, posts?: readonly Post[]) {
    this.camps = !posts;
    this.seed = seed;
    const rnd = this.rnd;
    if (posts) {
      for (const { block: b, kinds, jetpack } of posts) {
        const middle: Vec3 = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
        // The first in the middle, the rest in a ring round it.
        const team = kinds.map((kind, k) => {
          const a = (k * Math.PI * 2) / Math.max(1, kinds.length - 1), r = k ? CREW_APART + 0.5 : 0;
          return this.place(b, [middle[0] + Math.cos(a) * r, b.max[1], middle[2] + Math.sin(a) * r], middle, kind);
        });
        const pilot = jetpack ? [...team].reverse().find(g => g.kind === 'rifle') : undefined;
        if (pilot) pilot.jetpack = true;
        this.crews.set(b, team);
      }
      this.startSeed = this.seed;
      return;
    }
    const roofs = world.blocks.filter((b) => {
      if (b.kind === 'platform') return false;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], top = b.max[1];
      if (w < 8 || d < 8 || top < 30) return false;
      // (Nothing built on top of it where the gunner would walk.)
      if (world.blocks.some((o) => o !== b && o.min[1] < top + 3 && o.max[1] > top + 0.1 && o.max[0] > b.min[0] && o.min[0] < b.max[0] && o.max[2] > b.min[2] && o.min[2] < b.max[2])) return false;
      const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2;
      // Keep the spire's climbing route clear even when starting outside the walls.
      if (world.ruins && (b.kind === 'tower' || Math.hypot(x, z) <= 300)) return false;
      return Math.hypot(x - world.spawn.pos[0], z - world.spawn.pos[2]) > 300;
    });
    // (Shuffled, then taken while they're not on top of each other.)
    for (let i = roofs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [roofs[i], roofs[j]] = [roofs[j], roofs[i]]; }
    let taken = 0;
    for (const b of roofs) {
      if (taken >= count) break;
      const middle: Vec3 = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
      // (Only those in the grid cells round it can be that near: quick, however many there are.)
      if (this.near(middle[0], middle[2]).some((g) => Math.hypot(g.pos[0] - middle[0], g.pos[2] - middle[2]) < apart)) continue;
      taken++;
      // Even on a broad roof they start in a group, with room to close ranks on patrol.
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2];
      const crew = Math.max(1, Math.min(CREW, outpost(b).plan.crew, Math.floor((w * d) / ROOF_EACH)));
      const spots: Vec3[] = [middle];
      const turn = crew > 1 ? rnd() * Math.PI * 2 : 0;
      for (let k = 1; k < crew; k++) {
        const a = turn + (k * Math.PI * 2) / (crew - 1), r = CREW_APART + 0.5;
        const p: Vec3 = [middle[0] + Math.cos(a) * Math.min(w / 2 - EDGE, r), b.max[1], middle[2] + Math.sin(a) * Math.min(d / 2 - EDGE, r)];
        // (Apart, and none of them any nearer where she starts than a roof's middle may be.)
        if (spots.every((o) => Math.hypot(o[0] - p[0], o[2] - p[2]) >= CREW_APART) && Math.hypot(p[0] - world.spawn.pos[0], p[2] - world.spawn.pos[2]) > 300) spots.push(p);
      }
      const roster = ROSTERS[spots.length < 3 ? 0 : this.crews.size % ROSTERS.length];
      let light = 0;
      const team = spots.map(pos => this.place(b, pos, middle, this.gunners.length % ROCKET_EVERY === ROCKET_EVERY - 1
        ? HEAVIES[this.heavies++ % HEAVIES.length] : roster[light++ % roster.length]));
      // Keep a guard on the roof. Prefer a follower so the patrol leader stays put.
      if (team.length > 1) {
        const last = team[team.length - 1];
        const pilot = last.kind === 'rifle' ? last : team.slice(0, -1).reverse().find(g => g.kind === 'rifle');
        if (pilot) pilot.jetpack = true;
      }
      this.crews.set(b, team);
    }
    // A compressor or a pump base can be the highest level surface.
    // Reserve their footprints before selecting the crew's footing.
    const plan = world.ruins;
    if (plan) for (const s of plan.sections) {
      const k = plan.kinds[s.kind];
      if (k.plinthCorner === undefined) continue;
      const a = s.turn * Math.PI / 2, c = Math.abs(Math.cos(a)), t = Math.abs(Math.sin(a));
      const width = k.size[0] * s.scale[0], depth = k.size[2] * s.scale[2];
      const w = width * c + depth * t, d = depth * c + width * t;
      const [x, y, z] = s.pos;
      for (const block of this.crews.keys()) {
        const { min, max } = block;
        if (Math.abs(max[1] - y) > 0.01 || x + w / 2 <= min[0] || x - w / 2 >= max[0] ||
            z + d / 2 <= min[2] || z - d / 2 >= max[2]) continue;
        if (!this.machinery.has(block)) this.machinery.set(block, []);
        this.machinery.get(block)!.push({ x, z, w, d });
      }
    }
    this.startSeed = this.seed;
  }

  /**
   * One more soldier on a roof that's already a post (the gallery's spawn buttons): in the roof's middle if
   * nobody is near it, or the nearest place round it that's clear of the living. Null if the roof is full.
   */
  post(block: Block, kind: Kind, jetpack = false): Gunner | null {
    const team = this.crews.get(block), pos = this.room(block);
    if (!team || !pos) return null;
    const g = this.place(block, pos, [(block.min[0] + block.max[0]) / 2, block.max[1], (block.min[2] + block.max[2]) / 2], kind);
    if (jetpack) g.jetpack = true;
    team.push(g);
    // (Whoever is awake was worked out for the cell she's in: again, with this one in it.)
    this.awakeCell = undefined;
    return g;
  }

  /** Where the next one posted to a roof would stand, if it's a post and there's room on it: rings round its middle, tried from the inside out. */
  room(block: Block): Vec3 | null {
    const team = this.crews.get(block);
    if (!team) return null;
    const cx = (block.min[0] + block.max[0]) / 2, cz = (block.min[2] + block.max[2]) / 2;
    const reach = Math.min(block.max[0] - block.min[0], block.max[2] - block.min[2]) / 2 - EDGE - 1;
    const clear = (x: number, z: number) => team.every(g => g.down === Infinity
      || (Math.hypot(g.pos[0] - x, g.pos[2] - z) >= POST_APART && Math.hypot(g.roofStart[0] - x, g.roofStart[2] - z) >= POST_APART));
    for (let ring = 0; ring * POST_RING <= reach; ring++) {
      const r = ring * POST_RING, places = Math.max(1, ring * 6);
      for (let k = 0; k < places; k++) {
        const a = (k * Math.PI * 2) / places + ring * 0.5, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
        if (clear(x, z)) return [x, block.max[1], z];
      }
    }
    return null;
  }

  /** Nobody left anywhere, and nothing of theirs in the air. Their roofs are still posts, to be posted to again. */
  clear() {
    this.gunners.length = this.starts.length = 0;
    for (const team of this.crews.values()) team.length = 0;
    this.cells.clear();
    this.reset();
  }

  /** Restore the original crews in place so the grid and crew lists still refer to them. */
  reset() {
    this.gunners.forEach((g, i) => Object.assign(g, atStart(this.starts[i])));
    this.seed = this.startSeed;
    this.clock = 0;
    this.planning.length = 0;
    this.alert = null;
    this.airborne.clear();
    this.topped = new WeakSet();
    this.retry = new WeakMap();
    this.awakeCell = undefined;
    this.awake.length = this.bolts.length = this.beams.length = this.missiles.length = this.shells.length = this.blasts.length = 0;
    this.cuts.length = this.swings.length = 0;
    this.boltImpacts.length = this.shots.length = this.launches.length = 0;
    this.fired = this.hits = this.launched = this.killed = this.friendly = 0;
  }

  /** A gunner on a roof, standing at `pos`. */
  private place(b: Block, pos: Vec3, middle: Vec3, kind: Kind): Gunner {
    const dx = pos[0] - middle[0], dz = pos[2] - middle[2], scale = PATROL_RADIUS / (Math.hypot(dx, dz) || 1);
    const rnd = this.rnd;
    const start: GunnerStart = {
      kind,
      pos, block: b, offset: [dx * scale, dz * scale],
      yaw: rnd() * Math.PI * 2, cool: rnd() * RELOAD, look: rnd() * 0.2, wait: rnd() * 4,
    };
    this.starts.push(start);
    const g = atStart(start);
    this.gunners.push(g);
    // Keep the whole crew in the same cell so it wakes up together.
    const k = key(Math.floor(middle[0] / CELL), Math.floor(middle[2] / CELL)), at = this.cells.get(k);
    if (at) at.push(g); else this.cells.set(k, [g]);
    return g;
  }

  /** Where a gunner's weapon is. */
  muzzle(g: Gunner): Vec3 { return [g.pos[0], g.pos[1] + MUZZLE, g.pos[2]]; }

  /** Sample their error on each shot, including bursts already under way when she swoops. */
  private aimAt(target: Target): Vec3 {
    const p = target.pos;
    if (!target.executing) return p;
    const miss = () => (this.rnd() * 2 - 1) * EXECUTE_SCATTER;
    return [p[0] + miss(), p[1] + miss(), p[2] + miss()];
  }

  /** Airborne soldiers stay in their crew but leave the roof's spatial cell. */
  near(x: number, z: number): Gunner[] {
    const out: Gunner[] = [], i = Math.floor(x / CELL), j = Math.floor(z / CELL);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      const at = this.cells.get(key(a, b));
      if (at) for (const g of at) if (!g.jet) out.push(g);
    }
    for (const g of this.airborne) out.push(g);
    return out;
  }

  /** Place the crew as soon as the roof is available, without waking its AI. */
  prepareRoof(crew: readonly Gunner[]) {
    const solid = this.world.solid;
    if (solid) for (const g of crew) if (!this.topped.has(g)) this.seat(g, crew, solid);
  }

  private seat(g: Gunner, crew: readonly Gunner[], solid: Solid) {
    // (Tried now and then, not every step: its building's walls come into the physics a storey at a time as
    // she nears, and until its top's there, there's nowhere to put it. Till then it's left out: see grounded.)
    if ((this.retry.get(g) ?? 0) > this.clock) return;
    this.retry.set(g, this.clock + 0.4);
    const b = g.block, over = b.max[1] + 250, lowest = b.max[1] - 40;
    let best: Vec3 | null = null, score = -Infinity;
    // On a ruin the roof's middle can be a hole. Once one has footing, try level spots around it
    // before searching the whole roof again. Look at where the others are now, as they may have moved.
    const claimed = crew.filter((o) => this.topped.has(o)).map((o) => o.jet ? o.roofStart : o.pos);
    const first = claimed[0];
    const equipment = this.machinery.get(b);
    const onMachine = (x: number, z: number) => equipment?.some(p =>
      Math.abs(x - p.x) < p.w / 2 + GIRTH && Math.abs(z - p.z) < p.d / 2 + GIRTH);
    // A level point can still be tight against a parapet or a raised lip.
    // Check against the bare building so respawns keep the original layout.
    const room = (x: number, y: number, z: number) => solid.canStand(x, y, z, GUNNER_HEIGHT, GIRTH, true);
    const level = (x: number, y: number, z: number) => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([u, v]) => Math.abs((solid.floorBelow(x + u, over, z + v, true) ?? -1e9) - y) < 0.5);
    if (first) {
      const angle = Math.atan2(g.offset[1], g.offset[0]);
      for (let i = 0; i < 8; i++) {
        const a = angle + i * Math.PI / 4;
        const [x, z] = this.onRoof(g, first[0] + Math.cos(a) * PATROL_RADIUS, first[2] + Math.sin(a) * PATROL_RADIUS);
        if (claimed.some((o) => Math.hypot(o[0] - x, o[2] - z) < PATROL_RADIUS - 0.5)) continue;
        const y = solid.floorBelow(x, over, z, true);
        if (y !== null && !onMachine(x, z) && Math.abs(y - first[1]) < 0.5 && level(x, y, z) && room(x, y, z)) { best = [x, y, z]; break; }
      }
    }
    for (let pass = 0; pass < 2 && !best; pass++) for (let i = 1; i <= 7; i++) for (let j = 1; j <= 7; j++) {
      const x = b.min[0] + ((b.max[0] - b.min[0]) * i) / 8, z = b.min[2] + ((b.max[2] - b.min[2]) * j) / 8;
      if (pass === 0 && claimed.some((o) => Math.hypot(o[0] - x, o[2] - z) < CREW_APART)) continue;
      const y = solid.floorBelow(x, over, z, true);
      if (y === null || y < lowest) continue;
      // (Level: what's a stride away each way is at about the same height. A level place beats a higher point;
      // of those as good, the nearer where it was meant to stand.)
      const k = Math.round(y) + (level(x, y, z) ? 1000 : 0) - (onMachine(x, z) ? 100 : 0)
        - Math.hypot(x - g.pos[0], z - g.pos[2]) * 0.01;
      if (k > score && room(x, y, z)) { score = k; best = [x, y, z]; }
    }
    if (!best) return;
    g.roofStart = [...best];
    g.pos = best; g.goal = null; g.speed = 0;
    this.topped.add(g);
  }

  /** The nearest point of a gunner's roof to a place (kept in from the edge). */
  private onRoof(g: Gunner, x: number, z: number): [number, number] {
    const b = g.block;
    return [Math.min(b.max[0] - EDGE, Math.max(b.min[0] + EDGE, x)), Math.min(b.max[2] - EDGE, Math.max(b.min[2] + EDGE, z))];
  }

  /** Follow the horizontal bearing from the crew to the first roof edge it
   * crosses. A sighting above this roof lands directly under her instead. */
  private edgePost(g: Gunner, crew: Gunner[], target: Vec3): [number, number] {
    let sumX = 0, sumZ = 0, count = 0;
    for (const o of crew) if (!o.jet && !o.down && this.grounded(o) && !this.away(o)) {
      sumX += o.pos[0]; sumZ += o.pos[2]; count++;
    }
    if (!count) return this.onRoof(g, target[0], target[2]);
    const [cx, cz] = this.onRoof(g, sumX / count, sumZ / count);
    const dx = target[0] - cx, dz = target[2] - cz;
    const post = this.onRoof(g, target[0], target[2]);
    const tx = dx ? (post[0] - cx) / dx : 1, tz = dz ? (post[1] - cz) / dz : 1;
    const t = Math.min(tx, tz);
    // Already on that edge? Follow it sideways toward her instead.
    if (t > 0 && t < 1) {
      post[0] = cx + dx * t;
      post[1] = cz + dz * t;
    }
    if (count === 1) return post;
    // Spread along the edge, keeping the same order as on patrol.
    const along = tx < tz ? 1 : 0;
    const axis = along * 2, min = g.block.min[axis] + EDGE, max = g.block.max[axis] - EDGE;
    const width = Math.min(max - min, (count - 1) * POST_GAP);
    const start = Math.max(min, Math.min(max - width, post[along] - width / 2));
    let rank = 0;
    for (const o of crew) {
      if (o.jet || o.down || !this.grounded(o) || this.away(o)) continue;
      const delta = o.offset[along] - g.offset[along];
      if (delta < 0 || (delta === 0 && o.offset[1 - along] < g.offset[1 - along])) rank++;
    }
    post[along] = start + width * rank / (count - 1);
    return post;
  }

  /** The first one still on its feet chooses the route. The rest follow its actual steps, so a wall
   * that stops the leader doesn't send the others on to the far side of the roof. */
  private patrol(g: Gunner, crew: Gunner[], dt: number) {
    const leader = crew.find((o) => !o.jet && o.down === 0 && !o.pinned && o.reel <= 0 && this.grounded(o) && !this.away(o));
    if (leader && leader !== g) {
      // The rest keep near their places by the leader, give or take a little: each goes when it's done standing, at
      // its own pace, and only hurries if it's been left well behind.
      const [x, z] = this.onRoof(g, leader.pos[0] + g.offset[0] - leader.offset[0], leader.pos[2] + g.offset[1] - leader.offset[1]);
      const gap = Math.hypot(x - g.pos[0], z - g.pos[2]);
      if (gap > LAG) { g.goal = [x, z]; g.speed = RUN; g.wait = 0.5 + this.rnd() * 2; return; }
      if (g.goal) { if (g.speed === RUN && gap < PATROL_RADIUS) g.goal = null; return; }
      if ((g.wait -= dt) > 0) { this.glance(g, dt); return; }
      g.wait = 1.5 + this.rnd() * 4;
      if (gap < LOITER) return;
      const a = this.rnd() * Math.PI * 2, r = this.rnd() * LOITER;
      g.goal = this.onRoof(g, x + Math.cos(a) * r, z + Math.sin(a) * r);
      g.speed = stroll(g);
      return;
    }
    if (g.goal && g.speed === RUN) g.speed = stroll(g);
    if (g.goal) return;
    if ((g.wait -= dt) > 0) { this.glance(g, dt); return; }
    // (A little way at a time, so the rest needn't all troop after it.)
    const b = g.block, inset = crew.length > 1 ? EDGE + PATROL_RADIUS : EDGE;
    const a = this.rnd() * Math.PI * 2, r = HOP[0] + this.rnd() * (HOP[1] - HOP[0]);
    const within = (v: number, i: number) => Math.max(b.min[i] + inset, Math.min(b.max[i] - inset, v));
    const middle = (i: number) => (b.min[i] + b.max[i]) / 2;
    g.goal = [b.max[0] - b.min[0] > 2 * inset ? within(g.pos[0] + Math.sin(a) * r, 0) : middle(0),
      b.max[2] - b.min[2] > 2 * inset ? within(g.pos[2] + Math.cos(a) * r, 2) : middle(2)];
    g.speed = stroll(g); g.wait = 2 + this.rnd() * 5;
  }

  /** Standing about on its rounds: now and then it looks off one way or the other. */
  private glance(g: Gunner, dt: number) {
    if ((g.glance -= dt) > 0) return;
    g.glance = 1.5 + this.rnd() * 3.5;
    g.yaw += (this.rnd() < 0.5 ? -1 : 1) * (0.35 + this.rnd() * 0.75);
  }

  /** Keep a stride of level roof ahead. During a search, sweep the whole
   * body just above the higher foot so even low crates are in the way. */
  private clearStep(g: Gunner, solid: Solid, ux: number, uz: number): boolean {
    const x = g.pos[0] + ux * 0.8, z = g.pos[2] + uz * 0.8;
    const floor = solid.floorBelow(x, g.pos[1] + 1.5, z);
    if (floor === null || Math.abs(floor - g.pos[1]) > STEP_HEIGHT) return false;
    if (!g.lastSeen || g.speed !== RUN) return !solid.touches(x, g.pos[1] + 1.1, z, 0.3);
    const y = Math.max(g.pos[1], floor) + GUNNER_HEIGHT / 2 + 0.02;
    return !solid.sweep([g.pos[0], y, g.pos[2]], [x, y, z], GIRTH, GUNNER_HEIGHT);
  }

  /** Stick to one side of an obstruction so successive steps don't undo each other. */
  private detour(g: Gunner, crew: Gunner[], solid: Solid, seen: Sighting, ux: number, uz: number, go: number) {
    for (let i = 1; i <= 4; i++) {
      for (const side of [1, -1]) {
        if (seen.side && side !== seen.side) continue;
        const a = side * i * Math.PI / 6, c = Math.cos(a), s = Math.sin(a);
        const vx = ux * c - uz * s, vz = uz * c + ux * s;
        const [x, z] = this.onRoof(g, g.pos[0] + vx * go, g.pos[2] + vz * go);
        if (Math.hypot(x - g.pos[0], z - g.pos[2]) < go * 0.99) continue;
        if (crew.some(o => o !== g && !o.jet && !o.down && this.grounded(o) && Math.hypot(o.pos[0] - x, o.pos[2] - z) < PERSONAL_SPACE)) continue;
        if (!this.clearStep(g, solid, vx, vz)) continue;
        seen.side = side;
        this.aside = true;
        g.pos = [x, g.pos[1], z];
        g.yaw = Math.atan2(vx, vz);
        return true;
      }
    }
    return false;
  }

  /** Off its own roof, or on a different level of it: the roof's bounds no longer say where it can stand. */
  away(g: Gunner): boolean {
    const b = g.block, [x, y, z] = g.pos;
    return x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2] || Math.abs(y - g.roofStart[1]) > 4;
  }

  /** The navigation grid for whatever is solid now. */
  private navigation(): NavGrid | null {
    const solid = this.world.solid;
    if (this.navFor === (solid ?? this.world)) return this.nav;
    this.navFor = solid ?? this.world;
    this.nav = !solid ? new NavGrid(blockProbe(this.world))
      : solid.surfaces && solid.anythingIn && solid.roomFor ? new NavGrid(solidProbe(solid)) : null;
    // Cargo arriving on a roof or a storey streaming in changes where they can walk.
    if (solid && this.nav) { const nav = this.nav; solid.onChange = (min, max) => nav.invalidate(min, max); }
    for (const g of this.gunners) { g.path = null; g.plan = null; }
    this.planning.length = 0;
    return this.nav;
  }

  /** Sample a little more of the grid and carry on with the oldest path search. */
  private think() {
    const nav = this.navigation();
    if (!nav) return;
    nav.work(NAV_ROWS);
    let cells = SEARCH_CELLS;
    while (cells > 0 && this.planning.length) {
      const g = this.planning[0], plan = g.plan;
      if (!plan || plan.search.done) { this.planning.shift(); continue; }
      if (!plan.search.run(cells)) break;
      cells = 0;
      this.planning.shift();
      const route = plan.search.route!, seen = g.lastSeen;
      g.plan = null;
      // Don't set out for her on half a route: it may end somewhere there's no coming back from.
      if (!route.complete && seen?.hunt && seen.scanYaw === undefined) {
        if (!route.pending) this.noWay(g, seen);
        continue;
      }
      g.path = { route, at: 0, goal: plan.goal, dropped: nav.dropped, revision: nav.revision, direct: false };
    }
  }

  /**
   * Its way to its goal. Null: none can be had yet (it walks straight, as it would without the grid).
   * 'wait': one is being worked out.
   */
  private pathTo(g: Gunner): Path | 'wait' | null {
    const nav = this.nav, goal = g.goal!, her = this.lastTarget;
    if (!nav) return null;
    if (Math.hypot(g.pos[0] - her[0], g.pos[1] - her[1], g.pos[2] - her[2]) > NAV_RANGE && !this.away(g) && goal[2] === undefined) return g.path = null;
    // A place off its own level can only be reached by the grid.
    const far = this.away(g) || goal[2] !== undefined, y = goal[2] ?? g.pos[1];
    const p = g.path;
    if (p && p.dropped === nav.dropped && Math.abs(p.goal[2] - y) < 1.5) {
      const moved = Math.hypot(goal[0] - p.goal[0], goal[1] - p.goal[1]);
      // A goal that drifts (a place beside a walking leader) keeps its straight line a cell at a time.
      if (p.direct && moved < 0.5) { p.route.steps[0].pos[0] = goal[0]; p.route.steps[0].pos[2] = goal[1]; return p; }
      // Tiles that weren't built when it was planned may offer a way through now.
      const stale = p.route.pending && p.revision !== nav.revision && this.clock - g.planned > 0.5;
      if (!p.direct && moved < 1 && !stale) return p;
    }
    const to: Vec3 = [goal[0], y, goal[1]];
    const straight = nav.walkable(g.pos, to);
    if (straight) {
      g.plan = null;
      return g.path = { route: { steps: [{ pos: to }], complete: true, pending: false, cost: 0 }, at: 0, goal: [goal[0], goal[1], y], dropped: nav.dropped, revision: nav.revision, direct: true };
    }
    // Still sampling under its feet or along the way: the old straight line will do on its own roof.
    if (straight === undefined) return far ? 'wait' : null;
    // Keep to the old way while a new one is worked out.
    const meanwhile = p && !p.direct && p.dropped === nav.dropped ? p : 'wait';
    if (g.plan && Math.hypot(goal[0] - g.plan.goal[0], goal[1] - g.plan.goal[1]) < 1 && Math.abs(g.plan.goal[2] - y) < 1.5) return meanwhile;
    if (this.clock - g.planned < 0.3) return meanwhile;
    // (On patrol it only walks its roof: no leaps to look for, and no looking far.)
    const calm = g.mind === 'patrol';
    const search = nav.search(g.pos, to, undefined, calm ? PATROL_CELLS : undefined, !calm);
    if (search === null && g.lastSeen?.hunt && g.lastSeen.scanYaw === undefined) this.noWay(g, g.lastSeen);
    else if (search === null && far) this.arrive(g);
    if (!search) return far ? 'wait' : null;
    g.planned = this.clock;
    g.plan = { search, goal: [goal[0], goal[1], y] };
    this.planning.push(g);
    return meanwhile;
  }

  private arrive(g: Gunner) {
    g.goal = null; g.speed = g.pace = 0; g.path = null;
  }

  /** No route to where she was: this one covers from where it is instead. */
  private noWay(g: Gunner, seen: Sighting) {
    seen.hunt = false;
    seen.noWay = [...seen.pos];
    g.plan = null;
    this.arrive(g);
  }

  /** Walk the route's next stretch, or spring into its next hop. */
  private follow(g: Gunner, crew: Gunner[], path: Path, dt: number) {
    const nav = this.nav!, steps = path.route.steps, step = steps[path.at];
    if (!step) {
      if (!path.route.complete && g.mind === 'return' && !path.route.pending) g.stranded = true;
      this.arrive(g);
      return;
    }
    if (step.leap) {
      const { from, to } = step.leap;
      g.leap = { arc: step.leap, t: -LEAP_WINDUP };
      g.yaw = Math.atan2(to[0] - from[0], to[2] - from[2]);
      return;
    }
    const dx = step.pos[0] - g.pos[0], dz = step.pos[2] - g.pos[2], left = Math.hypot(dx, dz), go = g.speed * dt;
    const floor = (x: number, z: number) => {
      // Where walls are solid the feet are kept on them every step. On plain blocks the cell says how high.
      if (this.world.solid) return g.pos[1];
      const id = nav.at(x, g.pos[1], z, undefined, undefined, false);
      return id >= 0 ? nav.pos(id)[1] : g.pos[1];
    };
    if (left <= go) {
      g.pos = [step.pos[0], floor(step.pos[0], step.pos[2]), step.pos[2]];
      if (++path.at >= steps.length) {
        // As near home as it could get.
        if (!path.route.complete && g.mind === 'return' && !path.route.pending) g.stranded = true;
        this.arrive(g);
      }
      return;
    }
    let ux = dx / left, uz = dz / left;
    let x = g.pos[0] + ux * go, z = g.pos[2] + uz * go;
    for (const other of crew) {
      if (other === g || other.jet || other.down > 0 || !this.grounded(other) || Math.abs(other.pos[1] - g.pos[1]) > GUNNER_HEIGHT) continue;
      const ox = other.pos[0] - g.pos[0], oz = other.pos[2] - g.pos[2], d = Math.hypot(ox, oz);
      if (Math.hypot(other.pos[0] - x, other.pos[2] - z) >= Math.min(d, PERSONAL_SPACE)) continue;
      // Someone is already standing where it was headed: near enough.
      const end = steps[steps.length - 1].pos;
      if (!other.goal && !other.leap && Math.hypot(end[0] - other.pos[0], end[2] - other.pos[2]) < 1.5 * PERSONAL_SPACE &&
          Math.hypot(end[0] - g.pos[0], end[2] - g.pos[2]) < 3) { this.arrive(g); return; }
      // Round it the shorter way, if there's floor that side. Otherwise wait for it to move.
      const side = ox * uz - oz * ux >= 0 ? 1 : -1;
      this.aside = true;
      for (const turn of [side, -side]) {
        const vx = -turn * oz / d, vz = turn * ox / d;
        if (nav.at(g.pos[0] + vx * go, g.pos[1], g.pos[2] + vz * go, undefined, undefined, false) < 0) continue;
        ux = vx; uz = vz; x = g.pos[0] + ux * go; z = g.pos[2] + uz * go;
        g.pos = [x, floor(x, z), z];
        g.yaw = Math.atan2(ux, uz);
        return;
      }
      return;
    }
    g.pos = [x, floor(x, z), z];
    g.yaw = Math.atan2(ux, uz);
  }

  /** Carry a hop along its arc. The body does this whatever the mind is at, even staggered. */
  private hop(g: Gunner, hop: NonNullable<Gunner['leap']>, dt: number) {
    if (g.pinned) return;
    hop.t += dt;
    if (hop.t < 0) return;
    if (hop.t < hop.arc.time) { g.pos = leapAt(hop.arc, hop.t); return; }
    g.pos = [...hop.arc.to];
    g.leap = null;
    g.land = g.landFor = landingTime(hop.arc);
    const path = g.path;
    if (path && path.route.steps[path.at]?.leap === hop.arc) {
      if (++path.at >= path.route.steps.length) this.arrive(g);
    } else g.path = null;
  }

  /**
   * A step of its business on foot: but turned to face the way it's going before it goes (see ABOUT_FACE). While
   * it turns its mind goes on as ever, and its feet stay where they are.
   */
  private afoot(g: Gunner, target: Target, dt: number) {
    const was = g.pos, faced = meantYaw(g), turning = g.turn > 0;
    this.aside = false;
    this.moveOnRoof(g, target, dt);
    if (turning) {
      g.turn = Math.max(0, g.turn - dt);
      if (!g.turn) g.turned = this.clock;
    }
    if (g.jet || g.leap || !g.speed || (g.pos[0] === was[0] && g.pos[2] === was[2])) return;
    const between = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const to = meantYaw(g);
    // (A step round a crewmate or along a wall isn't a new way to go: no stopping to turn for those.)
    if (!this.aside && between(to, faced) >= ABOUT_FACE && (turning || this.clock - g.turned >= TURN_REST)) {
      // (Never so quick that, eased in and out, it would go round faster than it can turn: see turnRate.)
      const by = between(to, g.face);
      g.turn = g.turnFor = Math.max((TURN_TIME[0] + TURN_TIME[1] * by) * (g.speed > WALK ? 1 : TURN_CALM), 1.5 * by / turnRate(g));
      g.turnFrom = g.face;
    }
    // (The step is taken back: it goes when it's round. Most of the way round, it goes slower the further off it is.)
    const wrong = this.aside ? 0 : off(g.face, to);
    if (g.turn > 0 || wrong > STEP_OFF) g.pos = was;
    else if (wrong > 0.15) {
      const k = Math.cos(wrong);
      g.pos = [was[0] + (g.pos[0] - was[0]) * k, g.pos[1], was[2] + (g.pos[2] - was[2]) * k];
    }
  }

  /** A step toward its place, passing round a crewmate if their paths cross. */
  private move(g: Gunner, crew: Gunner[], dt: number) {
    if (g.leap || g.land > 0) return;
    if (!g.goal) { g.speed = g.pace = 0; g.path = null; g.plan = null; return; }
    const path = this.pathTo(g);
    // Stand rather than run on the spot while a way is worked out.
    if (path === 'wait') { if (g.speed) { g.pace = g.speed; g.speed = 0; } return; }
    if (!g.goal) return;
    if (!g.speed && g.pace) g.speed = g.pace;
    g.pace = 0;
    if (path) { this.follow(g, crew, path, dt); return; }
    const dx = g.goal[0] - g.pos[0], dz = g.goal[1] - g.pos[2], left = Math.hypot(dx, dz), go = g.speed * dt;
    if (left <= go) { g.pos = [g.goal[0], g.pos[1], g.goal[1]]; g.goal = null; g.speed = 0; return; }
    let ux = dx / left, uz = dz / left;
    let [x, z] = this.onRoof(g, g.pos[0] + ux * go, g.pos[2] + uz * go);
    for (const other of crew) {
      if (other === g || other.jet || other.down > 0 || !this.grounded(other) || Math.abs(other.pos[1] - g.pos[1]) > GUNNER_HEIGHT) continue;
      const ox = other.pos[0] - g.pos[0], oz = other.pos[2] - g.pos[2], d = Math.hypot(ox, oz);
      if (Math.hypot(other.pos[0] - x, other.pos[2] - z) >= Math.min(d, PERSONAL_SPACE)) continue;
      // Take the shorter way round, staying on the roof at a corner.
      const side = ox * uz - oz * ux >= 0 ? 1 : -1;
      this.aside = true;
      ux = -side * oz / d; uz = side * ox / d;
      [x, z] = this.onRoof(g, g.pos[0] + ux * go, g.pos[2] + uz * go);
      // (At the roof's edge the step round can come out as a step closer after all: then the other way, or none.)
      const closer = () => Math.hypot(other.pos[0] - x, other.pos[2] - z) < Math.min(d, PERSONAL_SPACE) - 1e-9;
      if (Math.hypot(x - g.pos[0], z - g.pos[2]) < go * 0.99 || closer()) {
        ux = -ux; uz = -uz;
        [x, z] = this.onRoof(g, g.pos[0] + ux * go, g.pos[2] + uz * go);
        if (closer()) return;
      }
      break;
    }
    // (Round one crewmate, never into another: it waits rather than step inside anyone's personal space.)
    for (const other of crew) {
      if (other === g || other.jet || other.down > 0 || !this.grounded(other) || Math.abs(other.pos[1] - g.pos[1]) > GUNNER_HEIGHT) continue;
      const d = Math.hypot(other.pos[0] - g.pos[0], other.pos[2] - g.pos[2]);
      if (Math.hypot(other.pos[0] - x, other.pos[2] - z) < Math.min(d, PERSONAL_SPACE) - 1e-9) return;
    }
    // Even a sidestep needs level footing and a clear path.
    const solid = this.world.solid;
    if (solid && !this.clearStep(g, solid, ux, uz)) {
      if (g.lastSeen && g.speed === RUN && this.detour(g, crew, solid, g.lastSeen, ux, uz, go)) return;
      g.goal = null; g.speed = 0; g.wait = 1 + this.rnd() * 3; return;
    }
    if (g.lastSeen) g.lastSeen.side = undefined;
    g.pos = [x, g.pos[1], z];
    g.yaw = Math.atan2(ux, uz);
  }

  /** Look at 5 Hz until recognition. Check immediately up close and on every
   * step of confirmed contact so a turn behind cover stays hidden. Suspicion
   * only builds with her in front of it (see noticeRate); once it has
   * recognised her it keeps track of her all the way round. */
  private observe(g: Gunner, m: Vec3, target: Target, d: number, dt: number) {
    const rate = g.hostile ? Infinity : noticeRate(m, gunnerAhead(g), UP, target, d);
    if (d > GUNNER_RANGE || g.reel > 0 || rate === 0) {
      g.sees = false;
    } else {
      const close = d <= INSTANT_RANGE;
      const next = g.detection + rate * dt;
      const recognise = next >= 1 - 1e-9;
      const check = close || (g.sees && recognise) || (g.look -= dt) <= 0;
      if (check) {
        g.look = 0.2;
        g.sees = !blocked(this.world, m, target.pos);
      }
      if (g.sees) {
        g.hostile = recognise;
        g.detection = recognise ? 1 : next;
        if (check) remember(g, target, g.hostile);
        return;
      }
    }
    if (g.detection > 0) {
      g.detection -= dt / FORGET_TIME;
      if (g.detection <= 1e-9) { g.detection = 0; g.hostile = false; }
    }
  }

  /** Visit the last sighting, check a short way along her old course, then
   * sweep the area from there. Both stops stay on this robot's own roof. */
  private search(g: Gunner, crew: Gunner[], seen: Sighting, dt: number) {
    const hunting = this.hunts(g, crew, seen);
    if (seen.lostFor === 0) {
      g.goal = hunting ? this.huntPost(g, seen) : this.away(g) ? null : this.edgePost(g, crew, seen.pos);
      g.speed = RUN;
    } else if (!hunting && seen.chase && seen.scanYaw === undefined && !g.goal && !this.away(g)) {
      // It set out for her and found no way: cover from the edge after all.
      seen.chase = 0;
      g.goal = this.edgePost(g, crew, seen.pos);
      g.speed = RUN;
    }
    seen.lostFor += dt;
    if (hunting && g.goal && seen.scanYaw === undefined) {
      // The clock for looking round starts when it gets there, within reason.
      seen.chase = (seen.chase ?? 0) + dt;
      if (seen.chase < HUNT_TIME) seen.lostFor = Math.min(seen.lostFor, SEARCH_TIME - 3 * LOOK_ROUND);
    }
    if (seen.lostFor >= (seen.confirmed ? SEARCH_TIME : FORGET_TIME)) {
      forget(g);
      return;
    }
    if (g.goal || g.leap || g.land > 0) return;
    if (seen.scanYaw === undefined && hunting) {
      // On foot it can follow her course off the roof: up to 12 m on from where she was.
      const [vx, , vz] = seen.vel, lead = Math.min(0.5, 12 / Math.max(1, Math.hypot(vx, vz)));
      let x = seen.pos[0] + vx * lead + 0.4 * g.offset[0], y = seen.pos[1] - HIPS, z = seen.pos[2] + vz * lead + 0.4 * g.offset[1];
      // If her course left the floor she was on, look where it would have set her down.
      const nav = this.nav!;
      let there = nav.nearest(x, y, z, 2, 1.2);
      if (there === -1) there = nav.below(x, y, z);
      if (there === -2) return;
      if (there >= 0) [x, y, z] = nav.pos(there);
      seen.scanYaw = Math.hypot(vx, vz) > 0.5 ? Math.atan2(vx, vz) : g.yaw;
      if (there >= 0 && Math.hypot(x - g.pos[0], z - g.pos[2]) > 0.5) {
        g.goal = [x, z, y]; g.speed = RUN;
        return;
      }
    }
    if (seen.scanYaw === undefined) {
      // Follow her course from the post we reached, up to 12 m along the roof.
      const [vx, , vz] = seen.vel, lead = Math.min(0.5, 12 / Math.max(1, Math.hypot(vx, vz)));
      const [x, z] = this.onRoof(g, g.pos[0] + vx * lead, g.pos[2] + vz * lead);
      const dx = seen.pos[0] + vx * lead - x, dz = seen.pos[2] + vz * lead - z;
      seen.scanYaw = Math.hypot(dx, dz) > 0.5 ? Math.atan2(dx, dz)
        : Math.hypot(vx, vz) > 0.5 ? Math.atan2(vx, vz) : g.yaw;
      if (Math.hypot(x - g.pos[0], z - g.pos[2]) > 0.5) {
        g.goal = [x, z]; g.speed = RUN;
        return;
      }
    }
    // Nothing here: on to the next place, further along the way she was going and off to one side or the other.
    // Those on the grid move on when they've looked round. A crew on its roof moves together, on a common beat.
    seen.swept = (seen.swept ?? 0) + dt;
    seen.base ??= [g.pos[0], g.pos[2]];
    const afoot = hunting || this.away(g), beat = Math.floor(seen.lostFor / (LOOK_ROUND + 2));
    if (seen.swept >= LOOK_ROUND && (afoot || beat > (seen.stops ?? 0)) && seen.lostFor < SEARCH_TIME - LOOK_ROUND) {
      seen.swept = 0;
      seen.stops = afoot ? (seen.stops ?? 0) + 1 : beat;
      const next = this.lookNext(g, crew, seen, afoot);
      if (next) { g.goal = next; g.speed = RUN; return; }
    }
    // Stagger the sweep so the whole crew doesn't look the same way at once.
    const phase = Math.atan2(g.offset[0], g.offset[1]);
    const sweep = Math.sin(seen.lostFor * 2 + phase) * Math.PI / 3;
    turnTowards(g, seen.scanYaw + sweep, Math.PI * dt);
  }

  /**
   * The next place to look for her: on from where she was last seen, the way she was going (or the way it has been
   * looking), a stride further each time and to alternate sides. A hunter goes by the grid. A guard keeps to its roof.
   */
  private lookNext(g: Gunner, crew: Gunner[], seen: Sighting, afoot: boolean): [number, number, number?] | null {
    const [vx, , vz] = seen.vel, v = Math.hypot(vx, vz), yaw = v > 0.5 ? Math.atan2(vx, vz) : seen.scanYaw ?? g.yaw;
    const n = seen.stops ?? 1, s = Math.sin(yaw), c = Math.cos(yaw);
    if (afoot) {
      const nav = this.nav;
      if (!nav) return null;
      const out = SEARCH_STRIDE * n, side = (n % 2 ? 1 : -1) * (g.offset[0] + g.offset[1] < 0 ? -1 : 1) * (3 + 2 * n);
      // Where the floor runs out that way, it tries nearer, the other side, and back the way she came.
      for (const [on, to] of [[out, side], [out / 2, -side], [0, 1.5 * side], [-out / 2, -side]]) {
        const x = seen.pos[0] + s * on + c * to + 0.4 * g.offset[0], z = seen.pos[2] + c * on - s * to + 0.4 * g.offset[1];
        let there = nav.nearest(x, g.pos[1], z, 3, 2.5);
        if (there === -1) there = nav.nearest(x, seen.pos[1] - HIPS, z, 3, 2.5);
        if (there < 0) continue;
        const p = nav.pos(there);
        if (Math.hypot(p[0] - g.pos[0], p[2] - g.pos[2]) < 3) continue;
        seen.scanYaw = yaw + (to > 0 ? 0.5 : -0.5);
        return [p[0], p[2], p[1]];
      }
      return null;
    }
    // The line shifts along the edge it lost her from, one way then the other and further each time, as far as the
    // roof lets the whole line go: nobody is squeezed up against the one at the end.
    const b = g.block, ox = seen.pos[0] - (b.min[0] + b.max[0]) / 2, oz = seen.pos[2] - (b.min[2] + b.max[2]) / 2, o = Math.hypot(ox, oz);
    if (o < 1 || !seen.base) return null;
    const ax = oz / o, az = -ox / o, shift = (n % 2 ? 1 : -1) * (3 + 2 * Math.ceil(n / 2));
    const fits = (f: number) => crew.every(m => {
      const from = m.lastSeen?.base;
      if (!from || m.jet || m.down || this.away(m)) return true;
      const x = from[0] + ax * shift * f, z = from[1] + az * shift * f, [rx, rz] = this.onRoof(m, x, z);
      return Math.hypot(rx - x, rz - z) < 0.3;
    });
    const f = [1, 0.7, 0.4].find(fits);
    if (!f) return null;
    const x = seen.base[0] + ax * shift * f, z = seen.base[1] + az * shift * f;
    return Math.hypot(x - g.pos[0], z - g.pos[2]) > 1 ? [x, z] : null;
  }

  /**
   * Whether this soldier goes to where she was seen rather than covering from the roof. Only when she's
   * on foot and near, and only the nearer half of the crew's rifles: the rest keep the high ground.
   * Decided once for a sighting, and dropped if no route to her turns up.
   */
  private hunts(g: Gunner, crew: Gunner[], seen: Sighting): boolean {
    if (seen.noWay && Math.hypot(seen.pos[0] - seen.noWay[0], seen.pos[1] - seen.noWay[1], seen.pos[2] - seen.noWay[2]) > 6) seen.hunt = seen.noWay = undefined;
    if (seen.hunt !== undefined) return seen.hunt;
    // A jump or a fall is no reason to turn back, and no reason to set out.
    if (seen.mode !== 'ground') return false;
    if (!this.nav || HUNTS[g.kind] === 'never' || g.jet) return seen.hunt = false;
    const far = (o: Gunner) => Math.hypot(o.pos[0] - seen.pos[0], o.pos[1] - seen.pos[1], o.pos[2] - seen.pos[2]);
    const mine = far(g);
    if (mine > HUNT_RANGE) return seen.hunt = false;
    if (HUNTS[g.kind] === 'always') return seen.hunt = true;
    const able = crew.filter(o => HUNTS[o.kind] === 'some' && !o.jet && !o.down && this.grounded(o));
    // Those already on their way keep going. The places left go to whoever is nearest.
    const going = able.filter(o => o !== g && o.lastSeen?.hunt).length;
    const nearer = able.filter(o => o !== g && o.lastSeen?.hunt === undefined && far(o) < mine).length;
    return seen.hunt = going + nearer < Math.ceil(able.length / 2);
  }

  /** Whether it has to get nearer to do anything to her: a blade always, a gun while she's beyond its bolts. */
  private closes(g: Gunner, target: Target): boolean {
    if (g.kind === 'blade') return true;
    const f = FIREARMS[g.kind];
    return !!f && !g.burst && len(sub(target.pos, this.muzzle(g))) > 0.4 * reach(f);
  }

  /** Whether a line of fire is clear of its own side: nobody else standing within LANE of it. */
  private clearLane(g: Gunner, from: Vec3, to: Vec3): boolean {
    const d = sub(to, from), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    if (dd < 1e-6) return true;
    for (const o of this.awake) {
      if (o === g || o.down > 0 || !this.grounded(o)) continue;
      const ox = o.pos[0] - from[0], oy = o.pos[1] + EXECUTE_CHEST - from[1], oz = o.pos[2] - from[2];
      const t = (ox * d[0] + oy * d[1] + oz * d[2]) / dd;
      if (t <= 0 || t >= 1) continue;
      // (Its whole height counts: a line over its boots or past its helmet is as bad as one through its chest.)
      const px = ox - d[0] * t, pz = oz - d[2] * t, py = Math.max(0, Math.abs(oy - d[1] * t) - GUNNER_HEIGHT / 2);
      if (Math.hypot(px, py, pz) < LANE) return false;
    }
    return true;
  }

  /**
   * Whether a round that bursts `radius` wide can be put on her without catching its own side: the firer and
   * everyone else of its own standing clear of where it would go off, and nothing in front of the tube.
   */
  private clearBlast(g: Gunner, from: Vec3, at: Vec3, radius: number, level = false): boolean {
    const keep = radius * BLAST_CLEAR;
    for (const o of this.awake) {
      if (o.down > 0 || !this.grounded(o)) continue;
      if (Math.hypot(o.pos[0] - at[0], o.pos[1] + EXECUTE_CHEST - at[1], o.pos[2] - at[2]) < keep) return false;
    }
    if (len(sub(at, g.pos)) < keep) return false;
    for (const m of this.allies) if (m(at, keep)) return false;
    if (level) return true;
    // (A wall or a parapet a few metres ahead would set it off in its own face.)
    const d = sub(at, from), l = len(d) || 1, ahead = Math.min(l, keep);
    const lofted: Vec3 = [from[0] + (d[0] / l) * ahead, from[1] + Math.max(d[1] / l, 0.3) * ahead, from[2] + (d[2] / l) * ahead];
    return !blocked(this.world, from, lofted) && this.clearLane(g, from, lofted);
  }

  /** Others that fight alongside the crews (the mechs): each says whether it stands within a distance of a place. */
  readonly allies: ((at: Vec3, within: number) => boolean)[] = [];

  /** Whether one of the crews' own is standing within `within` of a place: for others that fire blasts (mech.ts). */
  friendNear(at: Vec3, within: number): boolean {
    for (const o of this.awake) {
      if (o.down > 0 || !this.grounded(o)) continue;
      if (Math.hypot(o.pos[0] - at[0], o.pos[1] + EXECUTE_CHEST - at[1], o.pos[2] - at[2]) < within) return true;
    }
    return false;
  }

  /** Too near her to use what it carries: a launcher or shells, with her inside what the blast would reach. */
  private crowded(g: Gunner, target: Target): boolean {
    const radius = g.kind === 'rocket' ? BLAST_RADIUS : g.kind === 'grenadier' ? SHELL_BLAST : 0;
    // (A stride more than it needs, so it isn't left standing right on the line.)
    return radius > 0 && Math.hypot(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]) < radius * BLAST_CLEAR + 1 && Math.abs(target.pos[1] - g.pos[1]) < radius * BLAST_CLEAR;
  }

  /** Carry a blow through. It turns with her until the stroke, which lands on whatever is still in reach in front. */
  private slash(g: Gunner, target: Target, fair: boolean, dt: number) {
    if (g.swing === null) return;
    const hand = meleeOf(g.kind);
    const before = g.swing, dx = target.pos[0] - g.pos[0], dz = target.pos[2] - g.pos[2], d = Math.hypot(dx, dz) || 1;
    g.swing += dt;
    if (before < hand.hit) turnTowards(g, Math.atan2(dx, dz), 2.2 * dt);
    if (before < hand.hit && g.swing >= hand.hit) {
      const ahead = (dx * Math.sin(g.face) + dz * Math.cos(g.face)) / d;
      const chest: Vec3 = [g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]];
      if (fair && !target.executing && d < hand.reach && ahead > 0.5 && Math.abs(target.pos[1] - HIPS - g.pos[1]) < 1.8 && !blocked(this.world, chest, target.pos)) {
        this.cuts.push({ by: [(dx / d) * 6, 1.5, (dz / d) * 6], cost: hand.cost, from: chest, kind: g.kind });
      }
    }
    if (g.swing >= hand.time) { g.swing = null; g.rest = hand.rest; }
  }

  /** Where she was, each hunter a stride or two off it on its own side so they don't crowd one spot. */
  private huntPost(g: Gunner, seen: Sighting): [number, number, number] {
    return [seen.pos[0] + 0.4 * g.offset[0], seen.pos[2] + 0.4 * g.offset[1], seen.pos[1] - HIPS];
  }

  /** A call from another crew in contact, once it's had time to arrive. */
  private heard(g: Gunner): Sighting | undefined {
    const a = this.alert;
    if (!a || a.crew === g.block || this.clock - a.at > 2 / 120 + 1e-6 || this.clock - a.since < RADIO_DELAY) return;
    if (Math.hypot(a.from[0] - g.pos[0], a.from[1] - g.pos[1], a.from[2] - g.pos[2]) > RADIO_RANGE) return;
    return a.seen;
  }

  /** Down off its roof, the way home is by the grid. With none, it keeps watch where it stands. */
  private goHome(g: Gunner, dt: number) {
    // A pilot flies back, unless home is a short walk on the level.
    const far = Math.hypot(g.roofStart[0] - g.pos[0], g.roofStart[2] - g.pos[2]) > JET_HOME || Math.abs(g.roofStart[1] - g.pos[1]) > 4;
    if (g.jetpack && !g.pinned && this.clock >= g.jetReady && (far || g.stranded || !this.nav)) {
      const [x, y, z] = g.pos;
      if (this.clearFlight(g.pos, [x, y + 5, z])) {
        g.jet = takeOff(y);
        this.arrive(g);
        this.airborne.add(g);
        return;
      }
      g.jetReady = this.clock + 0.5;
    }
    if (g.stranded) {
      if (!g.goal && (g.wait -= dt) <= 0) {
        g.wait = 2 + this.rnd() * 4;
        g.yaw += (this.rnd() - 0.5) * Math.PI;
      }
      return;
    }
    if (!this.nav) return;
    const [x, y, z] = g.roofStart;
    g.goal = [x, z, y];
    g.speed = WALK;
  }

  /**
   * Decide, then act. The first that applies wins: held for a takedown, sent after a report, turning to a
   * glimpse, fighting what it sees, searching for what it lost, going home (or keeping guard where it
   * came down, if there's no way back), and otherwise its patrol.
   */
  private moveOnRoof(g: Gunner, target: Target, dt: number) {
    const crew = this.crews.get(g.block)!;
    const engaged = g.sees && g.hostile;
    const away = this.away(g);
    // Only direct, confirmed contact can refresh a report. Hearing one
    // gives a destination without changing the listener's own detection.
    const own = !engaged && crew.find(o => !o.jet && o.sees && o.hostile)?.lastSeen;
    const news = own || (!engaged && this.heard(g)) || null;
    let report: Sighting | null = null;
    if (news && (g.lastSeen || g.hostile)) { report = news; g.news = null; }
    else if (news || g.news) {
      // (Word of her, to one that knew nothing: each takes it in its own time, and so goes its own time.)
      g.news = { seen: news ?? g.news!.seen, in: g.news ? g.news.in - dt : HEED[0] + HEED[1] * temper(g) };
      if (g.news.in <= 0) { report = g.news.seen; g.news = null; }
    }
    if (report) remember(g, report, true);

    // A pilot goes up after her when she flies, or when she's on foot somewhere it can't fight her from: too far
    // off, or too far above or below. From wherever it stands, its own roof or the last place it came down.
    // On foot she needn't be in its own crew's sight: a call from another crew will bring it.
    const where = engaged ? target : report || null;
    const beyond = !!where && where.mode === 'ground' && (Math.hypot(where.pos[0] - g.pos[0], where.pos[2] - g.pos[2]) > SORTIE || Math.abs(where.pos[1] - HIPS - g.pos[1]) > CLIMB);
    // (Up only on what it knows: its own sight, or word it's taken in.)
    if (g.jetpack && !g.pinned && !g.leap && g.land <= 0 && g.swing === null && ((engaged || own && report) && target.mode === 'flying' || beyond) &&
        !target.executing && this.clock >= g.jetReady) {
      const [x, y, z] = g.pos;
      if (this.clearFlight(g.pos, [x, y + 5, z])) {
        g.jet = takeOff(y);
        this.arrive(g);
        this.airborne.add(g);
        return;
      }
      g.jetReady = this.clock + 0.5;
    }

    // Close on a visible flyer between attacks, leaving time to plant both feet.
    const advance = engaged && !away && Math.abs(g.at[1] - g.pos[1]) >= 4 && !g.burst &&
      (g.missile || g.kind === 'blade' || g.cool > (g.kind === 'rocket' ? LOCK_TIME : g.kind === 'grenadier' ? SHELL_AIM : FIREARMS[g.kind]!.aim));
    const seen = g.lastSeen;
    // At arm's length on foot, whatever it carries, it hits her with it.
    const hand = meleeOf(g.kind);
    if (engaged && g.swing === null && g.rest <= 0 && !g.pinned && !g.leap && g.land <= 0 && target.mode !== 'flying' && !target.executing &&
        Math.hypot(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]) < hand.start && Math.abs(target.pos[1] - HIPS - g.pos[1]) < 1.6) {
      g.swing = 0; g.burst = 0; g.aim = 0;
      this.swings.push(this.muzzle(g));
    }
    // Those that fight at arm's length keep coming once they see her, as long as there's a way to her.
    const closing = engaged && !!seen && target.mode !== 'flying' && this.closes(g, target) && this.hunts(g, crew, seen);
    g.mind = g.pinned ? 'held'
      : g.swing !== null ? 'strike'
      : closing ? 'charge'
      : report && seen && this.hunts(g, crew, seen) ? 'hunt'
      : (report || advance) && !away ? 'reposition'
      : g.sees && !g.hostile ? 'investigate'
      : engaged ? 'engage'
      : report ? 'engage'
      : seen ? 'search'
      : away ? g.stranded ? 'guard' : 'return' : 'patrol';
    switch (g.mind) {
      case 'held':
        g.yaw = Math.atan2(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]);
        break;
      case 'strike':
        // Planted for the stroke. The swing itself is carried on in step().
        g.goal = null;
        break;
      case 'charge': {
        const dx = target.pos[0] - g.pos[0], dz = target.pos[2] - g.pos[2], d = Math.hypot(dx, dz);
        const level = Math.abs(target.pos[1] - HIPS - g.pos[1]) < 1.6;
        if (g.kind === 'blade' && d < BLADE.start && level) {
          // In reach: it squares up, and swings as soon as it has its breath back.
          g.goal = null;
          turnTowards(g, Math.atan2(dx, dz), 2 * Math.PI * dt);
        } else {
          g.goal = [target.pos[0], target.pos[2], target.pos[1] - HIPS];
          g.speed = g.kind === 'blade' ? CHARGE : RUN;
          seen!.chase = (seen!.chase ?? 0) + dt;
        }
        break;
      }
      case 'hunt':
        // Toward her on foot. It stops to fight as soon as it sees her for itself.
        g.goal = this.huntPost(g, seen!);
        g.speed = RUN;
        seen!.chase = (seen!.chase ?? 0) + dt;
        break;
      case 'reposition':
        g.goal = this.edgePost(g, crew, g.at);
        g.speed = RUN;
        break;
      case 'investigate':
        // Turn to investigate more quickly as suspicion builds, without taking aim.
        g.goal = null;
        turnTowards(g, Math.atan2(g.at[0] - g.pos[0], g.at[2] - g.pos[2]), Math.PI * g.detection * dt);
        break;
      case 'engage': {
        g.goal = null;
        if (!engaged) {
          // Off its roof with nothing to climb to: face where she's reported.
          turnTowards(g, Math.atan2(g.at[0] - g.pos[0], g.at[2] - g.pos[2]), Math.PI * dt);
          break;
        }
        // It holds its ground however near she comes: firing, or hitting her once she's in reach. Except with a
        // launcher or shells, which it can't use on her this near: those back away, facing her, to open the range.
        // (Not from arm's length: there it hits her with the thing, like anyone.)
        const dx = g.pos[0] - target.pos[0], dz = g.pos[2] - target.pos[2], d = Math.hypot(dx, dz) || 1;
        if (this.crowded(g, target) && d > hand.reach && !away && g.swing === null && !g.pinned) {
          const [x, z] = this.onRoof(g, g.pos[0] + (dx / d) * 3, g.pos[2] + (dz / d) * 3);
          if (Math.hypot(x - g.pos[0], z - g.pos[2]) > 0.6) { g.goal = [x, z]; g.speed = BACK_OFF; }
        }
        break;
      }
      case 'search': this.search(g, crew, seen!, dt); break;
      case 'return': case 'guard': this.goHome(g, dt); break;
      case 'patrol': this.patrol(g, crew, dt); break;
    }
    this.move(g, crew, dt);
  }

  /** Sweep the pack and boots, starting just clear of the launch slab. */
  private clearFlight = (from: Vec3, to: Vec3) => {
    const radius = 0.68, solid = this.world.solid;
    if (to[1] < (this.world.bottom ?? 0) + 0.25) return false;
    const a: Vec3 = [from[0], from[1] + 0.03, from[2]];
    const b: Vec3 = [to[0], to[1] + 0.03, to[2]];
    if (!solid) return !crossesBlock(this.world, a, b, radius, GUNNER_HEIGHT);
    a[1] += GUNNER_HEIGHT / 2; b[1] += GUNNER_HEIGHT / 2;
    return !solid.sweep(a, b, radius, GUNNER_HEIGHT);
  };

  private fly(g: Gunner, jet: Jetpack, dt: number) {
    if (!g.pinned) {
      const seen = g.lastSeen;
      if (seen && !g.sees) {
        // Out of sight, it keeps on to where she was and looks about before it gives her up.
        seen.lostFor += dt;
        if (seen.lostFor >= (seen.confirmed ? PILOT_SEARCH : FORGET_TIME)) forget(g);
      }
      // Keep looking all the way home. A fresh sighting interrupts even the final descent.
      if (jet.phase === 'return' || (jet.phase === 'land' && !jet.spot)) {
        if (g.sees) jet.phase = 'chase';
      } else if (!g.lastSeen) { jet.phase = 'return'; jet.spot = undefined; }
      else if (jet.spot && (seen!.mode !== 'ground' || Math.hypot(seen!.pos[0] - jet.spot[0], seen!.pos[2] - jet.spot[2]) > LAND_WITHIN)) {
        // She's up again, or gone from there: so is it.
        jet.phase = 'chase'; jet.spot = undefined; jet.hover = 0;
      } else if (jet.phase === 'chase' && g.sees && g.hostile && seen!.mode === 'ground') {
        // She's down. A moment over her, then down beside her to fight on foot.
        const flat = Math.hypot(seen!.pos[0] - g.pos[0], seen!.pos[2] - g.pos[2]);
        jet.hover = flat < LAND_WITHIN ? (jet.hover ?? 0) + dt : 0;
        if (jet.hover >= HOVER) {
          const spot = this.landing(g, seen!.pos);
          if (spot) { jet.spot = spot; jet.phase = 'settle'; }
          else jet.hover = HOVER - 0.5;
        }
      } else if (jet.phase === 'chase') jet.hover = 0;
    }
    if (flyJet(g, jet, dt, this.clearFlight)) {
      const home = !jet.spot;
      this.endFlight(g);
      g.jetReady = this.clock + (home ? JET_REST : JET_HOP);
      g.wait = 0.6;
      g.land = g.landFor = 0.25;
    } else if (!g.sees && Math.hypot(jet.vel[0], jet.vel[2]) > 0.5) {
      turnTowards(g, Math.atan2(jet.vel[0], jet.vel[2]), Math.PI * dt);
    }
  }

  /**
   * Where a pilot can come down by her: a place it can stand, LAND_OFF from her on its own side first, with a
   * clear descent, a view of her from there, and nobody already on it.
   */
  private landing(g: Gunner, her: Vec3): Vec3 | null {
    const nav = this.nav;
    if (!nav) return null;
    const toward = Math.atan2(g.pos[0] - her[0], g.pos[2] - her[2]);
    for (const turn of [0, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4, Math.PI]) {
      const a = toward + turn, x = her[0] + Math.sin(a) * LAND_OFF, z = her[2] + Math.cos(a) * LAND_OFF;
      const id = nav.nearest(x, her[1] - HIPS, z, 2, 2.5);
      if (id === -2) return null;
      if (id < 0) continue;
      const p = nav.pos(id);
      if (this.awake.some(o => o !== g && !o.jet && o.down !== Infinity && Math.hypot(o.pos[0] - p[0], o.pos[2] - p[2]) < 2 * GIRTH + 0.4 && Math.abs(o.pos[1] - p[1]) < GUNNER_HEIGHT)) continue;
      if (blocked(this.world, [p[0], p[1] + MUZZLE, p[2]], her)) continue;
      if (!this.clearFlight([p[0], p[1] + 6, p[2]], [p[0], p[1] + 0.05, p[2]])) continue;
      return p;
    }
    return null;
  }

  private endFlight(g: Gunner) {
    g.jet = null;
    this.airborne.delete(g);
    this.awakeCell = undefined;
  }

  /**
   * A step of time: they patrol, look, run for a shot, aim and fire, and the
   * bolts fly. Returns the velocity of a bolt that hit her this step (null:
   * none did).
   */
  step(target: Target, dt: number): Vec3 | null {
    const fair = target.mode !== 'crashed' && !target.landing;
    const hitRadius = target.executing ? EXECUTE_HIT_RADIUS : HIT_RADIUS;
    this.blasts.length = this.boltImpacts.length = this.shots.length = this.launches.length = 0;
    this.cuts.length = this.swings.length = 0;
    this.struckCost = undefined;
    this.clock += dt;
    // Off-grid crews stop ticking, so clear their memory before they go to sleep.
    const cell = key(Math.floor(target.pos[0] / CELL), Math.floor(target.pos[2] / CELL));
    if (cell !== this.awakeCell) {
      const awake = this.near(target.pos[0], target.pos[2]);
      for (const g of this.awake) if ((g.detection || g.lastSeen) && !awake.includes(g)) forget(g);
      this.awake = awake;
      this.awakeCell = cell;
    }
    this.lastTarget = target.pos;
    this.think();
    // Let the whole crew look before anyone moves, including the last robot in the cell.
    const ready: Gunner[] = [];
    for (const g of this.awake) {
      const crew = this.crews.get(g.block)!;
      g.cool = Math.max(0, g.cool - dt);
      g.rest = Math.max(0, g.rest - dt);
      g.since += dt;
      if (g.down === Infinity) continue;
      // Where the buildings' own walls are what's solid, it's on top of its building: put there once the walls are
      // in the physics (the highest place on it with level footing), and its feet kept on what's under them after.
      if (!g.jet && this.world.solid) {
        const solid = this.world.solid;
        if (!this.topped.has(g)) {
          this.seat(g, crew, solid);
          if (!this.topped.has(g)) continue;
        } else if (g.leap) {
          // In the air its feet are where the arc puts them.
        } else if (this.away(g)) {
          const floor = solid.floorBelow(g.pos[0], g.pos[1] + 1.5, g.pos[2]);
          if (floor !== null && Math.abs(floor - g.pos[1]) < 3) g.pos[1] += (floor - g.pos[1]) * Math.min(1, dt * 12);
        } else {
          // (Now and then, a look down from high over it: if more of its building's come in since, over where it was
          // put (a storey above it, say), it's put on top again.)
          if ((this.retry.get(g) ?? 0) <= this.clock) {
            this.retry.set(g, this.clock + 1);
            const top = solid.floorBelow(g.pos[0], g.block.max[1] + 250, g.pos[2], true);
            if (top !== null && top - g.pos[1] > 2) {
              this.topped.delete(g);
              forget(g);
              continue;
            }
          }
          const floor = solid.floorBelow(g.pos[0], g.pos[1] + 1.5, g.pos[2]);
          if (floor !== null && Math.abs(floor - g.pos[1]) < 3) g.pos[1] += (floor - g.pos[1]) * Math.min(1, dt * 12);
        }
      }
      if (!this.grounded(g)) continue;
      if (g.leap && g.down !== Infinity) this.hop(g, g.leap, dt);
      else if (g.land > 0) g.land = Math.max(0, g.land - dt);
      if (g.knockback) this.recoil(g, g.knockback, crew, dt);
      if (g.down > 0) { forget(g); g.down = Math.max(0, g.down - dt); g.goal = null; g.speed = 0; continue; }
      if (target.mode === 'crashed' || (target.landing && !g.jet)) forget(g);
      else {
        const m = this.muzzle(g);
        this.observe(g, m, target, len(sub(target.pos, m)), dt);
      }
      if (g.reel > 0) { g.reel -= dt; g.aim = 0; g.burst = 0; g.speed = 0; continue; }
      ready.push(g);
    }
    // Whoever has her in plain sight speaks for everyone in earshot.
    const caller = ready.find(g => g.sees && g.hostile && g.lastSeen);
    if (caller) {
      const fresh = !this.alert || this.clock - this.alert.at > 1;
      this.alert = { seen: caller.lastSeen!, from: caller.pos, crew: caller.block, since: fresh ? this.clock : this.alert!.since, at: this.clock };
    }
    for (const g of ready) {
      if (!g.jet) this.afoot(g, target, dt);
      if (g.jet) { g.turn = 0; this.fly(g, g.jet, dt); }
      // (A blow in progress is all it does. A blade has nothing else.)
      if (g.swing !== null || g.kind === 'blade') { this.slash(g, target, fair, dt); g.aim = 0; continue; }
      if (!fair) continue;
      const engaged = g.sees && g.hostile;
      // A jetpack stabilises the soldier in flight. Roof guards must stop first, with both feet down.
      const steady = engaged && !g.goal && !g.leap && g.land <= 0;
      if (!engaged) g.burst = 0;
      if (!steady && g.burst === 0) { g.aim = Math.max(0, g.aim - dt * (engaged ? 0.5 : 2)); continue; }
      const m = this.muzzle(g), to = sub(target.pos, m), d = len(to);
      g.yaw = Math.atan2(to[0], to[2]);
      // (Still coming round to her: no aim laid yet, and a burst under way waits till it's back on her.)
      if (off(g.face, g.yaw) > (g.burst > 0 ? 2 * FIRE_OFF : FIRE_OFF)) continue;
      // A launcher: the lock, then one missile (and none again while that one's still in the air).
      if (g.kind === 'rocket') {
        if (g.missile) { g.aim = Math.max(0, g.aim - dt * 2); continue; }
        g.aim = Math.min(1, g.aim + dt / LOCK_TIME);
        if (g.aim >= 1 && g.cool <= 0) {
          // At her on foot it fires level, straight at her, if there's a clear line: up and over would never come
          // down on someone that near. Otherwise up and toward her, as at a flyer.
          const level = target.mode === 'ground' && !blocked(this.world, m, target.pos) && this.clearLane(g, m, target.pos);
          if (this.clearBlast(g, m, target.pos, BLAST_RADIUS, level)) this.launch(g, target, level);
        }
        continue;
      }
      if (g.kind === 'grenadier') {
        g.aim = Math.min(1, g.aim + dt / SHELL_AIM);
        if (g.aim >= 1 && g.cool <= 0 && this.clearBlast(g, m, target.pos, SHELL_BLAST)) this.lob(g, target, m);
        continue;
      }
      const f = FIREARMS[g.kind]!;
      if (g.burst === 0) {
        g.aim = Math.min(1, g.aim + dt / f.aim);
        // (No use firing at what the bolts won't reach: it holds its aim till she's nearer.)
        if (g.aim >= 1 && g.cool <= 0 && d <= reach(f) && this.clearLane(g, m, target.pos)) { g.burst = f.burst; g.gap = 0; g.meant = this.rnd() < f.sure * (1 - 0.5 * Math.min(1, d / SIGHTED)); }
      }
      if (g.burst > 0 && (g.gap -= dt) <= 0) {
        // Each bolt at where she'll be when it gets there, if she holds her course (and a touch off, as a burst is).
        // (From far off, less surely: her speed misjudged, and the scatter wider.)
        const judged = 1 + (this.rnd() - 0.5) * 2 * MISLEAD * Math.min(1, d / SIGHTED);
        const at = sub(this.aimAt(target), m);
        let t = d / f.speed, lead: Vec3 = at;
        for (let i = 0; i < 3; i++) {
          lead = [at[0] + target.vel[0] * judged * t, at[1] + target.vel[1] * judged * t, at[2] + target.vel[2] * judged * t];
          t = len(lead) / f.speed;
        }
        const l = len(lead) || 1, off = f.spread * (1 + l / FAR) * l;
        // A burst is walked in: its first bolts go wide whatever was meant. A single shot has none to spare.
        const wide = !g.meant || f.burst - g.burst < Math.min(WALK_IN, f.burst - 1);
        // It only lets go down a line that's clear of its own, as far as the round would carry past her. With one of
        // them in the way of where this shot would go, it picks another line, and failing that waits.
        let lines: Vec3[] | null = null;
        for (let tries = 0; tries < 4 && !lines; tries++) {
          let miss: Vec3 | null = null;
          lines = [];
          for (let k = 0; k < f.pellets && lines; k++) {
            let aim: Vec3 = [lead[0] + (this.rnd() - 0.5) * 2 * off, lead[1] + (this.rnd() - 0.5) * 2 * off, lead[2] + (this.rnd() - 0.5) * 2 * off];
            // (Meant to miss: wide of her by MISS_BY, across the line to her, round it at random. A pattern goes wide together.)
            if (wide && !miss) {
              const u: Vec3 = [lead[0] / l, lead[1] / l, lead[2] / l];
              let sx = -u[2], sy = 0, sz = u[0];
              const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
              // (Across: her side, and up out of the line, the third of the three.)
              const ux = u[1] * sz - u[2] * sy, uy = u[2] * sx - u[0] * sz, uz = u[0] * sy - u[1] * sx;
              const a = this.rnd() * Math.PI * 2, by = MISS_BY[0] + this.rnd() * (MISS_BY[1] - MISS_BY[0]);
              miss = [(sx * Math.cos(a) + ux * Math.sin(a)) * by, (sy * Math.cos(a) + uy * Math.sin(a)) * by, (sz * Math.cos(a) + uz * Math.sin(a)) * by];
            }
            if (miss) aim = [aim[0] + miss[0], aim[1] + miss[1], aim[2] + miss[2]];
            const al = len(aim) || 1, far = Math.min(al + CARRY, f.speed * f.life);
            const to: Vec3 = [m[0] + (aim[0] / al) * far, m[1] + (aim[1] / al) * far, m[2] + (aim[2] / al) * far];
            if (this.clearLane(g, m, to)) lines.push([(aim[0] / al) * f.speed, (aim[1] / al) * f.speed, (aim[2] / al) * f.speed]);
            else lines = null;
          }
        }
        if (!lines) continue;
        for (const vel of lines) {
          const bolt: Bolt = { pos: m, vel, life: f.life, cost: f.cost, by: g };
          if (f.beam) this.beams.push(bolt.beam = { owner: g, from: [...m], to: [...m], age: 0, live: true });
          this.bolts.push(bolt);
          this.fired++;
        }
        this.shots.push(m);
        g.since = 0; g.gap = f.gap;
        if (--g.burst === 0) { g.cool = g.jet ? JET_RELOAD : f.reload; g.aim = f.fresh ? 0 : 0.3; }
      }
    }
    // Each comes round toward where it means to face, at its pace. (Down, it lies as it fell.)
    for (const g of this.awake) if (g.down <= 0) comeRound(g, dt);
    // The bolts: straight on, until they find her, hit something or fade.
    let hit: Vec3 | null = null;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i], from = b.pos;
      const next: Vec3 = [from[0] + b.vel[0] * dt, from[1] + b.vel[1] * dt, from[2] + b.vel[2] * dt];
      b.life -= dt; b.age = (b.age ?? 0) + dt;
      let gone = b.life <= 0;
      // (One ordinary bolt a step at most. Pellets and the like, which carry their own cost, all count.)
      if (fair && (!hit || b.cost !== undefined)) {
        // (How near her it passes this step: she moves too.)
        const rel = sub(from, target.pos), rv: Vec3 = [b.vel[0] - target.vel[0], b.vel[1] - target.vel[1], b.vel[2] - target.vel[2]];
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(dt, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < hitRadius) {
          if (b.cost !== undefined) this.struckCost = (this.struckCost ?? 0) + b.cost; hit ??= [...b.vel]; this.hits++; gone = true;
          // (A beam ends on her.)
          if (b.beam) next.splice(0, 3, from[0] + b.vel[0] * t, from[1] + b.vel[1] * t, from[2] + b.vel[2] * t);
        }
      }
      // One of their own in the way takes it instead.
      const friend = gone ? null : this.inTheWay(b.by, from, next);
      if (friend) {
        const l = len(b.vel) || 1, t = friend.t;
        next.splice(0, 3, from[0] + (next[0] - from[0]) * t, from[1] + (next[1] - from[1]) * t, from[2] + (next[2] - from[2]) * t);
        this.damage(friend.g, b.beam ? 'beam' : 'bolt', { at: [...from], dir: [b.vel[0] / l, b.vel[1] / l, b.vel[2] / l], blow: 'punch' });
        this.friendly++;
        gone = true;
      }
      const marks = this.boltImpacts.length;
      if (!gone && this.stopBolt(from, next)) {
        gone = true;
        // (And on what stops it.)
        if (b.beam && this.boltImpacts.length > marks) next.splice(0, 3, ...this.boltImpacts[marks].point);
      }
      b.pos = next;
      if (b.beam) { b.beam.to = [...next]; b.beam.live = !gone; }
      if (gone) this.bolts.splice(i, 1);
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const beam = this.beams[i];
      if (!beam.live && (beam.age += dt) > BEAM_FADE) this.beams.splice(i, 1);
    }
    this.flyMissiles(target, fair, dt);
    this.flyShells(target, fair, dt);
    return hit;
  }

  /** The first soldier a round's step passes through, other than whoever fired it, and how far along the step. */
  private inTheWay(by: unknown, from: Vec3, to: Vec3): { g: Gunner; t: number } | null {
    const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2], flat = dx * dx + dz * dz;
    let best: { g: Gunner; t: number } | null = null;
    for (const g of this.awake) {
      if (g === by || g.down > 0 || !this.grounded(g)) continue;
      const ox = g.pos[0] - from[0], oz = g.pos[2] - from[2];
      if (Math.abs(ox) > Math.abs(dx) + 1 || Math.abs(oz) > Math.abs(dz) + 1) continue;
      const t = flat > 1e-9 ? Math.max(0, Math.min(1, (ox * dx + oz * dz) / flat)) : 0;
      if (best && t >= best.t) continue;
      const y = from[1] + dy * t;
      if (Math.hypot(ox - dx * t, oz - dz * t) < GIRTH * 0.8 && y > g.pos[1] + 0.1 && y < g.pos[1] + GUNNER_HEIGHT) best = { g, t };
    }
    return best;
  }

  private stopBolt(from: Vec3, to: Vec3) {
    const { solid, bottom } = this.world;
    const floor = bottom ?? 0;
    if (from[1] < floor) return true;
    const first = this.boltContact;
    first.fraction = 1;
    const hit = solid ? solid.blocked(from, to, first) : crossesBlock(this.world, from, to, 0, 0, first);
    // Only worlds with ground have a surface at their lower limit.
    const limit = to[1] <= floor && to[1] < from[1] ? (from[1] - floor) / (from[1] - to[1]) : Infinity;
    if (limit <= first.fraction) {
      if (bottom !== undefined) return true;
      first.fraction = limit;
      first.normal = [0, 1, 0];
    } else if (!hit) return false;
    const point = from.map((x, i) => x + (to[i] - x) * first.fraction) as Vec3;
    this.boltImpacts.push({ point, normal: first.normal });
    return true;
  }

  /** A launcher fires: out of the tube toward her, lofted a little (so it clears its own roof), slow at first. */
  private launch(g: Gunner, target: Target, level = false) {
    const m = this.muzzle(g), from: Vec3 = [m[0], m[1] + 0.25, m[2]];
    this.fireMissile(from, target, g, undefined, level ? sub(this.aimAt(target), from) : undefined);
    g.since = 0; g.aim = 0; g.cool = MISSILE_RELOAD;
  }

  /**
   * A missile away from `from`, for whoever holds the launcher (a soldier, or a mech's arm: mech.ts). A soldier's
   * leaves toward her and upward. Given `along`, it leaves that way instead: straight out of the tube.
   */
  fireMissile(from: Vec3, target: Target, owner: Missile['owner'], warhead?: Warhead, along?: Vec3) {
    const to = along ?? sub(this.aimAt(target), from), l = len(to) || 1;
    let dir: Vec3 = [to[0] / l, along ? to[1] / l : Math.max(to[1] / l, 0.3), to[2] / l];
    const dl = len(dir); dir = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
    const speed = warhead?.launch ?? MISSILE_LAUNCH;
    owner.missile = { pos: from, vel: [dir[0] * speed, dir[1] * speed, dir[2] * speed], turn: [0, 0, 0], age: 0, owner, warhead };
    this.missiles.push(owner.missile);
    this.launches.push(from);
    this.launched++;
  }

  /** A shell away from `from` at `vel`, fused for `fuse` seconds, for something other than a grenadier (a spider tank's cannon: spider.ts). */
  fireShell(from: Vec3, vel: Vec3, fuse: number) {
    this.shells.push({ pos: from, vel, fuse });
    this.launches.push(from);
    this.launched++;
  }

  /** A sighting by something that fights alongside the crews: it goes out on the same radio. */
  call(from: Vec3, block: Block, target: Pick<Target, 'pos' | 'vel' | 'mode'>) {
    const fresh = !this.alert || this.clock - this.alert.at > 1;
    const seen: Sighting = { pos: [...target.pos], vel: [...target.vel], mode: target.mode, confirmed: true, lostFor: 0 };
    this.alert = { seen, from, crew: block, since: fresh ? this.clock : this.alert!.since, at: this.clock };
  }

  /** The call that reaches a place this step, if any: from anyone in earshot, once it's had time to arrive. */
  heardAt(pos: Vec3): Pick<Sighting, 'pos' | 'vel' | 'mode'> | undefined {
    const a = this.alert;
    if (!a || this.clock - a.at > 2 / 120 + 1e-6 || this.clock - a.since < RADIO_DELAY) return;
    if (Math.hypot(a.from[0] - pos[0], a.from[1] - pos[1], a.from[2] - pos[2]) > RADIO_RANGE) return;
    return a.seen;
  }

  /**
   * A grenadier fires: the flat arc that puts a shell where she'll be when it gets there, if she holds her course,
   * fused for that moment. Nothing goes if she's beyond what it can throw.
   */
  private lob(g: Gunner, target: Target, m: Vec3) {
    const from: Vec3 = [m[0], m[1] + 0.2, m[2]], S = SHELL_SPEED, G = SHELL_GRAVITY;
    const judged = 1 + (this.rnd() - 0.5) * 2 * MISLEAD;
    const wide = 1 + 0.02 * len(sub(target.pos, from));
    const err: Vec3 = [(this.rnd() - 0.5) * 2 * wide, (this.rnd() - 0.5) * wide, (this.rnd() - 0.5) * 2 * wide];
    let t = len(sub(target.pos, from)) / S, vel: Vec3 | null = null;
    for (let i = 0; i < 4; i++) {
      const to: Vec3 = [target.pos[0] + target.vel[0] * judged * t + err[0] - from[0], target.pos[1] + target.vel[1] * judged * t + err[1] - from[1], target.pos[2] + target.vel[2] * judged * t + err[2] - from[2]];
      const x = Math.hypot(to[0], to[2]), y = to[1];
      if (x < 1 || Math.hypot(x, y) > SHELL_RANGE) return;
      const root = S ** 4 - G * (G * x * x + 2 * y * S * S);
      if (root < 0) return;
      const rise = Math.atan2(S * S - Math.sqrt(root), G * x), flat = S * Math.cos(rise);
      t = x / flat;
      vel = [(to[0] / x) * flat, S * Math.sin(rise), (to[2] / x) * flat];
    }
    if (!vel) return;
    this.shells.push({ pos: from, vel, fuse: t, by: g });
    this.launches.push(from);
    this.launched++;
    g.since = 0; g.aim = 0; g.cool = SHELL_RELOAD;
  }

  /** Shells fall as they fly, and go off on their fuse, on her, or on the first thing in the way. */
  private flyShells(target: Target, fair: boolean, dt: number) {
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i], from = s.pos, step = Math.min(dt, s.fuse);
      s.vel = [s.vel[0], s.vel[1] - SHELL_GRAVITY * dt, s.vel[2]];
      const next: Vec3 = [from[0] + s.vel[0] * step, from[1] + s.vel[1] * step, from[2] + s.vel[2] * step];
      s.fuse -= dt;
      // (Only the part of the step short of a wall counts: nothing beyond it is met.)
      const wall = this.wallAt(from, next), reach = wall ?? 1;
      let at: Vec3 | null = null, direct = false;
      if (fair) {
        const rel = sub(from, target.pos), rv = sub(s.vel, target.vel);
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(step * reach, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        const p: Vec3 = [from[0] + s.vel[0] * t, from[1] + s.vel[1] * t, from[2] + s.vel[2] * t];
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < (target.executing ? EXECUTE_HIT_RADIUS : MISSILE_HIT) && !blocked(this.world, p, target.pos)) { at = p; direct = true; }
      }
      const friend = at ? null : this.inTheWay(s.by, from, next);
      if (friend && friend.t <= reach) at = [from[0] + (next[0] - from[0]) * friend.t, from[1] + (next[1] - from[1]) * friend.t, from[2] + (next[2] - from[2]) * friend.t];
      if (!at && wall !== null) at = from;
      if (!at && s.fuse <= 0) at = next;
      s.pos = next;
      if (!at) continue;
      this.shells.splice(i, 1);
      this.blasts.push(this.blast(at, direct, s.vel, target, fair, SHELL_BLAST, SHELL_COST, SHELL_COST));
    }
  }

  /**
   * Once a missile loses her, it keeps its speed and turn rate. It can still meet her or hit a building
   * before it runs out of fuel.
   */
  private flyMissiles(target: Target, fair: boolean, dt: number) {
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.age += dt;
      const sl = len(m.vel) || 1;
      const kind = m.warhead, tracking = m.age < (kind?.track ?? MISSILE_TRACK_TIME);
      const pace = tracking ? Math.min(kind?.fastest ?? MISSILE_FASTEST, Math.max(kind?.slowest ?? MISSILE_SLOWEST, len(target.vel) * MISSILE_PACE)) : sl;
      const speed = sl + Math.max(-MISSILE_ACCEL * dt, Math.min(MISSILE_ACCEL * dt, pace - sl));
      let dir: Vec3 = [m.vel[0] / sl, m.vel[1] / sl, m.vel[2] / sl];
      if (tracking && fair && !target.executing && m.age > 0.3) {
        // Steered as a heat-seeker is (proportional navigation): it turns at a few times the rate her bearing from
        // it is swinging, which puts it on a collision course if she holds hers; and a little toward her besides,
        // to come round when it's pointing well off. Never faster than its widest turn allows: so a hard turn of
        // hers swings her bearing faster than it can follow, and it goes wide.
        const r = sub(target.pos, m.pos), rr = Math.max(r[0] * r[0] + r[1] * r[1] + r[2] * r[2], 1), rl = Math.sqrt(rr);
        const vr = sub(target.vel, m.vel);
        const los: Vec3 = [(r[1] * vr[2] - r[2] * vr[1]) / rr, (r[2] * vr[0] - r[0] * vr[2]) / rr, (r[0] * vr[1] - r[1] * vr[0]) / rr];
        const toward: Vec3 = [(dir[1] * r[2] - dir[2] * r[1]) / rl, (dir[2] * r[0] - dir[0] * r[2]) / rl, (dir[0] * r[1] - dir[1] * r[0]) / rl];
        let w: Vec3 = [NAV * los[0] + PURSUE * toward[0], NAV * los[1] + PURSUE * toward[1], NAV * los[2] + PURSUE * toward[2]];
        // (Only the part that turns it: none about its own length.)
        const along = w[0] * dir[0] + w[1] * dir[1] + w[2] * dir[2];
        w = [w[0] - dir[0] * along, w[1] - dir[1] * along, w[2] - dir[2] * along];
        const wl = len(w), most = speed / (kind?.radius ?? MISSILE_RADIUS);
        if (wl > most) w = [(w[0] / wl) * most, (w[1] / wl) * most, (w[2] / wl) * most];
        m.turn = w;
      }
      // Keep tracing the same arc when tracking stops updating the turn.
      const spin = m.turn, rate = len(spin), a = rate * dt;
      if (a > 1e-9) {
        const k = [spin[0] / rate, spin[1] / rate, spin[2] / rate], c = Math.cos(a), sn = Math.sin(a);
        const x: Vec3 = [k[1] * dir[2] - k[2] * dir[1], k[2] * dir[0] - k[0] * dir[2], k[0] * dir[1] - k[1] * dir[0]];
        dir = [dir[0] * c + x[0] * sn, dir[1] * c + x[1] * sn, dir[2] * c + x[2] * sn];
        const dl = len(dir) || 1; dir = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
      }
      m.vel = [dir[0] * speed, dir[1] * speed, dir[2] * speed];
      const from = m.pos, next: Vec3 = [from[0] + m.vel[0] * dt, from[1] + m.vel[1] * dt, from[2] + m.vel[2] * dt];
      // (Only the part of the step short of a wall counts: it doesn't find her, or one of theirs, beyond it.)
      const wall = this.wallAt(from, next), reach = wall ?? 1;
      let at: Vec3 | null = null, direct = false;
      if (fair) {
        // (How near her it passes this step, as a bolt; and only on her if no wall stands between them.)
        const rel = sub(from, target.pos), rv = sub(m.vel, target.vel);
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(dt * reach, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        const radius = target.executing ? EXECUTE_HIT_RADIUS : MISSILE_HIT;
        const p: Vec3 = [from[0] + m.vel[0] * t, from[1] + m.vel[1] * t, from[2] + m.vel[2] * t];
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < radius && !blocked(this.world, p, target.pos)) { at = p; direct = true; }
      }
      // (One of their own in its way sets it off as a wall would.)
      const friend = at ? null : this.inTheWay(m.owner, from, next);
      if (friend && friend.t <= reach) at = [from[0] + (next[0] - from[0]) * friend.t, from[1] + (next[1] - from[1]) * friend.t, from[2] + (next[2] - from[2]) * friend.t];
      if (!at && wall !== null) at = [from[0] + (next[0] - from[0]) * wall, from[1] + (next[1] - from[1]) * wall, from[2] + (next[2] - from[2]) * wall];
      if (!at && m.age > MISSILE_FUEL) at = next;
      m.pos = next;
      if (!at) continue;
      this.missiles.splice(i, 1);
      if (m.owner.missile === m) { m.owner.missile = null; m.owner.cool = MISSILE_RELOAD; }
      // (Drawn a little back the way it came: off the face it hit, not half buried in it.)
      if (!direct) { const l = len(m.vel) || 1; at = [at[0] - (m.vel[0] / l) * 0.8, at[1] - (m.vel[1] / l) * 0.8, at[2] - (m.vel[2] / l) * 0.8]; }
      this.blasts.push(this.blast(at, direct, m.vel, target, fair, kind?.blast, kind?.cost, kind?.beside));
    }
  }

  /** How far along a round's step (0 to 1) it meets something solid, the step halved down to a few centimetres; null if nothing's in the way. */
  private wallAt(from: Vec3, to: Vec3): number | null {
    if (!blocked(this.world, from, to)) return null;
    let lo = 0, hi = 1;
    for (let k = 0; k < 6; k++) { const mid = (lo + hi) / 2; if (blocked(this.world, from, [from[0] + (to[0] - from[0]) * mid, from[1] + (to[1] - from[1]) * mid, from[2] + (to[2] - from[2]) * mid])) hi = mid; else lo = mid; }
    return lo;
  }

  /** What a missile going off at `at` does to her: all of MISSILE_COST on her, less the further off out to BLAST_RADIUS, and a shove away from it (a wall between them shields her). */
  private blast(at: Vec3, direct: boolean, vel: Vec3, target: Target, fair: boolean, radius = BLAST_RADIUS, onHer = MISSILE_COST, beside = BLAST_COST): Blast {
    const away = sub(target.pos, at), d = len(away), size = radius / BLAST_RADIUS;
    this.splash(at, radius, vel);
    if (!fair || (!direct && (d >= radius || blocked(this.world, at, target.pos)))) return { pos: at, direct, hurt: 0, push: [0, 0, 0], size };
    const near = direct ? 1 : 1 - d / radius;
    const dir: Vec3 = direct || d < 0.3 ? (() => { const l = len(vel) || 1; return [vel[0] / l, vel[1] / l, vel[2] / l] as Vec3; })() : [away[0] / d, away[1] / d, away[2] / d];
    const shove = 4 + 8 * near;
    return { pos: at, direct, hurt: direct ? onHer : beside * near * near, push: [dir[0] * shove, dir[1] * shove + 2 * near, dir[2] * shove], size };
  }

  /**
   * What a blast does to the soldiers round it, whoever fired it: inside BLAST_LETHAL of its reach it kills, further
   * out it staggers them and costs one health. A wall between shields them, as it does her.
   */
  private splash(at: Vec3, radius: number, vel: Vec3) {
    for (const g of this.near(at[0], at[2])) {
      if (g.down > 0 || !this.grounded(g)) continue;
      const chest: Vec3 = [g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]], away = sub(chest, at), d = len(away);
      if (d >= radius || blocked(this.world, at, chest)) continue;
      const l = len(vel) || 1, flat = Math.hypot(away[0], away[2]);
      const dir: Vec3 = flat > 0.3 ? [away[0] / flat, 0, away[2] / flat] : [vel[0] / l, 0, vel[2] / l];
      const near = 1 - d / radius;
      this.damage(g, d < radius * BLAST_LETHAL ? 'blast' : 'shock', { at, dir, blow: 'kick' }, near);
      this.friendly++;
    }
  }

  /**
   * A body in the way: whether something of a given width at a point (its
   * middle, `tall` high from `foot`) is inside a gunner, and if so which,
   * and the way out of it (a push across the ground, m).
   */
  touching(pos: Vec3, radius: number, foot: number, tall: number): { gunner: Gunner; push: [number, number] } | null {
    for (const g of this.near(pos[0], pos[2])) {
      if (g.down > 0 || !this.grounded(g)) continue;
      if (foot > g.pos[1] + GUNNER_HEIGHT || foot + tall < g.pos[1]) continue;
      const dx = pos[0] - g.pos[0], dz = pos[2] - g.pos[2], d = Math.hypot(dx, dz), reach = radius + GIRTH;
      if (d >= reach) continue;
      const k = d > 1e-4 ? (reach - d) / d : 0;
      return { gunner: g, push: d > 1e-4 ? [dx * k, dz * k] : [reach, 0] };
    }
    return null;
  }

  /**
   * Which gunner she could execute from where she is, flying at `vel`: a live one within EXECUTE_RANGE,
   * ahead of her (within EXECUTE_CONE of the way she's going), not much above her, and in plain sight. The best is
   * the nearest, counting one off to the side as further. Null: none.
   */
  executable(pos: Vec3, vel: Vec3, range = EXECUTE_RANGE, cone = EXECUTE_CONE): Gunner | null {
    const vl = Math.max(len(vel), 1e-6);
    if (vl < 1 && cone > -1) return null;
    let best: Gunner | null = null, score = Infinity;
    for (const g of this.near(pos[0], pos[2])) {
      if (g.down > 0 || g.pinned || !this.grounded(g)) continue;
      const chest: Vec3 = [g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]], to = sub(chest, pos), d = len(to);
      if (d > range || d < 1 || to[1] > EXECUTE_ABOVE) continue;
      const ahead = cone > -1 ? (to[0] * vel[0] + to[1] * vel[1] + to[2] * vel[2]) / (d * vl) : 1;
      if (ahead < cone) continue;
      const k = d * (2 - ahead);
      if (k >= score || blocked(this.world, pos, chest)) continue;
      best = g; score = k;
    }
    return best;
  }

  /** Pick once per ground strike. Favour the direction she's steering, then proximity.
   * A clear view across a gap is fine for an execution, but a step needs a floor. */
  meleeTarget(pos: Vec3, hip: number, yaw: number, lunge = false): Gunner | null {
    const feet = pos[1] - hip, fx = Math.sin(yaw), fz = Math.cos(yaw);
    let best: Gunner | null = null, score = Infinity;
    for (const g of this.near(pos[0], pos[2])) {
      if (g.down > 0 || g.pinned || !this.grounded(g) || Math.abs(g.pos[1] - feet) > 0.4) continue;
      const dx = g.pos[0] - pos[0], dz = g.pos[2] - pos[2], d = Math.hypot(dx, dz);
      if (d > (lunge ? LUNGE_RANGE : MELEE_RANGE) + 1e-6 || d < 0.01) continue;
      const facing = (fx * dx + fz * dz) / d, cost = d + 1.5 * (1 - facing);
      // Long lunges only pick up targets within 45° of the requested direction.
      if (d > MELEE_RANGE + 1e-6 && facing < Math.SQRT1_2) continue;
      if (facing < -0.001 || cost >= score || blocked(this.world, pos, [g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]])) continue;
      let clear = true;
      for (let s = 0.2; s < d; s += 0.2) {
        const floor = floorBelow(this.world, pos[0] + dx * s / d, feet + 0.4, pos[2] + dz * s / d);
        if (Math.abs(floor - feet) > 0.4) { clear = false; break; }
      }
      if (clear) { best = g; score = cost; }
    }
    return best;
  }

  /** Move the actual target as well as the rig. Brake to rest at the end of the stagger. */
  private recoil(g: Gunner, k: Knockback, crew: Gunner[], dt: number) {
    const before = 1 - k.elapsed / k.time;
    k.elapsed = Math.min(k.time, k.elapsed + dt);
    if (k.elapsed >= k.time) g.knockback = null;
    const step = before * before - (1 - k.elapsed / k.time) ** 2;
    const [px, y, pz] = g.pos, solid = this.world.solid;
    const dx = k.x * step, dz = k.z * step;
    if (g.jet) {
      const next: Vec3 = [px + dx, y, pz + dz];
      if (this.clearFlight(g.pos, next)) g.pos = next;
      return;
    }
    if (g.leap) return;
    const away = this.away(g);
    const [x, z] = away ? [px + dx, pz + dz] : this.onRoof(g, px + dx, pz + dz);
    // A spot on the actual building can already be outside the patrol inset.
    // Never let clamping to that inset pull the soldier back toward the hit.
    if (Math.hypot(x - px, z - pz) > Math.hypot(dx, dz) + 1e-6) return;
    if (away && this.nav && this.nav.at(x, y, z, undefined, undefined, false) < 0) return;
    if (solid) {
      const floor = solid.floorBelow(x, y + 0.4, z);
      if (floor === null || Math.abs(floor - y) > 0.4 || !solid.canStand(x, floor, z, GUNNER_HEIGHT, GIRTH)) return;
    }
    for (const other of crew) {
      if (other === g || other.jet || other.down > 0 || !this.grounded(other) || Math.abs(other.pos[1] - y) > 1) continue;
      if (Math.hypot(x - other.pos[0], z - other.pos[2]) < 2 * GIRTH) return;
    }
    g.pos = [x, y, z];
  }

  /** Stop walking for the execution without interrupting an attack in progress. */
  pin(g: Gunner) { g.pinned = true; g.knockback = null; g.goal = null; g.speed = 0; g.look = 0; g.path = null; g.plan = null; g.swing = null; }
  unpin(g: Gunner) { g.pinned = false; }

  /** Down for good. GunnerBodies starts the ragdoll from the last drawn pose. */
  kill(g: Gunner, from: Vec3, launch = 0, blow: Blow = launch ? 'kick' : 'punch') {
    if (g.down === Infinity) return;
    forget(g);
    if (g.jet) this.endFlight(g);
    g.pinned = false; g.hp = 0; g.reel = 0; g.down = Infinity; g.goal = null; g.speed = 0; g.swing = null;
    g.path = null; g.plan = null; g.leap = null; g.land = 0;
    g.launch = launch; g.blow = blow; g.knockback = null;
    g.yaw = Math.atan2(from[0] - g.pos[0], from[2] - g.pos[2]);
    this.killed++;
  }

  /** All contacts spend health the same way, whether on the roof or in flight. */
  damage(g: Gunner, kind: HitKind, { at, dir, blow }: { at: Vec3; dir: Vec3; blow: Blow }, launch = 0) {
    if (g.down > 0) return;
    g.lastHit = kind;
    g.hp = Math.max(0, g.hp - GUNNER_DAMAGE[kind]);
    if (!g.hp) {
      this.kill(g, at, launch, blow);
      return;
    }
    g.jet?.vel.fill(0);
    g.reel = REEL; g.aim = 0; g.burst = 0; g.goal = null; g.speed = 0; g.swing = null;
    g.yaw = Math.atan2(at[0] - g.pos[0], at[2] - g.pos[2]);
    const k = KNOCKBACK[blow];
    g.blow = blow;
    g.knockback = { x: dir[0] * k.push, z: dir[2] * k.push, elapsed: 0, time: k.time, peak: k.lift };
  }

  /** Prefer the aimed soldier, then the nearest inside the strike, including low flyers. */
  hit(at: Vec3, dir: Vec3, reach: number, aimed?: Gunner, blow: Blow = 'punch', sneak = false): Gunner | null {
    let best: Gunner | null = null, near = Infinity;
    for (const g of this.near(at[0], at[2])) {
      if (g.down > 0 || !this.grounded(g) || Math.abs(at[1] - (g.pos[1] + 1)) > 1.6) continue;
      const dx = g.pos[0] - at[0], dz = g.pos[2] - at[2], d = Math.hypot(dx, dz);
      if (d > reach + GIRTH || (g !== aimed && d >= near)) continue;
      // (In front of her: within about 70 degrees of where she's facing. Right on top of her counts.)
      if (d > 0.3 && (dx * dir[0] + dz * dir[2]) / d < 0.35) continue;
      if (blocked(this.world, at, [g.pos[0], g.pos[1] + EXECUTE_CHEST, g.pos[2]])) continue;
      best = g; near = d;
      if (g === aimed) break;
    }
    if (!best) return null;
    // A guard turning around or a different soldier intercepting the elbow takes a regular hit.
    const surprise = sneak && best === aimed && canSneakAttack(best, at);
    this.damage(best, surprise ? 'sneak' : 'strike', { at, dir, blow });
    return best;
  }
}
