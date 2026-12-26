// How each kind of paint takes the colour of a tinted shadow. The look's
// shadow hues (the cloud shadow ink, facade bounce and away shade) always
// keep a surface's value. `keepHue` decides what becomes of its own colour:
//   0  the shade replaces its hue, as a grey takes it (concrete and steel).
//   1  the shade lights it like coloured light: violet shade over moss
//      still leaves green moss, a little cooler.
// Paint not listed here behaves as 0. Both renderers read this table.
export const SHADE_RESPONSE = {
  concrete: { keepHue: 0 },
  moss: { keepHue: 0.9 },
  plants: { keepHue: 0.9 },
} as const satisfies Record<string, { keepHue: number }>;

export type ShadeMaterial = keyof typeof SHADE_RESPONSE;
const constant = (m: ShadeMaterial) => SHADE_RESPONSE[m].keepHue.toFixed(4);

// Tint `colour` with a shadow hue at the value the plain tint gives (the
// ink times its luminance). A grey comes out the same at any keep.
export const SHADE_RESPONSE_GLSL = /* glsl */ `
  const float KEEP_HUE_CONCRETE = ${constant('concrete')};
  const float KEEP_HUE_MOSS = ${constant('moss')};
  const float KEEP_HUE_PLANTS = ${constant('plants')};
  // Set by the material before lighting. Unlisted paint takes the shade's hue.
  float materialKeepHue = 0.0;
  vec3 shadeHue(vec3 colour, vec3 ink, float keep) {
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    float value = dot(colour, Y);
    vec3 replaced = ink * value;
    if (keep <= 0.0) return replaced;
    vec3 filtered = colour * ink;
    filtered *= value * dot(ink, Y) / max(dot(filtered, Y), 1e-6);
    return mix(replaced, filtered, keep);
  }
`;

export const SHADE_RESPONSE_WGSL = /* wgsl */ `
const keepHueConcrete = ${constant('concrete')};
const keepHueMoss = ${constant('moss')};
const keepHuePlants = ${constant('plants')};
fn shadeHue(colour: vec3f, ink: vec3f, keep: f32) -> vec3f {
  let y = vec3f(.2126,.7152,.0722);
  let value = dot(colour,y);
  let replaced = ink*value;
  if keep<=0. { return replaced; }
  let filtered = colour*ink;
  return mix(replaced,filtered*(value*dot(ink,y)/max(dot(filtered,y),1e-6)),keep);
}
`;
