import * as THREE from 'three';

export type OutpostFinish = 'panel' | 'case' | 'dish';

// Shared by WebGL and the native material uniforms.
export const OUTPOST_FINISHES = {
  panel: { tint: new THREE.Vector3(0.89, 0.98, 1.05), grey: 0.19, brush: 1 },
  dish: { tint: new THREE.Vector3(0.57, 0.59, 0.52), grey: 1, brush: 0.54 },
  case: { tint: new THREE.Vector3(0.56, 0.64, 0.57), grey: 0.29, brush: 0.76 },
};

// Project Soar's brush field in local metres so curved tanks and the
// turning reflector keep their strokes through the detail transition.
// The charcoal shader supplies vPaper, the dab volume and brush strength.
const pigment = /* glsl */ `
  uniform vec3 panelTint;
  uniform float panelGrey, panelBrush;
  vec2 outpostBrush(vec3 p, vec3 w, mat2 turn) {
    return texture2D(tActorBrush, turn * p.zy).rg * w.x
         + texture2D(tActorBrush, turn * p.xz).rg * w.y
         + texture2D(tActorBrush, turn * p.xy).rg * w.z - 0.5;
  }
`;

// All the paint, including dry highlights, receives the same light and
// shadows as the underlying metal. No screen-space grain or emissive rim.
const finish = /* glsl */ `
{
  vec3 base = diffuseColor.rgb;
  float value = dot(base, vec3(0.27, 0.63, 0.1));
  base = mix(base, vec3(value), panelGrey) * panelTint;
  #ifndef OUTPOST_IMPORTED
    base *= mix(vec3(0.84, 0.91, 1.02), vec3(1.12, 1.06, 0.92), vOffset.z);
  #endif

  // Block in the big shapes with blue slate under the olive and warm
  // ochre on exposed faces. Smaller strokes cross the broad sweeps.
  vec3 p = vPaper / 2.4;
  vec3 w = paperWeights;
  vec3 q = p * 0.143 + vOffset;
  vec2 broad = outpostBrush(q, w, mat2(0.97, -0.24, 0.24, 0.97));
  vec2 fleck = outpostBrush(2.36 * q + 0.37, w, mat2(0.76, 0.65, -0.65, 0.76));
  float pool = textureSize(tDabs, 0).x > 1 ? texture(tDabs, q * 1.24).r - 0.5 : 0.0;
  // Keep the pale reflector and concrete quiet, with most of the colour
  // variation on the larger painted metal panels.
  float amount = brushwork * panelBrush;
  #ifndef OUTPOST_IMPORTED
    amount *= 1.0 - 0.28 * smoothstep(0.36, 0.56, value);
  #endif
  float load = broad.r + 0.37 * fleck.r + 0.42 * pool;
  float warm = broad.g + 0.33 * fleck.g;
  float foot = 1.0 - smoothstep(0.0, 0.84, p.y + 0.62 * load);
  vec3 under = base * vec3(0.68, 0.76, 0.86) + vec3(0.021, 0.028, 0.039);
  vec3 body = mix(under, base, 0.63 + 0.26 * w.y);
  vec3 paint = mix(body, under * 0.69, 0.78 * smoothstep(0.04, 0.151, -load));
  paint = mix(paint, body * 1.24 + vec3(0.061, 0.061, 0.045), 0.80 * smoothstep(0.051, 0.146, load));
  paint *= 1.0 + vec3(0.19, 0.02, -0.19) * smoothstep(-0.16, 0.18, warm)
               + vec3(-0.15, 0.0, 0.18) * smoothstep(0.04, 0.18, -warm);
  // Stains run down the panels in broken brush strokes. Work a few
  // short marks of old primer through the paint near joins and feet.
  vec2 run = outpostBrush(q * vec3(2.6, 1.4, 2.6), w, mat2(0.03, 1.0, -1.0, 0.03));
  float stain = run.g * (1.0 - w.y) - 0.42 * load + 0.12 * foot;
  float rust = smoothstep(0.213, 0.35, stain);
  paint = mix(paint, vec3(0.201, 0.096, 0.052) * (0.87 + run.r), rust * 0.65);
  paint *= 1.0 - 0.34 * foot;

  #ifdef OUTPOST_EDGES
    // Pick out only part of a seam with the dry side of the brush.
    vec2 sides = min(vEdges.xz, vEdges.yw);
    float dist = min(sides.x, sides.y);
    float width = max(0.004, 0.045 + 0.086 * fleck.r + 0.07 * broad.g);
    float line = 1.0 - smoothstep(0.0, width, dist);
    float dry = smoothstep(0.02, 0.19, fleck.g + 0.5 * broad.r);
    float steel = smoothstep(0.044, 0.18, value);
    paint *= mix(0.73, 1.0, smoothstep(0.0, width * 2.6, dist));
    paint = mix(paint, vec3(0.54, 0.49, 0.35), line * dry * (0.19 + 0.42 * steel));
  #endif
  diffuseColor.rgb = max(vec3(0.003), mix(body, paint, amount));
}
`;

export function bindOutpostFinish(shader: THREE.WebGLProgramParametersWithUniforms, paint: OutpostFinish) {
  const { tint, grey, brush } = OUTPOST_FINISHES[paint];
  shader.uniforms.panelTint = { value: tint };
  shader.uniforms.panelGrey = { value: grey };
  shader.uniforms.panelBrush = { value: brush };
  const coordinates = /* glsl */ `
    varying vec3 vOffset;
    #ifdef OUTPOST_EDGES
      varying vec4 vEdges;
    #endif
  `;
  shader.vertexShader = coordinates + `
    #ifdef OUTPOST_EDGES
      attribute vec4 edges;
    #endif
  ` + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
    // Instance translations survive detail swaps and turntable rotation.
    vec2 origin = instanceMatrix[3].xz;
    vOffset = fract(vec3(origin, origin.x - origin.y) * vec3(0.1781, 0.2791, 0.3847));
    #ifdef OUTPOST_EDGES
      vEdges = edges;
    #endif
    #include <begin_vertex>
  `);
  shader.fragmentShader = coordinates + shader.fragmentShader
    .replace('void main() {', pigment + '\nvoid main() {')
    .replace('#include <color_fragment>', '#include <color_fragment>\n' + finish);
}
