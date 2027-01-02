/**
 * Fey uses the same animations on foot and in a jump as in Monet. Monet’s
 * retarget.ts and rig.ts adapt Kevin Iglesias’s idle, walk, run, jump, fall
 * and landing to her skeleton. Flying,
 * she's posed by hand each frame, spread in the suit, and the two are blended
 * by how open the suit is, so it sweeps open out of the jump and folds back
 * into the landing.
 *
 * Standing, walking and running are blended by speed, walk and run sharing
 * one phase advanced by the ground covered over the clips' own stride, so the
 * feet keep pace with the ground. For a standing jump, vertical speed picks
 * the pose. From a run, she drives one knee up, then reaches for the ground
 * or tips into flight. A long drop crosses into the fall loop.
 * A jump lands on its feet. A wingsuit landing folds straight from flight
 * into a low plant, a running stride or a roll, resting on the lowest joint.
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
import { JumpPose, leapContact, smooth01, turnInBody } from '../../monet/src/runningJump';
import { blendGaits, measureStride } from '../../monet/src/gait';
import { Dynamics } from '../../monet/src/dynamics';
import { fetchGltf, loadGltf, parseGltf } from '../../monet/src/gltf';
import { CMU_BONES, LEAP_CLIPS, IGLESIAS_BONES, IGLESIAS_CLIPS, AIR_CLIPS, UAL2_BONES, retargetClips } from '../../monet/src/retarget';
import { Pose, blendPoses, poseMirror, sampleClip, worldMatrices, type Clip, type Joint, type Quat } from '../../monet/src/rig';
import { FLIGHT_CONTACT, EXECUTE_FOLD_TIME, FLYBY_RECOVERY, LANDING_TIME, AERIAL_ATTACKS, ATTACKS, type AirPose, type Flyer, type GroundStep } from './flight';

import { strikeClips, STRIKE_CONTACT, REBOUND_TOUCH } from './airKicks';
import { getUpClips } from './getup';
import { climbKeys, wallKeys, CLIMB_TIME, climbReach, climbRelease, climbTilt, slopedKeys, type Climb } from './ledge';
import { wallPose } from './wallPose';
import { DROP_RUN, ROLL_CATCH, ROLL_SETTLE, RUN_CONTACT, RUN_STEP, SKIM_RUN } from './runLanding';
import { WALL_CATCH } from './wallClimb';
import { reachHand, supportArm, supportBaker, type SupportKey } from './support';
import { BOARD, BOARDING, DISMOUNT, JUMP_OFF_TIME, RIDE_LOAD, RIDE_PITCH, RIDE_TURN, SEATED, WHISTLE } from './mounting';
import { BowHand, bowTargets, type BowPose } from './bowPose';
import { SneakPose, TOE_HEIGHT, sneakClips } from '../../monet/src/sneak';
import { Hands, FINGERS } from '../../monet/src/hands';
import { RAG_POINTS, Ragdoll, ragdollReady, warmRagdoll, type RagName, type RagPart } from './ragdoll';
import { Shawl } from './shawl';
import { FootPlacement, legPose, SOLE, type StrikeSupport } from './footPlacement';
import { AttackStep } from './attackStep';
import { SlopeGait } from './slopeGait';
import { SlopeIdle } from './slopeIdle';
import { charcoalMaterial, charcoalMesh } from './charcoal';
import { HERO_HEIGHT as HEIGHT } from './figureSize';
import type { Vec3 } from './world';

/** How long (s) she takes to go into the flight pose as the suit opens, and out of it. */
const SUIT_OPENS = 0.6, SUIT_SHUTS = 0.3;
const NO_STRIKE: StrikeSupport = { weight: 0, planted: 0 };
/** The blend now, for the HUD: each part's weight (0-1), and what the flight pose is doing. */
export interface AnimState {
  climb: number;
  idle: number; walk: number; run: number; sprint: number; jump: number; /** How much of a running jump's stride is in the jump. */ leap: number; roll: number; brake: number; fall: number; land: number; suit: number;
  /** The ground speed the gait is for (m/s), and the gait's phase (0-1). */
  speed: number; phase: number;
  /** Flight: sweep (-1 diving … 1 flaring), bank (-1 … 1), tuck, fabric buffet and updraft lift (0-1). */
  sweep: number; bank: number; tuck: number; buffet: number; gust: number;
}

const IDLE_STATE: AnimState = {
  idle: 1, walk: 0, run: 0, sprint: 0, jump: 0, leap: 0, climb: 0, roll: 0, brake: 0, fall: 0, land: 0,
  suit: 0, speed: 0, phase: 0, sweep: 0, bank: 0, tuck: 0, buffet: 0, gust: 0,
};

export class Character {
  readonly root = new THREE.Group();
  readonly wings = new Shawl();
  readonly grip = new BowHand('L');
  readonly pinch = new BowHand('R');
  readonly state = { ...IDLE_STATE };
  /** The pace (m/s) her walk, run and sprint were keyed at, once loaded. */
  readonly pace = { walk: 1.7, run: 3.6, sprint: 6 };
  ready = false;
  /** For looking at a clip on her (from the console: soar.fey.preview = { clip: 'leapR', t: 0.5 }). */
  preview: { clip: string; t: number } | null = null;

  private bones = new Map<string, THREE.Bone>();
  /** Joint index → the three.js bone it drives. */
  private boneOf: (THREE.Bone | null)[] = [];
  private J: Joint[] = [];
  private index = new Map<string, number>();
  private mirrorPose!: (p: Pose) => void;
  private clips: Record<string, Clip | null> = {};
  private strikes!: ReturnType<typeof strikeClips>;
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
  private lastSpawn?: symbol;
  private sneak!: SneakPose;
  private lowClips!: ReturnType<typeof sneakClips>;
  private jump!: JumpPose;
  private landClock = Infinity;
  private comboCatch = { knee: 'R' as 'L' | 'R', t: 0, weight: 0 };
  private landDepth = 0;
  private lastMode = '';
  private lay = 0;
  /** Time since the suit opened (the deploy plays over its first second), and how far she has folded into contact (0-1). */
  private flyClock = 0;
  private fold = 0;
  private runLead: 'L' | 'R' = 'L';
  private runTravel = 0;
  private bodyQ = new THREE.Quaternion();
  private rideYaw = 0;
  private readonly rideTilt = new THREE.Quaternion();
  private slope!: SlopeIdle;
  private wallStance!: Pose;
  private flightFacing?: THREE.Quaternion;
  private pullUp!: (c: Climb) => Clip;
  private gripWeight = 0;
  private hill!: SlopeGait;
  private placement!: FootPlacement;
  private attackStep!: AttackStep;
  private balance = 0;
  private seated = 0;
  private landingLead = 0;
  private landingSide = 1;
  private boardingFrom?: { pose: Pose; turn: number; tilt: THREE.Quaternion; toes?: { L: THREE.Vector3; R: THREE.Vector3 } };
  private lean = 0;
  private speedBefore = 0;
  private gust = 0;
  /** Her root's and every bone's world turn at the moment of the crash (and each bone's parent's). */
  private limp0: { root: THREE.Quaternion; bones: (THREE.Quaternion | null)[]; parents: (THREE.Quaternion | null)[] } | null = null;
  private getUpOffset = new THREE.Vector3();
  private parts: (RagPart | undefined)[] = [];
  private noRagdoll = false;
  /**
   * The flinch: her trunk knocked away from what hit her and springing back (radians about her own x, y and z, and
   * how fast each is going), and how long since the hit when last looked (to see a new one).
   */
  private recoil = { a: [0, 0, 0] as V3, v: [0, 0, 0] as V3, since: 99 };
  private flinchPoses: { from: Pose; key: Pose } | null = null;
  private wasFlying = false;
  /** The suit's opening as she shows it: a clock (0-1) and its eased value. */
  private opening = 0;
  private opened = 0;
  private lastBank = 0;
  private bankRate = 0;
  private restWorld!: Float32Array;
  /** The flight pose's springs (each limb's aim, and the head's look). */
  private springs = new Map<string, { p: V3; v: V3 }>();
  /** Each hand's axes in its own frame: along the fingers, the line they curl about, out of the palm, and the thumb's curl. */
  private hands!: Hands;

