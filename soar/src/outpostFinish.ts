import * as THREE from 'three';
import { MOSS_COORDS, MOSS_FOOTPRINT, MOSS_COLOUR } from './moss';
import { bindMoss, SATURATION, type MossPaint } from './plaster';
import { WEATHERED_METAL } from './weatheredMetal';

export type OutpostFinish = 'panel' | 'case' | 'dish';

// Shared by WebGL and the native material uniforms.
export const OUTPOST_FINISHES = {
  panel: { tint: new THREE.Vector3(0.89, 0.98, 1.05), grey: 0.19, brush: 1, roughness: 0.48 },
  dish: { tint: new THREE.Vector3(0.57, 0.59, 0.52), grey: 1, brush: 0.54, roughness: 0.62 },
  case: { tint: new THREE.Vector3(0.56, 0.64, 0.57), grey: 0.29, brush: 0.76, roughness: 0.56 },
};

// Project Soar's brush field in local metres so curved tanks and the
// turning reflector keep their strokes through the detail transition.
// The charcoal shader supplies vPaper, the dab volume and brush strength.
const pigment = /* glsl */ `
  #if defined(SOAR_PANEL) && defined(OUTPOST_EDGES)
    uniform highp sampler2DArray tWeather;
    ${WEATHERED_METAL}
  #endif
  #if defined(SOAR_PANEL) && defined(OUTPOST_MOSS) && defined(SOAR_SKY_ACCESS) && defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
    #define SOAR_DECK_BOUNCE
    // Reuse the vertex shader's light transform. The receiver and the
    // piece of roof reflecting onto it can be on opposite sides of a
    // shadow edge, even when the roof is outside the camera frustum.
    uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
    float deckBounce(vec3 p, vec3 n, float rise, float distanceM) {
      float local = 1. - smoothstep(8., 20., distanceM);
      vec2 border = abs(vBed.xz - 0.5);
      local *= 1. - smoothstep(0.38, 0.49, max(border.x, border.y));
      if (local <= 0. || beamDirection.y <= 0. || !receiveShadow) return 0.;
      // A short fan centred on the diffuse reflection, only on fixed
      // props with a known foot height. Lift off the deck to avoid
      // re-intersecting it at a low sun angle.
      vec2 travel = (0.29 + 0.63 * rise) * n.xz;
      p.xz += travel;
      p.y += 0.045 - rise;
      mat4 lightMap = directionalShadowMatrix[1];
      vec3 q = (lightMap * vec4(p, 1.)).xyz;
      vec3 d = (lightMap * vec4(-travel.y, 0., travel.x, 0.)).xyz * 0.57;
      float visible = 0.5 * texture(directionalShadowMap[1], q)
                    + 0.25 * texture(directionalShadowMap[1], q - d)
                    + 0.25 * texture(directionalShadowMap[1], q + d);
      if (visible <= 0.) return 0.;
      // The canopy changes much more slowly than the roof shadow.
      return local * visible * beamDirection.y * mix(1., canopyTransmission(p, 1.).y, cloudShade);
    }
  #endif
  uniform vec3 panelTint;
  uniform float panelGrey, panelBrush;
  #ifdef SOAR_PANEL
    uniform float panelRoughness;
  #endif
  vec2 outpostBrush(vec3 p, vec3 w, mat2 turn) {
    return texture2D(tActorBrush, turn * p.zy).rg * w.x
         + texture2D(tActorBrush, turn * p.xz).rg * w.y
         + texture2D(tActorBrush, turn * p.xy).rg * w.z - 0.5;
  }
`;

