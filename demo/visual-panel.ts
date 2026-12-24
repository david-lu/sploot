/**
 * The side panel's visual settings, shared by the demo and monet: the render
 * mode toggle, and the Preset, Brush (with Stroke limits and Effects),
 * Animate, Volumetric, Background and Rendering sections, with your saved
 * presets and what a share link carries of them. The page gives it the
 * viewer and where things go, and hooks for what is only its own: the demo's
 * Cleanup & simplify section (which goes between Background and Rendering,
 * and is part of a preset's look) and its Stats.
 */
import {
  brushPresets,
  defaultAmbientOcclusion,
  defaultAnimation,
  defaultBrush,
  defaultDetail,
  defaultFill,
  defaultVolumetric,
  type AmbientOcclusion,
  type BrushSettings,
  type DetailOptions,
  type DepthResolutionOptions,
  type FillOptions,
  type SortMode,
  type SplootViewer,
} from '../src';
import { percent, scrubNumber, type ScrubNumber } from './scrub-number';
import { ruleEditor } from './rule-editor';
import { setPreviewBackend } from './brush-picker';
import { buildEffectsUI } from './effects-ui';
import { buildDepthResolutionUI } from './depth-resolution-ui';
import { buildVolumetricUI } from './volumetric-ui';
import { diff, merge, readSettings, settingsJson } from './share';
import { USER, defaultLook, deleteUserPreset, presetLook, resolvePreset, saveUserPreset, userPresets, type Look } from './presets';
import { presetPicker } from './preset-picker';
import { checksIntoTitles, searchMenu, withHelpButton } from './popup';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

export const fmt = (n: number) => (Number.isInteger(n) || Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

const rendererNames = { webgl2: 'WebGL2', webgpu: 'WebGPU' };

/** Keep startup, fallback detection and the renderer switch on the same URL policy. */
export function rendererChoice(params: URLSearchParams, defaultBackend: SplootViewer['backend']) {
  const value = params.get('backend');
  const requested = value === 'webgl2' || value === 'webgpu' ? value : defaultBackend;
  return { requested, defaultBackend };
}

// A row with a ? button, its note from the row's (or checkbox's) tooltip.
const help = (node: HTMLElement) => withHelpButton(node);

/** Makes a collapsible panel section and returns its body; `brush` sections only apply in sploot mode. */
export type Section = (title: string, openByDefault: boolean, brush: boolean) => HTMLElement;

// Which collapsible sections are open is remembered across visits (the
// demo's Camera menu keeps its own open state here too).
const OPEN_KEY = 'sploot.open';
export const openSections: Record<string, boolean> = (() => {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}'); } catch { return {}; }
})();
export function rememberOpen(title: string, open: boolean) {
  openSections[title] = open;
  try { localStorage.setItem(OPEN_KEY, JSON.stringify(openSections)); } catch { /* private mode */ }
}

/** A preset menu value to start from (a URL parameter's), as the menu value and the brush; the impressionist preset if it isn't one. */
export function startPreset(param: string | null): { value: string; brush: BrushSettings | string } {
  const v = param ?? 'impressionist';
  const b = resolvePreset(v);
  return b && (typeof b !== 'string' || b in brushPresets) ? { value: v, brush: b } : { value: 'impressionist', brush: 'impressionist' };
}

/** The settings a share link carries beyond the brush and look (see shareState). */
export interface ShareRender { fill: FillOptions; ao: AmbientOcclusion; occlusion: boolean; colorSampling: boolean; background: { color: string; grain: number } }
/** A background as a share link carries it (an imported sky file can't be). */
export type ShareSky = { kind: 'colour' } | { kind: 'scene' } | { kind: 'hdri'; id: string; exposure: number; rotation: number };

/** Rendering's look settings and the background as they start: what a share link leaves out. */
const defaultRender: ShareRender = {
  fill: defaultFill, ao: defaultAmbientOcclusion, occlusion: false, colorSampling: true,
  background: { color: '#f3ede2', grain: 0.6 },
};

export interface VisualPanelOptions {
  viewer: SplootViewer;
  renderer: ReturnType<typeof rendererChoice>;
  /** Carry the active scene and view across a renderer reload. */
  shareLink(url: URL): Promise<{ url: string; withScene: boolean }>;
  /** Where the sections go, in order. */
  controls: HTMLElement;
  /** The render mode toggle's buttons (each with data-mode "splat" or "sploot"). */
  modeButtons: HTMLButtonElement[];
  /** The frame rate over the picture, for Rendering's Show frame rate (see frameRate). */
  fps: { show(on: boolean): void };
  /** The preset menu's value to start with (see startPreset). */
  preset: string;
  /** The page's URL parameters: ?scale=, ?sort=, Rendering's switches (?occlusion=0 / 1…) and ?sky=. */
  params: URLSearchParams;
  /** Makes the page's own sections between Background and Rendering (the demo's Cleanup & simplify). */
  afterBackground?: (section: Section) => void;
  /** The rest of a preset's look, beyond Animate, if the page has it (the demo's Cleanup & simplify); else the defaults. */
  look?: { get(): Omit<Look, 'animation'>; set(l: Look, prepared?: boolean): void };
  /** After the scene's own sky was shown or hidden, which changes the splats drawn (the demo's Stats). */
  onSplatsChanged?: () => void;
  /**
   * The page's own settings beyond the panel's, in an exported settings file
   * (monet's): `get` what to add to the file, `apply` an imported file's
   * settings (after the panel's own are applied).
   */
  settings?: { get(): Record<string, unknown>; apply(st: Record<string, unknown>): void };
}

type NumKey = { [K in keyof BrushSettings]-?: NonNullable<BrushSettings[K]> extends number ? K : never }[keyof BrushSettings];
interface Slider { key: NumKey; label: string; min: number; max: number; step: number; help?: string }

const groups: { title: string; sliders: Slider[] }[] = [
  {
    // Each brush's size, angle, jitter, colour and paint are in its own
    // settings (Brush section); these hold for every stroke.
    title: 'Stroke limits',
    sliders: [
      { key: 'minWidth', label: 'Min width px', min: 0.5, max: 20, step: 0.5, help: 'No stroke is thinner than this, however small its splat: tiny and far-off splats all become strokes this wide.' },
      { key: 'maxWidth', label: 'Max width px', min: 2, max: 300, step: 1, help: 'No stroke is wider than this, however big its splat looks up close.' },
      { key: 'maxLength', label: 'Max length px', min: 10, max: 1000, step: 5, help: 'No stroke is longer than this: long, thin splats close to the camera are cut down to it.' },
      { key: 'minAspect', label: 'Min aspect', min: 1, max: 12, step: 0.1, help: 'Every stroke is at least this many times longer than it is wide, so round splats still become strokes rather than dots. 1 lets them stay round.' },
      { key: 'thinning', label: 'Thin tiny strokes', min: 0, max: 1, step: 0.05, help: 'Splats smaller than the thinnest stroke still each become a stroke of Min width, which paints far more than the splat did; big scenes are mostly these. This keeps only some of them, at random, so together they paint about 1 / this times the splats\' own area (0.5: twice). Faster, with little visible change. 0 keeps them all.' },
    ],
  },
];

/**
 * Builds the sections into `o.controls` and wires the mode toggle. Returns
 * what the page needs of them: the presets and look, share links, and the
 * scene's background as scenes load.
 */
