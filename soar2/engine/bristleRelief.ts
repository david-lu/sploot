import { brushStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';

// R is coverage, G is deposited height. Carry the heights on the two
// sides of the bristles in BA so the relief and the painted silhouette
// shrink together, even on a small distant mark or after a scale change.
export function bristleAtlas() {
  const atlas = brushStrokes();
  const { data, size } = atlas;
  const rows = size / STROKE_ROWS;
  const reach = Math.round(0.12 * rows);
  const stride = size * 4;
  for (let y = 0; y < size; y++) {
    const row = y % rows;
    for (let side = 0; side < 2; side++) {
      const shift = side === 0 ? -reach : reach;
      const at = row + shift;
      // Empty margins keep the thickness of a neighbouring stamp out
      // of the light. Smooth just across the fibres, never along them.
      for (let x = 0; x < size; x++) {
        const i = 4 * (y * size + x);
        const h = i + stride * shift + 1;
        data[i + 2 + side] = at < 2 || at >= rows - 2 ? 0 : Math.round((
          data[h - 2 * stride] + 2 * data[h - stride] + 2 * data[h] + 2 * data[h + stride] + data[h + 2 * stride]
        ) / 8);
      }
    }
  }
  return atlas;
}