// All the paint, including dry highlights, receives the same light and
// shadows as the underlying metal. No screen-space grain or emissive rim.
const finish = /* glsl */ `
#ifdef SOAR_PANEL
  vec2 panelPressure;
  float panelPolish;
  #ifdef OUTPOST_EDGES
    float panelReach, panelUpright, panelLevel, panelDrag;
    vec2 panelMetal = vec2(0.);
  #endif
#endif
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
  #ifdef SOAR_PANEL
    // On the sides pull down the panel, across a lid and around the
    // shoulders of a pipe. The local projection follows moving props.
    vec3 d = p * vec3(0.26, 0.17, 0.24) + vOffset;
    mat2 tilt = mat2(0.99, -0.14, 0.14, 0.99);
    vec3 face = cross(dFdx(vViewPosition), dFdy(vViewPosition));
    float grazing = abs(dot(face, normalize(vViewPosition))) / max(1.e-12, length(face));
    float accent = 1. - smoothstep(0.09, 0.42, grazing);
    float turn = 0.;
    #ifdef OUTPOST_EDGES
      vec2 gaps = min(vEdges.xz, vEdges.yw);
      accent = max(accent, 1. - smoothstep(0.025, 0.16, min(gaps.x, gaps.y)));
      // Break the sky reflection where it meets the darker roof. Tilt
      // the boundary across a broad upright plate. A curved pipe uses
      // its lighting normal instead. Both stay in the prop's own space.
      panelReach = 1. - smoothstep(9., 28., length(vViewPosition));
      // Carry a thinner coat across the flat face between the edges.
      accent = max(accent, 0.63 * panelReach);
      float height = vEdges.z + vEdges.w;
      panelUpright = smoothstep(0.5, 1.05, height) * (1. - w.y);
      panelLevel = vEdges.z / max(0.01, height) + 0.061 * (vEdges.x - vEdges.y)
                 + dot(vOffset.xy - 0.5, vec2(0.12, 0.26));
      float change = max(1. - smoothstep(0.12, 0.32, abs(panelLevel - 0.62)),
                         1. - smoothstep(0.08, 0.27, panelLevel));
      turn = panelReach * mix(1. - smoothstep(0.84, 1., w.y), change, panelUpright);
    #endif
    // Share the lookup between wear and the light turning across metal.
    vec3 dx = dFdx(d), dy = dFdy(d);
    vec4 pigment = vec4(0.);
    if (accent > 0. || turn > 0.) {
      if (w.x > 0.) pigment += w.x * (textureGrad(tActorBrush, tilt * d.yz, tilt * dx.yz, tilt * dy.yz) - 0.502);
      if (w.y > 0.) pigment += w.y * (textureGrad(tActorBrush, tilt * d.xz, tilt * dx.xz, tilt * dy.xz) - 0.502);
      if (w.z > 0.) pigment += w.z * (textureGrad(tActorBrush, tilt * d.yx, tilt * dx.yx, tilt * dy.yx) - 0.502);
    }
    #ifdef OUTPOST_EDGES
      panelDrag = turn * dot(pigment.rab, vec3(1., 0.55, 0.53));
      // The edge accent changes with the eye. The chips must not.
      vec4 metalPaint = min(1., 1.35 * brushwork) * pigment;
    #endif
    pigment *= accent;
    vec2 broad = 0.59 * pigment.rg;
    vec2 fleck = 0.49 * pigment.ba;
    // Use the same pressure at the half-tone and on the lit metal. Keep
    // a clear light side, even on a long, nearly grazing plane.
    panelPressure = min(1., 1.35 * brushwork) * panelBrush
      * vec2(pigment.a, 0.39 * pigment.r + 0.24 * pigment.b);
  #else
    vec2 broad = outpostBrush(q, w, mat2(0.97, -0.24, 0.24, 0.97));
    vec2 fleck = outpostBrush(2.36 * q + 0.37, w, mat2(0.76, 0.65, -0.65, 0.76));
  #endif
  #ifdef SOAR_PANEL
    float pool = 0.;
  #else
    float pool = textureSize(tDabs, 0).x > 1 ? texture(tDabs, q * 1.24).r - 0.5 : 0.0;
  #endif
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
  #ifdef SOAR_PANEL
    panelPolish = amount * (0.34 * load - 0.08 * foot);
  #else
    // Stains run down the panels in broken brush strokes.
    vec2 run = outpostBrush(q * vec3(2.6, 1.4, 2.6), w, mat2(0.03, 1.0, -1.0, 0.03));
    float stain = run.g * (1.0 - w.y) - 0.42 * load + 0.12 * foot;
    float rust = smoothstep(0.213, 0.35, stain);
    paint = mix(paint, vec3(0.201, 0.096, 0.052) * (0.87 + run.r), rust * 0.65);
  #endif
  paint *= 1.0 - 0.34 * foot;

  #ifdef OUTPOST_EDGES
    // Pick out only part of a seam with the dry side of the brush.
    vec2 sides = min(vEdges.xz, vEdges.yw);
    float dist = min(sides.x, sides.y);
    float width = max(0.004, 0.045 + 0.086 * fleck.r + 0.07 * broad.g);
    float line = 1.0 - smoothstep(0.0, width, dist);
    float dry = smoothstep(0.02, 0.19, fleck.g + 0.5 * broad.r);
    float steel = smoothstep(0.044, 0.18, value);
    #ifdef SOAR_PANEL
      panelPolish += 0.16 * amount * line * dry * steel;
    #endif
    paint *= mix(0.73, 1.0, smoothstep(0.0, width * 2.6, dist));
    paint = mix(paint, vec3(0.54, 0.49, 0.35), line * dry * (0.19 + 0.42 * steel));
  #endif
  diffuseColor.rgb = max(vec3(0.003), mix(body, paint, amount));
  #if defined(SOAR_PANEL) && !defined(OUTPOST_IMPORTED)
    // Removing the graphite brightens the bare panels, especially on
    // the lid. Restore the cool slate undercoat before lighting.
    vec3 slate = mix(vec3(0.86, 0.89, 0.95), vec3(0.78, 0.88, 1.08), w.y);
    diffuseColor.rgb *= mix(vec3(1.), slate, min(1., 1.4 * amount));
    #ifdef OUTPOST_EDGES
      vec3 sheet = p / vec3(2.47, 2.16, 2.47) + vOffset;
      vec3 sx = dFdx(sheet), sy = dFdy(sheet);
      if (panelReach > 0. && vOxidation > 0.) {
        // Project down the sides and blend around elbows. Keep the
        // material in model space when the instance turns or moves.
        vec4 wear = vec4(0.);
        if (w.x > 0.) wear += w.x * textureGrad(tWeather, vec3(sheet.zy, 2.), sx.zy, sy.zy);
        if (w.y > 0.) wear += w.y * textureGrad(tWeather, vec3(sheet.xz, 2.), sx.xz, sy.xz);
        if (w.z > 0.) wear += w.z * textureGrad(tWeather, vec3(sheet.xy, 2.), sx.xy, sy.xy);
        // Keep narrow louvres from reading as a single corroded seam.
        float join = (1. - smoothstep(0.013, 0.127, dist)) * smoothstep(0.025, 0.17, height);
        float age = vOxidation + 0.09 * (vOffset.x - 0.5);
        panelMetal = weatherSteel(diffuseColor.rgb, wear, metalPaint,
          age, max(join, 0.52 * foot), 1. - w.y, panelReach);
        // Match the exposed steel and oxide on service pipes.
        panelPolish += 0.09 * panelMetal.y - 0.39 * panelMetal.x;
      }
    #endif
  #endif
}
`;

