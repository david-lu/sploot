import * as THREE from 'three';
import { ACTOR_SHADOW_GLSL } from './actorShadows';
import { BRUSHWORK } from './brushstroke';
import { CLOUD_DIRECTION_GLSL } from './cloudLighting';
import { PAINTED_SKY_GLSL, type PaintedSky } from './paintsky';
import { SHADE_RESPONSE_GLSL } from './shadeResponse';

export const SHADOW_FROM = 60;
export const SHADOW_BRUSH = {
  shadowBrush: true, shadowBrushAmount: 0.8, shadowBrushSize: 1, shadowBrushSoft: 0.65, shadowBrushVariation: 0.9,
};
// Previous renderer values, also used for scenes saved before these controls existed.
export const LIGHT_AND_SHADE = {
  ...SHADOW_BRUSH,
  distantSunlight: 0, buildingBounce: 0,
  sunIntensity: 1, buildingSpecular: 1, cloudShadowStrength: 0.5, localShadowDepth: 0.2,
  localShadowStart: SHADOW_FROM, lightSkyFade: 780,
  skyShadowContrast: 0.45, skyShadowFill: 1, hazeLiftLimit: 0.07, hazeHighlightFade: 0, cloudShadeMix: 0, skyHazeMix: 0,
};
// Neutral defaults for older custom scenes and standalone materials.
export const BUILDING_LIGHT_DEFAULTS = {
  facadeContrast: 0,
  directionalBuildings: 0, buildingAwayLit: '#ffffff', buildingAwayShade: '#ffffff',
  buildingAwaySunlight: 1, buildingAwayBounce: 1, buildingAwaySpecular: 1,
  windowDepth: 0.46, buildingAwayWindowDepth: 0.46, windowFadeDistance: 2000,
};
export const DEFAULT_LOCAL_SHADOW_FADE = 1500;
export const LOCAL_SHADOW_FADE = new THREE.Uniform(DEFAULT_LOCAL_SHADOW_FADE);
export const LOCAL_SHADOW_OPACITY = new THREE.Uniform(1);

// The surface materials and the later actor/cloud pass shade the same point.
export const SHADOW_UNIFORMS = {
  castStrength: new THREE.Uniform(1),
  /** Soar2: how wide the sun's disc is for the near shadow. Zero keeps the fixed filter. */
  sunSoftness: new THREE.Uniform(0),
  /** Soar2: stop a soft shadow lookup once the remaining reads cannot change it. */
  shadowExits: new THREE.Uniform(false),
  /** Soar2: the part of the player's map that her shadow covers, and the depth where it starts. */
  playerCast: new THREE.Uniform(new THREE.Vector4(-1e9, -1e9, 1e9, 1e9)),
  playerCastFront: new THREE.Uniform(-1e9),
  tDabs: new THREE.Uniform<THREE.Data3DTexture | null>(null),
  shadowBrushAmount: new THREE.Uniform(SHADOW_BRUSH.shadowBrushAmount),
  shadowBrushSize: new THREE.Uniform(SHADOW_BRUSH.shadowBrushSize),
  shadowBrushSoft: new THREE.Uniform(SHADOW_BRUSH.shadowBrushSoft),
  shadowBrushVariation: new THREE.Uniform(SHADOW_BRUSH.shadowBrushVariation),
  tPlayer: new THREE.Uniform<THREE.DepthTexture | null>(null),
  playerViewProj: new THREE.Uniform(new THREE.Matrix4()), playerOn: new THREE.Uniform(0),
  playerBias: new THREE.Uniform(0.0004), sunShare: new THREE.Uniform(0),
  soldierViewProj: new THREE.Uniform(new THREE.Matrix4()), soldiersOn: new THREE.Uniform(0),
  localShadowFade: LOCAL_SHADOW_FADE,
  localShadowOpacity: LOCAL_SHADOW_OPACITY,
  distantSunlight: new THREE.Uniform(LIGHT_AND_SHADE.distantSunlight),
  soarFadeFrom: new THREE.Uniform(4000),
  buildingSpecular: new THREE.Uniform(LIGHT_AND_SHADE.buildingSpecular),
  surfaceWetness: new THREE.Uniform(0),
  surfaceSpecularity: new THREE.Uniform(1),
  buildingBounce: new THREE.Uniform(LIGHT_AND_SHADE.buildingBounce),
  facadeContrast: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.facadeContrast),
  directionalBuildings: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.directionalBuildings),
  buildingAwayLit: new THREE.Uniform(new THREE.Vector3(1, 1, 1)),
  buildingAwayShade: new THREE.Uniform(new THREE.Vector3(1, 1, 1)),
  buildingAwaySunlight: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.buildingAwaySunlight),
  buildingAwayBounce: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.buildingAwayBounce),
  buildingAwaySpecular: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.buildingAwaySpecular),
  windowDepth: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.windowDepth),
  buildingAwayWindowDepth: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.buildingAwayWindowDepth),
  windowFadeDistance: new THREE.Uniform(BUILDING_LIGHT_DEFAULTS.windowFadeDistance),
  localShadowDepth: new THREE.Uniform(LIGHT_AND_SHADE.localShadowDepth),
  localShadowStart: new THREE.Uniform(LIGHT_AND_SHADE.localShadowStart),
  lightSkyFade: new THREE.Uniform(LIGHT_AND_SHADE.lightSkyFade),
  skyShadowContrast: new THREE.Uniform(LIGHT_AND_SHADE.skyShadowContrast),
  skyShadowFill: new THREE.Uniform(LIGHT_AND_SHADE.skyShadowFill),
  localBounceGain: new THREE.Uniform(new THREE.Vector3(1, 1, 1)),
  bounceShift: new THREE.Uniform(new THREE.Vector3()),
  cloudShadowColour: new THREE.Uniform(new THREE.Vector4(1, 1, 1, 0)),
  awayShadowColour: new THREE.Uniform(new THREE.Vector4(1, 1, 1, 0)),
  skyShadows: new THREE.Uniform(true),
  skyShadowDarkenFactor: new THREE.Uniform(0),
  lightSkyBlend: new THREE.Uniform(0),
  shadowByHeight: new THREE.Uniform(true),
  naturalLight: new THREE.Uniform(false),
  shadowSun: new THREE.Uniform(new THREE.Vector3(0, 1, 0)),
};

