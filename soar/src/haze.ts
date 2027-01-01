import * as THREE from 'three';
import type { CloudHaze } from './cloudHaze';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { sampleVolumetric, VOLUMETRIC_MAX_BLUR, type Volumetric, type VolumetricKey } from '../../src/volumetric';

// Sploot's gradient, with range in metres and opacity measured for the haze itself.
export type HazePoint = VolumetricKey & { opacity: number };
export type HazeProfile = Omit<Volumetric, 'keys'> & { keys: HazePoint[] };
export type ViewHaze = CloudHaze & typeof HAZE_HEIGHT & { directionalHaze: number; hazeShadows: number; haze: number; hazeProfile: HazeProfile | null; customHaze: HazeProfile | null };
export const HAZE_BETA = 1.5e-5;
export const HAZE_HEIGHT = { hazeHeightDropOff: false, hazeHalfHeight: 1200 };
export const GROUND_HAZE = { groundHaze: 0.86, groundHazeStart: 1150, groundHazeCeiling: 1150 };
export const UPPER_RISE = 800;
export const GROUND_HAZE_FADE = 750;
export const MAX_HAZE_RANGE = 20000;

// Leave the first few roofs clear. The metres, opacity, tint and pixel radius
// below map directly to editable points in the distance haze panel.
type Stop = [metres: number, opacity: number, colour: string, amount: number, blur?: number];
export function presetHaze(...stops: Stop[]): HazeProfile {
  const range = stops[stops.length - 1][0];
  return {
    enabled: true, range, blend: 'linear',
    keys: [
      { position: 0, opacity: 0, tint: null, blur: 0 },
      ...stops.map(([metres, opacity, color, amount, blur = 0]) => ({
        position: metres / range, opacity, tint: { color, amount }, blur: blur / VOLUMETRIC_MAX_BLUR,
      })),
    ],
  };
}

export function hazeFromDensity(density: number, range: number): HazeProfile {
  return {
    enabled: true, range, blend: 'linear',
    keys: [0, 0.1, 0.25, 0.5, 1].map(position => ({
      position, opacity: 1 - Math.exp(-HAZE_BETA * density * range * position), tint: null, blur: 0,
    })),
  };
}

