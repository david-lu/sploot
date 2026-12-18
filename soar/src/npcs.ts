/**
 * Each crew patrols its own rooftop. One soldier on a staffed base can
 * lift off with a jetpack and keep attacking from above after she lands.
 * It returns to its post when it loses her or she crashes.
 *
 * They recognise her more quickly up close. Each investigates a glimpse,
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
 * Some of them carry a launcher instead (every fourth: `kind` 'rocket'). One of
 * those locks on for longer, then fires a missile, only ever
 * one of its own in the air at a time. A missile chases her for a few seconds,
 * then loses her and carries on at its last turn rate. A hard turn can make it overshoot,
 * and anything solid it meets on the way (a wall, a roof,
 * the ground) sets it off. It goes off on her too, or near her, and the blast
 * reaches a few metres. Once its own has gone off, the soldier can lock on
 * again.
 *
 * Only nearby rooftop crews and active jetpack soldiers take a step.
 * Sight lines and bolts are tested against only the blocks in the grid
 * cells they pass through.
 */
import { floorBelow, type Solid, type Block, type SurfaceHit, type Vec3, type World } from './world';
import { outpost } from './outpost';
import { GUNNER_HEIGHT, GUNNER_SCALE } from './figureSize';
import { flyJet, takeOff, type Jetpack } from './jetpack';

/** How far (m) a gunner can see and shoot. */
export const GUNNER_RANGE = 280;
/** Seconds to recognise her at 100 m, and seconds to lose a full meter behind cover. */
export const DETECTION_TIME = 3, FORGET_TIME = 2;
/** Metres for immediate recognition, and seconds to search after losing sight. */
export const INSTANT_RANGE = 4, SEARCH_TIME = 10;

/** Seconds of clear sight from a cold start. Re-evaluate the rate as she moves. */
export function detectionTime(distance: number): number {
  if (distance <= INSTANT_RANGE) return 0;
  return DETECTION_TIME * Math.sqrt((distance - INSTANT_RANGE) / (100 - INSTANT_RANGE));
}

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
export const GUNNER_DAMAGE = { strike: 1, arrow: 1, headshot: GUNNER_HP, sneak: GUNNER_HP, execution: GUNNER_HP } as const;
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
/** Spacing in metres around the leader, along an edge and when passing each other. */
const PATROL_RADIUS = 4, POST_GAP = 2.5, PERSONAL_SPACE = 1.3;
/** The grid they're kept in (m to a cell): the ones in the cells round her are awake. */
const CELL = GUNNER_RANGE;
/** Seconds of recovery on the roof and time between airborne bursts. */
const JET_REST = 10, JET_RELOAD = 3.2;

type Sighting = { pos: Vec3; vel: Vec3; mode: string; confirmed: boolean; lostFor: number; scanYaw?: number; side?: number };

