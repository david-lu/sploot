import {
  SplootViewer,
  brushPresets,
  type BrushCondition,
  type BrushRule,
  type BrushMix,
  type BrushSettings,
  type BrushShape,
  type Vec3,
} from '../src';
import { brushPicker, renderPreviews } from './brush-picker';
import { buildGradeUI } from './grade-ui';

const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const flip = document.getElementById('flip') as HTMLInputElement;
const params = new URLSearchParams(location.search);

const viewer = new SplootViewer({
  container: stage,
  brush: params.get('preset') ?? 'mixed',
  mode: params.get('mode') === 'splat' ? 'splat' : 'sploot',
});
(window as unknown as { viewer: SplootViewer }).viewer = viewer;

function status(s: string) {
  statusEl.textContent = s;
}

// Public captures. The train yard is from the antimatter15/splat sample set; all are Y-down.
const HF = 'https://huggingface.co/cakewalk/splat-data/resolve/main/';
const scenes: { id: string; label: string; url: string; camera?: Parameters<SplootViewer['controls']['set']>[0]; fov?: number }[] = [
  { id: 'train', label: 'Train yard · 33 MB', url: HF + 'train.splat', camera: { target: [0, 0, 0], distance: 5, yaw: 0.7, pitch: 0.05 } },
  // "[SeoulForest] Ginkgo Tree" by Hyungbok Lee, on SuperSplat (superspl.at/scene/3c4333c9).
  // Streamed SOG, in 4 levels of detail (0.6M-5M splats); 1.25M by default.
  { id: 'ginkgo', label: 'Ginkgo tree (SuperSplat) · 21 MB', url: 'https://d28zzqy0iyovbz.cloudfront.net/3c4333c9/v1/lod-meta.json' },
  // "Vals 4/5, Graubünden, Switzerland" on SuperSplat (superspl.at/scene/99235139).
  // Streamed SOG, in 5 levels of detail (0.75M-12M splats); 1.5M by default. The camera is
  // where SuperSplat's own viewer starts (its camera animation's first key;
  // SuperSplat shows the data turned 180° about z, so x and y flip here).
  {
    id: 'vals',
    label: 'Vals, Switzerland (SuperSplat)',
    url: 'https://d28zzqy0iyovbz.cloudfront.net/99235139/v1/lod-meta.json',
    camera: { target: [-6.131, -3.756, -14.344], distance: 9, yaw: 1.1792, pitch: -0.0498 },
    fov: 75,
  },
];

let loadAbort: AbortController | null = null;

async function load(
  src: string | File,
  camera?: Parameters<SplootViewer['controls']['set']>[0],
  label?: string,
  more: { lod?: number; fit?: boolean } = {},
) {
  const name = label ?? (typeof src === 'string' ? src.split('/').pop() : src.name);
  const up: Vec3 = flip.checked ? [0, -1, 0] : [0, 1, 0];
  loadAbort?.abort();
  const abort = (loadAbort = new AbortController());
  status(`Loading ${name}…`);
  try {
    const data = await viewer.load(src, {
      up,
      cleanup: cleanupOpts(),
      simplify: simplifyOpts(),
      signal: abort.signal,
      ...more,
      onProgress: (l, t) => status(`Loading ${name}… ${t ? Math.round((l / t) * 100) + '%' : (l / 1e6).toFixed(1) + ' MB'}`),
    });
    if (camera) viewer.controls.set(camera);
    status(`${name} · ${data.count.toLocaleString()} splats`);
    showStats();
  } catch (e) {
    if (!abort.signal.aborted) status(String((e as Error).message ?? e));
  }
}

let cleanupOn = true;
let bleed = 0.5;
let floaters: 'keep' | 'background' | 'remove' = 'remove';
const cleanupOpts = () => (cleanupOn ? { bleed, floaters } : false);
let simplifyAmount = Number(params.get('simplify') ?? 0);
let colorTolerance = 0.15;
const simplifyOpts = () => ({ amount: simplifyAmount, colorTolerance });

