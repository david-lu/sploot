import { MAX_RULE_GROUPS, MAX_RULES, conditionGroups, defaultTip, type BrushCondition, type BrushRule, type BrushShape, type BrushTip, type SplootViewer } from '../src';
import { CUT_OUTS, brushPicker } from './brush-picker';
import { sortable } from './sortable';
import { tipEditor } from './tip-editor';

export const CONDITION_HELP =
  'ratio: 3D elongation, longest / middle axis (10 = a 10:1 needle). opacity: 0-1. ' +
  'rank: elongation rank in the scene, 0-1 (0.7 = longer than 70% of its splats). ' +
  'Conditions joined by "and" must all hold; "or" starts another set that can hold instead.';

const QUANTITIES: { on: BrushCondition['on']; label: string; title: string }[] = [
  { on: 'ratio', label: 'ratio', title: 'Elongation, longest / middle axis: 1 is round, 10 a 10:1 needle. Write 5:2 or 2.5' },
  { on: 'rank', label: 'rank', title: 'Elongation as a 0-1 rank in the scene: 0.7 = longer than 70% of its splats' },
  { on: 'opacity', label: 'opacity', title: 'The splat\'s opacity, 0-1' },
];
const DEFAULT_CONDITION: BrushCondition = { on: 'ratio', op: '>', value: 10 };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

function parseValue(text: string): number | null {
  const m = /^\s*([\d.]+)\s*(?::\s*([\d.]+))?\s*$/.exec(text);
  if (!m) return null;
  const v = Number(m[1]) / (m[2] ? Number(m[2]) : 1);
  return Number.isFinite(v) ? v : null;
}
type Tip = Required<BrushTip>;
const PATTERNS: [Tip['pattern'], string][] = [['none', 'None'], ['dots', 'Dots'], ['squares', 'Squares'], ['lines', 'Lines']];
const MODES: [Tip['patternMode'], string][] = [['halftone', 'Halftone'], ['and', 'AND'], ['subtract', 'Subtract'], ['multiply', 'Multiply']];

/** A tip with a change, keeping only what differs from the defaults (as the tip editor does). */
function withTip(tip: BrushTip | undefined, p: Partial<BrushTip>): BrushTip | undefined {
  const out: Record<string, unknown> = { ...tip, ...p };
  for (const k of Object.keys(p) as (keyof Tip)[]) if (out[k] === defaultTip[k]) delete out[k];
  return Object.keys(out).length ? (out as BrushTip) : undefined;
}

/** Picking a cut-out brush gives it its dot halftone, if it has no texture yet. */
const forBrush = (brush: BrushShape, tip: BrushTip | undefined) =>
  CUT_OUTS.has(brush) && (tip?.pattern ?? 'none') === 'none' ? withTip(tip, { pattern: 'dots' }) : tip;

/** A brush's texture, on its card: the pattern and how it combines (the rest is in its brush settings). */
function textureRow(tip: BrushTip | undefined, onChange: (tip: BrushTip | undefined) => void) {
  const pattern = el('select', { title: 'A pattern over the stroke, like Photoshop\'s brush Texture (scale, angle and depth are in Brush settings)' });
  for (const [v, text] of PATTERNS) pattern.append(el('option', { value: v, textContent: text }));
  const mode = el('select', { title: 'Halftone: solid wherever the stroke\'s opacity beats the pattern, so its marks grow with opacity. AND: only on the pattern\'s marks. Subtract: everywhere but on them. Multiply: the pattern fades the stroke' });
  for (const [v, text] of MODES) mode.append(el('option', { value: v, textContent: text }));
  let current = tip;
  const sync = (t: BrushTip | undefined) => {
    current = t;
    pattern.value = t?.pattern ?? defaultTip.pattern;
    mode.value = t?.patternMode ?? defaultTip.patternMode;
    mode.disabled = pattern.value === 'none';
  };
  pattern.onchange = () => onChange(withTip(current, { pattern: pattern.value as Tip['pattern'] }));
  mode.onchange = () => onChange(withTip(current, { patternMode: mode.value as Tip['patternMode'] }));
  sync(tip);
  return { el: el('div', { className: 'rule-texture' }, el('span', { className: 'cond-join first', textContent: 'texture' }), pattern, mode), sync };
}

