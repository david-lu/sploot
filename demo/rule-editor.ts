import {
  COLOR_CHANNELS, MAX_RULE_GROUPS, MAX_RULES,
  type BrushCondition, type BrushRule, type ChannelRange, type ColorChannel, type ColorCondition, type SplootViewer,
} from '../src';
import { ruleBoxes, screenRule } from '../src/rules';
import { conditionDrag } from './condition-drag';
import { helpButton } from './popup';
import { brushPicker, unobserve } from './brush-picker';
import { sortable } from './sortable';
import { plainFormat, plainParse, scrubNumber } from './scrub-number';
import { openBrushStudio } from './brush-studio';

export const CONDITION_HELP =
  'Each block tests one thing. Click > or < to flip the comparison. Drag a number or click to type.\n\n' +
  'AND needs both tests. OR needs either. Click to switch. AND runs first. Groups work like parentheses and run before the blocks outside. Drag the grip to move a block into or out of a group.\n\n' +
  'Screen angle runs counter-clockwise from 0° (horizontal) through 90° (vertical) to 180° (horizontal again). Screen size measures the long axis in pixels before painting.\n\n' +
  'Random gives each splat one stable number from 0 to 1. Random > 0.7 picks about 30%.';

type On = Exclude<BrushCondition['on'], 'group'>;
const QUANTITIES: { on: On; label: string; title: string; min: number; max: number; step: number; value: number; unit?: string }[] = [
  { on: 'ratio', label: 'ratio', title: 'Elongation, longest / middle axis: 1 is round, 10 a 10:1 needle. Type 5:2 or 2.5', min: 1, max: 1000, step: 0.1, value: 10 },
  { on: 'rank', label: 'rank', title: 'Elongation as a 0-1 rank in the scene: 0.7 = longer than 70% of its splats', min: 0, max: 1, step: 0.01, value: 0.5 },
  { on: 'opacity', label: 'opacity', title: 'The splat\'s opacity, 0-1', min: 0, max: 1, step: 0.01, value: 0.5 },
  { on: 'screenAngle', label: 'screen angle', title: 'Long axis on screen, counter-clockwise. 0° horizontal, 90° vertical, 180° horizontal again', min: 0, max: 180, step: 1, value: 45, unit: '°' },
  { on: 'screenSize', label: 'screen size', title: 'Length of the projected splat in CSS pixels, before painting', min: 0, max: 4096, step: 1, value: 20, unit: 'px' },
  { on: 'random', label: 'random', title: 'One stable number per splat. Greater than 0.7 picks about 30%', min: 0, max: 1, step: 0.01, value: 0.7 },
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

/** A draft per card. Every edit commits the whole tree and redraws it. */
function conditionBlocks(when: BrushCondition[], save: (when: BrushCondition[], focus?: number) => void) {
  const draft = structuredClone(when);
  function tidy(items: BrushCondition[]): BrushCondition[] {
    const kept = items.filter(c => {
      if (c.on !== 'group') return true;
      c.when = tidy(c.when);
      return c.when.length > 0;
    });
    if (kept.length) delete kept[0].or;
    return kept;
  }
  // Grips follow tree order. Restore keyboard focus even across group boundaries.
  const blocks = (items: BrushCondition[]): BrushCondition[] =>
    items.flatMap(c => c.on === 'group' ? [c, ...blocks(c.when)] : [c]);
  function commit(focus?: BrushCondition) {
    const next = tidy(draft);
    save(next, focus && blocks(next).indexOf(focus));
  }
  const drag = conditionDrag(commit);
  function stack(items: BrushCondition[], parent?: ReturnType<typeof drag.stack>) {
    const list = el('div', { className: 'cond-stack' });
    const here = drag.stack(list, items, parent);
    items.forEach((c, i) => {
      const change = (next: BrushCondition) => {
        items[i] = next;
        commit();
      };
      const grip = drag.handle(here, i);
      const join = i === 0
        ? el('span', { className: 'cond-join first', textContent: parent ? '' : 'when' })
        : el('button', {
          type: 'button', className: 'cond-join' + (c.or ? ' or' : ''), textContent: c.or ? 'OR' : 'AND',
          title: c.or ? 'Either can match. Click for AND' : 'Both must match. Click for OR',
          onclick: () => change({ ...c, or: c.or ? undefined : true }),
        });
      const remove = c.on === 'group' ? 'Remove group and its conditions' : 'Remove condition';
      const x = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: remove, ariaLabel: remove,
        onclick: () => { items.splice(i, 1); commit(); } });
      if (c.on === 'group') {
        const ungroup = el('button', { type: 'button', className: 'ungroup', textContent: 'Ungroup',
          title: 'Remove the parentheses and keep these conditions',
          onclick: () => {
            const inner = c.when;
            if (inner.length) inner[0].or = c.or;
            items.splice(i, 1, ...inner);
            commit();
          } });
        const header = el('div', { className: 'cond-group-head' }, grip, join,
          el('span', { className: 'paren', textContent: '(' }), 'Group', ungroup, x);
        list.append(el('div', { className: 'cond-block cond-group', role: 'group', ariaLabel: 'Condition group' },
          header, stack(c.when, here)));
        return;
      }
      const q = QUANTITIES.find(q => q.on === c.on) ?? QUANTITIES[0];
      const on = el('select', { title: q.title, ariaLabel: 'Condition' });
      for (const q of QUANTITIES) on.append(el('option', { value: q.on, textContent: q.label, title: q.title }));
      on.value = c.on;
      on.onchange = () => {
        const to = QUANTITIES.find(q => q.on === on.value)!;
        change(to.on === 'color'
          ? { on: 'color', or: c.or, hue: { ...CHANNELS.hue.start } }
          : { on: to.on, op: c.on === 'color' ? '>' : c.op, value: to.value, or: c.or });
      };
      const field = el('span', { className: 'cond-field' }, on);
      if (c.on === 'color') {
        list.append(el('div', { className: 'cond-block cond color' }, grip, join, field, x, colorChannels(c, change)));
        return;
      }
      const op = el('button', { type: 'button', className: 'cond-op', textContent: c.op,
        title: c.op === '>' ? 'Greater than. Click for less than' : 'Less than. Click for greater than',
        onclick: () => change({ ...c, op: c.op === '>' ? '<' : '>' }) });
      const value = scrubNumber({
        value: c.value, min: q.min, max: q.max, step: q.step, snap: false, live: false, label: q.label,
        speed: c.on === 'screenSize' ? 1 : undefined,
        format: v => plainFormat(v) + (q.unit ?? ''), parse: c.on === 'ratio' ? parseValue : plainParse,
        onChange: v => change({ ...c, value: v }),
      });
      list.append(el('div', { className: 'cond-block cond' }, grip, join, field, op, value.el, x));
    });

    const add = el('button', { type: 'button', className: 'add-test', textContent: '+ condition',
      title: 'Add a test here. Click AND to switch to OR',
      onclick: () => {
        const last = items[items.length - 1];
        items.push(last && last.on !== 'group' ? { ...last, or: undefined } : { ...DEFAULT_CONDITION });
        commit();
      } });
    const group = el('button', { type: 'button', className: 'add-group', textContent: '+ group',
      title: 'Add a pair of conditions in parentheses. Starts with near-horizontal angles',
      onclick: () => {
        items.push({ on: 'group', when: [
          { on: 'screenAngle', op: '<', value: 15 },
          { on: 'screenAngle', op: '>', value: 165, or: true },
        ] });
        commit();
      } });
    const actions = el('div', { className: 'cond-add' }, add, group);
    if (items.length > 1) actions.append(el('button', { type: 'button', className: 'wrap-group', textContent: 'Group all',
      title: 'Put parentheses around all the blocks at this level',
      onclick: () => {
        items.push({ on: 'group', when: items.splice(0) });
        commit();
      } }));
    if (parent) actions.prepend(el('span', { className: 'paren', textContent: ')' }));
    if (!items.length) list.append(el('div', { className: 'cond-none', textContent: 'Every splat' }));
    list.append(actions);
    return list;
  }
  return stack(draft);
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
  const limit = el('span', { className: 'rules-limit', role: 'status' });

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

  const scope = el('span', { className: 'rules-scope', title: 'Percentages count scene splats with centres in view. They update when the camera stops.' });
  const root = el('div', { className: 'rule-editor' },
    el('div', { className: 'rules-head' }, 'First matching rule wins', helpButton('brush rules', CONDITION_HELP), scope),
    list,
    el('div', { className: 'inline spread' }, add, limit),
    otherwise,
    el('div', { className: 'brush-imports' },
      ...([['head', '+ Tip'], ['texture', '+ Texture'], ['abr', 'Import ABR']] as const).map(([target, label]) =>
        el('button', { className: 'small-button', type: 'button', textContent: label, onclick: () => otherwisePicker.open(false, target) }))));

  const count = (rules: BrushRule[]) => ruleBoxes(rules, MAX_RULE_GROUPS + 1).length;
  function set(next: BrushRule[]) {
    if (count(next) > MAX_RULE_GROUPS && count(viewer.brush.rules) <= MAX_RULE_GROUPS) {
      render();
      limit.textContent = `Too many combinations. Use fewer ORs (max ${MAX_RULE_GROUPS}).`;
      return;
    }
    viewer.setBrush({ rules: next });
    render();
  }

  function render() {
    const rules = viewer.brush.rules;
    // Changes start from the rules as they are now, not as they were when the
    // cards were drawn: brush settings change them without redrawing.
    const setRule = (k: number, f: (r: BrushRule) => BrushRule) => set(viewer.brush.rules.map((x, j) => (j === k ? f(x) : x)));
    const groups = count(rules);
    const dynamic = rules.some(r => !r.off && screenRule(r));
    scope.textContent = dynamic ? 'In view' : '';
    viewer.onViewChange = dynamic ? viewChanged : undefined;
    const full = groups >= MAX_RULE_GROUPS;
    unobserve(list);
    list.replaceChildren(...rules.map((r, k) => card(r, k)));
    add.disabled = rules.length >= MAX_RULES || full;
    limit.textContent = rules.length >= MAX_RULES ? `${MAX_RULES} rules at most` : full ? `${MAX_RULE_GROUPS} combinations max` : '';
    otherwisePicker.set(viewer.brush.shape, viewer.brush.tip);
    refreshShares();

    function card(r: BrushRule, k: number) {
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

      const node = el('div', { className: `rule${r.off ? ' off' : ''}` },
        el('div', { className: 'rule-head' }, handle, picker.el, onOff, share, del),
        conditionBlocks(r.when ?? [], (when, focus) => {
          setRule(k, r => ({ ...r, when }));
          if (focus !== undefined) list.children[k]?.querySelectorAll<HTMLElement>('.block-grip')[focus]?.focus();
        }),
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
  let recount: number | undefined;
  function viewChanged() {
    counting?.abort();
    window.clearTimeout(recount);
    recount = window.setTimeout(refreshShares, 220);
  }
  async function refreshShares() {
    window.clearTimeout(recount);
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