  async load(modelUrl: string, animationsUrl: string, leapUrl: string, airUrl: string, movesUrl?: string) {
    // Three draws Fey and Monet animates her. Both read the same GLB.
    const modelData = fetchGltf(modelUrl);
    const [gltf, target, source, leaps, airs] = await Promise.all([
      modelData.then(data => new GLTFLoader().parseAsync(data, THREE.LoaderUtils.extractUrlBase(modelUrl))),
      modelData.then(data => parseGltf(data, modelUrl, { images: false })),
      loadGltf(animationsUrl), loadGltf(leapUrl), loadGltf(airUrl), ragdollReady,
    ]);
    try { warmRagdoll(); } catch { /* (She'll crash without it, a frame slower the first time.) */ }
    charcoalMaterial(this.wings.material, 'shawl', true);
    const model = gltf.scene;
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone);
      const mesh = o as THREE.SkinnedMesh;
      if (mesh.isSkinnedMesh) {
        mesh.frustumCulled = false;
        charcoalMesh(mesh);
      }
    });

    // The clips, retargeted onto her skeleton as monet does (her arched back straightened by 40%, as monet's straightenBack).
    const J = (this.J = target.joints);
    J.forEach((j, i) => this.index.set(j.name, i));
    this.mirrorPose = poseMirror(J, this.index);
    this.boneOf = J.map((j) => this.bones.get(j.name) ?? null);
    const clips = retargetClips(source, target, IGLESIAS_CLIPS, IGLESIAS_BONES, 0.4);
    if (!clips) throw new Error('soar: Fey or the animations are missing a bone');
    for (const c of clips) this.clips[c.name] = c;
    // An animator's air loop (Quaternius's Universal Animation Library, CC0): only its movement is used, laid over a running jump's stride.
    const air = retargetClips(airs, target, AIR_CLIPS, UAL2_BONES, 0.4);
    if (!air) throw new Error('soar: Fey or the air loop is missing a bone');
    for (const c of air) this.clips[c.name] = c;
    // More of Kevin Iglesias's moves, if they're there (public/animations/moves.glb, baked from his Human Basic
    // Motions and Human Melee Animations packs): a landing roll,
    // her punches, spinning kick and flinch. The front kick is keyed on her own rig.
    if (movesUrl) {
      try {
        const moves = retargetClips(await loadGltf(movesUrl), target,
          ['roll', 'punch1', 'punch2', 'punch3', 'kick2', 'hit'].map(name => ({ name, from: name, once: true })),
          IGLESIAS_BONES, 0.4);
        if (moves) for (const c of moves) this.clips[c.name] = c;
      } catch { /* (none: she does without) */ }
    }
    const mocap = retargetClips(leaps, target, LEAP_CLIPS, CMU_BONES, 0.4);
    if (!mocap) throw new Error('soar: Fey or the leap is missing a bone');
    for (const c of mocap) this.clips[c.name] = c;
    const n = J.length;
    this.P = { idle: new Pose(n), walk: new Pose(n), run: new Pose(n), sprint: new Pose(n), ground: new Pose(n), jump: new Pose(n), fall: new Pose(n), air: new Pose(n), land: new Pose(n), fly: new Pose(n), out: new Pose(n), tmp: new Pose(n), key: new Pose(n), limp: new Pose(n), strike: new Pose(n), from: new Pose(n) };
    this.world = new Float32Array(n * 16);

    this.hands = new Hands(J, this.index);

    // Her size, from the mesh; scaled to 1.7 m, her hips at the root's origin.
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const height = box.max.y - box.min.y;
    const scale = HEIGHT / height;
    for (const point of [this.grip, this.pinch]) {
      const side = point.side;
      const turn = this.handTurn(side, [0, 0, 1], [side === 'L' ? -1 : 1, 0, 0]);
      point.attachTo(this.bones.get('hand' + side)!, new THREE.Quaternion(...turn), scale);
    }
    this.strikes = strikeClips(this.index, J, scale);
    Object.assign(this.clips, this.strikes.ground);
    worldMatrices(J, new Pose(n).rest(J), this.world);
    this.restWorld = this.world.slice();
    this.unit = { height, scale, foot: this.lowestFoot(), hips: this.y('hips') };
    model.scale.setScalar(scale);
    model.position.set(0, -this.unit.hips * scale, 0);
    this.root.add(model);
    this.figure = model;

    // Support poses use the scaled lengths of her own limbs.
    // Follow the rise of the neck and roll each palm around its curved sides.
    const ridePalm = (s: string) => {
      const side = s === 'L' ? 1 : -1;
      return new THREE.Quaternion(...this.handTurn(s, norm([side * 0.18, -0.04, 1]), [-side * 0.46, -1, 0]));
    };
    // Let her spread her fingers for support and tuck the thumbs in under the palms.
    const hands = this.P.tmp.rest(J);
    for (const s of ['L', 'R']) this.hands.fingers(hands, s, s === 'L' ? 1 : -1, { curl: 0.02, spread: 0.18, time: 0, flutter: 0, plant: true });
    const fingers = J.flatMap((j, i) => FINGERS.some(f => j.name.startsWith(f)) ? [{
      joint: i, path: 'rotation' as const, times: new Float32Array([0]), values: hands.r.slice(i * 4, i * 4 + 4), interp: 'LINEAR' as const,
    }] : []);
    const bakeRide = supportBaker(J, scale, ridePalm);
    this.clips.seated = bakeRide('seated', SEATED, 1, { inPlace: true, loop: true, release: () => 0 });
    this.clips.rideLoad = bakeRide('rideLoad', RIDE_LOAD, 1, { inPlace: true, release: () => 0 });
    this.clips.rideTurn = bakeRide('rideTurn', RIDE_TURN, 1, { inPlace: true, release: () => 0 });
    this.clips.ridePitch = bakeRide('ridePitch', RIDE_PITCH, 1, { inPlace: true, release: () => 0 });
    for (const [name, move] of Object.entries(BOARDING)) {
      const clip = bakeRide('mount' + name, move.poses, move.duration, {
        inPlace: !('turn' in move),
        softReach: (phase, s) => move.hand(phase, s).free,
        poseShoulder: (phase, s, reach) => {
          // Reach from the shoulder blade. Raising an arm lifts that
          // collarbone and reaching across the chest brings it forward.
          const side = s === 'L' ? 1 : -1;
          const weight = side * (1 - smooth01((phase - move.seat + 0.17) / 0.17));
          const raise = smooth01((reach.y + 26) / 65);
          const extend = THREE.MathUtils.clamp((reach.z - 4) / 40, -0.65, 1);
          return new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.41 * weight * extend, 0.49 * weight * raise));
        },
        poseHand: (phase, s, forearm, finger) => {
          const { sign, along, normal, free, grip } = move.hand(phase, s);
          // A loose wrist follows the swinging forearm. Roll inward as the
          // elbow folds, then spread the fingers ahead of the plant.
          const fold = free * smooth01((0.88 - forearm.z) / 1.25);
          this.hands.turnFingers(s, sign, {
            curl: 0.1 + 0.18 * grip + 0.32 * fold, curlStep: 0.05 * grip + 0.06 * fold,
            spread: 0.12 + 0.13 * free - 0.15 * fold, plant: 1 - free,
            time: phase * move.duration, flutter: free * 0.7,
          }, finger);
          const forward = new THREE.Vector3(...along).normalize();
          const palm = new THREE.Quaternion(...this.handTurn(s, forward.toArray(), normal));
          const aim = forearm.clone().addScaledVector(forward, 0.36);
          aim.y -= 0.13 + 0.21 * fold;
          const swing = new THREE.Quaternion().setFromUnitVectors(forward, aim.normalize());
          const roll = new THREE.Quaternion().setFromAxisAngle(aim, -sign * (0.28 + 0.48 * fold));
          const reaching = palm.clone().premultiply(swing).premultiply(roll);
          palm.slerp(reaching, free);
          return palm.slerp(ridePalm(s), smooth01((phase - move.seat + 0.1) / 0.1));
        },
      });
      if ('turn' in move) this.balanceVault(clip, move.turn);
      this.clips['mount' + name] = clip;
    }
    for (const [name, keys] of Object.entries(DISMOUNT)) {
      const leads = (s: string) => name !== 'leap' && s === 'L';
      const release = (s: string) => leads(s) ? 0.05 : 0.19;
      this.clips['jumpOff' + name] = bakeRide('jumpOff' + name, keys, JUMP_OFF_TIME, {
        inPlace: true,
        softReach: (phase, s) => smooth01((phase - release(s)) / 0.13),
        poseHand: (phase, s, forearm, finger) => {
          // Peel off the hide, let the wrist trail the swing, then open
          // the fingers for balance. Mirror together with the leading arm.
          const sign = s === 'L' ? 1 : -1;
          const t = phase - release(s);
          const lift = smooth01(t / 0.13), fan = smooth01((t - 0.12) / 0.17), gather = lift - fan;
          this.hands.turnFingers(s, sign, {
            curl: 0.09 + 0.35 * gather + 0.15 * smooth01((phase - 0.58) / 0.2), curlStep: 0.06 * gather,
            spread: 0.12 - 0.09 * gather + 0.12 * fan, plant: 1 - lift, time: phase, flutter: fan,
          }, finger);
          // Carry the palm with the forearm. Projecting a fixed down
          // vector onto it flips the wrist as the hand swings overhead.
          const swing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), forearm);
          const inward = name === 'leap' ? 0.18 : leads(s) ? 0.38 : 0.58;
          const normal = new THREE.Vector3(-sign * inward, -1, 0).normalize().applyQuaternion(swing);
          const along = forearm.clone().addScaledVector(normal, 0.34 * gather - 0.13 * fan).normalize();
          const free = new THREE.Quaternion(...this.handTurn(s, along.toArray(), normal.toArray()));
          return ridePalm(s).slerp(free, lift);
        },
      });
    }
    const palm = (s: string) => new THREE.Quaternion(...this.handTurn(s, norm([s === 'L' ? 0.18 : -0.18, -0.14, 1]), [0, -1, 0]));
    const bake = supportBaker(J, scale, palm);
    this.lowClips = sneakClips(J, scale, bake);
    Object.assign(this.clips, this.lowClips);
    const runOut = { inPlace: true, softReach: () => 1 };
    this.clips.skimRun = bake('skimRun', SKIM_RUN, 0.5, runOut);
    this.clips.dropRun = bake('dropRun', DROP_RUN, 0.5, runOut);
    this.clips.rollCatch = bake('rollCatch', ROLL_CATCH, 0.36, { inPlace: true });
    this.clips.rollSettle = bake('rollSettle', ROLL_SETTLE, 0.32, { inPlace: true });
    // Turn the palms down as the hands reach out for balance.
    const brace = { release: (t: number) => 1 - 0.65 * smooth01((t - 0.08) / 0.22) * (1 - smooth01((t - 0.4) / 0.32)) };
    this.clips.brace = bake('brace', braceKeys(1), LANDING_TIME.brace, brace);
    this.clips.braceLight = bake('braceLight', braceKeys(0), LANDING_TIME.brace, brace);
    this.clips.braceDrop = bake('braceDrop', dropBrace(), LANDING_TIME.brace, brace);
    this.clips.fourpoint = bake('fourpoint', FOURPOINT_KEYS, LANDING_TIME.fourpoint, { inPlace: true });
    this.clips.fourpoint.tracks.push(...fingers);
    for (const clip of getUpClips(bake, this.hands, this.handTurn.bind(this))) this.clips[clip.name] = clip;
    const climb = { inPlace: true, release: climbRelease };
    this.clips.climb = bake('climb', climbKeys, CLIMB_TIME, climb);
    this.clips.climbWall = bake('climbWall', wallKeys, CLIMB_TIME, climb);
    const slopes = new WeakMap<Climb, Clip>();
    this.pullUp = c => {
      if (c.normal[1] > 0.99999) return c.narrow ? this.clips.climbWall! : this.clips.climb!;
      let clip = slopes.get(c);
      if (!clip) {
        const up = new THREE.Vector3(0, 1, 0);
        const normal = new THREE.Vector3(...c.normal).applyAxisAngle(up, -c.yaw);
        const tilt = new THREE.Quaternion().setFromUnitVectors(up, normal);
        const fit = supportBaker(J, scale, s => palm(s).premultiply(tilt));
        clip = fit('climb', slopedKeys(c), CLIMB_TIME, climb);
        slopes.set(c, clip);
      }
      return clip;
    };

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
    this.stride.walk = measureStride(this.clips.walk!, this.J, height) ?? 0.8;
    this.stride.run = measureStride(this.clips.run!, this.J, height) ?? 1.5;
    this.pace.walk = (this.stride.walk * HEIGHT) / this.clips.walk!.duration;
    this.pace.run = (this.stride.run * HEIGHT) / this.clips.run!.duration;
    this.stride.sprint = measureStride(this.clips.sprint!, this.J, height) ?? 2.2;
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

  /** Let the chase camera share the body's climb without following the gait's bob. */
  get stepOffset() { return this.placement?.stepOffset ?? 0; }

  /** How much higher her left foot is than her right, in the pose just drawn (figure heights): it changes sign as each foot comes down. */
  get feet() { return this.ready ? (this.y('footL') - this.y('footR')) / this.unit.height : 0; }

  /** Distance in metres from the posed heel or toe to the supporting plane. */
  bootClearance(f: Flyer, side: 'L' | 'R') {
    const contact = this.placement.clearance(side);
    if (contact !== undefined) return contact;
    const at = f.renderPos ?? f.pos;
    const up = this.v3.set(0, 1, 0).applyQuaternion(this.rideTilt);
    if (this.balance) up.lerp(this.hill.normal, this.balance).normalize();
    const height = (name: string) => {
      const m = this.bones.get(name + side)!.matrixWorld.elements;
      return (m[12] - at[0]) * up.x + (m[13] - at[1] + f.hip) * up.y + (m[14] - at[2]) * up.z;
    };
    const toe = THREE.MathUtils.lerp(0.02, TOE_HEIGHT, this.sneak.toeSupport + this.balance);
    return Math.min(height('foot') - SOLE, height('toe') - toe);
  }

  /** The ballistic arc carries her centre of mass. As a knee comes up
   * or an arm swings out, let the hips move the other way. Estimate the
   * mass distribution once on her own rig, in the walrus's frame. */
  private balanceVault(clip: Clip, turn: (t: number) => number) {
    const hip = this.index.get('hips')!, up = new THREE.Vector3(0, 1, 0);
    const rest = new THREE.Vector3(...this.J[hip].t);
    const mass = {
      chest: 0.31, head: 0.09, lowerArmL: 0.03, lowerArmR: 0.03, handL: 0.02, handR: 0.02,
      lowerLegL: 0.1, lowerLegR: 0.1, footL: 0.05, footR: 0.05,
    };
    const parts = Object.entries(mass).map(([name, weight]) => ({ offset: 16 * this.index.get(name)! + 12, weight }));
    const centre = (t: number) => {
      sampleClip(clip, t * clip.duration, this.J, this.P.tmp, false);
      worldMatrices(this.J, this.P.tmp, this.world);
      const hips = new THREE.Vector3().fromArray(this.world, 16 * hip + 12);
      const point = new THREE.Vector3(), sum = new THREE.Vector3();
      for (const { offset, weight } of parts) sum.addScaledVector(point.fromArray(this.world, offset).sub(hips), weight);
      return sum.applyAxisAngle(up, turn(t));
    };
    const { release, seat } = BOARD;
    const from = centre(release), to = centre(seat);
    // Preserve the authored weight shift over the toes before takeoff.
    const { times, values } = clip.tracks.find(tr => tr.joint === hip && tr.path === 'translation')!;
    for (let i = 0; i < times.length; i++) {
      const t = times[i] / clip.duration;
      const weight = smooth01((t - release) / 0.09) * smooth01((seat - t) / 0.12);
      if (!weight) continue;
      const shift = from.clone().lerp(to, (t - release) / (seat - release))
        .sub(centre(t)).applyAxisAngle(up, -turn(t)).multiplyScalar(weight);
      shift.add(rest).toArray(values, 3 * i);
    }
  }

  // Sample the same approach before and after the swept catch. Both
  // angles reach the seat at the same phase and share the recovery.
  private sampleBoard(out: Pose, name: string, phase: number, steepness: number) {
    const clip = this.clips['mount' + name + (steepness === 1 ? 'Above' : '')]!;
    sampleClip(clip, phase * clip.duration, this.J, out, false);
    if (steepness === 0 || steepness === 1) return;
    const above = this.clips['mount' + name + 'Above']!;
    sampleClip(above, phase * above.duration, this.J, this.P.idle, false);
    blendPoses(this.P.tmp, [[out, 1 - steepness], [this.P.idle, steepness]]);
    out.copy(this.P.tmp);
  }

  // Spot the hold and lead with the near shoulder. The free hand and
  // trailing heel follow through. All channels arrive before the plant.
  private boardPose(from: Pose, to: Pose, t: number, side: number, grounded: boolean) {
    const out = this.P.tmp, weight = smooth01(t);
    blendPoses(out, [[from, 1 - weight], [to, weight]]);
    if (t <= 0 || t >= 1) return;
    const a = new THREE.Quaternion(), b = new THREE.Quaternion();
    const turn = (name: string, lead: number) => {
      const at = this.index.get(name)! * 4;
      const phase = smooth01(t + lead * 4 * t * (1 - t));
      a.fromArray(from.r, at).slerp(b.fromArray(to.r, at), phase).toArray(out.r, at);
    };
    turn('head', 0.22);
    turn('neck', 0.18);
    turn('chest', 0.12);
    turn('spine', 0.08);
    for (const s of ['L', 'R']) {
      const near = (s === 'L') === (side > 0);
      turn('shoulder' + s, near ? 0.18 : -0.08);
      turn('upperArm' + s, near ? 0.13 : -0.08);
      turn('lowerArm' + s, near ? 0.065 : -0.04);
      // Keep the grounded pair together until she rolls off the toe.
      if (!grounded) {
        turn('upperLeg' + s, near ? 0.07 : -0.07);
        turn('lowerLeg' + s, near ? 0.03 : -0.11);
        turn('foot' + s, near ? -0.03 : -0.16);
      }
    }
  }

  /** Push off the actual stance, even when she's turning toward the
   * walrus. Roll the supporting heel up around the ball of the foot
   * while the other knee is already swinging toward the handhold. */
  private vaultStep(pose: Pose, phase: number, side: number, floor: number) {
    const toes = this.boardingFrom?.toes;
    if (!toes) return;
    const point = (name: string) => {
      const v = new THREE.Vector3().fromArray(this.world, this.index.get(name)! * 16 + 12);
      v.y -= this.unit.hips;
      return v.multiplyScalar(this.unit.scale).applyQuaternion(this.root.quaternion).add(this.root.position);
    };
    const pelvis = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().fromArray(this.world, 16 * this.index.get('hips')!)).premultiply(this.root.quaternion);
    const yaw = new THREE.Euler().setFromQuaternion(this.root.quaternion, 'YXZ').y;
    // A running start can put the usual pushing leg in mid-stride.
    const support = Math.abs(toes.L.y - toes.R.y) > 0.09 ? (toes.L.y < toes.R.y ? 'L' : 'R') : side > 0 ? 'R' : 'L';
    for (const s of ['L', 'R'] as const) {
      const planted = s === support;
      const roll = smooth01((phase - (planted ? 0.078 : 0.048)) / 0.08);
      const release = smooth01((phase - (planted ? BOARD.takeoff : 0.07)) / 0.09);
      const weight = smooth01(phase / 0.045) * (1 - release);
      if (!weight) continue;
      const heading = yaw + (s === 'L' ? 0.13 : -0.13);
      const shoe = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.15 + roll * 0.95, heading, 0, 'YXZ'));
      const toe = toes[s].clone();
      toe.y = floor + 0.02 + (planted ? 0 : 0.15 * smooth01((phase - 0.055) / 0.065));
      const ankle = toe.sub(new THREE.Vector3().fromArray(pose.t, 3 * this.index.get('toe' + s)!)
        .multiplyScalar(this.unit.scale).applyQuaternion(shoe));
      const hip = point('upperLeg' + s), knee = point('lowerLeg' + s), foot = point('foot' + s);
      // Follow the departing hip before the knee reaches full extension.
      // A hard reach limit would lock the leg for a frame on a high vault.
      const upper = hip.distanceTo(knee), lower = knee.distanceTo(foot);
      ankle.lerp(foot, release);
      const reach = hip.distanceTo(ankle), limit = upper + lower - 0.14;
      if (reach > limit) {
        const length = limit + 0.11 * (1 - Math.exp((limit - reach) / 0.11));
        ankle.lerp(hip, 1 - length / reach);
      }
      const { thigh, shin } = legPose(hip, ankle, heading, upper, lower);
      const bend = (bone: string, parent: THREE.Quaternion, goal: THREE.Quaternion) => {
        const i = this.index.get(bone + s)! * 4;
        const local = parent.clone().invert().multiply(goal);
        new THREE.Quaternion().fromArray(pose.r, i).slerp(local, weight).toArray(pose.r, i);
      };
      bend('upperLeg', pelvis, thigh);
      bend('lowerLeg', thigh, shin);
      bend('foot', shin, shoe);
      bend('toe', shoe, new THREE.Quaternion().setFromEuler(new THREE.Euler(0, heading, 0)));
    }
  }

  /** Start from the new pose on the first frame, even if no time has elapsed. */
  private resetPose() {
    this.lastMode = '';
    this.landingLead = 0;
    this.boardingFrom = undefined;
    Object.assign(this.state, IDLE_STATE);
    this.jump = new JumpPose(this.J, this.index, this.hands, this.clips.airIdle!);
    this.sneak = new SneakPose();
    this.hill = new SlopeGait();
    this.slope = new SlopeIdle(this.J, this.index, this.unit.scale);
    this.wallStance = new Pose(this.J.length);
    this.flightFacing = undefined;
    this.gripWeight = 0;
    this.placement = new FootPlacement(this.index, this.unit.scale, this.unit.hips);
    this.attackStep = new AttackStep(this.index, this.unit.scale, this.unit.hips);
    this.landClock = Infinity;
    this.comboCatch.weight = 0;
    this.lean = this.speedBefore = this.lay = this.fold = this.opening = 0;
    this.flyClock = this.lastBank = this.bankRate = this.gust = 0;
    this.rideTilt.identity();
    this.springs.clear();
    this.recoil = { a: [0, 0, 0], v: [0, 0, 0], since: 99 };
    this.dynamics?.reset();
    this.velBefore = null;
    this.wings.visible = false; // Re-seed the cloth on this frame, even for a short teleport.
  }

  update(f: Flyer, dt: number, bow?: BowPose) {
    if (!this.ready) return;
    if (this.lastSpawn !== f.spawnId) {
      this.lastSpawn = f.spawnId;
      this.resetPose();
    }
    this.time += dt;
    this.state.climb = 0;
    if (f.mode === 'crashed') {
      this.gripWeight = 0;
      this.placement.reset();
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
      // Express the last ragdoll pose in the new standing frame. Blend the pelvis
      // only once, so a roll of the root and one of the hips can't fight each other.
      this.bodyQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.yaw);
      const hips = this.index.get('hips')! * 4;
      const pelvis = new THREE.Quaternion().fromArray(this.P.limp.r, hips);
      this.bodyQ.clone().invert().multiply(this.root.quaternion).multiply(pelvis).toArray(this.P.limp.r, hips);
      // A limb can hang over a ledge, or the nearest standing spot can be
      // beside her. Carry the actual hip position into the first push.
      worldMatrices(this.J, this.P.limp, this.world);
      this.bones.get('hips')!.getWorldPosition(this.getUpOffset).sub(new THREE.Vector3(...f.pos));
      this.getUpOffset.y += f.hip + this.lowest(this.bodyQ, 'getup');
      this.lean = 0;
      // The ragdoll has already played out the impact. Don't replay the old recoil over its final pose.
      this.recoil = { a: [0, 0, 0], v: [0, 0, 0], since: f.hurt };
    }
    const st = this.state, C = this.clips, P = this.P, J = this.J;
    const flying = f.mode === 'flying', landed = f.flightLanding;
    const inAir = (f.mode === 'air' && !f.climbing) || flying;

    // Begin the coil or catch from the actual last stride or flight pose.
    if (f.mode === 'mounted' && this.lastMode && this.lastMode !== 'mounted' && f.walrus?.entry) {
      // The flight heading can be stale in a vertical dive. Read the
      // visible shoulder axis and keep the remaining tilt in that frame.
      const { yaw, entry: { yawOffset } } = f.walrus;
      const left = this.v3.set(1, 0, 0).applyQuaternion(this.root.quaternion);
      const angle = Math.atan2(-left.z, left.x) - yaw;
      let turn = Math.abs(left.y) > 0.95 ? yawOffset : Math.atan2(Math.sin(angle), Math.cos(angle));
      // Keep the planned direction for a half-turn straddling the seam.
      if (Math.abs(turn - yawOffset) > 1.9 * Math.PI) turn -= Math.sign(turn) * 2 * Math.PI;
      const tilt = new THREE.Quaternion().setFromAxisAngle(this.v3.set(0, 1, 0), -yaw - turn).multiply(this.root.quaternion);
      this.boardingFrom = { pose: new Pose(J.length).copy(P.out), turn, tilt };
      if (f.walrus.entry.floor !== undefined) {
        const toe = (s: string) => new THREE.Vector3().setFromMatrixPosition(this.bones.get('toe' + s)!.matrixWorld);
        this.boardingFrom.toes = { L: toe('L'), R: toe('R') };
      }
    } else if (f.mode !== 'mounted' || !f.walrus?.entry) this.boardingFrom = undefined;

    // --- On foot: the blend space by speed (stand → walk → run → sprint), one phase for all three gaits.
    const hs = Math.hypot(f.vel[0], f.vel[2]);
    const pc = this.pace, clamp = (x: number) => Math.min(Math.max(x, 0), 1);
    if (inAir && this.jump.airTime === 0) {
      // Pick the free knee once, before advancing the run underneath the leap.
      const steppingOff = f.walrusJump && f.walrus?.departure?.kind === 'hop';
      this.jump.launch(hs, pc, this.feet > 0, !steppingOff && !flying && !f.execution && !f.noclip,
        this.sneak.weight - this.sneak.slide);
    }
    const landingStride = f.mode === 'ground' && !landed && !f.busy ? this.jump.leap : 0;
    const runningOut = landed && f.landing === 'run';
    const firstStep = runningOut && this.lastMode !== 'ground';
    // Lead with the lower foot. Keep that choice through the fold.
    if (this.fold === 0 && (firstStep || (inAir && f.contactIn < f.foldLead))) {
      const height = (side: string) => this.bones.get('foot' + side)!.matrixWorld.elements[13];
      this.runLead = height('R') < height('L') ? 'R' : 'L';
    }

    // (A landing's skid at flying speed: the legs no faster than a sprint.)
    // The auto-lunge has its own stride. Feeding its burst of speed into ordinary
    // locomotion would play a second run underneath it and lift the planted foot.
    const aiming = f.attack?.landed ? undefined : f.attack?.aim ?? f.attack?.step;
    const opener = f.mode === 'ground' && f.attack?.index === 0 ? f.attack : null;
    // Keep running under the leap so the launch and first step share her momentum.
    const backingOff = f.sinceExecution < 0.3 && f.vel[0] * Math.sin(f.yaw) + f.vel[2] * Math.cos(f.yaw) < 0;
    const gait = f.mode === 'ground' && !aiming && !backingOff ? 1 : inAir ? this.jump.leapAmount * (1 - st.suit) : 0;
    const at = f.renderPos ?? f.pos;
    // Collision can stop her short of the requested stride, especially
    // when she follows a hit into a target that is still on its feet.
    const groundSpeed = (opener || f.crouch) && dt > 0 ? Math.hypot(at[0] - this.root.position.x, at[2] - this.root.position.z) / dt : hs;
    const incline = this.hill.update(f, dt);
    const n = this.hill.normal;
    const grade = f.mode === 'ground' && hs && !f.attack ? (f.vel[0] * n.x + f.vel[2] * n.z) / (hs * n.y) : 0;
    const target = Math.min(Math.min(hs, groundSpeed) * Math.hypot(1, grade), pc.sprint * 1.7) * gait;
    // From a standstill, push off the rear foot so the opposite foot
    // supports the striking arm at contact. Keep an existing run in phase.
    if (opener && !opener.aim && !opener.step && st.speed < 0.1 && target > 0.3) {
      const burst = smooth01((hs - pc.walk) / (pc.run - pc.walk));
      st.phase = (opener.leftLead ? 0.24 : 0.7) - 0.16 * burst;
    }
    const runningStart = st.speed > 0.7 * pc.run;
    if (firstStep) st.speed = target;
    else st.speed += (target - st.speed) * (1 - Math.exp(-dt * (opener ? 22 : 10)));
    const stride = blendGaits(st, pc, this.stride, HEIGHT);
    const run = st.run + st.sprint;
    // Match the step to travel even during the initial push and braking.
    const rate = (opener || runningOut ? target : st.speed) / stride;
    // Keep the requested stance playing under a strike. Only an advancing
    // opener needs the upright stride for its approach. This also lets a
    // crouch toggle during the combo change where the recovery will end.
    const stepping = opener?.advancing && !opener.landed;
    const stance = f.wantsCrouch && !stepping ? 1 : f.crouch;
    const low = this.sneak.lower(stance, dt, f.sliding, hs, inAir || !!f.attack || !!f.jumpKick);
    const length = gait && !inAir && !f.attack ? this.hill.strideScale : 1;
    st.phase = this.sneak.advance(st.phase, rate, target, dt, f.stealthSprint, length);
    // Only line up the recovery step once the lunge has taken both legs.
    if (opener && aiming && aiming.elapsed >= aiming.plantAt) st.phase = aiming.lead === 'L' ? 0.96 : 0.46;
    // Match the planted foot before sampling the first grounded frame.
    if (runningOut) {
      // The braked stride may be shorter than a sprint. The planted
      // sole and the gait underneath must advance by the same distance.
      const distance = hs * (firstStep ? f.modeTime : dt);
      this.runTravel = firstStep ? distance : this.runTravel + distance;
      const contact = this.runLead === 'L' ? 0.91 : 0.41;
      if (firstStep) st.phase = (contact + distance / stride) % 1;
    } else if (f.mode === 'ground' && f.busy && f.landing === 'roll') {
      if (f.rollStop) this.runTravel = this.lastMode === 'ground' ? this.runTravel + hs * dt : hs * f.modeTime;
      // Match the recovery stride to the foot that pushed out of the roll.
      const phase = (this.runLead === 'R' ? 0.78 : 0.28) - (LANDING_TIME.roll - f.modeTime) * st.speed / stride;
      st.phase = phase - Math.floor(phase);
    } else if (this.jump.airTime > 0 && landingStride > 0.3) {
      st.phase = this.jump.landingPhase(st.speed, f.modeTime, stride);
    }
    this.idleTime += dt;
    sampleClip(C.idle!, this.idleTime, J, P.idle);
    const standing = this.preview || low === 1 ? 0 : st.idle * (1 - (bow?.weight ?? 0));
    const slope = incline * standing;
    if (slope > 0) this.slope.pose(f, this.idleTime, P.tmp.copy(P.idle), n);
    sampleClip(C.walk!, st.phase * C.walk!.duration, J, P.walk);
    sampleClip(C.run!, st.phase * C.run!.duration, J, P.run);
    sampleClip(C.sprint!, st.phase * C.sprint!.duration, J, P.sprint);
    blendPoses(P.ground, [[P.idle, st.idle - slope], [P.tmp, slope], [P.walk, st.walk], [P.run, st.run], [P.sprint, st.sprint]]);
    if (low > 0) {
      st.phase = this.sneak.blend(dt, target, st.phase, this.idleTime, J, P, this.lowClips, this.hands, this.mirrorPose, !!opener);
    } else this.sneak.stand(st.speed);

    // --- In the air, and landing.
    if (!inAir && this.jump.airTime > 0.15 && !landed && !f.climb && f.mode === 'ground') {
      const kind = f.landing === 'soft' ? 1 : f.landing === 'run' ? 0.5 : 0;
      this.landDepth = this.jump.landingDepth(this.landDip, st.speed, this.pace.walk, f.landDrop, kind, landingStride);
      this.landClock = 0;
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
    const airW = this.jump.advance(dt, inAir, f.vel[1], f.modeTime, landingStride, landed, flying);
    st.fall = airW * this.jump.falling;
    st.jump = airW - st.fall;
    st.leap = this.jump.leap * airW;
    const clearance = f.mode === 'air' && !f.execution && !f.climbing ? f.altitude - f.hip : Infinity;
    this.jump.pose(P, C.jump!, this.jumpMarks, C, {
      dt, time: this.time, rise: f.vel[1], speed: st.speed, clearance,
      landed: f.mode === 'ground' ? f.modeTime : null, skipLeap: flying && this.opening === 1,
    });
    blendPoses(P.out, [[P.ground, 1 - airW], [P.air, airW]]);

    // --- Flying: the suit pose, blended in as the suit opens.
    // An in-flight link starts with the suit already open. Skip the takeoff
    // animation on that first pose, even while the game clock is stopped.
    if (this.lastMode === '' && flying && f.suit === 1) {
      this.opening = this.lay = 1;
      this.flyClock = 1;
    }
    this.flyClock = flying ? this.flyClock + dt : 0;
    // Bring the feet under her before contact. Limit the rate on a surprise ledge.
    if (inAir) {
      const reach = clamp(1 - f.contactIn / f.foldLead);
      if (f.landAs === 'brace') this.fold = Math.min(reach, this.fold + dt / 0.09);
      else if (f.landAs === 'roll') this.fold = Math.min((0.6 + 0.4 * f.rollGather) * reach, this.fold + dt / 0.12);
      else this.fold = f.landAs === 'run' ? Math.min(reach, this.fold + dt / 0.15) : 0.6 * reach;
    } else if (landed || (f.mode === 'ground' && f.landing === 'brace' && f.busy)) {
      this.fold = Math.min(1, this.fold + dt / (runningOut || f.landing === 'brace' ? 0.09 : 0.13));
    } else this.fold = 0;
    // Into the flight pose, and out of it, eased at both ends: a set time over a smooth curve (slow away, slow in),
    // not a rush at the start that trails off. (Coming round from a tumble, the suit's own slower opening leads.)
    const openTime = f.walrusJump ? 0.26 : SUIT_OPENS;
    this.opening = landed ? 0 : clamp(this.opening + (flying ? dt / openTime : -dt / SUIT_SHUTS));
    const eased = this.opening ** 3 * (this.opening * (this.opening * 6 - 15) + 10);
    const folding = landed && this.fold < 1;
    const sw = folding ? 1 : f.recover > 0 ? f.suit : Math.min(eased, f.mode === 'ground' ? f.suit : 1);
    // (Each flight's pose starts from where its limbs are aimed now, not from where the last flight left them.)
    if (flying && !this.wasFlying) this.springs.clear();
    this.wasFlying = flying;
    const pass = f.flyby;
    const kickTime = pass ? THREE.MathUtils.lerp(pass.previous, pass.t, f.renderAlpha) : 0;
    const foldAt = pass ? Math.min(0.48, pass.duration) : 0;
    const kickWeight = pass ? smooth01((kickTime + foldAt) / (foldAt - 0.16))
      * (1 - smooth01((kickTime - 0.09) / (FLYBY_RECOVERY - 0.09))) : 0;
    if (sw > 1e-3) {
      // Keep the last flying pose under the fold, even on an unexpected ledge.
      if (!folding || !this.springs.size) this.flyPose(f, dt);
      blendPoses(P.tmp, [[P.out, 1 - sw], [P.fly, sw]]);
      P.out.copy(P.tmp);
    } else { this.gust = 0; this.springs.clear(); }
    // The run clip starts prone and animates the fold itself. Get into
    // its frame early so the knee can swing independently of the torso.
    const move = this.landingMove(f);
    const gather = move.kind === 'run' ? 1 : move.kind === 'roll' ? (f.rollStop ? 1 : f.rollGather) : 0;
    const poseWeight = inAir && move.weight > 0
      ? THREE.MathUtils.lerp(move.weight, smooth01(this.fold / 0.54), gather) : move.weight;
    st.suit = this.opened = sw * (1 - move.weight);
    st.roll = move.kind === 'roll' ? move.weight : 0;
    st.land = Math.max(st.land, move.weight);
    if (move.weight > 0) {
      blendPoses(P.tmp, [[P.out, 1 - poseWeight], [P.land, poseWeight]]);
      P.out.copy(P.tmp);
    }
    if (f.mode === 'ground' && f.landing === 'run' && f.landSpeed > 0 && f.modeTime < 0.5 &&
        !f.attack && !f.jumpKick && !bow?.weight && !low) this.runRecovery(f);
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
    const brace = st.brake * (1 - move.weight);
    if (brace > 1e-3) for (const [s, side] of [['L', 1], ['R', -1]] as const) {
      const j = this.index.get('upperArm' + s)!;
      const out = axisAngle([0, 0, 1], side * 0.22 * brace), fwd = axisAngle([1, 0, 0], 0.3 * brace);
      P.out.r.set(qnormal(qmul(qmul(fwd, out), [P.out.r[j * 4], P.out.r[j * 4 + 1], P.out.r[j * 4 + 2], P.out.r[j * 4 + 3]])), j * 4);
    }
    const hop = f.execution?.phase === 'swoop' && f.chainCount > 0 ? f.execution : null;
    const plant = hop?.plant, since = hop ? hop.t - hop.lead : 0;
    // Dip into the crossing, then open out again for the strike. No pitch or bank at either contact.
    let arc = hop ? hop.t / hop.time : 0;
    if (hop && plant) arc = since < 0 ? hop.t / hop.lead : since / (hop.time - hop.lead);
    // The catch already folds her forward. Save most of the lean for the drive to the target.
    const carry = Math.sin(Math.PI * arc) ** 2 * (plant && since < 0 ? 0.35 : 1);
    const catchWeight = this.comboRecovery(f, dt);
    const contacts = this.strikePose(f, carry);
    const strike = contacts.weight;
    if (hop && plant) this.chainStep(f, plant.pos, since, arc, AERIAL_ATTACKS[hop.move].clip, hop.knee);
    if (pass && kickWeight > 0) {
      // Coil slowly, snap the heel out over the last 80 ms, then hold the
      // extended silhouette for a beat as the guard flies off the boot.
      const offset = kickTime < -0.08 ? -0.12 + 0.55 * (kickTime + 0.08)
        : kickTime < 0 ? 1.5 * kickTime : kickTime < 0.1 ? 0.45 * kickTime : 0.045 + 1.1 * (kickTime - 0.1);
      sampleClip(this.strikes.air.sideKick, STRIKE_CONTACT + offset, J, P.key, false);
      this.strikeHands(P.key, offset);
      if (pass.side < 0) this.mirrorPose(P.key);
      blendPoses(P.tmp, [[P.out, 1 - kickWeight], [P.key, kickWeight]]);
      P.out.copy(P.tmp);
      st.suit = this.opened = sw * (1 - kickWeight);
    }
    // Begin opening the knees or flaring the suit before reaching the
    // animal. Fade back into free flight when the paths diverge.
    const approaching = inAir && f.walrus && !pass && !f.jumpKick && !f.execution && !f.noclip && !bow?.weight;
    const lead = approaching ? f.walrus!.landingLead(f, flying ? FLIGHT_CONTACT : f.hip) : 0;
    if (lead > 0 && this.landingLead < 0.001) {
      const w = f.walrus!;
      const x = (at[0] - w.seat[0]) * Math.cos(w.yaw) - (at[2] - w.seat[2]) * Math.sin(w.yaw);
      this.landingSide = x < -0.01 ? -1 : 1;
    }
    if (inAir) this.landingLead = THREE.MathUtils.damp(this.landingLead, lead, 19, dt);
    else if (!f.walrus?.entry?.catching) this.landingLead = 0;
    const steepness = approaching && this.landingLead > 0.001 ? f.walrus!.landingSteepness(f)
      : f.walrus?.entry?.steepness ?? 0;
    const prepared = (flying || f.walrus?.entry?.flying ? 0.055 : 0.105) * this.landingLead;
    if (this.landingLead > 0.001 && approaching) {
      this.sampleBoard(P.key, flying ? 'glide' : 'drop', prepared, steepness);
      if (this.landingSide < 0) this.mirrorPose(P.key);
      blendPoses(P.tmp, [[P.out, 1 - this.landingLead], [P.key, this.landingLead]]);
      P.out.copy(P.tmp);
    }
    // Fold onto her mount in the same beat as the hop or the catch.
    // Keep the feet apart for the first part of the jump back off.
    const mount = f.mode === 'mounted' ? f.walrus : null;
    const entry = mount?.entry;
    const boarding = mount?.boardPhase(f.renderAlpha) ?? 1;
    const off = f.walrusJump && !f.climb && !f.jumpKick && !pass ? f.walrus?.departure : undefined;
    const pushWeight = flying ? 1 - smooth01(f.modeTime / 0.21) : 1;
    const blendIn = entry?.flying ? 0.23 : entry?.floor === undefined ? 0.16 : BOARD.takeoff * BOARD.duration;
    const elapsed = entry ? (boarding - entry.move.start) * entry.move.duration : 0;
    this.seated = entry ? smooth01(elapsed / blendIn) : mount ? 1 : 0;
    const limbs = elapsed / (blendIn * (entry?.catching ? 1 - 0.48 * this.landingLead : 1));
    if (this.boardingFrom && limbs < 1) P.out.copy(this.boardingFrom.pose);
    if (this.seated || off) {
      // Start a push from the actual lean and bank of the ride.
      const w = f.walrus!, bank = 0.72 * w.steer, pitch = 0.66 * Math.abs(w.trim);
      sampleClip(C.seated!, w.beat / (2 * Math.PI), J, P.key);
      sampleClip(C.rideTurn!, 0, J, P.from, false);
      if (bank < 0) this.mirrorPose(P.from);
      sampleClip(C.ridePitch!, (1 + w.trim) / 2, J, P.idle, false);
      blendPoses(P.tmp, [[P.key, 1 - Math.max(Math.abs(bank), pitch)], [P.from, Math.abs(bank)], [P.idle, pitch]]);
      P.key.copy(P.tmp);
      // The swimmer's actual compression controls how far her elbows
      // bend and how long the weight stays over her hands.
      if (w.dip > 0) {
        const load = smooth01(w.dip / 0.15);
        sampleClip(C.rideLoad!, load, J, P.from, false);
        blendPoses(P.tmp, [[P.key, 1 - load], [P.from, load]]);
        P.key.copy(P.tmp);
      }
      if (entry) {
        // Continue the flare she has already started. Merge back into
        // the clip's clock before the hands and hips need to line up.
        const phase = boarding + prepared * (1 - smooth01(boarding / entry.move.seat));
        this.sampleBoard(P.from, entry.move.name, phase, steepness);
        if (entry.side < 0) this.mirrorPose(P.from);
        // Let her chest follow her hips down before resuming the swimming rhythm.
        const blend = (1 - entry.move.seat) * (entry.catching ? 0.34 : 0.5);
        const settle = smooth01((boarding - 1 + blend) / blend);
        blendPoses(P.tmp, [[P.from, 1 - settle], [P.key, settle]]);
        P.key.copy(P.tmp);
      } else {
        for (const s of ['L', 'R']) this.hands.fingers(P.key, s, s === 'L' ? 1 : -1, { curl: 0.12, spread: 0.11, time: 0, flutter: 0, plant: true });
      }
      if (off) {
        const phase = off.time / JUMP_OFF_TIME;
        const press = smooth01(phase / 0.12), release = smooth01((phase - 0.62) / 0.38);
        sampleClip(C['jumpOff' + off.kind]!, off.time, J, P.from, false);
        if (off.side < 0) this.mirrorPose(P.from);
        blendPoses(P.tmp, [[P.key, pushWeight * (1 - press)], [P.from, pushWeight * (press - release)],
          [P.out, 1 - pushWeight * (1 - release)]]);
      } else if (entry && limbs < 1) {
        this.boardPose(P.out, P.key, limbs, entry.side, entry.floor !== undefined);
      } else P.tmp.copy(P.key);
      P.out.copy(P.tmp);
      if (entry?.floor !== undefined && boarding < BOARD.grip) {
        // Spot the handhold before turning off the pushing toe.
        const lead = -entry.yawOffset * smooth01(boarding / 0.105) * (1 - smooth01((boarding - 0.105) / 0.19));
        this.turnInBody(P.out, 'spine', euler(0, 0.09 * lead, 0));
        this.turnInBody(P.out, 'chest', euler(0, 0.09 * lead, 0));
        this.turnInBody(P.out, 'neck', euler(0, 0.18 * lead, 0));
      }
      if (entry?.catching && this.boardingFrom && boarding < entry.move.seat) {
        // Spot the swimmer's head first. The shoulders sweep into the
        // turn, then the knees catch up before the near wrist plants.
        const u = boarding / entry.move.seat;
        const lead = -this.boardingFrom.turn * smooth01(u / 0.42) * (1 - smooth01((u - 0.42) / 0.45));
        this.turnInBody(P.out, 'spine', euler(0, 0.075 * lead, -0.026 * lead));
        this.turnInBody(P.out, 'chest', euler(0, 0.055 * lead, 0));
        this.turnInBody(P.out, 'neck', euler(0, 0.085 * lead, 0));
      }
      st.suit = this.opened *= 1 - this.seated;
    }
    this.flinch(f, P.out, dt);
    let bowHeading = 0;
    if (bow) {
      // Keep her hips travelling with the glide, even while the player
      // pans the reticle sideways. A vertical jump has no travel heading.
      const travel = Math.atan2(f.vel[0], f.vel[2]) - bow.yaw;
      // Let the feet swing further than the waist. The continuous turn
      // through a backwards shot keeps her spine from flipping sides.
      const turn = 0.75 * Math.cos(travel) + 0.96 * Math.sin(travel) - 0.42;
      bowHeading = bow.yaw - BOW_STANCE + turn * bow.air * smooth01(hs / 4);
      this.bowPose(bow, f, bowHeading);
      st.suit = this.opened *= 1 - bow.weight;
    }
    if (this.preview && this.clips[this.preview.clip]) sampleClip(this.clips[this.preview.clip]!, this.preview.t, J, P.out, false);
    if (f.mode === 'ground' && f.walrus && f.walrus.age < WHISTLE.end && !f.attack && !f.busy && !bow && !this.preview) {
      this.whistle(f.walrus.age);
    }
    const stridePose = f.mode === 'ground' || (f.mode === 'air' && f.modeTime < 0.15);
    const walking = stridePose && !this.sneak.slide && !f.busy && !f.jumpKick && !catchWeight && !this.preview && !move.weight;
    this.hill.animate(st.phase, run, st.sprint, low, 1 - st.idle);
    if (walking && incline && !bow?.weight) this.hill.lean(P.out, this.index, incline * (1 - st.idle) * (1 - low * 0.5) * (1 - strike));
    // --- Where she is: the root at her hips, the lowest foot kept on the floor.
    worldMatrices(J, P.out, this.world);
    const onFoot = (1 - airW) * (1 - sw);
    const toeSupport = this.sneak.toeSupport;
    this.balance = slope * onFoot * (1 - toeSupport) * (1 - st.land) * (1 - strike);
    const drop = this.lowestFoot() - this.unit.foot;
    const rise = Math.max(this.y('hips') - this.unit.hips, 0);
    // Let the hips travel over the stride while both feet are in transit.
    // Restore full floor contact as the supporting foot takes her weight.
    const drive = aiming ? smooth01(hs / 6) * smooth01((aiming.plantAt - aiming.elapsed) / 0.075) : 0;
    const ground = ((drop < 0 ? drop : drop * (1 - Math.max(run, drive))) * onFoot + rise * airW * (1 - sw)) * this.unit.scale;

    // Keep the last grip beneath the pull-up so the hands can reach
    // straight onto the lip without swinging down into a standing pose.
    const lowering = f.climb?.lower;
    const wall = f.wall ?? f.wallReach ?? lowering?.wall;
    if (wall) {
      wallPose(f.world, wall, lowering ? f.climb!.from : f.pos, this.wallStance, J, this.index, this.unit.scale, this.hands, this.handTurn.bind(this));
      if (wall.flightCatch) {
        // Follow time to impact, limiting the turn for a last-second grab.
        const reach = smooth01(1 + wall.age / WALL_CATCH.lead);
        const turn = THREE.MathUtils.clamp(reach - this.gripWeight, -dt / 0.18, dt / 0.135);
        this.gripWeight = Math.max(smooth01(wall.age / 0.18), this.gripWeight + turn);
      } else {
        const reach = f.wallReach ? 0.86 * smooth01((3.1 - f.vel[1]) / 2.3) : 1;
        this.gripWeight = lowering ? 1 - smooth01(climbReach(f.climb!, f.climb!.time))
          : Math.max(smooth01(wall.age / 0.18), Math.min(reach, this.gripWeight + dt / 0.18));
      }
    } else if (!f.climb) this.gripWeight = f.noclip ? 0 : Math.max(0, this.gripWeight - dt / 0.18);
    if (this.gripWeight) {
      st.climb = this.gripWeight;
      st.suit = this.opened *= 1 - st.climb;
      blendPoses(P.tmp, [[P.out, 1 - st.climb], [this.wallStance, st.climb]]);
      P.out.copy(P.tmp);
      worldMatrices(J, P.out, this.world);
    }

    // Sample between the same two steps as renderPos. The hands stay on the
    // lip while the hips rise, even when both feet are below the upper floor.
    // The hands can reach over a gentler grade a step before she
    // stands. Keep her chest up as the ground levels out.
    let wallTilt = Math.min(wall?.face.tilt ?? 0, Math.PI / 4);
    if (f.climb) {
      const t = THREE.MathUtils.lerp(f.climb.previous, f.climb.time, f.renderAlpha);
      wallTilt = climbTilt(f.climb, t);
      const reach = climbReach(f.climb, t);
      st.climb = smooth01(reach) * (1 - smooth01((t - 0.86) / 0.14));
      sampleClip(this.pullUp(f.climb), t * CLIMB_TIME, J, P.key, false);
      this.climbHands(f.climb.start, this.gripWeight ? 1 : reach, t);
      blendPoses(P.tmp, [[P.out, 1 - st.climb], [P.key, st.climb]]);
      if (reach >= 1) this.gripWeight = 0;
      st.climb += (1 - st.climb) * this.gripWeight;
      P.out.copy(P.tmp);
      worldMatrices(J, P.out, this.world);
    }

    // Which way she faces and lies: upright (leaning into speeding up or a run), or along her flight.
    const accel = dt > 0 ? (st.speed - this.speedBefore) / dt : 0;
    this.speedBefore = st.speed;
    // Speeding up leans her forward a little; stopping barely leans her back:
    // she turns about her feet, so a big pitch back lifts her toes off the
    // floor and she looks to float as she settles into the idle (her legs
    // brake a stop, not her whole body).
    this.lean += ((Math.max(-0.02, Math.min(0.08, accel * 0.03)) - 0.15 * st.brake) * (1 - airW) - this.lean) * (1 - Math.exp(-dt * 6));
    // The strike leans from the waist. A leftover tilt from running would
    // tip the whole stance backwards and lift the outstretched boot.
    const plantWeight = opener?.advancing && opener.aim
      ? smooth01(opener.aim.elapsed / opener.aim.plantAt) * (1 - smooth01((opener.time - ATTACKS[opener.move].hits) / 0.16)) : 0;
    if (!folding) {
      this.lay += ((flying ? sw : 0) - this.lay) * (1 - Math.exp(-(flying ? 14 : 6) * dt));
      // Start tipping as the arms spread. The root already trails its target,
      // so a second lag here would bring the chest upright midway through a leap.
      if (flying && !f.recover) this.lay = THREE.MathUtils.lerp(this.lay, smooth01(this.opening), this.jump.leap);
    }
    const upright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.lean * (1 - plantWeight) * (1 - low)));
    const fwd = new THREE.Vector3(...f.bodyForward);
    const z = new THREE.Vector3(...f.bodyUp).negate(); // her front faces the ground
    if (f.guideBank) z.applyAxisAngle(fwd, f.guideBank);
    const xa = new THREE.Vector3().crossVectors(fwd, z).normalize();
    const lying = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xa, fwd, z));
    const want = upright.clone().slerp(lying, this.lay);
    if (this.lastMode === '') this.bodyQ.copy(want);
    // Rotate with the floor before smoothing her own turn. Several
    // physics ticks can pass between consecutive character poses.
    else if (f.rideYaw !== this.rideYaw) this.bodyQ.premultiply(
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.rideYaw - this.rideYaw));
    this.rideYaw = f.rideYaw;
    // (A touch of lag: she rolls into a bank, not snaps.)
    // (Coming round after a tumble, she turns back to her flight slowly.)
    this.bodyQ.slerp(want, 1 - Math.exp(-(flying ? 12 * (1 - limpW) ** 2 + 0.8 : 14) * dt));
    // The simulation already eases the turn. Finish it with the step so her
    // shoulders don't keep swinging past the target after she plants.
    if (aiming) this.bodyQ.slerp(upright, smooth01(aiming.elapsed / 0.12));
    else if (opener?.advancing && !opener.landed) this.bodyQ.slerp(upright, smooth01(opener.time / 0.16));
    if (f.jumpKick) this.bodyQ.slerp(upright, smooth01(f.jumpKick.time / f.jumpKick.hits));
    if (!this.gripWeight || f.climb || (wall && !wall.flightCatch)) this.flightFacing = undefined;
    if (wall || f.climb) {
      const facing = new THREE.Quaternion().setFromEuler(new THREE.Euler(wallTilt, lowering ? f.yaw : wall?.face.yaw ?? f.yaw, 0, 'YXZ'));
      if (wall?.flightCatch) this.flightFacing = facing;
      else this.bodyQ.slerp(facing, st.climb);
    }
    this.lastMode = f.mode;
    // Never quite still in the air: a slow sway and roll, shaken by the buffeting.
    {
      const t = this.time, b = st.buffet, k = this.lay * sw;
      const roll = k * (Math.sin(t * 0.9) * 0.035 + Math.sin(t * 2.3 + 1) * 0.015 + b * Math.sin(t * 9.7) * 0.02);
      const pitch = k * (Math.sin(t * 0.7 + 2) * 0.025 + b * Math.sin(t * 8.3 + 1) * 0.015);
      this.root.quaternion.copy(this.bodyQ).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, roll, 0)));
      if (pass && kickWeight > 0) {
        // Turn the hips broadside in the plane of the approach, even when diving.
        const dir = new THREE.Vector3(...pass.dir), up = new THREE.Vector3(...pass.up);
        const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, dir), up, dir);
        this.root.quaternion.slerp(new THREE.Quaternion().setFromRotationMatrix(basis), kickWeight);
        // Show the tucked knee in profile, then uncoil into the heel strike.
        const coil = 1 - THREE.MathUtils.smoothstep(kickTime, -0.14, -0.01);
        this.root.rotateY(pass.side * 0.98 * kickWeight * coil);
      }
      // Finish the fold at contact. Carry that orientation into the rebound and the next turn.
      const e = f.execution;
      if (e) {
        const fold = e.phase === 'swoop' && !f.chainCount ? smooth01(1 - (e.time - e.t) / EXECUTE_FOLD_TIME) : smooth01(f.kick);
        this.root.quaternion.slerp(upright, fold);
        if (fold === 1) { this.bodyQ.copy(upright); this.lay = 0; }
        if (hop) {
          const attack = AERIAL_ATTACKS[hop.move];
          const bank = attack.clip === 'kick2' ? Math.sign(hop.turn) * 0.42 : 0.28 * Math.sin(hop.turn);
          this.root.rotateZ(-bank * carry).rotateX(attack.air.pitch * carry);
        }
      }
    }
    // (Her hips are at the root; standing, the flyer's hips are HIP_HEIGHT over the floor, hers hipHeight.)
    if (move.weight > 0 && move.kind !== 'getup') {
      const yaw = inAir && (move.kind === 'brace' || gather) ? f.landingYaw : f.yaw;
      const facing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.root.quaternion.slerp(facing, poseWeight);
      // A late catch can finish folding on the first frame of the fade into the run.
      if (move.weight === 1 || (runningOut && !folding && this.lay > 0)) { this.bodyQ.copy(facing); this.lay = 0; }
    }
    if (move.turn) this.root.quaternion.multiply(move.turn);
    if (bow && !mount) {
      // Keep the simulated heading and the underlying flight pose intact.
      const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), bowHeading);
      this.root.quaternion.slerp(turn, bow.turn);
    }
    let y = at[1] - ground * (1 - st.climb);
    if (f.attack && f.mode === 'ground' && !f.busy) {
      const attack = ATTACKS[f.attack.move], since = f.attack.time - attack.hits;
      if (opener && hs > 0) {
        // Follow the toe as the heel rolls up. Leave room for the brief
        // flight of a sprint instead of pulling the hips down mid-stride.
        const floor = at[1] - f.hip - this.lowest(this.root.quaternion);
        const weight = smooth01((opener.aim?.elapsed ?? opener.time) / 0.08) * smooth01((attack.time - opener.time) / 0.1);
        y = THREE.MathUtils.lerp(y, Math.max(floor, y - 0.045), weight * smooth01(hs / 0.9));
      } else if (attack.clip === 'punch3' && this.clips.punch3) {
        // In the uppercut both feet leave the roof. Carry the hips through
        // the turn on one arc until the descending boot takes the weight.
        const lift = 0.16 - 13.5 * (since - 0.135) ** 2;
        const pelvis = (this.y('hips') - this.unit.hips) * this.unit.scale;
        y = Math.max(y, at[1] + lift - pelvis);
      } else if (attack.clip === 'kick2') {
        // Roll through the change of support in the pivot. A hard minimum
        // between ankles otherwise reverses the vertical speed in one frame.
        const gap = Math.abs(this.feet) * HEIGHT;
        y += 0.025 * Math.max(0, 1 - gap / 0.1) ** 2 * smooth01(f.attack.time / 0.09) * smooth01(-since / 0.1);
      }
    }
    if (f.climb) {
      y = Math.max(y, f.climb.from[1] - f.hip - this.lowest(this.root.quaternion));
    } else if (plant && since > -0.135 && since < 0.19) {
      // Let the leg finish extending as she rises. Following the heel after it
      // leaves the roof would pull the hips back down for a second dip.
      if (since > 0) y -= 0.23 * (1 - smooth01((since - 0.04) / 0.15));
      const contact = since < 0 ? smooth01((since + 0.135) / 0.105) : 1 - smooth01((since - 0.02) / 0.035);
      if (contact > 0) {
        const floor = plant.pos[1] - f.hip - this.lowest(this.root.quaternion);
        y = THREE.MathUtils.lerp(Math.max(y, floor), floor, contact);
      }
    } else if (flying && move.weight > 0) {
      // The lead foot can reach the surface just ahead of the collider.
      // A palm catch has a shorter reach. Lower her into it while her
      // feet are still clear so contact doesn't drop the hips in one frame.
      if (f.rollStop && move.kind === 'roll') y -= (FLIGHT_CONTACT - 0.60) * smooth01((this.fold - 0.4) / 0.6);
      y = Math.max(y, f.pos[1] - f.altitude - this.lowest(this.root.quaternion));
    } else if (move.weight > 0) {
      // Plant the actual lowest part throughout the move, including a roll over her shoulders.
      const planted = at[1] - f.hip - this.lowest(this.root.quaternion, move.kind);
      if (folding) {
        const contact = at[1] - f.hip + FLIGHT_CONTACT;
        y = Math.max(planted, THREE.MathUtils.lerp(contact, planted, move.weight));
      } else y = THREE.MathUtils.lerp(y, planted, move.weight);
    } else if (catchWeight && f.mode === 'ground' && !f.attack) {
      // Carry the pelvis down with the landing knee while the boot stays put.
      y = THREE.MathUtils.lerp(y, at[1] - f.hip - this.lowest(this.root.quaternion), catchWeight);
    } else if (low && strike < 1) {
      const floor = at[1] - f.hip;
      const toe = (Math.min(this.y('toeL'), this.y('toeR')) - this.unit.hips) * this.unit.scale;
      const hip = (this.y('hips') - this.unit.hips) * this.unit.scale;
      y = THREE.MathUtils.lerp(floor - this.sneak.support(floor - y, hip, toe), y, strike);
    } else if (st.leap > 1e-3 && !f.execution && !f.jumpKick && !flying) {
      // Follow the sole through compression, then let the run lift her off it.
      const contact = leapContact(this.jump.leapT, st.leap, landingStride, f.modeTime);
      if (contact) y = THREE.MathUtils.lerp(y, at[1] - f.hip - this.lowest(this.root.quaternion), contact);
    }
    if (inAir && !flying && !f.execution) {
      const kick = f.jumpKick ? smooth01(f.jumpKick.time / f.jumpKick.hits) : 0;
      y -= this.jump.pushOff(clearance) * (1 - kick);
    }
    // Pull out about her own wing axis. Slerping to a heading here can
    // reverse the turn when a bank rolls her through the vertical.
    if (steepness && flying) {
      const up = this.v3.set(0, 1, 0).applyQuaternion(this.root.quaternion);
      this.root.rotateX(-0.8 * (1 - up.y) * steepness * this.landingLead);
    }
    if (mount) {
      const follow = mount.follow;
      const seat = new THREE.Quaternion().setFromEuler(new THREE.Euler(mount.nod * follow, mount.yaw, mount.bank * follow, 'YXZ'));
      if (entry) {
        let turn = THREE.MathUtils.lerp(entry.previousTurn, entry.turn, f.renderAlpha);
        if (entry.catching && this.boardingFrom) {
          turn += (this.boardingFrom.turn - entry.yawOffset) * (1 - smooth01(boarding / entry.move.seat));
        }
        seat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn));
      }
      if (entry?.catching && this.boardingFrom) {
        // Unwind the incoming pitch and bank independently of the
        // signed yaw. The pose and root now start on the same frame.
        this.root.quaternion.identity().slerp(this.boardingFrom.tilt, 1 - this.seated).premultiply(seat);
      } else this.root.quaternion.slerp(seat, this.seated);
      if (this.seated === 1) { this.bodyQ.copy(seat); this.lay = 0; }
      y = at[1] + mount.heave * follow;
    }
    // The slope pose already places both feet against their individual contacts.
    y = THREE.MathUtils.lerp(y, at[1] - f.hip + this.slope.height, this.balance);
    this.root.position.set(at[0], y, at[2]);
    if (entry?.floor !== undefined && boarding < 0.21) {
      this.vaultStep(P.out, boarding, entry.side, entry.floor);
      worldMatrices(J, P.out, this.world);
      this.root.position.y = Math.max(y, entry.floor - this.lowest(this.root.quaternion));
    }
    if (this.attackStep.apply(f, this.root, this.bones, P.out, this.world, runningStart)) {
      worldMatrices(J, P.out, this.world);
      // Blending back into the stride can sweep the toe below both end poses.
      y = Math.max(this.root.position.y, at[1] - f.hip - this.lowest(this.root.quaternion));
      this.root.position.y = y;
    }
    if (this.flightFacing) {
      // Blend from the unmodified flight orientation each frame. A missed
      // approach can unwind the same way without steering the next bank.
      this.root.quaternion.slerp(this.flightFacing, this.gripWeight);
      if (f.wall && this.gripWeight === 1) {
        this.bodyQ.copy(this.flightFacing);
        this.lay = this.opening = 0;
      } else if (wall?.flightCatch && this.gripWeight < 1) {
        // For a late brake, keep the head and hands outside the wall
        // while the legs are still swinging underneath the body.
        const floor = new THREE.Quaternion().setFromAxisAngle(this.v3.set(1, 0, 0), Math.PI / 2)
          .multiply(this.flightFacing.clone().invert()).multiply(this.root.quaternion);
        const inward = new THREE.Vector3(0, 0, 1).applyQuaternion(this.flightFacing);
        const remaining = Math.max(0, -wall.age) * inward.dot(this.v3.fromArray(f.vel));
        const gap = wall.face.distance + remaining + this.lowest(floor, 'wall');
        if (gap < 0) this.root.position.addScaledVector(inward, gap);
      }
    }
    if (off) {
      // Keep the palms down for the push, then catch up with the ballistic
      // path. Another Space press is free to deploy the suit immediately.
      const t = off.time, hop = off.kind === 'hop';
      const plant = pushWeight * (1 - (hop ? smooth01((t - 0.04) / 0.19) : smooth01((t - 0.075) / 0.24)));
      const w = f.walrus!;
      // Follow the signed turn chosen at launch. A banking walrus can
      // otherwise reverse a half-turn while her feet are in the air.
      const turn = smooth01((t - 0.1) / (0.14 + 0.16 * Math.abs(off.turn) / Math.PI));
      const yaw = f.yaw - off.turn * (1 - turn);
      const push = new THREE.Quaternion().setFromEuler(new THREE.Euler(w.nod * plant, yaw, w.bank * plant, 'YXZ'));
      this.root.quaternion.slerp(push, pushWeight * (1 - smooth01((t - 0.4) / 0.12)));
      // Follow the back only along the launch line. A turn or dive
      // underneath her shouldn't pull the visible pose away from it.
      const anchor = this.v3.fromArray(w.previous).lerp(this.s3.fromArray(w.seat), f.renderAlpha);
      const dx = Math.sin(f.yaw), dz = Math.cos(f.yaw);
      const along = hop ? 0 : Math.max(0, (anchor.x - off.from[0]) * dx + (anchor.z - off.from[2]) * dz);
      anchor.x = off.from[0] + along * dx;
      anchor.z = off.from[2] + along * dz;
      anchor.y = (hop ? off.from[1] : Math.max(off.from[1], anchor.y)) + w.heave + 4.9 * t * t;
      this.root.position.addScaledVector(anchor.sub(this.root.position).clampLength(0, 1.4), plant);
    }
    // Bank the pose about the planted foot. Ease across triangle edges
    // and level out again when she jumps away from the moving surface.
    if (this.sneak.slide || f.rideNormal || this.rideTilt.w < 1) {
      const tilt = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      if (this.sneak.slide) tilt.slerp(this.hill.bank, this.sneak.slide);
      else if (f.rideNormal && !walking) tilt.setFromUnitVectors(up, new THREE.Vector3(...f.rideNormal));
      this.rideTilt.slerp(tilt, 1 - Math.exp(-18 * dt));
      if (!f.rideNormal && !this.sneak.slide && this.rideTilt.w > 0.99999) this.rideTilt.identity();
      const floor = at[1] - f.hip;
      // The balancing stance is solved upright. Only bank the remaining gait.
      tilt.identity().slerp(this.rideTilt, 1 - this.balance);
      this.root.position.set(at[0], floor, at[2]).addScaledVector(up.applyQuaternion(tilt), y - floor);
      this.root.quaternion.premultiply(tilt);
    }
    if (move.kind === 'getup' && move.weight > 0) {
      this.root.position.addScaledVector(this.getUpOffset, 1 - getUpReach(f.modeTime / LANDING_TIME.getup));
    }
    // Work in the final heading, including lean and render interpolation.
    // Keep solving both soles through a planted windup. A kick or a
    // travelling strike takes over its own contacts as its weight rises.
    if (walking && (strike < 1 || contacts.planted) && this.balance < 1 && (f.world.solid || f.world.blocks.length || f.world.movingFloor)) {
      if (this.placement.apply(f, dt, this.root, P.out, this.world, toeSupport, this.balance, this.hill, contacts)) worldMatrices(J, P.out, this.world);
    } else this.placement.reset();
    this.write(P.out);
    this.root.updateMatrixWorld(true);
    this.updateWings(f, dt);
    this.swingHair(f, dt);
  }

  /** Roll out of the glide, gathering the legs a little later than the
   * shoulders. Keep the stride and the landing compression underneath. */
  private bowPose(pose: BowPose, f: Flyer, heading: number) {
    const { pitch, weight, draw, release, air, time } = pose;
    const { key, out, tmp } = this.P;
    key.copy(out);
    const { grip, pinch, follow } = bowTargets(pose);
    const gather = 1 - draw - release;
    const drift = Math.sin(time * 2.25) * 0.07 + Math.sin(time * 3.6 + 0.8) * 0.025;
    const bank = Math.sin(f.bank) * 0.13 + drift;
    if (air) {
      this.bowLegs(key, time, bank, gather, follow, f.vel, heading);
      const tuck = air * (0.3 + 0.7 * smooth01((pose.turn - 0.14) / 0.68));
      blendPoses(tmp, [[out, 1 - tuck], [key, tuck]]);
      key.copy(tmp);
    }
    const index = (name: string) => this.index.get(name)!;
    const turn = (name: string, q: THREE.Quaternion, parent?: THREE.Quaternion) =>
      (parent ? parent.clone().invert().multiply(q) : q).toArray(key.r, 4 * index(name));
    const angle = (x: number, y: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0, 'YXZ'));
    const roll = (z: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), z);
    const hips = new THREE.Quaternion().fromArray(key.r, index('hips') * 4);
    const mount = f.mode === 'mounted' ? f.walrus : null;
    // Leave her hips and boots on the moving saddle. Express the aim
    // relative to its bank, pitch and heading before posing the spine.
    const facing = mount
      ? new THREE.Quaternion().setFromEuler(new THREE.Euler(mount.nod, mount.yaw, mount.bank, 'YXZ')).invert().multiply(angle(0, pose.yaw))
      : angle(0, pose.yaw - heading);
    const sight = facing.clone().multiply(angle(pitch, 0));
    // Bank the shoulders under a steadier head. All the idle movement
    // turns around the sight line, leaving the reticle where she aimed.
    const lean = air * (0.36 + bank + 0.11 * gather - 0.1 * follow);
    const chest = facing.multiply(angle(pitch * 0.56 + 0.32 * air, 0)).multiply(roll(lean)).multiply(angle(0, -1.04));
    const head = sight.clone().multiply(roll(lean * 0.35));
    const spine = hips.clone().slerp(chest, 0.52 - 0.11 * air), neck = chest.clone().slerp(head, 0.5);
    turn('spine', spine, hips);
    turn('chest', chest, spine);
    turn('neck', neck, chest);
    turn('head', head, neck);

    // Both hands work in one tilted frame relative to the shoulders.
    const cant = 0.12 + 0.15 * follow + air * (0.74 + bank - 0.28 * gather) + (mount ? 0.45 : 0);
    const frame = sight.clone().multiply(new THREE.Quaternion().setFromEuler(
      new THREE.Euler((0.12 + air * 0.24) * gather, 0, cant)));
    for (const side of ['L', 'R'] as const) {
      const left = side === 'L';
      const bone = (name: string) => new THREE.Vector3(...this.J[index(name + side)].t).multiplyScalar(this.unit.scale);
      const shoulder = bone('shoulder').add(bone('upperArm'));
      shoulder.set(shoulder.x, 0, 0).applyQuaternion(chest);
      const { arm, fore, hand } = (left ? this.grip : this.pinch).reach(
        left ? grip : pinch, frame, shoulder, bone('lowerArm'), bone('hand'), chest);
      turn('shoulder' + side, new THREE.Quaternion());
      turn('upperArm' + side, arm, chest);
      turn('lowerArm' + side, fore, arm);
      turn('hand' + side, hand, fore);
      const curl = left ? 1.15 : 1.08 - 0.78 * follow;
      this.hands.fingers(key, side, left ? 1 : -1, { curl, spread: 0.02, time: 0, flutter: 0 });
      const sign = left ? 1 : -1;
      key.r.set(euler(0.14, sign * 0.2, sign * 0.11), 4 * index('thumb1' + side));
      for (const name of ['thumb2', 'thumb3']) key.r.set(euler(0.3, sign * 0.61, sign * 0.24), 4 * index(name + side));
    }
    blendPoses(tmp, [[out, 1 - weight], [key, weight]]);
    // Reach with the bow first. On the return the free arm catches the
    // air first, then the bow arm follows as the shawl spreads.
    if (air && weight < 1) {
      const arm = new THREE.Quaternion(), free = new THREE.Quaternion();
      for (const name of ['upperArmR', 'lowerArmR', 'handR']) {
        const i = 4 * index(name);
        arm.fromArray(tmp.r, i).slerp(free.fromArray(out.r, i), 0.7 * air * (1 - weight)).toArray(tmp.r, i);
      }
    }
    out.copy(tmp);
  }

  /** Each leg swings from the hip. Bend the knee in the thigh's own
   * plane so the heel and toes follow it around a turn. */
  private bowLegs(key: Pose, time: number, bank: number, gather: number, follow: number, [vx, vy, vz]: Vec3, heading: number) {
    const speed = Math.max(4, Math.hypot(vx, vz));
    const side = (vx * Math.cos(heading) - vz * Math.sin(heading)) / speed;
    const forward = (vx * Math.sin(heading) + vz * Math.cos(heading)) / speed;
    const left = smooth01((side - 0.26) / 0.55);
    const swing = 0.12 * Math.sin(2.25 * time - 0.6) + 0.1 * follow - 0.26 * gather;
    const trail = 0.12 * Math.sin(2.25 * time - 1.35) + 0.1 * Math.tanh(-vy / 12);
    const hips = euler(0.56 + 0.29 * forward + trail * 0.4 + 0.1 * gather, -0.08 + bank, 0.26 + bank - side * 0.42);
    key.r.set(hips, 4 * this.index.get('hips')!);
    for (const s of ['L', 'R'] as const) {
      const sign = s === 'L' ? 1 : -1, lead = s === 'L' ? left : 1 - left;
      const set = (name: string, q: Quat) => key.r.set(q, 4 * this.index.get(name + s)!);
      // Draw one knee up under the ribs. Fold the other heel back
      // behind the hips, passing through a compact tuck as they trade.
      const lift = THREE.MathUtils.lerp(-0.04 - trail, 1.28 + swing, lead);
      const swivel = 0.32 * side + sign * (0.1 + 0.17 * lead);
      const thigh = qmul(euler(0, swivel, sign * 0.15), euler(-lift, 0, 0));
      set('upperLeg', qmul(conj(hips), thigh));
      set('lowerLeg', euler(1.48 + 0.65 * lead + 0.11 * Math.sin(2.25 * time - 1.7), 0, 0));
      set('foot', euler(0.34 - 0.22 * lead + 0.08 * Math.sin(2.25 * time - 2.1), 0, 0));
      set('toe', euler(0.06, 0, 0));
    }
  }

  /** Reach for the roof, pass over the planted foot and wind up for this particular attack. */
  private chainStep(f: Flyer, pos: Vec3, since: number, arc: number, clip: typeof AERIAL_ATTACKS[number]['clip'], knee: 'L' | 'R') {
    const spin = clip === 'kick2';
    const weight = since < 0 ? smooth01((since + 0.22) / 0.18)
      : 1 - smooth01((arc - 0.08) / (spin ? 0.24 : 0.68));
    if (!weight) return;
    const P = this.P, p = f.renderPos ?? f.pos;
    const travel = (p[0] - pos[0]) * Math.sin(f.yaw) + (p[2] - pos[2]) * Math.cos(f.yaw);
    const push = smooth01((travel + 0.42) / 0.9);
    this.aimInto(P.from, STEP_IN);
    if (clip === 'punch1' || clip === 'punch2' || clip === 'punch3' || clip === 'kick2') {
      this.aimInto(P.key, TAKEOFF[clip]);
    } else {
      // Start the actual strike on the step. Only the supporting leg still has
      // to follow the roof while her hips turn and the free leg gathers.
      this.strikeHands(P.from, -0.23);
      const offset = -0.21 + 0.06 * smooth01((since + 0.08) / 0.22);
      sampleClip(this.strikes.air[clip], STRIKE_CONTACT + offset, this.J, P.key, false);
      this.strikeHands(P.key, offset);
      this.aimInto(P.key, PUSH_OFF, true);
    }
    // The foot follows the roof. Let the shoulders and free knee travel through
    // the push-off at their own pace, continuing to wind up after the foot lifts.
    const drive = smooth01((since + 0.11) / 0.24);
    blendPoses(P.tmp, [[P.from, 1 - drive], [P.key, drive]]);
    blendPoses(P.strike, [[P.from, 1 - push], [P.key, push]]);
    for (const part of ['upperLegL', 'lowerLegL', 'footL']) {
      const i = this.index.get(part)! * 4;
      P.tmp.r.set(P.strike.r.subarray(i, i + 4), i);
    }
    // Compress under her weight without tilting the planted foot.
    const bend = 0.21 * Math.sin(Math.PI * push);
    this.turnInBody(P.tmp, 'upperLegL', euler(-bend, 0, 0));
    this.turnInBody(P.tmp, 'lowerLegL', euler(2 * bend, 0, 0));
    this.turnInBody(P.tmp, 'footL', euler(-bend, 0, 0));
    if (knee === 'L') this.mirrorPose(P.tmp);
    blendPoses(P.strike, [[P.out, 1 - weight], [P.tmp, weight]]);
    P.out.copy(P.strike);
  }

  /** Replace the standing jump underneath a fading strike. This layer keeps
   * moving under the next windup, even if the player waits until the descent. */
  private comboRecovery(f: Flyer, dt: number) {
    const e = f.execution, jump = f.jumpKick, pose = this.comboCatch;
    const settling = f.mode === 'ground' && pose.weight > 0 && f.modeTime < 0.24;
    if (f.busy || (!settling && !(f.mode === 'air' && (jump?.landed || (e && f.chainCount))))) {
      pose.weight = 0;
      return 0;
    }
    if (jump || e?.phase === 'rebound') {
      // The strikes finish at different heights. Keep the rise on the
      // impact clock, then time the reaching foot to the roof below her.
      // Catch the spin on the support leg, keeping the striking knee up.
      pose.knee = jump ? (jump.mirrored ? 'R' : 'L') : e!.knee;
      const since = jump ? jump.time - jump.hits : e!.t;
      pose.t = since < 0.32 ? since : 0.32 + 0.24 * (1 - Math.exp(-(since - 0.32) / 0.24));
      const remaining = f.reboundLandingIn;
      if (remaining < 0.44) {
        pose.t = THREE.MathUtils.lerp(pose.t, REBOUND_TOUCH - remaining, smooth01((0.44 - remaining) / 0.28));
      }
      // Over an open edge let the normal fall take over.
      pose.weight = 1 - smooth01((-f.vel[1] - 5.5) / 3);
    } else if (e) {
      // Continue gathering under the handoff. The next step or windup
      // will choose its own support foot.
      pose.t += dt * (1 - smooth01((pose.t - 0.4) / 0.25));
    } else {
      pose.t = REBOUND_TOUCH + f.modeTime;
    }
    const { knee, t, weight } = pose;
    const blend = weight * (1 - smooth01((t - REBOUND_TOUCH - 0.045) / 0.19));
    if (!blend || (e && f.kick === 1 && !e.previous)) return 0;
    const P = this.P;
    sampleClip(this.strikes.rebound, t, this.J, P.key, false);
    this.strikeHands(P.key, 0.12 + 0.15 * smooth01((t - 0.34) / 0.39));
    if (knee === 'L') this.mirrorPose(P.key);
    blendPoses(P.tmp, [[P.out, 1 - blend], [P.key, blend]]);
    P.out.copy(P.tmp);
    return blend;
  }

  /** Keep playing the follow-through under the next windup. Both clocks come from the
   * simulation, including during slow motion and when a frame spans the handoff. */
  private strikePose(f: Flyer, carry: number): StrikeSupport {
    const air = f.execution, ground = f.mode === 'ground' && !f.busy ? f.attack : null;
    const jump = f.jumpKick, action = air ?? ground ?? jump;
    if (!action) return NO_STRIKE;
    const P = this.P, J = this.J;
    const move = AERIAL_ATTACKS[action.move];
    const elapsed = air?.t ?? ground?.aim?.elapsed ?? action.time;
    const haymaker = ground && (move.clip === 'punch1' || move.clip === 'punch2');
    const lunge = ground?.advancing && (haymaker || move.clip === 'elbow');
    const previous = air?.phase === 'rebound' ? undefined : action.previous;
    // Give the front kick time to gather over one foot. Finish the spin's
    // blend before the hips turn past the other pose's opposite heading.
    const blend = jump ? 0.11 : move.clip === 'kick2' ? 0.13
      : haymaker || (ground && move.clip === 'kick1') ? 0.15 : 0.19;
    // Centre the crossfade on the running step, carrying the follow-through into the knee bend.
    const mix = previous ? smooth01((elapsed - (air?.lead ?? 0)) / blend + (air?.plant ? 0.5 : 0)) : 1;
    // Let the support foot lift for the reset step before blending into idle.
    const low = ground ? this.sneak.weight - this.sneak.slide : 0;
    const release = (strike: typeof move, t: number) => smooth01((strike.time - t) / (strike.clip === 'kick1' ? 0.12 : 0.2 + 0.08 * low));
    // Finish blending before the spin crosses the opposite heading, even on a late press.
    const entryTime = jump ? Math.min(0.085, jump.hits * 0.28) : lunge ? 0.09 : (haymaker ? 0.14 : 0.15) + 0.035 * low;
    const entry = previous ? mix : air ? smooth01(f.kick) : smooth01(elapsed / entryTime);
    let incoming = ground ? entry * release(move, action.time) : entry;
    let time = air ? f.executionTime : action.time;
    if (jump) {
      const offset = jump.time - jump.hits;
      const contact = move.air.contact * move.time;
      if (offset <= 0) {
        // A late press shortens the windup. The heel still reaches the target on the hit tick.
        time = contact + offset * STRIKE_CONTACT / jump.hits;
      } else {
        // Keep the sweep quick, then ease the knee and shoulders back over an extra 45 ms.
        time = contact + offset - 0.045 * smooth01((offset - 0.02) / 0.28);
        // One crossfade into the moving jump pose. Start it earlier for a short descent
        // so the support leg can reach the roof without a second fade speeding it up.
        const end = Math.min(0.375, offset + f.reboundLandingIn);
        incoming *= smooth01((end - offset) / Math.min(0.23, end));
      }
    }
    if (!incoming && mix === 1) return NO_STRIKE;

    // Ease each retargeted clip onto the hit. Linger briefly at full extension
    // without moving the contact frame or stealing time from the next attack.
    const phase = (m: typeof move, t: number) => {
      if (air || !('hits' in m)) return t / m.time;
      const offset = t - m.hits;
      t -= 0.3 * offset * (1 - smooth01(Math.abs(offset) / 0.105));
      const u = t < m.hits ? t / m.hits : (m.time - t) / (m.time - m.hits);
      return t / m.time + (m.air.contact - m.hits / m.time) * smooth01(u);
    };
    const sample = (out: Pose, m: typeof move, t: number, variant: AirPose | { mirrored: boolean; advancing?: boolean }) => {
      const flight = 'knee' in variant ? variant : undefined;
      const offset = t - (!flight && 'hits' in m ? m.hits : m.air.contact * m.time);
      // Sample each side of the crossfade in the stance chosen on its own press.
      const stance = 'advancing' in variant && !variant.advancing ? this.strikes.planted : this.strikes.ground;
      const authored: Partial<Record<typeof m.clip, Clip>> = flight || m.clip === 'jumpKick' ? this.strikes.air : stance;
      const punch = !flight && (m.clip === 'punch1' || m.clip === 'punch2');
      const custom = punch ? stance.cross : flight?.dropkick ? this.strikes.dropkick : authored[m.clip];
      if (custom) {
        sampleClip(custom, STRIKE_CONTACT + offset, J, out, false);
      } else {
        const clip = this.clips[m.clip];
        if (!clip) return false;
        sampleClip(clip, phase(m, t) * clip.duration, J, out, false);
        if (flight && 'hits' in m) this.airborneLegs(out, m, t, flight.knee);
      }
      this.strikeHands(out, offset, punch);
      if (variant.mirrored !== (punch && m.clip === 'punch2')) this.mirrorPose(out);
      return true;
    };
    if (!sample(P.key, move, time, action)) return NO_STRIKE;
    const strideWeight = smooth01(this.state.speed / 0.9);
    let outgoing = 0;
    if (previous && mix < 1) {
      const old = AERIAL_ATTACKS[previous.move];
      if (sample(P.from, old, previous.time + elapsed, previous)) {
        // Carry the moving legs through the crossfade into a queued hit.
        if ('index' in previous && previous.index === 0 && previous.advancing) this.strideLegs(P.from, P.ground, strideWeight);
        outgoing = (1 - mix) * (air?.previous ? smooth01(air.previous.weight) : release(old, previous.time));
      }
    }
    // Cross directly between strikes. Bring in locomotion only for entry, exit or a late press.
    blendPoses(P.strike, [[P.out, 1 - incoming - outgoing], [P.from, outgoing], [P.key, incoming]]);
    if (ground && outgoing && incoming) {
      // Let the hips lead the reversal. The hands finish the old swing a
      // fraction later, with no change to either end of the crossfade.
      const drag = incoming * outgoing;
      const q = new THREE.Quaternion(), old = new THREE.Quaternion();
      for (const side of ['L', 'R']) {
        for (const bone of ['upperArm', 'lowerArm', 'hand']) {
          const i = this.index.get(bone + side)! * 4;
          const weight = drag * (bone === 'upperArm' ? 0.45 : 0.8);
          q.fromArray(P.strike.r, i).slerp(old.fromArray(P.from.r, i), weight).toArray(P.strike.r, i);
        }
      }
    }
    if (air) {
      // The arc already moves her hips. Leave out the clips' steps, keeping the underlying flight motion.
      const hips = this.index.get('hips')!, at = hips * 3;
      for (let i = 0; i < 3; i++) P.strike.t[at + i] = THREE.MathUtils.lerp(P.out.t[at + i], J[hips].t[i], incoming + outgoing);
      if (carry > 0) {
        // Lead with the eyes, then bring the shoulders around. This also applies on a short airborne link.
        const look = THREE.MathUtils.clamp(air.turn, -1, 1) * carry;
        this.turnInBody(P.strike, 'neck', euler(-0.6 * move.air.pitch * carry, 0.46 * look, 0));
        this.turnInBody(P.strike, 'chest', euler(0, 0.24 * look, 0));
        for (const side of ['L', 'R']) {
          const at = this.index.get('upperArm' + side)! * 4;
          const lift = euler(-0.32 * carry, 0, (side === 'L' ? 0.3 : -0.3) * carry);
          const r = P.strike.r;
          r.set(qmul(lift, [r[at], r[at + 1], r[at + 2], r[at + 3]]), at);
        }
      }
    }
    const step = ground?.advancing ? ground.aim ?? ground.step : undefined;
    if (step && !ground?.landed) this.lungeLegs(P.strike, step, !!lunge);
    else if (ground?.advancing && ground.index === 0) {
      // Walk through a free swing, or step out of the auto-lunge once the
      // hit has landed. At rest the strike keeps its own planted stance.
      const follow = step ? smooth01((time - ATTACKS[ground.move].hits - 0.04) / 0.12) : 1;
      this.strideLegs(P.strike, P.ground, follow * strideWeight);
    }
    // Draw the guard up before the shoulder loads, then let the hands
    // stay high a little longer as the legs absorb the recovery.
    const boxing = haymaker || move.clip === 'elbow';
    let steps: StrikeSupport['steps'];
    if (ground && !ground.advancing && boxing && !outgoing && incoming > 0 && incoming < 1) {
      const rightLead = ground.mirrored !== (move.clip === 'punch2');
      const hold = incoming * (1 - incoming);
      const q = new THREE.Quaternion(), guard = new THREE.Quaternion();
      for (const side of ['L', 'R']) {
        const lead = (side === 'R') === rightLead ? 0.96 : 0.38;
        for (const bone of ['upperArm', 'lowerArm', 'hand']) {
          const at = this.index.get(bone + side)! * 4;
          q.fromArray(P.strike.r, at).slerp(guard.fromArray(P.key.r, at), lead * hold).toArray(P.strike.r, at);
        }
      }
      steps = this.guardSteps(P.out, P.key, incoming, rightLead);
    }
    P.out.copy(P.strike);
    // Keep the contact solver on the planted leg as the other foot
    // returns from a front kick, including a late link into a spin.
    const support = (a: { move: number; advancing: boolean }) => {
      const { clip } = ATTACKS[a.move];
      return clip === 'kick1' || (!a.advancing && (clip === 'punch1' || clip === 'punch2' || clip === 'elbow'));
    };
    const planted = (ground && support(ground) ? incoming : 0)
      + (ground?.previous && support(ground.previous) ? outgoing : 0);
    return { weight: ground ? incoming + outgoing : 0, planted, steps };
  }

  /** Re-space the stance one foot at a time. A rotation blend alone
   * sweeps both toes across the roof, especially from a deep crouch. */
  private guardSteps(from: Pose, to: Pose, weight: number, rightLead: boolean) {
    const toes = (pose: Pose) => {
      worldMatrices(this.J, pose, this.world);
      const at = (side: string) => {
        const p = new THREE.Vector3().fromArray(this.world, 16 * this.index.get('toe' + side)! + 12);
        p.y -= this.unit.hips;
        return p.multiplyScalar(this.unit.scale);
      };
      return { L: at('L'), R: at('R') };
    };
    const start = toes(from), end = toes(to);
    const step = (side: 'L' | 'R') => {
      const lead = (side === 'R') === rightLead;
      const t = smooth01((weight - (lead ? 0 : 0.42)) / 0.58);
      const a = start[side], b = end[side];
      const distance = Math.hypot(b.x - a.x, b.z - a.z);
      return { toe: a.lerp(b, t), lift: Math.min(0.055, distance * 0.25) * 4 * t * (1 - t) };
    };
    return { L: step('L'), R: step('R') };
  }

  /** Play a separate lower-body stride under the windup. Work backwards from
   * the leading foot's touchdown, then hand both legs to the authored strike
   * so the support leg can pivot and the kicking leg can leave the ground. */
  private lungeLegs(p: Pose, aim: GroundStep, lunge: boolean) {
    const until = aim.plantAt - aim.elapsed;
    // A compact step stays in guard. Lift the incoming foot through the
    // crossfade even when there is only room to change the supporting leg.
    const run = smooth01((aim.travel + aim.remaining - 0.4) / 0.45);
    if (until > 0 && run < 1) {
      const bend = 0.26 * (1 - run) * Math.sin(Math.PI * aim.elapsed / aim.plantAt) ** 2;
      this.turnInBody(p, 'upperLeg' + aim.lead, euler(-bend, 0, 0));
      this.turnInBody(p, 'lowerLeg' + aim.lead, euler(2 * bend, 0, 0));
      this.turnInBody(p, 'foot' + aim.lead, euler(-bend, 0, 0));
    }
    // A punch or elbow catches the entire stride on a deeply bent knee.
    // Finish the reach as she brakes, before the strike carries her over it.
    const release = lunge ? smooth01(until / 0.088) : smooth01((until + 0.055) / 0.11);
    const weight = smooth01(aim.elapsed / 0.065) * release * run;
    if (!weight) return;
    const gait = aim.gap > 1.6 ? 'sprint' : 'run';
    const step = this.clips[gait]!, legs = this.P.tmp;
    const touchdown = (gait === 'sprint' ? 0.83 : 0.91) + (aim.lead === 'R' ? 0.5 : 0);
    // Lengthen the drive and get the shoulders ahead of the hips. Release
    // the lean into the planted pose so the hand still lands on its mark.
    const drive = smooth01((aim.gap - 0.65) / 1.1);
    const length = 1 + (lunge ? 0.48 : 0.2) * drive;
    const phase = touchdown - aim.remaining / (this.stride[gait] * HEIGHT * length);
    sampleClip(step, (phase - Math.floor(phase)) * step.duration, this.J, legs);
    this.strideLegs(p, legs, weight);
    if (drive > 0) {
      const lean = (lunge ? 0.23 : 0.36) * weight * drive;
      this.turnInBody(p, 'spine', euler(lean, 0, 0));
      this.turnInBody(p, 'neck', euler(-0.75 * lean, 0, 0));
    }
  }

  private strideLegs(p: Pose, legs: Pose, weight: number) {
    if (!weight) return;
    // Pass the pelvis to the stride, counter-rotating the spine so she can
    // still draw back the striking shoulder while her knees point forward.
    const hips = this.index.get('hips')!, spine = this.index.get('spine')! * 4;
    const before = new THREE.Quaternion().fromArray(p.r, hips * 4);
    const q = new THREE.Quaternion(), goal = new THREE.Quaternion();
    for (const name of ['hips', 'upperLegL', 'lowerLegL', 'footL', 'toeL', 'upperLegR', 'lowerLegR', 'footR', 'toeR']) {
      const i = this.index.get(name)! * 4;
      q.fromArray(p.r, i).slerp(goal.fromArray(legs.r, i), weight).toArray(p.r, i);
    }
    q.fromArray(p.r, hips * 4).invert().multiply(before).multiply(goal.fromArray(p.r, spine)).toArray(p.r, spine);
    for (let i = hips * 3; i < hips * 3 + 3; i++) p.t[i] += (legs.t[i] - p.t[i]) * weight;
  }

  /** Close the hands on the way into guard and release them into recovery. */
  private strikeHands(p: Pose, offset: number, tight = false) {
    const grip = smooth01((offset + 0.25) / 0.15) * (1 - smooth01((offset - 0.07) / 0.21));
    const hand = { curl: 0.42 + grip * (tight ? 0.99 : 0.85), spread: 0.04 * (1 - grip), time: 0, flutter: 0 };
    for (const side of ['L', 'R']) {
      const sign = side === 'L' ? 1 : -1;
      this.hands.fingers(p, side, sign, hand);
      // Bring the base of the thumb up to the fingers as the fist tightens.
      const base = tight ? euler(0.27 * grip, sign * 0.2 * grip, sign * 0.11 * grip)
        : euler(0, sign * 0.28 * grip, -sign * 0.31 * grip);
      p.r.set(base, this.index.get('thumb1' + side)! * 4);
      const fold = tight ? euler(0.35 * grip, sign * 0.85 * grip, sign * 0.09 * grip)
        : euler(0.31 * grip, sign * 0.8 * grip, 0);
      for (const joint of ['thumb2', 'thumb3']) p.r.set(fold, this.index.get(joint + side)! * 4);
    }
  }

  /** The melee clips step onto a planted foot. In flight, chamber one knee and trail the
   * other heel. Pose each side of a blend separately so the legs can trade places in the air. */
  private airborneLegs(p: Pose, move: typeof ATTACKS[number], time: number, knee: 'L' | 'R') {
    const kick = move.clip === 'kick2';
    // The spin clip still faces left here. It is mirrored after the legs are posed.
    const lead = kick ? 'L' : knee;
    const offset = time - move.air.contact * move.time;
    const extend = smooth01(1 - Math.abs(offset) / 0.17);
    const q = new THREE.Quaternion(), target = new THREE.Quaternion();
    if (move.clip === 'punch1' || move.clip === 'punch2') {
      // Wind up from the waist. Keep the driving knee pointed down the path
      // even while the punching shoulder is drawn all the way back.
      const hips = q.fromArray(p.r, this.index.get('hips')! * 4);
      const twist = new THREE.Euler().setFromQuaternion(hips, 'YXZ').y * 0.46 * (1 - extend);
      this.turnInBody(p, 'hips', euler(0, -twist, 0));
      this.turnInBody(p, 'spine', euler(0, twist, 0));
    }
    for (const side of ['L', 'R']) {
      const front = side === lead, sign = side === 'L' ? 1 : -1;
      // The striking leg must follow the authored kick through contact.
      const weight = 0.85 * (front && kick ? 1 - extend : 1);
      const bend = (part: string, angle: number, spread = 0) => {
        const at = this.index.get(part + side)! * 4;
        target.setFromEuler(new THREE.Euler(angle, sign * spread, 0, 'YXZ'));
        q.fromArray(p.r, at).slerp(target, weight).toArray(p.r, at);
      };
      bend('upperLeg', front ? -2.02 + 0.67 * extend : 0.06 + 0.25 * extend, front ? 0.24 : -0.15);
      bend('lowerLeg', front ? 2.3 - 0.5 * extend : 1.48 - 0.58 * extend);
      bend('foot', 0.44);
    }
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
    const onFloor = f.mode === 'ground' && (this.state.roll > 0 || (f.landing === 'getup' && f.busy));
    this.clearShawl(W, chest, tilt, onFloor ? f.pos[1] - f.hip : -Infinity);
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
        // In a deep crouch the chest tips almost as far as in flight, but
        // the collar stays down. Keep the short layers against her temples.
        const clearance = b.name.endsWith('B1') ? 0.065 : 0.032;
        this.v3.clampLength(0, clearance + 0.2 * this.opened);
        b.position.addScaledVector(this.v3.applyQuaternion(toHead), 1 / this.unit.scale);
      }
    }
  }

  /** Keep the simulated locks above the shawl in the cloth's frame. */
  private clearShawl(W: Float32Array, chest: number, tilt: number, floor: number) {
    const neck = new THREE.Vector3().fromArray(W, this.index.get('neck')! * 16 + 12);
    const turn = new THREE.Quaternion().setFromRotationMatrix(this.m4[0].fromArray(W, chest * 16));
    const inv = turn.clone().invert(), scale = this.unit.scale;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.wings.quaternion.clone().invert());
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
      let angle = 0;
      for (let i = 0; i < lock.length; i++) {
        if (i + 1 < lock.length) {
          point(lock[i + 1], next);
          dir.subVectors(next, before).normalize();
          before.copy(next);
          // Spread a sharp bend from a gust over successive links. The
          // shawl can still lift a lock immediately wherever it touches.
          const free = Math.min(1.4, Math.atan2(-dir.z, -dir.y) + tilt * 0.7);
          const bend = THREE.MathUtils.clamp(0.54 * (free - angle), -0.36, 0.36);
          angle = Math.max(this.wings.hairClearance(p), i === 0 ? free : angle + bend);
          const swing = THREE.MathUtils.lerp(this.sharedSwing[i], dir.x, 0.25 + 0.2 * i / (lock.length - 1));
          const x = THREE.MathUtils.clamp(swing, -0.48, 0.48), r = Math.sqrt(1 - x * x);
          dir.set(x, -r * Math.cos(angle), -r * Math.sin(angle));
          rest.fromArray(this.J[lock[i + 1]].t);
          dir.multiplyScalar(rest.length() * scale);
          // Let the ends fan across the roof as she rolls over her shoulder.
          const under = floor + 0.025 - this.wings.position.y - p.dot(up) - dir.dot(up);
          if (under > 0) dir.addScaledVector(up, under);
          q.setFromUnitVectors(rest.normalize(), next.copy(dir).normalize()).premultiply(turn);
        }
        next.copy(p).multiplyScalar(1 / scale).applyQuaternion(turn).add(neck);
        this.m4[0].makeRotationFromQuaternion(q).setPosition(next).toArray(W, lock[i] * 16);
        p.add(dir);
      }
    }
  }

  /** Sample the entry on approach, then play the recovery on the ground. */
  private landingMove(f: Flyer) {
    const inAir = f.mode === 'flying' || f.mode === 'air';
    const kind = inAir ? f.landAs : f.landing;
    const none = { kind, weight: 0, turn: null };
    if (kind === 'crash' || f.climbing || f.mode === 'mounted') return none;
    if (inAir ? this.fold === 0 : !f.flightLanding && !f.busy) return none;
    const t = inAir ? 0 : f.modeTime, end = LANDING_TIME[kind];
    const smooth = (a: number, b: number) => smooth01((t - a) / (b - a));
    const entry = inAir || f.flightLanding || kind === 'brace' ? smooth01(this.fold) : kind === 'getup' ? 1 : smooth(0, 0.09);
    const fade = { soft: 0.19, run: 0.14, fourpoint: 0.2, brace: 0.13, roll: 0.16, getup: 0.14 }[kind];
    const weight = entry * (1 - smooth(end - fade, end));
    /** The keyed pose at t, into P.land. */
    const keyed = (keys: [number, KeyPose][]) => {
      let i = 0;
      while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
      const [t0, a] = keys[i], [t1, b] = keys[i + 1];
      // Keep the palm down through the end of the skid.
      const start = kind !== 'roll' && a.plant && !b.plant ? 0.16 : t0;
      const e = smooth(start, t1);
      this.aimInto(this.P.key, a);
      this.aimInto(this.P.tmp, b);
      blendPoses(this.P.land, [[this.P.key, 1 - e], [this.P.tmp, e]]);
    };
    if (kind === 'getup') {
      // The ragdoll is the first key. Reach straight into the weight transfer
      // and pick up the moving clip on the same clock, before the reach ends.
      const clip = this.clips[f.getUpClip]!, { limp, key, land, tmp } = this.P;
      const reach = getUpReach(t / end);
      if (reach < 1) {
        // A fixed target keeps the sweep on the same side even for an arm pointing backwards.
        sampleClip(clip, 0.21 * end, this.J, key, false);
        blendPoses(land, [[limp, 1 - reach], [key, reach]]);
        if (reach > 0) this.sweepLimbs(reach);
        const live = smooth(0.18 * end, 0.3 * end);
        if (live > 0) {
          sampleClip(clip, t, this.J, key, false);
          blendPoses(tmp, [[land, 1 - live], [key, live]]);
          land.copy(tmp);
        }
      } else sampleClip(clip, t, this.J, land, false);
      return { kind, weight, turn: null };
    }
    if (kind === 'roll') {
      const clip = this.clips.roll;
      const mirror = this.runLead === 'R';
      if (clip && f.rollStyle === 'shoulder') {
        // Enter the take already diving onto her hands. Bridge the brief reversal in the
        // retargeted hips as she goes over her shoulder, and leave before the standing hold.
        const phase = 0.085 + 0.66 * t / end;
        const from = 0.24, to = 0.33;
        if (phase > from && phase < to) {
          sampleClip(clip, from * clip.duration, this.J, this.P.key, false);
          sampleClip(clip, to * clip.duration, this.J, this.P.tmp, false);
          const k = (phase - from) / (to - from);
          blendPoses(this.P.land, [[this.P.key, 1 - k], [this.P.tmp, k]]);
        } else sampleClip(clip, phase * clip.duration, this.J, this.P.land, false);
      } else {
        // Reach out on a fast skim. On a shorter, harder drop, fold both
        // knees first and take the weight closer to the centre of her back.
        const dive = f.rollStyle === 'dive', tuck = f.rollStyle === 'tuck';
        keyed(dive ? DIVE_KEYS : tuck ? TUCK_KEYS : ROLL_KEYS);
        // A short, steep descent lands on a staggered pair of boots.
        // Let the legs fold before turning onto the shoulder.
        const steep = tuck ? f.rollGather : 0;
        if (f.rollStop) {
          const { land, key, tmp } = this.P;
          if (t < 0.17) {
            // The palms meet the surface before the boots. Use actual
            // travel through the plant so the elbows can fold over them.
            const catchClip = this.clips.rollCatch!;
            const phase = inAir ? 0.5 * this.fold : 0.5 + 0.5 * Math.min(1, this.runTravel / 0.54);
            sampleClip(catchClip, phase * catchClip.duration, this.J, key, false);
            const release = smooth(0.065, 0.17);
            blendPoses(tmp, [[key, 1 - release], [land, release]]);
            land.copy(tmp);
          } else if (t > 0.30) {
            sampleClip(this.clips.rollSettle!, t - 0.30, this.J, key, false);
            const settle = smooth(0.30, 0.41);
            blendPoses(tmp, [[land, 1 - settle], [key, settle]]);
            land.copy(tmp);
          }
        } else if (steep && t < 0.13) {
          this.aimInto(this.P.key, DROP_TUCK);
          const gather = steep * (1 - smooth(0, 0.13));
          blendPoses(this.P.tmp, [[this.P.land, 1 - gather], [this.P.key, gather]]);
          this.P.land.copy(this.P.tmp);
          // Use the same knee drive as a running landing, but close up
          // both feet under the hips before the hand reaches for the roof.
          if (inAir) {
            const clip = this.clips.dropRun!;
            sampleClip(clip, this.fold * RUN_CONTACT * clip.duration, this.J, this.P.key, false);
            const knee = steep * (1 - smooth01((this.fold - 0.45) / 0.5));
            blendPoses(this.P.tmp, [[this.P.land, 1 - knee], [this.P.key, knee]]);
            this.P.land.copy(this.P.tmp);
          }
        }
        const diagonal = (mirror ? -1 : 1) * (tuck ? 0.13 + 0.18 * steep : dive ? 0.32 : 0.45);
        const axis = new THREE.Vector3(1, 0, diagonal).normalize();
        const phase = f.rollStop ? smooth(0.062, 0.40) : dive ? smooth(0.01, 0.46)
          : tuck ? smooth(0.03 + 0.036 * steep, 0.4) : smooth(0.06, 0.45);
        const turn = new THREE.Quaternion().setFromAxisAngle(axis, Math.PI * 2 * phase);
        if (mirror) this.mirrorPose(this.P.land);
        return { kind, weight, turn };
      }
      if (mirror) this.mirrorPose(this.P.land);
    } else if (kind === 'brace') {
      // The angle controls the counter-swing, speed controls compression.
      const load = inAir ? 0 : smooth01((f.landDrop - 3) / 9);
      const vertical = THREE.MathUtils.smoothstep(f.landingAngle, 0.96, 1.44);
      const { key, tmp, land } = this.P;
      sampleClip(this.clips.braceLight!, t, this.J, key, false);
      sampleClip(this.clips.brace!, t, this.J, tmp, false);
      sampleClip(this.clips.braceDrop!, t, this.J, this.P.from, false);
      const overhead = vertical * (inAir ? 1 : Math.max(load, 1 - smooth(0, 0.13)));
      blendPoses(land, [[key, (1 - load) * (1 - overhead)], [tmp, load * (1 - overhead)], [this.P.from, overhead]]);
      const relax = smooth(0.15, 0.32);
      for (const s of ['L', 'R']) this.hands.fingers(land, s, s === 'L' ? 1 : -1,
        { curl: 0.1 + 0.32 * relax, spread: 0.14 - 0.1 * relax, flutter: 0, time: 0 });
      if (this.runLead === 'R') this.mirrorPose(land);
    } else if (kind === 'fourpoint') {
      sampleClip(this.clips[kind]!, t, this.J, this.P.land, false);
    } else if (kind === 'run') {
      // The knee gathers and the boot reaches *during* the fold. After
      // impact the pose follows the actual distance travelled instead.
      const step = inAir ? 0 : Math.min(1, this.runTravel / RUN_STEP);
      const phase = inAir ? this.fold * RUN_CONTACT : RUN_CONTACT + (1 - RUN_CONTACT) * step;
      const { skimRun, dropRun } = this.clips, { key, tmp, land } = this.P;
      sampleClip(skimRun!, phase * skimRun!.duration, this.J, key, false);
      sampleClip(dropRun!, phase * dropRun!.duration, this.J, tmp, false);
      const steep = THREE.MathUtils.smoothstep(f.landingAngle, 0.10, 0.68);
      blendPoses(land, [[key, 1 - steep], [tmp, steep]]);
      // Open hands for balance, closing into the running swing as the heel lifts.
      const curl = 0.15 + 0.6 * smooth01(step);
      for (const s of ['L', 'R']) this.hands.fingers(this.P.land, s, s === 'L' ? 1 : -1,
        { curl, spread: 0.08 * (1 - step), flutter: 0, time: 0 });
      if (this.runLead === 'R') this.mirrorPose(this.P.land);
    } else keyed(THREEPOINT_KEYS);
    return { kind, weight, turn: null };
  }

  /** Let the legs take up the normal stride while the arms are still
   * balancing and the chest rises over the next foot. */
  private runRecovery(f: Flyer) {
    const t = f.modeTime, side = this.runLead === 'L' ? 1 : -1;
    const load = smooth01((t - 0.09) / 0.12);
    const push = load * (1 - smooth01((t - 0.21) / 0.23));
    const arms = load * (1 - smooth01((t - 0.25) / 0.25));
    const lean = push * (0.15 + 0.24 * Math.sin(f.landingAngle));
    const q = new THREE.Quaternion(), base = new THREE.Quaternion(), euler = new THREE.Euler();
    const turn = (name: string, x: number, y: number, z: number) => {
      const offset = this.index.get(name)! * 4, r = this.P.out.r;
      q.setFromEuler(euler.set(x, y, z, 'YXZ')).multiply(base.fromArray(r, offset)).toArray(r, offset);
    };
    turn('spine', lean * 0.6, -side * 0.11 * push, side * 0.10 * push);
    turn('chest', lean * 0.4, -side * 0.09 * push, -side * 0.04 * push);
    turn('neck', -lean * 0.8, side * 0.15 * push, -side * 0.07 * push);
    for (const s of [1, -1]) {
      const outside = side === s;
      turn(s > 0 ? 'upperArmL' : 'upperArmR', -lean - (outside ? 0.05 : 0.31) * arms,
        0, s * (outside ? 0.27 : 0.30) * arms);
    }
  }

  /** The shortest rotation between two sprawls can swing an arm through the
   * floor and lever her whole body up. Sweep each limb along the floor instead,
   * interpolating its height and twist separately from its compass bearing. */
  private sweepLimbs(t: number) {
    const { limp, key, land } = this.P;
    const rotation = (pose: Pose, j: number): THREE.Quaternion => {
      const q = new THREE.Quaternion().fromArray(pose.r, 4 * j), parent = this.J[j].parent;
      return parent < 0 ? q : q.premultiply(rotation(pose, parent));
    };
    const aim = (heading: number, height: number) =>
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.asin(THREE.MathUtils.clamp(height, -1, 1)), heading, 0, 'YXZ'));
    for (const [bone, child] of LIMBS) {
      // Keep the wrist bend local. Sweeping the hand independently can
      // send it the opposite way around from the forearm.
      if (bone.startsWith('hand')) continue;
      const j = this.index.get(bone)!, rest = this.J[this.index.get(child)!].t;
      const read = (pose: Pose) => {
        const q = rotation(pose, j), d = new THREE.Vector3(...rest).normalize().applyQuaternion(q);
        const yaw = Math.atan2(d.x, d.z);
        return { yaw, height: d.y, twist: aim(yaw, d.y).invert().multiply(q) };
      };
      const a = read(limp), b = read(key), diff = b.yaw - a.yaw;
      const yaw = a.yaw + t * Math.atan2(Math.sin(diff), Math.cos(diff));
      const world = aim(yaw, THREE.MathUtils.lerp(a.height, b.height, t)).multiply(a.twist.slerp(b.twist, t));
      rotation(land, this.J[j].parent).invert().multiply(world).toArray(land.r, j * 4);
    }

    // The ragdoll's arm capsule stops at the knuckles. As the palm rolls
    // over, lift the forearm about the elbow just enough to clear the pads.
    worldMatrices(this.J, land, this.world);
    const floor = this.unit.hips + (this.lowest(this.bodyQ, 'sweep') - this.getUpOffset.y * (1 - t)) / this.unit.scale;
    const point = (name: string) => new THREE.Vector3().fromArray(this.world, 16 * this.index.get(name)! + 12);
    for (const s of ['L', 'R']) {
      const elbow = point('lowerArm' + s);
      let lift = 0;
      for (const finger of FINGERS) {
        const tip = point(finger + '3' + s);
        const target = floor + (finger === 'thumb' ? 0.028 : 0.022) / this.unit.scale;
        if (tip.y >= target) continue;
        const reach = tip.distanceTo(elbow);
        const angle = (y: number) => Math.asin(THREE.MathUtils.clamp((y - elbow.y) / reach, -1, 1));
        lift = Math.max(lift, angle(target) - angle(tip.y));
      }
      if (!lift) continue;
      const arm = point('middle1' + s).sub(elbow);
      const axis = norm([-arm.z, 0, arm.x]);
      this.turnInBody(land, 'lowerArm' + s, axisAngle(axis, Math.min(0.48, lift, t * 2)));
    }
  }

  /** How far below her root her lowest part is (m, negative), her body turned by q: feet, knees, hands, elbows, hips, chest or head. */
  private lowest(q: THREE.Quaternion, kind?: Flyer['landing'] | 'crash' | 'sweep' | 'wall') {
    // (From her root: where her hips rest, which a clip may move them from.)
    const m = this.world, v = new THREE.Vector3();
    let low = Infinity;
    for (const [name, r, planted = r, rising = r] of kind === 'wall' ? WALL_CONTACTS : RESTS) {
      if (kind === 'sweep' && name.startsWith('hand')) continue;
      const j = this.index.get(name)! * 16;
      v.set(m[j + 12], m[j + 13] - this.unit.hips, m[j + 14]).applyQuaternion(q);
      low = Math.min(low, v.y * this.unit.scale - (kind === 'soft' ? planted : kind === 'getup' ? rising : r));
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
    const [ax, ay, az] = r.a;
    for (const [name, share] of [['spine', 0.3], ['chest', 0.35], ['neck', 0.15], ['head', 0.3]] as const) {
      this.turnInBody(out, name, qmul(qmul(axisAngle([1, 0, 0], ax * share), axisAngle([0, 0, 1], az * share)), axisAngle([0, 1, 0], ay * share)));
    }
    const thrown = Math.min(0.5, Math.hypot(ax, az) * 1.2) * (1 - suit);
    if (thrown > 1e-3) {
      this.turnInBody(out, 'upperArmL', axisAngle([0, 0, 1], thrown));
      this.turnInBody(out, 'upperArmR', axisAngle([0, 0, 1], -thrown));
    }
  }

  private turnInBody(out: Pose, name: string, q: Quat) {
    turnInBody(out, this.J, this.index, name, q);
  }

  private climbHands(start: number, reach: number, t: number) {
    const { out, key: clip } = this.P;
    for (const s of ['L', 'R'] as const) {
      const side = s === 'L' ? 1 : -1;
      const release = climbRelease(t, s);
      this.hands.fingers(clip, s, side, { curl: 0.02 + 0.35 * release, spread: 0.16 - 0.12 * release,
        plant: true, time: 0, flutter: 0 });
      if (reach >= 1) continue;

      // Draw each wrist up close to the wall before reaching over it.
      // Targets here are in metres from the shoulder. The right hand leads.
      const r = reach + (s === 'R' ? 0.04 : 0);
      const high = 1 - smooth01(start / 0.39);
      const lift = THREE.MathUtils.clamp(r / 0.68, 0, 1);
      const wrist = new THREE.Vector3(side * (0.14 + 0.09 * Math.sin(lift * Math.PI)),
        THREE.MathUtils.lerp(-0.39, -0.17 + high * 0.53, lift), 0.09 - lift * 0.115);
      const bone = (name: string) => new THREE.Vector3(...this.J[this.index.get(name + s)!].t).multiplyScalar(this.unit.scale);
      const { arm, fore } = supportArm(new THREE.Vector3(), wrist, new THREE.Vector3(side * 0.6, -1.4, -2),
        bone('lowerArm'), bone('hand'), new THREE.Quaternion());
      const dir = norm([0.08 * side, -0.7 + lift * (1.25 + high * 0.3), 0.55]);
      const hand = new THREE.Quaternion(...this.handTurn(s, dir, [0, -1, 0]));
      const guide = (name: string, goal: THREE.Quaternion) => {
        const i = this.index.get(name + s)! * 4;
        const q = new THREE.Quaternion().fromArray(out.r, i)
          .slerp(goal, smooth01(r / 0.57))
          .slerp(new THREE.Quaternion().fromArray(clip.r, i), smooth01((r - 0.46) / 0.54));
        // Give the arms their own timing through the torso crossfade.
        q.toArray(out.r, i);
        q.toArray(clip.r, i);
      };
      guide('upperArm', arm);
      guide('lowerArm', arm.clone().invert().multiply(fore));
      guide('hand', fore.invert().multiply(hand));
    }
  }

  /** Bring the thumb and forefinger to her lips without stopping her stride. */
  private whistle(t: number) {
    const { out } = this.P;
    const { contact, release, end } = WHISTLE;
    const ease = (a: number, b: number) => smooth01((t - a) / (b - a));
    const reach = ease(0, contact) - ease(release, end);
    const gather = ease(0.02, contact - 0.06) - ease(release + 0.04, end);
    const joint = (name: string) => this.index.get(name)!;
    const bone = (name: string) => new THREE.Vector3().fromArray(out.t, joint(name) * 3).multiplyScalar(this.unit.scale);
    const turn = (name: string) => new THREE.Quaternion().fromArray(out.r, joint(name) * 4);
    const blend = (name: string, q: THREE.Quaternion, w: number) =>
      turn(name).slerp(q, w).toArray(out.r, joint(name) * 4);

    // The shoulder leads. She dips her chin to meet the fingers, then
    // lifts it a little on the long note while the shoulder relaxes.
    const settle = ease(contact, contact + 0.38);
    const shrug = (ease(0, contact - 0.07) - ease(release, end)) * (1 - 0.24 * settle);
    const nod = (ease(0.055, contact) - ease(release - 0.06, end - 0.09)) * (1 - 0.35 * settle);
    this.turnInBody(out, 'shoulderR', euler(0, 0.14 * shrug, -0.38 * shrug));
    this.turnInBody(out, 'neck', euler(0.18 * nod, -0.06 * nod, 0.06 * nod));
    this.turnInBody(out, 'head', euler(0.025 * nod, 0, 0));

    // Solve in chest space after the nod and shrug. The wrist offset
    // puts the pinched fingertips at the mouth in the head's frame.
    const neck = turn('neck'), head = neck.clone().multiply(turn('head'));
    const shoulder = turn('shoulderR');
    const start = bone('upperArmR').applyQuaternion(shoulder).add(bone('shoulderR'));
    const wrist = new THREE.Vector3(-0.09, -0.085, 0.183)
      .addScaledVector(new THREE.Vector3(-0.085, 0, 0.08), 1 - reach).applyQuaternion(head)
      .add(bone('head').applyQuaternion(neck)).add(bone('neck'));
    const pole = new THREE.Vector3(-1, -0.6, 0.18).applyQuaternion(head);
    const hand = head.multiply(new THREE.Quaternion(...this.handTurn('R', norm([0.8, 0.55, 0.1]), [0.18, 0.06, -1])));
    const { arm, fore } = reachHand(start, wrist, pole, bone('lowerArmR'), bone('handR'), shoulder, hand);
    blend('upperArmR', shoulder.invert().multiply(arm), reach);
    blend('lowerArmR', arm.invert().multiply(fore), reach);
    blend('handR', fore.invert().multiply(hand), gather);

    this.hands.turnFingers('R', -1, { curl: 0.64, curlStep: 0.1, spread: 0.06, flutter: 0, time: 0 },
      (name, q) => { if (!name.startsWith('thumb')) blend(name, new THREE.Quaternion(...q), gather); });
    blend('thumb1R', new THREE.Quaternion(...euler(0.23, -0.08, -0.19)), gather);
    blend('thumb2R', new THREE.Quaternion(...euler(0.02, -0.16, -0.08)), gather);
    blend('thumb3R', new THREE.Quaternion(...euler(0, -0.2, -0.05)), gather);
  }

  /** Align the fingers with the reach and roll the palm toward the support surface. */
  private handTurn(side: string, along: V3, down: V3): Quat {
    const palm = norm(sub3(down, scale3(along, dot3(along, down))));
    const basis = (x: V3, y: V3) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...y), new THREE.Vector3(...cross3(x, y))));
    const rest = norm(this.J[this.index.get('middle1' + side)!].t as unknown as V3);
    const q = basis(along, palm).multiply(basis(rest, this.hands.axes.get(side)!.normal).invert());
    return [q.x, q.y, q.z, q.w];
  }

  /** A pose from limb directions and trunk turns (her frame: +x her left, +y up, +z in front), aimed from the hips out. */
  private aimInto(out: Pose, k: KeyPose, overlay = false) {
    if (!overlay) out.rest(this.J);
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
      const side = name.endsWith('L') ? 'L' : 'R';
      const plant = name.startsWith('hand') && k.plant?.includes(side);
      const world = plant ? this.handTurn(side, norm(dir), [0, -1, 0]) : fromTo(norm(this.J[c].t as unknown as V3), norm(dir));
      if (plant) this.hands.fingers(out, side, side === 'L' ? 1 : -1, { curl: 0, spread: 0.24, time: 0, flutter: 0, plant: true });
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
      const here = f.crashSurface ? f.pos : f.renderPos ?? f.pos, d = sub3(here, at.hips);
      if (f.crashSurface || Math.hypot(...d) < 6) for (const n in at) { const p = at[n as RagName]; at[n as RagName] = [p[0] + d[0], p[1] + d[1], p[2] + d[2]]; }
      const up = sub3(at.head, at.neck), ul = Math.hypot(...up) || 1;
      at.crown = [at.head[0] + (up[0] / ul) * 0.2, at.head[1] + (up[1] / ul) * 0.2, at.head[2] + (up[2] / ul) * 0.2];
      const cv = f.crashVel, velocity = scale3(cv, 0.6);
      velocity[1] += 2;
      // A hand or her head can lead the hips past the wall. Move the pose
      // as a unit so no capsule starts on the far side of the mesh.
      if (f.crashSurface) {
        const { point, normal } = f.crashSurface;
        const nearest = Math.min(...RAG_POINTS.map(n => dot3(sub3(at[n], point), normal)));
        const clearance = 0.12; // largest torso capsule plus a small margin
        if (nearest < clearance) {
          const shift = scale3(normal, clearance - nearest);
          for (const n of RAG_POINTS) for (let i = 0; i < 3; i++) at[n][i] += shift[i];
        }
        // The impact absorbs the speed into the surface. Limit that motion
        // to one torso radius per physics step and keep the slide along it.
        const excess = -dot3(velocity, normal) - 12;
        if (excess > 0) for (let i = 0; i < 3; i++) velocity[i] += normal[i] * excess;
      }
      // (And the rest tumbles her: head over heels the way she was going.)
      const hs = Math.hypot(cv[0], cv[2]), turn = Math.min(5, Math.hypot(...cv) / 9) / Math.max(hs, 1e-3);
      f.ragdoll = new Ragdoll(f.world, at, velocity, 1 / 120, hs > 1 ? [cv[2] * turn, 0, -cv[0] * turn] : [0, 0, 0]);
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
    // The guide already leads the body. Anticipating its return to level
    // would dip the opposite arm as she lines up with the roof.
    const rolling = (f.bank - this.lastBank) / Math.max(dt, 1e-3);
    this.lastBank = f.bank;
    this.bankRate += (Math.max(-3, Math.min(3, rolling)) - this.bankRate) * (1 - Math.exp(-dt * 10));
    const bank = Math.max(-1.5, Math.min(1.5, f.visualBank + 0.3 * this.bankRate));
    // Pull the hands and boots in ahead of the frame, leaving time for
    // the limb springs to settle before her shoulders reach the window.
    const tuck = Math.max(f.tuck, smooth01((0.46 - f.windowIn) / 0.28));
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
      const j = this.index.get('hand' + s)!;
      const along = norm(spring('hand' + s, norm(dir), 38));
      let world = this.handTurn(s, along, [0, 0, 1]);
      if (roll) world = qmul(axisAngle(along, roll), world);
      p.r.set(qnormal(qmul(conj(frameOf(this.J[j].parent)), world)), j * 4);
      frames.set(j, world);
    };

    // The trunk: back arched (more in a flare, less in a dive), breathing,
    // the hips rolling a little against the bank; the head up to look ahead,
    // into the turn, about, and down at the ground when it's near.
    const arch = 0.14 + 0.12 * flare - 0.08 * dive - 0.05 * tuck + 0.025 * breath + 0.18 * fling - 0.25 * gather + 0.25 * brake;
    const look = spring('look', [-bank * 0.65 + drift(7) * 0.22, drift(8) * 0.1 + low * 0.35 - 0.25 * fling - 0.15 * brake, 0], 12);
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
      const ahead = -0.06 + 0.25 * flare - 0.85 * dive - 1.15 * fast * (1 - 0.5 * dive) - 0.32 * inside + 0.2 * outside + drift(side * 2) * 0.08 - 0.7 * gather + 0.35 * fling + 0.55 * brake;
      const down = 0.08 + 0.25 * flare + 0.55 * inside - 0.34 * outside - 0.25 * this.gust + drift(side * 3) * 0.1 + 0.6 * gather - 0.3 * fling + 0.45 * brake;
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
      this.hands.fingers(p, s, side, {
        // Flat and together diving; a soft curl gliding; spread to catch the air flaring; the inside hand of a turn cupped.
        curl: Math.max(0, 0.05 + 0.1 * flare - 0.05 * dive + 0.15 * inside + 0.35 * tuck + drift(side * 10) * 0.03 + 0.5 * gather),
        spread: Math.max(0, 0.03 + 0.12 * flare - 0.03 * dive - 0.03 * tuck + drift(side * 11) * 0.02 + 0.3 * fling + 0.45 * brake),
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
      // (Gathering, the knees come up under her.)
      const thigh: V3 = [side * spread, -1, 0.1 * flare - 0.05 + 0.2 * inner - 0.08 * outer + kick + 0.9 * gather + 0.35 * brake];
      const shin: V3 = [side * (spread + 0.04), -1, -knee + kick + 0.9 * gather];
      const foot: V3 = [side * 0.06, -0.9, -0.3 + shake(side * 5) * 0.08];
      aim('upperLeg' + s, 'lowerLeg' + s, thigh, 24);
      aim('lowerLeg' + s, 'foot' + s, shin, 16);
      aim('foot' + s, 'toe' + s, foot, 12);
    }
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

  private updateWings(f: Flyer, dt: number) {
    const open = f.mode === 'crashed' ? 0 : this.opened;
    const roll = this.state.roll * (1 - smooth01((f.modeTime - 0.3) / 0.23));
    // Gather the hem while folded over, letting it drop again as the chest lifts.
    const rising = f.landing === 'getup' && f.busy;
    const upright = this.bones.get('chest')!.matrixWorld.elements[5] / this.unit.scale;
    const gather = rising ? 0.8 * (1 - smooth01((upright + 0.4) / 1.1)) : roll;
    const at = f.renderPos ?? f.pos;
    const support = f.mode === 'ground' && (roll > 0 || rising || this.sneak.slide)
      ? { weight: gather, point: new THREE.Vector3(at[0], at[1] - f.hip, at[2]),
          normal: this.sneak.slide ? this.hill.normal : undefined, slide: this.sneak.slide } : undefined;
    this.wings.pose(this.bones, f, open, this.state.buffet, this.time, dt, support, this.state.climb);
  }
}