// A forward renderer may supply cloud transmission in the material, while
// the direct and indirect contributions are still separate.
export interface SunFilter {
  glsl: string;
  uniforms: Record<string, THREE.Uniform>;
}
let sunFilter: SunFilter | undefined;
export function bindSunFilter(filter: SunFilter) {
  sunFilter = filter;
}

/** Recompile after a switch changes code inside onBeforeCompile. Three cannot
 * see that text, so the defines also give the programs a key of their own. */
export function rebuildSurfaces(scene: THREE.Scene, defines: Record<string, number>) {
  const seen = new Set<THREE.Material>();
  scene.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (seen.has(material) || !(material instanceof THREE.MeshLambertMaterial)) continue;
      seen.add(material);
      material.defines = { ...material.defines, ...defines };
      material.needsUpdate = true;
    }
  });
}

export function bindShadowSky(sky: PaintedSky, sun: THREE.Vector3, naturalLight = false) {
  sunFilter = undefined;
  SHADOW_UNIFORMS.naturalLight.value = naturalLight;
  Object.assign(SHADOW_UNIFORMS, Object.fromEntries(sky.uniforms));
  SHADOW_UNIFORMS.shadowSun.value = sun;
}

// The bright patch of sky in shapeSkyFill is perpendicular to the sun.
// Use the same bearing on both sides of a tower, including in full shade.
export const FACADE_LIGHT_GLSL = /* glsl */ `
  uniform float facadeContrast;
  float facadeValue(vec2 wall, vec2 sun) {
    // Follow the projected sun on lit planes and the side of the sky
    // in shade. The side light breaks ties when sunlight is symmetric.
    float horizontal = length(sun);
    vec2 azimuth = sun / max(0.001, horizontal);
    float facing = dot(wall, azimuth);
    float side = dot(wall, vec2(azimuth.y, -azimuth.x));
    float direct = 1.0 - smoothstep(0.44, 0.91, facing - 0.30 * side);
    float fill = smoothstep(-0.72, 0.72, side);
    float weight = mix(fill, direct, smoothstep(-0.50, 0.45, facing));
    return 1.0 - 0.65 * facadeContrast * weight * smoothstep(0.0, 0.45, horizontal);
  }
`;

// Both the detailed city and the skyline receive the same incident sunlight.
// Preserve its luminance when filtering the hue, then apply the artist's gain.
export const BUILDING_SUN_GLSL = /* glsl */ `
  uniform float directionalBuildings, buildingAwaySunlight;
  uniform vec3 buildingAwayLit;
  vec3 buildingSunGain(vec3 sunlight, float away) {
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec3 filterRGB = buildingAwayLit * (dot(sunlight, Y) / max(dot(sunlight * buildingAwayLit, Y), 1e-6));
    return mix(vec3(1.0), filterRGB * buildingAwaySunlight, away);
  }
`;

