/**
 * Hand-keyed animation, retargeted: an animator's clips, keyed on one
 * skeleton, laid on another whose bones are named differently, are in
 * proportion otherwise, and rest in another pose (arms out in a T where
 * the other's hang in an A).
 *
 * Each of the target's bones follows its source bone's turn in the world:
 * at every frame it's turned from where the source bone rests to where it
 * is now, starting from the target's own rest turned to point as the
 * source's rest points. So a limb points where the animator put the
 * source's limb, whatever angle it rests at, and the chain's twist comes
 * along with it. The hips' moves (the bob, the sway, the drop into a
 * crouch) are scaled by how much longer the target's legs are.
 *
 * Fey’s motion comes from Kevin Iglesias’s Human Basic Motions (baked by
 * scripts/bake-blender-animations.py) or Quaternius’s Universal Animation
 * Library (CC0, trimmed by scripts/extract-animations.mjs).
 */
import type { Vec3 } from 'sploot';
import { Pose, decompose, qmul, sampleClip, worldMatrices, type Clip, type Joint, type Quat, type SkinnedModel, type Track } from './rig';

/** The fingers' joints, by monet's names: thumb1L … pinky3R, three to a finger, knuckle first. */
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
const fingerBones = (source: (finger: (typeof FINGERS)[number], k: 1 | 2 | 3, side: 'L' | 'R') => string) =>
  Object.fromEntries((['L', 'R'] as const).flatMap((s) => FINGERS.flatMap((f) => ([1, 2, 3] as const).map((k) => [`${f}${k}${s}`, source(f, k, s)]))));
const FINGER_JOINTS = new Set(Object.keys(fingerBones(() => '')));

/** monet's skeleton (the hiker's joint names) → the Universal Animation Library's bones (Rigify's DEF- deform bones). */
export const UAL_BONES: Record<string, string> = {
  ...fingerBones((f, k, s) => (f === 'thumb' ? `DEF-thumb.0${k}.${s}` : `DEF-f_${f}.0${k}.${s}`)),
  hips: 'DEF-hips', spine: 'DEF-spine.001', chest: 'DEF-spine.003', neck: 'DEF-neck', head: 'DEF-head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => [
    [`shoulder${s}`, `DEF-shoulder.${s}`], [`upperArm${s}`, `DEF-upper_arm.${s}`], [`lowerArm${s}`, `DEF-forearm.${s}`], [`hand${s}`, `DEF-hand.${s}`],
    [`upperLeg${s}`, `DEF-thigh.${s}`], [`lowerLeg${s}`, `DEF-shin.${s}`], [`foot${s}`, `DEF-foot.${s}`], [`toe${s}`, `DEF-toe.${s}`],
  ])),
};

/** … → Kevin Iglesias's Human Basic Motions rig's deform bones (B-…). */
export const IGLESIAS_BONES: Record<string, string> = {
  ...fingerBones((f, k, s) => (f === 'thumb' || f === 'pinky' ? `B-${f}0${k}.${s}` : `B-${f}Finger0${k}.${s}`)),
  hips: 'B-hips', spine: 'B-spine', chest: 'B-chest', neck: 'B-neck', head: 'B-head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => [
    [`shoulder${s}`, `B-shoulder.${s}`], [`upperArm${s}`, `B-upperArm.${s}`], [`lowerArm${s}`, `B-forearm.${s}`], [`hand${s}`, `B-hand.${s}`],
    [`upperLeg${s}`, `B-thigh.${s}`], [`lowerLeg${s}`, `B-shin.${s}`], [`foot${s}`, `B-foot.${s}`], [`toe${s}`, `B-toe.${s}`],
  ])),
};

/** The trunk's joints: moved as the source's are, from their own rest (not turned to point as the source's rest). */
const TRUNK = new Set(['hips', 'spine', 'chest', 'neck', 'head']);

/** Each joint's next along its chain (what it points at), by monet's names. */
const NEXT: Record<string, string> = {
  hips: 'spine', spine: 'chest', chest: 'neck', neck: 'head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => [
    [`shoulder${s}`, `upperArm${s}`], [`upperArm${s}`, `lowerArm${s}`], [`lowerArm${s}`, `hand${s}`],
    [`upperLeg${s}`, `lowerLeg${s}`], [`lowerLeg${s}`, `foot${s}`], [`foot${s}`, `toe${s}`],
    ...FINGERS.flatMap((f) => [[`${f}1${s}`, `${f}2${s}`], [`${f}2${s}`, `${f}3${s}`]]),
  ])),
};

