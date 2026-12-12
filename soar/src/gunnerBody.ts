/**
 * The gunners as people: the few nearest her are a rigged figure playing an
 * animator's pistol clips. The figure and the clips are both Quaternius's
 * (the mannequin and the pistol set of the Universal Animation Library,
 * CC0; public/characters/gunner.glb, cut from the pack's UAL1_Standard.glb
 * by scripts/cut-glb.py), so the clips play on the rig they were keyed on.
 * Standing easy with the pistol; raising it at her as the shot charges, up
 * or down as she's above or below; the shot's kick; reloading after;
 * walking its roof on patrol and running to get a shot. The
 * ones further off stay the plain figures of npcsView.ts: a body is only
 * worth its bones up close.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneRigged } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadGltf } from '../../monet/src/gltf';
import { IGLESIAS_BONES, retargetClips } from '../../monet/src/retarget';
import { Pose, blendPoses, sampleClip, worldMatrices, type Clip, type Joint } from '../../monet/src/rig';
import { UAL2_BONES } from './clips';
import type { Gunner, Gunners } from './npcs';

/** How many are bodies at once, how near (m) the camera one has to be, and how tall (m) they stand. */
const BODIES = 8, NEAR = 320, HEIGHT = 1.85;
const CLIPS = { idle: 'Pistol_Idle_Loop', aim: 'Pistol_Aim_Neutral', aimUp: 'Pistol_Aim_Up', aimDown: 'Pistol_Aim_Down', shoot: 'Pistol_Shoot', reload: 'Pistol_Reload', walk: 'Walk_Loop', run: 'Jog_Fwd_Loop' } as const;
type Move = keyof typeof CLIPS;
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

interface Body { root: THREE.Group; mixer: THREE.AnimationMixer; act: Record<Move, THREE.AnimationAction>; bones: (THREE.Object3D | null)[]; who: Gunner | null; aim: number; pitch: number; walk: number; run: number; clock: number; fallen: number; /** Where its step's got to (0-1 round the cycle), the way it's turned (eased), and its back's bones, hips up. */ step: number; yaw: number; back: THREE.Object3D[]; /** Its rifle, the hands that hold it, and how much it's in both (0: carried in the right). */ rifle: THREE.Mesh; /** A launcher, in place of the rifle, for one that carries one. */ launcher: THREE.Mesh; hands: (THREE.Object3D | null)[]; held: number }
/** A soldier's moves, when they're there: Kevin Iglesias's (public/animations/soldier.glb, baked from his Human Soldier Animations pack), laid on the mannequin by monet's retarget.ts. */
const KIT = ['idle', 'aim', 'shoot', 'reload', 'walk', 'run', 'hit', 'fall', 'standUp'] as const;
/** How fast the stand-up plays, of the pace it was keyed at. */
const UP_PACE = 0.9;
type KitMove = (typeof KIT)[number];

export class GunnerBodies {
  readonly group = new THREE.Group();
  ready = false;
  private bodies: Body[] = [];
  private lasts = { shoot: 0.6, reload: 1.6 };
  private kit: Record<KitMove, Clip> | null = null;
  private J: Joint[] = [];
  private P!: { a: Pose; b: Pose; out: Pose };
  private legs: boolean[] = [];
  private strides = { walk: 1, run: 2 };
  private scale = 1;

