import * as THREE from 'three';
import { brushStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';
import { pigment } from './pigment';
import { random } from '../../soar/src/world';

// One shared cast, in metres. Red and green store the two derivatives
// of depth, blue is diffuse reflectance and alpha is the ray height field.
export const CAST_WIDTH = 3.2, CAST_HEIGHT = 3.6, CAST_DEPTH = 0.018;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
function tile<T extends THREE.Texture>(t: T) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// Interpolate independent periodic grids, including across the wrap.
// The longer cells in the vertical direction leave tracks from rain.
function field(seed: number) {
  const rng = random(seed);
  const grid = Float32Array.from({ length: 512 * 512 }, () => rng() * 2 - 1);
  return (u: number, v: number, width: number, height = width) => {
    const x = u * width, y = v * height;
    const i = Math.floor(x), j = Math.floor(y);
    const a = smooth(x - i), b = smooth(y - j);
    const x0 = i & (width - 1), x1 = (i + 1) & (width - 1);
    const y0 = (j & (height - 1)) * 512, y1 = ((j + 1) & (height - 1)) * 512;
    return (1 - b) * ((1 - a) * grid[x0 + y0] + a * grid[x1 + y0])
      + b * ((1 - a) * grid[x0 + y1] + a * grid[x1 + y1]);
  };
}

// The building shader already uses 13 fragment texture units, including
// two cascades. Share array samplers between equal-sized tiles so the
// complete material fits even on WebGL 2 devices with only 16 units.
export function castMap() {
  const n = 1024, noise = field(459), rand = random(8192);
  const depth = new Float32Array(n * n), data = new Uint8ClampedArray(12 * n * n);
  const at = (x: number, y: number) => (x & (n - 1)) + n * (y & (n - 1));

  // Air voids in the paste. Most are pinholes, with small clusters of
  // larger cavities where bubbles collected against the face of the form.
  function pore(x: number, y: number, radius: number) {
    const aspect = 0.73 + 0.29 * rand();
    const pit = Math.min(0.012, radius * CAST_WIDTH / n) * (0.50 + 0.55 * rand());
    for (let j = Math.floor(y - radius); j <= y + radius; j++) {
      for (let i = Math.floor(x - radius); i <= x + radius; i++) {
        const r2 = ((i - x) ** 2 + ((j - y) / aspect) ** 2) / (radius * radius);
        if (r2 >= 1) continue;
        const k = at(i, j);
        depth[k] = Math.max(depth[k], pit * smooth(clamp(1.32 * (1 - r2))));
      }
    }
  }

  for (let layer = 0; layer < 2; layer++) {
    const roof = layer === 1, base = layer * n * n * 4;
    depth.fill(0);
    for (let i = 0; i < (roof ? 500 : 1060); i++) {
      const x = rand() * n, y = rand() * n;
      const radius = 0.64 + 3.46 * rand() ** 4;
      pore(x, y, radius);
      for (let j = 0; j < 4; j++) {
        pore(x + 44 * (rand() - 0.5), y + 37 * (rand() - 0.5), 0.4 + radius * rand() * 0.48);
      }
    }

    // Swirls in the cement skin. Where the paste wears away the harder
    // grains stand slightly proud. Roofs have a denser trowelled surface.
    for (let i = 0; i < depth.length; i++) {
      const u = (i % n + 0.5) / n, v = (Math.floor(i / n) + 0.5) / n;
      const sand = noise(u, v, 256) + 0.6 * noise(u, v, 512) + 0.72 * (rand() - 0.5);
      const grit = noise(u, v, 128) + 0.5 * sand;
      const warp = 0.009 * noise(u, v, 16) + 0.002 * grit;
      const fines = noise(u + warp, v - warp, 32) + 0.54 * noise(u, v, 64);
      const paste = noise(u + warp, v, 8) + 0.6 * noise(u, v + warp, 16) + 0.4 * fines;
      const drag = roof ? noise(u, v + warp, 8, 128) : noise(u + warp, v, 128, 8);
      const wear = smooth(clamp(0.92 * (paste + 0.29 * grit - 0.37)));
      const gritTop = smooth(clamp((grit - 0.18) * 1.7));
      const voidDepth = depth[i];
      depth[i] = 0.0024 + 0.00043 * paste + 0.00026 * fines + 0.00018 * drag + 0.00023 * sand
        + wear * (0.0046 - 0.0031 * gritTop + 0.0008 * sand) + voidDepth;
      // Expose grains in small groups as the surface wears. Keep their
      // albedo tied to the same stones that stand proud of the paste.
      data[base + 4 * i + 2] = 135 - 9 * paste + 6 * fines + 7 * sand + 1.8 * drag
        + (0.16 + 0.84 * wear) * (63 * gritTop - 24 + 14 * sand) - Math.min(41, 4300 * voidDepth);
    }
    // Derivatives in metres. Linear mips average fine relief back to a
    // flat face as the tiny air voids drop below the pixel footprint.
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const k = at(x, y), j = base + 4 * k;
      data[j] = 128 + 48 * (depth[at(x + 1, y)] - depth[at(x - 1, y)]) * n / (2 * CAST_WIDTH);
      data[j + 1] = 128 + 48 * (depth[at(x, y + 1)] - depth[at(x, y - 1)]) * n / (2 * CAST_HEIGHT);
      data[j + 3] = 255 * depth[k] / CAST_DEPTH;
    }
  }
  fillMoss(data.subarray(8 * n * n), n);
  return tile(new THREE.DataArrayTexture(new Uint8Array(data.buffer), n, n, 3));
}

