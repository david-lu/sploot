/**
 * soar's options, in a panel docked at the right as sploot's demo and monet
 * have theirs (demo/visual-panel.ts: the same look, sections that fold, and
 * numbers to drag from demo/scrub-number.ts; hidden to a thin rail by its
 * button, and its edge dragged to resize it). The page says what each option
 * is and what changing it does; what's set is kept between visits.
 */
import { togglePopup } from '../../demo/popup';
import { scrubNumber, type ScrubOptions } from '../../demo/scrub-number';
import './panel.css';

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
};

const KEY = 'soar.panel';
const read = <T>(key: string, or: T): T => { try { return { ...or, ...JSON.parse(localStorage.getItem(key) ?? '{}') }; } catch { return or; } };
const write = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* (not kept, then) */ } };

export interface NumberOption extends Omit<ScrubOptions, 'value' | 'onChange'> { label: string; tip: string; value: number; set: (v: number) => void }
interface SliderOption { label: string; tip: string; value: number; set: (v: number) => void }
/** A colour at a place along a gradient (0-1). */
export interface GradientStop { at: number; colour: string }
export interface SwitchOption { label: string; tip: string; value: boolean; set: (v: boolean) => void }
export type Direction = 'toward' | 'away';

function aboutButton() {
  const button = el('button', {
    id: 'about', type: 'button', title: 'About soar', ariaHasPopup: 'dialog', ariaExpanded: 'false',
  }, el('span', { className: 'title-text' }, 'soar'), el('span', { className: 'help', ariaHidden: 'true' }, '?'));
  const link = (href: string, text: string) => el('a', { href, target: '_blank', rel: 'noopener' }, text);
  const source = link('https://github.com/david-lu/sploot/tree/main/soar', 'soar on GitHub');
  const about = el('div', { role: 'dialog', ariaLabel: 'About soar' },
    el('p', {}, 'Fly a wingsuit between towers and ride updrafts above the clouds.'),
    el('div', { className: 'about-links' }, source, link('https://david-lu.com', 'david-lu.com')));
  // The popup lives outside the panel. Tab between links without entering fullscreen.
  about.addEventListener('keydown', e => e.stopPropagation());
  button.onclick = e => {
    const open = togglePopup(button, about, { className: 'soar-about', width: 300 });
    if (open && !e.detail) source.focus();
  };
  return button;
}

export class Panel {
  private style = el('div', { id: 'style-options', role: 'tabpanel' });
  private directional = el('div', { id: 'direction-options', role: 'tabpanel' });
  private pages = el('div', { className: 'panel-scroll' }, this.style, this.directional);
  private changes: (() => void)[] = [];
  get direction(): Direction { return this.directional.dataset.side === 'away' ? 'away' : 'toward'; }
  onDirectionChange(sync: () => void) { this.changes.push(sync); }
  private open: Record<string, boolean> = read(KEY + '.open', {});
  /** Each control by its label: how to show a value in it that was set from elsewhere (a preset). */
  private shows = new Map<string, (v: never) => void>();

  private ranges = new Map<string, [number, number]>();
  inRange(label: string, n: number) {
    const range = this.ranges.get(label);
    return !!range && n >= range[0] && n <= range[1];
  }

  readonly header = el('header');
  private readonly stylePanel = this.settingsPanel('Style');
  readonly qualityPanel = this.settingsPanel('Quality');

  constructor() {
    const controls = el('div', { id: 'controls' }, this.stylePanel.root, this.qualityPanel.root);
    const collapse = el('button', { id: 'collapse', type: 'button' });
    collapse.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
    const resizer = el('div', { id: 'panel-resize', tabIndex: 0, title: 'Drag to resize; double-click for the default width' });
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    this.header.append(el('div', { className: 'title' }, el('h1', { className: 'title-name' }, aboutButton()), collapse));
    const panel = el('aside', { id: 'panel' }, resizer, this.header, controls);
    panel.setAttribute('aria-label', 'Soar options');
    // (Nothing done in the panel is the game's: no look-round from a drag in it, no keys from typing in it.)
    for (const type of ['keydown', 'keyup'] as const) panel.addEventListener(type, (e) => { if ((e as KeyboardEvent).code !== 'Escape') e.stopPropagation(); });
    document.body.append(panel);
    dock(collapse, resizer);
  }

