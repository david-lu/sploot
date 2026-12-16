/** Lay flat strokes across a finished RGBA façade. Each stroke picks up
 * the average colour underneath it, even across changes in the plaster. */
export function paintFacades(rgba, width) {
  const length = rgba.length / 4, height = length / width;
  const columns = Math.ceil((width + 4) / 5);
  const strokes = columns * Math.ceil((height + 7) / 8);
  const brush = new Uint32Array(length);
  const paint = new Float64Array(strokes), weight = new Float64Array(strokes);
  const pixels = new Uint8Array(3 * length);
  let total = 0, area = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, p = 4 * i;
    // Stagger short strokes and bend the bristles as they travel.
    const lean = Math.sin(y * 0.23 + x * 0.13) + Math.sin(y * 0.07 - x * 0.22);
    const col = Math.floor((x + 2 + lean) / 5);
    const row = Math.floor((y + (3 * col) % 8) / 8);
    const id = row * columns + col;
    brush[i] = id;
    const alpha = rgba[p + 3];
    const light = (0.25 * rgba[p] + 0.65 * rgba[p + 1] + 0.1 * rgba[p + 2]) * alpha;
    paint[id] += light;
    weight[id] += alpha;
    total += light;
    area += alpha;

    // Drag paint over the cutouts, too. Retain the original mask in green
    // so the Brushwork slider can blend back to unpainted walls.
    const drag = Math.sign(Math.round(lean));
    const tip = y > 0 && x + drag >= 0 && x + drag < width ? rgba[p - 4 * (width - drag) + 3] : 0;
    pixels[3 * i + 1] = alpha;
    pixels[3 * i + 2] = Math.round((alpha + tip) / 2);
  }

  // Seven shades around the building's average keep the washes distinct.
  const mean = total / (area || 1);
  for (let i = 0; i < length; i++) {
    const id = brush[i];
    const value = pixels[3 * i + 2] && weight[id] ? (paint[id] / weight[id] - mean) / 6 : 0;
    pixels[3 * i] = 128 + 42 * Math.round(3 * Math.max(-1, Math.min(1, value)));
  }
  return pixels;
}