/** Which of the source's clips become which of monet's, and how. */
export interface ClipPick {
  /** monet's name for it (idle, walk, run, air or jump, land). */
  name: string;
  /** The source clip's name. */
  from: string;
  /** A cycle of steps: started where the left foot lands (so walk and run, sharing one phase, are in step). */
  gait?: boolean;
  /** A held pose (no duration): the frame where the hips are lowest (a landing's crouch). */
  lowest?: boolean;
  /** Played once (a jump, a landing): kept to its last frame, not looped back to its first. */
  once?: boolean;
  /**
   * Straighter legs: this share (0-1) of how far bent knees have let the
   * hips down from rest is taken back, the hips raised by it and each knee
   * bent less to keep its foot where the animator put it. A standing idle's
   * soft knees read as a squat on long, slim legs.
   */
  straighten?: number;
  /**
   * How much of the arms' swing to keep (1, the default: all of it): each
   * arm joint's turn about its average over the clip, scaled, so the arms
   * keep where they hang on average and swing less (or more) about it.
   */
  arms?: number;
  /**
   * How much of the torso's twist and sway to keep (1, the default: all of
   * it): the spine's and chest's turns about their averages, scaled as
   * `arms`, so the shoulders' line turns less; the neck takes back the
   * difference, so the head moves as the animator keyed it.
   */
  torso?: number;
  /**
   * The thumbs brought in toward the fingers (0-1): this share of how far
   * each thumb spreads from its hand's fingers taken back, the thumb turned
   * at its root. A thumb held out stiff reads as tense on a hand hanging at
   * rest.
   */
  thumbs?: number;
  /**
   * The wrists straightened (0-1): this share of how far each hand bends
   * from its forearm's line taken back, the hand turned at the wrist toward
   * it (its twist, and the fingers' curl, kept). A wrist cocked in, the
   * fingers pointing at the thigh, reads as stiff on a hand hanging or
   * swinging at the side.
   */
  wrists?: number;
  /**
   * The feet lined up: each foot moved, front to back, to where the two are
   * level (as far apart side to side, and turned, as they were), the knees
   * bent to reach them. A stance with one foot back reads as off balance.
   */
  lineUpFeet?: boolean;
}

/** The arms' joints (what `ClipPick.arms` scales the swing of). */
const ARMS = ['shoulderL', 'upperArmL', 'lowerArmL', 'handL', 'shoulderR', 'upperArmR', 'lowerArmR', 'handR'];

export const UAL_CLIPS: ClipPick[] = [
  { name: 'idle', from: 'Idle_Loop' },
  { name: 'walk', from: 'Walk_Loop', gait: true },
  { name: 'run', from: 'Jog_Fwd_Loop', gait: true },
  { name: 'air', from: 'Jump_Loop' },
  { name: 'land', from: 'Jump_Land', lowest: true },
];

/** Default on-foot clips. Keep the selectable Monet moves and Soar's rig in sync. */
export const FEY_MOVES = {
  idle: { name: 'idle', from: 'Idle01', straighten: 0.7, thumbs: 0.4, wrists: 0.6, lineUpFeet: true },
  walk: { name: 'walk', from: 'Walk01', gait: true, arms: 0.45, torso: 0.45, wrists: 0.6 },
  run: { name: 'run', from: 'Run01', gait: true, arms: 0.7, wrists: 0.6 },
  sprint: { name: 'sprint', from: 'Sprint01', gait: true, wrists: 0.6 },
  jump: { name: 'jump', from: 'Jump01', once: true },
  fall: { name: 'fall', from: 'Fall01' },
  land: { name: 'land', from: 'Land01', once: true },
} satisfies Record<string, ClipPick>;
export const IGLESIAS_CLIPS: ClipPick[] = Object.values(FEY_MOVES);

