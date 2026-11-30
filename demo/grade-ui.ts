import {
  defaultGrade,
  gradePresets,
  hueRanges,
  sampleCurve,
  type ColorGrade,
  type CurvePoint,
  type HueRange,
  type SplootViewer,
  type ToneBalance,
} from '../src';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];
type Section = (title: string, openByDefault: boolean, brush: boolean) => HTMLElement;

/**
 * Photo-editor style grading controls: basic adjustments and presets,
 * curves (with a draggable spline editor), levels, colour balance and
 * hue/saturation per colour range. Returns a function that refreshes the
 * controls from `viewer.grade`.
 */
export function buildGradeUI(viewer: SplootViewer, section: Section, el: El) {
  // The UI edits a local copy; changes are pushed to the viewer at most once per frame.
  let g: ColorGrade = structuredClone(viewer.grade);
  let queued = false;
  const commit = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      viewer.setGrade(structuredClone(g));
    });
  };
  const syncers: (() => void)[] = [];
  const sync = () => {
    g = structuredClone(viewer.grade);
    for (const s of syncers) s();
  };

  const fmt = (n: number) => (Math.abs(n) >= 10 ? n.toFixed(0) : n.toFixed(2));
  const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, title = '') => {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    const out = el('output');
    input.oninput = () => {
      set(Number(input.value));
      out.textContent = fmt(Number(input.value));
      commit();
    };
    input.ondblclick = () => {
      // Double-click a slider to reset it to its neutral value.
      const neutral = min < 0 ? 0 : label === 'Gamma' ? 1 : label.endsWith('white') ? 1 : 0;
      set(neutral);
      sync2();
      commit();
    };
    const sync2 = () => {
      input.value = String(get());
      out.textContent = fmt(get());
    };
    syncers.push(sync2);
    return el('div', { className: 'row', title }, el('label', { textContent: label }), input, out);
  };
  const segmented = <T extends string>(options: [T, string][], value: T, onChange: (v: T) => void) => {
    const box = el('div', { className: 'segmented small' });
    const buttons = options.map(([v, label]) => {
      const b = el('button', { type: 'button', textContent: label });
      b.setAttribute('role', 'radio');
      b.onclick = () => {
        for (const x of buttons) x.setAttribute('aria-checked', String(x === b));
        onChange(v);
      };
      b.setAttribute('aria-checked', String(v === value));
      return b;
    });
    box.append(...buttons);
    return box;
  };

  // ---------- Grade: presets and basic adjustments ----------
  const basic = section('Colour grade', false, false);
  const preset = el('select');
  for (const name of Object.keys(gradePresets)) preset.append(el('option', { value: name, textContent: name }));
  preset.onchange = () => {
    viewer.setGrade(preset.value);
    sync();
  };
  const reset = el('button', { type: 'button', className: 'small-button', textContent: 'Reset all' });
  reset.onclick = () => {
    viewer.setGrade(null);
    preset.value = 'none';
    sync();
  };
  basic.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Preset' }), el('div', { className: 'inline' }, preset, reset)),
    slider('Exposure', -2, 2, 0.01, () => g.exposure, (v) => (g.exposure = v)),
    slider('Contrast', -1, 1, 0.01, () => g.contrast, (v) => (g.contrast = v)),
    slider('Temperature', -1, 1, 0.01, () => g.temperature, (v) => (g.temperature = v), 'Cool ↔ warm'),
    slider('Tint', -1, 1, 0.01, () => g.tint, (v) => (g.tint = v), 'Green ↔ magenta'),
    slider('Vibrance', -1, 1, 0.01, () => g.vibrance, (v) => (g.vibrance = v), 'Boosts muted colours more than saturated ones'),
    slider('Saturation', -1, 1, 0.01, () => g.hsl.master.saturation, (v) => (g.hsl.master.saturation = v)),
    el('p', { className: 'tip', textContent: 'Grades the whole picture, in both splat and sploot mode. Double-click a slider to reset it.' }),
  );

  // ---------- Curves ----------
  const curvesBody = section('Curves', false, false);
  type Ch = 'rgb' | 'r' | 'g' | 'b';
  let ch: Ch = 'rgb';
  const colors: Record<Ch, string> = { rgb: '#2b2620', r: '#d0412e', g: '#3d9a4a', b: '#3b6fd1' };
  const SIZE = 244;
  const canvas = el('canvas', { className: 'curve' });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.height = SIZE * dpr;
  canvas.style.width = canvas.style.height = SIZE + 'px';
  const ctx = canvas.getContext('2d')!;
  const PAD = 8; // inner margin so end points can be grabbed
  const toPx = (p: CurvePoint) => [PAD + p[0] * (SIZE - 2 * PAD), SIZE - PAD - p[1] * (SIZE - 2 * PAD)];
  const fromEvent = (e: PointerEvent | MouseEvent): CurvePoint => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) - PAD) / (SIZE - 2 * PAD), (SIZE - PAD - (e.clientY - r.top)) / (SIZE - 2 * PAD)];
  };

  const draw = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#fff';
    ctx.fillRect(PAD, PAD, SIZE - 2 * PAD, SIZE - 2 * PAD);
    ctx.strokeStyle = '#0000001a';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const t = PAD + (i / 4) * (SIZE - 2 * PAD);
      ctx.beginPath(); ctx.moveTo(t, PAD); ctx.lineTo(t, SIZE - PAD); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(PAD, t); ctx.lineTo(SIZE - PAD, t); ctx.stroke();
    }
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(...(toPx([0, 0]) as [number, number])); ctx.lineTo(...(toPx([1, 1]) as [number, number])); ctx.stroke();
    ctx.setLineDash([]);
    const order: Ch[] = (['rgb', 'r', 'g', 'b'] as Ch[]).filter((c) => c !== ch).concat(ch);
    for (const c of order) {
      const pts = g.curves[c];
      const identity = pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1;
      if (c !== ch && identity) continue;
      const samples = sampleCurve(pts, 200);
      ctx.strokeStyle = colors[c];
      ctx.globalAlpha = c === ch ? 1 : 0.35;
      ctx.lineWidth = c === ch ? 2 : 1.5;
      ctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const [x, y] = toPx([i / (samples.length - 1), samples[i]]);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const p of g.curves[ch]) {
      const [x, y] = toPx(p);
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = colors[ch];
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
  };

  const nearest = (q: CurvePoint) => {
    const [qx, qy] = toPx(q);
    let best = -1, bd = 100; // within 10 px
    g.curves[ch].forEach((p, i) => {
      const [x, y] = toPx(p);
      const d = (x - qx) ** 2 + (y - qy) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  let drag = -1;
  canvas.onpointerdown = (e) => {
    const q = fromEvent(e);
    const pts = g.curves[ch];
    drag = nearest(q);
    if (drag < 0) {
      const x = Math.min(1, Math.max(0, q[0])), y = Math.min(1, Math.max(0, q[1]));
      pts.push([x, y]);
      pts.sort((a, b) => a[0] - b[0]);
      drag = pts.findIndex((p) => p[0] === x && p[1] === y);
      commit();
    }
    canvas.setPointerCapture(e.pointerId);
    draw();
  };
  canvas.onpointermove = (e) => {
    const q = fromEvent(e);
    canvas.style.cursor = drag >= 0 || nearest(q) >= 0 ? 'grab' : 'crosshair';
    if (drag < 0) return;
    const pts = g.curves[ch];
    const end = drag === 0 || drag === pts.length - 1;
    // Drag an inner point well off the graph to remove it.
    if (!end && pts.length > 2 && (q[1] < -0.12 || q[1] > 1.12 || q[0] < -0.12 || q[0] > 1.12)) {
      pts.splice(drag, 1);
      drag = -1;
    } else {
      const lo = drag > 0 ? pts[drag - 1][0] + 0.01 : 0;
      const hi = drag < pts.length - 1 ? pts[drag + 1][0] - 0.01 : 1;
      pts[drag] = [Math.min(hi, Math.max(lo, q[0])), Math.min(1, Math.max(0, q[1]))];
    }
    draw();
    commit();
  };
  canvas.onpointerup = () => (drag = -1);
  canvas.ondblclick = (e) => {
    const pts = g.curves[ch];
    const i = nearest(fromEvent(e));
    if (i > 0 && i < pts.length - 1) {
      pts.splice(i, 1);
      draw();
      commit();
    }
  };
  const resetCurve = el('button', { type: 'button', className: 'small-button', textContent: 'Reset curve' });
  resetCurve.onclick = () => {
    g.curves[ch] = [[0, 0], [1, 1]];
    draw();
    commit();
  };
  curvesBody.append(
    segmented<Ch>([['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], ch, (v) => { ch = v; draw(); }),
    el('div', { className: 'curve-wrap' }, canvas),
    el('div', { className: 'inline spread' },
      el('span', { className: 'tip', textContent: 'Click to add · drag off or double-click to remove' }), resetCurve),
  );
  syncers.push(draw);

  // ---------- Levels ----------
  const levels = section('Levels', false, false);
  levels.append(
    slider('Input black', 0, 1, 0.005, () => g.levels.inBlack, (v) => (g.levels.inBlack = Math.min(v, g.levels.inWhite - 0.01))),
    slider('Gamma', 0.1, 3, 0.01, () => g.levels.gamma, (v) => (g.levels.gamma = v), 'Midtones: above 1 brightens, below 1 darkens'),
    slider('Input white', 0, 1, 0.005, () => g.levels.inWhite, (v) => (g.levels.inWhite = Math.max(v, g.levels.inBlack + 0.01))),
    slider('Output black', 0, 1, 0.005, () => g.levels.outBlack, (v) => (g.levels.outBlack = v)),
    slider('Output white', 0, 1, 0.005, () => g.levels.outWhite, (v) => (g.levels.outWhite = v)),
  );

  // ---------- Colour balance ----------
  const balance = section('Colour balance', false, false);
  type Tone = 'shadows' | 'midtones' | 'highlights';
  let tone: Tone = 'midtones';
  const tb = () => g.balance[tone];
  const balanceSliders = (['cyanRed', 'magentaGreen', 'yellowBlue'] as (keyof ToneBalance)[]).map((k) =>
    slider({ cyanRed: 'Cyan ↔ Red', magentaGreen: 'Magenta ↔ Green', yellowBlue: 'Yellow ↔ Blue' }[k], -1, 1, 0.01, () => tb()[k], (v) => (tb()[k] = v)));
  const preserve = el('input', { type: 'checkbox' });
  preserve.onchange = () => { g.balance.preserveLuminosity = preserve.checked; commit(); };
  syncers.push(() => (preserve.checked = g.balance.preserveLuminosity));
  balance.append(
    segmented<Tone>([['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']], tone, (v) => { tone = v; for (const s of syncers) s(); }),
    ...balanceSliders,
    el('label', { className: 'check' }, preserve, 'Preserve luminosity'),
  );

  // ---------- Hue / saturation ----------
  const hsl = section('Hue / saturation', false, false);
  let range: HueRange = 'master';
  const rangeSel = el('select');
  for (const r of hueRanges) rangeSel.append(el('option', { value: r, textContent: r === 'master' ? 'All colours' : r[0].toUpperCase() + r.slice(1) }));
  rangeSel.onchange = () => { range = rangeSel.value as HueRange; for (const s of syncers) s(); };
  hsl.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Colours' }), rangeSel),
    slider('Hue', -180, 180, 1, () => g.hsl[range].hue, (v) => (g.hsl[range].hue = v)),
    slider('Saturation', -1, 1, 0.01, () => g.hsl[range].saturation, (v) => (g.hsl[range].saturation = v)),
    slider('Lightness', -1, 1, 0.01, () => g.hsl[range].lightness, (v) => (g.hsl[range].lightness = v)),
  );

  sync();
  return sync;
}

export { defaultGrade };
