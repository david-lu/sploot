/**
 * Nearby rooftop soldiers use Mint's Robot Soldier on Quaternius's rig
 * with the soldier clips retargeted onto it. The rig has pistol animations as a
 * fallback. The same distance cutoff applies to bodies, lights and any
 * nearby soldiers still waiting for a rig.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneRigged } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadGltf } from '../../monet/src/gltf';
import { IGLESIAS_BONES, retargetClips } from '../../monet/src/retarget';
import { Pose, blendPoses, sampleClip, worldMatrices, type Clip, type Joint } from '../../monet/src/rig';
import { UAL2_BONES } from './clips';
import { charcoalMaterial, charcoalMesh, loadCharcoal } from './charcoal';
import { BURST_GAP, DOWN, REEL, RELOAD, backingUp, facingYaw, type Gunner, type Gunners } from './npcs';
import { GunnerFall } from './gunnerFall';
import { GUNNER_HEIGHT } from './figureSize';
import { SOLDIER_LAYER } from './actorShadows';
import { ragdollReady, type Ragdoll } from './ragdoll';

/** How many are bodies at once and how near (m) the camera one has to be. */
const BODIES = 8;
const CREW_REACH = 320;
export { GUNNER_HEIGHT };
/** The first riggedCount soldiers have animated bodies. The rest need a nearby fallback. */
export interface GunnerDrawList { nearby: Gunner[]; riggedCount: number }
const CLIPS = { idle: 'Pistol_Idle_Loop', aim: 'Pistol_Aim_Neutral', aimUp: 'Pistol_Aim_Up', aimDown: 'Pistol_Aim_Down', shoot: 'Pistol_Shoot', reload: 'Pistol_Reload', walk: 'Walk_Loop', run: 'Jog_Fwd_Loop' } as const;
type Move = keyof typeof CLIPS;
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

interface Body {
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  act: Record<Move, THREE.AnimationAction>;
  bones: (THREE.Object3D | null)[];
  skeleton: THREE.Bone[];
  who: Gunner | null;
  aim: number; pitch: number; walk: number; run: number;
  clock: number; step: number; yaw: number;
  back: THREE.Object3D[];
  head: THREE.Object3D;
  rifle: THREE.Mesh;
  launcher: THREE.Mesh;
  pistol?: THREE.Mesh;
}

/** A soldier's moves, when they're there: Kevin Iglesias's (public/animations/soldier.glb, baked from his Human Soldier Animations pack), laid on the robot rig by monet's retarget.ts. */
const KIT = ['idle', 'aim', 'shoot', 'reload', 'walk', 'run', 'hit', 'fall', 'standUp'] as const;
/** How fast the stand-up plays, of the pace it was keyed at. */
const UP_PACE = 0.9;
type KitMove = (typeof KIT)[number];

type Kit = Record<KitMove, Clip>;

// Two arm poses keyed on the robot rig. Local XYZ offsets (degrees) from the two-handed
// clip, first tucked across the chest and then raised. Keep the original finger curls
// and bring the left palm around the prop as the right arm lifts.
function turn(x: number, y: number, z: number) {
  const d = Math.PI / 180;
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x * d, y * d, z * d));
}
const ARMS: Record<string, [THREE.Quaternion, THREE.Quaternion]> = {
  upperarm_l: [turn(-58, 17, -30), turn(0, 0, -9)],
  lowerarm_l: [turn(68, -6, -8), turn(37, 15, 42)],
  hand_l:     [turn(38, 18, 1), turn(0, -23, 51)],
  upperarm_r: [turn(-42, -4, 9), turn(10, 0, 2)],
  lowerarm_r: [turn(62, -7, -12), turn(41, -2, -6)],
  hand_r:     [turn(-49, -25, 23), turn(-47, -9, -24)],
};

/** Bake the arm layer once. The idle and gait clips still drive the shoulders via the spine,
 * but no longer swing the hands independently. The reload frees the support hand as keyed. */
