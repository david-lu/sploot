import { cloudGradientPanel } from './cloudGradientPanel';
import { CLOUD_LIGHT_DEFAULTS } from './lookColours';
import { SKIES } from './looks';
import type { Panel } from './panel';
import type { Options } from './share';

export const CLOUD_LIGHT_KNOBS = {
  directionalClouds: 'Directional clouds',
  cloudHalfToneWidth: 'Half-tone width',
  cloudHighlightSoftness: 'Highlight softness',
  cloudAwaySoftness: 'Away band softness',
  cloudSkylight: 'Directional skylight',
  cloudShadowSoftness: 'Cloud shadow softness',
  distantCloudContrast: 'Distant cloud contrast',
  cloudFadeDistance: 'Cloud fade distance',
};

export function cloudLightPanel(panel: Panel, options: Options, apply: () => void) {
  const section = panel.section('Cloud lighting');
  const palette = panel.viewSection('Cloud gradient');
  const sync = cloudGradientPanel(panel, palette, options, apply);
  const away = panel.only(palette, 'away');
  type Setting = keyof typeof CLOUD_LIGHT_DEFAULTS;
  const slider = (key: Exclude<Setting, 'cloudFadeDistance'>, tip: string, into = section) => panel.percentSlider(into, {
    label: CLOUD_LIGHT_KNOBS[key], value: options[key], tip,
    set: value => { options[key] = value; apply(); },
  });

  slider('directionalClouds', 'How strongly the away gradients replace the sunward colours when facing away from the sun. At zero, the sunward colours apply everywhere.', away);
  slider('cloudHalfToneWidth', 'Widen the transition between light and shade when looking away from the sun. The cloud outline stays sharp.', away);
  slider('cloudHighlightSoftness', 'Soften the blend from half-tone to the brightest cloud tops. A custom cloud gradient uses its own final transition.');
  slider('cloudAwaySoftness', 'Soften the preset’s colour transitions as you look away from the sun. Custom cloud gradients keep their own blends.', away);
  slider('cloudSkylight', 'Let exposed folds pick up more light from the opposite sky. Deep creases stay shaded.', away);
  slider('cloudShadowSoftness', 'Soften cast shadows on clouds, including the long bands cast by towers at sunset.');
  slider('distantCloudContrast', 'Contrast left between cloud folds at the fade distance. Lower it to merge distant shadows into the sky sooner. At 100% only the existing haze and mist soften them.');
  panel.slider(section, {
    label: CLOUD_LIGHT_KNOBS.cloudFadeDistance, value: options.cloudFadeDistance,
    min: 200, max: 12000, step: 10, suffix: ' m',
    tip: 'Camera distance where clouds reach the selected contrast. The nearest 15% stays clear. Beyond this distance folds continue merging into the sky.',
    set: value => { options.cloudFadeDistance = value; apply(); },
  });
  panel.button(section, {
    label: 'Reset cloud lighting', tip: 'Restore the preset lighting and softness for both sides. Keeps painted colours.',
    click: () => {
      const defaults = Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : CLOUD_LIGHT_DEFAULTS;
      for (const k of Object.keys(CLOUD_LIGHT_DEFAULTS) as Setting[]) {
        options[k] = defaults[k];
        panel.show(CLOUD_LIGHT_KNOBS[k], options[k]);
      }
      apply();
    },
  });
  return sync;
}
