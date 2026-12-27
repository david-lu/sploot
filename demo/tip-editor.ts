import { brushHeads, maskModes, textureModes, textures, tipDefaults, type BrushMask, type BrushShape, type BrushTip, type GaussianShapePart } from '../src';
import { validMask } from '../src/brushes/masks';
import { drawTextureSwatch } from './texture-swatches';
import { library } from './brush-library';
import { el, button } from './brush-controls';
import { percent, scrubNumber } from './scrub-number';

type Tip = Required<BrushTip>;
type Keys<T> = { [K in keyof Tip]: Tip[K] extends T ? K : never }[keyof Tip];
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const round = (v: number, step: number) => Math.round(v / step) * step;
const degrees = { format: (v: number) => v + '°' };
const titleCase = (v: string) => v === 'and' ? 'AND' : v.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

export const sections = [
  ['Brush Tip Shape'], ['From Gaussians'], ['Shape Dynamics', 'shapeDynamics'], ['Scattering', 'scattering'],
  ['Texture', 'textureEnabled'], ['Dual Brush', 'dualBrush'], ['Color Dynamics', 'colorDynamics'],
  ['Transfer', 'transfer'], ['Brush Pose', 'brushPose'], ['Paint'],
] as const;

interface EditorOptions {
  shape: BrushShape;
  tip: Tip;
  section: number;
  edit: (p: BrushTip, rebuild?: boolean) => void;
  choose: (dual: boolean) => void;
  importTexture: () => void;
  remove: (m: BrushMask) => void;
}

const shapeParts: [GaussianShapePart, string, string][] = [
  ['length', 'Length', '100% matches the splat’s length. 200% doubles it.'],
  ['width', 'Width', '100% matches the splat’s width. 200% doubles it.'],
  ['angle', 'Angle', 'Turn the brush toward the splat’s long axis.'],
  ['straightness', 'Straightness', 'Reduce brush bend and animated curve.'],
  ['position', 'Position', 'Reduce animated movement away from the splat’s center.'],
];

function gaussianControls(t: Tip, defaults: Tip, set: (patch: BrushTip) => void, changes: (() => void)[]) {
  const grid = (label: string, ...cells: HTMLElement[]) =>
    el('div', { className: 'gaussian-row' }, el('span', { textContent: label }), ...cells);
  const header = grid('', el('span', { textContent: 'Mix' }), el('span', { textContent: 'Jitter' }));
  header.classList.add('gaussian-head');
  const control = (name: string, jitter: boolean, read: () => number, reset: () => number, write: (v: number) => void,
    part?: GaussianShapePart) => {
    const slider = scrubNumber({
      label: jitter ? name + ' jitter' : name, value: read(), get reset() { return reset(); },
      min: 0, max: !jitter && (part === 'length' || part === 'width') ? 2 : 1,
      step: part ? 0.001 : 0.01, snap: false, slider: true,
      format: v => (jitter && v ? '±' : '') + Math.round(v * 1000) / 10 + '%',
      parse: text => percent.parse(text.replace('±', '')), onChange: write,
    });
    const refresh = () => {
      slider.set(read());
      if (part) slider.el.classList.toggle('overridden', t.sampleShapeParts?.[part]?.[jitter ? 'jitter' : 'amount'] != null);
    };
    changes.push(refresh);
    refresh();
    return slider.el;
  };
  const main = (label: 'Color' | 'Opacity' | 'Shape') => {
    const amount = `sample${label}` as const, jitter = `sample${label}Jitter` as const;
    return grid(label,
      control(label, false, () => t[amount], () => defaults[amount], v => set({ [amount]: v })),
      control(label, true, () => t[jitter], () => defaults[jitter], v => set({ [jitter]: v })));
  };
  const details = el('details', { className: 'gaussian-parts', open: true },
    el('summary', { textContent: 'Shape details' }));
  for (const [part, label, title] of shapeParts) {
    const field = (key: 'amount' | 'jitter') => {
      const base = () => key === 'amount' ? t.sampleShape : t.sampleShapeJitter;
      return control(label, key === 'jitter', () => t.sampleShapeParts?.[part]?.[key] ?? base(), base, v => {
        const parts = { ...t.sampleShapeParts }, values = { ...parts[part] };
        if (v === base()) delete values[key];
        else values[key] = v;
        if (Object.keys(values).length) parts[part] = values;
        else delete parts[part];
        set({ sampleShapeParts: Object.keys(parts).length ? parts : null });
      }, part);
    };
    const row = grid(label, field('amount'), field('jitter'));
    row.title = title;
    details.append(row);
  }
  const reset = button('Reset parts to Shape', () => set({ sampleShapeParts: null }));
  const sync = () => { reset.hidden = !t.sampleShapeParts; };
  changes.push(sync);
  sync();
  details.append(reset);
  return el('div', { className: 'gaussian-controls' }, header, main('Color'), main('Opacity'), main('Shape'), details);
}