/** Quaternius air loop on the Unreal mannequin rig (CC0). */
export const UAL2_BONES: Record<string, string> = {
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => FINGERS.flatMap((f) => ([1, 2, 3] as const).map((k) => [`${f}${k}${s}`, `${f}_0${k}_${s.toLowerCase()}`])))),
  hips: 'pelvis', spine: 'spine_01', chest: 'spine_03', neck: 'neck_01', head: 'Head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => {
    const x = s.toLowerCase();
    return [
      [`shoulder${s}`, `clavicle_${x}`], [`upperArm${s}`, `upperarm_${x}`], [`lowerArm${s}`, `lowerarm_${x}`], [`hand${s}`, `hand_${x}`],
      [`upperLeg${s}`, `thigh_${x}`], [`lowerLeg${s}`, `calf_${x}`], [`foot${s}`, `foot_${x}`], [`toe${s}`, `ball_${x}`],
    ];
  })),
};

export const AIR_CLIPS: ClipPick[] = [{ name: 'airIdle', from: 'Jump_Loop' }];

/**
 * Fey’s rig to the CMU motion capture skeleton (public/animations/leap.glb,
 * made by soar/scripts/bvh-to-glb.mjs from its .bvh files). It has no fingers.
 */
export const CMU_BONES: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', neck: 'Neck1', head: 'Head',
  ...Object.fromEntries((['L', 'R'] as const).flatMap((s) => {
    const x = s === 'L' ? 'Left' : 'Right';
    return [
      [`shoulder${s}`, `${x}Shoulder`], [`upperArm${s}`, `${x}Arm`], [`lowerArm${s}`, `${x}ForeArm`], [`hand${s}`, `${x}Hand`],
      [`upperLeg${s}`, `${x}UpLeg`], [`lowerLeg${s}`, `${x}Leg`], [`foot${s}`, `${x}Foot`], [`toe${s}`, `${x}ToeBase`],
    ];
  })),
};

export const LEAP_CLIPS: ClipPick[] = ['leapL', 'leapR'].map(name => ({ name, from: name, once: true }));

/** A library of hand-keyed clips to retarget: where it is, its bones, and which clips are which. */
export interface AnimationSet {
  url: string;
  bones: Record<string, string>;
  clips: ClipPick[];
}
export const ANIMATION_SETS: Record<string, AnimationSet> = {
  air: { url: `${import.meta.env.BASE_URL}animations/air.glb`, bones: UAL2_BONES, clips: AIR_CLIPS },
  leap: { url: `${import.meta.env.BASE_URL}animations/leap.glb`, bones: CMU_BONES, clips: LEAP_CLIPS },
  ual: { url: `${import.meta.env.BASE_URL}animations/ual.glb`, bones: UAL_BONES, clips: UAL_CLIPS },
  // (Baked from the pack's .blend by scripts/bake-blender-animations.py; licensed from its owner.)
  iglesias: { url: `${import.meta.env.BASE_URL}animations/iglesias.glb`, bones: IGLESIAS_BONES, clips: IGLESIAS_CLIPS },
};

const FPS = 30;

/**
 * The source's clips (`picks`), retargeted onto `target` (joints named as
 * `map`'s keys, the source's as its values). Null if either is missing a
 * bone the map needs.
 */
/**
 * `back`: how much of the target's resting arch to take out (0-1): its spine
 * and chest bones each lean back from upright at rest by this share less,
 * turned forward about the body's side, the neck keeping its own turn in the
 * world (so the head stays as upright as it rests). Every move then stands
 * on the straighter back.
 */
