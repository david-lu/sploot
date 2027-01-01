import type { BrushCondition } from '../src';

interface Stack {
  list: HTMLElement;
  items: BrushCondition[];
  parent?: Stack;
}

/** Move blocks between sockets in one rule. Keep the connectors in place
 * when reordering a stack. Moving into a new group defaults to AND. */
export function conditionDrag(commit: (focus?: BrushCondition) => void) {
  const stacks = new Map<HTMLElement, Stack>();
  function stack(list: HTMLElement, items: BrushCondition[], parent?: Stack) {
    const result = { list, items, parent };
    stacks.set(list, result);
    return result;
  }

  function handle(source: Stack, index: number) {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'block-grip';
    grip.textContent = '⠿';
    grip.title = 'Drag to move. ↑ ↓ reorder, → moves into a neighbouring group, ← moves out';
    grip.ariaLabel = 'Move condition';
    const move = (to: Stack, at: number) => {
      if (to === source && (at === index || at === index + 1)) return;
      const joins = source.items.map(c => c.or);
      const [block] = source.items.splice(index, 1);
      const dest = to === source && at > index ? at - 1 : at;
      to.items.splice(dest, 0, block);
      if (to === source) source.items.forEach((c, i) => c.or = joins[i]);
      else block.or = undefined;
      commit(document.activeElement === grip ? block : undefined);
    };
    grip.onkeydown = e => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowUp' && index) move(source, index - 1);
      if (e.key === 'ArrowDown' && index + 1 < source.items.length) move(source, index + 2);
      if (e.key === 'ArrowLeft' && source.parent) {
        move(source.parent, source.parent.items.findIndex(c => c.on === 'group' && c.when === source.items) + 1);
      }
      if (e.key === 'ArrowRight') {
        const neighbour = source.items[index - 1]?.on === 'group' ? index - 1 : index + 1;
        const target = source.items[neighbour];
        if (target?.on === 'group') {
          const group = [...stacks.values()].find(s => s.items === target.when)!;
          move(group, neighbour < index ? group.items.length : 0);
        }
      }
    };

    grip.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const block = grip.closest<HTMLElement>('.cond-block')!, box = block.getBoundingClientRect();
      const ghost = block.cloneNode(true) as HTMLElement;
      const fields = block.querySelectorAll('select');
      ghost.querySelectorAll('select').forEach((s, i) => s.value = fields[i].value);
      ghost.classList.add('sort-ghost');
      ghost.style.width = box.width + 'px';
      const line = document.createElement('div');
      line.className = 'drop-line';
      let to: Stack | undefined, at = 0;
      grip.onpointermove = ev => {
        if (!ghost.isConnected) {
          if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
          block.classList.add('drag-source');
          document.body.append(ghost);
        }
        ghost.style.left = box.left + ev.clientX - e.clientX + 'px';
        ghost.style.top = box.top + ev.clientY - e.clientY + 'px';
        line.remove();
        const list = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('.cond-stack');
        to = list && !block.contains(list) ? stacks.get(list) : undefined;
        if (!to) return;
        const nodes = [...to.list.querySelectorAll<HTMLElement>(':scope > .cond-block')];
        at = nodes.findIndex(n => {
          const r = n.getBoundingClientRect();
          return ev.clientY < (r.top + r.bottom) / 2;
        });
        if (at < 0) at = nodes.length;
        const target = nodes[at] ?? to.list.querySelector<HTMLElement>(':scope > .cond-add')!;
        line.style.top = target.offsetTop - 3 + 'px';
        to.list.append(line);
      };
      const cleanup = () => {
        grip.onpointermove = null;
        grip.onpointerup = null;
        grip.onlostpointercapture = null;
        ghost.remove();
        line.remove();
        block.classList.remove('drag-source');
      };
      grip.onlostpointercapture = cleanup;
      grip.onpointerup = () => {
        // A redraw detaches the pointer target before lostpointercapture.
        cleanup();
        if (to) move(to, at);
      };
    };
    return grip;
  }
  return { stack, handle };
}