export function tipEditor(opts: EditorOptions) {
  const { tip: t, edit, shape } = opts;
  const changes: (() => void)[] = [];
  const set = (change: BrushTip) => {
    edit(change);
    changes.forEach(f => f());
  };
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag: string, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  // --- The dial: 80 x 80, the tip's ellipse at 15 px per 1x.
  const C = 40, R = 36;
  const svg = svgEl('svg', { viewBox: '0 0 80 80', class: 'tip-dial' }) as SVGSVGElement;
  svg.append(
    svgEl('circle', { cx: C, cy: C, r: R, class: 'tip-ring' }),
    svgEl('line', { x1: C - R, y1: C, x2: C + R, y2: C, class: 'tip-cross' }),
    svgEl('line', { x1: C, y1: C - R, x2: C, y2: C + R, class: 'tip-cross' }),
  );
  const g = svgEl('g', {});
  const ellipse = svgEl('ellipse', { cx: C, cy: C, class: 'tip-shape' });
  const arrow = svgEl('path', { class: 'tip-arrow' });
  const dot = svgEl('circle', { r: 3.5, class: 'tip-dot' });
  g.append(ellipse, arrow, dot);
  svg.append(g);
  const scale = () => 15 * Math.min(1, 2.2 / Math.max(t.width, t.length));
  const drawDial = () => {
    const s = scale();
    const rx = t.length * s, ry = t.width * t.roundness * s;
    ellipse.setAttribute('rx', String(rx));
    ellipse.setAttribute('ry', String(ry));
    arrow.setAttribute('d', `M${C} ${C}H${C + R - 2}m-6 -4l6 4l-6 4`);
    dot.setAttribute('cx', String(C));
    dot.setAttribute('cy', String(C - ry));
    // SVG's y runs down; the angle is counter-clockwise.
    g.setAttribute('transform', `rotate(${-t.angle} ${C} ${C})`);
  };

  let drag: 'angle' | 'width' | null = null;
  const local = (e: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 80 - C, ((e.clientY - r.top) / r.height) * 80 - C];
  };
  const dragTo = (e: PointerEvent) => {
    const [x, y] = local(e);
    if (drag === 'width') {
      // Distance across the tip, measured perpendicular to its angle.
      const a = (t.angle * Math.PI) / 180;
      const across = Math.abs(-x * Math.sin(a) - y * Math.cos(a));
      set({ width: round(clamp(across / (scale() * t.roundness), 0.1, 4), 0.05) });
    } else {
      set({ angle: Math.round((Math.atan2(-y, x) * 180) / Math.PI) });
    }
  };
  svg.addEventListener('pointerdown', (e) => {
    drag = e.target === dot ? 'width' : 'angle';
    svg.setPointerCapture(e.pointerId);
    if (drag === 'angle') dragTo(e);
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => drag && dragTo(e));
  svg.addEventListener('pointerup', () => (drag = null));
  svg.addEventListener('pointercancel', () => (drag = null));


  changes.push(drawDial);
  const row = (label: string, control: HTMLElement, title = '') =>
    el('div', { className: 'brush-row', title }, el('span', { textContent: label }), control);
  const number = (key: Keys<number>, label: string, min = 0, max = 1, step = 0.01,
    show: { format?: (v: number) => string; parse?: (s: string) => number | undefined } = percent, title = '') => {
    const n = scrubNumber({ label, min, max, step, value: t[key], reset: tipDefaults(shape)[key], slider: true, ...show,
      onChange: v => set({ [key]: v }) });
    changes.push(() => n.set(t[key]));
    return row(label, n.el, title);
  };
  const check = (key: Keys<boolean>, label: string, rebuild = false) => {
    const input = el('input', { type: 'checkbox', checked: t[key] });
    input.onchange = () => edit({ [key]: input.checked }, rebuild);
    return el('label', { className: 'check' }, input, label);
  };
  const select = <K extends Keys<string>>(key: K, label: string, options: readonly Tip[K][], rebuild = false) => {
    const input = el('select', { ariaLabel: label }, ...options.map(v =>
      el('option', { value: v, textContent: v === 'pressure' ? 'Pen pressure' : v === 'tilt' ? 'Pen tilt' : v === 'wheel' ? 'Stylus wheel' : titleCase(v) })));
    input.value = t[key];
    input.onchange = () => edit({ [key]: input.value }, rebuild);
    return row(label, input);
  };
  const pair = (...kids: HTMLElement[]) => el('div', { className: 'brush-pair' }, ...kids);
  const hint = (text: string) => el('p', { className: 'brush-note', textContent: text });
  const body = el('div', { className: 'brush-fields' });
  const section = sections[opts.section][0];
  if ((t.sampleShape || t.sampleShapeParts) && (section === 'Brush Tip Shape' || section === 'Shape Dynamics')) {
    body.append(hint('From Gaussians → Shape details controls how much of the brush’s size, angle and bend you see.'));
  }
  const textureTile = (kind: Tip['texture'], map?: BrushMask) => {
    const label = map?.name ?? titleCase(kind);
    const selected = kind === t.texture && (!map || map.png === t.textureMap?.png);
    const b = button('', () => opts.edit({ texture: kind, textureMap: map ?? null,
      textureEnabled: true, ...(map && t.texture !== 'custom' ? { textureMode: 'multiply', textureDepth: 1, textureScale: 1, textureAngle: 0 } : {}) }, true), 'swatch');
    b.title = label;
    b.ariaPressed = String(selected);
    b.classList.toggle('on', selected);
    if (map) {
      if (validMask(map)) b.append(el('img', { src: map.png, alt: '' }));
    } else {
      const canvas = el('canvas', { width: 88, height: 44 });
      drawTextureSwatch(canvas, kind, t.textureAngle);
      let angle = t.textureAngle;
      changes.push(() => {
        if (angle === t.textureAngle) return;
        angle = t.textureAngle;
        drawTextureSwatch(canvas, kind, angle);
      });
      b.append(canvas);
    }
    b.append(el('span', { textContent: label }));
    return b;
  };
  const control = (name: 'size' | 'angle' | 'roundness' | 'opacity' | 'flow' | 'depth' | 'scatter' | 'count', label: string) => {
    const key = `${name}Control` as const;
    const input = select(key, label, ['off', 'pressure', 'tilt', 'wheel', 'rotation', 'fade'], true);
    return t[key] === 'fade' ? el('div', {}, input, number(`${name}Steps`, 'Fade steps', 1, 1000, 1, {})) : input;
  };
  const spacing = (dual = false) => number(dual ? 'dualSpacing' : 'spacing', 'Spacing', 0, 10, 0.01);
  const angle = (key: 'angle' | 'dualAngle' | 'textureAngle') => number(key, 'Angle', -180, 180, 1, degrees);
  const tipName = (id: BrushShape, mask: BrushMask | null, hardness: number) =>
    mask?.name || (id === 'stamp' && hardness === 0 ? 'Soft round' : brushHeads[id]?.name) || 'Choose tip';
  switch (section) {
    case 'Brush Tip Shape': {
      const change = button(tipName(shape, t.head, t.hardness), () => opts.choose(false), 'brush-change');
      change.title = 'Choose brush tip';
      body.append(el('div', { className: 'tip-top' }, svg, el('div', { className: 'tip-fields' }, change,
        angle('angle'), pair(check('flipX', 'Flip X'), check('flipY', 'Flip Y')))),
        number('size', 'Size', 0.01, 5), number('roundness', 'Roundness', 0.01));
      if (shape === 'stamp' && !t.head) body.append(number('hardness', 'Hardness'));
      body.append(spacing(), hint('Size follows the splat. At 0% spacing, one mark stretches along it. Higher values place separate dabs.'),
        number('width', 'Width', 0.1, 4), number('length', 'Length', 0.1, 4),
        number('angleLock', 'Lock to screen', 0, 1, 0.01, percent, 'At 0% the tip follows each splat. At 100% it holds the same angle on screen.'));
      if (['flat', 'round', 'comet', 'oil', 'sweep', 'dry', 'pencil', 'scratch', 'stamp'].includes(shape)) {
        body.append(number('bend', 'Bend'));
      }
      break;
    }
    case 'Shape Dynamics':
      body.append(number('sizeJitter', 'Size jitter', 0, 2),
        control('size', 'Size control'));
      if (t.sizeControl !== 'off') body.append(number('minimumDiameter', 'Min. diameter'));
      body.append(number('angleJitter', 'Angle jitter', 0, 180, 1, degrees), control('angle', 'Angle control'),
        number('roundnessJitter', 'Roundness jitter'), control('roundness', 'Control'), number('minimumRoundness', 'Min. roundness'),
        pair(check('flipXJitter', 'Flip X jitter'), check('flipYJitter', 'Flip Y jitter')),
        hint('Jitter varies the mark on each splat and stays steady as the camera moves.'));
      break;
    case 'Scattering':
      body.append(number('scatter', 'Scatter', 0, 10), check('bothAxes', 'Both axes'), control('scatter', 'Scatter control'),
        number('count', 'Count', 1, 16, 1, {}), number('countJitter', 'Count jitter'), control('count', 'Count control'),
        hint('Scatter spreads marks across the stroke. Both axes also moves them along it. Each splat can draw up to 16 dabs.'));
      break;
    case 'Texture': {
      const maps = library.flatMap(e => 'texture' in e ? [e.texture] : []);
      const current = maps.find(m => m.png === t.textureMap?.png);
      if (t.textureMap && !current) maps.unshift(t.textureMap);
      const tiles = el('div', { className: 'swatches' },
        ...textures.filter(k => k !== 'custom').map(k => textureTile(k)), ...maps.map(m => textureTile('custom', m)));
      const actions = pair(button('+ Texture', opts.importTexture), check('textureInvert', 'Invert'));
      if (current) actions.append(button('Remove', () => opts.remove(current)));
      body.append(tiles, actions, select('textureMode', 'Mode', textureModes, true),
        number('textureScale', 'Scale', 0.01, 10), angle('textureAngle'),
        select('textureFrom', 'Angle from', ['stroke', 'screen']),
        number('textureBrightness', 'Brightness', -1), number('textureContrast', 'Contrast', -1));
      if (t.textureMode !== 'halftone') {
        body.append(number('textureDepth', 'Depth'), check('textureEachTip', 'Texture each tip', true));
        if (t.textureEachTip) body.append(number('textureMinDepth', 'Minimum depth'), number('textureDepthJitter', 'Depth jitter'), control('depth', 'Depth control'));
      } else body.append(check('textureEachTip', 'Texture each tip'), hint('Halftone uses the opacity of each mark as its depth.'));
      body.append(check('protectTexture', 'Protect texture when switching brushes'));
      break;
    }
    case 'Dual Brush':
      body.append(button(tipName(t.dualShape, t.dualHead, t.dualHardness), () => opts.choose(true), 'brush-change'),
        select('dualMode', 'Mode', maskModes), number('dualSize', 'Size', 0.01, 5),
        spacing(true), number('dualScatter', 'Scatter', 0, 10), number('dualCount', 'Count', 1, 16, 1, {}),
        pair(check('dualBothAxes', 'Both axes'), check('dualFlip', 'Flip X')),
        angle('dualAngle'), number('dualRoundness', 'Roundness', 0.01));
      if (t.dualShape === 'stamp' && !t.dualHead) body.append(number('dualHardness', 'Hardness'));
      body.append(hint('Paint appears where the two tips overlap. Choose a smaller second tip and increase spacing to break up the mark.'));
      break;
    case 'Color Dynamics':
      body.append(check('colorPerTip', 'Apply per tip'), number('colorJitter', 'Paint jitter'), number('hueJitter', 'Hue jitter'), number('saturationJitter', 'Saturation jitter'),
        number('brightnessJitter', 'Brightness jitter'), number('purity', 'Purity', -1), number('tintJitter', 'Tint jitter'),
        hint('Paint jitter varies all three channels together and adds streaks to detailed paint. Set the tint in Paint.'));
      break;
    case 'Transfer':
      body.append(number('opacityJitter', 'Opacity jitter'), control('opacity', 'Opacity control'));
      if (t.opacityControl !== 'off') body.append(number('minimumOpacity', 'Min. opacity'));
      body.append(number('flowJitter', 'Flow jitter'), control('flow', 'Flow control'));
      if (t.flowControl !== 'off') body.append(number('minimumFlow', 'Minimum flow'));
      body.append(hint('Pen pressure follows splat opacity unless you override it in Brush Pose. Fade counts dabs along each splat. Set base opacity and flow in Paint.'));
      break;
    case 'Brush Pose':
      body.append(number('poseTiltX', 'Tilt X', -89, 89, 1, degrees), number('poseTiltY', 'Tilt Y', -89, 89, 1, degrees),
        number('poseRotation', 'Rotation', -180, 180, 1, degrees), number('poseWheel', 'Stylus wheel'), check('overridePressure', 'Override pressure', true));
      if (t.overridePressure) body.append(number('posePressure', 'Pressure'));
      body.append(hint('Tilt foreshortens the tip. Rotation turns it from its current angle. Use these values as pen inputs in dynamics and texture controls.'));
      break;
    case 'From Gaussians':
      body.append(gaussianControls(t, tipDefaults(shape), set, changes),
        hint('Shape sets all five parts. Edit any value separately or Alt-click it to follow Shape again.'),
        hint('Length and Width match the splat at 100% and double at 200%. Jitter varies the mix per splat.'),
        hint('Color samples the scene. Opacity follows the splat’s soft edges. Straightness removes bend. Position reduces animated movement.'));
      break;
    case 'Paint': {
      const tint = el('input', { type: 'color', value: t.tint, ariaLabel: 'Tint' });
      tint.oninput = () => set({ tint: tint.value, tintAmount: t.tintAmount || 1 });
      if (t.sampleOpacity === 1) body.append(hint('Lower Opacity in From Gaussians to use the brush’s opacity and curve.'));
      body.append(number('opacity', 'Opacity', 0, 5), number('flow', 'Flow'),
        number('opacityGamma', 'Opacity curve', 0.2, 2, 0.01, { format: v => v.toFixed(2) }),
        row('Tint', tint), number('tintAmount', 'Tint amount'),
        pair(check('noise', 'Noise'), check('wetEdges', 'Wet edges'), check('buildUp', 'Build-up')));
      if (['pencil', 'scratch', 'crosshatch'].includes(shape)) {
        body.append(check('detail', 'Detail inside strokes', true));
        if (t.detail) body.append(number('roughness', 'Paper grain'), number('dryness', 'Pencil streaks'));
      } else if (['watercolor', 'flat', 'round', 'comet'].includes(shape)) {
        body.append(number('roughness', 'Roughness'), number('softness', 'Softness'), check('detail', 'Detail inside strokes', true));
        if (t.detail) {
          if (shape === 'watercolor') body.append(number('wash', 'Wash'), number('rim', 'Rim'));
          else body.append(number('bristles', 'Bristles'), number('bristleDensity', 'Bristle density', 0.05, 1.5),
            number('dryness', 'Dryness'), number('impasto', 'Impasto'));
        }
      }
      break;
    }
  }
  drawDial();
  return body;
}
