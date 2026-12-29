import * as THREE from 'three';
import { charcoalSurfaces } from '../../soar/src/charcoal';
import { pigment } from './pigment';

// The cloth simulation carries UVs from the shoulders to the point of
// the shawl. Locks use their own root-to-tip UVs and bind-pose offset.
// Both are available before Three computes direct and indirect light.
const brush = /* glsl */ `
  #include <normal_fragment_begin>
  vec2 pull = vPaper.yx;
  #ifdef CHARCOAL_HAIR
    pull += vec2(0.19, 0.08) * vProjection.xz;
    pull *= vec2(0.61, 1.08);
  #else
    pull *= vec2(0.26, 0.22);
    pull.y += 0.037 * sin(3.1 * pull.x + 3.7 * pull.y);
  #endif
  vec4 ground = texture2D(tFibrePaint, pull + vec2(0.23, 0.41)) - 0.502;
  vec4 tip = texture2D(tFibrePaint, pull * vec2(2.34, 1.76) + 0.027 * ground.ba) - 0.502;
  float footprint = max(length(dFdx(pull)), length(dFdy(pull)));
  float fibrePressure = min(1., 1.32 * brushwork) * (1. - smoothstep(0.027, 0.105, footprint));
  vec4 strokeLoad = (ground + 0.48 * tip) * fibrePressure;
  // Lift the brush across the weave. The surface gradient remains
  // attached to a fold as it bends, even when the camera rolls.
  vec3 dx = -dFdx(vViewPosition), dy = -dFdy(vViewPosition);
  vec3 across = cross(dy, normal) * dFdx(pull.y) + cross(normal, dx) * dFdy(pull.y);
  across *= faceDirection * inversesqrt(max(dot(across, across), 1.e-18));
  normal = normalize(normal + across * (0.43 * strokeLoad.b + 0.19 * strokeLoad.a));
  #if defined(SOAR_FIBRES) && NUM_DIR_LIGHTS > 0
    // Pull the form-shadow boundary up and down the folds without
    // touching the cast-shadow lookup. Only normals near grazing turn.
    vec3 keyAxis = directionalLights[0].direction;
    float terminator = 1. - smoothstep(0., 0.37, abs(dot(normal, keyAxis)));
    normal = normalize(normal + keyAxis * (keyShape * terminator * 0.84 * strokeLoad.r));
  #endif
  // Carry a cooler load down the cloth and a warmer one over the
  // crown. Keep the lightest hair and the darkest folds legible.
  vec3 warmth = mix(vec3(0.78, 0.08, -0.57), vec3(0.43, 0.04, -0.38), hair);
  diffuseColor.rgb *= max(vec3(0.48), 1. + (0.84 - 0.39 * hair) * strokeLoad.r + warmth * strokeLoad.g);
`;

// Reach the dye through a second, broken reflection of the sky. Use
// the same incident light and shadow mask as the rest of the figure.
const glancing = /* glsl */ `
  #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
    #ifdef SOAR_FIBRES
      // Smear the reflected sun over a short curved stretch of fibre.
      // Directional normal derivatives predict the adjoining normals
      // along the weave. All three samples share the actual shadow test.
      vec2 thread = vec2(-dFdy(pull.y), dFdx(pull.y));
      thread *= inversesqrt(max(1.e-12, dot(thread, thread)));
      vec3 bend = dFdx(normal) * thread.x + dFdy(normal) * thread.y;
      bend *= min(4.5, 0.37 / max(0.0001, length(bend)));
      vec3 h = l + geometryViewDir;
      h *= inversesqrt(max(1.e-6, dot(h, h)));
      vec3 highlight = vec3(dot(normalize(normal - bend), h), dot(normal, h), dot(normalize(normal + bend), h));
      vec3 spread = pow(clamp(highlight, 0., 1.), vec3(28.));
      float streak = dot(spread, vec3(0.21, 0.34, 0.45)) * smoothstep(-0.16, 0.33, dot(normal, l));
      outgoingLight += incident * (streak * keyShape * fibrePressure * surfaceSpecularity * (0.041 + 0.035 * hair));
    #endif
    float shoulder = smoothstep(0.06, 0.61, 1. - facing);
    float broken = smoothstep(-0.11, 0.13, strokeLoad.a + 0.38 * strokeLoad.r);
    vec3 pickup = mix(reflectedLight.indirectDiffuse, reflectedLight.directDiffuse, 0.28);
    outgoingLight += pickup * (fibrePressure * shoulder * (0.37 - 0.19 * hair) * broken);
  #endif
  #include <opaque_fragment>
`;

function paint(material: THREE.Material) {
  const kind = charcoalSurfaces.get(material);
  if (!(material instanceof THREE.MeshLambertMaterial)) return;
  if (typeof kind === 'object' && kind.kind === 'outpost') {
    if (material.defines?.SOAR_PANEL !== undefined) return;
    material.defines = { ...material.defines, SOAR_PANEL: '' };
    const charcoal = material.onBeforeCompile;
    material.onBeforeCompile = function (shader, renderer) {
      charcoal.call(this, shader, renderer);
      shader.uniforms.tActorBrush.value = pigment();
    };
    material.needsUpdate = true;
    return;
  }
  if (kind !== 'shawl' && kind !== 'hair' || material.defines?.SOAR_WOVEN !== undefined) return;
  material.defines = { ...material.defines, SOAR_WOVEN: '' };
  const charcoal = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    charcoal.call(this, shader, renderer);
    shader.uniforms.tFibrePaint = { value: pigment() };
    shader.fragmentShader = 'uniform sampler2D tFibrePaint;\n' + shader.fragmentShader
      .replace('#include <normal_fragment_begin>', brush)
      .replace('#include <opaque_fragment>', glancing);
  };
  material.needsUpdate = true;
}

export function paintCharcoalSurfaces(root: THREE.Object3D) {
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    if (Array.isArray(o.material)) o.material.forEach(paint);
    else paint(o.material);
  });
}
