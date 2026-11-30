import { defaultTip, type BrushTip } from '../src';

type Tip = Required<BrushTip>;
type NumKey = { [K in keyof Tip]: Tip[K] extends number ? K : never }[keyof Tip];

/**
 * One brush's own settings, laid out like Photoshop's brush panel:
 * - Shape (Brush Tip Shape): a dial with the tip's ellipse (drag it to turn
 *   the tip, drag the dot on its side to change the width), the angle and
 *   how far it's locked to the screen, width, length and bend;
 * - Jitter (Shape and Color Dynamics): size, angle and colour;
 * - Colour: how much comes from the Gaussian render, a tint, opacity;
 * - Paint: texture inside strokes, bristles, roughness, dryness, relief,
 *   softness, and watercolour wash and rim;
 * - Texture: a pattern over the stroke and how it combines (halftone, AND,
 *   subtract, multiply), like Photoshop's brush Texture.
 * Changes go to `onChange` as they happen, with only what differs from
 * `defaultTip`.
 */
// Folded sections of the brush settings, the same for every brush (and kept between visits).
const GROUPS_KEY = 'sploot.tipGroups';
const closedGroups = new Set<string>((() => {
  try { return JSON.parse(localStorage.getItem(GROUPS_KEY) ?? '[]'); } catch { return []; }
})());

