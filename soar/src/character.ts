/**
 * Nessa, animated. On foot and in a jump she moves as monet's Emma does: Kevin
 * Iglesias's hand-keyed idle, walk, run, jump, fall and landing, retargeted
 * onto her by monet's own code (../monet/src/retarget.ts, rig.ts). Flying,
 * she's posed by hand each frame, spread in the suit, and the two are blended
 * by how open the suit is, so it sweeps open out of the jump and folds back
 * into the landing.
 *
 * Standing, walking and running are blended by speed, walk and run sharing
 * one phase advanced by the ground covered over the clips' own stride, so the
 * feet keep pace with the ground. In the air the jump clip is held at the
 * moment that matches how fast she's rising or falling (pushing off, tucked
 * at the top, reaching down), crossing to the fall loop if the fall goes on.
 * Landing plays the landing clip from where its feet touch, deeper the longer
 * the fall. Her lowest foot is kept on the floor whatever the blend makes of
 * the legs.
 *
 * Flying (`flyPose`): arms out a little ahead of the shoulders, elbows soft,
 * hands flat; legs apart, knees soft, toes pointed; back arched and head up
 * looking ahead. Diving sweeps the arms back into a delta and brings the legs
 * together; flaring pushes the arms forward and down, arches harder and
 * bends the knees; banking dips the inside arm, lifts the outside one and
 * turns the head into the turn; tucking pulls it all in. The suit's fabric
 * buffets more the faster she goes, and an updraft lifts the wings.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Dynamics } from '../../monet/src/dynamics';
import { loadGltf } from '../../monet/src/gltf';
import { IGLESIAS_BONES, retargetClips, type ClipPick } from '../../monet/src/retarget';
import { Pose, blendPoses, sampleClip, worldMatrices, type Clip, type Joint, type Quat } from '../../monet/src/rig';
import { GETUP_CLIP, GETUP_RATE, GETUP_SETTLE, GETUP_WAIT, LANDING_TIME, ATTACKS, type Flyer } from './flight';

import { CMU_BONES, UAL2_BONES } from './clips';
import { RAG_POINTS, Ragdoll, ragdollReady, warmRagdoll, type RagName, type RagPart } from './ragdoll';
import { Shawl } from './shawl';
import { charcoalMaterial, loadCharcoal } from './charcoal';
import type { Vec3 } from './world';

const HEIGHT = 1.7;

/** The clips she uses, as monet's Character panel picks them by default. */
const PICKS: ClipPick[] = [
  { name: 'idle', from: 'Idle01', straighten: 0.7, thumbs: 0.4, wrists: 0.6, lineUpFeet: true },
  { name: 'walk', from: 'Walk01', gait: true, arms: 0.45, torso: 0.45, wrists: 0.6 },
  { name: 'run', from: 'Run01', gait: true, arms: 0.7, wrists: 0.6 },
  { name: 'sprint', from: 'Sprint01', gait: true, wrists: 0.6 },
  { name: 'jump', from: 'Jump01', once: true },
  { name: 'fall', from: 'Fall01' },
  { name: 'land', from: 'Land01', once: true },
];

/** How fast the pack's get-ups play, of the pace they were keyed at. */
const RISE_PACE = 0.8;
/** The air loop's movement over a jump: how much of it (1: as the animator keyed it), and how fast it's played. */
const AIR_LIFE = 1.7, AIR_PACE = 1.25;
/** How long (s) she takes to go into the flight pose as the suit opens, and out of it. */
const SUIT_OPENS = 0.6, SUIT_SHUTS = 0.3;
/** When in the captured jump (s) she leaves the ground, and when she's in the middle of its flight, at full stride. */
const LEAP_OFF = 0.19, LEAP_MID = 0.38, LEAP_PUSH = LEAP_MID - LEAP_OFF;
/** Where in the take's flight (s) she eases to a stop, and how far (radians) she leans into the jump: each off a run, and off a sprint. */
const LEAP_HANG = [0.42, 0.5], LEAP_LEAN = [0.12, 0.4];
const MORE_PICKS: ClipPick[] = [
  { name: 'getup', from: 'LayToIdle', once: true },
];

/** The blend now, for the HUD: each part's weight (0-1), and what the flight pose is doing. */
export interface AnimState {
  idle: number; walk: number; run: number; sprint: number; jump: number; /** How much of a running jump's stride is in the jump. */ leap: number; roll: number; brake: number; fall: number; land: number; suit: number;
  /** The ground speed the gait is for (m/s), and the gait's phase (0-1). */
  speed: number; phase: number;
  /** Flight: sweep (-1 diving … 1 flaring), bank (-1 … 1), tuck, fabric buffet and updraft lift (0-1). */
  sweep: number; bank: number; tuck: number; buffet: number; gust: number;
}

export class Character {
  readonly root = new THREE.Group();
  readonly wings = new Shawl();
  readonly state: AnimState = { idle: 1, walk: 0, run: 0, sprint: 0, jump: 0, leap: 0, roll: 0, brake: 0, fall: 0, land: 0, suit: 0, speed: 0, phase: 0, sweep: 0, bank: 0, tuck: 0, buffet: 0, gust: 0 };
  /** The pace (m/s) her walk, run and sprint were keyed at, once loaded. */
  readonly pace = { walk: 1.7, run: 3.6, sprint: 6 };
  ready = false;
  /** For looking at a clip on her (from the console: soar.nessa.preview = { clip: 'leapR', t: 0.5 }). */
  preview: { clip: string; t: number } | null = null;

  private bones = new Map<string, THREE.Bone>();
  /** Joint index → the three.js bone it drives. */
  private boneOf: (THREE.Bone | null)[] = [];
  private J: Joint[] = [];
  private index = new Map<string, number>();
  private clips: Record<string, Clip | null> = {};
  private P!: Record<'idle' | 'walk' | 'run' | 'sprint' | 'ground' | 'jump' | 'fall' | 'air' | 'land' | 'fly' | 'out' | 'tmp' | 'key' | 'limp' | 'strike' | 'from', Pose>;
  private world = new Float32Array(0);
  /** Model units: the figure's height, the feet's and hips' rest heights; the scale to metres. */
  private unit = { height: 1, foot: 0, hips: 0, scale: 1 };
  private stride = { walk: 1, run: 2, sprint: 3 };
  private jumpMarks: { rise: number; top: number; touch: number } | null = null;
  private landAt = 0;
  private landDip = 0;

  private time = 0;
  /** Her hair, swinging on its chains (monet's dynamics), in the wind; its joints; the figure (for its matrix); scratch. */
  private dynamics: Dynamics | null = null;
  private hairJoints: number[] = [];
  private longLocks: number[][] = [];
  private sharedSwing = new Float32Array(0);
  private figure: THREE.Object3D | null = null;
  private hairWorld = new Float32Array(0);
  private velBefore: Vec3 | null = null;
  private readonly m4 = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
  private readonly v3 = new THREE.Vector3();
  private readonly s3 = new THREE.Vector3();
  private idleTime = 0;
  private airTime = 0;
  private airT = 0;
  private riseSpeed = 0;
  private landClock = Infinity;
  private landDepth = 0;
  private lastMode = '';
  private lay = 0;
  /** Time since the suit opened (the deploy plays over its first second), and how far into reaching for a landing (0-1). */
  private flyClock = 0;
  private prep = 0;
  private bodyQ = new THREE.Quaternion();
  private lean = 0;
  private speedBefore = 0;
  private gust = 0;
  /** How the ragdoll left her lying (its trunk's turn), and that turn as seen from standing upright, for getting up. */
  private limpQ = new THREE.Quaternion();
  /** Her root's and every bone's world turn at the moment of the crash (and each bone's parent's). */
  private limp0: { root: THREE.Quaternion; bones: (THREE.Quaternion | null)[]; parents: (THREE.Quaternion | null)[] } | null = null;
  private parts: (RagPart | undefined)[] = [];
  private noRagdoll = false;
  /** A running jump: how much of the stride's carried through the air (0-1), and where in the stride she is. */
  private leap = 0;
  private striking = 0;
  private strikeT = 0;
  private strikeW = 0;
  private strikeMix = 1;
  /**
   * The flinch: her trunk knocked away from what hit her and springing back (radians about her own x, y and z, and
   * how fast each is going), and how long since the hit when last looked (to see a new one).
   */
  private recoil = { a: [0, 0, 0] as V3, v: [0, 0, 0] as V3, since: 99 };
  private flinchPoses: { from: Pose; key: Pose } | null = null;
  private kickPose: Pose | null = null;
  private wasFlying = false;
  private airClock = 0;
  private airLife = 0;
  /** The air loop's first frame: its movement is measured from here. */
  private airRef!: Pose;
  /** The suit's opening as she shows it: a clock (0-1) and its eased value. */
  private opening = 0;
  private opened = 0;
  private lastBank = 0;
  private bankRate = 0;
  /** How long (s) the running jump she's in will be in the air. */
  private leapLead: 'L' | 'R' = 'R';
  private leapAmount = 0;
  private leapFast = 0;
  private leapT = 0;
  private flew = false;
  private wakeTurn = new THREE.Quaternion();
  /** The clip she's getting up by (off her back, or off her front). */
  private rising: Clip | null = null;
  private restWorld!: Float32Array;
  /** The flight pose's springs (each limb's aim, and the head's look). */
  private springs = new Map<string, { p: V3; v: V3 }>();
  /** Each hand's axes in its own frame: along the fingers, the line they curl about, out of the palm, and the thumb's curl. */
  private handAxes = new Map<string, { curl: V3; normal: V3; thumb: V3 }>();

