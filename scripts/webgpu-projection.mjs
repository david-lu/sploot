import { MAX_RESOLUTION_KEYS } from '../src/depth-resolution.ts';

// The Gaussian prepass owns the stroke and next-history textures until
// projection overwrites them. Borrow those targets and the compact order
// buffer for the quad attributes. Only covariance needs new storage.
export function projectionSources({ occludeVert, projectFrag }) {
  const between = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const uniforms = between(occludeVert, 'uniform usampler2D uSplats;', 'out vec2 vUV;')
    .replace('uniform usampler2D uOrder;', '')
    .replace(/uniform (int|bool) u(DrawCount|First|Last|Reverse);/g, '');
  const io = between(occludeVert, 'out vec2 vUV;', 'void main()');
  const start = between(occludeVert, '  float detail = detailWeight(i);', '  mat3 J =');
  const jacobian = between(occludeVert, '  mat3 J =', '  mat3 T =');
  const ellipse = between(occludeVert, '  float b = cov[0][1];', '  vec2 k = 2.0 / uViewport;');
  const prepare = `${uniforms}
uniform int uCount;
uniform vec2 uFullFocal;
uniform float uExactScale;
layout(local_size_x=128) in;
void main() {
  ivec2 pixel = ivec2(gl_GlobalInvocationID.xy);
  uint i = uint(pixel.y)*1024u + uint(pixel.x);
  if (i >= uint(uCount)) return;
  extra[i] = uvec2(0u);
  int vBack;
  vec3 vColor;
${start}
${jacobian.replaceAll('uFocal', 'uFullFocal')}
  mat3 T = J * mat3(uView);
  mat3 cov = T * Vrk * transpose(T);
  imageStore(covOut, pixel, floatBitsToUint(vec4(cov[0][0], cov[0][1], cov[1][1], z)));
  // Exact powers of two commute with the projection's floating-point
  // operations. For rounded or asymmetric targets use their own focal lengths.
  if (uExactScale != 0.0) {
    cov *= uExactScale * uExactScale;
  } else {
${jacobian.replace('mat3 J =', 'J =')}
    T = J * mat3(uView);
    cov = T * Vrk * transpose(T);
  }
${ellipse}
  // Keep direction and radii separate until the vertex stage. Rounding
  // scaled axes before applying the corner moves some samples across
  // subpixel boundaries, changing both colour and the occlusion mask.
  vec2 radii = min(3.0 * sqrt(vec2(l1, l2)), vec2(1024.0));
  imageStore(axesOut, pixel, floatBitsToUint(vec4(major, radii)));
  imageStore(colorOut, pixel, floatBitsToUint(vec4(vColor,alpha)));
  vec2 centre = clip.xy / clip.w;
  imageStore(centreOut, pixel, uvec4(floatBitsToUint(centre),0u,0u));
  // Each rotated axis can extend by at most its radius in either
  // direction. Leave a pixel for rounding at the viewport boundary.
  // Keep the projection and its rounding intact above, but leave the
  // draw token zero so all four vertices skip their attribute fetches.
  vec2 limit = vec2(1.0) + (radii.x + radii.y + 1.0) * 2.0 / uViewport;
  if (any(greaterThan(abs(centre), limit))) return;
  extra[i] = uvec2(floatBitsToUint(whole),uint(vBack));
}`;
  const vertex = `
uniform usampler2D uOrder;
uniform int uDrawCount;
uniform int uFirst;
uniform int uLast;
uniform bool uReverse;
uniform vec2 uViewport;
uniform usampler2D uStroke0;
uniform usampler2D uStroke1;
uniform usampler2D uCentres;
uniform usampler2D uCovariance;
${io}
void main() {
${between(occludeVert, '  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);', '  float detail = detailWeight(i);')}
  uvec2 meta = extra[i];
  if (meta.x == 0u) return;
  ivec2 pixel = ivec2(int(i & 1023u), int(i >> 10));
  vec4 axes = uintBitsToFloat(texelFetch(uStroke0,pixel,0));
  vec4 color = uintBitsToFloat(texelFetch(uStroke1,pixel,0));
  vec2 centre = uintBitsToFloat(texelFetch(uCentres,pixel,0).xy);
  vec2 corner = vec2(float(gl_VertexID & 1),float((gl_VertexID >> 1) & 1))*2.0-1.0;
  vUV = corner*3.0;
  vBack = int(meta.y);
  vWhole = uintBitsToFloat(meta.x);
  vAlpha = color.a;
  vColor = color.rgb;
  vZ = uintBitsToFloat(texelFetch(uCovariance,pixel,0).w);
  vec2 ax1 = axes.xy * axes.z;
  vec2 ax2 = vec2(-axes.y, axes.x) * axes.w;
  gl_Position = vec4(centre + (corner.x * ax1 + corner.y * ax2) * (2.0 / uViewport), 0.0, 1.0);
}`;
  const projection = 'uniform usampler2D uCovariance;\n' + projectFrag.replace(
    between(projectFrag, '  mat3 cov =', '  float mid = 0.5 * (a + d);'),
    `  vec3 sharedCov = uintBitsToFloat(texelFetch(uCovariance, ivec2(gl_FragCoord.xy), 0).xyz);
  float a = sharedCov.x + 0.3;
  float b = sharedCov.y;
  float d = sharedCov.z + 0.3;
`
  );
  return { prepare, vertex, projection };
}

