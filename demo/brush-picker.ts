import { SplootViewer, type BrushShape, type SplatData } from '../src';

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
];

// Preview images, rendered by the real renderer (see renderPreviews).
const previews = new Map<BrushShape, string>();

function previewSplats(): SplatData {
  // A round splat and a long, tilted one: how each brush paints both kinds.
  const s: [number, number, number, number, number][] = [
    [-0.72, 0, 0.19, 0.17, 0.4],
    [0.5, 0, 0.55, 0.075, 0.35],
  ];
  const n = s.length;
  const d: SplatData = {
    count: n,
    positions: new Float32Array(n * 3),
    scales: new Float32Array(n * 3),
    rotations: new Float32Array(n * 4),
    colors: new Uint8Array(n * 4),
  };
  s.forEach(([x, y, sx, sy, a], i) => {
    d.positions.set([x, y, -i * 0.01], i * 3);
    d.scales.set([sx, sy, 0.005], i * 3);
    d.rotations.set([Math.cos(a / 2), 0, 0, Math.sin(a / 2)], i * 4);
    d.colors.set([58, 86, 128, 255], i * 4);
  });
  return d;
}

/** Renders every brush once in a hidden viewer and fills in the pickers' images. */
export async function renderPreviews() {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '160px', height: '64px' });
  document.body.append(host);
  const viewer = new SplootViewer({ container: host, pixelRatio: 2, grain: 0.5, up: [0, 1, 0] });
  try {
    await viewer.setSplats(previewSplats(), { fit: false });
    viewer.controls.set({ target: [0, 0, 0], distance: 1.15, yaw: 0, pitch: 0 });
    for (const b of BRUSHES) {
      viewer.setBrush({
        shape: b.shape, rules: [],
        tip: { sampleColor: 0, colorJitter: 0, sizeJitter: 0, angleJitter: 0, texture: CUT_OUTS.has(b.shape) ? 'dots' : 'none' },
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
 * A brush menu that shows each brush: a button with the current brush's
 * preview, which opens a grid of all of them below it.
 */
export function brushPicker(value: BrushShape, onChange: (shape: BrushShape) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'brush-pick';
  const grid = document.createElement('div');
  grid.className = 'brush-grid';
  grid.hidden = true;
  const wrap = document.createElement('div');
  wrap.className = 'brush-picker';
  wrap.append(button, grid);

  const show = (v: BrushShape) => {
    value = v;
    const label = document.createElement('span');
    label.textContent = BRUSHES.find((b) => b.shape === v)?.label ?? v;
    button.replaceChildren(preview(v), label);
    for (const t of grid.children) t.classList.toggle('on', (t as HTMLElement).dataset.shape === v);
  };
  for (const b of BRUSHES) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'brush-tile';
    tile.dataset.shape = b.shape;
    tile.title = b.label;
    const label = document.createElement('span');
    label.textContent = b.label;
    tile.append(preview(b.shape), label);
    tile.onclick = () => {
      grid.hidden = true;
      show(b.shape);
      onChange(b.shape);
    };
    grid.append(tile);
  }
  button.onclick = () => (grid.hidden = !grid.hidden);
  show(value);
  return { el: wrap, set: show };
}