export const SHADOW_COLOUR_GLSL = /* glsl */ `
  ${PAINTED_SKY_GLSL}
  ${SHADE_RESPONSE_GLSL}
  ${CLOUD_DIRECTION_GLSL}
  uniform float localShadowFade, localShadowOpacity, skyShadowDarkenFactor, lightSkyBlend;
  uniform float localShadowDepth, localShadowStart, lightSkyFade, skyShadowContrast, skyShadowFill;
  uniform float buildingBounce;
  uniform bool skyShadows, shadowByHeight;
  uniform vec3 shadowSun, localBounceGain, bounceShift;
  uniform vec4 cloudShadowColour, awayShadowColour;
  #ifdef CITY_SHELTER
    ${BUILDING_SUN_GLSL}
    ${FACADE_LIGHT_GLSL}
    uniform float buildingAwayBounce, buildingAwaySpecular;
    uniform float windowDepth, buildingAwayWindowDepth, windowFadeDistance;
    uniform vec3 buildingAwayShade;

    struct WallLight {
      float value;
      float transmission;
    };
    WallLight wallLight(vec3 n, vec2 sun, float facing) {
      float vertical = 1.0 - abs(n.y);
      if (vertical <= 0.001 || dot(n.xz, n.xz) < 1e-6) return WallLight(1.0, 1.0);
      // Look along the surface in both directions. A jamb runs from
      // sheltered space to open sky. Its opening faces the less covered
      // end. An exposed wall keeps its own normal at any orientation.
      // shelterChange normalizes in cell space. Only the opening itself
      // needs a unit tangent in metres.
      vec2 tangent = vec2(-n.z, n.x);
      float change = shelterChange(tangent);
      float value = facadeValue(n.xz, sun);
      if (abs(change) <= 0.25) return WallLight(mix(1.0, value, vertical), 1.0);
      float recess = smoothstep(0.25, 0.70, abs(change)) * vertical;
      vec2 opening = normalize(tangent) * sign(change);
      value = mix(value, facadeValue(opening, sun), recess);
      value = mix(1.0, value, vertical) * (1.0 - 0.45 * facadeContrast * recess);
      // Limit the beam on a return to the projected area of its opening.
      // A wall facing away from the sun admits no direct light through it.
      float aperture = clamp(dot(opening, sun) / max(facing, 1e-5), 0.0, 1.0);
      return WallLight(value, mix(1.0, aperture, recess));
    }
  #endif
  vec3 skyAtHeight(float height, vec3 ray) {
    float band = mix(0.25, 0.80, smoothstep(0.0, 1000.0, height));
    return skyWithEdits(mix(paintHorizon, paintMid, band), ray, vec3(0.0, 1.0, 0.0),
      normalize(shadowSun), 0.3 * band / paintBand.x);
  }
  // Share the view across the facade, its outlines and the sky tint.
  struct ShadowView {
    vec3 ray;
    float distanceToEye;
    float bearing;
  };
  ShadowView shadowView(vec3 fromEye) {
    float distanceToEye = length(fromEye);
    vec3 ray = fromEye / max(distanceToEye, 1e-6);
    return ShadowView(ray, distanceToEye, cloudAway(ray, shadowSun));
  }
  const float lightStart = ${SHADOW_FROM.toFixed(1)};
  vec3 paintShadow(vec3 lit, float strength, float blocked, vec3 sky, ShadowView view, float height, float normalY, float shelter, float coverage, float daylight, float keepHue) {
    // Only the surface pass supplies daylight. Cloud cover must never add
    // the light blend a second time.
    float shade = smoothstep(0.0, 0.65, strength);
    #ifdef CITY_SHELTER
      // A small projected area reduces irradiance without turning the
      // sun's colour into the shadow swatch.
      shade *= mix(blocked, 1.0, abs(normalY));
    #endif
    float lightAmount = daylight > 0.0 ? lightSkyBlend * (1.0 - shade) : 0.0;
    if (strength <= 0.0 && lightAmount <= 0.0) return lit;
    float light = max(1.0 - strength, 0.0);
    // Deepen the local colour in stops, keeping the bounce under cover.
    float localLight = mix(pow(light, 1.0 + localShadowDepth), light, shelter);
    // Only replace the blocked share of direct light. The sky endpoint
    // and the unshadowed portion of a translucent shadow keep their colours.
    // A roof sees sky, a wall sees both hemispheres, and a soffit sees
    // mostly reflected light. Recesses see less of the bright cloud deck.
    float below = 0.5 * (1.0 - normalY) * (1.0 - shelter);
    vec3 bounce = mix(vec3(1.0), localBounceGain * (1.0 + below * bounceShift), blocked);
    vec3 local = lit * mix(vec3(1.0), localLight * bounce, localShadowOpacity);
    // Keep the material's value and the contrast of its recesses. The
    // shadow's hue follows the bank, as far as the paint lets it (see
    // shadeResponse.ts). Direct glints are added later.
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec3 cloudInk = mix(cloudShadowColour.rgb, awayShadowColour.rgb, view.bearing * awayShadowColour.a);
    float matchCloud = cloudShadowColour.a * shade;
    local = mix(local, shadeHue(local, cloudInk, keepHue), matchCloud * localShadowOpacity);
    #ifdef CITY_SHELTER
      // Open surfaces see the bright sky and cloud deck even where the sun
      // is blocked. Return part of the missing diffuse light before the
      // local paint fades to sky. Rooms see much less of that broad source.
      // Anything that sees half the sky or more gets the full return: an
      // open floor under a cast shadow as much as a wall or a ramp. Faces
      // that turn downward see less of it, and a soffit none.
      float open = clamp(1.0 + normalY, 0.0, 1.0);
      // The probe gives irradiance, daylight is divided by pi. Ease
      // the return to zero below roughly one third sky contribution.
      float available = clamp(dot(sky, Y) / max(daylight, 1e-6), 0.0, 1.0);
      float away = directionalBuildings * view.bearing;
      float bounceGain = mix(1.0, buildingAwayBounce, away);
      float amount = min(1.0, buildingBounce * bounceGain) * open * available * paintOn * paintDay;
      float oppositeValue = dot(paintAnti, Y);
      vec3 opposite = oppositeValue > 1e-6 ? paintAnti / oppositeValue : vec3(1.0);
      vec3 reflected = mix(opposite, cloudInk, cloudShadowColour.a);
      vec3 hue = mix(vec3(1.0), reflected, 0.48);
      float value = dot(local, Y);
      local = mix(local, shadeHue(local, hue, keepHue), amount * shade * localShadowOpacity);
      // A fixed share of the gap preserves ordering under a cast shadow.
      float gap = max(dot(lit, Y) - value, 0.0);
      local += hue * (gap * 0.34 * amount * (1.0 - 0.76 * shelter));
      // Keep the value and some of the material colour. The existing
      // distance blend below takes both shadow colours to the same sky.
      local = mix(local, shadeHue(local, buildingAwayShade, keepHue), 0.65 * away * shade * localShadowOpacity);
    #endif
    float distanceToEye = view.distanceToEye;
    // A long local shadow range must not delay the independent light tint.
    if ((!skyShadows || distanceToEye <= localShadowStart)
        && (lightAmount <= 0.0 || distanceToEye <= lightStart)) return local;

    // The far endpoint uses the painted sky, falling back to the light probe at night.
    vec3 tint = max(sky, 0.0) / 3.14159265;
    if (paintOn > 0.5 && paintDay > 0.0) {
      vec3 painted = shadowByHeight ? skyAtHeight(height, view.ray)
        : paintedSky(view.ray, vec3(0.0, 1.0, 0.0), normalize(shadowSun), false);
      tint = mix(tint, painted, paintDay);
    }
    tint *= coverage;
    vec3 lightTint = tint;
    tint = mix(tint, cloudInk * dot(tint, Y), matchCloud);
    if (shadowByHeight || paintOn < 0.5) {
      // Keep modelling the wall even when the sky is the limiting colour.
      // A flat sky ceiling let adjacent faces reach the same value, then
      // the extra haze in shade could lift the darker face above its neighbour.
      float value = dot(lit, Y), skyValue = dot(tint, Y);
      float fill = skyShadowFill * min(0.11 * skyValue, 0.35 * value);
      tint *= min(1.0 - skyShadowContrast * strength, (value * light + fill) / max(skyValue, 1e-6));
      lightTint *= min(1.0, 0.4 * daylight / max(skyValue, 1e-6));
      lightAmount *= 0.65 * paintDay;
    }
    // Preserve the sunlit share of a penumbra. Only distance chooses between
    // the two shadow treatments, independent of material brightness.
    vec3 skyShadow = mix(lit * light, tint * (1.0 - skyShadowDarkenFactor), shade);
    float t = skyShadows ? smoothstep(localShadowStart, localShadowFade, distanceToEye) : 0.0;
    vec3 shadow = mix(local, skyShadow, t);
    if (lightAmount <= 0.0 || distanceToEye <= lightStart) return shadow;
    return mix(shadow, lightTint, lightAmount * smoothstep(lightStart, lightSkyFade, distanceToEye));
  }
`;

