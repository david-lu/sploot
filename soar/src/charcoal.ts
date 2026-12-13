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
  uniform float hair;
  varying vec3 vPaper;
  varying vec3 vProjection;
`;
const vertex = /* glsl */ `
  #ifdef USE_SKINNING
    // Each hair strip has its own root-to-tip UVs. Keep charcoal aligned
    // with those strokes as the long sections bend around the shawl.
    vPaper = mix(position, vec3(uv * vec2(0.93, 1.24), 0.0), hair);
    vProjection = mix(abs(normal), vec3(0.0, 0.0, 1.0), hair);
  #else
    vPaper = vec3(uv * vec2(4.0, 2.8), 0.0);
    vProjection = vec3(0.0, 0.0, 1.0);
  #endif
`;

const marks = /* glsl */ `
  uniform sampler2D tCharcoal;
  uniform float skin;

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
  float tooth = charcoal(vPaper * 1.24) - 0.5;
  float smudge = charcoal(vPaper * 0.34 + 0.14) - 0.5;
  vec3 drag = vPaper;
  drag.x += drag.y * (0.52 * (1.0 - hair));
  drag.z -= drag.y * (0.46 * (1.0 - hair));
  float stroke = charcoal(drag * vec3(0.92, 0.062, 0.88) + 0.32) - 0.5;
  float grain = tooth * 0.61 + smudge * 0.31 + stroke * 0.52;
  // Read the incident angle and the fraction of sunlight which survived
  // the shadow maps. A cast shadow should break up just like a form shadow.
  float light = 0.6;
  #if NUM_DIR_LIGHTS > 0
    light = dot(normal, directionalLights[0].direction);
    vec3 beam = directionalLights[0].color * diffuseColor.rgb * RECIPROCAL_PI;
    float sun = dot(beam, vec3(1.0));
    float received = dot(reflectedLight.directDiffuse, vec3(1.0));
    if (sun > 0.0001) light = min(light, received / sun);
  #endif
  float facing = abs(dot(normal, geometryViewDir));
  float face = smoothstep(0.83, 1.0, skin);
  float plane = face * smoothstep(0.15, 0.76, facing);
  // Leave a quiet wash across the bridge and inner eyes even in side
  // light. Fade it out above the drawn tip and towards the cheekbones.
  float wash = face * (1.0 - smoothstep(0.04, 0.19, abs(vPaper.x)))
    * smoothstep(3.71, 3.77, vPaper.y) * (1.0 - smoothstep(3.89, 4.05, vPaper.y));

  // Use the paper as a threshold between two washes. Only the transition
  // gets the full dry stroke. In deep shadow, keep a little fine powder.
  float distanceToLight = light - 0.285 + 0.24 * plane;
  float transition = 1.0 - smoothstep(0.03, 0.29, abs(distanceToLight));
  float rubbed = distanceToLight + (0.56 - 0.23 * skin + 0.17 * stroke) * grain;
  float lit = smoothstep(-0.044, 0.045, rubbed);
  float deep = 1.0 - smoothstep(-0.29, -0.02, light + 0.22 * grain);
  // Lift the two shadow tones without washing out the graphite contours.
  vec3 shadow = vec3(0.68, 0.59, 0.57) - deep * vec3(0.19, 0.17, 0.12);
  vec3 tone = mix(shadow, vec3(1.12, 1.05, 0.96), lit);
  tone = mix(tone, vec3(1.03, 1.0, 0.96), 0.19 * skin + 0.52 * plane + 0.26 * wash);
  float pressure = (0.14 + 0.16 * (1.0 - lit) + 0.79 * transition) * (1.0 - 0.46 * skin - 0.26 * plane - 0.23 * wash);
  tone *= mix(vec3(1.0), vec3(1.01, 0.955, 0.85), skin);

  // A tapered graphite contour, interrupted where the grain catches.
  float edge = 1.0 - smoothstep(0.105, 0.188, facing + 0.15 * grain);
  float pencil = 1.0 - smoothstep(0.01, 0.044, abs(facing - 0.235 + 0.09 * smudge));
  tone *= 1.0 - 0.49 * pencil * smoothstep(-0.24, 0.06, stroke);
  // The sky probe can be deeply violet. Let the light set the value
  // without losing the warm skin and neutral silver of the hair.
  vec3 illumination = outgoingLight / max(diffuseColor.rgb, vec3(0.0001));
  float value = dot(illumination, vec3(0.28, 0.58, 0.14));
  outgoingLight = mix(outgoingLight, diffuseColor.rgb * value, 0.39 + 0.43 * skin + 0.53 * hair);
  #ifdef USE_LIGHT_PROBES
    tone *= 0.78 - 0.13 * hair;
  #endif
  tone *= 1.0 + pressure * grain;
  float silver = dot(tone, vec3(0.28, 0.58, 0.14));
  tone = mix(tone, silver * vec3(0.95, 1.0, 1.055), hair);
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