export function buildVisualPanel(o: VisualPanelOptions) {
  const { viewer, params } = o;
  setPreviewBackend(viewer.backend);
  const brushSections: HTMLDetailsElement[] = [];

  const section: Section = (title, openByDefault, brush) => {
    const body = el('div', { className: 'body' });
    const summary = el('summary', {}, title);
    if (brush) summary.append(el('span', { className: 'hint', textContent: 'sploot only' }));
    const d = el('details', { className: 'group', open: openSections[title] ?? openByDefault }, summary, body);
    // A section that starts open fires 'toggle' too, after build: only one you opened scrolls into view.
    let clicked = false;
    summary.addEventListener('click', () => (clicked = true));
    d.addEventListener('toggle', () => {
      if (d.open && clicked) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      clicked = false;
      rememberOpen(title, d.open);
    });
    if (brush) brushSections.push(d);
    o.controls.append(d);
    return body;
  };

  // Presets first, on their own: a preset is every section below but
  // Background and Rendering (so not Fill gaps or Crease shading, under Rendering).
  const presetSection = section('Preset', true, false);
  const style = section('Brush', true, true);
  const animSection = section('Animate', true, true);
  const savePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Save', title: 'Save everything in the panel but the Background and Rendering sections as it is now into this preset of yours. Built-in presets stay as they are: make a new one from the menu instead' });
  const deletePreset = el('button', { type: 'button', className: 'small-button', textContent: 'Delete', title: 'Delete this preset of yours' });
  // The menu: the built-in presets, then yours.
  const fillPresets = (value: string) => {
    presets.set(value);
    savePreset.disabled = deletePreset.disabled = !value.startsWith(USER);
  };
  const keep = (name: string) => saveUserPreset(name, { ...viewer.brush, effects: viewer.effects, volumetric: viewer.volumetric, look: getLook() });
  const presets = presetPicker((value) => {
    const b = resolvePreset(value);
    if (!b) return fillPresets('');
    viewer.setBrush(b);
    fillPresets(value);
    syncBrush();
    setLook(presetLook(value));
  }, (name) => {
    if (name in userPresets()) return `You already have a preset named “${name}”`;
    if (!keep(name)) return 'Couldn\'t save: this browser isn\'t keeping data for the page';
    fillPresets(USER + name);
    return null;
  });
  // Save: into the preset of yours that's picked, as it is now.
  savePreset.onclick = () => {
    if (!presets.value.startsWith(USER)) return;
    if (!keep(presets.value.slice(USER.length))) return void alert('Couldn\'t save: this browser isn\'t keeping data for the page.');
    savePreset.textContent = 'Saved';
    setTimeout(() => (savePreset.textContent = 'Save'), 1200);
  };
  deletePreset.onclick = () => {
    const v = presets.value;
    if (!v.startsWith(USER) || !confirm(`Delete your preset "${v.slice(USER.length)}"? The brush stays as it is.`)) return;
    deletePreset.disabled = true;
    deleteUserPreset(v.slice(USER.length));
    fillPresets('');
  };
  fillPresets(o.preset);
  const rules = ruleEditor(viewer);
  const sizesInput = el('input', { type: 'text', placeholder: 'continuous, e.g. 2, 6, 18' });
  sizesInput.onchange = () => {
    const sizes = sizesInput.value.split(/[\s,]+/).map(Number).filter((n) => n > 0).slice(0, 8);
    viewer.setBrush({ brushSizes: sizes });
  };
  presetSection.append(el('div', { className: 'preset-line' }, presets.el, savePreset, deletePreset));
  // Settings files: everything a share link carries of the picture (see
  // shareState), saved as a .json file to keep or pass on, and read back.
  const exportSettings = el('button', { type: 'button', className: 'small-button', textContent: 'Export settings', title: 'Save every setting as a .json file, to keep or pass on: the brush, effects, look, background, every Rendering setting, Gaussian splat or sploot, and the Camera menu\'s (Walk or Fly, dragging, turn speed). Not the scene or the view' });
  const importSettings = el('button', { type: 'button', className: 'small-button', textContent: 'Import settings', title: 'Load the settings from a .json file made with Export settings onto this scene (or drop one on the picture)' });
  const settingsInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const flash = (btn: HTMLButtonElement, text: string, back: string) => {
    btn.textContent = text;
    setTimeout(() => (btn.textContent = back), 1200);
  };
  exportSettings.onclick = () => {
    const json = settingsJson({ ...shareState(), mode: viewer.mode, device: getDeviceRender(), ...o.settings?.get() });
    const name = (presets.value.startsWith(USER) ? presets.value.slice(USER.length) : presets.value)
      .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
    const a = el('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: `sploot-settings${name ? '-' + name : ''}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    flash(exportSettings, 'Exported', 'Export settings');
  };
  importSettings.onclick = () => settingsInput.click();
  settingsInput.onchange = () => {
    const f = settingsInput.files?.[0];
    settingsInput.value = '';  // the same file again still loads
    if (f) void importFile(f);
  };
  /** Applies a settings file (Export settings'): false if it isn't one. */
  async function importFile(f: File) {
    const st = readSettings(await f.text());
    if (!st) {
      alert(`Couldn't read the settings in ${f.name}: it isn't a sploot settings file (made with Export settings), or it's from a newer version.`);
      return false;
    }
    applyShareState(st);
    if (st.mode === 'splat' || st.mode === 'sploot') setMode(st.mode);
    setDeviceRender(st.device);
    o.settings?.apply(st);
    flash(importSettings, 'Imported', 'Import settings');
    return true;
  }
  presetSection.append(el('div', { className: 'settings-file' }, exportSettings, importSettings, settingsInput));
  style.append(
    rules.el,
    withHelpButton(el('div', { className: 'row wide' }, el('label', { textContent: 'Brush set px' }), sizesInput),
      'Snap every stroke to the nearest of these widths, in px (up to 8, separated by commas), like painting with a set of brushes instead of a continuum. Empty: any width.'),
  );

  const inputs = new Map<string, ScrubNumber>();
  for (const g of groups) {
    const div = section(g.title, false, true);
    for (const s of g.sliders) {
      const scrub = scrubNumber({
        value: viewer.brush[s.key] ?? 0, min: s.min, max: s.max, step: s.step, reset: defaultBrush[s.key], label: s.label, format: fmt,
        onChange: (v) => viewer.setBrush({ [s.key]: v }),
      });
      inputs.set(s.key, scrub);
      const row = el('div', { className: 'row' }, el('label', { textContent: s.label }), scrub.el);
      div.append(s.help ? withHelpButton(row, s.help) : row);
    }
  }

  const syncEffects = buildEffectsUI(viewer, section, el);
  const syncVolumetric = buildVolumetricUI(viewer, section('Volumetric', false, false), el);

  const paper = section('Background', false, false);
  o.afterBackground?.(section);
  const bg = el('input', { type: 'color', value: '#f3ede2' });
  // (Through the background's refresh: a scene's own colour stays while it's the sky.)
  bg.oninput = () => {
    viewer.setBackground(bg.value);
    background.refresh();
    document.body.style.background = bg.value;
  };
  const grain = scrubNumber({ value: viewer.grain, min: 0, max: 1, step: 0.01, label: 'Grain', ...percent, onChange: (v) => { viewer.setBackground(bg.value, v); background.refresh(); } });
  const motion = el('input', { type: 'checkbox', checked: viewer.motionPixelRatio !== null });
  motion.onchange = () => (viewer.motionPixelRatio = motion.checked ? 1 : null);
  // Paper the strokes leave bare in small gaps can be filled with the colours
  // around it. Off by default and apart from presets; turned on, gaps up to
  // this many px are filled.
  const FILL_PX = 24;
  type FillKey = Exclude<keyof FillOptions, 'backfill' | 'enclosedOnly'>;
  const fillRows: HTMLElement[] = [];
  const fillInputs = new Map<FillKey, ScrubNumber>();
  const fillSlider = (key: FillKey, label: string, min: number, max: number, step: number, title: string) => {
    const scrub = scrubNumber({
      value: viewer.fill[key], min, max, step, reset: key === 'gaps' ? FILL_PX : defaultFill[key], label, format: fmt,
      onChange: (v) => {
        if (key === 'gaps' && !fillOn.checked) { fillPx = v; return; }  // kept for when it's on
        viewer.setFill({ [key]: v });
        fillState();
      },
    });
    fillInputs.set(key, scrub);
    const row = el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el);
    fillRows.push(row);
    return row;
  };
  // On or off by a checkbox: off is a gap size of 0, and the size you had
  // comes back when it's turned on again.
  const fillOn = el('input', { type: 'checkbox' });
  let fillPx = viewer.fill.gaps || FILL_PX;
  const fillState = () => {
    const px = viewer.fill.gaps;
    if (px > 0) fillPx = px;
    fillInputs.get('gaps')?.set(px > 0 ? px : fillPx);  // off: the size it will have, greyed
    fillOn.checked = px > 0;
    fillRows.forEach((r) => r.classList.toggle('inactive', !(px > 0)));
  };
  fillOn.onchange = () => { viewer.setFill({ gaps: fillOn.checked ? fillPx : 0 }); fillState(); };
  // Underpaint: the plain Gaussian render under the bare paper that isn't a gap.
  const backfillBox = el('input', { type: 'checkbox', checked: viewer.fill.backfill });
  backfillBox.onchange = () => viewer.setFill({ backfill: backfillBox.checked });
  const backfillRow = el('label', { className: 'check', title: 'Paint the plain Gaussian render under bare paper too big to be a gap, where the scan is thin. It also leaves a solid rim round a subject\'s outline, from the Gaussians\' soft edges' }, backfillBox, 'Underpaint from Gaussians');
  fillRows.push(backfillRow);
  // Only gaps the paint closes all the way round.
  const enclosedBox = el('input', { type: 'checkbox', checked: viewer.fill.enclosedOnly });
  enclosedBox.onchange = () => viewer.setFill({ enclosedOnly: enclosedBox.checked });
  const enclosedRow = el('label', { className: 'check', title: 'Fill only gaps the strokes close all the way round. Off, notches and bays along an outline fill too; on, paper with a way out to the open paper beyond stays paper' }, enclosedBox, 'Only enclosed gaps');
  fillRows.push(enclosedRow);
  const fillGroup = el('div', { className: 'fill-group' },
    help(el('label', { className: 'check', title: 'Fill bare paper between strokes with the colours around it. Sploot mode only; presets don\'t change it.' }, fillOn, 'Fill gaps')),
    help(fillSlider('gaps', 'Max gap px', 1, 160, 1, 'Gaps up to this many px across are filled with the average of the colours around them; larger empty areas stay paper')),
    fillSlider('opacity', 'Opacity', 0, 1, 0.01, 'How much the fill covers: below 1 the paper shows through, like a thin wash'),
    help(fillSlider('spread', 'Colour spread', 0.25, 3, 0.05, 'How far around a gap its colours are averaged, × the gap size: less keeps more local colour, more blends smoother')),
    fillSlider('softness', 'Soft edge', 0, 1, 0.01, 'Feather where the fill meets bare paper'),
    fillSlider('texture', 'Texture', 0, 1, 0.01, 'Break the fill up with a grainy, scumbled texture'),
    help(fillSlider('backgroundBlend', 'Background px', 0, 400, 1, 'Background interpolation: the paper still empty past the gaps fades from the colour of the paint beside it into the background (the paper colour or the sky) over this many px out from the paint, so the painting\'s edges melt into what\'s behind. 0 is off')),
    help(enclosedRow),
    help(backfillRow));
  // The panel shows the viewer's fill however it was set (here, a share
  // link, or code calling setFill): checked each frame, refreshed on a change.
  let shownFill = '';
  const syncFill = () => {
    const key = JSON.stringify(viewer.fill);
    if (key === shownFill) return;
    shownFill = key;
    for (const [k, scrub] of fillInputs) if (k !== 'gaps') scrub.set(viewer.fill[k]);
    backfillBox.checked = viewer.fill.backfill;
    enclosedBox.checked = viewer.fill.enclosedOnly;
    fillState();
  };
  const followFill = () => { requestAnimationFrame(followFill); syncFill(); };
  followFill();
  const background = buildBackgroundUI(viewer, params, paper, el('div', { className: 'row wide' }, el('label', { textContent: 'Colour' }), bg), () => bg.value, () => {
    refresh();
    o.onSplatsChanged?.();
  });
  paper.append(
    help(el('div', { className: 'row wide', title: 'Paper texture and a vignette, over the colour or the sky' }, el('label', { textContent: 'Grain' }), grain.el)),
  );

  // Animation: the strokes redrawn a little differently, a few times a second.
  animSection.classList.add('animation');
  const anim = { ...defaultAnimation, ...defaultLook.animation };
  const animOn = el('input', { type: 'checkbox', checked: !!defaultLook.animation });
  const animRows: HTMLElement[] = [];
  const animInputs: [AnimKey, ScrubNumber, number][] = [];
  const syncSpaces: (() => void)[] = [];
  const animate = () => {
    viewer.setAnimation(animOn.checked ? anim : null);
    animRows.forEach((r) => r.classList.toggle('inactive', !animOn.checked));
    for (const sync of syncSpaces) sync();
  };
  animOn.onchange = animate;
  type Transform = 'turn' | 'move' | 'size';
  type AnimKey = Transform | `${Transform}Px` | 'fps' | 'curve' | 'hue' | 'saturation' | 'brightness';
  const animInput = (key: AnimKey, label: string, min: number, max: number, step: number, format: (v: number) => string, scale = 1) => {
    const scrub = scrubNumber({
      value: anim[key] * scale, min, max, step, reset: defaultAnimation[key] * scale, label, format,
      parse: (t) => { const v = parseFloat(t.replace(/^[\s±+]+/, '')); return Number.isFinite(v) ? v : undefined; },
      onChange: (v) => { anim[key] = v / scale; animate(); },
    });
    animInputs.push([key, scrub, scale]);
    return scrub.el;
  };
  const animRow = (key: AnimKey, label: string, min: number, max: number, step: number, format: (v: number) => string, title: string, scale = 1) => {
    animRows.push(el('div', { className: 'row', title }, el('label', { textContent: label }),
      animInput(key, label, min, max, step, format, scale)));
  };
  const jitterRow = (key: Transform, label: string, objectHelp: string, screenHelp: string) => {
    const mode = `${key}By` as const;
    const screen = animInput(`${key}Px`, label, 0, 40, 0.1, v => `±${+v.toFixed(1)} px`);
    const object = key === 'turn'
      ? animInput(key, label, 0, 30, 0.5, v => `±${v}°`)
      : animInput(key, label, 0, key === 'move' ? 100 : 50, 1, v => `±${v}%`, 100);
    const spaces = (['screen', 'object'] as const).map(space => {
      const pixel = space === 'screen';
      const button = el('button', { type: 'button', role: 'radio', textContent: pixel ? 'Screen' : 'Object',
        title: pixel ? screenHelp : objectHelp });
      button.onclick = () => { anim[mode] = space; animate(); };
      button.onkeydown = e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const other = spaces[pixel ? 1 : 0];
        other.click();
        other.focus();
      };
      return button;
    });
    syncSpaces.push(() => {
      // Older saved looks call object movement 'width'.
      const pixel = anim[mode] === 'screen';
      screen.hidden = !pixel;
      object.hidden = pixel;
      spaces.forEach((button, i) => {
        const selected = (i === 0) === pixel;
        button.setAttribute('aria-checked', String(selected));
        button.tabIndex = selected ? 0 : -1;
      });
    });
    animRows.push(withHelpButton(el('div', { className: 'row jitter' },
      el('label', { textContent: label }), screen, object,
      el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: `${label} space` }, ...spaces)),
      `${screenHelp}\n\n${objectHelp}`));
  };
  animRow('fps', 'Speed', 1, 24, 1, (v) => `${v} fps`, 'Steps per second. Low speeds give a slow, hand-drawn boil. Higher speeds give a fast shimmer.');
  jitterRow('turn', 'Turn', 'Object rotates each stroke by up to this many degrees.',
    'Screen limits how far the tip turns in pixels. Longer strokes turn through a smaller angle.');
  jitterRow('move', 'Move', 'Object moves the centre along and across the stroke by a percentage of its width.',
    'Screen moves the centre along and across the stroke by up to this many pixels.');
  jitterRow('size', 'Size', 'Object grows or shrinks each stroke by a percentage of its size.',
    'Screen grows or shrinks each stroke evenly. The tip on its longer axis moves by up to this many pixels.');
  animRow('curve', 'Curve', 0, 100, 1, (v) => `±${v}% width`, 'Each step a stroke bends more or less, by up to this share of its width at its middle (brushes that bend only)', 100);
  animRow('hue', 'Hue', 0, 60, 1, (v) => `±${v}°`, 'Each step a stroke\'s colour is turned round the colour wheel by up to this, either way');
  animRow('saturation', 'Saturation', 0, 50, 1, (v) => `±${v}%`, 'Each step a stroke\'s colour gets up to this much more or less saturated', 100);
  animRow('brightness', 'Brightness', 0, 50, 1, (v) => `±${v}%`, 'Each step a stroke gets up to this much lighter or darker', 100);
  animSection.append(
    help(el('label', { className: 'check', title: 'Redraw every stroke slightly differently a few times a second, like the frames of a hand-drawn animation. Every change is random, new each step, and from the stroke\'s own place, so strokes shake in place and never drift.' }, animOn, 'Animate strokes')),
    ...animRows,
  );
  animate();
  // Resolution: the share of the canvas's pixels across that's rendered, then scaled up.
  let depthUI: ReturnType<typeof buildDepthResolutionUI> | undefined;
  const SCALES: [number, string][] = [[1, 'Full'], [0.75, '¾'], [0.5, '½'], [0.33, '⅓'], [0.25, '¼']];
  const SCALE_KEY = 'sploot-render-scale';
  const scaleNote = el('div', { className: 'hint-line' });
  const scaleButtons = SCALES.map(([v, label]) => {
    const b = el('button', { type: 'button', role: 'radio', textContent: label, title: v === 1 ? 'Every pixel of the screen' : `${Math.round(v * 100)}% across: ${Math.round(v * v * 100)}% of the pixels, scaled up` });
    b.onclick = () => setScale(v, true);
    return b;
  });
  // Only a resolution you picked other than Full is kept.
  const setScale = (v: number, save = false) => {
    viewer.setRenderScale(v);
    depthUI?.refresh();
    scaleButtons.forEach((b, i) => b.setAttribute('aria-checked', String(SCALES[i][0] === v)));
    const c = viewer.canvas;
    scaleNote.textContent = `${Math.round(c.width * v)} × ${Math.round(c.height * v)} px`;
    if (save) {
      try {
        if (v === 1) localStorage.removeItem(SCALE_KEY);
        else localStorage.setItem(SCALE_KEY, String(v));
      } catch { /* private mode */ }
    }
  };
  new ResizeObserver(() => setScale(viewer.renderScale)).observe(viewer.canvas);
  const saved = Number(params.get('scale') ?? (() => { try { return localStorage.getItem(SCALE_KEY); } catch { return null; } })() ?? 1);
  setScale(SCALES.find(([v]) => v === saved)?.[0] ?? 1);
  if (saved === 1) { try { localStorage.removeItem(SCALE_KEY); } catch { /* private mode */ } }  // kept by older versions
  // Where the splats are sorted back to front (kept only when not the
  // viewer's own, Auto unless the page chose; ?sort=gpu / cpu).
  const SORTS: [SortMode, string, string][] = [
    ['auto', 'Auto', viewer.backend === 'webgpu' ? 'Sort on the GPU at every scene size' : 'The GPU for scenes up to about half a million splats, the worker above'],
    ['gpu', 'GPU', 'Sort on the GPU, in the frame: a few ms for a million splats, and the order is always up to date. It takes that time from drawing, though'],
    ['cpu', 'Worker', 'Sort on another CPU thread, in the background: frames don\'t wait for it, and the new order arrives a frame or two later'],
  ];
  const SORT_KEY = 'sploot-sort';
  const ownSort = viewer.sortMode;
  const sortButtons = SORTS.map(([m, label, title]) => {
    const b = el('button', { type: 'button', role: 'radio', textContent: label, title });
    b.onclick = () => setSort(m, true);
    return b;
  });
  const setSort = (m: SortMode, save = false) => {
    viewer.sortMode = m;
    depthUI?.refresh();
    sortButtons.forEach((b, i) => b.setAttribute('aria-checked', String(SORTS[i][0] === m)));
    if (save) {
      try {
        if (m === ownSort) localStorage.removeItem(SORT_KEY);
        else localStorage.setItem(SORT_KEY, m);
      } catch { /* private mode */ }
    }
  };
  const savedSort = params.get('sort') ?? (() => { try { return localStorage.getItem(SORT_KEY); } catch { return null; } })();
  setSort(SORTS.find(([m]) => m === savedSort)?.[0] ?? ownSort);
  // On/off switches kept between visits (or set by ?name=0 / 1), only while
  // they differ from their default.
  const savedCheck = (key: string, param: string, def: boolean, apply: (on: boolean) => void) => {
    const box = el('input', { type: 'checkbox' });
    const v = params.get(param) ?? (() => { try { return localStorage.getItem(key); } catch { return null; } })();
    box.checked = v === null ? def : v !== '0';
    // Older versions kept defaults too.
    if (!params.has(param) && v !== null && box.checked === def) { try { localStorage.removeItem(key); } catch { /* private mode */ } }
    box.onchange = () => {
      apply(box.checked);
      try {
        if (box.checked === def) localStorage.removeItem(key);
        else localStorage.setItem(key, box.checked ? '1' : '0');
      } catch { /* private mode */ }
    };
    apply(box.checked);
    return box;
  };
  // Ambient occlusion: creases and corners darken the strokes there. On or
  // off by a checkbox; the strength you had comes back when it's turned on again.
  const AO_STRENGTH = 0.6;
  let aoAmount = viewer.ambientOcclusion.strength || AO_STRENGTH;
  const aoOn = el('input', { type: 'checkbox', checked: viewer.ambientOcclusion.strength > 0 });
  const aoStrength = scrubNumber({ value: aoAmount, min: 0.05, max: 1, step: 0.05, reset: AO_STRENGTH, label: 'Crease shading strength', ...percent,
    onChange: (v) => { aoAmount = v; if (aoOn.checked) viewer.setAmbientOcclusion({ strength: v }); } });
  const aoRadius = scrubNumber({ value: viewer.ambientOcclusion.radius, min: 0.02, max: 0.5, step: 0.01, reset: defaultAmbientOcclusion.radius, label: 'Crease shading radius', format: (v) => v.toFixed(2),
    onChange: (v) => viewer.setAmbientOcclusion({ radius: v }) });
  const aoSubRows = [
    el('div', { className: 'row', title: 'How much creases and corners darken' }, el('label', { textContent: 'Strength' }), aoStrength.el),
    help(el('div', { className: 'row', title: 'How far round each point it looks for surfaces that close it in, as a share of the camera\'s distance to what it orbits' }, el('label', { textContent: 'Radius' }), aoRadius.el)),
  ];
  const aoState = () => aoSubRows.forEach((r) => r.classList.toggle('inactive', !aoOn.checked));
  aoOn.onchange = () => { viewer.setAmbientOcclusion({ strength: aoOn.checked ? aoAmount : 0 }); aoState(); };
  aoState();
  const aoRows = [
    help(el('label', { className: 'check', title: 'Ambient occlusion: creases, corners and the ground under things darken the strokes there, worked out from the scene\'s depth. Each stroke darkens its own colour, so it stays in the painting\'s style. Photographed scenes already have their real shadows in their colours, so this deepens them rather than adding light that wasn\'t there.' }, aoOn, 'Crease shading')),
    ...aoSubRows,
  ];
  const occ = savedCheck('sploot-occlusion', 'occlusion', false, (on) => viewer.setOcclusion(on));
  const colourSampling = savedCheck('sploot-color-sampling', 'colorsampling', true, (on) => viewer.setColorSampling(on));
  const fpsOn = savedCheck('sploot-fps', 'fps', false, (on) => o.fps.show(on));
  const pacing = savedCheck('sploot-pacing', 'pacing', true, (on) => (viewer.framePacing = on));
  const frontToBack = savedCheck('sploot-front-to-back', 'fronttoback', true, (on) => (viewer.frontToBack = on));
  const gaussiansFrontToBack = savedCheck('sploot-gaussians-front-to-back', 'gaussiansfronttoback', true, (on) => (viewer.gaussiansFrontToBack = on));
  const nearViewSort = savedCheck('sploot-near-view-sort', 'nearviewsort', false, (on) => (viewer.sortNearViewOnly = on));
  const slimVaryings = savedCheck('sploot-slim-varyings', 'slimvaryings', false, (on) => (viewer.slimVaryings = on));
  const textureDerivatives = savedCheck('sploot-texture-derivatives', 'texturederivatives', true, (on) => (viewer.textureDerivatives = on));

  // Distance detail (see detail.ts): the scene's own splats near the camera,
  // a coarser copy of them further off, faded between region by region.
  // Kept in this browser, as the other Rendering settings that suit a device are.
  const DETAIL_KEY = 'sploot-detail';
  const detail: DetailOptions = { ...defaultDetail };
  try { Object.assign(detail, JSON.parse(localStorage.getItem(DETAIL_KEY) ?? '{}')); } catch { /* none kept */ }
  if (params.has('detail')) detail.enabled = params.get('detail') !== '0';
  const keepDetail = () => {
    try {
      if (JSON.stringify(detail) === JSON.stringify(defaultDetail)) localStorage.removeItem(DETAIL_KEY);
      else localStorage.setItem(DETAIL_KEY, JSON.stringify(detail));
    } catch { /* private mode */ }
  };
  const detailNote = el('div', { className: 'hint' });
  let buildingDetail = 0;
  const showDetailNote = () => {
    const far = viewer.detailFarCount, near = viewer.splatCount;
    if (!detail.enabled || !near) detailNote.textContent = '';
    else if (buildingDetail) detailNote.textContent = 'Making the far copy…';
    else if (far) detailNote.textContent = `Far copy: ${far.toLocaleString()} splats for the scene's ${near.toLocaleString()}`;
    else detailNote.textContent = 'The far copy exceeds this GPU’s limit. Increase Merge amount and try again.';
  };
  const applyDetail = async (o: Partial<DetailOptions>) => {
    Object.assign(detail, o);
    keepDetail();
    detailRows.classList.toggle('inactive', !detail.enabled);
    const building = detail.enabled && ('enabled' in o || 'coarseness' in o);
    if (building) { buildingDetail++; showDetailNote(); }
    try {
      await viewer.setDetail(o);
    } finally {
      if (building) buildingDetail--;
      showDetailNote();
    }
  };
  const detailOn = el('input', { type: 'checkbox', checked: detail.enabled });
  detailOn.onchange = () => void applyDetail({ enabled: detailOn.checked });
  const detailAt = scrubNumber({ value: detail.distance, min: 0.05, max: 2, step: 0.05, reset: defaultDetail.distance, label: 'Merge distance',
    format: (v) => `${v.toFixed(2)}×`, onChange: (v) => void applyDetail({ distance: v }) });
  const detailBand = scrubNumber({ value: detail.band, min: 0.05, max: 1, step: 0.05, reset: defaultDetail.band, label: 'Blend', ...percent,
    onChange: (v) => void applyDetail({ band: v }) });
  const detailCoarse = scrubNumber({ value: detail.coarseness, min: 0.2, max: 1, step: 0.05, reset: defaultDetail.coarseness, label: 'Merge amount', live: false,
    format: (v) => v.toFixed(2), onChange: (v) => void applyDetail({ coarseness: v }) });
  const detailRows = el('div', { className: 'sky-rows' },
    help(el('div', { className: 'row', title: 'How far from the camera the coarse copy takes over, as a share of the size of the scene (half its width, leaving out far stragglers and the sky). Lower: more of the scene is coarse, and faster.' },
      el('label', { textContent: 'Merge distance' }), detailAt.el)),
    help(el('div', { className: 'row', title: 'How gradually it changes over: the width of the cross-fade, as a share of the switch distance. Over it the near splats fade out as the coarse ones fade in, both fully there at the switch distance, so there\'s no hard edge or see-through band.' },
      el('label', { textContent: 'Blend' }), detailBand.el)),
    help(el('div', { className: 'row', title: 'How coarse the far copy is: the scene merged into fewer, bigger splats, as Cleanup & simplify\'s Merge splats does. Higher: fewer splats far off (faster), blotchier there. Changing it makes the copy again.' },
      el('label', { textContent: 'Merge amount' }), detailCoarse.el)),
    detailNote,
  );
  detailRows.classList.toggle('inactive', !detail.enabled);
  if (detail.enabled || JSON.stringify(detail) !== JSON.stringify(defaultDetail)) void viewer.setDetail(detail).then(showDetailNote);
  // Its own section, after Rendering (its checkbox on the title line).
  const detailRowsAll = [
    help(el('label', { className: 'check', title: 'Replace distant regions with fewer, larger splats. This can erase fine detail and takes a moment to build. Leave it off to change only pixel resolution.' },
      detailOn, 'Merge distant splats')),
    detailRows,
  ];
  const unavailable = !navigator.gpu || (o.renderer.requested === 'webgpu' && viewer.backend !== 'webgpu');
  const backends = (['webgl2', 'webgpu'] as const).map((backend) => {
    const button = el('button', { type: 'button', role: 'radio', textContent: rendererNames[backend],
      disabled: backend === 'webgpu' && unavailable });
    button.setAttribute('aria-checked', String(viewer.backend === backend));
    button.onclick = async () => {
      if (viewer.backend === backend || button.disabled) return;
      button.disabled = true;
      try {
        let url = new URL(location.href);
        if (viewer.splatCount) {
          const link = await o.shareLink(new URL(url));
          if (link.withScene) {
            url = new URL(link.url);
            // Keep the edited look on the client during the reload, even
            // when it is small enough to fit in an ordinary share link.
            const look = url.searchParams.get('look');
            if (look) {
              url.searchParams.delete('look');
              url.hash = 'look=' + look;
            }
          }
        }
        if (backend === o.renderer.defaultBackend) url.searchParams.delete('backend');
        else url.searchParams.set('backend', backend);
        location.assign(url);
      } catch (error) {
        button.disabled = false;
        console.warn('Could not preserve the current view', error);
        rendererNote.textContent = 'Could not save the view for reload. Export your settings before refreshing.';
      }
    };
    return button;
  });
  const rendererNote = el('div', { className: 'hint-line', textContent: unavailable ? 'WebGPU unavailable' : 'Switching reloads the page' });
  section('Rendering', false, false).append(
    help(el('div', { className: 'row wide', title: unavailable ? 'WebGPU is unavailable in this browser. Using WebGL2.'
        : 'Switching reloads the page with your current view and shareable settings. Local files will need reopening.' },
      el('label', { textContent: 'Renderer' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Renderer' }, ...backends))),
    rendererNote,
    help(el('div', { className: 'row wide', title: 'Render fewer pixels and scale the picture up: much faster on big or high-DPI screens, a little softer. Brush sizes follow, so the painting keeps its look.' },
      el('label', { textContent: 'Resolution' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Resolution' }, ...scaleButtons))),
    scaleNote,
    help(el('div', { className: 'row wide', title: 'Where the splats are put in order, back to front, each time the view turns' },
      el('label', { textContent: 'Sorting' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Sorting' }, ...sortButtons))),
    help(el('label', { className: 'check', title: 'On high-DPI screens, render at 1× while the camera moves and sharpen when it stops. Faster on big scenes.' },
      motion, 'Lower resolution while moving')),
    help(el('label', { className: 'check', title: 'Big scenes (sorted on the CPU): sort only the splats on screen or near it, and leave out the rest (behind the camera or well off to the side) until the view comes round to them. Less to sort, to send to the GPU and to draw. But a fast flick can show a gap at the edge for a frame or so, and moving re-sorts too. Compare the sort time and frame rate (Show frame rate) with it on and off.' },
      nearViewSort, 'Sort only near the view')),
    help(el('label', { className: 'check', title: 'Strokes the surfaces in front of them hide fade out, by how much of their splat the plain Gaussian render shows. Off, they paint through wherever the strokes in front leave a gap.' },
      occ, 'Occlusion')),
    help(el('label', { className: 'check', title: 'Strokes take the plain Gaussian render\'s colour where their splat lies (by each brush\'s From Gaussians), which evens out blotchy splat colours. Off, every stroke keeps its splat\'s own colour.\n\nThis or Occlusion renders the scene once more as Gaussians, at low resolution (which also lets strokes follow edges); with both off that is skipped, about 1 ms a frame faster.' },
      colourSampling, 'Colour sampling')),
    ...aoRows,
    help(el('label', { className: 'check', title: 'When frames take longer than the screen\'s refresh, draw them on an even fraction of it (60, 40 or 30 fps on a 120 Hz screen) so each stays on screen equally long. Motion is even, at a somewhat lower frame rate; off, it draws each frame as soon as it can, faster on average but uneven (70 fps on a 120 Hz screen shows frames for one refresh or two at random).' },
      pacing, 'Even frame pacing')),
    help(el('label', { className: 'check', title: 'Draw the strokes nearest first, and skip the pixels they already cover. On big scenes most pixels are painted over many times and only the front few strokes show, so this shades far fewer of them, for a few small passes more. The picture looks the same either way; off, every stroke is drawn in full, back to front. Compare the frame rate with it on and off.' },
      frontToBack, 'Front-to-back strokes')),
    help(el('label', { className: 'check', title: 'The same for the small Gaussian render behind colour sampling, occlusion and crease shading: nearest splats first, skipping the pixels they already cover. The result is the same either way. Compare its GPU time (Show frame rate) with it on and off.' },
      gaussiansFrontToBack, 'Front-to-back Gaussians')),
    help(el('label', { className: 'check', title: 'Hand each pixel of a stroke only which stroke it is, and have it look up the stroke\'s colour, size and the rest itself, instead of handing every pixel a dozen values. The picture looks the same either way. Compare the strokes\' GPU time with it on and off (Show frame rate).' },
      slimVaryings, 'Slim stroke varyings')),
    help(el('label', { className: 'check', title: 'Textured brushes work out how their texture is scaled and turned once per stroke, instead of at every pixel. The picture looks the same either way. Compare the strokes\' GPU time with it on and off (Show frame rate).' },
      textureDerivatives, 'Per-stroke texture scale')),
    el('label', { className: 'check', title: 'Show the active renderer, frames per second and GPU time per render pass (when available) at the top right. The picture is only redrawn when something changes, so it reads "idle" while nothing moves.' },
      fpsOn, 'Show frame rate'),
    fillGroup,
  );
  depthUI = buildDepthResolutionUI(viewer, section('Splat resolution by depth', false, false), el);
  section('Merge distant splats', false, false).append(...detailRowsAll);

  // A preset's look beyond the brush (see Look): Animate, and the page's
  // own part (the demo's Cleanup & simplify), or the defaults for that.
  const getLook = (): Look => ({
    animation: animOn.checked ? { ...anim } : null,
    ...(o.look?.get() ?? { cleanup: defaultLook.cleanup, simplify: defaultLook.simplify }),
  });
  // Set them (and the panel).
  const setLook = (l: Look, prepared = false) => {
    // Saved looks without space selectors retain the original degree and percentage units.
    Object.assign(anim, defaultAnimation, l.animation ?? defaultLook.animation);
    animOn.checked = !!l.animation;
    for (const [k, scrub, scale] of animInputs) scrub.set((anim[k] as number) * scale);
    animate();
    o.look?.set(l, prepared);
  };

  // For settings files: the rest of the Rendering section, the settings that
  // suit a device (a share link leaves them out, as the link's opener has
  // their own). Setting them keeps them, as picking them does.
  const deviceChecks = { motion, nearViewSort, pacing, frontToBack, gaussiansFrontToBack, slimVaryings, textureDerivatives, showFrameRate: fpsOn };
  type DeviceRender = { resolution: number; sorting: SortMode; detail: DetailOptions; depthResolution: DepthResolutionOptions } & Record<keyof typeof deviceChecks, boolean>;
  const getDeviceRender = (): DeviceRender => ({
    resolution: viewer.renderScale,
    sorting: viewer.sortMode,
    detail: { ...detail },
    depthResolution: viewer.depthResolutionOptions,
    ...(Object.fromEntries(Object.entries(deviceChecks).map(([k, box]) => [k, box.checked])) as Record<keyof typeof deviceChecks, boolean>),
  });
  const setDeviceRender = (d: unknown) => {
    if (!d || typeof d !== 'object') return;
    const r = d as Partial<DeviceRender>;
    const scale = SCALES.find(([v]) => v === r.resolution)?.[0];
    if (scale !== undefined) setScale(scale, true);
    const sort = SORTS.find(([m]) => m === r.sorting)?.[0];
    if (sort) setSort(sort, true);
    if (r.depthResolution && typeof r.depthResolution === 'object') depthUI?.set(r.depthResolution);
    // Distance detail: what the file has of it, the rest as it is.
    if (r.detail && typeof r.detail === 'object') {
      const o: Partial<DetailOptions> = {};
      for (const k of ['distance', 'band', 'coarseness'] as const) if (typeof r.detail[k] === 'number' && Number.isFinite(r.detail[k])) o[k] = r.detail[k];
      if (typeof r.detail.enabled === 'boolean') o.enabled = r.detail.enabled;
      detailOn.checked = o.enabled ?? detail.enabled;
      if (o.distance !== undefined) detailAt.set(o.distance);
      if (o.band !== undefined) detailBand.set(o.band);
      if (o.coarseness !== undefined) detailCoarse.set(o.coarseness);
      void applyDetail(o);
    }
    for (const [k, box] of Object.entries(deviceChecks)) {
      const v = (r as Record<string, unknown>)[k];
      if (typeof v !== 'boolean' || v === box.checked) continue;
      box.checked = v;
      box.dispatchEvent(new Event('change'));
    }
  };

  // For share links: what the Rendering section's look settings (not its
  // speed ones, which suit this device) and the background colour are.
  const getShareRender = (): ShareRender => ({
    fill: { ...viewer.fill },
    ao: { ...viewer.ambientOcclusion },
    occlusion: occ.checked,
    colorSampling: colourSampling.checked,
    background: { color: bg.value, grain: viewer.grain },
  });
  // Set them and the panel (the checkboxes without keeping them as yours).
  const setShareRender = (r: ShareRender) => {
    viewer.setFill(r.fill);
    syncFill();
    aoOn.checked = r.ao.strength > 0;
    if (r.ao.strength > 0) aoAmount = r.ao.strength;
    aoStrength.set(aoAmount);
    aoRadius.set(r.ao.radius);
    viewer.setAmbientOcclusion(r.ao);
    aoState();
    // A scene's starting look loads after the URL switches.
    occ.checked = params.has('occlusion') ? params.get('occlusion') !== '0' : r.occlusion;
    viewer.setOcclusion(occ.checked);
    colourSampling.checked = r.colorSampling;
    viewer.setColorSampling(r.colorSampling);
    bg.value = r.background.color;
    viewer.setBackground(bg.value, r.background.grain);
    background.refresh();
    document.body.style.background = bg.value;
    grain.set(r.background.grain);
  };

  /** Shows the brush as the viewer has it now: the stroke limits, rules and brush set. */
  function sync() {
    const b = viewer.brush;
    for (const [k, scrub] of inputs) scrub.set(b[k as NumKey] ?? 0);
    rules.render();
    sizesInput.value = b.brushSizes.join(', ');
  }
  /** The same, and its effects (folded) and volumetric. */
  function syncBrush() {
    sync();
    syncEffects(true);
    syncVolumetric();
  }

  /** After a scene loads (or its splats change): the rules' shares of it, and whether it has a sky of its own. */
  function refresh() {
    rules.refreshShares();
    background.refresh();
    depthUI?.refresh();
    showDetailNote();
  }

  // Everything that makes the picture, as differences from the defaults (see
  // share.ts): the brush and its rules, effects, volumetric, the look,
  // Rendering's look settings and the background. Not Rendering's speed
  // settings, which suit the device.
  // Version 1 links and settings omit animation when it is off.
  const sharedLookDefaults: Look = { ...defaultLook, animation: null };
  function shareState() {
    return {
      preset: presets.value || undefined,
      brush: diff(viewer.brush, defaultBrush),
      effects: diff(viewer.effects, []),
      volumetric: diff(viewer.volumetric, defaultVolumetric),
      look: diff(getLook(), sharedLookDefaults),
      render: diff(getShareRender(), defaultRender),
      sky: background.shareSky() ?? undefined,
    };
  }
  function applyShareState(st: Record<string, unknown>, prepared = false) {
    viewer.setBrush(merge(defaultBrush, st.brush));
    viewer.setEffects(Array.isArray(st.effects) ? st.effects : null);
    viewer.setVolumetric(merge(defaultVolumetric, st.volumetric));
    // The preset it was made from, by name (one of yours only if you have one of that name).
    const p = typeof st.preset === 'string' ? st.preset : '';
    fillPresets(p.startsWith(USER) ? (p.slice(USER.length) in userPresets() ? p : '') : p in brushPresets ? p : '');
    syncBrush();
    setLook(merge(sharedLookDefaults, st.look), prepared);
    setShareRender(merge(defaultRender, st.render));
    const s = st.sky as ShareSky | undefined;
    if (s && (s.kind === 'colour' || s.kind === 'scene' || (s.kind === 'hdri' && typeof s.id === 'string'))) background.share(s);
  }

  sync();

  // The render mode: the plain splats, or brush strokes (the sections
  // marked sploot only grey out without them).
  function setMode(mode: 'splat' | 'sploot') {
    viewer.setMode(mode);
    for (const b of o.modeButtons) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
    for (const d of brushSections) d.classList.toggle('inactive', mode === 'splat');
  }
  for (const b of o.modeButtons) b.onclick = () => setMode(b.dataset.mode as 'splat' | 'sploot');
  setMode(viewer.mode);

  // Sections turned on and off as a whole: their checkbox on the title line.
  checksIntoTitles(o.controls);
  return {
    /** Adds a section after the others (the demo's Stats). */
    section,
    /** The preset menu's value ('' for none). */
    get preset() { return presets.value; },
    getLook,
    setLook,
    setMode,
    refresh,
    shareState,
    applyShareState,
    /** Applies a settings file (see Export settings), one dropped on the picture, say: false if it isn't one. */
    importSettings: importFile,
    importAbr: rules.importAbr,
    /** Gives a newly loaded scene (by a key of its own) the background it had, or its default. */
    applySceneSky: background.applySceneSky,
    /** Call as another scene starts loading (before applySceneSky once it's in): a background picked meanwhile is kept for it. */
    sceneLoading: background.sceneLoading,
    /** Shows a sky from a URL or file (one dropped on the picture, say). */
    setSkyFrom: background.setSkyFrom,
  };
}

/** A sky file: a Radiance .hdr or an image (a JPEG, PNG or WebP panorama). */
export const isSkyFile = (f: File) => /\.hdr$/i.test(f.name) || f.type.startsWith('image/');

// ---------- Sky ----------

// CC0 HDRIs from Poly Haven (polyhaven.com), loaded from their CDN.
const PH = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/';
// CC0 skies from Poly Haven (mostly their "pure sky" ones, with no ground), by time of day.
const sky = (group: string, id: string, title: string, file: string) => ({ group, id, title, url: `${PH}${file}_2k.hdr` });
const skies = [
  sky('Day', 'kloofendal', 'Partly cloudy (Kloofendal)', 'kloofendal_48d_partly_cloudy_puresky'),
  sky('Day', 'clear', 'Clear (Kloofendal)', 'kloofendal_43d_clear_puresky'),
  sky('Day', 'noon', 'Clear noon (Qwantani)', 'qwantani_noon_puresky'),
  sky('Day', 'summer', 'Summer clouds (Sunflowers)', 'sunflowers_puresky'),
  sky('Day', 'autumn', 'Autumn afternoon', 'autumn_field_puresky'),
  sky('Grey', 'overcast', 'Overcast', 'overcast_soil_puresky'),
  sky('Grey', 'misty', 'Misty morning', 'kloofendal_misty_morning_puresky'),
  sky('Grey', 'snow', 'Snowy', 'snow_field_puresky'),
  sky('Sunrise & sunset', 'kiara', 'Dawn (Kiara)', 'kiara_1_dawn'),
  sky('Sunrise & sunset', 'sunrise', 'Sunrise (Kloppenheim)', 'kloppenheim_06_puresky'),
  sky('Sunrise & sunset', 'wasteland', 'Sunrise clouds (Wasteland)', 'wasteland_clouds_puresky'),
  sky('Sunrise & sunset', 'venice', 'Venice sunset', 'venice_sunset'),
  sky('Sunrise & sunset', 'belfast', 'Sunset (Belfast)', 'belfast_sunset_puresky'),
  sky('Sunrise & sunset', 'sunset', 'Sunset (Qwantani)', 'qwantani_sunset_puresky'),
  sky('Sunrise & sunset', 'industrial', 'Hazy sunset (Industrial)', 'industrial_sunset_puresky'),
  sky('Sunrise & sunset', 'evening', 'Evening', 'evening_road_01_puresky'),
  sky('Sunrise & sunset', 'qwantani', 'Dusk (Qwantani)', 'qwantani_dusk_2_puresky'),
  sky('Night', 'moonrise', 'Moonrise', 'qwantani_moonrise_puresky'),
  sky('Night', 'stars', 'Starry night', 'kloppenheim_02_puresky'),
  sky('Night', 'cloudynight', 'Cloudy night', 'kloppenheim_07_puresky'),
];

/**
 * Paper colour or sky, then what each needs. A sky is the scene's own (its
 * environment splats, for scenes that have one, or else the colour its own
 * viewer shows behind it, for a SuperSplat scene with no sky splats) or an
 * HDRI. `paper`: the paper colour picked. `changed` is called after the
 * scene's own sky is shown or hidden.
 */
function buildBackgroundUI(viewer: SplootViewer, params: URLSearchParams, div: HTMLElement, colourRow: HTMLElement, paper: () => string, changed: () => void) {
  const skyFile = el('input', { type: 'file', accept: '.hdr,image/*', hidden: true });
  /** The background a share link gives the first scene, over the one it would have. */
  let sharedSky: ShareSky | undefined;
  // The sky menu: a button that opens a searchable list (the scene's own
  // sky, the Poly Haven skies by time of day, and one you imported).
  const pickLabel = el('span');
  const pick = el('button', { type: 'button', className: 'menu-button', title: 'The sky behind the scene: its own, or an equirectangular panorama', ariaHasPopup: 'listbox' },
    pickLabel, el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  let pickValue = '';
  let ownName = '';
  const setPick = (v: string) => {
    pickValue = v;
    pickLabel.textContent = v === 'scene' ? "Scene's own" : v === 'own' ? ownName : skies.find((k) => k.id === v)?.title ?? '';
  };
  pick.onclick = () => searchMenu(pick, [
    ...(hasOwn() ? [{
      value: 'scene', label: "Scene's own", group: 'This scene',
      note: viewer.environmentCount > 0
        ? `The sky and far surroundings this scene comes with: ${viewer.environmentCount.toLocaleString()} splats`
        : `The colour its own viewer shows behind it (${sceneColour}): it has no sky of its own`,
    }] : []),
    ...skies.map((k) => ({ value: k.id, label: k.title, group: k.group })),
    ...(ownName ? [{ value: 'own', label: ownName, group: 'Imported' }] : []),
  ], (v) => {
    picked = true;
    if (v === 'own') return chosenFile && setSkyFrom(chosenFile);
    if (v === 'scene') return pickSceneSky();
    const k = skies.find((x) => x.id === v)!;
    setSkyFrom(k.url, k.title);
  }, { placeholder: 'Search skies…', current: pickValue, width: 280 });
  const importBtn = el('button', { className: 'small-button', textContent: 'Import…', title: 'Load an equirectangular sky: a Radiance .hdr, or a JPEG / PNG / WebP panorama. You can also drop one on the picture.' });
  importBtn.onclick = () => skyFile.click();
  skyFile.onchange = () => {
    const f = skyFile.files?.[0];
    if (f) { picked = true; setSkyFrom(f); }
    skyFile.value = '';
  };
  const note = el('div', { className: 'hint sky-note' });
  const exposureIn = scrubNumber({
    value: viewer.skyOptions.exposure, min: -8, max: 8, step: 0.1, reset: 0, label: 'Exposure',
    format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`,
    onChange: (v) => { picked = true; viewer.setSkyOptions({ exposure: v }); remember(); },
  });
  const rotationIn = scrubNumber({
    value: viewer.skyOptions.rotation, min: -180, max: 180, step: 1, reset: 0, label: 'Rotation', format: (v) => `${v}°`,
    onChange: (v) => { picked = true; viewer.setSkyOptions({ rotation: v }); remember(); },
  });
  const hdriRows = el('div', { className: 'sky-rows' },
    note,
    el('div', { className: 'row', title: 'Brightness of the sky, in stops' }, el('label', { textContent: 'Exposure' }), exposureIn.el),
    el('div', { className: 'row', title: 'Turn the sky around the up axis' }, el('label', { textContent: 'Rotation' }), rotationIn.el),
  );
  const skyRows = el('div', { className: 'sky-rows' },
    el('div', { className: 'row wide sky-pick' }, el('label', { textContent: 'Sky' }), pick, importBtn),
    hdriRows,
  );

  // What's picked. 'scene' (the scene's own sky) stands for the colour in a
  // scene without one, and comes back in the next scene that has one.
  // Going back to the colour keeps the sky that was picked, for coming back to it.
  type Choice = 'colour' | 'scene' | 'hdri';
  let choice: Choice = viewer.environmentShown ? 'scene' : 'colour';
  let lastSky: 'scene' | 'hdri' = 'scene';
  let chosen: { src: string | File; label?: string } = { src: skies[0].url, label: skies[0].title };
  let chosenFile: File | null = null;

  // Each scene keeps its own background, colour or sky (which, and its
  // exposure and rotation), in this browser; an imported sky file only for
  // this visit. A scene seen for the first time gets its own sky if it has
  // one, else the paper colour; only a background other than that is kept.
  type SceneSky = ShareSky;
  const SKY_KEY = 'sploot.scene-skies';
  const stored = (): Record<string, SceneSky> => { try { return JSON.parse(localStorage.getItem(SKY_KEY) ?? '{}'); } catch { return {}; } };
  const fileSkies = new Map<string, { file: File; exposure: number; rotation: number }>();
  let sceneKey = '';
  let loadingScene = false;
  let applying = false;
  // A background picked while a scene loads (sceneLoading to applySceneSky) is
  // for that scene: it stays when the scene's in, rather than its saved or
  // own background replacing it, and is kept for it. (Until then there's no
  // scene to keep it for: not the one before, which you've left.)
  let picked = false;
  const remember = () => {
    if (!sceneKey || applying || loadingScene) return;
    const { exposure, rotation } = viewer.skyOptions;
    const all = stored();
    fileSkies.delete(sceneKey);
    if (choice === 'hdri' && chosen.src instanceof File) {
      fileSkies.set(sceneKey, { file: chosen.src, exposure, rotation });
      delete all[sceneKey];
    } else if (choice === 'hdri') {
      const id = skies.find((k) => k.url === chosen.src)?.id;
      if (id) all[sceneKey] = { kind: 'hdri', id, exposure, rotation };
    } else if (choice === (hasOwn() ? 'scene' : 'colour')) delete all[sceneKey];  // its default
    else all[sceneKey] = { kind: choice };
    try {
      if (Object.keys(all).length) localStorage.setItem(SKY_KEY, JSON.stringify(all));
      else localStorage.removeItem(SKY_KEY);
    } catch { /* full or private mode */ }
  };
  /** The colour the scene's own viewer shows behind it (see applySceneSky), for one with no sky splats. */
  let sceneColour: string | null = null;
  const hasOwn = () => viewer.environmentCount > 0 || sceneColour !== null;
  /** Behind the strokes: the scene's colour while its own sky is that, else the paper colour. */
  const showColour = () => {
    const own = shown() === 'scene' && viewer.environmentCount === 0 && sceneColour;
    viewer.setBackground(own || paper());
  };
  const shown = (): Choice => (choice === 'scene' && !hasOwn() ? 'colour' : choice);
  const kinds: ['colour' | 'sky', string][] = [['colour', 'Colour'], ['sky', 'Sky']];
  const kindButtons = kinds.map(([k, label]) => {
    const b = el('button', { type: 'button', textContent: label });
    b.setAttribute('role', 'radio');
    b.onclick = () => { picked = true; setKind(k); };
    return b;
  });
  const showChoice = () => {
    const s = shown();
    const kind = s === 'colour' ? 'colour' : 'sky';
    kindButtons.forEach((b, i) => b.setAttribute('aria-checked', String(kinds[i][0] === kind)));
    colourRow.classList.toggle('inactive', kind !== 'colour');
    skyRows.classList.toggle('inactive', kind !== 'sky');
    hdriRows.classList.toggle('inactive', s !== 'hdri');
    if (s === 'scene') setPick('scene');
    showColour();
  };
  // The scene's own sky is drawn only when it's the background.
  const useSceneSky = async (on: boolean) => {
    if (viewer.environmentShown === on) return;
    await viewer.showEnvironment(on);
    changed();
  };
  const setKind = (k: 'colour' | 'sky') => {
    if ((shown() === 'colour') === (k === 'colour')) return;
    if (k === 'sky') {
      if (lastSky === 'scene' && hasOwn()) pickSceneSky();
      else setSkyFrom(chosen.src, chosen.label);
      return;
    }
    choice = 'colour';
    ++loading;
    note.textContent = '';
    showChoice();
    viewer.setSky(null);
    useSceneSky(false);
    remember();
  };
  const pickSceneSky = () => {
    choice = lastSky = 'scene';
    ++loading;
    note.textContent = '';
    showChoice();
    viewer.setSky(null);
    useSceneSky(true);
    remember();
  };

  let loading = 0;
  const setSkyFrom = async (src: string | File | null, label?: string) => {
    if (!src) return setKind('colour');
    const id = ++loading;
    chosen = { src, label };
    choice = lastSky = 'hdri';
    if (src instanceof File) {
      chosenFile = src;
      ownName = src.name;
      setPick('own');
    } else {
      setPick(skies.find((k) => k.url === src)?.id ?? pickValue);
    }
    showChoice();
    useSceneSky(false);
    remember();
    note.textContent = 'Loading…';
    try {
      await viewer.setSky(src);
      if (id !== loading) return;
      note.textContent = src instanceof File ? '' : 'CC0, from Poly Haven';
    } catch (e) {
      if (id !== loading) return;
      note.textContent = String((e as Error).message ?? e).replace(/^sploot: /, '');
      await viewer.setSky(null);
    }
  };
  showChoice();
  // ?sky= picks the first scene's sky (without keeping it for that scene).
  let startSky = skies.find((k) => k.id === params.get('sky'));
  const applySceneSky = (key: string, colour: string | null = null) => {
    if (!loadingScene && key === sceneKey) return;  // the same scene again (another level of detail)
    loadingScene = false;
    sceneColour = colour;
    sceneKey = key;
    if (picked) {
      // Picked while it loaded: that, kept for this scene.
      picked = false;
      sharedSky = undefined;
      startSky = undefined;
      if (choice === 'scene' && hasOwn()) return pickSceneSky();
      if (choice !== 'hdri') choice = 'colour';
      showChoice();
      useSceneSky(false);
      remember();
      return;
    }
    applying = true;
    try {
      const file = fileSkies.get(key);
      let saved: SceneSky | undefined = stored()[key];
      // Older versions kept a scene's default background too.
      if (saved && saved.kind === (hasOwn() ? 'scene' : 'colour')) {
        const all = stored();
        delete all[key];
        try {
          if (Object.keys(all).length) localStorage.setItem(SKY_KEY, JSON.stringify(all));
          else localStorage.removeItem(SKY_KEY);
        } catch { /* private mode */ }
        saved = undefined;
      }
      const sky = sharedSky ?? (startSky ? { kind: 'hdri' as const, id: startSky.id, exposure: viewer.skyOptions.exposure, rotation: viewer.skyOptions.rotation } : saved);
      sharedSky = undefined;
      startSky = undefined;
      const at = (exposure: number, rotation: number) => {
        viewer.setSkyOptions({ exposure, rotation });
        exposureIn.set(exposure);
        rotationIn.set(rotation);
      };
      if (file) {
        at(file.exposure, file.rotation);
        setSkyFrom(file.file);
      } else if (sky?.kind === 'hdri' && skies.some((k) => k.id === sky.id)) {
        const k = skies.find((x) => x.id === sky.id)!;
        at(sky.exposure, sky.rotation);
        setSkyFrom(k.url, k.title);
      } else if (sky?.kind === 'colour' || !hasOwn()) {
        // (Not through setKind, which does nothing when the colour already shows.)
        choice = 'colour';
        ++loading;
        note.textContent = '';
        showChoice();
        viewer.setSky(null);
        useSceneSky(false);
      } else {
        pickSceneSky();
      }
    } finally {
      applying = false;
    }
  };
  div.append(
    el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Background' }, ...kindButtons),
    colourRow,
    skyRows,
    skyFile,
  );
  return {
    /** A sky from a URL or file you gave (one dropped on the picture, say). */
    setSkyFrom: (src: string | File | null, label?: string) => { picked = true; return setSkyFrom(src, label); },
    applySceneSky,
    /** Another scene starts loading: a background picked from now on is for it (see applySceneSky). */
    sceneLoading: (pending: boolean) => { loadingScene = pending; picked = false; },
    /** Offers the scene's own sky (for scenes that have one) and shows which background is on. */
    refresh: showChoice,
    /** The background now, for a share link; null for an imported sky file. */
    shareSky: (): ShareSky | null => {
      const s = shown();
      if (s !== 'hdri') return { kind: s };
      const id = chosen.src instanceof File ? undefined : skies.find((k) => k.url === chosen.src)?.id;
      return id ? { kind: 'hdri', id, ...viewer.skyOptions } : null;
    },
    /** A share link's background, for the next scene to load. */
    share: (s: ShareSky) => { sharedSky = s; },
  };
}

// ---------- Frame rate ----------

/** Frame rate, top right of `stage`: frames drawn over the last second (the picture only redraws when something changes). */
/** Something the page does on the CPU in every frame, timed (see frameRate's `cpu`). */
export interface CpuTime { name: string; ms: number | null }

/**
 * The frame rate over the picture, with the GPU's time per pass, grouped:
 * the splats', the meshes' (layers drawn among them) and the picture's
 * own. `cpu`: the page's own per-frame CPU work to list (monet's character).
 */
export function frameRate(viewer: SplootViewer, stage: HTMLElement, cpu?: () => CpuTime[]) {
  const box = el('div', { id: 'fps', hidden: true, title: 'Frames drawn per second, the average time between them and the longest gap in the last second (leaving out the gaps after the frames timed for the GPU figures below, which the timing itself holds up by tens of ms). Paced: frames take longer than the screen\'s refresh, so they are drawn on an even fraction of it (every frame on screen equally long).\n\nBelow: the GPU\'s time for each render pass, ms in a frame it runs in. Every tenth of a second one pass is timed, the passes taking turns, with the GPU made to finish what came before it first (which holds that frame up a little); each pass\'s last three seconds of samples are averaged. The total is their sum, as if one frame ran them all; all at their slowest: the sum of each pass\'s slowest sample. They\'re grouped: the splats\' passes, the meshes\' (layers drawn in among the strokes, like a character) and the picture\'s own, each with its sum.\n\ngaussians: the scene drawn small as plain Gaussians, for what\'s in brackets (colour sampling, occlusion…). stroke setup: each splat made into its stroke. paper: the background. strokes: all of them (front to back, in batches, with the pixels already covered marked between them). gaps (…): gap filling\'s steps. layer split: where each mesh part goes in the GPU sort\'s order (a short read back). layers: the mesh parts\' triangles, their depth and then their colour among the strokes. grade: scaled up to the screen, colour graded and cross-faded with the last frame. to canvas: copied to the screen. sort (GPU): the splats put in depth order on the GPU, when the view direction changes (scenes up to about 500k splats); order upload: bigger scenes are sorted on the CPU instead, and this is the new order sent to the GPU. Both only on some frames. Below, the page\'s own CPU work in each frame, if any (monet\'s character: its animation and bones), then the CPU sort: that sort\'s own time, in a worker on another core, so it holds up no frame, only how soon the order catches up with the view.' });
  stage.append(box);
  const times: number[] = [];
  // Which frames the GPU timer timed: they wait on the GPU before every pass
  // (tens of ms), so the gap after one isn't the renderer's own hitch.
  const timed: boolean[] = [];
  let timer = 0;
  // A fixed layout, so nothing jumps while it's read: every line padded to
  // one width, numbers in fixed columns, and every pass seen since it was
  // turned on keeps its row (a dash when it didn't run lately, like the sort).
  const NAME = 32, NUM = 7;
  const WIDTH = 2 + NAME + NUM + 3;
  const rows: string[] = [];
  const line = (text: string) => (text.length > WIDTH ? text.slice(0, WIDTH - 1) + '…' : text.padEnd(WIDTH));
  const row = (name: string, ms: number | null) => {
    const n = name.length > NAME ? name.slice(0, NAME - 1) + '…' : name.padEnd(NAME);
    return line(`  ${n}${(ms === null ? '–' : ms.toFixed(2)).padStart(NUM)} ms`);
  };
  // Which group a pass is in: the meshes', the picture's own, or else the splats'.
  const GROUPS = [['splats', 'splats'], ['meshes', 'meshes (layers)'], ['picture', 'picture']] as const;
  const group = (pass: string) => /^layer/.test(pass) ? 'meshes' : /^(paper|grade|to canvas)\b/.test(pass) ? 'picture' : 'splats';
  const update = () => {
    const now = performance.now();
    while (times.length && times[0] < now - 1000) { times.shift(); timed.shift(); }
    const lines: string[] = [];
    const renderer = rendererNames[viewer.backend];
    if (times.length < 2 || now - times[times.length - 1] > 300) {
      lines.push(line(`${renderer} · idle`), line(''));
    } else {
      const rate = ((times.length - 1) * 1000) / (times[times.length - 1] - times[0]);
      // The longest gap between frames: a hitch the average hides (not
      // counting the frames the GPU timer held up).
      let worst = 0;
      for (let i = 1; i < times.length; i++) if (!timed[i - 1]) worst = Math.max(worst, times[i] - times[i - 1]);
      const pace = viewer.framePace;
      lines.push(line(`${renderer} · ${String(Math.round(rate)).padStart(3)} fps ${(1000 / rate).toFixed(1).padStart(6)} ms   worst ${String(Math.round(worst)).padStart(4)} ms`));
      lines.push(line(pace.every > 1 ? `paced to ${Math.round(pace.refreshRate / pace.every)} fps` : 'not paced'));
    }
    lines.push(...gpuLines());
    box.textContent = lines.join('\n');
  };
  // GPU time per pass (from the last frames drawn, so they stay up while idle).
  const gpuLines = (): string[] => {
    if (!viewer.gpuTimingSupported) return [line(''), line('GPU timing: not in this browser')];
    const g = viewer.gpuTimes;
    if (!g) return [line(''), line('GPU: measuring…')];
    // New passes go in after the one before them in draw order.
    let after = -1;
    for (const p of g.passes) {
      const i = rows.indexOf(p.pass);
      if (i >= 0) after = i;
      else rows.splice(++after, 0, p.pass);
    }
    const ms = new Map(g.passes.map((p) => [p.pass, p.ms]));
    const out = [
      line(''),
      line(`${'GPU, per frame'.padEnd(2 + NAME)}${g.total.toFixed(2).padStart(NUM)} ms`),
      row('all at their slowest', g.worst),
    ];
    for (const [name, title] of GROUPS) {
      const mine = rows.filter((r) => group(r) === name);
      if (!mine.length) continue;
      const sum = mine.reduce((a, r) => a + (ms.get(r) ?? 0), 0);
      out.push(row(title, sum), ...mine.map((r) => row(`  ${r}`, ms.get(r) ?? null)));
    }
    const own = cpu?.() ?? [];
    if (own.length) out.push(line(''), line('CPU, in the frame'), ...own.map((c) => row(c.name, c.ms)));
    out.push(
      line(''),
      line('CPU, in a worker (off the frame)'),
      row(viewer.sortsOnGPU ? 'sort (sorted on the GPU)' : 'sort', viewer.sortsOnGPU ? null : viewer.cpuSortMs),
    );
    return out;
  };
  viewer.onDraw = (now) => { if (!box.hidden) { times.push(now); timed.push(viewer.gpuTimedLastFrame); } };
  return {
    show(on: boolean) {
      box.hidden = !on;
      viewer.gpuTiming = on;
      times.length = 0;
      timed.length = 0;
      rows.length = 0;
      clearInterval(timer);
      if (on) timer = window.setInterval(update, 250);
      update();
    },
  };
}

// ---------- Docking ----------

/**
 * The panel is docked at the side: drag its edge (`resizer`) to resize it,
 * and `collapse` folds it to a rail. Both are remembered across visits, under
 * `key`. It sets --panel-open-w and the panel-collapsed class on the page
 * (see panel.css).
 */
export function dockPanel(collapse: HTMLElement, resizer: HTMLElement, key = 'sploot.panel') {
  const PANEL_W = 320, PANEL_MIN = 260;
  const panelMax = () => Math.max(PANEL_MIN, Math.min(760, window.innerWidth * 0.7));
  const panelState: { width: number; collapsed: boolean } = (() => {
    try { return { width: PANEL_W, collapsed: false, ...JSON.parse(localStorage.getItem(key) ?? '{}') }; } catch { return { width: PANEL_W, collapsed: false }; }
  })();
  const savePanel = () => { try { localStorage.setItem(key, JSON.stringify(panelState)); } catch { /* private mode */ } };
  const root = document.documentElement;
  function applyPanel() {
    const w = Math.round(Math.min(Math.max(panelState.width, PANEL_MIN), panelMax()));
    root.style.setProperty('--panel-open-w', `${w}px`);
    resizer.setAttribute('aria-valuenow', String(w));
    root.classList.toggle('panel-collapsed', panelState.collapsed);
    collapse.setAttribute('aria-expanded', String(!panelState.collapsed));
    collapse.title = panelState.collapsed ? 'Show the panel' : 'Hide the panel';
    collapse.setAttribute('aria-label', collapse.title);
  }
  applyPanel();
  window.addEventListener('resize', applyPanel);
  collapse.onclick = () => {
    panelState.collapsed = !panelState.collapsed;
    applyPanel();
    savePanel();
  };
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add('dragging');
    root.classList.add('panel-resizing');
    const move = (m: PointerEvent) => {
      panelState.width = Math.min(Math.max(window.innerWidth - m.clientX, PANEL_MIN), panelMax());
      applyPanel();
    };
    const up = () => {
      resizer.removeEventListener('pointermove', move);
      resizer.classList.remove('dragging');
      root.classList.remove('panel-resizing');
      savePanel();
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up, { once: true });
    resizer.addEventListener('pointercancel', up, { once: true });
  });
  resizer.ondblclick = () => { panelState.width = PANEL_W; applyPanel(); savePanel(); };
  resizer.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    panelState.width = Math.min(Math.max(panelState.width + (e.key === 'ArrowLeft' ? 24 : -24), PANEL_MIN), panelMax());
    applyPanel();
    savePanel();
  };
}
