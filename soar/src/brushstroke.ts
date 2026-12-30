import * as THREE from 'three';

/** Shared by the concrete, sky wash and sunlit cloud paint. */
export const BRUSHWORK = new THREE.Uniform(1);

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

/** Overlapping drops of diluted pigment, tiled in space so a turn of the
 * camera reveals another section of the same wash. Use the whole scanned
 * footprint of each dab with more pigment near the drying rim. */
export function watercolourDabs(image: HTMLImageElement, size = 96) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  // Centre and radii of the three round dabs in round.png.
  const stamps = [[92, 1054, 72, 81], [94, 866, 80, 90], [94, 673, 59, 87]];
  const rand = rng(439), data = new Uint8Array(size ** 3).fill(128);
  const wrap = (i: number) => (i + size) % size;
  for (let i = 0; i < 1720; i++) {
    const [sx, sy, rx, ry] = stamps[i % stamps.length];
    const cx = Math.floor(size * rand()), cy = Math.floor(size * rand()), cz = Math.floor(size * rand());
    const r = 3 + 6 * rand(), extent = Math.ceil(r);
    const turn = rand() * 2 * Math.PI, c = Math.cos(turn), s = Math.sin(turn);
    const ink = (rand() < 0.5 ? -1 : 1) * (72 + 55 * rand());
    const rim = 0.62 + rand() * 0.25;
    for (let y = -extent; y <= extent; y++) for (let x = -extent; x <= extent; x++) {
      const u = (c * x - s * y) / r, v = (s * x + c * y) / r;
      if (u * u + v * v > 1) continue;
      const pixel = Math.round(sy + v * ry) * canvas.width + Math.round(sx + u * rx);
      const load = pixels[4 * pixel] / 255;
      for (let z = -extent; z <= extent; z++) {
        const d = (x * x + y * y + z * z) / (r * r);
        if (d > 1) continue;
        const a = load * (1 - smooth(rim, 1, d));
        const colour = 128 + ink * (0.52 + 0.48 * smooth(0.22, rim, d));
        const at = (wrap(cz + z) * size + wrap(cy + y)) * size + wrap(cx + x);
        data[at] = Math.round(data[at] + a * (colour - data[at]));
      }
    }
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RedFormat;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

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

/** Red holds the bristle opacity. Green carries either the original
 * root wash or the pull of the same bristles across a sunlit fold. */
export function leafStrokes(green: 'shade' | 'fold' = 'shade') {
  const size = 256, data = new Uint8Array(size * size * 2), height = size / STROKE_ROWS;
  for (let row = 0; row < STROKE_ROWS; row++) {
    const rand = rng(2368 + row * 997);
    const edge = Float32Array.from({ length: 128 }, rand);
    const bristles = Float32Array.from({ length: 128 }, rand);
    for (let x = 0; x < size; x++) {
      const t = (x + 0.5) / size;
      const shade = Math.round(255 * (1 - smooth(0, 0.68, t)));
      const bend = green === 'fold' ? noise1(edge, 2.7 * t + 39) - 0.5 : 0;
      for (let y = 0; y < height; y++) {
        const v = 2 * (y + 0.5) / height - 1;
        const u = t + (v > 0 ? 0 : 7.2);
        const sweep = 0.17 * (noise1(edge, u * 6) - 0.5);
        const strand = y + 24 * sweep + 0.45 * noise1(edge, u * 18);
        const load = noise1(bristles, strand) - 0.5;
        const gap = noise1(edge, u * 9 + Math.floor(strand) * 17);
        const reach = 0.78 + sweep + 0.4 * load + 0.32 * (gap - 0.5)
          + 0.09 * (noise1(edge, u * 61) - 0.5) - 0.16 * smooth(0.62, 1, t);
        const alpha = smooth(-0.14, 0.15, Math.max(0.46, reach) - Math.abs(v)) * (1 - smooth(0.85, 1, Math.abs(v)));
        const at = 2 * ((row * height + y) * size + x);
        data[at] = Math.round(255 * alpha);
        if (green === 'fold') {
          // A few neighbouring hairs stay together as the brush lifts.
          // Bend the bundle continuously through the middle of the leaf.
          const pull = noise1(bristles, 0.19 * y + 1.5 * bend + 22) - 0.5;
          const ink = 0.71 * pull + 0.29 * load;
          data[at + 1] = Math.round(255 * (0.5 + ink));
        } else data[at + 1] = shade;
      }
    }
  }
  return { data, size };
}

type BrushPattern = 'wash' | 'wet' | 'directional';

/**
 * Red is value, green is warmth. The sky and cloud edges use a broken
 * wash. On solid surfaces, work into the paint while it's still wet.
 */
function brushField(pattern: BrushPattern) {
  const size = 512, mask = size - 1;
  const dry = pattern === 'directional';
  const flex = pattern === 'wash' ? 1 : dry ? 0.24 : 0.48;
  const rand = rng(dry ? 817 : 491);
  const data = new Uint8Array(size * size * 2).fill(128);
  const brush = brushStrokes(), rowH = brush.size / STROKE_ROWS;
  const pixel = (x: number, y: number) => 2 * ((x & mask) + (y & mask) * size);

  function stroke(cx: number, cy: number, length: number, width: number, tilt: number,
                  value: number, warmth: number, opacity: number, pickup = 0) {
    const row = Math.floor(rand() * STROKE_ROWS);
    const bend = (rand() - 0.5) * width * flex;
    // Leave all the dry tips trailing along the updraft. On a wall the
    // brush comes back the other way along the same grain.
    const dir = dry || rand() < 0.5 ? -1 : 1;
    const centre = (t: number) => cy + tilt * length * t + bend * (1 - t * t);
    if (pickup > 0) {
      // Pick up the local mixture where the bristles first press down.
      const head = -dir * 0.55;
      const start = pixel(Math.round(cx + head * length), Math.round(centre(head)));
      value += pickup * (data[start] - value);
      warmth += pickup * (data[start + 1] - warmth);
    }
    for (let x = Math.ceil(cx - length); x < cx + length; x++) {
      const t = (x - cx) / length, u = 0.5 + dir * 0.5 * t;
      const col = Math.floor(u * (brush.size - 1));
      const y0 = centre(t);
      const pressure = smooth(0, 0.23, u) * (1 - smooth(0.56, 1, u));
      for (let y = Math.ceil(y0 - width); y < y0 + width; y++) {
        const v = (y - y0) / width;
        const line = Math.floor((0.5 + 0.5 * v) * (rowH - 1));
        const src = 4 * ((row * rowH + line) * brush.size + col);
        let ink = (brush.data[src] * 0.8 + brush.data[src + 1] * 0.4) / 255;
        if (pattern !== 'wash') {
          // Let wet paint feather out past the bristles, leaving some
          // of their ridges visible where the brush runs dry.
          const body = pressure * (1 - smooth(0.22, 1, Math.abs(v)));
          ink += (dry ? 0.31 : 0.48) * (body - ink);
        }
        const at = pixel(x, y), a = opacity * ink;
        data[at] = Math.round(data[at] + a * (value - data[at]));
        data[at + 1] = Math.round(data[at + 1] + a * (warmth - data[at + 1]));
      }
    }
  }
  if (pattern !== 'wash') {
    // Broad sweeps establish the colour. The narrower the brush, the
    // more it pulls the existing colour through the next stroke.
    function layer(count: number, reach: number, breadth: number, opacity: number, pickup: number) {
      for (let i = 0; i < count; i++) {
        const x = rand() * size, y = rand() * size;
        const length = reach * (0.5 + rand()), width = breadth * (0.6 + 0.8 * rand());
        const tilt = (rand() - 0.5) * (dry ? 0.07 : 0.18);
        stroke(x, y, length, width, tilt, rand() * 255, rand() * 255, opacity, pickup);
      }
    }
    layer(175, 100, dry ? 24 : 36, 0.92, 0);
    layer(290, 67, dry ? 10 : 14, 0.76, 0.32);
    layer(430, 36, dry ? 4 : 6, 0.56, 0.65);
    return { data, size };
  }
  for (let i = 0; i < 240; i++) {
    const x = rand() * size, y = rand() * size, tilt = (rand() - 0.5) * 0.52;
    const value = rand() * 255, warmth = rand() * 255;
    stroke(x, y, size * (0.06 + 0.13 * rand()), size * (0.02 + 0.055 * rand()), tilt, value, warmth, 0.72);
  }
  for (let i = 0; i < 125; i++) {
    const x = rand() * size, y = rand() * size, tilt = (rand() - 0.5) * 0.84;
    const value = rand() < 0.55 ? 245 : 22, warmth = rand() * 255;
    for (let j = 0; j < 4; j++) {
      const dx = (rand() - 0.5) * size * 0.12;
      stroke(x + dx, y + tilt * dx + size * 0.014 * j, size * (0.015 + 0.07 * rand()),
        size * (0.003 + 0.014 * rand()), tilt + 0.16 * (rand() - 0.5), value, warmth, 0.25 + rand() * 0.58);
    }
  }
  return { data, size };
}

const fields: Partial<Record<BrushPattern, THREE.DataTexture>> = {};
export function brushTexture(pattern: BrushPattern = 'wash'): THREE.DataTexture {
  const cached = fields[pattern];
  if (cached) return cached;
  const { data, size } = brushField(pattern);
  const field = new THREE.DataTexture(data, size, size, THREE.RGFormat);
  field.wrapS = field.wrapT = THREE.RepeatWrapping;
  field.magFilter = THREE.LinearFilter;
  field.minFilter = THREE.LinearMipmapLinearFilter;
  field.generateMipmaps = true;
  field.anisotropy = 4;
  field.needsUpdate = true;
  fields[pattern] = field;
  return field;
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
