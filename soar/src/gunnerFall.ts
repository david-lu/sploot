import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Pose } from '../../monet/src/rig';
import { UAL2_BONES } from './clips';
import { COLLISION } from './collisionGroups';
import { GUNNER_SCALE } from './figureSize';
import type { Blow } from './npcs';
import { RAG_POINTS, Ragdoll, type RagName, type RagPart } from './ragdoll';
import type { Vec3, World } from './world';

// Only the first bone of each rigid part needs a new local rotation. The fingers, for example,
// keep their pose relative to the forearm. Traverse the rig in parent-first order.
const PART: Record<string, RagPart> = {
  pelvis: 'pelvis', spine_03: 'chest', neck_01: 'head',
  upperarm_l: 'upperArmL', lowerarm_l: 'forearmL', upperarm_r: 'upperArmR', lowerarm_r: 'forearmR',
  thigh_l: 'thighL', calf_l: 'shinL', foot_l: 'footL', thigh_r: 'thighR', calf_r: 'shinR', foot_r: 'footR',
};

/** A permanent fall starts in the exact pose last drawn. Keep the pose when the physics
 * goes to sleep, so the same rig can be lent to another soldier and back again. */
export class GunnerFall {
  ragdoll: Ragdoll | null;
  readonly position = new THREE.Vector3();
  private readonly rotation: THREE.Quaternion;
  private readonly offset: THREE.Vector3;
  private readonly clearance: number;
  private readonly pose: Pose;
  private readonly parts: { index: number; part: RagPart; start: THREE.Quaternion }[] = [];
  private readonly hands: { index: number; start: THREE.Quaternion; end: THREE.Quaternion }[] = [];
  private readonly dropped: THREE.Mesh;
  private loose: RAPIER.RigidBody | null;
  private still = 0;
  private age = 0;

