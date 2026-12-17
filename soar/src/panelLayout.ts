/** Only the URL opts into the editor. Saved layout and readouts stay independent. */
export function debugEnabled(params: URLSearchParams) {
  const value = params.get('debug')?.toLowerCase();
  return value === '' || value === '1' || value === 'true';
}

/** Layout preferences are local to the sidebar, independent of presets. */
const names = ['Style', 'Quality', 'Debug'] as const;
export type PanelName = typeof names[number];
type Shares = Record<PanelName, number>;
type Section = { title: PanelName; root: HTMLElement; toggle: HTMLButtonElement };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const MIN_WIDTH = 240, MIN_HEIGHT = 140, DIVIDER = 7;

export const defaultLayout = {
  width: 300, collapsed: false, columns: false, columnWidth: 600, tripleWidth: 900,
  order: [...names],
  heights: { Style: 0.5, Quality: 0.5, Debug: 0.5 },
  widths: { Style: 0.5, Quality: 0.5, Debug: 0.5 },
};
type Layout = typeof defaultLayout;
type SavedLayout = Partial<Layout> & { qualityFirst?: boolean; heightShare?: number; widthShare?: number };

// The previous sidebar saved Style's share of the space and which panel came first.
export function restoreLayout({ qualityFirst, heightShare, widthShare, ...saved }: SavedLayout): Layout {
  const { order, heights, widths } = saved;
  const shares = (values: Shares | undefined, old = 0.5): Shares => {
    if (values && names.every(n => Number.isFinite(values[n]) && values[n] > 0)) return { ...values };
    const style = Number.isFinite(old) && old > 0 && old < 1 ? old : 0.5;
    return { Style: style, Quality: 1 - style, Debug: 0.5 };
  };
  return {
    ...defaultLayout, ...saved,
    order: Array.isArray(order) && order.length === names.length && names.every(n => order.includes(n))
      ? [...order] : qualityFirst ? ['Quality', 'Style', 'Debug'] : [...names],
    heights: shares(heights, heightShare), widths: shares(widths, widthShare),
  };
}

export function sidebarSize(layout: Layout, viewport: number, open: number) {
  const limit = Math.floor(viewport * 0.6);
  const required = open * MIN_WIDTH + (open - 1) * DIVIDER + 1;
  const columns = layout.columns && open >= 2 && limit >= required;
  const key = !columns ? 'width' : open === 3 ? 'tripleWidth' : 'columnWidth';
  const min = columns ? required : MIN_WIDTH;
  const max = Math.max(min, Math.min(key === 'tripleWidth' ? 960 : 640, limit));
  const width = Number.isFinite(layout[key]) ? layout[key] : defaultLayout[key];
  return { min, max, columns, key, width: clamp(Math.round(width), min, max) } as const;
}

// Track only the initiating pointer. Escape, tab switches and interrupted touch
// gestures must also remove the preview and restore the previous split.
function track(handle: HTMLElement, start: PointerEvent, move: (event: PointerEvent) => void, finish: (commit: boolean) => void) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  handle.setPointerCapture(start.pointerId);
  const end = (commit: boolean) => {
    listeners.abort();
    if (handle.hasPointerCapture(start.pointerId)) handle.releasePointerCapture(start.pointerId);
    finish(commit);
  };
  handle.addEventListener('pointermove', e => { if (e.pointerId === start.pointerId) move(e); }, options);
  handle.addEventListener('pointerup', e => { if (e.pointerId === start.pointerId) end(true); }, options);
  for (const type of ['lostpointercapture', 'pointercancel'] as const) {
    handle.addEventListener(type, e => { if (e.pointerId === start.pointerId) end(false); }, options);
  }
  window.addEventListener('blur', () => end(false), options);
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); }
  }, { ...options, capture: true });
}

