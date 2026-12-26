/**
 * The mech drawn: the Mechanized Sentinel, remeshed and cut into rigid pieces at its joints by scripts/retopo.py and
 * scripts/bake-mech.py (public/characters/mech.glb), and posed here piece by piece.
 *
 * It walks on its own legs. Each is a walker's: a thigh forward and down to a knee in front, a short link back
 * to a second knee, and a shin down from there. The model crouches on them, the link level and the three folded
 * close enough to run into each other and into the hull as soon as they move. Here it stands RISE taller: the
 * link is tipped down toward the back (TILT) and held at that, which opens the fold, and the ankle is solved as
 * two lengths from a hip that sits the link's length away. A foot is planted for six tenths of a stride and swung
 * through for the rest, and the hull rides over them.
 *
 * It turns on its feet. A planted foot stays where it was put while the mech comes about over it, the leg
 * splaying and the foot turning under the shin to hold its place. Once a foot is far enough off where it belongs
 * it's picked up and set down squared to the new heading, one foot and then the other, the hips rolling off
 * whichever is in the air.
 *
 * Its arms are its launchers: they tip up to what the hull has turned to, and kick as each missile leaves.
 * Parts can be seen to go: an arm's launcher comes off and what's left of the arm is charred, the lamp in its
 * head burns hot once both are gone, and the wreck slumps where it stood. Over each working part a small bar
 * shows what it has left (MechHealth).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial } from './charcoal';
import { ARMS, BOXES, PARTS, PART_HP, RISE, SLUMP, STAGGER, STOMP, armoured, partCentre, type Mech, type Mechs, type PartName } from './mech';
import { blocked } from './npcs';
import type { World } from './world';

const { smoothstep, lerp, clamp } = THREE.MathUtils;
/**
 * Metres to a full stride (both feet), the share of it a foot is planted for, how far the hips drop to walk and
 * how far they bob at each footfall, and how far behind the hips the middle of a stride falls: under the middle of
 * the hull, which sits back over its legs. (The drop is what lets the leading foot reach its mark: at this stride
 * the leg is all but straight as it lands.)
 */
const STRIDE = 2.2, PLANTED = 0.6, CROUCH = 0.1, BOB = 0.04, UNDER = -0.3, REACH = 420;
/** How far the link between a leg's two knees is tipped down toward the back (rad). Level, as modelled, the leg can't straighten. */
const TILT = 0.48;
/**
 * Turning on the spot. It walks itself round in long steps, not a shuffle: a foot stays where it was set down until
 * the mech has come TURN_SLACK (rad) round past it, then is picked up TURN_LIFT (m), swung round over TURN_STEP
 * seconds and set down as far ahead of the turn as TURN_AHEAD seconds of it (no more than TURN_SLACK), so each
 * step is a good fifth of a circle. Once it has stood still TURN_REST seconds a foot more than TURN_SQUARE (rad)
 * off is brought back under it.
 */
const TURN_SLACK = 0.36, TURN_STEP = 0.85, TURN_LIFT = 0.42, TURN_AHEAD = 0.85, TURN_REST = 0.7, TURN_SQUARE = 0.1;
/** How much brighter than its texture it's painted: the model is black, and has to read against a roof. */
const MECH_PAINT = 2.6;
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), [Q1, Q2] = Array.from({ length: 2 }, () => new THREE.Quaternion());
const AMBER = new THREE.Color(0.9, 0.42, 0.05), RED = new THREE.Color(1.4, 0.06, 0.04), HOT = new THREE.Color(1.6, 0.5, 0.08);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A leg: its pieces, the heading its foot was last set down at, and how far through a step round it is (null: planted). */
interface Leg { thigh: THREE.Object3D; link: THREE.Object3D; shin: THREE.Object3D; foot: THREE.Object3D; side: number; plant: number; from: number; step: number | null }
interface Arm { upper: THREE.Mesh; gun: THREE.Object3D; rest: number; charred: boolean }
interface Rig {
  root: THREE.Object3D; pelvis: THREE.Object3D; hull: THREE.Object3D; legs: [Leg, Leg]; arms: [Arm, Arm]; visor: THREE.Mesh;
  moving: number; slump: number; yaw: number; spin: number; /** How long (s) since it last turned. */ rested: number; pop: Record<PartName, THREE.Object3D>;
}
/**
 * The model's own measure, read off its joints: where the hips and waist stand, the two lengths of a leg and the
 * way each hangs at rest, the link between its knees, and where the ankle rests (its height, how far out from
 * the middle and how far ahead of the hip).
 */