/** The ragdoll's part each of her bones is (the rest ride on their nearest ancestor's). */
const BONE_PARTS: Record<string, RagPart> = {
  hips: 'pelvis', chest: 'chest', neck: 'head', head: 'head',
  upperArmL: 'upperArmL', lowerArmL: 'forearmL', upperArmR: 'upperArmR', lowerArmR: 'forearmR',
  upperLegL: 'thighL', lowerLegL: 'shinL', footL: 'footL', upperLegR: 'thighR', lowerLegR: 'shinR', footR: 'footR',
};
/** Joint clearances (m), with Fey's bent knees, flat palms and angled feet measured separately. */
type Rest = [joint: string, radius: number, planted?: number, rising?: number];
const WALL_CONTACTS: Rest[] = [
  ['head', 0.18], ['handL', 0.09], ['handR', 0.09],
  ...FINGERS.flatMap((finger): Rest[] => [[finger + '3L', 0.025], [finger + '3R', 0.025]]),
];
const RESTS: Rest[] = [
  ...['L', 'R'].flatMap((s): Rest[] => [
    ['foot' + s, SOLE, 0.14], ['toe' + s, 0.02, 0.069], ['lowerLeg' + s, 0.06, 0.03],
    ['hand' + s, 0.03, 0.043, 0.05], ['lowerArm' + s, 0.05], ['upperArm' + s, 0.07],
  ]),
  ['hips', 0.12], ['chest', 0.12], ['head', 0.1],
];
/** How quick her flinch's spring is (radians a second). */
const W_RECOIL = 17;
/** Her upper body, for the flinch: which joints it moves (the arms not while she's holding the wings). */
const UPPER = new Map<string, 'trunk' | 'arm'>([
  ...['spine', 'chest', 'neck', 'head'].map((n) => [n, 'trunk'] as [string, 'trunk']),
  ...['shoulder', 'upperArm', 'lowerArm', 'hand'].flatMap((n) => ['L', 'R'].map((s) => [n + s, 'arm'] as [string, 'arm'])),
]);
/** Start moving immediately and ease out of the sprawl over the first 30% of the rise. */
function getUpReach(phase: number) {
  const u = Math.min(1, phase / 0.3);
  return u + u * u * (1 - u);
}
// --- Quaternions ([x, y, z, w]).
type V3 = [number, number, number];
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

