/**
 * The mech drawn: Mint's Bipedal Mech Robot, cut into rigid pieces at its joints and armed by scripts/bake-mech.py
 * (public/characters/mech.glb), and posed here piece by piece. It walks on its own legs: each foot is planted
 * for six tenths of a stride and swung through for the rest, the knee solved between hip and ankle, the arms
 * swinging against the legs and the hull riding over them. It carries its rail cannon in both hands: each arm is
 * solved from shoulder to the grip its fist belongs on, so they follow the gun as it tips up to what the hull has
 * turned to and kicks back with each slug. The rack over its left shoulder jolts as a missile leaves.
 * Parts can be seen to go: the cannon and the rack come off (and the arms hang), a dead leg chars and drags,
 * with both gone it sits down on its haunches, the doors over the core fall away once nothing else works, and
 * the wreck slumps where it sat. Over each working part a small bar shows what it has left (MechHealth).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SOLDIER_LAYER } from './actorShadows';
import { ROOFTOP_PAINT, charcoalMaterial } from './charcoal';
import { BOXES, KNEEL, PARTS, PART_HP, STAGGER, STOMP, armoured, kneeling, partCentre, type Mech, type Mechs, type PartName } from './mech';
import { blocked } from './npcs';
import type { World } from './world';

const { smoothstep, lerp, clamp } = THREE.MathUtils;
/** Metres to a full stride (both feet), the share of it a foot is planted for, and how far the hips drop to walk. */
const STRIDE = 2.6, PLANTED = 0.6, CROUCH = 0.24, REACH = 420;
const X = new THREE.Vector3(1, 0, 0), [V1, V2, V3, V4, V5] = Array.from({ length: 5 }, () => new THREE.Vector3()), [Q1, Q2, Q3] = Array.from({ length: 3 }, () => new THREE.Quaternion());
const AMBER = new THREE.Color(0.9, 0.42, 0.05), RED = new THREE.Color(1.4, 0.06, 0.04), HOT = new THREE.Color(1.5, 0.5, 0.08), DIM = new THREE.Color(0.05, 0.018, 0.006);

interface Leg { thigh: THREE.Object3D; shin: THREE.Object3D; foot: THREE.Object3D; skin: THREE.Mesh[]; charred: boolean }
/** An arm: its two pieces, how each lies at rest (towards the elbow, towards the fist) and how long, and where on the cannon its fist goes. */
interface Arm { upper: THREE.Object3D; fore: THREE.Object3D; rest: THREE.Vector3; restFore: THREE.Vector3; a: number; b: number; grip: THREE.Vector3; side: number }
interface Rig {
  root: THREE.Object3D; pelvis: THREE.Object3D; hull: THREE.Object3D; legs: [Leg, Leg]; arms: [Arm, Arm];
  cannon: THREE.Object3D; barrel: THREE.Object3D; pod: THREE.Object3D; plates: THREE.Object3D; core: THREE.Mesh; visor: THREE.Mesh;
  moving: number; kneel: number; slump: number; hold: number; pop: Record<PartName, THREE.Object3D>;
}
/** The model's own measure, read off its joints: where the hips and waist stand, and how each leg hangs at rest. */
interface Frame { hip: number; waist: number; thigh: number; shin: number; upper: number; lower: number; ankle: number; ahead: number; pod: number }

export class MechsView {
  readonly group = new THREE.Group();
  private rigs = new Map<Mech, Rig>();
  private template: THREE.Object3D | null = null;
  private frame: Frame | null = null;
  private body: THREE.Material | null = null;
  private burnt: THREE.Material | null = null;
  private clock = 0;

  constructor(readonly mechs: Mechs) { this.group.name = 'Mechs'; }