  async load(modelUrl: string, animationsUrl: string, moreUrl: string, leapUrl: string, airUrl: string, movesUrl?: string) {
    const [gltf, target, source, more, leaps, airs, grain] = await Promise.all([new GLTFLoader().loadAsync(modelUrl), loadGltf(modelUrl, { images: false }), loadGltf(animationsUrl), loadGltf(moreUrl), loadGltf(leapUrl), loadGltf(airUrl), loadCharcoal(), ragdollReady]);
    try { warmRagdoll(); } catch { /* (She'll crash without it, a frame slower the first time.) */ }
    charcoalMaterial(this.wings.material, grain);
    const model = gltf.scene;
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone);
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh) {
        mesh.frustumCulled = false;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const flat = mats.map((m) => {
          const s = m as THREE.MeshStandardMaterial;
          if (s.map) s.map.anisotropy = 8;
          const material = new THREE.MeshLambertMaterial({ map: s.map, color: s.color, alphaTest: s.alphaTest, side: s.side });
          return charcoalMaterial(material, grain, s.name === 'portrait');
        });
        mesh.material = Array.isArray(mesh.material) ? flat : flat[0];
      }
    });

    // The clips, retargeted onto her skeleton as monet does (her arched back straightened by 40%, as monet's straightenBack).
    const J = (this.J = target.joints);
    J.forEach((j, i) => this.index.set(j.name, i));
    this.boneOf = J.map((j) => this.bones.get(j.name) ?? null);
    const clips = retargetClips(source, target, PICKS, IGLESIAS_BONES, 0.4);
    if (!clips) throw new Error('soar: Emma or the animations are missing a bone');
    for (const c of clips) this.clips[c.name] = c;
    // Getting up off the ground: an animator's clip too (Quaternius's Universal Animation Library 2, CC0), from lying on her back to standing.
    // An animator's air loop (Quaternius's Universal Animation Library, CC0): only its movement is used, laid over a running jump's stride.
    const air = retargetClips(airs, target, [{ name: 'airIdle', from: 'Jump_Loop' }], UAL2_BONES, 0.4);
    if (!air) throw new Error('soar: Emma or the air loop is missing a bone');
    for (const c of air) this.clips[c.name] = c;
    this.airRef = sampleClip(this.clips.airIdle!, 0, J, new Pose(J.length));
    // More of Kevin Iglesias's moves, if they're there (public/animations/moves.glb, baked from his Human Basic
    // Motions and Human Melee Animations packs): a landing roll, getting up off her back and off her front,
    // her punches and kicks, a flinch. Without them she rolls by hand-keyed poses, gets up one way and has no melee.
    if (movesUrl) {
      try {
        const moves = retargetClips(await loadGltf(movesUrl, { travels: ['standUp', 'standUpFront'] }), target, ['roll', 'standUp', 'standUpFront', 'punch1', 'punch2', 'punch3', 'kick1', 'kick2', 'hit'].map((n) => ({ name: n, from: n, once: true })), IGLESIAS_BONES, 0.4);
        if (moves) for (const c of moves) this.clips[c.name] = c;
      } catch { /* (none: she does without) */ }
    }
    const mocap = retargetClips(leaps, target, ['leapL', 'leapR'].map((n) => ({ name: n, from: n, once: true })), CMU_BONES, 0.4);
    if (!mocap) throw new Error('soar: Emma or the leap is missing a bone');
    for (const c of mocap) this.clips[c.name] = c;
    const extra = retargetClips(more, target, MORE_PICKS, UAL2_BONES, 0.4);
    if (!extra) throw new Error('soar: Emma or the get-up animation is missing a bone');
    for (const c of extra) this.clips[c.name] = c;
    const n = J.length;
    this.P = { idle: new Pose(n), walk: new Pose(n), run: new Pose(n), sprint: new Pose(n), ground: new Pose(n), jump: new Pose(n), fall: new Pose(n), air: new Pose(n), land: new Pose(n), fly: new Pose(n), out: new Pose(n), tmp: new Pose(n), key: new Pose(n), limp: new Pose(n), strike: new Pose(n), from: new Pose(n) };
    this.world = new Float32Array(n * 16);

    // Each hand's axes (her joints rest unturned, so they're the same in the hand's frame as in hers).
    for (const side of ['L', 'R']) {
      const t = (n: string) => this.J[this.index.get(n + side)!].t as unknown as V3;
      const along = norm(t('middle1'));
      const a = sub3(t('index1'), t('pinky1'));
      const across = norm(sub3(a, scale3(along, dot3(a, along))));
      // (Curling bends a finger toward the palm: about the knuckle line, the way that turns it toward the palm's side, down at rest.)
      let curl = across, normal = norm(cross3(along, across));
      if (normal[1] > 0) normal = scale3(normal, -1);
      if (dot3(cross3(curl, along), normal) < 0) curl = scale3(curl, -1);
      const thumbDir = norm(t('thumb2'));
      let thumb = norm(cross3(thumbDir, normal));
      if (dot3(cross3(thumb, thumbDir), along) < 0) thumb = scale3(thumb, -1);
      this.handAxes.set(side, { curl, normal, thumb });
    }

    // Her size, from the mesh; scaled to 1.7 m, her hips at the root's origin.
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const height = box.max.y - box.min.y;
    const scale = HEIGHT / height;
    worldMatrices(J, new Pose(n).rest(J), this.world);
    this.restWorld = this.world.slice();
    this.unit = { height, scale, foot: this.lowestFoot(), hips: this.y('hips') };
    model.scale.setScalar(scale);
    model.position.set(0, -this.unit.hips * scale, 0);
    this.root.add(model);
    this.figure = model;
    // Her hair's chains (hair_*), swung by monet's dynamics: only the hair (no cloth here).
    this.hairJoints = J.map((j, i) => (/^hair_/.test(j.name) && this.boneOf[i] && j.parent >= 0 ? i : -1)).filter((i) => i >= 0);
    this.longLocks = [];
    for (const j of this.hairJoints) {
      const lock = /^hair_Long(\d+)_/.exec(J[j].name);
      if (lock) (this.longLocks[Number(lock[1])] ??= []).push(j);
    }
    this.sharedSwing = new Float32Array(this.longLocks[0]?.length ?? 0);
    if (this.hairJoints.length) {
      this.dynamics = new Dynamics(target, this.restWorld, false);
      this.hairWorld = new Float32Array(this.world.length);
    }

    // What the clips are like: their strides, the jump's moments, where the landing touches down.
    this.stride.walk = this.measureStride(this.clips.walk!) ?? 0.8;
    this.stride.run = this.measureStride(this.clips.run!) ?? 1.5;
    this.pace.walk = (this.stride.walk * HEIGHT) / this.clips.walk!.duration;
    this.pace.run = (this.stride.run * HEIGHT) / this.clips.run!.duration;
    this.stride.sprint = this.measureStride(this.clips.sprint!) ?? 2.2;
    this.pace.sprint = (this.stride.sprint * HEIGHT) / this.clips.sprint!.duration;
    this.jumpMarks = this.measureJump(this.clips.jump!);
    const land = this.clips.land!;
    this.landAt = this.measureTouch(land);
    const lh = this.heights(land).slice(Math.round(this.landAt * 30));
    this.landDip = lh.length ? Math.max(this.unit.hips - Math.min(...lh.map((x) => x.hips)), 0) / height : 0;
    this.ready = true;
  }

  /** Her hips' height over her soles, standing (m). */
  get hipHeight() { return (this.unit.hips - this.unit.foot) * this.unit.scale + SOLE; }

  /** How much higher her left foot is than her right, in the pose just drawn (figure heights): it changes sign as each foot comes down. */
  get feet() { return this.ready ? (this.y('footL') - this.y('footR')) / this.unit.height : 0; }

  update(f: Flyer, dt: number) {
    if (!this.ready) return;
    this.time += dt;
    if (f.mode === 'crashed') {
      this.dynamics?.reset(); this.velBefore = null;
      // (If her ragdoll can't be built or stepped, say why once and carry on without it: the flyer then puts her back at
      // the checkpoint after a moment, instead of the whole game stopping on the error.)
      if (this.noRagdoll) return;
      try { this.limp(f); this.updateWings(f, dt); return; } catch (e) {
        this.noRagdoll = true;
        f.ragdoll = null;
        console.error('soar: the ragdoll failed, so crashes go straight back to the checkpoint. Is @dimforge/rapier3d-compat the version in package.json? Run npm install.', e);
        return;
      }
    }
    if (this.lastMode === 'crashed' && f.mode === 'ground' && f.landing === 'getup') {
      // Getting up: her standing frame now, the ragdoll's lie as a turn from it, and how far below standing her hips are.
      // Which get-up: off her back or off her front, as she lies; and she gets up along the way she lies (her head
      // where the clip's is), not swung round on the floor to wherever she happened to be heading.
      const lie = this.lieOf(this.P.limp, this.limpQ);
      this.rising = (lie.up ? this.clips.standUp : this.clips.standUpFront ?? this.clips.standUp) ?? this.clips.getup!;
      if (this.rising !== this.clips.getup && lie.flat) {
        const first = this.lieOf(sampleClip(this.rising, 0, this.J, this.P.key, false), new THREE.Quaternion());
        f.yaw = lie.head - first.head;
      }
      const upright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.yaw);
      this.bodyQ.copy(upright);
      this.wakeTurn.copy(upright.clone().invert().multiply(this.limpQ));
      this.lean = 0;
    }
    if (f.getUp) {
      // Come round on the ground: up out of a deep crouch.
      f.getUp = false;
      this.landDepth = 1; this.landClock = 0; this.airTime = 0;
    }
    const st = this.state, C = this.clips, P = this.P, J = this.J;
    const flying = f.mode === 'flying';
    const inAir = f.mode === 'air' || flying;

    // --- On foot: the blend space by speed (stand → walk → run → sprint), one phase for all three gaits.
    const hs = Math.hypot(f.vel[0], f.vel[2]);
    // (A landing's skid at flying speed: the legs no faster than a sprint.)
    const target = f.mode === 'ground' ? Math.min(hs, this.pace.sprint * 1.7) : 0;
    st.speed += (target - st.speed) * (1 - Math.exp(-dt * 10));
    const pc = this.pace, clamp = (x: number) => Math.min(Math.max(x, 0), 1);
    const w = Math.min(st.speed / pc.walk, 1);
    const r = clamp((st.speed - pc.walk) / (pc.run - pc.walk));
    const sp = clamp((st.speed - pc.run) / (pc.sprint - pc.run));
    st.idle = 1 - w; st.walk = w * (1 - r); st.run = w * r * (1 - sp); st.sprint = w * r * sp;
    const run = st.run + st.sprint;
    const stride = w > 1e-3 ? ((this.stride.walk * st.walk + this.stride.run * st.run + this.stride.sprint * st.sprint) / w) * HEIGHT : this.stride.walk * HEIGHT;
    st.phase = (st.phase + (st.speed * dt) / stride) % 1;
    this.idleTime += dt;
    sampleClip(C.idle!, this.idleTime, J, P.idle);
    sampleClip(C.walk!, st.phase * C.walk!.duration, J, P.walk);
    sampleClip(C.run!, st.phase * C.run!.duration, J, P.run);
    sampleClip(C.sprint!, st.phase * C.sprint!.duration, J, P.sprint);
    blendPoses(P.ground, [[P.idle, st.idle], [P.walk, st.walk], [P.run, st.run], [P.sprint, st.sprint]]);

    // --- In the air, and landing.
    if (inAir) {
      if (this.airTime === 0) this.riseSpeed = 0;
      this.airTime += dt;
      this.riseSpeed = Math.max(this.riseSpeed, Math.min(f.vel[1], 8));
    } else {
      if (this.airTime > 0.15) {
        // Deeper the longer the fall (all of it after a 0.6 s hop), the hips
        // dropping no more than 12% of her height, half as deep on the move.
        // Off a flight it goes by how fast she came in: a full crouch slow, a
        // light one as she runs it out, none for a roll (she tucks instead).
        const moving = Math.min(1, st.speed / this.pace.walk);
        // (And deeper the harder she came down.)
        // (The keyed landings, a roll, the four-point landing, a fall, take it themselves.)
        const kind = f.landing === 'soft' ? 1 : f.landing === 'run' ? 0.5 : 0;
        const hard = Math.min(1, 0.35 + f.landDrop / 12);
        this.landDepth = Math.min(this.airTime / 0.6, 1) * Math.min(1, 0.12 / Math.max(this.landDip, 1e-3)) * (1 - 0.4 * moving) * kind * hard;
        this.landClock = 0;
      }
      this.airTime = 0;
    }
    const land = C.land!;
    this.landClock += dt;
    const left = land.duration - this.landAt, x = this.landClock / left;
    st.land = x >= 1 ? 0 : this.landDepth * (x < 0.6 ? 1 : 0.5 + 0.5 * Math.cos(((x - 0.6) / 0.4) * Math.PI));
    if (st.land > 0) {
      sampleClip(land, Math.min(this.landAt + this.landClock, land.duration), J, P.land, false);
      blendPoses(P.tmp, [[P.ground, 1 - st.land], [P.land, st.land]]);
      P.ground.copy(P.tmp);
    }
    const air = inAir && this.airTime > 0.06 ? 1 : 0;
    // (Out of a leap she takes a little longer to be running again: its landing stride plays out under the blend.)
    const airW = (st.jump + st.fall) + (air - (st.jump + st.fall)) * (1 - Math.exp(-dt * 12));
    // The jump by how fast she's rising or falling; the fall loop once she's been falling a while.
    const J0 = this.jumpMarks;
    if (J0 && inAir) {
      const ref = Math.max(this.riseSpeed, 3);
      const s = Math.max(-1, Math.min(f.vel[1] / ref, 1));
      const want = s > 0 ? J0.top + (J0.rise - J0.top) * s : J0.top + (J0.touch - J0.top) * Math.min(-s * 1.4, 1);
      this.airT = this.airTime <= dt ? want : this.airT + (want - this.airT) * (1 - Math.exp(-dt * 14));
    }
    const falling = inAir ? Math.min(1, Math.max(0, (-f.vel[1] - 6) / 6)) : 0;
    st.fall = airW * falling;
    st.jump = airW - st.fall;
    sampleClip(C.jump!, J0 ? this.airT : 0, J, P.jump, false);
    if (inAir) this.airClock += dt;
    sampleClip(C.fall!, this.time, J, P.fall);
    blendPoses(P.air, [[P.jump, 1 - falling], [P.fall, falling]]);
    // A running jump: one captured take (a run and jump from the CMU
    // Graphics Lab Motion Capture Database's action takes), played once at
    // the pace it was captured, from her push-off to the middle of its
    // flight, and kept there: off the foot that's down in her run, into a
    // long stride. How much of it is settled as she leaves the ground (by
    // how fast she's running; none from a standstill) and doesn't change
    // in the air, bar a long fall taking over. Opening the suit changes
    // nothing here: the flight pose comes in over it by the suit's own blend.
    if (inAir && this.airTime <= dt * 1.5) {
      const across = Math.hypot(f.vel[0], f.vel[2]);
      this.leapAmount = f.mode === 'air' ? smooth01((across - this.pace.walk) / Math.max(0.5, this.pace.run - this.pace.walk)) : 0;
      this.leapLead = st.phase < 0.5 ? 'R' : 'L';
      // (And how hard a jump it is: a run's, or a sprint's, flung further out and leant into more.)
      this.leapFast = clamp((across - this.pace.run) / Math.max(0.5, this.pace.sprint - this.pace.run));
      this.flew = false;
    }
    if (flying) this.flew = true;
    // Landing is one question: did she fly? If she did, the flight's landing has it (above). If not, she's
    // back in her run on the foot she led with.
    if (!inAir && this.leap > 0.3 && !this.flew) { st.phase = this.leapLead === 'R' ? 0.5 : 0; this.flew = true; }
    // (Once the suit's opening nothing in the jump changes: what she's doing stays as it is, going on as it was, under the
    // flight pose easing in over it. A share of it coming back, or going, as she switches is what looked like the jump run backwards.)
    const leapTo = flying ? this.leap : inAir ? this.leapAmount * (1 - falling) : 0;
    this.leap += (leapTo - this.leap) * (1 - Math.exp(-dt * (leapTo > this.leap ? 18 : 9)));
    st.leap = this.leap * airW;
    if (this.leap > 1e-3) {
      // The push-off at the pace it was captured, then on through the take's flight ever more slowly (easing to a
      // stop a little short of its reach for the ground): one move, slowing, not one clip cut to another.
      if (inAir) {
        const a = this.airTime - LEAP_PUSH;
        const hang = LEAP_HANG[0] + (LEAP_HANG[1] - LEAP_HANG[0]) * this.leapFast;
        this.leapT = a < 0 ? LEAP_MID + a : LEAP_MID + (hang - LEAP_MID) * (1 - Math.exp(-a / (hang - LEAP_MID)));
      }
      sampleClip(C[`leap${this.leapLead}`]!, this.leapT, J, P.key, false);
      blendPoses(P.tmp, [[P.air, 1 - this.leap], [P.key, this.leap]]);
      P.air.copy(P.tmp);
    }
    // Alive up there, any jump: the movement of an animator's air loop (how each joint moves about where the loop
    // starts: the arms riding and settling, the legs working, the trunk swaying) laid over the pose she's in, and
    // played up a little so it reads. Only the movement: she doesn't leave her jump for the loop's own pose. It
    // comes in as she leaves the ground, and a long fall's own clip takes over from it.
    if (inAir) this.airLife = smooth01((this.airTime - 0.08) / 0.4) * (1 - falling);
    if (this.airLife > 1e-3 && airW > 1e-3) {
      sampleClip(C.airIdle!, this.airClock * AIR_PACE, J, P.tmp);
      const k = P.air.r, l = P.tmp.r, r0 = this.airRef.r, much = AIR_LIFE * this.airLife;
      for (let j = 0; j < J.length; j++) {
        const o = j * 4;
        const d = qmul(conj([r0[o], r0[o + 1], r0[o + 2], r0[o + 3]]), [l[o], l[o + 1], l[o + 2], l[o + 3]]);
        // (Its turn, by `much`: the same axis, that share of the angle.)
        const sgn = d[3] < 0 ? -1 : 1, sn = Math.hypot(d[0], d[1], d[2]);
        if (sn < 1e-6) continue;
        const half = Math.atan2(sn, d[3] * sgn) * much, f2 = (Math.sin(half) / sn) * sgn;
        k.set(qnormal(qmul([k[o], k[o + 1], k[o + 2], k[o + 3]], [d[0] * f2, d[1] * f2, d[2] * f2, Math.cos(half)])), o);
      }
    }
    blendPoses(P.out, [[P.ground, 1 - airW], [P.air, airW]]);

    // --- Flying: the suit pose, blended in as the suit opens.
    this.flyClock = flying ? this.flyClock + dt : 0;
    // Low and coming down: reaching her legs down under her for the landing. (And with the auto-lander working,
    // Space held coming in, she's getting ready from the moment it takes her: most of the way there, then all of it
    // as she comes in low.)
    const reach = flying ? Math.max(f.vel[1] < -1 ? 1 - Math.min(1, Math.max(0, (f.altitude - 4) / 20)) : 0, f.landAssist * (0.55 + 0.45 * Math.min(1, Math.max(0, 1 - (f.landHeight - 4) / 20)))) : 0;
    this.prep += (reach - this.prep) * (1 - Math.exp(-dt * 6));
    // Into the flight pose, and out of it, eased at both ends: a set time over a smooth curve (slow away, slow in),
    // not a rush at the start that trails off. (Coming round from a tumble, the suit's own slower opening leads.)
    this.opening = Math.max(0, Math.min(1, this.opening + (flying ? dt / SUIT_OPENS : -dt / SUIT_SHUTS)));
    const eased = this.opening ** 3 * (this.opening * (this.opening * 6 - 15) + 10);
    const sw = this.opened = f.recover > 0 ? f.suit : Math.min(eased, f.mode === 'ground' ? f.suit : 1);
    st.suit = sw;
    // (Each flight's pose starts from where its limbs are aimed now, not from where the last flight left them.)
    if (flying && !this.wasFlying) this.springs.clear();
    this.wasFlying = flying;
    if (sw > 1e-3) {
      this.flyPose(f, dt);
      blendPoses(P.tmp, [[P.out, 1 - sw], [P.fly, sw]]);
      P.out.copy(P.tmp);
    } else { this.gust = 0; this.springs.clear(); }
    // A roll, a four-point landing or getting up: keyframed poses or clips over the rest, and her body turned through it (below).
    const move = this.landingMove(f);
    st.roll = move.weight;
    if (move.weight > 0) {
      blendPoses(P.tmp, [[P.out, 1 - move.weight], [P.land, move.weight]]);
      P.out.copy(P.tmp);
    }
    // Coming round in the air after a tumble: from however the ragdoll left
    // her limbs, gathered slowly into the suit's pose as it opens again.
    const limpW = flying ? smooth01(f.recover) : 0;
    if (limpW > 1e-3) {
      blendPoses(P.tmp, [[P.out, 1 - limpW], [P.limp, limpW]]);
      P.out.copy(P.tmp);
    }
    // Braking off a landing's speed: arms a little out and forward, low, for
    // balance (and leaning back, below), the run's own swing kept.
    st.brake += ((f.mode === 'ground' && f.braking ? 1 : 0) - st.brake) * (1 - Math.exp(-dt * 8));
    if (st.brake > 1e-3) for (const [s, side] of [['L', 1], ['R', -1]] as const) {
      const j = this.index.get('upperArm' + s)!;
      const out = axisAngle([0, 0, 1], side * 0.22 * st.brake), fwd = axisAngle([1, 0, 0], 0.3 * st.brake);
      P.out.r.set(qnormal(qmul(qmul(fwd, out), [P.out.r[j * 4], P.out.r[j * 4 + 1], P.out.r[j * 4 + 2], P.out.r[j * 4 + 3]])), j * 4);
    }
    // A strike of her combo: its clip over the time the strike takes, in quickly and out as it ends (one running
    // into the next keeps its hold).
    {
      const a = f.mode === 'ground' && !f.busy ? f.attack : null;
      // (One strike into the next: from the pose the last had reached, eased over, not cut.)
      if (a && this.strikeW > 0.05 && a.move !== this.striking) { P.from.copy(P.strike); this.strikeMix = 0; }
      if (a) { this.striking = a.move; this.strikeT = a.time; }
      this.strikeMix = Math.min(1, this.strikeMix + dt / 0.12);
      this.strikeW += ((a ? 1 : 0) - this.strikeW) * (1 - Math.exp(-dt * (a ? 22 : 9)));
      const move = ATTACKS[this.striking], clip = this.clips[move.clip];
      if (clip && this.strikeW > 1e-3) {
        if (!a) this.strikeT += dt;
        sampleClip(clip, Math.min(this.strikeT / move.time, 1) * clip.duration, J, P.key, false);
        const mix = this.strikeMix * this.strikeMix * (3 - 2 * this.strikeMix);
        if (mix < 1) { blendPoses(P.strike, [[P.from, 1 - mix], [P.key, mix]]); } else P.strike.copy(P.key);
        blendPoses(P.tmp, [[P.out, 1 - this.strikeW], [P.strike, this.strikeW]]);
        P.out.copy(P.tmp);
      } else this.strikeMix = 1;
    }
    // A flying kick (an execution): her front kick at full stretch, laid over whatever she's doing in the air, as
    // far as she's into it.
    const kickClip = this.clips.kick1;
    if (f.kick > 1e-3 && kickClip) {
      const kp = (this.kickPose ??= new Pose(J.length)), m = ATTACKS[KICK_MOVE];
      sampleClip(kickClip, (m.hits / m.time) * kickClip.duration, J, kp, false);
      const w = smooth01(f.kick);
      blendPoses(P.tmp, [[P.out, 1 - w], [kp, w]]);
      P.out.copy(P.tmp);
    }
    this.flinch(f, P.out, dt);
    if (this.preview && this.clips[this.preview.clip]) sampleClip(this.clips[this.preview.clip]!, this.preview.t, J, P.out, false);
    this.write(P.out);

    // --- Where she is: the root at her hips, the lowest foot kept on the floor.
    worldMatrices(J, P.out, this.world);
    const onFoot = (1 - airW) * (1 - sw);
    const drop = this.lowestFoot() - this.unit.foot;
    const rise = Math.max(this.y('hips') - this.unit.hips, 0);
    // (Not under a roll, a fall or getting up: those place her themselves.)
    const ground = ((drop < 0 ? drop : drop * (1 - run)) * onFoot + rise * airW * (1 - sw)) * this.unit.scale * (1 - move.weight);

    // Which way she faces and lies: upright (leaning into speeding up or a run), or along her flight.
    const accel = dt > 0 ? (st.speed - this.speedBefore) / dt : 0;
    this.speedBefore = st.speed;
    // (And into a running jump: her weight ahead of her, going somewhere.)
    // Speeding up leans her forward a little; stopping barely leans her back:
    // she turns about her feet, so a big pitch back lifts her toes off the
    // floor and she looks to float as she settles into the idle (her legs
    // brake a stop, not her whole body).
    this.lean += ((Math.max(-0.02, Math.min(0.08, accel * 0.03)) - 0.15 * st.brake) * (1 - airW) + (LEAP_LEAN[0] + (LEAP_LEAN[1] - LEAP_LEAN[0]) * this.leapFast) * this.leap * airW * (1 - sw) - this.lean) * (1 - Math.exp(-dt * 6));
    // (Lying along her flight, but pitching up toward upright as she reaches for a landing.)
    // (Tipping forward onto the air with the same easing as the pose.)
    this.lay += ((flying ? sw * (1 - 0.6 * this.prep) : 0) - this.lay) * (1 - Math.exp(-(flying ? 14 : 6) * dt));
    const upright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.lean));
    const fwd = new THREE.Vector3(...f.bodyForward);
    const z = new THREE.Vector3(...f.bodyUp).negate(); // her front faces the ground
    const xa = new THREE.Vector3().crossVectors(fwd, z).normalize();
    const lying = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xa, fwd, z));
    const want = upright.clone().slerp(lying, this.lay);
    if (this.lastMode === '') this.bodyQ.copy(want);
    // (A touch of lag: she rolls into a bank, not snaps.)
    // (Coming round after a tumble, she turns back to her flight slowly.)
    this.bodyQ.slerp(want, 1 - Math.exp(-(flying ? 12 * (1 - limpW) ** 2 + 0.8 : 14) * dt));
    this.lastMode = f.mode;
    // Never quite still in the air: a slow sway and roll, shaken by the buffeting.
    {
      const t = this.time, b = st.buffet, k = this.lay * sw;
      const roll = k * (Math.sin(t * 0.9) * 0.035 + Math.sin(t * 2.3 + 1) * 0.015 + b * Math.sin(t * 9.7) * 0.02);
      const pitch = k * (Math.sin(t * 0.7 + 2) * 0.025 + b * Math.sin(t * 8.3 + 1) * 0.015);
      this.root.quaternion.copy(this.bodyQ).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, roll, 0)));
    }
    // (Her hips are at the root; standing, the flyer's hips are HIP_HEIGHT over the floor, hers hipHeight.)
    const at = f.renderPos ?? f.pos;
    // (A roll or a fall: her body turned through it about her hips, brought down toward the ground.)
    if (move.turn) this.root.quaternion.multiply(move.turn);
    // (Falling and getting up, whatever part of her is lowest rests on the floor.)
    const lower = move.rest ? move.weight * (f.hip + this.lowest(this.root.quaternion)) : move.drop;
    this.root.position.set(at[0], at[1] - ground - lower, at[2]);
    this.root.updateMatrixWorld(true);
    this.updateWings(f, dt);
    this.swingHair(f, dt);
  }

  /**
   * Her hair on its chains (monet's dynamics), stepped in a frame that turns
   * with her but doesn't travel: in it the wind is the air's own movement (an
   * updraft's rise, gusting) less hers, so standing it sways, running it
   * bounces back, and flying it streams straight back off her head and
   * flutters, harder the faster and rougher the air; and the push on it is
   * her acceleration, backwards (a hard landing throws it forward).
   */
  private swingHair(f: Flyer, dt: number) {
    const dyn = this.dynamics, fig = this.figure;
    if (!dyn || !fig) return;
    const M = new Float32Array(fig.matrixWorld.elements);
    M[12] = M[13] = M[14] = 0;
    const v = f.vel, sp = Math.hypot(v[0], v[1], v[2]), t = this.time;
    const gust = (0.4 + 0.1 * sp) * (1 + 1.5 * this.state.buffet);
    dyn.wind[0] = -v[0] + gust * (Math.sin(t * 7.1) + 0.5 * Math.sin(t * 17.3 + 1));
    dyn.wind[1] = f.lift - v[1] + gust * (Math.sin(t * 9.3 + 2) + 0.5 * Math.sin(t * 15.1));
    dyn.wind[2] = -v[2] + gust * (Math.sin(t * 11.7 + 4) + 0.5 * Math.sin(t * 19.9 + 3));
    const vb = this.velBefore ?? v, cap = 40;
    for (let c = 0; c < 3; c++) dyn.push[c] = dt > 0 ? -Math.max(-cap, Math.min(cap, (v[c] - vb[c]) / dt)) : 0;
    this.velBefore = [v[0], v[1], v[2]];
    const W = this.hairWorld;
    W.set(this.world);
    dyn.step(dt, W, M);
    // (Back to each hair bone's own turn and place under its parent.)
    const [pm, jm, lm] = this.m4, q = new THREE.Quaternion();
    // As she tips her head back, the long layers slide over the collar.
    // Offset the chain roots in head space, leaving their simulated bends intact.
    const head = this.index.get('head')!, chest = this.index.get('chest')!;
    pm.fromArray(W, head * 16).invert().multiply(jm.fromArray(W, chest * 16));
    const toHead = new THREE.Quaternion().setFromRotationMatrix(pm);
    const tilt = Math.max(0, -pm.elements[9]);
    // A shrug raises the collar into the shorter layers. Lift them with
    // both shoulders, leaving them loose when just one arm swings forward.
    const toChest = this.wings.quaternion.clone().invert();
    const shoulderY = (side: string) => this.v3.setFromMatrixPosition(this.bones.get('upperArm' + side)!.matrixWorld)
      .sub(this.wings.position).applyQuaternion(toChest).y;
    const shrug = THREE.MathUtils.smoothstep((shoulderY('L') + shoulderY('R')) / 2, -0.024, 0.012);
    const lift = 0.105 * shrug + 0.046 * this.opened;
    this.clearShawl(W, chest, tilt);
    for (const j of this.hairJoints) {
      const b = this.boneOf[j]!, p = this.J[j].parent;
      lm.multiplyMatrices(pm.fromArray(W, p * 16).invert(), jm.fromArray(W, j * 16));
      lm.decompose(this.v3, q, this.s3);
      b.position.copy(this.v3);
      b.quaternion.copy(q);
      if (p === head && !b.name.startsWith('hair_Long') && b.name !== 'hair_HairA1') {
        if (b.name === 'hair_HairB1') this.v3.set(0, 0.013 + 0.024 * tilt, -0.017 - 0.122 * tilt);
        else if (b.name.endsWith('B1')) this.v3.set(0, 0.026 + 0.14 * tilt, -0.017 - 0.13 * tilt);
        else this.v3.set(0, 0.023 + 0.079 * tilt, -0.02 * tilt);
        this.v3.y += lift;
        b.position.addScaledVector(this.v3.applyQuaternion(toHead), 1 / this.unit.scale);
      }
    }
  }

  /** Keep the simulated locks above the shawl in the cloth's frame. */
  private clearShawl(W: Float32Array, chest: number, tilt: number) {
    const neck = new THREE.Vector3().fromArray(W, this.index.get('neck')! * 16 + 12);
    const turn = new THREE.Quaternion().setFromRotationMatrix(this.m4[0].fromArray(W, chest * 16));
    const inv = turn.clone().invert(), scale = this.unit.scale;
    const point = (j: number, out: THREE.Vector3) =>
      out.fromArray(W, j * 16 + 12).sub(neck).applyQuaternion(inv).multiplyScalar(scale);
    const p = new THREE.Vector3(), before = p.clone(), next = p.clone(), dir = p.clone(), rest = p.clone();
    const q = new THREE.Quaternion();
    // Comb the long sections together sideways. Sample the free motion
    // before correcting any links so the result is symmetric in a bank.
    this.sharedSwing.fill(0);
    for (const lock of this.longLocks) {
      point(lock[0], before);
      for (let i = 0; i + 1 < lock.length; i++) {
        point(lock[i + 1], next);
        this.sharedSwing[i] += dir.subVectors(next, before).normalize().x / this.longLocks.length;
        before.copy(next);
      }
    }
    for (const lock of this.longLocks) {
      point(lock[0], p);
      before.copy(p);
      for (let i = 0; i < lock.length; i++) {
        if (i + 1 < lock.length) {
          point(lock[i + 1], next);
          dir.subVectors(next, before).normalize();
          before.copy(next);
          const angle = Math.max(this.wings.hairClearance(p), Math.min(1.4, Math.atan2(-dir.z, -dir.y) + tilt * 0.7));
          const swing = THREE.MathUtils.lerp(this.sharedSwing[i], dir.x, 0.25 + 0.2 * i / (lock.length - 1));
          const x = THREE.MathUtils.clamp(swing, -0.48, 0.48), r = Math.sqrt(1 - x * x);
          dir.set(x, -r * Math.cos(angle), -r * Math.sin(angle));
          rest.fromArray(this.J[lock[i + 1]].t);
          dir.multiplyScalar(rest.length() * scale);
          q.setFromUnitVectors(rest.normalize(), next.copy(dir).normalize()).premultiply(turn);
        }
        next.copy(p).multiplyScalar(1 / scale).applyQuaternion(turn).add(neck);
        this.m4[0].makeRotationFromQuaternion(q).setPosition(next).toArray(W, lock[i] * 16);
        p.add(dir);
      }
    }
  }

  /**
   * A roll, a four-point landing or getting up, as poses (into P.land), how
   * much of the pose they take (weight), and how her body's turned and
   * lowered through it. From how they're taught:
   *
   * The shoulder roll (parkour's): she absorbs the landing in a deep squat,
   * reaches both arms diagonally down to her right, drops her right shoulder
   * with her chin tucked toward her left armpit, rolls diagonally across her
   * back from the right shoulder to the left hip, tucked, and comes up with
   * her left foot tucked under her and the right planted, running on.
   * (A crash landing is no move of hers: she's limp, a ragdoll, and gets up.)
   */
  private landingMove(f: Flyer): { weight: number; turn: THREE.Quaternion | null; drop: number; rest?: boolean } {
    const none = { weight: 0, turn: null, drop: 0 };
    if (f.mode !== 'ground' || f.landing === 'soft' || f.landing === 'run') return none;
    const t = f.modeTime;
    const smooth = (a: number, b: number) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
    // Keyframes (time, pose); the pose between the two around t, eased.
    const getup = this.clips.getup!, one = new THREE.Quaternion();
    const end = LANDING_TIME[f.landing];
    if (t >= end) return none;
    // In from the landing over the first 0.1 s, out to the run or stand over the last part.
    // (Getting up starts from where the ragdoll left her, so it's in at once.)
    const weight = Math.min(1, f.landing === 'getup' ? 1 : t / 0.1, (end - t) / (f.landing === 'roll' || f.landing === 'fourpoint' ? 0.25 : 0.4));
    /** The keyed pose at t, into P.land. */
    const keyed = (keys: [number, KeyPose][]) => {
      let i = 0;
      while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
      const [t0, a] = keys[i], [t1, b] = keys[i + 1];
      const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0))), e = k * k * (3 - 2 * k);
      this.aimInto(this.P.key, a);
      this.aimInto(this.P.tmp, b);
      blendPoses(this.P.land, [[this.P.key, 1 - e], [this.P.tmp, e]]);
    };
    /**
     * Getting up, from `from` (a pose, and the turn of her whole body that
     * goes with it) starting at t0: she settles onto her back, into the
     * clip's first pose, and then the clip plays: an animator's get-up.
     */
    const rise = (from: Pose, lay: THREE.Quaternion, t0: number, clip = getup) => {
      const settle = smooth(t0, t0 + GETUP_SETTLE);
      // (An animator's quicker get-up keeps nearer its own pace: she lies a moment longer first, and is up in the same time.)
      const since = Math.max(0, t - t0 - GETUP_SETTLE), whole = GETUP_CLIP / GETUP_RATE, takes = Math.min(whole, clip.duration / RISE_PACE);
      sampleClip(clip, clip === getup ? since * GETUP_RATE : (Math.max(0, since - (whole - takes)) / takes) * clip.duration, this.J, this.P.key, false);
      blendPoses(this.P.tmp, [[from, 1 - settle], [this.P.key, settle]]);
      this.P.land.copy(this.P.tmp);
      return lay.clone().slerp(one, settle);
    };
    if (f.landing === 'roll' && this.clips.roll) {
      // An animator's roll, over the time the landing takes: down, over and up onto her feet, whatever of her is lowest on the ground.
      sampleClip(this.clips.roll, (t / end) * this.clips.roll.duration, this.J, this.P.land, false);
      return { weight, turn: null, drop: 0, rest: true };
    }
    if (f.landing === 'roll') {
      keyed(ROLL_KEYS);
      // Once over, forward and over the right shoulder (about her left-and-forward axis), low to the ground.
      const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0.45).normalize(), Math.PI * 2 * smooth(0.1, 0.7));
      const drop = 0.38 * smooth(0, 0.12) + 0.14 * smooth(0.12, 0.25) - 0.52 * smooth(0.62, 0.95);
      return { weight, turn, drop };
    }
    if (f.landing === 'fourpoint') {
      // Feet first, then both hands down in front of them as she sinks into a deep squat, head up; then up.
      keyed(FOURPOINT_KEYS);
      return { weight, turn: null, drop: 0, rest: true };
    }
    if (f.landing === 'getup') return { weight, turn: rise(this.P.limp, this.wakeTurn, GETUP_WAIT, this.rising ?? getup), drop: 0, rest: true };
    return none;
  }

  /**
   * How she lies in a pose, her body turned by q: whether her front is up (on her back), which way (a yaw) her head
   * is from her hips, and whether she's lying at all (her head well out from over her hips).
   */
  private lieOf(pose: Pose, q: THREE.Quaternion) {
    const m = worldMatrices(this.J, pose, new Float32Array(this.world.length)), r = this.restWorld;
    const h = this.index.get('hips')! * 16, hd = this.index.get('head')! * 16;
    // (Her front: forward at rest, turned as her hips have turned since.)
    const now = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(m, h));
    const rest = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().fromArray(r, h));
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(rest.invert()).applyQuaternion(now).applyQuaternion(q);
    const head = new THREE.Vector3(m[hd + 12] - m[h + 12], m[hd + 13] - m[h + 13], m[hd + 14] - m[h + 14]).applyQuaternion(q);
    return { up: front.y > 0, head: Math.atan2(head.x, head.z), flat: Math.hypot(head.x, head.z) > 0.25 * head.length() };
  }

  /** How far below her root her lowest part is (m, negative), her body turned by q: feet, knees, hands, elbows, hips, chest or head. */
  private lowest(q: THREE.Quaternion) {
    // (From her root: where her hips rest, which a clip may move them from.)
    const m = this.world, v = new THREE.Vector3();
    let low = Infinity;
    for (const [name, r] of RESTS) {
      const j = this.index.get(name)! * 16;
      v.set(m[j + 12], m[j + 13] - this.unit.hips, m[j + 14]).applyQuaternion(q);
      low = Math.min(low, v.y * this.unit.scale - r);
    }
    return low;
  }

  /**
   * Hurt: a flinch laid over whatever she's doing, not in place of it. Two layers, as games do a hit reaction:
   * the animator's flinch as additive motion (how each joint of her upper body moves from the clip's first frame,
   * added to her pose; her legs left to keep walking, running or flying), and her trunk knocked the way the hit
   * was going, on a spring, so it snaps away and settles back (head lagging, arms thrown out a little). In the
   * suit, only her trunk and head flinch: her arms are holding the wings.
   */
  private flinch(f: Flyer, out: Pose, dt: number) {
    const J = this.J, r = this.recoil, suit = this.state.suit;
    // A new hit: the kick, in her own frame (+x her left, +y up, +z ahead), harder the more it cost her.
    if (f.hurt < r.since - 1e-6) {
      const d = new THREE.Vector3(...f.hitDir).applyQuaternion(this.root.quaternion.clone().invert());
      const k = (0.3 + 0.35 * f.hitPower) * W_RECOIL * 1.25;
      // (Bent the way it was going: about her x a push from behind bends her forward; about z, a push to her left leans her left; a twist from either side.)
      r.v[0] += d.z * k; r.v[2] += -d.x * k; r.v[1] += -d.x * k * 0.5;
      // (Even straight on, a little: something to see.)
      if (Math.hypot(d.x, d.z) < 0.3) r.v[0] += (d.y > 0 ? -1 : 1) * k * 0.5;
    }
    r.since = f.hurt;
    // The spring: quick, and a little under-damped, so it overshoots once on the way back.
    let moving = false;
    for (let c = 0; c < 3; c++) {
      r.v[c] += (-W_RECOIL * W_RECOIL * r.a[c] - 2 * 0.38 * W_RECOIL * r.v[c]) * dt;
      r.a[c] += r.v[c] * dt;
      r.a[c] = Math.max(-0.6, Math.min(0.6, r.a[c]));
      if (Math.abs(r.a[c]) > 1e-4 || Math.abs(r.v[c]) > 1e-3) moving = true; else { r.a[c] = 0; r.v[c] = 0; }
    }
    // The animator's flinch, as motion over her pose: in in a few hundredths of a second, out as the clip ends.
    const clip = this.clips.hit;
    if (clip && f.hurt < clip.duration && f.hitPower > 0) {
      const t = f.hurt, w = smooth01(t / 0.05) * (1 - smooth01((t - clip.duration + 0.25) / 0.25)) * (0.7 + 0.3 * f.hitPower);
      if (w > 1e-3) {
        const P = (this.flinchPoses ??= { from: new Pose(J.length), key: new Pose(J.length) });
        sampleClip(clip, 0, J, P.from, false);
        sampleClip(clip, t, J, P.key, false);
        for (let j = 0; j < J.length; j++) {
          const part = UPPER.get(J[j].name);
          if (part === undefined) continue;
          const wj = w * (part === 'arm' ? 1 - suit : 1 - 0.4 * suit);
          if (wj < 1e-3) continue;
          const o = j * 4, a = P.from.r, b = P.key.r;
          const d = qmul(conj([a[o], a[o + 1], a[o + 2], a[o + 3]]), [b[o], b[o + 1], b[o + 2], b[o + 3]]);
          const sgn = d[3] < 0 ? -1 : 1, sn = Math.hypot(d[0], d[1], d[2]);
          if (sn < 1e-6) continue;
          const half = Math.atan2(sn, d[3] * sgn) * wj, f2 = (Math.sin(half) / sn) * sgn;
          out.r.set(qnormal(qmul([out.r[o], out.r[o + 1], out.r[o + 2], out.r[o + 3]], [d[0] * f2, d[1] * f2, d[2] * f2, Math.cos(half)])), o);
        }
      }
    }
    if (!moving) return;
    // The knock, shared up her back (her head taking the most, a beat behind), and her arms thrown out with it.
    const turn = (name: string, q: Quat) => {
      const j = this.index.get(name);
      if (j === undefined) return;
      // (Turned about her own axes: through the frame of the joint it hangs from.)
      let fp: Quat = [0, 0, 0, 1];
      const chain: number[] = [];
      for (let p = J[j].parent; p >= 0; p = J[p].parent) chain.unshift(p);
      for (const p of chain) fp = qmul(fp, [out.r[p * 4], out.r[p * 4 + 1], out.r[p * 4 + 2], out.r[p * 4 + 3]]);
      const local: Quat = [out.r[j * 4], out.r[j * 4 + 1], out.r[j * 4 + 2], out.r[j * 4 + 3]];
      out.r.set(qnormal(qmul(qmul(qmul(conj(fp), q), fp), local)), j * 4);
    };
    const [ax, ay, az] = r.a;
    for (const [name, share] of [['spine', 0.3], ['chest', 0.35], ['neck', 0.15], ['head', 0.3]] as const) {
      turn(name, qmul(qmul(axisAngle([1, 0, 0], ax * share), axisAngle([0, 0, 1], az * share)), axisAngle([0, 1, 0], ay * share)));
    }
    const thrown = Math.min(0.5, Math.hypot(ax, az) * 1.2) * (1 - suit);
    if (thrown > 1e-3) {
      turn('upperArmL', axisAngle([0, 0, 1], thrown));
      turn('upperArmR', axisAngle([0, 0, 1], -thrown));
    }
  }

  /** A pose from limb directions and trunk turns (her frame: +x her left, +y up, +z in front), aimed from the hips out. */
  private aimInto(out: Pose, k: KeyPose) {
    out.rest(this.J);
    const frames = new Map<number, Quat>();
    const frameOf = (j: number): Quat => {
      const have = frames.get(j);
      if (have) return have;
      const parent = this.J[j].parent;
      const r = qmul(parent >= 0 ? frameOf(parent) : [0, 0, 0, 1], [out.r[j * 4], out.r[j * 4 + 1], out.r[j * 4 + 2], out.r[j * 4 + 3]]);
      frames.set(j, r);
      return r;
    };
    for (const [name, e] of Object.entries(k.turn)) out.r.set(euler(...e), this.index.get(name)! * 4);
    for (const [name, child] of LIMBS) {
      const dir = k.aim[name];
      if (!dir) continue;
      const j = this.index.get(name)!, c = this.index.get(child)!;
      const world = fromTo(norm(this.J[c].t as unknown as V3), norm(dir));
      out.r.set(qnormal(qmul(conj(frameOf(this.J[j].parent)), world)), j * 4);
      frames.set(j, world);
    }
  }

  /**
   * Limp: a ragdoll (built from where her joints are now, the first time),
   * her trunk turned as its points lie and each limb aimed down its points.
   */
  private limp(f: Flyer) {
    if (!f.ragdoll) {
      const at = {} as Record<RagName, Vec3>;
      const v = new THREE.Vector3();
      for (const n of RAG_POINTS) {
        if (n === 'crown') continue;
        this.bones.get(n)!.getWorldPosition(v);
        at[n] = [v.x, v.y, v.z];
      }
      // (Her bones are where she was drawn last frame: moved on to where she is now, so nothing jumps back as she goes limp.)
      const here = f.renderPos ?? f.pos, d = sub3(here, at.hips);
      if (Math.hypot(...d) < 6) for (const n in at) { const p = at[n as RagName]; at[n as RagName] = [p[0] + d[0], p[1] + d[1], p[2] + d[2]]; }
      const up = sub3(at.head, at.neck), ul = Math.hypot(...up) || 1;
      at.crown = [at.head[0] + (up[0] / ul) * 0.2, at.head[1] + (up[1] / ul) * 0.2, at.head[2] + (up[2] / ul) * 0.2];
      // (Some of the speed goes into the hit.)
      const k = 0.6;
      // (And the rest tumbles her: head over heels the way she was going.)
      const cv = f.crashVel, hs = Math.hypot(cv[0], cv[2]), turn = Math.min(5, Math.hypot(...cv) / 9) / Math.max(hs, 1e-3);
      f.ragdoll = new Ragdoll(f.world, at, [cv[0] * k, cv[1] * k + 2, cv[2] * k], 1 / 120, hs > 1 ? [cv[2] * turn, 0, -cv[0] * turn] : [0, 0, 0]);
      this.springs.clear();
      // How every bone's turned (world) at this moment: the ragdoll's parts turn from here, and her bones with them.
      this.root.updateMatrixWorld(true);
      this.limp0 = {
        root: this.root.quaternion.clone(),
        bones: this.boneOf.map((b) => (b ? b.getWorldQuaternion(new THREE.Quaternion()) : null)),
        parents: this.boneOf.map((b) => (b?.parent ? b.parent.getWorldQuaternion(new THREE.Quaternion()) : null)),
      };
    }
    // Each bone rides on one of the ragdoll's parts (its own, or the nearest one up from it), turned as that part has
    // turned since the crash. So every bone has its full turn, twist and all, straight from the physics.
    const r = f.ragdoll, was = this.limp0!;
    const turns = new Map<RagPart, THREE.Quaternion>();
    const turned = (part: RagPart) => {
      let q = turns.get(part);
      if (!q) turns.set(part, (q = new THREE.Quaternion(...r.turnedAt(part, f.renderAlpha))));
      return q;
    };
    const world: (THREE.Quaternion | null)[] = this.boneOf.map(() => null);
    const place = (j: number): THREE.Quaternion | null => {
      const b = this.boneOf[j];
      if (!b) return null;
      if (world[j]) return world[j];
      const w = turned(this.partOf(j)).clone().multiply(was.bones[j]!);
      const pj = this.J[j].parent;
      const above = (pj >= 0 && this.boneOf[pj] === b.parent ? place(pj) : null) ?? turned('pelvis').clone().multiply(was.parents[j]!);
      b.quaternion.copy(above.clone().invert().multiply(w));
      return (world[j] = w);
    };
    const pose = this.P.fly.rest(this.J);
    this.boneOf.forEach((b, j) => {
      if (!b) return;
      place(j);
      pose.r.set([b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w], j * 4);
    });
    const q = turned('pelvis').clone().multiply(was.root);
    this.P.limp.copy(pose);
    this.bodyQ.copy(q);
    this.lay = 0;
    this.limpQ.copy(q);
    this.root.quaternion.copy(q);
    this.root.position.set(...r.centreAt(f.renderAlpha));
    this.root.updateMatrixWorld(true);
    this.lastMode = f.mode;
    Object.assign(this.state, { jump: 0, leap: 0, fall: 0, suit: 0, land: 0, roll: 0, brake: 0 });
  }

  /** Which of the ragdoll's parts a bone rides on: its own, or its nearest ancestor's. */
  private partOf(j: number): RagPart {
    let part = this.parts[j];
    if (!part) {
      const own = BONE_PARTS[this.J[j].name], up = this.J[j].parent;
      part = this.parts[j] = own ?? (up >= 0 ? this.partOf(up) : 'pelvis');
    }
    return part;
  }

  /** A pose onto her bones. */
  private write(p: Pose) {
    this.boneOf.forEach((b, j) => {
      if (!b) return;
      b.quaternion.fromArray(p.r, j * 4);
      b.position.fromArray(p.t, j * 3);
    });
  }

  // --- The flying pose.

  /**
   * The suit pose into P.fly: each limb aimed in her frame (+y head, +z
   * front, +x her left), from the hips out. Where each limb is meant to
   * point is followed by a spring (underdamped, softer further out along the
   * limb), so the forearms trail the upper arms, the hands the forearms, and
   * a change of shape overshoots a little and settles: follow-through, not a
   * snap. On top of that she's never quite still: breathing, small
   * corrections in each arm, a slow scissor of the legs, her head looking
   * about, the fabric buffeting with speed, and her hands working the air.
   */
  private flyPose(f: Flyer, dt: number) {
    const st = this.state;
    const sweep = Math.max(-1, Math.min(1, (f.aoa - 0.22) / 0.38));
    const dive = Math.max(0, -sweep), flare = Math.max(0, sweep);
    // Steering shows before the turn's built: her pose goes by the bank she has and how fast she's rolling into more
    // (the arm's already dipped and her head turned as she starts to roll), so every push on the stick reads at once.
    const rolling = (f.visualBank - this.lastBank) / Math.max(dt, 1e-3);
    this.lastBank = f.visualBank;
    this.bankRate += (Math.max(-3, Math.min(3, rolling)) - this.bankRate) * (1 - Math.exp(-dt * 10));
    const bank = Math.max(-1.5, Math.min(1.5, f.visualBank + 0.3 * this.bankRate)), tuck = f.tuck;
    // Buffeting: the fabric shakes more the faster the air; an updraft lifts the wings (eased).
    const v = f.airspeed;
    // (The air brake: spread flat into the wind, shaking with it.)
    const brake = f.airBrake;
    const buffet = Math.min(1, (v / 60) ** 2 + 0.5 * brake) * f.suit;
    this.gust += (Math.min(1, f.lift / 30) - this.gust) * (1 - Math.exp(-dt * 3));
    Object.assign(st, { sweep, bank, tuck, buffet, gust: this.gust });
    const t = this.time;
    // (Slow enough to read at 60 frames a second, not a jitter.)
    const shake = (k: number) => buffet * (Math.sin(t * 7.1 + k) * 0.6 + Math.sin(t * 11.3 + k * 2.1) * 0.4);
    // Slow, uneven drift: three sines that never line up.
    const drift = (k: number) => Math.sin(t * 0.53 + k) * 0.5 + Math.sin(t * 0.91 + k * 2.3) * 0.3 + Math.sin(t * 1.67 + k * 4.1) * 0.2;
    const breath = Math.sin(t * 1.6);
    // Near the ground she looks down at it.
    const low = Math.max(0, 1 - f.altitude / 80);
    // Opening the suit: gathering in (arms to her chest, knees up), then
    // flinging everything out past the flight pose, the springs settling it.
    const ft = this.flyClock;
    const bump = (a: number, b: number, c: number) => (ft < a || ft > c ? 0 : ft < b ? (ft - a) / (b - a) : 1 - (ft - b) / (c - b));
    const gather = bump(-0.01, 0.1, 0.3), fling = bump(0.18, 0.4, 0.8);
    const prep = this.prep;

    const p = this.P.fly.rest(this.J);
    const frames = new Map<number, Quat>();
    const frameOf = (j: number): Quat => {
      const have = frames.get(j);
      if (have) return have;
      const parent = this.J[j].parent;
      const q = qmul(parent >= 0 ? frameOf(parent) : [0, 0, 0, 1], [p.r[j * 4], p.r[j * 4 + 1], p.r[j * 4 + 2], p.r[j * 4 + 3]]);
      frames.set(j, q);
      return q;
    };
    const turn = (name: string, x: number, y: number, z: number) => {
      const j = this.index.get(name)!;
      p.r.set(euler(x, y, z), j * 4);
    };
    // (The springs start where the pose is the first time, and again after a landing.)
    const fresh = this.springs.size === 0;
    const spring = (name: string, target: V3, k: number): V3 => {
      let sp = this.springs.get(name);
      if (!sp || fresh) { sp = { p: [...target], v: [0, 0, 0] }; this.springs.set(name, sp); }
      const c = 2 * 0.42 * Math.sqrt(k), n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
      for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) {
        sp.v[a] += (k * (target[a] - sp.p[a]) - c * sp.v[a]) * h;
        sp.p[a] += sp.v[a] * h;
      }
      return sp.p;
    };
    /** A bone aimed along dir (followed by a spring of stiffness k), then twisted about it. */
    const aim = (name: string, child: string, dir: V3, k: number, twist = 0) => {
      const j = this.index.get(name)!, c = this.index.get(child)!;
      const rest = norm(this.J[c].t as unknown as V3);
      const want = norm(spring(name, norm(dir), k));
      let world = fromTo(rest, want);
      if (twist) world = qmul(axisAngle(want, twist), world);
      p.r.set(qnormal(qmul(conj(frameOf(this.J[j].parent)), world)), j * 4);
      frames.set(j, world);
    };
    const tucked = (x: V3, at: V3): V3 => x.map((c, i) => c + (at[i] - c) * tuck) as V3;
    /**
     * A hand aimed fully, not the shortest way: its fingers along dir, its
     * palm facing the ground (her front, in flight), rolled by roll; so the
     * palm never ends up facing wherever a shortest turn happened to leave it.
     */
    const aimHand = (s: string, dir: V3, roll: number) => {
      const j = this.index.get('hand' + s)!, axes = this.handAxes.get(s)!;
      const along = norm(spring('hand' + s, norm(dir), 38));
      const palm = norm(sub3([0, 0, 1], scale3(along, along[2])));
      const basis = (x: V3, y: V3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...cross3(x, y))));
      const restAlong = norm(this.J[this.index.get('middle1' + s)!].t as unknown as V3);
      const q = basis(along, palm).multiply(basis(restAlong, axes.normal).invert());
      let world: Quat = [q.x, q.y, q.z, q.w];
      if (roll) world = qmul(axisAngle(along, roll), world);
      p.r.set(qnormal(qmul(conj(frameOf(this.J[j].parent)), world)), j * 4);
      frames.set(j, world);
    };

    // The trunk: back arched (more in a flare, less in a dive), breathing,
    // the hips rolling a little against the bank; the head up to look ahead,
    // into the turn, about, and down at the ground when it's near.
    const arch = 0.14 + 0.12 * flare - 0.08 * dive - 0.05 * tuck + 0.025 * breath + 0.18 * fling - 0.25 * gather - 0.1 * prep + 0.25 * brake;
    const look = spring('look', [-bank * 0.65 + drift(7) * 0.22, drift(8) * 0.1 + low * 0.35 - 0.25 * fling + 0.2 * prep - 0.15 * brake, 0], 12);
    // (The spine bends into a turn and twists with it, the hips leaning the other way.)
    turn('hips', -0.06 * flare + 0.25 * gather, drift(13) * 0.03, bank * 0.18);
    turn('spine', -arch * 0.5, bank * 0.18 + drift(14) * 0.04, -bank * 0.17);
    turn('chest', -arch * 0.5 + 0.02 * breath, bank * 0.22 + drift(9) * 0.05, -bank * 0.28);
    turn('neck', -0.45 - 0.1 * flare + 0.1 * dive + look[1] * 0.4, look[0] * 0.4, 0);
    turn('head', -0.5 - 0.1 * flare + 0.15 * dive + look[1] * 0.6, look[0] * 0.6, -look[0] * 0.15);
    for (const s of ['L', 'R']) turn('shoulder' + s, 0, 0, (s === 'L' ? 1 : -1) * (0.12 - 0.1 * tuck + 0.02 * breath));

    // The arms: out to the sides a little ahead of the shoulders, swept back
    // diving, pushed forward and down flaring; the inside arm of a turn
    // dipped and back, the outside lifted and forward; an updraft lifts them.
    // Going fast she sweeps them back along her sides, hands by her hips, a dart: whichever way she's going, up
    // as much as down. (Not while she's flaring or braking: then she wants all the suit she has.)
    const fast = smooth01((v - 38) / 40) * (1 - flare) * (1 - brake) * (1 - gather);
    for (const side of [1, -1] as const) {
      const s = side === 1 ? 'L' : 'R';
      const inside = Math.max(0, -side * bank), outside = Math.max(0, side * bank);
      // (Straight out from the shoulders, a touch back, as a wingsuit's arm wing is flown.)
      const ahead = -0.06 + 0.25 * flare - 0.85 * dive - 1.15 * fast * (1 - 0.5 * dive) - 0.32 * inside + 0.2 * outside + drift(side * 2) * 0.08 - 0.7 * gather + 0.35 * fling + 0.3 * prep + 0.55 * brake;
      const down = 0.08 + 0.25 * flare + 0.55 * inside - 0.34 * outside - 0.25 * this.gust + drift(side * 3) * 0.1 + 0.6 * gather - 0.3 * fling - 0.45 * prep + 0.45 * brake;
      const out = 1 - 0.3 * dive - 0.65 * gather - 0.45 * fast * (1 - 0.3 * dive);
      const upper: V3 = [side * out, ahead, down + shake(side) * 0.05];
      // (The forearm bends a touch at the elbow, more as she works it in a flare or a turn.)
      const elbow = 0.06 + 0.15 * flare + 0.28 * inside + drift(side * 5) * 0.06 + 1.1 * gather + 0.15 * brake;
      const fore: V3 = [side * (out - 0.05 - 0.6 * gather), ahead - 0.05 + 0.1 * flare + 0.4 * gather, down + elbow + shake(side + 1) * 0.06];
      // The hand flat, angled into the air, rolled with the bank (palm down, catching it).
      // (Braking, the fingers tip up so the palm faces into the wind.)
      const hand: V3 = [fore[0], fore[1] + 0.03 * flare, fore[2] + 0.04 + 0.12 * flare - 0.9 * brake + shake(side + 2) * 0.08];
      const roll = side * bank * 0.5 + drift(side * 6) * 0.12 + shake(side + 4) * 0.1;
      aim('upperArm' + s, 'lowerArm' + s, tucked(upper, [side * 0.22, -1, -0.12]), 70);
      aim('lowerArm' + s, 'hand' + s, tucked(fore, [side * 0.14, -1, -0.08]), 50);
      aimHand(s, tucked(hand, [side * 0.1, -1, 0]), roll * (1 - tuck));
      this.fingers(p, s, side, {
        // Flat and together diving; a soft curl gliding; spread to catch the air flaring; the inside hand of a turn cupped.
        curl: Math.max(0, 0.05 + 0.1 * flare - 0.05 * dive + 0.15 * inside + 0.35 * tuck + drift(side * 10) * 0.03 + 0.5 * gather),
        spread: Math.max(0, 0.03 + 0.12 * flare - 0.03 * dive - 0.03 * tuck + drift(side * 11) * 0.02 + 0.3 * fling + 0.15 * prep + 0.45 * brake),
        // (Fingers fluttering in the wind at speed.)
        flutter: buffet * (1 - tuck),
        time: t,
      });

      // The legs: apart, knees soft, toes pointed; together diving, wider and
      // bent flaring; a slow scissor, the knees working with it.
      // (Her legs steer too: the inside one drops and bends, a rudder in the air; the outside one stretches out wide.)
      const inner = Math.max(0, -side * bank), outer = Math.max(0, side * bank);
      const spread = 0.1 * outer + (0.3 + 0.14 * flare - 0.2 * dive - 0.1 * fast) * (1 - 0.8 * tuck) * (1 - 0.7 * gather) + 0.22 * fling + 0.25 * brake;
      const scissor = Math.sin(t * 0.8 + (side === 1 ? 0 : Math.PI)) * 0.05 + drift(side * 12) * 0.03;
      const knee = 0.12 + 0.3 * flare - 0.08 * dive + 0.1 * tuck + Math.max(0, scissor) * 1.2 + 1.2 * gather + 0.6 * brake + 0.3 * inner;
      const kick = shake(side * 3) * 0.04 + scissor;
      // (Gathering, the knees come up under her; reaching for a landing, the legs swing down under her, feet flat.)
      const thigh: V3 = [side * spread, -1, 0.1 * flare - 0.05 + 0.2 * inner - 0.08 * outer + kick + 0.9 * gather + 0.35 * brake];
      const shin: V3 = [side * (spread + 0.04), -1, -knee + kick + 0.9 * gather];
      const foot: V3 = [side * 0.06, -0.9, -0.3 + shake(side * 5) * 0.08];
      const toward = (a: V3, b: V3, k: number): V3 => a.map((c, i) => c + (b[i] - c) * k) as V3;
      aim('upperLeg' + s, 'lowerLeg' + s, toward(thigh, [side * 0.16, -0.6, 0.8], prep), 24);
      aim('lowerLeg' + s, 'foot' + s, toward(shin, [side * 0.12, -0.95, 0.25], prep), 16);
      aim('foot' + s, 'toe' + s, toward(foot, [side * 0.04, -0.45, 0.9], prep), 12);
    }
  }

  /** Her fingers in flight: each finger curled (about its hand's knuckle line) and spread (about the palm), fluttering a little. */
  private fingers(p: Pose, s: string, side: 1 | -1, h: { curl: number; spread: number; flutter: number; time: number }) {
    const axes = this.handAxes.get(s);
    if (!axes) return;
    FINGERS.forEach((f, fi) => {
      for (let k = 1; k <= 3; k++) {
        const j = this.index.get(`${f}${k}${s}`);
        if (j === undefined) continue;
        const flutter = h.flutter * 0.03 * Math.sin(h.time * (6.3 + fi * 0.9) + k + fi * 1.7);
        let q: Quat;
        if (f === 'thumb') {
          // The thumb along the hand's side, curling in across the palm.
          // (Laid along the side of the hand, not sticking out.)
          q = axisAngle(axes.thumb, (0.3 + h.curl * 0.5) * (k === 1 ? 0.7 : 0.6) + flutter * 0.5);
        } else {
          // Curled more at the middle joint, a little less at the tip; fanned out from the middle finger at the knuckle.
          const curl = (h.curl + flutter) * (k === 1 ? 0.8 : k === 2 ? 1.2 : 0.9);
          q = axisAngle(axes.curl, curl);
          if (k === 1) q = qmul(axisAngle(axes.normal, h.spread * FAN[f] * side), q);
        }
        p.r.set(q, j * 4);
      }
    });
  }

  // --- Measuring the clips (model units, figure heights).

  private y(name: string, m = this.world) { return m[this.index.get(name)! * 16 + 13]; }
  private lowestFoot(m = this.world) { return Math.min(this.y('footL', m), this.y('footR', m)); }

  private heights(clip: Clip) {
    const pose = new Pose(this.J.length), m = new Float32Array(this.world.length), out: { hips: number; foot: number }[] = [];
    for (let k = 0, n = Math.round(clip.duration * 30); k < n; k++) {
      worldMatrices(this.J, sampleClip(clip, k / 30, this.J, pose, false), m);
      out.push({ hips: this.y('hips', m), foot: this.lowestFoot(m) });
    }
    return out;
  }

  /** The frames a clip's feet are off the floor (over where they end up), or null. */
  private airborne(h: { foot: number }[]) {
    const floor = h[h.length - 1].foot, lift = 0.02 * this.unit.height;
    const off = h.map((x, k) => (x.foot > floor + lift ? k : -1)).filter((k) => k >= 0);
    return off.length >= 3 ? { first: off[0], last: off[off.length - 1] } : null;
  }

  private measureJump(clip: Clip) {
    const h = this.heights(clip), air = this.airborne(h);
    if (!air) return null;
    let top = air.first;
    for (let k = air.first; k <= air.last; k++) if (h[k].foot > h[top].foot) top = k;
    return { rise: air.first / 30, top: top / 30, touch: air.last / 30 };
  }

  private measureTouch(clip: Clip) {
    const h = this.heights(clip);
    const air = this.airborne(h);
    if (air) return Math.min(air.last + 1, h.length - 1) / 30;
    const k = h.findIndex((x) => x.hips < h[0].hips - 0.01 * this.unit.height);
    return k > 0 ? (k - 1) / 30 : 0;
  }

  /** How far a gait clip goes in one cycle, figure heights: how fast a planted foot slides back, times the cycle. */
  private measureStride(clip: Clip): number | null {
    const N = 96, d = clip.duration, pose = new Pose(this.J.length), m = new Float32Array(this.world.length);
    const feet = ['footL', 'footR'].map((n) => this.index.get(n)!);
    const track = feet.map(() => [] as [number, number][]);
    for (let i = 0; i < N; i++) {
      worldMatrices(this.J, sampleClip(clip, (i / N) * d, this.J, pose), m);
      feet.forEach((j, k) => track[k].push([m[j * 16 + 13], m[j * 16 + 14]]));
    }
    let sum = 0, count = 0;
    const near = 0.012 * this.unit.height;
    for (const t of track) {
      const low = Math.min(...t.map(([y]) => y));
      for (let i = 0; i < N; i++) {
        const a = t[i], b = t[(i + 1) % N];
        if (a[0] > low + near || b[0] > low + near) continue;
        sum += Math.abs(b[1] - a[1]);
        count++;
      }
    }
    return count < 3 || !sum ? null : ((sum / count) * N) / this.unit.height;
  }

  private updateWings(f: Flyer, dt: number) {
    const open = f.mode === 'crashed' ? 0 : this.opened;
    this.wings.pose(this.bones, f, open, this.state.buffet, this.time, dt);
  }
}

