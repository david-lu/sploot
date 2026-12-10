// Floating popups over the page: help notes, searchable menus and the brush
// picker. One is open at a time; it sits under (or above) the button that
// opened it, and closes on Escape, a click elsewhere, scrolling the panel or
// resizing the window.

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

interface Open { anchor: HTMLElement; box: HTMLElement; onClose?: () => void }
let current: Open | null = null;

export function closePopup() {
  const c = current;
  if (!c) return;
  current = null;
  c.box.remove();
  c.anchor.classList.remove('on');
  c.anchor.ariaExpanded = 'false';
  c.onClose?.();
}

function place(anchor: HTMLElement, box: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  const m = 8;
  const w = Math.min(box.offsetWidth, innerWidth - 2 * m);
  const left = Math.max(m, Math.min(r.left, innerWidth - m - w));
  const below = innerHeight - r.bottom - m - 6, above = r.top - m - 6;
  // Its full height, unlimited (a menu scrolls its list inside, so it's no taller than its limit).
  box.style.maxHeight = '';
  const full = box.offsetHeight;
  const down = below >= Math.min(full, 320) || below >= above;
  box.style.left = `${left}px`;
  box.style.maxHeight = `${Math.max(120, down ? below : above)}px`;
  if (down) { box.style.top = `${r.bottom + 6}px`; box.style.bottom = ''; }
  else { box.style.bottom = `${innerHeight - r.top + 6}px`; box.style.top = ''; }
}

/**
 * Open `content` in a popup under `anchor`, or close it if it's already
 * open for that anchor. Returns whether it opened.
 */
export function togglePopup(anchor: HTMLElement, content: HTMLElement, opts: { className?: string; width?: number; onClose?: () => void } = {}) {
  const was = current?.anchor === anchor;
  closePopup();
  if (was) return false;
  const box = el('div', { className: `popup ${opts.className ?? ''}` }, content);
  if (opts.width) box.style.width = `${opts.width}px`;
  document.body.append(box);
  current = { anchor, box, onClose: opts.onClose };
  anchor.classList.add('on');
  anchor.ariaExpanded = 'true';
  place(anchor, box);
  return true;
}

/** Place the open popup again (after its content changed size). */
export function repositionPopup() {
  if (current) place(current.anchor, current.box);
}

document.addEventListener('pointerdown', (e) => {
  const t = e.target as Node;
  if (current && !current.box.contains(t) && !current.anchor.contains(t)) closePopup();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && current) {
    e.stopPropagation();
    const a = current.anchor;
    closePopup();
    a.focus();
  }
}, true);
addEventListener('resize', closePopup);
document.addEventListener('scroll', (e) => {
  if (current && !current.box.contains(e.target as Node)) closePopup();
}, true);

/** A ? button that opens `text` (or what it returns, when it changes) in a popup. */
export function helpButton(name: string, text: string | Node | (() => string)) {
  const button = el('button', { type: 'button', className: 'help', textContent: '?', title: `What ${name} does`, ariaLabel: `What ${name} does`, ariaExpanded: 'false', ariaHasPopup: 'dialog' });
  button.onclick = (e) => {
    e.preventDefault();
    const t = typeof text === 'function' ? text() : text;
    const body = el('div', { className: 'help-pop', role: 'dialog', ariaLabel: name });
    if (typeof t === 'string') body.textContent = t; else body.append(t);
    togglePopup(button, body, { width: 300 });
  };
  return button;
}

/**
 * Give a setting a ? button that opens a note on what it does: `text`, or
 * else its tooltip (moved into the note). A row's label gets the ? beside
 * it; a checkbox (a `.check` label) is wrapped with it, the ? outside the
 * label so clicking it doesn't tick the box. Returns what goes in the panel.
 */
export function withHelpButton(node: HTMLElement, text?: string | Node | (() => string)): HTMLElement {
  const note = text ?? node.title;
  if (!note) return node;
  if (text === undefined) node.removeAttribute('title');
  if (node.matches('label.check')) {
    const wrap = el('div', { className: 'check-help' }, node);
    wrap.append(helpButton(node.textContent?.trim() ?? '', note));
    return wrap;
  }
  const label = node.querySelector(':scope > label');
  if (label) {
    const wrap = el('span', { className: 'label-help' });
    label.replaceWith(wrap);
    wrap.append(label, helpButton(label.textContent ?? '', note));
  }
  return node;
}

export interface MenuItem { value: string; label: string; note?: string; group?: string; image?: () => HTMLElement }

/**
 * A searchable menu in a popup, like the preset picker: type to filter (by
 * name or note), arrow keys and Enter, or click. `grid` lays the items out
 * as tiles (for pictures, like the brush picker).
 */
