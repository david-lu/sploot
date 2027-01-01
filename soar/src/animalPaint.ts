// Only the animal-specific pigment and motion. The charcoal material
// provides the brush, rest coordinates, lighting, grain and contours.

/** Keep the walrus wash on its hide through the swimming stroke. */
export const hideWash = /* glsl */ `
  // Use the unpainted colour to keep both washes off the eyes and ivory.
  float hide = smoothstep(0.025, 0.09, diffuseColor.r) * (1.0 - smoothstep(0.42, 0.95, diffuseColor.r));
  {
    vec3 p = vPaper / 2.4;
    p.y += 0.11 * p.z * p.z + 0.045 * sin(p.x * 3.0 + p.z * 5.0);
    p.x += 0.055 * sin(3.6 * p.z + p.y);
    vec2 wash = paperWeights.x * strokeAt(p.zy * vec2(0.22, 0.32))
              + paperWeights.y * strokeAt(p.zx * vec2(0.24, 0.34) + 0.35)
              + paperWeights.z * strokeAt(p.xy * vec2(0.25, 0.33) - 0.4);
    float load = brushwork * mix(0.17, 1.0, hide);
    vec3 tone = vec3(0.54, 0.58, 0.64) * wash.x + vec3(0.32, 0.05, -0.29) * wash.y;
    diffuseColor.rgb *= max(vec3(0.21), 1.0 + load * tone);
  }
`;

/** Sweep the washes along the whale's length and around its girth in
 * rest space, then scumble across them, with a light touch around the eye.
 * The baked sheet supplies the colour. From close by, where a texel of it
 * is a foot wide, repaint it by hand: broad strokes along the body and
 * shorter dabs across them drag the sheet's edges and leave their own paint. */
export const whalePaint = /* glsl */ `
  // Metres over which the hand-painted coat fades out, then strokes per
  // unit of the whale's rest space for the broad pass and the dabs.
  const vec4 WHALE_NEAR = vec4(70.0, 260.0, 0.42, 1.15);
  const mat2 WHALE_TURN = mat2(0.83, 0.56, -0.56, 0.83);
  const float WHALE_DRAG = 0.004;
  const float WHALE_LOAD = 0.7;
  const vec3 WHALE_BODY = vec3(0.02, 0.024, 0.045);
  {
    vec3 rest = vec3(abs(vPaper.x), vPaper.yz) / 2.4;
    vec2 flow = vec2((46.9 - rest.z) / 89.8, 0.8 * atan(rest.x, rest.y) / PI);
    flow.y += 0.035 * sin(flow.x * 14.0 + flow.y * 5.0);
    vec2 wash = strokeAt(flow * vec2(3.4, 1.85));
    vec2 dry = strokeAt(flow * vec2(11.0, 6.0) + wash * 0.075);
    float awayFromEye = smoothstep(1.5, 5.0, distance(rest, vec3(11.6, 3.0, 23.7)));
    float strength = brushwork * mix(0.24, 1.0, awayFromEye);
    vec2 detail = vPaper.zx + vec2(-0.46, 0.57) * vPaper.y;
    vec2 scumble = strokeAt(detail * 0.058 + dry * 0.052);
    vec2 bristles = strokeAt(detail * vec2(0.32, 0.41) + scumble * 0.06);
    vec2 pigment = 0.78 * wash + 0.62 * dry + 0.46 * scumble + 0.32 * bristles;
    float close = strength * (1.0 - smoothstep(WHALE_NEAR.x, WHALE_NEAR.y, length(vViewPosition)));
    vec3 near = vPaper / 2.4;
    near.y += 0.4 * sin(0.8 * near.z + 0.5 * near.x);
    near.x += 0.4 * sin(0.7 * near.z + 0.6 * near.y);
    vec2 broad = paperWeights.x * strokeAt(near.zy * WHALE_NEAR.z)
               + paperWeights.y * strokeAt(near.zx * WHALE_NEAR.z + 0.35)
               + paperWeights.z * strokeAt(near.xy * WHALE_NEAR.z - 0.4);
    near = near * WHALE_NEAR.w + vec3(0.3 * broad, 0.0);
    vec2 dabs = paperWeights.x * strokeAt(WHALE_TURN * near.zy)
              + paperWeights.y * strokeAt(WHALE_TURN * near.zx + 0.35)
              + paperWeights.z * strokeAt(WHALE_TURN * near.xy - 0.4);
    vec2 hand = close * (broad + 0.5 * dabs);
    vec3 paint = texture2D(map, vMapUv + WHALE_DRAG * hand).rgb;
    paint *= 1.0 + strength * (pigment.x + vec3(0.45, 0.02, -0.38) * pigment.y);
    // The darkest hide still takes a visible stroke.
    paint = max(0.3 * paint, paint + max(paint, WHALE_BODY) * (WHALE_LOAD * hand.x + vec3(0.26, 0.02, -0.22) * hand.y));
    diffuseColor.rgb *= paint;
  }
`;

// Move the normal with the tail so the light follows the swimming fish.
export const fishBend = /* glsl */ `
  float id = fishPaint.w - 1.0;
  float beat = swimTime * (10.0 + 3.0 * fract(id * 0.618)) + id * 2.4 + school.w;
  float tail = max(0.0, 0.18 - position.z);
  float wave = sin(beat - 3.5 * tail);
  float swing = 0.29 * tail * tail * wave;
  float slope = 0.29 * tail * (2.0 * wave - 3.5 * tail * cos(beat - 3.5 * tail));
  objectNormal.z += slope * objectNormal.x;
`;
export const fishMotion = /* glsl */ `
  transformed.x += swing;
  transformed.y += max(0.0, abs(position.x) - 0.084) * 0.32 * sin(0.5 * beat);
`;
