import { SKIES, type Look } from './looks';
import type { Panel } from './panel';
import { LIGHT_AND_SHADE, SHADOW_FROM } from './shadowColour';

type Control = keyof typeof LIGHT_AND_SHADE;
export const LIGHT_KNOBS: Record<Control, string> = {
  sunIntensity: 'Sun intensity',
  distantSunlight: 'Distant sunlight',
  buildingSpecular: 'Specular highlights',
  cloudShadowStrength: 'Cloud shadow strength',
  localShadowDepth: 'Local shadow depth',
  localShadowStart: 'Shadow fade start',
  lightSkyFade: 'Light blend distance',
  skyShadowContrast: 'Sky shadow contrast',
  skyShadowFill: 'Sky shadow fill',
  hazeLiftLimit: 'Haze lift limit',
};

export function lightPanel(panel: Panel, options: Look & { cloudPalette: string }, apply: () => void) {
  const section = panel.section('Light and shade');
  function slider(key: Control, tip: string, max = 100, metres = false) {
    return panel.slider(section, {
      label: LIGHT_KNOBS[key], value: options[key], tip,
      min: key === 'lightSkyFade' ? 100 : 0, max,
      step: metres ? 20 : 1, scale: metres ? 1 : 100, suffix: metres ? ' m' : '%',
      set: value => { options[key] = value; apply(); },
    });
  }

  slider('sunIntensity', 'Strength of direct sunlight on the city and characters. Exposure and the painted sky stay fixed.', 200);
  const distant = slider('distantSunlight', `Extra sunlight on distant buildings. Rises from zero at ${SHADOW_FROM} m to the full amount where the skyline starts to fade. At 100% the direct sunlight doubles.`, 400);
  const specular = slider('buildingSpecular', 'Strength of sunlight reflected by buildings. Fly past a sunlit wall in Last embers to see the highlight move.', 200);
  const clouds = slider('cloudShadowStrength', 'How much sunlight clouds block on the ground. The paint on the clouds stays the same.');
  slider('localShadowDepth', 'Adds contrast to local shadows. At 0% they keep their natural depth. Use Local shadow opacity in Sky to fade them out.');
  const start = slider('localShadowStart', 'Keep local colour up to here. The fade ends at Local → sky distance in Sky.', 20000, true);
  const light = slider('lightSkyFade', `Distance where sunlit surfaces reach the full Light sky blend set in Sky. The tint starts at ${SHADOW_FROM} m.`, 20000, true);
  const contrast = slider('skyShadowContrast', 'Separate faces that catch different amounts of sun in the world height gradient. Increase this when distant walls look flat.');
  const fill = slider('skyShadowFill', 'Reflected sky light in shaded areas of the world height gradient. Lower this to deepen dark windows and recesses.');
  const haze = slider('hazeLiftLimit', 'Limit extra brightening from Haze in shadows as a percentage of daylight. At 0% the base haze remains.', 10);
  panel.button(section, {
    label: 'Reset light and shade', tip: 'Restore just these sliders to the values in the selected preset.',
    click: () => {
      const defaults = SKIES[options.cloudPalette] ?? LIGHT_AND_SHADE;
      for (const key of Object.keys(LIGHT_KNOBS) as Control[]) {
        options[key] = defaults[key];
        panel.show(LIGHT_KNOBS[key], options[key]);
      }
      apply();
    },
  });

  return () => {
    // Keep the two shadow endpoints at least one slider step apart, including
    // when a different preset loads or the end moves inside the old start.
    const limit = options.localShadowFade - 20;
    start.max = String(limit);
    options.localShadowStart = Math.min(options.localShadowStart, limit);
    panel.show(LIGHT_KNOBS.localShadowStart, options.localShadowStart);
    start.disabled = !options.matchShadowsToSky;
    light.disabled = start.disabled || options.lightSkyBlend === 0;
    contrast.disabled = fill.disabled = start.disabled || !options.shadowByHeight;
    clouds.disabled = !options.shadows || options.shadowStrength === 0;
    distant.disabled = options.sunIntensity === 0;
    specular.disabled = options.sunIntensity === 0 || options.sunHeight <= 0;
    haze.disabled = options.hazeShadows === 0;
  };
}