const SUN_REFLECTION_GLSL = /* glsl */ `
  uniform float buildingSpecular, distantSunlight, soarFadeFrom;
  #ifdef CITY_PLASTER
    // Project along the upright face and lay the brush flat on the roof.
    // Both layers stay fixed to the building while the highlight moves.
    float wallStroke(vec3 p, vec3 n, float footprint) {
      if (brushwork <= 0.0 || footprint >= 2.0) return 0.0;
      vec2 uv = abs(n.y) > 0.75 ? p.xz : vec2(p.x - p.z, p.y);
      float texels = footprint * float(textureSize(plaster, 0).x);
      float body = textureLod(plaster, uv / 10.0, log2(max(1.0, texels / 10.0))).a;
      float tips = textureLod(plaster, uv / 3.7, log2(max(1.0, texels / 3.7))).a;
      float ink = body - 0.5 + 0.55 * (tips - 0.5);
      return brushwork * (1.0 - smoothstep(0.35, 2.0, footprint)) * clamp(3.35 * ink, -1.0, 1.0);
    }
  #endif
  vec3 sunReflection(vec3 n, vec3 eye, vec3 beam, float polish, float dab, vec3 sun, float facing) {
    float wall = 1.0 - smoothstep(0.15, 0.75, abs(n.y));
    #ifdef CITY_CONCRETE
      // Keep the strong glints outside. Window reveals and cut floors
      // would otherwise flash through every opening in the distance.
      polish *= smoothstep(0.20, 0.43, dot(n.xz, vFacade));
      // Most towers share the same four normals. Round the reflection
      // toward each outside corner so it travels across a sunlit face.
      vec2 tangent = vec2(-n.z, n.x);
      float across = dot(vFacade, tangent);
      n.xz += wall * tangent * across * (0.28 + 1.5 * across * across);
      n = normalize(n);
    #endif
    vec3 gap = reflect(-sun, n) - eye;
    float low = 1.0 - smoothstep(0.08, 0.55, sun.y);
    // A broad sheen on rough paint, with a much tighter reflection on
    // smooth patches. Stretch the latter vertically along the facade.
    float sheen = exp2(-14.0 * dot(gap, gap));
    float streak = exp2(-90.0 * dot(gap.xz, gap.xz) - 10.0 * gap.y * gap.y);
    streak = brushedLobe(streak, dab);
    float glint = streak * streak * streak * streak;
    float edge = 1.0 - facing;
    float fresnel = 1.0 + 2.0 * edge * edge * edge;
    float visible = smoothstep(0.0, 0.09, facing) * smoothstep(0.0, 0.035, sun.y);
    // Preserve the low sun's colour as the tone curve rolls the core toward white.
    float peak = max(max(beam.r, beam.g), max(beam.b, 1e-5));
    beam *= mix(vec3(1.0), beam / peak, 0.85 * low);
    return beam * visible * fresnel * (0.026 * brushedLobe(sheen, dab)
      + wall * mix(0.015, 1.0, low) * polish * (1.0 + 0.85 * dab) * (0.8 * streak + 8.0 * glint));
  }
`;