/** The soles are a little below the ankles (m). */
/** The ragdoll's part each of her bones is (the rest ride on their nearest ancestor's). */
const BONE_PARTS: Record<string, RagPart> = {
  hips: 'pelvis', chest: 'chest', neck: 'head', head: 'head',
  upperArmL: 'upperArmL', lowerArmL: 'forearmL', upperArmR: 'upperArmR', lowerArmR: 'forearmR',
  upperLegL: 'thighL', lowerLegL: 'shinL', footL: 'footL', upperLegR: 'thighR', lowerLegR: 'shinR', footR: 'footR',
};
const SOLE = 0.07;
/** The parts of her that can rest on the floor, and how thick she is there (m). */
const RESTS: [string, number][] = [
  ...(['L', 'R'] as const).flatMap((s) => [['foot' + s, SOLE], ['toe' + s, 0.02], ['lowerLeg' + s, 0.06], ['hand' + s, 0.03], ['lowerArm' + s, 0.05], ['upperArm' + s, 0.07]] as [string, number][]),
  ['hips', 0.12], ['chest', 0.12], ['head', 0.1],
];
/** Which of her combo's strikes an execution's flying kick is posed from (the front kick, at full stretch). */
const KICK_MOVE = ATTACKS.findIndex((a) => a.clip === 'kick1');
/** How quick her flinch's spring is (radians a second). */
const W_RECOIL = 17;
/** Her upper body, for the flinch: which joints it moves (the arms not while she's holding the wings). */
const UPPER = new Map<string, 'trunk' | 'arm'>([
  ...['spine', 'chest', 'neck', 'head'].map((n) => [n, 'trunk'] as [string, 'trunk']),
  ...['shoulder', 'upperArm', 'lowerArm', 'hand'].flatMap((n) => ['L', 'R'].map((s) => [n + s, 'arm'] as [string, 'arm'])),
]);
const smooth01 = (k: number) => { const x = Math.min(1, Math.max(0, k)); return x * x * (3 - 2 * x); };
// --- Quaternions ([x, y, z, w]).
type V3 = [number, number, number];
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
/** How far each finger fans out from the middle one as the hand spreads. */
const FAN: Record<string, number> = { thumb: 0, index: 1, middle: 0.15, ring: -0.6, pinky: -1.2 };
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const axisAngle = (axis: V3, angle: number): Quat => { const h = Math.sin(angle / 2); return [axis[0] * h, axis[1] * h, axis[2] * h, Math.cos(angle / 2)]; };
const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const qnormal = (q: Quat): Quat => { const l = Math.hypot(...q) || 1; return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; };
function qmul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function fromTo(a: V3, b: V3): Quat {
  const c: V3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const w = 1 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (w < 1e-6) return [1, 0, 0, 0];
  return qnormal([c[0], c[1], c[2], w]);
}
/** Turns about x, then y, then z (each about the joint's own axes, as three.js's 'XYZ'). */
function euler(x: number, y: number, z: number): Quat {
  const ax: Quat = [Math.sin(x / 2), 0, 0, Math.cos(x / 2)], ay: Quat = [0, Math.sin(y / 2), 0, Math.cos(y / 2)], az: Quat = [0, 0, Math.sin(z / 2), Math.cos(z / 2)];
  return qmul(qmul(ax, ay), az);
}

