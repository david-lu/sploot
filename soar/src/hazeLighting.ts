import { CITY_SHADOW_GLSL } from './cityShadow';
import { CLOUD_SHADOW_GLSL } from './cloudLighting';

// The shaft pass stores cumulative light and extinction at four depths.
// Use the same interpolation for the atmosphere and the shaft resolve.
export const AIR_COLUMN_GLSL = /* glsl */ `
  const vec4 airEnds = vec4(160., 580., 1580., 4600.);
  vec4 airWeights(float d) {
    vec4 starts = vec4(0., airEnds.xyz);
    vec4 w = clamp((d - starts) / (airEnds - starts), 0., 1.);
    return w - vec4(w.yzw, 0.);
  }
`;

// The composite reads its air from a grid of rays (x, y) and distances, laid
// out as tiles in one texture. Distances grow by a fixed ratio.
export const AIR_VOLUME = { width: 80, height: 96, across: 4, down: 6, near: 60, far: 22000 };
export const AIR_VOLUME_GLSL = /* glsl */ `
  const vec2 airVolumeGrid = vec2(${AIR_VOLUME.width}., ${AIR_VOLUME.height}.), airVolumeTiles = vec2(${AIR_VOLUME.across}., ${AIR_VOLUME.down}.);
  const float airVolumeSlices = airVolumeTiles.x * airVolumeTiles.y, airVolumeNear = ${AIR_VOLUME.near}.;
  const float airVolumeRate = ${((AIR_VOLUME.across * AIR_VOLUME.down - 1) / Math.log(1 + AIR_VOLUME.far / AIR_VOLUME.near)).toFixed(6)};
  float airStop(float slice) { return airVolumeNear * (exp(slice / airVolumeRate) - 1.); }
`;

