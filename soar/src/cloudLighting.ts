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

// Fade the whole range of values towards one target at each depth. Two
// folds on the same sightline contract by the same factor, so even a very
// bright sky cannot lift a darker fold past its neighbour. The ordinary
// haze and cloud-top mist still act on the result together.
export const CLOUD_DISTANCE_GLSL = /* glsl */ `
  uniform float distantCloudContrast, cloudFadeDistance;
  float cloudContrastAt(float metres) {
    float t = metres / max(cloudFadeDistance, 1.0);
    float loss = 1.0 - distantCloudContrast;
    float nearContrast = 1.0 - loss * smoothstep(0.15, 1.0, t);
    return nearContrast * (1.0 - loss * smoothstep(1.0, 2.5, t));
  }
  // At zero contrast the user has already dissolved the cloud. Rolling
  // its value below the sky again would bring back a solid silhouette.
  vec3 cloudAtHorizon(vec3 paint, vec4 horizon, float metres, float contrast) {
    vec3 limited = horizonPaint(paint, horizon, metres);
    float dissolved = horizon.a * (1.0 - smoothstep(0.0, 0.12, contrast));
    return mix(limited, horizon.rgb, dissolved);
  }
  vec3 cloudInAir(vec3 colour, vec3 ray, float metres, HazeView v, vec4 horizon, float shade) {
    float contrast = cloudContrastAt(metres);
    vec3 paint = mix(v.sky, colour, contrast);
    paint = litHaze(paint, ray, metres, v, shade * contrast, false, 0.0);
    return cloudAtHorizon(paint, horizon, metres, contrast);
  }
`;
