import { SKIES, type Look } from './looks';
import { el, type Panel } from './panel';
import {
  AMBIENT_SOURCES, ENVIRONMENT_FIELDS, ENVIRONMENT_LIGHT, SURFACE_SHADOW_FIELDS, SURFACE_SHADOWS, type EnvironmentLight,
} from './environmentLight';
import { BUILDING_LIGHT_DEFAULTS, LIGHT_AND_SHADE, SHADOW_FROM } from './shadowColour';

type BuildingLight = typeof BUILDING_LIGHT_DEFAULTS;
export const ENVIRONMENT_KNOBS: Record<keyof EnvironmentLight, string> = {
  lightColour: 'Light colour',
  skyTint: 'Sky tint',
  ambientSource: 'Ambient source',
  ambientIntensity: 'Ambient intensity',
  ambientSky: 'Sky colour',
  ambientEquator: 'Equator colour',
  ambientGround: 'Ground colour',
  ambientColour: 'Ambient colour',
};

export function environmentPanel(panel: Panel, options: Look & { cloudPalette: string }, apply: () => void) {
  const section = panel.section('Environment lighting');
  const colour = (into: HTMLElement, key: Exclude<keyof EnvironmentLight, 'ambientIntensity' | 'ambientSource'>, tip: string) =>
    panel.colour(into, {
      label: ENVIRONMENT_KNOBS[key], value: options[key], tip,
      set: value => { options[key] = value; apply(); },
    });
  colour(section, 'lightColour', 'Filter the direct sunlight on surfaces, clouds and haze. White keeps the natural sunlight.');
  panel.slider(section, {
    label: LIGHT_KNOBS.sunIntensity, value: options.sunIntensity, min: 0, max: 200, step: 1, scale: 100, suffix: '%',
    tip: 'Strength of direct sunlight. Set to zero to see only the ambient light.',
    set: value => { options.sunIntensity = value; apply(); },
  });
  colour(section, 'skyTint', 'Filter the atmospheric sky and distant mist. White keeps the original sky. Pinned colours take priority.');
  panel.choice(section, {
    label: ENVIRONMENT_KNOBS.ambientSource, value: options.ambientSource, choices: [...AMBIENT_SOURCES], none: false,
    tip: 'Sample the sky, light surfaces from three directions or use a single colour.',
    set: value => {
      const source = AMBIENT_SOURCES.find(s => s === value);
      if (source) { options.ambientSource = source; apply(); }
    },
  });
  const natural = el('div'), gradient = el('div', { className: 'ambient-gradient' }), flat = el('div');
  panel.tip(natural, 'Choose Gradient to set the sky, equator and ground colours separately.');
  const strip = el('div', { className: 'ambient-ramp' });
  gradient.append(strip);
  colour(gradient, 'ambientSky', 'Light arriving from above, strongest on roofs and upward-facing surfaces.');
  colour(gradient, 'ambientEquator', 'Light arriving from the horizon, strongest on vertical walls.');
  colour(gradient, 'ambientGround', 'Light reflected from below, strongest under ledges and overhangs.');
  colour(flat, 'ambientColour', 'Use the same indirect light on surfaces facing every direction.');
  section.append(natural, gradient, flat);
  panel.slider(section, {
    label: ENVIRONMENT_KNOBS.ambientIntensity, value: options.ambientIntensity,
    min: 0, max: 300, step: 1, scale: 100, suffix: '%',
    tip: 'Scale the indirect light in the scene. The visible sky keeps its brightness.',
    set: value => { options.ambientIntensity = value; apply(); },
  });
  panel.button(section, {
    label: 'Reset environment lighting', tip: 'Restore the natural sky, ambient light and preset sun intensity.',
    click: () => {
      Object.assign(options, ENVIRONMENT_LIGHT);
      options.sunIntensity = (Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : LIGHT_AND_SHADE).sunIntensity;
      panel.show(LIGHT_KNOBS.sunIntensity, options.sunIntensity);
      for (const key of ENVIRONMENT_FIELDS) panel.show(ENVIRONMENT_KNOBS[key], options[key]);
      apply();
    },
  });
  return () => {
    natural.hidden = options.ambientSource !== 'Atmosphere';
    flat.hidden = options.ambientSource !== 'Colour';
    gradient.hidden = options.ambientSource !== 'Gradient';
    if (!gradient.hidden) strip.style.background = `linear-gradient(to right, ${options.ambientSky}, ${options.ambientEquator}, ${options.ambientGround})`;
  };
}

