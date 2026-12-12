/**
 * Emma, animated. On foot and in a jump she moves as monet's Emma does: Kevin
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
import { GETUP_CLIP, GETUP_RATE, GETUP_SETTLE, GETUP_WAIT, LANDING_TIME, PLF_LIES, ATTACKS, type Flyer } from './flight';

import { CMU_BONES, UAL2_BONES } from './clips';
import { RAG_POINTS, Ragdoll, ragdollReady, warmRagdoll, type RagName, type RagPart } from './ragdoll';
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
  /** Her cape-wingsuit, cloth in the world (see updateWings). */
  readonly wings = new THREE.Group();
  private capeMesh: THREE.Mesh;
  readonly state: AnimState = { idle: 1, walk: 0, run: 0, sprint: 0, jump: 0, leap: 0, roll: 0, brake: 0, fall: 0, land: 0, suit: 0, speed: 0, phase: 0, sweep: 0, bank: 0, tuck: 0, buffet: 0, gust: 0 };
  /** The pace (m/s) her walk, run and sprint were keyed at, once loaded. */
  readonly pace = { walk: 1.7, run: 3.6, sprint: 6 };
  ready = false;
  /** For looking at a clip on her (from the console: soar.emma.preview = { clip: 'leapAir', t: 0.5 }). */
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
  private figure: THREE.Object3D | null = null;
  private hairWorld = new Float32Array(0);
  private velBefore: Vec3 | null = null;
  /** Her upper body's surface, as points the cloth is kept a little off (each a vertex of her skin or her top), where they are this frame, and a grid of them by cell. */
  private surface: [THREE.SkinnedMesh, number][] = [];
  private surfaceAt = new Float32Array(0);
  private surfaceGrid = new Map<number, number[]>();
  private surfaceBox = new Float32Array(6);
  /** The cape's cloth (see stepSheet). */
  private cape: Sheet = { P: new Float32Array(0), Q: new Float32Array(0), G: new Float32Array(0), ready: false, at: [0, 0, 0] };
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

  constructor() {
    // Her cape-wingsuit, a collar cape: a grid, CAPE.cols across (u: its left edge 0, the middle of her back ½, its right edge 1) by
    // CAPE.rows down (t: its collar 0, its hem 1). Placed from her bones each frame (updateWings).
    const { cols: C, rows: Rw } = CAPE, nv = (C + 1) * (Rw + 1), uv = new Float32Array(nv * 2), index: number[] = [];
    for (let i = 0; i <= Rw; i++) for (let j = 0; j <= C; j++) { uv[(i * (C + 1) + j) * 2] = j / C; uv[(i * (C + 1) + j) * 2 + 1] = i / Rw; }
    for (let i = 0; i < Rw; i++) for (let j = 0; j < C; j++) { const a = i * (C + 1) + j, b = a + 1, c = a + C + 1, d = c + 1; index.push(a, c, b, b, c, d); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.cape.P = new Float32Array(nv * 3); this.cape.Q = new Float32Array(nv * 3); this.cape.G = new Float32Array(nv * 3);
    this.capeMesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: clothTexture(), side: THREE.DoubleSide }));
    this.capeMesh.frustumCulled = false;
    this.wings.add(this.capeMesh);
    this.wings.visible = false;
  }

  async load(modelUrl: string, animationsUrl: string, moreUrl: string, leapUrl: string, airUrl: string, movesUrl?: string) {
    const [gltf, target, source, more, leaps, airs] = await Promise.all([new GLTFLoader().loadAsync(modelUrl), loadGltf(modelUrl, { images: false }), loadGltf(animationsUrl), loadGltf(moreUrl), loadGltf(leapUrl), loadGltf(airUrl), ragdollReady]);
    try { warmRagdoll(); } catch { /* (She'll crash without it, a frame slower the first time.) */ }
    const model = gltf.scene;
    const surfaceMeshes: THREE.SkinnedMesh[] = [];
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone);
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh) {
        mesh.frustumCulled = false;
        const names = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((m) => m.name);
        if (names.some((n) => n === 'skin' || n === 'top')) surfaceMeshes.push(mesh);
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const flat = mats.map((m) => {
          const s = m as THREE.MeshStandardMaterial;
          return new THREE.MeshLambertMaterial({ map: s.map, color: s.color, alphaTest: s.alphaTest, side: s.side });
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
    // Her upper body's surface, for the cloth to lie on (see bodySurface): her skin's and her top's vertices from her waist to her neck and
    // out over her shoulders, thinned to one in each cell SURFACE.cell across (in model units, as they rest).
    {
      const yOf = (n: string) => this.restWorld[this.index.get(n)! * 16 + 13], xOf = (n: string) => Math.abs(this.restWorld[this.index.get(n)! * 16 + 12]);
      const y0 = yOf('spine'), y1 = yOf('neck') + 0.02 / scale, x1 = xOf('upperArmL') + 0.09 / scale, cell = SURFACE.cell / scale, seen = new Set<string>();
      for (const mesh of surfaceMeshes) {
        const pos = mesh.geometry.getAttribute('position');
        for (let v = 0; v < pos.count; v++) {
          const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
          if (y < y0 || y > y1 || Math.abs(x) > x1) continue;
          const key = `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
          if (seen.has(key)) continue;
          seen.add(key); this.surface.push([mesh, v]);
        }
      }
      this.surfaceAt = new Float32Array(this.surface.length * 3);
    }
    // Her hair's chains (hair_*), swung by monet's dynamics: only the hair (no cloth here).
    this.hairJoints = J.map((j, i) => (/^hair_/.test(j.name) && this.boneOf[i] && j.parent >= 0 ? i : -1)).filter((i) => i >= 0);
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
        const kind = f.landing === 'roll' || f.landing === 'plf' ? 0 : f.landing === 'run' ? 0.5 : 1;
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
    // Low and coming down: reaching her legs down under her for the landing.
    const reach = flying && f.vel[1] < -1 ? 1 - Math.min(1, Math.max(0, (f.altitude - 4) / 20)) : 0;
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
    // A roll or a parachute landing fall: keyframed poses over the clips, and her body turned through it (below).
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
    this.swingHair(f, dt);
    this.updateWings(f, dt);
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
    if (!dyn || !fig || dt <= 0) return;
    const M = new Float32Array(fig.matrixWorld.elements);
    M[12] = M[13] = M[14] = 0;
    const v = f.vel, sp = Math.hypot(v[0], v[1], v[2]), t = this.time;
    const gust = (0.4 + 0.1 * sp) * (1 + 1.5 * this.state.buffet);
    dyn.wind[0] = -v[0] + gust * (Math.sin(t * 7.1) + 0.5 * Math.sin(t * 17.3 + 1));
    dyn.wind[1] = f.lift - v[1] + gust * (Math.sin(t * 9.3 + 2) + 0.5 * Math.sin(t * 15.1));
    dyn.wind[2] = -v[2] + gust * (Math.sin(t * 11.7 + 4) + 0.5 * Math.sin(t * 19.9 + 3));
    const vb = this.velBefore ?? v, cap = 40;
    for (let c = 0; c < 3; c++) dyn.push[c] = -Math.max(-cap, Math.min(cap, (v[c] - vb[c]) / dt));
    this.velBefore = [v[0], v[1], v[2]];
    const W = this.hairWorld;
    W.set(this.world);
    dyn.step(dt, W, M);
    // (Back to each hair bone's own turn and place under its parent.)
    const [pm, jm, lm] = this.m4, q = new THREE.Quaternion();
    for (const j of this.hairJoints) {
      const b = this.boneOf[j]!, p = this.J[j].parent;
      lm.multiplyMatrices(pm.fromArray(W, p * 16).invert(), jm.fromArray(W, j * 16));
      lm.decompose(this.v3, q, this.s3);
      b.position.copy(this.v3);
      b.quaternion.copy(q);
    }
  }

  /**
   * A roll or a parachute landing fall, as keyframed poses (into P.land), how
   * much of the pose they take (weight), and how her body's turned and
   * lowered through it. From how they're taught:
   *
   * The shoulder roll (parkour's): she absorbs the landing in a deep squat,
   * reaches both arms diagonally down to her right, drops her right shoulder
   * with her chin tucked toward her left armpit, rolls diagonally across her
   * back from the right shoulder to the left hip, tucked, and comes up with
   * her left foot tucked under her and the right planted, running on.
   *
   * The parachute landing fall (the five points of contact): feet and knees
   * together and bent, chin tucked, elbows in and hands up by her face; the
   * balls of her feet strike, and she collapses sideways down the side of
   * her calf, thigh, hip and onto her back, then gets up out of a crouch.
   */
  private landingMove(f: Flyer): { weight: number; turn: THREE.Quaternion | null; drop: number; rest?: boolean } {
    const none = { weight: 0, turn: null, drop: 0 };
    if (f.mode !== 'ground' || (f.landing !== 'roll' && f.landing !== 'plf' && f.landing !== 'getup')) return none;
    const t = f.modeTime;
    const smooth = (a: number, b: number) => { const k = Math.min(1, Math.max(0, (t - a) / (b - a))); return k * k * (3 - 2 * k); };
    // Keyframes (time, pose); the pose between the two around t, eased.
    const getup = this.clips.getup!, one = new THREE.Quaternion();
    const end = LANDING_TIME[f.landing];
    if (t >= end) return none;
    // In from the landing over the first 0.1 s, out to the run or stand over the last part.
    // (Getting up starts from where the ragdoll left her, so it's in at once.)
    const weight = Math.min(1, f.landing === 'getup' ? 1 : t / 0.1, (end - t) / (f.landing === 'roll' ? 0.22 : 0.4));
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
    if (f.landing === 'getup') return { weight, turn: rise(this.P.limp, this.wakeTurn, GETUP_WAIT, this.rising ?? getup), drop: 0, rest: true };
    // A parachute landing fall: down onto her right side and onto her back; she lies there a moment; then up.
    keyed(PLF_KEYS);
    const down = smooth(0.08, 0.5);
    const lay = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1.35 * down)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.5 * smooth(0.4, 0.75)));
    if (t < PLF_LIES) return { weight, turn: lay, drop: 0, rest: true };
    // (She fell to her side, so she lies across the way she faces, and the clip gets up along it: she's turned a
    // quarter round to lie as the clip does, and turns back to face her way as she stands.)
    this.P.limp.copy(this.P.land);
    const quarter = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (Math.PI / 2) * (1 - smooth(PLF_LIES + GETUP_SETTLE * 0.6, end - 0.5)));
    return { weight, turn: quarter.multiply(rise(this.P.limp, quarter.clone().invert().multiply(lay), PLF_LIES)), drop: 0, rest: true };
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
    this.wings.visible = false;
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

  // --- The cape-wingsuit.

  /** Her upper body's surface points where they are this frame (skinned), in a grid by cell, for the cloth. */
  private bodySurface(): Surface {
    const v = this.v3, at = this.surfaceAt, grid = this.surfaceGrid, c = SURFACE.grid, box = this.surfaceBox;
    grid.clear();
    box.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    this.surface.forEach(([mesh, k], i) => {
      mesh.getVertexPosition(k, v).applyMatrix4(mesh.matrixWorld);
      at[i * 3] = v.x; at[i * 3 + 1] = v.y; at[i * 3 + 2] = v.z;
      box[0] = Math.min(box[0], v.x - SURFACE.off); box[1] = Math.min(box[1], v.y - SURFACE.off); box[2] = Math.min(box[2], v.z - SURFACE.off);
      box[3] = Math.max(box[3], v.x + SURFACE.off); box[4] = Math.max(box[4], v.y + SURFACE.off); box[5] = Math.max(box[5], v.z + SURFACE.off);
      const key = cellKey(Math.floor(v.x / c), Math.floor(v.y / c), Math.floor(v.z / c));
      let list = grid.get(key);
      if (!list) grid.set(key, (list = []));
      list.push(i);
    });
    return { at, grid, box };
  }

  private pos(name: string, out = new THREE.Vector3()) { return this.bones.get(name)!.getWorldPosition(out); }

  /**
   * Her cape-wingsuit, a collar cape, from her bones and as cloth. Its collar
   * goes round her neck to either side of her throat, tied there by her
   * cord; from there it lies over her shoulders (the top and front of each)
   * with a short fall over each upper arm, which goes by the arm itself, and
   * over her shoulder blades, and falls close down her back and round her
   * hips to mid-thigh, behind her arms, clear of her chest. Flying, she grips its sides, so spreading her arms
   * opens it into a wing from her neck, over each shoulder, out to her hands
   * and back to her lower thighs. Between its cane ribs (RIBS, fanning from
   * her neck) its hem bows in. Its panels billow away from her (toward her
   * back flying) with the air, more when she brakes, flutter with the
   * buffeting and lift in an updraft. The shape worked out here is what the
   * cloth's drawn to (stepSheet): it hangs and swings on foot, and holds as
   * a wing flying, never through her.
   */
  private updateWings(f: Flyer, dt = 1 / 60) {
    if (!this.ready) return;
    this.wings.visible = true;
    const open = f.mode === 'crashed' ? 0 : this.opened * (1 - 0.5 * f.tuck);
    const V = THREE.Vector3, P = (n: string) => this.pos(n);
    const sh = { L: P('upperArmL'), R: P('upperArmR') }, el = { L: P('lowerArmL'), R: P('lowerArmR') }, wr = { L: P('handL'), R: P('handR') };
    const fing = { L: P('middle1L'), R: P('middle1R') }, neck = P('neck'), hips = P('hips'), leg = { L: P('upperLegL'), R: P('upperLegR') }, knee = { L: P('lowerLegL'), R: P('lowerLegR') };
    // (Her frame: her left, up her spine, out of her front.)
    const across = sh.L.clone().sub(sh.R).normalize(), up = neck.clone().sub(hips).normalize();
    const front = new V().crossVectors(across, up).normalize(), back = front.clone().negate();
    const at = (q: THREE.Vector3, ...terms: [THREE.Vector3, number][]) => { const r = q.clone(); for (const [v, k] of terms) r.addScaledVector(v, k); return r; };
    const knots = (x: number, ks: [number, THREE.Vector3][]) => {
      for (let k = 1; k < ks.length; k++) if (x <= ks[k][0]) { const [a, pa] = ks[k - 1], [b, pb] = ks[k]; return pa.clone().lerp(pb, (x - a) / (b - a)); }
      return ks[ks.length - 1][1].clone();
    };
    const sm = (a: number, b: number, x: number) => { const y = Math.min(1, Math.max(0, (x - a) / (b - a))); return y * y * (3 - 2 * y); };
    const N0 = at(neck, [up, -0.03]), hipC = at(hips, [up, 0.02]);
    // (Mid-thigh, each side and between them: the hem's length.)
    const thigh = { L: leg.L.clone().lerp(knee.L, 0.5), R: leg.R.clone().lerp(knee.R, 0.5) }, thighMid = thigh.L.clone().lerp(thigh.R, 0.5);
    // (Flying: out to her hands, past her knuckles, where she grips it; and down to her lower thighs.)
    const grip = { L: fing.L.clone().lerp(wr.L, -0.6), R: fing.R.clone().lerp(wr.R, -0.6) };
    const low = { L: leg.L.clone().lerp(knee.L, 0.75), R: leg.R.clone().lerp(knee.R, 0.75) }, lowMid = low.L.clone().lerp(low.R, 0.5);
    // (Out of her back, shoulder blades, arms and thighs as they are, a little off them: it lies over them, however they move.)
    const caps: [THREE.Vector3, THREE.Vector3, number][] = [[P('spine'), P('chest'), 0.125], [hips.clone().addScaledVector(up, -0.06).addScaledVector(across, 0.07), hips.clone().addScaledVector(up, -0.06).addScaledVector(across, -0.07), 0.125], [P('head'), P('head').addScaledVector(up, 0.12), 0.115], [P('shoulderL'), sh.L, 0.062], [P('shoulderR'), sh.R, 0.062], [sh.L, el.L, 0.056], [sh.R, el.R, 0.056], [el.L, wr.L, 0.047], [el.R, wr.R, 0.047], [leg.L, knee.L, 0.09], [leg.R, knee.R, 0.09]];
    const ab = new V(), ap = new V(), cp = new V();
    const pushOut = (q: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, r: number) => {
      ab.subVectors(b, a); ap.subVectors(q, a);
      const k = Math.min(1, Math.max(0, ap.dot(ab) / ab.lengthSq()));
      cp.copy(a).addScaledVector(ab, k);
      const d = q.distanceTo(cp);
      if (d < r && d > 1e-9) q.sub(cp).multiplyScalar(r / d).add(cp);
    };
    const time = this.time, buffet = this.state.buffet, lift = Math.min(1, Math.max(0, f.lift / 8)), airBrake = f.airBrake;
    const { cols: C, rows: Rw } = CAPE, attr = this.capeMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pts = [new V(), new V(), new V(), new V()], len = [0, 0, 0, 0], p = new V(), out = new V(), G = this.cape.G;
    /** A point a little off her upper arm: `t` of the way down it, `theta` round it (degrees: 0 its outside, 90 its front, -90 its back). */
    const ringOf = (s: 'L' | 'R') => {
      const side = s === 'L' ? across : across.clone().negate(), a = el[s].clone().sub(sh[s]).normalize();
      // (Its outside: away from her; for an arm held straight out, up.)
      const ref = side.clone().lerp(up, Math.abs(a.dot(side)) ** 2), o = ref.addScaledVector(a, -ref.dot(a)).normalize();
      const fw = new V().crossVectors(a, o); if (fw.dot(front) < 0) fw.negate();
      return (t: number, theta: number) => { const th = (theta * Math.PI) / 180; return sh[s].clone().lerp(el[s], t).addScaledVector(o, 0.07 * Math.cos(th)).addScaledVector(fw, 0.07 * Math.sin(th)); };
    };
    const armRing = { L: ringOf('L'), R: ringOf('R') };
    for (let j = 0; j <= C; j++) {
      // (u across it: 0 its left edge, ½ the middle of her back, 1 its right edge; hh, how far out from the middle (0-1); round her neck
      // from her front, degrees: its edges at the sides of her neck.)
      const u = j / C, hh = Math.abs(2 * u - 1), s: 'L' | 'R' = u <= 0.5 ? 'L' : 'R', side = s === 'L' ? across : across.clone().negate();
      const deg = 180 - CAPE_SPAN * hh, ph = (deg * Math.PI) / 180, sn = Math.sin(ph), cs = Math.cos(ph);
      const dir = front.clone().multiplyScalar(cs).addScaledVector(side, sn);
      // Its collar: round her neck from the back to either side of her throat (tied there by her cord). Then over her shoulders: its
      // middle over her shoulder blades, its sides over the top of each shoulder, its edges down onto the front of each.
      const Cn = at(N0, [dir, 0.08 + 0.012 * Math.max(0, -cs)], [up, 0.02 * Math.max(0, -cs) ** 2 - 0.03 * Math.max(0, cs) ** 2]);
      const S = at(N0, [dir, (0.09 + 0.045 * Math.max(0, -cs)) * (1 - sn ** 2)], [up, 0.02 * sn ** 2 - 0.05 * Math.max(0, -cs) ** 2])
        .lerp(at(sh[s], [side, 0.02 + 0.01 * open], [up, 0.055], [front, 0.05 * Math.max(0, cs)]), Math.abs(sn) ** 1.5);
      // Its hem. On foot: a short fall over the front of each shoulder and the top of each arm, then long behind her arms, down her back
      // to mid-thigh. Flying: its sides in her hands.
      // (Over her arm it goes by the arm itself, wherever it's swung: a ring round her upper arm, from its front, over its outside, to its
      // back, so the arm carries it and never passes through it. Behind her arm it's set back as far as her elbow's swung back.)
      const frontEdge = armRing[s](0.26, 105), frontSide = armRing[s](0.4, 55);
      const eb = Math.max(0, el[s].clone().sub(sh[s]).dot(back)) * (1 - sm(128, 170, deg));
      const onFoot = knots(deg, [[35, frontEdge], [62, frontSide], [92, armRing[s](0.46, 0)], [110, armRing[s](0.46, -65)], [130, at(thigh[s], [side, 0.05], [back, 0.055 + eb])], [180, at(thighMid, [back, 0.075])]]);
      const flown = knots(deg, [[35, frontEdge], [62, frontSide], [100, at(grip[s], [back, 0.03])], [145, at(low[s], [side, 0.06], [back, 0.05])], [180, at(lowMid, [back, 0.06])]]);
      const H = onFoot.lerp(flown, open);
      const rib = Math.abs(Math.sin(Math.PI * RIBS * u));
      H.lerp(S, 0.045 * rib * sm(110, 130, deg));
      // Round her hips on the way down (on foot, close behind her; flying, a flat sheet off her back).
      const ring = at(hipC, [dir, 0.155 + 0.02 * sn ** 2]);
      const M = S.clone().lerp(H, 0.55).lerp(ring, sm(100, 125, deg) * (1 - open)).addScaledVector(back, 0.04 * open * sm(60, 100, deg));
      // (A smooth curve through collar, shoulder blades, hips and hem: Catmull-Rom, spaced by length.)
      pts[0].copy(Cn); pts[1].copy(S); pts[2].copy(M); pts[3].copy(H);
      for (let k = 1; k < 4; k++) len[k] = len[k - 1] + pts[k].distanceTo(pts[k - 1]) + 1e-6;
      out.copy(dir).lerp(back, open).normalize();
      for (let i = 0; i <= Rw; i++) {
        const t = i / Rw, d = t * len[3];
        let k = 0; while (k < 2 && d > len[k + 1]) k++;
        const g = (d - len[k]) / (len[k + 1] - len[k]), g2 = g * g, g3 = g2 * g;
        const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(3, k + 2)];
        p.set(0, 0, 0).addScaledVector(p0, -0.5 * g3 + g2 - 0.5 * g).addScaledVector(p1, 1.5 * g3 - 2.5 * g2 + 1).addScaledVector(p2, -1.5 * g3 + 2 * g2 + 0.5 * g).addScaledVector(p3, 0.5 * g3 - 0.5 * g2);
        const belly = Math.sin(Math.PI * t), panel = 0.6 + 0.4 * rib;
        const billow = 0.006 * belly + open * belly * panel * (0.035 + 0.07 * airBrake + 0.04 * lift)
          + (0.2 + open) * belly * buffet * 0.02 * Math.sin(time * 13 + u * 23 + t * 3) + 0.005 * belly * Math.sin(time * 2.1 + u * 9);
        p.addScaledVector(out, billow);
        if (i > 0) for (const [a, b, r] of caps) pushOut(p, a, b, r);
        const o = (i * (C + 1) + j) * 3;
        G[o] = p.x; G[o + 1] = p.y; G[o + 2] = p.z;
      }
    }
    // The cape as cloth: its collar pinned and, flying, its lower corners in her hands; drawn to its shape gently on foot, hard flying.
    const surface = this.bodySurface();
    const degOf = (j: number) => 180 - CAPE_SPAN * Math.abs((2 * j) / C - 1), gripJ = Math.round((C / 2) * (1 - 80 / CAPE_SPAN));
    stepSheet(this.cape, C, Rw, f, dt, hips, caps, pushOut, surface, {
      pinned: (j, i) => i === 0 || open > 0.2 && i >= Rw - 1 && (Math.abs(j - gripJ) <= 1 || Math.abs(j - (C - gripJ)) <= 1),
      // (Where it rests on her shoulders, and its short fall over the front of them and her arms, it stays put, as cloth does on a
      // shoulder; behind and below, it hangs and swings.)
      pull: (j, i) => 0.8 + 30 * Math.max(0, 1 - i / (0.3 * Rw)) ** 2 + 14 * (1 - sm(98, 118, degOf(j))) + 45 * open,
      drag: 0.35 * (1 - 0.6 * open), fall: 1 - open,
    });
    attr.array.set(this.cape.P);
    attr.needsUpdate = true;

    this.capeMesh.geometry.computeVertexNormals();
    this.capeMesh.geometry.computeBoundingSphere();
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
/** A sheet of cloth: its points, where they were a step ago, the shape it's drawn to (set by its owner each frame), and where the frame it's stepped in (her hips) was. */
interface Sheet { P: Float32Array; Q: Float32Array; G: Float32Array; ready: boolean; at: number[] }

/**
 * Cloth (her cape): a grid of points, cols+1 across by
 * rows+1 down, in sheet.P, stepped toward the shape in sheet.G (Verlet). Its
 * pinned points are put there; the rest keep their momentum, damped by the
 * air (its own movement less hers, `drag` of it: in a frame that travels
 * with her hips), fall under gravity (`fall` of it), are pulled back toward
 * their shape (`pull` a second, by point), are kept no further from their
 * neighbours than they are in that shape (along, down, and two down: so it
 * bunches and folds, but never stretches; `joined` says which rows join),
 * and are kept out of her body (the capsules, and a little off her upper
 * body's surface itself: every other pass). Two steps a frame of four passes
 * each, the links' lengths and the capsules worked out once a frame, the
 * capsules passed by at a glance where they're far, and the surface only
 * looked at near her upper body.
 */
function stepSheet(sheet: Sheet, cols: number, rows: number, f: Flyer, dt: number, hips: THREE.Vector3, caps: [THREE.Vector3, THREE.Vector3, number][], _pushOut: unknown, surface: Surface,
  o: { pinned: (j: number, i: number) => boolean; pull: (j: number, i: number) => number; drag: number; fall: number; joined?: (i: number, i2: number) => boolean }) {
  const W = cols + 1, n = W * (rows + 1), X = sheet.P, Y = sheet.Q, G = sheet.G;
  // (Carried along with her hips; started afresh where she's put somewhere new.)
  const moved = sheet.ready ? Math.hypot(hips.x - sheet.at[0], hips.y - sheet.at[1], hips.z - sheet.at[2]) : Infinity;
  if (moved > 3) { X.set(G); Y.set(G); sheet.ready = true; }
  else {
    const dx = hips.x - sheet.at[0], dy = hips.y - sheet.at[1], dz = hips.z - sheet.at[2];
    for (let k = 0; k < n; k++) { X[k * 3] += dx; X[k * 3 + 1] += dy; X[k * 3 + 2] += dz; Y[k * 3] += dx; Y[k * 3 + 1] += dy; Y[k * 3 + 2] += dz; }
  }
  sheet.at = [hips.x, hips.y, hips.z];
  const SUB = 2, PASSES = 4, h = Math.min(Math.max(dt, 0), 1 / 20) / SUB;
  if (h <= 0) return;
  const wind = [-f.vel[0] * o.drag, (f.lift - f.vel[1]) * o.drag, -f.vel[2] * o.drag];
  const keep = Math.pow(0.965, h * 60), fall = 9.8 * o.fall * h * h;
  const pulls = new Float32Array(n);
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) pulls[i * W + j] = 1 - Math.exp(-o.pull(j, i) * h);
  const pin = new Uint8Array(n);
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) pin[i * W + j] = o.pinned(j, i) ? 1 : 0;
  // (The links, and their lengths in its shape, once a frame: along, down, and two down.)
  const links: number[] = [];
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
    const ka = i * W + j;
    for (const [dj, di] of [[1, 0], [0, 1], [0, 2]] as const) {
      const j2 = j + dj, i2 = i + di;
      if (j2 > cols || i2 > rows || (di && o.joined && !o.joined(i, i2))) continue;
      const kb = i2 * W + j2;
      if (pin[ka] && pin[kb]) continue;
      links.push(ka, kb);
    }
  }
  const L = new Float32Array(links.length / 2);
  for (let l = 0; l < L.length; l++) { const a = links[l * 2] * 3, b = links[l * 2 + 1] * 3; L[l] = Math.hypot(G[a] - G[b], G[a + 1] - G[b + 1], G[a + 2] - G[b + 2]) * 1.02; }
  // (The capsules as numbers: one end, the way to the other and its length squared, the radius kept off; and a ball round each, to pass by quickly.)
  const nc = caps.length, C = new Float32Array(nc * 12);
  caps.forEach(([a, b, r], k) => {
    const o2 = k * 12, rr = r + 0.005;
    C[o2] = a.x; C[o2 + 1] = a.y; C[o2 + 2] = a.z; C[o2 + 3] = b.x - a.x; C[o2 + 4] = b.y - a.y; C[o2 + 5] = b.z - a.z;
    C[o2 + 6] = C[o2 + 3] ** 2 + C[o2 + 4] ** 2 + C[o2 + 5] ** 2 || 1e-12; C[o2 + 7] = rr;
    C[o2 + 8] = (a.x + b.x) / 2; C[o2 + 9] = (a.y + b.y) / 2; C[o2 + 10] = (a.z + b.z) / 2; C[o2 + 11] = (Math.sqrt(C[o2 + 6]) / 2 + rr) ** 2;
  });
  const sb = surface.box, q = new THREE.Vector3();
  const collide = () => {
    for (let k = 0; k < n; k++) {
      if (pin[k]) continue;
      const p = k * 3;
      let x = X[p], y = X[p + 1], z = X[p + 2];
      for (let c = 0; c < nc; c++) {
        const o2 = c * 12;
        if ((x - C[o2 + 8]) ** 2 + (y - C[o2 + 9]) ** 2 + (z - C[o2 + 10]) ** 2 > C[o2 + 11]) continue;
        const px = x - C[o2], py = y - C[o2 + 1], pz = z - C[o2 + 2];
        let t = (px * C[o2 + 3] + py * C[o2 + 4] + pz * C[o2 + 5]) / C[o2 + 6];
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = C[o2] + C[o2 + 3] * t, cy = C[o2 + 1] + C[o2 + 4] * t, cz = C[o2 + 2] + C[o2 + 5] * t;
        const ex = x - cx, ey = y - cy, ez = z - cz, d2 = ex * ex + ey * ey + ez * ez, r = C[o2 + 7];
        if (d2 < r * r && d2 > 1e-18) { const kk = r / Math.sqrt(d2); x = cx + ex * kk; y = cy + ey * kk; z = cz + ez * kk; }
      }
      if (x > sb[0] && x < sb[3] && y > sb[1] && y < sb[4] && z > sb[2] && z < sb[5]) { q.set(x, y, z); offSurface(q, surface); x = q.x; y = q.y; z = q.z; }
      X[p] = x; X[p + 1] = y; X[p + 2] = z;
    }
  };
  for (let s = 0; s < SUB; s++) {
    for (let k = 0; k < n; k++) {
      const p = k * 3;
      if (pin[k]) { X[p] = Y[p] = G[p]; X[p + 1] = Y[p + 1] = G[p + 1]; X[p + 2] = Y[p + 2] = G[p + 2]; continue; }
      const pl = pulls[k];
      for (let c = 0; c < 3; c++) {
        const air = wind[c] * h, v = (X[p + c] - Y[p + c] - air) * keep + air;
        Y[p + c] = X[p + c];
        let nx = X[p + c] + v;
        if (c === 1) nx -= fall;
        X[p + c] = nx + (G[p + c] - nx) * pl;
      }
    }
    for (let it = 0; it < PASSES; it++) {
      for (let l = 0; l < L.length; l++) {
        const ka = links[l * 2], kb = links[l * 2 + 1], a = ka * 3, b = kb * 3;
        const ex = X[b] - X[a], ey = X[b + 1] - X[a + 1], ez = X[b + 2] - X[a + 2], d2 = ex * ex + ey * ey + ez * ez, Ll = L[l];
        if (d2 <= Ll * Ll || d2 < 1e-18) continue;
        const d = Math.sqrt(d2), k = (d - Ll) / d, wa = pin[ka] ? 0 : pin[kb] ? 1 : 0.5, wb = pin[kb] ? 0 : pin[ka] ? 1 : 0.5;
        X[a] += ex * k * wa; X[a + 1] += ey * k * wa; X[a + 2] += ez * k * wa;
        X[b] -= ex * k * wb; X[b + 1] -= ey * k * wb; X[b + 2] -= ez * k * wb;
      }
      // (Out of her body every other pass, and last.)
      if (it % 2 === 1) collide();
    }
  }
}

/** Her upper body's surface for the cloth: how far apart its points are (m), how far off them the cloth's kept (m: more than that, so the cloth between its own points, a few cm apart, stays off her too), and the cell of the grid they're found by (no smaller than that). */
const SURFACE = { cell: 0.025, off: 0.03, grid: 0.032 };
interface Surface { at: Float32Array; grid: Map<number, number[]>; box: Float32Array }
const cellKey = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
/** A point moved off her surface: out from each surface point nearer than SURFACE.off, to that far. */
function offSurface(q: THREE.Vector3, s: Surface) {
  const c = SURFACE.grid, r = SURFACE.off, cx = Math.floor(q.x / c), cy = Math.floor(q.y / c), cz = Math.floor(q.z / c);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
    const list = s.grid.get(cellKey(cx + dx, cy + dy, cz + dz));
    if (!list) continue;
    for (const i of list) {
      const ex = q.x - s.at[i * 3], ey = q.y - s.at[i * 3 + 1], ez = q.z - s.at[i * 3 + 2], d = Math.hypot(ex, ey, ez);
      if (d < r && d > 1e-9) { const k = r / d; q.set(s.at[i * 3] + ex * k, s.at[i * 3 + 1] + ey * k, s.at[i * 3 + 2] + ez * k); }
    }
  }
}

/** The cape's grid: columns across (its left edge to its right), rows down (collar to hem). */
const CAPE = { cols: 56, rows: 20 };
/** How far round her neck it goes each way from the middle of her back (degrees): to either side of her throat. */
const CAPE_SPAN = 145;
/** Its cane ribs, fanning from her neck: its hem bows in between them. */
const RIBS = 6;
/**
 * The cape's cloth: indigo, a faint weave, its cane ribs a shade
 * lighter, a saffron cord along its collar, and at its hem a saffron band
 * with the indigo wind chevron (her people's updraft mark, as on her sash).
 * u across it (edge to edge), v down (collar 0 to hem 1).
 */
function clothTexture() {
  const W = 1024, H = 256, px = new Uint8Array(W * H * 4);
  const indigo = [47, 63, 110], rib = [79, 98, 156], saffron = [224, 164, 58], cream = [232, 220, 196];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H, weave = 0.94 + 0.06 * (((x >> 1) + (y >> 1)) % 2);
    let c = indigo;
    const toRib = Math.abs(u * RIBS - Math.round(u * RIBS)) * (W / RIBS);
    if (toRib < 2.5 && v < 0.86) c = rib;
    if (v < 0.035) c = saffron;
    if (v > 0.86) {
      const h = (v - 0.86) / 0.14, q = (x % 32) / 32, zig = 0.3 + 0.4 * Math.abs(2 * q - 1);
      c = h < 0.12 || h > 0.9 ? cream : Math.abs(h - zig) < 0.1 ? indigo : saffron;
    }
    for (let k = 0; k < 3; k++) px[(y * W + x) * 4 + k] = Math.round(c[k] * weave);
    px[(y * W + x) * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(px, W, H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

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

/** The parachute landing fall, to her right. */
const PLF_KEYS: [number, KeyPose][] = [
  // Feet and knees together and bent, chin tucked, elbows in, hands up by her face.
  [0.06, pose([
    both('upperLeg', [0.03, -0.92, 0.38]), both('lowerLeg', [0.02, -0.95, -0.3]), both('foot', [0, -0.6, 0.8]),
    both('upperArm', [0.25, -0.45, 0.85]), both('lowerArm', [0.05, 0.65, 0.6]), both('hand', [0.05, 0.75, 0.5]),
  ], { spine: [0.2, 0, 0], chest: [0.15, 0, 0], neck: [0.45, 0, 0], head: [0.2, 0, 0] })],
  // The balls of her feet, then down the side of her calf and thigh: knees folding, turning away.
  [0.3, pose([
    both('upperLeg', [0.05, -0.6, 0.78]), both('lowerLeg', [0.03, -0.9, -0.42]), both('foot', [0, -0.7, 0.7]),
    both('upperArm', [0.28, -0.4, 0.86]), both('lowerArm', [0.05, 0.7, 0.6]), both('hand', [0.05, 0.8, 0.5]),
  ], { spine: [0.35, -0.2, 0], chest: [0.25, -0.15, 0], neck: [0.5, 0, 0], head: [0.25, 0, 0] })],
  // Hip and back: curled on the ground, legs together, chin in.
  [0.75, pose([
    both('upperLeg', [0.05, -0.2, 0.98]), both('lowerLeg', [0.04, -0.95, -0.3]), both('foot', [0, -0.9, 0.4]),
    both('upperArm', [0.25, -0.3, 0.9]), both('lowerArm', [0.05, 0.75, 0.6]), both('hand', [0.05, 0.85, 0.5]),
  ], { spine: [0.45, 0, 0], chest: [0.35, 0, 0], neck: [0.5, 0, 0], head: [0.25, 0, 0] })],
  [1.05, pose([
    both('upperLeg', [0.06, -0.25, 0.97]), both('lowerLeg', [0.04, -0.95, -0.3]), both('foot', [0, -0.9, 0.4]),
    both('upperArm', [0.3, -0.6, 0.75]), both('lowerArm', [0.1, -0.2, 0.97]), both('hand', [0.1, -0.3, 0.95]),
  ], { spine: [0.4, 0, 0], chest: [0.3, 0, 0], neck: [0.3, 0, 0] })],
  // She lies there a moment.
  [1.5, pose([
    both('upperLeg', [0.07, -0.4, 0.92]), both('lowerLeg', [0.04, -0.97, -0.2]), both('foot', [0, -0.9, 0.4]),
    both('upperArm', [0.4, -0.75, 0.5]), both('lowerArm', [0.2, -0.5, 0.85]), both('hand', [0.15, -0.5, 0.85]),
  ], { spine: [0.3, 0, 0], chest: [0.2, 0, 0], neck: [0.15, 0, 0] })],
];

