import { requestWebGPU, SplootViewer, brushHeads, builtInBrushes, type BrushPreset, type BrushShape, type BrushTip, type SplatData } from '../src';

// Preview images, rendered by the real renderer.
const previews = new WeakMap<BrushPreset, string>();
const PREVIEW_W = 240, PREVIEW_H = 56;

/**
 * A brush sample like Photoshop's: the brush head (one splat, painted as a
 * single stroke) on the left, then a stroke. Pencil line uses one long
 * splat so you can see its actual bend and angle. The other brushes
 * follow an S-curve that swells in the middle and tapers at both ends.
 */
function previewSplats(pencil: boolean): SplatData {
  const n = pencil ? 1 : 28;
  const d: SplatData = {
    count: n + 1,
    positions: new Float32Array((n + 1) * 3),
    scales: new Float32Array((n + 1) * 3),
    rotations: new Float32Array((n + 1) * 4),
    colors: new Uint8Array((n + 1) * 4),
  };
  // The frame is about 1.92 across either side of the middle and 0.45 up and down.
  const x0 = -0.9, x1 = 1.85, mid = (x0 + x1) / 2, half = (x1 - x0) / 2, amp = 0.17;
  const y = (x: number) => amp * Math.sin(((x - mid) / half) * Math.PI);
  if (pencil) {
    d.positions.set([mid, 0, 0]);
    d.scales.set([0.56, 0.04, 0.005]);
    d.rotations.set([1, 0, 0, 0]);
    d.colors.set([34, 31, 28, 235]);
  } else for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = x0 + (x1 - x0) * t;
    const slope = (amp * Math.PI / half) * Math.cos(((x - mid) / half) * Math.PI);
    const a = Math.atan(slope);
    const step = ((x1 - x0) / n) * Math.hypot(1, slope);
    const width = 0.014 + 0.05 * Math.sin(Math.PI * t) ** 0.7;
    d.positions.set([x, y(x), -i * 0.0005], i * 3);
    d.scales.set([step * 1.1, width, 0.005], i * 3);
    d.rotations.set([Math.cos(a / 2), 0, 0, Math.sin(a / 2)], i * 4);
    d.colors.set([34, 31, 28, 235], i * 4);
  }
  // The head: one splat, at 45° in a square at the left.
  const a = Math.PI / 4;
  d.positions.set([-1.47, 0, 0.001], n * 3);
  d.scales.set([0.2, 0.1, 0.005], n * 3);
  d.rotations.set([Math.cos(a / 2), 0, 0, Math.sin(a / 2)], n * 4);
  d.colors.set([34, 31, 28, 235], n * 4);
  return d;
}

/** The 'none' brush's preview: blank paper, struck through. */
function nonePreview() {
  const c = document.createElement('canvas');
  c.width = PREVIEW_W * 2; c.height = PREVIEW_H * 2;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fffdf9';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#c9bfb2';
  g.lineWidth = 3;
  g.setLineDash([10, 8]);
  g.beginPath();
  g.arc(c.height * 0.5, c.height * 0.5, c.height * 0.24, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.moveTo(c.width * 0.29, c.height * 0.5);
  g.bezierCurveTo(c.width * 0.48, c.height * 0.15, c.width * 0.72, c.height * 0.85, c.width * 0.94, c.height * 0.5);
  g.stroke();
  return c.toDataURL();
}

// One off-screen viewer serves all the tiles and the live preview. Serialise
// renders because snapshot waits for masks, sorting and shader compilation.
// The panel chooses its actual backend after any startup fallback. The
// preview owns a separate device so its idle timer can dispose it safely.
let backend: SplootViewer['backend'] = 'webgl2';
export function setPreviewBackend(selected: SplootViewer['backend']) {
  backend = selected;
}
let renderer: Promise<{ viewer: SplootViewer; pencil: boolean }> | undefined;
let queue = Promise.resolve();
async function previewViewer(pencil: boolean) {
  const webgpu = backend === 'webgpu' ? await requestWebGPU() : null;
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: `${PREVIEW_W}px`, height: `${PREVIEW_H}px` });
  document.body.append(host);
  let viewer: SplootViewer | undefined;
  try {
    viewer = new SplootViewer({ webgpu, container: host, pixelRatio: 2, grain: 0.15, up: [0, 1, 0] });
    viewer.setBackground('#fffdf9', 0.15);
    await viewer.setSplats(previewSplats(pencil), { fit: false });
    viewer.controls.set({ target: [0, 0, 0], distance: 1.25, yaw: 0, pitch: 0 });
    return { viewer, pencil };
  } catch (error) {
    viewer?.dispose();
    host.remove();
    renderer = undefined;
    throw error;
  }
}

