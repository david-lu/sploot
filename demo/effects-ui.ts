import {
  defaultEffect,
  effectPresets,
  effectTypes,
  hueSpan,
  hueSpanWeight,
  namedHueRange,
  sampleCurve,
  type ColorEffect,
  type CurvePoint,
  type CurvesEffect,
  type HueRange,
  type HueSaturationEffect,
  type SplootViewer,
  type ToneBalance,
} from '../src';
import { percent, scrubNumber } from './scrub-number';
import { sortable } from './sortable';
import { searchMenu } from './popup';
import { colorGradeControls } from './color-grade';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];
type Section = (title: string, openByDefault: boolean, brush: boolean) => HTMLElement;

const NAMES = Object.fromEntries(effectTypes.map((t) => [t.type, t.name])) as Record<ColorEffect['type'], string>;

/** Hue / saturation's colour ranges, as its picker shows them (one at a time). */
const HUE_CHIPS: [HueRange | 'custom', string][] = [
  ['master', 'All'], ['reds', 'Reds'], ['yellows', 'Yellows'], ['greens', 'Greens'],
  ['cyans', 'Cyans'], ['blues', 'Blues'], ['magentas', 'Magentas'], ['custom', 'Custom'],
];
const HUE_RANGE_NAMES: Record<HueRange | 'custom', string> = {
  master: 'All colours', reds: 'Reds', yellows: 'Yellows', greens: 'Greens', cyans: 'Cyans', blues: 'Blues', magentas: 'Magentas', custom: 'Custom',
};

/** A card's title: the effect's name, and for Hue / saturation the range it changes. */
function cardTitle(e: ColorEffect) {
  return e.type === 'hueSaturation' ? `${NAMES[e.type]} · ${HUE_RANGE_NAMES[namedHueRange(e.range) ?? 'custom']}` : NAMES[e.type];
}

/** Notes for the whole-stack preset menu, alongside Utrecht previews. */
const PRESET_NOTES: Record<string, string> = {
  vivid: 'Default · Hue / saturation for All colours and Blues',
  none: 'Clear all effects',
  'warm film': 'Copper sunlight and plum shadows',
  'spring wash': 'Fresh greens and sunlit yellows',
  'rose mist': 'Soft pinks and lavender shadows',
  faded: 'Muted colours and soft blacks',
  'cool night': 'Deep blues and moonlit highlights',
  noir: 'Black and white with dark skies',
  sepia: 'Brown ink and cream paper',
};

/** What each effect does, in the Add effect menu (searched too). */
const EFFECT_NOTES: Record<ColorEffect['type'], string> = {
  colorGrade: 'Palettes, exposure, contrast, saturation, white balance and colour wheels for lift, gamma and gain',
  exposure: 'Lighter or darker by stops, and gamma',
  brightnessContrast: 'Brightness and contrast',
  whiteBalance: 'Warmer or cooler, greener or pinker',
  vibrance: 'More colour, mostly where there is little; and saturation',
  levels: 'Black and white points, midtones and output range',
  curves: 'Tone curves, overall or per channel',
  colorBalance: 'Shift shadows, midtones and highlights toward a colour',
  hueSaturation: 'Hue, saturation and lightness, of all colours or one range of hues',
  tint: 'Map darks and lights to two colours',
  posterize: 'Fewer levels per channel, flat bands of colour',
  surfaceBlur: 'Smooth brush texture and noise while keeping contrasting edges sharp',
};

/**
 * The Effects panel, like After Effects' Effect Controls: the picture's
 * colour effects as a stack of cards, applied top first. Each card has an
 * fx switch, folds open, resets, and is removed with ×; drag its grip to
 * reorder. Effects are added from a menu, any number of each. Returns a
 * function that redraws it from `viewer.effects`. (Anything with a stack
 * of effects and a way to set them will do: the viewer's, for the whole
 * picture, or a layer's, for it alone.)
 */
