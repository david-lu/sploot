import * as THREE from 'three';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial } from './charcoal';
import type { Flyer } from './flight';
import { hoistAngle } from './mounting';
import { RIDER_Z, RIDER_DROP, TAIL_KICK, TAIL_SWEEP, tailSway } from './walrus';
import { setWalrusDetail } from './walrusDetail';
import { foreRoot, headPivot, rearRoot, span, spread, walrusGeometry } from './walrusGeometry';

const { sin, cos, PI } = Math;
const { smoothstep } = THREE.MathUtils;

export class WalrusView extends THREE.Group {
  fullDetail = false;
  private readonly scratch = new THREE.Vector3();
  private readonly body: THREE.SkinnedMesh;
  private readonly caster: THREE.SkinnedMesh;
  private readonly head = new THREE.Bone();
  private readonly fins: THREE.Bone[] = [];

  constructor() {
    super();
    this.name = 'Sky walrus';
    this.visible = false;
    const spine = new THREE.Bone();
    this.add(spine);
    spine.add(this.head);
    this.head.position.set(0, headPivot.y + RIDER_DROP, headPivot.z - RIDER_Z);
    const bones = [spine, this.head];
    for (const side of [-1, 1]) for (const hind of [false, true]) {
      const root = hind ? rearRoot : foreRoot;
      const arm = new THREE.Bone(), wrist = new THREE.Bone();
      arm.position.set(side * root.x, root.y + RIDER_DROP, root.z - RIDER_Z);
      arm.rotation.set(0, -side * spread(hind), 0, 'YXZ');
      wrist.position.z = -.49 * span(hind);
      this.add(arm);
      arm.add(wrist);
      this.fins.push(arm);
      bones.push(arm, wrist);
    }
    // Bind the shoulder and heel joints with the webs already spread.
    this.updateMatrixWorld();
    const mat = charcoalMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), { kind: 'walrus' });
    const body = this.body = new THREE.SkinnedMesh(walrusGeometry(), mat);
    this.add(body);
    body.bind(new THREE.Skeleton(bones));
    body.receiveShadow = true;
    body.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -.9, -RIDER_Z), 3.1);
    // The visible surface and the back faces used in the shadow atlas
    // share every joint, blink and stroke.
    const depth = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.BackSide });
    depth.allowOverride = false;
    const caster = this.caster = new THREE.SkinnedMesh(body.geometry, depth);
    caster.layers.set(SOLDIER_LAYER);
    caster.morphTargetInfluences = body.morphTargetInfluences;
    caster.boundingSphere = body.boundingSphere;
    caster.bind(body.skeleton, body.bindMatrix);
    body.add(caster);
  }

  async loadDetail(url: string) {
    // The full procedural mesh is already usable if this optional bake is missing.
    let data: ArrayBuffer;
    try {
      const response = await fetch(url);
      if (!response.ok) return;
      data = await response.arrayBuffer();
    } catch { return; }
    setWalrusDetail(this.body, this.caster, data, () => this.fullDetail);
  }

  update(f: Flyer) {
    const w = f.walrus;
    this.visible = !!w;
    if (!w) return;
    const t = w.beat, effort = w.effort, brake = w.braking, steer = w.steer;
    const climb = Math.max(0, w.trim), dive = Math.max(0, -w.trim);
    const tuck = dive * (1 - brake), direction = 1 - 2 * w.reverse;
    this.position.set(...w.seat).lerp(this.scratch.fromArray(w.previous), 1 - f.renderAlpha);
    this.position.y += w.heave;
    this.rotation.set(w.nod, w.yaw, w.bank, 'YXZ');
    // The wave starts at the shoulders. The hips follow, then the heels
    // and finally the soft webbing. Keep the seat still in this frame.
    const { sweep, kick } = w;
    const weights = this.body.morphTargetInfluences!;
    weights[0] = sweep;
    weights[1] = kick;
    weights[2] = (1 - 0.65 * effort) * sin(w.age * 2.18) + w.dip * 4;
    // Rotate around the crown under the palms. Let the shoulders carry
    // the roll with a rider, and counter-roll the head when swimming free.
    const ridden = f.mode === 'mounted' ? w.follow : 0;
    const idle = (1 - effort) * (1 - 0.78 * ridden);
    this.head.rotation.set(-0.049 * sin(t + 0.6) + 0.077 * idle * cos(1.4 * w.age) - w.dip * 0.7
      - 0.21 * w.trim - 0.16 * w.pitch - 0.1 * brake,
      (0.28 - 0.11 * ridden) * steer + 0.18 * idle * sin(1.27 * w.age),
      0.046 * sin(t * 0.5) * idle - w.bank * (0.38 - 0.355 * ridden + 0.45 * w.brace), 'YXZ');
    const open = smoothstep(Math.abs(w.age % 4.8 - 3.2), 0.01, 0.135);
    weights[3] = 1 - open * (1 - THREE.MathUtils.clamp(w.dip * 3, 0, 1));
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, fore = this.fins[i * 2], rear = this.fins[i * 2 + 1];
      // Quicker power stroke, slower recovery. Open both flippers to
      // brake, or just the inside one to bank into a tight corner.
      const inside = steer * s;
      const beat = t - 0.31 * cos(t) + s * 0.15 + inside * 0.46;
      const pull = (0.22 + 0.39 * effort) * (1 - 0.54 * brake) * (1 - 0.64 * tuck) * (1 - 0.32 * inside);
      // Spread the free paddle to steady the roll, then push down as
      // the rider settles. The folded or lifting paddle overrides this.
      const fan = 0.94 + pull * cos(beat) + 0.54 * brake + 0.39 * inside + 0.28 * climb - 0.51 * tuck + 0.23 * w.brace;
      const scoop = direction * pull * sin(beat) + 1.4 * w.dip;
      fore.rotation.set(-0.19 - scoop - 0.36 * inside + 0.38 * climb - 0.27 * tuck,
        -s * THREE.MathUtils.clamp(fan, 0.24, 1.95),
        s * (0.19 + direction * pull * sin(beat - 0.5) + 0.5 * brake - 0.41 * w.trim), 'YXZ');
      let foreCurl = (0.34 + 0.65 * effort) * direction * cos(beat - 0.5) + 0.25 * inside;
      rear.position.x = s * rearRoot.x + TAIL_SWEEP * sweep * tailSway(rearRoot.z);
      rear.position.y = RIDER_DROP + rearRoot.y + TAIL_KICK * kick * tailSway(rearRoot.z);
      rear.rotation.set(0.09 + (0.19 + 0.32 * effort) * sin(2 * t - 2.5 + s * 0.36) - 0.49 * w.pitch,
        -0.51 * sweep - s * (0.46 + 0.19 * cos(2 * t - 1.4) + 0.29 * brake - 0.19 * tuck),
        s * 0.24 + 0.3 * sweep + 0.52 * w.rudder, 'YXZ');
      let rearCurl = (0.3 + 0.46 * effort) * sin(2 * t - 3.8) - 0.37 * w.pitch;
      // Pivot at the shoulder, roll the broad face alongside the ribs
      // and curl the webbing around the belly. Keep the root fixed.
      const fold = smoothstep(s * w.foreFold, 0, 1);
      if (fold) {
        fore.rotation.x += (-0.22 - fore.rotation.x) * fold;
        fore.rotation.y += (-s * 0.5 - fore.rotation.y) * fold;
        fore.rotation.z += (s * 1.52 - fore.rotation.z) * fold;
        foreCurl = THREE.MathUtils.lerp(foreCurl, 0.88, fold);
      }
      const e = w.entry;
      if (e?.kind === 'under' && e.side === s) {
        // Offer the edge, then flatten the web to support her knee.
        const lift = smoothstep(e.phase, e.start, e.start + 0.12) * (1 - smoothstep(e.phase, 0.775, 0.96));
        fore.rotation.x += (hoistAngle(e.phase) - fore.rotation.x) * lift;
        fore.rotation.y += (-s * PI / 2 - fore.rotation.y) * lift;
        fore.rotation.z *= 1 - lift;
        foreCurl *= 1 - lift;
      }
      if (e?.kind === 'rear' || w.tailFold) {
        // Open a gap for the legs. On the way up, lift the webbing
        // under her shin. On the way down, fan it clear of her heels.
        const climbing = e?.kind === 'rear';
        const dip = climbing ? smoothstep(e.phase, e.start, e.start + 0.12) * (1 - smoothstep(e.phase, 0.54, 0.8))
          : smoothstep(w.tailFold, 0, 1);
        const lift = climbing ? smoothstep(e.phase, 0.28, 0.47) : 0;
        rear.rotation.x += ((climbing ? -1.06 + 0.83 * lift : -0.67) - rear.rotation.x) * dip;
        rear.rotation.y += (-s * (climbing ? 0.58 - 0.36 * lift : 1.18) - rear.rotation.y) * dip;
        rear.rotation.z *= 1 - dip;
        rearCurl *= 1 - dip;
      }
      fore.children[0].rotation.x = .42 * foreCurl;
      rear.children[0].rotation.x = .54 * rearCurl;
    }
  }
}