  async load(url: string) {
    const { scene } = await new GLTFLoader().loadAsync(url);
    let map: THREE.Texture | null = null;
    scene.traverse(o => { if (o instanceof THREE.Mesh) map ??= (o.material as THREE.MeshStandardMaterial).map; });
    if (map) (map as THREE.Texture).anisotropy = 8;
    // One painted material for every piece, and a scorched one for a leg that's been shot out.
    const paint = (shade: number) => charcoalMaterial(new THREE.MeshLambertMaterial({ map, color: ROOFTOP_PAINT.clone().multiplyScalar(shade) }), 'metal');
    // (Less of the rooftop wash than the soldiers get: its own paint is what tells it from them.)
    this.body = paint(0.58); this.burnt = paint(0.13);
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.layers.enable(SOLDIER_LAYER);
      o.renderOrder = 1;
      if (o.name === 'core' || o.name === 'visor') return;
      o.material = this.body!;
      o.castShadow = o.receiveShadow = true;
    });
    const at = (name: string) => {
      const o = scene.getObjectByName(name);
      if (!o) throw new Error(`soar: the mech has no ${name}`);
      return o.position;
    };
    const knee = at('shinL'), ankle = at('footL'), hip = at('pelvis').y;
    this.frame = {
      hip, waist: at('hull').y, thigh: Math.hypot(knee.y, knee.z), shin: Math.hypot(ankle.y, ankle.z),
      upper: Math.atan2(knee.z, -knee.y), lower: Math.atan2(ankle.z, -ankle.y),
      ankle: hip + at('thighL').y + knee.y + ankle.y, ahead: knee.z + ankle.z, pod: at('pod').z,
    };
    this.template = scene;
  }

  private build(): Rig {
    const root = this.template!.clone(true);
    const get = (name: string) => root.getObjectByName(name)!;
    const leg = (side: string): Leg => {
      const thigh = get('thigh' + side), shin = get('shin' + side), foot = get('foot' + side);
      return { thigh, shin, foot, skin: [thigh, shin, foot] as THREE.Mesh[], charred: false };
    };
    const arm = (side: string): Arm => {
      const upper = get('arm' + side), fore = get('forearm' + side), hand = get('hand' + side).position;
      return { upper, fore, rest: fore.position.clone().normalize(), restFore: hand.clone().normalize(), a: fore.position.length(), b: hand.length(),
        grip: get('grip' + side).position.clone(), side: side === 'L' ? 1 : -1 };
    };
    const core = get('core') as THREE.Mesh, visor = get('visor') as THREE.Mesh;
    core.material = new THREE.MeshBasicMaterial({ color: DIM });
    visor.material = new THREE.MeshBasicMaterial({ color: AMBER });
    const legs: [Leg, Leg] = [leg('L'), leg('R')], cannon = get('cannon'), pod = get('pod');
    this.group.add(root);
    return { root, pelvis: get('pelvis'), hull: get('hull'), legs, arms: [arm('L'), arm('R')], cannon, barrel: get('barrel'), pod, plates: get('plates'), core, visor,
      moving: 0, kneel: 0, slump: 0, hold: 1, pop: { cannon, pod, legL: legs[0].thigh, legR: legs[1].thigh, core } };
  }

  /**
   * Put an ankle where it's wanted, `ahead` of the hip and `down` from it: the knee is solved between them and
   * points forwards, and the foot is turned back level (plus `toe`, to tip it).
   */
  private pose(leg: Leg, ahead: number, down: number, toe: number) {
    const f = this.frame!;
    const d = clamp(Math.hypot(ahead, down), Math.abs(f.thigh - f.shin) + 0.02, f.thigh + f.shin - 0.005);
    const to = Math.atan2(ahead, down), bend = Math.acos(clamp((f.thigh * f.thigh + d * d - f.shin * f.shin) / (2 * f.thigh * d), -1, 1));
    const upper = to + bend;
    const lower = Math.atan2(d * Math.sin(to) - f.thigh * Math.sin(upper), d * Math.cos(to) - f.thigh * Math.cos(upper));
    leg.thigh.rotation.x = -(upper - f.upper);
    leg.shin.rotation.x = -((lower - upper) - (f.lower - f.upper));
    leg.foot.rotation.x = lower - f.lower + toe;
  }

  /**
   * Put a fist on its grip: the elbow goes where the two lengths meet, out to the side and back, and each piece
   * is turned the least it takes to lie along its half. `weight` blends it in over however the arm was hanging.
   */
  private grasp(arm: Arm, grip: THREE.Vector3, weight: number) {
    const to = V1.copy(grip).sub(arm.upper.position), far = to.length();
    const d = clamp(far, Math.abs(arm.a - arm.b) + 0.02, arm.a + arm.b - 0.01);
    to.divideScalar(far || 1);
    const along = (arm.a * arm.a - arm.b * arm.b + d * d) / (2 * d), out = Math.sqrt(Math.max(0, arm.a * arm.a - along * along));
    const pole = V2.set(arm.side * 0.9, -0.3, -0.45);
    pole.addScaledVector(to, -pole.dot(to)).normalize();
    const elbow = V3.copy(to).multiplyScalar(along).addScaledVector(pole, out);
    const hand = V4.copy(to).multiplyScalar(d).sub(elbow).normalize();
    Q1.setFromUnitVectors(arm.rest, elbow.normalize());
    Q2.setFromUnitVectors(arm.restFore, hand).premultiply(Q3.copy(Q1).invert());
    arm.upper.quaternion.slerp(Q1, weight);
    arm.fore.quaternion.slerp(Q2, weight);
  }

  update(eye: THREE.Vector3, dt: number) {
    this.clock += dt;
    if (!this.template) return;
    for (const m of this.mechs.mechs) {
      let rig = this.rigs.get(m);
      const near = m.placed && Math.hypot(m.pos[0] - eye.x, m.pos[1] - eye.y, m.pos[2] - eye.z) < REACH;
      if (!near) { if (rig) rig.root.visible = false; continue; }
      if (!rig) this.rigs.set(m, rig = this.build());
      this.draw(m, rig, dt);
    }
  }

  private draw(m: Mech, rig: Rig, dt: number) {
    const f = this.frame!, ease = 1 - Math.exp(-8 * dt), { parts } = m;
    rig.root.visible = true;
    rig.moving += ((m.moving ? 1 : 0) - rig.moving) * ease;
    rig.kneel += ((kneeling(m) || m.down ? 1 : 0) - rig.kneel) * (1 - Math.exp(-5 * dt));
    rig.slump += ((m.down ? 1 : 0) - rig.slump) * (1 - Math.exp(-3 * dt));
    const reel = m.stagger > 0 ? Math.sin(Math.PI * (1 - m.stagger / STAGGER)) : 0;
    const phase = (m.walked / STRIDE) % 1, turn = 2 * Math.PI * phase;
    const stomp = m.stomp === null ? 0 : smoothstep(m.stomp, 0, STOMP.windup * 0.8) * (1 - smoothstep(m.stomp, STOMP.windup - 0.07, STOMP.windup));
    const breath = Math.sin(this.clock * 1.3) * (1 - rig.slump);
    // The hips: down a little to walk, a bob with each footfall, right down once both legs are out.
    const bob = 0.07 * Math.abs(Math.sin(turn)) * rig.moving;
    const sink = lerp(CROUCH * Math.max(rig.moving, 0.6 * stomp), KNEEL, rig.kneel) + bob - 0.012 * breath;
    // A dead leg drags: everything above leans over it.
    const lean = ((parts.legL.hp ? 0 : 0.07) - (parts.legR.hp ? 0 : 0.07)) * (1 - rig.kneel);
    rig.root.position.set(m.pos[0], m.pos[1], m.pos[2]);
    rig.root.rotation.set(0, m.yaw, 0);
    rig.pelvis.position.y = f.hip - sink;
    rig.pelvis.rotation.set(0.05 * rig.moving + 0.25 * rig.kneel, 0, lean + 0.025 * Math.sin(turn) * rig.moving);
    // The foot that comes down on her: the left, or the right if the left is out.
    const stamper = parts.legL.hp > 0 ? 0 : 1;
    rig.legs.forEach((leg, i) => {
      const alive = parts[i ? 'legR' : 'legL'].hp > 0, p = (phase + i * 0.5) % 1;
      const swing = clamp((p - PLANTED) / (1 - PLANTED), 0, 1), walk = alive ? rig.moving : 0;
      // Planted, the foot passes back under the hip at the pace of the ground. Then it's lifted and swung through.
      let ahead = lerp(f.ahead, 0.2, Math.max(walk, rig.kneel * 0.4)) + walk * STRIDE * PLANTED / 2 * (p < PLANTED ? 1 - 2 * p / PLANTED : 2 * smoothstep(swing, 0, 1) - 1);
      let lift = walk * 0.42 * Math.sin(Math.PI * swing) ** 2, toe = walk * 0.3 * Math.sin(2 * Math.PI * swing) * (swing > 0 ? 1 : 0);
      if (i === stamper && alive) { lift += 1.15 * stomp; ahead += 0.45 * stomp; toe -= 0.35 * stomp; }
      // (The pelvis is tipped forward a little; take that back out of the legs so the feet stay under it.)
      this.pose(leg, ahead, f.hip - sink - f.ankle - lift, toe);
      leg.thigh.rotation.x -= rig.pelvis.rotation.x;
      if (leg.charred !== !alive) { leg.charred = !alive; for (const mesh of leg.skin) mesh.material = alive ? this.body! : this.burnt!; }
    });
    rig.hull.position.set(0, f.waist - sink - 0.3 * rig.slump, 0.3 * rig.slump + 0.06 * rig.moving);
    rig.hull.rotation.set(
      0.12 * reel + 0.42 * rig.slump - 0.1 * stomp + 0.04 * rig.moving + 0.012 * breath,
      m.aim - m.yaw,
      lean + 0.1 * reel * Math.sin(this.clock * 31) + 0.1 * rig.slump - 0.03 * Math.sin(turn) * rig.moving);
    const live = 1 - rig.slump;
    rig.cannon.visible = parts.cannon.hp > 0;
    rig.cannon.rotation.x = -m.pitch * live + 0.5 * rig.slump;
    const since = m.cannon.since, kick = smoothstep(since, 0, 0.02) * (1 - smoothstep(since, 0.02, 0.16));
    rig.barrel.position.z = -0.3 * kick;
    rig.pod.visible = parts.pod.hp > 0;
    rig.pod.rotation.x = -0.5 * m.pitch * live;
    rig.pod.position.z = f.pod - 0.14 * (1 - smoothstep(m.pod.since, 0, 0.3));
    // The arms: on the cannon while there's one to carry. Without it they swing against the legs, hang forward
    // off a wreck, and are thrown up when it reels.
    rig.hold += ((parts.cannon.hp > 0 ? 1 : 0) - rig.hold) * (1 - Math.exp(-6 * dt));
    rig.arms.forEach((arm, i) => {
      const swing = Math.sin(turn + i * Math.PI) * rig.moving;
      arm.upper.rotation.set(0.32 * swing - 0.5 * reel + 0.45 * rig.slump + 0.03 * breath - 0.2 * stomp, 0, (i ? -1 : 1) * (0.25 * reel + 0.04 * breath));
      arm.fore.rotation.set(-0.25 * rig.moving - 0.2 * Math.max(0, swing) - 0.5 * reel, 0, 0);
      if (rig.hold < 0.002) return;
      // (Where its grip is now, in the hull's frame: on the cannon, tipped with it.)
      const grip = V5.copy(arm.grip).applyAxisAngle(X, rig.cannon.rotation.x).add(rig.cannon.position);
      this.grasp(arm, grip, rig.hold);
    });
    // The doors over the core fall away once nothing else works, and the core burns brighter the nearer its end.
    const open = !armoured(m);
    rig.plates.visible = !open;
    const coreMat = rig.core.material as THREE.MeshBasicMaterial, visorMat = rig.visor.material as THREE.MeshBasicMaterial;
    if (m.down) { coreMat.color.copy(DIM).multiplyScalar(0.3); visorMat.color.setScalar(0.02); }
    else {
      const pulse = 0.75 + 0.25 * Math.sin(this.clock * (open ? 9 : 2.2));
      coreMat.color.copy(open ? HOT : DIM).multiplyScalar(open ? pulse * lerp(1.5, 0.8, parts.core.hp / PART_HP.core) : 1 + pulse);
      visorMat.color.copy(m.hostile ? RED : AMBER).multiplyScalar(m.hostile ? 0.8 + 0.2 * pulse : 0.6);
    }
    rig.core.rotation.y = this.clock * (open ? 2.4 : 0.5);
    // A part that's just been hit jumps.
    for (const part of PARTS) rig.pop[part].scale.setScalar(1 + 0.06 * (1 - smoothstep(parts[part].struck, 0, 0.14)));
  }
}