// What cleanup and simplify did, in the collapsible Stats section.
let statsEl: HTMLElement | null = null;
function showStats() {
  if (!statsEl) return;
  const n = (x: number) => x.toLocaleString();
  const rows: [string, string][] = [];
  const s = viewer.cleanupStats;
  const m = viewer.simplifyStats;
  if (s) {
    const floatersDropped = floaters === 'remove' ? s.floaters : 0;
    rows.push(
      ['Loaded', n(s.input)],
      ['Faint, dropped', n(s.removed - floatersDropped)],
      ['Floaters', `${n(s.floaters)} ${floaters === 'remove' ? 'dropped' : floaters === 'keep' ? 'kept' : 'behind'}`],
      ['Sky bleed', `${n(s.bleed)} behind`],
      ['Background', `${n(s.background)} behind`],
      ['Cleanup time', `${s.ms} ms`],
    );
  } else {
    rows.push(['Cleanup', 'off']);
  }
  if (m) rows.push(['Merged', `${n(m.input)} → ${n(m.output)}`], ['Merge time', `${m.ms} ms`]);
  rows.push(['Drawn', n(viewer.splatCount)]);
  statsEl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
}

async function resimplify() {
  await viewer.setSimplify(simplifyOpts());
  showStats();
}

async function recleanup() {
  await viewer.setCleanup(cleanupOpts());
  showStats();
}

// Level of detail, for streamed scenes (lod-meta.json): each level has
// half the splats of the one before. The viewer picks the finest with at most
// 1.5M splats unless told otherwise.
const DEFAULT_MAX_SPLATS = 1.5e6;
const lodRow = document.getElementById('lod-row') as HTMLLabelElement;
const lodSelect = document.getElementById('lod') as HTMLSelectElement;
const lodCounts = new Map<string, Promise<number[] | null>>();
let lodParam = params.has('lod') ? Number(params.get('lod')) : null;

function levelCounts(url: string) {
  if (!/lod-meta\.json(\?|#|$)/i.test(url)) return Promise.resolve(null);
  let p = lodCounts.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => r.json())
      .then((j: { counts?: number[] }) => j.counts ?? null)
      .catch(() => null);
    lodCounts.set(url, p);
  }
  return p;
}

/** A file or URL of the user's own: no levels to pick (the viewer's default). */
function openOwn(src: string | File) {
  lodRow.hidden = true;
  load(src);
}

async function showScene(id: string) {
  const sc = scenes.find((x) => x.id === id) ?? scenes[0];
  flip.checked = true;
  viewer.controls.fov = ((sc.fov ?? 50) * Math.PI) / 180;
  const name = sc.label.split(' · ')[0];
  const counts = await levelCounts(sc.url);
  if (sceneSelect.value !== sc.id) return;  // switched away meanwhile
  lodRow.hidden = !counts;
  if (!counts) {
    load(sc.url, sc.camera, name);
    return;
  }
  const auto = Math.max(counts.findIndex((n) => n <= DEFAULT_MAX_SPLATS), 0);
  const lod = lodParam !== null && lodParam >= 0 && lodParam < counts.length ? lodParam : auto;
  lodParam = null;  // only for the first scene
  const m = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : Math.round(n / 1e3) + 'k');
  lodSelect.replaceChildren(...counts.map((n, i) => el('option', {
    value: String(i),
    textContent: `${m(n)} splats${i === auto ? ' (default)' : n > 3e6 ? ' (slow)' : ''}`,
  })));
  lodSelect.value = String(lod);
  // Another level keeps the current view.
  lodSelect.onchange = () => load(sc.url, undefined, name, { lod: Number(lodSelect.value), fit: false });
  load(sc.url, sc.camera, name, { lod });
}

// ---------- Controls ----------

type NumKey = { [K in keyof BrushSettings]: BrushSettings[K] extends number ? K : never }[keyof BrushSettings];
interface Slider { key: NumKey; label: string; min: number; max: number; step: number }