export function retargetClips(source: SkinnedModel, target: SkinnedModel, picks = UAL_CLIPS, map = UAL_BONES, back = 0): Clip[] | null {
  const S = source.joints, T = target.joints;
  const sIndex = new Map(S.map((j, i) => [j.name, i])), tIndex = new Map(T.map((j, i) => [j.name, i]));
  // (The fingers only where both have them: a model with none, or a library baked without them, keeps its hands as they rest.)
  const pairs = Object.entries(map)
    .filter(([t, s]) => !FINGER_JOINTS.has(t) || (tIndex.has(t) && sIndex.has(s)))
    .map(([t, s]) => [tIndex.get(t), sIndex.get(s)] as const);
  if (pairs.some(([t, s]) => t === undefined || s === undefined)) return null;
  const srcOf = new Map<number, number>(pairs as [number, number][]);
  const ti = (n: string) => tIndex.get(n)!, si = (n: string) => sIndex.get(map[n])!;
  // (The next joint along that the source has too: a neck it hasn't, say, skipped to the head.)
  const nextOf = (name: string) => { let n = NEXT[name]; while (n && !map[n]) n = NEXT[n]; return n; };

  // Both at rest, in the world.
  const sRest = frameOf(S, new Pose(S.length).rest(S));
  const tRest = frameOf(T, new Pose(T.length).rest(T));

  // Each body's up, forward and side, and the turn F taking the source's to the target's.
  const basis = (f: Frame, at: (n: string) => number) => {
    const mid = (a: string, b: string) => f.p[at(a)].map((v, k) => (v + f.p[at(b)][k]) / 2) as Vec3;
    const feet = mid('footL', 'footR'), toes = mid('toeL', 'toeR');
    const up = vnorm(sub(f.p[at('head')], feet));
    const ahead = sub(toes, feet), fwd = vnorm(sub(ahead, scale(up, dot(ahead, up))));
    return { up, fwd, side: cross(up, fwd) };
  };
  const bs = basis(sRest, si), bt = basis(tRest, ti);
  const F = qmul(qBasis(bt.side, bt.up, bt.fwd), conj(qBasis(bs.side, bs.up, bs.fwd)));
  const toTarget = (f: Frame): Frame => ({ q: f.q.map((q) => qmul(F, q)), p: f.p.map((p) => qrot(F, p)) });
  const s0 = toTarget(sRest);

  // Each mapped bone's turn from pointing as the target's rests to pointing as the source's rests.
  // (The trunk, though, keeps its own posture and only moves as the
  // source's does: straightening a spine that rests leaning back, as an
  // anime figure's neck sits behind its hips, would tip the whole figure
  // forward in every pose.)
  // (Bar the back's arch, taken out by `back`: the spine and chest bones
  // each turned forward, in the world, to lean back that share less.)
  const lean = (from: string, to: string) => {
    const d = sub(tRest.p[ti(to)], tRest.p[ti(from)]);
    return Math.atan2(dot(d, bt.fwd), dot(d, bt.up));
  };
  const straighten = new Map<string, Quat>();
  if (back) for (const [bone, to] of [['spine', 'chest'], ['chest', 'neck']]) {
    if (tIndex.has(bone) && tIndex.has(to)) straighten.set(bone, axisAngle(bt.side, -back * lean(bone, to)));
  }
  const align = new Map<number, Quat>();
  const order = T.map((_, i) => i);  // (parents first)
  for (const j of order) {
    if (!srcOf.has(j)) continue;
    const name = T[j].name, next = nextOf(name);
    if (TRUNK.has(name)) {
      align.set(j, straighten.get(name) ?? [0, 0, 0, 1]);
    } else if (next) {
      const dt = vnorm(sub(tRest.p[ti(next)], tRest.p[j]));
      const ds = vnorm(sub(s0.p[si(next)], s0.p[srcOf.get(j)!]));
      align.set(j, fromTo(dt, ds));
    } else {
      // (An end: a head, a hand, a toe; turned as its parent was.)
      align.set(j, align.get(T[j].parent) ?? [0, 0, 0, 1]);
    }
  }

  // The fingers move in their hand's own frame, not the world's: rigs rest
  // their hands twisted differently (palms down, palms in), and a finger's
  // curl must stay a curl toward the palm. Each hand's frame from its
  // knuckles (along the fingers, across the knuckles, out of the palm);
  // C takes the source hand's (in its own terms) to the target's.
  const hand = new Map<string, { t: number; s: number; C: Quat }>();
  for (const side of ['L', 'R'] as const) {
    const fingers = ['index1', 'middle1', 'pinky1'].map((f) => f + side);
    if (!fingers.every((f) => srcOf.has(tIndex.get(f) ?? -1))) continue;
    const frame = (f: Frame, at: (n: string) => number) => {
      const z = vnorm(sub(f.p[at('middle1' + side)], f.p[at('hand' + side)]));
      const a = sub(f.p[at('pinky1' + side)], f.p[at('index1' + side)]);
      const x = vnorm(sub(a, scale(z, dot(a, z))));
      return qmul(conj(f.q[at('hand' + side)]), qBasis(x, cross(z, x), z));
    };
    hand.set(side, { t: ti('hand' + side), s: si('hand' + side), C: qmul(frame(tRest, ti), conj(frame(s0, si))) });
  }
  const handOf = (name: string) => (FINGER_JOINTS.has(name) ? hand.get(name.slice(-1)) : undefined);

  // How much further the target's hips move: the length of its legs over the source's.
  const legOf = (f: Frame, at: (n: string) => number, up: Vec3) => dot(sub(f.p[at('hips')], f.p[at('footL')]), up);
  const hipScale = legOf(tRest, ti, bt.up) / legOf(s0, si, bt.up);
  const hips = ti('hips'), sHips = si('hips');

  const sPose = new Pose(S.length);
  const out: Clip[] = [];
  for (const pick of picks) {
    const clip = source.clips.find((c) => c.name === pick.from);
    if (!clip) continue;
    const n = Math.max(1, Math.round(clip.duration * FPS));
    // The target's pose at each frame: each joint's local turn, and the hips' place.
    const frames: { q: Quat[]; hips: Vec3 }[] = [];
    for (let k = 0; k < (pick.lowest || pick.once ? n + 1 : n); k++) {
      const s = toTarget(frameOf(S, sampleClip(clip, (k / n) * clip.duration, S, sPose, false)));
      const world: Quat[] = [];
      const local: Quat[] = [];
      for (const j of order) {
        const p = T[j].parent, pw: Quat = p >= 0 ? world[p] : [0, 0, 0, 1];
        const sj = srcOf.get(j);
        if (sj === undefined) {
          // Not animated: as it rests under its parent.
          world[j] = qmul(pw, T[j].r);
          local[j] = T[j].r;
          continue;
        }
        const h = handOf(T[j].name);
        if (h) {
          // (A finger: its turn under its hand since rest, from the source's hand's terms into the target's.)
          const turn = qmul(qmul(conj(s.q[h.s]), s.q[sj]), conj(qmul(conj(s0.q[h.s]), s0.q[sj])));
          const moved = qmul(qmul(h.C, turn), conj(h.C));
          world[j] = qmul(world[h.t], qmul(moved, qmul(conj(tRest.q[h.t]), tRest.q[j])));
        } else {
          world[j] = qmul(qmul(qmul(s.q[sj], conj(s0.q[sj])), align.get(j)!), tRest.q[j]);
        }
        local[j] = qnorm(qmul(conj(pw), world[j]));
      }
      const move = scale(sub(s.p[sHips], s0.p[sHips]), hipScale);
      frames.push({ q: local, hips: add(tRest.p[hips], move) });
    }
    if (pick.straighten) for (const f of frames) straightenLegs(T, f, hips, ti, bt.up, tRest, pick.straighten);
    if (pick.torso !== undefined && pick.torso !== 1) scaleTorso(frames, ti, pick.torso);
    if (pick.arms !== undefined && pick.arms !== 1) scaleSwing(frames, ARMS.map(ti).filter((j) => j !== undefined), pick.arms);
    if (pick.wrists) for (const f of frames) straightenWrists(T, f, hips, tIndex, pick.wrists);
    if (pick.thumbs) for (const f of frames) bringInThumbs(T, f, hips, tIndex, pick.thumbs);
    if (pick.lineUpFeet) for (const f of frames) lineUpFeet(T, f, hips, ti, bt.fwd);
    let keys = frames;
    if (pick.gait) {
      // Started where the left foot lands: the first frame it's down (its
      // ankle within a little of its lowest) after one it was up; or, if it
      // never leaves the floor, where it's furthest ahead of the hips.
      const at = frames.map((f) => poseFrame(T, f, hips));
      const height = at.map((f) => dot(f.p[ti('footL')], bt.up));
      const low = Math.min(...height), near = 0.025 * legOf(tRest, ti, bt.up);
      let start = height.findIndex((y, k) => y <= low + near && height[(k + n - 1) % n] > low + near);
      if (start < 0) {
        const ahead = at.map((f) => dot(sub(f.p[ti('footL')], f.p[hips]), bt.fwd));
        start = ahead.indexOf(Math.max(...ahead));
      }
      keys = [...frames.slice(start), ...frames.slice(0, start)];
    }
    if (pick.lowest) {
      const heights = frames.map((f) => dot(f.hips, bt.up));
      keys = [frames[heights.indexOf(Math.min(...heights))]];
    }
    out.push(toClip(pick.name, pick.lowest ? 0 : clip.duration, keys, T, hips, !pick.lowest && !pick.once, pick.gait));
  }
  return out;
}