export const BUILDING_LIGHT_KNOBS: Record<keyof BuildingLight, string> = {
  facadeContrast: 'Facade contrast',
  directionalBuildings: 'Directional buildings',
  buildingAwayLit: 'Away sun tint',
  buildingAwayShade: 'Away shade tint',
  buildingAwaySunlight: 'Away sunlight',
  buildingAwayBounce: 'Away facade bounce',
  buildingAwaySpecular: 'Away reflections',
  windowDepth: 'Window depth',
  buildingAwayWindowDepth: 'Away window depth',
  windowFadeDistance: 'Window fade distance',
};

export function buildingLightPanel(panel: Panel, options: Look & { cloudPalette: string }, apply: () => void) {
  const section = panel.section('Building lighting');
  const view = panel.viewSection('Buildings');
  const away = panel.only(view, 'away'), toward = panel.only(view, 'toward');
  const slider = (key: Exclude<keyof BuildingLight, 'buildingAwayLit' | 'buildingAwayShade' | 'windowFadeDistance'>, tip: string, max = 100) =>
    panel.slider(key === 'facadeContrast' ? panel.paired(section) : key === 'windowDepth' ? toward : away, {
      label: BUILDING_LIGHT_KNOBS[key], value: options[key], tip,
      min: 0, max, step: 1, scale: 100, suffix: '%',
      set: value => { options[key] = value; apply(); },
    });
  const colour = (key: 'buildingAwayLit' | 'buildingAwayShade', tip: string) => panel.colour(away, {
    label: BUILDING_LIGHT_KNOBS[key], value: options[key], tip,
    set: value => { options[key] = value; apply(); },
  });
  slider('facadeContrast', 'Separate the brightness of neighbouring walls in sunlight and shade. At 0% only the natural lighting difference remains.');
  slider('directionalBuildings', 'Blend in the Away settings when facing away from the sun. At zero the regular settings apply everywhere.');
  panel.tip(toward, 'Window depth sets the base shade inside each opening. General → Light and shade controls the light on all buildings.');
  colour('buildingAwayLit', 'Filter sunlight on buildings opposite the sun. White keeps the original sunlight colour.');
  colour('buildingAwayShade', 'Tint shaded walls when the sun is behind you. The material keeps its brightness and fades into the sky with distance.');
  slider('buildingAwaySunlight', 'Direct light on exposed building surfaces opposite the sun. At 100% the sun keeps its usual strength.', 200);
  slider('buildingAwayBounce', 'Scale Facade bounce on the side opposite the sun. Lower it to separate walls in shade from their sunlit edges.', 200);
  slider('buildingAwaySpecular', 'Scale Specular highlights when the sun is behind you. Lower it to soften glare on exposed concrete.', 200);
  slider('windowDepth', 'How much reflected light sheltered floors lose. Higher values separate the openings from the facade.');
  slider('buildingAwayWindowDepth', 'Window depth on the side of the city opposite the sun.');
  panel.slider(section, {
    label: BUILDING_LIGHT_KNOBS.windowFadeDistance, value: options.windowFadeDistance,
    min: 200, max: 12000, step: 10, suffix: ' m',
    tip: 'Distance where window depth returns to the usual distant shade. Lower this to group distant windows sooner.',
    set: value => { options.windowFadeDistance = value; apply(); },
  });
  panel.button(section, {
    label: 'Reset building lighting', tip: 'Restore the preset’s building lighting and window settings.',
    click: () => {
      const defaults = Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : BUILDING_LIGHT_DEFAULTS;
      const lighting: BuildingLight = options;
      const reset = <K extends keyof BuildingLight>(key: K) => {
        lighting[key] = defaults[key];
        panel.show(BUILDING_LIGHT_KNOBS[key], options[key]);
      };
      (Object.keys(BUILDING_LIGHT_KNOBS) as (keyof BuildingLight)[]).forEach(reset);
      apply();
    },
  });
}

export const SHADOW_KNOBS: Record<keyof typeof SURFACE_SHADOWS, string> = {
  shadowLift: 'Shadow lift',
  shadowSkyNear: 'Sky colour near',
  shadowSkyFar: 'Sky colour far',
  shadowFadeStart: 'Shadow colour fade start',
  shadowFadeEnd: 'Shadow colour fade end',
};