  /** Each panel keeps its own fold state. Closing one gives the other the available height. */
  private settingsPanel(title: 'Style' | 'Quality') {
    const id = title.toLowerCase();
    const key = 'panel.' + id;
    const toggle = el('button', { id: id + '-toggle', type: 'button' }, title);
    const preset = el('div', { id: id + '-preset', className: 'preset' });
    const heading = el('div', { className: 'panel-heading' }, el('h2', {}, toggle), preset);
    const body = el('div', { id: id + '-body', className: 'panel-body' });
    const root = el('section', { id: id + '-panel', className: 'settings-panel' }, heading, body);
    root.setAttribute('aria-labelledby', toggle.id);
    toggle.setAttribute('aria-controls', preset.id + ' ' + body.id);
    const expand = (open: boolean) => {
      toggle.setAttribute('aria-expanded', String(open));
      root.classList.toggle('expanded', open);
      body.hidden = preset.hidden = !open;
    };
    expand(this.open[key] ?? true);
    toggle.onclick = () => {
      this.open[key] = !!body.hidden;
      expand(this.open[key]);
      write(KEY + '.open', this.open);
    };
    return { root, preset, body };
  }

  /** The two directional tabs share one editor. Switching tabs never turns the camera. */
  tabs() {
    const list = el('div', { className: 'view-tabs', role: 'tablist', ariaLabel: 'Style' });
    this.stylePanel.body.append(list, this.pages);
    const views = [
      { id: 'general', name: 'General', pane: this.style, tip: 'Shared style and gameplay settings.' },
      { id: 'toward', name: 'Towards', pane: this.directional, tip: 'Edit the view facing the sun.' },
      { id: 'away', name: 'Away', pane: this.directional, tip: 'Edit the view with the sun behind you.' },
    ];
    const saved = read(KEY + '.tab', { id: 'general' });
    let active = -1;
    const scroll = views.map(() => 0);
    const select = (i: number) => {
      if (i === active) return;
      if (active >= 0) scroll[active] = this.pages.scrollTop;
      active = i;
      const { pane, id } = views[i];
      this.style.hidden = pane !== this.style;
      this.directional.hidden = pane !== this.directional;
      pane.setAttribute('aria-labelledby', tabs[i].id);
      tabs.forEach((tab, j) => {
        tab.setAttribute('aria-selected', String(i === j));
        tab.tabIndex = i === j ? 0 : -1;
      });
      if (pane === this.directional) {
        this.directional.dataset.side = id;
        for (const sync of this.changes) sync();
      }
      this.pages.scrollTop = scroll[i];
      write(KEY + '.tab', { id });
    };
    const tabs = views.map(({ id, pane, tip, name }, i) => {
      const tab = el('button', { type: 'button', role: 'tab', id: 'view-' + id, title: tip }, name);
      tab.setAttribute('aria-controls', pane.id);
      tab.onclick = () => select(i);
      tab.onkeydown = e => {
        const n = tabs.length;
        const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        select(to);
        tabs[to].focus();
      };
      list.append(tab);
      return tab;
    });
    // Older Style and Quality tabs fall back to General.
    select(Math.max(0, views.findIndex(view => view.id === saved.id)));
    return this.stylePanel.preset;
  }

  /** A section that folds (and stays as you left it). */
  section(title: string, openByDefault = true, into = this.style, key = title) {
    const body = el('div', { className: 'body' });
    const d = el('details', { className: 'group', open: this.open[key] ?? openByDefault }, el('summary', {}, title), body);
    d.addEventListener('toggle', () => { this.open[key] = d.open; write(KEY + '.open', this.open); });
    into.append(d);
    return body;
  }

  viewSection(title: string, open = false) {
    return this.section(title, open, this.directional);
  }

  only(into: HTMLElement, side: Direction) {
    const content = el('div', { className: side + '-only' });
    into.append(content);
    return content;
  }

  /** A number to drag or type. */
  number(into: HTMLElement, o: NumberOption) {
    this.ranges.set(o.label, [o.min ?? -Infinity, o.max ?? Infinity]);
    const scrub = scrubNumber({ ...o, reset: o.reset ?? o.value, title: undefined, onChange: o.set });
    into.append(el('div', { className: 'row', title: o.tip }, el('label', { textContent: o.label }), scrub.el));
    this.shows.set(o.label, ((v: number) => scrub.set(v)) as (v: never) => void);
    return scrub;
  }

