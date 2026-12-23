import {
  COLOR_CHANNELS, MAX_RULE_GROUPS, MAX_RULES, conditionGroups,
  type BrushCondition, type BrushRule, type ChannelRange, type ColorChannel, type ColorCondition, type SplootViewer,
} from '../src';
import { brushPicker, unobserve } from './brush-picker';
import { sortable } from './sortable';
import { plainFormat, plainParse, scrubNumber } from './scrub-number';
import { openBrushStudio } from './brush-studio';

export const CONDITION_HELP =
  'ratio: 3D elongation, longest / middle axis (10 = a 10:1 needle). opacity: 0-1. ' +
  'rank: elongation rank in the scene, 0-1 (0.7 = longer than 70% of its splats). ' +
  'colour: ranges of hue, saturation, brightness, lightness and opacity, each switched on or off. ' +
  'Conditions joined by "and" must all hold; "or" starts another set that can hold instead.';

type On = BrushCondition['on'];
const QUANTITIES: { on: On; label: string; title: string; min: number; max: number; step: number; value: number }[] = [
  { on: 'ratio', label: 'ratio', title: 'Elongation, longest / middle axis: 1 is round, 10 a 10:1 needle. Type 5:2 or 2.5', min: 1, max: 1000, step: 0.1, value: 10 },
  { on: 'rank', label: 'rank', title: 'Elongation as a 0-1 rank in the scene: 0.7 = longer than 70% of its splats', min: 0, max: 1, step: 0.01, value: 0.5 },
  { on: 'opacity', label: 'opacity', title: 'The splat\'s opacity, 0-1', min: 0, max: 1, step: 0.01, value: 0.5 },
  { on: 'color', label: 'colour', title: 'The splat\'s colour: switch on the channels to test, each with a range', min: 0, max: 0, step: 0, value: 0 },
];
const CHANNELS: Record<ColorChannel, { label: string; title: string; max: number; step: number; start: ChannelRange; unit?: string }> = {
  hue: { label: 'Hue', title: 'In degrees: 0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta. From more than to less wraps past red (330 to 30 is the reds). Greys have no hue', max: 360, step: 1, start: { min: 0, max: 60 }, unit: '°' },
  saturation: { label: 'Saturation', title: 'How colourful, 0 (grey) to 1, as on a colour picker', max: 1, step: 0.01, start: { min: 0.3, max: 1 } },
  brightness: { label: 'Brightness', title: 'Brightness, 0 (black) to 1, as on a colour picker (a pure red is 1)', max: 1, step: 0.01, start: { min: 0.5, max: 1 } },
  lightness: { label: 'Lightness', title: 'How light it looks, 0 (black) to 1 (white): yellow looks lighter than blue', max: 1, step: 0.01, start: { min: 0.5, max: 1 } },
  opacity: { label: 'Opacity', title: 'The splat\'s opacity, 0-1', max: 1, step: 0.01, start: { min: 0, max: 0.5 } },
};
const DEFAULT_CONDITION: BrushCondition = { on: 'ratio', op: '>', value: 10 };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

/** A number, or a ratio like 5:2. */
function parseValue(text: string): number | undefined {
  const m = /^\s*([\d.]+)\s*:\s*([\d.]+)\s*$/.exec(text);
  if (!m) return plainParse(text);
  const v = Number(m[1]) / Number(m[2]);
  return Number.isFinite(v) ? v : undefined;
}

const pct = (v: number) => (v > 0 && v < 0.005 ? '<1%' : `${Math.round(v * 100)}%`);