interface KeyPose { aim: Record<string, V3>; turn: Record<string, V3>; plant?: 'L' | 'R' | 'LR' }
const both = (name: string, left: V3, right?: V3): Record<string, V3> => ({ [name + 'L']: left, [name + 'R']: right ?? [-left[0], left[1], left[2]] });
const pose = (parts: Record<string, V3>[], turn: Record<string, V3>, plant?: KeyPose['plant']): KeyPose => ({ aim: Object.assign({}, ...parts), turn, plant });

const BOW_STANCE = 0.46;

/** A running step between distant targets. The left foot sweeps back as the hips pass over it. */
const STEP_IN = pose([
  both('upperLeg', [0.07, -0.46, 0.89], [-0.18, -0.9, -0.4]),
  both('lowerLeg', [0, -0.95, -0.3], [0, 0.48, -0.88]), both('foot', [0, -0.58, 0.81], [0, -0.95, -0.3]),
  both('upperArm', [0.32, -0.6, -0.74], [-0.27, -0.68, 0.69]), both('lowerArm', [0.13, -0.98, 0.1], [0.14, 0.56, 0.82]),
], { hips: [0.18, 0, 0], spine: [0.41, -0.14, 0], chest: [0.33, -0.12, 0], neck: [-0.48, 0.18, 0] });
/** Keep the supporting leg on the same path as the free knee and arms change direction. */
const PUSH_OFF = pose([{
  upperLegL: [0.07, -1, -0.04], lowerLegL: [0, -0.39, -0.92], footL: [0, -0.98, 0.18],
}], {});
const drive = (knee: V3, shin: V3): Record<string, V3> => ({
  ...PUSH_OFF.aim, upperLegR: knee, lowerLegR: shin, footR: [0, -0.86, 0.5],
});
const LUNGE = pose([
  drive([-0.17, 0.12, 0.98], [0, -0.84, -0.54]),
  both('upperArm', [0.27, -0.7, 0.66], [-0.31, -0.5, -0.8]), both('lowerArm', [-0.16, 0.61, 0.78], [-0.15, -0.98, 0.1]),
], { hips: [0.11, 0, 0], spine: [0.22, -0.24, 0], chest: [0.17, -0.32, 0], neck: [-0.3, 0.44, 0] });
const TAKEOFF = {
  punch1: LUNGE, punch2: LUNGE,
  // Open the knee sideways, reach through the turn and look over the shoulder.
  kick2: pose([
    drive([-0.78, 0.08, 0.62], [0.12, -0.63, -0.77]),
    both('upperArm', [0.84, -0.25, 0.48], [-0.84, 0.12, -0.52]), both('lowerArm', [-0.1, 0.22, 0.97], [-0.99, -0.1, 0.05]),
  ], { hips: [0.08, 0, 0], spine: [0.1, -0.23, -0.14], chest: [0.14, -0.3, -0.12], neck: [-0.21, -0.45, 0] }),
  // Extend up through the torso with the elbow tucked under the rising fist.
  punch3: pose([
    drive([-0.22, -0.44, 0.87], [0, -0.38, -0.92]),
    both('upperArm', [0.41, -0.58, 0.7], [-0.14, -0.91, -0.38]), both('lowerArm', [-0.26, 0.83, 0.49], [0.11, 0.62, 0.78]),
  ], { hips: [0.06, 0, 0], spine: [-0.09, -0.17, 0.07], chest: [-0.12, -0.14, 0.12], neck: [-0.12, 0.21, 0] }),
};

