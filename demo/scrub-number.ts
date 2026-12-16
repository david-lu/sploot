/**
 * A number to drag, as in After Effects (and spark's ScrubNumber): press on it
 * and drag up or down to change it, or click it to type. Shift goes ten times
 * as far, Ctrl or Cmd a tenth; ↑ ↓ step it (Shift: ten steps). Enter or
 * leaving the field keeps what was typed, Escape drops it, and Escape during a
 * drag puts the number back. Alt-click goes back to `reset`, if it has one.
 */
export interface ScrubOptions {
  value: number;
  min?: number;
  max?: number;
  /** Step size for keys, dragging and (unless `snap` is off) typing. Sliders count steps from min. */
  step?: number;
  snap?: boolean;
  /** Steps a pixel of dragging moves. Otherwise any range is crossed in about a thousand pixels. */
  speed?: number;
  /** Also slide horizontally through the full range over one field width. Requires finite bounds. */
  slider?: boolean;
  format?: (v: number) => string;
  /** The value typed text stands for. */
  parse?: (text: string) => number | undefined;
  /** The value Alt-click goes back to. */
  reset?: number;
  /** false: `onChange` only when a drag ends (for changes that are slow to show). The number itself always follows it. */
  live?: boolean;
  label?: string;
  title?: string;
  onChange: (v: number) => void;
}

const tidy = (v: number) => Number(v.toFixed(6));
export const plainFormat = (v: number) => String(Number(v.toFixed(4)));
/** A number, with its unit or without. */
export const plainParse = (text: string) => (/^\s*[+-]?(\d+\.?\d*|\.\d+)\s*[a-z%°×]*\s*$/i.test(text) ? parseFloat(text) : undefined);
/** 0-1 shown as a percentage. */
export const percent = { format: (v: number) => `${Math.round(v * 100)}%`, parse: (t: string) => { const v = plainParse(t); return v === undefined ? v : v / 100; } };

export function scrubNumber(o: ScrubOptions) {
  let min = o.min ?? -Infinity, max = o.max ?? Infinity;
  const step = o.step ?? 1;
  const format = o.format ?? plainFormat, parse = o.parse ?? plainParse;
  const live = o.live ?? true, snap = o.snap ?? true;
  const span = () => (max - min) / step;
  const slider = o.slider && Number.isFinite(span()) && span() > 0;
  const perPixel = () => o.speed ?? (Number.isFinite(span()) ? Math.max(1, Math.min(24, Math.round(span() / 1200))) : 1);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const snapped = (v: number) => {
    const origin = slider ? min : 0;
    return tidy(clamp(tidy(origin + Math.round(tidy((v - origin) / step)) * step)));
  };

  let value = o.value;
  let editing = false;
  let drag: {
    pointer: number; x: number; y: number; axis?: 'x' | 'y'; horizontalSpeed: number;
    from: number; at: number; value: number;
  } | null = null;

  const input = document.createElement('input');
  Object.assign(input, { type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, className: 'scrub' });
  input.setAttribute('role', 'spinbutton');
  if (o.label) input.setAttribute('aria-label', o.label);
  if (slider) input.classList.add('number-slider');
  const direction = slider ? 'horizontally or vertically' : 'up or down';
  const fineKey = navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl';
  input.title = o.title ?? `Drag ${direction} or click to type. Hold Shift to go faster or ${fineKey} for finer control.${o.reset !== undefined ? ' Alt-click to reset.' : ''}`;

  const show = (v: number) => {
    input.value = format(v);
    input.setAttribute('aria-valuenow', String(v));
    if (slider) {
      input.setAttribute('aria-valuetext', input.value);
      const fill = max > min ? (clamp(v) - min) / (max - min) : 0;
      input.style.setProperty('--scrub-fill', `${100 * fill}%`);
    }
  };
  const setEditing = (on: boolean) => {
    editing = on;
    input.toggleAttribute('data-editing', on);
  };
  const commit = (next: number, typed = false) => {
    const held = typed && !snap ? tidy(clamp(next)) : snapped(next);
    show(held);
    if (held === value) return;
    value = held;
    o.onChange(held);
  };
  const stop = () => {
    const d = drag;
    if (!d) return null;
    drag = null;
    input.removeAttribute('data-dragging');
    if (input.hasPointerCapture(d.pointer)) input.releasePointerCapture(d.pointer);
    return d;
  };
  /** Ends a drag where it began. */
  const cancel = () => {
    const d = stop();
    if (!d?.axis) return;
    show(d.from);
    if (live && value !== d.from) {
      value = d.from;
      o.onChange(d.from);
    }
  };
  const finish = (save: boolean) => {
    if (!editing) return;
    // Focusing a rounded display value must preserve the preset's full precision.
    const typed = save && input.value !== format(value) ? parse(input.value) : undefined;
    setEditing(false);
    if (typed !== undefined && Number.isFinite(typed)) commit(typed, true);
    else show(value);
  };

  input.addEventListener('pointerdown', (e) => {
    // Once it's being typed in, the pointer places the caret as in any other field.
    if (e.button !== 0 || editing) return;
    e.preventDefault();
    if (e.altKey && o.reset !== undefined) {
      commit(o.reset);
      return;
    }
    input.focus({ preventScroll: true });
    input.setPointerCapture(e.pointerId);
    const horizontalSpeed = slider ? span() / Math.max(1, input.clientWidth) : 0;
    drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, horizontalSpeed, from: value, at: value, value };
    input.setAttribute('data-dragging', '');
  });
  input.addEventListener('pointermove', (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const dx = slider ? e.clientX - d.x : 0, dy = d.y - e.clientY;
    if (!d.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
      // Lock the first deliberate motion so a diagonal drag never switches scale.
      d.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    const steps = d.axis === 'x' ? dx * d.horizontalSpeed : dy * perPixel();
    d.at = clamp(d.at + steps * step * (e.shiftKey ? 10 : e.ctrlKey || e.metaKey ? 0.1 : 1));
    d.x = e.clientX;
    d.y = e.clientY;
    const next = snapped(d.at);
    if (next === d.value) return;
    d.value = next;
    show(next);
    if (live) {
      value = next;
      o.onChange(next);
    }
  });
  input.addEventListener('pointerup', () => {
    const d = stop();
    if (!d) return;
    if (!d.axis) {
      setEditing(true);
      input.select();
    } else if (!live && d.value !== value) {
      value = d.value;
      o.onChange(d.value);
    }
  });
  input.addEventListener('pointercancel', cancel);
  input.addEventListener('lostpointercapture', () => drag && cancel());
  input.addEventListener('input', () => setEditing(true));
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (drag) cancel();
      else if (editing) finish(false);
      else return;
    } else if (e.key === 'Enter') {
      finish(true);
      input.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown'
        || (slider && !editing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
      if (drag) return;
      const from = editing ? parse(input.value) ?? value : value;
      setEditing(false);
      commit(from + (e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1) * step);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  const showBounds = () => {
    if (Number.isFinite(min)) input.setAttribute('aria-valuemin', String(min));
    if (Number.isFinite(max)) input.setAttribute('aria-valuemax', String(max));
  };
  showBounds();
  show(value);

  return {
    el: input,
    get value() { return value; },
    /** A selected point or another slider may change the valid range as well as the value. */
    set(v: number, lower = min, upper = max) {
      if (drag || editing) return;
      if (lower !== min || upper !== max) {
        min = lower;
        max = upper;
        showBounds();
      }
      value = v;
      show(v);
    },
  };
}
export type ScrubNumber = ReturnType<typeof scrubNumber>;