function surfaceShadowPanel(panel: Panel, section: HTMLElement, options: Look & { cloudPalette: string }, apply: () => void) {
  section.append(el('h3', { className: 'sky-subhead' }, 'Surface shadows'));
  panel.percentSlider(section, {
    label: SHADOW_KNOBS.shadowLift, value: options.shadowLift,
    tip: 'Lift the dark tones of objects and buildings while holding bright surfaces and the sky steady.',
    set: value => { options.shadowLift = value; apply(); },
  });
  panel.tip(section, 'In shade, 0% keeps the local colour. 100% uses the shaded cloud colour. Sky haze then covers both the object and the clouds.');
  for (const key of ['shadowSkyNear', 'shadowSkyFar'] as const) {
    panel.percentSlider(section, {
      label: SHADOW_KNOBS[key], value: options[key],
      tip: key === 'shadowSkyNear' ? 'Cloud shade in nearby shadows before the fade starts.' : 'Cloud shade in distant shadows beyond the end of the fade.',
      set: value => { options[key] = value; apply(); },
    });
  }
  const start = panel.number(section, {
    label: SHADOW_KNOBS.shadowFadeStart, value: options.shadowFadeStart, min: 0, max: 19980, step: 20,
    tip: 'Distance from the camera where the shadow colour starts to change.',
    format: value => Math.round(value) + ' m',
    set: value => { options.shadowFadeStart = value; apply(); },
  });
  panel.slider(section, {
    label: SHADOW_KNOBS.shadowFadeEnd, value: options.shadowFadeEnd, min: 20, max: 20000, step: 20, suffix: ' m',
    tip: 'Distance from the camera where the far shadow colour takes full effect.',
    set: value => { options.shadowFadeEnd = value; apply(); },
  });
  panel.button(section, {
    label: 'Reset surface shadows', tip: 'Restore the preset’s lift, sky colour mix and fade distances.',
    click: () => {
      const preset = Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : SURFACE_SHADOWS;
      for (const key of SURFACE_SHADOW_FIELDS) {
        options[key] = preset[key];
        panel.show(SHADOW_KNOBS[key], options[key]);
      }
      apply();
    },
  });
  return () => {
    const limit = options.shadowFadeEnd - 20;
    options.shadowFadeStart = Math.min(options.shadowFadeStart, limit);
    start.set(options.shadowFadeStart, 0, limit);
  };
}

type Control = keyof typeof LIGHT_AND_SHADE;
export const LIGHT_KNOBS: Record<Control, string> = {
  sunIntensity: 'Sun intensity',
  distantSunlight: 'Distant sunlight',
  buildingSpecular: 'Specular highlights',
  buildingBounce: 'Facade bounce',
  shadowBrush: 'Watercolour shadows',
  shadowBrushAmount: 'Shadow wash strength',
  shadowBrushSize: 'Dab size',
  shadowBrushSoft: 'Dab softness',
  shadowBrushVariation: 'Dab variation',
  cloudShadowStrength: 'Cloud shadow strength',
  cloudShadeMix: 'Cloud colour in shadows',
  localShadowDepth: 'Local shadow depth',
  localShadowStart: 'Shadow fade start',
  lightSkyFade: 'Light blend distance',
  skyShadowContrast: 'Sky shadow contrast',
  skyShadowFill: 'Sky shadow fill',
  skyHazeMix: 'Sky colour in haze',
  hazeLiftLimit: 'Haze lift limit',
  hazeHighlightFade: 'Highlight fade',
};

