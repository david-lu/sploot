// Soar2 uses the same steel sheet for the station props and the service
// pipes batched with the towers. The two meshes supply different UVs.
export const WEATHERED_METAL = /* glsl */ `
  // Return the oxidised fraction and the sheen left on exposed metal.
  // All colours here are diffuse reflectances, before sun, sky or moss.
  vec2 weatherSteel(inout vec3 base, vec4 sheet, vec4 paint, float age,
                    float seam, float upright, float reach) {
    float scratch = sheet.b - 0.5;
    float track = upright * sheet.g;
    float front = age + (sheet.r - 0.5) + 0.12 * track + 0.14 * seam
      + 0.28 * paint.b - 0.14 * paint.r;
    float rust = smoothstep(0.535, 0.65, front);
    float chip = smoothstep(0.405, 0.54, front);
    // A strip of exposed steel between the enamel and the rust.
    // Streaks darken the paint below a chip before it flakes away.
    float value = clamp(dot(base, vec3(0.27, 0.63, 0.1)) * 6.5, 0.38, 1.);
    vec3 steel = vec3(0.125, 0.146, 0.165) * value * (1. + 0.73 * scratch + 0.52 * paint.a);
    vec3 enamel = base * (1. + 0.32 * scratch + 0.36 * (sheet.r - 0.5)
      - vec3(0.13, 0.36, 0.49) * track);
    enamel = mix(enamel, steel, max(0.52 * chip, step(0.5, age)));
    // Deep red scale inside a patch and a dry, ochre leading edge.
    float bloom = smoothstep(0.21, 0.83, sheet.a + 0.49 * paint.g - 0.44 * (front - 0.74));
    vec3 oxide = mix(vec3(0.064, 0.022, 0.015), vec3(0.246, 0.095, 0.043), bloom);
    oxide *= value * (1. + 0.67 * paint.r + 0.57 * scratch);
    base = mix(base, mix(enamel, oxide, rust), reach);
    return reach * vec2(rust, (1. - rust) * (0.68 + 0.61 * chip + 0.55 * scratch));
  }
`;
