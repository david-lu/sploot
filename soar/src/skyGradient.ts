import { Color, MathUtils, Vector4 } from 'three';
import { agxForward, solveAgx } from './agx';
import type { SkyPalette } from './paintsky';

export const SKY_STOP_LIMIT = 10;
export const SKY_STOP_GAP = 2;
export const SKY_SIDES = ['skyToward', 'skyAway'] as const;
export type SkySide = typeof SKY_SIDES[number];
/** Elevation in degrees. A linked stop carries its original colour when dragged. */
export type SkyStop = {
  angle: number;
  source: number;
  colour: string | null;
  // A named look can supply a colour that follows the hour. A hand-picked
  // colour takes precedence until Follow sun is switched back on.
  preset?: { colour: string; sunHeight: number };
};
export type SkyGradients = Partial<Record<SkySide, SkyStop[] | null>> & { skyFlat?: string | null };

export function sameSky(a: SkyStop[] | null | undefined, b: SkyStop[] | null) {
  if (!a || !b) return !a && !b;
  return a.length === b.length && a.every((s, i) => s.angle === b[i].angle && s.source === b[i].source
    && s.colour === b[i].colour && s.preset?.colour === b[i].preset?.colour && s.preset?.sunHeight === b[i].preset?.sunHeight);
}

export function validSkyStops(value: unknown): value is SkyStop[] {
  const colour = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const angle = (v: number) => Number.isInteger(v) && v >= 0 && v <= 90;
  return Array.isArray(value) && value.length >= 2 && value.length <= SKY_STOP_LIMIT
    && value[0]?.angle === 0 && value.at(-1)?.angle === 90
    && value.every((s, i) => s && angle(s.angle) && angle(s.source)
      && (s.colour === null || colour(s.colour))
      && (s.preset === undefined || (s.preset && colour(s.preset.colour) && Number.isFinite(s.preset.sunHeight)
        && s.preset.sunHeight >= -6 && s.preset.sunHeight <= 90))
      && (!i || s.angle - value[i - 1].angle >= SKY_STOP_GAP));
}

export function initialSkyStops(scale: number): SkyStop[] {
  // Sample the two low transitions more closely than the broad upper sky.
  const top = Math.round(MathUtils.radToDeg(Math.asin(0.5 * scale)));
  return [0, Math.round(9 * scale), Math.round(18 * scale), top, 43, 65, 90]
    .sort((a, b) => a - b)
    .filter((angle, i, list) => !i || angle - list[i - 1] >= 6)
    .map(angle => ({ angle, source: angle, colour: null }));
}

export function moveSkyStop(stops: SkyStop[], i: number, angle: number) {
  if (i <= 0 || i >= stops.length - 1 || !Number.isFinite(angle)) return;
  stops[i].angle = MathUtils.clamp(Math.round(angle), stops[i - 1].angle + SKY_STOP_GAP, stops[i + 1].angle - SKY_STOP_GAP);
}

// Match the falloff of the base sky palette, including the fade into dusk.
export function lookWeight(height: number, source: { sunHeight: number }) {
  return Math.exp(-Math.pow((height - source.sunHeight) / (source.sunHeight > 30 ? 42 : 14), 2));
}

export function skyWeight(height: number, source: { sunHeight: number }) {
  return lookWeight(height, source) * MathUtils.clamp((height + 6) / Math.max(0.001, source.sunHeight + 6), 0, 1);
}

// Work at unit exposure. Both the preview and edited stops use the sky's own
// tone curve, before the halo, brushwork, exposure compensation and grading.
export function skyPaint(palette: SkyPalette, punch: number, sunHeight: number,
  scale: number, strength: number, glowAmount: number, antiAmount: number) {
  const power = 1 + 0.35 * punch, sat = 1 + 0.4 * punch;
  const solve = (hex: string) => solveAgx(new Color(hex), 1, power, sat, new Color());
  const display = (c: Color) => '#' + new Color().fromArray(agxForward(c.toArray(), power, sat)).getHexString();
  const low = solve(palette.skyHorizon), mid = solve(palette.skyMid), high = solve(palette.skyZenith);
  const glow = solve(palette.skyGlow), anti = solve(palette.skyAnti);
  const horizontal = Math.cos(MathUtils.degToRad(sunHeight));
  const luminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const smooth = MathUtils.smoothstep;
  // Cardinal rays of paintedGradient. Sampling the finished preset here
  // keeps the two editors distinct even in saves with just one base palette.
  function preset(side: SkySide, angle: number) {
    const h = Math.sin(MathUtils.degToRad(angle)), band = h / scale;
    const sign = side === 'skyToward' ? 1 : -1;
    const az = sign * smooth(horizontal * Math.cos(MathUtils.degToRad(angle)), 0, 1);
    const weight = 1 - smooth(band, 0, 0.5);
    const c = low.clone().lerp(mid, smooth(band, 0, 0.3)).lerp(high, smooth(h, 0.2, 0.95));
    c.lerp(glow, weight * (0.5 + 0.5 * az) ** 2.5 * glowAmount);
    c.lerp(anti, weight * smooth(-az, 0, 1) * antiAmount);
    const tint = sign > 0 ? glow : anti;
    const value = luminance(tint);
    if (value > 1e-6) c.lerp(tint.clone().multiplyScalar(luminance(c) / value),
      (0.15 + 0.85 * weight) * (sign > 0 ? 0.22 : 0.82) * Math.abs(az) * strength);
    return c.multiplyScalar(2 ** ((sign > 0 ? 0.28 : 0.85) * az * strength));
  }
  return { solve, display, preset, sunHeight };
}

export function skyRamp(side: SkySide, edits: SkyStop[] | null | undefined, scale: number, paint: ReturnType<typeof skyPaint>) {
  const stops = edits ?? initialSkyStops(scale);
  const weights = stops.map(s => s.preset ? skyWeight(paint.sunHeight, s.preset) : 0);
  const colours = stops.map((s, i) => {
    if (s.colour) return paint.solve(s.colour);
    const base = paint.preset(side, s.source);
    if (!s.preset || !weights[i]) return base;
    const tint = paint.solve(s.preset.colour);
    return weights[i] === 1 ? tint : base.lerp(tint, weights[i]);
  });
  const linked = stops.map((s, i) => !weights[i] && s.colour === null && s.angle === s.source);
  const sample = (angle: number) => {
    let i = 1;
    while (i < stops.length - 1 && angle > stops[i].angle) i++;
    const base = paint.preset(side, angle);
    if (linked[i - 1] && linked[i]) return paint.display(base);
    const a = stops[i - 1].angle, b = stops[i].angle;
    const t = MathUtils.smoothstep(angle, a, b);
    const left = linked[i - 1] ? base : colours[i - 1].clone();
    return paint.display(left.lerp(linked[i] ? base : colours[i], t));
  };
  return {
    stops, sample,
    swatches: stops.map((s, i) => s.colour ?? (weights[i] === 1 ? s.preset!.colour : paint.display(colours[i]))),
    write(out: Vector4[], cuts: Float32Array, first: number) {
      // A fully linked ramp is identical to the procedural sky at every angle.
      if (!edits || linked.every(Boolean)) return 0;
      // Negative positions mark an untouched anchor. Offset by one to
      // distinguish the two kinds of 0° stop without another uniform.
      colours.forEach((c, i) => {
        const angle = stops[i].angle;
        out[i].set(c.r, c.g, c.b, linked[i] ? -1 - angle : angle);
        if (i > 0 && i < stops.length - 1) cuts[first + i - 1] = angle;
      });
      return stops.length;
    },
  };
}
