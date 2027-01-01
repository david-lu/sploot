// The shelter grid already found both perpendicular surfaces at the
// joint. Estimate the sunlit part of each one in world space, including
// patches beyond the edge of the screen. No extra scene or grid pass.
export const WALL_BOUNCE = /* glsl */ `
  #if defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
    uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];

    float reflectedSun(vec3 p, vec3 n, vec3 axis, float gap, float width, float weight) {
      vec3 sourceN = -sign(gap) * axis;
      float incident = max(0., dot(sourceN, beamDirection)) * weight;
      if (incident <= 0.) return 0.;
      // Diffuse form factor of a perpendicular strip of width w,
      // infinite along the join. The strip covers at most half the sky.
      float d = abs(gap);
      float view = 0.5 * (1. - d * inversesqrt(d * d + width * width));
      // Sample on the other face, slightly above it to avoid self-shadow.
      // The centre of the footprint moves towards the join as d shrinks.
      vec3 q = p + axis * gap + n * min(0.67 * width, 0.08 + d);
      vec3 sc = (directionalShadowMatrix[1] * vec4(q + 0.055 * sourceN, 1.)).xyz;
      if (any(lessThan(sc, vec3(0.))) || any(greaterThan(sc, vec3(1.)))) return 0.;
      float light = texture(directionalShadowMap[1], sc);
      // Combine cloud and caster coverage before applying the same
      // beam strength as the close material, contact pass and skyline.
      // The concrete shader caches cloud transmission across this joint.
      float through = light > 0. ? light * sunTransmission(p) : 0.;
      return incident * view * mix(1., through, castStrength * (2. - castStrength));
    }

    float wallBounce(vec3 p, vec3 n, float range) {
      if (range >= 65. || abs(n.y) > 0.01 || !receiveShadow ||
          !any(greaterThan(adjacentWeight, vec3(0.)))) return 0.;
      vec3 x = vec3(vWallX.x, 0., vWallX.y), z = vec3(-vWallX.y, 0., vWallX.x);
      vec3 cell = vWallExtent / vec3(textureSize(tShelter, 0));
      // The grid guarantees a neighbour about half a cell out from the
      // receiver. Limit the projected area to that local patch of stone.
      bool alongX = abs(dot(n, x)) < 0.5;
      float width = min(wallReach, alongX ? cell.z : cell.x);
      float side = alongX
        ? reflectedSun(p, n, x, adjacentPlanes.x, width, adjacentWeight.x)
        : reflectedSun(p, n, z, adjacentPlanes.z, width, adjacentWeight.z);
      float ledge = reflectedSun(p, n, vec3(0., 1., 0.), adjacentPlanes.y, width, adjacentWeight.y);
      return (side + ledge) * (1. - smoothstep(18., 65., range));
    }
  #endif
`;