// Shared by opaque paint, the cloud fronts, the distant banks and open sky.
// All colours here are scene-linear, before bloom or display mapping.
export const HAZE_LIGHTING_GLSL = /* glsl */ `
  ${CITY_SHADOW_GLSL}
  ${AIR_VOLUME_GLSL}
  uniform highp sampler2DShadow tCityWide;
  uniform bool cityWideOn;
  uniform int hazeSamples;
  uniform mat4 cityWideMatrix;
  uniform float cityWideBias;
  uniform vec3 csSun, hazeFill, hazeBelow, hazeBeam;
  uniform float cloudShade, hazeDaylight, hazeShadowStrength, hazeLiftLimit, hazeHighlightFade, skyHazeMix;

  // The light-space direction and the transition between maps are shared
  // by every column on this ray. Only the sample depths vary.
  struct CityRay {
    vec3 live;
    vec3 baked;
    vec2 rate;
  };
  CityRay cityRay(vec3 ray) {
    vec3 live = mat3(cityWideMatrix) * ray;
    return CityRay(live, mat3(cityBakedMatrix) * ray, 2.0 * vec2(length(live.xy), abs(live.z)));
  }

  float citySun(CityRay path, float centre, float reach) {
    if (!cityWideOn) return 1.0;
    vec3 eye = (cityWideMatrix * ccViewInv[3]).xyz;
    vec3 bakedEye = (cityBakedMatrix * ccViewInv[3]).xyz;
    float shadow = 0.0;
    for (int i = 0; i < hazeSamples; ++i) {
      float d = centre + reach * ((float(i) + 0.5) / (0.5 * float(hazeSamples)) - 1.0);
      vec2 fade = smoothstep(vec2(0.55, 0.80), vec2(0.86, 0.92), path.rate * d);
      float wide = (1.0 - fade.x) * (1.0 - fade.y);
      if (wide < 1.0) shadow += (1.0 - wide) * bakedCoverAt(bakedEye + path.baked * d, d);
      if (wide > 0.0) {
        vec3 q = eye + path.live * d;
        if (all(greaterThan(q, vec3(0.0))) && all(lessThan(q, vec3(1.0)))) {
          shadow += wide * (1.0 - texture(tCityWide, vec3(q.xy, q.z + cityWideBias)));
        }
      }
    }
    return 1.0 - shadow / float(hazeSamples);
  }

  float hazeSide(vec3 ray) {
    if (singlePalette) return 0.0;
    float side = sunSide(ray, vec3(0.0, 1.0, 0.0), sunWorld);
    float strength = side < 0.0 && awayHazeLight.y >= 0.0 ? awayHazeLight.y : paintDirection.y;
    return side * strength * paintOn * paintDay;
  }

  // Clouds, walls and open sky on one ray share the bearing, phase and
  // palette. Sample the actual illumination and depth at each front.
  struct HazeView {
    CityRay city;
    vec3 sky;
    vec3 fog;
    vec3 bank;
    vec3 upper;
    float away;
    float side;
    float phase;
    float weight;
  };
  HazeView hazeView(vec3 ray, vec3 sky) {
    #ifdef VIEW_AIR
      // The table holds lit air. Only the response of a surface is left.
      return HazeView(CityRay(vec3(0.), vec3(0.), vec2(0.)), sky, sky, sky, sky, 0., 0., 0., shadowHaze);
    #endif
    float away = hazeAway(ray);
    float side = hazeSide(ray);
    float mu = max(0.0, dot(ray, sunWorld));
    float phase = 0.9 + 0.6 * pow(mu, 6.0) + 0.7 * pow(mu, 32.0);
    float weight = mix(shadowHaze, awayHazeLight.x, away);
    // Both mist swatches start at the fog half-tone. Only the upper
    // layer borrows the overhead sky directly.
    vec3 fog = cloudStop(2, cloudAway(ray, sunWorld));
    vec3 mist = mix(fog, cloudHazeTint.rgb / hazeExposure, cloudHazeTint.a);
    vec3 other = mix(fog, awayHazeTint.rgb / hazeExposure, awayHazeTint.a);
    vec3 bank = directionalPaint(mix(mist, other, away), side, 1.0);
    vec3 upper = mix(sky, directionalPaint(fog, side, 1.0), 0.65);
    return HazeView(cityRay(ray), sky, fog, bank, upper, away, side, phase, weight);
  }

  #ifndef AIR_UV
    #define AIR_UV (gl_FragCoord.xy * texelSize)
  #endif
  #ifdef SHARED_AIR
  uniform sampler2D tAirLight, tAirLoss;
  ${AIR_COLUMN_GLSL}
  #endif

  vec3 hazeLight(vec3 ray, float metres, float centre, float bankShare, HazeView v) {
    #ifdef SHARED_AIR
    // Normalize the accumulated light by the amount of scattering.
    // The full-resolution mist still determines the optical depth.
    vec4 w = airWeights(metres);
    vec2 uv = AIR_UV;
    float loss = dot(w, textureLod(tAirLoss, uv, 0.));
    float lit = dot(w, textureLod(tAirLight, uv, 0.));
    float sun = loss > 1e-5 ? clamp(lit / loss, 0., 1.) : 1.;
    #else
    float sun = 1.0;
    if (hazeShadowStrength > 0.0 && any(greaterThan(hazeBeam, vec3(0.0)))) {
      vec3 p = ccViewInv[3].xyz + ray * centre;
      float reach = min(centre, metres - centre);
      // The broad light in the air can use coarser steps than the ground.
      float cloud = cloudShade > 0.0 ? mix(1.0, puffTransmission(p, csSun), cloudShade) : 1.0;
      sun = mix(1.0, citySun(v.city, centre, reach) * cloud, hazeShadowStrength);
    }
    #endif
    // A broad glow toward the sun. A cast shadow removes the beam but
    // skylight continues to illuminate the air. Compress around the metered
    // daylight so the artist's palette still reads at low sun.
    // Near the bright banks the lower hemisphere supplies diffuse light,
    // even where a tower blocks the direct beam.
    vec3 fill = mix(hazeFill, hazeBelow, 0.5 * bankShare);
    vec3 light = max(fill + hazeBeam * (sun * v.phase), 0.0);
    return 0.5 + light / (1.0 + light);
  }

  #ifdef CLOUD_VOLUME
    ${CLOUD_SHADOW_GLSL}
    uniform vec4 shadowSkyRange;
    uniform float surfaceShadowLift;

    // Use a rising value curve even when the sun is below the horizon.
    // A lit and a shaded sample on the same material cannot cross.
    vec3 liftSurfaceShade(vec3 colour) {
      float value = max(0., dot(colour, hazeLuma));
      float dark = 1. - smoothstep(0., max(1e-6, 0.36 * hazeDaylight), value);
      return colour * (1. + surfaceShadowLift * dark);
    }

    float surfaceShadowMix(float metres) {
      float t = clamp((metres - shadowSkyRange.z) / max(1., shadowSkyRange.w - shadowSkyRange.z), 0., 1.);
      float distanceMix = 1. - (1. - t) * (1. - t) * (1. - t);
      return mix(shadowSkyRange.x, shadowSkyRange.y, distanceMix);
    }

    vec3 surfaceInBankLight(vec3 colour, float low, float spread, float sun, float amount) {
      // Estimate the diffuse light of a shaded fold at this height.
      // The shaded upper shoulders see more open sky than the low deck.
      float sky = mix(0.54, 0.32, low);
      vec3 root = cloudShadowRoot(sqrt(max(toonRamp[0], 0.)), sqrt(max(toonRamp[1], 0.)),
        sqrt(max(toonRamp[2], 0.)), sky, cloudIllumination(hazeBeam));
      vec3 diffuse = cloudDiffuse(hazeFill, hazeBelow, sky) / hazeExposure;
      float day = smoothstep(-0.06, 0.10, sunWorld.y);
      vec3 bank = cloudRadiance(root, diffuse, day, 0.) * (0.91 + 0.22 * sky);

      // The geometric mean of surface and bank luminance retains relief
      // in shade. Above the diffuse range, reduce the weight inversely
      // with brightness so highlights retain their own colour. Both
      // branches increase with surface luminance for the same path.
      float value = max(0., dot(colour, hazeLuma));
      float relative = value / max(1e-6, dot(bank, hazeLuma));
      // Borrow the same blue-grey or violet as a shaded cloud before
      // the air path adds directional sky light to both. Keep the usual
      // bank reflection on sunlit faces and feather across penumbrae.
      float shadow = 1. - smoothstep(0.03, 0.36, sun);
      float weight = mix(0.49 * spread, amount, shadow) * (1.5 / max(1.5, relative));
      // Limit the return in dark contact shadows near the camera.
      float level = min(sqrt(relative), relative * (1. + spread));
      vec3 shaded = mix(colour, bank * level, weight);

      // The direct component sees the same sun and bright shoulders as
      // the cloud. Preserve some material colour and keep its luminance
      // above the corresponding shadow before the remaining air path.
      float beamY = dot(hazeBeam, hazeLuma);
      // Alpha stores 0.5 + 0.5 * sun in half precision. A direct share
      // below half a step is sampling bleed from a sunlit neighbour.
      if (sun < 1. / 2048. || beamY <= 1e-6) return shaded;
      vec3 beam = hazeBeam / beamY;
      vec3 mid = toonRamp[2] / max(1e-6, dot(toonRamp[2], hazeLuma));
      vec3 crest = toonRamp[3] / max(1e-6, dot(toonRamp[3], hazeLuma));
      vec3 shoulder = beam * mix(mid, crest, 0.69);
      float shoulderY = dot(shoulder, hazeLuma);
      if (shoulderY > 1e-6) beam = mix(beam, shoulder / shoulderY, 0.60);
      vec3 lit = mix(colour / max(value, 1e-6), beam, 0.70);
      lit *= 1.22 * max(value, dot(shaded, hazeLuma));
      return mix(shaded, lit, 0.96 * sun * spread);
    }
  #endif

  // The colour of the lit air over one path, and its optical depth in alpha.
  // No surface or cloud colour enters here.
  vec4 airColumn(vec3 ray, float metres, HazeView v, bool world, float fade) {
    // A surface dissolves into the actual sky at the draw limit. Match
    // the open-sky column there, including its complete bank crossing.
    vec3 span = hazeSpan(metres, false);
    float rate = hazeRate(v.away);
    float heightScale = hazeHeightScale(ccViewInv[3].y, ray.y * metres, rate);
    #ifdef CLOUD_VOLUME
      // The sky and solid geometry already receive molecular scattering.
      // The remaining aerosol is concentrated around the low cloud layer.
      float top = ccViewInv[3].y + ray.y * metres;
      float column = hazeHeightScale(ccViewInv[3].y, ray.y * metres, 1. / 1050.);
      heightScale *= 0.84 * column;
    #endif
    float air = hazeDepth(span, metres, hazeBeta, heightScale) * (1.0 - fade);
    vec3 opposite = span;
    float share = 0.0;
    if (hazeAwayCount >= 0 && v.away > 0.0 && fade < 1.0) {
      opposite = hazeSpan(metres, true);
      float w = v.away;
      float otherAir = hazeDepth(opposite, metres, hazeBeta, heightScale) * (1.0 - fade);
      air = mix(air, otherAir, w);
      // Clear air contributes no pigment even if its curve has a tint.
      share = w * otherAir / max(air, 1e-8);
    }
    float end = mix(min(metres, hazeFar), hazeFar, fade);
    vec2 mist = cloudHazePath(ccViewInv[3].xyz, ray, end, v.away);
    vec2 upper = upperHazePath(ccViewInv[3].y, ray.y, end);
    float depth = air + mist.x + upper.x;
    if (depth < 1e-6) return vec4(0., 0., 0., depth);
    float centre = (0.5 * metres * air + mist.y + upper.y) / depth;
    vec3 light = hazeLight(ray, max(metres, end), centre, mist.x / depth, v);
    // A tower and a cloud on the same sightline see the same sunward
    // glow. Fade only the chroma for older, neutral city haze. Optical
    // depth already controls how much of this reaches the viewer.
    vec3 skyLight = v.sky * light;
    vec3 base = world ? mix(vec3(dot(skyLight, hazeLuma)), skyLight, skyHazeMix) : skyLight;
    // The sky sample already carries its directional gradient. Light the
    // two painted contributions separately so even a fully tinted column
    // turns with the sun, without shading untinted air twice.
    float side = v.side;
    vec3 tint = directionalPaint(hazePigment(span), side, 1.0) * light;
    float density = exp(-max(ccViewInv[3].y + ray.y * metres, 0.0) * rate);
    #ifdef CLOUD_VOLUME
      // Reserve the tint of the artist's distance keys for low mist.
      density *= 0.18 * exp(-max(0., top) / 640.);
    #endif
    vec3 airColour = hazeTint(span, base, tint, density);
    if (share > 0.0) {
      vec3 otherTint = directionalPaint(hazePigment(opposite), side, 1.0) * light;
      airColour = mix(airColour, hazeTint(opposite, base, otherTint, density), share);
    }
    if (upper.x > 0.0) airColour = mix(airColour, v.upper * light, upper.x / (air + upper.x));
    return vec4(mix(airColour, v.bank * light, mist.x / depth), depth);
  }

  #ifdef AIR_VOLUME
    // The same columns on a grid of rays and distances, filled before this
    // pass. Colour is weighted by depth, so thin air adds no stray tint.
    uniform highp sampler2D tAirVolume;
    vec4 airAt(vec2 uv, float metres) {
      metres = min(metres, 0.999 * airStop(airVolumeSlices - 1.));
      float slice = clamp(log(1. + metres / airVolumeNear) * airVolumeRate, 0., airVolumeSlices - 1.001);
      // Optical depth grows with metres, so blend on the distance itself.
      float low = floor(slice), near = airStop(low);
      vec2 at = (uv * (airVolumeGrid - 1.) + 0.5) / airVolumeGrid;
      vec2 tile = vec2(mod(low, airVolumeTiles.x), floor(low / airVolumeTiles.x));
      vec2 next = vec2(mod(low + 1., airVolumeTiles.x), floor((low + 1.) / airVolumeTiles.x));
      vec4 air = mix(textureLod(tAirVolume, (at + tile) / airVolumeTiles, 0.),
                     textureLod(tAirVolume, (at + next) / airVolumeTiles, 0.), (metres - near) / (airStop(low + 1.) - near));
      return vec4(air.rgb / max(air.a, 1e-7), air.a);
    }
  #endif

  // RGB carries the lit air and surface. Alpha is the transmission through
  // that same column, before the brightness-dependent highlight rolloff.
  vec4 litHaze(vec3 colour, vec3 ray, float metres, HazeView v, float shade, bool world, float fade) {
    #ifdef VIEW_AIR
      vec4 lit = world ? surfaceAir(AIR_UV, metres) : paintedAir(AIR_UV, metres);
    #elif defined(AIR_VOLUME)
      vec4 lit = fade > 0. ? airColumn(ray, metres, v, world, fade) : airAt(AIR_UV, metres);
    #else
      vec4 lit = airColumn(ray, metres, v, world, fade);
    #endif
    float depth = lit.a;
    vec3 source = lit.rgb;
    #ifdef CLOUD_VOLUME
      float spread = 0., low = 0.;
      float top = ccViewInv[3].y + ray.y * metres;
      if (world) {
        low = 1. - smoothstep(280., 880., top);
        float path = (1. - exp(-max(0., metres - 45.) / 340.)) * (1. - exp(-160. * depth));
        spread = path * smoothstep(0., 0.65, densityScale) * (1. - fade);
        // The surface still receives diffuse light on short, clear paths.
        // The sky itself and every cloud take the unmodified air path.
        colour = surfaceInBankLight(liftSurfaceShade(colour), low, spread, clamp(1. - shade, 0., 1.),
          surfaceShadowMix(metres) * (1. - fade));
      }
    #endif
    if (depth < 1e-6) return vec4(colour, 1.0);
    #ifdef CLOUD_VOLUME
      if (spread > 0.) {
        // Leave mist pooled at the base. A clearer middle distance
        // separates the lit and shaded faces before the skyline fades.
        float clear = spread * smoothstep(110., 530., metres) * (1. - smoothstep(1800., 3350., metres));
        depth *= (1. + spread * (0.12 + 0.54 * low)) * (1. - 0.33 * clear);
        colour *= mix(1., 0.86, clear);
      }
    #endif

    // Transmission acts on the complete surface, including its specular
    // highlights. Protect lit planes and let shadows recede earlier in
    // all layers. The city uses value relative to this hour's daylight.
    // The clouds already carry the fraction in shadow before their sheen.
    float weight = v.weight * (1.0 - fade);
    float hold = 0.55 * min(weight, 1.0);
    float through = exp(-depth * (1.0 - hold));
    float value = dot(colour, hazeLuma);
    float sensitivity = world ? 1.0 - smoothstep(0.0, 0.22 * hazeDaylight, value) : clamp(shade, 0.0, 1.0);
    float sourceValue = dot(source, hazeLuma);
    float gap = max(sourceValue - value, 0.0);
    // Taper the extra light across the midtones even in thin air. Both
    // bounds have slopes shallower than -1 over the slider's range, so a
    // shaded wall can approach a lit neighbour without overtaking it.
    float extra = 1.0 - exp(-depth * (hold + 0.6 * weight));
    float budget = min(extra * sourceValue, hazeLiftLimit * hazeDaylight);
    float lift = min(extra * gap, budget * sensitivity);
    // The same air contributes the same colour over light and dark paint.
    // Lift only value in shade, without amplifying the tint or dividing by
    // the vanishing gap when the paint and the air are equally bright.
    // A small HDR glint can still reach white through a whole bank. Roll
    // off only its excess over the local air, in metered units. For a
    // fixed path x / (1 + k*x) stays increasing, and at or below the
    // air value (or in clear air) this leaves transmission unchanged.
    float excess = max(value - sourceValue, 0.0) * hazeExposure;
    float visible = through / (1.0 + hazeHighlightFade * (1.0 - through) * excess);
    return vec4(mix(source, colour + lift, visible), through);
  }

  // A single full mist crossing for open sky and every silhouette on this
  // ray. Keep the disc out of the reference that lights the distant city.
  vec4 skyMist(HazeView v, vec3 ray) {
    vec2 mist = cloudHazePath(ccViewInv[3].xyz, ray, hazeFar, v.away);
    vec2 upper = upperHazePath(ccViewInv[3].y, ray.y, hazeFar);
    float depth = mist.x + upper.x;
    if (depth < 1e-6) return vec4(0.0);
    float centre = (mist.y + upper.y) / depth;
    vec3 light = hazeLight(ray, hazeFar, centre, mist.x / depth, v);
    vec3 source = v.bank * light;
    // A grazing ray can run through kilometres of distant mist. Let its
    // scattered light approach the horizon instead of drawing a dark stripe
    // where the ray first meets the bank. Keep the local layer intact.
    float bankCentre = mist.y / max(mist.x, 1e-6);
    float farMist = smoothstep(800.0, 3400.0, bankCentre) * (1.0 - smoothstep(0.12, 0.32, abs(ray.y)));
    #ifdef CLOUD_VOLUME
      source = mix(source, v.sky, 0.95 * farMist);
    #else
      source = mix(source, v.sky, 0.95 * farMist * paintOn * paintDay);
    #endif
    if (upper.x > 0.0) source = mix(source, v.upper * light, upper.x / depth);
    return vec4(source, 1.0 - exp(-depth));
  }

  const float horizonStart = 1900.0;
  float horizonFade(float metres) {
    return smoothstep(horizonStart, 3100.0, metres);
  }
  // horizon.rgb is the sky through the complete mist column. Its alpha
  // selects the band around eye level, independently of the surface depth.
  vec3 horizonPaint(vec3 colour, vec4 horizon, float metres) {
    float weight = horizon.a * horizonFade(metres);
    if (weight <= 0.0) return colour;
    float skyY = max(dot(horizon.rgb, hazeLuma), 1e-6);
    float y = max(dot(colour, hazeLuma), 1e-6);
    float ratio = y / skyY;
    if (ratio <= 0.52) return colour;
    // Roll off the entire lit surface, including warm air and reflections.
    // This increasing curve approaches 91% of the sky without flattening
    // all bright faces to the same value. Borrow hue at equal luminance.
    float excess = ratio - 0.52;
    float level = 0.52 + 0.39 * excess / (0.39 + excess);
    vec3 tint = mix(colour / y, horizon.rgb / skyY, 0.75 * smoothstep(0.62, 1.9, ratio));
    return mix(colour, tint * (skyY * level), weight);
  }
`;