// Surface paint shared by the city, characters, props and foliage.
const SURFACE_PAINT_GLSL = /* glsl */ `
  uniform highp sampler3D tDabs;
  uniform float brushwork, surfaceWetness, surfaceSpecularity;
  uniform vec3 wetSun;
  // The same patch of paint catches both the sun and the sky. Crossfade
  // fixed sizes as the drops, pools and finally whole storeys recede.
  float dabLayer(vec3 p, float scale, float texels) {
    return textureLod(tDabs, p * scale, log2(max(1.0, texels * scale))).r;
  }
  float reflectionDabs(vec3 p, float footprint) {
    float size = float(textureSize(tDabs, 0).x);
    if (brushwork <= 0.0 || size < 2.0 || footprint >= 5.0) return 0.0;
    vec3 q = p + 0.31 * p.yzx - 0.19 * p.zxy;
    float texels = size * footprint;
    float far = smoothstep(0.22, 0.95, footprint);
    float ink = 0.5;
    if (far < 1.0) ink = dabLayer(q, 0.105, texels);
    if (far > 0.0) ink = mix(ink, dabLayer(q.yzx, 0.018, texels), far);
    if (footprint < 0.16) {
      float drops = dabLayer(q.zxy + 0.49, 0.76, texels);
      ink = mix(ink, drops, 0.68 * (1.0 - smoothstep(0.025, 0.16, footprint)));
    }
    float strength = brushwork * (1.0 - smoothstep(2.0, 5.0, footprint));
    return strength * (2.0 * smoothstep(0.34, 0.66, ink) - 1.0);
  }
  // Widen and narrow the shoulder of a highlight. This stays monotone
  // from zero to the peak, without throwing light far off the mirror angle.
  float brushedLobe(float lobe, float dab) {
    return lobe + 0.85 * dab * lobe * (1.0 - lobe);
  }
  // A thin film catches the sky at grazing angles even under a cast shadow.
  // Only the directional highlight needs a clear path to the sun.
  vec3 wetReflection(vec3 n, vec3 eye, vec3 sky, vec3 beam, float gloss, float dab, float roughness) {
    vec3 reflected = reflect(-eye, n);
    float edge = 1.0 - clamp(dot(n, eye), 0.0, 1.0);
    float fresnel = 0.044 + 0.72 * edge * edge * edge * edge;
    float openSky = smoothstep(-0.55, 0.14, reflected.y);
    // Keep the faint head-on fill quiet. The paint shows in the stronger
    // sky reflection seen across a wet roof or around a curved surface.
    float skyDab = dab * smoothstep(0.0, 0.45, edge);
    vec3 shine = max(sky, 0.0) * (0.31831 * fresnel * openSky * (1.0 + 0.85 * skyDab));
    float beamSide = smoothstep(0.0, 0.12, dot(n, wetSun)) * smoothstep(0.0, 0.04, wetSun.y);
    vec3 gap = reflected - wetSun;
    // Water smooths some of the underlying texture. Keep the original
    // film at 0.5 and spread the core over rougher paint.
    float focus = 1.5 - roughness;
    float lobe = brushedLobe(exp2(-12.0 * focus * dot(gap, gap)), dab);
    float core = lobe * lobe * lobe;
    shine += beam * (beamSide * focus * (0.055 * lobe + 0.46 * core * core) * (1.0 + 3.0 * fresnel) * (1.0 + 0.85 * dab));
    return surfaceSpecularity * surfaceWetness * gloss * shine;
  }
`;

export function surfacePaint(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.tDabs = SHADOW_UNIFORMS.tDabs;
  shader.uniforms.brushwork = BRUSHWORK;
  shader.uniforms.surfaceWetness = SHADOW_UNIFORMS.surfaceWetness;
  shader.uniforms.surfaceSpecularity = SHADOW_UNIFORMS.surfaceSpecularity;
  shader.uniforms.wetSun = SHADOW_UNIFORMS.shadowSun;
  shader.fragmentShader = SURFACE_PAINT_GLSL + shader.fragmentShader;
}

