// The wide map already filters the four closest depths in hardware. At
// half a metre per texel a second, wider blur can bridge a whole recess.
// Bias is signed for the depth convention of the live map.
export const TOWER_SHADOW_GLSL = /* glsl */ `
  float towerShadow(highp sampler2DShadow liveMap, vec3 sc, vec3 eye, float bias,
                    vec3 world, vec3 normal, float metres) {
    float live = cityWideReach(sc, eye);
    float shade = live < 1. ? bakedCover(world + normal * cityBakedBias.y, metres) : 0.;
    if (live > 0.) shade = mix(shade, 1. - texture(liveMap, vec3(sc.xy, sc.z + bias)), live);
    return shade;
  }
`;

// The distant material shares the near material's light sources, coverage
// and depth. Crossfade over a whole block before skipping the expensive
// surface and reflection work. Keep both sets of strokes in world metres.
export const skyline = /* glsl */ `
  float wallRange = length(vViewPosition);
  // A negative value leaves standalone models on the shelter fallback.
  float towerCover = -1.;
  if (cityBakedOn && receiveShadow && cityWideShare(wallRange) > 0.) {
    vec3 wallN = normalize(vNormal) * mat3(viewMatrix);
    #if defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 0
      float bias = directionalLightShadows[0].shadowBias;
      #ifdef USE_REVERSED_DEPTH_BUFFER
        bias = -bias;
      #endif
      vec4 sc = vDirectionalShadowCoord[0];
      towerCover = towerShadow(directionalShadowMap[0], sc.xyz / sc.w, vSoarShadowEye[0], bias,
                               vConcrete.xyz, wallN, wallRange);
    #else
      towerCover = bakedCover(vConcrete.xyz + wallN * cityBakedBias.y, wallRange);
    #endif
  }
  vec3 towerGlaze = vec3(1.);
  float towerAlpha = 1.;
  if (paintConcrete && brushwork > 0. && !wallMask) {
    vec3 viewRay = wallNormal(isOrthographic ? vec3(0., 0., 1.) : vViewPosition);
    vec3 wash = distantPaint(vConcrete.xyz, (vShelter - 0.5) * vWallExtent, 0.5 * vWallExtent,
      viewRay, vSlabAbove.x == 0., min(0.83, 0.91 * brushwork));
    towerAlpha = wash.z;
    float reach = 1. - smoothstep(1250., 3300., wallRange);
    towerGlaze += 1.25 * reach * (wash.x + vec3(0.93, -0.13, -1.12) * wash.y * saturation);
  }
  float skylineMix = 0.;
  vec3 skylineLight = vec3(0.);
  #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0 && !defined(USE_ALPHATEST) && !defined(USE_ALPHAMAP)
    // Only the opaque city pass. Leave cutouts, diagnostic views and the
    // unpainted kit with the full shader. Dissolve and log depth ran above.
    if (paintConcrete && !wallMask && cityBakedOn && !isOrthographic) {
      vec3 p = vConcrete.xyz;
      vec3 n = normalize(vNormal) * mat3(viewMatrix);
      bool roof = abs(n.y) > 0.72;
      vec3 sx = dFdx(vShelter), sy = dFdy(vShelter);
      skylineMix = smoothstep(240., 465., wallRange);
      if (skylineMix > 0.) {
        // At range, a row of window returns can alternate between
        // sun and shade every pixel. Limit their diffuse response to
        // the supporting wall, keeping the actual roof and cast shadows.
        vec2 local = vShelter.xz - 0.5;
        vec2 gap = (0.5 - abs(local)) * vWallExtent.xz;
        vec2 sideAxis = gap.x < gap.y ? sign(local.x) * vWallX
          : sign(local.y) * vec2(-vWallX.y, vWallX.x);
        vec3 planeN = vec3(sideAxis.x, 0., sideAxis.y);
        float group = roof ? 0. : smoothstep(310., 1120., wallRange)
          * smoothstep(0.24, 0.43, max(abs(local.x), abs(local.y)));
        vec3 face = mix(n, planeN, 0.75 * group);
        vec3 pigment = diffuse * vec3(0.256, 0.254, 0.240);
        #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
          pigment *= vColor.rgb;
        #endif
        pigment *= mix(vec3(0.84, 0.88, 0.94), vec3(1.), smoothstep(470., 1850., wallRange));
        pigment = max(vec3(0.), mix(vec3(luminance(pigment)), pigment, saturation));

        float detail = 1. - smoothstep(1030., 1850., wallRange);
        float cover = 0.;
        if (detail > 0.) cover = detail * max(textureLod(tShelter, vShelter, 0.).r, slabShelter());
        // Read one filtered footprint from the same planted side or roof as
        // the near moss. Preserve the planted boundary without a
        // second set of height-field rays for a subpixel cushion.
        if (gardens && detail > 0.) {
          float growth = 0.;
          if (roof && vShelter.y > 0.60) {
            vec2 bed = gardenSample(textureGrad(gardenMap, vec3(vShelter.xz, 0.), sx.xz, sy.xz));
            growth = bed.x * (1. - smoothstep(0.003, 0.036, abs(bed.y - vShelter.y)));
          } else if (!roof) {
            // The same face on an instanced tower can be rotated.
            vec3 side = abs(wallNormal(vNormal));
            growth = side.x > side.z
              ? wallGrowth(vShelter.zy, sx.zy, sy.zy, vShelter.x, 1.)
              : wallGrowth(vShelter.xy, sx.xy, sy.xy, vShelter.z, 3.);
            growth *= 1. - 0.86 * cover;
          }
          float fringe = smoothstep(0.14, 0.64, growth);
          pigment = mix(pigment, vec3(0.06, 0.16, 0.048), detail * fringe);
        }
        float access = 1. - (0.61 - 0.23 * group) * cover;
        float ambient = mix(1., skyTransmissionAt(p), castStrength);
        vec3 sky = max(shGetIrradianceAt(face, lightProbe), 0.) * (ambient * access);
        vec3 sun = normalize(shadowSun);
        // Grouping the wall colour must never turn a shaded return into a sun-facing plane.
        float nl = max(0., min(dot(n, sun), dot(face, sun)));
        vec3 beam = directionalLights[0].color;
        float high = smoothstep(0., 0.32, luminance(beam)) * mix(0.73, 1., smoothstep(0.39, 0.74, sun.y));
        float plane = roof ? 0. : high * (1. - smoothstep(1600., 3500., wallRange));
        sky *= wallShade(plane, roof ? 0. : smoothstep(0., 0.32, luminance(beam)));
        float lit = 0.;
        if (nl > 0.) {
          float shade = max(0., towerCover);
          float through = shade < 1. ? (1. - shade) * sunTransmission(p) : 0.;
          // Return a weak shadow's remaining light in the colour of the
          // sky, like the near material in shadowColour.ts.
          float blocked = (1. - through) * castStrength;
          float turn = nl * smoothstep(0., 0.085, nl);
          sky *= 1. + blocked * (1. - castStrength) * turn * luminance(directionalLights[0].color) / max(luminance(sky), 1e-5);
          lit = (1. - blocked * (2. - castStrength)) * turn;
          sky *= levelShade(n.y, blocked * (2. - castStrength), luminance(directionalLights[0].color));
          lit *= 0.78 * (1. + 0.55 * plane);
        }
        // A continuous wash across the stacked storeys. Lower only the
        // value of the shade and let the sun carry the warmer colour. Drive both from world height to avoid a seam
        // where two differently turned storeys meet.
        float wash = min(1., 1.45 * brushwork) * plane;
        float cap = smoothstep(85., 585., p.y);
        float shade = mix(0.72, 0.92, cap);
        vec3 sunWash = mix(vec3(1.12, 1.02, 1.03), vec3(1.46, 1.37, 1.18), cap);
        sky *= mix(1., shade, wash);
        beam *= mix(vec3(1.), sunWash, wash);
        float gloss = 0.039 * buildingSpecular * surfaceSpecularity * (1. + surfaceWetness);
        skylineLight = ((pigment + gloss) * sky + pigment * beam * lit) * RECIPROCAL_PI + emissive;
        if (skylineMix >= 1.) {
          gl_FragColor = vec4(skylineLight * towerGlaze, 1.) * towerAlpha;
          return;
        }
      }
    }
  #endif
`;
