/**
 * The spider tank: a six-legged tank with a turret, that walks on walls. It goes over whatever is solid, whichever
 * way that faces: across a roof, over its edge and down the wall, round the wall's corner, up onto a block that
 * stands on the roof. It has no navigation grid. It feels its way with a handful of rays, as a climber does
 * (wallClimb.ts), and it has no idea of "down" but the face it's standing on.
 *
 * How it stands. `centre` is the middle of its hips, RIDE over the face under it; `up` is that face's normal and
 * `fwd` the way it's headed along the face. Its six feet are places in the world, each on whatever face it found
 * to stand on (`Foot`). spiderView.ts solves each leg from its hip to its foot.
 *
 * How it gets from one face to the next (`Crossing`). Two faces meet in a line, the fold. Its hips don't snap
 * from one face's frame to the other's: they're carried round the fold on an arc, and its body turns with them.
 *
 *   over an edge (roof to wall, wall round a corner): the hips are swung on an arc of radius TURN_OVER about a
 *     line inside the corner, which is wide enough that it begins to tip as its front hips come to the edge and
 *     is square on the next face as its rear ones leave it. (Swung round the edge itself, its front hips would be
 *     out over the edge before it tipped, and its rear ones left hanging out behind after, with nothing in reach
 *     of either pair.)
 *   into a corner (floor to wall): the hips are swung on a fillet of radius TURN_IN whose middle is that far
 *     again out from both faces, which is wide enough that the muzzle clears the wall as the nose comes up.
 *
 * The body starts to tip a little before the arc and finishes a little after it (LEAD), so it's never turning
 * at one moment and not the next (`pose`). All the while its feet go on doing what they always do: a foot that's fallen
 * behind where it belongs is picked up, swung to the nearest footing under where it belongs now, and set down.
 * Near a fold that footing is on the next face, so the leading feet reach over the edge (or up the wall) and
 * take hold before the body follows, and the trailing ones let go of the old face last. That is the whole of
 * its animation for getting between faces: the hips' arc, and feet that find their own footing.
 *
 * Its feet step as two tripods (front and back on one side with the middle on the other), one tripod at a time
 * and only while the other is planted, so three feet are always down.
 *
 * As an enemy: its turret follows her and its cannon fires one shell at a time, fast and nearly flat, fused to
 * go off where she'll be. Close to, it rears and stabs with its forelegs. It has two places to be hurt. The
 * turret can be knocked out, which silences the cannon; the hull is what destroys it, and a wreck on a wall
 * lets go and falls. It hears the crews' radio and puts its own sightings on it, and its shells fly with the
 * grenadiers' (npcs.ts), so they hit, sound and draw the same way.
 */
import { BLAST_LETHAL, BLAST_RADIUS, GUNNER_RANGE, SHELL_BLAST, SHELL_GRAVITY, blocked, noticeRate, type Gunners, type Target } from './npcs';
import { SPACING, SurfaceNav, type Climber } from './spiderNav';
import type { Block, Vec3, World } from './world';

// --- Its measure (m), from the model (scripts/bake-spider.py). In its own frame +z is ahead, +y up and +x its left.
/** How high its hips ride over the face it stands on. */
export const RIDE = 1.126;
/** Half its hull's breadth and length, and how far its muzzle is from its middle: ahead, and above its hips. */
export const SPIDER_GIRTH = 1.11, SPIDER_LENGTH = 1.4, MUZZLE_AHEAD = 2.78, MUZZLE_OVER = 1.33;
/** How near (m, middle to middle) one will walk to another on its building: about where their feet would meet. And how far on round a fold (m) it looks for one before setting out over it: past the turn, onto the face beyond. */
export const SPIDER_APART = 4.6;
const CROSS_OUT = 4;
/** Its legs in order: left and right of the front, the middle and the rear pair. */
export const LEGS = ['LF', 'RF', 'LM', 'RM', 'LR', 'RR'] as const;
/** Each hip (x, z) at the height of its middle, and where each foot rests on the face under it (x, z). */
export const HIPS: readonly [number, number][] = [[0.762, 0.84], [-0.762, 0.84], [1.092, 0], [-1.092, 0], [0.777, -0.858], [-0.777, -0.858]];
/**
 * The radius (m) of the arc its hips are swung on over a square edge it meets squarely: RIDE and as far again as
 * its front hips are ahead of its middle, so that it begins to tip as they come to the edge. (Met on a slant, or
 * where the faces aren't square, the arc is whatever has it tipping as the first of its front hips gets there:
 * see `swing`.) And how near the edge its hips may come on any such arc, for its belly to clear it.
 */
export const TURN_OVER = RIDE + HIPS[0][1], OVER_CLEAR = 0.55;
export const FEET: readonly [number, number][] = [[1.79, 1.68], [-1.79, 1.68], [2.42, 0], [-2.42, 0], [1.76, -1.75], [-1.76, -1.75]];
/** A leg's lengths: hip to knee, knee to ankle, and the claw from the ankle down to its point. */
export const LEG = { femur: 0.784, tibia: 1.254, claw: 0.431 };
/** How far from its hip a foot can be set down, and how near. */
export const LEG_REACH = LEG.femur + LEG.tibia + 0.6 * LEG.claw, LEG_NEAR = 0.8;
/** How far off the face (m) a foot with nothing to stand on is held. */
const HELD = 0.3;
/** How far (rad) a leg swings at the hip, either way from where it rests, in its stride; and as far as the hip goes at all. */
export const LEG_SWING = 1.25, LEG_SWING_MAX = 1.35;
/** How near the end of what its leg can do a planted foot can be before the tank slows for it, and where it has all but stopped. */
const STRAIN: [number, number] = [0.93, 1.02];
/** The two tripods its feet step as. */
export const TRIPODS: readonly (readonly number[])[] = [[0, 3, 4], [1, 2, 5]];
/** The turret's ring (y over the hips, z), the gun's trunnion from the ring (y, z), and the muzzle from the trunnion (y, z). */
const RING: [number, number] = [0.993, -0.325], TRUNNION: [number, number] = [0.299, 0.962], BORE: [number, number] = [0.037, 2.144];
const EYE = 1.75;

// --- How it moves.
/** On its rounds, after her, and getting from one face to the next (m/s); how quickly it gathers and loses speed (m/s2). */
export const WALK = 1.5, RUN = 3.2, CROSS = 1.25, ACCEL = 5;
/** Two faces more than this far (rad) off each other meet in a fold; less, and it's one floor that leans. */
export const FOLD = 0.2;
/**
 * The radius it turns up into a corner on. Wide enough that nothing of it meets the wall it's turning up: the
 * muzzle is the furthest thing from the fillet's middle, and stays MUZZLE_CLEAR inside the fillet's own reach.
 */
const MUZZLE_CLEAR = 0.15;
export const TURN_IN = (MUZZLE_AHEAD ** 2 + MUZZLE_OVER ** 2 - (RIDE - MUZZLE_CLEAR) ** 2) / (2 * (RIDE - MUZZLE_CLEAR + MUZZLE_OVER));
/** The tightest it will turn up a corner it's come too near for that. */
const TIGHT = 0.45;
/** How far before a fold its body begins to tip, and how far past it finishes (m). */
export const LEAD = 0.7;
/** How squarely (cosine) it has to be headed at a fold to cross it. */
const SQUARE = 0.5;
/** Its way closed, how many ways round it feels for an open one, how far along each (m), how far open is open enough to take, and how far is somewhere to go. */
const WAYS = 12, FEEL_WAY = 5, WAY_ENOUGH = 1.8, PENNED = 3.5;
/** How far ahead it feels for a wall, and for the floor ending; how far below the floor it looks for the face round an edge; the step it takes in its stride (m). */
const WHISKER = (RIDE + TURN_IN) * 1.7, AHEAD = 0.9, DROP = 0.5, STEP = 0.8;
/**
 * How far ahead it looks for an edge to go over: far enough to begin to tip LEAD before the first of its front
 * hips is at the edge, however much on the slant it's coming at it; and nearer, for an edge with more floor past it.
 */
const BROW_FAR = (Math.hypot(...HIPS[0]) + LEAD + 0.1) / SQUARE, BROWS = [0.45 * BROW_FAR, 0.72 * BROW_FAR, BROW_FAR];
/** How far to each side its hull wants clear. */
const CLEAR = SPIDER_GIRTH + 0.35;
/** Open air: this far (m) with nothing in the way. */
const OPEN = 25;
/** How far (m) from where it was posted it wanders, and its rounds: how far it goes, how long it stops. */
const LEASH = 15, ROUND: [number, number] = [5, 9], PAUSE: [number, number] = [1.5, 4];

// --- Its map (spiderNav.ts).
/** How far round its building the map reaches (m): out past its sides, down its walls from the roof, and up over the roof. */
const MAP_OUT = 6, MAP_DOWN = 40, MAP_UP = 24;
/** Rays a step for building maps, across all of them; how long (s) a building has to be left alone after it changes before its map is made again. */
const MAP_RAYS = 250, MAP_QUIET = 1;
/** How near (m) a place on its route it has to come to have got there, and how long (s) it can be held up on the way before it gives that place up and thinks again. */
const ARRIVE = 0.9, STUCK = 1.5;
/** After her: the furthest (s) it will go to get a shot, how near (m) it's content to come, and how many places it looks from for a sight of her. */
const HUNT_FAR = 40, STANDOFF = 30, LOOKS = 1500;
/** A round goes somewhere it can get to within this many seconds. */
const ROUND_FAR = 14;
/**
 * Shells it fires from one place before it moves on to another it can fire from (firing as it goes), how far on
 * that is at least (m), and how far (s) it will go for it.
 */
const SHIFT_AFTER = 2, SHIFT_APART = 7, SHIFT_FAR = 9;
/** How long (s) it keeps out of her sight once it's badly hurt, and how far (s) it will go for that. */
const COVER = 6, COVER_FAR = 20;
/**
 * Lost her: having got where it was going and not seeing her, it waits this long (s) and goes to look for her,
 * from the place on its map that sees the most of where she might have got to (worth so many seconds' walk a mark
 * seen), and so on. Where she might be: marks where she was and on a ring about it that widens with the time since
 * (m, m/s, m). It doesn't look again from near the last few places it looked from, and of all the looking it does
 * in one go, so many lines are drawn.
 */
const LOOK_HOLD = 2.5, LOOK_WORTH = 3, LOOK_KEEP = 4, LOOK_RAYS = 400;
const LOOK_NEAR = 8, LOOK_SPREAD = 6, LOOK_FAR = 70;
function lookMarks(her: Vec3, age: number): Vec3[] {
  const r = Math.min(LOOK_FAR, LOOK_NEAR + LOOK_SPREAD * age), marks: Vec3[] = [[...her], [her[0], her[1] + r / 2, her[2]]];
  for (let k = 0; k < 6; k++) marks.push([her[0] + r * Math.cos(k * Math.PI / 3), her[1], her[2] + r * Math.sin(k * Math.PI / 3)]);
  return marks;
}
/** What its map needs to know of it. */
const CLIMBER: Climber = { ride: RIDE, step: STEP, fold: FOLD, open: OPEN, speed: RUN, cross: CROSS };

// --- How it steps.
/** A foot this far (m) from where it belongs is stepped; standing still, this far, once it has stood REST seconds. */
export const STEP_AT = 0.46, SQUARE_AT = 0.16, REST = 0.35;
/** How far ahead of where it belongs a foot is set down (m): a little less than how far behind it's picked up. */
const STRIDE_AHEAD = 0.38;
/** How long after one foot of a tripod leaves the ground the next does, as a share of the time a step takes: front, then middle, then rear. */
const RIPPLE = 0.12;
/** Seconds a step takes at a walk and at a run, how high a foot is lifted, and how far below its own level a foot will reach. */
const STEP_TIME: [number, number] = [0.3, 0.16], LIFT = 0.34, SINK = 0.95;
/** Feeling for a footing round where a foot belongs: the ways it's felt for (across and ahead, each with straight down), and how far (m). */
const FEEL: readonly [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5]], FEEL_FAR = 2;

// --- As an enemy.
export const PARTS = ['turret', 'hull'] as const;
export type PartName = typeof PARTS[number];
export const PART_HP: Record<PartName, number> = { turret: 5, hull: 8 };
/** Seconds it reels when a part goes. */
export const STAGGER = 1.0;
/** Each part's box about its hips: centre and half-size. The turret's turns with the turret, about its ring. */
export const BOXES: Record<PartName, { at: Vec3; half: Vec3 }> = {
  turret: { at: [0, 1.43, -0.41], half: [0.68, 0.44, 0.9] },
  hull: { at: [0, 0.385, -0.145], half: [SPIDER_GIRTH, 0.61, 1.26] },
};
/**
 * The cannon: seconds to lay it on her and to reload, the shell's speed (m/s), how near is too near to fire, how
 * far it reaches, and how fast the turret traverses and the gun elevates (rad/s), between which angles.
 */
