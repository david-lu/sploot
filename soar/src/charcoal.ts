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
  uniform float portrait;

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
  float tooth = charcoal(vPaper * 0.83) - 0.5;
  float smudge = charcoal(vPaper * 0.21 + 0.14) - 0.5;
  float stroke = charcoal(vPaper * vec3(0.46, 0.092, 0.42) + 0.32) - 0.5;
  float grain = tooth * 0.68 + smudge * 0.35 + stroke * 0.33;
  float light = 0.4;
  #if NUM_DIR_LIGHTS > 0
    light = dot(normal, directionalLights[0].direction);
  #endif
  float facing = abs(dot(normal, geometryViewDir));
  float edge = 1.0 - smoothstep(0.06, 0.29, facing + 0.16 * grain);
  float rubbed = light + 0.33 * grain;
  float halfTone = smoothstep(-0.25, -0.13, rubbed);
  float lit = smoothstep(0.32, 0.43, rubbed);
  vec3 shadow = vec3(0.49, 0.36, 0.42) + halfTone * vec3(0.30, 0.31, 0.27);
  vec3 tone = mix(shadow, vec3(1.12, 1.025, 0.94), lit);
  float strength = 1.0 - 0.27 * portrait;
  tone *= 1.0 + (0.65 + 0.34 * (1.0 - lit)) * grain;
  tone *= 1.0 - 0.83 * edge;
  outgoingLight *= mix(vec3(1.0), max(vec3(0.035), tone), strength);
`;

export function charcoalMaterial(material: THREE.MeshLambertMaterial, grain: THREE.Texture, face = false) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.tCharcoal = { value: grain };
    shader.uniforms.portrait = { value: face ? 1 : 0 };
    shader.vertexShader = coordinates + shader.vertexShader.replace('#include <begin_vertex>', vertex + '\n#include <begin_vertex>');
    shader.fragmentShader = coordinates + marks + shader.fragmentShader.replace('#include <opaque_fragment>', shade + '\n#include <opaque_fragment>');
  };
  return material;
}