  /** A fraction displayed and adjusted as a percentage. */
  percentSlider(into: HTMLElement, o: SliderOption) {
    return this.slider(into, { ...o, min: 0, max: 100, step: 1, scale: 100, suffix: '%' });
  }

  /** A slider in whole display units, with room for the widest reading. */
  slider(into: HTMLElement, o: SliderOption & { min: number; max: number; step: number; suffix: string; scale?: number }) {
    const scale = o.scale ?? 1;
    this.ranges.set(o.label, [o.min / scale, o.max / scale]);
    const range = el('input', { type: 'range', min: String(o.min), max: String(o.max), step: String(o.step) });
    range.setAttribute('aria-label', o.label);
    const output = el('output');
    output.style.minWidth = (o.max + o.suffix).length + 'ch';
    const show = (value: number) => {
      range.valueAsNumber = Math.round(value * scale);
      output.value = range.value + o.suffix;
      range.setAttribute('aria-valuetext', output.value);
    };
    show(o.value);
    range.addEventListener('input', () => {
      const value = range.valueAsNumber / scale;
      show(value);
      o.set(value);
    });
    into.append(el('div', { className: 'row slider', title: o.tip }, el('label', { textContent: o.label }), range, output));
    this.shows.set(o.label, show);
    return range;
  }

  /** A button. */
  button(into: HTMLElement, o: { label: string; tip: string; click: (b: HTMLButtonElement) => void }) {
    const b = el('button', { type: 'button', className: 'action', textContent: o.label, title: o.tip });
    b.addEventListener('click', () => {
      o.click(b);
      // Panel controls return keyboard input to the game. Dialogs keep it for navigation.
      if (!b.closest('[role=dialog]')) b.blur();
    });
    into.append(b);
    return b;
  }

  /** A switch. */
  toggle(into: HTMLElement, o: SwitchOption) {
    const box = el('input', { type: 'checkbox', checked: o.value });
    box.setAttribute('aria-label', o.label);
    box.addEventListener('change', () => {
      o.set(box.checked);
      if (!box.closest('[role=dialog]')) box.blur();
    });
    const label = el('label', { textContent: o.label });
    label.addEventListener('click', () => box.click());
    into.append(el('div', { className: 'row', title: o.tip }, label, box));
    this.shows.set(o.label, ((v: boolean) => { box.checked = v; }) as (v: never) => void);
    return box;
  }

  /** A colour. */
  colour(into: HTMLElement, o: { label: string; tip: string; value: string; set: (v: string) => void }) {
    const pick = el('input', { type: 'color', value: o.value });
    pick.setAttribute('aria-label', o.label);
    pick.addEventListener('input', () => o.set(pick.value));
    pick.addEventListener('change', () => pick.blur());
    into.append(el('div', { className: 'row', title: o.tip }, el('label', { textContent: o.label }), pick));
    this.shows.set(o.label, ((v: string) => { pick.value = v; }) as (v: never) => void);
    return pick;
  }

  /** One of a few to pick from (`value` '': none of them, shown as `none`). */
  choice(into: HTMLElement, o: { label: string; tip: string; value: string; choices: string[]; none?: string | false; set: (v: string) => void }) {
    const pick = el('select', {}, ...o.choices.map((c) => el('option', { value: c, textContent: c })));
    pick.setAttribute('aria-label', o.label);
    if (o.none !== false) pick.prepend(el('option', { value: '', disabled: true, textContent: o.none ?? 'Custom' }));
    pick.value = o.value;
    pick.addEventListener('change', () => { if (pick.value) o.set(pick.value); pick.blur(); });
    into.append(el('div', { className: 'row', title: o.tip }, el('label', { textContent: o.label }), pick));
    this.shows.set(o.label, ((v: string) => { pick.value = v; }) as (v: never) => void);
    return pick;
  }

