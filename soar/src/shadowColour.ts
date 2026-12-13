import * as THREE from 'three';

// Both transitions start at 60 m. The surface colour can last beyond the sky blend.
export const SHADOW_FROM = 60, SKY_BLEND_TO = 780;
export const DEFAULT_LOCAL_SHADOW_FADE = 1500;
export const LOCAL_SHADOW_FADE = new THREE.Uniform(DEFAULT_LOCAL_SHADOW_FADE);

export const SHADOW_COLOUR_GLSL = /* glsl */ `
  uniform float localShadowFade;
  vec3 paintShadow(vec3 lit, float strength, vec3 sky, float eyeDistance, float shelter) {
    float light = max(1.0 - strength, 0.0);
    float air = smoothstep(${SHADOW_FROM.toFixed(1)}, localShadowFade, eyeDistance);
    // Deepen the local colour by 20% in stops. Keep the bounce under
    // cover and fade the extra contrast out as the sky tint takes over.
    vec3 local = lit * mix(light, pow(light, 1.2), (1.0 - air) * (1.0 - shelter));

    // Match the sky tint to the shadow's value before adding scattered light.
    // A stronger tint in the distance should never deepen a half-shadow.
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec3 tint = max(sky, 0.0);
    float skyValue = dot(tint, Y);
    if (skyValue < 1e-6) return local;
    float litValue = dot(lit, Y);
    // Limit the lift on dark paint so shade stays darker than sunlight.
    float fill = min(skyValue * (0.11 / 3.14159265), 0.35 * litValue);
    vec3 distant = tint * ((litValue * light + fill) / skyValue);
    return mix(local, distant, strength * air);
  }
`;

/** Apply the same shadow palette to concrete, pencil edges and the fallback blocks. */
export function surfaceShadows(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.localShadowFade = LOCAL_SHADOW_FADE;
  shader.fragmentShader = SHADOW_COLOUR_GLSL + shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
    #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
      // Both cascades represent the same sun. Reference the unoccluded light on
      // level ground, or a stronger beam on a sun-facing wall.
      vec3 sunDir = directionalLights[0].direction;
      float beam = max(0.0, max(dot(viewMatrix[1].xyz, sunDir), dot(geometryNormal, sunDir)));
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
      #endif
      outgoingLight = paintShadow(lit, strength, sky, length(vViewPosition), shelter) + totalEmissiveRadiance;
    #endif
    #include <opaque_fragment>`);
}