export interface Gunner {
  /** A rifle (bursts of bolts) or a launcher (one missile at a time). */
  kind: 'rifle' | 'rocket';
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
  /** Heading in radians about y (0 along +z). While moving this follows the feet. */
  yaw: number;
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
  /** Where it's walking or running to on its roof (null: standing), how fast it's going (m/s), and how long (s) it'll stand before its next patrol. */
  goal: [number, number] | null; speed: number; wait: number;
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
export const facingYaw = (g: Gunner) => g.yaw + (backingUp(g) ? Math.PI : 0);

/** A quiet approach within 60° of a roof guard's back escapes its first look.
 * A guard that has already recognised her keeps tracking her. */
function inBlindSpot(g: Gunner, from: Vec3) {
  if (g.jet || g.hostile) return false;
  const dx = g.pos[0] - from[0], dz = g.pos[2] - from[2], yaw = facingYaw(g);
  return dx * Math.sin(yaw) + dz * Math.cos(yaw) > 0.5 * Math.hypot(dx, dz);
}

export function canSneakAttack(g: Gunner, from: Vec3) {
  return !g.down && !g.pinned && g.reel <= 0 && !g.sees && inBlindSpot(g, from);
}

export interface Bolt { pos: Vec3; vel: Vec3; life: number }
/** The turn vector is the angular velocity of the flight direction in world space (rad/s). */
export interface Missile { pos: Vec3; vel: Vec3; turn: Vec3; age: number; owner: Gunner }
/**
 * A missile going off: where, whether it was on her, and what it does to her: the share of her health it costs
 * (0: out of reach) and the shove (m/s, away from it).
 */
export interface Blast { pos: Vec3; direct: boolean; hurt: number; push: Vec3 }
/** A crash clears contact. During the protected part of a landing, pilots can still track her. */
export interface Target { pos: Vec3; vel: Vec3; mode: string; landing?: boolean; executing?: boolean; crouch?: number; sneakAttack?: boolean }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** A world's blocks by where they are: the ones in each cell of a grid over it. */
interface BlockGrid { cell: number; cells: Map<number, Block[]>; stamp: number; seen: WeakMap<Block, number> }
const GRIDS = new WeakMap<Block[], BlockGrid>();
const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
function gridOf(world: World): BlockGrid {
  let g = GRIDS.get(world.blocks);
  if (g) return g;
  g = { cell: 160, cells: new Map(), stamp: 0, seen: new WeakMap() };
  for (const b of world.blocks) {
    for (let i = Math.floor(b.min[0] / g.cell); i <= Math.floor(b.max[0] / g.cell); i++) for (let j = Math.floor(b.min[2] / g.cell); j <= Math.floor(b.max[2] / g.cell); j++) {
      const k = key(i, j), at = g.cells.get(k);
      if (at) at.push(b); else g.cells.set(k, [b]);
    }
  }
  GRIDS.set(world.blocks, g);
  return g;
}

/** Whether anything's in the way between two points (a block, or the ground). Only the blocks in the grid cells the line passes over are tried. */
export function blocked(world: World, a: Vec3, b: Vec3): boolean {
  // (Where the buildings' own walls are what's solid, it's those that are in the way or aren't: a gunner doesn't
  // see her, and a bolt doesn't pass, through a wall that's there to look at.)
  if (world.solid) return a[1] < (world.bottom ?? 0) || b[1] < (world.bottom ?? 0) || world.solid.blocked(a, b);
  return a[1] < 0 || b[1] < 0 || crossesBlock(world, a, b);
}

/** A ray or swept volume. Pass a contact to find the first face entered
 * along the move. Sight lines can stop at any obstruction. */
export function crossesBlock(world: World, a: Vec3, b: Vec3, radius = 0, height = 0,
    first?: Pick<SurfaceHit, 'fraction' | 'normal'>): boolean {
  const g = gridOf(world), d = sub(b, a), stamp = ++g.stamp;
  let found = false;
  const i0 = Math.floor((Math.min(a[0], b[0]) - radius) / g.cell), i1 = Math.floor((Math.max(a[0], b[0]) + radius) / g.cell);
  const j0 = Math.floor((Math.min(a[2], b[2]) - radius) / g.cell), j1 = Math.floor((Math.max(a[2], b[2]) + radius) / g.cell);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const at = g.cells.get(key(i, j));
    if (!at) continue;
    for (const k of at) {
      if (g.seen.get(k) === stamp) continue;
      g.seen.set(k, stamp);
      // (The stretch of the line inside the block's slabs, if any.)
      let t0 = 0, t1 = 1, axis = -1;
      for (let c = 0; c < 3 && t0 <= t1; c++) {
        const min = k.min[c] - (c === 1 ? height : radius), max = k.max[c] + (c === 1 ? 0 : radius);
        if (Math.abs(d[c]) < 1e-9) { if (a[c] < min || a[c] > max) t0 = 2; continue; }
        const u = (min - a[c]) / d[c], v = (max - a[c]) / d[c];
        const enter = Math.min(u, v);
        if (enter >= t0) { t0 = enter; axis = c; }
        t1 = Math.min(t1, Math.max(u, v));
      }
      if (t0 > t1) continue;
      if (!first) return true;
      if (axis < 0 || t0 > first.fraction) continue;
      first.fraction = t0;
      first.normal = [0, 0, 0];
      first.normal[axis] = -Math.sign(d[axis]);
      found = true;
    }
  }
  return found;
}

type GunnerStart = Pick<Gunner, 'kind' | 'block' | 'pos' | 'offset' | 'yaw' | 'cool' | 'look' | 'wait'>;