const showValue = (c: BrushCondition) => String(+c.value.toFixed(3));
const pct = (v: number) => (v > 0 && v < 0.005 ? '<1%' : `${Math.round(v * 100)}%`);

/**
 * The brush rules editor: a card per rule (drag its handle, or use the
 * arrow keys on it, to reorder), each with its brush, its conditions joined
 * by and/or, the share of splats it paints, its texture and its own brush settings; then the
 * default brush for the rest.
 */
export function ruleEditor(viewer: SplootViewer) {
  // Which brush settings are open: rules by index, and the default brush.
  let openTips = new Set<number | 'otherwise'>();
  const tipOpts = (key: number | 'otherwise') => ({
    open: openTips.has(key),
    onToggle: (open: boolean) => (open ? openTips.add(key) : openTips.delete(key)),
  });

  const list = el('div', { className: 'rules' });
  const add = el('button', { type: 'button', className: 'small-button', textContent: '+ Add rule' });
  add.onclick = () => set([...viewer.brush.rules, { brush: 'pencil', when: [{ ...DEFAULT_CONDITION }] }]);
  const limit = el('span', { className: 'rules-limit' });

  const otherwisePicker = brushPicker(viewer.brush.shape, (shape) => {
    viewer.setBrush({ shape, tip: forBrush(shape, viewer.brush.tip) });
    render();
  });
  const otherwiseShare = el('span', { className: 'rule-share', title: 'Share of splats no rule takes' });
  const otherwiseTexture = textureRow(viewer.brush.tip, (tip) => {
    viewer.setBrush({ tip });
    render();
  });
  const otherwiseTip = el('div');
  const otherwise = el('div', { className: 'rule otherwise' },
    el('div', { className: 'rule-head' }, el('span', { className: 'rule-label', textContent: 'Otherwise' }), otherwisePicker.el, otherwiseShare),
    otherwiseTexture.el,
    otherwiseTip);

  const root = el('div', { className: 'rule-editor' },
    el('div', { className: 'rules-head', title: CONDITION_HELP }, 'Rules, top first: the first that matches picks the brush'),
    list,
    el('div', { className: 'inline spread' }, add, limit),
    otherwise);

  /** Replace the rules; `order` says where each old index went (for open tips). */
  function set(next: BrushRule[], order?: (number | null)[]) {
    if (order) {
      const moved = new Set<number | 'otherwise'>(openTips.has('otherwise') ? ['otherwise'] : []);
      order.forEach((old, k) => old !== null && openTips.has(old) && moved.add(k));
      openTips = moved;
    }
    viewer.setBrush({ rules: next });
    render();
  }

  function render() {
    const rules = viewer.brush.rules;
    const setRule = (k: number, r: BrushRule) => set(rules.map((x, j) => (j === k ? r : x)));
    const groups = rules.reduce((n, r) => n + conditionGroups(r).length, 0);
    const full = groups >= MAX_RULE_GROUPS;
    list.replaceChildren(...rules.map((r, k) => card(r, k)));
    add.disabled = rules.length >= MAX_RULES || full;
    limit.textContent = rules.length >= MAX_RULES ? `${MAX_RULES} rules at most` : full ? `${MAX_RULE_GROUPS} "or" sets at most` : '';
    otherwisePicker.set(viewer.brush.shape);
    otherwiseTexture.sync(viewer.brush.tip);
    otherwiseTip.replaceChildren(tipEditor(viewer.brush.tip, (tip) => {
      viewer.setBrush({ tip });
      otherwiseTexture.sync(tip);
    }, tipOpts('otherwise')));
    refreshShares();

    function card(r: BrushRule, k: number) {
      const when = r.when ?? [];
      const handle = el('button', {
        type: 'button', className: 'rule-handle',
        title: 'Drag to reorder (or focus and use ↑ ↓)', ariaLabel: `Rule ${k + 1}: drag or use the arrow keys to move it`,
      });
      handle.append(el('span', { className: 'n', textContent: String(k + 1) }), el('span', { className: 'grip', textContent: '⠿' }));
      const picker = brushPicker(r.brush, (brush) => setRule(k, { ...r, brush, tip: forBrush(brush, r.tip) }));
      const texture = textureRow(r.tip, (tip) => setRule(k, { ...r, tip }));
      const share = el('span', { className: 'rule-share', title: 'Share of splats this rule paints (rules above it take theirs first)' });
      share.dataset.rule = String(k);
      const del = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: 'Remove this rule' });
      del.onclick = () => set(rules.filter((_, j) => j !== k), rules.map((_, j) => j).filter((j) => j !== k));

      const conds = when.map((c, ci) => {
        const change = (next: BrushCondition | null) => {
          let w = next ? when.map((x, j) => (j === ci ? next : x)) : when.filter((_, j) => j !== ci);
          if (w[0]?.or) w = [{ ...w[0], or: undefined }, ...w.slice(1)];
          setRule(k, { ...r, when: w });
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
        const on = el('select', { title: QUANTITIES.find((q) => q.on === c.on)?.title ?? '' });
        for (const q of QUANTITIES) on.append(el('option', { value: q.on, textContent: q.label }));
        on.value = c.on;
        on.onchange = () => change({ ...c, on: on.value as BrushCondition['on'] });
        const op = el('button', { type: 'button', className: 'cond-op', textContent: c.op, title: c.op === '>' ? 'more than (click for less than)' : 'less than (click for more than)' });
        op.onclick = () => change({ ...c, op: c.op === '>' ? '<' : '>' });
        const value = el('input', { type: 'text', value: showValue(c), title: QUANTITIES.find((q) => q.on === c.on)?.title ?? '', inputMode: 'decimal' });
        value.onchange = () => {
          const v = parseValue(value.value);
          value.classList.toggle('bad', v === null);
          if (v !== null) change({ ...c, value: v });
        };
        value.onkeydown = (e) => { if (e.key === 'Enter') value.blur(); };
        const x = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: 'Remove this condition' });
        x.onclick = () => change(null);
        return el('div', { className: `cond${c.or ? ' or' : ''}` }, join, on, op, value, x);
      });
      const addAnd = el('button', { type: 'button', className: 'small-button', textContent: '+ condition', title: 'Joined by "and"; click the chip between two conditions for "or"' });
      addAnd.onclick = () => setRule(k, { ...r, when: [...when, { ...(when[when.length - 1] ?? DEFAULT_CONDITION), or: undefined }] });

      const node = el('div', { className: 'rule' },
        el('div', { className: 'rule-head' }, handle, picker.el, share, del),
        el('div', { className: 'conds' },
          ...(when.length ? conds : [el('div', { className: 'cond-none', textContent: 'every splat' })]),
          el('div', { className: 'inline cond-add' }, addAnd)),
        texture.el,
        tipEditor(r.tip, (tip) => {
          viewer.setBrush({ rules: viewer.brush.rules.map((x, j) => (j === k ? { ...x, tip } : x)) });
          texture.sync(tip);
        }, tipOpts(k)));
      node.dataset.k = String(k);
      sortable(list, node, handle, k, (from, to) => {
        const rules = viewer.brush.rules;
        const order = rules.map((_, j) => j);
        order.splice(to, 0, order.splice(from, 1)[0]);
        set(order.map((j) => rules[j]), order);
      });
      return node;
    }
  }

  /** Each rule's share of the splats, and what's left for the default brush. */
  function refreshShares() {
    const shares = viewer.ruleShares();
    for (const s of list.querySelectorAll<HTMLElement>('.rule-share')) {
      const v = shares?.[Number(s.dataset.rule)];
      s.textContent = v === undefined ? '' : pct(v);
      s.classList.toggle('none', v === 0);
    }
    const rest = shares?.[shares.length - 1];
    otherwiseShare.textContent = rest === undefined ? '' : pct(rest);
  }

  render();
  return { el: root, render, refreshShares };
}
