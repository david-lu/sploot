import { ENVIRONMENT_LIGHT } from '../src/environmentLight';
import { presetViews, SKIES } from '../src/looks';

/** Lighting and sky stops as saved before the revision 17 relight. */
export function apricotV16() {
  const name = 'Apricot sky';
  const views = presetViews(name);
  for (const stop of views.skyAway) if (stop.preset) stop.preset.sunHeight = 17;
  return {
    ...structuredClone(SKIES[name]), ...ENVIRONMENT_LIGHT, ...views, cloudPalette: name, cloudRev: 16,
    sunHeight: 17, cloudDensity: 1.15, cloudAOAmount: 0.72, cloudBounceAmount: 0.56,
    cloudSkylight: 0.15, cloudShadowSoftness: 0.32,
  };
}