// Store a seamless sheet of metal alongside the masonry and brush, so
// the service pipes can use it without adding another city sampler.
// R is the corrosion front, G the stain below it, B the directional
// scuffing of bare steel and A the colour variation of the oxide.
function fillSteel(data: Uint8ClampedArray, n: number) {
  const noise = field(2387), rand = random(639);
  for (let i = 0; i < n * n; i++) {
    const u = (i % n + 0.5) / n, v = (Math.floor(i / n) + 0.5) / n;
    const grit = noise(u, v, 256) + 0.65 * noise(u, v, 512) + 0.55 * (rand() - 0.5);
    const flake = noise(u, v, 64) + 0.77 * noise(u, v, 128) + 0.71 * grit;
    const warp = 0.024 * noise(u, v, 16) + 0.005 * flake;
    const scale = noise(u + warp, v, 16) + 0.76 * noise(u, v - warp, 32);
    const patch = noise(u + warp, v, 4) + 0.71 * noise(u, v + warp, 8);
    const grain = noise(u, v, 8, 256) + 0.72 * noise(u, v, 32, 512);
    data[4 * i] = 128 + 65 * patch + 43 * scale + 31 * flake;
    data[4 * i + 2] = 128 + 42 * grain + 18 * grit + 16 * scale;
    data[4 * i + 3] = 128 + 53 * scale - 45 * flake + 24 * grit;
  }
  // Run twice down each column. The first pass brings runoff across
  // the wrap and the second records it, tapering as the metal dries.
  for (let x = 0; x < n; x++) {
    let trail = 0;
    for (let row = 2 * n - 1; row >= 0; row--) {
      const i = 4 * ((row % n) * n + x);
      trail = Math.max(0, (data[i] - 204) / 51, trail - 0.009);
      if (row < n) data[i + 1] = 255 * trail;
    }
  }
}

let weather: THREE.DataArrayTexture | undefined;

// Water tracks, curing colour, roughness and fine fractures. Let a
// trickle drift sideways with the surface and dry out over its run.
// The banks of the wet track collect lighter mineral deposits.
export function weatherMap() {
  if (weather) return weather;
  const paint = pigment().image;
  const n = paint.width, noise = field(572), rand = random(6829);
  const data = new Uint8ClampedArray(12 * n * n);
  data.set(paint.data!, 4 * n * n);
  fillSteel(data.subarray(8 * n * n), n);
  const water = new Float32Array(n * n), lime = new Float32Array(n * n);
  for (let i = 0; i < 640; i++) {
    const start = Math.floor(rand() * n), length = Math.ceil(30 + 355 * rand() ** 2);
    let x = rand() * n;
    const width = 0.75 + 8 * rand() ** 3, flow = 0.23 + 0.68 * rand();
    for (let d = 0; d < length; d++) {
      const y = (start - d) & (n - 1), u = x / n, v = y / n;
      const w = width * (1 + 0.27 * noise(u, v, 32)) + 0.33;
      const intensity = flow * smooth(clamp(d / 7)) * (1 - smooth(d / length));
      for (let a = Math.floor(x - 1.5 * w); a <= x + 1.5 * w; a++) {
        const j = y * n + (a & (n - 1)), r = Math.abs(a - x) / w;
        water[j] += intensity * smooth(clamp(1 - r));
        lime[j] += intensity * clamp(1 - 1.6 * Math.abs(r - 0.91));
      }
      x += 0.14 * noise(u, v, 64) + 0.24 * (rand() - 0.5);
    }
  }
  for (let i = 0; i < n * n; i++) {
    const u = (i % n + 0.5) / n, v = (Math.floor(i / n) + 0.5) / n;
    const grain = noise(u, v, 128) + 0.6 * noise(u, v, 256);
    const fine = noise(u, v, 32) + 0.55 * noise(u, v, 64) + 0.32 * grain;
    const warp = 0.013 * fine + 0.046 * noise(u, v, 8);
    const coarse = noise(u + warp, v, 4) + 0.63 * noise(u, v - warp, 8) + 0.44 * noise(u, v, 16);
    const split = noise(u + 0.006 * fine, v + 0.018 * coarse, 8) + 0.19 * coarse + 0.039 * grain;
    // Keep the pale banks in the same channel as runoff, so the
    // level deck can use the curing colours without vertical streaks.
    const bank = lime[i] / (0.82 + lime[i]);
    data[i * 4] = 60 + 195 * water[i] / (0.56 + water[i]) - 68 * bank;
    data[i * 4 + 1] = 127 + 65 * coarse + 30 * fine + 9 * grain;
    data[i * 4 + 2] = 127 + 60 * fine + 27 * grain;
    data[i * 4 + 3] = 255 * clamp(1 - 17 * Math.abs(split)) * clamp(1.36 * coarse - 0.39);
  }
  return weather = tile(new THREE.DataArrayTexture(new Uint8Array(data.buffer), n, n, 3));
}

