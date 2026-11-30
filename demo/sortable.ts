/**
 * Lets the user reorder cards in a list by dragging a handle: a ghost of
 * the card follows the pointer and a line shows where it will land; the
 * card itself stays put (faded) until it is dropped. ↑ and ↓ on the focused
 * handle move it by one. `onMove(from, to)` should reorder the data and
 * redraw the list.
 */
export function sortable(list: HTMLElement, node: HTMLElement, handle: HTMLElement, k: number, onMove: (from: number, to: number) => void) {
  const cards = () => ([...list.children] as HTMLElement[]).filter((c) => c.classList.contains(node.classList[0]));
  const move = (to: number) => {
    if (to < 0 || to >= cards().length || to === k) return;
    onMove(k, to);
    const h = cards()[to]?.querySelector<HTMLElement>(`.${handle.classList[0]}`);
    h?.focus();
  };
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); move(k - 1); }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(k + 1); }
  });
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = node.getBoundingClientRect();
    const ghost = node.cloneNode(true) as HTMLElement;
    ghost.classList.add('sort-ghost');
    // Clones don't carry over what selects and other inputs show.
    const from = node.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input');
    ghost.querySelectorAll<HTMLInputElement | HTMLSelectElement>('select, input').forEach((x, i) => (x.value = from[i].value));
    const cs = getComputedStyle(node);
    Object.assign(ghost.style, { font: cs.font, color: cs.color, left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px` });
    document.body.append(ghost);
    const line = document.createElement('div');
    line.className = 'drop-line';
    line.hidden = true;
    list.append(line);
    node.classList.add('drag-source');
    document.body.classList.add('sort-dragging');
    const others = cards().filter((c) => c !== node);
    let to = k;
    const onPointerMove = (ev: PointerEvent) => {
      ghost.style.top = `${box.top + ev.clientY - e.clientY}px`;
      // Before the first other card whose middle is below the pointer.
      to = others.findIndex((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
      if (to < 0) to = others.length;
      line.hidden = to === k || !others.length;
      if (line.hidden) return;
      const last = others[others.length - 1];
      line.style.top = `${to < others.length ? others[to].offsetTop - 3 : last.offsetTop + last.offsetHeight + 3}px`;
    };
    // Listened for on the window: the pointer leaves the handle as it drags.
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      ghost.remove();
      line.remove();
      node.classList.remove('drag-source');
      document.body.classList.remove('sort-dragging');
      if (ev.type === 'pointerup' && to !== k) move(to);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
}
