/**
 * The spider tank drawn: the Iron Legion mech, cut into rigid pieces at its joints by scripts/bake-spider.py
 * (public/characters/spider.glb) and posed here piece by piece. All six legs are one leg, drawn six times.
 *
 * Its legs are solved, not played back. spider.ts says where each foot is and what it's standing on; here each
 * leg is turned at its hip to face its foot, the claw is stood on the face the foot is on (square to it, whatever
 * way that faces), and the two long pieces are bent between hip and ankle with the knee uppermost. So a foot on
 * a wall beside it, or over an edge, or still on the roof it's leaving, is drawn holding on there.
 *
 * Its hull rides on them. It isn't fixed to where spider.ts has its hips: it hangs between its feet on a spring
 * (lifted a little where they're high, tipped toward the higher ones, shifted over the three that are down), it
 * rocks back when the cannon fires, and it goes down onto its belly as a wreck (see WRECK_HOLD). The feet stay
 * where they are while it does: the legs are solved after the hull has moved.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial } from './charcoal';
import { blocked } from './npcs';
import { BOXES, LEGS, LEG_SWING_MAX, PARTS, PART_HP, RIDE, STAB, STAGGER, TRIPODS, leftOf, partCentre, type PartName, type Spider, type Spiders } from './spider';
import type { World } from './world';

const { smoothstep, lerp, clamp } = THREE.MathUtils;
const REACH = 420;
/** How much of its paint a burnt-out turret keeps. (The sheet is painted as it's to be seen: bake-spider.py.) */
const BURNT = 0.3;
/** How far (rad) a leg turns at the hip off where it rests, and how far its claw tips off upright to stand square on a face. */
const SPLAY = LEG_SWING_MAX, TIP = 1.9;
/** The hull on its legs: how stiffly it's sprung (rad/s) and how damped. */
const SPRING = 11, DAMP = 0.62;
/** How far the hull sinks as a wreck: onto its belly. */
const SLUMP = 0.86;
/**
 * Wrecked, it jumps with the blow, and after WRECK_HOLD seconds drops onto its belly under its own weight, down
 * WRECK_FALL seconds later, and rebounds WRECK_BOUNCE of the way. Falling (off a wall), it goes limp: its legs hang
 * out and swing, and it wobbles as it goes. Where it comes down it lands with a thud and folds up.
 */
const WRECK_HOLD = 0.1, WRECK_FALL = 0.38, WRECK_BOUNCE = 0.08;
const AMBER = new THREE.Color(0.9, 0.42, 0.05), RED = new THREE.Color(1.4, 0.06, 0.04);
const [V1, V2, V3] = Array.from({ length: 3 }, () => new THREE.Vector3()), M1 = new THREE.Matrix4();
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Leg { hip: THREE.Object3D; femur: THREE.Object3D; tibia: THREE.Object3D; foot: THREE.Object3D; rest: number; tip: number }
/** Something on a spring: where it is and how fast it's going. */
interface Sprung { at: number; vel: number }
interface Rig {
  root: THREE.Group; hull: THREE.Object3D; turret: THREE.Mesh; gun: THREE.Mesh; lamp: THREE.Mesh; legs: Leg[];
  gunRest: number; slump: number; charred: boolean;
  /** How limp it hangs as it falls (0..1), and how long since a wreck last came down (s). */
  limp: number; landed: number;
  lift: Sprung; pitch: Sprung; roll: Sprung; yaw: Sprung; sway: Sprung; surge: Sprung;
}
/** A leg's own measure, read off the model: its two long pieces and its claw, each a length and the way it lies at rest. */
interface Frame { femur: [number, number]; tibia: [number, number]; claw: [number, number] }

const sprung = (): Sprung => ({ at: 0, vel: 0 });
function spring(s: Sprung, to: number, dt: number, stiff = SPRING, damp = DAMP) {
  // (In steps short enough to stay steady however long the frame was.)
  for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 120) {
    const h = Math.min(left, 1 / 120);
    s.vel += (stiff * stiff * (to - s.at) - 2 * damp * stiff * s.vel) * h;
    s.at += s.vel * h;
  }
}