export function tipEditor(start: BrushTip | undefined, onChange: (tip: BrushTip | undefined) => void, opts: { open: boolean; onToggle: (open: boolean) => void }) {
  let t: Tip = { ...defaultTip, ...start };
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag: string, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...kids);
    return e;
  };

  // --- The dial: 80 x 80, the tip's ellipse at 15 px per 1x.
  const C = 40, R = 36;
  const svg = svgEl('svg', { viewBox: '0 0 80 80', class: 'tip-dial' }) as SVGSVGElement;
  svg.append(
    svgEl('circle', { cx: C, cy: C, r: R, class: 'tip-ring' }),
    svgEl('line', { x1: C - R, y1: C, x2: C + R, y2: C, class: 'tip-cross' }),
    svgEl('line', { x1: C, y1: C - R, x2: C, y2: C + R, class: 'tip-cross' }),
  );
  const g = svgEl('g', {});
  const ellipse = svgEl('ellipse', { cx: C, cy: C, class: 'tip-shape' });
  const arrow = svgEl('path', { class: 'tip-arrow' });
  const dot = svgEl('circle', { r: 3.5, class: 'tip-dot' });
  g.append(ellipse, arrow, dot);
  svg.append(g);
  const scale = () => 15 * Math.min(1, 2.2 / Math.max(t.width, t.length));
  const drawDial = () => {
    const s = scale();
    const rx = t.length * s, ry = t.width * s;
    ellipse.setAttribute('rx', String(rx));
    ellipse.setAttribute('ry', String(ry));
    arrow.setAttribute('d', `M${C} ${C}H${C + R - 2}m-6 -4l6 4l-6 4`);
    dot.setAttribute('cx', String(C));
    dot.setAttribute('cy', String(C - ry));
    // SVG's y runs down; the angle is counter-clockwise.
    g.setAttribute('transform', `rotate(${-t.angle} ${C} ${C})`);
  };

  let drag: 'angle' | 'width' | null = null;
  const local = (e: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 80 - C, ((e.clientY - r.top) / r.height) * 80 - C];
  };
  const dragTo = (e: PointerEvent) => {
    const [x, y] = local(e);
    if (drag === 'width') {
      // Distance across the tip, measured perpendicular to its angle.
      const a = (t.angle * Math.PI) / 180;
      const across = Math.abs(-x * Math.sin(a) - y * Math.cos(a));
      set({ width: round(clamp(across / scale(), 0.1, 4), 0.05) });
    } else {
      set({ angle: Math.round((Math.atan2(-y, x) * 180) / Math.PI) });
    }
  };
  svg.addEventListener('pointerdown', (e) => {
    drag = e.target === dot ? 'width' : 'angle';
    svg.setPointerCapture(e.pointerId);
    if (drag === 'angle') dragTo(e);
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => drag && dragTo(e));
  svg.addEventListener('pointerup', () => (drag = null));
  svg.addEventListener('pointercancel', () => (drag = null));

  // --- Fields.
  const angle = el('input', { type: 'number', min: '-180', max: '180', step: '1', className: 'tip-angle' });
  angle.oninput = () => {
    const v = Number(angle.value);
    if (Number.isFinite(v)) set({ angle: ((((v + 180) % 360) + 360) % 360) - 180 }, angle);
  };

  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const sliders: { key: NumKey; input: HTMLInputElement; out: HTMLOutputElement; show: (v: number) => string }[] = [];
  const slider = (key: NumKey, label: string, min: number, max: number, step: number, show: (v: number) => string, title = '') => {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), title: 'Double-click to reset' });
    const out = el('output');
    input.oninput = () => set({ [key]: Number(input.value) }, input);
    input.ondblclick = () => set({ [key]: defaultTip[key] });
    sliders.push({ key, input, out, show });
    return el('div', { className: 'row tip-row', title }, el('label', { textContent: label }), input, out);
  };

  const tint = el('input', { type: 'color', title: 'Tint colour: its hue and saturation, the splat\'s lightness (Photoshop\'s Color blend)' });
  tint.oninput = () => set({ tint: tint.value, tintAmount: t.tintAmount || 1 });
  const amount = el('input', { type: 'range', min: '0', max: '1', step: '0.01', title: 'How much of the tint' });
  const amountOut = el('output');
  amount.oninput = () => set({ tintAmount: Number(amount.value) }, amount);
  const reset = el('button', { type: 'button', className: 'small-button', textContent: 'Reset', title: 'Back to the defaults' });
  reset.onclick = () => set({ ...defaultTip });

  const textureBox = el('input', { type: 'checkbox' });
  textureBox.onchange = () => set({ texture: textureBox.checked });
  // Rows that do nothing without texture.
  const needsTexture: HTMLElement[] = [];
  const tex = (row: HTMLElement) => (needsTexture.push(row), row);

  // A choice of a few, as a row of buttons.
  const choices: (() => void)[] = [];
  // Rows that do nothing without a pattern, or in halftone mode.
  const needsPattern: HTMLElement[] = [];
  const pat = (row: HTMLElement) => (needsPattern.push(row), row);
  let depthRow: HTMLElement;
  const choice = <K extends 'pattern' | 'patternMode' | 'patternFrom'>(key: K, label: string, opts: [Tip[K], string][], title: string) => {
    const bs = opts.map(([v, text]) => {
      const b = el('button', { type: 'button', textContent: text });
      b.onclick = () => set({ [key]: v } as Partial<Tip>);
      return b;
    });
    choices.push(() => bs.forEach((b, i) => b.classList.toggle('on', opts[i][0] === t[key])));
    return el('div', { className: 'row tip-row tip-choice', title }, el('label', { textContent: label }), el('div', { className: 'seg' }, ...bs));
  };

  const head = (text: string) => el('div', { className: 'tip-head', textContent: text });
  const hint = el('span', { className: 'hint' });
  const summary = el('summary', {}, 'Brush settings', hint);
  const d = el('details', { className: 'brush-tip', open: opts.open }, summary,
    head('Shape'),
    el('div', { className: 'tip-top' }, svg,
      el('div', { className: 'tip-fields' },
        el('div', { className: 'tip-field' }, el('label', { textContent: 'Angle' }), angle, el('span', { textContent: '°' })),
        reset)),
    slider('angleLock', 'Lock angle', 0, 1, 0.01, pct, 'How far strokes are locked to the angle on screen. 0%: the angle turns each stroke from its splat\'s own direction (Photoshop\'s angle control set to Direction). 100%: every stroke lies at the angle on screen, like hatching. In between, each turns that share of the way'),
    slider('width', 'Width', 0.1, 4, 0.05, pct, 'Of the width the splat projects to'),
    slider('length', 'Length', 0.1, 4, 0.05, pct, 'Of the length the splat projects to'),
    slider('bend', 'Bend', 0, 1, 0.01, pct, 'How much strokes curve'),
    head('Jitter'),
    slider('sizeJitter', 'Size', 0, 2, 0.05, pct, 'Random size per stroke'),
    slider('angleJitter', 'Angle', 0, 180, 1, (v) => `±${v}°`, 'Random rotation per stroke'),
    slider('colorJitter', 'Colour', 0, 1, 0.01, pct, 'Random hue, saturation and brightness per stroke, and unmixed streaks within one'),
    head('Colour'),
    slider('sampleColor', 'From Gaussians', 0, 1, 0.01, pct, 'How much each stroke takes the colour the Gaussian render has there, instead of its splat\'s own: evens out blotches'),
    el('div', { className: 'row tip-row' }, el('label', { textContent: 'Tint' }), el('div', { className: 'tip-tint' }, tint, amount), amountOut),
    slider('opacity', 'Opacity', 0, 2, 0.01, pct, 'Multiplier on the splat\'s opacity'),
    slider('opacityGamma', 'Opacity curve', 0.2, 2, 0.01, (v) => v.toFixed(2), 'Below 1 makes faint splats more solid'),
    head('Paint'),
    el('label', { className: 'check tip-check', title: 'Bristles, dry brush and relief inside oil strokes, blooms and rims in watercolour, paper tooth in pencil. Off paints solid strokes, which stay steady while the camera moves; the dimmed sliders need it.' },
      textureBox, 'Detail inside strokes'),
    tex(slider('bristles', 'Bristles', 0, 1, 0.01, pct, 'Visibility of bristle streaks')),
    tex(slider('bristleDensity', 'Bristle density', 0.05, 1.5, 0.01, (v) => v.toFixed(2), 'Bristles per px of stroke width')),
    slider('roughness', 'Roughness', 0, 1, 0.01, pct, 'Ragged edges and ends'),
    tex(slider('dryness', 'Dryness', 0, 1, 0.01, pct, 'Paint running out toward the end of the stroke')),
    tex(slider('impasto', 'Impasto', 0, 1, 0.01, pct, 'Paint relief: streak and ridge shading')),
    slider('softness', 'Softness', 0, 1, 0.01, pct, 'Edge feather'),
    tex(slider('wash', 'Wash', 0, 1, 0.01, pct, 'Watercolour wash opacity')),
    tex(slider('rim', 'Rim', 0, 1, 0.01, pct, 'Darkness of the pigment pooled at a watercolour splotch\'s edge')),
    head('Texture'),
    choice('pattern', 'Pattern', [['none', 'None'], ['dots', 'Dots'], ['squares', 'Squares'], ['lines', 'Lines']],
      'A pattern over the stroke, like Photoshop\'s brush Texture'),
    pat(choice('patternMode', 'Mode', [['halftone', 'Halftone'], ['and', 'AND'], ['subtract', 'Subtract'], ['multiply', 'Multiply']],
      'Halftone: solid wherever the stroke\'s opacity beats the pattern, so its marks grow with opacity. AND: only on the pattern\'s marks. Subtract: everywhere but on them. Multiply: the pattern fades the stroke')),
    pat(slider('patternScale', 'Scale', 0.05, 0.5, 0.01, pct, 'The pattern\'s pitch, of the stroke\'s width: bigger strokes get bigger marks. Strokes too small for a few cells use its average (in halftone, show whole or not at all)')),
    pat(slider('patternAngle', 'Angle', 0, 90, 1, (v) => `${v}°`, 'The pattern\'s angle, counter-clockwise')),
    pat(choice('patternFrom', 'Angle from', [['stroke', 'Stroke'], ['screen', 'Screen']],
      'Stroke: the pattern turns with each stroke. Screen: it runs the same way across the whole picture, like a print (it still moves with its stroke)')),
    pat(depthRow = slider('patternDepth', 'Depth', 0, 1, 0.01, pct, 'AND and Subtract: how much of each cell the marks cover. Multiply: how strong')));
  d.addEventListener('toggle', (e) => { if (e.target === d) opts.onToggle(d.open); });
  // Each heading and the rows under it fold into a section of its own.
  for (const h of [...d.querySelectorAll<HTMLElement>(':scope > .tip-head')]) {
    const name = h.textContent ?? '';
    const g = el('details', { className: 'tip-group', open: !closedGroups.has(name) }, el('summary', { className: 'tip-head', textContent: name }));
    h.replaceWith(g);
    while (g.nextSibling && !(g.nextSibling as HTMLElement).classList?.contains('tip-head')) g.append(g.nextSibling);
    g.addEventListener('toggle', () => {
      if (g.open) closedGroups.delete(name);
      else closedGroups.add(name);
      try { localStorage.setItem(GROUPS_KEY, JSON.stringify([...closedGroups])); } catch { /* private mode */ }
    });
  }

  function refresh(skip?: HTMLElement) {
    drawDial();
    if (skip !== angle) angle.value = String(t.angle);
    for (const s of sliders) {
      if (skip !== s.input) s.input.value = String(t[s.key]);
      s.out.textContent = s.show(t[s.key]);
    }
    tint.value = t.tint;
    textureBox.checked = t.texture;
    for (const c of choices) c();
    for (const r of needsTexture) r.classList.toggle('inactive', !t.texture);
    for (const r of needsPattern) r.classList.toggle('inactive', t.pattern === 'none');
    if (t.pattern !== 'none' && t.patternMode === 'halftone') depthRow.classList.add('inactive');
    if (skip !== amount) amount.value = String(t.tintAmount);
    amountOut.textContent = pct(t.tintAmount);
    // What differs from the defaults, for the folded summary.
    const bits = [];
    if (t.width !== 1 || t.length !== 1) bits.push(`${pct(t.width)} × ${pct(t.length)}`);
    if (t.angle || t.angleLock) bits.push(`${t.angle}°${t.angleLock ? ` ${pct(t.angleLock)} locked` : ''}`);
    if (t.tintAmount > 0) bits.push('tinted');
    if (t.texture) bits.push('textured');
    if (t.pattern !== 'none') bits.push(`${t.pattern} ${t.patternMode}`);
    const shown = new Set<keyof Tip>(['width', 'length', 'angle', 'angleLock', 'tint', 'tintAmount', 'texture', 'pattern', 'patternMode']);
    const other = (Object.keys(defaultTip) as (keyof Tip)[]).filter((k) => !shown.has(k) && t[k] !== defaultTip[k]).length;
    if (other) bits.push(`${other} more`);
    hint.textContent = bits.join(' · ');
  }
  function set(p: Partial<Tip>, skip?: HTMLElement) {
    t = { ...t, ...p };
    refresh(skip);
    onChange(compact(t));
  }
  refresh();
  return d;
}

/** Only what differs from `defaultTip` (undefined if nothing does). */
function compact(t: Tip): BrushTip | undefined {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(defaultTip) as (keyof Tip)[]) {
    if (k === 'tint') continue;
    if (t[k] !== defaultTip[k]) out[k] = t[k];
  }
  if (t.tintAmount > 0) out.tint = t.tint;
  return Object.keys(out).length ? (out as BrushTip) : undefined;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const round = (v: number, step: number) => Math.round(v / step) * step;
