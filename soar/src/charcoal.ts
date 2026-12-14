import * as THREE from 'three';
import { castShadows } from './shadowColour';
import charcoalUrl from '../../src/brushes/charcoal.png?url';

// Nessa, the robot pool and the distant figures all draw on the same paper.
let paper: Promise<THREE.Texture> | undefined;
export function loadCharcoal() {
  return paper ??= new THREE.TextureLoader().loadAsync(charcoalUrl).then(grain => {
    grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
    grain.anisotropy = 4;
    return grain;
  });
}

// Keep the marks on the drawing as she moves. Sample the skinned meshes
// before deformation, and the simulated shawl in its woven coordinates.
const coordinates = /* glsl */ `
  #ifdef CHARCOAL_HAIR
    const float hair = 1.0;
  #else
    const float hair = 0.0;
  #endif
  varying vec3 vPaper;
  varying vec3 vProjection;
`;
const vertex = /* glsl */ `
  #ifdef CHARCOAL_METAL
    // The robot and its rigid props are modelled in metres. Match the
    // density of Nessa's marks in her larger bind pose, even after a drop.
    vPaper = position * 2.4;
    vProjection = abs(normal);
  #elif defined(USE_SKINNING)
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
    #if (defined(USE_SKINNING) && !defined(CHARCOAL_HAIR)) || defined(CHARCOAL_METAL)
      vec3 w = pow(vProjection, vec3(4.0));
      w /= max(0.001, w.x + w.y + w.z);
      return dot(w, vec3(texture2D(tCharcoal, p.zy).r, texture2D(tCharcoal, p.xz).r, texture2D(tCharcoal, p.xy).r));
    #else
      return texture2D(tCharcoal, p.xy).r;
    #endif
  }
`;