const groups: { title: string; sliders: Slider[] }[] = [
  {
    title: 'Brush mix',
    sliders: [
      { key: 'wash', label: 'Wash', min: 0.05, max: 1, step: 0.01 },
      { key: 'rim', label: 'Watercolour rim', min: 0, max: 1, step: 0.01 },
      { key: 'pencilWidth', label: 'Pencil px', min: 0.5, max: 4, step: 0.05 },
      { key: 'pencilColor', label: 'Pencil colour', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Thickness',
    sliders: [
      { key: 'thickness', label: 'Thickness', min: 0.1, max: 4, step: 0.05 },
      { key: 'thicknessJitter', label: 'Variation', min: 0, max: 2, step: 0.05 },
      { key: 'minWidth', label: 'Min width px', min: 0.5, max: 20, step: 0.5 },
      { key: 'maxWidth', label: 'Max width px', min: 2, max: 300, step: 1 },
      { key: 'thinning', label: 'Thin tiny strokes', min: 0, max: 1, step: 0.05 },
    ],
  },
  {
    title: 'Length & direction',
    sliders: [
      { key: 'length', label: 'Length', min: 0.2, max: 4, step: 0.05 },
      { key: 'minAspect', label: 'Min aspect', min: 1, max: 12, step: 0.1 },
      { key: 'maxLength', label: 'Max length px', min: 10, max: 1000, step: 5 },
      { key: 'angleJitter', label: 'Rotation jitter', min: 0, max: 3.14, step: 0.01 },
      { key: 'hatch', label: 'Hatch', min: 0, max: 1, step: 0.01 },
      { key: 'hatchAngle', label: 'Hatch angle', min: 0, max: 3.14, step: 0.01 },
      { key: 'bend', label: 'Bend', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Paint',
    sliders: [
      { key: 'bristles', label: 'Bristles', min: 0, max: 1, step: 0.01 },
      { key: 'bristleDensity', label: 'Bristle density', min: 0.05, max: 1.5, step: 0.01 },
      { key: 'roughness', label: 'Roughness', min: 0, max: 1, step: 0.01 },
      { key: 'dryness', label: 'Dryness', min: 0, max: 1, step: 0.01 },
      { key: 'impasto', label: 'Impasto', min: 0, max: 1, step: 0.01 },
      { key: 'softness', label: 'Softness', min: 0, max: 1, step: 0.01 },
    ],
  },
  {
    title: 'Stroke colour',
    sliders: [
      { key: 'sampleColor', label: 'From Gaussians', min: 0, max: 1, step: 0.01 },
      { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01 },
      { key: 'brightness', label: 'Brightness', min: 0.5, max: 1.6, step: 0.01 },
      { key: 'posterize', label: 'Posterize', min: 0, max: 12, step: 1 },
      { key: 'colorJitter', label: 'Colour jitter', min: 0, max: 1, step: 0.01 },
      { key: 'opacity', label: 'Opacity', min: 0, max: 2, step: 0.01 },
      { key: 'opacityGamma', label: 'Opacity curve', min: 0.2, max: 2, step: 0.01 },
    ],
  },
];

const inputs = new Map<string, { input: HTMLInputElement; out?: HTMLOutputElement }>();

// Which Brush mix settings each brush uses: a rule for that brush can set its own.
const MIX_FOR: Partial<Record<BrushShape, (keyof BrushMix)[]>> = {
  watercolor: ['wash', 'rim'],
  pencil: ['pencilWidth', 'pencilColor'],
  crosshatch: ['pencilColor'],
  scratch: ['pencilColor'],
};
const mixSliders = groups[0].sliders;
const openMix = new Set<number>();  // rules whose mix is shown
let presetSelect!: HTMLSelectElement;
let setOtherwise = (_: BrushShape) => {};
let rulesEl!: HTMLDivElement;
let sizesInput!: HTMLInputElement;
let hideInput!: HTMLInputElement;
let textureInput!: HTMLInputElement;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

// Collapsible panel section; which ones are open is remembered across visits.
const OPEN_KEY = 'sploot.open';
const openSections: Record<string, boolean> = (() => {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}'); } catch { return {}; }
})();
const brushSections: HTMLDetailsElement[] = [];

function section(title: string, openByDefault: boolean, brush: boolean) {
  const body = el('div', { className: 'body' });
  const summary = el('summary', {}, title);
  if (brush) summary.append(el('span', { className: 'hint', textContent: 'sploot only' }));
  const d = el('details', { className: 'group', open: openSections[title] ?? openByDefault }, summary, body);
  d.addEventListener('toggle', () => {
    if (d.open) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    openSections[title] = d.open;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(openSections)); } catch { /* private mode */ }
  });
  if (brush) brushSections.push(d);
  controlsEl.insertBefore(d, document.getElementById('open'));
  return body;
}

function build() {
  const style = section('Brush', true, true);
  presetSelect = el('select');
  for (const name of Object.keys(brushPresets)) presetSelect.append(el('option', { value: name, textContent: name }));
  presetSelect.onchange = () => {
    viewer.setBrush(presetSelect.value);
    sync();
  };
  const otherwise = brushPicker(viewer.brush.shape, (shape) => viewer.setBrush({ shape }));
  setOtherwise = otherwise.set;
  rulesEl = el('div', { className: 'rules' });
  renderRules = () => {
    const rules = viewer.brush.rules;
    const set = (next: BrushRule[]) => {
      viewer.setBrush({ rules: next });
      renderRules();
    };
    const setRule = (k: number, r: BrushRule) => set(rules.map((x, j) => (j === k ? r : x)));
    rulesEl.replaceChildren(
      ...rules.map((r, k) => {
        const when = r.when ?? [];
        const picker = brushPicker(r.brush, (brush) => setRule(k, { ...r, brush }));
        const up = el('button', { className: 'small-button', textContent: '↑', title: 'Check this rule earlier', disabled: k === 0 });
        up.onclick = () => set(rules.map((x, j) => (j === k - 1 ? rules[k] : j === k ? rules[k - 1] : x)));
        const del = el('button', { className: 'small-button', textContent: '×', title: 'Remove this rule' });
        del.onclick = () => set(rules.filter((_, j) => j !== k));
        const conds = when.map((c, ci) => {
          const change = (next: BrushCondition | null) =>
            setRule(k, { ...r, when: next ? when.map((x, j) => (j === ci ? next : x)) : when.filter((_, j) => j !== ci) });
          const on = el('select', { title: CONDITION_HELP });
          for (const o of ['ratio', 'opacity', 'rank']) on.append(el('option', { value: o, textContent: o }));
          on.value = c.on;
          on.onchange = () => change({ ...c, on: on.value as BrushCondition['on'] });
          const op = el('select');
          for (const o of ['>', '<']) op.append(el('option', { value: o, textContent: o }));
          op.value = c.op;
          op.onchange = () => change({ ...c, op: op.value as BrushCondition['op'] });
          const value = el('input', { type: 'text', value: String(+c.value.toFixed(3)), title: 'A number; a ratio can also be written 5:2' });
          value.onchange = () => {
            const v = parseValue(value.value);
            value.classList.toggle('bad', v === null);
            if (v !== null) change({ ...c, value: v });
          };
          const x = el('button', { className: 'small-button', textContent: '×', title: 'Remove this condition' });
          x.onclick = () => change(null);
          return el('div', { className: 'cond' }, on, op, value, x);
        });
        const addCond = el('button', { className: 'small-button', textContent: when.length ? '+ and' : '+ condition' });
        addCond.onclick = () => setRule(k, { ...r, when: [...when, { on: 'ratio', op: '>', value: 10 }] });
        return el('div', { className: 'rule' },
          el('div', { className: 'rule-head' }, el('span', { className: 'rule-n', textContent: `${k + 1}` }), picker.el, up, del),
          ...(when.length ? conds : [el('div', { className: 'cond-none', textContent: 'every splat' })]),
          el('div', { className: 'inline' }, addCond),
          ...ruleMix(r, k));
      }),
    );
    add.disabled = rules.length >= 8;
  };
  // This rule's own Brush mix, for the settings its brush uses. Each slider
  // starts at the brush's setting; moving it gives the rule its own value,
  // and × goes back to the brush's.
  const ruleMix = (r: BrushRule, k: number) => {
    const keys = MIX_FOR[r.brush] ?? [];
    if (!keys.length) return [];
    const own = keys.filter((key) => r.mix?.[key] !== undefined);
    const summary = el('summary', { textContent: 'Brush mix' });
    if (own.length) summary.append(el('span', { className: 'hint', textContent: 'own' }));
    const d = el('details', { className: 'rule-mix', open: openMix.has(k) }, summary);
    d.addEventListener('toggle', () => (d.open ? openMix.add(k) : openMix.delete(k)));
    const setMix = (key: keyof BrushMix, v: number | undefined) => {
      const mix: BrushMix = { ...viewer.brush.rules[k].mix, [key]: v };
      if (v === undefined) delete mix[key];
      viewer.setBrush({ rules: viewer.brush.rules.map((x, j) => (j === k ? { ...x, mix } : x)) });
    };
    for (const key of keys) {
      const sl = mixSliders.find((m) => m.key === key)!;
      const mine = r.mix?.[key];
      const input = el('input', { type: 'range', min: String(sl.min), max: String(sl.max), step: String(sl.step), value: String(mine ?? viewer.brush[key]) });
      const out = el('output', { textContent: fmt(Number(input.value)) });
      const reset = el('button', { className: 'small-button', textContent: '×', title: "Back to the brush's setting", disabled: mine === undefined });
      input.oninput = () => {
        setMix(key, Number(input.value));
        out.textContent = fmt(Number(input.value));
        reset.disabled = false;
      };
      input.onchange = () => renderRules();
      reset.onclick = () => { setMix(key, undefined); renderRules(); };
      d.append(el('div', { className: 'row mix-row' + (mine === undefined ? ' inherited' : '') }, el('label', { textContent: sl.label }), input, out, reset));
    }
    return [d];
  };
  const add = el('button', { className: 'small-button', textContent: '+ Add rule' });
  add.onclick = () => {
    viewer.setBrush({ rules: [...viewer.brush.rules, { brush: 'pencil', when: [{ on: 'ratio', op: '>', value: 10 }] }] });
    renderRules();
  };
  sizesInput = el('input', { type: 'text', placeholder: 'continuous, e.g. 2, 6, 18' });
  sizesInput.onchange = () => {
    const sizes = sizesInput.value.split(/[\s,]+/).map(Number).filter((n) => n > 0).slice(0, 8);
    viewer.setBrush({ brushSizes: sizes });
  };
  style.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Preset' }), presetSelect),
    el('div', { className: 'rules-head', title: CONDITION_HELP }, 'Rules: the first that matches picks the brush'),
    rulesEl,
    el('div', { className: 'inline spread' }, add),
    el('div', { className: 'rules-head', title: 'Brush for splats no rule matches' }, 'Otherwise'),
    otherwise.el,
    el('div', { className: 'row wide' }, el('label', { textContent: 'Brush set px', title: 'Snap every stroke to one of these widths' }), sizesInput),
  );

  for (const g of groups) {
    const div = section(g.title, false, true);
    if (g.title === 'Paint') {
      textureInput = el('input', { type: 'checkbox', checked: viewer.brush.texture });
      textureInput.onchange = () => viewer.setBrush({ texture: textureInput.checked });
      div.append(el('label', { className: 'check', title: 'Bristles, dry brush and relief inside oil strokes, blooms and rims in watercolour, paper tooth in pencil. Off paints solid strokes, which stay steady while the camera moves; the sliders below need it on, except Roughness and Softness.' },
        textureInput, 'Texture inside strokes'));
    }
    for (const s of g.sliders) {
      const input = el('input', { type: 'range', min: String(s.min), max: String(s.max), step: String(s.step) });
      const out = el('output');
      input.oninput = () => {
        viewer.setBrush({ [s.key]: Number(input.value) });
        out.textContent = fmt(Number(input.value));
      };
      // Rules without their own value follow this one.
      if (g === groups[0]) input.onchange = () => renderRules();
      inputs.set(s.key, { input, out });
      div.append(el('div', { className: 'row' }, el('label', { textContent: s.label }), input, out));
    }
  }

  buildGradeUI(viewer, section, el);

  const paper = section('Paper', false, false);
  const scene = section('Cleanup & simplify', false, false);
  const bg = el('input', { type: 'color', value: '#f3ede2' });
  bg.oninput = () => {
    viewer.setBackground(bg.value);
    document.body.style.background = bg.value;
  };
  const grain = el('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(viewer.grain) });
  grain.oninput = () => viewer.setBackground(bg.value, Number(grain.value));
  const clean = el('input', { type: 'checkbox', checked: true });
  clean.onchange = () => { cleanupOn = clean.checked; recleanup(); };
  const bleedIn = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(bleed) });
  bleedIn.onchange = () => { bleed = Number(bleedIn.value); recleanup(); };
  const floatSel = el('select');
  for (const f of ['remove', 'background', 'keep']) floatSel.append(el('option', { value: f, textContent: f === 'background' ? 'push behind' : f }));
  floatSel.onchange = () => { floaters = floatSel.value as typeof floaters; recleanup(); };
  const simp = el('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(simplifyAmount) });
  const simpOut = el('output', { textContent: simplifyAmount.toFixed(2) });
  simp.oninput = () => (simpOut.textContent = Number(simp.value).toFixed(2));
  simp.onchange = () => { simplifyAmount = Number(simp.value); resimplify(); };
  const tol = el('input', { type: 'range', min: '0.02', max: '0.6', step: '0.01', value: String(colorTolerance) });
  const tolOut = el('output', { textContent: colorTolerance.toFixed(2) });
  tol.oninput = () => (tolOut.textContent = Number(tol.value).toFixed(2));
  tol.onchange = () => { colorTolerance = Number(tol.value); resimplify(); };
  const motion = el('input', { type: 'checkbox', checked: viewer.motionPixelRatio !== null });
  motion.onchange = () => (viewer.motionPixelRatio = motion.checked ? 1 : null);
  paper.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Colour' }), bg),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Grain' }), grain),
  );
  hideInput = el('input', { type: 'checkbox', checked: viewer.brush.hideOccluded });
  hideInput.onchange = () => viewer.setBrush({ hideOccluded: hideInput.checked });
  section('Rendering', false, false).append(
    el('label', { className: 'check', title: 'On high-DPI screens, render at 1× while the camera moves and sharpen when it stops. Faster on big scenes.' },
      motion, 'Lower resolution while moving'),
    el('label', { className: 'check', title: 'Drop splats the Gaussian render hides (inside objects) and paint mostly hidden ones in the colour the render shows there, so their strokes don\'t poke out as blotches.' },
      hideInput, 'Hide buried splats'),
  );
  scene.append(
    el('div', { className: 'row', title: 'Merge nearby, similar splats into fewer, bigger ones' }, el('label', { textContent: 'Simplify' }), simp, simpOut),
    el('div', { className: 'row', title: 'How different in colour splats may be and still merge' }, el('label', { textContent: 'Merge colour tol.' }), tol, tolOut),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Cleanup', title: 'Draw sky/background, bleed and floaters behind the foreground' }), clean),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Sky bleed' }), bleedIn),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Floaters' }), floatSel),
  );

  statsEl = el('dl', { className: 'stats' });
  section('Stats', false, false).append(statsEl);
}