// Project once, in the pixel coordinates of the actual colour attachment
// for each splat. Keep NDC, world-space distances and Gaussian samples shared.
// Scale the covariance *before* adding the 0.3 pixel reconstruction filter.
export function depthProjection(source) {
  const start = source.indexOf('void emit(');
  if (start < 0) throw Error('Missing stroke projection');
  const scale = `
uniform vec4 uResolutionSteps[${MAX_RESOLUTION_KEYS}];
vec2 rasterScale = vec2(1.0);
`;
  const body = source.slice(start)
    .replace(/\b(uFocal|uViewport)\b/g, '($1 * rasterScale)')
    .replace(/\b(uMinWidth|uMaxWidth|uMaxLength|uRulePx|uPencilWidth|uBoilPx|uVolBlurPx|uSizes\[\w+\])/g, '($1 * rasterScale.x)')
    .replace('  vec4 clip = uProj * cam;', `
  for (int band = 0; band < ${MAX_RESOLUTION_KEYS}; band++) {
    vec4 stepInfo = uResolutionSteps[band];
    if (stepInfo.y == 0.0 || -cam.z <= stepInfo.x) break;
    // Both draws share the same continuously varying projected footprint.
    if (-cam.z < stepInfo.w) {
      rasterScale = mix(rasterScale, stepInfo.yz, smoothstep(stepInfo.x, stepInfo.w, -cam.z));
      break;
    }
    rasterScale = stepInfo.yz;
  }
  vec4 clip = uProj * cam;`)
    .replace('  float a = sharedCov.x', `
  sharedCov *= rasterScale.xxy * rasterScale.xyy;
  float a = sharedCov.x`);
  return source.slice(0, start) + scale + body;
}

// Accumulate the visible transition weight with the same coverage and order
// as the paint. Fading individual strokes makes dense surfaces turn opaque
// long before the intended fade is finished. Only transition passes bind
// the second colour attachment.
export function featherStroke(source, stage) {
  if (stage === 'vertex') {
    return `
uniform usampler2D uSplats;
uniform vec4 uBandAxis;
uniform vec2 uBandFade;
flat out float vBandWeight;
` + source.replace('  uvec4 a = texelFetch(uStroke0, tc, 0);', `
  vBandWeight = 0.0;
  if (uBandFade.y > uBandFade.x) {
    vec3 pos = uintBitsToFloat(texelFetch(uSplats, ivec2(2 * tc.x, tc.y), 0).xyz);
    float depth = dot(pos, uBandAxis.xyz) + uBandAxis.w;
    vBandWeight = smoothstep(uBandFade.x, uBandFade.y, depth);
  }
  uvec4 a = texelFetch(uStroke0, tc, 0);`);
  }
  return `
flat in float vBandWeight;
layout(location = 1) out vec4 bandWeight;
` + source.replace('void main()', 'void paintStroke()') + `
void main() {
  paintStroke();
  bandWeight = vec4(fragColor.a * vBandWeight, 0.0, 0.0, fragColor.a);
}`;
}
