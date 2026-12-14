import type { Panel } from './panel';
import { SKIES, type Look } from './looks';
import { WALL_AO, WALL_MODES, PIGMENTS } from './wallAO';

export const WALL_KNOBS = {
  wallAO: 'Wall AO', wallStrength: 'AO strength', wallReach: 'Wash reach',
  wallBrush: 'AO brushwork', wallBrushSize: 'AO brush size', wallPigment: 'Pigment',
};

export function wallPanel(panel: Panel, options: Look & { cloudPalette: string },
                          inspect: { mask: boolean; gray: boolean }, apply: () => void) {
  const section = panel.section('Wall occlusion');
  panel.choice(section, {
    label: WALL_KNOBS.wallAO, value: options.wallAO, choices: WALL_MODES, none: false,
    tip: 'Shade nearby joints in concrete. Off leaves the separate screen-space Ambient occlusion in Picture unchanged.',
    set: v => { options.wallAO = v; apply(); },
  });
  const slider = (key: 'wallStrength' | 'wallReach' | 'wallBrush' | 'wallBrushSize', min: number, max: number, tip: string) =>
    panel.slider(section, {
      label: WALL_KNOBS[key], value: options[key], min, max, step: 1, scale: 100, suffix: key === 'wallReach' ? ' cm' : '%', tip,
      set: v => { options[key] = v; apply(); },
    });
  const strength = slider('wallStrength', 0, 150, 'Amount of reflected light lost at a joint. Direct sunlight and glints stay separate.');
  const reach = slider('wallReach', 5, 160, 'How far the wash spreads out from a wall, sill or floor.');
  const brush = slider('wallBrush', 0, 175, 'Break the soft transition into patches of pigment. Picture → Brushwork scales these marks.');
  const size = slider('wallBrushSize', 22, 280, 'Size of the marks along the joint. The width of the wash stays fixed.');
  const dye = panel.choice(section, {
    label: WALL_KNOBS.wallPigment, value: options.wallPigment, choices: Object.keys(PIGMENTS), none: false,
    tip: 'Colour of the wash as it thins out toward the open wall.',
    set: v => { options.wallPigment = v; apply(); },
  });
  function resetDebug() {
    inspect.mask = inspect.gray = false;
    panel.show('AO only', false);
    panel.show('Grayscale', false);
  }
  panel.toggle(section, {
    label: 'AO only', value: false, tip: 'Isolate the wall wash on white until you reload or reset this section.',
    set: v => { inspect.mask = v; apply(); },
  });
  panel.toggle(section, {
    label: 'Grayscale', value: false, tip: 'Check values on the finished scene or the wall wash alone. Clears on reload.',
    set: v => { inspect.gray = v; apply(); },
  });
  panel.button(section, {
    label: 'Reset wall occlusion', tip: 'Restore this look’s wall settings and leave inspection mode.',
    click: () => {
      const defaults = Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : WALL_AO;
      const walls: typeof WALL_AO = options;
      function reset<K extends keyof typeof WALL_AO>(key: K) {
        walls[key] = defaults[key];
        panel.show(WALL_KNOBS[key], options[key]);
      }
      (Object.keys(WALL_KNOBS) as (keyof typeof WALL_AO)[]).forEach(reset);
      resetDebug();
      apply();
    },
  });
  return () => {
    strength.disabled = options.wallAO === 'Off';
    reach.disabled = strength.disabled || options.wallStrength === 0;
    dye.disabled = reach.disabled || options.wallAO !== 'Painted';
    brush.disabled = dye.disabled || options.brushwork === 0;
    size.disabled = brush.disabled || options.wallBrush === 0;
  };
}
