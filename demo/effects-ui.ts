import {
  defaultEffect,
  effectPresets,
  effectTypes,
  hueRanges,
  sampleCurve,
  type ColorEffect,
  type CurvePoint,
  type CurvesEffect,
  type HueRange,
  type SplootViewer,
  type ToneBalance,
} from '../src';
import { scrubNumber } from './scrub-number';
import { sortable } from './sortable';
import { searchMenu } from './popup';

type El = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown>,
  ...kids: (Node | string)[]
) => HTMLElementTagNameMap[K];
type Section = (title: string, openByDefault: boolean, brush: boolean) => HTMLElement;

const NAMES = Object.fromEntries(effectTypes.map((t) => [t.type, t.name])) as Record<ColorEffect['type'], string>;

/** What each effect does, in the Add effect menu (searched too). */
const EFFECT_NOTES: Record<ColorEffect['type'], string> = {
  exposure: 'Lighter or darker by stops, and gamma',
  brightnessContrast: 'Brightness and contrast',
  whiteBalance: 'Warmer or cooler, greener or pinker',
  vibrance: 'More colour, mostly where there is little; and saturation',
  levels: 'Black and white points, midtones and output range',
  curves: 'Tone curves, overall or per channel',
  colorBalance: 'Shift shadows, midtones and highlights toward a colour',
  hueSaturation: 'Hue, saturation and lightness, overall or per hue',
  tint: 'Map darks and lights to two colours',
  posterize: 'Fewer levels per channel, flat bands of colour',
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
export function buildEffectsUI(viewer: Pick<SplootViewer, 'effects' | 'setEffects'>, section: Section, el: El) {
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
    });
  };

  const body = section('Effects', false, true);
  // Preset: a searchable menu of ready-made stacks, each noted with the effects in it.
  const preset = el('button', { type: 'button', className: 'add-effect', title: 'Replace the effects with a ready-made stack', ariaHasPopup: 'listbox' },
    el('span', { textContent: 'Preset…' }), el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  const typeName = new Map(effectTypes.map((t) => [t.type, t.name]));
  preset.onclick = () => searchMenu(preset, Object.keys(effectPresets).map((name) => {
    const stack = effectPresets[name]().map((e) => typeName.get(e.type) ?? e.type);
    return { value: name, label: name, note: stack.length ? stack.join(' · ') : 'No effects' };
  }), (name) => {
    viewer.setEffects(name);
    sync(true);
  }, { placeholder: 'Search effect presets…', width: 280 });
  // + Add effect: a searchable menu, like the preset picker's.
  const add = el('button', { type: 'button', className: 'add-effect', title: 'Add an effect at the bottom of the stack', ariaHasPopup: 'listbox' },
    el('span', { textContent: '+ Add effect' }), el('span', { className: 'scene-chevron', ariaHidden: 'true' }));
  add.onclick = () => searchMenu(add, effectTypes.map((t) => ({ value: t.type, label: t.name, note: EFFECT_NOTES[t.type] })), (type) => {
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
    const twirl = el('button', { type: 'button', className: 'fx-name', textContent: NAMES[e.type], ariaExpanded: String(open[k]) });
    twirl.onclick = () => {
      open[k] = !open[k];
      node.classList.toggle('open', open[k]);
      twirl.ariaExpanded = String(open[k]);
    };
    const reset = el('button', { type: 'button', className: 'icon-button', textContent: '↺', title: 'Reset this effect' });
    reset.onclick = () => {
      effects[k] = { ...defaultEffect(e.type), enabled: e.enabled };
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
      case 'hueSaturation': {
        let range: HueRange = 'master';
        const pick = el('select');
        for (const r of hueRanges) pick.append(el('option', { value: r, textContent: r === 'master' ? 'All colours' : r[0].toUpperCase() + r.slice(1) }));
        const sliders = [
          slider('Hue', -180, 180, 1, 0, () => e.ranges[range].hue, (v) => (e.ranges[range].hue = v)),
          slider('Saturation', -1, 1, 0.01, 0, () => e.ranges[range].saturation, (v) => (e.ranges[range].saturation = v)),
          slider('Lightness', -1, 1, 0.01, 0, () => e.ranges[range].lightness, (v) => (e.ranges[range].lightness = v)),
        ];
        pick.onchange = () => {
          range = pick.value as HueRange;
          sliders.forEach((s) => s.show());
        };
        return [el('div', { className: 'row wide' }, el('label', { textContent: 'Colours' }), pick), ...sliders];
      }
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

  /** Redraw from `viewer.effects` (`fold`: all cards closed, e.g. after a preset). */
  function sync(fold = false) {
    effects = structuredClone(viewer.effects);
    if (fold || open.length !== effects.length) open = effects.map(() => false);
    render();
  }
  sync();
  return sync;
}
