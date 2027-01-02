import { MathUtils, Vector3 } from 'three';
import { bakePuffs, bakeSea, puffsOf, SEA_RELIEF, type Card, type Puff, type PuffMeta } from './puffs';
import { SEA_BASE, type Cloud } from './world';

export const CX = 256, CY = 112, CZ = 256, SEA_RESOLUTION = 1024;

/** CPU-only. Startup and the generator must produce the same volumes,
 * draw lists and horizon for a given layout. */
export function bakeClouds(boxes: readonly Cloud[], compact = false) {
  const cards: Card[] = [], meta: PuffMeta = { cloud: [], form: [] };
  const list = puffsOf(boxes, 11, cards, meta, true);
  return {
    // Generated layouts give the first bank a stable seed. Authored
    // skies without individual seeds share a fixed brush origin.
    paintSeed: boxes[0]?.seed ?? 107,
    cover: coverage(boxes), cards, sea: bakeSea(boxes, list, meta, SEA_RESOLUTION),
    // Keep all visible puffs. Limit the fog and shadow volume to 9 MiB on mobile.
    field: compact ? bakePuffs(list, 32, [256, 144, 256]) : bakePuffs(list), balls: ballData(list, meta),
  };
}
export type CloudBake = ReturnType<typeof bakeClouds>;

// Four RGBA texels per puff. The field is immutable, so the two draws
// share one copy and only their ordered instance indices need streaming.
export const BALLS_PER_ROW = 512, BALL_STRIDE = 16;
export interface Balls { data: Float32Array; radius: Float32Array; start: Int32Array; count: Int32Array; at: Float32Array }
function ballData(puffs: readonly Puff[], meta: PuffMeta): Balls {
  const n = puffs.length, R = new Float32Array(n);
  for (let i = 0; i < n; i++) R[i] = Math.max(puffs[i].rx, puffs[i].ry, puffs[i].rz);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => meta.cloud[a] - meta.cloud[b] || R[b] - R[a]);
  const rows = Math.max(1, Math.ceil(n / BALLS_PER_ROW));
  const data = new Float32Array(rows * BALLS_PER_ROW * BALL_STRIDE), radius = new Float32Array(n);
  const start: number[] = [], count: number[] = [], at: number[] = [];
  let last = -1, lo = [0, 0, 0], hi = [0, 0, 0];
  const close = () => {
    if (!start.length) return;
    const c = start.length - 1, cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = (lo[2] + hi[2]) / 2;
    at[c * 4] = cx; at[c * 4 + 1] = cy; at[c * 4 + 2] = cz; at[c * 4 + 3] = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  };
  order.forEach((i, k) => {
    const p = puffs[i], c = meta.cloud[i], o = k * BALL_STRIDE, r = R[i];
    if (c !== last) { close(); last = c; start.push(k); count.push(0); lo = [1e9, 1e9, 1e9]; hi = [-1e9, -1e9, -1e9]; }
    count[count.length - 1]++;
    // (As far as its roughening can push it out.)
    const e = r * 1.5;
    lo[0] = Math.min(lo[0], p.x - e); lo[1] = Math.min(lo[1], p.y - e); lo[2] = Math.min(lo[2], p.z - e);
    hi[0] = Math.max(hi[0], p.x + e); hi[1] = Math.max(hi[1], p.y + e); hi[2] = Math.max(hi[2], p.z + e);
    data[o] = p.x; data[o + 1] = p.y; data[o + 2] = p.z;
    data[o + 3] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    data[o + 4] = p.rx; data[o + 5] = p.ry; data[o + 6] = p.rz;
    for (let j = 0; j < 3; j++) {
      data[o + 8 + j] = meta.form[c * 6 + j];
      data[o + 12 + j] = meta.form[c * 6 + 3 + j];
    }
    // This part of rim displacement depends only on the bank and puff.
    // Pack it beside the radii so the depth pass skips both form texels.
    const deck = SEA_BASE + SEA_RELIEF;
    data[o + 7] = MathUtils.smoothstep(data[o + 9], deck, deck + 100)
      * (1 - MathUtils.smoothstep(r / Math.max(data[o + 12], data[o + 14]), 0.65, 1));
    // How soft the puff is, from a firm rising billow at 0 to a wisp about
    // to evaporate at 1. Small, low and outlying puffs are softer. Each
    // cloud has an age and each puff its own offset, so no two match. The
    // low deck is seen from above and stays firm.
    const small = 1 - MathUtils.smoothstep(r / Math.max(data[o + 12], data[o + 13], data[o + 14]), 0.12, 0.45);
    const low = MathUtils.clamp((data[o + 9] - p.y) / data[o + 13], 0, 1);
    const out = Math.min(1, Math.hypot((p.x - data[o + 8]) / data[o + 12], (p.z - data[o + 10]) / data[o + 14]));
    const age = Math.abs(Math.sin(c * 78.233 + 1.7) * 43758.5453) % 1;
    const own = Math.abs(data[o + 3]);
    // The same current that bunches the folds gives them a firmer edge.
    // Keep a little variation between neighbours, even in the strongest lift.
    const bias = p.activity === undefined ? 0 : 0.52 * (0.34 - p.activity);
    data[o + 11] = MathUtils.clamp(bias + 0.05 + 0.3 * age + 0.3 * small + 0.2 * low + 0.1 * out + 0.4 * (own - 0.5), 0, 1)
      * MathUtils.smoothstep(data[o + 9], deck, deck + 100);
    radius[k] = r;
  });
  close();
  return { data, radius, start: Int32Array.from(start), count: Int32Array.from(count), at: Float32Array.from(at) };
}

