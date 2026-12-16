import { percent, scrubNumber, type ScrubNumber } from '../../demo/scrub-number';
import { rgbToHex, VOLUMETRIC_MAX_BLUR } from '../../src/volumetric';
import { CLEAR, presetViews, SKIES } from './looks';
import { CLOUD_HAZE, type CloudHaze } from './cloudHaze';
import { hazeFromDensity, MAX_HAZE_POINTS, MAX_HAZE_RANGE, sampleHaze, type HazePoint, type ViewHaze } from './haze';
import { el, type Panel } from './panel';
import { FADE_FROM, FADE_TO } from './paintsky';

interface Settings extends ViewHaze {
  awayHaze: ViewHaze;
  cloudPalette: string;
  draw: number;
}

export const CLOUD_HAZE_KNOBS = {
  cloudHazeOn: 'Cloud-top mist', cloudHazeHeight: 'Layer height', cloudHazeFalloff: 'Height falloff',
  cloudHazeNear: 'Near distance', cloudHazeFar: 'Far distance',
  cloudHazeNearStrength: 'Near strength', cloudHazeFarStrength: 'Far strength',
  cloudHazeTint: 'Layer tint', cloudHazeTintAmount: 'Tint mix',
} satisfies Record<keyof CloudHaze, string>;

function cloudHazeControls(panel: Panel, section: HTMLElement, settings: Settings, apply: () => void) {
  let options: ViewHaze = settings;
  const names = CLOUD_HAZE_KNOBS;
  const layer = el('div', { className: 'haze-point' });
  const sync = () => {
    options = panel.direction === 'away' ? settings.awayHaze : settings;
    layer.hidden = !options.cloudHazeOn;
    for (const k of Object.keys(names) as (keyof CloudHaze)[]) panel.show(names[k], options[k]);
  };
  panel.toggle(section, {
    label: names.cloudHazeOn, value: options.cloudHazeOn,
    tip: 'Add a layer of mist above the low cloud banks. Turning it off keeps your settings.',
    set: on => { options.cloudHazeOn = on; sync(); apply(); },
  });
  section.append(layer);
  panel.tip(layer, 'Thickest at the cloud tops. The air clears at the layer height.');
  panel.slider(layer, {
    label: names.cloudHazeHeight, value: options.cloudHazeHeight, min: 20, max: 1500, step: 5, suffix: ' m',
    tip: 'Height above each bank where the mist disappears.',
    set: v => { options.cloudHazeHeight = v; apply(); },
  });
  panel.percentSlider(layer, {
    label: names.cloudHazeFalloff, value: options.cloudHazeFalloff,
    tip: 'At 0% the mist thins evenly with height. Raise this to concentrate it closer to the clouds.',
    set: v => { options.cloudHazeFalloff = v; apply(); },
  });
  panel.tip(layer, 'Strength blends between these distances from the player.');
  const metres = (v: number) => v + ' m';
  panel.number(layer, {
    label: names.cloudHazeNear, value: options.cloudHazeNear, min: 0, max: 15999, step: 1, speed: 2,
    reset: CLOUD_HAZE.cloudHazeNear, format: metres, tip: 'Keep near strength within this radius around the player.',
    set: v => {
      options.cloudHazeNear = v;
      options.cloudHazeFar = Math.max(v + 1, options.cloudHazeFar);
      panel.show(names.cloudHazeFar, options.cloudHazeFar);
      apply();
    },
  });
  panel.percentSlider(layer, {
    label: names.cloudHazeNearStrength, value: options.cloudHazeNearStrength,
    tip: 'Mist close to the player. Set to zero for clear air nearby.',
    set: v => { options.cloudHazeNearStrength = v; apply(); },
  });
  panel.number(layer, {
    label: names.cloudHazeFar, value: options.cloudHazeFar, min: 1, max: 16000, step: 1, speed: 5,
    reset: CLOUD_HAZE.cloudHazeFar, format: metres, tip: 'Use far strength from this distance onwards.',
    set: v => {
      options.cloudHazeFar = v;
      options.cloudHazeNear = Math.min(v - 1, options.cloudHazeNear);
      panel.show(names.cloudHazeNear, options.cloudHazeNear);
      apply();
    },
  });
  panel.percentSlider(layer, {
    label: names.cloudHazeFarStrength, value: options.cloudHazeFarStrength,
    tip: 'Mist beyond the far distance. Raise this to soften the distant city near the clouds.',
    set: v => { options.cloudHazeFarStrength = v; apply(); },
  });
  panel.colour(layer, {
    label: names.cloudHazeTint, value: options.cloudHazeTint,
    tip: 'Choose a colour for the mist. Picking a colour starts the tint mix at 50% if it was off.',
    set: v => {
      options.cloudHazeTint = v;
      if (!options.cloudHazeTintAmount) {
        options.cloudHazeTintAmount = 0.5;
        panel.show(names.cloudHazeTintAmount, options.cloudHazeTintAmount);
      }
      apply();
    },
  });
  panel.percentSlider(layer, {
    label: names.cloudHazeTintAmount, value: options.cloudHazeTintAmount,
    tip: 'At 0% the mist follows the cloud half-tone. At 100% it uses the layer tint.',
    set: v => { options.cloudHazeTintAmount = v; apply(); },
  });
  panel.button(layer, {
    label: 'Reset cloud-top mist', tip: 'Restore the selected preset’s layer without changing the distance haze.',
    click: () => {
      const defaults = !Object.hasOwn(SKIES, settings.cloudPalette) ? CLOUD_HAZE
        : panel.direction === 'away' ? presetViews(settings.cloudPalette).awayHaze : SKIES[settings.cloudPalette];
      for (const key of Object.keys(names) as (keyof CloudHaze)[]) {
        Object.assign(options, { [key]: defaults[key] });
        panel.show(names[key], options[key]);
      }
      apply();
    },
  });
  return sync;
}

