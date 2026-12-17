import * as THREE from 'three';
import type { Footing, Vec3 } from './world';

interface Patch {
  start: number;
  end: number;
  centre: THREE.Vector3;
  radius: number;
  bones: number[];
  skip: number;
}

/** Vertical probes against the animated triangles. Use a separate pose for
 * prediction so looking four seconds ahead never changes the rendered skin. */
export class SkinFloor {
  time = 0;
  private posed = NaN;
  private lastTime = NaN;
  private last: Footing | null = null;
  private readonly root = new THREE.Object3D();
  private readonly transforms: THREE.Matrix4[];
  private readonly patches: Patch[] = [];
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Vector3();
  private readonly triangle = new THREE.Triangle();
  private readonly ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));

  constructor(readonly geometry: THREE.BufferGeometry, private readonly skeleton: THREE.Skeleton,
    private readonly pose: (root: THREE.Object3D, skeleton: THREE.Skeleton, t: number) => void,
    readonly radius: number, readonly minHeight: number) {
    this.root.add(skeleton.bones[0]);
    this.root.updateMatrixWorld();
    skeleton.calculateInverses();
    this.transforms = skeleton.bones.map(() => new THREE.Matrix4());

    // Consecutive triangles run around a ring. Bound short arcs in bind
    // space so a foot probe only has to skin a few of them.
    const index = geometry.index!, { position, skinIndex } = geometry.attributes;
    const arcs: Patch[] = [];
    for (let start = 0; start < index.count; start += 24) {
      const end = Math.min(start + 24, index.count), box = new THREE.Box3(), bones = new Set<number>();
      for (let i = start; i < end; i++) {
        const v = index.getX(i);
        box.expandByPoint(this.p.fromBufferAttribute(position, v));
        bones.add(skinIndex.getX(v)).add(skinIndex.getY(v));
      }
      const { center: centre, radius } = box.getBoundingSphere(new THREE.Sphere());
      arcs.push({ start, end, centre, radius, bones: [...bones], skip: 0 });
    }
    this.indexPatches(arcs);
  }

  // Spatially group nearby arcs once in the rest pose. A missed bound
  // skips its whole subtree, including during future landing probes.
  private indexPatches(arcs: Patch[]) {
    if (arcs.length <= 6) {
      for (const arc of arcs) {
        this.patches.push(arc);
        arc.skip = this.patches.length;
      }
      return;
    }
    const bounds = new THREE.Box3(), bones = new Set<number>();
    let padding = 0;
    for (const arc of arcs) {
      bounds.expandByPoint(arc.centre);
      padding = Math.max(padding, arc.radius);
      for (const b of arc.bones) bones.add(b);
    }
    const { x, y, z } = bounds.getSize(this.p);
    const axis = x > y && x > z ? 'x' : y > z ? 'y' : 'z';
    const { center: centre, radius } = bounds.getBoundingSphere(new THREE.Sphere());
    const patch = { start: 0, end: 0, centre, radius: radius + padding, bones: [...bones], skip: 0 };
    this.patches.push(patch);
    arcs.sort((a, b) => a.centre[axis] - b.centre[axis]);
    const mid = arcs.length >> 1;
    this.indexPatches(arcs.slice(0, mid));
    this.indexPatches(arcs.slice(mid));
    patch.skip = this.patches.length;
  }

  private prepare(ahead: number) {
    const t = this.time + ahead;
    if (t === this.posed) return;
    this.posed = t;
    this.pose(this.root, this.skeleton, t);
    this.root.updateMatrixWorld();
    const { bones, boneInverses } = this.skeleton;
    this.transforms.forEach((m, i) => m.multiplyMatrices(bones[i].matrixWorld, boneInverses[i]));
  }

  /** Restore the physics pose after any predictive probes. */
  currentPose() {
    this.prepare(0);
    return this.root;
  }

  // The whale uses at most two joints per vertex.
  vertex(out: THREE.Vector3, i: number) {
    const { position, skinIndex, skinWeight } = this.geometry.attributes;
    out.fromBufferAttribute(position, i);
    const blend = skinWeight.getY(i);
    if (blend) this.q.copy(out).applyMatrix4(this.transforms[skinIndex.getY(i)]);
    out.applyMatrix4(this.transforms[skinIndex.getX(i)]);
    if (blend) out.lerp(this.q, blend);
  }

  private triangleAt(hit: number) {
    const { a, b, c } = this.triangle, index = this.geometry.index!;
    this.vertex(a, index.getX(hit));
    this.vertex(b, index.getX(hit + 1));
    this.vertex(c, index.getX(hit + 2));
  }

  private patchContains(patch: Patch, x: number, z: number, y?: number, reach = 0) {
    // Every blend lies between the two transformed spheres.
    const r = patch.radius * this.root.scale.x + reach;
    let left = Infinity, right = -Infinity, near = Infinity, far = -Infinity, bottom = Infinity, top = -Infinity;
    for (const i of patch.bones) {
      const p = this.p.copy(patch.centre).applyMatrix4(this.transforms[i]);
      left = Math.min(left, p.x); right = Math.max(right, p.x);
      near = Math.min(near, p.z); far = Math.max(far, p.z);
      bottom = Math.min(bottom, p.y); top = Math.max(top, p.y);
    }
    return x >= left - r && x <= right + r && z >= near - r && z <= far + r
      && (y === undefined || (y >= bottom - r && y <= top + r));
  }

  /** Preserve full resolution around the player, including the underside. */
  nearby([x, y, z]: Vec3, reach: number, visit: (id: number) => void) {
    for (let j = 0; j < this.patches.length;) {
      const patch = this.patches[j++];
      if (!this.patchContains(patch, x, z, y, reach)) { j = patch.skip; continue; }
      for (let i = patch.start; i < patch.end; i++) visit(this.geometry.index!.getX(i));
    }
  }

  sample(x: number, z: number, ahead = 0): Footing | null {
    // The grounding, animation and camera probes often share a column.
    if (this.time + ahead === this.lastTime && this.last?.point[0] === x && this.last.point[2] === z) return this.last;
    this.prepare(ahead);
    const centre = this.root.position;
    if ((x - centre.x) ** 2 + (z - centre.z) ** 2 > this.radius ** 2) return null;
    const { a, b, c } = this.triangle;
    this.ray.origin.set(x, centre.y + this.radius, z);
    let best = -Infinity, hit = -1;
    for (let j = 0; j < this.patches.length;) {
      const patch = this.patches[j++];
      if (!this.patchContains(patch, x, z)) { j = patch.skip; continue; }
      for (let i = patch.start; i < patch.end; i += 3) {
        this.triangleAt(i);
        if (this.ray.intersectTriangle(a, b, c, true, this.p) && this.p.y > best) {
          hit = i;
          best = this.p.y;
        }
      }
    }
    if (hit < 0) return null;
    this.triangleAt(hit);
    const weights = this.triangle.getBarycoord(this.p.set(x, best, z), new THREE.Vector3())!;
    const normal = this.triangle.getNormal(this.p).toArray();
    // Follow the object's forward axis. A triangle can flex or change
    // underneath a walker without the animal itself turning.
    const m = this.root.matrixWorld.elements;
    const heading = Math.atan2(m[8], m[10]);
    this.lastTime = this.time + ahead;
    return this.last = {
      point: [x, best, z], normal,
      turn: (offset) => {
        this.prepare(offset);
        const change = Math.atan2(m[8], m[10]) - heading;
        return Math.atan2(Math.sin(change), Math.cos(change));
      },
      at: (offset): Vec3 => {
        this.prepare(offset);
        this.triangleAt(hit);
        return this.p.copy(a).multiplyScalar(weights.x).addScaledVector(b, weights.y).addScaledVector(c, weights.z).toArray();
      },
    };
  }
}
