import * as THREE from 'three';
import { BRUSHWORK, brushTexture } from './brushstroke';
import { SKY_STOP_LIMIT, skyPaint, skyRamp, type SkyGradients } from './skyGradient';

// Two vec4s per side hold all boundaries between the horizon and zenith.
const CUTS_PER_SIDE = 8;

/**
 * The painted sky (the Ghibli look's): a sky the way background painters lay one in, rather than the air's physics.
 *
 * As the painting guides have it (and the stylized skies in games and Blender after them): lightest at the horizon,
 * darkening up through a middle band to the zenith, in a few broad zones blended softly, as one big airbrushed
 * gradient; the side toward the sun warmer and brighter low down, the far side cooler (at a low sun, the pink of the
 * anti-twilight arch) and a glow round the sun. Each look supplies its own colours. The hourly keys below guide
 * the changes as the sun moves and also supply the defaults when drawing without a look.
 *
 * Everything far goes into it: the haze over the world is toward this sky's colour along that ray, and at the draw
 * distance things are lost in it outright, so they leave nothing behind (takram.ts and cloudvol.ts both draw it, from
 * this GLSL and these uniforms).
 */
export const PAINTED_SKY_GLSL = /* glsl */ `
  uniform float paintOn;
  uniform float paintDay;
  uniform bool paintSingle; // Flat sky, independent of the number of palettes.
  uniform bool singlePalette;
  uniform vec3 paintZenith;
  uniform vec3 paintMid;
  uniform vec3 paintHorizon;
  uniform vec3 paintGlow;
  uniform vec3 paintAnti;
  uniform vec4 paintAmount;
  uniform vec2 paintDirection; // Sky gradient, then painted haze and mist.
  uniform vec2 paintBand; // Inverse band height and sunward falloff.
  uniform vec4 paintTowardStops[${SKY_STOP_LIMIT}];
  uniform vec4 paintAwayStops[${SKY_STOP_LIMIT}];
  uniform vec4 paintCuts[4]; // Up to eight interior stops per direction.
  uniform vec3 paintRamps; // Toward and away stop counts, then inverse exposure.
  uniform vec3 paintSun;
  uniform vec2 paintSunShape; // Radius on the unit sphere and glow strength.
  uniform sampler2D skyBrush;
  uniform float skyBrushwork;

  // Signed alignment along the horizon. Keep both projected lengths so
  // the two sides meet smoothly overhead. Ease through zero so the change
  // from one tint to the other leaves no line at right angles to the sun.
  float sunSide(vec3 ray, vec3 up, vec3 sun) {
    vec3 horizontal = sun - up * dot(sun, up);
    float x = clamp(dot(ray, horizontal), -1.0, 1.0);
    if (x > 0.0) {
      // Shape the bearing alone. The sunward response is half strength at
      // the selected angle for a level view and a sun on the horizon.
      float h = dot(ray, up);
      float span = sqrt(max(1e-10, (1.0 - h * h) * dot(horizontal, horizontal)));
      x /= mix(paintBand.y, 1.0, min(x / span, 1.0));
    }
    return x * abs(x) * (3.0 - 2.0 * abs(x));
  }

  // Borrow hue at equal luminance. A bright horizon swatch mustn't bleach
  // the upper sky or override a dark mist. Keep the far horizon luminous
  // enough to silhouette the city even at the strongest setting.
  vec3 directionalPaint(vec3 colour, float side, float tintStrength) {
    if (singlePalette) return colour;
    float toward = max(side, 0.0), away = max(-side, 0.0);
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec3 tint = side > 0.0 ? paintGlow : paintAnti;
    float value = dot(tint, Y);
    if (!paintSingle && value > 1e-6) {
      tint *= dot(colour, Y) / value;
      colour = mix(colour, tint, tintStrength * (0.22 * toward + 0.82 * away));
    }
    return colour * exp2(0.28 * toward - 0.85 * away);
  }

  // A linked stop fades the edit back into the exact procedural sky
  // along this ray. Editing one band leaves all other bands intact.
  vec4 skyStop(bool toward, int index, vec3 base) {
    vec4 s = toward ? paintTowardStops[index] : paintAwayStops[index];
    return s.w < 0.0 ? vec4(base, -1.0 - s.w) : vec4(s.rgb * paintRamps.z, s.w);
  }
  vec3 skyStopColour(bool toward, float count, float angle, vec3 base) {
    // Count the boundaries at or below the angle. Two stops need no
    // search, and the usual three to six stops fit in one comparison.
    float index = 0.0;
    if (count > 2.0) index = dot(step(paintCuts[toward ? 0 : 2], vec4(angle)), vec4(1.0));
    if (count > 6.0) index += dot(step(paintCuts[toward ? 1 : 3], vec4(angle)), vec4(1.0));
    vec4 a = skyStop(toward, int(index), base);
    vec4 b = skyStop(toward, int(index) + 1, base);
    return mix(a.rgb, b.rgb, smoothstep(a.w, b.w, angle));
  }

  // The gradient colours already include the preset tints. The disc, halo
  // and paper texture still go over the artist's paint. Ease the bearing
  // toward the mean at either pole, where a compass direction disappears.
  vec3 skyWithEdits(vec3 base, vec3 ray, vec3 up, vec3 sun, float h) {
    if (paintRamps.x + paintRamps.y == 0.0 || paintSingle) return base;
    float angle = degrees(asin(clamp(h, 0.0, 1.0)));
    if (singlePalette) return skyStopColour(true, paintRamps.x, angle, base);
    vec3 horizontal = sun - up * dot(sun, up);
    float elevation = dot(ray, up);
    float span = sqrt(max(0.0, (1.0 - elevation * elevation) * dot(horizontal, horizontal)));
    float x = clamp(dot(ray, horizontal) / max(1e-5, span), -1.0, 1.0);
    if (x > 0.0) x /= mix(paintBand.y, 1.0, x);
    float blend = 0.5 + 0.5 * sign(x) * smoothstep(0.0, 1.0, abs(x)) * smoothstep(0.0, 0.45, span);
    vec3 toward = base, away = base;
    if (paintRamps.x > 0.0) toward = skyStopColour(true, paintRamps.x, angle, base);
    if (paintRamps.y > 0.0) away = skyStopColour(false, paintRamps.y, angle, base);
    return mix(away, toward, blend);
  }

  vec3 paintedGradient(vec3 d, vec3 up, vec3 sun, bool textured) {
    if (paintSingle) return paintMid;
    // Mirror the gradient below the horizon, but use the real ray for the halo.
    float elevation = dot(d, up), h = abs(elevation);
    float mu = clamp(dot(d, sun), 0.0, 1.0);
    float band = h * paintBand.x;
    vec3 c = mix(paintHorizon, paintMid, smoothstep(0.0, 0.3, band));
    c = mix(c, paintZenith, smoothstep(0.2, 0.95, h));
    if (!singlePalette) {
      float az = sunSide(d, up, sun);
      float low = 1.0 - smoothstep(0.0, 0.5, band);
      // The sun's side warm and bright low down, the far side cooler.
      c = mix(c, paintGlow, low * pow(0.5 + 0.5 * az, 2.5) * paintAmount.x);
      c = mix(c, paintAnti, low * smoothstep(0.0, 1.0, -az) * paintAmount.y);
      // Keep the upper bands' own blues above a warm sunset.
      c = directionalPaint(c, az * paintDirection.x, mix(0.15, 1.0, low));
    }
    c = skyWithEdits(c, d, up, sun, h);
    // The visible sky carries the wash. Air over clouds and buildings
    // takes its directional colour without projecting strokes onto them.
    if (textured) {
      float angle = h < 0.99 ? atan(d.z, d.x) : 0.0;
      vec2 uv = vec2(angle * (5.0 / 6.28318531), 1.33 * elevation + 0.13 * d.x * d.z);
      vec2 wash = textureLod(skyBrush, uv, 0.8).rg - 0.5;
      float weight = (0.38 + 0.62 * smoothstep(0.0, 0.24, h)) * (1.0 - smoothstep(0.68, 0.97, h));
      c *= 1.0 + (0.24 * wash.x + vec3(0.13, 0.02, -0.10) * wash.y) * weight * skyBrushwork;
    }
    return c + paintGlow * (0.08 * pow(mu, 24.0) + 0.24 * pow(mu, 150.0)) * paintAmount.z;
  }
  /** Only rays that see the sky get the disc and its close glow. Haze samples the gradient alone. */
  vec3 paintedSky(vec3 d, vec3 up, vec3 sun, bool disc) {
    float h = dot(d, up);
    vec3 c = paintedGradient(d, up, sun, true);
    if (!disc || paintAmount.w <= 0.0) return c;

    // Chord length keeps small suns precise. Measure the halo from the rim in disc radii.
    float r = length(d - sun) / paintSunShape.x;
    float edge = max(r - 1.0, 0.0);
    float halo = 0.30 * exp2(-2.8 * edge) + 0.07 * exp2(-0.7 * edge);
    // Lift the halo against bright skies too, particularly the gold behind a setting sun.
    float skyLight = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 tint = mix(paintGlow, paintSun, 0.35) + 0.8 * skyLight;
    c += tint * (halo * paintSunShape.y * paintAmount.w);
    // Cover the glow with the disc so even a strong halo leaves its centre the chosen colour.
    float cover = h >= 0.0 ? 1.0 - smoothstep(0.64, 1.36, r * r) : 0.0;
    return mix(c, paintSun, cover * paintAmount.w);
  }`;