/** Evenly sampled tracks, looped (the first frame again at the end) or held. */
function toClip(name: string, duration: number, frames: { q: Quat[]; hips: Vec3 }[], T: Joint[], hips: number, loop: boolean, gait = false): Clip {
  const keys = loop ? [...frames, frames[0]] : frames;
  const times = new Float32Array(keys.map((_, k) => (keys.length > 1 ? (k / (keys.length - 1)) * duration : 0)));
  const tracks: Track[] = [];
  T.forEach((_, j) => {
    const values = new Float32Array(keys.length * 4);
    let prev: Quat | null = null;
    keys.forEach((f, k) => {
      let q = f.q[j];
      if (prev && dot4(q, prev) < 0) q = q.map((v) => -v) as Quat;
      values.set(q, k * 4);
      prev = q;
    });
    // Gait contacts determine the speed used by physics and the timing
    // of step probes. Preserve those paths all the way down to the toes.
    const contact = gait && (j === hips || /^(upperLeg|lowerLeg|foot|toe)[LR]$/.test(T[j].name));
    tracks.push({ joint: j, path: 'rotation', times, values, interp: contact ? 'LINEAR' : 'SMOOTH' });
  });
  // (The hips' place, under their parent at rest.)
  const parent = T[hips].parent;
  const pf = parent >= 0 ? frameOf(T, new Pose(T.length).rest(T)) : null;
  const values = new Float32Array(keys.length * 3);
  keys.forEach((f, k) => {
    const local = pf ? qrot(conj(pf.q[parent]), sub(f.hips, pf.p[parent])) : f.hips;
    values.set(local, k * 3);
  });
  tracks.push({ joint: hips, path: 'translation', times, values, interp: gait ? 'LINEAR' : 'SMOOTH' });
  return { name, duration, tracks };
}