// The bed projects out of the wall. Store its outward slope, the
// sun-catching parts of the nap, and its elevation above the stone.
export const BED_WIDTH = 3.2, BED_HEIGHT = 0.104;

function fillMoss(data: Uint8ClampedArray, n: number) {
  const rand = random(1342), noise = field(1839);
  const height = new Float32Array(n * n);
  const at = (x: number, y: number) => (x & (n - 1)) + n * (y & (n - 1));

  // Paint the moss into its existing atlas layer. Lay a cooler,
  // damp underpainting first, then carry its colour along the grain
  // of each bank. The height and sun-facing tips share each mark.
  const brush = brushStrokes(), rowHeight = brush.size / STROKE_ROWS;
  const pile = new Float32Array(n * n);
  for (let i = 0; i < height.length; i++) {
    const u = (i % n) / n, v = Math.floor(i / n) / n;
    const drift = noise(u, v, 4);
    const bank = noise(u + 0.042 * drift, v + 0.053 * noise(v, u, 8), 8, 16);
    const nap = noise(u + 0.035 * bank, v - 0.026 * drift, 32, 64);
    const bed = smooth(clamp(0.52 + 0.38 * bank + 0.39 * drift + 0.12 * nap));
    height[i] = 0.017 + 0.041 * bed + 0.002 * nap;
    pile[i] = 0.12 + 0.28 * bed + 0.065 * nap;
  }

  // Stagger the butt and dry end of neighbouring strokes. Each
  // family shares a slope and pigment. Shorter marks catch the light
  // toward the high edge, leaving broad, quiet gaps between groups.
  for (let i = 0; i < 630; i++) {
    const x = rand() * n, y = rand() * n;
    const angle = 0.87 * noise(x / n, y / n, 4) + 0.48 * (rand() - 0.5);
    const c = Math.cos(angle), s = Math.sin(angle);
    const stain = height[at(x, y)] * 7 + rand() * 0.69;
    const length = 20 + 47 * rand();
    for (let j = 0; j < 6; j++) {
      const row = Math.floor(rand() * STROKE_ROWS) * rowHeight;
      const span = j ? length * (0.19 + 0.49 * rand()) : length;
      const width = span * (j ? 0.19 + 0.22 * rand() : 0.38);
      const dx = j ? (rand() - 0.5) * length : 0;
      const dy = j ? (rand() - 0.68) * length * 0.70 : 0;
      const tone = clamp(stain + 0.24 * (rand() - 0.5) - 0.30 * dy / length);
      const bend = width * (rand() - 0.5);
      for (let a = -Math.floor(span); a < span; a++) {
        const t = a / span;
        const col = Math.floor((0.5 + 0.5 * t) * (brush.size - 1));
        const b0 = dy + bend * (1 - t * t);
        for (let b = -Math.floor(width); b < width; b++) {
          const line = row + Math.floor((0.5 + 0.5 * b / width) * (rowHeight - 1));
          const load = brush.data[4 * (line * brush.size + col)] / 255;
          const k = at(Math.round(x + (a + dx) * c - (b + b0) * s),
                       Math.round(y + (a + dx) * s + (b + b0) * c));
          pile[k] += 0.78 * load * (tone - pile[k]);
          height[k] += 0.0034 * load * (tone - 0.27);
        }
      }
    }
  }
  for (let i = 0; i < height.length; i++) {
    // Reserve the sun-catching channel for the upper ends of strokes.
    data[4 * i + 2] = 255 * clamp(1.08 * pile[i] - 0.18);
    data[4 * i + 3] = 255 * height[i] / BED_HEIGHT;
  }
  // Fit a normal to the width of a mark. Individual bristles change
  // colour without scattering the light in unrelated directions.
  const reach = 3, scale = 48 * n / (2 * reach * BED_WIDTH);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = 4 * at(x, y);
    data[i] = 128 + scale * (height[at(x - reach, y)] - height[at(x + reach, y)]);
    data[i + 1] = 128 + scale * (height[at(x, y - reach)] - height[at(x, y + reach)]);
  }
}
