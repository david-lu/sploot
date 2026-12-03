// Little previews of each brush texture, for the picker: the texture in
// halftone mode over a ramp of opacity (faint on the left, solid on the
// right), so you see its marks and how they grow. The procedural ones use
// the same threshold maps as the shader; charcoal and noise are the scans the
// renderer uses.
import type { BrushTip } from '../src';
import charcoalUrl from '../src/brushes/charcoal.png?inline';
import noiseUrl from '../src/brushes/noise.png?inline';

type Kind = NonNullable<BrushTip['texture']>;
type Map = { size: number; px: Uint8ClampedArray };

const maps: Partial<Record<Kind, Map>> = {};
const waiting = new Set<() => void>();
for (const [kind, url] of [['charcoal', charcoalUrl], ['noise', noiseUrl]] as const) {
  const img = new Image();
  img.src = url;
  img.decode().then(() => {
    const c = document.createElement('canvas');
    c.width = c.height = img.width;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0);
    const rgba = g.getImageData(0, 0, img.width, img.width).data;
    const px = new Uint8ClampedArray(img.width * img.width);
    for (let i = 0; i < px.length; i++) px[i] = rgba[i * 4];
    maps[kind] = { size: img.width, px };
    // A copy: swatches still waiting on the other scan add themselves again.
    const now = [...waiting];
    waiting.clear();
    now.forEach((f) => f());
  }, () => {});
}

// Bilinear, wrapping, like the renderer's REPEAT sampling.
function sample(m: Map, u: number, v: number) {
  const x = u * m.size - 0.5, y = v * m.size - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i: number, j: number) => m.px[(((j % m.size) + m.size) % m.size) * m.size + (((i % m.size) + m.size) % m.size)] / 255;
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/** The threshold at q (in pitches), as the shader's textureAt; null until a scan has loaded. */
function threshold(kind: Kind, qx: number, qy: number): number | null {
  if (kind === 'charcoal' || kind === 'noise') {
    const m = maps[kind];
    if (!m) return null;
    return kind === 'charcoal' ? sample(m, qx / 16, qy / 16) : sample(m, qx / 40, qy / 40);
  }
  const cx = qx - Math.floor(qx) - 0.5, cy = qy - Math.floor(qy) - 0.5;
  if (kind === 'squares') return (2 * Math.max(Math.abs(cx), Math.abs(cy))) ** 2;
  if (kind === 'lines') return 2 * Math.abs(cy);
  return 0.5 - 0.25 * (Math.cos(2 * Math.PI * qx) + Math.cos(2 * Math.PI * qy));
}

const INK = [43, 38, 32], PAPER = [246, 242, 233];

/** Draws `kind` into the canvas at `angle` degrees; redraws itself once its scan loads. */
export function drawTextureSwatch(canvas: HTMLCanvasElement, kind: Kind, angle: number) {
  const W = canvas.width, H = canvas.height;
  const g = canvas.getContext('2d')!;
  const img = g.createImageData(W, H);
  // Eight cells across, like a stroke a little wider than the default
  // pitch (a fifth of its width) shows.
  const pitch = W / 8;
  const a = (angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  let pending = false;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // Opacity ramp, from a little to all of it.
    const cover = 0.06 + 0.94 * ((x + 0.5) / W);
    let ink: number;
    if (kind === 'none') ink = cover;
    else {
      // 2x2 supersampling, for edges as smooth as the shader's.
      ink = 0;
      for (let k = 0; k < 4; k++) {
        const px = x + 0.25 + 0.5 * (k & 1), py = y + 0.25 + 0.5 * (k >> 1);
        const t = threshold(kind, (c * px + s * py) / pitch, (-s * px + c * py) / pitch);
        if (t === null) { pending = true; break; }
        if (cover > t) ink += 0.25;
      }
    }
    const i = (y * W + x) * 4;
    for (let ch = 0; ch < 3; ch++) img.data[i + ch] = PAPER[ch] + (INK[ch] - PAPER[ch]) * ink;
    img.data[i + 3] = 255;
  }
  if (pending) {
    g.fillStyle = `rgb(${PAPER})`;
    g.fillRect(0, 0, W, H);
    waiting.add(() => drawTextureSwatch(canvas, kind, angle));
    return;
  }
  g.putImageData(img, 0, 0);
}
