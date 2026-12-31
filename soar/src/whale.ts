import * as THREE from 'three';
import { SOLDIER_LAYER } from './actorShadows';
import { charcoalMaterial } from './charcoal';
import { coarseVertices, whaleGeometry, type WhaleJoint } from './whaleGeometry';
import { SkinFloor } from './skinFloor';
import { SkinCollider } from './skinCollider';

const TAU = 2 * Math.PI;

/** A humpback, nose along +Z. The model lists the root, four joints down
 * the spine, a shoulder and outer blade for each flipper (left first),
 * then the tip of each fluke. */
function rig(joints: WhaleJoint[]) {
  const bones: THREE.Bone[] = [];
  for (const [parent, x, y, z] of joints) {
    const bone = new THREE.Bone();
    if (parent < 0) {
      bone.position.set(x, y, z);
    } else {
      // The bake gives model-space pivots. Three expects local offsets.
      const [, px, py, pz] = joints[parent];
      bone.position.set(x - px, y - py, z - pz);
      bones[parent].add(bone);
    }
    bones.push(bone);
  }
  return new THREE.Skeleton(bones);
}

const SCALE = 7.5;
const BOUNDS = 62 * SCALE;
const HEIGHT = 1964, SWELL = 24, HEAVE = 1.3;
const LAP = 256, CYCLES = 5;

// Three strokes and a long glide. Ease off both the pace and the depth
// of the stroke as the whale coasts, then gather for the next lift.
// Sample by time so a landing probe can follow the same wave in any order.
function stroke(t: number) {
  const cycle = TAU * CYCLES * t / LAP;
  const coast = (0.5 - 0.5 * Math.cos(cycle)) ** 3;
  const beat = 4 * cycle + 0.7 * Math.sin(cycle);
  return (1 - 0.9 * coast) * Math.cos(beat + 0.2 * (1 - Math.cos(beat)));
}

// Keep the pass beyond the first thermal at 1940 m. Stay nearly level
// around the far side so a rider can follow the turn without a big climb.
function swim(root: THREE.Object3D, skeleton: THREE.Skeleton, t: number) {
  t -= 8;
  // Carry speed out of the strongest strokes and shed it in the glide.
  const lap = TAU * t / LAP;
  const a = lap + 0.012 * Math.sin(CYCLES * lap);
  const s = Math.sin(a), c = Math.cos(a);
  const tangent = Math.hypot(800 * c, 600 * s);
  const pitch = Math.atan2(-SWELL * s, tangent);
  // Let the tail track inside the turn, especially at the tight ends
  // of the ellipse. Each span of the spine is 90 m long.
  const bend = 12 * SCALE * 800 * 600 / tangent ** 3;
  const roll = 0.05 * Math.sin(6 * a) + 0.025 * Math.sin(11 * a);
  const bank = 0.9 * bend + roll;
  const head = 0.052 * stroke(t);
  const heave = stroke(t - 0.75);
  root.scale.setScalar(SCALE);
  root.position.set(-800 * s, HEIGHT - SWELL * c + HEAVE * heave, 840 + 600 * c);
  root.rotation.set(pitch + head, Math.atan2(-800 * c, -600 * s), bank, 'YXZ');

  // Pitch each span in the whale's frame, then give the joints just the
  // difference. The heavy chest leads, the tail stock takes the deepest
  // stroke and the flukes trail behind it through the change of direction.
  const bones = skeleton.bones;
  const lift = stroke(t - 1.5);
  const back = 0.17 * heave;
  const waist = 0.36 * lift;
  const stock = 0.56 * stroke(t - 2.35);
  const blade = stroke(t - 3.65);
  const flukes = 0.45 * blade;
  const curl = 0.2 * (stroke(t - 4.7) - blade);
  bones[1].rotation.set(back - head, 0.2 * bend, 0);
  bones[2].rotation.set(waist - back, 0.45 * bend, 0);
  bones[3].rotation.set(stock - waist, 0.85 * bend, 0);
  bones[4].rotation.set(flukes - stock, 0.6 * bend, 0);
  bones[9].rotation.z = -curl;
  bones[10].rotation.z = curl;

  // Steer with the long pectorals. Draw the inside one back into the
  // turn and let the outer blades catch up after the shoulders.
  const trail = stroke(t - 2.8);
  for (let i = 5; i <= 7; i += 2) {
    const side = i === 5 ? -1 : 1;
    const reach = 0.54 + 0.085 * lift + side * (0.26 * bank + 0.55 * roll);
    const sweep = 0.15 - 0.09 * lift - side * 0.65 * bank;
    bones[i].rotation.set(-head, side * sweep, side * reach, 'YXZ');
    bones[i + 1].rotation.set(0.12 * (trail - lift), side * 0.06 * trail, side * (0.25 + 0.2 * trail));
  }
}

export class SkyWhale extends THREE.SkinnedMesh {
  readonly floor: SkinFloor;
  readonly collider: SkinCollider;

  /** Fetch the skin and its colours from `characters/` under `base`. */
  static async load(base: string) {
    const [model, map] = await Promise.all([
      fetch(base + 'characters/whale.bin').then(r => {
        if (!r.ok) throw Error(`${r.url}: ${r.status}`);
        return r.arrayBuffer();
      }),
      new THREE.TextureLoader().loadAsync(base + 'characters/whale.webp'),
    ]);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    return new SkyWhale(model, map);
  }

  constructor(model: ArrayBuffer, map: THREE.Texture) {
    const { geometry, joints } = whaleGeometry(model);
    super(geometry, charcoalMaterial(new THREE.MeshLambertMaterial({ map }), { kind: 'whale' }));
    this.name = 'Sky whale';
    const skeleton = rig(joints);
    this.add(skeleton.bones[0]);
    this.bind(skeleton);
    // Include the full sweep of the flukes without reskinning to cull each frame.
    this.boundingSphere = new THREE.Sphere(new THREE.Vector3(), BOUNDS / SCALE);
    this.renderOrder = 1;
    this.receiveShadow = true;

    // Cast the closed skin's back faces. The atlas's usual two-sided
    // depth leaves a grid of self-shadow on the long grazing surfaces.
    const depth = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.BackSide });
    depth.allowOverride = false;
    const caster = new THREE.SkinnedMesh(this.geometry, depth);
    caster.bind(skeleton, this.bindMatrix);
    caster.boundingSphere = this.boundingSphere;
    caster.layers.set(SOLDIER_LAYER);
    this.add(caster);

    this.floor = new SkinFloor(this.geometry, rig(joints), swim, BOUNDS, HEIGHT - SWELL - HEAVE - BOUNDS);
    this.collider = new SkinCollider(this.floor, coarseVertices(this.geometry));
    this.update(0);
  }

  update(t: number) {
    swim(this, this.skeleton, t);
  }
}
