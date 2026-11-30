import type { BrushTip } from '../src';

/**
 * A brush tip editor in the manner of Photoshop's Brush Tip Shape panel: a
 * dial with the tip's ellipse (drag it to turn the tip, drag the dot on its
 * side to change the width), the angle and what it is measured from, width
 * and length scales, and a tint. Changes go to `onChange` as they happen.
 */
export function tipEditor(start: BrushTip | undefined, onChange: (tip: BrushTip | undefined) => void, opts: { open: boolean; onToggle: (open: boolean) => void }) {
  let t: Required<BrushTip> = {
    width: 1, length: 1, angle: 0, angleFrom: 'splat', tint: '#3a3d45', tintAmount: 0,
    ...start,
  };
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
      set({ width: round(clamp(across / scale(), 0.1, 3), 0.05) });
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
  const from = (['splat', 'screen'] as const).map((f) => {
    const b = el('button', { type: 'button', textContent: f === 'splat' ? 'Splat' : 'Screen' });
    b.title = f === 'splat'
      ? 'Turn each stroke by the angle from its splat\'s own direction'
      : 'Lay every stroke at the angle on screen';
    b.onclick = () => set({ angleFrom: f });
    return b;
  });
  const slider = (key: 'width' | 'length', label: string) => {
    const input = el('input', { type: 'range', min: '0.1', max: '3', step: '0.05' });
    const out = el('output');
    input.oninput = () => set({ [key]: Number(input.value) }, input);
    return { input, out, row: el('div', { className: 'row tip-row' }, el('label', { textContent: label }), input, out) };
  };
  const width = slider('width', 'Width');
  const length = slider('length', 'Length');
  const tint = el('input', { type: 'color', title: 'Tint colour: its hue and saturation, the splat\'s lightness (Photoshop\'s Color blend)' });
  tint.oninput = () => set({ tint: tint.value, tintAmount: t.tintAmount || 1 });
  const amount = el('input', { type: 'range', min: '0', max: '1', step: '0.01', title: 'How much of the tint' });
  const amountOut = el('output');
  amount.oninput = () => set({ tintAmount: Number(amount.value) }, amount);
  const reset = el('button', { type: 'button', className: 'small-button', textContent: 'Reset', title: 'Back to the plain tip' });
  reset.onclick = () => set({ width: 1, length: 1, angle: 0, angleFrom: 'splat', tintAmount: 0 });

  const hint = el('span', { className: 'hint' });
  const summary = el('summary', {}, 'Brush tip', hint);
  const d = el('details', { className: 'brush-tip', open: opts.open }, summary,
    el('div', { className: 'tip-top' }, svg,
      el('div', { className: 'tip-fields' },
        el('div', { className: 'tip-field' }, el('label', { textContent: 'Angle' }), angle, el('span', { textContent: '°' })),
        el('div', { className: 'seg' }, ...from),
        reset)),
    width.row, length.row,
    el('div', { className: 'row tip-row' }, el('label', { textContent: 'Tint' }), el('div', { className: 'tip-tint' }, tint, amount), amountOut));
  d.addEventListener('toggle', () => opts.onToggle(d.open));

  const fmtPct = (v: number) => `${Math.round(v * 100)}%`;
  function refresh(skip?: HTMLElement) {
    drawDial();
    if (skip !== angle) angle.value = String(t.angle);
    from.forEach((b, i) => b.classList.toggle('on', (i === 0 ? 'splat' : 'screen') === t.angleFrom));
    for (const [s, v] of [[width, t.width], [length, t.length]] as const) {
      if (skip !== s.input) s.input.value = String(v);
      s.out.textContent = fmtPct(v);
    }
    tint.value = t.tint;
    if (skip !== amount) amount.value = String(t.tintAmount);
    amountOut.textContent = t.tintAmount.toFixed(2);
    const bits = [];
    if (t.width !== 1 || t.length !== 1) bits.push(`${fmtPct(t.width)} × ${fmtPct(t.length)}`);
    if (t.angle || t.angleFrom === 'screen') bits.push(`${t.angle}°${t.angleFrom === 'screen' ? ' on screen' : ''}`);
    if (t.tintAmount > 0) bits.push('tinted');
    hint.textContent = bits.join(' · ');
  }
  function set(p: Partial<BrushTip>, skip?: HTMLElement) {
    t = { ...t, ...p };
    refresh(skip);
    onChange(compact(t));
  }
  refresh();
  return d;
}

/** Only what differs from the plain tip (undefined if nothing does). */
function compact(t: Required<BrushTip>): BrushTip | undefined {
  const out: BrushTip = {};
  if (t.width !== 1) out.width = t.width;
  if (t.length !== 1) out.length = t.length;
  if (t.angle !== 0) out.angle = t.angle;
  if (t.angleFrom !== 'splat') out.angleFrom = t.angleFrom;
  if (t.tintAmount > 0) { out.tint = t.tint; out.tintAmount = t.tintAmount; }
  return Object.keys(out).length ? out : undefined;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const round = (v: number, step: number) => Math.round(v / step) * step;
