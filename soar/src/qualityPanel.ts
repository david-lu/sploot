import { LOD_LIMITS, REDUCTIONS, validReduction, type BuildingLevels } from './buildingLod';
import { CLEAR } from './looks';
import { el, type Panel } from './panel';
import {
  applyQuality, currentQuality, QUALITY_CONTROLS, QUALITY_KEYS, QUALITY_LABELS, QUALITY_NAMES,
  QUALITY_PRESETS, QUALITY_RANGES, type QualityKey, type QualityPreset,
} from './quality';
import type { Options } from './share';

export const buildingLabels = {
  buildingReduction: 'Triangle reduction', simplifyAt: 'Simplify at', lowPolyAt: 'Low poly at',
};

export function qualityPanel(panel: Panel, options: Options, applyOptions: () => void, refreshLook: () => void) {
  const { body, preset } = panel.qualityPanel;
  const container = el('div', { id: 'quality-options', className: 'panel-scroll' });
  body.append(container);
  const section = (title: string) => panel.section(title, false, container, 'quality.' + title);
  panel.choice(preset, {
    label: 'Quality preset', tip: 'Set detail and viewing distances. Style and resolution stay as you set them.',
    value: currentQuality(options), choices: QUALITY_NAMES,
    set: name => {
      if (!Object.hasOwn(QUALITY_PRESETS, name)) return;
      applyQuality(options, name as QualityPreset);
      refreshLook();
    },
  });
  const qualityGroup = (title: string, keys: QualityKey[]) => {
    const group = section(title);
    for (const key of keys) {
      const [label, low, high, tip] = QUALITY_CONTROLS[key];
      panel.choice(group, {
        label, tip, choices: [low, high], none: false, value: options.quality[key] ? high : low,
        set: value => {
          options.quality = { ...options.quality, [key]: value === high };
          applyOptions();
        },
      });
    }
    return group;
  };
  qualityGroup('Image', ['richPaint', 'smaa', 'effectAA']);
  qualityGroup('Clouds and haze', ['cloudMesh', 'cloudInk', 'cloudPaint', 'cloudLight', 'hazeLight', 'separateHaze', 'distantClouds']);
  const buildings = qualityGroup('Buildings', ['longBuildings', 'fullEdges', 'distantRebar', 'wallFiltering', 'wallRelief']);
  panel.choice(buildings, {
    label: buildingLabels.buildingReduction, value: options.buildingReduction, choices: [...REDUCTIONS], none: false,
    tip: 'Approximate share of wall triangles removed. The two-step setting keeps medium detail on the way to low poly. Off draws full meshes at every distance.',
    set: value => { if (validReduction(value)) { options.buildingReduction = value; applyOptions(); } },
  });
  const scale = panel.number(buildings, {
    label: QUALITY_LABELS.detail, value: options.detail, min: 0.25, max: 4, step: 0.05, reset: 1,
    tip: 'Scale both automatic transitions from the selected mesh distances.',
    format: v => `${Math.round(v * 100)}%`,
    parse: t => parseFloat(t) / 100,
    set: v => { options.detail = v; applyOptions(); },
  });
  const resetDistances = panel.button(buildings, {
    label: 'Use preset distances', tip: 'Return to the building detail scale for this quality setting.',
    click: () => { options.simplifyAt = options.lowPolyAt = 0; applyOptions(); },
  });
  const distance = (key: keyof typeof LOD_LIMITS, tip: string) => panel.number(buildings, {
    label: buildingLabels[key], tip: tip + ' Enter 0 or Alt-click to follow the preset.',
    value: options[key], min: 0, max: LOD_LIMITS[key], step: 1, speed: 5, reset: 0,
    format: v => `${Math.round(v)} m`,
    set: v => { options[key] = v; applyOptions(); },
  });
  const first = distance('simplifyAt', 'Centre of the first transition in metres from each storey. Closer buildings keep full geometry.');
  const second = distance('lowPolyAt', 'Centre of the switch from 40% to 80% reduction. The two fades stay separate.');
  let resolved: BuildingLevels;
  const syncDistances = (levels: BuildingLevels) => {
    resolved = levels;
    const { near, far } = levels;
    const manual = options.simplifyAt > 0 || (Number.isFinite(far) && options.lowPolyAt > 0);
    scale.el.parentElement!.hidden = manual || !Number.isFinite(near);
    resetDistances.hidden = !manual || !Number.isFinite(near);
    first.el.parentElement!.hidden = !Number.isFinite(near);
    second.el.parentElement!.hidden = !Number.isFinite(far);
    if (Number.isFinite(near)) first.set(Math.round(near));
    if (Number.isFinite(far)) second.set(Math.round(far));
  };
  // Scrub controls keep their own value during a drag. Show the resolved
  // distance on release if a fade was clamped or reset to automatic.
  for (const input of [first.el, second.el]) input.addEventListener('pointerup', () => syncDistances(resolved));
  qualityGroup('Rooftops', ['longProps', 'propDetail', 'longPlants', 'plantDetail']);
  qualityGroup('Characters', ['shawlDetail', 'walrusDetail', 'npcDetail']);
  qualityGroup('Fish and wisps', ['denseFish', 'fishDetail', 'fishLight', 'longWisps', 'wispDetail']);
  const ranges = section('View distances');
  const range = (key: 'draw' | 'shadowReach' | 'wispDraw', min: number, max: number, step: number, tip: string) =>
    panel.number(ranges, {
      label: QUALITY_LABELS[key], tip, value: options[key], min, max, step, reset: QUALITY_RANGES[key],
      format: v => `${Math.round(v)} m`,
      set: v => { options[key] = v; if (key === 'draw') refreshLook(); else applyOptions(); },
    });
  range('draw', 1500, 16000, 250, 'Distance where scenery disappears into the haze.');
  range('shadowReach', 300, 4000, 100, 'Beyond this distance, buildings use the baked city shadows.');
  range('wispDraw', 300, 8000, 50, 'Maximum distance for wisps and flow tubes. Wisp range can shorten this for wisps.');

  const resolution = section('Resolution');
  panel.tip(resolution, 'Presets leave resolution unchanged.');
  panel.number(resolution, {
    label: QUALITY_LABELS.sharp, value: options.sharp, min: 0.5, max: CLEAR.sharp, step: 0.25, reset: CLEAR.sharp,
    tip: 'Device pixels drawn per page pixel. With adaptive sharpness enabled, this sets the upper limit.',
    format: v => `${v.toFixed(2)}×`, set: v => { options.sharp = v; applyOptions(); },
  });
  panel.toggle(resolution, {
    label: 'Adaptive sharpness', value: options.adaptiveSharpness,
    tip: 'Temporarily lower resolution when frames stay slow. Turn off to keep your selected sharpness.',
    set: v => { options.adaptiveSharpness = v; applyOptions(); },
  });
  panel.toggle(resolution, {
    label: QUALITY_LABELS.cloudSharp, value: options.cloudSharp,
    tip: 'Use the full screen pixel density for clouds on high-density displays.',
    set: v => { options.cloudSharp = v; applyOptions(); },
  });

  return (levels: BuildingLevels) => {
    panel.show('Quality preset', currentQuality(options));
    for (const key of QUALITY_KEYS) {
      const [label, low, high] = QUALITY_CONTROLS[key];
      panel.show(label, options.quality[key] ? high : low);
    }
    syncDistances(levels);
    panel.show(buildingLabels.buildingReduction, options.buildingReduction);
  };
}
