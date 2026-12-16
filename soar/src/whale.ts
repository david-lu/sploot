import * as THREE from 'three';
import { SOLDIER_LAYER } from './actorShadows';
import { whaleMaterial, whaleSkin } from './whaleSkin';
import { whaleGeometry } from './whaleGeometry';
import { SkinFloor } from './skinFloor';
import { SkinCollider } from './skinCollider';

const TAU = 2 * Math.PI;

/** A humpback, nose along +Z. The first five joints run down the spine.
 * Each flipper has its own shoulder and a flexible outer blade. */
function rig() {
  const bones: THREE.Bone[] = [];
  function joint(parent: number, x: number, y: number, z: number) {
    const bone = new THREE.Bone();
    bone.position.set(x, y, z);
    if (parent >= 0) bones[parent].add(bone);
    bones.push(bone);
  }
  joint(-1, 0, 0, 0);
  joint(0, 0, 0, 0);
  for (let i = 1; i <= 3; i++) joint(i, 0, 0, -12);
  for (const side of [-1, 1]) {
    joint(0, side * 9, -2, 12);
    joint(bones.length - 1, side * 11, -3, -10);
  }
  // Separate upper and lower lids on each side, then the flexible fluke tips.
  for (let i = 0; i < 4; i++) joint(0, 0, 0, 0);
  for (let i = 0; i < 2; i++) joint(4, 0, 0, -6);
  return new THREE.Skeleton(bones);
}

const SCALE = 7.5;
const BOUNDS = 62 * SCALE;
const HEIGHT = 1964, SWELL = 24;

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
    bones[i].rotation.z = side * (0.22 * Math.cos(stroke - 2.8) - 0.16);
    bones[i + 1].rotation.z = side * 0.2 * Math.cos(stroke - 4);
    bones[i + 1].rotation.x = .13 * Math.sin(stroke - 3.6);
    bones[i === 5 ? 13 : 14].rotation.z = side * .18 * Math.cos(beat - 2.94);

    // The lids slide out over the cornea before coming together.
    const phase = (t + 26 + side * .034) % 32 - .6;
    const blink = 1 - THREE.MathUtils.smoothstep(Math.abs(phase), .09, phase < 0 ? .61 : .87);
    const lift = side * (.22 * blink + .29 * Math.sin(Math.PI * blink));
    bones[i + 4].position.set(lift, -.98 * blink, 0);
    bones[i + 5].position.set(lift, .64 * blink, 0);
  }
}

export class SkyWhale extends THREE.SkinnedMesh {
  readonly floor: SkinFloor;
  readonly collider: SkinCollider;

  constructor(map: THREE.Texture = whaleSkin()) {
    const coarse: number[] = [];
    super(whaleGeometry(coarse), whaleMaterial(map));
    this.name = 'Sky whale';
    const skeleton = rig();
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

    this.floor = new SkinFloor(this.geometry, rig(), swim, BOUNDS, HEIGHT - SWELL - 1 - BOUNDS);
    this.collider = new SkinCollider(this.floor, new Uint32Array(coarse));
    this.update(0);
  }

  update(t: number) {
    swim(this, this.skeleton, t);
  }
}
