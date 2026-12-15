import * as THREE from 'three';
import { BRUSHWORK } from './brushstroke';
import { SHADOW_UNIFORMS } from './shadowColour';
import { uploadPrefix } from './uploads';

// A single batch per visible roof. Anchor a cool patch at each root and
// pull a second, softer mark away from the sun. Moving leaves never
// invalidate the cached building shadows.
export function gardenShade(capacity: number, reach: number) {
  const roots = new THREE.InstancedBufferAttribute(new Float32Array(4 * capacity), 4).setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3));
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  geometry.setAttribute('root', roots);
  geometry.instanceCount = 0;
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, premultipliedAlpha: true, blending: THREE.MultiplyBlending,
    uniforms: {
      gardenMap: new THREE.Uniform<THREE.Texture | null>(null),
      shadowSun: SHADOW_UNIFORMS.shadowSun, castStrength: SHADOW_UNIFORMS.castStrength,
      brushwork: BRUSHWORK,
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform vec3 shadowSun;
      attribute vec4 root;
      varying vec3 vRoof;
      varying vec2 vMark;
      flat varying vec3 vLight;
      void main() {
        vec3 place = (modelMatrix * vec4(root.xyz, 1.)).xyz;
        vec2 size = vec2(length(modelMatrix[0].xyz), length(modelMatrix[2].xyz));
        float fade = 1. - smoothstep(16., ${reach}.0, distance(place, cameraPosition));
        float radius = root.w * clamp(sqrt(size.x * size.y) / 20., 0.6, 2.4) * fade;
        vec2 sun = vec2(dot(shadowSun, modelMatrix[0].xyz), dot(shadowSun, modelMatrix[2].xyz)) / size;
        vLight = vec3(sun, fade);
        vMark = position.xz;
        vRoof = root.xyz;
        vRoof.xz += radius * vMark / size;
        // A millimetre over the slab, under the blades.
        vec4 world = modelMatrix * vec4(vRoof, 1.);
        world.y += 0.001;
        gl_Position = projectionMatrix * viewMatrix * world;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D gardenMap;
      uniform float brushwork, castStrength;
      uniform vec3 shadowSun;
      varying vec3 vRoof;
      varying vec2 vMark;
      flat varying vec3 vLight;
      void main() {
        #include <logdepthbuf_fragment>
        // Stop at parapets, holes and the step down to a lower slab.
        if (any(lessThan(vRoof.xz, vec2(0.))) || any(greaterThanEqual(vRoof.xz, vec2(1.)))) discard;
        ivec2 cell = ivec2(vRoof.xz * vec2(textureSize(gardenMap, 0)));
        if (abs(texelFetch(gardenMap, cell, 0).g - vRoof.y) > 0.5 / 255. + 1e-5) discard;
        vec2 p = vMark;
        vec2 pull = p + vLight.xy * 0.31;
        float broken = brushwork * (0.08 * sin(17. * p.x + 7. * p.y) + 0.07 * sin(24. * p.y - 9. * p.x));
        float contact = 1. - smoothstep(0.08, 0.57, length(p) * (1. + broken));
        float wash = 1. - smoothstep(0.14, 0.64, length(pull) * (1. - broken));
        float beam = castStrength * smoothstep(0., 0.25, shadowSun.y);
        // Several roots can multiply the same patch of shaded moss.
        float shade = (0.22 * contact + 0.13 * wash * beam) * vLight.z;
        gl_FragColor = vec4(1. - shade * vec3(1., 0.85, 0.51), 1.);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'root shade';
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  return {
    mesh, roots,
    set(map: THREE.Texture | null, count: number) {
      material.uniforms.gardenMap.value = map;
      geometry.instanceCount = count;
      mesh.visible = count > 0;
      if (count) uploadPrefix(roots, 4 * count);
    },
  };
}
