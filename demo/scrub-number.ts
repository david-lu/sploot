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
  /** How far an arrow key moves. Dragging, and typing unless `snap` is off, land on a multiple of it. */
  step?: number;
  snap?: boolean;
  /** Steps a pixel of dragging moves. Otherwise any range is crossed in about a thousand pixels. */
  speed?: number;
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
  const min = o.min ?? -Infinity, max = o.max ?? Infinity, step = o.step ?? 1;
  const format = o.format ?? plainFormat, parse = o.parse ?? plainParse;
  const live = o.live ?? true, snap = o.snap ?? true;
  const span = (max - min) / step;
  const perPixel = o.speed ?? (Number.isFinite(span) ? Math.max(1, Math.min(24, Math.round(span / 1200))) : 1);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const snapped = (v: number) => tidy(clamp(tidy(Math.round(tidy(v / step)) * step)));

  let value = o.value;
  let editing = false;
  let drag: { pointer: number; startY: number; y: number; from: number; at: number; value: number; moved: boolean } | null = null;

  const input = document.createElement('input');
  Object.assign(input, { type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false, className: 'scrub' });
  input.setAttribute('role', 'spinbutton');
  if (o.label) input.setAttribute('aria-label', o.label);
  input.title = o.title ?? `Drag up or down to change (Shift: faster, ${navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl'}: finer), or click to type${o.reset !== undefined ? '. Alt-click to reset' : ''}`;

  const show = (v: number) => {
    input.value = format(v);
    input.setAttribute('aria-valuenow', String(v));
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
    if (!d?.moved) return;
    show(d.from);
    if (live && value !== d.from) {
      value = d.from;
      o.onChange(d.from);
    }
  };
  const finish = (save: boolean) => {
    if (!editing) return;
    const typed = save ? parse(input.value) : undefined;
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
    drag = { pointer: e.pointerId, startY: e.clientY, y: e.clientY, from: value, at: value, value, moved: false };
    input.setAttribute('data-dragging', '');
  });
  input.addEventListener('pointermove', (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.moved && Math.abs(e.clientY - d.startY) < 3) return;
    d.at = clamp(d.at + (d.y - e.clientY) * perPixel * step * (e.shiftKey ? 10 : e.ctrlKey || e.metaKey ? 0.1 : 1));
    d.y = e.clientY;
    d.moved = true;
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
    if (!d.moved) {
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
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (drag) return;
      const from = editing ? parse(input.value) ?? value : value;
      setEditing(false);
      commit(from + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1) * step);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  if (Number.isFinite(min)) input.setAttribute('aria-valuemin', String(min));
  if (Number.isFinite(max)) input.setAttribute('aria-valuemax', String(max));
  show(value);

  return {
    el: input,
    get value() { return value; },
    /** Show a value from elsewhere (not while it's being dragged or typed in). */
    set(v: number) {
      if (drag || editing) return;
      value = v;
      show(v);
    },
  };
}
export type ScrubNumber = ReturnType<typeof scrubNumber>;
