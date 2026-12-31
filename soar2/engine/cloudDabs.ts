import { random } from '../../soar/src/world';

// Four short arches recorded through libmypaint with ramon/Clouds (CC0).
// Each dab stores x, rise, radius and opacity in percent. The brush
// opens up with speed and scatters as the pressure comes off. See PAINTING.md.
const arches = [
  [
    [16, 23, 54, 27], [33, 31, 28, 37], [50, 32, 27, 42], [66, 39, 34, 45],
    [83, 45, 28, 44], [99, 37, 40, 40], [115, 21, 67, 33], [132, 17, 45, 21],
  ],
  [
    [16, 23, 33, 22], [31, 15, 34, 30], [47, 5, 27, 34], [62, 14, 43, 36],
    [77, 28, 32, 36], [92, 22, 41, 32], [106, 3, 74, 27], [126, 23, 25, 17],
  ],
  [
    [-16, -15, 21, 13], [29, 30, 54, 18], [36, 37, 30, 20], [58, 27, 41, 21],
    [75, -1, 27, 21], [98, 14, 32, 18], [85, 0, 25, 12],
  ],
  [
    [6, -4, 20, 21], [25, 11, 48, 31], [39, 30, 59, 36], [54, 32, 28, 39],
    [68, 18, 41, 39], [82, 13, 22, 36], [97, 22, 28, 31], [120, 9, 35, 21],
  ],
];

// Wrap every impression through all three faces of the tile. A brush
// moves sideways and up the bank, with a little depth along its path.
// The broad silhouette comes from the original puffs. This smaller
// field only shapes the transition between vapour and clear air.
export function cloudDabs() {
  const size = 64, area = size * size, mask = size - 1;
  const rand = random(31809);
  const field = new Float32Array(size ** 3);
  for (let i = 0; i < 216; ++i) {
    const x = size * rand(), y = size * rand(), z = size * rand();
    const angle = 2 * Math.PI * rand(), c = Math.cos(angle), s = Math.sin(angle);
    const scale = 0.09 + rand() * 0.086;
    const reach = 1.25 + 0.69 * rand(), tilt = 0.85 * (rand() - 0.5);
    const stroke = arches[Math.floor(rand() * arches.length)];
    for (const [u, v, radius, ink] of stroke) {
      const cx = x + scale * (reach * c * u - tilt * s * v);
      const cz = z + scale * (reach * s * u + tilt * c * v);
      const cy = y + scale * v;
      const r = radius * scale;
      const inv = 1 / (r * r);
      const load = Math.sqrt(ink / 43);
      for (let k = Math.ceil(cz - r); k <= cz + r; k++) {
        const z2 = (k - cz) ** 2;
        for (let j = Math.ceil(cy - r); j <= cy + r; j++) {
          const yz = ((j - cy) ** 2 + z2) * inv;
          if (yz >= 1) continue;
          const row = (k & mask) * area + (j & mask) * size;
          for (let l = Math.ceil(cx - r); l <= cx + r; l++) {
            const rr = yz + (l - cx) ** 2 * inv;
            if (rr >= 1) continue;
            const index = row + (l & mask);
            // Round the cap and ease the toe into the next impression.
            const tip = load * (1 - rr) / (1 + 1.42 * rr);
            const old = field[index];
            field[index] = Math.min(1, Math.max(old, tip) + 0.22 * Math.min(old, tip) * (1 - old));
          }
        }
      }
    }
  }

  // Centre differences point away from the wet centre. Keep them
  // beside the density so changing sunlight needs no more probes.
  const data = new Uint8ClampedArray(field.length * 4);
  for (let i = 0; i < field.length; ++i) {
    data[4 * i] = field[i] * 255;
    for (let axis = 0, step = 1; axis < 3; ++axis, step *= size) {
      const coord = (i / step) & mask;
      const next = i + (coord === mask ? -mask : 1) * step;
      const prev = i - (coord === 0 ? -mask : 1) * step;
      data[4 * i + axis + 1] = 128 + 191 * (field[prev] - field[next]);
    }
  }
  return { data: new Uint8Array(data.buffer), size };
}
