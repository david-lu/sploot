import * as THREE from 'three';
import { ACTOR_SHADOW_GLSL } from './actorShadows';
import { PAINTED_SKY_GLSL, type PaintedSky } from './paintsky';

export const SHADOW_FROM = 60;
// Previous renderer values, also used for scenes saved before these controls existed.
export const LIGHT_AND_SHADE = {
  sunIntensity: 1, cloudShadowStrength: 0.5, localShadowDepth: 0.2,
  localShadowStart: SHADOW_FROM, lightSkyFade: 780,
  skyShadowContrast: 0.45, skyShadowFill: 1, hazeLiftLimit: 0.07,
};
export const DEFAULT_LOCAL_SHADOW_FADE = 1500;
export const LOCAL_SHADOW_FADE = new THREE.Uniform(DEFAULT_LOCAL_SHADOW_FADE);
export const LOCAL_SHADOW_OPACITY = new THREE.Uniform(1);

// The surface materials and the later actor/cloud pass shade the same point.
export const SHADOW_UNIFORMS = {
  // The surface pass needs the same silhouette before it tints sunlit paint.
  tPlayer: new THREE.Uniform<THREE.DepthTexture | null>(null),
  playerViewProj: new THREE.Uniform(new THREE.Matrix4()), playerOn: new THREE.Uniform(0),
  playerBias: new THREE.Uniform(0.0004), sunShare: new THREE.Uniform(0),
  soldierViewProj: new THREE.Uniform(new THREE.Matrix4()), soldiersOn: new THREE.Uniform(0),
  localShadowFade: LOCAL_SHADOW_FADE,
  localShadowOpacity: LOCAL_SHADOW_OPACITY,
  localShadowDepth: new THREE.Uniform(LIGHT_AND_SHADE.localShadowDepth),
  localShadowStart: new THREE.Uniform(LIGHT_AND_SHADE.localShadowStart),
  lightSkyFade: new THREE.Uniform(LIGHT_AND_SHADE.lightSkyFade),
  skyShadowContrast: new THREE.Uniform(LIGHT_AND_SHADE.skyShadowContrast),
  skyShadowFill: new THREE.Uniform(LIGHT_AND_SHADE.skyShadowFill),
  localBounceGain: new THREE.Uniform(new THREE.Vector3(1, 1, 1)),
  skyShadows: new THREE.Uniform(true),
  skyShadowDarkenFactor: new THREE.Uniform(0),
  lightSkyBlend: new THREE.Uniform(0),
  shadowByHeight: new THREE.Uniform(true),
  shadowSun: new THREE.Uniform(new THREE.Vector3(0, 1, 0)),
  // Standalone materials still need a texture unit when there is no painted sky.
  skyBrush: new THREE.Uniform<THREE.Texture | null>(null),
};

export function bindShadowSky(sky: PaintedSky, sun: THREE.Vector3) {
  Object.assign(SHADOW_UNIFORMS, Object.fromEntries(sky.uniforms));
  SHADOW_UNIFORMS.shadowSun.value = sun;
}

