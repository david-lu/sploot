import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import { COLLISION } from './collisionGroups';
import { LET_GO, REACH } from './solid';
import type { SkinFloor } from './skinFloor';
import type { Vec3 } from './world';

/** A kinematic hull for the shared physics world. Rapier handles the rigid
 * motion, while the vertices in the body's frame follow the swimming stroke. */
export class SkinCollider {
  private body?: RAPIER.RigidBody;
  private readonly p = new Vector3();
  private readonly inverse = new Quaternion();
  private readonly focus = new Vector3();
  private indexed = -Infinity;
  private readonly detailed: Uint8Array;
  private readonly remap: Uint32Array;
  private readonly ids: Uint32Array;
  private shape!: RAPIER.TriMesh;

  constructor(private readonly skin: SkinFloor, private readonly coarse: Uint32Array) {
    this.detailed = new Uint8Array(coarse.length);
    this.remap = new Uint32Array(coarse.length);
    this.ids = new Uint32Array(coarse.length);
  }

  // Keep the actual landing triangles near Fey. Further away collapse
  // whole groups of vertices together, sharing indices across the join.
  // Only redo the topology as she travels, never for each forecast pose.
  private rebuild(at: Vec3) {
    this.focus.fromArray(at);
    this.indexed = this.skin.time;
    const { coarse, detailed, remap, ids } = this;
    detailed.fill(0);
    this.skin.nearby(at, 16, i => { detailed[coarse[i]] = 1; });
    let count = 0, changed = !this.shape;
    for (let i = 0; i < coarse.length; i++) {
      // Each group starts with its retained corner in the original grid.
      const corner = coarse[i];
      if (i === corner || detailed[corner]) {
        if (ids[count] !== i) changed = true;
        ids[count] = i;
        remap[i] = count++;
      } else {
        remap[i] = remap[corner];
      }
    }
    if (!changed && this.shape.vertices.length === 3 * count) return;
    const source = this.skin.geometry.index!.array, indices: number[] = [];
    for (let i = 0; i < source.length; i += 3) {
      const a = remap[source[i]], b = remap[source[i + 1]], c = remap[source[i + 2]];
      if (a !== b && b !== c && a !== c) indices.push(a, b, c);
    }
    this.shape = new RAPIER.TriMesh(new Float32Array(3 * count), new Uint32Array(indices));
  }

  /** Called just before the shared physics step, on the same clock as the foot probes. */
  update(world: RAPIER.World, at: Vec3) {
    if (!this.body && at[1] < this.skin.minHeight - REACH) return;
    const { position, quaternion } = this.skin.currentPose();
    const distance = this.p.fromArray(at).distanceTo(position) - this.skin.radius;
    if (distance > (this.body ? LET_GO : REACH)) {
      if (this.body) world.removeRigidBody(this.body);
      this.body = undefined;
      return;
    }
    if (!this.body || Math.abs(this.skin.time - this.indexed) >= .1 || this.p.distanceToSquared(this.focus) > 8 ** 2) {
      this.rebuild(at);
    }
    this.inverse.copy(quaternion).invert();
    const { vertices } = this.shape;
    for (let i = 0; i < vertices.length / 3; i++) {
      this.skin.vertex(this.p, this.ids[i]);
      this.p.sub(position).applyQuaternion(this.inverse).toArray(vertices, 3 * i);
    }
    if (!this.body) {
      this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(position.x, position.y, position.z).setRotation(quaternion));
      world.createCollider(new RAPIER.ColliderDesc(this.shape)
        .setDensity(0).setFriction(.8).setCollisionGroups(COLLISION.whale), this.body);
    } else {
      this.body.collider(0).setShape(this.shape);
      this.body.setNextKinematicTranslation(position);
      this.body.setNextKinematicRotation(quaternion);
    }
  }
}
