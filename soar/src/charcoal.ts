import * as THREE from 'three';
import charcoalUrl from '../../src/brushes/charcoal.png?url';

export async function loadCharcoal() {
  const grain = await new THREE.TextureLoader().loadAsync(charcoalUrl);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.anisotropy = 4;
  return grain;
}

// Keep the marks on the drawing as she moves. Sample the skinned meshes
// before deformation, and the simulated shawl in its woven coordinates.
const coordinates = /* glsl */ `
  varying vec3 vPaper;
  varying vec3 vProjection;
`;
const vertex = /* glsl */ `
  #ifdef USE_SKINNING
    vPaper = position;
    vProjection = abs(normal);
  #else
    vPaper = vec3(uv * vec2(4.0, 2.8), 0.0);
    vProjection = vec3(0.0, 0.0, 1.0);
  #endif
`;

const marks = /* glsl */ `
  uniform sampler2D tCharcoal;
  uniform float skin;
  uniform float hair;

  // Blend along the three planes, including on the foreshortened sides
  // of the face. The same stroke can cross a seam in the colour atlas.
  float charcoal(vec3 p) {
    #ifdef USE_SKINNING
      vec3 w = pow(vProjection, vec3(4.0));
      w /= max(0.001, w.x + w.y + w.z);
      return dot(w, vec3(texture2D(tCharcoal, p.zy).r, texture2D(tCharcoal, p.xz).r, texture2D(tCharcoal, p.xy).r));
    #else
      return texture2D(tCharcoal, p.xy).r;
    #endif
  }
`;

// Retain Soar's directional light, sky irradiance and shadow maps. Break
// the boundaries of the light and half-tone with the same dry grain.
const shade = /* glsl */ `
  float tooth = charcoal(vPaper * 1.17) - 0.5;
  float smudge = charcoal(vPaper * 0.29 + 0.14) - 0.5;
  vec3 drag = vPaper;
  drag.x += drag.y * (0.52 - 0.45 * hair);
  drag.z -= drag.y * (0.46 - 0.4 * hair);
  float stroke = charcoal(drag * vec3(0.77, 0.083, 0.71) + 0.32) - 0.5;
  float grain = tooth * 0.58 + smudge * 0.2 + stroke * 0.43;
  float light = 0.4;
  #if NUM_DIR_LIGHTS > 0
    light = dot(normal, directionalLights[0].direction);
  #endif
  float facing = abs(dot(normal, geometryViewDir));
  float edge = 1.0 - smoothstep(0.086, 0.236, facing + 0.13 * grain);
  float rubbed = light + (0.28 - 0.16 * skin) * grain;
  float halfTone = smoothstep(-0.17, -0.06, rubbed);
  float lit = smoothstep(0.285, 0.37, rubbed);
  vec3 shadow = vec3(0.44, 0.32, 0.38) + halfTone * vec3(0.37, 0.38, 0.33);
  vec3 tone = mix(shadow, vec3(1.14, 1.035, 0.92), lit);
  float pressure = (0.42 + 0.53 * (1.0 - lit)) * (1.0 - 0.63 * skin);
  tone = mix(tone, vec3(1.12, 1.055, 1.0), 0.31 * skin);
  tone *= 1.0 + pressure * grain;
  tone *= 1.0 - 0.93 * edge;
  outgoingLight *= max(vec3(0.035), tone);
`;

export function charcoalMaterial(material: THREE.MeshLambertMaterial, grain: THREE.Texture, name = '') {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tCharcoal = { value: grain };
    shader.uniforms.skin = { value: name === 'portrait' ? 1 : /^(skin|feet|face)$/.test(name) ? 0.72 : 0 };
    shader.uniforms.hair = { value: name === 'hair' ? 1 : 0 };
    shader.vertexShader = coordinates + shader.vertexShader.replace('#include <begin_vertex>', vertex + '\n#include <begin_vertex>');
    shader.fragmentShader = coordinates + marks + shader.fragmentShader.replace('#include <opaque_fragment>', shade + '\n#include <opaque_fragment>');
  };
  return material;
}