// Mute the olive paint before lighting, keeping the orange visor and cool joints.
const armor = /* glsl */ `
  #if defined(CHARCOAL_METAL) && !defined(CHARCOAL_PROP)
    vec3 paint = diffuseColor.rgb;
    float olive = smoothstep(0.0, 0.12, (paint.g - max(paint.r, paint.b)) / max(0.001, paint.g));
    float grey = dot(paint, vec3(0.2126, 0.7152, 0.0722));
    diffuseColor.rgb = mix(paint, vec3(grey), 0.62 * olive);
  #endif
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
  grain = mix(grain, 0.21 * tooth + 0.15 * smudge + 0.89 * stroke, hair);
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
  float viewDot = dot(normal, geometryViewDir);
  float facing = abs(viewDot);
  float face = smoothstep(0.83, 1.0, skin);
  // The portrait has flattened lighting normals. Seen from the side the
  // whole nose reads as an edge, so reserve contour ink for the outer jaw
  // and temples. The texture already carries the lines inside the face.
  float features = face * smoothstep(0.105, 0.228, vPaper.z) * smoothstep(3.5, 3.63, vPaper.y);
  float plane = max(face * smoothstep(0.15, 0.76, facing), 0.9 * features);
  // Leave a quiet wash across the bridge and inner eyes even in side
  // light. Fade it out above the drawn tip and towards the cheekbones.
  float wash = face * (1.0 - smoothstep(0.04, 0.19, abs(vPaper.x)))
    * smoothstep(3.71, 3.77, vPaper.y) * (1.0 - smoothstep(3.89, 4.05, vPaper.y));

  // Let less grain break up the shadow on Nessa's skin, cloth and hair.
  float distanceToLight = light - 0.285 + 0.24 * plane;
  float transition = 1.0 - smoothstep(0.03, 0.29, abs(distanceToLight));
  float shadowGrain = grain;
  vec2 ramp = vec2(-0.044, 0.045);
  #ifndef CHARCOAL_METAL
    shadowGrain *= 0.45;
    float feather = clamp(0.5 * fwidth(distanceToLight), 0.065, 0.13);
    ramp = vec2(-feather, feather);
  #endif
  float rubbed = distanceToLight + (0.56 - 0.23 * skin + 0.17 * stroke) * shadowGrain;
  float lit = smoothstep(ramp.x, ramp.y, rubbed);
  float deep = 1.0 - smoothstep(-0.29, -0.02, light + 0.22 * shadowGrain);
  // Lift the two shadow tones without washing out the graphite contours.
  vec3 shadow = vec3(0.68, 0.59, 0.57) - deep * vec3(0.19, 0.17, 0.12);
  vec3 tone = mix(shadow, vec3(1.12, 1.05, 0.96), lit);
  tone = mix(tone, vec3(1.03, 1.0, 0.96), 0.19 * skin + 0.52 * plane + 0.26 * wash);
  float pressure = (0.14 + 0.16 * (1.0 - lit) + 0.79 * transition) * (1.0 - 0.46 * skin - 0.26 * plane - 0.23 * wash);
  tone *= mix(vec3(1.0), vec3(1.01, 0.955, 0.85), skin);
  #if defined(CHARCOAL_PROP) && !defined(USE_COLOR)
    // Only the plain fallback needs painted bands.
    // On broad flat surfaces the light rarely changes. Rub in the graphite
    // and break the edges of two painted bands with the same dry strokes.
    pressure = max(pressure, 0.72);
    float along = vPaper.z - 0.32 * vPaper.y;
    float blur = max(0.004, fwidth(along));
    along += grain * 0.036;
    tone *= 1.0 - 0.5 * smoothstep(0.68 - blur, 0.68 + blur, abs(along));
    float stripe = min(abs(along + 0.774) - 0.031, abs(along + 0.855) - 0.011);
    float chalk = (1.0 - smoothstep(-blur, blur, stripe)) * (1.0 - smoothstep(0.03, 0.16, blur));
    tone *= mix(vec3(1.0), vec3(8.2, 3.8, 1.2), chalk);
  #endif

  #ifdef CHARCOAL_METAL
    // Two sharp graphite strokes on the metal, interrupted by the grain.
    float edge = 0.93 * (1.0 - smoothstep(0.105, 0.188, facing + 0.15 * grain));
    float pencil = 1.0 - smoothstep(0.01, 0.044, abs(facing - 0.235 + 0.09 * smudge));
    tone *= 1.0 - 0.49 * pencil * smoothstep(-0.24, 0.06, stroke);
  #else
    // One soft contour on Nessa. Fade it as the change across a pixel
    // exceeds the stroke's half-width. Measure before abs so a pixel
    // straddling the silhouette doesn't look flat and flash dark.
    const float halfWidth = 0.16;
    float coverage = halfWidth / (halfWidth + fwidth(viewDot));
    float rim = 1.0 - smoothstep(0.0, 2.0 * halfWidth, facing);
    float edge = (0.65 - 0.25 * hair) * (1.0 - features) * rim * coverage;

    // Silver pigment shares the cloth's light and half-tone. Cool its
    // shadow without putting any of the blocked sunlight back into it.
    tone *= mix(vec3(1.0), vec3(0.94, 1.08, 1.24), hair * (1.0 - lit));
    // Keep the portrait readable and the lower folds open. Catch the sky
    // on upward-facing curves just inside the graphite silhouette. Both
    // washes follow the probe, so neither shines through the ink at night.
    float up = dot(normal, viewMatrix[1].xyz);
    float below = 0.5 - 0.5 * up;
    float bounce = (0.30 + 0.16 * deep) * (0.55 + below);
    float reflected = 0.22 + 0.24 * plane + bounce * (1.0 - lit) * (1.0 - plane);
    float skyEdge = (1.0 - smoothstep(0.02, 0.55, facing)) * smoothstep(-0.32, 0.63, up);
    outgoingLight += reflectedLight.indirectDiffuse * (reflected
      + vec3(0.58, 0.73, 1.0) * skyEdge * (1.0 - plane));
  #endif
  // The sky probe can be deeply violet. Let the light set the value
  // without losing the warm skin and neutral silver of the hair.
  vec3 albedo = max(diffuseColor.rgb, vec3(0.0001));
  vec3 illumination = outgoingLight / albedo;
  float value = dot(illumination, vec3(0.28, 0.58, 0.14));
  outgoingLight = mix(outgoingLight, diffuseColor.rgb * value, 0.39 + 0.43 * skin + 0.53 * hair);
  #ifdef USE_LIGHT_PROBES
    tone *= 0.78;
  #endif
  tone *= 1.0 + pressure * mix(grain, shadowGrain, max(transition, 1.0 - lit)) * (1.0 - 0.45 * hair);
  tone *= 1.0 - edge;
  outgoingLight *= max(vec3(0.035), tone);
`;

