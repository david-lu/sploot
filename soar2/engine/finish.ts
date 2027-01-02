import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { PAINT_RADIUS, paintKernel, type PaintEffect } from '../../soar/src/takram';
import { EDGE_BLEND_GLSL } from './edgeBlend';
import { FLAT_ROOT } from './targets';

// The settled painting holds square roots. Ten bits of them are finer than
// the screen, in half the memory of half floats.
const KERNEL = paintKernel('glsl', PAINT_RADIUS, true).replace(/sqrt\(max\((.+?)\.rgb, 0\.0\)\)/g, '$1.rgb');
const EDGES = EDGE_BLEND_GLSL.replace(/textureLod\(inputBuffer, (.+?), 0\.\)\.rgb/g, 'light($1)')
  // The caller has read the four neighbours already.
  .replace('vec3 edgeBlend(vec2 uv, vec3 centre) {', 'vec3 edgeBlend(vec2 uv, vec3 centre, vec3 a, vec3 b, vec3 c, vec3 d) {')
  .replace(/ {4}vec3 a = light\(uv - x\).+\n.+uv \+ y\);\n/, '');

/** The paint filter of `PaintEffect` over square roots. Detail, edges and the
 * flat test share their four neighbours. Where those match the centre there is
 * no edge, no detail and nothing to even out, so the pixel is done. */