  async load(url: string, kitUrl?: string) {
    const gltf = await new GLTFLoader().loadAsync(url);
    // The soldier's moves, if they're there: the mannequin read as monet reads a character (its bones under monet's
    // names), and the clips retargeted onto it. Without them it plays its own pistol clips.
    if (kitUrl) {
      try {
        const [rig, source] = await Promise.all([loadGltf(url, { images: false }), loadGltf(kitUrl, { travels: ['fall', 'standUp'] })]);
        const monet = new Map(Object.entries(UAL2_BONES).map(([ours, theirs]) => [theirs, ours]));
        const named = { ...rig, joints: rig.joints.map((j) => ({ ...j, name: monet.get(j.name) ?? j.name })) };
        const clips = retargetClips(source, named, KIT.map((n) => ({ name: n, from: n, once: n === 'shoot' || n === 'reload' || n === 'hit' || n === 'fall' || n === 'standUp' })), IGLESIAS_BONES, 0);
        if (clips && clips.length === KIT.length) {
          this.kit = Object.fromEntries(clips.map((c) => [c.name, c])) as Record<KitMove, Clip>;
          this.J = rig.joints;
          const n = rig.joints.length;
          this.P = { a: new Pose(n), b: new Pose(n), out: new Pose(n) };
          this.lasts = { shoot: this.kit.shoot.duration, reload: this.kit.reload.duration };
          // Which joints are its legs (they keep stepping under a rifle held on her), and how far a cycle of each
          // gait carries it (model units: each foot's sweep under it, there and back), so its steps keep pace with the ground.
          this.legs = rig.joints.map((j) => /pelvis|thigh|calf|foot|ball/i.test(j.name));
          const foot = rig.joints.findIndex((j) => j.name === 'foot_l'), m = new Float32Array(n * 16);
          const sweep = (c: Clip) => {
            // (Along whichever way it steps: the axis the foot moves furthest on.)
            const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            for (let k = 0; k < 24; k++) {
              worldMatrices(rig.joints, sampleClip(c, (k / 24) * c.duration, rig.joints, this.P.a), m);
              for (let x = 0; x < 3; x++) { lo[x] = Math.min(lo[x], m[foot * 16 + 12 + x]); hi[x] = Math.max(hi[x], m[foot * 16 + 12 + x]); }
            }
            return 2 * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
          };
          this.strides = { walk: sweep(this.kit.walk), run: sweep(this.kit.run) };
        }
      } catch { /* (none: its own clips, then) */ }
    }
    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const clip = (m: Move) => { const c = gltf.animations.find((a) => a.name === CLIPS[m]); if (!c) throw new Error(`soar: the gunner has no ${CLIPS[m]}`); return c; };
    if (!this.kit) this.lasts = { shoot: clip('shoot').duration, reload: clip('reload').duration };
    // Its size, from its bones as it rests (head to toe), and its colours: dark, with red at the joints.
    const where = (name: string) => { const o = model.getObjectByName(name); return o ? o.getWorldPosition(new THREE.Vector3()).y : 0; };
    const crown = where('Head') + (where('Head') - where('neck_01')) * 1.7, sole = Math.min(where('ball_l'), where('ball_r')) - 0.02;
    const scale = HEIGHT / Math.max(crown - sole, 1e-3);
    this.scale = scale;
    const paint = new Map<THREE.Material, THREE.Material>();
    for (let i = 0; i < BODIES; i++) {
      const copy = cloneRigged(model) as THREE.Group;
      copy.scale.multiplyScalar(scale);
      copy.position.y = -sole * scale;
      let hand: THREE.Object3D | null = null, knuckle: THREE.Object3D | null = null;
      copy.traverse((o) => {
        if (o.name === 'hand_r') hand = o;
        if (o.name === 'middle_01_r') knuckle = o;
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.frustumCulled = false;
        const recolour = (m: THREE.Material) => {
          if (!paint.has(m)) paint.set(m, new THREE.MeshLambertMaterial({ color: /joint/i.test(m.name) ? 0xc8321e : 0x262a33 }));
          return paint.get(m)!;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(recolour) : recolour(mesh.material);
      });
      // The pistol: in its right hand, along its fingers.
      if (hand && knuckle) {
        const h = hand as THREE.Object3D, along = (knuckle as THREE.Object3D).position.clone();
        const reach = along.length() || 1; along.normalize();
        // (A pistol; a rifle, with a soldier's moves.)
        const gun = new THREE.Mesh(new THREE.BoxGeometry(reach * 0.35, reach * 1.1, reach * (this.kit ? 7 : 2.6)), new THREE.MeshLambertMaterial({ color: 0x0e0f12 }));
        gun.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), along);
        gun.position.copy(along).multiplyScalar(reach * 1.3);
        gun.frustumCulled = false;
        if (!this.kit) h.add(gun);
      }
      // (A soldier's rifle is held in both hands, so it's placed each frame from where they are: see `soldier`.)
      const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.13, 0.8), new THREE.MeshLambertMaterial({ color: 0x0e0f12 }));
      rifle.frustumCulled = false; rifle.visible = false;
      if (this.kit) this.group.add(rifle);
      // (A launcher: a fat tube, longer than the rifle, its back end over the shoulder; olive, with a dark mouth.)
      const tube = new THREE.CylinderGeometry(0.075, 0.075, 1.05, 12, 1, true).rotateX(Math.PI / 2);
      const launcher = new THREE.Mesh(tube, new THREE.MeshLambertMaterial({ color: 0x3f4536, side: THREE.DoubleSide }));
      launcher.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.08).translate(0, -0.11, 0.05), new THREE.MeshLambertMaterial({ color: 0x0e0f12 })));
      launcher.frustumCulled = false; launcher.visible = false;
      if (this.kit) this.group.add(launcher);
      const root = new THREE.Group();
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
      const byName = new Map<string, THREE.Object3D>();
      copy.traverse((o) => { if (!byName.has(o.name)) byName.set(o.name, o); });
      this.bodies.push({ root, mixer, act, bones: this.J.map((j) => byName.get(j.name) ?? null), who: null, aim: 0, pitch: 0, walk: 0, run: 0, clock: i * 0.37, fallen: 0, step: 0, yaw: 0, back: ['spine_01', 'spine_02', 'spine_03'].map((n) => byName.get(n)).filter((o): o is THREE.Object3D => !!o), rifle, launcher, hands: [byName.get('hand_r') ?? null, byName.get('hand_l') ?? null, byName.get('middle_01_r') ?? null], held: 0 });
    }
    this.ready = true;
  }

  /** (All shown for a moment, so their shaders can be built before any is needed.) */
  reveal(on: boolean) { for (const b of this.bodies) b.root.visible = on || !!b.who; }

  /**
   * The nearest few to the camera become bodies, posed by what each is
   * doing. Returns the gunners drawn this way (not to be drawn plain too).
   */
  update(npcs: Gunners, eye: THREE.Vector3, dt: number): Set<Gunner> {
    const shown = new Set<Gunner>();
    if (!this.ready) return shown;
    const near = npcs.gunners
      .map((g) => ({ g, d: Math.hypot(g.pos[0] - eye.x, g.pos[1] - eye.y, g.pos[2] - eye.z) }))
      .filter((x) => x.d < NEAR && npcs.grounded(x.g)).sort((a, b) => a.d - b.d).slice(0, BODIES).map((x) => x.g);
    // (Each keeps its body while it's still one of them; the rest are handed out.)
    for (const b of this.bodies) if (b.who && !near.includes(b.who)) b.who = null;
    for (const g of near) if (!this.bodies.some((b) => b.who === g)) { const free = this.bodies.find((b) => !b.who); if (free) { free.who = g; free.aim = 0; free.yaw = g.yaw; } }
    for (const b of this.bodies) {
      const g = b.who;
      b.root.visible = !!g;
      b.rifle.visible = !!g && !!this.kit && g.kind !== 'rocket';
      b.launcher.visible = !!g && !!this.kit && g.kind === 'rocket';
      if (!g) continue;
      shown.add(g);
      // Standing easy; the pistol raised as the shot charges (at her: up or down as she is); the shot; the reload.
      b.aim += ((g.sees ? smooth(g.aim * 2.5) : 0) - b.aim) * (1 - Math.exp(-dt * 8));
      const m = npcs.muzzle(g), dy = g.at[1] - m[1], dh = Math.hypot(g.at[0] - m[0], g.at[2] - m[2]);
      b.pitch += (Math.atan2(dy, Math.max(dh, 1)) - b.pitch) * (1 - Math.exp(-dt * 6));
      const up = Math.max(0, Math.min(1, b.pitch / 0.9)), down = Math.max(0, Math.min(1, -b.pitch / 0.9));
      b.root.position.set(g.pos[0], g.pos[1], g.pos[2]);
      // (Turning, it comes round quickly, not all at once.)
      b.yaw += Math.atan2(Math.sin(g.yaw - b.yaw), Math.cos(g.yaw - b.yaw)) * (1 - Math.exp(-dt * 12));
      b.root.rotation.y = this.kit ? b.yaw : g.yaw;
      if (this.kit) { this.soldier(b, g, dt); continue; }
      const kick = g.since < this.lasts.shoot ? 1 : 0;
      const loading = kick ? 0 : smooth(1 - (g.since - this.lasts.shoot - this.lasts.reload + 0.25) / 0.25) * (g.since < this.lasts.shoot + this.lasts.reload ? 1 : 0);
      // (And on its feet: its walk on patrol, its run for a shot, eased in and out.)
      const k = 1 - Math.exp(-dt * 9);
      b.walk += ((g.speed > 0.1 && g.speed < 3 ? 1 : 0) - b.walk) * k;
      b.run += ((g.speed >= 3 ? 1 : 0) - b.run) * k;
      const still = Math.max(0, 1 - b.walk - b.run);
      const aimed = Math.max(0, b.aim * (1 - kick) * (1 - loading));
      const w: Record<Move, number> = { shoot: kick * still, reload: loading * still, aim: aimed * (1 - up - down) * still, aimUp: aimed * up * still, aimDown: aimed * down * still, idle: 0, walk: b.walk, run: b.run };
      w.idle = Math.max(0, 1 - kick - loading - aimed) * still;
      // (Each stride as long as the ground it covers.)
      b.act.walk.timeScale = 1; b.act.run.timeScale = 1;
      for (const k of Object.keys(w) as Move[]) b.act[k].setEffectiveWeight(w[k]);
      b.act.shoot.time = Math.min(g.since, this.lasts.shoot);
      b.act.reload.time = Math.max(0, Math.min(g.since - this.lasts.shoot, this.lasts.reload));
      b.act.shoot.paused = true; b.act.reload.paused = true;
      b.mixer.update(dt);
    }
    return shown;
  }

  /** A body posed from the soldier's moves: by what the gunner's doing, blended pose to pose. */
  private soldier(b: Body, g: Gunner, dt: number) {
    const C = this.kit!, { J, P } = this;
    b.clock += dt;
    const k = 1 - Math.exp(-dt * 9);
    b.walk += ((g.speed > 0.1 && g.speed < 3 ? 1 : 0) - b.walk) * k;
    b.run += ((g.speed >= 3 ? 1 : 0) - b.run) * k;
    b.aim += ((g.sees ? smooth(g.aim * 2.5 + (g.burst > 0 ? 1 : 0)) : 0) - b.aim) * (1 - Math.exp(-dt * 8));
    // Standing easy, or with the rifle up at her; then on its feet over that.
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
    // (The shot's kick, each bolt of a burst; the reload after the last.)
    if (g.since < C.shoot.duration) over(C.shoot, g.since, 1 - smooth((g.since - C.shoot.duration + 0.15) / 0.15), false);
    else if (g.burst === 0 && g.since < C.shoot.duration + C.reload.duration) over(C.reload, g.since - C.shoot.duration, smooth((g.since - C.shoot.duration) / 0.15) * (1 - smooth((g.since - C.shoot.duration - C.reload.duration + 0.25) / 0.25)), false);
    // Its steps keep pace with the ground it covers (no skating); and with the rifle up they're its legs' alone.
    const stride = (this.strides.walk * b.walk + this.strides.run * b.run) / Math.max(b.walk + b.run, 1e-3) * this.scale;
    b.step = (b.step + (dt * g.speed) / Math.max(stride, 0.2)) % 1;
    over(C.walk, b.step * C.walk.duration, b.walk, true, b.aim * 0.9);
    over(C.run, b.step * C.run.duration, b.run, true, b.aim * 0.9);
    // Struck: the flinch. Down: knocked onto its back, lying there, and up again as it comes round.
    if (g.reel > 0) over(C.hit, C.hit.duration * (1 - g.reel / 0.7), Math.min(1, g.reel * 6), false);
    b.fallen = g.down > 0 ? b.fallen + dt : 0;
    if (g.down > 0) {
      const rising = C.standUp.duration / UP_PACE;
      if (g.down > rising) over(C.fall, Math.min(b.fallen, C.fall.duration), Math.min(1, b.fallen * 10), false);
      else over(C.standUp, (1 - g.down / rising) * C.standUp.duration, 1, false);
    }
    b.bones.forEach((bone, j) => { if (!bone) return; bone.quaternion.fromArray(P.out.r, j * 4); bone.position.fromArray(P.out.t, j * 3); });
    // The rifle's on her wherever she is: its back bent up or down to her, a share at each bone.
    const bend = -b.pitch * b.aim * (g.down > 0 || g.reel > 0 ? 0 : 1) / Math.max(b.back.length, 1);
    if (Math.abs(bend) > 1e-3) {
      const side = new THREE.Vector3(Math.cos(b.yaw), 0, -Math.sin(b.yaw)), turn = new THREE.Quaternion().setFromAxisAngle(side, bend), above = new THREE.Quaternion();
      for (const bone of b.back) {
        bone.parent!.updateWorldMatrix(true, false);
        bone.parent!.getWorldQuaternion(above);
        bone.quaternion.premultiply(above.clone().invert().multiply(turn).multiply(above));
      }
    }
    // The rifle: carried in its right hand, along the fingers; up at her (and through the shot and the reload), in
    // both, lying from the right hand to the left.
    const [right, left, knuckle] = b.hands;
    if (right && left && knuckle) {
      const busy = g.down > 0 ? 0 : Math.max(b.aim, g.since < C.shoot.duration + C.reload.duration ? 1 : 0);
      b.held += (busy - b.held) * (1 - Math.exp(-dt * 10));
      b.root.updateMatrixWorld(true);
      const r = right.getWorldPosition(new THREE.Vector3()), l = left.getWorldPosition(new THREE.Vector3()), kn = knuckle.getWorldPosition(new THREE.Vector3());
      const carried = kn.sub(r).normalize(), both = l.sub(r).normalize();
      const along = carried.lerp(both, smooth(b.held)).normalize();
      b.rifle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), along);
      b.rifle.position.copy(r).addScaledVector(along, 0.2);
      // (The launcher the same way, but sat up on the shoulder over the right hand, and reaching back past it.)
      b.launcher.quaternion.copy(b.rifle.quaternion);
      b.launcher.position.copy(r).addScaledVector(along, 0.05).add(new THREE.Vector3(0, 0.14 * smooth(b.held), 0));
    }
  }
}
