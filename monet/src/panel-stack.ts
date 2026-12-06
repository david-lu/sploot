/**
 * The dock's panels, stacked (as sparko's side panels are): each with a
 * header to fold it away (the chevron, or a double-click) and to drag it up
 * or down the stack by (or Alt + up and down arrows); the open ones share
 * the height, split where you drag the dividers between them. The order,
 * which are folded and how they're split are remembered between visits.
 *
 * The stack is an element holding `section.stack-panel`s, each with a
 * `data-panel` id and a `.stack-head` (the header) and `.stack-body`.
 */
interface StackState {
  order: string[];
  collapsed: Record<string, boolean>;
  sizes: Record<string, number>;
}

/** The smallest an open panel is split to, px (its header and a little of it). */
const MIN_PX = 90;

export function stackPanels(stack: HTMLElement, key = 'monet.panels') {
  const panels = new Map<string, HTMLElement>();
  for (const p of stack.querySelectorAll<HTMLElement>(':scope > .stack-panel')) panels.set(p.dataset.panel!, p);
  const ids = [...panels.keys()];
  const saved: Partial<StackState> = (() => { try { return JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { return {}; } })();
  const state: StackState = {
    // (Panels new since last time go at the end.)
    order: [...(saved.order ?? []).filter((id) => panels.has(id)), ...ids.filter((id) => !saved.order?.includes(id))],
    collapsed: Object.fromEntries(ids.map((id) => [id, saved.collapsed?.[id] ?? panels.get(id)!.dataset.collapsed === 'true'])),
    sizes: Object.fromEntries(ids.map((id) => [id, saved.sizes?.[id] ?? 1])),
  };
  const save = () => { try { localStorage.setItem(key, JSON.stringify(state)); } catch { /* private mode */ } };

  const dividers: HTMLElement[] = [];
  function layout() {
    for (const d of dividers) d.remove();
    dividers.length = 0;
    const open = state.order.filter((id) => !state.collapsed[id]);
    state.order.forEach((id, i) => {
      const p = panels.get(id)!;
      stack.append(p);
      const folded = state.collapsed[id];
      p.classList.toggle('collapsed', folded);
      p.style.order = String(i * 2);
      p.style.flex = folded ? '0 0 auto' : `${Math.max(state.sizes[id] ?? 1, 0.01)} 1 0px`;
      const chevron = p.querySelector<HTMLButtonElement>('.stack-chevron');
      chevron?.setAttribute('aria-expanded', String(!folded));
      if (chevron) chevron.title = `${folded ? 'Open' : 'Fold'} ${p.dataset.title ?? id}`;
    });
    // A divider between each two open panels next to each other.
    for (let i = 0; i + 1 < state.order.length; i++) {
      const a = state.order[i], b = state.order[i + 1];
      if (state.collapsed[a] || state.collapsed[b]) continue;
      const d = document.createElement('div');
      d.className = 'stack-divider';
      d.setAttribute('role', 'separator');
      d.setAttribute('aria-orientation', 'horizontal');
      d.title = 'Drag to share the height between these two panels';
      d.style.order = String(i * 2 + 1);
      d.addEventListener('pointerdown', (e) => resize(e, d, a, b));
      stack.append(d);
      dividers.push(d);
    }
    stack.classList.toggle('one-open', open.length <= 1);
  }

  function resize(e: PointerEvent, d: HTMLElement, a: string, b: string) {
    e.preventDefault();
    d.setPointerCapture(e.pointerId);
    d.classList.add('dragging');
    const pa = panels.get(a)!, pb = panels.get(b)!;
    const ha = pa.getBoundingClientRect().height, hb = pb.getBoundingClientRect().height;
    const total = (state.sizes[a] ?? 1) + (state.sizes[b] ?? 1), y0 = e.clientY;
    const move = (m: PointerEvent) => {
      const na = Math.min(Math.max(ha + m.clientY - y0, MIN_PX), ha + hb - MIN_PX);
      state.sizes[a] = (total * na) / (ha + hb);
      state.sizes[b] = total - state.sizes[a];
      pa.style.flex = `${state.sizes[a]} 1 0px`;
      pb.style.flex = `${state.sizes[b]} 1 0px`;
    };
    const up = () => {
      d.removeEventListener('pointermove', move);
      d.removeEventListener('pointerup', up);
      d.removeEventListener('pointercancel', up);
      d.classList.remove('dragging');
      save();
    };
    d.addEventListener('pointermove', move);
    d.addEventListener('pointerup', up);
    d.addEventListener('pointercancel', up);
  }

  const toggle = (id: string) => {
    state.collapsed[id] = !state.collapsed[id];
    layout();
    save();
  };
  const moveTo = (id: string, index: number) => {
    const order = state.order.filter((x) => x !== id);
    order.splice(Math.min(Math.max(index, 0), order.length), 0, id);
    if (order.every((x, i) => x === state.order[i])) return;
    state.order = order;
    layout();
    save();
  };

  for (const [id, p] of panels) {
    const head = p.querySelector<HTMLElement>('.stack-head')!;
    const chevron = p.querySelector<HTMLButtonElement>('.stack-chevron');
    chevron?.addEventListener('click', (e) => { e.stopPropagation(); toggle(id); });
    head.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button, input, select')) toggle(id); });
    head.tabIndex = 0;
    head.setAttribute('role', 'button');
    head.setAttribute('aria-label', `${p.dataset.title ?? id}: drag to move it up or down the stack, Alt + arrows to move it, Enter to fold it`);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(id); return; }
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      moveTo(id, state.order.indexOf(id) + (e.key === 'ArrowUp' ? -1 : 1));
      head.focus();
    });
    // Dragged by its header: a line shows where it'll go.
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, input, select')) return;
      const y0 = e.clientY;
      let dragging = false, target = -1;
      const marker = document.createElement('div');
      marker.className = 'stack-insert';
      head.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        if (!dragging && Math.abs(m.clientY - y0) < 5) return;
        if (!dragging) { dragging = true; p.classList.add('moving'); stack.classList.add('reordering'); stack.append(marker); }
        // Before the first other panel whose middle is below the pointer.
        const others = state.order.filter((x) => x !== id);
        target = others.findIndex((x) => { const r = panels.get(x)!.getBoundingClientRect(); return m.clientY < r.top + r.height / 2; });
        if (target < 0) target = others.length;
        const before = others[target];
        const r = before ? panels.get(before)!.getBoundingClientRect() : panels.get(others[others.length - 1] ?? id)!.getBoundingClientRect();
        const s = stack.getBoundingClientRect();
        marker.style.top = `${(before ? r.top : r.bottom) - s.top + stack.scrollTop - 1}px`;
      };
      const end = (ev: PointerEvent) => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', end);
        head.removeEventListener('pointercancel', end);
        marker.remove();
        p.classList.remove('moving');
        stack.classList.remove('reordering');
        if (dragging && target >= 0 && ev.type === 'pointerup') moveTo(id, target);
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', end);
      head.addEventListener('pointercancel', end);
    });
  }
  layout();
}