// --- Landing keyframes (her frame: +x her left, +y up, +z in front).

/** Each limb bone and the joint it points at, from the hips out. */
const LIMBS: [string, string][] = (['L', 'R'] as const).flatMap((s) => [
  [`upperArm${s}`, `lowerArm${s}`], [`lowerArm${s}`, `hand${s}`], [`hand${s}`, `middle1${s}`],
  [`upperLeg${s}`, `lowerLeg${s}`], [`lowerLeg${s}`, `foot${s}`], [`foot${s}`, `toe${s}`],
] as [string, string][]);

interface KeyPose { aim: Record<string, V3>; turn: Record<string, V3> }
const both = (name: string, left: V3, right?: V3): Record<string, V3> => ({ [name + 'L']: left, [name + 'R']: right ?? [-left[0], left[1], left[2]] });
const pose = (parts: Record<string, V3>[], turn: Record<string, V3>): KeyPose => ({ aim: Object.assign({}, ...parts), turn });

/** The shoulder roll, over the right shoulder (s). */
const ROLL_KEYS: [number, KeyPose][] = [
  // Absorbing it: a deep squat, arms reaching forward and down.
  [0.1, pose([
    both('upperLeg', [0.15, -0.35, 0.95]), both('lowerLeg', [0.08, -0.95, -0.25]), both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.2, -0.5, 0.85]), both('lowerArm', [0.15, -0.45, 0.9]), both('hand', [0.1, -0.5, 0.86]),
  ], { spine: [0.3, 0, 0], chest: [0.25, 0, 0], neck: [0.15, 0, 0] })],
  // Reaching both arms diagonally down to her right; pushing off the left foot; chin to the left armpit.
  [0.22, pose([
    both('upperLeg', [0.12, -0.85, -0.25], [-0.12, -0.4, 0.9]), both('lowerLeg', [0.06, -0.85, -0.5], [-0.08, -0.95, -0.2]),
    both('foot', [0, -0.75, 0.6]),
    both('upperArm', [-0.05, -0.6, 0.8], [-0.35, -0.6, 0.7]), both('lowerArm', [-0.15, -0.55, 0.8], [-0.3, -0.6, 0.72]),
    both('hand', [-0.15, -0.6, 0.78], [-0.3, -0.65, 0.7]),
  ], { spine: [0.45, 0, -0.15], chest: [0.4, 0.1, -0.15], neck: [0.4, 0.35, 0], head: [0.25, 0.3, 0] })],
  // Tucked, rolling: knees to her chest, arms in round them, chin tucked.
  [0.42, pose([
    both('upperLeg', [0.15, 0.3, 0.93]), both('lowerLeg', [0.1, -0.85, -0.5]), both('foot', [0, -0.95, 0.3]),
    both('upperArm', [0.25, -0.4, 0.85]), both('lowerArm', [-0.3, 0.05, 0.95]), both('hand', [-0.4, 0.1, 0.9]),
  ], { spine: [0.55, 0, 0], chest: [0.45, 0, 0], neck: [0.5, 0.35, 0], head: [0.3, 0.3, 0] })],
  [0.58, pose([
    both('upperLeg', [0.15, 0.25, 0.95]), both('lowerLeg', [0.1, -0.85, -0.5]), both('foot', [0, -0.95, 0.3]),
    both('upperArm', [0.3, -0.5, 0.8]), both('lowerArm', [0.1, -0.3, 0.95]), both('hand', [0.05, -0.3, 0.95]),
  ], { spine: [0.5, 0, 0], chest: [0.4, 0, 0], neck: [0.35, 0.2, 0], head: [0.2, 0.15, 0] })],
  // Coming up: left foot tucked under her, right foot planted ahead, arms forward and low.
  [0.75, pose([
    both('upperLeg', [0.12, -0.45, 0.88], [-0.12, -0.35, 0.93]), both('lowerLeg', [0.05, -0.6, -0.8], [-0.08, -0.98, 0.1]),
    both('foot', [0, -0.3, -0.95], [0, -0.47, 0.88]),
    both('upperArm', [0.25, -0.75, 0.6]), both('lowerArm', [0.2, -0.5, 0.85]), both('hand', [0.15, -0.5, 0.85]),
  ], { spine: [0.35, 0, 0], chest: [0.25, 0, 0], neck: [0.1, 0, 0] })],
  // Up and away, into the run.
  [0.95, pose([
    both('upperLeg', [0.08, -0.9, 0.4], [-0.08, -0.95, -0.25]), both('lowerLeg', [0.05, -0.95, -0.2], [-0.05, -0.8, -0.55]),
    both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.2, -0.9, 0.3]), both('lowerArm', [0.15, -0.6, 0.75]), both('hand', [0.1, -0.6, 0.75]),
  ], { spine: [0.2, 0, 0], chest: [0.1, 0, 0] })],
];

