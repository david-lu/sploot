import * as THREE from 'three';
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
      const wear = smooth(clamp(0.84 * (paste + 0.28 * grit - 0.48)));
      const gritTop = smooth(clamp((grit - 0.18) * 1.7));
      const voidDepth = depth[i];
      depth[i] = 0.0024 + 0.00043 * paste + 0.00026 * fines + 0.00018 * drag + 0.00023 * sand
        + wear * (0.0046 - 0.0031 * gritTop + 0.0008 * sand) + voidDepth;
      data[base + 4 * i + 2] = 135 - 10 * paste + 5 * fines + 4 * sand + 1.8 * drag
        + wear * (42 * gritTop - 22 + 12 * sand) - Math.min(32, 3450 * voidDepth);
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

// Water tracks, curing colour, roughness and fine fractures. Let a
// trickle drift sideways with the surface and dry out over its run.
// The banks of the wet track collect lighter mineral deposits.
export function weatherMap() {
  const paint = pigment().image;
  const n = paint.width, noise = field(572), rand = random(6829);
  const data = new Uint8ClampedArray(8 * n * n);
  data.set(paint.data!, 4 * n * n);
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
  return tile(new THREE.DataArrayTexture(new Uint8Array(data.buffer), n, n, 2));
}

// The bed projects out of the wall. Store its outward slope, the
// sun-catching parts of the leaves, and its elevation above the stone.
export const BED_WIDTH = 3.2, BED_HEIGHT = 0.104;

function fillMoss(data: Uint8ClampedArray, n: number) {
  const rand = random(1342), noise = field(1839);
  const height = new Float32Array(n * n), tips = new Float32Array(n * n);
  const at = (x: number, y: number) => (x & (n - 1)) + n * (y & (n - 1));

  // Low overlapping cushions grow in colonies, with smaller lobes
  // around the sides. The smoothly rounded crowns meet in deep channels.
  function cushion(x: number, y: number, r: number, h: number) {
    const angle = rand() * Math.PI, c = Math.cos(angle), s = Math.sin(angle);
    const stretch = 1 + 0.75 * rand();
    for (let j = Math.floor(y - r); j <= y + r; j++) {
      for (let i = Math.floor(x - r); i <= x + r; i++) {
        const a = (i - x) * c + (j - y) * s, b = ((j - y) * c - (i - x) * s) * stretch;
        const d = 1 - (a * a + b * b) / (r * r);
        if (d <= 0) continue;
        const k = at(i, j);
        height[k] = Math.max(height[k], h * smooth(clamp(d * 1.18)) ** 0.54);
      }
    }
  }
  for (let i = 0; i < 105; i++) {
    const x = rand() * n, y = rand() * n, r = 24 + 64 * rand();
    const h = 0.016 + r * 0.00062 + 0.011 * rand();
    cushion(x, y, r, h);
    for (let j = 0; j < 12; j++) {
      const a = rand() * Math.PI * 2, d = (0.64 + 0.89 * rand()) * r;
      const scale = 0.23 + rand() * 0.51;
      cushion(x + d * Math.cos(a), y + d * Math.sin(a), r * scale, h * (scale + 0.12));
    }
  }
  const mounds = height.slice();
  for (let i = 0; i < height.length; i++) {
    const x = i % n, y = Math.floor(i / n), u = x / n, v = y / n;
    const nap = noise(u, v, 64);
    const dx = 6 * noise(u, v, 16) + 2 * noise(u, v, 32) + nap;
    const dy = 6 * noise(v, u, 16) + 2 * noise(v, u, 32) - nap;
    height[i] = 0.012 + mounds[at(Math.round(x + dx), Math.round(y + dy))] + 0.003 * nap;
  }

  // A loaded, slightly bent stroke with a split tip. Carry its pigment
  // and raised edge together through the same mip chain as the cushion.
  function dab(x: number, y: number, angle: number, length: number, width: number, value: number) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const endX = x + c * length, endY = y + s * length;
    const bend = rand() - 0.5, split = 0.55 * rand() - 0.25;
    const pad = width * 1.5;
    const x0 = Math.floor(Math.min(x, endX) - pad), x1 = Math.ceil(Math.max(x, endX) + pad);
    const y0 = Math.floor(Math.min(y, endY) - pad), y1 = Math.ceil(Math.max(y, endY) + pad);
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const t = ((i - x) * c + (j - y) * s) / length;
      if (t <= 0 || t >= 1) continue;
      const arc = 4 * t * (1 - t);
      const side = ((i - x) * s - (j - y) * c) / width - bend * arc;
      const edge = Math.min(1, arc * 1.47) * (1 - 0.38 * t) - Math.abs(side);
      if (edge <= 0) continue;
      const lift = clamp((t - 0.52) * 3) * clamp(1 - 6 * Math.abs(side - split));
      const ink = value * clamp(edge * width) * (0.52 + 0.55 * t - 0.7 * lift);
      const index = at(i, j);
      tips[index] = Math.max(tips[index], ink);
    }
  }

  // Find the shoulder of each tuft from its height field. Fan a handful
  // of marks across it, leaving the broad centres and valleys quiet.
  for (let i = 0; i < 2450; i++) {
    const x = Math.floor(rand() * n), y = Math.floor(rand() * n);
    const dx = mounds[at(x + 10, y)] - mounds[at(x - 10, y)];
    const dy = mounds[at(x, y + 10)] - mounds[at(x, y - 10)];
    if (dx * dx + dy * dy < 0.0001) continue;
    const angle = Math.atan2(dy, dx) + 0.78 + (rand() - 0.5) * 0.64;
    const count = 3 + Math.floor(3 * rand()), size = 16 + 26 * rand();
    const colour = 0.57 + 0.64 * rand();
    for (let j = 0; j < count; j++) {
      const spread = j - (count - 1) * 0.5, offset = spread * size * 0.14;
      const length = size * (0.63 + 0.6 * rand());
      dab(x - offset * Math.sin(angle), y + offset * Math.cos(angle),
        angle + 0.22 * spread, length, length * (0.085 + 0.09 * rand()), colour);
    }
  }
  for (let i = 0; i < height.length; i++) {
    height[i] += 0.0065 * tips[i];
    data[4 * i + 2] = 30 + 220 * tips[i];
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
