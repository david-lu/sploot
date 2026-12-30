import { leafStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';
import { bristleAtlas } from './bristleRelief';

// Three sheets in one sampler. The cloud sheet has relief in GBA. On
// the two solid sheets RGB are three impressions of the same loaded
// brush: face, turning edge, and a broken stroke at an overlap.
export const BRUSH_SHEETS = 3;
export function subjectBrush() {
  const oil = bristleAtlas();
  const leaf = leafStrokes();
  const { size } = oil;
  const data = new Uint8Array(oil.data.length * BRUSH_SHEETS);
  data.set(oil.data);
  const rows = size / STROKE_ROWS;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < size; y++) {
    const v = 2 * ((y % rows) + 0.5) / rows - 1;
    // Retain the loading of the individual bristles from the oil stamp.
    const base = y * size;
    const bristle = oil.data[(base + Math.floor(size * 0.36)) * 4 + 1] / 255;
    const grain = 0.52 + 0.48 * smooth(0.14, 0.54, bristle);
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const texel = base + x;
      const paint = oil.data[4 * texel] / 255;
      const wall = 4 * texel + oil.data.length;
      const plant = wall + oil.data.length;
      // Square flat, bevelled bright, and a short dry chisel. The
      // bevel lets the leading corner describe a joint in the masonry.
      const flat = smooth(0.04, 0.15, u) * (1 - smooth(0.76, 0.96, u))
        * (1 - smooth(0.49, 0.84, Math.abs(v)));
      const chisel = (1 - smooth(0.27, 0.59, Math.abs(v))) * smooth(0.03, 0.13, u - 0.12 * v)
        * (1 - smooth(0.76, 0.94, u - 0.09 * v));
      data[wall] = Math.round(255 * flat * (0.64 + 0.36 * paint));
      data[wall + 1] = Math.round(255 * chisel * grain);
      data[wall + 2] = Math.round(255 * paint * grain * (1 - smooth(0.32, 0.78, u)));
      // A full petal, a pointed leaf and a split fan. The point always
      // faces the growing tip, independently of the camera orientation.
      const blade = leaf.data[2 * texel] / 255;
      const tip = smooth(0.03, 0.17, u) * (1 - smooth(0.86, 0.98, u));
      const belly = 4 * u * (1 - u);
      const fan = smooth(0.1, 0.6, Math.abs(v)) * smooth(0.1, 0.65, u);
      data[plant] = Math.round(255 * blade * tip * (1 - smooth(0.45, 0.87, Math.abs(v) / (belly + 0.02))));
      data[plant + 1] = Math.round(255 * blade * tip * (1 - smooth(0.55, 0.94, Math.abs(v) / (1.06 - u))));
      data[plant + 2] = Math.round(255 * blade * tip * grain * (0.44 * paint + 0.56 * fan));
    }
  }
  return { data, width: size, height: size * BRUSH_SHEETS };
}