// Project each point onto the supporting slab. On a long container the
// two ends can meet different beds, with bare metal between them.
const climbingMoss = /* glsl */ `
  float bareMetal = 1.;
  if (gardens && vBed.w >= 0.) {
    vec3 p = vPropPoint.xyz;
    float rise = max(0., vPropPoint.w);
    vec3 foot = vec3(p.x, p.y - vPropPoint.w, p.z);
    vec3 patchUV = washCoords(foot, vPropFacade.xy, vBed.y);
    vec3 climbUV = patchUV + rise * vec3(0.015, 0.042, 0.);
    vec3 climbX = dFdx(climbUV), climbY = dFdy(climbUV);
    ${MOSS_COORDS}
    if (rise < 2.5 && all(lessThanEqual(abs(vBed.xz - 0.5), vec2(0.5)))) {
      // Resolve the contact at full resolution. A distant mip must not
      // move the slab, fill a hole, or reach a dish mounted on cargo.
      vec2 size = vec2(textureSize(gardenMap, 0).xy);
      float rows = size.y / size.x;
      vec2 uv = clamp(vBed.xz * size.x, vec2(0.5), vec2(size.x - 0.5));
      uv.y += mod(vBed.w, rows) * size.x;
      vec2 bed = gardenSample(textureLod(gardenMap, vec3(uv / size, floor(vBed.w / rows)), 0.));
      if (bed.x > 0. && abs(bed.y - vBed.y) < 0.10 * vPropFacade.z + 0.00001) {
        ${MOSS_FOOTPRINT}
        vec3 root = mossWash(patchUV, patchX, patchY, farPaint);
        float source = mossCover(bed.x, root, farPaint);
        if (source > 0.) {
          // Keep contact continuous. Vary the reach along the base and
          // break up the climbing edge with the same wash as the stone.
          float wet = smoothstep(-0.23, 0.3, root.b + 0.52 * root.g);
          float reach = 0.12 + source * bed.x * (0.45 + 1.89 * wet);
          float climb = rise / reach;
          float growth = bed.x * (1. - smoothstep(0.12, 1., climb));
          // Above the growing edge we can skip both 3D wash samples.
          if (growth > 0.) {
            vec3 drift = mossWash(climbUV, climbX, climbY, farPaint);
            float cover = min(source, mossCover(growth, drift, farPaint));
            if (cover > 0.) {
              ${MOSS_COLOUR}
              #ifdef SOAR_SKY_ACCESS
                // Carry the cool bed up the foot of each prop. Let just
                // the broken ends of the same dabs pick up a warmer green.
                float tuft = smoothstep(0.31, 0.85, climb + 0.65 * dab);
                float load = min(1., 1.45 * paint);
                moss *= mix(vec3(1.), vec3(0.69, 0.88, 1.17), load * (1. - tuft));
                moss += vec3(0.073, 0.092, 0.008) * tuft * smoothstep(0.02, 0.25, dab);
              #endif
              vec3 green = max(mix(vec3(luminance(moss)), moss, saturation), 0.) * 0.93;
              diffuseColor.rgb = mix(diffuseColor.rgb, green, cover);
              bareMetal = 1. - smoothstep(0., 0.18, cover);
            }
          }
        }
      }
    }
  }
`;