/**
 * Parkour's four-point landing, for a steep drop without much speed along
 * (LANDING_TIME.fourpoint): onto the balls of her feet, knees folding into a
 * deep squat as both hands go down to the ground in front of her feet to take
 * the rest, chest over her knees, head up; then up.
 */
const FOURPOINT_KEYS: [number, KeyPose][] = [
  // The balls of her feet, knees bending, arms coming forward and down.
  [0.05, pose([
    both('upperLeg', [0.15, -0.72, 0.68]), both('lowerLeg', [0.08, -0.95, -0.3]), both('foot', [0, -0.5, 0.86]),
    both('upperArm', [0.25, -0.7, 0.65]), both('lowerArm', [0.2, -0.65, 0.73]), both('hand', [0.15, -0.65, 0.74]),
  ], { spine: [0.2, 0, 0], chest: [0.15, 0, 0], neck: [-0.05, 0, 0] })],
  // Down: a deep squat, knees a little apart, both hands flat on the ground in front of her feet (the right a touch
  // further ahead), chest over her knees, head up, looking ahead.
  [0.2, pose([
    both('upperLeg', [0.3, -0.15, 0.94]), both('lowerLeg', [0.1, -0.95, -0.3]), both('foot', [0, -0.45, 0.89]),
    both('upperArm', [0.12, -0.9, 0.42], [-0.12, -0.88, 0.47]), both('lowerArm', [0.08, -0.95, 0.3], [-0.08, -0.93, 0.36]),
    both('hand', [0.05, -0.3, 0.95]),
  ], { spine: [1.45, 0, 0], chest: [0.35, 0, 0], neck: [-0.9, 0, 0], head: [-0.4, 0, 0] })],
  // Held a moment, sinking a little further.
  [0.42, pose([
    both('upperLeg', [0.3, -0.1, 0.95]), both('lowerLeg', [0.1, -0.96, -0.27]), both('foot', [0, -0.45, 0.89]),
    both('upperArm', [0.12, -0.92, 0.38], [-0.12, -0.9, 0.43]), both('lowerArm', [0.08, -0.96, 0.27], [-0.08, -0.94, 0.33]),
    both('hand', [0.05, -0.3, 0.95]),
  ], { spine: [1.5, 0, 0], chest: [0.38, 0, 0], neck: [-0.95, 0, 0], head: [-0.4, 0, 0] })],
  // Pushing up off the hands, rising.
  [0.7, pose([
    both('upperLeg', [0.15, -0.7, 0.7]), both('lowerLeg', [0.08, -0.95, -0.3]), both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.25, -0.85, 0.45]), both('lowerArm', [0.2, -0.6, 0.77]), both('hand', [0.15, -0.6, 0.78]),
  ], { spine: [0.6, 0, 0], chest: [0.2, 0, 0], neck: [-0.3, 0, 0] })],
  // Up.
  [0.95, pose([
    both('upperLeg', [0.08, -0.98, 0.15]), both('lowerLeg', [0.05, -0.98, -0.15]), both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.2, -0.95, 0.2]), both('lowerArm', [0.15, -0.8, 0.55]), both('hand', [0.1, -0.8, 0.55]),
  ], { spine: [0.1, 0, 0], chest: [0.05, 0, 0] })],
];