const CONDITION_HELP =
  'ratio: 3D elongation, longest / middle axis (10 = a 10:1 needle). opacity: 0-1. ' +
  'rank: elongation rank in the scene, 0-1 (0.7 = longer than 70% of its splats). A rule applies when all its conditions hold.';
let renderRules = () => {};

function parseValue(text: string): number | null {
  const m = /^\s*([\d.]+)\s*(?::\s*([\d.]+))?\s*$/.exec(text);
  if (!m) return null;
  const v = Number(m[1]) / (m[2] ? Number(m[2]) : 1);
  return Number.isFinite(v) ? v : null;
}

const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

function sync() {
  const b = viewer.brush;
  for (const [k, { input, out }] of inputs) {
    const v = b[k as NumKey];
    input.value = String(v);
    if (out) out.textContent = fmt(v);
  }
  setOtherwise(b.shape);
  renderRules();
  sizesInput.value = b.brushSizes.join(', ');
  hideInput.checked = b.hideOccluded;
  textureInput.checked = b.texture;
}

build();
renderPreviews();
presetSelect.value = params.get('preset') ?? 'mixed';
sync();

// ---------- Render mode & panel ----------

const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#mode button')];
function setMode(mode: 'splat' | 'sploot') {
  viewer.setMode(mode);
  for (const b of modeButtons) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  for (const d of brushSections) d.classList.toggle('inactive', mode === 'splat');
}
for (const b of modeButtons) b.onclick = () => setMode(b.dataset.mode as 'splat' | 'sploot');
setMode(viewer.mode);
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (e.key.toLowerCase() !== 's' || e.metaKey || e.ctrlKey || e.altKey || t.matches('input[type=text], input:not([type]), select, textarea')) return;
  setMode(viewer.mode === 'splat' ? 'sploot' : 'splat');
});