export class SpidersView {
  readonly group = new THREE.Group();
  private rigs = new Map<Spider, Rig>();
  private template: THREE.Object3D | null = null;
  private frame: Frame | null = null;
  private body: THREE.Material | null = null;
  private burnt: THREE.Material | null = null;
  private clock = 0;

  constructor(readonly spiders: Spiders) { this.group.name = 'Spider tanks'; }

  async load(url: string) {
    const { scene } = await new GLTFLoader().loadAsync(url);
    let map: THREE.Texture | null = null;
    scene.traverse(o => { if (o instanceof THREE.Mesh && o.name !== 'lamp') map ??= (o.material as THREE.MeshStandardMaterial).map; });
    if (map) (map as THREE.Texture).anisotropy = 8;
    const paint = (shade: number) => charcoalMaterial(new THREE.MeshLambertMaterial({ map, color: new THREE.Color().setScalar(shade) }), 'metal');
    this.body = paint(1); this.burnt = paint(BURNT);
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.layers.enable(SOLDIER_LAYER);
      o.renderOrder = 1;
      if (o.name === 'lamp') return;
      o.material = this.body!;
      o.castShadow = o.receiveShadow = true;
    });
    const at = (name: string) => {
      const o = scene.getObjectByName(name);
      if (!o) throw new Error(`soar: the spider tank has no ${name}`);
      return o.position;
    };
    const piece = (p: THREE.Vector3): [number, number] => [Math.hypot(p.y, p.z), Math.atan2(p.y, p.z)];
    this.frame = { femur: piece(at('tibiaLF')), tibia: piece(at('footLF')), claw: piece(at('toeLF')) };
    for (const name of ['hull', 'turret', 'gun', 'lamp', ...LEGS.map(l => 'hip' + l)]) at(name);
    this.template = scene;
  }

  private build(): Rig {
    const root = new THREE.Group(), hull = this.template!.clone(true).getObjectByName('hull')!;
    const get = (name: string) => hull.getObjectByName(name)!;
    const gun = get('gun') as THREE.Mesh, lamp = get('lamp') as THREE.Mesh;
    lamp.material = new THREE.MeshBasicMaterial({ color: AMBER });
    root.add(hull);
    root.matrixAutoUpdate = false;
    this.group.add(root);
    const legs = LEGS.map((name): Leg => {
      const hip = get('hip' + name);
      return { hip, femur: get('femur' + name), tibia: get('tibia' + name), foot: get('foot' + name), rest: 2 * Math.atan2(hip.quaternion.y, hip.quaternion.w), tip: 0 };
    });
    return { root, hull, turret: get('turret') as THREE.Mesh, gun, lamp, legs, gunRest: gun.position.z, slump: 0, charred: false, limp: 0, landed: Infinity,
      lift: sprung(), pitch: sprung(), roll: sprung(), yaw: sprung(), sway: sprung(), surge: sprung() };
  }

  private cleared = 0;

  update(eye: THREE.Vector3, dt: number) {
    this.clock += dt;
    if (!this.template) return;
    // (They've been taken away since: so is what was built of them.)
    if (this.cleared !== this.spiders.cleared) {
      this.cleared = this.spiders.cleared;
      for (const [s, rig] of this.rigs) if (!this.spiders.spiders.includes(s)) { this.group.remove(rig.root); this.rigs.delete(s); }
    }
    for (const s of this.spiders.spiders) {
      let rig = this.rigs.get(s);
      const near = s.placed && s.feet.length > 0 && Math.hypot(s.centre[0] - eye.x, s.centre[1] - eye.y, s.centre[2] - eye.z) < REACH;
      if (!near) { if (rig) rig.root.visible = false; continue; }
      if (!rig) this.rigs.set(s, rig = this.build());
      this.draw(s, rig, dt);
    }
  }

  /**
   * Put a leg's claw on a point (`toe`, in the hull's frame) with the face there facing `normal`. The leg turns at
   * the hip to face the point. In the plane that leaves (out from the hip, and up), the claw stands square on the
   * face, the ankle at its top, and the femur and tibia are bent from the hip to the ankle with the knee uppermost.
   * A point too far for that has the claw leant out toward it; one further still is reached for.
   */
  private reach(leg: Leg, toe: THREE.Vector3, normal: THREE.Vector3, dt: number) {
    const f = this.frame!, [F, fa] = f.femur, [T, ta] = f.tibia, [C, ca] = f.claw;
    const dx = toe.x - leg.hip.position.x, dz = toe.z - leg.hip.position.z, h = toe.y - leg.hip.position.y;
    const yaw = leg.rest + clamp(wrap(Math.atan2(dx, dz) - leg.rest), -SPLAY, SPLAY), sy = Math.sin(yaw), cy = Math.cos(yaw);
    const r = dx * sy + dz * cy, nr = normal.x * sy + normal.z * cy, nh = normal.y;
    // How far the face leans off the hull's own floor, seen in the leg's plane: the claw leans with it.
    const lean = Math.hypot(nr, nh) > 0.25 ? clamp(Math.atan2(nr, nh), -TIP, TIP) : 0;
    leg.tip += wrap(lean - leg.tip) * (dt > 0 ? 1 - Math.exp(-18 * dt) : 1);
    // The ankle: up the claw from its point. (At rest the claw runs `ca` from its ankle to its point.)
    const up = ca + Math.PI - leg.tip;
    let ar = r + C * Math.cos(up), ah = h + C * Math.sin(up), d = Math.hypot(ar, ah);
    const far = F + T - 0.012, near = Math.abs(F - T) + 0.04;
    if (d > far) {
      const D = Math.hypot(r, h);
      if (D >= far + C || D < 1e-3) { ar = r * far / (D || 1); ah = h * far / (D || 1); }
      else {
        // As far out as the leg goes, on the circle the claw's length from its point: of the two such places, the nearer to square.
        const x = (D * D + far * far - C * C) / (2 * D), y = Math.sqrt(Math.max(0, far * far - x * x)), ur = r / D, uh = h / D;
        const a: [number, number] = [x * ur - y * uh, x * uh + y * ur], b: [number, number] = [x * ur + y * uh, x * uh - y * ur];
        [ar, ah] = Math.hypot(a[0] - ar, a[1] - ah) < Math.hypot(b[0] - ar, b[1] - ah) ? a : b;
      }
      d = far;
    } else if (d < near) {
      const k = d > 1e-3 ? near / d : 0;
      ar = k ? ar * k : near; ah *= k; d = near;
    }
    const to = Math.atan2(ah, ar), bend = Math.acos(clamp((F * F + d * d - T * T) / (2 * F * d), -1, 1));
    const femur = to + bend, kr = F * Math.cos(femur), kh = F * Math.sin(femur);
    const tibia = Math.atan2(ah - kh, ar - kr), claw = Math.atan2(h - ah, r - ar);
    // (Each piece turns about its own x, which lowers it: so by less than it's raised, and less what the piece before it turned.)
    leg.hip.rotation.set(0, yaw, 0);
    leg.femur.rotation.set(-(femur - fa), 0, 0);
    leg.tibia.rotation.set(-wrap(tibia - ta - (femur - fa)), 0, 0);
    leg.foot.rotation.set(-wrap(claw - ca - (tibia - ta)), 0, 0);
  }

  private draw(s: Spider, rig: Rig, dt: number) {
    const { parts } = s, left = leftOf(s);
    rig.root.visible = true;
    // (Wrecked: the blow, how far down it's gone and the rebound. Got up again, it eases back.)
    const t = s.down ? s.wrecked : Infinity, down = t - WRECK_HOLD - WRECK_FALL;
    const jolt = t < 0.25 ? Math.sin(Math.PI * t / 0.25) : 0;
    const bounce = (since: number) => since > 0 && since < 1.5 ? Math.exp(-7 * since) * Math.sin(18 * since) : 0;
    if (s.down) rig.slump = clamp((t - WRECK_HOLD) / WRECK_FALL, 0, 1) ** 2 - WRECK_BOUNCE * bounce(down);
    else rig.slump += (0 - rig.slump) * (1 - Math.exp(-3.5 * dt));
    const falling = !!s.fall && s.down;
    if (rig.limp > 0.5 && !falling) rig.landed = 0; else rig.landed += dt;
    rig.limp += ((falling ? 1 : 0) - rig.limp) * (1 - Math.exp(-(falling ? 5 : 12) * dt));
    const thud = 0.16 * bounce(rig.landed), limp = rig.limp;
    const live = 1 - Math.min(1, rig.slump);
    // Its feet as its hips see them: across, over the floor it stands on, and ahead.
    const feet = s.feet.map(f => {
      const x = f.at[0] - s.centre[0], y = f.at[1] - s.centre[1], z = f.at[2] - s.centre[2];
      return [x * left[0] + y * left[1] + z * left[2], x * s.up[0] + y * s.up[1] + z * s.up[2] + RIDE, x * s.fwd[0] + y * s.fwd[1] + z * s.fwd[2]];
    });
    // The hull between them: up a little where they're high, tipped toward the higher ones, and over the ones that are down.
    let high = 0, fore = 0, side = 0, zz = 0, xx = 0;
    for (const [x, y, z] of feet) {
      const h = clamp(y, -0.6, 1.2);
      high += h / 6; fore += z * h; zz += z * z; side += x * h; xx += x * x;
    }
    const air = TRIPODS.map(t => Math.max(...t.map(i => s.feet[i].step === null ? 0 : Math.sin(Math.PI * Math.max(0, s.feet[i].step!)))));
    const stab = s.stab === null ? 0 : smoothstep(s.stab, 0, STAB.windup * 0.7) * (1 - smoothstep(s.stab, STAB.windup - 0.08, STAB.windup + 0.02));
    const struck = s.stab === null ? 0 : smoothstep(s.stab, STAB.windup - 0.06, STAB.windup + 0.03) * (1 - smoothstep(s.stab, STAB.windup + 0.1, STAB.windup + 0.45));
    // (Staggered: the blow's all there at once and dies away, with a shudder after.)
    const blown = s.stagger > 0 ? STAGGER - s.stagger : Infinity;
    const reel = blown / 0.1 * Math.exp(1 - blown / 0.1) || 0;
    const shudder = blown < STAGGER ? Math.exp(-5 * blown) * Math.sin(31 * blown) : 0;
    const kick = smoothstep(s.cannon.since, 0, 0.03) * (1 - smoothstep(s.cannon.since, 0.03, 0.5));
    const ct = Math.cos(s.turret), st = Math.sin(s.turret), breath = Math.sin(this.clock * 1.3) * live;
    // Two of the first tripod's feet are on the left. With it in the air the hull is carried over the other, to the
    // right, sags a little on the left where only one foot is under it, and is turned a little to the left by the
    // two on the right pushing back. Then the other way.
    const gait = air[0] - air[1];
    spring(rig.lift, clamp(0.3 * high, -0.12, 0.2) - 0.035 * (air[0] + air[1]) + 0.012 * breath + 0.1 * stab - 0.1 * struck, dt);
    spring(rig.pitch, clamp(-0.35 * fore / zz, -0.14, 0.14) - 0.2 * stab + 0.14 * struck - 0.05 * kick * ct + 0.1 * reel, dt);
    spring(rig.roll, clamp(0.35 * side / xx, -0.12, 0.12) - 0.024 * gait + 0.05 * kick * st + 0.09 * shudder, dt);
    spring(rig.yaw, 0.014 * gait, dt);
    spring(rig.sway, -0.05 * gait - 0.1 * kick * st, dt);
    spring(rig.surge, -0.12 * kick * ct - 0.22 * stab + 0.3 * struck, dt);
    // The frame its hips are in, and the hull hung in it.
    M1.set(
      left[0], s.up[0], s.fwd[0], s.centre[0],
      left[1], s.up[1], s.fwd[1], s.centre[1],
      left[2], s.up[2], s.fwd[2], s.centre[2],
      0, 0, 0, 1);
    rig.root.matrix.copy(M1);
    rig.root.matrixWorldNeedsUpdate = true;
    const sink = SLUMP * rig.slump;
    // (Turned about its hips, not about the ground under it: the hull's own middle is on the ground.)
    const wobble = (k: number, rate: number) => limp * k * Math.sin(s.wrecked * rate);
    const pitch = rig.pitch.at * live + 0.07 * rig.slump - 0.12 * jolt + wobble(0.22, 2.3) + 0.05 * thud;
    const roll = rig.roll.at * live + 0.09 * rig.slump + wobble(0.3, 1.7);
    rig.hull.rotation.set(pitch, rig.yaw.at * live, roll);
    V1.set(0, -RIDE, 0).applyEuler(rig.hull.rotation);
    rig.hull.position.set(V1.x + rig.sway.at * live, V1.y + rig.lift.at * live - sink + 0.12 * jolt - thud, V1.z + rig.surge.at * live);
    rig.root.updateMatrixWorld(true);
    // Its legs, to where its feet are. A wreck's are drawn in under it.
    rig.legs.forEach((leg, i) => {
      const f = s.feet[i], sign = i % 2 ? -1 : 1;
      V1.set(f.at[0], f.at[1], f.at[2]);
      V2.set(f.normal[0], f.normal[1], f.normal[2]);
      if (i < 2 && s.stab !== null) {
        // The forelegs: drawn back and up over it, then driven down ahead of it.
        const raised = smoothstep(s.stab, 0, STAB.windup * 0.75), driven = smoothstep(s.stab, STAB.windup - 0.09, STAB.windup);
        const back = smoothstep(s.stab, STAB.windup + 0.12, STAB.windup + 0.45), w = raised * (1 - back);
        const x = sign * lerp(1.0, 0.4, driven), y = lerp(1.0, -RIDE, driven), z = lerp(1.9, 2.75, driven);
        V1.lerp(V2.set(s.centre[0] + left[0] * x + s.up[0] * y + s.fwd[0] * z, s.centre[1] + left[1] * x + s.up[1] * y + s.fwd[1] * z, s.centre[2] + left[2] * x + s.up[2] * y + s.fwd[2] * z), w);
        V2.set(f.normal[0], f.normal[1], f.normal[2]).lerp(V3.set(s.up[0] - s.fwd[0] * (1 - driven), s.up[1] - s.fwd[1] * (1 - driven), s.up[2] - s.fwd[2] * (1 - driven)), w).normalize();
      }
      rig.hull.worldToLocal(V1);
      V2.transformDirection(M1.copy(rig.hull.matrixWorld).invert());
      if (rig.slump > 0.001) {
        // (Folded: the foot in beside its hip, on the ground the belly's on.)
        const out = 0.62 + 0.1 * Math.sin(i * 2.4), k = smoothstep(rig.slump, 0, 1);
        V1.lerp(V3.set(leg.hip.position.x + Math.sin(leg.rest) * out, SLUMP - 0.02, leg.hip.position.z + Math.cos(leg.rest) * out), k);
        V2.lerp(V3.set(0, 1, 0), k).normalize();
      }
      if (limp > 0.001) {
        // (Limp: out from its hip at about its height, swinging loose.)
        const out = 1.45 + 0.15 * Math.sin(this.clock * 5.3 + i * 1.9), hang = leg.hip.position.y + 0.1 + 0.3 * Math.sin(this.clock * 6.1 + i * 2.7);
        V1.lerp(V3.set(leg.hip.position.x + Math.sin(leg.rest) * out, hang, leg.hip.position.z + Math.cos(leg.rest) * out), limp);
        V2.lerp(V3.set(Math.sin(leg.rest), 1.2, Math.cos(leg.rest)).normalize(), limp).normalize();
      }
      this.reach(leg, V1, V2, dt);
    });
    // The turret to what it's laid on, the gun raised to it and thrown back as it fires. Knocked out, the gun falls
    // slack, bounces at the bottom and hangs.
    const armed = parts.turret.hp > 0, out = parts.turret.struck;
    const slack = armed ? 0 : 1 - Math.exp(-6 * out) * Math.cos(13 * out);
    rig.turret.rotation.y = s.turret;
    rig.gun.rotation.x = lerp(-s.pitch * live + 0.2 * rig.slump, 0.24, slack);
    rig.gun.position.z = rig.gunRest - 0.34 * kick;
    if (rig.charred !== !armed) {
      rig.charred = !armed;
      rig.turret.material = rig.gun.material = armed ? this.body! : this.burnt!;
    }
    // The lamp on its turret: amber on watch, red once it's after her, quick as the gun is laid, out when the turret is.
    const lamp = rig.lamp.material as THREE.MeshBasicMaterial;
    if (s.down || !armed) lamp.color.setScalar(0.02);
    else {
      const pulse = 0.75 + 0.25 * Math.sin(this.clock * (2.2 + 16 * s.cannon.aim));
      lamp.color.copy(s.hostile ? RED : AMBER).multiplyScalar(s.hostile ? 0.7 + 0.3 * pulse + 0.6 * s.cannon.aim : 0.6);
    }
    // A part that's just been hit jumps.
    rig.turret.scale.setScalar(1 + 0.07 * (1 - smoothstep(parts.turret.struck, 0, 0.14)));
    rig.hull.scale.setScalar(1 + 0.035 * (1 - smoothstep(parts.hull.struck, 0, 0.14)));
  }
}

