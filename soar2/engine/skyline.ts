// The distant material shares the near material's light sources, coverage
// and depth. Crossfade over a whole block before skipping the expensive
// surface and reflection work. Keep both sets of strokes in world metres.
export const skyline = /* glsl */ `
  float wallRange = length(vViewPosition);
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
      vec2 uv = roof ? vec2(dot(p.xz, vec2(0.84, 0.54)), dot(p.xz, vec2(-0.54, 0.84)))
                     : vec2(-p.y + 0.12 * (p.x + p.z), p.x - p.z);
      uv /= roof ? vec2(145., 81.) : vec2(423., 216.);
      vec2 dx = dFdx(uv), dy = dFdy(uv);
      vec3 sx = dFdx(vShelter), sy = dFdy(vShelter);
      skylineMix = smoothstep(240., 465., wallRange);
      if (skylineMix > 0.) {
        float wet = min(1., 1.45 * brushwork);
        vec4 mark = wet * (textureGrad(tWeather, vec3(uv, 1.), dx, dy) - 0.502);
        // One loaded pull carries the tint through several floors.
        // Leave the broken, dark marks on the lee side of each stroke.
        vec3 pigment = diffuse * vec3(0.256, 0.254, 0.240);
        #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
          pigment *= vColor.rgb;
        #endif
        pigment *= mix(vec3(0.84, 0.88, 0.94), vec3(1.), smoothstep(470., 1850., wallRange));
        pigment *= 1. + 0.91 * mark.r + vec3(0.91, 0.04, -0.68) * mark.g;
        pigment = max(vec3(0.), mix(vec3(luminance(pigment)), pigment, saturation));

        float detail = 1. - smoothstep(1030., 1850., wallRange);
        float cover = 0.;
        if (detail > 0.) cover = detail * max(textureLod(tShelter, vShelter, 0.).r, slabShelter());
        // Read one filtered footprint from the same planted side or roof as
        // the near moss. The long stroke breaks up its boundary, without a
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
          float fringe = smoothstep(0.14, 0.64, growth + 0.24 * mark.g);
          pigment = mix(pigment, vec3(0.06, 0.16, 0.048) * (1. + 0.8 * mark.r), detail * fringe);
        }
        float access = 1. - 0.61 * cover;
        float ambient = mix(1., skyTransmissionAt(p), castStrength);
        vec3 sky = max(shGetIrradianceAt(n, lightProbe), 0.) * (ambient * access);
        vec3 sun = normalize(shadowSun);
        float nl = max(0., dot(n, sun));
        vec3 beam = directionalLights[0].color;
        float high = smoothstep(0.39, 0.74, sun.y) * smoothstep(0., 0.32, luminance(beam));
        float plane = roof ? 0. : wet * high * (1. - smoothstep(1600., 3500., wallRange));
        sky *= 1. - 0.65 * plane;
        float lit = 0.;
        if (nl > 0.) {
          float shade = bakedCover(p + n * cityBakedBias.y, wallRange);
          float through = shade < 1. ? (1. - shade) * sunTransmission(p) : 0.;
          lit = mix(1., through, castStrength) * nl * smoothstep(0., 0.085, nl);
          lit *= (0.78 + 0.54 * mark.a) * (1. + 0.475 * plane);
        }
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
