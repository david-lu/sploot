import { percent, scrubNumber, type ScrubNumber } from '../../demo/scrub-number';
import { rgbToHex, VOLUMETRIC_MAX_BLUR } from '../../src/volumetric';
import { CLEAR } from './looks';
import { hazeFromDensity, MAX_HAZE_POINTS, MAX_HAZE_RANGE, sampleHaze, type HazePoint, type HazeProfile } from './haze';
import { el, type Panel } from './panel';
import { FADE_FROM, FADE_TO } from './paintsky';

interface Settings {
  haze: number;
  hazeShadows: number;
  draw: number;
  hazeProfile: HazeProfile | null;
  customHaze: HazeProfile | null;
}

export function hazePanel(panel: Panel, options: Settings, apply: () => void) {
  const section = panel.section('Haze');
  const density = panel.number(section, {
    label: 'Haze', tip: 'How quickly haze thickens with distance across the city and clouds.',
    value: options.haze, min: 0, max: 100, step: 0.5, reset: CLEAR.haze, ...percent,
    set: v => { options.haze = v; apply(); },
  });
  panel.number(section, {
    label: 'Haze in shadows', tip: 'Lift distant shadows more than sunlit surfaces. At 0% haze is even.',
    value: options.hazeShadows, min: 0, max: 3, step: 0.05, reset: 1, ...percent,
    set: v => { options.hazeShadows = v; apply(); },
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
    options.hazeProfile = hazeFromDensity(options.haze, options.draw);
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
    label: 'Haze opacity', tip: 'Base opacity here, before the adjustment for shadows. At 0% only the physical atmosphere remains.', value: 0,
    set: v => { selected.opacity = v; commit(); },
  });
  panel.colour(card, {
    label: 'Haze tint', tip: 'Choose a colour for the haze here. Set strength to zero for untinted haze.', value: '#ffe1b5',
    set: color => { selected.tint = { color, amount: selected.tint?.amount || 0.5 }; commit(); },
  });
  panel.percentSlider(card, {
    label: 'Tint strength', tip: 'The coloured share of the haze at this point. At 0% walls keep their local or sky shadow hue.', value: 0,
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
    value: options.draw, min: 100, max: MAX_HAZE_RANGE, reset: CLEAR.draw, step: 50, format: v => Math.round(v) + ' m',
    set: v => { profile().range = v; commit(); },
  });
  const blends = (['smooth', 'linear', 'step'] as const).map(mode =>
    button(mode + ' haze transition', mode[0].toUpperCase() + mode.slice(1), () => { profile().blend = mode; commit(); }));
  body.append(el('div', { className: 'haze-blend', role: 'group', ariaLabel: 'Haze interpolation' }, ...blends));
  const limit = el('p', { className: 'tip' });
  body.append(limit);
  panel.button(body, { label: 'Reset curve from density', tip: 'Rebuild from the saved haze percentage and current draw distance.', click: reset });

  function sync() {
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
    limit.hidden = v.range < options.draw * FADE_FROM;
    limit.textContent = 'Buildings fade out from ' + metres(options.draw * FADE_FROM) + ' to ' + metres(options.draw * FADE_TO) + ' at this draw distance.';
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
  sync();
  return sync;
}
