/** SMAA in one pass, for pixels on an edge. Three separate passes write two
 * more full-size targets, though few pixels have an edge to smooth.
 * Follow the edge both ways to its ends here instead, then cover part of the
 * pixel as the straight line between those ends does. The same threshold, reach
 * and area as the medium preset. Returns the change, at full strength. */
export const EDGE_BLEND_GLSL = /* glsl */ `
  float apart(vec3 a, vec3 b) { vec3 d = abs(a - b); return max(d.r, max(d.g, d.b)); }

  // Walk along the edge between this row and the one at 'over' to its end.
  // Return the distance and which row turns there: +1 for this one.
  vec2 edgeEnd(vec2 at, vec2 go, vec2 over, vec3 mine, vec3 other) {
    for (int i = 0; i < 16; i++) {
      at += go;
      vec3 m = textureLod(inputBuffer, at, 0.).rgb, o = textureLod(inputBuffer, at + over, 0.).rgb;
      // A weaker step beside a strong one is shading, not an edge.
      vec3 step3 = vec3(apart(m, mine), apart(o, other), apart(m, o));
      bvec3 edge = greaterThan(step3, vec3(max(0.1, 0.5 * max(step3.x, max(step3.y, step3.z)))));
      if (edge.x || edge.y || !edge.z) return vec2(float(i), float(edge.x) - float(edge.y));
      mine = m; other = o;
    }
    return vec2(16., 0.);
  }
  // Near the closer end the other colour reaches in, if this row is the one that turns.
  float edgeCover(vec2 uv, vec2 along, vec2 over, vec3 mine, vec3 other) {
    vec2 a = edgeEnd(uv, -along, over, mine, other), b = edgeEnd(uv, along, over, mine, other);
    // The line falls from half a pixel at each turn to nothing halfway along.
    // Measure the area under it within this pixel.
    float halfway = 0.5 * (a.x + b.x + 1.);
    vec2 near = vec2(a.x, b.x), far = min(near + 1., max(near, vec2(halfway)));
    vec2 area = max(vec2(0.), (far - near) * (1. - 0.5 * (far + near) / halfway));
    return 0.5 * max(0., area.x * a.y + area.y * b.y);
  }

  vec3 edgeBlend(vec2 uv, vec3 centre) {
    vec2 x = vec2(texelSize.x, 0.), y = vec2(0., texelSize.y);
    vec3 a = textureLod(inputBuffer, uv - x, 0.).rgb, b = textureLod(inputBuffer, uv + x, 0.).rgb;
    vec3 c = textureLod(inputBuffer, uv - y, 0.).rgb, d = textureLod(inputBuffer, uv + y, 0.).rgb;
    vec4 step4 = vec4(apart(centre, a), apart(centre, b), apart(centre, c), apart(centre, d));
    float most = max(max(step4.x, step4.y), max(step4.z, step4.w));
    if (most <= 0.1) return vec3(0.);
    bvec4 edge = greaterThan(step4, vec4(max(0.1, 0.5 * most)));
    vec4 w = vec4(0.);
    if (edge.x) w.x = edgeCover(uv, y, -x, centre, a);
    if (edge.y) w.y = edgeCover(uv, y, x, centre, b);
    if (edge.z) w.z = edgeCover(uv, x, -y, centre, c);
    if (edge.w) w.w = edgeCover(uv, x, y, centre, d);
    if (max(w.x, w.y) > max(w.z, w.w)) return (w.x * w.x * (a - centre) + w.y * w.y * (b - centre)) / (w.x + w.y);
    return (w.z * w.z * (c - centre) + w.w * w.w * (d - centre)) / max(1.e-4, w.z + w.w);
  }
`;
