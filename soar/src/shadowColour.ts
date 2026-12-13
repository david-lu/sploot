// Both shading passes measure distance to the receiving pixel, in metres.
export const SHADOW_COLOUR_GLSL = /* glsl */ `
  vec3 paintShadow(vec3 lit, float strength, vec3 sky, float eyeDistance) {
    float light = 1.0 - strength;
    vec3 darkened = lit * light;
    // Normal alpha blend with the look's skylight on grey concrete. The paint
    // can add blue even to a surface with none in its texture.
    vec3 colour = max(sky, 0.0) * (0.14 / 3.14159265);
    // Give the tint more coverage in half-shadow while leaving full sun intact.
    vec3 distant = mix(lit, colour, 1.0 - light * light);
    return mix(darkened, distant, smoothstep(24.0, 240.0, eyeDistance));
  }
`;

/** Apply the same shadow palette to concrete, pencil edges and the fallback blocks. */
export function surfaceShadows(shader: { fragmentShader: string }) {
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
      float strength = clamp((luminance(lit) - luminance(shaded)) / max(luminance(lit), 1e-6), 0.0, 1.0);
      outgoingLight = paintShadow(lit, strength, sky, length(vViewPosition)) + totalEmissiveRadiance;
    #endif
    #include <opaque_fragment>`);
}
