import {
  SplootViewer,
  brushPresets,
  createDemoScene,
  type BrushSettings,
  type Vec3,
} from '../src';

const stage = document.getElementById('stage')!;
const statusEl = document.getElementById('status')!;
const controlsEl = document.getElementById('controls')!;
const flip = document.getElementById('flip') as HTMLInputElement;
const params = new URLSearchParams(location.search);

const viewer = new SplootViewer({ container: stage, brush: params.get('preset') ?? 'oil' });
(window as unknown as { viewer: SplootViewer }).viewer = viewer;

function status(s: string) {
  statusEl.textContent = s;
}

function showDemo() {
  const t = performance.now();
  const data = createDemoScene();
  viewer.setSplats(data, { fit: false, up: [0, 1, 0] });
  viewer.controls.set({ target: [0, -0.6, 0], distance: 13, yaw: 0.35, pitch: 0.12 });
  status(`Demo landscape · ${data.count.toLocaleString()} splats · ${Math.round(performance.now() - t)} ms`);
}

async function load(src: string | File) {
  const name = typeof src === 'string' ? src.split('/').pop() : src.name;
  const up: Vec3 = flip.checked ? [0, -1, 0] : [0, 1, 0];
  status(`Loading ${name}…`);
  try {
    const data = await viewer.load(src, {
      up,
      onProgress: (l, t) => status(`Loading ${name}… ${t ? Math.round((l / t) * 100) + '%' : (l / 1e6).toFixed(1) + ' MB'}`),
    });
    status(`${name} · ${data.count.toLocaleString()} splats`);
  } catch (e) {
    status(String((e as Error).message ?? e));
  }
}

// ---------- Controls ----------

type NumKey = { [K in keyof BrushSettings]: BrushSettings[K] extends number ? K : never }[keyof BrushSettings];
interface Slider { key: NumKey; label: string; min: number; max: number; step: number }

const groups: { title: string; sliders: Slider[] }[] = [
  {
    title: 'Thickness',
    sliders: [
      { key: 'thickness', label: 'Thickness', min: 0.1, max: 4, step: 0.05 },
      { key: 'thicknessJitter', label: 'Variation', min: 0, max: 2, step: 0.05 },
      { key: 'minWidth', label: 'Min width px', min: 0.5, max: 20, step: 0.5 },
      { key: 'maxWidth', label: 'Max width px', min: 2, max: 300, step: 1 },
    ],
  },
  {
    title: 'Length & direction',
    sliders: [
      { key: 'length', label: 'Length', min: 0.2, max: 4, step: 0.05 },
      { key: 'minAspect', label: 'Min aspect', min: 1, max: 12, step: 0.1 },
      { key: 'maxLength', label: 'Max length px', min: 10, max: 1000, step: 5 },
      { key: 'angleJitter', label: 'Angle jitter', min: 0, max: 1.6, step: 0.01 },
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
    title: 'Colour',
    sliders: [
      { key: 'opacity', label: 'Opacity', min: 0, max: 2, step: 0.01 },
      { key: 'opacityGamma', label: 'Opacity curve', min: 0.2, max: 2, step: 0.01 },
      { key: 'colorJitter', label: 'Colour jitter', min: 0, max: 1, step: 0.01 },
      { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.01 },
    ],
  },
];

const inputs = new Map<string, { input: HTMLInputElement; out?: HTMLOutputElement }>();
let presetSelect!: HTMLSelectElement;
let shapeSelect!: HTMLSelectElement;
let sizesInput!: HTMLInputElement;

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

function build() {
  const style = el('div', { className: 'group' }, el('h2', { textContent: 'Brush' }));
  presetSelect = el('select');
  for (const name of Object.keys(brushPresets)) presetSelect.append(el('option', { value: name, textContent: name }));
  presetSelect.onchange = () => {
    viewer.setBrush(presetSelect.value);
    sync();
  };
  shapeSelect = el('select');
  for (const s of ['flat', 'round', 'comet', 'splat']) shapeSelect.append(el('option', { value: s, textContent: s }));
  shapeSelect.onchange = () => viewer.setBrush({ shape: shapeSelect.value as BrushSettings['shape'] });
  sizesInput = el('input', { type: 'text', placeholder: 'continuous, e.g. 2, 6, 18' });
  sizesInput.onchange = () => {
    const sizes = sizesInput.value.split(/[\s,]+/).map(Number).filter((n) => n > 0).slice(0, 8);
    viewer.setBrush({ brushSizes: sizes });
  };
  style.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Preset' }), presetSelect),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Shape' }), shapeSelect),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Brush set px', title: 'Snap every stroke to one of these widths' }), sizesInput),
  );
  controlsEl.append(style);

  for (const g of groups) {
    const div = el('div', { className: 'group' }, el('h2', { textContent: g.title }));
    for (const s of g.sliders) {
      const input = el('input', { type: 'range', min: String(s.min), max: String(s.max), step: String(s.step) });
      const out = el('output');
      input.oninput = () => {
        viewer.setBrush({ [s.key]: Number(input.value) });
        out.textContent = fmt(Number(input.value));
      };
      inputs.set(s.key, { input, out });
      div.append(el('div', { className: 'row' }, el('label', { textContent: s.label }), input, out));
    }
    controlsEl.append(div);
  }

  const scene = el('div', { className: 'group' }, el('h2', { textContent: 'Scene' }));
  const bg = el('input', { type: 'color', value: '#f3ede2' });
  bg.oninput = () => {
    viewer.setBackground(bg.value);
    document.body.style.background = bg.value;
  };
  const grain = el('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(viewer.grain) });
  grain.oninput = () => viewer.setBackground(bg.value, Number(grain.value));
  const spin = el('input', { type: 'range', min: '-0.6', max: '0.6', step: '0.01', value: '0' });
  spin.oninput = () => (viewer.controls.autoRotate = Number(spin.value));
  const demo = el('button', { textContent: 'Reset to demo landscape', type: 'button' });
  demo.style.cssText = 'font:inherit;padding:3px 8px;border-radius:6px;border:1px solid #0002;background:#fff;cursor:pointer;width:100%';
  demo.onclick = showDemo;
  scene.append(
    el('div', { className: 'row wide' }, el('label', { textContent: 'Paper' }), bg),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Paper grain' }), grain),
    el('div', { className: 'row wide' }, el('label', { textContent: 'Auto-rotate' }), spin),
    demo,
  );
  controlsEl.append(scene);
}

const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));

function sync() {
  const b = viewer.brush;
  for (const [k, { input, out }] of inputs) {
    const v = b[k as NumKey];
    input.value = String(v);
    if (out) out.textContent = fmt(v);
  }
  shapeSelect.value = b.shape;
  sizesInput.value = b.brushSizes.join(', ');
}

build();
presetSelect.value = params.get('preset') ?? 'oil';
sync();

document.querySelector('header h1')!.addEventListener('click', () =>
  document.getElementById('panel')!.classList.toggle('collapsed'));

// ---------- Loading ----------

(document.getElementById('file') as HTMLInputElement).onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) load(f);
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
  if (f) load(f);
});

const url = params.get('url');
if (url) {
  flip.checked = params.get('up') !== 'y';
  load(url);
} else {
  showDemo();
}

