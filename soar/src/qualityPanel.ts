import { LOD_LIMITS, REDUCTIONS, usesFarWalls, validReduction, type BuildingLevels } from './buildingLod';
import type { BakedFacades } from './facades';
import { CLEAR } from './looks';
import { el, type Panel } from './panel';
import {
  applyQuality, currentQuality, MAX_NEAR_CLOUD_RANGE, QUALITY_CONTROLS, QUALITY_KEYS, QUALITY_LABELS, QUALITY_NAMES,
  QUALITY_PRESETS, QUALITY_RANGES, type QualityKey, type QualityPreset,
} from './quality';
import type { Options } from './share';

export const buildingLabels = {
  buildingReduction: 'Triangle reduction', simplifyAt: 'Simplify at', lowPolyAt: 'Low poly at',
};

export function qualityPanel(panel: Panel, options: Options, applyOptions: () => void, refreshLook: () => void, facades: BakedFacades, parallax = false) {
  const { body, preset } = panel.qualityPanel;
  const controls = parallax ? {
    ...QUALITY_CONTROLS,
    wallRelief: { label: 'Wall relief', low: 'Standard', high: 'Detailed',
      tip: 'Use height rays and self shadows on nearby stone and moss. Standard uses their surface normals.' },
  } : QUALITY_CONTROLS;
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
      const control = controls[key];
      const { label, tip } = control;
      const set = (value: number | boolean) => {
        options.quality = { ...options.quality, [key]: value };
        applyOptions();
      };
      if ('min' in control) {
        const { min, max, step, suffix } = control;
        panel.number(group, {
          label, tip, min, max, step, value: Number(options.quality[key]), reset: min, set,
          format: v => v === 1 && key === 'effectAA' ? '1 sample' : v + suffix,
        });
        continue;
      }
      const { low, high } = control;
      panel.choice(group, {
        label, tip, choices: [low, high], none: false, value: options.quality[key] ? high : low,
        set: value => set(value === high),
      });
    }
    return group;
  };
  qualityGroup('Image', ['richPaint', 'smaa', 'effectAA', 'fullShading', 'perPixelAir']);
  const clouds = qualityGroup('Clouds and haze', ['cloudMesh', 'cloudInk', 'cloudPaint', 'cloudLight', 'hazeLight', 'separateHaze', 'distantClouds']);
  const nearLabel = 'Nearby clouds';
  panel.number(clouds, {
    label: nearLabel, value: options.nearCloudRange, min: 0, max: MAX_NEAR_CLOUD_RANGE, step: 1, speed: 5, reset: 0,
    format: v => `${v} m`,
    tip: 'Keep High cloud detail within this distance. Fade back to your cloud settings over the next half of that distance. Set to 0 m to turn off.',
    set: v => { options.nearCloudRange = v; applyOptions(); },
  });
  const buildings = qualityGroup('Buildings', ['longBuildings', 'fullEdges', 'distantRebar', 'wallFiltering', 'wallRelief']);
  panel.choice(buildings, {
    label: buildingLabels.buildingReduction, value: options.buildingReduction, choices: [...REDUCTIONS], none: false,
    tip: 'Approximate share of wall triangles removed. The two-step setting keeps medium detail on the way to low poly. Off draws full meshes at every distance.',
    set: value => { if (validReduction(value)) { options.buildingReduction = value; applyOptions(); } },
  });
  // Only an explicit opt-out needs a URL flag. Leave regular startup and
  // transient download failures out of the page history.
  const baked = panel.toggle(buildings, {
    label: 'Baked façades', tip: 'Use textured window cutouts for the far walls. Turn off to use the 80% mesh.',
    value: new URLSearchParams(location.search).get('facades') !== '0',
    set: on => {
      const url = new URL(location.href);
      if (on) url.searchParams.delete('facades');
      else url.searchParams.set('facades', '0');
      history.replaceState(history.state, '', url);
      void switchFacades(on);
    },
  });
  const status = el('p', { className: 'tip', role: 'status', hidden: true });
  buildings.append(status);
  async function switchFacades(on: boolean) {
    status.hidden = !on;
    status.textContent = 'Loading façade masks…';
    baked.disabled = true;
    try {
      await facades.setEnabled(on);
      status.hidden = true;
    } catch {
      baked.checked = false;
      status.textContent = 'Could not load the façades. The original meshes are still active.';
    } finally {
      baked.disabled = false;
    }
  }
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
    const farWalls = usesFarWalls(levels);
    baked.parentElement!.hidden = !farWalls;
    if (!farWalls) status.hidden = true;
    const useFacades = farWalls && baked.checked;
    if (facades.enabled !== useFacades) void switchFacades(useFacades);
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
    tip: 'Device pixels drawn per page pixel. With adaptive resolution enabled, this sets the upper limit.',
    format: v => `${v.toFixed(2)}×`, set: v => { options.sharp = v; applyOptions(); },
  });
  panel.toggle(resolution, {
    label: 'Adaptive resolution', value: options.adaptiveSharpness,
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
      const control = controls[key], value = options.quality[key];
      panel.show(control.label, 'min' in control ? value : value ? control.high : control.low);
    }
    panel.show(nearLabel, options.nearCloudRange);
    syncDistances(levels);
    panel.show(buildingLabels.buildingReduction, options.buildingReduction);
  };
}
