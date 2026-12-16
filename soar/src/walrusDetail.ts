import * as THREE from 'three';

/** All passes share the original skin and one index buffer. Load the two
 * extra ranges before warming the actor so a summon never uploads a mesh. */
export function setWalrusDetail(body: THREE.SkinnedMesh, caster: THREE.SkinnedMesh, data: ArrayBuffer, fullDetail = () => false) {
  const geometry = body.geometry;
  const full = geometry.index!.array;
  // An older cached bake or a changed procedural mesh should still draw
  // the original skin. See scripts/bake-walrus.mjs for the file layout.
  if (data.byteLength < 16) return;
  const [vertices, original, middle, far] = new Uint32Array(data, 0, 4);
  if (original !== full.length || vertices !== geometry.attributes.position.count ||
      !middle || !far || data.byteLength !== 16 + 2 * (middle + far)) return;
  const detail = new Uint16Array(data, 16);
  if (detail.some(i => i >= vertices)) return;
  const indices = new Uint16Array(full.length + detail.length);
  indices.set(full);
  indices.set(detail, full.length);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const fullCount = full.length;
  const restore = () => geometry.setDrawRange(0, fullCount);
  restore();
  const viewport = new THREE.Vector4(), centre = new THREE.Vector3();
  for (const mesh of [body, caster]) {
    mesh.onBeforeRender = (renderer, _scene, camera) => {
      if (fullDetail()) return restore();
      // Use the tile's viewport, not the whole atlas. For perspective,
      // measure at the nearest point of the animated bounding sphere.
      const projection = camera.projectionMatrix.elements;
      let density = renderer.getCurrentViewport(viewport).w * Math.abs(projection[5]) * 0.5;
      if (projection[15] === 0) {
        const sphere = mesh.boundingSphere!;
        centre.copy(sphere.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        density /= Math.max(0.001, -centre.z - sphere.radius);
      }
      // Keep the simplification tolerance near half a pixel or less.
      if (density < 16) geometry.setDrawRange(fullCount + middle, far);
      else if (density < 70) geometry.setDrawRange(fullCount, middle);
      else restore();
    };
    // Keep CPU picking and subsequent passes on the full skin.
    mesh.onAfterRender = restore;
  }
}
