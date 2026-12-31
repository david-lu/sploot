import { brushStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';
import { random } from '../../soar/src/world';
import tipsUrl from './cloud-tips.bin?url&inline';

// A tile of broad, curved wash strokes with a second, shorter stroke
// from the corner of each brush. RG hold wet pigment and its warmth.
// BA hold the broken end and the ridges left by the loaded bristles.
export function cloudImpressions() {
  const { data: oil, size } = brushStrokes();
  // Two 64 x 24 impressions from libmypaint, single-channel coverage.
  // Keep the broad lifted end of the glaze and the ragged oil tip
  // registered to the same arc. Only the loaded tip has raised paint.
  const tips = atob(tipsUrl.slice(tipsUrl.indexOf(',') + 1));
  const rand = random(4187);
  const rows = size / STROKE_ROWS;
  const data = new Uint8ClampedArray(4 * size * size).fill(128);
  const fade = (t: number) => {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < 198; i++) {
    const x = Math.floor(rand() * size), y = Math.floor(rand() * size);
    const length = Math.floor((i < 68 ? 64 : 25) * (0.72 + rand() * 0.85));
    const width = length * (0.25 + 0.24 * rand());
    const slope = 0.31 * (rand() - 0.5), curve = 0.84 * (rand() - 0.5);
    const shade = (rand() < 0.5 ? -1 : 1) * (55 + 70 * rand());
    const tint = 176 * (rand() - 0.5);
    const row = rows * Math.floor(rand() * STROKE_ROWS);
    const corner = rand() < 0.5 ? -1 : 1;
    // Vary the spread and the point at which the loaded edge lifts.
    // Keep a few locks of bristles together instead of thin parallel lines.
    const spread = 2.3 + 1.2 * rand(), lift = 0.58 + 0.35 * rand();
    for (let k = 0; k < length; k++) {
      const u = (k + 0.5) / length;
      const belly = 4 * u * (1 - u);
      const centre = slope * k + width * curve * belly;
      const half = width * (0.49 + 0.08 * corner * (u - 0.5));
      const start = Math.floor(centre - half), end = Math.ceil(centre + half);
      for (let j = start; j < end; j++) {
        const v = (j + 0.5 - centre) / half;
        if (Math.abs(v) >= 1) continue;
        const s = Math.floor((0.5 + 0.5 * v) * rows);
        const texel = 4 * ((row + s) * size + Math.floor(u * size));
        const bristle = oil[texel] / 255;
        const height = oil[texel + 1] / 255;
        const side = corner * v;
        const tip = Math.floor(12 * (1 + side)) * 64 + Math.floor(u * 64);
        const wash = tips.charCodeAt(tip) / 255;
        const load = tips.charCodeAt(64 * 24 + tip) / 255;
        const wet = Math.min(1, 1.85 * wash) * (0.79 + 0.21 * bristle);
        // A flat brush separates into short tongues as it leaves the paper.
        const tuft = Math.cos(Math.PI * (side * spread + 0.33 * u));
        const end = lift + 0.13 * tuft + 0.16 * side;
        const dry = load * (0.21 + 0.79 * bristle) * fade(1.25 + side) * fade((end - u) * 6) * (0.82 + 0.18 * tuft);
        const at = 4 * (((y + j + size) % size) * size + (x + k) % size);
        data[at] += wet * (128 + shade - data[at]);
        data[at + 1] += wet * (128 + tint - data[at + 1]);
        data[at + 2] += dry * (128 + shade - data[at + 2]);
        data[at + 3] += dry * (128 + 216 * (height - 0.34 * bristle) - data[at + 3]);
      }
    }
  }
  for (let c = 0; c < 4; c++) {
    let sum = 0;
    for (let i = c; i < data.length; i += 4) sum += data[i];
    const offset = Math.round(sum / (size * size) - 128);
    for (let i = c; i < data.length; i += 4) data[i] -= offset;
  }
  return { data: new Uint8Array(data.buffer), size };
}
