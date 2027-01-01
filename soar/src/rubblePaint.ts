import { rng } from './kitBlocks';
import { mossDabs } from './moss';

let tile: ReturnType<typeof makeTile> | undefined;
export function rubbleTile() {
  return tile ??= makeTile();
}

export function rubbleUV(u: number, v: number, scale = 3.65): [number, number] {
  return [(u - 0.21 * v) / scale, (0.21 * u + v) / scale];
}

/** Sample texel centres as the repeat sampler does, including across seams.
 * Positive values lift loose aggregate. The rim stays on the supporting slab. */
export function gravelHeight(x: number, z: number) {
  const { heights, size } = rubbleTile(), mask = size - 1;
  const [u, v] = rubbleUV(x, z);
  const s = u * size - 0.5, t = v * size - 0.5, i = Math.floor(s), j = Math.floor(t);
  const row = (y: number) => {
    const offset = (y & mask) * size;
    const a = heights[2 * (offset + (i & mask))], b = heights[2 * (offset + ((i + 1) & mask))];
    return a + (b - a) * (s - i);
  };
  const a = row(j);
  return (a + (row(j + 1) - a) * (t - j) - 128) / 128;
}

/** Paint the small scales of a collapse once. The two spare channels of
 * the existing stipple map carry loose aggregate and split concrete.
 * They share the building sampler and its full chain of mip levels. */
function makeTile() {
  const { size, data: moss } = mossDabs();
  const out = new Uint8ClampedArray(size * size * 4), mask = size - 1;
  const heights = new Uint8ClampedArray(size * size * 2).fill(128);
  const r = rng(43782);
  const at = (x: number, y: number) => ((x & mask) + (y & mask) * size) * 4;
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = moss[i * 2];
    out[i * 4 + 1] = moss[i * 2 + 1];
    out[i * 4 + 2] = 69 + 42 * r();
    out[i * 4 + 3] = 127 + 24 * r();
  }

  // Overlap scalene chips like palette-knife marks, from the dust up to
  // the blocky flakes. A dark footprint, two broken planes and a chipped
  // lip give each pebble depth even when its whole face is a few pixels.
  function stones(count: number, radius: number, channel: number, strength: number) {
    for (let i = 0; i < count; i++) {
      const x = r() * size, y = r() * size, turn = r() * Math.PI;
      const w = Math.max(0.8, radius * (0.28 + r() * 0.72)), h = w * (0.29 + 0.65 * r());
      const c = Math.cos(turn), s = Math.sin(turn);
      const a = 0.83 + r() * 0.5, b = 0.7 + r() * 0.74, k = r() * 0.9 - 0.45;
      const value = 65 + r() * 139, split = r() * 0.86 - 0.43;
      const reach = Math.ceil(w * 1.45);
      for (let j = -reach; j <= reach; j++) for (let l = -reach; l <= reach; l++) {
        const u = (l * c + j * s) / w, v = (j * c - l * s) / h;
        const d = Math.max(Math.abs(u + 0.15 * v), Math.abs(v + 0.17 * u),
          Math.abs(u * 0.84 + v) / a, Math.abs(u - v * 0.68) / b);
        if (d > 1.29) continue;
        const p = at(x + l + size, y + j + size) + channel;
        const rim = d + (r() - 0.5) * 0.12;
        const plane = v < k * u + split ? 16 : -13;
        const bevel = rim > 0.76 ? (j + l * 0.42 < 0 ? 21 : -22) : 0;
        const paint = rim > 1 ? 23 : value + plane + bevel + 20 * (r() - 0.5);
        const opacity = strength * Math.min(1, (1.29 - d) * 4);
        out[p] += opacity * (paint - out[p]);
        // Height comes from the cut of each stone, independent of pigment.
        const q = (p >> 2) * 2 + channel - 2;
        const crown = Math.max(0, Math.min(1, (1 - rim) * 2.1));
        const height = 112 + Math.min(124, 23 + 7 * w) * crown;
        heights[q] += opacity * (height - heights[q]);
      }
    }
  }
  stones(28000, 3.9, 2, 0.88);
  stones(2900, 12, 2, 0.96);
  stones(220, 24, 2, 0.94);
  stones(6900, 3.1, 2, 0.72);
  stones(17000, 4.8, 3, 0.27);
  stones(640, 12, 3, 0.21);

  // Irregular fissures taper and fork. Wrap every brush mark across
  // the texture seam, including the pale flaked side of each crack.
  function fissure(x: number, y: number, angle: number, span: number, thickness: number) {
    let dir = angle;
    for (let j = 0; j < span; j++) {
      if (j % 8 === 0) dir = angle + (r() - 0.5) * 1.36;
      const w = thickness * (1 - j / span) * (0.6 + r() * 0.66);
      if (thickness > 1.25 && r() < 0.035) fissure(x, y, dir + (r() > 0.5 ? 1 : -1), span * 0.32, w * 0.54);
      const reach = Math.ceil(w + 1.2);
      for (let v = -reach; v <= reach; v++) for (let u = -reach; u <= reach; u++) {
        const d = u * u + v * v;
        const p = at(x + u + size, y + v + size) + 3;
        const q = (p >> 2) * 2 + 1;
        if (d <= w * w) {
          out[p] = 26 + r() * 32;
          heights[q] = Math.min(heights[q], 90 - 60 * Math.min(1, w - Math.sqrt(d)));
        } else if (d < (w + 1.2) ** 2 && v + u < 0 && out[p] > 86) {
          out[p] = 175 + 39 * r();
          heights[q] = 149;
        }
      }
      x += Math.cos(dir) + (r() - 0.5) * 0.74;
      y += Math.sin(dir) + (r() - 0.5) * 0.74;
    }
  }
  for (let i = 0; i < 27; i++) fissure(r() * size, r() * size, r() * Math.PI * 2, 39 + r() * 142, 0.9 + 1.68 * r());
  // Slopes stay linear through mip filtering. RG is loose aggregate, BA
  // is split concrete. Average a narrow and a broad central difference.
  const slopes = new Uint8ClampedArray(out.length);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const p = at(x, y);
    for (let c = 0; c < 2; c++) {
      const h = (u: number, v: number) => heights[(at(u, v) >> 1) + c];
      slopes[p + 2 * c] = 128 + 0.7 * (h(x + 1, y) - h(x - 1, y)) + 0.3 * (h(x + 2, y) - h(x - 2, y));
      slopes[p + 2 * c + 1] = 128 + 0.7 * (h(x, y + 1) - h(x, y - 1)) + 0.3 * (h(x, y + 2) - h(x, y - 2));
    }
  }
  return { size, colour: new Uint8Array(out.buffer), heights, slopes: new Uint8Array(slopes.buffer) };
}