/**
 * Approximate the banks with soft half ellipsoids. The high streaks and
 * submerged bed taper both above and below their centre.
 */
function coverage(boxes: readonly Cloud[]) {
  const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
  const shapes = boxes.map((b) => {
    const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1], d = b.max[2] - b.min[2];
    const rounded = b.shape === 'streak' || b.shape === 'bed' || b.shape === 'ball';
    const s = { cx: (b.min[0] + b.max[0]) / 2, cz: (b.min[2] + b.max[2]) / 2, rx: w * 0.6, rz: d * 0.6, base: b.min[1], tall: h, rounded };
    min.min(new Vector3(s.cx - s.rx, s.base - h * 0.3, s.cz - s.rz));
    max.max(new Vector3(s.cx + s.rx, s.base + h * 1.1, s.cz + s.rz));
    return s;
  });
  min.subScalar(120);
  max.addScalar(120);
  const size = max.clone().sub(min);
  const vox = new Vector3(size.x / CX, size.y / CY, size.z / CZ);
  const data = new Uint8Array(CX * CY * CZ);
  for (const s of shapes) {
    const i0 = Math.max(0, Math.floor((s.cx - s.rx - min.x) / vox.x)), i1 = Math.min(CX - 1, Math.ceil((s.cx + s.rx - min.x) / vox.x));
    const k0 = Math.max(0, Math.floor((s.cz - s.rz - min.z) / vox.z)), k1 = Math.min(CZ - 1, Math.ceil((s.cz + s.rz - min.z) / vox.z));
    const j0 = Math.max(0, Math.floor((s.base - s.tall * 0.3 - min.y) / vox.y)), j1 = Math.min(CY - 1, Math.ceil((s.base + s.tall * 1.1 - min.y) / vox.y));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = min.x + (i + 0.5) * vox.x, y = min.y + (j + 0.5) * vox.y, z = min.z + (k + 0.5) * vox.z;
      const rho2 = ((x - s.cx) / s.rx) ** 2 + ((z - s.cz) / s.rz) ** 2;
      const yy = (y - s.base) / s.tall;
      const q = s.rounded ? rho2 + ((yy - 0.5) / 0.6) ** 2 : rho2 + (yy < 0 ? (yy / 0.25) ** 2 : yy * yy);
      const c = 1 - MathUtils.smoothstep(q, 0.3, 1.0);
      if (c <= 0) continue;
      const o = (k * CY + j) * CX + i, v = Math.round(c * 255);
      if (v > data[o]) data[o] = v;
    }
  }
  return { data, min: min.toArray(), max: max.toArray() };
}