// --- Poses in the world.

interface Frame { q: Quat[]; p: Vec3[] }

/** Each joint's turn and place in the world. */
function frameOf(joints: Joint[], pose: Pose): Frame {
  const m = worldMatrices(joints, pose, new Float32Array(joints.length * 16));
  const q: Quat[] = [], p: Vec3[] = [];
  joints.forEach((_, j) => {
    const d = decompose(m.subarray(j * 16, j * 16 + 16));
    q.push(qnorm(d.r));
    p.push(d.t);
  });
  return { q, p };
}

/** A retargeted frame's joints in the world (for finding where the feet are). */
function poseFrame(T: Joint[], f: { q: Quat[]; hips: Vec3 }, hips: number): Frame {
  const pose = new Pose(T.length).rest(T);
  T.forEach((_, j) => pose.r.set(f.q[j], j * 4));
  const parent = T[hips].parent;
  const pf = parent >= 0 ? frameOf(T, new Pose(T.length).rest(T)) : null;
  pose.t.set(pf ? qrot(conj(pf.q[parent]), sub(f.hips, pf.p[parent])) : f.hips, hips * 3);
  return frameOf(T, pose);
}

/**
 * A frame's legs straightened (`ClipPick.straighten`): the hips raised by
 * `share` of how far they're down from rest (less, if a leg can't reach),
 * and each leg bent by two-bone IK to keep its foot where it was, turned as
 * it was, the knee in the plane it's bent in.
 */
function straightenLegs(T: Joint[], f: { q: Quat[]; hips: Vec3 }, hips: number, ti: (n: string) => number, up: Vec3, rest: Frame, share: number) {
  const w = poseFrame(T, f, hips);
  const legs = (['L', 'R'] as const).map((s) => {
    const [a, b, c] = [`upperLeg${s}`, `lowerLeg${s}`, `foot${s}`].map(ti);
    return { a, b, c, l1: Math.hypot(...sub(w.p[b], w.p[a])), l2: Math.hypot(...sub(w.p[c], w.p[b])) };
  });
  let lift = Math.max(dot(sub(rest.p[hips], w.p[hips]), up), 0) * share;
  const reach = (d: number) => legs.every((l) => Math.hypot(...sub(w.p[l.c], add(w.p[l.a], scale(up, d)))) < (l.l1 + l.l2) * 0.998);
  for (let i = 0; i < 20 && !reach(lift); i++) lift *= 0.8;
  if (!reach(lift)) return;
  f.hips = add(f.hips, scale(up, lift));
  for (const { a, b, c, l1, l2 } of legs) reachLeg(T, f, w, a, b, c, l1, l2, add(w.p[a], scale(up, lift)), w.p[c]);
}

/**
 * A frame's feet lined up front to back (`ClipPick.lineUpFeet`): each moved
 * along `fwd` to where the two are level, on average, and each leg bent by
 * two-bone IK to reach it, the foot turned as it was.
 */
