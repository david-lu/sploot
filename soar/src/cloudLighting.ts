// Share the bearing across clouds, their reflected light and the city.
// Keep the projected lengths so azimuth has no effect at either zenith.
export const CLOUD_DIRECTION_GLSL = /* glsl */ `
  float cloudAway(vec3 ray, vec3 sun) {
    return smoothstep(0.0, 1.0, -dot(ray.xz, sun.xz));
  }
`;

export const CLOUD_LIGHTING_GLSL = /* glsl */ `
  ${CLOUD_DIRECTION_GLSL}
  uniform vec3 toonRamp[4], awayRamp[5];
  uniform float directionalClouds, cloudHalfToneWidth, cloudSkylight;

  vec3 cloudStop(int index, float away) {
    return mix(toonRamp[index], awayRamp[index], directionalClouds * away);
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
  vec3 cloudInAir(vec3 colour, vec3 ray, float metres, vec3 sky, float shade) {
    float contrast = cloudContrastAt(metres);
    vec3 paint = mix(sky, colour, contrast);
    return litHaze(paint, ray, metres, sky, shade * contrast, false, 0.0);
  }
`;
