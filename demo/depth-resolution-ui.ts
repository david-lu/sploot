import {
  DEFAULT_RESOLUTION_BLEND, MAX_RESOLUTION_KEYS, defaultDepthResolution,
  normalizeDepthResolution, resolutionBands, resolutionTransitions,
  type DepthResolutionKey, type DepthResolutionOptions, type SplootViewer,
} from '../src';
import { percent, scrubNumber } from './scrub-number';
import { withHelpButton as help } from './popup';
import type { el as element } from './visual-panel';

const storage = 'sploot-depth-resolution';
const scales = [1, 0.75, 0.5, 0.25];
const pct = (v: number) => Math.round(v * 100) + '%';
const round = (v: number) => Math.round(v * 100) / 100;
const title = 'Splat resolution by depth';

export function buildDepthResolutionUI(viewer: SplootViewer, body: HTMLElement, el: typeof element) {
  let state = normalizeDepthResolution({});
  try {
    const saved = JSON.parse(localStorage.getItem(storage) ?? 'null');
    if (saved) state = normalizeDepthResolution(saved);
  } catch { /* private mode */ }
  let selected = state.keys[0];
  let range = Math.max(12, ...state.keys.map(k => k.depth * 1.25));
  const sorted = () => [...state.keys].sort((a, b) => a.depth - b.depth);
  const on = el('input', { type: 'checkbox' });
  const bar = el('div', { className: 'depth-bar' });
  const strip = el('div', { className: 'depth-strip' });
  const tabs = el('div', { className: 'depth-tabs' });
  bar.append(strip, tabs);
  const hint = el('div', { className: 'volume-hint' });
  const pixels = el('div', { className: 'hint-line' });
  const note = el('div', { className: 'hint-line' });
  const heading = el('span', { className: 'volume-title' });
  const button = (textContent: string, title: string, onclick: () => void) =>
    el('button', { type: 'button', className: 'small-button', title, textContent, onclick });
  const add = button('+ Add', 'Add a depth point', () => {
    const ends = [0, ...sorted().map(k => k.depth), range];
    let best = 0;
    for (let i = 1; i < ends.length - 1; i++)
      if (ends[i + 1] - ends[i] > ends[best + 1] - ends[best]) best = i;
    insert((ends[best] + ends[best + 1]) / 2);
  });
  const remove = button('Remove', 'Remove the selected point', () => {
    const i = sorted().indexOf(selected);
    state.keys = state.keys.filter(k => k !== selected);
    selected = sorted()[Math.max(i - 1, 0)];
    commit();
  });
  const reset = button('Reset', 'Restore half resolution beyond 4 units', () => {
    range = 12;
    set({ keys: defaultDepthResolution.keys });
  });
  const depth = scrubNumber({ value: 4, min: 0, step: 0.01, label: 'Point depth', onChange: move });
  const blend = scrubNumber({
    value: DEFAULT_RESOLUTION_BLEND, min: 0, max: 1, step: 0.01, reset: DEFAULT_RESOLUTION_BLEND,
    slider: true, ...percent, label: 'Blend width',
    onChange: v => { selected.blend = v; commit(); },
  });
  const blendRow = help(el('div', {
    className: 'row',
    title: 'Spread the transition around the point by this percentage of its depth. Wider blends draw more splats twice. Choose 0% for a sharp switch. Nearby points limit the width.',
  }, el('label', { textContent: 'Blend width' }), blend.el));
  const extent = scrubNumber({ value: range, min: 0.1, step: 0.1, label: 'Bar range',
    onChange: v => { range = v; refresh(); } });
  const options = scales.map(scale => {
    const b = el('button', { type: 'button', textContent: pct(scale) });
    b.setAttribute('role', 'radio');
    b.onclick = () => { selected.scale = scale; commit(); };
    return b;
  });
  const choices = el('div', { className: 'segmented small', role: 'radiogroup' }, ...options);
  choices.setAttribute('aria-label', 'Resolution from selected depth');
  const editor = el('div', {},
    help(el('div', { className: 'row', title: 'Center of the transition in scene units measured forward from the camera. Set it to zero for the entire frame.' },
      el('label', { textContent: 'Point depth' }), depth.el)),
    blendRow, choices, pixels);
  body.append(
    help(el('label', { className: 'check', title: 'Render the original splats into separate image sizes by depth. Each point sets the width and height until the next point. The nearest region starts at 100%.' }, on, title)),
    bar, el('div', { className: 'depth-axis' }, el('span', { textContent: 'Camera' }), el('label', {}, 'Bar range ', extent.el)),
    hint,
    el('div', { className: 'volume-card' },
      el('div', { className: 'volume-head' }, heading, el('span', { className: 'volume-buttons' }, add, remove, reset)),
      editor),
    note,
  );
  on.onchange = () => {
    state.enabled = on.checked;
    const group = body.closest('details');
    if (group && state.enabled) group.open = true;
    commit();
  };

  function move(v: number) {
    const keys = sorted(), i = keys.indexOf(selected);
    if (i < 0) return;
    selected.depth = Math.max(i ? keys[i - 1].depth + 0.01 : 0,
      Math.min(round(v), i + 1 < keys.length ? keys[i + 1].depth - 0.01 : Infinity));
    range = Math.max(range, selected.depth);
    commit();
  }
  function insert(at: number) {
    if (state.keys.length >= MAX_RESOLUTION_KEYS) return;
    const depth = round(at);
    if (state.keys.some(k => Math.abs(k.depth - depth) < 0.009)) return;
    const band = sorted().filter(k => k.depth < depth).pop();
    selected = { depth, scale: Math.max(0.25, (band?.scale ?? 1) - 0.25) };
    state.keys.push(selected);
    commit();
  }
  const at = (e: PointerEvent) => {
    const r = bar.getBoundingClientRect();
    return range * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  };
  const handles = new Map<DepthResolutionKey, HTMLButtonElement>();
  let dragging: { key: DepthResolutionKey; start: number; x: number } | undefined;
  bar.onpointerdown = e => {
    if (e.button !== 0) return;
    const hit = state.keys.find(k => handles.get(k) === e.target);
    if (hit) { selected = hit; refresh(); }
    else {
      const prev = selected;
      insert(at(e));
      if (prev === selected) return;
    }
    dragging = { key: selected, start: selected.depth, x: at(e) };
    bar.setPointerCapture(e.pointerId);
  };
  bar.onpointermove = e => {
    if (dragging && bar.hasPointerCapture(e.pointerId))
      move(Math.min(range, dragging.start + at(e) - dragging.x));
  };
  bar.onpointerup = e => {
    if (dragging && dragging.key === selected && Math.abs(e.clientY - bar.getBoundingClientRect().top - 21) > 54)
      remove.click();
    dragging = undefined;
  };
  bar.onpointercancel = () => { dragging = undefined; };

  function refresh() {
    const keys = sorted();
    const i = keys.indexOf(selected);
    const bands = resolutionTransitions(resolutionBands({ enabled: true, keys }));
    on.checked = state.enabled;
    const full = keys.length >= MAX_RESOLUTION_KEYS;
    hint.textContent = full ? 'Drag a point to move it or drag it off to remove it.' : 'Click to add a point. Drag to move it or pull it off to remove it.';
    add.disabled = full;
    remove.disabled = editor.hidden = i < 0;
    heading.textContent = i < 0 ? 'Full resolution' : `Point ${i + 1} of ${keys.length}`;
    const minRange = Math.max(0.1, ...keys.map(k => k.depth));
    range = Math.max(range, minRange);
    extent.set(round(range), minRange);
    if (selected) {
      depth.set(round(selected.depth), i ? round(keys[i - 1].depth + 0.01) : 0,
        i + 1 < keys.length ? round(keys[i + 1].depth - 0.01) : Infinity);
      const transition = bands.find(b => b.depth === selected.depth && b.depth > 0);
      blendRow.hidden = !transition;
      blend.set(selected.blend ?? DEFAULT_RESOLUTION_BLEND);
      options.forEach((b, n) => b.setAttribute('aria-checked', String(scales[n] === selected.scale)));
      const dimension = (v: number) => Math.max(1, bands.length === 1
        ? Math.round(v * Math.max(0.1, viewer.renderScale * selected.scale))
        : Math.round(Math.round(v * viewer.renderScale) * selected.scale));
      const interval = transition && transition.end > transition.start
        ? `${round(transition.start)}–${round(transition.end)} units · ` : '';
      pixels.textContent = interval + `${dimension(viewer.canvas.width)} × ${dimension(viewer.canvas.height)} px at rest`;
    }
    note.textContent = !state.enabled ? 'Check the section title to apply these settings.'
      : bands.length > 1 && !viewer.supportsDepthResolution && viewer.splatCount
        ? 'Paused. Multiple resolutions require WebGPU, GPU sorting and a scene without separate layers.' : '';
    const color = (scale: number, at: number) => `rgba(163,73,33,${scale}) ${100 * at / range}%`;
    const stops = [color(bands[0].scale, 0)];
    bands.slice(1).forEach((b, i) => {
      const from = bands[i].scale;
      // Sample the same smoothstep as the GPU, including a zero-width cut.
      for (const t of [0, 0.25, 0.75, 1])
        stops.push(color(from + (b.scale - from) * t * t * (3 - 2 * t), b.start + t * (b.end - b.start)));
    });
    stops.push(color(bands[bands.length - 1].scale, range));
    strip.style.background = `linear-gradient(to right, ${stops.join(',')})`;
    strip.replaceChildren(...bands.map((b, i) => {
      const width = ((bands[i + 1]?.depth ?? range) - b.depth) / range;
      const segment = el('span', { textContent: width > 0.14 ? pct(b.scale) : '' });
      segment.style.width = width * 100 + '%';
      segment.style.color = b.scale >= 0.75 ? '#fff' : '#342014';
      return segment;
    }));
    for (const [k, handle] of handles) if (!keys.includes(k)) { handle.remove(); handles.delete(k); }
    keys.forEach((k, index) => {
      let h = handles.get(k);
      if (!h) {
        h = el('button', { type: 'button' });
        h.onclick = () => { selected = k; refresh(); };
        h.onkeydown = e => {
          if (!['ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key)) return;
          e.preventDefault();
          selected = k;
          if (e.key.startsWith('Arrow')) move(k.depth + (e.key === 'ArrowLeft' ? -0.1 : 0.1));
          else remove.click();
        };
        tabs.append(h);
        handles.set(k, h);
      }
      h.style.left = k.depth / range * 100 + '%';
      h.setAttribute('aria-pressed', String(k === selected));
      h.title = `Point ${index + 1} · ${round(k.depth)} units · ${pct(k.scale)}`;
      h.setAttribute('aria-label', h.title);
    });
  }
  function commit(save = true) {
    viewer.setDepthResolution(state);
    if (save) try { localStorage.setItem(storage, JSON.stringify(viewer.depthResolutionOptions)); } catch { /* private mode */ }
    refresh();
  }
  function set(patch: Partial<DepthResolutionOptions>) {
    state = normalizeDepthResolution(patch, state);
    selected = state.keys[0];
    commit();
  }
  commit(false);
  new ResizeObserver(refresh).observe(viewer.canvas);
  return { set, refresh };
}
