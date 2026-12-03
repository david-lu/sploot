import { SplootViewer, type BrushShape, type SplatData } from '../src';
import { searchMenu } from './popup';

/** The cut-out brushes: made to be solid, with a dot halftone texture. */
export const CUT_OUTS = new Set<BrushShape>(['circle', 'square', 'cluster', 'blob']);

export const BRUSHES: { shape: BrushShape; label: string }[] = [
  { shape: 'oil', label: 'oil' },
  { shape: 'sweep', label: 'sweep' },
  { shape: 'dry', label: 'dry' },
  { shape: 'dab', label: 'dab' },
  { shape: 'splatter', label: 'splatter' },
  { shape: 'flat', label: 'flat' },
  { shape: 'round', label: 'round' },
  { shape: 'comet', label: 'comet' },
  { shape: 'watercolor', label: 'watercolor' },
  { shape: 'pencil', label: 'pencil line' },
  { shape: 'crosshatch', label: 'crosshatch' },
  { shape: 'scratch', label: 'scratch' },
  { shape: 'circle', label: 'circle' },
  { shape: 'square', label: 'square' },
  { shape: 'cluster', label: 'cluster' },
  { shape: 'blob', label: 'blob' },
  { shape: 'splat', label: 'splat' },
  { shape: 'none', label: 'none (hidden)' },
];

// Preview images, rendered by the real renderer (see renderPreviews).
const previews = new Map<BrushShape, string>();
const PREVIEW_W = 240, PREVIEW_H = 56;

/**
 * A brush sample like Photoshop's: the brush head (one splat, painted as a
 * single stroke) on the left, then a stroke: an S-curve drawn as a run of
 * overlapping splats that swell in the middle and taper at both ends, so
 * each brush shows its mark and how it lays down a stroke.
 */
function previewSplats(): SplatData {
  const n = 28;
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
  for (let i = 0; i < n; i++) {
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

/** Renders every brush once in a hidden viewer and fills in the pickers' images. */
export async function renderPreviews() {
  const none = nonePreview();
  previews.set('none', none);
  for (const img of document.querySelectorAll<HTMLImageElement>('img[data-brush="none"]')) img.src = none;
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: `${PREVIEW_W}px`, height: `${PREVIEW_H}px` });
  document.body.append(host);
  const viewer = new SplootViewer({ container: host, pixelRatio: 2, grain: 0.15, up: [0, 1, 0] });
  viewer.setBackground('#fffdf9', 0.15);
  try {
    await viewer.setSplats(previewSplats(), { fit: false });
    viewer.controls.set({ target: [0, 0, 0], distance: 1.25, yaw: 0, pitch: 0 });
    for (const b of BRUSHES) {
      if (b.shape === 'none') continue;
      viewer.setBrush({
        shape: b.shape, rules: [], thinning: 0, brushSizes: [],
        // Paint detail on, like Photoshop's previews: bristles, dry brush, tooth.
        tip: { sampleColor: 0, colorJitter: 0, sizeJitter: 0, angleJitter: 0, detail: true, texture: CUT_OUTS.has(b.shape) ? 'dots' : 'none' },
      });
      const url = await viewer.snapshot();
      previews.set(b.shape, url);
      for (const img of document.querySelectorAll<HTMLImageElement>(`img[data-brush="${b.shape}"]`)) img.src = url;
    }
  } finally {
    viewer.dispose();
    host.remove();
  }
}

function preview(shape: BrushShape) {
  const img = document.createElement('img');
  img.dataset.brush = shape;
  img.alt = '';
  const url = previews.get(shape);
  if (url) img.src = url;
  return img;
}

/**
 * A brush menu that shows each brush, like Photoshop's brush picker: a
 * button with the current brush's head and stroke, which opens a popup of
 * all of them that you can search.
 */
export function brushPicker(value: BrushShape, onChange: (shape: BrushShape) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'brush-pick';
  button.ariaHasPopup = 'listbox';
  button.title = 'Choose a brush';
  const wrap = document.createElement('div');
  wrap.className = 'brush-picker';
  wrap.append(button);

  const show = (v: BrushShape) => {
    value = v;
    const label = document.createElement('span');
    label.textContent = BRUSHES.find((b) => b.shape === v)?.label ?? v;
    const chevron = document.createElement('span');
    chevron.className = 'scene-chevron';
    chevron.ariaHidden = 'true';
    button.replaceChildren(preview(v), label, chevron);
  };
  button.onclick = () => searchMenu(button,
    BRUSHES.map((b) => ({ value: b.shape, label: b.label, image: () => preview(b.shape) })),
    (v) => {
      show(v as BrushShape);
      onChange(v as BrushShape);
    },
    { placeholder: 'Search brushes…', current: value, grid: true, width: 340, className: 'brush-pop' });
  show(value);
  return { el: wrap, set: show };
}
