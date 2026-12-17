// Matrices and vectors are packed in this order in writeFrame.
struct Frame {
  vp: mat4x4f,
  world: mat4x4f,
  shadow: array<mat4x4f, 3>,
  eye: vec4f,       // position, focal length in pixels
  screen: vec4f,    // size, near plane, time
  sun: vec4f,       // direction and shadow strength
  beam: vec4f,
  fill: vec4f,
  below: vec4f,
  zenith: vec4f,
  mid: vec4f,
  horizon: vec4f,
  glow: vec4f,
  anti: vec4f,
  disc: vec4f,
  amounts: vec4f,
  sky: vec4f,       // band, disc size, glow, single colour
  ramp: array<vec4f, 4>,
  away: array<vec4f, 4>,
  puffMin: vec4f,
  puffMax: vec4f,
  sea: vec4f,       // base, height, width, enabled
  player: vec4f,
  mist: vec4f,
  mistAway: vec4f,
  ranges: vec4f,
  air: vec4f,       // extinction, far, cloud density, cloud shadow
  cloud: vec4f,     // detail, high quality lighting, painting, directional blend
  transition: vec4f,// near, far, specular, puff blend
  pigment: vec4f,   // strength, scale, bands, softness
  tone: vec4f,
  grade: vec4f,
  tint: vec4f,
  post: vec4f,      // bloom, paint width, distance, AO
  quality: vec4f,   // garden reach, sea steps, shadow samples, pixel ratio
  wall: vec4f,      // paint strength, saturation, gardens, specular
  shade: vec4f,     // depth, fade, sky fill, contrast
  surface: vec4f,   // bounce, distant sunlight, specularity, wetness
  direction: vec4f,
  skyRamps: vec4f,
  skyStops: array<vec4f,20>,
  mistTint: vec4f,
  awayTint: vec4f,
  hazeFill: vec4f,
  hazeBeam: vec4f,
  hazeBelow: vec4f,
  haze: vec4f,
  height: vec4f,
  profile: vec4f,
  keys: array<vec4f,64>,
  tints: array<vec4f,64>,
  cloudLight: vec4f, // penumbra, occlusion, bounce, daylight
  softness: vec4f,   // half tones, highlights, away, skylight
  bounce: vec4f,
  awayBounce: vec4f,
  counts: vec4f,
  bands: array<vec4f,32>,
  styles: array<vec4f,32>,
  wallAO: vec4f,
  dye: vec4f,
  wash: vec4f,
  outline: vec4f,
  options: vec4f,
}
@group(0) @binding(0) var<uniform> f: Frame;
const luma = vec3f(.2126, .7152, .0722);

@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(f32(id & 1u) * 4 - 1, f32(id & 2u) * 2 - 1, 0, 1);
}

fn rayAt(pixel: vec2f) -> vec3f {
  let xy = (pixel - f.screen.xy * .5) * vec2f(1, -1) / f.eye.w;
  return normalize((f.world * vec4f(xy, -1, 0)).xyz);
}