export function searchMenu(anchor: HTMLElement, items: MenuItem[], onPick: (value: string) => void,
  opts: { placeholder?: string; current?: string; grid?: boolean; width?: number; className?: string } = {}) {
  const search = el('input', { type: 'search', className: 'preset-search', placeholder: opts.placeholder ?? 'Search…', ariaLabel: opts.placeholder ?? 'Search' });
  const list = el('div', { className: opts.grid ? 'menu-grid' : 'preset-list', role: 'listbox' });
  const empty = el('div', { className: 'preset-empty', textContent: 'Nothing matches' });
  let shown: HTMLButtonElement[] = [];
  let active = 0;
  // Keys and opening scroll the highlighted item into view; hovering doesn't (it would
  // move the list under the mouse).
  const highlight = (i: number, scroll = true) => {
    active = Math.max(0, Math.min(i, shown.length - 1));
    shown.forEach((b, j) => b.classList.toggle('active', j === active));
    if (scroll) shown[active]?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (v: string) => {
    closePopup();
    anchor.focus();
    onPick(v);
  };
  const render = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const text = (it: MenuItem) => `${it.label} ${it.value} ${it.note ?? ''}`.toLowerCase();
    list.replaceChildren();
    shown = [];
    let group = '';
    for (const it of items.filter((it) => words.every((w) => text(it).includes(w)))) {
      if (it.group && it.group !== group && !opts.grid) list.append(el('div', { className: 'preset-group', textContent: (group = it.group) }));
      const b = el('button', { type: 'button', className: opts.grid ? 'brush-tile' : 'preset-item', role: 'option', ariaSelected: String(it.value === opts.current), title: it.note ?? it.label });
      if (it.image) b.append(it.image());
      b.append(el('span', { className: opts.grid ? '' : 'preset-name', textContent: it.label }));
      if (it.note && !opts.grid) b.append(el('span', { className: 'preset-note', textContent: it.note }));
      b.classList.toggle('on', it.value === opts.current);
      b.onclick = () => pick(it.value);
      b.onpointermove = () => highlight(shown.indexOf(b), false);
      list.append(b);
      shown.push(b);
    }
    empty.hidden = shown.length > 0;
    const cur = shown.findIndex((b) => b.ariaSelected === 'true');
    highlight(words.length || cur < 0 ? 0 : cur);
  };
  search.oninput = render;
  search.onkeydown = (e) => {
    const cols = opts.grid ? 2 : 1;
    const step = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: opts.grid ? 1 : 0, ArrowLeft: opts.grid ? -1 : 0 }[e.key];
    if (step) {
      e.preventDefault();
      highlight(active + step);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      shown[active]?.click();
    }
  };
  const box = el('div', { className: 'menu' }, search, list, empty);
  if (togglePopup(anchor, box, { width: opts.width ?? 260, className: `menu-pop ${opts.className ?? ''}` })) {
    render();
    repositionPopup();
    search.focus();
  }
}

/**
 * In each collapsible section (`details.group`) under `root` whose first
 * setting is a checkbox turning the whole section on or off, put that
 * checkbox (and its ? button) on the section's title line, before the
 * title, so the section is one line shorter. Its own label text becomes
 * the box's tooltip and accessible name. Ticking it doesn't fold or unfold
 * the section; clicking the title still does.
 */
export function checksIntoTitles(root: ParentNode) {
  for (const d of root.querySelectorAll<HTMLDetailsElement>('details.group')) {
    const summary = d.querySelector<HTMLElement>(':scope > summary');
    const body = summary?.nextElementSibling;
    const first = body?.firstElementChild as HTMLElement | null | undefined;
    if (!summary || !first || summary.querySelector('.title-check')) continue;
    const label = first.matches('label.check') ? first : first.matches('.check-help') ? first.querySelector<HTMLElement>(':scope > label.check') : null;
    const box = label?.querySelector<HTMLInputElement>('input[type=checkbox]');
    if (!label || !box) continue;
    const name = label.textContent?.trim() ?? '';
    box.classList.add('title-check');
    box.setAttribute('aria-label', name);
    box.title = name;
    // A click on the box ticks it, without the summary folding the section.
    box.addEventListener('click', (e) => e.stopPropagation());
    summary.insertBefore(box, summary.firstChild);
    const help = first.matches('.check-help') ? first.querySelector<HTMLElement>(':scope > .help') : null;
    if (help) {
      help.classList.add('title-help');  // (its click doesn't fold the section: it prevents the default)
      const hint = summary.querySelector(':scope > .hint');
      summary.insertBefore(help, hint);
    }
    first.remove();
  }
}