  constructor(world: World, root: THREE.Group, bones: THREE.Bone[], yaw: number, prop: THREE.Mesh,
    launch: number, blow: Blow, relaxed: Map<THREE.Bone, THREE.Quaternion>) {
    root.updateWorldMatrix(true, true);
    const byName = new Map(bones.map(b => [b.name, b]));
    const at = {} as Record<RagName, Vec3>;
    const v = new THREE.Vector3();
    for (const name of RAG_POINTS) {
      if (name === 'crown') continue;
      at[name] = v.setFromMatrixPosition(byName.get(UAL2_BONES[name])!.matrixWorld).toArray();
    }
    at.crown = v.fromArray(at.head).sub(new THREE.Vector3(...at.neck)).setLength(0.18 * GUNNER_SCALE).add(new THREE.Vector3(...at.head)).toArray();
    this.position.copy(root.position);
    this.rotation = root.quaternion.clone();
    this.offset = root.position.clone().sub(new THREE.Vector3(...at.hips));
    this.pose = new Pose(bones.length);
    bones.forEach((bone, index) => {
      bone.position.toArray(this.pose.t, index * 3);
      bone.quaternion.toArray(this.pose.r, index * 4);
      const end = relaxed.get(bone);
      if (end) this.hands.push({ index, start: bone.quaternion.clone(), end });
      const part = PART[bone.name];
      if (part) this.parts.push({ index, part, start: bone.getWorldQuaternion(new THREE.Quaternion()) });
    });

    // The impact carries the torso away from the player, with the legs trailing behind.
    const x = -Math.sin(yaw), z = -Math.cos(yaw);
    // Drive kicks through the target, and send rising blows up before they
    // tumble. A fast dive carries the robot much farther than either.
    const speed = (blow === 'kick' ? 14 : blow === 'uppercut' ? 10 : 9.5) + 21 * launch;
    const lift = (blow === 'uppercut' ? 8 : blow === 'kick' ? 5.1 : 4) + 6.5 * launch;
    const spin = (blow === 'punch' ? 3.3 : 4.4) + 1.4 * launch;
    this.ragdoll = new Ragdoll(world, at, [x * speed, lift, z * speed], 1 / 120, [z * spin - x * 0.4, 0.75, -x * spin - z * 0.4], GUNNER_SCALE);
    this.clearance = this.ragdoll.centre[1] - at.hips[1];
    // The backpack and plates extend past the humanoid skeleton, particularly
    // when the robot lands on its back. Keep them in contact with the roof.
    this.ragdoll.armor('neck', 0.24 * GUNNER_SCALE);
    this.ragdoll.armor('chest', 0.205 * GUNNER_SCALE);
    this.ragdoll.armor('head', 0.14 * GUNNER_SCALE);
    for (const side of ['L', 'R'] as const) {
      this.ragdoll.armor(`upperArm${side}`, 0.14 * GUNNER_SCALE);
      this.ragdoll.armor(`lowerArm${side}`, 0.085 * GUNNER_SCALE);
      this.ragdoll.armor(`hand${side}`, 0.08 * GUNNER_SCALE);
      this.ragdoll.armor(`lowerLeg${side}`, 0.1 * GUNNER_SCALE);
      this.ragdoll.armor(`foot${side}`, 0.11 * GUNNER_SCALE);
    }
    // The hands open away from one another and lag behind the chest as it falls back.
    this.ragdoll.impulse('forearmL', [-3.3 * z - 3.2 * x, 1.8, 3.3 * x - 3.2 * z]);
    this.ragdoll.impulse('forearmR', [3.5 * z - 2.2 * x, 1.3, -3.5 * x - 2.2 * z]);

    // The hand mesh belongs to the pool. Give the dropped prop its own transform, sharing
    // geometry and materials, and let it tumble clear without pushing the fingers apart.
    this.dropped = prop.clone();
    this.dropped.visible = true;
    const { position, quaternion, scale } = this.dropped;
    prop.matrixWorld.decompose(position, quaternion, scale);
    prop.geometry.computeBoundingBox();
    const half = prop.geometry.boundingBox!.getSize(v).multiply(scale).multiplyScalar(0.5);
    const physics = this.ragdoll.rapier;
    this.loose = physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z).setRotation(quaternion)
      .setLinvel(x + z, 1, z - x).setAngvel({ x: 3, y: 5, z: -4 }).setCcdEnabled(true));
    physics.createCollider(RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
      .setCollisionGroups(COLLISION.dropped).setFriction(0.8), this.loose);
  }

  draw(root: THREE.Group, bones: THREE.Bone[], alpha: number, dt: number) {
    const r = this.ragdoll;
    if (!r && this.dropped.parent) return;
    if (!this.dropped.parent) root.parent!.add(this.dropped);
    if (this.loose) {
      this.dropped.position.copy(this.loose.translation());
      this.dropped.quaternion.copy(this.loose.rotation());
    }
    if (r) {
      // Rapier starts the feet clear of the roof. Ease out that difference at the handoff.
      this.position.fromArray(r.centreAt(alpha)).add(this.offset);
      this.position.y -= this.clearance * Math.max(0, 1 - this.age / 0.08);
    }
    root.position.copy(this.position);
    root.quaternion.copy(this.rotation);
    bones.forEach((bone, i) => {
      bone.position.fromArray(this.pose.t, i * 3);
      bone.quaternion.fromArray(this.pose.r, i * 4);
    });
    if (!r) return;
    const turn = new THREE.Quaternion(), parent = new THREE.Quaternion();
    for (const { index, part, start } of this.parts) {
      const bone = bones[index];
      // Rapier gives a change in world orientation. Undo the parent's current turn for the local skeleton.
      bone.quaternion.copy(bone.parent!.getWorldQuaternion(parent)).invert()
        .multiply(turn.fromArray(r.turnedAt(part, alpha))).multiply(start).toArray(this.pose.r, index * 4);
    }
    // Wait for the prop to separate, then uncurl the fingers and let the
    // wrists trail the arms. Store the release in the final sleeping pose.
    if (this.hands.length) {
      const release = THREE.MathUtils.smoothstep(this.age, 0.025, 0.21);
      for (const { index, start, end } of this.hands) {
        bones[index].quaternion.slerpQuaternions(start, end, release).toArray(this.pose.r, index * 4);
      }
      if (release === 1) this.hands.length = 0;
    }
    this.age += dt;
    const speed = r.speed();
    this.still = speed < 0.35 ? this.still + dt : 0;
    if (this.still > 0.6 || (this.age > 6 && speed < 2)) this.stop();
  }

  private stop() {
    if (this.loose) {
      // A prop can go over the edge while the soldier stays on the roof.
      if (this.loose.linvel().y < -2) this.dropped.visible = false;
      this.ragdoll!.rapier.removeRigidBody(this.loose);
    }
    this.loose = null;
    this.ragdoll?.dispose();
    this.ragdoll = null;
  }

  hide() {
    this.dropped.removeFromParent();
    this.stop();
  }
}
