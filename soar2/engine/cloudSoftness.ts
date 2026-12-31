import type { CloudField } from '../../soar/src/cloudvol';
import { BALL_STRIDE } from '../../soar/src/cloudBake';
import { SEA_RELIEF } from '../../soar/src/puffs';
import { SEA_BASE } from '../../soar/src/world';

// The distance field drops the identity of each overlapping puff. Keep
// the softness and height above the base of the closest puff together.
// Trilinear sampling blends both across a join in a single lookup.
export function puffSoftness(field: Pick<CloudField, 'puffs' | 'balls' | 'puffMin' | 'puffMax'>) {
  const { balls, puffMin, puffMax } = field;
  const size = field.puffs.image;
  // Match the distance field's y, x, z memory order.
  const width = Math.ceil(size.width / 2), height = Math.ceil(size.height / 2), depth = Math.ceil(size.depth / 2);
  const dy = (puffMax.y - puffMin.y) / width, dx = (puffMax.x - puffMin.x) / height, dz = (puffMax.z - puffMin.z) / depth;
  // RG8. Red is brush softness, green is clearance above the parent
  // bank’s floor. Leave the deck firm and clear of the upper cutoff.
  const count = width * height * depth;
  const data = new Uint8Array(2 * count);
  for (let i = 1; i < data.length; i += 2) data[i] = 255;
  const nearest = new Int16Array(count).fill(-32768);
  // Include the neighbouring cells that can filter into the silhouette.
  const reach = Math.hypot(dx, dy, dz) * 0.6;
  const b = balls.data;
  for (let i = 0; i < balls.radius.length; i++) {
    const at = i * BALL_STRIDE;
    // ballData assigns zero softness to the entire low deck. Above
    // it, even a fully firm puff must be able to displace a wisp.
    if (b[at + 9] <= SEA_BASE + SEA_RELIEF) continue;
    // puffsOf stores the centre at floor + 0.33 h and half-height
    // 0.67 h. All the children of a rising head share this base.
    const floor = b[at + 9] - b[at + 13] * (0.33 / 0.67);
    const zero = 128 + (puffMin.y + 0.5 * dy - floor) * 0.72;
    const soft = Math.round(255 * b[at + 11]);
    const x = (b[at] - puffMin.x) / dx - 0.5, y = (b[at + 1] - puffMin.y) / dy - 0.5;
    const z = (b[at + 2] - puffMin.z) / dz - 0.5;
    const rx = b[at + 4], ry = b[at + 5], rz = b[at + 6];
    const ex = (rx + reach) / dx, ey = (ry + reach) / dy, ez = (rz + reach) / dz;
    const radius = Math.min(rx, ry, rz);
    for (let k = Math.max(0, Math.ceil(z - ez)); k <= z + ez && k < depth; k++) {
      const z2 = ((k - z) * dz / rz) ** 2;
      for (let j = Math.max(0, Math.ceil(x - ex)); j <= x + ex && j < height; j++) {
        const horiz = z2 + ((j - x) * dx / rx) ** 2;
        const column = (k * height + j) * width;
        for (let l = Math.max(0, Math.ceil(y - ey)); l <= y + ey && l < width; l++) {
          // Same signed distance as bakePuffs, in tenths of a metre.
          const d = Math.round(10 * radius * (1 - Math.sqrt(horiz + ((l - y) * dy / ry) ** 2)));
          const index = column + l;
          if (d > nearest[index]) {
            nearest[index] = d;
            data[2 * index] = soft;
            data[2 * index + 1] = Math.max(0, Math.min(255, Math.round(zero + l * dy * 0.72)));
          }
        }
      }
    }
  }
  return { data, width, height, depth };
}