export class FinishEffect extends Effect {
  constructor(paint: PaintEffect) {
    super('FinishEffect', /* glsl */ `
      uniform float paintRadius, paintFrom, edgeStrength, textureStrength, olRatio, foldWash;
      uniform sampler2D paintGuide, tClouds, tBasePigment;
      uniform vec2 paintTravel;
      uniform vec3 edgeWash;
      vec3 light(vec2 uv) { vec3 c = textureLod(inputBuffer, uv, 0.).rgb; return c * c; }
      ${EDGES}

      // See PaintEffect.
      vec3 fineDetail(vec3 centre, vec3 a, vec3 b, vec3 c, vec3 d, float z) {
        vec3 loX = min(a, b), loY = min(c, d);
        vec3 hiX = max(a, b), hiY = max(c, d);
        vec3 lo = min(centre, min(loX, loY)), hi = max(centre, max(hiX, hiY));
        vec3 span = hi - lo;
        float range = max(span.r, max(span.g, span.b));
        float gain = smoothstep(0.006, 0.042, range) * (1. - smoothstep(0.26, 0.65, range));
        vec3 detail = centre - 0.5 * (max(loX, loY) + min(hiX, hiY));
        float travel = paintTravel.x + paintTravel.y / max(0.1, z);
        return clamp(centre + mix(1.12, 0.38, smoothstep(0.12, 1.35, travel)) * gain * detail, lo, hi);
      }

      vec3 evenOut(vec3 centre, vec3 resolved, vec2 uv, float depth, float radius, float finish) {
        #ifdef FAST_PAINT
          vec2 stepPx = texelSize * min(0.72 * radius, 1.0);
          vec4 sum = vec4(centre, 1.0);
          for (int i = 0; i < 4; i++) {
            vec2 axis = i < 2 ? vec2(stepPx.x, 0.0) : vec2(0.0, stepPx.y);
            vec3 tap = light(uv + (i % 2 == 0 ? axis : -axis));
            vec3 delta = tap - centre;
            sum += vec4(tap, 1.0) / (1.0 + 2.0 * dot(delta, delta));
          }
          return mix(resolved, sum.rgb / sum.a, 0.54 * finish);
        #else
          float wash = min(1.0, edgeWash.x * textureStrength);
          float protect = 0.0;
          if (wash > 0.0 && depth >= 1.0) {
            vec2 reach = edgeWash.y * olRatio * texelSize;
            vec2 gradient = vec2(
              textureLod(tClouds, uv + vec2(reach.x, 0), 0.0).a - textureLod(tClouds, uv - vec2(reach.x, 0), 0.0).a,
              textureLod(tClouds, uv + vec2(0, reach.y), 0.0).a - textureLod(tClouds, uv - vec2(0, reach.y), 0.0).a);
            protect = wash * smoothstep(0.0, 1.0, length(gradient));
          }
          if (foldWash * textureStrength > 0.0 && depth >= 1.0) {
            vec4 base = textureLod(tBasePigment, uv, 0.0);
            vec4 cloud = textureLod(tClouds, uv, 0.0);
            float change = length(cloud.rgb - base.rgb) / max(length(cloud.rgb + base.rgb), 0.0001);
            float mark = smoothstep(0.005, 0.045, change) * smoothstep(0.95, 1.0, base.a);
            protect = max(protect, min(0.82, 1.75 * foldWash * textureStrength) * mark);
          }
          radius *= 1.0 - 0.78 * protect;
          if (radius < 0.6) return centre;
          float stepPx = min(radius / ${PAINT_RADIUS}.0, 1.35);
          vec4 inputColor = vec4(sqrt(centre), 1.);
          vec3 c;
          vec4 v, m[8];
          for (int k = 0; k < 8; k++) m[k] = vec4(0.0);
          ${KERNEL}
          vec4 acc = vec4(0.0);
          for (int k = 0; k < 8; k++) {
            float sigma2 = abs(m[k].a - dot(m[k].rgb, m[k].rgb));
            acc += vec4(m[k].rgb, 1.0) / (1.0 + min(500.0 * sigma2, 100.0));
          }
          vec3 painted = acc.rgb / acc.w;
          return mix(resolved, painted * painted, 0.62 * finish);
        #endif
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec3 root = inputColor.rgb, centre = root * root;
        outputColor = vec4(centre, 1.);
        vec2 x = vec2(texelSize.x, 0.), y = vec2(0., texelSize.y);
        vec3 a = textureLod(inputBuffer, uv - x, 0.).rgb, b = textureLod(inputBuffer, uv + x, 0.).rgb;
        vec3 c = textureLod(inputBuffer, uv - y, 0.).rgb, d = textureLod(inputBuffer, uv + y, 0.).rgb;
        vec3 off = max(max(abs(a - root), abs(b - root)), max(abs(c - root), abs(d - root)));
        if (max(off.r, max(off.g, off.b)) < ${FLAT_ROOT}) return;
        a *= a; b *= b; c *= c; d *= d;
        vec4 guide = textureLod(paintGuide, uv, 0.);
        if (guide.z != 0.) {
          float far = depth >= 1.0 ? 1e6 : -getViewZ(depth);
          float radius = paintRadius * smoothstep(0.2 * paintFrom, paintFrom, far);
          float focus = guide.z > 0. ? 1. - smoothstep(0.8 * paintFrom, 4. * paintFrom, guide.z) : 0.;
          vec3 resolved = centre;
          if (focus > 0.) resolved = mix(resolved, fineDetail(centre, a, b, c, d, guide.z), focus);
          float reach = smoothstep(0.35 * paintFrom, 1.8 * paintFrom, abs(guide.z));
          float finish = (1. - focus) * reach * smoothstep(0., 0.29, guide.w);
          outputColor.rgb = finish <= 0. || radius < 0.6 ? resolved : evenOut(centre, resolved, uv, depth, radius, finish);
        }
        #ifdef EDGE_BLEND
          outputColor.rgb = max(vec3(0.), outputColor.rgb + edgeStrength * edgeBlend(uv, centre, a, b, c, d));
        #endif
      }`, {
      attributes: EffectAttribute.CONVOLUTION | EffectAttribute.DEPTH,
      uniforms: paint.uniforms as Map<string, THREE.Uniform>,
    });
  }

  /** Match the filter it stands in for. */
  follow(paint: PaintEffect) {
    let changed = false;
    for (const key of ['FAST_PAINT', 'EDGE_BLEND']) {
      if (paint.defines.has(key) === this.defines.has(key)) continue;
      if (paint.defines.has(key)) this.defines.set(key, '1');
      else this.defines.delete(key);
      changed = true;
    }
    if (changed) this.setChanged();
  }
}