/** The shoulder roll, over the right shoulder (s). */
const ROLL_KEYS: [number, KeyPose][] = [
  // Absorbing it: a deep squat, arms reaching forward and down.
  [0.04, pose([
    both('upperLeg', [0.15, -0.35, 0.95]), both('lowerLeg', [0.08, -0.95, -0.25]), both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.2, -0.5, 0.85]), both('lowerArm', [0.15, -0.45, 0.9]), both('hand', [0.1, -0.5, 0.86]),
  ], { spine: [0.3, 0, 0], chest: [0.25, 0, 0], neck: [0.15, 0, 0] })],
  // Reaching both arms diagonally down to her right; pushing off the left foot; chin to the left armpit.
  [0.14, pose([
    both('upperLeg', [0.12, -0.85, -0.25], [-0.12, -0.4, 0.9]), both('lowerLeg', [0.06, -0.85, -0.5], [-0.08, -0.95, -0.2]),
    both('foot', [0, -0.75, 0.6]),
    both('upperArm', [-0.05, -0.6, 0.8], [-0.35, -0.6, 0.7]), both('lowerArm', [-0.15, -0.55, 0.8], [-0.3, -0.6, 0.72]),
    both('hand', [-0.15, -0.6, 0.78], [-0.3, -0.65, 0.7]),
  ], { spine: [0.45, 0, -0.15], chest: [0.4, 0.1, -0.15], neck: [0.4, 0.35, 0], head: [0.25, 0.3, 0] })],
  // Tucked, rolling: knees to her chest, arms in round them, chin tucked.
  [0.26, pose([
    both('upperLeg', [0.15, 0.3, 0.93]), both('lowerLeg', [0.1, -0.85, -0.5]), both('foot', [0, -0.95, 0.3]),
    both('upperArm', [0.25, -0.4, 0.85]), both('lowerArm', [-0.3, 0.05, 0.95]), both('hand', [-0.4, 0.1, 0.9]),
  ], { spine: [0.55, 0, 0], chest: [0.45, 0, 0], neck: [0.5, 0.35, 0], head: [0.3, 0.3, 0] })],
  [0.36, pose([
    both('upperLeg', [0.15, 0.25, 0.95]), both('lowerLeg', [0.1, -0.85, -0.5]), both('foot', [0, -0.95, 0.3]),
    both('upperArm', [0.3, -0.5, 0.8]), both('lowerArm', [0.1, -0.3, 0.95]), both('hand', [0.05, -0.3, 0.95]),
  ], { spine: [0.5, 0, 0], chest: [0.4, 0, 0], neck: [0.35, 0.2, 0], head: [0.2, 0.15, 0] })],
  // Coming up: left foot tucked under her, right foot planted ahead, arms forward and low.
  [0.47, pose([
    both('upperLeg', [0.12, -0.45, 0.88], [-0.12, -0.35, 0.93]), both('lowerLeg', [0.05, -0.6, -0.8], [-0.08, -0.98, 0.1]),
    both('foot', [0, -0.3, -0.95], [0, -0.47, 0.88]),
    both('upperArm', [0.25, -0.75, 0.6]), both('lowerArm', [0.2, -0.5, 0.85]), both('hand', [0.15, -0.5, 0.85]),
  ], { spine: [0.35, 0, 0], chest: [0.25, 0, 0], neck: [0.1, 0, 0] })],
  // Up and away, into the run.
  [0.62, pose([
    both('upperLeg', [0.08, -0.9, 0.4], [-0.08, -0.95, -0.25]), both('lowerLeg', [0.05, -0.95, -0.2], [-0.05, -0.8, -0.55]),
    both('foot', [0, -0.47, 0.88]),
    both('upperArm', [0.2, -0.9, 0.3]), both('lowerArm', [0.15, -0.6, 0.75]), both('hand', [0.1, -0.6, 0.75]),
  ], { spine: [0.2, 0, 0], chest: [0.1, 0, 0] })],
];