let latest = 0;
let idleTimer = 0;
function releaseLater(viewer: SplootViewer) {
  idleTimer = window.setTimeout(() => {
    viewer.canvas.parentElement?.remove();
    viewer.dispose();
    renderer = undefined;
  }, 60000);
}
function draw(img: HTMLImageElement, shape: BrushShape, tip?: BrushTip, preset?: BrushPreset) {
  const id = preset ? 0 : ++latest;
  queue = queue.then(async () => {
    const stale = () => !img.isConnected || (id !== 0 && id !== latest);
    if (stale()) return;
    let url = preset && previews.get(preset);
    if (!url) {
      if (shape === 'none') url = nonePreview();
      else {
        clearTimeout(idleTimer);
        const pencil = shape === 'pencil';
        const scene = await (renderer ??= previewViewer(pencil));
        const { viewer } = scene;
        try {
          if (stale()) return;
          if (scene.pencil !== pencil) {
            await viewer.setSplats(previewSplats(pencil), { fit: false });
            scene.pencil = pencil;
          }
          viewer.setBrush({ shape, rules: [], thinning: 0, brushSizes: [], tip: { ...tip, sampleColor: 0, sampleColorJitter: 0 } });
          url = await viewer.snapshot();
        } finally { releaseLater(viewer); }
      }
      if (preset) previews.set(preset, url);
    }
    if (!stale()) img.src = url;
  }).catch(e => console.error('Brush preview failed', e));
}

export function livePreview(img: HTMLImageElement, shape: BrushShape, tip: BrushTip) {
  draw(img, shape, tip);
}

const visible = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) {
    const img = e.target as HTMLImageElement;
    const preset = waiting.get(img);
    visible.unobserve(img);
    if (preset) draw(img, preset.shape, preset.tip, preset);
  }
});
const waiting = new WeakMap<HTMLImageElement, BrushPreset>();

export function preview(preset: BrushPreset) {
  const img = document.createElement('img');
  img.alt = '';
  const src = previews.get(preset);
  if (src) img.src = src;
  else {
    waiting.set(img, preset);
    visible.observe(img);
  }
  return img;
}

export function unobserve(root: HTMLElement) {
  for (const img of root.querySelectorAll('img')) visible.unobserve(img);
}

export function brushName(shape: BrushShape, tip?: BrushTip) {
  return tip?.brushName || tip?.head?.name || brushHeads[shape]?.name || shape;
}

/** A compact swatch on each rule. Both buttons edit that same brush. */
export function brushPicker(shape: BrushShape, tip: BrushTip | undefined, open: (settings: boolean) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'brush-pick';
  button.ariaHasPopup = 'dialog';
  button.title = 'Choose a brush or import tips, textures and ABR libraries';
  const wrap = document.createElement('div');
  wrap.className = 'brush-picker';
  wrap.append(button);
  const label = document.createElement('span');
  const chevron = document.createElement('span');
  chevron.className = 'scene-chevron';
  chevron.ariaHidden = 'true';
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'brush-settings';
  settings.ariaHasPopup = 'dialog';
  const show = (shape: BrushShape, tip?: BrushTip) => {
    label.textContent = brushName(shape, tip);
    const base = tip ? undefined : builtInBrushes.find(b => b.shape === shape && b.name === label.textContent);
    unobserve(button);
    button.replaceChildren(preview(base ?? { shape, name: label.textContent, tip, group: '' }), label, chevron);
    settings.textContent = 'Brush settings';
    const hint = document.createElement('span');
    const texture = tip?.texture === 'custom' ? tip.textureMap?.name : tip?.texture;
    hint.textContent = [tip?.textureEnabled !== false && texture && texture !== 'none' ? texture : '',
      tip?.dualBrush ? 'dual' : '', tip?.scattering !== false && tip?.scatter ? 'scatter' : ''].filter(Boolean).join(' · ');
    settings.append(hint);
  };
  button.onclick = () => open(false);
  settings.onclick = () => open(true);
  show(shape, tip);
  return { el: wrap, settings, set: show, button };
}
