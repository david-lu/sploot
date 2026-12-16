// Only the animal-specific pigment and motion. The charcoal material
// provides the brush, rest coordinates, lighting, grain and contours.

/** Keep the walrus wash on its hide through the swimming stroke. */
export const hideWash = /* glsl */ `
  {
    vec3 p = vPaper / 2.4;
    p.y += 0.11 * p.z * p.z + 0.045 * sin(p.x * 3.0 + p.z * 5.0);
    p.x += 0.055 * sin(3.6 * p.z + p.y);
    vec2 wash = paperWeights.x * strokeAt(p.zy * vec2(0.22, 0.32))
              + paperWeights.y * strokeAt(p.zx * vec2(0.24, 0.34) + 0.35)
              + paperWeights.z * strokeAt(p.xy * vec2(0.25, 0.33) - 0.4);
    float hide = smoothstep(0.025, 0.09, diffuseColor.r) * (1.0 - smoothstep(0.42, 0.95, diffuseColor.r));
    float load = brushwork * mix(0.17, 1.0, hide);
    vec3 tone = vec3(0.54, 0.58, 0.64) * wash.x + vec3(0.32, 0.05, -0.29) * wash.y;
    diffuseColor.rgb *= max(vec3(0.21), 1.0 + load * tone);
  }
`;

/** Follow the whale's flank and wrap the last passes across the spine
 * in rest space, keeping a light touch around the eye and throat pleats. */
export const whalePaint = /* glsl */ `
  {
    vec2 uv = vMapUv;
    vec2 flow = mix(uv, vBlade.xy, vBlade.z);
    flow.y += 0.035 * sin(flow.x * 14.0 + flow.y * 5.0);
    vec2 wash = strokeAt(flow * vec2(3.4, 1.85));
    vec2 dry = strokeAt(flow * vec2(11.0, 6.0) + wash * 0.075);
    float awayFromEye = smoothstep(0.02, 0.08, length(uv - vec2(0.274, 0.636)));
    float strength = brushwork * mix(0.24, 1.0, awayFromEye);
    vec2 drag = (wash.yx * 0.017 + dry * 0.012) * strength;
    // Keep both sides of the atlas border clean.
    drag.y *= smoothstep(0.0, 0.02, abs(uv.y - 0.2));
    vec3 paint = textureGrad(map, uv + drag, dFdx(uv), dFdy(uv)).rgb;

    vec3 fin = textureGrad(map, vBlade.xy + drag, dFdx(vBlade.xy), dFdy(vBlade.xy)).rgb;
    paint = mix(paint, fin, vBlade.z);
    vec2 detail = vPaper.zx + vec2(-0.46, 0.57) * vPaper.y;
    vec2 scumble = strokeAt(detail * 0.058 + dry * 0.052);
    vec2 bristles = strokeAt(detail * vec2(0.32, 0.41) + scumble * 0.06);
    vec2 pigment = 0.78 * wash + 0.62 * dry + 0.46 * scumble + 0.32 * bristles;
    paint *= 1.0 + strength * (pigment.x + vec3(0.45, 0.02, -0.38) * pigment.y);
    // The cornea uses its own coordinates in the plane of the eyelids.
    if (uv.x < 0.0) {
      vec2 p = vBlade.xy - vec2(0.09, 0.0);
      float r = length(p);
      float ray = sin(56.0 * atan(p.y, p.x) + 9.0 * r);
      float iris = smoothstep(0.395, 0.455, r) * (1.0 - smoothstep(0.57, 0.69, r));
      vec3 amber = vec3(0.69, 0.33, 0.115) * (0.62 - p.y * 0.55 + 0.12 * ray);
      paint = vec3(0.018, 0.014, 0.017) + amber * iris;
      paint += vec3(0.12, 0.17, 0.21) * smoothstep(0.06, 0.39, p.y - 0.2 * p.x) * (1.0 - smoothstep(.59, .87, r));
      paint += vec3(2.1, 2.2, 2.3) * (1.0 - smoothstep(0.08, 0.125, length(p - vec2(.23,.23))));
    }
    diffuseColor.rgb *= max(paint, vec3(0.0));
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