export const CANNON = { lock: 1.4, reload: 3.6, speed: 78, safe: 9, range: 190, traverse: 1.3, elevate: 0.9 };
export const PITCH: [number, number] = [-0.3, 1.05];
/** The stab: how near she has to be on foot, the wind-up (s), its reach, what it costs her and the rest after. */
export const STAB = { range: 3.9, windup: 0.55, reach: 4.6, cost: 0.4, rest: 2.2 };
/** Seconds it keeps after her on the last word of where she was. */
export const REMEMBER = 25;
/** One on every so many staffed roofs. */
export const SPIDER_EVERY = 5;
const GRAVITY = 18;

export type Probe = (from: Vec3, dir: Vec3, reach: number) => { point: Vec3; normal: Vec3 } | null;
/** How it stands: where its hips' middle is, which way is up for it, and which way it's headed. */
export type Pose = Pick<Spider, 'centre' | 'up' | 'fwd'>;
export interface Part { hp: number; /** Seconds since it was last hit. */ struck: number }
/**
 * A foot: where it is now and the face it's on there, and while it's stepping (`step` 0..1 over `time` seconds)
 * where it left and where it's going. `grip`: whether it found anything to stand on. `want`: the footing under
 * where it belongs, as last looked for.
 */
export interface Foot {
  at: Vec3; normal: Vec3; grip: boolean;
  from: Vec3; fromNormal: Vec3; to: Vec3; toNormal: Vec3; step: number | null; time: number; lift: number;
  /** Where it belongs now, and whether there's anything there to stand on. */
  want: Vec3; found: boolean;
}
/**
 * Getting from one face to the next, round the line they meet in. `from` is the point on the first face under
 * its hips as it began, `up0` that face's normal, `to` the next one's. `e` runs along the fold, `g` across it
 * the way it's going and `tilt` the way its upright tips; it's headed `cos` across and `sin` along. `theta` is
 * how far the faces are off each other, `start` how far across before its hips begin their arc, `radius` the
 * arc's, `lead` how far before that its body begins to tip, and `s` how far it has come.
 */
export interface Crossing {
  from: Vec3; up0: Vec3; to: Vec3; e: Vec3; g: Vec3; tilt: Vec3; convex: boolean;
  cos: number; sin: number; theta: number; start: number; radius: number; lead: number; s: number;
}
export interface Spider {
  block: Block;
  /** Not `placed` until there's something solid to stand it on. */
  placed: boolean;
  centre: Vec3; up: Vec3; fwd: Vec3;
  home: { centre: Vec3; up: Vec3; fwd: Vec3 };
  /** How fast it's going, how fast it means to be, and how fast it's turning. */
  speed: number; pace: number; spin: number; walked: number; moving: boolean; rested: number;
  cross: Crossing | null;
  /** How many folds it has crossed. */
  crossed: number;
  feet: Foot[]; tripod: number; looked: number;
  /** Seconds all six feet have been down. */
  stood: number;
  /** The turret's turn off the way it's headed, and how far the gun is raised. */
  turret: number; pitch: number;
  parts: Record<PartName, Part>;
  detection: number; hostile: boolean; sees: boolean;
  at: Vec3; lastSeen: { pos: Vec3; age: number } | null;
  /** The way it means to go along its face (null: nowhere), whether in a hurry, and a way to turn to without going. */
  want: Vec3 | null; hurry: boolean; face: Vec3 | null;
  /** Its round: the way it set off, how far is left of it, and how long it has yet to stand. */
  heading: Vec3; stride: number; wait: number;
  /** Whether its way was closed last step, and a way round it's trying, for how long. */
  blocked: boolean; detour: { dir: Vec3; left: number } | null;
  /** The way it's taking over its building by its map (null: none), and when (s) it may next look for one. */
  route: SpiderRoute | null; replan: number;
  /** Its round was chosen by feel, with no map to go by yet: it's given up for one by the map as soon as there is one. */
  blind: boolean;
  /** Seconds left keeping out of her sight; whether it has done that for its hull already; and shells fired from where it is. */
  cover: number; hurt: boolean; shells: number;
  /** Where it has looked for her from since it last saw her, latest last. */
  searched: Vec3[];
  /** The cannon: how far laid on her (0..1), the reload, and seconds since it fired. */
  cannon: { aim: number; cool: number; since: number };
  /** Seconds into a stab (null: none), and until the next. */
  stab: number | null; stabCool: number;
  stagger: number;
  /** Destroyed, and for how long. Falling: how fast. */
  down: boolean; wrecked: number; fall: Vec3 | null;
  /** Where it's coming to rest, having fallen onto something: it's eased there, not put there. */
  settle: { centre: Vec3; up: Vec3 } | null;
  /** Seconds with nothing under it. */
  adrift: number;
  retry: number;
}
/**
 * A way over its building: the places on its map (`nodes`) it's making for in turn, the one it's making for now
 * (`at`), and what for: after her (`goal` is where she was), on to another place to fire from, out of her sight,
 * to look for her, or on its round. `stuck`: how long it's been held up
 * on the way to this place. `crossed` and `landed`: the folds it had crossed as it last looked, and how far it had
 * walked when it last came over one.
 */
export interface SpiderRoute { nav: SurfaceNav; nodes: number[]; at: number; kind: 'hunt' | 'shift' | 'cover' | 'look' | 'round'; goal: Vec3; stuck: number; crossed: number; landed: number;
  /** When it got there (Infinity: not yet). */
  ended: number }
/** A part hit or broken (`broke`). `final`: the tank went with it. */
export interface SpiderHit { spider: Spider; part: PartName; at: Vec3; broke: boolean; deflected: boolean; final: boolean }
export interface Stab { at: Vec3; hurt: number; push: Vec3 }
/** A tank asked for by name: on this building, on the face nearest `pos` that faces `up`, headed `fwd` (as near as the face allows). */
export interface SpiderSpot { block: Block; pos: Vec3; up: Vec3; fwd?: Vec3 }

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const smooth = (t: number) => t * t * (3 - 2 * t);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** A vector with what it has along a normal taken out: what's left lies in the face. */
const along = (v: Vec3, n: Vec3): Vec3 => sub(v, mul(n, dot(v, n)));
/** A vector turned about a unit axis. */
const turned = (v: Vec3, axis: Vec3, angle: number): Vec3 => {
  const c = Math.cos(angle), s = Math.sin(angle), k = dot(axis, v) * (1 - c), x = cross(axis, v);
  return [v[0] * c + x[0] * s + axis[0] * k, v[1] * c + x[1] * s + axis[1] * k, v[2] * c + x[2] * s + axis[2] * k];
};
const angle = (a: Vec3, b: Vec3) => Math.acos(clamp(dot(a, b), -1, 1));
const Y: Vec3 = [0, 1, 0];

/** Its left, in the world. */
export const leftOf = (s: Pick<Spider, 'up' | 'fwd'>): Vec3 => cross(s.up, s.fwd);
/** A place given in its own frame (x left, y over its hips, z ahead), in the world. */
export function inWorld(s: Pick<Spider, 'centre' | 'up' | 'fwd'>, x: number, y: number, z: number): Vec3 {
  const l = leftOf(s);
  return [s.centre[0] + l[0] * x + s.up[0] * y + s.fwd[0] * z, s.centre[1] + l[1] * x + s.up[1] * y + s.fwd[1] * z, s.centre[2] + l[2] * x + s.up[2] * y + s.fwd[2] * z];
}
/** A direction in the world, in its own frame. */
const inBody = (s: Pick<Spider, 'up' | 'fwd'>, v: Vec3): Vec3 => [dot(v, leftOf(s)), dot(v, s.up), dot(v, s.fwd)];
/** The way the turret faces, and its trunnion and muzzle, in the world. */
export function gunOf(s: Pick<Spider, 'centre' | 'up' | 'fwd' | 'turret' | 'pitch'>): { ahead: Vec3; bore: Vec3; trunnion: Vec3; muzzle: Vec3 } {
  const ahead = turned(s.fwd, s.up, s.turret), c = Math.cos(s.pitch), p = Math.sin(s.pitch);
  const bore = add(mul(ahead, c), mul(s.up, p)), over = sub(mul(s.up, c), mul(ahead, p));
  const trunnion = add(inWorld(s, 0, RING[0] + TRUNNION[0], RING[1]), mul(ahead, TRUNNION[1]));
  return { ahead, bore, trunnion, muzzle: add(add(trunnion, mul(bore, BORE[1])), mul(over, BORE[0])) };
}
/** A part's centre in the world. */
export function partCentre(s: Spider, part: PartName): Vec3 {
  const [x, y, z] = BOXES[part].at;
  if (part !== 'turret') return inWorld(s, x, y, z);
  return add(inWorld(s, 0, y, RING[1]), mul(turned(s.fwd, s.up, s.turret), z - RING[1]));
}

/**
 * What's solid along a ray, for a world of plain boxes (the tests', and any world without walls of its own). A
 * ray that starts inside a box meets nothing of it, as with the walls.
 */
export function blockProbe(world: World): Probe {
  return (from, dir, reach) => {
    let best = reach, axis = -1;
    for (const b of world.blocks) {
      let t0 = 0, t1 = best, hit = -1, ok = true;
      for (let c = 0; c < 3 && ok; c++) {
        if (Math.abs(dir[c]) < 1e-9) { ok = from[c] >= b.min[c] && from[c] <= b.max[c]; continue; }
        const u = (b.min[c] - from[c]) / dir[c], v = (b.max[c] - from[c]) / dir[c], enter = Math.min(u, v);
        if (enter > t0) { t0 = enter; hit = c; }
        t1 = Math.min(t1, Math.max(u, v));
        ok = t0 <= t1;
      }
      if (ok && hit >= 0 && t0 < best) { best = t0; axis = hit; }
    }
    if (axis < 0) return null;
    const normal: Vec3 = [0, 0, 0];
    normal[axis] = -Math.sign(dir[axis]);
    return { point: [from[0] + dir[0] * best, from[1] + dir[1] * best, from[2] + dir[2] * best], normal };
  };
}

const fresh = (): Record<PartName, Part> => Object.fromEntries(PARTS.map(p => [p, { hp: PART_HP[p], struck: 9 }])) as Record<PartName, Part>;
const middle = (b: Block): Vec3 => [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];

export class Spiders {
  readonly spiders: Spider[] = [];
  /** Parts hit since the last step, for the sparks and the sound of it. */
  readonly hits: SpiderHit[] = [];
  /** Stabs that landed this step. */
  readonly stabs: Stab[] = [];
  /** Feet set down this step: where, for the sound of it. */
  readonly footfalls: Vec3[] = [];
  /** Tanks that came down this step, having fallen: where, and whether it was a wreck that fell. */
  readonly crashes: { at: Vec3; wreck: boolean }[] = [];
  /** Shells fired this step: where from, and which way. */
  readonly shots: { at: Vec3; dir: Vec3 }[] = [];
  destroyed = 0;
  private clock = 0;
  private seed = 4273;
  private rnd = () => (this.seed = (this.seed * 16807) % 2147483647) / 2147483647;
  private spots = new Map<Spider, SpiderSpot>();
  private feel: Probe | null = null;
  private feelFor: unknown;
  /**
   * The maps of the buildings they're on, made as they're first needed. Each building's map in use (`live`), and
   * the one being made to take its place (`next`) once the building has been left alone (`quiet`) after a change.
   */
  readonly maps = new Map<Block, { live: SurfaceNav | null; next: SurfaceNav | null; quiet: number; min: Vec3; max: Vec3 }>();
  /** How its routes have gone, all told: set out on, got to the end of, given up held up on the way, and given up having come out somewhere else. */
  readonly routes = { planned: 0, done: 0, stuck: 0, lost: 0 };
  private mapsFor: unknown;

  /** One on every so many staffed roofs, leaving out those in `avoid` (the mechs'). Or, given `spots`, one at each of exactly those. */
  constructor(readonly crew: Gunners, spots?: readonly SpiderSpot[], every = SPIDER_EVERY, avoid: ReadonlySet<Block> = new Set()) {
    // The soldiers keep their launchers off it, as they do off each other.
    crew.allies.push((at, within) => this.spiders.some(s => this.active(s) && len(sub(s.centre, at)) < within + SPIDER_LENGTH));
    if (spots) {
      for (const spot of spots) this.add(spot);
      return;
    }
    let n = 0;
    for (const [b] of crew.rooftops) {
      if (avoid.has(b)) continue;
      if (n++ % every !== every - 2) continue;
      this.spiders.push(this.make(b));
    }
  }

  /** How many times they've all been taken away: what draws them (spiderView.ts) drops what it built when this changes. */
  cleared = 0;

  /** One more, at a spot of its own (the gallery's spawn buttons). */
  add(spot: SpiderSpot): Spider {
    const s = this.make(spot.block);
    this.spots.set(s, spot);
    this.spiders.push(s);
    return s;
  }

  /** None left. */
  clear() {
    this.spiders.length = 0;
    this.spots.clear();
    this.cleared++;
    this.reset();
  }

