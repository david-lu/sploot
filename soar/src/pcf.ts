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

/** The wide map records the back of solid casters. A fixed metre-scale
 * offset can move the lookup past an entire ledge at normal draw ranges. */
export function fitWideBias(shadow: THREE.DirectionalLightShadow) {
  const { camera, mapSize } = shadow;
  const texel = (camera.right - camera.left) / mapSize.x;
  shadow.normalBias = Math.min(0.4, 0.32 * texel);
  shadow.bias = -Math.min(0.8, 0.45 * texel) / (camera.far - camera.near);
}

export const CITY_CASCADE_GLSL = /* glsl */ `
  float cityWideShare(float metres) {
    return smoothstep(100., 116., metres);
  }

  // Measure from the eye because the shadow rig moves in discrete steps.
  // Towers along the light ray can leave the depth range near the map centre.
  float cityWideReach(vec3 projected, vec3 eye) {
    vec3 offset = (projected - eye) * 2.;
    return (1. - smoothstep(0.55, 0.86, length(offset.xy)))
         * (1. - smoothstep(0.80, 0.92, abs(offset.z)));
  }
`;
