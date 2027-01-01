// Share the bearing across clouds, their reflected light and the city.
// Keep the projected lengths so azimuth has no effect at either zenith.
export const CLOUD_DIRECTION_GLSL = /* glsl */ `
  float cloudAway(vec3 ray, vec3 sun) {
    if (singlePalette) return 0.0;
    return smoothstep(0.0, 1.0, -dot(ray.xz, sun.xz));
  }
`;

export const PRESET_TRANSITION_WIDTH = 1.3;

// Soar2 uses the same shadow on a droplet and as the diffuse reference
// for solids seen through the bank. The march takes the square roots
// once per ray, outside its sampling loop.
export const CLOUD_SHADOW_GLSL = /* glsl */ `
  float cloudIllumination(vec3 beam) {
    float power = max(0., dot(beam, vec3(0.2126, 0.7152, 0.0722)));
    return 1. - exp(-3.2 * power);
  }
  vec3 cloudShadowRoot(vec3 deep, vec3 shadeInk, vec3 halfTone, float sky, float illum) {
    vec3 shadow = mix(deep, shadeInk, 0.28 + 0.72 * sky);
    // Diffuse light returning from the illuminated parts of the bank.
    return mix(shadow, halfTone, (0.09 + 0.15 * sky) * illum);
  }
  vec3 cloudDiffuse(vec3 skylight, vec3 bounce, float sky) {
    return skylight * (0.20 + 0.68 * sky) + bounce * 0.15;
  }
  vec3 cloudRadiance(vec3 root, vec3 light, float day, float altitude) {
    return mix(root * root, light, day * (0.085 + 0.60 * altitude));
  }
`;

export const CLOUD_LIGHTING_GLSL = /* glsl */ `
  ${CLOUD_DIRECTION_GLSL}
  uniform vec3 toonRamp[4], awayRamp[5];
  uniform float directionalClouds, cloudHalfToneWidth, cloudHighlightSoftness, cloudAwaySoftness, cloudSkylight;

  vec3 cloudStop(int index, float away) {
    if (singlePalette) return toonRamp[index];
    return mix(toonRamp[index], awayRamp[index], directionalClouds * away);
  }
  float awayBandSoftness(float away) {
    return directionalClouds * away * cloudAwaySoftness;
  }
  // Give the preset's shadow and half-tone transitions 30% more room
  // about their original centres. Edited ramps own their blend widths.
  float cloudTransition(float low, float high, float value, float custom) {
    float extra = 0.5 * (${PRESET_TRANSITION_WIDTH} - 1.0) * (high - low) * (1.0 - custom);
    return smoothstep(low - extra, high + extra, value);
  }
  // Widen the last blend around its centre. Distant banks already have
  // a broader transition, so they need less extra feathering.
  float cloudHighlight(float low, float high, float light, float soft) {
    float amount = mix(cloudHighlightSoftness, 1.0, soft);
    float spread = 0.5 * max(0.56 - (high - low), 0.0) * amount;
    return smoothstep(low - spread, high + spread, light);
  }
  // Let the open shoulders see the opposite sky. Never subtract light
  // from an already bright fold. The direct beam is added separately.
  vec3 openCloudShade(vec3 shade, vec3 sky, vec3 swatch, float away, float exposure) {
    vec3 fill = mix(swatch, sky, 0.55);
    return shade + max(fill - shade, vec3(0.0)) * (away * cloudSkylight * exposure);
  }
`;

// The same distance curve covers every fold. Soar2 lets exposed crests
// keep more of their light through the sky tint and the horizon rolloff.
export const CLOUD_DISTANCE_GLSL = /* glsl */ `
  uniform float distantCloudContrast, cloudFadeDistance;
  float cloudContrastAt(float metres) {
    float t = metres / max(cloudFadeDistance, 1.0);
    float loss = 1.0 - distantCloudContrast;
    float nearContrast = 1.0 - loss * smoothstep(0.15, 1.0, t);
    return nearContrast * (1.0 - loss * smoothstep(1.0, 2.5, t));
  }
  float cloudSunShare(vec3 colour, vec3 sky, float sun, float contrast, float metres) {
    #ifdef CLOUD_VOLUME
      // Below the sky value, keeping more pigment could darken a lit
      // fold below its shadow. Ease in only on the bright side of the sky.
      float skyY = max(dot(sky, hazeLuma), 1e-6);
      float crest = smoothstep(skyY, 2.0 * skyY, dot(colour, hazeLuma));
      // A lit shoulder shares the ray with darker droplets behind it.
      // Let partial sun through softly and lose it with the last banks.
      float beam = clamp(2.0 * sun, 0.0, 1.0) * (1.0 - distanceFade(metres));
      return 0.75 * contrast * crest * sqrt(beam) * cloudIllumination(hazeBeam);
    #else
      return 0.0;
    #endif
  }
  // At zero contrast the user has already dissolved the cloud. Rolling
  // its value below the sky again would bring back a solid silhouette.
  vec3 cloudAtHorizon(vec4 hazed, vec4 horizon, float metres, float contrast, float sunShare) {
    vec3 limited = horizonPaint(hazed.rgb, horizon, metres);
    float dissolved = horizon.a * (1.0 - smoothstep(0.0, 0.12, contrast));
    #ifdef CLOUD_VOLUME
      // Only the part transmitted through the air can retain a silhouette.
      // Otherwise the horizon curve paints a dark bank even in opaque mist.
      float fog = horizonFade(metres) * (1.0 - hazed.a);
      dissolved = max(dissolved, fog);
    #endif
    return mix(mix(limited, hazed.rgb, sunShare), horizon.rgb, dissolved);
  }
  vec3 cloudInAir(vec3 colour, vec3 ray, float metres, HazeView v, vec4 horizon, float shade) {
    float contrast = cloudContrastAt(metres);
    float sunShare = cloudSunShare(colour, v.sky, 1.0 - shade, contrast, metres);
    vec3 paint = mix(v.sky, colour, mix(contrast, 1.0, sunShare));
    vec4 hazed = litHaze(paint, ray, metres, v, shade * contrast, false, 0.0);
    return cloudAtHorizon(hazed, horizon, metres, contrast, sunShare);
  }
`;
