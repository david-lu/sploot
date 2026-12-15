import { Color, Uniform, Vector4 } from 'three';
import { BRUSHES, MAX_CLOUD_STOPS, stopColour, type GradientKey, type GradientSettings } from './cloudGradient';
import type { Look } from './looks';

// Keep the bounce ramp in the second half. Adding a stop to one ramp
// never moves the other, and both use the same shader sampler.
const capacity = 2 * MAX_CLOUD_STOPS;
const slots = <T>(create: () => T) => Array.from({ length: capacity }, create);
const vectors = () => new Uniform(slots(() => new Vector4()));
const luminance = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

/** Shared by the puff material and the distant cloud composite. Keep the
 * vectors stable for the stationary-camera cache and the AgX solver. */
export class CloudBandPalette {
  readonly uniforms = {
    bandCount: new Uniform(0), bounceBandCount: new Uniform(0),
    bandToward: vectors(), bandAway: vectors(), bandStyle: vectors(),
  };
  private readonly targets = slots(() => [new Color(), new Color()]);
  private readonly scene = slots(() => [new Color(), new Color()]);

  set(look: Look & GradientSettings) {
    this.uniforms.bandCount.value = this.write(look, 'cloudGradient', 0);
    this.uniforms.bounceBandCount.value = this.write(look, 'cloudBounceGradient', MAX_CLOUD_STOPS);
  }

  private write(look: Look & GradientSettings, key: GradientKey, first: number) {
    const { bandStyle, bandToward, bandAway } = this.uniforms;
    const g = look[key];
    if (!g?.enabled) return 0;
    g.stops.forEach((stop, j) => {
      const i = first + j;
      this.targets[i][0].set(stopColour(look, stop, 'toward', key));
      this.targets[i][1].set(stopColour(look, stop, 'away', key));
      bandToward.value[i].w = stop.at;
      const blend = g.blends[j];
      if (!blend) return;
      bandAway.value[i].w = BRUSHES.indexOf(blend.texture);
      bandStyle.value[i].set(blend.softness, blend.bleed, blend.strength, blend.size);
    });
    return g.stops.length;
  }

  solve(solveColour: (target: Color, out: Color) => Color) {
    const { bandCount, bounceBandCount, bandToward, bandAway } = this.uniforms;
    for (let first = 0; first < capacity; first += MAX_CLOUD_STOPS) {
      const count = first ? bounceBandCount.value : bandCount.value;
      for (let side = 0; side < 2; side++) {
        const ramp = side ? bandAway.value : bandToward.value;
        // Limit an overly bright shadow in scene light without changing the
        // artist's stored hue. A linear directional mix preserves this order.
        let ceiling = Infinity;
        for (let i = first + count - 1; i >= first; i--) {
          const c = solveColour(this.targets[i][side], this.scene[i][side]);
          const y = luminance(c);
          if (y > ceiling) c.multiplyScalar(ceiling / y);
          ceiling = Math.min(y, ceiling);
          ramp[i].set(c.r, c.g, c.b, ramp[i].w);
        }
      }
    }
  }
}

export const CLOUD_GRADIENT_GLSL = /* glsl */ `
  uniform int bandCount, bounceBandCount;
  const int bounceStart = ${MAX_CLOUD_STOPS};
  uniform vec4 bandToward[${capacity}], bandAway[${capacity}], bandStyle[${capacity}];

  // The shadow end follows exposure to the sky. Let increasing direct
  // illumination take over monotonically, before the original cel steps.
  float cloudBandValue(float shade, float light, float away) {
    float beam = light - 0.26 * away * cloudHalfToneWidth;
    float lit = clamp(0.49 + 0.60 * (beam - 0.055), 0.32, 1.0);
    return mix(0.32 * shade, lit, smoothstep(-0.24, 0.02, beam));
  }
  float cloudBandMix(float t, vec4 style) {
    float u = t + 0.8 * style.y * t * (1.0 - t);
    float halfWidth = max(0.005, 0.5 * style.x);
    float core = smoothstep(0.5 - halfWidth, 0.5 + halfWidth, u);
    float wash = style.x * style.x + 0.24 * style.y * (1.0 - style.x);
    return mix(core, u, wash);
  }
  vec3 bandInk(int i, float away) {
    return mix(bandToward[i].rgb, bandAway[i].rgb, directionalClouds * away);
  }
  // World-anchored pigment. The puff pass sends pressure through the same
  // depth and colour boundary test as the ordinary brush. The distant
  // height field has no paint buffer, so there we move only the transition.
  float bandPressure(float brush, vec4 style, vec3 world, float foot) {
    if (brush < 0.5 || style.z * textureStrength <= 0.0 || textureSize(tDabs, 0).x < 2) return 0.0;
    float unit = 0.008 / (textureScale * style.w);
    if (brush > 2.5) unit *= 3.4;
    else if (brush > 1.5) {
      world = vec3(world.x * 0.29, world.y * 1.9 + world.x * 0.62, world.z * 0.54);
      foot *= 1.5;
    }
    float ink = dapple(world, unit, foot, 0.0);
    return style.z * (2.0 * smoothstep(0.25, 0.75, ink) - 1.0);
  }
  vec3 bandPaint(int first, int count, float value, float away, vec3 world, float foot, bool distant, out float pressure) {
    int i = first;
    for (int j = 1; j < ${MAX_CLOUD_STOPS - 1}; ++j) {
      if (j >= count - 1 || value < bandToward[first + j].w) break;
      i = first + j;
    }
    float start = bandToward[i].w;
    float t = clamp((value - start) / (bandToward[i + 1].w - start), 0.0, 1.0);
    vec4 style = bandStyle[i];
    vec3 low = bandInk(i, away), high = bandInk(i + 1, away);
    pressure = 0.0;
    if (any(notEqual(low, high))) pressure = bandPressure(bandAway[i].w, style, world, foot);
    if (first == bounceStart) pressure *= 4.0 * t * (1.0 - t);
    if (distant) {
      // Taper the displacement to zero at the stops. A single solid
      // interval has no colour difference for the brush to reveal.
      t += 0.55 * clamp(pressure * textureStrength, -1.0, 1.0) * t * (1.0 - t);
    }
    return mix(low, high, cloudBandMix(t, style));
  }
  vec3 cloudBandPaint(float value, float away, vec3 world, float foot, bool distant, out float pressure) {
    return bandPaint(0, bandCount, value, away, world, foot, distant, pressure);
  }
`;
