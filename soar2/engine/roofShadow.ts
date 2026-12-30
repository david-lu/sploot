import * as THREE from 'three';

/** A station entering the draw range can change just a few texels in
 * the wide sun map. Clear and redraw those columns, including every
 * building along the light ray. Keep the actual projection unchanged. */
export function drawRoofShadow(shadow: THREE.DirectionalLightShadow, bounds: THREE.Box3, draw: () => void) {
  const { map, camera } = shadow;
  if (!map || shadow.autoUpdate || !shadow.needsUpdate || map.scissorTest || bounds.isEmpty()
      || map.width !== shadow.mapSize.x || map.height !== shadow.mapSize.y) return draw();

  const region = bounds.clone().applyMatrix4(shadow.matrix);
  const { width, height } = map;
  // Round outwards and guard against float instance and raster precision.
  const x = Math.max(0, Math.floor(region.min.x * width) - 3);
  const y = Math.max(0, Math.floor(region.min.y * height) - 3);
  const w = Math.min(width, Math.ceil(region.max.x * width) + 3) - x;
  const h = Math.min(height, Math.ceil(region.max.y * height) + 3) - y;
  if (!(w > 0 && h > 0 && w * h < width * height / 2)) return draw();

  // Three updates the light immediately before binding and clearing its
  // map. Only reuse the old depth if that update preserves the exact grid.
  const update = shadow.updateMatrices;
  const grid = shadow.matrix.clone();
  const scissor = map.scissor.clone();
  const full = new THREE.Frustum();
  let cropped = false;
  shadow.updateMatrices = function (light) {
    update.call(this, light);
    if (cropped) {
      map.scissor.copy(scissor);
      map.scissorTest = cropped = false;
    }
    if (map !== this.map || !this.matrix.equals(grid)) return;
    map.scissor.set(x, y, w, h);
    map.scissorTest = true;
    const clip = new THREE.Matrix4().set(
      width / w, 0, 0, (width - 2 * x - w) / w,
      0, height / h, 0, (height - 2 * y - h) / h,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    const frustum = this.getFrustum();
    full.copy(frustum);
    cropped = true;
    frustum.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
  };
  try {
    draw();
  } finally {
    shadow.updateMatrices = update;
    map.scissor.copy(scissor);
    map.scissorTest = false;
    if (cropped) shadow.getFrustum().copy(full);
  }
}