function atStart(start: GunnerStart): Gunner {
  const [x, y, z] = start.pos;
  return {
    ...start, pos: [x, y, z], roofStart: start.pos, offset: [...start.offset], missile: null, jet: null, jetReady: 0,
    detection: 0, hostile: false, aim: 0, sees: false, at: [x, y + MUZZLE, z + 1], since: 99,
    goal: null, speed: 0, lastSeen: null, burst: 0, gap: 0, meant: false,
    hp: GUNNER_HP, lastHit: undefined, reel: 0, down: 0, launch: 0, blow: 'punch', knockback: null, pinned: false,
  };
}

function forget(g: Gunner) {
  if (g.lastSeen) { g.lastSeen = null; g.goal = null; g.speed = 0; }
  g.sees = g.hostile = false;
  g.detection = g.aim = g.burst = 0;
}

/** Copy both vectors. The player can reuse them and each robot searches independently. */
function remember(g: Gunner, from: Pick<Target, 'pos' | 'vel' | 'mode'>, confirmed: boolean) {
  const seen = g.lastSeen ??= { pos: [0, 0, 0], vel: [0, 0, 0], mode: from.mode, confirmed, lostFor: 0 };
  if (seen.lostFor) {
    g.goal = null; g.speed = 0;
    seen.lostFor = 0; seen.scanYaw = seen.side = undefined;
  }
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
  readonly missiles: Missile[] = [];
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
  private cells = new Map<number, Gunner[]>();
  private seed: number;
  private rnd = () => (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;

  /** One crew to a rooftop, away from the tower she starts on and the platforms she lands on. */
  constructor(readonly world: World, count = 150, seed = 23, apart = 60) {
    this.seed = seed;
    const rnd = this.rnd;
    const roofs = world.blocks.filter((b) => {
      if (b.kind === 'platform') return false;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], top = b.max[1];
      if (w < 8 || d < 8 || top < 30) return false;
      // (Nothing built on top of it where the gunner would walk.)
      if (world.blocks.some((o) => o !== b && o.min[1] < top + 3 && o.max[1] > top + 0.1 && o.max[0] > b.min[0] && o.min[0] < b.max[0] && o.max[2] > b.min[2] && o.min[2] < b.max[2])) return false;
      const x = (b.min[0] + b.max[0]) / 2, z = (b.min[2] + b.max[2]) / 2;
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
      const team = spots.map(pos => this.place(b, pos, middle));
      // Keep a guard on the roof. Prefer a follower so the patrol leader stays put.
      if (team.length > 1) {
        const last = team[team.length - 1];
        const pilot = last.kind === 'rifle' ? last : team[team.length - 2];
        pilot.jetpack = true;
      }
      this.crews.set(b, team);
    }
    this.startSeed = this.seed;
  }

  /** Restore the original crews in place so the grid and crew lists still refer to them. */
  reset() {
    this.gunners.forEach((g, i) => Object.assign(g, atStart(this.starts[i])));
    this.seed = this.startSeed;
    this.clock = 0;
    this.airborne.clear();
    this.topped = new WeakSet();
    this.retry = new WeakMap();
    this.awakeCell = undefined;
    this.awake.length = this.bolts.length = this.missiles.length = this.blasts.length = 0;
    this.boltImpacts.length = this.shots.length = this.launches.length = 0;
    this.fired = this.hits = this.launched = this.killed = 0;
  }

  /** A gunner on a roof, standing at `pos`. */
  private place(b: Block, pos: Vec3, middle: Vec3): Gunner {
    const dx = pos[0] - middle[0], dz = pos[2] - middle[2], scale = PATROL_RADIUS / (Math.hypot(dx, dz) || 1);
    const rnd = this.rnd;
    const start: GunnerStart = {
      kind: this.gunners.length % ROCKET_EVERY === ROCKET_EVERY - 1 ? 'rocket' : 'rifle',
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
        if (y !== null && Math.abs(y - first[1]) < 0.5 && level(x, y, z) && room(x, y, z)) { best = [x, y, z]; break; }
      }
    }
    for (let pass = 0; pass < 2 && !best; pass++) for (let i = 1; i <= 7; i++) for (let j = 1; j <= 7; j++) {
      const x = b.min[0] + ((b.max[0] - b.min[0]) * i) / 8, z = b.min[2] + ((b.max[2] - b.min[2]) * j) / 8;
      if (pass === 0 && claimed.some((o) => Math.hypot(o[0] - x, o[2] - z) < CREW_APART)) continue;
      const y = solid.floorBelow(x, over, z, true);
      if (y === null || y < lowest) continue;
      // (Level: what's a stride away each way is at about the same height. A level place beats a higher point;
      // of those as good, the nearer where it was meant to stand.)
      const k = Math.round(y) + (level(x, y, z) ? 1000 : 0) - Math.hypot(x - g.pos[0], z - g.pos[2]) * 0.01;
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
    for (const o of crew) if (!o.jet && !o.down && this.grounded(o)) {
      sumX += o.pos[0]; sumZ += o.pos[2]; count++;
    }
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
      if (o.jet || o.down || !this.grounded(o)) continue;
      const delta = o.offset[along] - g.offset[along];
      if (delta < 0 || (delta === 0 && o.offset[1 - along] < g.offset[1 - along])) rank++;
    }
    post[along] = start + width * rank / (count - 1);
    return post;
  }

  /** The first one still on its feet chooses the route. The rest follow its actual steps, so a wall
   * that stops the leader doesn't send the others on to the far side of the roof. */
  private patrol(g: Gunner, crew: Gunner[], dt: number) {
    const leader = crew.find((o) => !o.jet && o.down === 0 && !o.pinned && o.reel <= 0 && this.grounded(o));
    if (leader && leader !== g) {
      if (!g.goal && (g.wait -= dt) > 0) return;
      const [x, z] = this.onRoof(g, leader.pos[0] + g.offset[0] - leader.offset[0], leader.pos[2] + g.offset[1] - leader.offset[1]);
      const gap = Math.hypot(x - g.pos[0], z - g.pos[2]);
      if (g.goal || gap > 1) {
        g.goal = [x, z]; g.speed = gap > PATROL_RADIUS ? RUN : WALK;
        g.wait = 0.2;
      }
      return;
    }
    if (g.goal && g.speed === RUN) g.speed = WALK;
    if (!g.goal && (g.wait -= dt) <= 0) {
      const b = g.block, inset = crew.length > 1 ? EDGE + PATROL_RADIUS : EDGE;
      const point = (i: number) => (b.min[i] + b.max[i]) / 2 + (this.rnd() - 0.5) * Math.max(0, b.max[i] - b.min[i] - 2 * inset);
      g.goal = [point(0), point(2)];
      g.speed = WALK; g.wait = 2 + this.rnd() * 5;
    }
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
        g.pos = [x, g.pos[1], z];
        g.yaw = Math.atan2(vx, vz);
        return true;
      }
    }
    return false;
  }

  /** A step toward its place, passing round a crewmate if their paths cross. */
  private move(g: Gunner, crew: Gunner[], dt: number) {
    if (!g.goal) { g.speed = 0; return; }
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
      ux = -side * oz / d; uz = side * ox / d;
      [x, z] = this.onRoof(g, g.pos[0] + ux * go, g.pos[2] + uz * go);
      if (Math.hypot(x - g.pos[0], z - g.pos[2]) < go * 0.99) {
        ux = -ux; uz = -uz;
        [x, z] = this.onRoof(g, g.pos[0] + ux * go, g.pos[2] + uz * go);
      }
      break;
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
   * step of confirmed contact so a turn behind cover stays hidden. */
  private observe(g: Gunner, m: Vec3, target: Target, d: number, dt: number) {
    // She rises into the elbow. Keep the approach quiet through contact,
    // but check the guard's facing every tick in case the patrol turns.
    const quiet = target.mode === 'ground' && (target.crouch || target.sneakAttack);
    if (d > GUNNER_RANGE || g.reel > 0 || (quiet && inBlindSpot(g, target.pos))) {
      g.sees = false;
    } else {
      const close = d <= INSTANT_RANGE;
      // A low silhouette builds suspicion at half speed. A clear view up
      // close or a robot that already recognises her still overrides it.
      const visibility = 1 - 0.5 * (target.crouch ?? 0);
      const next = close || g.hostile ? 1 : g.detection + visibility * dt / detectionTime(d);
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
    if (seen.lostFor === 0) {
      g.goal = this.edgePost(g, crew, seen.pos);
      g.speed = RUN;
    }
    seen.lostFor += dt;
    if (seen.lostFor >= (seen.confirmed ? SEARCH_TIME : FORGET_TIME)) {
      forget(g);
      return;
    }
    if (g.goal) return;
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
    // Stagger the sweep so the whole crew doesn't look the same way at once.
    const phase = Math.atan2(g.offset[0], g.offset[1]);
    const sweep = Math.sin(seen.lostFor * 2 + phase) * Math.PI / 3;
    turnTowards(g, seen.scanYaw + sweep, Math.PI * dt);
  }

  private moveOnRoof(g: Gunner, target: Target, dt: number) {
    const crew = this.crews.get(g.block)!;
    const engaged = g.sees && g.hostile;
    // Only direct, confirmed contact can refresh a report. Hearing one
    // gives a destination without changing the listener's own detection.
    const report = !engaged && crew.find(o => !o.jet && o.sees && o.hostile)?.lastSeen;
    if (report) remember(g, report, true);

    if (g.jetpack && !g.pinned && (engaged || report) && target.mode === 'flying' &&
        !target.executing && this.clock >= g.jetReady) {
      const [x, y, z] = g.pos;
      if (this.clearFlight(g.pos, [x, y + 5, z])) {
        g.jet = takeOff(y);
        g.goal = null; g.speed = 0;
        this.airborne.add(g);
        return;
      }
      g.jetReady = this.clock + 0.5;
    }

    // Close on a visible flyer between attacks, leaving time to plant both feet.
    const advance = engaged && Math.abs(g.at[1] - g.pos[1]) >= 4 && !g.burst &&
      (g.missile || g.cool > (g.kind === 'rocket' ? LOCK_TIME : AIM_TIME));
    if (g.pinned) {
      g.yaw = Math.atan2(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]);
    } else if (report || advance) {
      g.goal = this.edgePost(g, crew, g.at);
      g.speed = RUN;
    } else if (g.sees && !g.hostile) {
      // Turn to investigate more quickly as suspicion builds, without taking aim.
      g.goal = null;
      turnTowards(g, Math.atan2(g.at[0] - g.pos[0], g.at[2] - g.pos[2]), Math.PI * g.detection * dt);
    } else if (engaged) {
      g.goal = null;
      const here = Math.hypot(target.pos[0] - g.pos[0], target.pos[2] - g.pos[2]) < 5 && Math.abs(target.pos[1] - g.pos[1]) < 4;
      if (here && g.burst === 0) {
        const ax = g.pos[0] - target.pos[0], az = g.pos[2] - target.pos[2], al = Math.hypot(ax, az) || 1;
        const [x, z] = this.onRoof(g, target.pos[0] + (ax / al) * 6, target.pos[2] + (az / al) * 6);
        if (Math.hypot(x - g.pos[0], z - g.pos[2]) > 0.5) { g.goal = [x, z]; g.speed = BACK_OFF; }
      }
    } else if (g.lastSeen) {
      this.search(g, crew, g.lastSeen, dt);
    } else {
      this.patrol(g, crew, dt);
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
      if (g.lastSeen && !g.sees) {
        g.lastSeen.lostFor += dt;
        if (g.lastSeen.lostFor >= FORGET_TIME) forget(g);
      }
      // Keep looking all the way home. A fresh sighting interrupts even the final descent.
      if (jet.phase === 'return' || jet.phase === 'land') {
        if (g.sees) jet.phase = 'chase';
      } else if (!g.lastSeen) jet.phase = 'return';
    }
    if (flyJet(g, jet, dt, this.clearFlight)) {
      this.endFlight(g);
      g.jetReady = this.clock + JET_REST;
      g.wait = 0.6;
    } else if (!g.sees && Math.hypot(jet.vel[0], jet.vel[2]) > 0.5) {
      turnTowards(g, Math.atan2(jet.vel[0], jet.vel[2]), Math.PI * dt);
    }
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
    this.clock += dt;
    // Off-grid crews stop ticking, so clear their memory before they go to sleep.
    const cell = key(Math.floor(target.pos[0] / CELL), Math.floor(target.pos[2] / CELL));
    if (cell !== this.awakeCell) {
      const awake = this.near(target.pos[0], target.pos[2]);
      for (const g of this.awake) if ((g.detection || g.lastSeen) && !awake.includes(g)) forget(g);
      this.awake = awake;
      this.awakeCell = cell;
    }
    // Let the whole crew look before anyone moves, including the last robot in the cell.
    const ready: Gunner[] = [];
    for (const g of this.awake) {
      const crew = this.crews.get(g.block)!;
      g.cool = Math.max(0, g.cool - dt);
      g.since += dt;
      if (g.down === Infinity) continue;
      // Where the buildings' own walls are what's solid, it's on top of its building: put there once the walls are
      // in the physics (the highest place on it with level footing), and its feet kept on what's under them after.
      if (!g.jet && this.world.solid) {
        const solid = this.world.solid;
        if (!this.topped.has(g)) {
          this.seat(g, crew, solid);
          if (!this.topped.has(g)) continue;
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
    for (const g of ready) {
      if (!g.jet) this.moveOnRoof(g, target, dt);
      if (g.jet) this.fly(g, g.jet, dt);
      if (!fair) continue;
      const engaged = g.sees && g.hostile;
      // A jetpack stabilises the soldier in flight. Roof guards must stop first.
      const steady = engaged && !g.goal;
      if (!engaged) g.burst = 0;
      if (!steady && g.burst === 0) { g.aim = Math.max(0, g.aim - dt * (engaged ? 0.5 : 2)); continue; }
      const m = this.muzzle(g), to = sub(target.pos, m), d = len(to);
      g.yaw = Math.atan2(to[0], to[2]);
      // A launcher: the lock, then one missile (and none again while that one's still in the air).
      if (g.kind === 'rocket') {
        if (g.missile) { g.aim = Math.max(0, g.aim - dt * 2); continue; }
        g.aim = Math.min(1, g.aim + dt / LOCK_TIME);
        if (g.aim >= 1 && g.cool <= 0) this.launch(g, target);
        continue;
      }
      if (g.burst === 0) {
        g.aim = Math.min(1, g.aim + dt / AIM_TIME);
        if (g.aim >= 1 && g.cool <= 0) { g.burst = BURST; g.gap = 0; g.meant = this.rnd() < HIT_CHANCE * (1 - 0.5 * Math.min(1, d / SIGHTED)); }
      }
      if (g.burst > 0 && (g.gap -= dt) <= 0) {
        // Each bolt at where she'll be when it gets there, if she holds her course (and a touch off, as a burst is).
        // (From far off, less surely: her speed misjudged, and the scatter wider.)
        const judged = 1 + (this.rnd() - 0.5) * 2 * MISLEAD * Math.min(1, d / SIGHTED);
        const at = sub(this.aimAt(target), m);
        let t = d / BOLT_SPEED, lead: Vec3 = at;
        for (let i = 0; i < 3; i++) {
          lead = [at[0] + target.vel[0] * judged * t, at[1] + target.vel[1] * judged * t, at[2] + target.vel[2] * judged * t];
          t = len(lead) / BOLT_SPEED;
        }
        const l = len(lead) || 1, off = SPREAD * (1 + l / FAR) * l;
        let aim: Vec3 = [lead[0] + (this.rnd() - 0.5) * 2 * off, lead[1] + (this.rnd() - 0.5) * 2 * off, lead[2] + (this.rnd() - 0.5) * 2 * off];
        // (Meant to miss: wide of her by MISS_BY, across the line to her, round it at random.)
        if (!g.meant || BURST - g.burst < WALK_IN) {
          const u: Vec3 = [lead[0] / l, lead[1] / l, lead[2] / l];
          let sx = -u[2], sy = 0, sz = u[0];
          const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
          // (Across: her side, and up out of the line, the third of the three.)
          const ux = u[1] * sz - u[2] * sy, uy = u[2] * sx - u[0] * sz, uz = u[0] * sy - u[1] * sx;
          const a = this.rnd() * Math.PI * 2, by = MISS_BY[0] + this.rnd() * (MISS_BY[1] - MISS_BY[0]);
          aim = [aim[0] + (sx * Math.cos(a) + ux * Math.sin(a)) * by, aim[1] + (sy * Math.cos(a) + uy * Math.sin(a)) * by, aim[2] + (sz * Math.cos(a) + uz * Math.sin(a)) * by];
        }
        const al = len(aim) || 1;
        this.bolts.push({ pos: m, vel: [(aim[0] / al) * BOLT_SPEED, (aim[1] / al) * BOLT_SPEED, (aim[2] / al) * BOLT_SPEED], life: BOLT_LIFE });
        this.shots.push(m);
        this.fired++;
        g.since = 0; g.gap = BURST_GAP;
        if (--g.burst === 0) { g.cool = g.jet ? JET_RELOAD : RELOAD; g.aim = 0.3; }
      }
    }
    // The bolts: straight on, until they find her, hit something or fade.
    let hit: Vec3 | null = null;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i], from = b.pos;
      const next: Vec3 = [from[0] + b.vel[0] * dt, from[1] + b.vel[1] * dt, from[2] + b.vel[2] * dt];
      b.life -= dt;
      let gone = b.life <= 0;
      if (fair && !hit) {
        // (How near her it passes this step: she moves too.)
        const rel = sub(from, target.pos), rv: Vec3 = [b.vel[0] - target.vel[0], b.vel[1] - target.vel[1], b.vel[2] - target.vel[2]];
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(dt, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < hitRadius) { hit = [...b.vel]; this.hits++; gone = true; }
      }
      if (!gone && this.stopBolt(from, next)) gone = true;
      b.pos = next;
      if (gone) this.bolts.splice(i, 1);
    }
    this.flyMissiles(target, fair, dt);
    return hit;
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
  private launch(g: Gunner, target: Target) {
    const m = this.muzzle(g), from: Vec3 = [m[0], m[1] + 0.25, m[2]];
    const to = sub(this.aimAt(target), from), l = len(to) || 1;
    let dir: Vec3 = [to[0] / l, Math.max(to[1] / l, 0.3), to[2] / l];
    const dl = len(dir); dir = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
    g.missile = { pos: from, vel: [dir[0] * MISSILE_LAUNCH, dir[1] * MISSILE_LAUNCH, dir[2] * MISSILE_LAUNCH], turn: [0, 0, 0], age: 0, owner: g };
    this.missiles.push(g.missile);
    this.launches.push(from);
    this.launched++;
    g.since = 0; g.aim = 0; g.cool = MISSILE_RELOAD;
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
      const tracking = m.age < MISSILE_TRACK_TIME;
      const pace = tracking ? Math.min(MISSILE_FASTEST, Math.max(MISSILE_SLOWEST, len(target.vel) * MISSILE_PACE)) : sl;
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
        const wl = len(w), most = speed / MISSILE_RADIUS;
        if (wl > most) w = [(w[0] / wl) * most, (w[1] / wl) * most, (w[2] / wl) * most];
        m.turn = w;
      }
      // Keep tracing the same arc when tracking stops updating the turn.
      const w = m.turn, rate = len(w), a = rate * dt;
      if (a > 1e-9) {
        const k = [w[0] / rate, w[1] / rate, w[2] / rate], c = Math.cos(a), sn = Math.sin(a);
        const x: Vec3 = [k[1] * dir[2] - k[2] * dir[1], k[2] * dir[0] - k[0] * dir[2], k[0] * dir[1] - k[1] * dir[0]];
        dir = [dir[0] * c + x[0] * sn, dir[1] * c + x[1] * sn, dir[2] * c + x[2] * sn];
        const dl = len(dir) || 1; dir = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
      }
      m.vel = [dir[0] * speed, dir[1] * speed, dir[2] * speed];
      const from = m.pos, next: Vec3 = [from[0] + m.vel[0] * dt, from[1] + m.vel[1] * dt, from[2] + m.vel[2] * dt];
      let at: Vec3 | null = null, direct = false;
      if (fair) {
        // (How near her it passes this step, as a bolt.)
        const rel = sub(from, target.pos), rv = sub(m.vel, target.vel);
        const vv = rv[0] * rv[0] + rv[1] * rv[1] + rv[2] * rv[2];
        const t = Math.max(0, Math.min(dt, vv > 1e-9 ? -(rel[0] * rv[0] + rel[1] * rv[1] + rel[2] * rv[2]) / vv : 0));
        const radius = target.executing ? EXECUTE_HIT_RADIUS : MISSILE_HIT;
        if (len([rel[0] + rv[0] * t, rel[1] + rv[1] * t, rel[2] + rv[2] * t]) < radius) { at = [from[0] + m.vel[0] * t, from[1] + m.vel[1] * t, from[2] + m.vel[2] * t]; direct = true; }
      }
      if (!at && blocked(this.world, from, next)) {
        // (Where it met the surface: the step halved down to a few centimetres.)
        let lo = 0, hi = 1;
        for (let k = 0; k < 6; k++) { const mid = (lo + hi) / 2; if (blocked(this.world, from, [from[0] + (next[0] - from[0]) * mid, from[1] + (next[1] - from[1]) * mid, from[2] + (next[2] - from[2]) * mid])) hi = mid; else lo = mid; }
        at = [from[0] + (next[0] - from[0]) * lo, from[1] + (next[1] - from[1]) * lo, from[2] + (next[2] - from[2]) * lo];
      }
      if (!at && m.age > MISSILE_FUEL) at = next;
      m.pos = next;
      if (!at) continue;
      this.missiles.splice(i, 1);
      if (m.owner.missile === m) { m.owner.missile = null; m.owner.cool = MISSILE_RELOAD; }
      // (Drawn a little back the way it came: off the face it hit, not half buried in it.)
      if (!direct) { const l = len(m.vel) || 1; at = [at[0] - (m.vel[0] / l) * 0.8, at[1] - (m.vel[1] / l) * 0.8, at[2] - (m.vel[2] / l) * 0.8]; }
      this.blasts.push(this.blast(at, direct, m.vel, target, fair));
    }
  }

  /** What a missile going off at `at` does to her: all of MISSILE_COST on her, less the further off out to BLAST_RADIUS, and a shove away from it (a wall between them shields her). */
  private blast(at: Vec3, direct: boolean, vel: Vec3, target: Target, fair: boolean): Blast {
    const away = sub(target.pos, at), d = len(away);
    if (!fair || (!direct && (d >= BLAST_RADIUS || blocked(this.world, at, target.pos)))) return { pos: at, direct, hurt: 0, push: [0, 0, 0] };
    const near = direct ? 1 : 1 - d / BLAST_RADIUS;
    const dir: Vec3 = direct || d < 0.3 ? (() => { const l = len(vel) || 1; return [vel[0] / l, vel[1] / l, vel[2] / l] as Vec3; })() : [away[0] / d, away[1] / d, away[2] / d];
    const shove = 4 + 8 * near;
    return { pos: at, direct, hurt: direct ? MISSILE_COST : BLAST_COST * near * near, push: [dir[0] * shove, dir[1] * shove + 2 * near, dir[2] * shove] };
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
    const [x, z] = this.onRoof(g, px + dx, pz + dz);
    // A spot on the actual building can already be outside the patrol inset.
    // Never let clamping to that inset pull the soldier back toward the hit.
    if (Math.hypot(x - px, z - pz) > Math.hypot(dx, dz) + 1e-6) return;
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
  pin(g: Gunner) { g.pinned = true; g.knockback = null; g.goal = null; g.speed = 0; g.look = 0; }
  unpin(g: Gunner) { g.pinned = false; }

  /** Down for good. GunnerBodies starts the ragdoll from the last drawn pose. */
  kill(g: Gunner, from: Vec3, launch = 0, blow: Blow = launch ? 'kick' : 'punch') {
    if (g.down === Infinity) return;
    forget(g);
    if (g.jet) this.endFlight(g);
    g.pinned = false; g.hp = 0; g.reel = 0; g.down = Infinity; g.goal = null; g.speed = 0;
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
    g.reel = REEL; g.aim = 0; g.burst = 0; g.goal = null; g.speed = 0;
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
