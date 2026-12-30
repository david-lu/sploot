// Work in the isolated cloud buffer, before fog, scenery or rim strokes.
// As in Soar's colourBoundary, compare unpremultiplied square-root
// radiance at equal coverage and carry the shadow fraction with the dye.
export const cloudBody = /* glsl */ `
  varying vec2 vUv;
  uniform highp sampler2D tCur, tCurDist, tFront, tStreaks;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 brushOrigin;
  uniform float skyBrushwork, textureStrength, textureScale, colourWidth;


  // Compare a neighbour only to the same bank. An unrelated colour
  // has zero influence even on the direction of the brush.
  vec4 difference(vec2 uv, vec4 bank, vec4 centre) {
    vec4 other = textureLod(tCurDist, uv, 0.);
    float gap = abs(other.x * bank.a - bank.x * other.a);
    float span = other.y * bank.a + bank.y * other.a;
    float same = other.a * (1. - smoothstep(0.5, 1.5, gap / max(0.001, span)));
    vec4 sampleInk = vec4(textureLod(tCur, uv, 0.).rgb, other.z) / max(other.a, 0.001);
    return same * (vec4(sqrt(sampleInk.rgb), sampleInk.a) - centre);
  }

  // Two fixed projections through the volume. The long dimension
  // follows the shoulder. A broad warp from the density samples bends
  // the track. Filter along the colour contour, equally both ways so
  // reversing a gradient never reverses the phase of the stroke.
  vec2 streak(vec2 uv, vec2 tangent, float foot) {
    float lod = max(0.5, log2(max(1., foot * float(textureSize(tStreaks, 0).x))));
    // Both ends pick up the wash and the shorter, loaded corner of
    // the brush. The raised fibres break the stroke as it runs dry.
    vec4 pigment = 0.5 * (textureLod(tStreaks, uv - tangent, lod)
      + textureLod(tStreaks, uv + tangent, lod)) - 128. / 255.;
    float wet = pigment.r;
    float ridge = pigment.b + pigment.a;
    return vec2(mix(wet, ridge, 0.57), pigment.g + 0.32 * pigment.a);
  }

  vec2 brush(vec3 p, vec3 axis, float footprint, float distanceM, float warp) {
    vec3 q = p / max(0.25, textureScale);
    vec2 a = vec2(dot(q.xz, vec2(0.79, -0.61)), dot(q, vec3(0.37, 0.73, 0.48)));
    vec2 b = vec2(dot(q.xz, vec2(0.48, 0.88)), dot(q, vec3(-0.65, 0.69, 0.35)));
    vec2 dirA = vec2(dot(axis.xz, vec2(0.79, -0.61)), dot(axis, vec3(0.37, 0.73, 0.48)));
    vec2 dirB = vec2(dot(axis.xz, vec2(0.48, 0.88)), dot(axis, vec3(-0.65, 0.69, 0.35)));
    float foot = footprint / max(0.25, textureScale);
    float far = smoothstep(320., 1740., distanceM);
    vec2 shortMark = vec2(0.);
    if (far < 1.) shortMark = streak(a / vec2(261.2, 164.3) + brushOrigin.xy + vec2(0.018, 0.052) * warp,
      dirA * 0.012, foot / 430.);
    vec2 longMark = streak(b / vec2(681.2, 439.6) + brushOrigin.zy + vec2(0.032, -0.047) * warp,
      dirB * 0.014, foot / 1030.);
    // Blend fixed fields, never scale the coordinates with the camera.
    return mix(shortMark, longMark, 0.16 + 0.84 * far);
  }

  void main() {
    vec4 raw = textureLod(tCur, vUv, 0.);
    vec4 bank = textureLod(tCurDist, vUv, 0.);
    // Store only the signed change to radiance and shadow. The original
    // depth, coverage and foreground textures go straight to composite.
    gl_FragColor = vec4(0.);
    float widthM = fwidth(bank.x / max(0.01, bank.a));
    float pressure = min(1., skyBrushwork * 1.5) * min(1., textureStrength);
    if (bank.a < 0.5 || pressure <= 0.) return;
    vec4 centre = vec4(sqrt(raw.rgb / bank.a), bank.z / bank.a);
    vec2 size = vec2(textureSize(tCur, 0));
    vec2 uv = vUv;
    float reach = clamp(size.y / 57., 2.4, 8.) * mix(1., colourWidth, smoothstep(0., 0.12, centre.a));
    vec2 stepUV = 1.54 * reach / size;
    vec4 l = difference(uv - vec2(stepUV.x, 0.), bank, centre);
    vec4 r = difference(uv + vec2(stepUV.x, 0.), bank, centre);
    vec4 b = difference(uv - vec2(0., stepUV.y), bank, centre);
    vec4 t = difference(uv + vec2(0., stepUV.y), bank, centre);
    vec4 dark = min(vec4(0.), min(min(l, r), min(b, t)));
    vec4 light = max(vec4(0.), max(max(l, r), max(b, t)));
    vec3 range = light.rgb - dark.rgb;
    float contrast = length(range) / max(0.001, length(2. * centre.rgb + light.rgb + dark.rgb));
    float turn = smoothstep(0.027, 0.121, contrast);
    if (turn <= 0.) return;

    vec4 foreground = textureLod(tFront, vUv, 0.);
    vec3 tone = vec3(0.24, 0.64, 0.12);
    vec2 gradient = vec2(dot((r-l).rgb, tone), dot((t-b).rgb, tone));
    vec2 tangent = vec2(-gradient.y, gradient.x) * inversesqrt(1.e-6 + dot(gradient, gradient));
    vec3 view = (ccProjInv * vec4(uv * 2. - 1., 0., 1.)).xyz;
    vec3 ray = mat3(ccViewInv) * normalize(view);
    vec3 axis = mat3(ccViewInv) * vec3(tangent, 0.);
    float d = bank.x / bank.a;
    // A mean depth between layers can travel across the sky in one
    // pixel. Only put paint on a contiguous foreground.
    float coherence = smoothstep(0.59, 0.95, foreground.y / bank.a);
    float firmness = clamp(foreground.w / bank.a, 0., 1.) * coherence;
    float warp = clamp(foreground.z / bank.a, -1., 1.);
    float foot = 2. * d * abs(ccProjInv[1][1]) / size.y;
    // A slit between overlapping banks can span kilometres. Filter
    // before the projected stroke becomes narrower than a sample.
    float stretch = widthM / max(0.1, foot);
    foot += min(1.75 * foot, 0.64 * widthM);
    firmness *= 1. - smoothstep(0.81, 4.65, stretch);
    vec2 ink = vec2(0.);
    if (firmness > 0.) ink = brush(ccViewInv[3].xyz + ray * d, axis, foot, d, warp);
    // Modulate the colour join itself. A dry mark holds one plane of
    // colour a little longer, a wet one pulls its neighbour across.
    // Open gaps between loaded bristles on a coherent shoulder.
    float drag = clamp(warp * (1. - 0.86 * firmness) + firmness * 7.34 * ink.r, -1., 1.);
    drag = mix(drag, sign(drag) * smoothstep(0.12, 0.94, abs(drag)), 0.82 * firmness);
    float load = pressure * smoothstep(0.5, 0.94, bank.a) * turn
      * mix(1., 1.24, firmness) * (1. - 0.25 * smoothstep(420., 1930., d));
    // Deep folds can pick up more light from a neighbouring crest
    // than reaches the same fold in sunlight. Keep the underpaint.
    load *= 1. - 0.46 * smoothstep(0.84, 1., centre.a);
    vec4 picked = drag > 0. ? vec4(light.rgb, dark.a) : vec4(dark.rgb, light.a);
    vec4 dye = picked * (abs(drag) * min(0.94, 0.133 / max(0.001, contrast)));
    float dry = 0.5 * firmness * (1. - 0.45 * abs(drag));
    dye -= dry * (l + r + b + t) * 0.25;
    // Ease the warm pigment out at deep violet shadow boundaries.
    float split = smoothstep(0.11, 0.36, contrast);
    dye.rgb += range * (1. - 0.79 * split) * (firmness * ink.g) * 0.62 * vec3(1., 0.07, -1.);
    dye.rgb += centre.rgb * (1. - 0.65 * split) * (0.14 * firmness * ink.r);
    vec3 lo = max(-0.28 * centre.rgb, dark.rgb - 0.072 * range);
    vec3 hi = min(0.36 * centre.rgb, light.rgb + 0.072 * range);
    vec3 shift = clamp(load * dye.rgb, lo, hi);
    // (c + shift)^2 - c^2, exactly zero in unpainted areas.
    gl_FragColor = bank.a * vec4(shift * (2. * centre.rgb + shift), clamp(load * dye.a, dark.a, light.a));
  }
`;