  /**
   * A gradient to set by its colours (as sploot's volumetric bar is): a bar of it with a keypoint under each colour.
   * Click the bar to add one, drag one along to move it or down off the bar to remove it (two are always left),
   * and the one that's picked has its colour beside the bar. `ends` names the bar's two ends.
   */
  gradient(into: HTMLElement, o: { label: string; tip: string; value: GradientStop[]; ends: [string, string]; set: (v: GradientStop[]) => void }) {
    let stops = o.value.map((k) => ({ ...k })), picked = stops[stops.length - 1];
    const bar = el('div', { className: 'grad-bar' }), keys = el('div', { className: 'grad-keys' });
    const colour = el('input', { type: 'color' }), where = el('span', { className: 'grad-where' });
    const mixed = (at: number) => {
      const k = [...stops].sort((a, b) => a.at - b.at);
      if (at <= k[0].at) return k[0].colour;
      for (let i = 1; i < k.length; i++) if (at <= k[i].at) {
        const t = (at - k[i - 1].at) / Math.max(k[i].at - k[i - 1].at, 1e-6), a = parseInt(k[i - 1].colour.slice(1), 16), b = parseInt(k[i].colour.slice(1), 16);
        const ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
        return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
      }
      return k[k.length - 1].colour;
    };
    const draw = () => {
      const k = [...stops].sort((a, b) => a.at - b.at);
      bar.style.background = `linear-gradient(to right, ${k.map((x) => `${x.colour} ${(x.at * 100).toFixed(1)}%`).join(', ')})`;
      keys.replaceChildren(...stops.map((x) => {
        const key = el('div', { className: `grad-key${x === picked ? ' picked' : ''}`, title: 'Drag to move; drag down off the bar (or double-click) to remove' });
        key.style.left = `${x.at * 100}%`;
        key.style.background = x.colour;
        const drop = () => { if (stops.length <= 2) return; stops = stops.filter((y) => y !== x); if (picked === x) picked = stops[stops.length - 1]; draw(); o.set(stops.map((y) => ({ ...y }))); };
        key.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation();
          picked = x;
          key.setPointerCapture(e.pointerId);
          const box = bar.getBoundingClientRect();
          let off = false;
          const move = (m: PointerEvent) => {
            off = m.clientY > box.bottom + 46 && stops.length > 2;
            key.classList.toggle('going', off);
            x.at = Math.min(1, Math.max(0, (m.clientX - box.left) / box.width));
            key.style.left = `${x.at * 100}%`;
            const k2 = [...stops].sort((a, b) => a.at - b.at);
            bar.style.background = `linear-gradient(to right, ${k2.map((y) => `${y.colour} ${(y.at * 100).toFixed(1)}%`).join(', ')})`;
            where.textContent = `${Math.round(x.at * 100)}%`;
            o.set(stops.map((y) => ({ ...y })));
          };
          const up = () => { key.removeEventListener('pointermove', move); if (off) drop(); else draw(); };
          key.addEventListener('pointermove', move);
          key.addEventListener('pointerup', up, { once: true });
          key.addEventListener('pointercancel', up, { once: true });
          draw();
        });
        key.addEventListener('dblclick', (e) => { e.stopPropagation(); drop(); });
        return key;
      }));
      colour.value = picked.colour;
      where.textContent = `${Math.round(picked.at * 100)}%`;
    };
    bar.addEventListener('click', (e) => {
      const box = bar.getBoundingClientRect(), at = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
      picked = { at, colour: mixed(at) };
      stops.push(picked);
      draw(); o.set(stops.map((y) => ({ ...y })));
    });
    colour.addEventListener('input', () => { picked.colour = colour.value; draw(); o.set(stops.map((y) => ({ ...y }))); });
    colour.addEventListener('change', () => colour.blur());
    into.append(el('div', { className: 'grad', title: o.tip },
      el('div', { className: 'grad-head' }, el('label', { textContent: o.label }), el('span', { className: 'grad-pick' }, where, colour)),
      bar, keys,
      el('div', { className: 'grad-ends' }, el('span', { textContent: o.ends[0] }), el('span', { textContent: o.ends[1] }))));
    draw();
    this.shows.set(o.label, ((v: GradientStop[]) => { stops = v.map((k) => ({ ...k })); picked = stops[stops.length - 1]; draw(); }) as (v: never) => void);
  }

  /** A control (by its label) made to show a value that was set from elsewhere; what it sets isn't called. */
  show(label: string, value: number | boolean | string | GradientStop[]) {
    (this.shows.get(label) as ((v: number | boolean | string | GradientStop[]) => void) | undefined)?.(value);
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
