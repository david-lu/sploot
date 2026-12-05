import { brushPresets } from '../src';
import { USER, userPresets } from './presets';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

/** What each built-in preset is called here, and what it looks like. */
const INFO: Record<string, [string, string]> = {
  mixed: ['Mixed', 'Oil strokes; pencil for very long splats, watercolour for faint ones, charcoal dry brush for long ones, blots for round ones'],
  impressionist: ['Impressionist', 'Charcoal-grained splatter strokes, one brush throughout'],
  splatter: ['Splatter', 'Ink splats and spatter'],
  watercolor: ['Watercolour', 'Soft washes with pooled rims'],
  pencil: ['Pencil', 'Lines, crosshatching and scribbles'],
  dryBrush: ['Dry brush', 'Streaky dry brush with charcoal grain'],
  graphic: ['Graphic', 'Upright cut-out squares, with halftone'],
  hatching: ['Hatching', 'Fine strokes, all at 45°'],
};

interface Item { value: string; label: string; note: string; group: 'Built-in' | 'Yours' }

/**
 * The preset menu: a button with the current preset that opens a list you
 * can search (by name or description) and pick from with the mouse or the
 * arrow keys and Enter.
 */
/**
 * The preset menu. `onNew` makes a preset of yours from the brush as it is
 * now, under a name typed in the menu; it returns why it couldn't, or null.
 */
export function presetPicker(onPick: (value: string) => void, onNew: (name: string) => string | null) {
  let value = '';
  const name = el('span', { className: 'preset-name' });
  const note = el('span', { className: 'preset-note' });
  const button = el('button', { type: 'button', className: 'preset-button', ariaHasPopup: 'listbox', ariaExpanded: 'false', title: 'Choose a preset' },
    el('span', { className: 'preset-text' }, name, note), el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  const search = el('input', { type: 'search', className: 'preset-search', placeholder: 'Search presets…', ariaLabel: 'Search presets' });
  const list = el('div', { className: 'preset-list', role: 'listbox' });
  const empty = el('div', { className: 'preset-empty', textContent: 'No preset matches' });
  // New preset: a row at the bottom that turns into a name field.
  const newButton = el('button', { type: 'button', className: 'preset-new', textContent: '+ New preset…', title: 'Keep everything in the panel but the Background and Rendering sections as it is now as a new preset of yours (in this browser)' });
  const newName = el('input', { type: 'text', className: 'preset-search', placeholder: 'Name of the new preset', ariaLabel: 'Name of the new preset', maxLength: 60 });
  const newError = el('div', { className: 'preset-error', hidden: true });
  const newForm = el('form', { className: 'preset-new-form', hidden: true }, newName,
    el('button', { type: 'submit', className: 'small-button', textContent: 'Create' }));
  const showNew = (on: boolean) => {
    newButton.hidden = on;
    newForm.hidden = !on;
    newError.hidden = true;
    if (on) {
      newName.value = '';
      newName.focus();
    }
  };
  newButton.onclick = () => showNew(true);
  newForm.onsubmit = (e) => {
    e.preventDefault();
    const n = newName.value.trim();
    if (!n) return newName.focus();
    const err = onNew(n);
    if (err) {
      newError.textContent = err;
      newError.hidden = false;
      newName.focus();
      return;
    }
    open(false);
    button.focus();
  };
  newName.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      showNew(false);
      search.focus();
    }
  };
  const pop = el('div', { className: 'preset-pop', hidden: true }, search, list, empty, el('div', { className: 'preset-foot' }, newButton, newForm, newError));
  const root = el('div', { className: 'preset-picker' }, button, pop);

  const items = (): Item[] => [
    ...Object.keys(brushPresets).map((k) => ({ value: k, label: INFO[k]?.[0] ?? k, note: INFO[k]?.[1] ?? '', group: 'Built-in' as const })),
    ...Object.keys(userPresets()).sort().map((k) => ({ value: USER + k, label: k, note: 'Saved in this browser', group: 'Yours' as const })),
  ];
  let shown: HTMLButtonElement[] = [];
  let active = 0;

  // Keys and opening scroll the highlighted item into view; hovering doesn't (it would
  // move the list under the mouse).
  const highlight = (i: number, scroll = true) => {
    active = Math.max(0, Math.min(i, shown.length - 1));
    shown.forEach((b, j) => b.classList.toggle('active', j === active));
    if (scroll) shown[active]?.scrollIntoView({ block: 'nearest' });
  };

  const render = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const match = (it: Item) => words.every((w) => `${it.label} ${it.value} ${it.note}`.toLowerCase().includes(w));
    list.replaceChildren();
    shown = [];
    let group = '';
    // Matches by name first, then those only in their description; groups stay together.
    const byName = (it: Item) => (words.every((w) => `${it.label} ${it.value}`.toLowerCase().includes(w)) ? 0 : 1);
    const found = items().filter(match).sort((a, b) => Number(a.group === 'Yours') - Number(b.group === 'Yours') || byName(a) - byName(b));
    for (const it of found) {
      if (it.group !== group) list.append(el('div', { className: 'preset-group', textContent: (group = it.group) }));
      const b = el('button', { type: 'button', className: 'preset-item', role: 'option', ariaSelected: String(it.value === value) },
        el('span', { className: 'preset-name', textContent: it.label }), el('span', { className: 'preset-note', textContent: it.note }));
      b.onclick = () => pick(it.value);
      b.onpointermove = () => highlight(shown.indexOf(b), false);
      list.append(b);
      shown.push(b);
    }
    empty.hidden = shown.length > 0;
    const cur = shown.findIndex((b) => b.ariaSelected === 'true');
    highlight(words.length || cur < 0 ? 0 : cur);
  };

  const open = (on: boolean) => {
    pop.hidden = !on;
    button.ariaExpanded = String(on);
    root.classList.toggle('open', on);
    if (on) {
      search.value = '';
      showNew(false);
      render();
      search.focus();
    }
  };
  const pick = (v: string) => {
    open(false);
    button.focus();
    onPick(v);
  };

  button.onclick = () => open(pop.hidden === true);
  search.oninput = render;
  search.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      highlight(active + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      shown[active]?.click();
    }
  };
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      e.stopPropagation();
      open(false);
      button.focus();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && !root.contains(e.target as Node)) open(false);
  });

  /** Show `v` as the current preset ('' for unsaved changes). */
  const set = (v: string) => {
    value = v;
    const it = items().find((i) => i.value === v);
    name.textContent = it ? it.label : 'Unsaved brush';
    note.textContent = it ? it.note : 'Changed since the preset; Save keeps it';
    if (!pop.hidden) render();
  };

  return { el: root, set, get value() { return value; } };
}
