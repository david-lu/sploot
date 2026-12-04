import {
  cloneVolumetric,
  hexToRgb,
  rgbToHex,
  sampleVolumetric,
  type SplootViewer,
  type VolumetricBlend,
  type VolumetricKey,
} from '../src';
import { percent, scrubNumber } from './scrub-number';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];

/** The colour the bar previews the gradient on: a splat of this colour, at each distance. */
const SAMPLE: [number, number, number] = [0.6, 0.56, 0.52];
const ACCENT = '#b5562e';

/**
 * The Volumetric section: splats' opacity and tint by distance from the
 * camera. A gradient bar with keypoints under it (click the bar to add one,
 * drag one along to move it, off the bar to remove it), and the selected
 * keypoint's opacity and tint, each on or off for that keypoint.
 */
export function buildVolumetricUI(viewer: SplootViewer, body: HTMLElement, el: El) {
  const v = cloneVolumetric(viewer.volumetric);
  const farthest = () => Math.max(0, ...v.keys.map((k) => k.distance));
  // How far the bar reaches (the editor's own; past the last keypoint nothing changes).
  let range = Math.max(3, farthest());
  const sorted = () => [...v.keys].sort((a, b) => a.distance - b.distance);
  let sel: VolumetricKey | null = sorted()[1] ?? sorted()[0] ?? null;
  const commit = () => viewer.setVolumetric(v);

  // The bar.
  const H = 62, PX = 8, BAR_T = 2, BAR_B = 28, TAB_B = 44;
  const canvas = el('canvas', { className: 'volume-bar' });
  canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d')!;
  let W = 260;
  const xOf = (d: number) => PX + (d / range) * (W - 2 * PX);
  const dOf = (x: number) => Math.min(range, Math.max(0, ((x - PX) / (W - 2 * PX)) * range));

  const draw = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth || W;
    if (canvas.width !== Math.round(W * dpr)) canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // Checkerboard under it, so opacity shows.
    const C = 6.5;
    for (let x = PX, i = 0; x < W - PX; x += C, i++) {
      for (let y = BAR_T, j = 0; y < BAR_B; y += C, j++) {
        ctx.fillStyle = (i + j) % 2 ? '#e8e1d6' : '#fff';
        ctx.fillRect(x, y, Math.min(C, W - PX - x), Math.min(C, BAR_B - y));
      }
    }
    for (let x = PX; x < W - PX; x++) {
      const s = sampleVolumetric(v, dOf(x + 0.5));
      const c = SAMPLE.map((b, k) => Math.round((b + (s.color[k] - b) * s.amount) * 255));
      ctx.fillStyle = `rgba(${c.join(',')},${s.opacity})`;
      ctx.fillRect(x, BAR_T, 1, BAR_B - BAR_T);
    }
    ctx.strokeStyle = '#0000001a';
    ctx.lineWidth = 1;
    ctx.strokeRect(PX + 0.5, BAR_T + 0.5, W - 2 * PX - 1, BAR_B - BAR_T - 1);
    // What the camera orbits.
    const fx = Math.round(xOf(1)) + 0.5;
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = ACCENT + '99';
    ctx.beginPath(); ctx.moveTo(fx, BAR_T); ctx.lineTo(fx, BAR_B); ctx.stroke();
    ctx.setLineDash([]);
    // Keypoint tabs: filled with their tint, with a bar for their opacity.
    for (const k of sorted()) {
      const x = xOf(k.distance), on = k === sel;
      ctx.beginPath();
      ctx.moveTo(x, BAR_B + 1); ctx.lineTo(x - 6, BAR_B + 7); ctx.lineTo(x - 6, TAB_B); ctx.lineTo(x + 6, TAB_B); ctx.lineTo(x + 6, BAR_B + 7);
      ctx.closePath();
      ctx.fillStyle = k.tint ? k.tint.color : '#fbf7f0';
      ctx.fill();
      ctx.lineWidth = on ? 2 : 1;
      ctx.strokeStyle = on ? ACCENT : '#8a7d6e';
      ctx.stroke();
      if (k.opacity !== null) {
        const h = Math.max(1, (TAB_B - BAR_B - 9) * k.opacity);
        ctx.fillStyle = '#2b2620';
        ctx.globalAlpha = 0.6;
        ctx.fillRect(x - 3, TAB_B - 2 - h, 2, h);
        ctx.globalAlpha = 1;
      }
    }
    ctx.font = '11px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#8a7d6e';
    ctx.textAlign = 'left'; ctx.fillText('camera', PX, H - 2);
    ctx.textAlign = 'right'; ctx.fillText(`${+range.toFixed(1)}×`, W - PX, H - 2);
    if (xOf(1) > PX + 52 && xOf(1) < W - PX - 30) { ctx.textAlign = 'center'; ctx.fillStyle = ACCENT; ctx.fillText('focus', fx, H - 2); }
  };

  const at = (ev: PointerEvent | MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  const hit = (x: number, y: number) =>
    y > BAR_B - 2 && y < TAB_B + 3 ? sorted().reverse().find((k) => Math.abs(xOf(k.distance) - x) < 7) ?? null : null;
  const remove = (k: VolumetricKey) => {
    if (v.keys.length < 2) return;
    v.keys = v.keys.filter((q) => q !== k);
    if (sel === k) sel = null;
    sync();
    commit();
  };
  let drag: VolumetricKey | null = null;
  canvas.onpointerdown = (ev) => {
    const { x, y } = at(ev);
    let k = hit(x, y);
    if (!k) {
      // A new keypoint, with what's there already: the picture doesn't change until you change it.
      const d = dOf(x), s = sampleVolumetric(v, d);
      const tinted = v.keys.some((q) => q.tint);
      k = { distance: d, opacity: s.opacity, tint: tinted ? { color: rgbToHex(s.color), amount: s.amount } : null };
      v.keys.push(k);
      commit();
    }
    sel = k;
    drag = k;
    canvas.setPointerCapture(ev.pointerId);
    sync();
  };
  canvas.onpointermove = (ev) => {
    const { x, y } = at(ev);
    if (!drag) {
      canvas.style.cursor = hit(x, y) ? 'grab' : 'copy';
      return;
    }
    if ((y < -24 || y > H + 24) && v.keys.length > 1) {
      const k = drag;
      drag = null;
      remove(k);
      return;
    }
    drag.distance = dOf(x);
    sync();
    commit();
  };
  canvas.onpointerup = () => (drag = null);
  canvas.ondblclick = (ev) => {
    const { x, y } = at(ev);
    const k = hit(x, y);
    if (k) remove(k);
  };
  new ResizeObserver(() => draw()).observe(canvas);

  // The selected keypoint.
  const title = el('span', { className: 'volume-title' });
  const prev = el('button', { type: 'button', className: 'small-button', textContent: '‹', title: 'Previous keypoint', ariaLabel: 'Previous keypoint' });
  const next = el('button', { type: 'button', className: 'small-button', textContent: '›', title: 'Next keypoint', ariaLabel: 'Next keypoint' });
  const del = el('button', { type: 'button', className: 'small-button', textContent: 'Remove', title: 'Remove this keypoint' });
  const step = (by: number) => {
    const s = sorted();
    if (!s.length) return;
    sel = s[((sel ? s.indexOf(sel) + by : 0) + s.length) % s.length];
    sync();
  };
  prev.onclick = () => step(-1);
  next.onclick = () => step(1);
  del.onclick = () => sel && remove(sel);

  const edit = (f: (k: VolumetricKey) => void) => {
    if (!sel) return;
    f(sel);
    sync();
    commit();
  };
  const dist = scrubNumber({ value: 0, min: 0, max: 100, step: 0.01, label: 'Keypoint distance', format: (d) => `${d.toFixed(2)}×`,
    onChange: (d) => edit((k) => { k.distance = d; if (d > range) range = d; }) });
  const opOn = el('input', { type: 'checkbox' });
  let lastOpacity = 1;
  const opacity = scrubNumber({ value: 1, min: 0, max: 1, step: 0.01, reset: 1, label: 'Keypoint opacity', ...percent,
    onChange: (o) => edit((k) => { k.opacity = o; lastOpacity = o; }) });
  opOn.onchange = () => edit((k) => (k.opacity = opOn.checked ? lastOpacity : null));
  const tintOn = el('input', { type: 'checkbox' });
  let lastTint = { color: '#c9d4e0', amount: 0.5 };
  const color = el('input', { type: 'color' });
  color.oninput = () => edit((k) => {
    k.tint = { color: color.value, amount: k.tint?.amount || lastTint.amount };
    lastTint = { ...k.tint };
  });
  const amount = scrubNumber({ value: 0.5, min: 0, max: 1, step: 0.01, reset: 0.5, label: 'Keypoint tint strength', ...percent,
    onChange: (a) => edit((k) => { k.tint = { color: k.tint?.color ?? lastTint.color, amount: a }; lastTint = { ...k.tint }; }) });
  tintOn.onchange = () => edit((k) => (k.tint = tintOn.checked ? { ...lastTint } : null));

  const opRow = el('div', { className: 'row', title: 'Opacity here, multiplying each splat\'s own' }, el('label', { textContent: 'Amount' }), opacity.el);
  const colorRow = el('div', { className: 'row wide', title: 'The colour splats here are tinted toward' }, el('label', { textContent: 'Colour' }), color);
  const amountRow = el('div', { className: 'row', title: 'How far splats here are tinted toward the colour' }, el('label', { textContent: 'Strength' }), amount.el);
  const card = el('div', { className: 'volume-card' },
    el('div', { className: 'volume-head' }, title, el('span', { className: 'volume-buttons' }, prev, next, del)),
    el('div', { className: 'row', title: 'How far from the camera, as a multiple of its distance to what it orbits (1 is the orbit\'s centre)' }, el('label', { textContent: 'Distance' }), dist.el),
    el('label', { className: 'check', title: 'This keypoint sets the opacity. Off, opacity here blends between the keypoints around it' }, opOn, 'Opacity'),
    opRow,
    el('label', { className: 'check', title: 'This keypoint sets the tint. Off, the tint here blends between the keypoints around it' }, tintOn, 'Tint'),
    colorRow,
    amountRow,
  );

  // The whole gradient.
  const rangeIn = scrubNumber({ value: range, min: 0.5, max: 100, step: 0.1, reset: 3, label: 'Volumetric range', format: (r) => `${+r.toFixed(1)}×`,
    onChange: (r) => { range = Math.max(r, farthest()); sync(); } });
  const BLENDS: [VolumetricBlend, string][] = [['smooth', 'Smooth'], ['linear', 'Linear'], ['step', 'Step']];
  const blendButtons = BLENDS.map(([b, label]) => {
    const button = el('button', { type: 'button', role: 'radio', textContent: label });
    button.onclick = () => { v.blend = b; sync(); commit(); };
    return button;
  });

  const enabled = el('input', { type: 'checkbox', checked: v.enabled });
  enabled.onchange = () => { v.enabled = enabled.checked; sync(); commit(); };
  const rows = el('div', { className: 'volume-body' },
    canvas,
    el('div', { className: 'volume-hint', textContent: 'Click the bar to add a keypoint; drag one off it to remove it.' }),
    card,
    el('div', { className: 'row', title: 'How far the bar reaches, as a multiple of the camera\'s distance to what it orbits. Past the last keypoint nothing changes' }, el('label', { textContent: 'Range' }), rangeIn.el),
    el('div', { className: 'row wide', title: 'How opacity and tint change between keypoints' },
      el('label', { textContent: 'Blend' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Blend' }, ...blendButtons)),
  );
  body.append(
    el('label', { className: 'check', title: 'Splats\' opacity and tint by their distance from the camera: fade out what\'s right in front of the lens, tint the far distance toward a haze' }, enabled, 'Opacity and tint by distance'),
    rows,
  );

  function sync() {
    rows.classList.toggle('inactive', !v.enabled);
    blendButtons.forEach((b, i) => b.setAttribute('aria-checked', String(BLENDS[i][0] === v.blend)));
    rangeIn.set(range);
    const s = sorted();
    card.classList.toggle('inactive', !sel);
    title.textContent = sel ? `Keypoint ${s.indexOf(sel) + 1} of ${s.length}` : 'No keypoint selected';
    del.disabled = !sel || v.keys.length < 2;
    if (sel) {
      dist.set(sel.distance);
      opOn.checked = sel.opacity !== null;
      if (sel.opacity !== null) opacity.set(sel.opacity);
      tintOn.checked = !!sel.tint;
      if (sel.tint) {
        color.value = rgbToHex(hexToRgb(sel.tint.color));
        amount.set(sel.tint.amount);
      }
      opRow.classList.toggle('inactive', sel.opacity === null);
      colorRow.classList.toggle('inactive', !sel.tint);
      amountRow.classList.toggle('inactive', !sel.tint);
    }
    draw();
  }
  sync();
}
