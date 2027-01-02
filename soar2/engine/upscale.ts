import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import { EDGE_BLEND_GLSL } from './edgeBlend';
import { FLAT_ROOT } from './targets';

// Edge-directed reconstruction after AMD's EASU (FidelityFX FSR 1, MIT).
// Twelve taps, stretched along the local edge and narrowed across it. Every
// silhouette in the source already carries fractional coverage from the four
// world samples, which is what lets a slanted edge come back sharp.
const upscale = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D inputBuffer;
  ivec2 last;
  // Work in display values. Equal steps then look equal to the eye.
  vec4 tap(ivec2 p) {
    vec3 c = sqrt(max(vec3(0.), texelFetch(inputBuffer, clamp(p, ivec2(0), last), 0).rgb));
    return vec4(c, dot(c, vec3(0.5, 1., 0.5)));
  }
  // One of the four central texels votes for the direction of the edge.
  void vote(inout vec2 dir, inout float len, float w, float up, float left, float mid, float right, float down) {
    vec2 d = vec2(right - left, down - up);
    dir += d * w;
    vec2 most = max(vec2(abs(right - mid), abs(down - mid)), vec2(abs(mid - left), abs(mid - up)));
    vec2 l = clamp(abs(d) / max(most, vec2(1.e-5)), 0., 1.);
    len += dot(l * l, vec2(w));
  }
  void add(inout vec4 sum, vec4 c, vec2 off, vec2 dir, vec2 scale, float lob, float clip) {
    vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * scale;
    float d2 = min(dot(v, v), clip);
    float b = 0.4 * d2 - 1., a = lob * d2 - 1.;
    b = 25. / 16. * b * b - 9. / 16.;
    sum += vec4(c.rgb, 1.) * (b * a * a);
  }
  void main() {
    ivec2 size = textureSize(inputBuffer, 0);
    last = size - 1;
    vec2 at = vUv * vec2(size) - 0.5;
    ivec2 f = ivec2(floor(at));
    vec2 p = at - vec2(f);
    vec4 F = tap(f), G = tap(f + ivec2(1,0)), J = tap(f + ivec2(0,1)), K = tap(f + ivec2(1,1));
    vec3 lo = min(min(F.rgb, G.rgb), min(J.rgb, K.rgb)), hi = max(max(F.rgb, G.rgb), max(J.rgb, K.rgb));
    #ifdef SHORT
      // Between four equal texels there is no edge to follow.
      vec3 wide = hi - lo;
      if (max(wide.r, max(wide.g, wide.b)) < ${FLAT_ROOT}) {
        vec3 flat4 = mix(mix(F.rgb, G.rgb, p.x), mix(J.rgb, K.rgb, p.x), p.y);
        gl_FragColor = vec4(flat4 * flat4, 1.);
        return;
      }
    #endif
    vec4 B = tap(f + ivec2(0,-1)), C = tap(f + ivec2(1,-1));
    vec4 E = tap(f + ivec2(-1,0)), H = tap(f + ivec2(2,0));
    vec4 I = tap(f + ivec2(-1,1)), L = tap(f + ivec2(2,1));
    vec4 N = tap(f + ivec2(0,2)), O = tap(f + ivec2(1,2));
    vec2 dir = vec2(0.);
    float len = 0.;
    vote(dir, len, (1.-p.x)*(1.-p.y), B.a, E.a, F.a, G.a, J.a);
    vote(dir, len, p.x*(1.-p.y), C.a, F.a, G.a, H.a, K.a);
    vote(dir, len, (1.-p.x)*p.y, F.a, I.a, J.a, K.a, N.a);
    vote(dir, len, p.x*p.y, G.a, J.a, K.a, L.a, O.a);
    float d2 = dot(dir, dir);
    dir = d2 < 1. / 32768. ? vec2(1., 0.) : dir * inversesqrt(d2);
    len *= 0.5;
    len *= len;
    float reach = 1. / max(abs(dir.x), abs(dir.y));
    vec2 scale = vec2(1. + (reach - 1.) * len, 1. - 0.5 * len);
    float lob = 0.5 + (0.25 - 0.04 - 0.5) * len;
    float clip = 1. / lob;
    vec4 sum = vec4(0.);
    add(sum, B, vec2(0.,-1.) - p, dir, scale, lob, clip);
    add(sum, C, vec2(1.,-1.) - p, dir, scale, lob, clip);
    add(sum, E, vec2(-1.,0.) - p, dir, scale, lob, clip);
    add(sum, F, -p, dir, scale, lob, clip);
    add(sum, G, vec2(1.,0.) - p, dir, scale, lob, clip);
    add(sum, H, vec2(2.,0.) - p, dir, scale, lob, clip);
    add(sum, I, vec2(-1.,1.) - p, dir, scale, lob, clip);
    add(sum, J, vec2(0.,1.) - p, dir, scale, lob, clip);
    add(sum, K, vec2(1.,1.) - p, dir, scale, lob, clip);
    add(sum, L, vec2(2.,1.) - p, dir, scale, lob, clip);
    add(sum, N, vec2(0.,2.) - p, dir, scale, lob, clip);
    add(sum, O, vec2(1.,2.) - p, dir, scale, lob, clip);
    // Never past the four nearest texels, so an edge grows no halo.
    vec3 c = clamp(sum.rgb / sum.a, lo, hi);
    #ifdef SHORT
      gl_FragColor = vec4(c * c, 1.);
    #else
      gl_FragColor = vec4(c * c, texelFetch(inputBuffer, ivec2(vUv * vec2(size)), 0).a);
    #endif
  }
`;

// Contact light works from one depth per pixel, so its lines inside Fey's hair
// and along a ledge come out in steps. Round them off while a step is still
// one texel, in display values and from a fainter step than the last filter.
const round = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D inputBuffer;
  vec2 texelSize;
  ${EDGE_BLEND_GLSL.replace(/textureLod\(inputBuffer, (.+?), 0\.\)\.rgb/g, 'sqrt(max(vec3(0.), textureLod(inputBuffer, $1, 0.).rgb))').replaceAll('0.1', '0.045')}
  void main() {
    texelSize = 1. / vec2(textureSize(inputBuffer, 0));
    vec4 colour = textureLod(inputBuffer, vUv, 0.);
    vec3 c = sqrt(max(vec3(0.), colour.rgb));
    c = max(vec3(0.), c + edgeBlend(vUv, c));
    gl_FragColor = vec4(c * c, colour.a);
  }
`;

/** Brings the graded scene to the size of the canvas before the brush work. */
export const upscalePass = (short = false) => screenPass(short ? '#define SHORT\n' + upscale : upscale);
export const roundPass = () => screenPass(round);

function screenPass(fragmentShader: string) {
  const pass = new ShaderPass(new THREE.ShaderMaterial({
    uniforms: { inputBuffer: new THREE.Uniform(null) }, depthTest: false, depthWrite: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader,
  }));
  return pass;
}
