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
import { Pose, blendPoses, sampleClip, type Clip, type Joint } from '../../monet/src/rig';
import { UAL2_BONES } from './clips';
import type { Gunner, Gunners } from './npcs';

/** How many are bodies at once, how near (m) the camera one has to be, and how tall (m) they stand. */
const BODIES = 5, NEAR = 320, HEIGHT = 1.85;
const CLIPS = { idle: 'Pistol_Idle_Loop', aim: 'Pistol_Aim_Neutral', aimUp: 'Pistol_Aim_Up', aimDown: 'Pistol_Aim_Down', shoot: 'Pistol_Shoot', reload: 'Pistol_Reload', walk: 'Walk_Loop', run: 'Jog_Fwd_Loop' } as const;
type Move = keyof typeof CLIPS;
const smooth = (x: number) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };

interface Body { root: THREE.Group; mixer: THREE.AnimationMixer; act: Record<Move, THREE.AnimationAction>; bones: (THREE.Object3D | null)[]; who: Gunner | null; aim: number; pitch: number; walk: number; run: number; clock: number; fallen: number }
/** A soldier's moves, when they're there: Kevin Iglesias's (public/animations/soldier.glb, baked from his Human Soldier Animations pack; not in the repository), laid on the mannequin by monet's retarget.ts. */
const KIT = ['idle', 'aim', 'shoot', 'reload', 'walk', 'run', 'hit', 'death'] as const;
type KitMove = (typeof KIT)[number];

export class GunnerBodies {
  readonly group = new THREE.Group();
  ready = false;
  private bodies: Body[] = [];
  private lasts = { shoot: 0.6, reload: 1.6 };
  private kit: Record<KitMove, Clip> | null = null;
  private J: Joint[] = [];
  private P!: { a: Pose; b: Pose; out: Pose };

  async load(url: string, kitUrl?: string) {
    const gltf = await new GLTFLoader().loadAsync(url);
    // The soldier's moves, if they're there: the mannequin read as monet reads a character (its bones under monet's
    // names), and the clips retargeted onto it. Without them it plays its own pistol clips.
    if (kitUrl) {
      try {
        const [rig, source] = await Promise.all([loadGltf(url, { images: false }), loadGltf(kitUrl, { travels: ['death'] })]);
        const monet = new Map(Object.entries(UAL2_BONES).map(([ours, theirs]) => [theirs, ours]));
        const named = { ...rig, joints: rig.joints.map((j) => ({ ...j, name: monet.get(j.name) ?? j.name })) };
        const clips = retargetClips(source, named, KIT.map((n) => ({ name: n, from: n, once: n === 'shoot' || n === 'reload' || n === 'hit' || n === 'death' })), IGLESIAS_BONES, 0);
        if (clips && clips.length === KIT.length) {
          this.kit = Object.fromEntries(clips.map((c) => [c.name, c])) as Record<KitMove, Clip>;
          this.J = rig.joints;
          const n = rig.joints.length;
          this.P = { a: new Pose(n), b: new Pose(n), out: new Pose(n) };
          this.lasts = { shoot: this.kit.shoot.duration, reload: this.kit.reload.duration };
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
        h.add(gun);
      }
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
      this.bodies.push({ root, mixer, act, bones: this.J.map((j) => byName.get(j.name) ?? null), who: null, aim: 0, pitch: 0, walk: 0, run: 0, clock: i * 0.37, fallen: 0 });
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
      .filter((x) => x.d < NEAR).sort((a, b) => a.d - b.d).slice(0, BODIES).map((x) => x.g);
    // (Each keeps its body while it's still one of them; the rest are handed out.)
    for (const b of this.bodies) if (b.who && !near.includes(b.who)) b.who = null;
    for (const g of near) if (!this.bodies.some((b) => b.who === g)) { const free = this.bodies.find((b) => !b.who); if (free) { free.who = g; free.aim = 0; } }
    for (const b of this.bodies) {
      const g = b.who;
      b.root.visible = !!g;
      if (!g) continue;
      shown.add(g);
      // Standing easy; the pistol raised as the shot charges (at her: up or down as she is); the shot; the reload.
      b.aim += ((g.sees ? smooth(g.aim * 2.5) : 0) - b.aim) * (1 - Math.exp(-dt * 8));
      const m = npcs.muzzle(g), dy = g.at[1] - m[1], dh = Math.hypot(g.at[0] - m[0], g.at[2] - m[2]);
      b.pitch += (Math.atan2(dy, Math.max(dh, 1)) - b.pitch) * (1 - Math.exp(-dt * 6));
      const up = Math.max(0, Math.min(1, b.pitch / 0.9)), down = Math.max(0, Math.min(1, -b.pitch / 0.9));
      b.root.position.set(g.pos[0], g.pos[1], g.pos[2]);
      b.root.rotation.y = g.yaw;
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
    const over = (clip: Clip, t: number, w: number, loop: boolean) => {
      if (w < 1e-3) return;
      sampleClip(clip, t, J, P.a, loop);
      blendPoses(P.b, [[P.out, 1 - w], [P.a, w]]);
      P.out.copy(P.b);
    };
    // (The shot's kick, each bolt of a burst; the reload after the last.)
    if (g.since < C.shoot.duration) over(C.shoot, g.since, 1 - smooth((g.since - C.shoot.duration + 0.15) / 0.15), false);
    else if (g.burst === 0 && g.since < C.shoot.duration + C.reload.duration) over(C.reload, g.since - C.shoot.duration, smooth((g.since - C.shoot.duration) / 0.15) * (1 - smooth((g.since - C.shoot.duration - C.reload.duration + 0.25) / 0.25)), false);
    over(C.walk, b.clock, b.walk, true);
    over(C.run, b.clock, b.run, true);
    // Struck: the flinch; and down, the fall, lying where it ends.
    if (g.reel > 0) over(C.hit, C.hit.duration * (1 - g.reel / 0.7), Math.min(1, g.reel * 6), false);
    b.fallen = g.down > 0 ? b.fallen + dt : 0;
    if (g.down > 0) over(C.death, Math.min(b.fallen, C.death.duration), Math.min(1, b.fallen * 10) * Math.min(1, g.down * 2), false);
    b.bones.forEach((bone, j) => { if (!bone) return; bone.quaternion.fromArray(P.out.r, j * 4); bone.position.fromArray(P.out.t, j * 3); });
  }
}
