/**
 * Brush strokes to paint the clouds with (see STROKE_FRAG in cloudvol.ts): four of them, one above another in one
 * picture, each running left to right. Red is how much paint there is (the stroke's shape: where the bristles came
 * down, ragged, and where they ran dry toward its tail, in streaks); green is how thick it lies (ridges the bristles
 * leave along it, a bead at its edges), which the stroke's lit by, as paint with body is (Hertzmann, "Fast Paint
 * Texture", 2002: a height to every stroke, and the painting lit by it).
 */
export const STROKE_ROWS = 4;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise along a line, from a table of random numbers. */
function noise1(table: Float32Array, x: number) {
  const n = table.length, i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f);
  const a = table[((i % n) + n) % n], b = table[(((i + 1) % n) + n) % n];
  return a + (b - a) * s;
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The strokes' picture: size by size, four bytes a pixel (paint, thickness, 0, 255). */
export function brushStrokes(size = 256): { data: Uint8Array; size: number } {
  const data = new Uint8Array(size * size * 4), rowH = size / STROKE_ROWS;
  for (let row = 0; row < STROKE_ROWS; row++) {
    const rand = rng(977 + row * 7919);
    const table = () => Float32Array.from({ length: 64 }, rand);
    const fine = Float32Array.from({ length: rowH }, rand), coarse = table(), startT = table(), wobble = table(), streak = table(), streak2 = table(), gap = table();
    for (let j = 0; j < rowH; j++) {
      const v = ((j + 0.5) / rowH) * 2 - 1;
      // This bristle: how much paint it carries, where it came down and where it lifts.
      const load = Math.min(1, Math.max(0, 0.15 + 0.55 * noise1(coarse, j / 5) + 0.45 * fine[j]));
      const start = 0.05 + 0.09 * noise1(startT, j / 4) + 0.03 * fine[(j * 7) % rowH];
      const end = 0.96 - 0.3 * Math.pow(1 - load, 1.5) - 0.04 * fine[(j * 3) % rowH];
      for (let i = 0; i < size; i++) {
        const u = (i + 0.5) / size;
        // The stroke's outline: rounded where the brush came down, its edge wandering a little.
        const half = 0.8 * Math.min(1, Math.sqrt(u / 0.14)) * Math.min(1, Math.sqrt((1 - u) / 0.08)) * (0.9 + 0.1 * noise1(wobble, u * 5));
        const edge = Math.abs(v) + 0.07 * (noise1(wobble, u * 9 + 20 + (v > 0 ? 0 : 13)) - 0.5);
        const across = 1 - smooth(half - 0.38, half + 0.05, edge);
        // Along it: down, then running dry (each bristle when its own paint's gone, in streaks), then lifted.
        const dry = smooth(0.4, 1, u);
        const streaks = noise1(streak, u * 38 + fine[(j * 5) % rowH] * 64) - 0.5;
        const tail = smooth(-0.2, 0.2, load - dry * 0.95 + 0.14 * streaks);
        let a = smooth(start - 0.04, start + 0.07, u) * tail * (1 - smooth(end - 0.07, end + 0.04, u)) * across;
        // (And the barest bristles skip here and there along the way.)
        if (load < 0.4) a *= smooth(0.15, 0.4, noise1(gap, u * 13 + j * 1.7) + load);
        // How thick: the bristles' ridges, finer streaks along them, a bead where the paint's pushed to the edge.
        let h = 0.45 + 0.3 * (fine[j] - 0.5) + 0.2 * (noise1(coarse, j / 5) - 0.5) + 0.14 * (noise1(streak2, u * 24 + fine[(j * 11) % rowH] * 64) - 0.5);
        h += 0.3 * smooth(half - 0.3, half - 0.06, Math.abs(v));
        h *= (1 - 0.45 * dry) * a;
        const o = ((row * rowH + j) * size + i) * 4;
        data[o] = Math.round(255 * Math.min(1, Math.max(0, a)));
        data[o + 1] = Math.round(255 * Math.min(1, Math.max(0, h)));
        data[o + 3] = 255;
      }
    }
  }
  return { data, size };
}

/**
 * Tile a volume with overlapping sweeps of the same brushes. Cut through it
 * anywhere on the cloud and the marks stay put as the camera turns. A single
 * channel holds the value shift of the top coat, neutral grey where paint is thin.
 */
export function cloudPaint(strokes: ReturnType<typeof brushStrokes>, size = 96) {
  const rand = rng(731);
  const data = new Uint8Array(size ** 3).fill(128);
  const wrap = (x: number) => (x + size) % size;
  const rowH = strokes.size / STROKE_ROWS;
  for (let i = 0; i < 1250; i++) {
    const cx = Math.floor(rand() * size), cy = Math.floor(rand() * size), cz = Math.floor(rand() * size);
    const row = Math.floor(rand() * STROKE_ROWS), pigment = rand() * 255;
    const length = 10 + rand() * 17, width = 2 + rand() * 5, depth = 4 + rand() * 7;
    const tilt = (rand() - 0.5) * 0.7, arc = (rand() - 0.35) * 5;
    const across = rand() < 0.5;
    for (let x = -Math.floor(length); x <= length; x++) {
      const u = x / length, col = Math.floor((u * 0.5 + 0.5) * (strokes.size - 1));
      const lift = tilt * x + arc * (1 - u * u);
      for (let y = Math.ceil(lift - width); y <= lift + width; y++) {
        const v = (y - lift) / width, line = Math.floor((v * 0.5 + 0.5) * (rowH - 1));
        const load = strokes.data[((row * rowH + line) * strokes.size + col) * 4] / 255;
        if (load < 0.01) continue;
        for (let z = -Math.floor(depth); z <= depth; z++) {
          const a = load * (1 - smooth(0.32, 1, (z / depth) ** 2 + 0.32 * (u * u + v * v)));
          const at = (wrap(cz + (across ? x : z)) * size + wrap(cy + y)) * size + wrap(cx + (across ? z : x));
          data[at] = Math.round(data[at] + a * (pigment - data[at]));
        }
      }
    }
  }
  return { data, size };
}