// Drive both hands out beyond the head, kick one heel up, then gather
// the trailing leg across the body as the other leg reaches for the run.
const DIVE_KEYS: [number, KeyPose][] = [
  [0, pose([
    both('upperLeg', [0.08, -0.43, -0.9], [-0.08, -0.62, -0.78]),
    both('lowerLeg', [0.08, 0.12, -0.99], [-0.07, -0.15, -0.98]), both('foot', [0, -0.94, -0.34]),
    both('upperArm', [0.15, -0.64, 0.77]), both('lowerArm', [0.04, -0.77, 0.64]), both('hand', [0.1, -0.1, 1]),
  ], { hips: [0.86, 0, 0], spine: [0.44, 0, 0], chest: [0.29, 0, 0], neck: [-0.22, 0, 0] }, 'LR')],
  [0.12, pose([
    both('upperLeg', [0.1, -0.39, -0.91], [-0.15, -0.95, -0.28]),
    both('lowerLeg', [0.05, 0.19, -0.98], [0, -0.18, -0.99]), both('foot', [0, -0.89, -0.46]),
    both('upperArm', [0.14, -0.77, 0.62], [-0.5, -0.8, 0.33]), both('lowerArm', [-0.36, 0.35, 0.86], [0.46, 0.24, 0.85]),
    both('hand', [0.06, 0.48, 0.85]),
  ], { hips: [0.57, 0, 0], spine: [0.36, 0, -0.12], chest: [0.4, 0.06, -0.14], neck: [0.4, 0.23, 0], head: [0.28, 0.26, 0] })],
  [0.24, ROLL_KEYS[2][1]], ROLL_KEYS[3], ROLL_KEYS[4], ROLL_KEYS[5],
];

