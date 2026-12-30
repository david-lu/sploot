import { brushStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';
import { random } from '../../soar/src/world';

// A tile of broad, curved wash strokes with a second, shorter stroke
// from the corner of each brush. RG hold wet pigment and its warmth.
// BA hold the broken end and the ridges left by the loaded bristles.
export function cloudImpressions() {
  const { data: oil, size } = brushStrokes();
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
    const width = length * (0.14 + 0.22 * rand());
    const slope = 0.40 * (rand() - 0.5), curve = 0.64 * (rand() - 0.5);
    const shade = (rand() < 0.5 ? -1 : 1) * (55 + 70 * rand());
    const tint = 176 * (rand() - 0.5);
    const row = rows * Math.floor(rand() * STROKE_ROWS);
    const corner = rand() < 0.5 ? -1 : 1;
    for (let k = 0; k < length; k++) {
      const u = (k + 0.5) / length;
      const belly = 4 * u * (1 - u);
      const centre = slope * k + width * curve * belly;
      const half = width * (0.56 - 0.23 * u) * Math.sqrt(belly);
      const start = Math.floor(centre - half), end = Math.ceil(centre + half);
      for (let j = start; j < end; j++) {
        const v = (j + 0.5 - centre) / half;
        if (Math.abs(v) >= 1) continue;
        const s = Math.floor((0.5 + 0.5 * v) * rows);
        const texel = 4 * ((row + s) * size + Math.floor(u * size));
        const bristle = oil[texel] / 255;
        const height = oil[texel + 1] / 255;
        const edge = fade((1 - Math.abs(v)) * 2.4);
        const wet = fade(belly * 1.5) * edge * (0.64 + 0.34 * bristle);
        const dry = bristle * fade(1.15 + corner * v - 0.92 * u);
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
