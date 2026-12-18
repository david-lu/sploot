  if (studyFinish > 0.5) {
    // Keep colour blocks on the mesh, including the turning dish and lid.
    float strength = min(1.0, 1.45 * brushwork) * (1.0 - smoothstep(15.0, 78.0, length(vViewPosition)));
    vec2 stroke = outpostBrush(q * 0.74, w, mat2(0.99, -0.08, 0.08, 0.99));
    float band = 1.12 * stroke.r + 0.31 * broad.g + 0.165 * fleck.r + 0.138 * (p.y - 1.0);
    vec3 slate = vec3(0.048, 0.085, 0.128);
    vec3 ivory = vec3(0.53, 0.475, 0.35);
    vec3 middle = mix(slate, ivory, smoothstep(0.025, 0.50, value));
    #ifdef OUTPOST_IMPORTED
      middle = mix(base, middle, 0.22);
    #else
      middle = mix(base, middle, 0.63);
    #endif
    vec3 placed = mix(middle, middle * vec3(0.52, 0.78, 1.04), 1.0 - smoothstep(-0.19, -0.045, band));
    placed = mix(placed, middle * vec3(1.48, 1.22, 0.83) + vec3(0.048, 0.038, 0.016), smoothstep(0.065, 0.19, band));
    placed *= 1.0 - 0.29 * foot;
    if (studyFinish < 1.5) {
      diffuseColor.rgb = mix(diffuseColor.rgb, placed, 0.84 * strength);
    } else {
      float drag = 0.76 * run.r + 0.75 * broad.r + 0.44 * fleck.g;
      vec3 coat = mix(paint, placed, 0.66);
      // Save the driest skips for boundaries between the big shapes.
      float boundary = 1.0 - smoothstep(0.055, 0.22, abs(band));
      float broken = 0.24 + 0.76 * boundary;
      coat = mix(coat, vec3(0.018, 0.032, 0.087), smoothstep(0.12, 0.30, -drag) * 0.77 * broken);
      coat = mix(coat, vec3(0.69, 0.47, 0.21), smoothstep(0.146, 0.29, drag) * 0.72 * broken);
      #ifdef OUTPOST_EDGES
        float tip = 1.0 - smoothstep(0.002, 0.040 + 0.048 * broad.g, dist);
        coat = mix(coat, vec3(0.92, 0.73, 0.45), tip * smoothstep(-0.045, 0.16, fleck.r + run.g) * 0.68);
      #endif
      diffuseColor.rgb = mix(diffuseColor.rgb, coat, strength);
    }
  }