// Perturb the transition in coverage, before applying shadow opacity, so
// reducing the strength never brings grain into a solid patch of shade.
const CAST_GLSL = /* glsl */ `
  uniform float castStrength, shadowBrushAmount, shadowBrushSize, shadowBrushSoft;
  uniform float shadowBrushVariation;
  // Cut through the same volume of round, drying dabs as the clouds.
  // A second, thinner wash breaks up the rims without directional grain.
  float shadowWash(vec3 p, float footprint) {
    float texels = footprint * float(textureSize(tDabs, 0).x);
    float lod = log2(max(1.0, texels) + 2.0 * shadowBrushSoft * shadowBrushSoft);
    // Bend the spacing in all three directions. A bounded offset keeps
    // dabs continuous around corners, even kilometres from the origin.
    float variation = shadowBrushVariation;
    vec3 swell = sin(p * vec3(2.9, 2.1, 2.6) + p.zxy * 1.43 - p.yzx * 0.93);
    vec3 wet = sin(p * 4.7 + p.yzx * 2.83 + p.zxy * 1.72 + swell);
    float load = smoothstep(-0.55, 0.55, dot(wet, vec3(0.56, -0.47, 0.51)));
    p += variation * 0.21 * swell;
    float pool = textureLod(tDabs, p, lod).r;
    float drop = textureLod(tDabs, p.zxy * 2.0 + 0.37, lod + 0.8).r;
    // Let clusters of little drops give way to broad patches of pigment
    // and quieter stretches. Only the shadow boundary sees this wash.
    float bloom = textureLod(tDabs, p.yzx * 0.39 + 0.19, max(0.0, lod - 0.6)).r;
    float pigment = mix(pool, drop, 0.28);
    pigment = mix(pigment, bloom, variation * mix(0.85, 0.18, load));
    return (pigment - 0.5) * mix(1.0, 0.62 + 0.94 * load, variation);
  }
  float brushedCast(float cover, float boundary, vec3 p, float farMix) {
    float amount = brushwork * shadowBrushAmount * smoothstep(0.0, 0.08, boundary);
    // Measure the pixel footprint before branching on coverage. Sample in
    // metres so a wash wraps around a corner and stays put as the eye moves.
    vec3 q = p * (1.5 / max(0.25, shadowBrushSize));
    float footprint = max(length(dFdx(q)), length(dFdy(q)));
    if (amount <= 0.0 || cover <= 0.0 || cover >= 1.0 || textureSize(tDabs, 0).x < 2) return cover;
    // Crossfade two fixed sizes alongside the near and far shadow maps.
    float pigment = 0.0;
    if (farMix < 1.0) pigment += (1.0 - farMix) * shadowWash(q, footprint);
    if (farMix > 0.0) pigment += farMix * shadowWash(q / 16.0, footprint / 16.0);
    // Bound the shift so coverage stays monotone even at a narrow tip.
    float drag = clamp(pigment * 1.65 * amount, -0.24, 0.24);
    float pulled = cover + drag * (4.0 * cover * (1.0 - cover));
    float feather = mix(0.18, 0.5, shadowBrushSoft);
    return mix(pulled, smoothstep(0.5 - feather, 0.5 + feather, pulled),
      min(1.0, amount) * (1.0 - 0.6 * shadowBrushSoft));
  }
`;

/** The maps have different resolutions and update rates, but block one sun. */
export function castShadows(shader: THREE.WebGLProgramParametersWithUniforms) {
  Object.assign(shader.uniforms, SHADOW_UNIFORMS);
  const filter = SHADOW_UNIFORMS.naturalLight.value ? sunFilter : undefined;
  if (filter) Object.assign(shader.uniforms, filter.uniforms);
  shader.fragmentShader = '#define SOAR_CAST_RECEIVER\n' + ACTOR_SHADOW_GLSL + CAST_GLSL + (filter?.glsl ?? '')
    + shader.fragmentShader.replace('#include <lights_fragment_begin>', /* glsl */ `
    #include <lights_fragment_begin>
    #if NUM_DIR_LIGHTS > 0
      vec3 castPoint = cameraPosition - vViewPosition * mat3(viewMatrix);
      #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
        float opacityCast = directionalLightShadows[0].shadowIntensity;
      #else
        float opacityCast = castStrength;
      #endif
      #ifdef CHARCOAL_FISH
        vec2 schoolShade = vSchool.z < 1.0 ? texelFetch(tSchool, ivec2(vSchool.xy), 0).rg : vec2(0.0);
        if (vSchool.z > 0.0) {
      #endif
      if (soarFacing > 0.0 && soarCast < 1.0 && playerOn > 0.5 && opacityCast > 0.0) {
        #ifdef CHARCOAL_PLAYER
          // Use Fey's skinned normals for the walrus and other moving
          // casters. Her own tile would shadow the hair against her face.
          float actorCast = 1.0 - pastSoldiers(castPoint);
        #elif defined(SOAR_SKY_ACCESS)
          float actorCast = 1.0 - softActors(castPoint);
        #else
          float actorCast = 1.0 - pastActors(castPoint);
        #endif
        if (actorCast > soarCast) {
          soarCast = actorCast;
          soarBoundary = actorCast * (1.0 - actorCast);
        }
      }
      #ifdef CONCRETE_RELIEF
        // Paint the cast edge before cloud transmission joins the beam.
        // A cloud filtering all the light over a roof is not a penumbra.
        float roofLoad = min(1., 1.45 * brushwork) * smoothstep(0.82, 0.99, planeNormal.y)
          * (1. - smoothstep(9., 32., length(vViewPosition)));
        soarCast = stoneCast(clamp(soarCast, 0., 1.), soarBoundary, planeNormal, length(vViewPosition)) * opacityCast;
      #elif defined(SOAR_SKY_ACCESS)
        #ifdef CHARCOAL_FISH
          soarCast = clamp(soarCast, 0., 1.) * opacityCast;
        #else
          soarCast = objectCast(clamp(soarCast, 0., 1.), soarBoundary, castPoint, length(vViewPosition)) * opacityCast;
        #endif
      #else
        soarCast = brushedCast(clamp(soarCast, 0.0, 1.0), soarBoundary, castPoint, soarFar) * opacityCast;
      #endif
      #ifdef CHARCOAL_FISH
        }
        soarCast = mix(schoolShade.r * opacityCast, soarCast, vSchool.z);
      #endif
      soarCast *= smoothstep(0.0, 0.10, soarFacing);
      ${filter ? /* glsl */ `
      // Union the occluders before applying shadow opacity. A roof under
      // a cloud must not dim a second time inside a building's shadow.
      if (soarFacing > 0.0 && soarCast < opacityCast)
        soarCast += (opacityCast - soarCast) * (1.0 - sunTransmission(castPoint));
      #if defined(RE_IndirectDiffuse)
        float skyAccess = mix(1.0, skyTransmissionAt(castPoint), opacityCast);
        irradiance *= skyAccess;
      #endif
      // A shadow below full strength still returns light, but in the colour
      // of the shade. A tenth of a low sun is as bright as the sky on a wall
      // and would turn just its covered sides brown. Let the beam itself
      // through only as the strength approaches zero.
      if (soarCast > 0.0 && opacityCast < 1.0) {
        #if defined(RE_IndirectDiffuse)
          float soarReturn = soarCast * (1.0 - opacityCast) * max(0.0, dot(geometryNormal, directionalLights[0].direction));
          irradiance *= 1.0 + soarReturn * luminance(directionalLights[0].color) / max(luminance(irradiance), 1e-5);
        #endif
        soarCast *= 2.0 - opacityCast;
      }
      #if defined(RE_IndirectDiffuse)
        // Include the returned light above and the sky in the reflections.
        float soarLevel = levelShade(dot(geometryNormal, viewMatrix[1].xyz), soarCast, luminance(directionalLights[0].color));
        #ifdef CHARCOAL_WALRUS
          // Cloud cover enters soarCast only on sun-facing points. Ease its
          // effect on skylight across the curved hide at grazing incidence.
          soarLevel = mix(1.0, soarLevel, smoothstep(0.0, 0.24, soarFacing));
        #endif
        irradiance *= soarLevel;
        skyAccess *= soarLevel;
      #endif
      ` : ''}
      reflectedLight.directDiffuse *= 1.0 - soarCast;
    #endif`);
  surfacePaint(shader);
}