interface Frame { hip: number; waist: number; thigh: number; shin: number; upper: number; lower: number; link: [number, number]; ankle: number; out: number; ahead: number }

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
    // One painted material for every piece, and a scorched one for an arm that's been shot out.
    const paint = (shade: number) => charcoalMaterial(new THREE.MeshLambertMaterial({ map, color: new THREE.Color().setScalar(shade) }), 'metal');
    this.body = paint(MECH_PAINT); this.burnt = paint(MECH_PAINT * 0.3);
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.layers.enable(SOLDIER_LAYER);
      o.renderOrder = 1;
      if (o.name === 'visor') return;
      o.material = this.body!;
      o.castShadow = o.receiveShadow = true;
    });
    const at = (name: string) => {
      const o = scene.getObjectByName(name);
      if (!o) throw new Error(`soar: the mech has no ${name}`);
      return o.position;
    };
    const hip = at('pelvis').y, side = at('thighL'), knee = at('linkL'), link = at('shinL'), ankle = at('footL');
    this.frame = {
      hip, waist: at('hull').y, thigh: Math.hypot(knee.y, knee.z), shin: Math.hypot(ankle.y, ankle.z),
      upper: Math.atan2(knee.z, -knee.y), lower: Math.atan2(ankle.z, -ankle.y), link: [link.y, link.z],
      ankle: hip + side.y + knee.y + link.y + ankle.y, out: side.x + knee.x + link.x + ankle.x, ahead: side.z + knee.z + link.z + ankle.z,
    };
    for (const name of ['armL', 'armR', 'gunL', 'gunR', 'visor']) at(name);
    this.template = scene;
  }

  private build(m: Mech): Rig {
    const root = this.template!.clone(true);
    const get = (name: string) => root.getObjectByName(name)!;
    const leg = (name: string, side: number): Leg => {
      const thigh = get('thigh' + name);
      thigh.rotation.order = 'ZXY';
      return { thigh, link: get('link' + name), shin: get('shin' + name), foot: get('foot' + name), side, plant: m.yaw, from: m.yaw, step: null };
    };
    const arm = (name: string): Arm => { const gun = get('gun' + name); return { upper: get('arm' + name) as THREE.Mesh, gun, rest: gun.position.z, charred: false }; };
    const visor = get('visor') as THREE.Mesh;
    visor.material = new THREE.MeshBasicMaterial({ color: AMBER });
    const arms: [Arm, Arm] = [arm('L'), arm('R')];
    this.group.add(root);
    return { root, pelvis: get('pelvis'), hull: get('hull'), legs: [leg('L', 1), leg('R', -1)], arms, visor,
      moving: 0, slump: 0, yaw: m.yaw, spin: 0, rested: 9, pop: { armL: arms[0].gun, armR: arms[1].gun, head: visor } };
  }

  /**
   * Put an ankle where it's wanted: `ahead` of the hip, `down` from it and `out` to the mech's left of where it
   * hangs. The leg swings out sideways from the hip as far as that takes, and in its own plane the two lengths are
   * solved from the hip (less the link, which is held `tilt` down toward the back) with the front knee forwards.
   * The foot is turned back level and to `yaw` off the mech's heading, plus `toe` to tip it.
   */
  private pose(leg: Leg, ahead: number, down: number, out: number, yaw: number, toe: number, tilt: number) {
    const f = this.frame!, ct = Math.cos(tilt), st = Math.sin(tilt);
    const linkDown = f.link[0] * ct + f.link[1] * st, linkAhead = f.link[1] * ct - f.link[0] * st;
    const splay = Math.atan2(out, down), z = ahead - linkAhead, y = Math.hypot(down, out) + linkDown;
    const d = clamp(Math.hypot(z, y), Math.abs(f.thigh - f.shin) + 0.02, f.thigh + f.shin - 0.005);
    const to = Math.atan2(z, y), bend = Math.acos(clamp((f.thigh * f.thigh + d * d - f.shin * f.shin) / (2 * f.thigh * d), -1, 1));
    const upper = to + bend;
    const lower = Math.atan2(d * Math.sin(to) - f.thigh * Math.sin(upper), d * Math.cos(to) - f.thigh * Math.cos(upper));
    leg.thigh.rotation.set(-(upper - f.upper), 0, splay);
    leg.link.rotation.x = upper - f.upper - tilt;
    leg.shin.rotation.x = tilt - (lower - f.lower);
    leg.foot.quaternion.setFromAxisAngle(X, lower - f.lower).multiply(Q1.setFromAxisAngle(Z, -splay)).multiply(Q2.setFromAxisAngle(Y, yaw)).multiply(Q1.setFromAxisAngle(X, toe));
  }

  private cleared = 0;

  update(eye: THREE.Vector3, dt: number) {
    this.clock += dt;
    if (!this.template) return;
    // (They've been taken away since: so is what was built of them.)
    if (this.cleared !== this.mechs.cleared) {
      this.cleared = this.mechs.cleared;
      for (const [m, rig] of this.rigs) if (!this.mechs.mechs.includes(m)) { this.group.remove(rig.root); this.rigs.delete(m); }
    }
    for (const m of this.mechs.mechs) {
      let rig = this.rigs.get(m);
      const near = m.placed && Math.hypot(m.pos[0] - eye.x, m.pos[1] - eye.y, m.pos[2] - eye.z) < REACH;
      if (!near) { if (rig) rig.root.visible = false; continue; }
      if (!rig) this.rigs.set(m, rig = this.build(m));
      this.draw(m, rig, dt);
    }
  }

  /** Its feet as it comes about: each stays where it was set down until it's too far off, then is stepped round. One at a time. */
  private shuffle(m: Mech, rig: Rig, dt: number) {
    if (dt > 0) { rig.spin += (clamp(wrap(m.yaw - rig.yaw) / dt, -2, 2) - rig.spin) * (1 - Math.exp(-6 * dt)); rig.yaw = m.yaw; }
    // (Walking, the stride puts them where they go. A wreck's stay where they were. If it was set down afresh, so are they.)
    if (rig.moving > 0.5 || rig.legs.some(leg => Math.abs(wrap(leg.plant - m.yaw)) > 1.2)) { for (const leg of rig.legs) { leg.plant = m.yaw; leg.step = null; } return; }
    if (m.down) return;
    const turning = Math.abs(rig.spin) > 0.05;
    rig.rested = turning ? 0 : rig.rested + dt;
    // Set down well ahead of the turn, so the turn comes round onto it.
    const lead = this.lead(rig);
    const stepping = rig.legs.find(leg => leg.step !== null);
    if (stepping) {
      stepping.step! += dt / TURN_STEP;
      if (stepping.step! >= 1) { stepping.plant = m.yaw + lead; stepping.step = null; }
      return;
    }
    const [a, b] = rig.legs, da = Math.abs(wrap(a.plant - m.yaw - lead)), db = Math.abs(wrap(b.plant - m.yaw - lead));
    const worst = da >= db ? a : b;
    // (Still turning: once it's a step's worth behind, counting from where the step would land. Stopped a while: squared up.)
    const behind = Math.abs(wrap(worst.plant - m.yaw));
    if ((turning ? behind > TURN_SLACK && Math.max(da, db) > TURN_SLACK : rig.rested > TURN_REST && behind > TURN_SQUARE) && m.stomp === null) { worst.step = 0; worst.from = worst.plant; }
  }

  /** How far ahead of where it faces a foot is set down as it turns (rad). */
  private lead(rig: Rig) {
    return clamp(rig.spin * TURN_AHEAD, -TURN_SLACK, TURN_SLACK);
  }

  private draw(m: Mech, rig: Rig, dt: number) {
    const f = this.frame!, ease = 1 - Math.exp(-8 * dt), { parts } = m;
    rig.root.visible = true;
    rig.moving += ((m.moving ? 1 : 0) - rig.moving) * ease;
    rig.slump += ((m.down ? 1 : 0) - rig.slump) * (1 - Math.exp(-3 * dt));
    this.shuffle(m, rig, dt);
    const reel = m.stagger > 0 ? Math.sin(Math.PI * (1 - m.stagger / STAGGER)) : 0;
    const phase = (m.walked / STRIDE) % 1, turn = 2 * Math.PI * phase;
    const stomp = m.stomp === null ? 0 : smoothstep(m.stomp, 0, STOMP.windup * 0.8) * (1 - smoothstep(m.stomp, STOMP.windup - 0.07, STOMP.windup));
    const breath = Math.sin(this.clock * 1.3) * (1 - rig.slump), still = 1 - rig.moving;
    // A foot in the air as it turns: the hips dip and roll off it.
    const lifted = rig.legs.find(leg => leg.step !== null), air = lifted ? Math.sin(Math.PI * lifted.step!) * still : 0;
    // The hips: RISE over where they were modelled to stand, down a little to walk or to bring a foot up, a bob
    // with each footfall, and right down as a wreck, on legs folded as they were made.
    const bob = BOB * Math.abs(Math.sin(turn)) * rig.moving;
    const sink = lerp(CROUCH * Math.max(rig.moving, 2 * stomp) + 0.05 * air, SLUMP * 0.75 + RISE, rig.slump) + bob - 0.012 * breath;
    const hip = f.hip + RISE - sink, tilt = TILT * (1 - rig.slump);
    rig.root.position.set(m.pos[0], m.pos[1], m.pos[2]);
    rig.root.rotation.set(0, m.yaw, 0);
    rig.pelvis.position.y = hip;
    rig.pelvis.rotation.set(0.05 * rig.moving + 0.12 * rig.slump, 0, 0.025 * Math.sin(turn) * rig.moving + (lifted ? -lifted.side * 0.03 * air : 0));
    rig.legs.forEach((leg, i) => {
      const p = (phase + i * 0.5) % 1, swing = clamp((p - PLANTED) / (1 - PLANTED), 0, 1), walk = rig.moving;
      // Planted, the foot passes back under the hips at the pace of the ground. Then it's lifted and swung through.
      let ahead = lerp(f.ahead, UNDER, walk) + walk * STRIDE * PLANTED / 2 * (p < PLANTED ? 1 - 2 * p / PLANTED : 2 * smoothstep(swing, 0, 1) - 1);
      let lift = walk * 0.42 * Math.sin(Math.PI * swing) ** 2, toe = walk * 0.3 * Math.sin(2 * Math.PI * swing) * (swing > 0 ? 1 : 0);
      // The left foot is the one that comes down on her.
      if (i === 0) { lift += 1.15 * stomp; ahead += 0.45 * stomp; toe -= 0.35 * stomp; }
      // Where it was set down, seen from where the mech faces now: round its middle by however far it has turned since.
      let off = wrap(leg.plant - m.yaw);
      if (leg.step !== null) {
        const k = smoothstep(leg.step, 0, 1);
        off = lerp(wrap(leg.from - m.yaw), this.lead(rig), k);
        lift += TURN_LIFT * Math.sin(Math.PI * leg.step) * still;
        toe += 0.12 * Math.sin(2 * Math.PI * leg.step) * still;
      }
      off *= still;
      const s = Math.sin(off), c = Math.cos(off), x = leg.side * f.out;
      // (The pelvis is tipped forward a little; take that back out of the legs so the feet stay under it.)
      this.pose(leg, -x * s + ahead * c, hip - f.ankle - lift, x * c + ahead * s - x, off, toe, tilt);
      leg.thigh.rotation.x -= rig.pelvis.rotation.x;
    });
    rig.hull.position.set(0, f.waist + RISE - sink - 0.25 * rig.slump, 0.3 * rig.slump + 0.06 * rig.moving);
    rig.hull.rotation.set(
      0.12 * reel + 0.34 * rig.slump - 0.1 * stomp + 0.04 * rig.moving + 0.012 * breath + 0.02 * air,
      m.aim - m.yaw,
      0.1 * reel * Math.sin(this.clock * 31) + 0.1 * rig.slump - 0.03 * Math.sin(turn) * rig.moving + (lifted ? -lifted.side * 0.02 * air : 0));
    // Its arms: tipped to what it's aiming at, kicked back as each missile leaves, hanging off a wreck.
    const live = 1 - rig.slump;
    rig.arms.forEach((arm, i) => {
      const name = ARMS[i], alive = parts[name].hp > 0, since = m.launchers[name].since;
      const kick = smoothstep(since, 0, 0.03) * (1 - smoothstep(since, 0.03, 0.28));
      const sway = Math.sin(turn + i * Math.PI) * rig.moving;
      arm.upper.rotation.set(0.05 * sway - 0.3 * reel + 0.03 * breath - 0.1 * stomp + (alive ? 0 : 0.35), 0, (i ? -1 : 1) * (0.14 * reel + 0.02 * breath));
      arm.gun.visible = alive;
      arm.gun.rotation.x = -m.pitch * live + 0.55 * rig.slump - 0.05 * kick;
      arm.gun.position.z = arm.rest - 0.16 * kick;
      if (arm.charred !== !alive) { arm.charred = !alive; arm.upper.material = alive ? this.body! : this.burnt!; }
    });
    // The lamp in its head: amber on watch, red once it's after her, and burning hot when there's nothing left in front of it.
    const open = !armoured(m), lamp = rig.visor.material as THREE.MeshBasicMaterial;
    if (m.down) lamp.color.setScalar(0.02);
    else {
      const pulse = 0.75 + 0.25 * Math.sin(this.clock * (open ? 9 : 2.2));
      if (open) lamp.color.copy(HOT).multiplyScalar(pulse * lerp(1.5, 0.8, parts.head.hp / PART_HP.head));
      else lamp.color.copy(m.hostile ? RED : AMBER).multiplyScalar(m.hostile ? 0.8 + 0.2 * pulse : 0.6);
    }
    // A part that's just been hit jumps.
    for (const part of PARTS) rig.pop[part].scale.setScalar(1 + (part === 'head' ? 0.35 : 0.06) * (1 - smoothstep(parts[part].struck, 0, 0.14)));
  }
}

const LABEL: Record<PartName, string> = { armL: 'Left launcher', armR: 'Right launcher', head: 'Head' };
export const partLabel = (part: PartName) => LABEL[part];

/** A bar over each part still working, of what it has left. The head's is locked until both arms are gone. */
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
      if (blocked(this.world, eye, [m.pos[0], m.pos[1] + 4.2, m.pos[2]])) continue;
      const locked = armoured(m);
      for (const part of PARTS) {
        const hp = m.parts[part].hp, max = PART_HP[part];
        if (!hp) continue;
        const c = partCentre(m, part), p = this.point.set(c[0], c[1] + BOXES[part].half[1] + (part === 'head' ? 0.35 : 0.1), c[2]);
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
        bar.classList.toggle('locked', part === 'head' && locked);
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