function poseArms(kit: Kit, joints: Joint[]) {
  const arms = new Set<number>();
  joints.forEach((j, i) => {
    if (j.name.startsWith('clavicle_') || arms.has(j.parent)) arms.add(i);
  });
  const carry = kit.aim.tracks.filter(t => arms.has(t.joint)).map(t => {
    const q = new THREE.Quaternion().fromArray(t.values);
    const offset = ARMS[joints[t.joint].name];
    if (offset) q.multiply(offset[0]);
    return { ...t, times: new Float32Array([0]), values: new Float32Array(q.toArray()) };
  });
  for (const clip of [kit.idle, kit.walk, kit.run, kit.hit]) {
    clip.tracks = [...clip.tracks.filter(t => !arms.has(t.joint)), ...carry];
  }
  for (const clip of [kit.aim, kit.shoot, kit.reload]) {
    for (const t of clip.tracks) {
      const offset = ARMS[joints[t.joint].name];
      if (!offset) continue;
      const q = new THREE.Quaternion(), lift = new THREE.Quaternion();
      t.times.forEach((time, k) => {
        // Both ends meet the raised pose. In between, let the original reload play.
        const weight = clip === kit.reload ? 1 - smooth(Math.min(time, clip.duration - time) / 0.32) : 1;
        q.fromArray(t.values, k * 4).multiply(lift.identity().slerp(offset[1], weight)).toArray(t.values, k * 4);
      });
    }
  }
}

export class GunnerBodies {
  readonly group = new THREE.Group();
  ready = false;
  private bodies: Body[] = [];
  private lasts = { shoot: 0.6, reload: 1.6 };
  private kit: Kit | null = null;
  /** The active falls step alongside the flyer at the game's fixed rate. */
  readonly ragdolls: Ragdoll[] = [];
  private falls = new WeakMap<Gunner, GunnerFall | null>();
  private J: Joint[] = [];
  private P!: { a: Pose; b: Pose; out: Pose };
  private legs: boolean[] = [];
  private strides = { walk: 1, run: 2 };
  private scale = 1;

