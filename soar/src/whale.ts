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
    bone.position.set(x, y, z);
    if (parent >= 0) bones[parent].add(bone);
    bones.push(bone);
  }
  return new THREE.Skeleton(bones);
}

const SCALE = 7.5;
const BOUNDS = 62 * SCALE;
const HEIGHT = 1964, SWELL = 24;
// The flippers hang steeply in the model's rest pose. Carry them
// closer to level so they read as wings from above and below.
const SPREAD = 0.5;

// Keep the pass beyond the first thermal at 1940 m. Stay nearly level
// around the far side so a rider can follow the turn without a big climb.
function swim(root: THREE.Object3D, skeleton: THREE.Skeleton, t: number) {
  const a = TAU * (t - 8) / 256, beat = TAU * t / 16;
  const s = Math.sin(a), c = Math.cos(a);
  root.scale.setScalar(SCALE);
  root.position.set(-800 * s, HEIGHT - SWELL * c + Math.sin(beat), 840 + 600 * c);
  const pitch = Math.atan2(-SWELL * s, Math.hypot(800 * c, 600 * s));
  root.rotation.set(pitch - 0.009 * Math.sin(beat + 1.2), Math.atan2(-800 * c, -600 * s),
    0.12 + 0.06 * Math.sin(2 * a) + 0.035 * Math.cos(beat), 'YXZ');

  // Pass a slow vertical wave along the spine. The flukes feather back
  // against the stroke as the tail stock rises and falls.
  const bones = skeleton.bones;
  bones[1].rotation.x = 0.04 * Math.sin(beat);
  bones[2].rotation.x = 0.08 * Math.sin(beat - 0.7);
  bones[3].rotation.x = 0.14 * Math.sin(beat - 1.5);
  bones[4].rotation.x = 0.34 * Math.sin(beat - 3.4);
  for (const i of [5, 7]) {
    const side = i === 5 ? -1 : 1;
    const stroke = 0.5 * beat + side * 0.36;
    bones[i].rotation.z = side * (0.22 * Math.cos(stroke - 2.8) + SPREAD);
    bones[i + 1].rotation.z = side * 0.2 * Math.cos(stroke - 4);
    bones[i + 1].rotation.x = .13 * Math.sin(stroke - 3.6);
    bones[i === 5 ? 9 : 10].rotation.z = side * .18 * Math.cos(beat - 2.94);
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

    this.floor = new SkinFloor(this.geometry, rig(joints), swim, BOUNDS, HEIGHT - SWELL - 1 - BOUNDS);
    this.collider = new SkinCollider(this.floor, coarseVertices(this.geometry));
    this.update(0);
  }

  update(t: number) {
    swim(this, this.skeleton, t);
  }
}