/**
 * Where the world starts going into the sky, and where it's gone: shares of the draw distance. New storeys come in at
 * 0.92 of it (city.ts, by their nearest point), so they're out of the sky before they're seen: nothing pops.
 */
export const FADE_FROM = 0.55, FADE_TO = 0.9;

export const SUN_DEFAULTS = { sunSize: 1, sunGlow: 1, directionalSky: 0, directionalHaze: 0, sunSpread: 60, horizonScale: 1 };
// The previous 1.7° disc at 100%. The shader measures the chord between two unit directions.
const sunChord = (scale: number, natural = false) =>
  2 * Math.sin(THREE.MathUtils.degToRad(natural ? 0.267 : 0.85) * scale / 2);

type RGB = readonly [number, number, number];
const SKY_UNIFORMS = {
  skyZenith: 'paintZenith', skyMid: 'paintMid', skyHorizon: 'paintHorizon', skyGlow: 'paintGlow', skyAnti: 'paintAnti', skySun: 'paintSun',
} as const;
export type SkyPalette = Record<keyof typeof SKY_UNIFORMS, string>;
export const SKY_COLOURS = Object.keys(SKY_UNIFORMS) as (keyof SkyPalette)[];
export const SKY_GRADIENT = SKY_COLOURS.filter(k => k !== 'skySun');
/** A key: the sky at a sun height (its sine): sRGB 0 to 255, and how strong its glow, far side and halo are. */
type Key = { at: number; zenith: RGB; mid: RGB; horizon: RGB; glow: RGB; anti: RGB; sun: RGB; amount: RGB };
const KEYS: Key[] = [
  // Deep dusk: the light gone but for a band low in the west; violet-blue above.
  { at: -0.09, zenith: [16, 22, 52], mid: [44, 44, 86], horizon: [110, 78, 112], glow: [190, 104, 92], anti: [58, 58, 98], sun: [255, 105, 122], amount: [0.7, 0.4, 0.15] },
  // The sun just down: rose and coral low, violet up, the far side pink.
  { at: -0.03, zenith: [30, 44, 98], mid: [96, 90, 140], horizon: [228, 140, 120], glow: [255, 150, 92], anti: [178, 132, 168], sun: [255, 88, 85], amount: [0.9, 0.6, 0.45] },
  // Sunset: orange and gold low on the sun's side, the far side pink, still blue high up.
  { at: 0.03, zenith: [30, 72, 132], mid: [118, 134, 170], horizon: [252, 176, 120], glow: [255, 160, 84], anti: [206, 160, 184], sun: [255, 106, 69], amount: [0.95, 0.6, 0.75] },
  // Golden hour: warm cream low, clear blue above.
  { at: 0.14, zenith: [14, 86, 140], mid: [56, 140, 176], horizon: [226, 214, 182], glow: [255, 214, 150], anti: [150, 184, 206], sun: [255, 188, 78], amount: [0.7, 0.35, 0.55] },
  // Afternoon: the blend's blue, a pale horizon.
  { at: 0.4, zenith: [22, 88, 168], mid: [58, 136, 204], horizon: [158, 206, 230], glow: [232, 238, 228], anti: [120, 180, 222], sun: [255, 239, 174], amount: [0.35, 0.2, 0.35] },
  // Noon: a deep clear azure overhead, pale at the horizon.
  { at: 0.85, zenith: [20, 84, 166], mid: [54, 132, 204], horizon: [150, 202, 230], glow: [224, 236, 232], anti: [112, 176, 220], sun: [255, 250, 224], amount: [0.25, 0.15, 0.3] },
];

