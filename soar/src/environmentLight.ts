// White filters and a sampled sky are the neutral forward-renderer
// settings for Reset and for shared looks saved before these controls.
export const AMBIENT_SOURCES = ['Atmosphere', 'Gradient', 'Colour'] as const;
export type AmbientSource = typeof AMBIENT_SOURCES[number];
export const ENVIRONMENT_LIGHT = {
  lightColour: '#ffffff',
  skyTint: '#ffffff',
  ambientSource: 'Atmosphere' as AmbientSource,
  ambientIntensity: 1,
  ambientSky: '#b4d3ff',
  ambientEquator: '#aca5ae',
  ambientGround: '#88705f',
  ambientColour: '#a5adc0',
};
// These control the Soar2 surface composite. The original renderer has
// separate fade distances for its painted sky, shared in older links.
export const SURFACE_SHADOWS = {
  shadowLift: 0.48, shadowSkyNear: 0.09, shadowSkyFar: 0.96,
  shadowFadeStart: 40, shadowFadeEnd: 1800,
};
export const SURFACE_SHADOW_FIELDS = [
  'shadowLift', 'shadowSkyNear', 'shadowSkyFar', 'shadowFadeStart', 'shadowFadeEnd',
] as const satisfies readonly (keyof typeof SURFACE_SHADOWS)[];
export function validShadowField(key: keyof typeof SURFACE_SHADOWS, value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (key === 'shadowFadeStart') return value >= 0 && value <= 19980;
  if (key === 'shadowFadeEnd') return value >= 20 && value <= 20000;
  return value >= 0 && value <= 1;
}

export type EnvironmentLight = typeof ENVIRONMENT_LIGHT;
// The compact settings link stores these by index. Keep its order stable.
export const ENVIRONMENT_FIELDS = [
  'lightColour', 'skyTint', 'ambientSource', 'ambientIntensity',
  'ambientSky', 'ambientEquator', 'ambientGround', 'ambientColour',
] as const satisfies readonly (keyof EnvironmentLight)[];

export function validEnvironmentField(key: keyof EnvironmentLight, value: unknown) {
  if (key === 'ambientSource') return AMBIENT_SOURCES.some(s => s === value);
  if (key === 'ambientIntensity') return typeof value === 'number' && value >= 0 && value <= 3;
  return typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value);
}
