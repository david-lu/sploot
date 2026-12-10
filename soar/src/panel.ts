/**
 * soar's options, in a panel docked at the right as sploot's demo and monet
 * have theirs (demo/visual-panel.ts: the same look, sections that fold, and
 * numbers to drag from demo/scrub-number.ts; hidden to a thin rail by its
 * button, and its edge dragged to resize it). The page says what each option
 * is and what changing it does; what's set is kept between visits.
 */
import { scrubNumber, type ScrubOptions } from '../../demo/scrub-number';
import './panel.css';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
};

const KEY = 'soar.panel';
const read = <T>(key: string, or: T): T => { try { return { ...or, ...JSON.parse(localStorage.getItem(key) ?? '{}') }; } catch { return or; } };
const write = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* (not kept, then) */ } };

export interface NumberOption extends Omit<ScrubOptions, 'value' | 'onChange'> { label: string; tip: string; value: number; set: (v: number) => void }
export interface SwitchOption { label: string; tip: string; value: boolean; set: (v: boolean) => void }

export class Panel {
  private controls = el('div', { id: 'controls' });
  private open: Record<string, boolean> = read(KEY + '.open', {});

  constructor() {
    const collapse = el('button', { id: 'collapse', type: 'button' });
    collapse.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
    const resizer = el('div', { id: 'panel-resize', tabIndex: 0, title: 'Drag to resize; double-click for the default width' });
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    const panel = el('aside', { id: 'panel' }, resizer,
      el('header', {}, el('div', { className: 'title' }, el('h1', { className: 'title-name' }, el('span', { className: 'title-text', textContent: 'soar' })), collapse)),
      this.controls);
    panel.setAttribute('aria-label', 'Options');
    // (Nothing done in the panel is the game's: no look-round from a drag in it, no keys from typing in it.)
    for (const type of ['keydown', 'keyup'] as const) panel.addEventListener(type, (e) => { if ((e as KeyboardEvent).code !== 'Escape') e.stopPropagation(); });
    document.body.append(panel);
    dock(collapse, resizer);
  }

  /** A section that folds (and stays as you left it). */
  section(title: string, openByDefault = true) {
    const body = el('div', { className: 'body' });
    const d = el('details', { className: 'group', open: this.open[title] ?? openByDefault }, el('summary', {}, title), body);
    d.addEventListener('toggle', () => { this.open[title] = d.open; write(KEY + '.open', this.open); });
    this.controls.append(d);
    return body;
  }

  /** A number to drag or type. */
  number(into: HTMLElement, o: NumberOption) {
    const scrub = scrubNumber({ ...o, reset: o.reset ?? o.value, title: undefined, onChange: o.set });
    into.append(el('div', { className: 'row', title: o.tip }, el('label', { textContent: o.label }), scrub.el));
    return scrub;
  }

  /** A switch. */
  toggle(into: HTMLElement, o: SwitchOption) {
    const box = el('input', { type: 'checkbox', checked: o.value });
    box.addEventListener('change', () => { o.set(box.checked); box.blur(); });
    const label = el('label', { textContent: o.label });
    label.addEventListener('click', () => box.click());
    into.append(el('div', { className: 'row', title: o.tip }, label, box));
    return box;
  }

  /** A colour. */
  colour(into: HTMLElement, o: { label: string; tip: string; value: string; set: (v: string) => void }) {
    const pick = el('input', { type: 'color', value: o.value });
    pick.addEventListener('input', () => o.set(pick.value));
    pick.addEventListener('change', () => pick.blur());
    into.append(el('div', { className: 'row', title: o.tip }, el('label', { textContent: o.label }), pick));
    return pick;
  }

  tip(into: HTMLElement, text: string) { into.append(el('p', { className: 'tip', textContent: text })); }
}

/** Hidden and shown by its button, resized by its edge (as demo/visual-panel.ts's dockPanel). */
function dock(collapse: HTMLElement, resizer: HTMLElement) {
  const WIDTH = 300, MIN = 240;
  const max = () => Math.max(MIN, Math.min(640, window.innerWidth * 0.6));
  const state = read(KEY, { width: WIDTH, collapsed: false });
  const root = document.documentElement;
  const apply = () => {
    const w = Math.round(Math.min(Math.max(state.width, MIN), max()));
    root.style.setProperty('--panel-open-w', `${w}px`);
    root.classList.toggle('panel-collapsed', state.collapsed);
    collapse.setAttribute('aria-expanded', String(!state.collapsed));
    collapse.title = state.collapsed ? 'Show the options' : 'Hide the options';
    collapse.setAttribute('aria-label', collapse.title);
    window.dispatchEvent(new Event('resize'));
  };
  apply();
  collapse.onclick = () => { state.collapsed = !state.collapsed; apply(); write(KEY, state); collapse.blur(); };
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add('dragging');
    root.classList.add('panel-resizing');
    const move = (m: PointerEvent) => { state.width = Math.min(Math.max(window.innerWidth - m.clientX, MIN), max()); apply(); };
    const up = () => { resizer.removeEventListener('pointermove', move); resizer.classList.remove('dragging'); root.classList.remove('panel-resizing'); write(KEY, state); };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up, { once: true });
    resizer.addEventListener('pointercancel', up, { once: true });
  });
  resizer.ondblclick = () => { state.width = WIDTH; apply(); write(KEY, state); };
}
