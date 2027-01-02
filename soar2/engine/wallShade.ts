// The skylight left on a wall, for the detailed concrete and the skyline.
// `plane` sets how far the fill drops to separate the shade from the sunlit
// stone, and may change with distance. The hue may not: the same shade has
// to keep its colour as the camera approaches. Leave any further change of
// hue to the light itself and to the air in front.
export const WALL_SHADE_GLSL = /* glsl */ `
  vec3 wallShade(float plane, float daylight) {
    // A cool glaze of unit luminance.
    return mix(vec3(1.), vec3(0.905, 1.012, 1.161), daylight) * (1. - 0.61 * plane);
  }
`;

// An upward face sees the whole sky. In shade that left a ledge almost as
// bright as the sunlit roof above it, and twice as bright as the wall below.
// Lower its skylight with the sun it loses, so that the two planes of a
// shaded corner sit together. Sunlit roofs and shade at night stay as they are.
export const LEVEL_SHADE_GLSL = /* glsl */ `
  float levelShade(float up, float blocked, float beam) {
    return 1. - 0.56 * clamp(blocked, 0., 1.) * smoothstep(0.15, 0.80, up) * smoothstep(0., 0.32, beam);
  }
`;