export function lightPanel(panel: Panel, options: Look & { cloudPalette: string }, apply: () => void) {
  const section = panel.section('Light and shade');
  const painted = panel.paired(section);
  const shared: Control[] = [
    'buildingSpecular', 'cloudShadowStrength', 'skyHazeMix', 'hazeLiftLimit', 'hazeHighlightFade',
    'shadowBrushAmount', 'shadowBrushSize', 'shadowBrushSoft', 'shadowBrushVariation',
  ];
  function slider(key: Exclude<Control, 'shadowBrush'>, tip: string, max = 100, metres = false) {
    return panel.slider(shared.includes(key) ? section : painted, {
      label: LIGHT_KNOBS[key], value: options[key], tip,
      min: key === 'lightSkyFade' ? 100 : key === 'shadowBrushSize' ? 25 : 0, max,
      step: metres ? 20 : 1, scale: metres ? 1 : 100, suffix: metres ? ' m' : '%',
      set: value => { options[key] = value; apply(); },
    });
  }

  if (!panel.singlePalette) slider('sunIntensity', 'Direct sunlight on the city, characters and haze. Exposure and the painted sky stay fixed.', 200);
  const distant = slider('distantSunlight', `Extra sunlight on distant buildings. Rises from zero at ${SHADOW_FROM} m to the full amount where the skyline starts to fade. At 100% the direct sunlight doubles.`, 400);
  const specular = slider('buildingSpecular', 'Strength of sunlight reflected by buildings. Fly past a sunlit wall in Last embers to see the highlight move.', 200);
  slider('buildingBounce', 'Light reflected onto shaded concrete from the opposite sky and cloud banks: walls, ramps and floors under a cast shadow alike. Recesses and downward faces receive less, and sunlit roofs stay unchanged.');
  const brush = panel.toggle(section, {
    label: LIGHT_KNOBS.shadowBrush, value: options.shadowBrush,
    tip: 'Paint the edges of building and character shadows on the receiving surface. Turn off for smooth edges and keep your settings.',
    set: value => { options.shadowBrush = value; apply(); },
  });
  const amount = slider('shadowBrushAmount', 'How far pigment spreads across the edge. Picture → Brushwork scales the wash. Lighting → Shadow strength controls darkness.', 200);
  const size = slider('shadowBrushSize', 'Size of each pool of pigment. Lower values give smaller dabs.', 400);
  const soft = slider('shadowBrushSoft', 'Blend the rims of neighbouring dabs. Raise this for a wetter, softer edge.');
  const variation = slider('shadowBrushVariation', panel.singlePalette
    ? 'Vary the edge along the surface. At 0% the shadow keeps an even contour.'
    : 'Group small dabs into clusters with larger pools and quieter stretches between them. At 0% the spacing stays regular.');
  const clouds = slider('cloudShadowStrength', 'How much sunlight clouds block on surfaces and in the air. Skylight still fills the haze.');
  slider('cloudShadeMix', 'Pull shaded walls and cast shadows toward the cloud shadow colours while keeping their brightness. At 0% the colours are independent.');
  slider('localShadowDepth', 'Adds contrast to local shadows. At 0% they keep their natural depth. Use Local shadow opacity in Sky to fade them out.');
  const start = panel.number(painted, {
    label: LIGHT_KNOBS.localShadowStart, value: options.localShadowStart, min: 0, max: 20000, step: 20,
    tip: 'Keep local colour up to here. The fade ends at Shadow fade end in Sky.',
    format: v => Math.round(v) + ' m',
    set: value => { options.localShadowStart = value; apply(); },
  });
  const light = slider('lightSkyFade', `Distance where sunlit surfaces reach the full Sky tint in sunlight set in Sky. The tint starts at ${SHADOW_FROM} m.`, 20000, true);
  const contrast = slider('skyShadowContrast', 'Separate faces that catch different amounts of sun in the world height gradient. Increase this when distant walls look flat.');
  const fill = slider('skyShadowFill', 'Reflected sky light in shaded areas of the world height gradient. Lower this to deepen dark windows and recesses.');
  slider('skyHazeMix', 'At 100% the city picks up the same sky colour as clouds in that direction. At 0% only sky brightness comes through. Distance tints apply on top.');
  const haze = slider('hazeLiftLimit', 'Cap the extra shadow lift from distance haze and cloud-top mist together, as a percentage of daylight. At 0% the base haze remains.', 10);
  slider('hazeHighlightFade', 'Let bright cloud crests and reflections fade into the air sooner. Keeps dark silhouettes and clear air unchanged.');
  function syncBrush() {
    clouds.disabled = !options.shadows || options.shadowStrength === 0;
    brush.disabled = clouds.disabled || options.brushwork === 0;
    amount.disabled = brush.disabled || !options.shadowBrush;
    size.disabled = soft.disabled = variation.disabled = amount.disabled || options.shadowBrushAmount === 0;
  }
  if (panel.singlePalette) {
    const syncSurface = surfaceShadowPanel(panel, section, options, apply);
    return () => { syncBrush(); syncSurface(); };
  }
  panel.button(section, {
    label: 'Reset light and shade', tip: 'Restore the controls in this section to the values in the selected preset.',
    click: () => {
      const defaults = Object.hasOwn(SKIES, options.cloudPalette) ? SKIES[options.cloudPalette] : LIGHT_AND_SHADE;
      const lighting: typeof LIGHT_AND_SHADE = options;
      const reset = <K extends Control>(key: K) => {
        lighting[key] = defaults[key];
        panel.show(LIGHT_KNOBS[key], options[key]);
      };
      (Object.keys(LIGHT_KNOBS) as Control[]).forEach(reset);
      apply();
    },
  });

  return () => {
    // Keep the two shadow endpoints at least one slider step apart, including
    // when a different preset loads or the end moves inside the old start.
    const limit = options.localShadowFade - 20;
    options.localShadowStart = Math.min(options.localShadowStart, limit);
    start.set(options.localShadowStart, 0, limit);
    start.el.disabled = !options.matchShadowsToSky;
    light.disabled = start.el.disabled || options.lightSkyBlend === 0;
    contrast.disabled = fill.disabled = start.el.disabled || !options.shadowByHeight;
    syncBrush();
    distant.disabled = options.sunIntensity === 0;
    specular.disabled = options.sunIntensity === 0 || options.sunHeight <= 0;
    haze.disabled = options.hazeShadows === 0;
  };
}
