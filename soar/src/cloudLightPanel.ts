import { CLOUD_KEYS, AWAY_KEYS, CLOUD_LIGHT_DEFAULTS } from './lookColours';
import { lookColours, SKIES, type Look } from './looks';
import type { Panel } from './panel';

export const CLOUD_LIGHT_KNOBS = {
  cloudColLit: 'Cloud light', cloudColMid: 'Cloud half-tone', cloudColShade: 'Cloud shadow',
  cloudColDeep: 'Cloud deep shadow', cloudBounceColour: 'Bounce colour',
  directionalClouds: 'Directional clouds',
  cloudAwayLit: 'Away light',
  cloudAwayMid: 'Away half-tone',
  cloudAwayShade: 'Away shadow',
  cloudAwayDeep: 'Away deep shadow',
  cloudAwayBounce: 'Away bounce',
  cloudHalfToneWidth: 'Half-tone width',
  cloudHighlightSoftness: 'Highlight softness',
  cloudAwaySoftness: 'Away band softness',
  cloudSkylight: 'Directional skylight',
  cloudShadowSoftness: 'Cloud shadow softness',
  distantCloudContrast: 'Distant cloud contrast',
  cloudFadeDistance: 'Cloud fade distance',
};

export function cloudLightPanel(panel: Panel, options: Look & { cloudPalette: string }, apply: () => void) {
  const section = panel.section('Cloud lighting');
  const palette = panel.viewSection('Cloud colours');
  const toward = panel.only(palette, 'toward'), away = panel.only(palette, 'away');
  type Setting = keyof typeof CLOUD_LIGHT_DEFAULTS;
  const slider = (key: Exclude<Setting, 'cloudFadeDistance'>, tip: string, into = section) => panel.percentSlider(into, {
    label: CLOUD_LIGHT_KNOBS[key], value: options[key], tip,
    set: value => { options[key] = value; apply(); },
  });

  slider('directionalClouds', 'How strongly the Away palette replaces Toward colours when facing away from the sun. At zero, Toward colours apply everywhere.', away);
  const colour = (key: typeof AWAY_KEYS[number] | typeof CLOUD_KEYS[number], tip: string) =>
    panel.colour(key.startsWith('cloudAway') ? away : toward, {
      label: CLOUD_LIGHT_KNOBS[key], value: options[key], tip,
      set: value => { options[key] = value; apply(); },
    });
  colour('cloudColLit', 'Light on sunlit crests facing the sun, before haze and grading.');
  colour('cloudColMid', 'Half-tone on broad cloud faces where light turns into shade.');
  colour('cloudColShade', 'Open folds in shade on the sunward side of the sky.');
  colour('cloudColDeep', 'Sheltered creases and undersides toward the sun.');
  colour('cloudBounceColour', 'Reflected light under clouds toward the sun. Bounce strength in General sets the amount.');
  colour('cloudAwayLit', 'Light on the brightest crests with the sun behind you.');
  colour('cloudAwayMid', 'Half-tone on broad sunlit faces opposite the sun.');
  colour('cloudAwayShade', 'Open folds in shade opposite the sun.');
  colour('cloudAwayDeep', 'Sheltered creases and undersides opposite the sun.');
  colour('cloudAwayBounce', 'Reflected colour under the clouds opposite the sun. Bounce strength in Clouds sets the amount.');
  panel.button(palette, {
    label: 'Reset these five colours', tip: 'Restore just this direction’s cloud palette at the current sun height.',
    click: () => {
      const colours = lookColours(options.sunHeight, options.cloudPalette);
      for (const k of panel.direction === 'toward' ? CLOUD_KEYS : AWAY_KEYS) {
        options[k] = colours[k];
        panel.show(CLOUD_LIGHT_KNOBS[k], options[k]);
      }
      apply();
    },
  });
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
      for (const k of Object.keys(CLOUD_LIGHT_DEFAULTS) as Setting[]) options[k] = defaults[k];
      for (const k of Object.keys(CLOUD_LIGHT_KNOBS) as (keyof typeof CLOUD_LIGHT_KNOBS)[]) panel.show(CLOUD_LIGHT_KNOBS[k], options[k]);
      apply();
    },
  });
}