/** Keep the glTF colour atlas and let the charcoal washes supply the lighting. */
export function charcoalMesh(mesh: THREE.SkinnedMesh, grain: THREE.Texture, surface?: string) {
  const draw = (m: THREE.Material) => {
    const s = m as THREE.MeshStandardMaterial;
    if (s.map) s.map.anisotropy = 8;
    const flat = new THREE.MeshLambertMaterial({ map: s.map, color: s.color, alphaTest: s.alphaTest, side: s.side });
    return charcoalMaterial(flat, grain, surface ?? s.name);
  };
  mesh.material = Array.isArray(mesh.material) ? mesh.material.map(draw) : draw(mesh.material);
}

export function charcoalMaterial(material: THREE.MeshLambertMaterial, grain: THREE.Texture, name = '') {
  if (name === 'metal' || name === 'prop') material.defines = { ...material.defines, CHARCOAL_METAL: '' };
  if (name === 'prop') material.defines!.CHARCOAL_PROP = '';
  if (name === 'hair') material.defines = { ...material.defines, CHARCOAL_HAIR: '' };
  material.onBeforeCompile = (shader) => {
    if (name === 'metal' || name === 'prop') castShadows(shader);
    else {
      // Nessa never casts into the city maps. Offsetting a sample along
      // each lock's normal by the wall bias splits a single shadow edge.
      shader.vertexShader = shader.vertexShader.replace('#include <shadowmap_vertex>',
        '#undef HAS_NORMAL\n#include <shadowmap_vertex>');
    }
    if (name === 'hair') {
      // A strand can cover just one MSAA sample. Use that coverage for
      // depth, shadow and lighting instead of extrapolating off the strip.
      for (const part of ['logdepthbuf', 'shadowmap', 'normal'] as const) {
        const vs = `${part}_pars_vertex` as const, fs = `${part}_pars_fragment` as const;
        shader.vertexShader = shader.vertexShader.replace(`#include <${vs}>`, THREE.ShaderChunk[vs].replaceAll('varying ', 'centroid varying '));
        shader.fragmentShader = shader.fragmentShader.replace(`#include <${fs}>`, THREE.ShaderChunk[fs].replaceAll('varying ', 'centroid varying '));
      }
      // Light neighbouring strips as one mass. Blend in the rounded
      // crown in bind space so the normals follow the skinned locks.
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', /* glsl */ `
        vec3 crown = vec3(position.x, max(position.y - 3.92, 0.0), position.z + 0.1);
        vec3 objectNormal = mix(normal, crown * inversesqrt(max(dot(crown, crown), 1e-6)), 0.72);
      `);
    }
    shader.uniforms.tCharcoal = { value: grain };
    shader.uniforms.skin = { value: name === 'portrait' ? 1 : /^(skin|feet|face)$/.test(name) ? 0.72 : 0 };
    shader.vertexShader = coordinates + shader.vertexShader.replace('#include <begin_vertex>', vertex + '\n#include <begin_vertex>');
    shader.fragmentShader = coordinates + marks + shader.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + armor)
      .replace('#include <opaque_fragment>', shade + '\n#include <opaque_fragment>');
  };
  return material;
}