export function bindOutpostFinish(shader: THREE.WebGLProgramParametersWithUniforms, paint: OutpostFinish, moss?: MossPaint) {
  if (moss) {
    bindMoss(shader, moss);
    shader.uniforms.saturation = SATURATION;
    shader.fragmentShader = 'uniform float saturation;\n' + shader.fragmentShader;
  }
  const { tint, grey, brush } = OUTPOST_FINISHES[paint];
  shader.uniforms.panelTint = { value: tint };
  shader.uniforms.panelGrey = { value: grey };
  shader.uniforms.panelBrush = { value: brush };
  const coordinates = /* glsl */ `
    varying vec3 vOffset;
    #ifdef OUTPOST_MOSS
      varying vec4 vPropPoint, vBed;
      varying vec3 vPropFacade;
    #endif
    #ifdef OUTPOST_EDGES
      varying vec4 vEdges;
      #ifdef SOAR_PANEL
        varying float vOxidation;
      #endif
    #endif
  `;
  shader.vertexShader = coordinates + `
    #ifdef OUTPOST_MOSS
      attribute vec4 mossBase, mossAxes;
    #endif
    #ifdef OUTPOST_EDGES
      attribute vec4 edges;
      #ifdef SOAR_PANEL
        attribute float oxidation;
      #endif
    #endif
  ` + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
    // Instance translations survive detail swaps and turntable rotation.
    vec2 origin = instanceMatrix[3].xz;
    vOffset = fract(vec3(origin, origin.x - origin.y) * vec3(0.1781, 0.2791, 0.3847));
    #ifdef OUTPOST_MOSS
      vec3 delta = mat3(instanceMatrix) * position;
      vPropPoint = vec4(instanceMatrix[3].xyz + delta, delta.y);
      // The city turns and stretches each roof independently. The second
      // roof axis is perpendicular to the first, with its own scale.
      vec2 u = normalize(mossAxes.xy), v = vec2(-u.y, u.x);
      vBed = mossBase;
      vBed.xz += vec2(dot(delta.xz, mossAxes.xy), dot(delta.xz, v) * mossAxes.z);
      vPropFacade = vec3(mat2(u, v) * (vBed.xz - 0.5), mossAxes.w);
    #endif
    #ifdef OUTPOST_EDGES
      vEdges = edges;
      #ifdef SOAR_PANEL
        vOxidation = oxidation;
        // Non-box parts carry four ones. Keep their seam distances
        // above the wear threshold but outside the upright height range.
        if (all(equal(edges, vec4(1.)))) vEdges = vec4(0.25);
      #endif
    #endif
    #include <begin_vertex>
  `);
  shader.fragmentShader = coordinates + shader.fragmentShader
    .replace('void main() {', pigment + '\nvoid main() {')
    .replace('#include <color_fragment>', '#include <color_fragment>\n' + finish + (moss ? climbingMoss : ''));
}