export function dock(controls: HTMLElement, panels: Section[], collapse: HTMLElement, edge: HTMLElement,
  state: Layout, save: () => void) {
  const root = document.documentElement;
  const expanded = (p: Section) => p.root.classList.contains('expanded');
  const ordered = () => state.order.map(name => panels.find(p => p.title === name)!);
  const open = () => ordered().filter(expanded);
  const size = () => sidebarSize(state, window.innerWidth, open().length);
  const dividers: HTMLElement[] = panels.slice(1).map((_, i) => {
    const divider = document.createElement('div');
    divider.id = i ? 'panel-divider-' + i : 'panel-divider';
    divider.className = 'panel-divider';
    divider.tabIndex = 0;
    divider.role = 'separator';
    divider.title = 'Drag to resize or double-click to split evenly';
    return divider;
  });

  const apply = () => {
    const { columns, width, min, max } = size();
    const active = open(), weights = columns ? state.widths : state.heights;
    // In columns, folded headings span the row beneath the open panels.
    const sections = columns ? [...active, ...ordered().filter(p => !expanded(p))] : ordered();
    const tracks: string[] = [];
    const nodes: HTMLElement[] = [];
    for (const p of sections) {
      const i = active.indexOf(p);
      if (i > 0) {
        const divider = dividers[i - 1], before = active[i - 1];
        divider.ariaLabel = 'Resize ' + before.title + ' and ' + p.title;
        divider.setAttribute('aria-controls', before.root.id + ' ' + p.root.id);
        divider.setAttribute('aria-orientation', columns ? 'vertical' : 'horizontal');
        const fraction = weights[before.title] / (weights[before.title] + weights[p.title]);
        divider.setAttribute('aria-valuenow', String(Math.round(100 * fraction)));
        nodes.push(divider);
        tracks.push(DIVIDER + 'px');
      }
      nodes.push(p.root);
      if (i >= 0) tracks.push('minmax(' + (columns ? MIN_WIDTH : MIN_HEIGHT) + 'px, ' + weights[p.title] * 100 + 'fr)');
      else if (!columns) tracks.push('auto');
    }
    // Preserve focus, scroll and pointer capture when only the split changes.
    for (const d of dividers) if (!nodes.includes(d)) d.remove();
    nodes.forEach((node, i) => {
      if (controls.children[i] !== node) controls.insertBefore(node, controls.children[i] ?? null);
    });
    controls.classList.toggle('columns', columns);
    controls.style.gridTemplateColumns = columns ? tracks.join(' ') : 'minmax(0, 1fr)';
    controls.style.gridTemplateRows = columns ? 'minmax(' + MIN_HEIGHT + 'px, 1fr) auto' : tracks.join(' ');
    root.style.setProperty('--panel-open-w', width + 'px');
    root.classList.toggle('panel-collapsed', state.collapsed);
    edge.setAttribute('aria-valuemin', String(min));
    edge.setAttribute('aria-valuemax', String(max));
    edge.setAttribute('aria-valuenow', String(width));
    edge.setAttribute('aria-valuetext', width + ' pixels');
    collapse.setAttribute('aria-expanded', String(!state.collapsed));
    collapse.title = state.collapsed ? 'Show the options' : 'Hide the options';
    collapse.setAttribute('aria-label', collapse.title);
  };
  const commit = () => { apply(); save(); };
  window.addEventListener('resize', apply);
  collapse.onclick = () => { state.collapsed = !state.collapsed; commit(); collapse.blur(); };

  // Each divider edits the two adjacent open panels, even across a folded heading.
  for (const handle of [edge, ...dividers]) {
    function resize() {
      const { columns, key, width, min, max } = size();
      const savedWidth = state[key];
      if (handle === edge) return { vertical: true, start: width, min, max, reset: defaultLayout[key],
        restore: () => { state[key] = savedWidth; },
        set: (value: number) => { state[key] = clamp(value, min, max); apply(); } };
      const active = open(), i = dividers.indexOf(handle);
      const first = active[i].title, second = active[i + 1].title;
      const length = (p: Section) => columns ? p.root.offsetWidth : p.root.offsetHeight;
      const start = length(active[i]), total = start + length(active[i + 1]);
      const limit = columns ? MIN_WIDTH : MIN_HEIGHT;
      const weights = columns ? state.widths : state.heights;
      const before = { ...weights };
      // Use actual sizes so a third panel at its minimum stays put.
      const sum = active.reduce((s, p) => s + weights[p.title], 0);
      const unit = sum / active.reduce((s, p) => s + length(p), 0);
      const sizes = active.map(length);
      return { vertical: columns, start, min: limit, max: total - limit, reset: total / 2,
        restore: () => Object.assign(weights, before),
        set: (value: number) => {
          if (total <= limit * 2) return;
          active.forEach((p, j) => { weights[p.title] = sizes[j] * unit; });
          weights[first] = clamp(value, limit, total - limit) * unit;
          weights[second] = total * unit - weights[first];
          apply();
        } };
    }
    handle.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      const { vertical, start, set, restore } = resize();
      handle.classList.add('dragging');
      track(handle, e, p => {
        const delta = vertical ? p.clientX - e.clientX : p.clientY - e.clientY;
        set(start + (handle === edge ? -delta : delta));
      }, ok => {
        handle.classList.remove('dragging');
        if (ok) save();
        else { restore(); apply(); }
      });
    };
    handle.ondblclick = () => { const r = resize(); r.set(r.reset); save(); };
    handle.onkeydown = e => {
      const { start, min, max, set, vertical } = resize();
      const step = (e.shiftKey ? 40 : 10) * (handle === edge ? -1 : 1);
      if (e.key === 'Home') set(min);
      else if (e.key === 'End') set(max);
      else if (e.key === (vertical ? 'ArrowRight' : 'ArrowDown')) set(start + step);
      else if (e.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) set(start - step);
      else return;
      e.preventDefault();
      save();
    };
  }

  for (const section of panels) {
    const { title, toggle, root: panel } = section;
    const place = (index: number, columns: boolean) => {
      state.order = state.order.filter(name => name !== title);
      state.order.splice(index, 0, title);
      state.columns = columns;
      commit();
      toggle.focus({ preventScroll: true });
      toggle.scrollIntoView({ block: 'nearest' });
    };
    toggle.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
    toggle.title = 'Click to fold. Drag or use Alt + arrows to arrange panels. Drop at a side edge for columns.';
    toggle.addEventListener('click', () => {
      const focused = document.activeElement === toggle;
      apply();
      // Moving a folded heading below the columns can drop keyboard focus.
      if (focused) toggle.focus({ preventScroll: true });
    });
    toggle.onkeydown = e => {
      if (!e.altKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const columns = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const by = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
      const targets = columns && expanded(section) ? open() : ordered();
      const neighbor = targets[targets.indexOf(section) + by];
      place(state.order.indexOf(neighbor?.title ?? title), columns);
    };
    toggle.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      const chip = document.createElement('div'), marker = document.createElement('div');
      chip.ariaHidden = 'true';
      chip.className = 'panel-chip';
      marker.className = 'panel-target';
      chip.textContent = toggle.textContent;
      let drop: { index: number; columns: boolean } | undefined;
      const canSplit = expanded(section) && sidebarSize({ ...state, columns: true }, window.innerWidth, open().length).columns;
      const bounds = controls.getBoundingClientRect();
      const wasColumns = size().columns;
      const preventFold = (click: MouseEvent) => {
        if (click.detail) { click.stopImmediatePropagation(); click.preventDefault(); }
      };
      track(toggle, e, p => {
        const { clientX: x, clientY: y } = p;
        if (!chip.isConnected) {
          if (Math.hypot(x - e.clientX, y - e.clientY) < 5) return;
          panel.classList.add('moving');
          controls.append(chip, marker);
          toggle.addEventListener('click', preventFold, true);
        }
        chip.style.left = Math.min(window.innerWidth - 94, x + 12) + 'px';
        chip.style.top = Math.min(window.innerHeight - 38, y + 12) + 'px';
        drop = undefined;
        marker.hidden = true;
        if (x < bounds.left - 16 || x > bounds.right + 16 || y < bounds.top - 16 || y > bounds.bottom + 16) return;
        const side = Math.abs(x - e.clientX) > 32 && (x < bounds.left + 45 || x > bounds.right - 45);
        // Drag across the headings to reorder columns, or to the top/bottom edge to stack.
        const columns = canSplit && (side || (wasColumns && y > bounds.top + 12 && y < bounds.bottom - 45));
        const siblings = columns && wasColumns ? open() : ordered();
        const others = siblings.filter(p => p !== section);
        let index = 0;
        if (columns !== wasColumns) {
          if (columns ? x > bounds.left + bounds.width / 2 : y > bounds.top + bounds.height / 2) index = others.length;
        } else {
          const next = others.find(other => {
            const rect = other.root.getBoundingClientRect();
            return columns ? x < rect.left + rect.width / 2 : y < rect.top + rect.height / 2;
          });
          index = next ? others.indexOf(next) : others.length;
          if (index === siblings.indexOf(section)) return;
        }
        drop = { index: state.order.indexOf(siblings[index].title), columns };
        const next = others[index]?.root.getBoundingClientRect();
        const left = columns ? (index === 0 ? bounds.left : next?.left ?? bounds.right - 4) : bounds.left;
        const top = columns ? bounds.top : (index === 0 ? bounds.top : next?.top ?? bounds.bottom - 4);
        marker.hidden = false;
        Object.assign(marker.style, { left: left + 'px', top: top + 'px',
          width: columns ? '4px' : bounds.width + 'px', height: columns ? bounds.height + 'px' : '4px' });
      }, ok => {
        if (chip.isConnected) setTimeout(() => toggle.removeEventListener('click', preventFold, true), 0);
        chip.remove();
        marker.remove();
        panel.classList.remove('moving');
        if (ok && drop) place(drop.index, drop.columns);
      });
    };
  }
  apply();
}