const LABEL: Record<PartName, string> = { cannon: 'Cannon', pod: 'Missile pod', legL: 'Left leg', legR: 'Right leg', core: 'Core' };
export const partLabel = (part: PartName) => LABEL[part];

/** A bar over each part still working, of what it has left. The core's is locked until the rest are gone. */
export class MechHealth {
  private layer = document.createElement('div');
  private bars: HTMLDivElement[] = [];
  private visible = 0;
  private point = new THREE.Vector3();

  constructor(into: HTMLElement, private world: World) {
    this.layer.id = 'mech-health';
    into.append(this.layer);
  }

  private create() {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-valuemin', '0');
    this.layer.append(bar);
    this.bars.push(bar);
    return bar;
  }

  update(mechs: Mechs, camera: THREE.Camera) {
    const eye = camera.position.toArray();
    let count = 0;
    for (const m of mechs.mechs) {
      if (!mechs.active(m) || Math.hypot(m.pos[0] - eye[0], m.pos[1] - eye[1], m.pos[2] - eye[2]) > 110) continue;
      if (blocked(this.world, eye, [m.pos[0], m.pos[1] + 4.2 - (kneeling(m) ? KNEEL : 0), m.pos[2]])) continue;
      const locked = armoured(m);
      for (const part of PARTS) {
        const hp = m.parts[part].hp, max = PART_HP[part];
        if (!hp) continue;
        const c = partCentre(m, part), p = this.point.set(c[0], c[1] + BOXES[part].half[1] * (part === 'core' ? 0.2 : 1), c[2]);
        const distance = p.distanceTo(camera.position);
        p.project(camera);
        if (Math.abs(p.z) > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) continue;
        const bar = this.bars[count] ?? this.create();
        if (count >= this.visible) bar.hidden = false;
        count++;
        if (bar.dataset.part !== part) {
          bar.dataset.part = part;
          bar.setAttribute('aria-label', `Mech ${LABEL[part].toLowerCase()}`);
          bar.setAttribute('aria-valuemax', String(max));
          bar.replaceChildren(...Array.from({ length: max }, () => document.createElement('i')));
          bar.style.width = `${max * 11}px`;
        }
        bar.classList.toggle('locked', part === 'core' && locked);
        bar.style.left = `${50 * (1 + p.x)}%`;
        bar.style.top = `${50 * (1 - p.y)}%`;
        bar.style.scale = String(1 - 0.4 * smoothstep(distance, 10, 60));
        bar.style.opacity = String(1 - smoothstep(distance, 80, 110));
        if (bar.getAttribute('aria-valuenow') !== String(hp)) {
          bar.setAttribute('aria-valuenow', String(hp));
          for (let i = 0; i < max; i++) bar.children[i].classList.toggle('filled', i < hp);
        }
        bar.style.setProperty('--hit', String(1 - smoothstep(m.parts[part].struck, 0.06, 0.34)));
      }
    }
    for (let i = count; i < this.visible; i++) this.bars[i].hidden = true;
    this.visible = count;
  }
}