const LABEL: Record<PartName, string> = { turret: 'Turret', hull: 'Hull' };
export const spiderPartLabel = (part: PartName) => LABEL[part];

/** A bar for each part still working, of what it has left, over the tank: the turret's over the hull's. */
export class SpiderHealth {
  private layer = document.createElement('div');
  private bars: HTMLDivElement[] = [];
  private visible = 0;
  private point = new THREE.Vector3();

  constructor(into: HTMLElement, private world: World) {
    this.layer.id = 'spider-health';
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

  update(spiders: Spiders, camera: THREE.Camera) {
    const eye = camera.position.toArray();
    let count = 0;
    for (const s of spiders.spiders) {
      if (!spiders.active(s) || Math.hypot(s.centre[0] - eye[0], s.centre[1] - eye[1], s.centre[2] - eye[2]) > 110) continue;
      // Over its turret, whichever way up it is.
      const c = partCentre(s, 'turret'), over = BOXES.turret.half[1] + 0.45;
      const top: [number, number, number] = [c[0] + s.up[0] * over, c[1] + s.up[1] * over, c[2] + s.up[2] * over];
      if (blocked(this.world, eye, top)) continue;
      const p = this.point.set(top[0], top[1], top[2]), distance = p.distanceTo(camera.position);
      p.project(camera);
      if (Math.abs(p.z) > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) continue;
      for (const part of PARTS) {
        const hp = s.parts[part].hp, max = PART_HP[part];
        if (!hp) continue;
        const bar = this.bars[count] ?? this.create();
        if (count >= this.visible) bar.hidden = false;
        count++;
        if (bar.dataset.part !== part) {
          bar.dataset.part = part;
          bar.setAttribute('aria-label', `Spider tank ${LABEL[part].toLowerCase()}`);
          bar.setAttribute('aria-valuemax', String(max));
          bar.replaceChildren(...Array.from({ length: max }, () => document.createElement('i')));
          bar.style.width = `${max * 11}px`;
        }
        bar.style.left = `${50 * (1 + p.x)}%`;
        bar.style.top = `${50 * (1 - p.y)}%`;
        bar.style.scale = String(1 - 0.4 * smoothstep(distance, 10, 60));
        bar.style.opacity = String(1 - smoothstep(distance, 80, 110));
        if (bar.getAttribute('aria-valuenow') !== String(hp)) {
          bar.setAttribute('aria-valuenow', String(hp));
          for (let i = 0; i < max; i++) bar.children[i].classList.toggle('filled', i < hp);
        }
        bar.style.setProperty('--hit', String(1 - smoothstep(s.parts[part].struck, 0.06, 0.34)));
      }
    }
    for (let i = count; i < this.visible; i++) this.bars[i].hidden = true;
    this.visible = count;
  }
}
