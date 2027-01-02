import * as THREE from 'three';
import { PLAYER_LAYER } from '../../soar/src/actorShadows';
import { SHADOW_UNIFORMS } from '../../soar/src/shadowColour';

const box = new THREE.Box3(), pose = new THREE.Matrix4(), toBone = new THREE.Matrix4(), p = new THREE.Vector3();

/** One box per bone around every vertex that it moves, in the space of the bone.
 * A skinned vertex is a weighted mean of its bones' placements, so it stays inside
 * the hull of these boxes in every pose. */
function boneBoxes(mesh: THREE.SkinnedMesh) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const inverses = mesh.skeleton.boneInverses.map(m => toBone.multiplyMatrices(m, mesh.bindMatrix).clone());
  const boxes = inverses.map(() => new THREE.Box3());
  for (let i = 0; i < position.count; i++) for (let k = 0; k < 4; k++) {
    if (!skinWeight.getComponent(i, k)) continue;
    const bone = skinIndex.getComponent(i, k);
    boxes[bone].expandByPoint(p.fromBufferAttribute(position, i).applyMatrix4(inverses[bone]));
  }
  return boxes;
}

/** Where Fey's shadow can fall in her map. Everything outside is lit, so the
 * surfaces there need none of the sixteen reads of her soft shadow. */
export class CastBounds {
  private readonly skins = new WeakMap<THREE.SkinnedMesh, THREE.Box3[]>();
  private readonly shapes = new WeakMap<THREE.BufferGeometry, { version: number; box: THREE.Box3 }>();
  private readonly lower = new THREE.Vector3();
  private readonly upper = new THREE.Vector3();

  private include(b: THREE.Box3, m: THREE.Matrix4) {
    if (b.isEmpty()) return;
    box.copy(b).applyMatrix4(m);
    this.lower.min(box.min);
    this.upper.max(box.max);
  }

  private visit = (o: THREE.Object3D) => {
    if (!(o instanceof THREE.Mesh) || !o.layers.isEnabled(PLAYER_LAYER)) return;
    const geometry: THREE.BufferGeometry = o.geometry, view = SHADOW_UNIFORMS.playerViewProj.value;
    if (o.morphTargetInfluences?.length || o instanceof THREE.InstancedMesh) {
      this.lower.setScalar(-Infinity);
      this.upper.setScalar(Infinity);
    } else if (o instanceof THREE.SkinnedMesh) {
      let boxes = this.skins.get(o);
      if (!boxes) this.skins.set(o, boxes = boneBoxes(o));
      pose.multiplyMatrices(view, o.matrixWorld).multiply(o.bindMatrixInverse);
      boxes.forEach((b, i) => this.include(b, toBone.multiplyMatrices(pose, o.skeleton.bones[i].matrixWorld)));
    } else {
      const { position } = geometry.attributes, version = (position as THREE.BufferAttribute).version;
      let shape = this.shapes.get(geometry);
      if (!shape) this.shapes.set(geometry, shape = { version: -1, box: new THREE.Box3() });
      if (shape.version !== version) {
        shape.box.setFromBufferAttribute(position as THREE.BufferAttribute);
        shape.version = version;
      }
      this.include(shape.box, pose.multiplyMatrices(view, o.matrixWorld));
    }
  };

  update(roots: readonly THREE.Object3D[], on: boolean) {
    const { playerCast, playerCastFront } = SHADOW_UNIFORMS;
    playerCast.value.set(-1e9, -1e9, 1e9, 1e9);
    playerCastFront.value = -1e9;
    if (!on) return;
    this.lower.setScalar(Infinity);
    this.upper.setScalar(-Infinity);
    for (const root of roots) root.traverseVisible(this.visit);
    if (this.lower.x === -Infinity) return;
    if (this.lower.x === Infinity) {
      playerCast.value.set(1e9, 1e9, -1e9, -1e9);
      return;
    }
    // From clip space to her quarter of the atlas. Allow two texels for the
    // edges of the triangles and for rounding, and 5 cm in depth.
    const pad = 0.001;
    playerCast.value.set(this.lower.x / 4 + 0.25 - pad, this.lower.y / 4 + 0.25 - pad,
      this.upper.x / 4 + 0.25 + pad, this.upper.y / 4 + 0.25 + pad);
    playerCastFront.value = this.lower.z / 2 + 0.5 - 0.0004;
  }
}