// Feet first, one heel raised. The opposite hand leads the roll.
const DROP_TUCK = pose([
  both('upperLeg', [0.22,-0.77,0.59], [-0.22,-0.65,0.73]),
  both('lowerLeg', [0.04,-0.96,-0.27], [-0.05,-0.67,-0.74]),
  both('foot', [0,-0.25,0.97], [0,-0.82,0.56]),
  both('upperArm', [0.84,-0.49,-0.25], [-0.61,-0.69,0.42]),
  both('lowerArm', [0.75,-0.53,0.41], [-0.08,-0.48,0.87]),
  both('hand', [0.7,-0.45,0.55], [-0.05,-0.21,0.97]),
], { hips: [0.18,-0.09,0], spine: [0.28,0.13,0.08], chest: [0.21,0.18,0.08], neck: [-0.16,-0.12,0] });

// A compact roll. Fold at the waist, sweep the palms back along the
// shins and keep both heels under the seat until the push into stride.
const TUCK_KEYS: [number, KeyPose][] = [
  [0, ROLL_KEYS[0][1]],
  [0.105, pose([
    both('upperLeg', [0.21, -0.55, 0.81]), both('lowerLeg', [0.02, -0.55, -0.84]), both('foot', [0.09, -0.92, 0.38]),
    both('upperArm', [0.42, -0.86, 0.28]), both('lowerArm', [-0.18, -0.34, 0.92]), both('hand', [0, -0.16, 0.99]),
  ], { hips: [0.43, 0, 0], spine: [0.49, 0, 0], chest: [0.45, 0, -0.08], neck: [0.51, 0.14, 0], head: [0.28, 0.15, 0] })],
  [0.19, pose([
    both('upperLeg', [0.23, 0.47, 0.85]), both('lowerLeg', [-0.04, -0.85, -0.52]), both('foot', [0, -0.93, 0.36]),
    both('upperArm', [0.46, -0.63, 0.62]), both('lowerArm', [-0.45, -0.88, 0.16]), both('hand', [-0.25, -0.96, -0.12]),
  ], { spine: [0.61, 0, 0], chest: [0.56, 0, 0], neck: [0.55, 0.14, 0], head: [0.35, 0.15, 0] })],
  [0.31, ROLL_KEYS[3][1]], [0.41, ROLL_KEYS[4][1]], ROLL_KEYS[5],
];