function lineUpFeet(T: Joint[], f: { q: Quat[]; hips: Vec3 }, hips: number, ti: (n: string) => number, fwd: Vec3) {
  const w = poseFrame(T, f, hips);
  const legs = (['L', 'R'] as const).map((s) => {
    const [a, b, c] = [`upperLeg${s}`, `lowerLeg${s}`, `foot${s}`].map(ti);
    return { a, b, c, l1: Math.hypot(...sub(w.p[b], w.p[a])), l2: Math.hypot(...sub(w.p[c], w.p[b])) };
  });
  const ahead = legs.map((l) => dot(w.p[l.c], fwd)), level = (ahead[0] + ahead[1]) / 2;
  legs.forEach((l, i) => {
    const C = add(w.p[l.c], scale(fwd, level - ahead[i]));
    if (Math.hypot(...sub(C, w.p[l.a])) < (l.l1 + l.l2) * 0.998) reachLeg(T, f, w, l.a, l.b, l.c, l.l1, l.l2, w.p[l.a], C);
  });
}

/**
 * Leg a-b-c (hip, knee, ankle; lengths l1, l2) of frame `f` (as posed in
 * `w`) bent by two-bone IK so its hip is at A and its ankle at C, the knee
 * off the hip-to-ankle line the way it was, the foot turned as it was.
 */
function reachLeg(T: Joint[], f: { q: Quat[] }, w: Frame, a: number, b: number, c: number, l1: number, l2: number, A: Vec3, C: Vec3) {
  const B = w.p[b];
  const toC = sub(C, A), d = Math.hypot(...toC), u = scale(toC, 1 / d);
  // The way the knee bends: the knee off the hip-to-ankle line, as it was.
  const off = sub(B, w.p[a]), along = sub(w.p[c], w.p[a]), al = vnorm(along);
  const n = vnorm(sub(off, scale(al, dot(off, al))));
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(l1 * l1 - x * x, 0));
  const B2 = add(add(A, scale(u, x)), scale(n, h));
  const thigh = qmul(fromTo(vnorm(sub(B, w.p[a])), vnorm(sub(B2, A))), w.q[a]);
  const shin = qmul(fromTo(vnorm(sub(w.p[c], B)), vnorm(sub(C, B2))), w.q[b]);
  const parent = T[a].parent;
  f.q[a] = qnorm(qmul(conj(parent >= 0 ? w.q[parent] : [0, 0, 0, 1]), thigh));
  f.q[b] = qnorm(qmul(conj(thigh), shin));
  f.q[c] = qnorm(qmul(conj(shin), w.q[c]));
}

/**
 * A frame's thumbs brought in toward their fingers (`ClipPick.thumbs`):
 * each thumb's root turned, toward the way its hand's fingers point, by
 * `share` of the angle between them (the thumb's own bend kept).
 */
function bringInThumbs(T: Joint[], f: { q: Quat[]; hips: Vec3 }, hips: number, at: Map<string, number>, share: number) {
  const w = poseFrame(T, f, hips);
  for (const side of ['L', 'R']) {
    const [hand, mid, t1, t3] = ['hand', 'middle1', 'thumb1', 'thumb3'].map((n) => at.get(n + side));
    if (hand === undefined || mid === undefined || t1 === undefined || t3 === undefined) continue;
    const thumb = vnorm(sub(w.p[t3], w.p[t1])), fingers = vnorm(sub(w.p[mid], w.p[hand]));
    const axis = cross(thumb, fingers), sn = Math.hypot(...axis);
    if (sn < 1e-6) continue;
    const turn = axisAngle(scale(axis, 1 / sn), share * Math.atan2(sn, dot(thumb, fingers)));
    const parent = T[t1].parent;
    f.q[t1] = qnorm(qmul(conj(parent >= 0 ? w.q[parent] : [0, 0, 0, 1]), qmul(turn, w.q[t1])));
  }
}

/**
 * A frame's wrists straightened (`ClipPick.wrists`): each hand turned at
 * the wrist, toward the line of its forearm, by `share` of the angle
 * between the two (the shortest turn, so the hand's twist is kept; its
 * fingers turn with it, curled as they were).
 */