/** A colour condition's channels: each switched on or off, with its range. */
function colorChannels(c: ColorCondition, change: (c: ColorCondition) => void) {
  const rows = COLOR_CHANNELS.map((ch) => {
    const k = CHANNELS[ch];
    const r = c[ch];
    const active = !!r && !r.off;
    const box = el('input', { type: 'checkbox', checked: active, title: `Test the ${k.label.toLowerCase()}` });
    box.onchange = () => {
      const next: ColorCondition = { ...c, [ch]: box.checked ? { ...(r ?? k.start), off: undefined } : r ? { ...r, off: true } : undefined };
      // Keep a condition testing something.
      if (!COLOR_CHANNELS.some((x) => next[x] && !next[x]!.off)) { box.checked = true; return; }
      change(next);
    };
    const range = r ?? k.start;
    const end = (which: 'min' | 'max') => scrubNumber({
      value: range[which], min: 0, max: k.max, step: k.step, live: false, label: `${k.label} ${which === 'min' ? 'from' : 'to'}`,
      format: k.unit ? (v) => `${v}${k.unit}` : plainFormat,
      onChange: (v) => {
        let next = { ...range, [which]: v, off: undefined };
        // Only hue can wrap; the others' ends stay in order.
        if (ch !== 'hue' && next.min > next.max) next = which === 'min' ? { ...next, max: v } : { ...next, min: v };
        change({ ...c, [ch]: next });
      },
    });
    const from = end('min'), to = end('max');
    const row = el('div', { className: `cond-channel${active ? '' : ' inactive'}`, title: k.title },
      box, el('span', { textContent: k.label }), from.el, el('span', { className: 'to', textContent: 'to' }), to.el);
    return ch === 'hue' ? [row, hueStrip(range)] : [row];
  });
  return el('div', { className: 'cond-channels' }, ...rows.flat());
}

/** The hues a range takes, on the hue wheel laid flat. */
function hueStrip({ min, max }: ChannelRange) {
  const strip = el('span', { className: 'hue-strip' });
  const stops = Array.from({ length: 7 }, (_, i) => `hsl(${i * 60} 85% 55%) ${(i / 6) * 100}%`).join(', ');
  const a = (min / 360) * 100, b = (max / 360) * 100;
  // Shade what's out of the range.
  const out = '#fffaf2d9';
  const mask = min <= max
    ? `linear-gradient(90deg, ${out} ${a}%, transparent ${a}% ${b}%, ${out} ${b}%)`
    : `linear-gradient(90deg, transparent ${b}%, ${out} ${b}% ${a}%, transparent ${a}%)`;
  strip.style.background = `${mask}, linear-gradient(90deg, ${stops})`;
  return strip;
}

/**
 * The brush rules editor: a card per rule (drag its handle, or use the
 * arrow keys on it, to reorder), each with its brush, its conditions joined
 * by and/or, the share of splats it paints and its own brush settings; then the
 * default brush for the rest.
 */