// Catch with the lower boot slightly ahead. The hips travel back over
// fixed soles, the chest follows, then the hands finish their swing.
// Shift onto the rear foot and lift the lead foot back into her idle stance.
function braceKeys(deep: number): SupportKey[] {
  const left: SupportKey[5] = [18, 7, 6, -15, 14, 0], right: SupportKey[6] = [-10, 7, -3, -15, -8, 0];
  return [
    [0, [0, 74, 0], [17, -4, 0], [49, 6, 2], [9, 0, 0], left, right,
      [43, 72, -1, 1, 0, -2], [-40, 69, 13, -1, 0, -2]],
    [0.08, [1, 67 - 9 * deep, -3], [23, -5, 0], [52, 7, 2], [11, 0, 0], left, right,
      [43, 65 - 9 * deep, 10, 2, 0, -3], [-37, 62 - 9 * deep, 24, -2, 0, -3]],
    [0.26, [2, 60 - 18 * deep, -7 - 5 * deep], [26 + 9 * deep, -6, 0], [53 + 11 * deep, 9, 3], [14, 1, 0], left, right,
      [36, 58 - 10 * deep, 31 + 10 * deep, 2, -1, -2], [-27, 65 - 9 * deep, 41 + 10 * deep, -2, -1, -2]],
    [0.39, [2, 62 - 18 * deep, -7 - 5 * deep], [24 + 9 * deep, -5, 0], [50 + 15 * deep, 9, 3], [9, 1, 0], left, right,
      [31, 67 - 6 * deep, 40 + 8 * deep, 2, -2, -2], [-21, 75 - 6 * deep, 46 + 8 * deep, -2, -2, -2]],
    [0.61, [-2, 74 - 9 * deep, -7], [19, -3, 0], [38 + 6 * deep, 4, 1], [2, 0, 0], left, right,
      [34, 76, 34, 2, -1, -3], [-26, 84, 42, -2, -1, -3]],
    [0.77, [-5, 81, -4], [10, 0, 0], [21, -2, -1], [-2, 0, 0], [15, 12, 3, -7, 9, 0], right,
      [30, 77, 14, 1, 0, -3], [-32, 78, 23, -1, 0, -3]],
    [1, [0, 87, 0], [3, 0, 0], [5, 0, 0], [0, 0, 0], [10, 7, -2, -15, 0, 0], right,
      [24, 81, 1, 1, 0, -3], [-25, 81, 5, -1, 0, -3]],
  ];
}

// In a straight drop, brake with the arms wide, then throw them forward
// in succession. Keep the planted boots and the timing of the push.
function dropBrace(): SupportKey[] {
  const [catchAt, bend, low, hold, rise, step, stand] = braceKeys(1);
  return [
    [0, catchAt[1], [17,-8,1], [48,14,-7], [11,4,-3], catchAt[5], catchAt[6],
      [61,92,-16,1,0,-2], [-57,108,12,-1,0,-2]],
    [0.08, bend[1], bend[2], [52,17,-3], [17,5,-3], bend[5], bend[6],
      [57,63,7,2,0,-3], [-42,83,38,-2,0,-3]],
    [0.26, low[1], low[2], [70,12,6], [22,7,3], low[5], low[6],
      [37,45,44,2,-1,-2], [-24,70,48,-2,-1,-2]],
    [0.39, hold[1], hold[2], [64,-6,9], [15,0,5], hold[5], hold[6],
      [26,58,49,2,-2,-2], [-32,77,40,-2,-2,-2]],
    [0.61, rise[1], rise[2], [36,-9,3], [-5,-4,2], rise[5], rise[6],
      [37,87,30,2,-1,-3], [-42,78,20,-2,-1,-3]],
    step, stand,
  ];
}

// Catch the glide with the hips still folded and the head looking down the path.
// One knee drives down while the opposite foot slides out to the side.
const CATCH = pose([
  both('upperLeg', [0.66, -0.38, 0.65], [-0.39, -0.68, 0.62]),
  both('lowerLeg', [0.4, -0.89, -0.18], [0.1, -0.32, -0.94]),
  both('foot', [0.38, -0.5, 0.81], [0, -0.92, -0.4]),
  both('upperArm', [0.7, 0.12, -0.7], [-0.43, -0.81, -0.37]),
  both('lowerArm', [0.42, 0.31, -0.83], [0.19, -0.92, 0.32]),
  both('hand', [0.36, 0.28, -0.88], [-0.15, -0.42, 0.9]),
], { hips: [0.51, 0, 0], spine: [0.48, -0.1, 0], chest: [0.37, -0.16, -0.13], neck: [-0.55, 0.1, 0], head: [-0.5, 0.08, 0] }, 'R');

const THREEPOINT_KEYS: [number, KeyPose][] = [
  [0, CATCH],
  // Right knee and palm planted, left arm swept back above the trailing wing.
  [0.085, pose([
    both('upperLeg', [0.91, -0.15, 0.38], [-0.55, -0.69, 0.47]),
    both('lowerLeg', [0.94, -0.245, -0.21], [0.21, 0.47, -0.86]),
    both('foot', [0.59, -0.64, 0.49], [0, -0.94, -0.35]),
    both('upperArm', [0.62, 0.48, -0.63], [-0.2, -0.97, -0.06]),
    both('lowerArm', [0.26, 0.55, -0.79], [0.2, -0.94, 0.26]),
    both('hand', [0.18, 0.51, -0.84], [-0.2, -0.15, 0.97]),
  ], { hips: [0.66, 0, 0], spine: [0.56, -0.1, 0.12], chest: [0.4, -0.18, 0.06], neck: [-0.81, 0.15, -0.06], head: [-0.73, 0.19, -0.06] }, 'R')],
  // Push through the palm, draw the left foot in under her and lift the chest.
  [0.32, pose([
    both('upperLeg', [0.47, -0.36, 0.81], [-0.36, -0.63, 0.69]),
    both('lowerLeg', [0.27, -0.9, -0.24], [0.06, -0.56, -0.83]),
    both('foot', [0.16, -0.48, 0.86], [0, -0.94, 0.33]),
    both('upperArm', [0.49, -0.46, -0.74], [-0.32, -0.94, 0.04]),
    both('lowerArm', [0.5, -0.79, -0.35], [0.08, -0.65, 0.76]),
    both('hand', [0.51, -0.8, -0.3], [-0.12, -0.49, 0.84]),
  ], { hips: [0.27, 0, 0], spine: [0.29, -0.07, 0], chest: [0.21, -0.15, -0.09], neck: [-0.34, 0.1, 0], head: [-0.31, 0.08, 0] })],
];

// Almost at rest, catch between the knees. Key the palms and boots in
// floor space so lifting the shoulders doesn't lift or slide the feet.
const FOURPOINT_KEYS: SupportKey[] = [
  [0, [0, 62, 0], [30, 0, 0], [71, 0, 0], [20, 0, 0],
    [30, 7, 4, -15, 25, 0], [-30, 7, 4, -15, -25, 0], [22, 24, 54, 2, 0, -1], [-22, 24, 54, -2, 0, -1]],
  [0.17, [0, 31, 0], [42, 0, 0], [98, 0, 0], [20, 0, 0],
    [30, 7, 4, -15, 25, 0], [-30, 7, 4, -15, -25, 0], [16, 4, 52, 2, 0, -1], [-16, 4, 52, -2, 0, -1]],
  [0.31, [0, 32, 0], [41, 0, 0], [96, 0, 0], [12, 0, 0],
    [30, 7, 4, -15, 25, 0], [-30, 7, 4, -15, -25, 0], [16, 4, 52, 2, 0, -1], [-16, 4, 52, -2, 0, -1]],
  [0.59, [0, 61, 0], [27, 0, 0], [51, 0, 0], [7, 0, 0],
    [30, 7, 4, -15, 25, 0], [-30, 7, 4, -15, -25, 0], [22, 45, 51, 2, 0, -1], [-22, 45, 51, -2, 0, -1]],
  [1, [0, 85, 0], [9, 0, 0], [14, 0, 0], [0, 0, 0],
    [24, 7, 4, -15, 20, 0], [-24, 7, 4, -15, -20, 0], [38, 83, 20, 1, 0, -2], [-38, 83, 20, -1, 0, -2]],
];

