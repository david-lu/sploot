import * as THREE from 'three';

/** PCF samples only depth. Three still allocates a colour attachment for
 * each cascade. Reduce it to R8 before the first GPU bind, saving 96 MiB
 * across two 4096² maps. Leave variance maps and their moments alone. */
export function compactPCF(shadow: THREE.DirectionalLightShadow) {
  const update = shadow.updateMatrices;
  shadow.updateMatrices = function (light) {
    update.call(this, light);
    // WebGLShadowMap creates the target just before this call, including
    // when switching filters. Keep its comparison, bias and depth intact.
    const { map } = this;
    if (map?.depthTexture?.compareFunction != null &&
        map.texture.format === THREE.RGBAFormat && map.texture.type === THREE.UnsignedByteType) {
      map.texture.format = THREE.RedFormat;
    }
  };
}