export function ruleEditor(viewer: SplootViewer) {
  const list = el('div', { className: 'rules' });
  const add = el('button', { type: 'button', className: 'small-button', textContent: '+ Add rule' });
  add.onclick = () => set([...viewer.brush.rules, { brush: 'pencil', when: [{ ...DEFAULT_CONDITION }] }]);
  const limit = el('span', { className: 'rules-limit' });

  function pickerFor(k?: number) {
    const rule = k === undefined ? undefined : viewer.brush.rules[k];
    function open(settings: boolean, target?: 'head' | 'texture' | 'abr' | File[]) {
      const current = k === undefined ? undefined : viewer.brush.rules[k];
      const dialog = openBrushStudio(current?.brush ?? viewer.brush.shape, current ? current.tip : viewer.brush.tip, settings, (shape, tip) => {
        if (k === undefined) viewer.setBrush({ shape, tip });
        else viewer.setBrush({ rules: viewer.brush.rules.map((x, j) => j === k ? { ...x, brush: shape, tip } : x) });
      }, k === undefined ? 'Otherwise' : 'Rule ' + (k + 1), target);
      // Only the dialog needs a live preview during a slider drag.
      dialog.addEventListener('close', () => {
        const chosen = k === undefined ? undefined : viewer.brush.rules[k];
        picker.set(chosen?.brush ?? viewer.brush.shape, chosen ? chosen.tip : viewer.brush.tip);
      }, { once: true });
    }
    const picker = brushPicker(rule?.brush ?? viewer.brush.shape, rule ? rule.tip : viewer.brush.tip, open);
    return { ...picker, open };
  }
  const otherwisePicker = pickerFor();
  const otherwiseShare = el('span', { className: 'rule-share', title: 'Share of splats no rule takes' });
  const otherwise = el('div', { className: 'rule otherwise' },
    el('div', { className: 'rule-head' }, el('span', { className: 'rule-label', textContent: 'Otherwise' }), otherwisePicker.el, otherwiseShare),
    otherwisePicker.settings);

  const root = el('div', { className: 'rule-editor' },
    el('div', { className: 'rules-head', title: CONDITION_HELP }, 'Rules, top first: the first that matches picks the brush'),
    list,
    el('div', { className: 'inline spread' }, add, limit),
    otherwise,
    el('div', { className: 'brush-imports' },
      ...([['head', '+ Tip'], ['texture', '+ Texture'], ['abr', 'Import ABR']] as const).map(([target, label]) =>
        el('button', { className: 'small-button', type: 'button', textContent: label, onclick: () => otherwisePicker.open(false, target) }))));

  function set(next: BrushRule[]) {
    viewer.setBrush({ rules: next });
    render();
  }

  function render() {
    const rules = viewer.brush.rules;
    // Changes start from the rules as they are now, not as they were when the
    // cards were drawn: brush settings change them without redrawing.
    const setRule = (k: number, f: (r: BrushRule) => BrushRule) => set(viewer.brush.rules.map((x, j) => (j === k ? f(x) : x)));
    const groups = rules.reduce((n, r) => n + (r.off ? 0 : conditionGroups(r).length), 0);
    const full = groups >= MAX_RULE_GROUPS;
    unobserve(list);
    list.replaceChildren(...rules.map((r, k) => card(r, k)));
    add.disabled = rules.length >= MAX_RULES || full;
    limit.textContent = rules.length >= MAX_RULES ? `${MAX_RULES} rules at most` : full ? `${MAX_RULE_GROUPS} "or" sets at most` : '';
    otherwisePicker.set(viewer.brush.shape, viewer.brush.tip);
    refreshShares();

    function card(r: BrushRule, k: number) {
      const when = r.when ?? [];
      const handle = el('button', {
        type: 'button', className: 'rule-handle',
        title: 'Drag to reorder (or focus and use ↑ ↓)', ariaLabel: `Rule ${k + 1}: drag or use the arrow keys to move it`,
      });
      handle.append(el('span', { className: 'n', textContent: String(k + 1) }), el('span', { className: 'grip', textContent: '⠿' }));
      const picker = pickerFor(k);
      const share = el('span', { className: 'rule-share', title: 'Share of splats this rule paints (rules above it take theirs first)' });
      share.dataset.rule = String(k);
      const onOff = el('input', { type: 'checkbox', className: 'rule-on', checked: !r.off, title: 'On: this rule paints its splats. Off: it\'s kept but paints nothing' });
      onOff.onchange = () => setRule(k, (r) => ({ ...r, off: onOff.checked ? undefined : true }));
      const del = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: 'Remove this rule' });
      del.onclick = () => set(viewer.brush.rules.filter((_, j) => j !== k));

      const conds = when.map((c, ci) => {
        const change = (next: BrushCondition | null) => {
          let w = next ? when.map((x, j) => (j === ci ? next : x)) : when.filter((_, j) => j !== ci);
          if (w[0]?.or) w = [{ ...w[0], or: undefined }, ...w.slice(1)];
          setRule(k, (r) => ({ ...r, when: w }));
        };
        let join: HTMLElement;
        if (ci === 0) {
          join = el('span', { className: 'cond-join first', textContent: 'when' });
        } else {
          join = el('button', {
            type: 'button', className: `cond-join${c.or ? ' or' : ''}`, textContent: c.or ? 'or' : 'and',
            title: c.or ? 'Click for "and"' : 'Click for "or"',
            disabled: !c.or && full,
          });
          join.onclick = () => change({ ...c, or: c.or ? undefined : true });
        }
        const q = QUANTITIES.find((q) => q.on === c.on) ?? QUANTITIES[0];
        const on = el('select', { title: q.title });
        for (const q of QUANTITIES) on.append(el('option', { value: q.on, textContent: q.label }));
        on.value = c.on;
        on.onchange = () => {
          const to = QUANTITIES.find((q) => q.on === on.value) ?? QUANTITIES[0];
          change(to.on === 'color'
            ? { on: 'color', or: c.or, hue: { ...CHANNELS.hue.start } }
            : { on: to.on, op: c.on === 'color' ? '>' : c.op, value: to.value, or: c.or });
        };
        const x = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: 'Remove this condition' });
        x.onclick = () => change(null);
        if (c.on === 'color') {
          return el('div', { className: `cond color${c.or ? ' or' : ''}` }, join, on, x, colorChannels(c, (next) => change(next)));
        }
        const op = el('button', { type: 'button', className: 'cond-op', textContent: c.op, title: c.op === '>' ? 'more than (click for less than)' : 'less than (click for more than)' });
        op.onclick = () => change({ ...c, op: c.op === '>' ? '<' : '>' });
        // Changes on release: a change redraws the rules.
        const value = scrubNumber({
          value: c.value, min: q.min, max: q.max, step: q.step, snap: false, live: false, label: q.label,
          format: plainFormat, parse: c.on === 'ratio' ? parseValue : plainParse,
          onChange: (v) => change({ ...c, value: v }),
        });
        return el('div', { className: `cond${c.or ? ' or' : ''}` }, join, on, op, value.el, x);
      });
      const addAnd = el('button', { type: 'button', className: 'small-button', textContent: '+ condition', title: 'Joined by "and"; click the chip between two conditions for "or"' });
      addAnd.onclick = () => setRule(k, (r) => ({ ...r, when: [...when, { ...(when[when.length - 1] ?? DEFAULT_CONDITION), or: undefined }] }));

      const node = el('div', { className: `rule${r.off ? ' off' : ''}` },
        el('div', { className: 'rule-head' }, handle, picker.el, onOff, share, del),
        el('div', { className: 'conds' },
          ...(when.length ? conds : [el('div', { className: 'cond-none', textContent: 'every splat' })]),
          el('div', { className: 'inline cond-add' }, addAnd)),
        picker.settings);
      node.dataset.k = String(k);
      sortable(list, node, handle, k, (from, to) => {
        const rules = viewer.brush.rules;
        const order = rules.map((_, j) => j);
        order.splice(to, 0, order.splice(from, 1)[0]);
        set(order.map((j) => rules[j]));
      });
      return node;
    }
  }

  /** Each rule's share of the splats, and what's left for the default brush. */
  let counting: AbortController | undefined;
  async function refreshShares() {
    counting?.abort();
    counting = new AbortController();
    const { signal } = counting;
    showShares(null);
    try {
      const shares = await viewer.ruleSharesAsync(signal);
      if (!signal.aborted) showShares(shares);
    } catch (error) {
      if (!signal.aborted) console.warn('Could not count brush rules', error);
    }
  }

  function showShares(shares: number[] | null) {
    for (const s of list.querySelectorAll<HTMLElement>('.rule-share')) {
      const v = shares?.[Number(s.dataset.rule)];
      s.textContent = v === undefined ? '' : pct(v);
      s.classList.toggle('none', v === 0);
    }
    const rest = shares?.[shares.length - 1];
    otherwiseShare.textContent = rest === undefined ? '' : pct(rest);
  }

  render();
  return { el: root, render, refreshShares, importAbr: (files: File[]) => otherwisePicker.open(false, files) };
}