export function buildEffectsUI(viewer: Pick<SplootViewer, 'effects' | 'setEffects'>, section: Section, el: El, scope: 'picture' | 'layer' = 'picture') {
  // The panel edits a local copy; changes go to the viewer at most once per frame.
  let effects: ColorEffect[] = structuredClone(viewer.effects);
  let open: boolean[] = effects.map(() => false);
  let queued = false;
  const commit = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      viewer.setEffects(effects);
      showPreset();
    });
  };

  const body = section('Effects', false, true);
  // Show the active preset even after a brush change or a settings import.
  const label = (name: string) => name[0].toUpperCase() + name.slice(1);
  const presetName = el('span');
  const preset = el('button', {
    type: 'button', className: 'add-effect', title: 'Replace the effects with a ready-made stack',
    ariaLabel: 'Effect presets', ariaHasPopup: 'listbox',
  }, presetName, el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  const presets = Object.entries(effectPresets).map(([name, create]) => ({
    value: name, label: label(name), note: PRESET_NOTES[name], stack: JSON.stringify(create()),
    image: () => el('img', { className: 'effect-preview', alt: '',
      src: new URL(`./effect-thumbs/${name.replace(/ /g, '-')}.webp`, import.meta.url).href }),
  }));
  let current: string | undefined;
  function showPreset() {
    const stack = JSON.stringify(effects, (key, v) => key === 'enabled' && v === true ? undefined : v);
    current = presets.find(p => p.stack === stack)?.value;
    presetName.textContent = current ? label(current) : 'Preset…';
  }
  preset.onclick = () => searchMenu(preset, presets, (name) => {
    viewer.setEffects(name);
    sync(true);
  }, { placeholder: 'Search effect presets…', current, width: 310 });
  // + Add effect: a searchable menu, like the preset picker's.
  const add = el('button', { type: 'button', className: 'add-effect', title: 'Add an effect at the bottom of the stack', ariaHasPopup: 'listbox' },
    el('span', { textContent: '+ Add effect' }), el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  // A character layer grades its material before there is an image to sample.
  const available = effectTypes.filter(t => scope === 'picture' || t.type !== 'surfaceBlur');
  add.onclick = () => searchMenu(add, available.map((t) => ({ value: t.type, label: t.name, note: EFFECT_NOTES[t.type] })), (type) => {
    effects.push(defaultEffect(type as ColorEffect['type']));
    open.push(true);
    commit();
    render();
  }, { placeholder: 'Search effects…', width: 280 });
  const list = el('div', { className: 'effects' });
  const empty = el('p', { className: 'tip', textContent: 'No effects. Add one to colour the whole painted picture (not the plain Gaussian splats); they apply top first.' });
  body.append(el('div', { className: 'inline effects-bar' }, add, preset), list, empty);

  function render() {
    empty.hidden = effects.length > 0;
    list.replaceChildren(...effects.map((e, k) => card(e, k)));
  }

  function card(e: ColorEffect, k: number) {
    const handle = el('button', { type: 'button', className: 'fx-handle', textContent: '⠿', title: 'Drag to reorder (or focus and use ↑ ↓)' });
    const on = el('input', { type: 'checkbox', className: 'fx-switch', checked: e.enabled !== false, title: 'Effect on/off' });
    on.onchange = () => {
      e.enabled = on.checked ? undefined : false;
      node.classList.toggle('off', !on.checked);
      commit();
    };
    const fxLabel = el('label', { className: 'fx-toggle' }, on, el('span', { textContent: 'fx' }));
    const twirl = el('button', { type: 'button', className: 'fx-name', textContent: cardTitle(e), ariaExpanded: String(open[k]) });
    twirl.onclick = () => {
      open[k] = !open[k];
      node.classList.toggle('open', open[k]);
      twirl.ariaExpanded = String(open[k]);
    };
    const reset = el('button', { type: 'button', className: 'icon-button', textContent: '↺', title: 'Reset this effect' });
    reset.onclick = () => {
      // (Hue / saturation keeps its colour range: reset is for the sliders.)
      effects[k] = { ...defaultEffect(e.type), ...(e.type === 'hueSaturation' ? { range: e.range } : {}), enabled: e.enabled };
      commit();
      render();
    };
    const del = el('button', { type: 'button', className: 'icon-button', textContent: '×', title: 'Remove this effect' });
    del.onclick = () => {
      effects.splice(k, 1);
      open.splice(k, 1);
      commit();
      render();
    };
    const node = el('div', { className: `fx${open[k] ? ' open' : ''}${e.enabled === false ? ' off' : ''}` },
      el('div', { className: 'fx-head' }, handle, fxLabel, twirl, reset, del),
      el('div', { className: 'fx-body' }, ...controls(e)));
    sortable(list, node, handle, k, (from, to) => {
      effects.splice(to, 0, effects.splice(from, 1)[0]);
      open.splice(to, 0, open.splice(from, 1)[0]);
      commit();
      render();
    });
    return node;
  }

  // ---------- Controls for each effect type ----------
  const fmt = (n: number) => (Number.isInteger(n) || Math.abs(n) >= 10 ? n.toFixed(0) : n.toFixed(2));
  const slider = (label: string, min: number, max: number, step: number, neutral: number, get: () => number, set: (v: number) => void, title = '') => {
    const scrub = scrubNumber({
      value: get(), min, max, step, reset: neutral, label, format: fmt,
      onChange: (v) => {
        set(v);
        scrub.set(get());
        commit();
      },
    });
    const show = () => scrub.set(get());
    return Object.assign(el('div', { className: 'row', title }, el('label', { textContent: label }), scrub.el), { show });
  };
  const segmented = <T extends string>(options: [T, string][], value: T, onChange: (v: T) => void) => {
    const box = el('div', { className: 'segmented small' });
    const buttons = options.map(([v, label]) => {
      const b = el('button', { type: 'button', textContent: label });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(v === value));
      b.onclick = () => {
        for (const x of buttons) x.setAttribute('aria-checked', String(x === b));
        onChange(v);
      };
      return b;
    });
    box.append(...buttons);
    return box;
  };

  function controls(e: ColorEffect): Node[] {
    switch (e.type) {
      case 'colorGrade':
        return [colorGradeControls(e, commit)];
      case 'exposure':
        return [
          slider('Exposure', -2, 2, 0.01, 0, () => e.exposure, (v) => (e.exposure = v), 'In stops'),
          slider('Gamma', 0.2, 3, 0.01, 1, () => e.gamma, (v) => (e.gamma = v), 'Above 1 brightens the midtones'),
        ];
      case 'brightnessContrast':
        return [
          slider('Brightness', -1, 1, 0.01, 0, () => e.brightness, (v) => (e.brightness = v)),
          slider('Contrast', -1, 1, 0.01, 0, () => e.contrast, (v) => (e.contrast = v)),
        ];
      case 'whiteBalance':
        return [
          slider('Temperature', -1, 1, 0.01, 0, () => e.temperature, (v) => (e.temperature = v), 'Cool ↔ warm'),
          slider('Tint', -1, 1, 0.01, 0, () => e.tint, (v) => (e.tint = v), 'Green ↔ magenta'),
        ];
      case 'vibrance':
        return [
          slider('Vibrance', -1, 1, 0.01, 0, () => e.vibrance, (v) => (e.vibrance = v), 'Boosts muted colours more than saturated ones'),
          slider('Saturation', -1, 1, 0.01, 0, () => e.saturation, (v) => (e.saturation = v)),
        ];
      case 'levels':
        return [
          slider('Input black', 0, 1, 0.005, 0, () => e.inBlack, (v) => (e.inBlack = Math.min(v, e.inWhite - 0.01))),
          slider('Gamma', 0.1, 3, 0.01, 1, () => e.gamma, (v) => (e.gamma = v), 'Midtones: above 1 brightens, below 1 darkens'),
          slider('Input white', 0, 1, 0.005, 1, () => e.inWhite, (v) => (e.inWhite = Math.max(v, e.inBlack + 0.01))),
          slider('Output black', 0, 1, 0.005, 0, () => e.outBlack, (v) => (e.outBlack = v)),
          slider('Output white', 0, 1, 0.005, 1, () => e.outWhite, (v) => (e.outWhite = v)),
        ];
      case 'curves':
        return curvesEditor(e);
      case 'colorBalance': {
        type Tone = 'shadows' | 'midtones' | 'highlights';
        let tone: Tone = 'midtones';
        const labels = { cyanRed: 'Cyan ↔ Red', magentaGreen: 'Magenta ↔ Green', yellowBlue: 'Yellow ↔ Blue' };
        const sliders = (Object.keys(labels) as (keyof ToneBalance)[]).map((key) =>
          slider(labels[key], -1, 1, 0.01, 0, () => e[tone][key], (v) => (e[tone][key] = v)));
        const keep = el('input', { type: 'checkbox', checked: e.preserveLuminosity });
        keep.onchange = () => { e.preserveLuminosity = keep.checked; commit(); };
        return [
          segmented<Tone>([['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']], tone, (v) => {
            tone = v;
            sliders.forEach((s) => s.show());
          }),
          ...sliders,
          el('label', { className: 'check' }, keep, 'Preserve luminosity'),
        ];
      }
      case 'hueSaturation':
        return hueSaturationControls(e);
      case 'tint': {
        const colour = (label: string, key: 'black' | 'white') => {
          const input = el('input', { type: 'color', value: e[key] });
          input.oninput = () => { e[key] = input.value; commit(); };
          return el('div', { className: 'row wide' }, el('label', { textContent: label }), input);
        };
        return [
          colour('Map black to', 'black'),
          colour('Map white to', 'white'),
          slider('Amount', 0, 1, 0.01, 1, () => e.amount, (v) => (e.amount = v)),
        ];
      }
      case 'posterize':
        return [slider('Levels', 2, 32, 1, 6, () => e.levels, (v) => (e.levels = v), 'Values per colour channel')];
      case 'surfaceBlur': {
        const reset = defaultEffect('surfaceBlur');
        const control = (key: 'radius' | 'threshold' | 'strength', label: string, max: number, step: number, title: string) => {
          const input = scrubNumber({
            label, value: e[key], reset: reset[key], min: 0, max, step, slider: true,
            ...(key === 'strength' ? percent : key === 'radius' ? { format: (v: number) => `${v} px` } : {}),
            onChange: v => { e[key] = v; commit(); },
          });
          return el('label', { className: 'grade-adjust', title }, label, input.el);
        };
        return [
          control('radius', 'Radius', 24, 0.5, 'How far the blur reaches on each side, in pixels'),
          control('threshold', 'Threshold', 255, 1, 'Lower values protect subtle edges. Raise it to blend more colours.'),
          control('strength', 'Strength', 1, 0.01, 'How much of the smoothed picture to mix in'),
        ];
      }
    }
  }

  // A curves editor for one Curves effect: click to add a point, drag it,
  // drag it off the graph or double-click to remove it.
  function curvesEditor(e: CurvesEffect): Node[] {
    type Ch = 'rgb' | 'r' | 'g' | 'b';
    let ch: Ch = 'rgb';
    const colors: Record<Ch, string> = { rgb: '#2b2620', r: '#d0412e', g: '#3d9a4a', b: '#3b6fd1' };
    const SIZE = 224;
    const canvas = el('canvas', { className: 'curve' });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = SIZE * dpr;
    canvas.style.width = canvas.style.height = SIZE + 'px';
    const ctx = canvas.getContext('2d')!;
    const PAD = 8;
    const toPx = (p: CurvePoint) => [PAD + p[0] * (SIZE - 2 * PAD), SIZE - PAD - p[1] * (SIZE - 2 * PAD)];
    const fromEvent = (ev: PointerEvent | MouseEvent): CurvePoint => {
      const r = canvas.getBoundingClientRect();
      return [((ev.clientX - r.left) - PAD) / (SIZE - 2 * PAD), (SIZE - PAD - (ev.clientY - r.top)) / (SIZE - 2 * PAD)];
    };
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, SIZE, SIZE);
      ctx.fillStyle = '#fff';
      ctx.fillRect(PAD, PAD, SIZE - 2 * PAD, SIZE - 2 * PAD);
      ctx.strokeStyle = '#0000001a';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const t = PAD + (i / 4) * (SIZE - 2 * PAD);
        ctx.beginPath(); ctx.moveTo(t, PAD); ctx.lineTo(t, SIZE - PAD); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(PAD, t); ctx.lineTo(SIZE - PAD, t); ctx.stroke();
      }
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(...(toPx([0, 0]) as [number, number])); ctx.lineTo(...(toPx([1, 1]) as [number, number])); ctx.stroke();
      ctx.setLineDash([]);
      const order: Ch[] = (['rgb', 'r', 'g', 'b'] as Ch[]).filter((c) => c !== ch).concat(ch);
      for (const c of order) {
        const pts = e[c];
        const identity = pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1;
        if (c !== ch && identity) continue;
        const samples = sampleCurve(pts, 200);
        ctx.strokeStyle = colors[c];
        ctx.globalAlpha = c === ch ? 1 : 0.35;
        ctx.lineWidth = c === ch ? 2 : 1.5;
        ctx.beginPath();
        for (let i = 0; i < samples.length; i++) {
          const [x, y] = toPx([i / (samples.length - 1), samples[i]]);
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      for (const p of e[ch]) {
        const [x, y] = toPx(p);
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = colors[ch];
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    };
    const nearest = (q: CurvePoint) => {
      const [qx, qy] = toPx(q);
      let best = -1, bd = 100;
      e[ch].forEach((p, i) => {
        const [x, y] = toPx(p);
        const d = (x - qx) ** 2 + (y - qy) ** 2;
        if (d < bd) { bd = d; best = i; }
      });
      return best;
    };
    let drag = -1;
    canvas.onpointerdown = (ev) => {
      const q = fromEvent(ev);
      const pts = e[ch];
      drag = nearest(q);
      if (drag < 0) {
        const x = Math.min(1, Math.max(0, q[0])), y = Math.min(1, Math.max(0, q[1]));
        pts.push([x, y]);
        pts.sort((a, b) => a[0] - b[0]);
        drag = pts.findIndex((p) => p[0] === x && p[1] === y);
        commit();
      }
      canvas.setPointerCapture(ev.pointerId);
      draw();
    };
    canvas.onpointermove = (ev) => {
      const q = fromEvent(ev);
      canvas.style.cursor = drag >= 0 || nearest(q) >= 0 ? 'grab' : 'crosshair';
      if (drag < 0) return;
      const pts = e[ch];
      const end = drag === 0 || drag === pts.length - 1;
      if (!end && pts.length > 2 && (q[1] < -0.12 || q[1] > 1.12 || q[0] < -0.12 || q[0] > 1.12)) {
        pts.splice(drag, 1);
        drag = -1;
      } else {
        const lo = drag > 0 ? pts[drag - 1][0] + 0.01 : 0;
        const hi = drag < pts.length - 1 ? pts[drag + 1][0] - 0.01 : 1;
        pts[drag] = [Math.min(hi, Math.max(lo, q[0])), Math.min(1, Math.max(0, q[1]))];
      }
      draw();
      commit();
    };
    canvas.onpointerup = () => (drag = -1);
    canvas.ondblclick = (ev) => {
      const pts = e[ch];
      const i = nearest(fromEvent(ev));
      if (i > 0 && i < pts.length - 1) {
        pts.splice(i, 1);
        draw();
        commit();
      }
    };
    const resetCurve = el('button', { type: 'button', className: 'small-button', textContent: 'Reset curve' });
    resetCurve.onclick = () => {
      e[ch] = [[0, 0], [1, 1]];
      draw();
      commit();
    };
    draw();
    return [
      segmented<Ch>([['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']], ch, (v) => { ch = v; draw(); }),
      el('div', { className: 'curve-wrap' }, canvas),
      el('div', { className: 'inline spread' },
        el('span', { className: 'tip', textContent: 'Click to add · drag off or double-click to remove' }), resetCurve),
    ];
  }

  /**
   * Hue / saturation: one colour range, picked from the named ones (or
   * Custom), and a bar to fine-tune it as Photoshop's: the hues going in on
   * top and coming out underneath, with handles for the range (bars) and
   * how far it fades (triangles); drag between them to move it along the
   * hues. The bar is centred on the range, so it never wraps.
   */
  function hueSaturationControls(e: HueSaturationEffect): Node[] {
    let picked: HueRange | 'custom' = namedHueRange(e.range) ?? 'custom';
    const chips = HUE_CHIPS.map(([id, label]) => {
      const dot = el('span', { className: 'hs-dot' });
      dot.setAttribute('aria-hidden', 'true');
      const c = hueSpan(id === 'custom' ? 'master' : id)?.center;
      if (id === 'master') dot.style.background = 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)';
      else if (c !== undefined) dot.style.background = `hsl(${c} 80% 50%)`;
      else dot.classList.add('custom');
      const b = el('button', { type: 'button', className: 'hs-chip', title: id === 'custom' ? 'Your own range: drag the handles under the hues' : HUE_RANGE_NAMES[id] }, dot, label);
      b.setAttribute('role', 'radio');
      b.onclick = () => {
        if (id === 'custom') e.range ??= { center: 0, width: 30, fade: 30 };
        else e.range = hueSpan(id);
        picked = id;
        draw();
        commit();
      };
      return { id, b, dot };
    });
    const grid = el('div', { className: 'hs-chips' }, ...chips.map((c) => c.b));
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', 'Colour range');

    const before = el('div', { className: 'hs-strip' });
    const after = el('div', { className: 'hs-strip after' });
    const track = el('div', { className: 'hs-track', title: 'Drag to move the range along the hues' });
    const handle = (kind: 'outerL' | 'innerL' | 'innerR' | 'outerR', label: string) => {
      const h = el('button', { type: 'button', className: `hs-handle ${kind.startsWith('outer') ? 'fade' : 'edge'}`, title: label });
      h.setAttribute('aria-label', label);
      drag(h, kind);
      return h;
    };
    const handles = {
      outerL: handle('outerL', 'Fade start'), innerL: handle('innerL', 'Range start'),
      innerR: handle('innerR', 'Range end'), outerR: handle('outerR', 'Fade end'),
    };
    drag(track, 'move');
    const bar = el('div', { className: 'hs-bar' }, before, track, ...Object.values(handles), after);
    const span = el('span');
    const fade = el('span');
    const readout = el('div', { className: 'hs-readout' }, span, fade);

    function drag(target: HTMLElement, kind: 'move' | keyof typeof handles) {
      target.onpointerdown = (ev) => {
        const r0 = e.range;
        if (!r0 || ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        target.setPointerCapture(ev.pointerId);
        const x0 = ev.clientX, width = bar.getBoundingClientRect().width || 1, s0 = { ...r0 };
        const clamp = (v: number, hi: number) => Math.round(Math.min(Math.max(v, 0), hi));
        target.onpointermove = (m) => {
          const d = ((m.clientX - x0) / width) * 360;
          const r = { ...s0 };
          if (kind === 'move') r.center = Math.round((((s0.center - d) % 360) + 360) % 360);
          else if (kind === 'innerR' || kind === 'innerL') r.width = clamp(s0.width + (kind === 'innerR' ? d : -d), 180 - s0.fade);
          else r.fade = clamp(s0.fade + (kind === 'outerR' ? d : -d), 180 - s0.width);
          e.range = r;
          picked = namedHueRange(r) ?? 'custom';
          draw();
          commit();
        };
        target.onpointerup = target.onpointercancel = () => { target.onpointermove = null; };
      };
    }

    function draw() {
      const r = e.range;
      if (r === null) picked = 'master';
      else if (picked === 'master') picked = namedHueRange(r) ?? 'custom';
      for (const c of chips) {
        c.b.setAttribute('aria-checked', String(c.id === picked));
        if (c.id === 'custom' && r) c.dot.style.background = `hsl(${r.center} 80% 50%)`;
      }
      const name = grid.closest('.fx')?.querySelector('.fx-name');
      if (name) name.textContent = `${NAMES.hueSaturation} · ${HUE_RANGE_NAMES[picked]}`;
      // The strips span the range's centre ±180°.
      const c = r?.center ?? 0;
      const pct = (off: number) => 50 + (off / 360) * 100;
      const ins: string[] = [], outs: string[] = [];
      for (let i = 0; i <= 48; i++) {
        const off = -180 + i * 7.5, h = c + off, w = hueSpanWeight(r, h), at = `${((i / 48) * 100).toFixed(2)}%`;
        ins.push(`hsl(${h} 85% 52%) ${at}`);
        // As the effect does it, roughly, for a fully saturated colour.
        const ds = w * e.saturation, dl = w * e.lightness;
        const sat = ds < 0 ? 85 * (1 + ds) : 85 + 15 * ds, light = dl < 0 ? 52 * (1 + dl) : 52 + 48 * dl;
        outs.push(`hsl(${h + w * e.hue} ${sat.toFixed(1)}% ${light.toFixed(1)}%) ${at}`);
      }
      before.style.background = `linear-gradient(to right, ${ins.join(', ')})`;
      after.style.background = `linear-gradient(to right, ${outs.join(', ')})`;
      const w = r ? r.width : 180, f = r ? r.fade : 0;
      track.style.setProperty('--a', `${pct(-(w + f))}%`);
      track.style.setProperty('--b', `${pct(-w)}%`);
      track.style.setProperty('--c', `${pct(w)}%`);
      track.style.setProperty('--d', `${pct(w + f)}%`);
      track.classList.toggle('all', !r);
      const at = { outerL: -(w + f), innerL: -w, innerR: w, outerR: w + f };
      for (const [k, h] of Object.entries(handles)) {
        h.hidden = !r;
        h.style.left = `${pct(at[k as keyof typeof at])}%`;
      }
      const deg = (v: number) => `${Math.round(((v % 360) + 360) % 360)}°`;
      span.textContent = r ? `${deg(c - w)} – ${deg(c + w)}` : 'Every hue';
      fade.textContent = r ? `fades out by ${deg(c - w - f)} / ${deg(c + w + f)}` : 'Top: before · bottom: after';
    }

    const redraw = (set: (v: number) => void) => (v: number) => { set(v); draw(); };
    const sliders = [
      slider('Hue', -180, 180, 1, 0, () => e.hue, redraw((v) => (e.hue = v))),
      slider('Saturation', -1, 1, 0.01, 0, () => e.saturation, redraw((v) => (e.saturation = v))),
      slider('Lightness', -1, 1, 0.01, 0, () => e.lightness, redraw((v) => (e.lightness = v))),
    ];
    // (Drawn once the card is in the page, for its title; the bar now.)
    draw();
    requestAnimationFrame(draw);
    return [
      grid, bar, readout, ...sliders,
      el('p', { className: 'tip', textContent: 'One range per effect: to change another too, add another Hue / saturation.' }),
    ];
  }

  /** Redraw from `viewer.effects` (`fold`: all cards closed, e.g. after a preset). */
  function sync(fold = false) {
    effects = structuredClone(viewer.effects);
    showPreset();
    if (fold || open.length !== effects.length) open = effects.map(() => false);
    render();
  }
  sync();
  return sync;
}