/** Apply the same lighting to concrete, pencil edges and the fallback blocks. */
export function surfaceShadows(shader: THREE.WebGLProgramParametersWithUniforms) {
  if (SHADOW_UNIFORMS.naturalLight.value) {
    // Three's Lambert shader already combines the directional light and
    // light probe. Keep both RGB terms intact for the material to use.
    shader.fragmentShader = SHADE_RESPONSE_GLSL + /* glsl */ `
      uniform vec3 shadowSun;
      uniform float buildingSpecular, windowDepth, windowFadeDistance;
    ` + shader.fragmentShader;
    castShadows(shader);
    return;
  }
  shader.fragmentShader = SHADOW_COLOUR_GLSL + SUN_REFLECTION_GLSL
    + shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
    #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
      // Both cascades represent the same sun. Reference the unoccluded light on
      // level ground, or a stronger beam on a sun-facing wall.
      vec3 sunDir = directionalLights[0].direction;
      vec3 sunlight = directionalLights[0].color;
      vec3 fromEye = -vViewPosition * mat3(viewMatrix);
      ShadowView view = shadowView(fromEye);
      float distanceToEye = view.distanceToEye;
      float reflectionStrength = buildingSpecular;
      #ifdef CITY_SHELTER
        float away = directionalBuildings * view.bearing;
        // Tint the incident beam and its unoccluded reference together.
        // A colour change must never create a beam under a cast shadow.
        vec3 gainRGB = buildingSunGain(sunlight, away);
        sunlight *= gainRGB;
        reflectedLight.directDiffuse *= gainRGB;
        reflectionStrength *= mix(1.0, buildingAwaySpecular, away);
      #endif
      float facing = max(0.0, dot(geometryNormal, sunDir));
      #ifdef CITY_SHELTER
        vec3 plane = geometryNormal;
        #ifdef USE_NORMALMAP
          plane = nonPerturbedNormal;
        #endif
        WallLight wall = wallLight(wallNormal(plane), wallNormal(sunDir).xz, facing);
        facing *= wall.transmission;
        reflectedLight.directDiffuse *= wall.transmission;
        reflectionStrength *= wall.transmission;
      #endif
      float beam = max(dot(viewMatrix[1].xyz, sunDir), facing);
      float blocked = 1.0 - facing / max(beam, 1e-6);
      #ifdef CITY_SHELTER
        blocked = mix(1.0 - smoothstep(0.0, 0.10, facing), blocked, abs(dot(plane, viewMatrix[1].xyz)));
      #endif
      vec3 sky = shGetIrradianceAt(vec3(0.0, 1.0, 0.0), lightProbe);
      vec3 daylight = max(sky + beam * sunlight, 0.0);
      vec3 lit = diffuseColor.rgb * daylight * RECIPROCAL_PI;
      // Measure the light actually lost to relief, orientation and shadow maps.
      vec3 shaded = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      float shelter = 0.0;
      float inside = 0.0;
      float exposureToSun = 1.0 - soarCast;
      #ifdef CITY_SHELTER
        // Leave some bounce in window recesses. Cover affects the room's
        // illumination once, while the air in front still gets the full sky.
        #ifdef CITY_CONCRETE
          shelter = wallShelter;
        #else
          shelter = skyCover();
        #endif
        // The actual shadow map decides whether low sunlight gets in
        // from the side. The floor above reduces only reflected skylight.
        exposureToSun *= 1.0 - recessed(shelter);
        shelter = max(shelter, slabShelter());
        inside = recessed(shelter);
        #ifdef CITY_PLASTER
          // Return skylight through missing walls, including below the
          // next storey. Keep direct sun and glints under the slab mask.
          shelter *= 1.0 - 0.88 * openSide();
        #endif
        // Carve the openings out of reflected light only. Let the added
        // definition give way to the old broad shadow before the skyline.
        float depth = mix(windowDepth, buildingAwayWindowDepth, away);
        float fade = smoothstep(0.35, 1.0, distanceToEye / max(1.0, windowFadeDistance));
        float cover = mix(depth, 0.46, fade) * shelter;
        vec3 fill = reflectedLight.indirectDiffuse;
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          // Three fades a cast shadow by adding some of the blocked beam
          // back. Treat that contribution as fill inside the building too.
          float opacity = directionalLightShadows[0].shadowIntensity;
          vec3 openBeam = diffuseColor.rgb * sunlight * (facing * RECIPROCAL_PI);
          vec3 lost = max(openBeam - reflectedLight.directDiffuse, 0.0);
          fill += min(reflectedLight.directDiffuse, lost * ((1.0 - opacity) / max(opacity, 0.35)));
        #endif
        shaded -= cover * fill;
      #endif
      float strength = clamp((luminance(lit) - luminance(shaded)) / max(luminance(lit), 1e-6), 0.0, 1.0);
      // Keep cast shadows visible even when skylight supplies nearly all
      // the illumination. The shared mask already includes the slider.
      strength = max(strength, 0.5 * soarCast);
      blocked = mix(blocked, 1.0, soarCast);
      vec3 reflection = vec3(0.0);
      vec3 film = vec3(0.0);
      float gloss = 0.65;
      #ifdef CITY_CONCRETE
        gloss = mix(0.22, 0.34 + 1.25 * polish, bareConcrete);
        reflectionStrength *= bareConcrete;
      #endif
      float footprint = max(length(dFdx(fromEye)), length(dFdy(fromEye)));
      if (surfaceSpecularity > 0.0 && ((reflectionStrength > 0.0 && exposureToSun > 0.0) || surfaceWetness > 0.0)) {
        vec3 n = geometryNormal;
        #ifdef USE_NORMALMAP
          // Fine relief should break the sheen without scattering it into sparks.
          n = normalize(mix(nonPerturbedNormal, n, 0.2));
        #endif
        #ifndef CITY_CONCRETE
          float polish = 0.25;
        #endif
        n = n * mat3(viewMatrix);
        vec3 eye = geometryViewDir * mat3(viewMatrix);
        // The visible sun can be below the horizon while the shadow
        // projector is still raised. Only wet paint also reflects the sky.
        vec3 sun = normalize(shadowSun);
        float sunFacing = min(dot(n, sun), dot(n, eye));
        bool glint = sunFacing > 0.0 && sun.y > 0.0 && reflectionStrength > 0.0 && exposureToSun > 0.0;
        #ifdef CITY_PLASTER
          float dab = (glint || surfaceWetness > 0.0) ? wallStroke(castPoint, n, footprint) : 0.0;
        #else
          float dab = (glint || surfaceWetness > 0.0) ? reflectionDabs(castPoint, footprint) : 0.0;
        #endif
        if (glint) reflection = surfaceSpecularity * reflectionStrength
          * sunReflection(n, eye, sunlight, polish, dab, sun, sunFacing);
        if (surfaceWetness > 0.0) {
          #if defined(CITY_CONCRETE) && !defined(CITY_EDGE)
            if (n.y > 0.85 && distanceToEye < 55.0 && bareConcrete > 0.0)
              gloss *= mix(1.0, roofGloss(vConcrete.xz, distanceToEye), bareConcrete);
          #endif
          film = wetReflection(n, eye, sky, sunlight * (1.0 - soarCast) * reflectionStrength,
            gloss * (1.0 - inside), dab, 0.5);
        }
      }
      outgoingLight = paintShadow(lit, strength, blocked, sky, view, cameraPosition.y + fromEye.y,
        dot(geometryNormal, viewMatrix[1].xyz), shelter, 1.0, luminance(daylight) * RECIPROCAL_PI, materialKeepHue) + totalEmissiveRadiance;
      #ifdef CITY_CONCRETE
        // Attenuate only the remaining indirect share after shelter. The
        // same dry paint can be crossed by a sunbeam or catch a glint.
        vec3 indirect = (1. - cover) * fill;
        vec3 share = min(vec3(1.), indirect / max(shaded, vec3(1e-6)));
        outgoingLight *= 1. - share * (1. - wallAO);
      #endif
      // Strengthen only direct diffuse sunlight, after the sky tint and
      // before haze. Reach full strength as the skyline begins to fade.
      float gain = distantSunlight * smoothstep(lightStart, soarFadeFrom, distanceToEye);
      vec3 extraSun = diffuseColor.rgb * sunlight * (RECIPROCAL_PI * facing * gain);
      outgoingLight += (extraSun + reflection) * exposureToSun + film;
      #ifdef CITY_SHELTER
        // Scale all of the light leaving a wall together. Feeding this
        // into the shadow mask would turn a dim sunlit wall cool.
        outgoingLight *= wall.value;
      #endif
    #endif
    #if defined(CITY_CONCRETE) && !defined(CITY_EDGE)
      if (wallMask) outgoingLight = wallGray ? vec3(luminance(wallAO)) : wallAO;
    #endif
    #include <opaque_fragment>`);
  castShadows(shader);
}