export function validHazeProfile(v: HazeProfile | null): v is HazeProfile {
  const fraction = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1;
  return !!v && typeof v.enabled === 'boolean' && Number.isFinite(v.range) && v.range >= 100 && v.range <= MAX_HAZE_RANGE
    && ['linear', 'smooth', 'step'].includes(v.blend)
    && Array.isArray(v.keys) && v.keys.length > 0 && v.keys.length <= MAX_HAZE_POINTS && v.keys.every(k => k && fraction(k.position)
      && fraction(k.opacity) && fraction(k.blur ?? 0) && (k.tint === null || (k.tint && fraction(k.tint.amount)
        && /^#[0-9a-f]{6}$/i.test(k.tint.color))));
}

// Include the keypoint itself in the new step, including at the far end.
export function sampleHaze(profile: HazeProfile, position: number) {
  return sampleVolumetric(profile, profile.blend === 'step' ? position + Number.EPSILON : position);
}

// The atmosphere pass already uses all 16 texture units on some GPUs. Keep
// the short list of points in uniforms, shared by the city, clouds and wisps.
export const MAX_HAZE_POINTS = 32;
export class DistanceHaze {
  private groundDepth = 0;
  private groundStart = 0;
  private playerAltitude = 0;
  private readonly points = Array.from({ length: 2 * MAX_HAZE_POINTS }, () => new THREE.Vector4(0, 0, 0, 0));
  private readonly colours = Array.from({ length: 2 * MAX_HAZE_POINTS }, () => new THREE.Color());
  readonly uniforms = {
    singlePalette: new THREE.Uniform(false),
    hazePoints: new THREE.Uniform(this.points), hazeColours: new THREE.Uniform(this.colours),
    hazeCount: new THREE.Uniform(0), hazeBlend: new THREE.Uniform(0),
    hazeExposure: new THREE.Uniform(1), hazeHasBlur: new THREE.Uniform(false),
    hazeHeightRate: new THREE.Uniform(0), awayHeightRate: new THREE.Uniform(0),
    groundHaze: new THREE.Uniform(new THREE.Vector2()),
    upperHaze: new THREE.Uniform(new THREE.Vector2()),
    hazeAwayCount: new THREE.Uniform(-1), hazeAwayBlend: new THREE.Uniform(0), hazeAwayBeta: new THREE.Uniform(0),
  };

  setHeight(toward: typeof HAZE_HEIGHT, away = toward) {
    const rate = (v: typeof HAZE_HEIGHT) => v.hazeHeightDropOff && v.hazeHalfHeight > 0 ? Math.LN2 / v.hazeHalfHeight : 0;
    this.uniforms.hazeHeightRate.value = rate(toward);
    this.uniforms.awayHeightRate.value = rate(away);
  }

  // Strength is the opacity of the full drop from the ceiling to world zero.
  setGroundHaze(strength: number, ceiling: number, start: number) {
    this.uniforms.groundHaze.value.x = ceiling;
    this.groundDepth = -Math.log(Math.max(1 - strength, 1e-5));
    this.groundStart = start;
    this.setPlayerAltitude(this.playerAltitude);
  }

  // Fade once per frame from Fey's altitude. Orbiting or zooming the
  // camera across the threshold must leave the layer's strength alone.
  setPlayerAltitude(y: number) {
    this.playerAltitude = y;
    const fade = THREE.MathUtils.smoothstep(y, this.groundStart, this.groundStart + GROUND_HAZE_FADE);
    this.uniforms.groundHaze.value.y = fade * this.groundDepth;
  }

  // Strength is the opacity of 2 km through the fully developed layer.
  setUpperAtmosphere(strength: number, altitude: number) {
    this.uniforms.upperHaze.value.set(altitude, -Math.log(Math.max(1 - strength, 1e-5)) / 2000);
  }

  set(profile: HazeProfile | null, sceneColour: (target: THREE.Color) => THREE.Color,
    away?: Pick<ViewHaze, 'haze' | 'hazeProfile'>) {
    this.uniforms.hazeHasBlur.value = false;
    this.write(profile, sceneColour, 0);
    this.uniforms.hazeAwayCount.value = -1;
    if (away) {
      this.uniforms.hazeAwayBeta.value = HAZE_BETA * away.haze;
      this.write(away.hazeProfile, sceneColour, MAX_HAZE_POINTS);
    }
  }

  private write(profile: HazeProfile | null, sceneColour: (target: THREE.Color) => THREE.Color, first: number) {
    const keys = profile?.enabled ? [...profile.keys].sort((a, b) => a.position - b.position) : [];
    const count = first ? this.uniforms.hazeAwayCount : this.uniforms.hazeCount;
    const blend = first ? this.uniforms.hazeAwayBlend : this.uniforms.hazeBlend;
    count.value = keys.length;
    this.points[first].setScalar(0);
    this.uniforms.hazeHasBlur.value ||= keys.some(k => (k.blur ?? 0) > 0);
    if (!profile?.enabled) return;
    blend.value = profile.blend === 'smooth' ? 1 : profile.blend === 'step' ? 2 : 0;
    keys.forEach((k, i) => {
      this.points[first + i].set(k.position * profile.range, k.opacity, k.blur ?? 0, k.tint?.amount ?? 0);
      // An untinted key fades the strength without dragging a neighbouring tint toward black.
      const c = sampleHaze(profile, k.position).color;
      const target = new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
      this.colours[first + i].copy(sceneColour(target));
    });
  }
}

export const UPPER_HAZE_GLSL = /* glsl */ `
  uniform vec2 upperHaze; // start altitude and extinction per metre
  // Optical depth and its first moment. Clip the ray to the linear rise
  // and the constant density above it, in either direction of travel.
  vec2 upperHazePath(float eyeY, float rayY, float metres) {
    #ifdef SIX_STOP_HAZE
      return vec2(0.0);
    #endif
    if (upperHaze.y <= 0.0) return vec2(0.0);
    const float rise = ${UPPER_RISE.toFixed(1)};
    float h = eyeY - upperHaze.x;
    float change = rayY * metres;
    if (max(h, h + change) <= 0.0) return vec2(0.0);
    if (abs(change) < 0.001) {
      float density = clamp((h + change * 0.5) / rise, 0.0, 1.0);
      return upperHaze.y * density * metres * vec2(1.0, 0.5 * metres);
    }
    vec2 bounds = clamp((vec2(0.0, rise) - h) / rayY, 0.0, metres);
    float start = min(bounds.x, bounds.y), span = abs(bounds.x - bounds.y);
    float a = clamp(h / rise, 0.0, 1.0), b = clamp((h + change) / rise, 0.0, 1.0);
    float mass = span * (a + b) * 0.5;
    float moment = start * mass + span * span * (a + 2.0 * b) / 6.0;
    float full = rayY > 0.0 ? metres - bounds.y : bounds.y;
    float centre = rayY > 0.0 ? metres - 0.5 * full : 0.5 * full;
    return upperHaze.y * vec2(mass + full, moment + full * centre);
  }
`;

export const HAZE_GLSL = /* glsl */ `
  uniform vec4 hazePoints[${2 * MAX_HAZE_POINTS}];
  uniform vec3 hazeColours[${2 * MAX_HAZE_POINTS}];
  #ifdef SIX_STOP_HAZE
    const int hazeCount = 6, hazeAwayCount = -1;
    const bool hazeHasBlur = false;
  #else
    uniform int hazeCount, hazeBlend, hazeAwayCount, hazeAwayBlend;
    uniform bool hazeHasBlur;
  #endif
  uniform float hazeAwayBeta;
  uniform vec3 hazeSun;
  float hazeAway(vec3 ray) {
    if (singlePalette) return 0.0;
    float span = length(ray.xz) * length(hazeSun.xz);
    float x = dot(ray.xz, hazeSun.xz) / max(span, 1e-5);
    return mix(0.5, smoothstep(-1.0, 1.0, -x), smoothstep(0.0, 0.45, span));
  }
  uniform float hazeExposure, hazeHeightRate, awayHeightRate;
  ${UPPER_HAZE_GLSL}
  uniform vec2 groundHaze; // ceiling and full vertical optical depth
  const vec3 hazeLuma = vec3(0.2126, 0.7152, 0.0722);
  // Find the bracketing points and blend weight once for all channels.
  vec3 hazeSpan(float metres, bool away) {
    #ifdef SIX_STOP_HAZE
      // The keys are sorted. Count boundaries at or before the sample,
      // including coincident keys, just like the general search below.
      vec4 edges = vec4(hazePoints[1].x, hazePoints[2].x, hazePoints[3].x, hazePoints[4].x);
      int a = int(dot(step(edges, vec4(metres)), vec4(1.0)) + step(hazePoints[5].x, metres));
      int b = min(a + 1, 5);
      float t = clamp((metres - hazePoints[a].x) / max(hazePoints[b].x - hazePoints[a].x, 1e-5), 0.0, 1.0);
      return vec3(float(a), float(b), a == b ? 0.0 : t);
    #else
    int first = away ? ${MAX_HAZE_POINTS} : 0;
    int end = first + (away ? hazeAwayCount : hazeCount);
    int blend = away ? hazeAwayBlend : hazeBlend;
    int a = first;
    for (int i = first + 1; i < end; ++i) {
      if (metres < hazePoints[i].x) {
        float t = clamp((metres - hazePoints[a].x) / max(hazePoints[i].x - hazePoints[a].x, 1e-5), 0.0, 1.0);
        if (blend == 1) t = t * t * (3.0 - 2.0 * t);
        if (blend == 2) t = 0.0;
        return vec3(float(a), float(i), t);
      }
      a = i;
    }
    return vec3(float(a), float(a), 0.0);
    #endif
  }
  vec4 hazeAt(vec3 span) {
    return mix(hazePoints[int(span.x)], hazePoints[int(span.y)], span.z);
  }
  float hazeRate(float away) {
    #ifdef SIX_STOP_HAZE
      return 0.0;
    #else
      return mix(hazeHeightRate, awayHeightRate, away);
    #endif
  }
  // Average exponential density along the sightline. Air below world zero
  // stays at full strength. Integrating from the lower end works in either
  // direction, including a view back down into the city from high up.
  float hazeHeightScale(float eyeY, float rise, float rate) {
    if (rate == 0.0) return 1.0;
    float low = eyeY + min(rise, 0.0);
    float height = abs(rise);
    float below = clamp(-low, 0.0, height);
    float x = (height - below) * rate;
    // Limit of (1 - exp(-x)) / x for a nearly level ray.
    float mean = x < 0.001 ? 1.0 - 0.5 * x : (1.0 - exp(-x)) / x;
    mean *= exp(-max(low, 0.0) * rate);
    return mix(mean, 1.0, below / max(height, 1e-5));
  }
  // Downward views cross little bank mist. Build depth with vertical
  // separation below the ceiling, leaving level flight to the distance
  // curve. A linear ramp from entry has quadratic mass and its centre
  // lies two thirds of the way down. Stop at zero even for sky rays.
  vec2 groundHazePath(float eyeY, float rayY, float metres) {
    if (groundHaze.y <= 0.0 || groundHaze.x <= 0.0 || rayY >= 0.0) return vec2(0.0);
    float entry = max(eyeY - groundHaze.x, 0.0);
    float drop = min(-rayY * metres, eyeY) - entry;
    if (drop <= 0.0) return vec2(0.0);
    float fraction = drop / groundHaze.x;
    float centre = (entry + (2.0 / 3.0) * drop) / -rayY;
    return groundHaze.y * fraction * fraction * vec2(1.0, centre);
  }

  float opticalDepth(float opacity) {
    return -log(max(1.0 - opacity, 1e-8));
  }
  // Scale distance haze before adding the independent cloud-top layer.
  float hazeDepth(vec3 span, float metres, float density, float heightScale) {
    bool away = span.x >= ${MAX_HAZE_POINTS}.0;
    if ((away ? hazeAwayCount : hazeCount) == 0) return metres * (away ? hazeAwayBeta : density) * heightScale;
    float a = hazePoints[int(span.x)].y, b = hazePoints[int(span.y)].y;
    float depth = opticalDepth(mix(a, b, span.z));
    // At full opacity the log's slope is infinite. Thinning that air by
    // height or bearing exposes the last few metres as a ring on the deck.
    // Ease into the opaque key in optical depth, preserving both endpoints
    // and the explicit step mode (which always samples the first key).
    float peak = max(a, b);
    if (peak > 0.98) {
      float t = smoothstep(0.5, 1.0, a > b ? 1.0 - span.z : span.z);
      depth = mix(depth, opticalDepth(peak), smoothstep(0.98, 1.0, peak) * t * t * t);
    }
    return depth * heightScale;
  }
  vec3 hazePigment(vec3 span) {
    return mix(hazeColours[int(span.x)], hazeColours[int(span.y)], span.z) / hazeExposure;
  }
  // The painted tint belongs to the air at the distance of the key.
  // Keep it over low roofs while the high air takes on the open sky colour.
  vec3 hazeTint(vec3 span, vec3 base, vec3 tint, float density) {
    float amount = hazeAt(span).w * density;
    if (amount <= 0.0) return base;
    // A bright sunset swatch can overpower the much darker overhead sky.
    // Give the slider the same weight for chromaticity as for luminance.
    float skyY = dot(base, hazeLuma), tintY = dot(tint, hazeLuma);
    if (min(skyY, tintY) < 1e-6) return mix(base, tint, amount);
    return mix(base / skyY, tint / tintY, amount) * mix(skyY, tintY, amount);
  }
  float hazeBlur(float metres, float eyeY, vec3 ray, float away) {
    float blur = hazeAt(hazeSpan(metres, false)).z;
    if (hazeAwayCount >= 0) blur = mix(blur, hazeAt(hazeSpan(metres, true)).z, away);
    return blur * hazeHeightScale(eyeY, ray.y * metres, hazeRate(away));
  }
`;

// After cloud compositing, alpha stores sharpness. Filter each axis in turn,
// ignoring sharper neighbours so the player doesn't bleed into distant walls.
export class HazeBlur extends Effect {
  constructor(horizontal: boolean, pixelRatio: THREE.Uniform<number>) {
    super('HazeBlur', /* glsl */ `
      uniform float hazeRatio;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        float radius = (1.0 - inputColor.a) * hazeRatio * ${VOLUMETRIC_MAX_BLUR}.0;
        vec3 sum = inputColor.rgb;
        float weight = 1.0;
        if (radius > 0.5) {
          float taps = min(12.0, ceil(radius * 0.5));
          vec2 stepUV = texelSize * ${horizontal ? 'vec2(1.0, 0.0)' : 'vec2(0.0, 1.0)'} * radius / taps;
          for (float i = 1.0; i <= taps; i++) {
            vec4 a = texture2D(inputBuffer, uv - stepUV * i);
            vec4 b = texture2D(inputBuffer, uv + stepUV * i);
            vec2 w = exp(-2.5 * i * i / (taps * taps)) * (1.0 - smoothstep(vec2(inputColor.a), vec2(inputColor.a + 0.1), vec2(a.a, b.a)));
            sum += a.rgb * w.x + b.rgb * w.y;
            weight += w.x + w.y;
          }
        }
        outputColor = vec4(sum / weight, ${horizontal ? 'inputColor.a' : '1.0'});
      }
    `, {
      blendFunction: BlendFunction.SRC, attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map([['hazeRatio', pixelRatio]]),
    });
  }
}