  private make(block: Block): Spider {
    const at = middle(block);
    return {
      block, placed: false, centre: [at[0], at[1] + RIDE, at[2]], up: [0, 1, 0], fwd: [0, 0, 1],
      home: { centre: [at[0], at[1] + RIDE, at[2]], up: [0, 1, 0], fwd: [0, 0, 1] },
      speed: 0, pace: 0, spin: 0, walked: 0, moving: false, rested: 9, cross: null, crossed: 0,
      feet: [], tripod: 0, looked: 0, stood: 9, turret: 0, pitch: 0, parts: fresh(),
      detection: 0, hostile: false, sees: false, at: [at[0], at[1] + RIDE, at[2] + 1], lastSeen: null,
      want: null, hurry: false, face: null, heading: [0, 0, 1], stride: 0, wait: 1 + this.rnd() * 2,
      blocked: false, detour: null, route: null, replan: 0, blind: false, cover: 0, hurt: false, shells: 0, searched: [], cannon: { aim: 0, cool: 1.5, since: 9 }, stab: null, stabCool: 0,
      stagger: 0, down: false, wrecked: 0, fall: null, settle: null, adrift: 0, retry: 0,
    };
  }

  reset() {
    this.spiders.forEach((s, i) => {
      const spot = this.spots.get(s);
      this.spiders[i] = Object.assign(s, this.make(s.block));
      if (spot) this.spots.set(s, spot);
    });
    this.hits.length = this.stabs.length = this.shots.length = this.footfalls.length = this.crashes.length = 0;
    this.clock = 0; this.seed = 4273; this.destroyed = 0;
  }

  /** What's solid along a ray, over whatever is solid now. */
  probe(): Probe {
    const world = this.crew.world, solid = world.solid;
    if (this.feel && this.feelFor === (solid ?? world)) return this.feel;
    this.feelFor = solid ?? world;
    return this.feel = solid?.fixedHit ? (from, dir, reach) => solid.fixedHit!(from, dir, reach) : blockProbe(world);
  }

  /** Whether one is on its feet and there to be fought. */
  active(s: Spider) { return s.placed && !s.down; }

  /** Stand one on a face: hips RIDE off it, headed `fwd` as near as the face allows. */
  stand(s: Spider, point: Vec3, normal: Vec3, fwd?: Vec3) {
    const up = unit(normal);
    let ahead = along(fwd ?? Y, up);
    if (len(ahead) < 0.2) ahead = along([0, 0, 1], up);
    if (len(ahead) < 0.2) ahead = along([1, 0, 0], up);
    s.up = up; s.fwd = unit(ahead); s.centre = add(point, mul(up, RIDE));
    s.home = { centre: [...s.centre], up: [...s.up], fwd: [...s.fwd] };
    s.heading = [...s.fwd];
    s.cross = null; s.speed = 0; s.placed = true; s.adrift = 0; s.fall = s.settle = null;
    this.setFeet(s, this.probe());
  }

  /**
   * Whether somewhere it might stand is shut in: with something over it both straight up and straight out from
   * the face it would be on. The buildings are ruins, and a wall that's broken through, or has a doorway in it,
   * turns a corner into the rooms behind as readily as a building's own corner turns onto its next wall. It keeps
   * to where there's open air over it one way or the other, where it can be seen and can see.
   */
  private shut(at: Pose, probe: Probe) {
    return !!probe(at.centre, at.up, OPEN) && (at.up[1] > 0.95 || !!probe(at.centre, Y, OPEN));
  }

  /**
   * A face broad enough round a point to stand it on, and near enough flat: a real wall has ledges and sills, and
   * its feet find their own way over those, but it wants something under all six of them.
   */
  private footing(probe: Probe, from: Vec3, dir: Vec3, reach: number): { point: Vec3; normal: Vec3 } | null {
    const hit = probe(from, dir, reach);
    if (!hit) return null;
    const n = hit.normal, a = unit(Math.abs(n[1]) < 0.9 ? cross(n, Y) : cross(n, [1, 0, 0])), b = cross(n, a);
    for (const [u, v] of [[2, 0], [-2, 0], [0, 2], [0, -2], [1.6, 1.6], [-1.6, 1.6], [1.6, -1.6], [-1.6, -1.6]]) {
      const over = add(add(add(hit.point, mul(n, 1.2)), mul(a, u)), mul(b, v));
      const near = probe(over, mul(n, -1), 2);
      if (!near || dot(near.normal, n) < 0.8 || Math.abs(dot(sub(near.point, hit.point), n)) > 0.5) return null;
    }
    if (this.shut({ centre: add(hit.point, mul(n, RIDE)), up: n, fwd: a }, probe)) return null;
    return hit;
  }

