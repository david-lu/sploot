// Reproject the painted scene before the final filter. Keep the current
// alpha and never accumulate history on the player. Each guide holds signed
// view distance: negative for clouds and sky, positive for the city.
export const settle = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D inputBuffer, tLastPaint, tGuide, tLastGuide, tActors;
  uniform mat4 clipToView, toLastClip;
  uniform bool reset;
  uniform float playerOn;
  uniform vec2 invSize;
  void main() {
    vec4 now = textureLod(inputBuffer, vUv, 0.);

    // A single bright texel on a moving leaf or distant window can
    // alternate between lit and unlit. Soften only local extrema, even
    // on disocclusion, where no reprojected sample is safe to use.
    vec2 x = vec2(invSize.x, 0.), y = vec2(0., invSize.y);
    vec3 a = textureLod(inputBuffer, vUv - x, 0.).rgb;
    vec3 b = textureLod(inputBuffer, vUv + x, 0.).rgb;
    vec3 c = textureLod(inputBuffer, vUv - y, 0.).rgb;
    vec3 d = textureLod(inputBuffer, vUv + y, 0.).rgb;
    vec3 lo = min(min(a,b), min(c,d));
    vec3 hi = max(max(a,b), max(c,d));
    now.rgb = mix(now.rgb, clamp(now.rgb, lo - 0.025, hi + 0.025), 0.52);
    // Narrow ink lines can occupy less than one pixel. Estimate
    // coverage from the four current neighbours, leaving flat colour
    // and linear ramps alone. Never trail a previous pose behind Fey.
    vec3 residual = 0.25 * (a + b + c + d) - now.rgb;
    vec3 energy = abs(residual);
    float detail = max(energy.r, max(energy.g, energy.b));
    now.rgb += 0.32 * smoothstep(0.012, 0.15, detail) * residual;
    gl_FragColor = now;
    if (reset || (playerOn > 0.5 && texelFetch(tActors, ivec2(gl_FragCoord.xy), 0).g > 0.5)) return;
    vec4 guide = textureLod(tGuide, vUv, 0.);
    if (guide.w <= 0.) return;
    vec3 ray = (clipToView * vec4(vUv * 2. - 1., 0., 1.)).xyz;
    vec4 p = toLastClip * vec4(ray * (abs(guide.z) / -ray.z), 1.);
    if (p.w <= 0.) return;
    vec2 uv = 0.5 + 0.5 * p.xy / p.w;
    if (any(greaterThanEqual(abs(uv - 0.5), vec2(0.5)))) return;
    vec4 old = textureLod(tLastGuide, uv, 0.);
    if (sign(old.z) != sign(guide.z) || old.w <= 0.) return;
    float dz = abs(abs(old.z) - p.w) / max(p.w, 0.1);
    float keep = 1. - smoothstep(0.02, guide.z < 0. ? 0.28 : 0.085, dz);
    // Light, wind and translucent effects can move without any depth
    // change. Bound the old paint by today's local range and reject
    // large changes entirely, including a bright sky behind a dark wing.
    lo = min(lo, now.rgb);
    hi = max(hi, now.rgb);
    vec3 history = textureLod(tLastPaint, uv, 0.).rgb;
    vec3 delta = abs(history - now.rgb);
    keep *= 1. - smoothstep(0.10, 0.29, max(delta.x, max(delta.y, delta.z)));
    vec3 safe = clamp(history, lo - 0.016, hi + 0.016);
    // Release old colour quickly once the camera comes to rest.
    float motion = smoothstep(0., 0.50, length((uv - vUv) / invSize));
    gl_FragColor.rgb = mix(now.rgb, safe, mix(0.48, 0.80, motion) * keep);
  }
`;