  async load(url: string, kitUrl?: string) {
    const loader = new GLTFLoader();
    const [gltf, props, grain] = await Promise.all([
      loader.loadAsync(url), loader.loadAsync(THREE.LoaderUtils.extractUrlBase(url) + 'gunner-props.glb'),
      loadCharcoal(), ragdollReady,
    ]);
    // The soldier's moves, if they're there: the robot read as monet reads a character (its bones under monet's
    // names), and the clips retargeted onto it. Without them it plays its own pistol clips.
    if (kitUrl) {
      try {
        const [rig, source] = await Promise.all([loadGltf(url, { images: false }), loadGltf(kitUrl, { travels: ['fall', 'standUp'] })]);
        const monet = new Map(Object.entries(UAL2_BONES).map(([ours, theirs]) => [theirs, ours]));
        const named = { ...rig, joints: rig.joints.map((j) => ({ ...j, name: monet.get(j.name) ?? j.name })) };
        const clips = retargetClips(source, named, KIT.map((n) => ({ name: n, from: n, gait: n === 'walk' || n === 'run', once: n === 'shoot' || n === 'reload' || n === 'hit' || n === 'fall' || n === 'standUp' })), IGLESIAS_BONES, 0);
        if (clips && clips.length === KIT.length) {
          const kit = Object.fromEntries(clips.map((c) => [c.name, c])) as Kit;
          poseArms(kit, rig.joints);
          this.kit = kit;
          this.J = rig.joints;
          const n = rig.joints.length;
          this.P = { a: new Pose(n), b: new Pose(n), out: new Pose(n) };
          this.legs = rig.joints.map((j) => /pelvis|thigh|calf|foot|ball/i.test(j.name));
          // Both cycles start on left foot contact. Its travel while planted gives the
          // stride length, even on a run where the foot spends part of the cycle in the air.
          const toe = rig.joints.findIndex(j => j.name === 'ball_l'), m = new Float32Array(n * 16);
          const forward = (clip: Clip, phase: number) => {
            worldMatrices(rig.joints, sampleClip(clip, phase * clip.duration, rig.joints, this.P.a), m);
            return m[toe * 16 + 14];
          };
          const stride = (clip: Clip) => (forward(clip, 0.08) - forward(clip, 0.33)) * 4;
          this.strides = { walk: stride(kit.walk), run: stride(kit.run) };
        }
      } catch { /* (none: its own clips, then) */ }
    }
    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const clip = (m: Move) => { const c = gltf.animations.find((a) => a.name === CLIPS[m]); if (!c) throw new Error(`soar: the gunner has no ${CLIPS[m]}`); return c; };
    if (!this.kit) this.lasts = { shoot: clip('shoot').duration, reload: clip('reload').duration };
    // Measure the actual rest mesh, just as for Nessa. Keep the boots at roof level.
    const bounds = new THREE.Box3().setFromObject(model, true);
    const sole = bounds.min.y, scale = GUNNER_HEIGHT / (bounds.max.y - sole);
    this.scale = scale;
    // Paint once before cloning. All eight rigs and the dropped props share their materials.
    model.traverse(o => {
      if (o instanceof THREE.SkinnedMesh) {
        o.frustumCulled = false;
        charcoalMesh(o, grain, 'metal');
      }
    });
    const graphite = charcoalMaterial(new THREE.MeshLambertMaterial({ color: 0x3c4149 }), grain, 'prop');
    // Each prop is one centred mesh. Its node transform fits the right hand
    // and its local bounds follow the same mesh when it falls.
    const finish = charcoalMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), grain, 'prop');
    const template = (name: string) => {
      const mesh = props.scene.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`soar: missing soldier prop ${name}`);
      mesh.material = finish;
      mesh.frustumCulled = false;
      mesh.visible = false;
      return mesh;
    };
    const smg = template('ScifiSMG'), rocketLauncher = template('RocketLauncher');
    for (let i = 0; i < BODIES; i++) {
      const copy = cloneRigged(model) as THREE.Group;
      copy.scale.multiplyScalar(scale);
      copy.position.y = -sole * scale;
      const byName = new Map<string, THREE.Object3D>(), skeleton: THREE.Bone[] = [];
      copy.traverse((o) => {
        if (!byName.has(o.name)) byName.set(o.name, o);
        if (o instanceof THREE.Bone) skeleton.push(o);
      });
      const hand = byName.get('hand_r')!;
      let pistol: THREE.Mesh | undefined;
      if (!this.kit) {
        const along = byName.get('middle_01_r')!.position.clone();
        const reach = along.length() || 1; along.normalize();
        pistol = new THREE.Mesh(new RoundedBoxGeometry(reach * 0.35, reach * 1.1, reach * 2.6, 1, 0.007), graphite);
        pistol.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), along);
        pistol.position.copy(along).multiplyScalar(reach * 1.3);
        pistol.frustumCulled = false;
        hand.add(pistol);
      }
      const rifle = smg.clone(), launcher = rocketLauncher.clone();
      if (this.kit) hand.add(rifle, launcher);
      const root = new THREE.Group();
      // Cloning a prop on release preserves its shadow layer.
      copy.traverse(o => { if (o instanceof THREE.Mesh) o.layers.enable(SOLDIER_LAYER); });
      root.add(copy);
      root.visible = false;
      this.group.add(root);
      const mixer = new THREE.AnimationMixer(copy);
      const act = {} as Record<Move, THREE.AnimationAction>;
      for (const m of Object.keys(CLIPS) as Move[]) {
        const a = mixer.clipAction(clip(m));
        a.enabled = true; a.setEffectiveWeight(m === 'idle' ? 1 : 0); a.play();
        if (m === 'shoot' || m === 'reload') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
        act[m] = a;
      }
      act.idle.time = i * 0.37;
      this.bodies.push({
        root, mixer, act, bones: this.J.map((j) => byName.get(j.name) ?? null), skeleton,
        who: null, aim: 0, pitch: 0, walk: 0, run: 0, clock: i * 0.77, step: 0, yaw: 0,
        back: ['spine_01', 'spine_02', 'spine_03'].map(n => byName.get(n)!),
        head: byName.get('Head')!, rifle, launcher, pistol,
      });
    }
    this.ready = true;
  }

  /** (All shown for a moment, so their shaders can be built before any is needed.) */
  reveal(on: boolean) { for (const b of this.bodies) b.root.visible = on || !!b.who; }

  private release(b: Body) {
    if (!b.who) return;
    const fall = this.falls.get(b.who);
    if (fall?.ragdoll) this.falls.set(b.who, null);
    fall?.hide();
    b.who = null;
    b.root.visible = false;
  }

  /** Free active physics bodies before the next step and forget settled and offscreen falls. */
  reset() {
    for (const b of this.bodies) this.release(b);
    this.ragdolls.length = 0;
    this.falls = new WeakMap();
  }

  /** Choose the nearby soldiers once for both the animated bodies and npcsView. */
  update(npcs: Gunners, eye: THREE.Vector3, dt: number, alpha = 1): GunnerDrawList {
    this.ragdolls.length = 0;
    const nearby = npcs.gunners
      .map(g => {
        const fall = this.falls.get(g);
        const d = fall ? fall.position.distanceTo(eye) : Math.hypot(g.pos[0] - eye.x, g.pos[1] - eye.y, g.pos[2] - eye.z);
        // Reserve a rig through impact, even if the camera passes other soldiers mid-swoop.
        const priority = g.pinned || (g.down === Infinity && !fall) || !!fall?.ragdoll;
        return { g, d, priority };
      })
      .filter(({ g, d }) => d < CREW_REACH && npcs.grounded(g) && this.falls.get(g) !== null)
      .sort((a, b) => Number(b.priority) - Number(a.priority) || a.d - b.d).map(x => x.g);
    const rigged = this.ready ? nearby.slice(0, BODIES) : [];
    // A fall that has left the loaded city can no longer collide with its walls.
    for (const b of this.bodies) if (b.who && !rigged.includes(b.who)) this.release(b);
    for (const g of rigged) {
      const current = this.bodies.find(b => b.who === g);
      const b = current ?? this.bodies.find(b => !b.who)!;
      const dead = g.down === Infinity;
      if (!current) {
        b.who = g;
        b.aim = b.pitch = b.walk = b.run = b.step = 0;
        b.yaw = facingYaw(g);
      }
      b.root.visible = true;
      b.rifle.visible = !dead && !!this.kit && g.kind === 'rifle';
      b.launcher.visible = !dead && !!this.kit && g.kind === 'rocket';
      if (b.pistol) b.pistol.visible = !dead;
      if (!dead) {
        this.animate(b, g, npcs, dt);
        continue;
      }
      let fall = this.falls.get(g);
      if (!fall) {
        // Usually the pinned robot is already on screen. A newly assigned rig needs a pose first.
        if (!current) this.animate(b, { ...g, down: 0 }, npcs, 0);
        const prop = b.pistol ?? (g.kind === 'rocket' ? b.launcher : b.rifle);
        fall = new GunnerFall(npcs.world, b.root, b.skeleton, g.yaw, prop, g.launch, g.blow);
        this.falls.set(g, fall);
      }
      fall.draw(b.root, b.skeleton, alpha, dt);
      if (fall.position.y < (npcs.world.bottom ?? -Infinity)) {
        fall.hide();
        this.falls.set(g, null);
        b.root.visible = false;
      } else if (fall.ragdoll) this.ragdolls.push(fall.ragdoll);
    }
    return { nearby, riggedCount: rigged.length };
  }

  private animate(b: Body, g: Gunner, npcs: Gunners, dt: number) {
    const k = 1 - Math.exp(-dt * 10);
    b.walk += ((g.speed > 0.1 && g.speed < 3 ? 1 : 0) - b.walk) * k;
    b.run += ((g.speed >= 3 ? 1 : 0) - b.run) * k;
    const ready = g.sees ? (g.burst > 0 ? 1 : smooth(g.aim * 2.5)) : 0;
    b.aim += (ready - b.aim) * (1 - Math.exp(-dt * 10));
    const m = npcs.muzzle(g), dy = g.at[1] - m[1], dh = Math.hypot(g.at[0] - m[0], g.at[2] - m[2]);
    b.pitch += (Math.atan2(dy, Math.max(dh, 1)) - b.pitch) * (1 - Math.exp(-dt * 6));
    b.root.position.set(...g.pos);
    const backing = backingUp(g);
    const yaw = facingYaw(g);
    b.yaw += Math.atan2(Math.sin(yaw - b.yaw), Math.cos(yaw - b.yaw)) * (1 - Math.exp(-dt * 12));
    // A reused rig can retain half-turns on X and Z from the fall's quaternion.
    b.root.rotation.set(0, b.yaw, 0);
    const impact = g.knockback;
    if (impact) {
      // Rise with the first impulse. On a knockdown the fall clip lands
      // before the slide stops. The stagger finishes over planted feet.
      const u = Math.min(1, impact.elapsed / (impact.time * (g.down ? 0.78 : 0.88)));
      b.root.position.y += 4 * impact.peak * u * (1 - u);
      const snap = Math.min(1, impact.elapsed / 0.16);
      b.root.rotateX(-0.22 * Math.sin(Math.PI * snap) * (1 - snap));
    }
    if (this.kit) return this.soldier(b, g, dt, backing);
    const up = Math.max(0, Math.min(1, b.pitch / 0.9)), down = Math.max(0, Math.min(1, -b.pitch / 0.9));
    const kick = g.since < this.lasts.shoot ? 1 : 0;
    const loading = kick ? 0 : smooth(1 - (g.since - this.lasts.shoot - this.lasts.reload + 0.25) / 0.25) * (g.since < this.lasts.shoot + this.lasts.reload ? 1 : 0);
    const still = Math.max(0, 1 - b.walk - b.run);
    const aimed = Math.max(0, b.aim * (1 - kick) * (1 - loading));
    const w: Record<Move, number> = { shoot: kick * still, reload: loading * still, aim: aimed * (1 - up - down) * still, aimUp: aimed * up * still, aimDown: aimed * down * still, idle: 0, walk: b.walk, run: b.run };
    w.idle = Math.max(0, 1 - kick - loading - aimed) * still;
    // (Each stride as long as the ground it covers.)
    b.act.walk.timeScale = backing ? -1 : 1; b.act.run.timeScale = 1;
    for (const k of Object.keys(w) as Move[]) b.act[k].setEffectiveWeight(w[k]);
    b.act.shoot.time = Math.min(g.since, this.lasts.shoot);
    b.act.reload.time = Math.max(0, Math.min(g.since - this.lasts.shoot, this.lasts.reload));
    b.act.shoot.paused = true; b.act.reload.paused = true;
    b.mixer.update(dt);
  }

  /** Blend the soldier clips over a shared walk/run cycle. */
  private soldier(b: Body, g: Gunner, dt: number, backing: boolean) {
    const C = this.kit!, { J, P } = this;
    b.clock += dt;
    sampleClip(C.idle, b.clock, J, P.a);
    sampleClip(C.aim, b.clock, J, P.b);
    blendPoses(P.out, [[P.a, 1 - b.aim], [P.b, b.aim]]);
    /** A clip's pose over what's there, by w; `legs` (0-1) keeps that much of it to the legs alone. */
    const over = (clip: Clip, t: number, w: number, loop: boolean, legs = 0) => {
      if (w < 1e-3) return;
      sampleClip(clip, t, J, P.a, loop);
      if (legs < 1e-3) { blendPoses(P.b, [[P.out, 1 - w], [P.a, w]]); P.out.copy(P.b); return; }
      const o = P.out, a = P.a;
      for (let j = 0; j < J.length; j++) {
        const wj = this.legs[j] ? w : w * (1 - legs), r = j * 4, t3 = j * 3;
        const d = o.r[r] * a.r[r] + o.r[r + 1] * a.r[r + 1] + o.r[r + 2] * a.r[r + 2] + o.r[r + 3] * a.r[r + 3], sg = d < 0 ? -wj : wj;
        let l = 0;
        for (let c = 0; c < 4; c++) { o.r[r + c] = o.r[r + c] * (1 - wj) + a.r[r + c] * sg; l += o.r[r + c] ** 2; }
        l = Math.sqrt(l) || 1;
        for (let c = 0; c < 4; c++) o.r[r + c] /= l;
        for (let c = 0; c < 3; c++) o.t[t3 + c] = o.t[t3 + c] * (1 - wj) + a.t[t3 + c] * wj;
      }
    };
    // Finish each gesture within its gameplay window, including the return to the normal hold.
    const kick = g.burst > 0 ? BURST_GAP : 0.26;
    const loading = (g.since - kick) / (RELOAD - kick);
    if (g.since < kick) over(C.shoot, g.since / kick * C.shoot.duration, 1 - smooth((g.since / kick - 0.7) / 0.3), false);
    else if (g.burst === 0 && loading < 1) over(C.reload, loading * C.reload.duration, smooth(loading * 8) * smooth((1 - loading) * 6), false);

    const stride = (this.strides.walk * b.walk + this.strides.run * b.run) / Math.max(b.walk + b.run, 1e-3) * this.scale;
    b.step = (b.step + (backing ? -1 : 1) * dt * g.speed / Math.max(stride, 0.2) + 1) % 1;
    over(C.walk, b.step * C.walk.duration, b.walk, true, b.aim);
    over(C.run, b.step * C.run.duration, b.run, true, b.aim);

    const hit = smooth((REEL - g.reel) / 0.08) * smooth(g.reel / 0.18);
    if (g.reel > 0) over(C.hit, C.hit.duration * (1 - g.reel / REEL), hit, false);
    // Temporary knockdowns still get up. Use elapsed game time even if the body was out of view.
    const down = smooth((DOWN - g.down) / 0.12) * smooth(g.down / 0.25);
    if (g.down > 0) {
      const rising = C.standUp.duration / UP_PACE;
      if (g.down > rising) over(C.fall, DOWN - g.down, down, false);
      else over(C.standUp, C.standUp.duration - g.down * UP_PACE, down, false);
    }
    b.bones.forEach((bone, j) => { if (!bone) return; bone.quaternion.fromArray(P.out.r, j * 4); bone.position.fromArray(P.out.t, j * 3); });
    // The rifle's on her wherever she is: its back bent up or down to her, a share at each bone.
    const upright = (1 - hit) * (1 - down);
    const bend = -Math.max(-0.95, Math.min(0.95, b.pitch)) * b.aim * upright / b.back.length;
    if (Math.abs(bend) > 1e-3) {
      const side = new THREE.Vector3(Math.cos(b.yaw), 0, -Math.sin(b.yaw)), turn = new THREE.Quaternion().setFromAxisAngle(side, bend), above = new THREE.Quaternion();
      for (const bone of b.back) {
        bone.parent!.updateWorldMatrix(true, false);
        bone.parent!.getWorldQuaternion(above);
        bone.quaternion.premultiply(above.clone().invert().multiply(turn).multiply(above));
      }
    }
    // A slow scan with a pause at each end. The head settles forward as the arms rise.
    const scan = upright * (1 - b.aim) * (1 - b.run) * (1 - 0.6 * b.walk);
    b.head.rotateY(0.34 * Math.tanh(2.5 * Math.sin(b.clock * 1.24)) * scan);
    b.head.rotateX(0.04 * Math.sin(b.clock * 2.48) * scan);
  }
}