  /** Set it down: where it was asked for, or on a wall of its building a little under the roof, or failing that on the roof. */
  private place(s: Spider, probe: Probe) {
    if (this.clock < s.retry) return;
    s.retry = this.clock + 0.5;
    const solid = this.crew.world.solid;
    if (solid?.roofReady && solid.roofReady(s.block) === false) return;
    const spot = this.spots.get(s);
    if (spot) {
      const up = unit(spot.up), hit = probe(add(spot.pos, mul(up, 3)), mul(up, -1), 6);
      if (hit) this.stand(s, hit.point, hit.normal, spot.fwd);
      return;
    }
    const b = s.block, [cx, top, cz] = middle(b), hx = (b.max[0] - b.min[0]) / 2, hz = (b.max[2] - b.min[2]) / 2;
    // A wall of it, a little under the roof: each side in turn, at a few places along it and a few heights.
    const first = Math.floor(this.rnd() * 4);
    for (let k = 0; k < 4; k++) {
      const side = (first + k) % 4, out: Vec3 = side === 0 ? [1, 0, 0] : side === 1 ? [0, 0, 1] : side === 2 ? [-1, 0, 0] : [0, 0, -1];
      const wide = side % 2 ? hx : hz;
      for (const under of [6, 9, 4, 12]) for (const across of [0, 0.4, -0.4]) {
        const from: Vec3 = [cx + out[0] * (hx + 14) + out[2] * across * wide, top - under, cz + out[2] * (hz + 14) + out[0] * across * wide];
        const hit = this.footing(probe, from, mul(out, -1), 30);
        if (hit && dot(hit.normal, out) > 0.9) { this.stand(s, hit.point, hit.normal, Y); return; }
      }
    }
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3 + 0.3, r = Math.min(hx, hz) * 0.45;
      const hit = this.footing(probe, [cx + Math.cos(a) * r, top + 30, cz + Math.sin(a) * r], [0, -1, 0], 60);
      if (hit && hit.normal[1] > 0.9) { this.stand(s, hit.point, hit.normal, [-Math.cos(a), 0, -Math.sin(a)]); return; }
    }
    s.retry = this.clock + 3;
  }

  step(target: Target, dt: number) {
    this.hits.length = this.stabs.length = this.shots.length = this.footfalls.length = this.crashes.length = 0;
    this.clock += dt;
    const probe = this.probe(), solid = this.crew.world.solid;
    const fair = target.mode !== 'crashed' && !target.landing;
    this.shaken();
    this.makeMaps(probe);
    for (const s of this.spiders) {
      if (Math.hypot(s.centre[0] - target.pos[0], s.centre[2] - target.pos[2]) > GUNNER_RANGE * 1.5) continue;
      for (const p of PARTS) s.parts[p].struck += dt;
      s.cannon.since += dt;
      if (!s.placed) { if (!s.down) this.place(s, probe); if (!s.placed) continue; }
      if (s.down) s.wrecked += dt;
      // (A wreck does nothing but fall, if it's on a wall. One that's alive with nothing under it any more falls too, and gets up.)
      if (s.down || s.fall || s.settle) { this.tumble(s, probe, dt); continue; }
      // (Its walls may not be in the physics this far from her: it stands where it is until they are.)
      const firm = !solid?.loadedAround || solid.loadedAround(s.centre, 6);
      if (s.stagger > 0) {
        s.stagger -= dt; s.cannon.aim = 0; s.stab = null; s.moving = false; s.speed = s.pace = 0; s.spin = 0;
        this.strideFeet(s, probe, dt);
        continue;
      }
      this.observe(s, target, fair, dt);
      // (Its building's map, made now if it hasn't been, so it's there by the time it's needed.)
      this.mapOf(s);
      this.mover = s;
      this.decide(s, target, probe, dt);
      if (firm) { this.move(s, probe, dt); this.strideFeet(s, probe, dt); } else { s.moving = false; s.speed = s.pace = 0; s.spin = 0; }
      this.mover = null;
      this.aim(s, target, fair, dt);
      if (fair) this.jab(s, target, dt);
    }
  }
  /** The one whose way is being felt for, to tell the others it shares a building with from itself (see `ahead`). */
  private mover: Spider | null = null;

  /** Blasts are no kinder to it than to anyone: one that goes off against a part costs that part one health, whoever fired it. A wall between them shields it. */
  private shaken() {
    for (const b of this.crew.blasts) {
      const reach = (b.size ?? 1) * BLAST_RADIUS * BLAST_LETHAL;
      for (const s of this.spiders) {
        if (!this.active(s) || len(sub(s.centre, b.pos)) > reach + 5) continue;
        let best: PartName | null = null, gap = Infinity;
        for (const part of PARTS) {
          if (!s.parts[part].hp) continue;
          const c = partCentre(s, part), r = Math.max(...BOXES[part].half), l = len(sub(c, b.pos)), d = l - r;
          if (d >= reach || d >= gap) continue;
          // (Seen from the blast: the near side of the part, not its middle, which can be up against the wall it clings to.)
          const k = l > r ? r / l : 1;
          if (blocked(this.crew.world, b.pos, [c[0] + (b.pos[0] - c[0]) * k, c[1] + (b.pos[1] - c[1]) * k, c[2] + (b.pos[2] - c[2]) * k])) continue;
          gap = d; best = part;
        }
        if (best) this.damage(s, best, b.pos);
      }
    }
  }

  private eye(s: Spider): Vec3 { return inWorld(s, 0, EYE, RING[1]); }

  private observe(s: Spider, target: Target, fair: boolean, dt: number) {
    const eye = this.eye(s), d = len(sub(target.pos, eye));
    // (It looks the way its turret faces, across its own up. Once it knows her it keeps track of her all the way round.)
    const rate = s.hostile ? Infinity : noticeRate(eye, gunOf(s).ahead, s.up, target, d);
    s.sees = fair && d < GUNNER_RANGE && rate > 0 && !blocked(this.crew.world, eye, target.pos);
    if (s.sees) {
      s.detection = Math.min(1, s.detection + rate * dt);
      if (s.detection >= 1) s.hostile = true;
      s.at = [...target.pos];
      if (s.hostile) { s.lastSeen = { pos: [...target.pos], age: 0 }; s.searched.length = 0; this.crew.call(eye, s.block, target); }
      return;
    }
    if (!s.hostile) s.detection = Math.max(0, s.detection - dt / 2);
    // (Hit, and so after her, with no idea yet where she is: it knows where the hit came from.)
    else if (!s.lastSeen && fair) { s.lastSeen = { pos: [...target.pos], age: 0 }; s.at = [...target.pos]; }
    const call = this.crew.heardAt(eye);
    if (call) { s.lastSeen = { pos: [...call.pos], age: 0 }; s.at = [...call.pos]; }
    else if (s.lastSeen && (s.lastSeen.age += dt) > REMEMBER) this.forget(s);
    if (!fair) this.forget(s);
  }

  private forget(s: Spider) {
    s.lastSeen = null; s.hostile = false; s.detection = 0; s.detour = null; s.searched.length = 0;
    if (s.route && s.route.kind !== 'round') s.route = null;
  }

  /** Which way to go along the face it's on: after her while there's word of her, else its round. */
  private decide(s: Spider, target: Target, probe: Probe, dt: number) {
    s.face = null; s.hurry = false;
    if (s.stab !== null) { s.want = null; return; }
    // (Its way was closed: another way, for a moment.)
    const closed = s.blocked;
    s.blocked = false;
    if (s.lastSeen) {
      if (s.route?.kind === 'round') s.route = null;
      const to = sub(s.lastSeen.pos, s.centre), d = len(to), flat = along(to, s.up), armed = s.parts.turret.hp > 0;
      // Badly hurt: out of her sight for a while, before it comes on again. (With nowhere to hide it fights on.)
      if (s.cover > 0) {
        // (Its time in hiding counts from when it's out of her sight.)
        if (!s.sees) s.cover -= dt;
        if (s.route?.kind !== 'cover' && this.clock >= s.replan && !s.cross) {
          s.replan = this.clock + 1;
          // (No map yet: it tries again in a moment.)
          if (!this.planCover(s, s.lastSeen.pos) && this.mapOf(s)) s.cover = 0;
        }
        if (s.route?.kind === 'cover') {
          const way = this.follow(s, probe, dt, closed);
          if (way) { s.hurry = true; s.detour = null; s.want = way; return; }
          // (There. If she can see it there after all, somewhere else.)
          if (way === null && s.sees) s.route = null;
          else if (way === null) { s.want = null; s.face = len(flat) > 0.3 ? unit(flat) : null; return; }
        }
      } else if (s.route?.kind === 'cover') s.route = null;
      // Laid on her with a gun that works, and not so near that it would be firing into its own feet: it stands and
      // fires. After a couple of shells from one place it moves on to another it can fire from, firing as it goes,
      // so it isn't standing still to be got at.
      if (s.sees && armed && d > CANNON.safe + 1.5 && this.bears(s, target.pos)) {
        if (s.shells >= SHIFT_AFTER && s.route?.kind !== 'shift' && this.clock >= s.replan && !s.cross) {
          s.replan = this.clock + 1;
          s.shells = 0;
          this.planHunt(s, target.pos, 'shift');
        }
        if (s.route?.kind === 'shift') {
          const way = this.follow(s, probe, dt, closed);
          if (way) { s.hurry = true; s.detour = null; s.want = way; return; }
          if (way === null) s.route = null;
        }
        s.want = null; s.detour = null; return;
      }
      // (Its gun no longer bearing on her, it's done moving on to fire from somewhere else.)
      if (s.route?.kind === 'shift') s.route = null;
      // At arm's length it turns to her and stabs.
      if (s.sees && d < STAB.range - 0.4) { s.want = null; s.face = len(flat) > 0.3 ? unit(flat) : null; return; }
      s.hurry = true;
      // By its map: to the nearest place it would have a shot at her from (or with its gun gone, the nearest to her).
      // Thought out again when she's somewhere else, or it was held up on the way.
      // (On foot too near for its gun, it comes on for its forelegs rather than backing off.)
      // If there's nowhere it would have a shot at her from, it makes for where it would see her from (see `planLook`);
      // and if it would see her from anywhere (she's too far off for its gun), for wherever is nearest her.
      // There, and she isn't, it waits a moment and goes to look for her: from one place and then another.
      const r = s.route, close = s.sees && target.mode === 'ground' && d < CANNON.safe + 3;
      const on = r && (r.kind === 'hunt' || r.kind === 'look') ? r : null;
      if (this.clock >= s.replan && !s.cross) {
        // (She has moved, but where it's going would still do: it keeps on there.)
        if (on && !close && on.kind === 'hunt' && len(sub(on.goal, s.lastSeen.pos)) > 6 && armed && this.shotFrom(on, s.lastSeen.pos)) on.goal = [...s.lastSeen.pos];
        if (!on || len(sub(on.goal, s.lastSeen.pos)) > (close ? 2 : 6)) {
          s.replan = this.clock + 0.5;
          if (!this.planHunt(s, s.lastSeen.pos, close ? 'close' : 'hunt') && !this.planLook(s, s.lastSeen.pos, s.lastSeen.age) && !this.planHunt(s, s.lastSeen.pos, 'near')) {
            if (on) s.route = null;
            s.replan = this.clock + 2;
          }
        } else if (!s.sees && this.clock - on.ended > LOOK_HOLD) {
          s.replan = this.clock + 1;
          if (!this.planLook(s, s.lastSeen.pos, s.lastSeen.age)) s.replan = this.clock + 2;
        }
      }
      if (s.route?.kind === 'hunt' || s.route?.kind === 'look') {
        const way = this.follow(s, probe, dt, closed);
        if (way) { s.detour = null; s.want = way; return; }
        // There: it waits for her, turned to where she was.
        if (way === null) { s.want = null; s.hurry = false; s.face = len(flat) > 0.3 ? unit(flat) : null; return; }
      }
      // (No map yet, nowhere on it to go, or it has just given its route up: by feel.)
      // Toward her along this face. If she's straight out from it (or behind it) there's nothing to gain along it:
      // it makes for the top of whatever it's on, which is where the view is.
      let dir = flat;
      if (len(dir) < 0.25 * d) dir = along(Y, s.up);
      if (len(dir) < 0.25) dir = s.fwd;
      dir = unit(dir);
      // (Its way closed: round by the open way nearest the way it was going, for as long as that's open.)
      if (closed) {
        const way = this.wayRound(s, probe, dir);
        s.detour = way ? { dir: way.dir, left: clamp(way.clear / RUN, 1, 2.6) } : { dir: turned(s.fwd, s.up, (this.rnd() < 0.5 ? 1 : -1) * (1.2 + this.rnd() * 0.7)), left: 1.6 + this.rnd() };
      }
      if (s.detour && (s.detour.left -= dt) > 0) { s.want = unit(along(s.detour.dir, s.up)); return; }
      s.detour = null;
      s.want = dir;
      return;
    }
    s.detour = null;
    if (s.route && s.route.kind !== 'round') s.route = null;
    // On its round. Its way closed, it feels for one that's open and takes that; with none, it stays where it is a while.
    // (Going by its map it doesn't: see `follow`.)
    if (closed && !s.route) {
      // (It stops and considers. Penned in, with nowhere much to go, it stands a good while.)
      const way = this.wayRound(s, probe, null);
      s.wait = way && way.clear >= PENNED ? PAUSE[0] + this.rnd() * (PAUSE[1] - PAUSE[0]) : PAUSE[1] * (1 + this.rnd());
      s.stride = way ? Math.min(way.clear - 0.4, ROUND[0] + this.rnd() * (ROUND[1] - ROUND[0])) : 0;
      if (way) s.heading = way.dir;
    }
    if (s.wait > 0) { s.wait -= dt; s.want = null; return; }
    if (s.route) {
      const way = this.follow(s, probe, dt, closed);
      if (way) { s.want = way; return; }
      // There: it stands a while before the next.
      if (way === null) { s.route = null; s.want = null; s.wait = PAUSE[0] + this.rnd() * (PAUSE[1] - PAUSE[0]); return; }
    }
    // Off on another round: somewhere on its map near its post, if it has one yet.
    if ((s.stride <= 0 || s.blind) && this.clock >= s.replan && !s.cross) {
      s.replan = this.clock + 1;
      if (this.planRound(s)) { s.blind = false; s.stride = 0; s.want = this.follow(s, probe, dt, closed) ?? null; return; }
    }
    if (s.stride <= 0) {
      s.blind = true;
      const back = along(sub(s.home.centre, s.centre), s.up), far = len(sub(s.home.centre, s.centre));
      // (Too far from its post: back toward it. If its post is round a corner from here, any way along this face will do.)
      // Else some other way: the first it thinks of that's open for a few steps at least.
      let dir = far > LEASH && len(back) > 1 ? unit(back) : null, clear = Infinity;
      for (let k = 0; !dir && k < 4; k++) {
        const to = turned(s.fwd, s.up, (this.rnd() - 0.5) * 3.2);
        clear = this.clearWay(s, to, probe, FEEL_WAY);
        if (clear >= WAY_ENOUGH || k === 3) dir = to;
      }
      s.heading = unit(along(dir!, s.up));
      s.stride = Math.min(ROUND[0] + this.rnd() * (ROUND[1] - ROUND[0]), clear >= FEEL_WAY ? Infinity : Math.max(0.2, clear - 0.4));
    }
    s.want = unit(along(s.heading, s.up));
  }

  /**
   * How far it could go a way along the face it's on before its way was closed, up to `far`: felt for as it would
   * feel going there (`ahead`), a stride at a time. A fold it could cross is as good as open.
   */
  private clearWay(s: Pose, dir: Vec3, probe: Probe, far: number) {
    const fwd = unit(along(dir, s.up));
    for (let d = 0; d < far; d += 0.6) {
      const next = this.ahead({ centre: add(s.centre, mul(fwd, d)), up: s.up, fwd }, probe);
      if (next === 'blocked') return d;
      if (next) break;
    }
    return far;
  }

  /**
   * An open way from where it stands, its way ahead being closed: felt for all round. Going somewhere (`toward`),
   * the open way nearest that; on its round, any that's open, the more open the likelier.
   */
  private wayRound(s: Spider, probe: Probe, toward: Vec3 | null): { dir: Vec3; clear: number } | null {
    let best: { dir: Vec3; clear: number } | null = null, score = -Infinity;
    for (let k = 1; k < WAYS; k++) {
      const dir = turned(s.fwd, s.up, k * 2 * Math.PI / WAYS), clear = this.clearWay(s, dir, probe, FEEL_WAY);
      if (clear < WAY_ENOUGH) continue;
      const mark = toward ? dot(dir, toward) : (clear + this.rnd() * FEEL_WAY) / FEEL_WAY;
      if (mark > score) { best = { dir, clear }; score = mark; }
    }
    return best;
  }

  // --- Its map.
  /** Its building's map, asked for now and made if there isn't one: null while there's none to go by yet. */
  private mapOf(s: Spider): SurfaceNav | null {
    const world = this.crew.world, solid = world.solid;
    if (this.mapsFor !== (solid ?? world)) {
      this.mapsFor = solid ?? world;
      this.maps.clear();
      for (const o of this.spiders) o.route = null;
      // A storey coming in or going, or cargo landing on a roof: that building's map is made again once it's quiet.
      if (solid) {
        const before = solid.onChange;
        solid.onChange = (min, max) => { before?.(min, max); this.changed(min, max); };
      }
    }
    const b = s.block, top = b.max[1];
    // Down its walls as far as any of them on it was posted, and a way further. And down to where any of them has
    // come to by it, having fallen, say, so that it can find its way back up (in good steps, so that one coming down
    // by feel doesn't have it made again every metre).
    let low = Math.max(b.min[1], top - MAP_DOWN);
    for (const o of this.spiders) {
      if (o.block !== b || !o.placed) continue;
      low = Math.min(low, o.home.centre[1] - 12);
      const by = o.centre[0] > b.min[0] - MAP_OUT && o.centre[0] < b.max[0] + MAP_OUT && o.centre[2] > b.min[2] - MAP_OUT && o.centre[2] < b.max[2] + MAP_OUT;
      if (by && !o.fall && !o.settle && !o.down && o.centre[1] - RIDE - 2 < low) low = Math.min(low, Math.floor((o.centre[1] - RIDE - 2) / 10) * 10);
    }
    let map = this.maps.get(b);
    if (!map || low < map.min[1] - 1e-6) {
      const min: Vec3 = [b.min[0] - MAP_OUT, low, b.min[2] - MAP_OUT], max: Vec3 = [b.max[0] + MAP_OUT, top + MAP_UP, b.max[2] + MAP_OUT];
      map = { live: map?.live ?? null, next: new SurfaceNav(min, max, CLIMBER), quiet: this.clock, min, max };
      this.maps.set(b, map);
    }
    (map.next ?? map.live)!.wanted = this.clock;
    if (map.live) map.live.wanted = this.clock;
    return map.live;
  }

  private changed(min: Vec3, max: Vec3) {
    for (const map of this.maps.values()) {
      const live = map.live ?? map.next!;
      if (!live.overlaps(min, max)) continue;
      map.next = new SurfaceNav(map.min, map.max, CLIMBER);
      map.next.wanted = live.wanted;
      map.quiet = this.clock + MAP_QUIET;
    }
  }

  /** Go on making the maps that are wanted, a few hundred rays a step: where the building's walls are all in. */
  private makeMaps(probe: Probe) {
    let rays = MAP_RAYS;
    const solid = this.crew.world.solid;
    for (const [b, map] of this.maps) {
      const next = map.next;
      if (!next) continue;
      // (Not wanted for a while: dropped, unless it's the one in use.)
      // (One that's in use keeps what it's to be made again as, for when it is wanted.)
      if (this.clock - next.wanted > 30) { if (!map.live) this.maps.delete(b); continue; }
      if (rays <= 0 || this.clock < map.quiet || this.clock - next.wanted > 5) continue;
      const c = mul(add(map.min, map.max), 0.5);
      if (solid?.loadedAround && !solid.loadedAround(c, len(sub(map.max, c)))) continue;
      rays -= next.build(probe, rays);
      if (next.ready) { map.live = next; map.next = null; }
    }
  }

  /** Whether a place on a map is on the face it's standing on. */
  private onFace(s: Pose, nav: SurfaceNav, id: number) {
    return dot(nav.n[id], s.up) > 0.95 && Math.abs(dot(sub(nav.p[id], s.centre), s.up) + RIDE) < 1.2;
  }

  /** The place on a map it's at (-1: it's nowhere on it). */
  private placeOn(s: Spider, nav: SurfaceNav) {
    // (On the face it's on: not one a step up or down from it, that it would have to get onto first.)
    return nav.nearest(sub(s.centre, mul(s.up, RIDE)), s.up, 3 * SPACING, id => this.onFace(s, nav, id));
  }

  /** Whether another of its own on the building is at a place, or making for it. */
  private claimed(me: Spider, p: Vec3) {
    for (const o of this.spiders) {
      if (o === me || !o.placed || o.down || o.block !== me.block) continue;
      if (len(sub(o.centre, p)) < SPIDER_APART + RIDE) return true;
      const r = o.route, end = r ? r.nodes[r.nodes.length - 1] : undefined;
      if (r && end !== undefined && len(sub(r.nav.p[end], p)) < SPIDER_APART) return true;
    }
    return false;
  }

  private setRoute(s: Spider, nav: SurfaceNav, nodes: number[], kind: SpiderRoute['kind'], goal: Vec3) {
    this.routes.planned++;
    s.route = { nav, nodes, at: 0, kind, goal: [...goal], stuck: 0, crossed: s.crossed, landed: -Infinity, ended: Infinity };
  }

  /**
   * After her: the nearest place on its map, by how long it takes to get there, that it would have a shot at her
   * from. Its gun has to bear on her from there, she has to be in its range and not too near, and it has to be
   * able to see her from there. Of two such places, the one nearer her (down to STANDOFF) is the better, by as long
   * as it would take to walk the difference. With its gun gone, the nearest place to her, for its forelegs; and the
   * same `near`, when there is nowhere it would have a shot at her from or any more of a view of her.
   */
  private planHunt(s: Spider, her: Vec3, how: 'hunt' | 'shift' | 'close' | 'near' = 'hunt'): boolean {
    const nav = this.mapOf(s);
    if (!nav) return false;
    const start = this.placeOn(s, nav);
    if (start < 0) return false;
    const armed = s.parts.turret.hp > 0 && how !== 'close' && how !== 'near', foot = sub(s.centre, mul(s.up, RIDE));
    let best = -1, score = Infinity, looks = 0;
    const search = nav.explore(start, how === 'shift' ? SHIFT_FAR : HUNT_FAR, this.clock, (id, cost) => {
      // (Anything further off can only be worse.)
      if (cost >= score) return true;
      const p = nav.p[id], n = nav.n[id];
      if (how === 'shift' && len(sub(p, foot)) < SHIFT_APART) return;
      let k: number;
      if (armed) {
        const eye = add(p, mul(n, RIDE + EYE)), to = sub(her, eye), d = len(to);
        if (d < CANNON.safe + 3 || d > CANNON.range * 0.9) return;
        const pitch = Math.atan2(dot(to, n), len(along(to, n)));
        if (pitch < PITCH[0] + 0.05 || pitch > PITCH[1] - 0.1) return;
        k = cost + 1.2 * Math.max(0, d - STANDOFF) / RUN;
        if (k >= score || this.claimed(s, p)) return;
        if (++looks > LOOKS) return true;
        if (blocked(this.crew.world, eye, her)) return;
      } else {
        // (Getting nearer counts for more when it's only to be nearer: a whole side of its building nearer her is worth the walk.)
        k = cost + (how === 'near' ? 4 : 1.5) * len(sub(her, p)) / RUN;
        if (k >= score || this.claimed(s, p)) return;
      }
      best = id; score = k;
    });
    if (best < 0) return false;
    this.setRoute(s, nav, search.route(best), how === 'shift' ? 'shift' : 'hunt', her);
    return true;
  }

  /** Whether it would have a shot at her from a place on its map (see `planHunt`). */
  private shot(nav: SurfaceNav, id: number, her: Vec3): boolean {
    const n = nav.n[id], eye = add(nav.p[id], mul(n, RIDE + EYE)), to = sub(her, eye), d = len(to);
    if (d < CANNON.safe + 3 || d > CANNON.range * 0.9) return false;
    const pitch = Math.atan2(dot(to, n), len(along(to, n)));
    return pitch >= PITCH[0] + 0.05 && pitch <= PITCH[1] - 0.1 && !blocked(this.crew.world, eye, her);
  }
  /** From the end of a route. */
  private shotFrom(r: SpiderRoute, her: Vec3): boolean { return r.nodes.length > 0 && this.shot(r.nav, r.nodes[r.nodes.length - 1], her); }

  /**
   * Looking for her: the place on its map that sees the most of where she might have got to (see `lookMarks`) that
   * it can't see from here, against how long it takes to get there, and not near where it is or has just looked from.
   */
  private planLook(s: Spider, her: Vec3, age: number): boolean {
    const nav = this.mapOf(s);
    if (!nav) return false;
    const start = this.placeOn(s, nav);
    if (start < 0) return false;
    const world = this.crew.world, foot = sub(s.centre, mul(s.up, RIDE)), eye = this.eye(s);
    // (Only the marks it can't see from here count; and none too far off to see from anywhere it might go.)
    const marks = lookMarks(her, age).filter(m => len(sub(m, eye)) < GUNNER_RANGE - 20 && blocked(world, eye, m));
    if (!marks.length) return false;
    let rays = marks.length;
    const sees = (eye: Vec3, need: number) => {
      let n = 0;
      for (let k = 0; k < marks.length && marks.length - k + n >= need; k++) {
        if (len(sub(marks[k], eye)) > GUNNER_RANGE) continue;
        rays++;
        if (!blocked(world, eye, marks[k])) n++;
      }
      return n;
    };
    let best = -1, score = Infinity;
    const search = nav.explore(start, HUNT_FAR, this.clock, (id, cost) => {
      // (Even seeing every mark, it couldn't do better.)
      if (cost - LOOK_WORTH * marks.length >= score || rays > LOOK_RAYS) return true;
      const p = nav.p[id];
      if (len(sub(p, foot)) < SHIFT_APART || this.claimed(s, p) || s.searched.some(q => len(sub(p, q)) < SHIFT_APART)) return;
      const need = Math.max(1, Math.floor((cost - score) / LOOK_WORTH) + 1);
      const n = sees(add(p, mul(nav.n[id], RIDE + EYE)), need);
      if (n < need) return;
      best = id; score = cost - LOOK_WORTH * n;
    });
    if (best < 0) return false;
    s.searched.push([...nav.p[best]]);
    if (s.searched.length > LOOK_KEEP) s.searched.shift();
    this.setRoute(s, nav, search.route(best), 'look', her);
    return true;
  }

  /**
   * Out of her sight: the nearest place on its map, by how long it takes to get there, that she can't see it at
   * from where she is, its turret or its hull, and a way off from her.
   */
  private planCover(s: Spider, her: Vec3): boolean {
    const nav = this.mapOf(s);
    if (!nav) return false;
    const start = this.placeOn(s, nav);
    if (start < 0) return false;
    let best = -1, looks = 0;
    const world = this.crew.world;
    const search = nav.explore(start, COVER_FAR, this.clock, (id, cost) => {
      const p = nav.p[id], n = nav.n[id];
      if (cost < 0.5 || len(sub(p, her)) < 12 || this.claimed(s, p)) return;
      if (++looks > LOOKS) return true;
      if (!blocked(world, add(p, mul(n, RIDE + EYE)), her) || !blocked(world, add(p, mul(n, RIDE)), her)) return;
      best = id;
      return true;
    });
    if (best < 0) return false;
    this.setRoute(s, nav, search.route(best), 'cover', her);
    return true;
  }

  /**
   * Its next round: to somewhere on its map it can get to in a while, and no further than LEASH from its post. A
   * face first, then a place on it, so a small roof is as likely as a tall wall; and more often another face than
   * the one it's on.
   */
  private planRound(s: Spider): boolean {
    const nav = this.mapOf(s);
    if (!nav) return false;
    const start = this.placeOn(s, nav);
    if (start < 0) return false;
    const post = sub(s.home.centre, mul(s.home.up, RIDE)), faces = new Map<string, number[]>();
    const face = (id: number) => { const n = nav.n[id]; return `${Math.round(n[0] * 8)},${Math.round(n[1] * 8)},${Math.round(n[2] * 8)},${Math.round(dot(nav.p[id], n))}`; };
    const search = nav.explore(start, ROUND_FAR, this.clock, (id, cost) => {
      if (cost < 2 || len(sub(nav.p[id], post)) > LEASH || this.claimed(s, nav.p[id])) return;
      const key = face(id), on = faces.get(key);
      if (on) on.push(id); else faces.set(key, [id]);
    });
    const here = face(start), others = [...faces.keys()].filter(k => k !== here);
    const pick = others.length && (this.rnd() < 0.7 || !faces.has(here)) ? others[Math.floor(this.rnd() * others.length)] : faces.has(here) ? here : null;
    if (!pick) {
      // Strayed from its post (after her, or having fallen): back toward it, as near as its map goes.
      let home = -1, gap = Infinity;
      const back = nav.explore(start, 4 * ROUND_FAR, this.clock, id => {
        const d = len(sub(nav.p[id], post));
        if (d < gap) { gap = d; home = id; }
        return d < LEASH / 2;
      });
      if (home < 0 || home === start) return false;
      this.setRoute(s, nav, back.route(home), 'round', post);
      return true;
    }
    const on = faces.get(pick)!;
    this.setRoute(s, nav, search.route(on[Math.floor(this.rnd() * on.length)]), 'round', post);
    return true;
  }

  /**
   * Which way to go along its face to keep to its route. Null once it's there. Undefined if it has given the
   * route up (it was held up too long on the way to a place, or has come out somewhere the route doesn't go),
   * having marked the place it couldn't get to off its map for a while.
   */
  private follow(s: Spider, probe: Probe, dt: number, closed: boolean): Vec3 | null | undefined {
    const r = s.route!, nav = r.nav, nodes = r.nodes, foot = sub(s.centre, mul(s.up, RIDE));
    if (s.cross) return s.fwd;
    // Over a fold: onto the face the route goes on along, it's hoped. If not, it thinks again.
    if (s.crossed !== r.crossed) {
      r.crossed = s.crossed; r.landed = s.walked;
      if (r.at >= nodes.length) return null;
      let k = r.at;
      while (k < Math.min(nodes.length, r.at + 3) && !this.onFace(s, nav, nodes[k])) k++;
      if (k >= nodes.length || !this.onFace(s, nav, nodes[k])) { this.routes.lost++; s.route = null; s.replan = this.clock + 0.2; return undefined; }
      r.at = k;
    }
    // On past the places it's got to: within reach, or passed on the way to the next (as it will be, at a fold:
    // a crossing comes out a way on from the fold), or just over a fold and nearly there.
    while (r.at < nodes.length) {
      const id = nodes[r.at];
      if (!this.onFace(s, nav, id)) break;
      const d = len(along(sub(nav.p[id], foot), s.up)), next = nodes[r.at + 1];
      const passed = next !== undefined && len(sub(nav.p[next], foot)) < len(sub(nav.p[next], nav.p[id]));
      // (The first is where it set out from, so near is near enough.)
      if (d < ARRIVE || passed || ((r.at === 0 || s.walked - r.landed < 1) && d < 3)) { r.at++; r.stuck = 0; continue; }
      break;
    }
    if (r.at >= nodes.length) { if (r.at === nodes.length) { this.routes.done++; r.at++; r.ended = this.clock; } return null; }
    // Straight for the furthest place ahead on this face with nothing between, the whole breadth of its hull.
    for (let k = r.at + 1, end = Math.min(nodes.length, r.at + 6); k < end && this.onFace(s, nav, nodes[k]); k++) {
      const way = sub(nav.hip(nodes[k]), s.centre), far = len(way);
      if (far < 1e-3) { r.at = k; continue; }
      const dir = mul(way, 1 / far), side = mul(unit(cross(s.up, dir)), CLEAR);
      if ([0, 1, -1].some(k => probe(add(s.centre, mul(side, k)), dir, far))) break;
      r.at = k;
    }
    const id = nodes[r.at];
    // Held up (its way closed, or another of its own in it): it gives this place up for now.
    if ((closed || s.pace > 0.3 && s.speed < 0.05) && Math.abs(s.spin) < 0.05) r.stuck += dt;
    else r.stuck = Math.max(0, r.stuck - dt);
    if (r.stuck > STUCK) {
      this.routes.stuck++;
      nav.avoid(id, this.clock);
      s.route = null; s.replan = this.clock + 0.3;
      return undefined;
    }
    const way = along(sub(nav.p[id], foot), s.up);
    return len(way) > 1e-3 ? unit(way) : s.fwd;
  }

  /** For drawing: each map's links near a point (as pairs of points), and the routes in use. */
  mapLines(at: Vec3, reach: number): { links: number[]; folds: number[]; routes: number[] } {
    const links: number[] = [], folds: number[] = [], routes: number[] = [];
    for (const { live } of this.maps.values()) {
      if (!live) continue;
      for (let i = 0; i < live.size; i++) {
        const p = live.hip(i);
        if (len(sub(p, at)) > reach) continue;
        live.links[i].forEach((j, k) => { if (j > i) { const q = live.hip(j); (live.folds[i][k] ? folds : links).push(...p, ...q); } });
      }
    }
    for (const s of this.spiders) {
      const r = s.route;
      if (!r || !this.active(s)) continue;
      let from = s.centre;
      for (let k = r.at; k < r.nodes.length; k++) { const q = r.nav.hip(r.nodes[k]); routes.push(...from, ...q); from = q; }
    }
    return { links, folds, routes };
  }

  /** Whether its gun can be brought to bear on a point from where it stands (or would): within what the gun can be raised and lowered. */
  private bears(s: Pick<Spider, 'centre' | 'up' | 'fwd'>, at: Vec3) {
    const to = inBody(s, sub(at, inWorld(s, 0, RING[0] + TRUNNION[0], RING[1])));
    const pitch = Math.atan2(to[1], Math.hypot(to[0], to[2]));
    return pitch > PITCH[0] && pitch < PITCH[1];
  }

  private move(s: Spider, probe: Probe, dt: number) {
    const top = s.cross ? CROSS : s.hurry ? RUN : WALK;
    let pace = s.cross ? top : s.want ? top : 0;
    s.spin = 0;
    const to = s.cross ? null : s.want ?? s.face;
    let left = 0;
    if (to) {
      const w = unit(along(to, s.up));
      // It comes round as fast as its feet can walk it round: its corner feet going no faster about it than they
      // go along the ground (at a run, with word of her).
      const rate = (s.lastSeen ? RUN : WALK) / Math.hypot(...FEET[0]);
      const off = Math.atan2(dot(cross(s.fwd, w), s.up), dot(s.fwd, w)), turn = clamp(off, -rate * dt, rate * dt);
      s.fwd = unit(along(turned(s.fwd, s.up, turn), s.up));
      s.spin = turn / dt;
      // It turns its feet before it sets off.
      left = Math.abs(off - turn);
      pace *= left > 0.6 ? 0 : Math.cos(left * 1.6);
    }
    // Its hips don't outrun its feet: with a leg at full stretch it all but stops until that foot is brought up.
    // (A foot with nothing under it is holding nothing back.)
    if (s.feet.length) pace *= clamp((STRAIN[1] - Math.max(...s.feet.map((f, i) => f.step === null && f.grip ? this.strain(s, i) : 0))) / (STRAIN[1] - STRAIN[0]), 0.12, 1);
    s.pace = pace;
    s.speed += clamp(pace - s.speed, -ACCEL * dt, ACCEL * dt);
    const go = s.speed * dt;
    s.moving = go > 1e-6 || Math.abs(s.spin) > 0.05;
    if (s.cross) { this.carry(s, go); return; }
    if (go > 0) {
      const next = this.ahead(s, probe);
      // (No way on. That's its way closed only once it's facing the way it means to go: still coming round to
      // that, it's only that it can't cut the corner.)
      if (next === 'blocked') { s.speed = 0; s.blocked = left < 0.05; }
      else if (next && !this.worth(s, next)) { s.speed = 0; s.moving = Math.abs(s.spin) > 0.05; return; }
      // (Nor does it set out over a fold with another of its own where it would come out.)
      else if (next && this.crowds(s, s.centre, this.pose({ ...next, s: next.s + CROSS_OUT }).centre)) { s.speed = 0; s.blocked = left < 0.05; }
      else if (next) { s.cross = next; this.carry(s, go); return; }
      else {
        s.centre = add(s.centre, mul(s.fwd, go));
        s.walked += go;
        if (!s.lastSeen && !s.route) {
          s.stride -= go;
          if (s.stride <= 0) s.wait = PAUSE[0] + this.rnd() * (PAUSE[1] - PAUSE[0]);
        }
        // Clear of what stands beside it.
        const l = leftOf(s);
        for (const side of [1, -1]) {
          const way = mul(l, side), hit = probe(s.centre, way, CLEAR);
          if (hit) s.centre = sub(s.centre, mul(way, Math.min(1.2 * dt, CLEAR - len(sub(hit.point, s.centre)))));
        }
      }
    }
    this.ground(s, probe, dt);
  }

  /**
   * Whether a fold is worth crossing. On its rounds, always. After her, not if the face past it would only send it
   * straight back (she's on this side of it: it waits at the fold, as near her as this face gets it), unless from
   * there its gun would bear on her and from here it won't.
   */
  private worth(s: Spider, c: Crossing) {
    // Going by its map: over the fold to the face the place it's making for is on, and no other.
    const r = s.route, next = r ? r.nodes[r.at] : undefined;
    if (r && next !== undefined) return !this.onFace(s, r.nav, next) && dot(c.to, r.nav.n[next]) > 0.9;
    if (!s.lastSeen || s.detour) return true;
    const end = this.pose({ ...c, s: (c.start + c.radius * c.theta + c.lead) / c.cos + 1e-3 });
    const to = sub(s.lastSeen.pos, end.centre);
    if (dot(along(to, end.up), end.fwd) > 0.1 * len(to)) return true;
    return s.parts.turret.hp > 0 && this.bears(end, s.lastSeen.pos) && !this.bears(s, s.lastSeen.pos);
  }

  /** Keep its hips RIDE off what's under them, and lean with a floor that leans. */
  private ground(s: Spider, probe: Probe, dt: number) {
    const hit = probe(s.centre, mul(s.up, -1), RIDE + STEP + 0.4);
    if (!hit) {
      // Nothing under its hips. Over a hole in a wall that's nothing: its feet have hold round it. With fewer
      // than three that have (what it stood on is gone, or it has walked out onto nothing), it falls.
      const held = s.feet.filter(f => f.step === null && f.grip && f.found).length;
      if (held >= 3) s.adrift = 0;
      else if ((s.adrift += dt) > 0.3) { s.fall = [0, 0, 0]; s.cross = null; s.speed = 0; }
      return;
    }
    s.adrift = 0;
    const d = dot(sub(s.centre, hit.point), s.up);
    s.centre = add(s.centre, mul(s.up, (RIDE - d) * Math.min(1, 10 * dt)));
    const lean = angle(hit.normal, s.up);
    if (lean > 1e-4 && lean < FOLD) {
      s.up = unit(mix(s.up, hit.normal, Math.min(1, 5 * dt)));
      s.fwd = unit(along(s.fwd, s.up));
    }
  }

  /** The line two faces meet in, seen from where it stands: `q` and `m` are a point on the next face and its normal. */
  private fold(s: Pose, q: Vec3, m: Vec3) {
    const c = cross(s.up, m), l = len(c);
    if (l < 1e-4) return null;
    const e = mul(c, 1 / l), tilt = cross(e, s.up), over = dot(s.fwd, tilt);
    const convex = over > 0, g = convex ? tilt : mul(tilt, -1), from = sub(s.centre, mul(s.up, RIDE));
    const facing = dot(g, m);
    if (Math.abs(facing) < 1e-4) return null;
    return { from, up0: [...s.up] as Vec3, to: unit(m), e, g, tilt, convex, cos: Math.abs(over), sin: dot(s.fwd, e), theta: angle(s.up, m), edge: dot(sub(q, from), m) / facing };
  }

  /**
   * What's ahead of it: nothing (null), a fold to cross, or no way on. Three rays: one ahead at the height of its
   * hips for something standing in its way, one down ahead of it for the floor, and where there's no floor one
   * back in under where the floor ended, for the face round the edge.
   */
  private ahead(s: Pose, probe: Probe): Crossing | 'blocked' | null {
    const down = mul(s.up, -1);
    // Another of its own in its way is as good as a wall: it stops short of it, and feels for a way round.
    if (this.mover && this.crowds(this.mover, s.centre, add(s.centre, mul(s.fwd, 0.6)))) return 'blocked';
    const wall = probe(s.centre, s.fwd, WHISKER);
    if (wall) {
      const f = this.fold(s, wall.point, wall.normal);
      if (f && !f.convex && f.theta > FOLD) {
        const half = Math.tan(f.theta / 2), room = (RIDE + TURN_IN) * half;
        // (Taken up a little before the arc, so its body can begin to tip before its hips begin to turn.)
        if (f.edge <= room + LEAD + 0.05) {
          // Near enough to turn up it. Not squarely at it: it carries on alongside, unless that would scrape.
          if (f.cos < SQUARE) { if (f.edge < SPIDER_GIRTH + 0.2) return 'blocked'; }
          else {
            const radius = Math.min(TURN_IN, f.edge / half - RIDE);
            if (radius < TIGHT) return 'blocked';
            return this.lands({ ...f, start: Math.max(0, f.edge - (RIDE + radius) * half), radius, lead: 0, s: 0 }, probe);
          }
        }
      }
    }
    const over = add(s.centre, mul(s.fwd, AHEAD));
    const floor = probe(over, down, RIDE + STEP);
    if (floor) {
      if (angle(floor.normal, s.up) < FOLD) {
        if (dot(sub(over, floor.point), s.up) < RIDE - STEP) return 'blocked';
        // Floor under it yet. Further on, does it end? Then that edge is taken from here, once it's near enough.
        for (const reach of BROWS) {
          if (probe(add(s.centre, mul(s.fwd, reach)), down, RIDE + STEP)) continue;
          const far = this.brow(s, probe, reach, true);
          return far === 'blocked' ? null : far;
        }
        return null;
      }
      // The floor bends: away (over a brow) or up (the foot of a slope too low for the whisker to have met).
      const f = this.fold(s, floor.point, floor.normal);
      if (!f || f.cos < SQUARE) return f ? null : 'blocked';
      if (f.convex) return this.lands({ ...f, ...this.swing(f), lead: 0, s: 0 }, probe);
      const half = Math.tan(f.theta / 2), radius = Math.min(TURN_IN, Math.max(0, f.edge) / half - RIDE);
      return this.lands({ ...f, start: Math.max(0, f.edge - (RIDE + Math.max(radius, TIGHT)) * half), radius: Math.max(radius, TIGHT), lead: 0, s: 0 }, probe);
    }
    return this.brow(s, probe, AHEAD);
  }

  /**
   * The crossing over an edge the floor ends at, somewhere short of `reach` ahead: the face round the edge is
   * found from underneath. Looking ahead for it (`early`), there's none yet if the edge is still further off than
   * where the crossing would begin.
   */
  private brow(s: Pose, probe: Probe, reach: number, early = false): Crossing | 'blocked' | null {
    const under = add(add(s.centre, mul(s.fwd, reach)), mul(s.up, -(RIDE + DROP)));
    const round = probe(under, mul(s.fwd, -1), reach + 1.4);
    if (!round) return 'blocked';
    const f = this.fold(s, round.point, round.normal);
    if (!f || !f.convex || f.theta < FOLD) return 'blocked';
    if (f.cos < SQUARE) return 'blocked';
    const arc = this.swing(f);
    if (early && arc.start > LEAD + 0.05) return null;
    return this.lands({ ...f, ...arc, lead: 0, s: 0 }, probe);
  }

  /**
   * The arc its hips take over an edge: one that begins as the first of its front hips comes to the edge, so
   * they're never out past it with the body still square to the face it's leaving (and, the other end of the
   * arc being the same, its rear hips never left out behind). No wider than its belly clears the edge on, nor
   * than there's still room for.
   */
  private swing(f: { edge: number; theta: number; cos: number; sin: number }) {
    const first = HIPS[0][1] * f.cos + HIPS[0][0] * Math.abs(f.sin);
    const before = Math.min(first, (RIDE - OVER_CLEAR) / Math.tan(f.theta / 4), Math.max(0, f.edge));
    return { start: Math.max(0, f.edge - before), radius: RIDE + before / Math.tan(f.theta / 2) };
  }

  /** A crossing, if there's a face to stand on at the end of it, room for its hull there, and nothing in the way of getting there. */
  private lands(c: Crossing & { edge?: number }, probe: Probe): Crossing | 'blocked' {
    c.lead = Math.min(LEAD, c.start, c.radius * c.theta / 2);
    const end = this.pose({ ...c, s: (c.start + c.radius * c.theta + c.lead) / c.cos + 1e-3 });
    const under = probe(end.centre, mul(end.up, -1), RIDE + STEP);
    if (!under || angle(under.normal, end.up) > FOLD || Math.abs(dot(sub(end.centre, under.point), end.up) - RIDE) > STEP) return 'blocked';
    if (probe(end.centre, end.fwd, SPIDER_LENGTH + 0.3) || this.shut(end, probe)) return 'blocked';
    const start = this.pose({ ...c, s: 0 }).centre, way = sub(end.centre, start), far = len(way);
    if (far > 0.3 && probe(start, mul(way, 1 / far), far)) return 'blocked';
    const { from, up0, to, e, g, tilt, convex, cos, sin, theta, start: begin, radius, lead } = c;
    return { from, up0, to, e, g, tilt, convex, cos, sin, theta, start: begin, radius, lead, s: 0 };
  }

  /** Where a crossing has its hips and which way up it is, `s` along. */
  pose(c: Crossing): { centre: Vec3; up: Vec3; fwd: Vec3; done: boolean } {
    const x = c.s * c.cos, arc = c.radius * c.theta;
    const upAt = (a: number): Vec3 => add(mul(c.up0, Math.cos(a)), mul(c.tilt, Math.sin(a)));
    const gAt = (a: number): Vec3 => add(mul(c.g, Math.cos(a)), mul(c.up0, (c.convex ? -1 : 1) * Math.sin(a)));
    const base = add(c.from, mul(c.e, c.s * c.sin));
    let centre: Vec3;
    if (x <= c.start) centre = add(add(base, mul(c.up0, RIDE)), mul(c.g, x));
    else {
      const a = c.theta * Math.min(1, (x - c.start) / arc);
      // Over an edge the hips swing round a point inside the corner. Into a corner, round a point out from both faces.
      const out = c.convex ? c.radius : -c.radius, pivot = add(add(base, mul(c.g, c.start)), mul(c.up0, RIDE - out));
      centre = add(pivot, mul(upAt(a), out));
      if (x > c.start + arc) centre = add(centre, mul(gAt(c.theta), x - c.start - arc));
    }
    // Its body turns as its hips go round, but not all at once at the arc's two ends: the turn is spread `lead`
    // either side of each (how far round it is, averaged over that much of the way). So it begins to tip a little
    // before the arc and is a little behind at the end of it, and is never turning at one moment and not the next.
    // Into a corner that errs the safe way at both ends: its nose is up early, and late it's the tail that's out.
    const ramp = (t: number) => t <= 0 ? 0 : t < arc ? t * t / (2 * arc) : t - arc / 2;
    const a = c.lead > 1e-6 ? c.theta * (ramp(x - c.start + c.lead) - ramp(x - c.start - c.lead)) / (2 * c.lead) : c.theta * clamp((x - c.start) / arc, 0, 1);
    return { centre, up: upAt(a), fwd: unit(add(mul(gAt(a), c.cos), mul(c.e, c.sin))), done: x >= c.start + arc + c.lead };
  }

  /**
   * Whether going from one place to another would bring it in among another of its own on the same building.
   * (Away from one it's too near already, it may go.)
   */
  private crowds(me: Spider, from: Vec3, to: Vec3) {
    for (const o of this.spiders) {
      if (o === me || !o.placed || o.block !== me.block) continue;
      const gap = len(sub(o.centre, to));
      if (gap < SPIDER_APART && gap < len(sub(o.centre, from))) return true;
    }
    return false;
  }

  /** Carry it along the crossing it's making. */
  private carry(s: Spider, go: number) {
    const c = s.cross!;
    // (Another of its own where the fold would take it: it waits where it is on the fold.)
    if (this.crowds(s, s.centre, this.pose({ ...c, s: c.s + go }).centre)) { s.speed = 0; s.moving = false; return; }
    c.s += go; s.walked += go;
    const p = this.pose(c);
    s.centre = p.centre; s.up = p.up; s.fwd = p.fwd;
    if (!p.done) return;
    s.up = [...c.to]; s.fwd = unit(along(s.fwd, s.up));
    s.heading = [...s.fwd];
    s.cross = null; s.crossed++;
  }

  // --- Its feet.
  /** A hip. */
  hip(s: Pose, i: number): Vec3 { return inWorld(s, HIPS[i][0], 0, HIPS[i][1]); }

  /**
   * How near the end of what its leg can do a foot is, where it's planted: 1 is the end. Either stretched out to
   * its full length, or swung as far round at the hip as the hip goes (the foot has been left behind a front leg,
   * or the tank has come up over a rear one).
   */
  strain(s: Spider, i: number) { return Math.max(...this.effort(s, i, s.feet[i].at)); }

  /** What it asks of a leg to have its foot at a place, with the tank stood as `at`: how much of its length, and how much of its swing at the hip. */
  private effort(at: Pose, i: number, foot: Vec3): [number, number] {
    const to = inBody(at, sub(foot, this.hip(at, i)));
    const swung = Math.hypot(to[0], to[2]) > 0.3 ? Math.abs(wrap(Math.atan2(to[0], to[2]) - Math.atan2(FEET[i][0] - HIPS[i][0], FEET[i][1] - HIPS[i][1]))) : 0;
    return [len(to) / LEG_REACH, swung / LEG_SWING];
  }

  /** Where it will be, and which way up, `t` seconds on: further round the fold it's crossing, or on the way it's going and turning. */
  private future(s: Spider, t: number): Pose {
    // How far it will have gone by then, as it gathers or loses speed toward the pace it means to keep.
    const ramp = Math.min(t, Math.abs(s.pace - s.speed) / ACCEL);
    const far = s.speed * ramp + Math.sign(s.pace - s.speed) * ACCEL * ramp * ramp / 2 + s.pace * (t - ramp);
    if (s.cross) return this.pose({ ...s.cross, s: s.cross.s + far });
    if (Math.abs(s.spin) < 1e-3) return { centre: add(s.centre, mul(s.fwd, far)), up: s.up, fwd: s.fwd };
    // (Turning as it goes: round the arc of that.)
    const a = s.spin * t, k = far / a;
    return { centre: add(s.centre, add(mul(s.fwd, k * Math.sin(a)), mul(leftOf(s), k * (1 - Math.cos(a))))), up: s.up, fwd: unit(along(turned(s.fwd, s.up, a), s.up)) };
  }

  /**
   * The footing for a foot with the tank stood as `at`: the nearest thing to stand on to where the foot rests.
   * On a floor that's the floor, found by reaching out from the hip. Where that finds nothing there, or something
   * else (the floor has ended, or bends away, or a wall is in the way), it feels round the place for whatever is
   * nearest: straight down from it and slantwise down every way, which finds the face past an edge, the floor at
   * the foot of a wall, and the roof it's leaving behind as it tips over. The leg has to reach it with the tank
   * stood as `from` (where it will be as the foot comes down), and still reach it as `until` (as the foot is next
   * picked up): by its length and by the swing of its hip, and without straining (see `strain`) if there's any
   * such place. A foot that can reach nothing tries nearer in; with nothing there either it hangs where it would
   * have stood.
   */
  private foothold(at: Pose, from: Pose, until: Pose, i: number, probe: Probe): { point: Vec3; normal: Vec3; grip: boolean } {
    const hip = this.hip(from, i), origin = this.hip(at, i), left = leftOf(at);
    // How far off where the foot rests a place is: and a place that would have the leg strained before the foot
    // is picked up again (so the tank slowing for it) is further off than any that wouldn't.
    const off = (p: Vec3, toe: Vec3) => {
      const a = this.effort(from, i, p), b = this.effort(until, i, p);
      if (len(sub(p, hip)) < LEG_NEAR || Math.max(a[0], b[0]) >= 1 || a[1] * LEG_SWING >= LEG_SWING_MAX) return Infinity;
      return len(sub(p, toe)) + (Math.max(...a, ...b) >= STRAIN[0] ? 100 : 0);
    };
    for (const reach of [1, 0.74]) {
      const toe = inWorld(at, FEET[i][0] * reach, -RIDE, FEET[i][1] * reach), out = sub(toe, origin), far = len(out);
      const direct = probe(origin, mul(out, 1 / far), far + SINK);
      let best: { point: Vec3; normal: Vec3 } | null = null, gap = Infinity;
      if (direct && (gap = off(direct.point, toe)) < Infinity) best = direct;
      if (gap < 0.25) return { ...direct!, grip: true };
      for (const [x, z] of FEEL) {
        const dir = unit([-at.up[0] + left[0] * x + at.fwd[0] * z, -at.up[1] + left[1] * x + at.fwd[1] * z, -at.up[2] + left[2] * x + at.fwd[2] * z]);
        // (From a little over the place, so a floor it's level with is under the ray and not along it.)
        const hit = probe(add(toe, mul(dir, -0.3)), dir, 0.3 + FEEL_FAR);
        const d = hit ? off(hit.point, toe) : Infinity;
        if (d < gap) { best = hit; gap = d; }
      }
      if (best) return { ...best, grip: true };
    }
    return { point: inWorld(at, FEET[i][0], -RIDE, FEET[i][1]), normal: [...at.up], grip: false };
  }

  /** Its feet set down where they belong, all at once: as it's first stood somewhere. */
  private setFeet(s: Spider, probe: Probe) {
    s.feet = LEGS.map((_, i) => {
      const f = this.foothold(s, s, s, i, probe);
      return { at: [...f.point], normal: [...f.normal], grip: f.grip, from: [...f.point], fromNormal: [...f.normal], to: [...f.point], toNormal: [...f.normal], step: null, time: STEP_TIME[0], lift: LIFT, want: [...f.point], found: f.grip };
    });
    s.tripod = 0; s.looked = 0; s.rested = 9; s.stood = 9;
  }

  /**
   * Step its feet. Feet in the air are carried along their arcs. With all six down, the tripod that has fallen
   * furthest behind where it belongs is picked up, if that's far enough: one tripod at a time, turn about. A foot
   * is set down not where it belongs now but where it will belong halfway through its time on the ground: ahead
   * of the tank as it walks, round the turn as it turns, and on the next face as it goes over a fold.
   */
  private strideFeet(s: Spider, probe: Probe, dt: number) {
    if (!s.feet.length) return;
    const setOff = s.moving && s.rested > 0.05;
    s.rested = s.moving ? 0 : s.rested + dt;
    let air = false;
    for (const [i, f] of s.feet.entries()) {
      if (f.step === null) {
        // (A foot that found nothing to stand on isn't left where it would have stood: it's held up under the
        // hull, and goes where the hull goes, until there's footing for it.)
        if (!f.grip && s.moving) { f.at = mix(f.at, inWorld(s, FEET[i][0], HELD - RIDE, FEET[i][1]), Math.min(1, 10 * dt)); f.normal = [...s.up]; }
        continue;
      }
      f.step += dt / f.time;
      // (Down: and where it belongs is looked for afresh, now, before anything is made of how far off that it is.)
      if (f.step >= 1) { f.step = null; f.at = [...f.to]; f.normal = [...f.toNormal]; s.looked = 0; if (f.grip && !s.down) this.footfalls.push(f.at); continue; }
      air = true;
      // (Its turn hasn't come yet: see RIPPLE.)
      if (f.step <= 0) continue;
      // Along the line from where it left to where it's going, lifted off both faces by the way: more when they
      // aren't the same face, by enough to clear the corner between them. It comes up quicker than it goes down.
      const k = smooth(f.step), n = unit(mix(f.fromNormal, f.toNormal, k));
      f.at = add(mix(f.from, f.to, k), mul(n, f.lift * Math.sin(Math.PI * f.step ** 0.8)));
      f.normal = n;
      // (It's on the end of a leg: picked up from far behind, it's drawn along after the hip, no further off than the leg is long.)
      const hip = this.hip(s, i), out = sub(f.at, hip), far = len(out);
      if (far > 0.98 * LEG_REACH) f.at = add(hip, mul(out, 0.98 * LEG_REACH / far));
    }
    s.stood = air ? 0 : s.stood + dt;
    // Where each foot belongs now: looked for thirty times a second, not every step.
    if ((s.looked -= dt) <= 0) {
      s.looked = 1 / 30;
      s.feet.forEach((f, i) => { if (f.step === null) { const hold = this.foothold(s, s, s, i, probe); f.want = hold.point; f.found = hold.grip; } });
    }
    if (air) return;
    // (A foot that's all but at the end of its leg can't wait its turn.)
    // (Nor can one that's held up, once there's footing under it. With none there yet it tries again as its
    // turn comes round, for there may be some where the tank will be by then; and stood still, it waits.)
    const behind = TRIPODS.map(t => Math.max(...t.map(i => {
      const f = s.feet[i];
      return f.grip ? (this.strain(s, i) > STRAIN[0] ? 9 : len(sub(f.at, f.want))) : f.found ? 9 : s.moving ? 1.01 * STEP_AT : 0;
    })));
    // How fast the ground will be going by under its feet while these are in the air: the fastest of them. (Not
    // how fast its hips are going: turning, or going round a fold, its feet have further to go than they do. And
    // not how fast it's going this moment: setting off, that's nothing yet.)
    const soon = s.moving ? this.future(s, 0.25) : s, later = s.moving ? this.future(s, 0.5) : s;
    const pace = Math.max(...FEET.map(([x, z]) => len(sub(inWorld(later, x, -RIDE, z), inWorld(soon, x, -RIDE, z))) / 0.25));
    const quick = clamp((pace - WALK) / (RUN - WALK), 0, 1), time = STEP_TIME[0] + (STEP_TIME[1] - STEP_TIME[0]) * quick;
    // Walking, a tripod is picked up once it's STEP_AT behind, but not on the heels of the other: the two are kept
    // half a stride apart, so its feet fall evenly and not in pairs. Setting off, the first goes at once. Stood
    // still a moment, any that's off its mark is squared up.
    const settle = s.moving ? clamp((STEP_AT + STRIDE_AHEAD) / (2 * Math.max(pace, 0.1)) - time * (0.5 + 2 * RIPPLE), 0, 0.35) : 0;
    const at = setOff ? 0.02 : s.moving ? STEP_AT : s.rested > REST ? SQUARE_AT : Infinity;
    // (Turn about, unless the other has fallen much further behind.)
    const next = behind[s.tripod] > at || behind[1 - s.tripod] <= at ? s.tripod : 1 - s.tripod;
    if (behind[next] <= at && !setOff || s.stood < settle && behind[next] < 9) return;
    // Where it will be as these feet come down, halfway through their time on the ground after that, and at the end of it.
    const going = s.moving && pace > 0.05, landing = going ? this.future(s, time) : s;
    const middle = going ? this.future(s, time + Math.min(0.7, STRIDE_AHEAD / pace)) : s, end = going ? this.future(s, time + Math.min(1, (STRIDE_AHEAD + STEP_AT) / pace)) : s;
    TRIPODS[next].forEach((i, order) => {
      const f = s.feet[i], hold = this.foothold(middle, landing, end, i, probe), far = len(sub(hold.point, f.at));
      f.from = [...f.at]; f.fromNormal = [...f.normal]; f.to = [...hold.point]; f.toNormal = [...hold.normal]; f.grip = hold.grip;
      f.time = time; f.step = -order * RIPPLE;
      f.lift = LIFT * clamp(far / 0.5, 0.35, 1) + 0.6 * far * (1 - Math.max(0, dot(f.fromNormal, f.toNormal)));
    });
    s.tripod = 1 - next;
  }

  // --- Its gun.
  /** Where to lay the gun for her: where she'll be when a shell gets there, and over that by what the shell falls on the way. */
  private layOn(target: Target, from: Vec3): { at: Vec3; time: number } {
    let t = len(sub(target.pos, from)) / CANNON.speed, at: Vec3 = [...target.pos];
    for (let k = 0; k < 3; k++) {
      at = [target.pos[0] + target.vel[0] * t, target.pos[1] + target.vel[1] * t + 0.5 * SHELL_GRAVITY * t * t, target.pos[2] + target.vel[2] * t];
      t = len(sub([at[0], at[1] - 0.5 * SHELL_GRAVITY * t * t, at[2]], from)) / CANNON.speed;
    }
    return { at, time: t };
  }

  private aim(s: Spider, target: Target, fair: boolean, dt: number) {
    const c = s.cannon, armed = s.parts.turret.hp > 0;
    c.cool = Math.max(0, c.cool - dt);
    const from = inWorld(s, 0, RING[0] + TRUNNION[0], RING[1]);
    let yaw = 0, pitch = 0, time = 0, on = false;
    if (armed && (s.sees || s.lastSeen)) {
      const laid = s.sees ? this.layOn(target, from) : { at: s.at, time: 0 };
      const to = inBody(s, sub(laid.at, from));
      yaw = Math.atan2(to[0], to[2]); pitch = Math.atan2(to[1], Math.hypot(to[0], to[2])); time = laid.time;
      on = true;
    } else if (armed) {
      // Nobody to lay it on: it keeps its gun level with the horizon, whichever way up the tank is, and sweeps it
      // slowly from side to side. Level is along its heading where that's near enough level itself; on a wall,
      // headed up or down, it's along the wall.
      const level = along(s.fwd, Y), side = cross(s.up, Y), facing = dot(side, gunOf(s).ahead) < 0 ? -1 : 1;
      const base = len(level) > 0.5 ? unit(level) : len(side) > 0.1 ? unit(mul(side, facing)) : s.fwd;
      const to = inBody(s, turned(base, Y, 0.8 * Math.sin(this.clock * 0.32 + s.block.min[0])));
      yaw = Math.atan2(to[0], to[2]); pitch = Math.atan2(to[1], Math.hypot(to[0], to[2]));
    }
    // (With nobody to lay it on, it sweeps the turret slowly from side to side.)
    const traverse = on ? CANNON.traverse : 0.35;
    s.turret = wrap(s.turret + clamp(wrap(yaw - s.turret), -traverse * dt, traverse * dt));
    s.pitch += clamp(clamp(pitch, PITCH[0], PITCH[1]) - s.pitch, -CANNON.elevate * dt, CANNON.elevate * dt) * (on ? 1 : 0.5);
    const d = len(sub(target.pos, from));
    const laid = on && fair && s.sees && s.hostile && d > CANNON.safe && d < CANNON.range && Math.abs(wrap(yaw - s.turret)) < 0.05 && Math.abs(pitch - s.pitch) < 0.05;
    c.aim = laid ? Math.min(1, c.aim + dt / CANNON.lock) : Math.max(0, c.aim - 1.5 * dt);
    // (Not with the crews' own standing where it would land, and not through its own legs mid-stab.)
    if (c.aim < 1 || c.cool > 0 || s.stab !== null || this.crew.friendNear(target.pos, SHELL_BLAST * BLAST_LETHAL + 1)) return;
    const gun = gunOf(s);
    // A little off, the more so the further she is: it judges her speed about right, not exactly.
    const wide = 0.004 + 0.00006 * d, err: Vec3 = [(this.rnd() - 0.5) * 2 * wide, (this.rnd() - 0.5) * wide, (this.rnd() - 0.5) * 2 * wide];
    const dir = unit(add(gun.bore, err));
    this.crew.fireShell(gun.muzzle, mul(dir, CANNON.speed), time + 0.04);
    this.shots.push({ at: gun.muzzle, dir });
    c.cool = CANNON.reload; c.aim = 0; c.since = 0;
    s.shells++;
  }

  /** Anyone on foot within reach of its forelegs gets one driven down at them: a moment's warning, then the blow. */
  private jab(s: Spider, target: Target, dt: number) {
    s.stabCool = Math.max(0, s.stabCool - dt);
    const to = sub(target.pos, s.centre), d = len(to), local = inBody(s, to);
    if (s.stab === null) {
      if (!s.hostile || s.stabCool > 0 || s.cross || target.mode !== 'ground' || d > STAB.range || local[2] < 0.55 * d) return;
      s.stab = 0;
      return;
    }
    const before = s.stab;
    s.stab += dt;
    if (before < STAB.windup && s.stab >= STAB.windup) {
      const felt = target.mode === 'ground' && d < STAB.reach && local[2] > 0.3 * d && !target.executing;
      const flat = unit(along(to, s.up));
      this.stabs.push({ at: add(inWorld(s, 0, -RIDE, 0), mul(flat, Math.min(d, 2.6))), hurt: felt ? STAB.cost : 0, push: add(mul(flat, 8), mul(s.up, 3)) });
    }
    if (s.stab >= STAB.windup + 0.45) { s.stab = null; s.stabCool = STAB.rest; }
  }

  /**
   * A wreck with nothing level under it lets go and falls, to whatever is below. It comes to rest there in a
   * moment and not at once: a ledge it was all but standing on already would otherwise have it there, and the
   * right way up, between one frame and the next.
   */
  private tumble(s: Spider, probe: Probe, dt: number) {
    const dangle = () => { for (let i = 0; i < s.feet.length; i++) { const f = s.feet[i]; f.at = inWorld(s, FEET[i][0] * 0.8, -RIDE, FEET[i][1] * 0.8); f.normal = [...s.up]; f.step = null; f.grip = false; } };
    const level = () => { s.fwd = unit(along(len(along(s.fwd, s.up)) > 0.1 ? s.fwd : [0, 0, 1], s.up)); };
    // (Wherever it was going, it thinks again once it's up.)
    if (s.route) { s.route = null; s.replan = 0; }
    if (s.settle) {
      const k = Math.min(1, 9 * dt);
      s.centre = mix(s.centre, s.settle.centre, k); s.up = unit(mix(s.up, s.settle.up, k)); level();
      if (len(sub(s.centre, s.settle.centre)) > 0.01 || angle(s.up, s.settle.up) > 0.01) { dangle(); return; }
      s.centre = s.settle.centre; s.up = s.settle.up; level();
      s.settle = null; s.adrift = 0; s.heading = [...s.fwd];
      this.setFeet(s, probe);
      return;
    }
    if (!s.fall) return;
    s.fall[1] -= GRAVITY * dt;
    const drop = -s.fall[1] * dt;
    const floor = drop > 0 ? probe(s.centre, [0, -1, 0], drop + RIDE) : null;
    if (floor && floor.normal[1] > 0.5) {
      s.settle = { centre: add(floor.point, mul(floor.normal, RIDE)), up: unit(floor.normal) };
      s.fall = null;
      this.crashes.push({ at: floor.point, wreck: s.down });
      return;
    }
    s.centre = add(s.centre, mul(s.fall, dt));
    // (It rolls belly-down as it goes.)
    s.up = unit(mix(s.up, Y, Math.min(1, 2.5 * dt)));
    level(); dangle();
    if (s.centre[1] < (this.crew.world.bottom ?? 0) - 60) { s.placed = false; s.fall = null; }
  }

  // --- Being hit.
  /** A ray into a part's own frame: about the hips, and for the turret turned with it about its ring. */
  private local(s: Spider, part: PartName, origin: Vec3, dir: Vec3): { o: Vec3; v: Vec3 } {
    const o = inBody(s, sub(origin, s.centre)), v = inBody(s, dir), b = BOXES[part];
    if (part === 'turret') {
      const sn = Math.sin(s.turret), c = Math.cos(s.turret), oz = o[2] - RING[1];
      return { o: [o[0] * c - oz * sn, o[1] - b.at[1], o[0] * sn + oz * c - (b.at[2] - RING[1])], v: [v[0] * c - v[2] * sn, v[1], v[0] * sn + v[2] * c] };
    }
    return { o: [o[0] - b.at[0], o[1] - b.at[1], o[2] - b.at[2]], v };
  }

  /** What a shot along a ray meets first: the part, and how far along. */
  trace(origin: Vec3, dir: Vec3, distance: number): { spider: Spider; part: PartName; distance: number } | null {
    let best: { spider: Spider; part: PartName; distance: number } | null = null;
    for (const s of this.spiders) {
      if (!this.active(s) || len(sub(s.centre, origin)) > distance + 5) continue;
      for (const part of PARTS) {
        const { o, v } = this.local(s, part, origin, dir), half = BOXES[part].half;
        let t0 = 0, t1 = best ? best.distance : distance, hit = true;
        for (let i = 0; i < 3 && hit; i++) {
          if (Math.abs(v[i]) < 1e-9) { hit = Math.abs(o[i]) <= half[i]; continue; }
          const a = (-half[i] - o[i]) / v[i], z = (half[i] - o[i]) / v[i];
          t0 = Math.max(t0, Math.min(a, z)); t1 = Math.min(t1, Math.max(a, z));
          hit = t0 <= t1;
        }
        if (hit) best = { spider: s, part, distance: t0 };
      }
    }
    return best;
  }

  /** Her own blow, from `at` along `dir`: the nearest part she can get a fist or a boot to. */
  strike(at: Vec3, dir: Vec3, reach: number): SpiderHit | null {
    let best: { spider: Spider; part: PartName; d: number } | null = null;
    for (const s of this.spiders) {
      if (!this.active(s) || len(sub(s.centre, at)) > 9) continue;
      for (const part of PARTS) {
        const c = partCentre(s, part), to = sub(c, at), d = len(to), size = Math.max(BOXES[part].half[0], BOXES[part].half[2]);
        if (d > reach + size) continue;
        if (d > 0.3 && (to[0] * dir[0] + to[2] * dir[2]) / Math.hypot(to[0], to[2], 1e-6) < 0.3) continue;
        // (Something still working is worth hitting before something that's already out.)
        const k = d + (s.parts[part].hp ? 0 : 3);
        if (!best || k < best.d) best = { spider: s, part, d: k };
      }
    }
    return best ? this.damage(best.spider, best.part, partCentre(best.spider, best.part)) : null;
  }

  /** A hit on one part. A turret that's gone fires no more; the hull going ends it. */
  damage(s: Spider, part: PartName, at: Vec3, amount = 1): SpiderHit {
    const p = s.parts[part];
    const hit: SpiderHit = { spider: s, part, at: [...at], broke: false, deflected: !p.hp, final: false };
    this.hits.push(hit);
    if (s.down || hit.deflected) return hit;
    p.hp = Math.max(0, p.hp - amount);
    p.struck = 0;
    // Whatever hits it, it knows where from soon enough.
    s.detection = 1; s.hostile = true;
    // Its turret knocked out, or its hull half gone (the first time): it falls back out of her sight for a while.
    if (part === 'turret' ? !p.hp : p.hp && p.hp <= PART_HP.hull / 2 && !s.hurt) {
      if (part === 'hull') s.hurt = true;
      s.cover = COVER;
      if (s.route?.kind !== 'round') s.route = null;
      s.replan = 0;
    }
    if (p.hp) return hit;
    hit.broke = true;
    s.stagger = STAGGER;
    if (part === 'hull') {
      hit.final = true; s.down = true; s.wrecked = 0; s.want = null; s.moving = false; s.speed = 0; s.cross = null;
      // On anything it can't lie on, it lets go.
      if (s.up[1] < 0.8) s.fall = mul(s.up, 1.5);
      this.destroyed++;
    }
    return hit;
  }

  /** Whether something of a given width at a point is inside one, and the way out of it across the ground. */
  touching(pos: Vec3, radius: number, foot: number, tall: number): { spider: Spider; push: [number, number] } | null {
    for (const s of this.spiders) {
      if (!s.placed) continue;
      const c = partCentre(s, 'hull'), reach = radius + SPIDER_GIRTH;
      if (foot > c[1] + 1.3 || foot + tall < c[1] - 0.7) continue;
      const dx = pos[0] - c[0], dz = pos[2] - c[2], d = Math.hypot(dx, dz);
      if (d >= reach) continue;
      const k = d > 1e-4 ? (reach - d) / d : 0;
      return { spider: s, push: d > 1e-4 ? [dx * k, dz * k] : [reach, 0] };
    }
    return null;
  }
}