function skyKeys(elev: number) {
  let i = 0;
  while (i < KEYS.length - 2 && elev > KEYS[i + 1].at) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  return { a, b, t: THREE.MathUtils.smoothstep(elev, a.at, b.at) };
}

/** The natural sky at this sun height, before a look or hand edits. */
export function hourlySky(elev: number): SkyPalette {
  const { a, b, t } = skyKeys(elev);
  const hex = (key: Exclude<keyof Key, 'at' | 'amount'>) =>
    '#' + lerp3(a[key], b[key], t).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  return { skyZenith: hex('zenith'), skyMid: hex('mid'), skyHorizon: hex('horizon'), skyGlow: hex('glow'), skyAnti: hex('anti'), skySun: hex('sun') };
}

/**
 * The clouds' colours by the same sun heights (sRGB 0 to 255): their shade, middle and lit side, and their
 * underside. By day the Ghibli Cloud blend's own (measured off its render), its shade turned a little toward the blue-grey of
 * the painting it was made from (its own, measured, is greener) and its lit side a little toward white; lower, as the painters key them to the
 * light: warm cream lit sides over cool blue-grey shade at golden hour, peach and rose over lavender at sunset, then
 * rose and violet, and blue-violet in the dusk.
 */
type CloudKey = { at: number; shade: RGB; middle: RGB; lit: RGB; under: RGB };
const CLOUD_KEYS: CloudKey[] = [
  { at: -0.09, shade: [58, 64, 108], middle: [86, 86, 132], lit: [116, 104, 150], under: [50, 56, 98] },
  { at: -0.03, shade: [96, 98, 146], middle: [164, 128, 160], lit: [232, 152, 146], under: [86, 88, 136] },
  { at: 0.03, shade: [136, 132, 170], middle: [222, 172, 172], lit: [255, 196, 156], under: [118, 114, 156] },
  { at: 0.14, shade: [148, 172, 190], middle: [222, 214, 196], lit: [252, 230, 188], under: [136, 162, 188] },
  // (By day the shade's a clear step darker and more violet than the pale horizon behind it: at the horizon's own
  // blue, a far cloud's shadow side is the sky's colour and the cloud's a scatter of white scraps. The lit side a
  // warm white, its half-tone a grey-blue under that.)
  { at: 0.4, shade: [156, 172, 216], middle: [216, 222, 240], lit: [255, 250, 236], under: [122, 140, 198] },
  { at: 0.85, shade: [154, 172, 218], middle: [214, 222, 241], lit: [255, 251, 238], under: [120, 140, 200] },
];
/** The clouds' colours (sRGB 0 to 1) for a sun at sine-height `elev`. */
export function paintedClouds(elev: number): Record<'shade' | 'middle' | 'lit' | 'under', [number, number, number]> {
  let i = 0;
  while (i < CLOUD_KEYS.length - 2 && elev > CLOUD_KEYS[i + 1].at) i++;
  const a = CLOUD_KEYS[i], b = CLOUD_KEYS[i + 1], t = THREE.MathUtils.smoothstep(elev, a.at, b.at);
  const f = (k: 'shade' | 'middle' | 'lit' | 'under') => lerp3(a[k], b[k], t).map((v) => v / 255) as [number, number, number];
  return { shade: f('shade'), middle: f('middle'), lit: f('lit'), under: f('under') };
}

