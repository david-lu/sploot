// Radiance arriving along the ray and the surviving fraction of the light
// behind it. Compose front-to-back so haze attenuates highlights as well.
struct Air {
  light: vec3f,
  transmission: f32,
}
fn integrateAir(path: Air, source: vec3f, opticalDepth: f32) -> Air {
  let transmitted = path.transmission * exp(-max(opticalDepth,0.));
  return Air(path.light + (path.transmission-transmitted)*source, transmitted);
}
fn throughAir(colour: vec3f, path: Air) -> vec3f {
  return colour*path.transmission + path.light;
}