const panel = document.getElementById('panel')!;
const collapse = document.getElementById('collapse')!;
collapse.onclick = () => {
  const c = panel.classList.toggle('collapsed');
  collapse.setAttribute('aria-expanded', String(!c));
  collapse.title = c ? 'Show the panel' : 'Hide the panel';
};

// ---------- Loading ----------

(document.getElementById('file') as HTMLInputElement).onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) openOwn(f);
};
document.getElementById('urlform')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const u = (document.getElementById('url') as HTMLInputElement).value.trim();
  if (u) load(u);
});
flip.onchange = () => {
  viewer.controls.up = flip.checked ? [0, -1, 0] : [0, 1, 0];
  viewer.fit();
};
stage.addEventListener('dragover', (e) => {
  e.preventDefault();
  stage.classList.add('drop');
});
stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('drop');
  const f = e.dataTransfer?.files[0];
  if (f) openOwn(f);
});

const sceneSelect = document.getElementById('scene') as HTMLSelectElement;
for (const sc of scenes) sceneSelect.append(el('option', { value: sc.id, textContent: sc.label }));
sceneSelect.onchange = () => showScene(sceneSelect.value);

const url = params.get('url');
if (url) {
  flip.checked = params.get('up') !== 'y';
  openOwn(url);
} else {
  sceneSelect.value = params.get('scene') ?? 'train';
  showScene(sceneSelect.value);
}