/**
 * The cards' colours (the blend's own material on them: its four-stop ramp, its blue and its white), sRGB 0 to 1, for
 * a sun at sine-height `elev`.
 */
export function paintedCards(elev: number): CardPalette {
  // (Its four stops from the hour's painted keys, dark to light: a real cloud's whites and blue-greys by day rather
  // than the blend's own cream and teal, which heaped up by the thousand read as custard.)
  const c = paintedClouds(elev);
  return { ramp: [c.under.map((v) => v * 0.9) as [number, number, number], c.shade, c.middle, c.lit], blue: c.under, white: c.lit };
}
type CardPalette = { ramp: [number, number, number][]; blue: [number, number, number]; white: [number, number, number] };
const lerp3 = (a: RGB, b: RGB, t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The painted sky's uniforms (the same objects, put on every effect that draws it) and its colours for the hour. */
export class PaintedSky {
  private readonly toward = Array.from({ length: SKY_STOP_LIMIT }, () => new THREE.Vector4());
  private readonly away = Array.from({ length: SKY_STOP_LIMIT }, () => new THREE.Vector4());
  private readonly cuts = new Float32Array(2 * CUTS_PER_SIDE);
  private readonly ramps = new THREE.Vector3();
  readonly uniforms = new Map<string, THREE.Uniform>([
    ['paintOn', new THREE.Uniform(0)], ['paintDay', new THREE.Uniform(1)], ['paintSingle', new THREE.Uniform(false)],
    ...Object.values(SKY_UNIFORMS).map((k) => [k, new THREE.Uniform(new THREE.Color())] as [string, THREE.Uniform]),
    ['paintAmount', new THREE.Uniform(new THREE.Vector4())],
    ['paintDirection', new THREE.Uniform(new THREE.Vector2())],
    ['paintBand', new THREE.Uniform(new THREE.Vector2(1, 1))],
    ['paintTowardStops', new THREE.Uniform(this.toward)],
    ['paintAwayStops', new THREE.Uniform(this.away)],
    ['paintCuts', new THREE.Uniform(this.cuts)],
    ['paintRamps', new THREE.Uniform(this.ramps)],
    ['paintSunShape', new THREE.Uniform(new THREE.Vector2(sunChord(SUN_DEFAULTS.sunSize), SUN_DEFAULTS.sunGlow))],
    ['skyBrush', new THREE.Uniform(brushTexture())],
    ['skyBrushwork', BRUSHWORK],
  ]);

  // Shared by the sky, opaque materials, haze, wisps and both cloud passes.
  constructor(readonly singlePalette = new THREE.Uniform(false)) {
    this.uniforms.set('singlePalette', singlePalette);
  }

  /** Puts these uniforms on an effect (its own map). */
  share(into: Map<string, THREE.Uniform>) { for (const [k, u] of this.uniforms) into.set(k, u); }

  private readonly targets = new Map<keyof SkyPalette, THREE.Color>();

  /** Cache the chosen sRGB swatches in linear space. Exposure can still change every frame. */
  setColours(colours: SkyPalette & Partial<typeof SUN_DEFAULTS> & SkyGradients & { sunHeight?: number; punch?: number }, single = false) {
    // Soar2 reads the primary ramp as an elevation gradient. Keep the
    // original saved look intact for opening the same view in Soar.
    const unified = this.singlePalette.value;
    if (unified) colours = { ...colours, skyAnti: colours.skyMid, directionalSky: 0, directionalHaze: 0, sunSpread: SUN_DEFAULTS.sunSpread };
    this.uniforms.get('paintSingle')!.value = single;
    const { sunSize = SUN_DEFAULTS.sunSize, sunGlow = SUN_DEFAULTS.sunGlow,
      directionalSky = SUN_DEFAULTS.directionalSky, directionalHaze = SUN_DEFAULTS.directionalHaze } = colours;
    this.uniforms.get('paintDirection')!.value.set(directionalSky, directionalHaze);
    const spread = THREE.MathUtils.clamp(colours.sunSpread ?? SUN_DEFAULTS.sunSpread, 15, 80);
    const scale = THREE.MathUtils.clamp(colours.horizonScale ?? SUN_DEFAULTS.horizonScale, 0.4, 1.8);
    const half = Math.cos(THREE.MathUtils.degToRad(spread));
    this.uniforms.get('paintBand')!.value.set(1 / scale, half / (1 - half));
    this.uniforms.get('paintSunShape')!.value.set(sunChord(sunSize, unified), sunGlow);
    for (const k of SKY_COLOURS) {
      const hex = single && k === 'skyMid' ? colours.skyFlat ?? colours[k] : colours[k];
      this.targets.set(k, new THREE.Color(hex));
    }
    const { sunHeight = 0, punch = 1, skyToward, skyAway } = colours;
    const { a, b, t } = skyKeys(Math.sin(THREE.MathUtils.degToRad(sunHeight)));
    const [glow, anti] = lerp3(a.amount, b.amount, t);
    const paint = skyPaint(colours, punch, sunHeight, scale, directionalSky, unified ? 0 : glow, unified ? 0 : anti);
    const primary = skyRamp('skyToward', skyToward, scale, paint);
    const previews = {
      skyToward: primary,
      skyAway: unified ? primary : skyRamp('skyAway', skyAway, scale, paint),
    };
    // Keep unused lanes above the zenith, including after removing a stop.
    this.cuts.fill(91);
    const toward = previews.skyToward.write(this.toward, this.cuts, 0);
    const away = unified ? 0 : previews.skyAway.write(this.away, this.cuts, CUTS_PER_SIDE);
    this.ramps.set(toward, away, 1);
    return previews;
  }

  /**
   * The colours for a sun at sine-height `elev`, each solved by `solve` (sRGB target in, scene colour out: back
   * through the tone curve at the exposure in use, so the screen shows these colours whatever it is); fading to the
   * physical sky (takram's) as it gets dark.
   */
  update(on: boolean, elev: number, solve: (target: THREE.Color, out: THREE.Color) => void, exposure = 1) {
    const u = this.uniforms;
    u.get('paintOn')!.value = on ? 1 : 0;
    if (!on) return;
    this.ramps.z = 1 / exposure;
    const { a, b, t } = skyKeys(elev);
    const single = u.get('paintSingle')!.value;
    if (single) {
      // The haze and twilight fill also read these colours. Solve the one swatch just once.
      const mid = u.get('paintMid')!.value;
      solve(this.targets.get('skyMid')!, mid);
      for (const k of ['paintZenith', 'paintHorizon', 'paintAnti']) u.get(k)!.value.copy(mid);
      solve(this.targets.get('skyGlow')!, u.get('paintGlow')!.value);
      solve(this.targets.get('skySun')!, u.get('paintSun')!.value);
    } else {
      const fallback = this.targets.size ? undefined : hourlySky(elev);
      for (const k of SKY_COLOURS) {
        const target = fallback ? TARGET.set(fallback[k]) : this.targets.get(k)!;
        solve(target, u.get(SKY_UNIFORMS[k])!.value);
      }
    }
    const m = lerp3(a.amount, b.amount, t);
    const { x: radius, y: glow } = u.get('paintSunShape')!.value as THREE.Vector2;
    // Fade the last sliver as the disc sets. A zero size hides both the sun and its halo.
    const opacity = radius > 0 ? THREE.MathUtils.smoothstep(elev, -radius, 0) : 0;
    (u.get('paintAmount')!.value as THREE.Vector4).set(this.singlePalette.value ? 0 : m[0], this.singlePalette.value ? 0 : m[1], radius > 0 ? m[2] * glow : 0, opacity);
    // (After dark the physical sky's, with its stars and moon.)
    u.get('paintDay')!.value = single ? 1 : THREE.MathUtils.smoothstep(elev, -0.16, -0.08);
  }
}
const TARGET = new THREE.Color();