function straightenWrists(T: Joint[], f: { q: Quat[]; hips: Vec3 }, hips: number, at: Map<string, number>, share: number) {
  const w = poseFrame(T, f, hips);
  for (const side of ['L', 'R']) {
    const [fore, hand, mid] = ['lowerArm', 'hand', 'middle1'].map((n) => at.get(n + side));
    if (fore === undefined || hand === undefined || mid === undefined) continue;
    const arm = vnorm(sub(w.p[hand], w.p[fore])), points = vnorm(sub(w.p[mid], w.p[hand]));
    const axis = cross(points, arm), sn = Math.hypot(...axis);
    if (sn < 1e-6) continue;
    const turn = axisAngle(scale(axis, 1 / sn), share * Math.atan2(sn, dot(points, arm)));
    const parent = T[hand].parent;
    f.q[hand] = qnorm(qmul(conj(parent >= 0 ? w.q[parent] : [0, 0, 0, 1]), qmul(turn, w.q[hand])));
  }
}

/** The joints' turns (under their parents) about their average over the frames, scaled by `k`. */
function scaleSwing(frames: { q: Quat[] }[], joints: number[], k: number) {
  for (const j of joints) {
    // (The average: summed on one side of the sphere, normalised.)
    const sum: Quat = [0, 0, 0, 0];
    const ref = frames[0].q[j];
    for (const f of frames) {
      const q = f.q[j], s = dot4(q, ref) < 0 ? -1 : 1;
      for (let c = 0; c < 4; c++) sum[c] += q[c] * s;
    }
    const mean = qnorm(sum);
    for (const f of frames) f.q[j] = qnorm(qmul(mean, power(qmul(conj(mean), f.q[j]), k)));
  }
}

/** The spine's and chest's swing scaled by `k` (scaleSwing), the neck's world turn kept. */
function scaleTorso(frames: { q: Quat[] }[], ti: (name: string) => number | undefined, k: number) {
  const spine = ti('spine'), chest = ti('chest'), neck = ti('neck');
  if (spine === undefined || chest === undefined) return;
  const under = (f: { q: Quat[] }) => qmul(f.q[spine], f.q[chest]);
  const neckWas = neck === undefined ? [] : frames.map((f) => qmul(under(f), f.q[neck]));
  scaleSwing(frames, [spine, chest], k);
  if (neck !== undefined) frames.forEach((f, i) => { f.q[neck] = qnorm(qmul(conj(under(f)), neckWas[i])); });
}

/** A turn of `angle` (radians) about the unit `axis`. */
function axisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** A turn `k` times as far (about the same axis). */
function power(q: Quat, k: number): Quat {
  const r: Quat = q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
  const half = Math.acos(Math.min(r[3], 1)), sn = Math.sin(half);
  if (sn < 1e-6) return [0, 0, 0, 1];
  const m = Math.sin(half * k) / sn;
  return [r[0] * m, r[1] * m, r[2] * m, Math.cos(half * k)];
}

// --- Vectors and quaternions.

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dot4 = (a: Quat, b: Quat) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vnorm = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const qnorm = (q: Quat): Quat => { const l = Math.hypot(...q) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
const qrot = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
/** The shortest turn taking direction a to b (both unit length). */
function fromTo(a: Vec3, b: Vec3): Quat {
  const c = cross(a, b), w = 1 + dot(a, b);
  if (w < 1e-6) {
    // Opposite: half a turn about any axis across a.
    const axis = vnorm(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
    return [axis[0], axis[1], axis[2], 0];
  }
  return qnorm([c[0], c[1], c[2], w]);
}
/** The turn taking x, y, z to these (orthonormal, right-handed). */
function qBasis(x: Vec3, y: Vec3, z: Vec3): Quat {
  const t = x[0] + y[1] + z[2];
  let q: Quat;
  if (t > 0) { const s = 0.5 / Math.sqrt(t + 1); q = [(y[2] - z[1]) * s, (z[0] - x[2]) * s, (x[1] - y[0]) * s, 0.25 / s]; }
  else if (x[0] > y[1] && x[0] > z[2]) { const s = 2 * Math.sqrt(1 + x[0] - y[1] - z[2]); q = [0.25 * s, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s]; }
  else if (y[1] > z[2]) { const s = 2 * Math.sqrt(1 + y[1] - x[0] - z[2]); q = [(y[0] + x[1]) / s, 0.25 * s, (z[1] + y[2]) / s, (z[0] - x[2]) / s]; }
  else { const s = 2 * Math.sqrt(1 + z[2] - x[0] - y[1]); q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, 0.25 * s, (x[1] - y[0]) / s]; }
  return qnorm(q);
}
