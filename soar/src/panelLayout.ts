/** Layout preferences are local to the sidebar, independent of either preset. */
export const defaultLayout = {
  width: 300, collapsed: false, qualityFirst: false, columns: false,
  columnWidth: 600, heightShare: 0.5, widthShare: 0.5,
};
type Layout = typeof defaultLayout;
type Section = { root: HTMLElement; toggle: HTMLButtonElement };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const MIN_WIDTH = 240, MIN_HEIGHT = 140, DIVIDER = 7;

export function sidebarSize(layout: Layout, viewport: number, bothOpen: boolean) {
  const max = Math.max(MIN_WIDTH, Math.min(640, Math.floor(viewport * 0.6)));
  const columns = layout.columns && bothOpen && max >= MIN_WIDTH * 2 + DIVIDER + 1;
  const key = columns ? 'columnWidth' : 'width';
  const min = columns ? MIN_WIDTH * 2 + DIVIDER + 1 : MIN_WIDTH;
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

export function dock(controls: HTMLElement, style: Section, quality: Section, collapse: HTMLElement, edge: HTMLElement,
  state: Layout, save: () => void) {
  const root = document.documentElement;
  const divider = document.createElement('div');
  divider.id = 'panel-divider';
  divider.tabIndex = 0;
  divider.role = 'separator';
  divider.ariaLabel = 'Resize Style and Quality';
  divider.title = 'Drag to resize or double-click to split evenly';
  controls.style.setProperty('--panel-divider', DIVIDER + 'px');
  controls.style.setProperty('--panel-min-height', MIN_HEIGHT + 'px');
  for (const key of ['heightShare', 'widthShare'] as const) {
    if (!(Number.isFinite(state[key]) && state[key] > 0 && state[key] < 1)) state[key] = 0.5;
  }

  const bothOpen = () => style.root.classList.contains('expanded') && quality.root.classList.contains('expanded');
  const size = () => sidebarSize(state, window.innerWidth, bothOpen());
  const split = (columns: boolean) => {
    const share = columns ? state.widthShare : state.heightShare;
    style.root.style.setProperty('--grow', String(share * 100));
    quality.root.style.setProperty('--grow', String((1 - share) * 100));
    divider.setAttribute('aria-valuenow', String(Math.round(100 * (state.qualityFirst ? 1 - share : share))));
  };
  const apply = () => {
    const { columns, width, min, max } = size();
    const first = state.qualityFirst ? quality : style;
    const last = state.qualityFirst ? style : quality;
    // Move the sections, including their controls, so Tab follows their visible order.
    if (controls.firstChild !== first.root || !divider.parentNode) controls.append(first.root, divider, last.root);
    divider.hidden = !bothOpen();
    divider.setAttribute('aria-orientation', columns ? 'vertical' : 'horizontal');
    controls.classList.toggle('columns', columns);
    split(columns);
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

  // The outer edge changes the viewport. The inner divider only changes the panel split.
  for (const handle of [edge, divider]) {
    function resize() {
      const { columns, key, width, min, max } = size();
      if (handle === edge) return { key, vertical: true, start: width, min, max,
        set: (value: number) => { state[key] = clamp(value, min, max); apply(); } };
      const total = (columns ? controls.clientWidth : controls.clientHeight) - DIVIDER;
      const first = state.qualityFirst ? quality : style;
      const start = columns ? first.root.offsetWidth : first.root.offsetHeight;
      const limit = columns ? MIN_WIDTH : MIN_HEIGHT;
      const share = columns ? 'widthShare' : 'heightShare';
      return { key: share, vertical: columns, start, min: limit, max: total - limit,
        set: (value: number) => {
          if (total <= limit * 2) return;
          const fraction = clamp(value, limit, total - limit) / total;
          state[share] = state.qualityFirst ? 1 - fraction : fraction;
          split(columns);
        } } as const;
    }
    handle.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      const { key, vertical, start, set } = resize(), before = state[key];
      handle.classList.add('dragging');
      track(handle, e, p => {
        const delta = vertical ? p.clientX - e.clientX : p.clientY - e.clientY;
        set(start + (handle === edge ? -delta : delta));
      }, ok => {
        handle.classList.remove('dragging');
        if (ok) save();
        else { state[key] = before; apply(); }
      });
    };
    handle.ondblclick = () => { const { key } = resize(); state[key] = defaultLayout[key]; commit(); };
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

  for (const section of [style, quality]) {
    const { toggle, root: panel } = section;
    const other = section === style ? quality : style;
    const place = (first: boolean, columns: boolean) => {
      state.qualityFirst = first === (section === quality);
      state.columns = columns;
      commit();
      toggle.focus({ preventScroll: true });
    };
    toggle.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
    toggle.title = 'Click to fold. Drag or use Alt + arrows to arrange panels. Drop at a side edge for columns.';
    toggle.addEventListener('click', apply);
    toggle.onkeydown = e => {
      if (!e.altKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      place(e.key === 'ArrowUp' || e.key === 'ArrowLeft', e.key === 'ArrowLeft' || e.key === 'ArrowRight');
    };
    toggle.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      const chip = document.createElement('div'), marker = document.createElement('div');
      chip.ariaHidden = 'true';
      chip.className = 'panel-chip';
      marker.className = 'panel-target';
      chip.textContent = toggle.textContent;
      let drop: { first: boolean; columns: boolean } | undefined;
      const canSplit = sidebarSize({ ...state, columns: true }, window.innerWidth, bothOpen()).columns;
      const bounds = controls.getBoundingClientRect(), target = other.root.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, Math.max(target.bottom, panel.getBoundingClientRect().bottom));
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
          // A completed drag must never also trigger the heading's fold action.
          toggle.addEventListener('click', preventFold, true);
        }
        chip.style.left = Math.min(window.innerWidth - 94, x + 12) + 'px';
        chip.style.top = Math.min(window.innerHeight - 38, y + 12) + 'px';
        drop = undefined;
        marker.hidden = true;
        if (x < bounds.left - 16 || x > bounds.right + 16 || y < bounds.top - 16 || y > bounds.bottom + 16) return;
        const side = canSplit && Math.abs(x - e.clientX) > 32 && (x < bounds.left + 45 || x > bounds.right - 45);
        const columns = side || (wasColumns && y > bounds.top + 64 && y < bounds.bottom - 64);
        const first = columns ? x < bounds.left + bounds.width / 2 : y < target.top + target.height / 2;
        if (columns === wasColumns && first === (controls.firstChild === panel)) return;
        drop = { first, columns };
        marker.hidden = false;
        const left = columns && !first ? bounds.right - 4 : bounds.left;
        const top = !columns && !first ? bottom - 4 : bounds.top;
        Object.assign(marker.style, { left: left + 'px', top: top + 'px',
          width: columns ? '4px' : bounds.width + 'px', height: columns ? bounds.height + 'px' : '4px' });
      }, ok => {
        if (chip.isConnected) setTimeout(() => toggle.removeEventListener('click', preventFold, true), 0);
        chip.remove();
        marker.remove();
        panel.classList.remove('moving');
        if (ok && drop) place(drop.first, drop.columns);
      });
    };
  }
  apply();
}