export function hazePanel(panel: Panel, settings: Settings, apply: () => void) {
  const section = panel.viewSection('Haze');
  let options: ViewHaze = settings;
  const selection = new WeakMap<ViewHaze, HazePoint>();
  panel.tip(section, 'Set how buildings and clouds fade with distance. Directional haze and Haze in shadows also affect this side’s cloud-top mist.');
  const density = panel.number(section, {
    label: 'Haze', tip: 'How quickly haze thickens with distance across the city and clouds.',
    value: options.haze, min: 0, max: 100, step: 0.5, reset: CLEAR.haze, ...percent,
    set: v => { options.haze = v; apply(); },
  });
  panel.percentSlider(section, {
    label: 'Directional haze', value: options.directionalHaze,
    tip: 'How strongly the horizon tint lights the haze and mist on this side. Toward gets brighter, Away gets darker. Untinted haze follows the sky.',
    set: v => { options.directionalHaze = v; apply(); },
  });
  panel.number(section, {
    label: 'Haze in shadows', tip: 'Let shadows soften sooner than sunlit faces in both distance haze and cloud-top mist. At 0% both get the same density.',
    value: options.hazeShadows, min: 0, max: 3, step: 0.05, reset: 1, ...percent,
    set: v => { options.hazeShadows = v; apply(); },
  });
  panel.toggle(section, {
    label: 'Thin haze with height', value: options.hazeHeightDropOff,
    tip: 'Thin distance haze in high air, including when looking up from below. Cloud-top mist stays unchanged.',
    set: on => { options.hazeHeightDropOff = on; halfHeight.disabled = !on; apply(); },
  });
  const halfHeight = panel.slider(section, {
    label: 'Half-density height', value: options.hazeHalfHeight, min: 100, max: 4000, step: 50, suffix: ' m',
    tip: 'How far you climb to halve the distance haze, tint and blur in a level view. Lower values clear the air faster.',
    set: v => { options.hazeHalfHeight = v; apply(); },
  });
  const enabled = panel.toggle(section, {
    label: 'Haze by distance', value: false,
    tip: 'Draw the haze opacity in metres from the camera. Turn off to return to the single percentage.',
    set: on => {
      if (on && !options.hazeProfile) reset();
      else if (options.hazeProfile) { options.hazeProfile.enabled = on; commit(); }
    },
  });
  const body = el('div', { className: 'haze-curve' });
  section.append(body);
  const metres = (n: number) => Math.round(n).toLocaleString('en-US') + ' m';
  let selected: HazePoint;
  const profile = () => options.hazeProfile!;
  const sorted = () => [...profile().keys].sort((a, b) => a.position - b.position);
  const reset = () => {
    options.hazeProfile = hazeFromDensity(options.haze, settings.draw);
    selected = profile().keys[2];
    commit();
  };
  const commit = () => { sync(); apply(); };
  const restore = panel.button(section, {
    label: 'Restore custom curve', tip: 'Bring back the last haze curve you edited before choosing a look.',
    click: () => {
      if (!options.customHaze) return;
      options.hazeProfile = options.customHaze;
      options.hazeProfile.enabled = true;
      options.customHaze = null;
      commit();
    },
  });

  const canvas = el('canvas', {
    ariaLabel: 'Haze opacity by distance', className: 'haze-plot',
    title: 'Click to add a point. Drag across to move it or up and down to change opacity.',
  });
  const end = el('span');
  body.append(canvas, el('div', { className: 'grad-ends' }, 'Camera', end));
  panel.tip(body, 'Click to add a point. Drag to change distance and opacity.');
  const card = el('div', { className: 'haze-point' });
  const title = el('strong');
  const button = (label: string, text: string, onclick: () => void) =>
    el('button', { type: 'button', title: label, ariaLabel: label, textContent: text, onclick });
  const step = (by: number) => {
    const keys = sorted();
    selected = keys[(keys.indexOf(selected) + by + keys.length) % keys.length];
    sync();
  };
  const remove = button('Remove haze point', 'Remove', () => {
    const keys = sorted();
    if (keys.length === 1) return;
    const i = keys.indexOf(selected);
    keys.splice(i, 1);
    profile().keys = keys;
    selected = keys[Math.min(i, keys.length - 1)];
    commit();
  });
  const add = button('Add haze point in the widest gap', '+', () => {
    const p = [0, ...sorted().map(k => k.position), 1];
    let widest = 0;
    for (let i = 1; i < p.length - 1; i++) if (p[i + 1] - p[i] > p[widest + 1] - p[widest]) widest = i;
    insert((p[widest + 1] + p[widest]) / 2);
  });
  card.append(el('div', { className: 'haze-nav' }, title,
    button('Previous haze point', '‹', () => step(-1)), button('Next haze point', '›', () => step(1)), add, remove));
  // A pixel on a long range may cover hundreds of metres. Keep an exact entry beside the slider.
  const dist = el('input', { type: 'range', min: 0, step: 1, ariaLabel: 'Distance' });
  const move = (metres: number) => { selected.position = metres / profile().range; commit(); };
  dist.oninput = () => move(dist.valueAsNumber);
  const distanceRow = el('div', { className: 'row slider', title: 'Distance from the camera in metres.' }, el('label', {}, 'Distance'), dist);
  card.append(distanceRow);
  let exact: ScrubNumber;
  panel.percentSlider(card, {
    label: 'Haze opacity', tip: 'Distance haze before the shadow adjustment. At 0% the atmosphere and cloud-top mist still apply.', value: 0,
    set: v => { selected.opacity = v; commit(); },
  });
  panel.colour(card, {
    label: 'Haze tint', tip: 'Choose a colour for the haze here. Set strength to zero for untinted haze.', value: '#ffe1b5',
    set: color => { selected.tint = { color, amount: selected.tint?.amount || 0.5 }; commit(); },
  });
  panel.percentSlider(card, {
    label: 'Tint strength', tip: 'How much the chosen tint replaces the colour of the air here. Set Sky colour in haze under Light and shade to control the underlying sky colour on buildings.', value: 0,
    set: amount => {
      selected.tint = amount ? { color: selected.tint?.color ?? '#ffe1b5', amount } : null;
      commit();
    },
  });
  panel.slider(card, {
    label: 'Blur', tip: 'Softness at this distance in screen pixels. Zero keeps the picture sharp.', value: 0,
    min: 0, max: VOLUMETRIC_MAX_BLUR, step: 1, suffix: ' px', set: v => { selected.blur = v / VOLUMETRIC_MAX_BLUR; commit(); },
  });
  body.append(card);
  panel.number(body, {
    label: 'Haze range', tip: 'Stretch all the points together. Beyond this distance the last point holds. Draw distance still limits visibility.',
    value: settings.draw, min: 100, max: MAX_HAZE_RANGE, reset: CLEAR.draw, step: 50, format: v => Math.round(v) + ' m',
    set: v => { profile().range = v; commit(); },
  });
  const blends = (['smooth', 'linear', 'step'] as const).map(mode =>
    button(mode + ' haze transition', mode[0].toUpperCase() + mode.slice(1), () => { profile().blend = mode; commit(); }));
  body.append(el('div', { className: 'haze-blend', role: 'group', ariaLabel: 'Haze interpolation' }, ...blends));
  const limit = el('p', { className: 'tip' });
  body.append(limit);
  panel.button(body, { label: 'Reset curve from density', tip: 'Rebuild from the saved haze percentage and current draw distance.', click: reset });
  panel.button(section, {
    label: 'Reset distance haze', tip: 'Restore this side’s distance curve and haze sliders. Keep the cloud-top mist layer.',
    click: () => {
      const preset = !Object.hasOwn(SKIES, settings.cloudPalette) ? CLEAR
        : panel.direction === 'away' ? presetViews(settings.cloudPalette).awayHaze : SKIES[settings.cloudPalette];
      const { haze, hazeShadows, hazeHeightDropOff, hazeHalfHeight, directionalHaze, hazeProfile } = preset;
      Object.assign(options, { haze, hazeShadows, hazeHeightDropOff, hazeHalfHeight, directionalHaze, hazeProfile: structuredClone(hazeProfile) });
      commit();
    },
  });
  const syncLayer = cloudHazeControls(panel, panel.viewSection('Cloud-top mist'), settings, apply);

  function sync() {
    const next = panel.direction === 'away' ? settings.awayHaze : settings;
    if (options !== next) {
      if (selected) selection.set(options, selected);
      options = next;
      selected = selection.get(next)!;
    }
    syncLayer();
    density.set(options.haze);
    panel.show('Directional haze', options.directionalHaze);
    panel.show('Haze in shadows', options.hazeShadows);
    panel.show('Thin haze with height', options.hazeHeightDropOff);
    panel.show('Half-density height', options.hazeHalfHeight);
    halfHeight.disabled = !options.hazeHeightDropOff;
    const v = options.hazeProfile;
    restore.hidden = !options.customHaze;
    enabled.checked = !!v?.enabled;
    density.el.parentElement!.hidden = enabled.checked;
    body.hidden = !enabled.checked;
    if (!v?.enabled) return;
    if (!v.keys.includes(selected)) selected = v.keys[2] ?? v.keys[0];
    title.textContent = 'Point ' + (sorted().indexOf(selected) + 1) + ' of ' + v.keys.length;
    add.disabled = v.keys.length >= MAX_HAZE_POINTS;
    remove.disabled = v.keys.length === 1;
    if (dist.max !== String(v.range)) {
      dist.max = String(v.range);
      exact?.el.remove();
      exact = scrubNumber({ label: 'Distance in metres', min: 0, max: v.range, value: 0, step: 1, format: n => n + ' m', onChange: move });
      distanceRow.append(exact.el);
    }
    dist.valueAsNumber = Math.round(selected.position * v.range);
    dist.setAttribute('aria-valuetext', dist.value + ' m');
    exact.set(dist.valueAsNumber);
    panel.show('Haze opacity', selected.opacity);
    panel.show('Haze tint', selected.tint?.color ?? '#ffe1b5');
    panel.show('Tint strength', selected.tint?.amount ?? 0);
    panel.show('Blur', (selected.blur ?? 0) * VOLUMETRIC_MAX_BLUR);
    panel.show('Haze range', v.range);
    end.textContent = metres(v.range);
    limit.hidden = v.range < settings.draw * FADE_FROM;
    limit.textContent = 'Buildings fade out from ' + metres(settings.draw * FADE_FROM) + ' to ' + metres(settings.draw * FADE_TO) + ' at this draw distance.';
    blends.forEach(b => b.setAttribute('aria-pressed', String(b.textContent?.toLowerCase() === v.blend)));
    draw();
  }

  function insert(position: number) {
    const v = profile(), s = sampleHaze(v, position);
    if (v.keys.length >= MAX_HAZE_POINTS) return;
    selected = { position, opacity: s.opacity, tint: s.amount ? { color: rgbToHex(s.color), amount: s.amount } : null, blur: s.blur };
    v.keys.push(selected);
    commit();
  }

  const pad = 10, height = 110, plotH = height - 2 * pad;
  const plotW = () => canvas.clientWidth - 2 * pad;
  const x = (k: HazePoint) => pad + k.position * plotW();
  const y = (k: HazePoint) => pad + (1 - k.opacity) * plotH;
  function draw() {
    if (!options.hazeProfile?.enabled || canvas.clientWidth <= 2 * pad) return;
    const v = profile(), w = plotW();
    const dpr = Math.min(devicePixelRatio, 2), ctx = canvas.getContext('2d')!;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#8a7d6e30';
    for (let i = 0; i <= 4; i++) ctx.fillRect(pad, pad + i * plotH / 4, w, 1);
    ctx.beginPath();
    for (let i = 0; i <= w; i++) {
      const s = sampleHaze(v, i / w), top = pad + (1 - s.opacity) * plotH;
      ctx.fillStyle = rgbToHex(s.color.map(c => 0.68 * (1 - s.amount) + c * s.amount));
      ctx.fillRect(pad + i, top, 1, height - pad - top);
      ctx.lineTo(pad + i, top);
    }
    ctx.strokeStyle = '#765d48';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    for (const k of [...v.keys.filter(k => k !== selected), selected]) {
      ctx.beginPath();
      ctx.arc(x(k), y(k), k === selected ? 6 : 4.5, 0, 2 * Math.PI);
      ctx.fillStyle = k.tint?.color ?? '#fff';
      ctx.fill();
      ctx.lineWidth = k === selected ? 3 : 1.5;
      ctx.strokeStyle = k === selected ? '#b5562e' : '#765d48';
      ctx.stroke();
    }
  }

  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const positionAt = (e: PointerEvent) => clamp((e.clientX - canvas.getBoundingClientRect().left - pad) / plotW());
  canvas.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return;
    const r = canvas.getBoundingClientRect();
    const hit = [selected, ...profile().keys].find(k => Math.hypot(e.clientX - r.left - x(k), e.clientY - r.top - y(k)) <= 10);
    if (hit) { selected = hit; sync(); }
    else if (!add.disabled) insert(positionAt(e));
    else return;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    const v = profile();
    selected.position = Math.round(positionAt(e) * v.range) / v.range;
    selected.opacity = clamp(1 - (e.clientY - canvas.getBoundingClientRect().top - pad) / plotH);
    commit();
  };
  new ResizeObserver(draw).observe(canvas);
  panel.onDirectionChange(sync);
  sync();
  return sync;
}
