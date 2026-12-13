import { Flyer, type Controls } from '../src/flight';
import { RAG_POINTS, type RagName } from '../src/ragdoll';
import { makeWorld, sampleUpdraft, type Updraft, type UpdraftKind, type Vec3, type World } from '../src/world';

export const DT = 1 / 120;
/** The game's world, but with ground at y = 0 (the game's has none: test/world.test.ts tries that), as the tests of landing, crashing and the ragdoll want. */
export const world: World = { ...makeWorld(), bottom: undefined };
/** Nothing in it: no blocks, no updrafts, the ground far below wherever you start. */
export const empty: World = { ...world, blocks: [], updrafts: [] };
/** The updrafts with nothing to fly into. */
export const openSky: World = { ...world, blocks: [] };

type Keys = Partial<Controls> & { forward?: boolean; back?: boolean; left?: boolean; right?: boolean };
export const keys = ({ forward, back, left, right, ...held }: Keys = {}): Controls => ({
  moveForward: Number(!!forward) - Number(!!back), moveRight: Number(!!right) - Number(!!left),
  shift: false, jump: false, cameraYaw: 0, ...held,
});
export const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const deg = (r: number) => (r * 180) / Math.PI;
/** How steeply a vector climbs (radians above level). */
export const climb = (v: Vec3) => Math.atan2(v[1], Math.hypot(v[0], v[2]));
/** The compass heading of a vector (radians about y; 0 is +z). */
export const heading = (v: Vec3) => Math.atan2(v[0], v[2]);
export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A flyer already flying: at pos, moving at vel, the suit open. */
export function flying(w: World, pos: Vec3, vel: Vec3): Flyer {
  const f = new Flyer(w);
  f.pos = [...pos]; f.prevPos = [...pos]; f.vel = [...vel];
  f.yaw = heading(vel);
  (f as unknown as { openSuit(): void }).openSuit();
  f.suit = 1;
  return f;
}

/** Steps a flyer for some seconds with the keys held (or a function giving them each step); stops early if `until` says so. Returns the seconds run. */
export function run(f: Flyer, seconds: number, c: Controls | ((f: Flyer, t: number) => Controls) = keys(), until?: (f: Flyer) => boolean): number {
  const n = Math.round(seconds / DT);
  for (let k = 0; k < n; k++) {
    f.step(typeof c === 'function' ? c(f, k * DT) : c, DT);
    if (until?.(f)) return (k + 1) * DT;
  }
  return seconds;
}

/** In a steady glide, high in the empty world. */
export function gliding(): Flyer {
  const f = flying(empty, [0, 5000, 0], [0, -14, 58]);
  run(f, 12);
  return f;
}

/** The tallest updraft of a kind. */
export const tallest = (kind: UpdraftKind): Updraft => world.updrafts.filter((u) => u.kind === kind).sort((a, b) => b.points.at(-1)!.pos[1] - a.points.at(-1)!.pos[1])[0];

/** A flyer set on an updraft's centreline, a little way up it, moving along it. */
export function onLine(u: Updraft, speed = 55, at = 8): Flyer {
  const { pos, tangent: t } = sampleUpdraft(u, at);
  return flying(openSky, pos, [t[0] * speed, t[1] * speed, t[2] * speed]);
}

/** Her joints about her hips, standing with her arms out (+x her left, +z her front). */
export const STANCE = (() => {
  const p: Partial<Record<RagName, Vec3>> = { hips: [0, 0, 0], chest: [0, 0.3, 0], neck: [0, 0.5, 0], head: [0, 0.6, 0], crown: [0, 0.75, 0] };
  for (const [s, x] of [['L', 1], ['R', -1]] as const) {
    p[`upperArm${s}`] = [0.18 * x, 0.45, 0]; p[`lowerArm${s}`] = [0.45 * x, 0.45, -0.02]; p[`hand${s}`] = [0.7 * x, 0.45, 0]; p[`middle1${s}`] = [0.78 * x, 0.45, 0];
    p[`upperLeg${s}`] = [0.1 * x, -0.05, 0]; p[`lowerLeg${s}`] = [0.1 * x, -0.48, 0.02]; p[`foot${s}`] = [0.1 * x, -0.9, 0]; p[`toe${s}`] = [0.1 * x, -0.93, 0.14];
  }
  return Object.fromEntries(RAG_POINTS.map((n) => [n, p[n]!])) as Record<RagName, Vec3>;
})();