export const SHADOW_COLOUR_GLSL = /* glsl */ `
  ${PAINTED_SKY_GLSL}
  uniform float localShadowFade, localShadowOpacity, skyShadowDarkenFactor, lightSkyBlend;
  uniform float localShadowDepth, localShadowStart, lightSkyFade, skyShadowContrast, skyShadowFill;
  uniform bool skyShadows, shadowByHeight;
  uniform vec3 shadowSun, localBounceGain;
  vec3 skyAtHeight(float height) {
    return mix(paintHorizon, paintMid, mix(0.25, 0.80, smoothstep(0.0, 1000.0, height)));
  }
  vec3 paintShadow(vec3 lit, float strength, float blocked, vec3 sky, vec3 fromEye, float height, float shelter, float coverage, float daylight) {
    // Only the surface pass supplies daylight. Actor and cloud shadows fall
    // on that result and must never add the light blend a second time.
    float shade = smoothstep(0.0, 0.65, strength);
    float lightAmount = daylight > 0.0 ? lightSkyBlend * (1.0 - shade) : 0.0;
    if (strength <= 0.0 && lightAmount <= 0.0) return lit;
    float light = max(1.0 - strength, 0.0);
    // Deepen the local colour in stops, keeping the bounce under cover.
    float localLight = mix(pow(light, 1.0 + localShadowDepth), light, shelter);
    // Only replace the blocked share of direct light. The sky endpoint
    // and the unshadowed portion of a translucent shadow keep their colours.
    vec3 bounce = mix(vec3(1.0), localBounceGain, blocked);
    vec3 local = lit * mix(vec3(1.0), localLight * bounce, localShadowOpacity);
    float distanceToEye = length(fromEye);
    const float lightStart = ${SHADOW_FROM.toFixed(1)};
    // A long local shadow range must not delay the independent light tint.
    if ((!skyShadows || distanceToEye <= localShadowStart)
        && (lightAmount <= 0.0 || distanceToEye <= lightStart)) return local;

    // The far endpoint uses the painted sky, falling back to the light probe at night.
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec3 tint = max(sky, 0.0) / 3.14159265;
    if (paintOn > 0.5) {
      vec3 painted = shadowByHeight ? skyAtHeight(height)
        : paintedSky(fromEye / distanceToEye, vec3(0.0, 1.0, 0.0), normalize(shadowSun), false);
      tint = mix(tint, painted, paintDay);
    }
    tint *= coverage;
    vec3 lightTint = tint;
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
    #ifdef SOAR_CITY_SURFACE
      // Moving shadows are drawn over the finished wall. Exclude their
      // covered share now, before a full light blend erases the local hue.
      if (playerOn > 0.5 && sunShare > 0.0) {
        float actorShade = (1.0 - pastActors(cameraPosition + fromEye)) * sunShare;
        lightAmount *= 1.0 - smoothstep(0.0, 0.65, actorShade) * mix(localShadowOpacity, 1.0, t);
      }
    #endif
    return mix(shadow, lightTint, lightAmount * smoothstep(lightStart, lightSkyFade, distanceToEye));
  }
`;

/** Apply the same shadow palette to concrete, pencil edges and the fallback blocks. */
export function surfaceShadows(shader: THREE.WebGLProgramParametersWithUniforms) {
  Object.assign(shader.uniforms, SHADOW_UNIFORMS);
  shader.fragmentShader = '#define SOAR_CITY_SURFACE\n' + ACTOR_SHADOW_GLSL + SHADOW_COLOUR_GLSL
    + shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
    #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
      // Both cascades represent the same sun. Reference the unoccluded light on
      // level ground, or a stronger beam on a sun-facing wall.
      vec3 sunDir = directionalLights[0].direction;
      float facing = max(0.0, dot(geometryNormal, sunDir));
      float beam = max(dot(viewMatrix[1].xyz, sunDir), facing);
      float blocked = 1.0 - facing / max(beam, 1e-6);
      vec3 sky = shGetIrradianceAt(vec3(0.0, 1.0, 0.0), lightProbe);
      vec3 daylight = max(sky + beam * directionalLights[0].color, 0.0);
      vec3 lit = diffuseColor.rgb * daylight * RECIPROCAL_PI;
      // Measure the light actually lost to relief, orientation and shadow maps.
      vec3 shaded = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      float shelter = 0.0;
      #ifdef CITY_SHELTER
        // Leave some bounce in window recesses. Cover affects the room's
        // illumination once, while the air in front still gets the full sky.
        shelter = texture(tShelter, vShelter).r;
        float cover = 0.60 * shelter;
        vec3 fill = reflectedLight.indirectDiffuse;
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          // Three fades a cast shadow by adding some of the blocked beam
          // back. Treat that contribution as fill inside the building too.
          float opacity = directionalLightShadows[0].shadowIntensity;
          vec3 openBeam = diffuseColor.rgb * directionalLights[0].color * (max(dot(geometryNormal, sunDir), 0.0) * RECIPROCAL_PI);
          vec3 lost = max(openBeam - reflectedLight.directDiffuse, 0.0);
          fill += min(reflectedLight.directDiffuse, lost * ((1.0 - opacity) / max(opacity, 0.35)));
        #endif
        shaded -= cover * fill;
      #endif
      float strength = clamp((luminance(lit) - luminance(shaded)) / max(luminance(lit), 1e-6), 0.0, 1.0);
      #ifdef SOAR_CAST_SHADOW
        // Keep the building's shadow visible even when skylight supplies
        // nearly all the illumination. The map already includes the slider.
        strength = max(strength, 0.5 * soarCast);
        blocked = mix(blocked, 1.0, soarCast);
      #endif
      vec3 fromEye = -vViewPosition * mat3(viewMatrix);
      outgoingLight = paintShadow(lit, strength, blocked, sky, fromEye, cameraPosition.y + fromEye.y,
        shelter, 1.0, luminance(daylight) * RECIPROCAL_PI) + totalEmissiveRadiance;
    #endif
    #include <opaque_fragment>`);
}
