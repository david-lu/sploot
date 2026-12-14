import { SEA_BASE, SEA_SIZE, random, type Cloud } from './world';

/** A whole ellipsoid, shared by the visible cloud, fog and shadows. */
export interface Puff { x: number; y: number; z: number; rx: number; ry: number; rz: number }

/** A camera-facing card for the same cloud, with its lighting centre and half extents. */
export interface Card {
  x: number; y: number; z: number; w: number; h: number; flip: number; base: number;
  cx: number; cy: number; cz: number; ex: number; ey: number; ez: number;
}

/** Which cloud each puff belongs to, and the form it's shaded by (centre and extent, six numbers per cloud). */
export interface PuffMeta { cloud: number[]; form: number[] }

/**
 * Build the silhouette at three scales. A long low base carries overlapping
 * shoulders and an off-centre crown. Smaller folds grow out of those volumes.
 * All three scales share one lighting form and feed the same shadow field.
 */
export function puffsOf(clouds: readonly Cloud[], seed = 11, cards?: Card[], meta?: PuffMeta): Puff[] {
  const out: Puff[] = [];
  const rnd = random(seed);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  for (const [ci, b] of clouds.entries()) {
    const [x, floor, z] = b.min;
    const a = (b.max[0] - x) * 0.5, h = b.max[1] - floor, c = (b.max[2] - z) * 0.5;
    const cx = x + a, cz = z + c, long = Math.max(a, c);
    const sea = b.shape === 'sea', streak = b.shape === 'streak';
    const solid = b.shape === 'bed' || b.shape === 'ball';
    const cy = floor + h * 0.33, ey = h * 0.67;
    const flip = rnd() < 0.5 ? -1 : 1;
    meta?.form.push(cx, cy, cz, a, ey, c);
    cards?.push({ x: cx, y: floor + 0.5 * h, z: cz, w: long * 1.25, h: h * 0.65, flip, base: floor, cx, cy, cz, ex: a, ey, ez: c });
    const add = (p: Puff) => {
      out.push(p);
      meta?.cloud.push(ci);
      return p;
    };
    // The overlapping bed is submerged below the visible banks.
    if (solid) {
      add({ x: cx, y: floor + h / 2, z: cz, rx: a, ry: h / 2, rz: c });
      continue;
    }

    // Work along the long axis (u) and across it (v), in half widths. Reverse
    // the build-up of cumulus, but keep the high streaks trailing downwind.
    const sign = streak ? 1 : flip;
    const mass = (u: number, y: number, v: number, ru: number, ry: number, rv: number) =>
      add({
        x: cx + a * (a >= c ? sign * u : v), y: floor + h * y, z: cz + c * (a >= c ? v : sign * u),
        rx: a * (a >= c ? ru : rv), ry: h * ry, rz: c * (a >= c ? rv : ru),
      });

    // Limit the depth of the folds on tall columns. Let thin high streaks
    // undulate a little more in proportion to their height.
    const depth = Math.min(streak ? 1.4 : 1, 0.72 * long / h, 460 / h);
    const folds = (p: Puff, count: number, kind: 'shoulder' | 'fine' | 'skirt' = 'shoulder') => {
      const fine = kind !== 'shoulder';
      const start = rnd() * Math.PI * 2;
      for (let i = 0; i < count; i++) {
        const angle = start + i * 2.4 + range(-0.35, 0.35);
        const dx = Math.cos(angle), dz = Math.sin(angle);
        const up = range(fine ? -0.34 : -0.14, 0.98), side = Math.sqrt(1 - up * up);
        // Let the smaller scallops push out further, leaving an irregular
        // fringe of little sunlit lobes around each broad shoulder.
        const reach = fine ? range(0.89, 0.99) : range(0.79, 0.95);
        const k = fine ? range(0.22, 0.46) : range(0.26, 0.49);
        // The inward folds of the skirt would be buried in the core.
        // Give them room below it as overlapping, unevenly spaced billows.
        if (kind === 'skirt' && dx * (p.x - cx) / a + dz * (p.z - cz) / c < -0.32) {
          const inset = 0.26 + 0.12 * up;
          add({
            x: cx + 0.76 * (p.x - cx) + inset * a * dx,
            y: floor + 0.08 * h,
            z: cz + 0.76 * (p.z - cz) + inset * c * dz,
            rx: 0.72 * k * a, ry: h * (0.08 + depth * (0.88 * k - 0.1)), rz: 0.78 * k * c,
          });
          continue;
        }
        // Keep the outside scallops anchored in their parent. On the rim
        // they curl down around its edge, leaving the same outline from above.
        const lift = kind === 'skirt' ? -Math.abs(up) : up;
        const rx = k * p.rx, ry = k * Math.min(p.ry, Math.max(p.rx, p.rz)), rz = k * p.rz;
        const q = add({
          x: p.x + dx * side * reach * p.rx,
          y: p.y + lift * reach * p.ry,
          z: p.z + dz * side * reach * p.rz,
          rx, ry, rz,
        });
        if (!fine && Math.min(rx, rz) > 32) folds(q, 3 + Math.floor(rnd() * 3), 'fine');
      }
    };

    // Keep the core tucked inside the lower billows, even at their thin ends.
    mass(0, sea ? 0.14 : 0.19, 0, 0.8, 0.22, 0.76);
    if (sea && h < long * 0.68) {
      // In the troughs, sweep a low crest across the bank. Offset the
      // overlapping rolls sideways as they taper off into the next bank.
      const skew = range(-0.48, 0.48), peak = range(-0.42, 0.42);
      // Grow from the middle so the ends overlap an existing roll.
      for (const u of [-0.2, 0.2, -0.6, 0.6]) {
        const v = skew * u + range(-0.14, 0.14);
        const rise = range(0.37, 0.48) * (1 - 0.46 * Math.abs(u - peak));
        const roll = mass(u, rise - 0.05, v, range(0.28, 0.46), rise + 0.05, range(0.36, 0.66));
        folds(roll, 5, 'fine');
      }
      continue;
    }
    for (let i = 0; i < 8; i++) {
      const t = (i + rnd()) * Math.PI / 4;
      const p = mass(0.68 * Math.cos(t), range(0.09, 0.2), 0.64 * Math.sin(t),
        range(0.24, 0.39), range(0.11, 0.22), range(0.22, 0.42));
      const drop = range(-0.04, 0.16) * depth;
      if (sea) continue;
      // Vary the lower edge while keeping the top of each rim puff in place.
      p.y -= drop * h * 0.5;
      p.ry += drop * h * 0.5;
      folds(p, 5, 'skirt');
    }

    // Let the downwind end trail off in overlapping, low billows.
    // Break up the long edges even when the bank is viewed from above.
    if (!sea) {
      const reach = streak ? 0.54 : range(0.37, 0.54);
      for (let i = 0; i < 4; i++) {
        const v = (i - 1.5) * 0.23 + range(-0.08, 0.08);
        const u = range(0.46, 0.59), y = range(0.085, 0.19);
        const ru = reach * range(0.76, 1.1), ry = range(0.07, 0.15), rv = range(0.18, 0.32);
        folds(mass(u, y, v, ru, ry, rv), 7, 'fine');
        // Peel a thin streamer off one side of the skirt. Curl its tip
        // back in toward the bank as the wind flattens it.
        if ((streak || reach > 0.47) && i === (flip > 0 ? 0 : 3)) {
          mass(u + 0.76 * ru, y, v * 1.16, 0.66 * ru, 0.57 * ry, 0.76 * rv);
          mass(u + 1.22 * ru, y + 0.14 * ry, v, 0.46 * ru, 0.32 * ry, 0.47 * rv);
        }
      }
    }
    const peak = range(-0.44, -0.04), across = range(-0.28, 0.28);
    if (streak) {
      // Thin sheets shear off the crown, sweeping back into the low edge.
      folds(mass(peak, 0.39, across, 0.35, 0.45, 0.55), 13);
      for (let i = 0; i < 5; i++) {
        const u = range(-0.36, 0.43), rise = range(0.19, 0.37) * (1 - 0.45 * u);
        const p = mass(u, rise, range(-0.4, 0.4), range(0.26, 0.53), rise, range(0.23, 0.44));
        folds(p, 8, 'fine');
      }
      continue;
    }

    // Broad at the bottom, with a higher head on one side. On a tall cloud
    // the head leans out over the rising column and catches the sun separately.
    const tall = h > long * 0.93;
    const body = mass(peak * 0.7, tall ? 0.32 : 0.39, across, range(0.29, 0.47), tall ? 0.35 : 0.46, range(0.51, 0.69));
    folds(body, sea ? 9 : 15);
    if (tall) {
      // Some banks fork into twin peaks with a saddle catching shade
      // between them. Others carry a single head over a lower shoulder.
      const split = sea && rnd() < 0.45;
      folds(mass(peak, 0.66, across + range(-0.15, 0.15), range(0.32, 0.45), 0.27, range(0.41, 0.62)), 16);
      if (split) {
        folds(mass(peak + 0.53, range(0.54, 0.65), across, range(0.33, 0.4), 0.31, 0.42), 12);
      } else {
        folds(mass(peak + 0.32, 0.44, across * 0.65, range(0.28, 0.4), 0.31, 0.42), 12);
      }
    }

    // Staggered shoulders step down into the base. Adjacent banks in the
    // sea already overlap on every side, so they need fewer small folds.
    const n = sea ? 3 : 7;
    const turn = range(0, Math.PI * 2);
    for (let j = 0; j < n; j++) {
      const angle = turn + (j + range(-0.25, 0.25)) * Math.PI * 2 / n;
      const u = Math.cos(angle) * range(0.38, 0.62), v = Math.sin(angle) * range(0.38, 0.66);
      const rise = range(0.15, 0.4) * (1 - 0.45 * Math.abs(peak - u));
      const p = mass(u, rise, v, range(0.25, 0.4), rise * 1.07, range(0.28, 0.49));
      folds(p, sea ? 5 : 9);
    }
  }
  return out;
}

/** Height range in metres above the banks' base, encoded in a single byte. */
export const SEA_RELIEF = 480;

/** Project just the low banks from above. A puff straddling a tile edge also paints the opposite edge. */
export function bakeSea(clouds: readonly Cloud[], puffs: readonly Puff[], meta: PuffMeta, size: number) {
  if (!clouds.some(c => c.shape === 'sea')) return null;
  const data = new Uint8Array(size * size);
  const scale = size / SEA_SIZE;
  for (let i = 0; i < puffs.length; i++) {
    if (clouds[meta.cloud[i]].shape !== 'sea') continue;
    const p = puffs[i], rx = p.rx * scale, rz = p.rz * scale;
    const cx = p.x * scale + (size - 1) / 2, cz = p.z * scale + (size - 1) / 2;
    for (let z = Math.ceil(cz - rz); z <= cz + rz; z++) {
      const row = ((z + size) % size) * size;
      const h = 1 - ((z - cz) / rz) ** 2;
      for (let x = Math.ceil(cx - rx); x <= cx + rx; x++) {
        const y2 = h - ((x - cx) / rx) ** 2;
        if (y2 <= 0) continue;
        const top = p.y + p.ry * Math.sqrt(y2) - SEA_BASE;
        const at = row + (x + size) % size;
        data[at] = Math.max(data[at], Math.min(255, Math.round(top * 255 / SEA_RELIEF)));
      }
    }
  }
  return data;
}

/** How much the union's smoothed where puffs meet (in the field's units, of 255). */
const SMOOTH = 18;

/** The baked field: a 3D texture's data (y fastest, then x, then z), its size, and the box it covers. */
export interface PuffField { data: Uint8Array; nx: number; ny: number; nz: number; min: [number, number, number]; max: [number, number, number]; band: number }

/**
 * The puffs baked into a distance field at about `voxel` metres: 0.5 on the surface of their union, falling to 0
 * outside it and rising to 1 inside it over `band` (two voxels) either way.
 */
export function bakePuffs(puffs: readonly Puff[], voxel = 22, maxDims: [number, number, number] = [480, 224, 480]): PuffField {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of puffs) {
    min[0] = Math.min(min[0], p.x - p.rx); max[0] = Math.max(max[0], p.x + p.rx);
    min[1] = Math.min(min[1], p.y - p.ry); max[1] = Math.max(max[1], p.y + p.ry);
    min[2] = Math.min(min[2], p.z - p.rz); max[2] = Math.max(max[2], p.z + p.rz);
  }
  const pad = voxel * 4;
  for (let i = 0; i < 3; i++) { min[i] -= pad; max[i] += pad; }
  const nx = Math.min(maxDims[0], Math.ceil((max[0] - min[0]) / voxel));
  const ny = Math.min(maxDims[1], Math.ceil((max[1] - min[1]) / voxel));
  const nz = Math.min(maxDims[2], Math.ceil((max[2] - min[2]) / voxel));
  const vx = (max[0] - min[0]) / nx, vy = (max[1] - min[1]) / ny, vz = (max[2] - min[2]) / nz;
  const band = 2 * Math.max(vx, vy, vz);
  const data = new Uint8Array(nx * ny * nz);
  const k255 = 255 / (2 * band);
  for (const p of puffs) {
    const ex = p.rx + band, ey = p.ry + band, ez = p.rz + band, rm = Math.min(p.rx, p.ry, p.rz);
    const i0 = Math.max(0, Math.floor((p.x - ex - min[0]) / vx - 0.5)), i1 = Math.min(nx - 1, Math.ceil((p.x + ex - min[0]) / vx - 0.5));
    const k0 = Math.max(0, Math.floor((p.z - ez - min[2]) / vz - 0.5)), k1 = Math.min(nz - 1, Math.ceil((p.z + ez - min[2]) / vz - 0.5));
    const j0 = Math.max(0, Math.floor((p.y - ey - min[1]) / vy - 0.5)), j1 = Math.min(ny - 1, Math.ceil((p.y + ey - min[1]) / vy - 0.5));
    if (j1 < j0) continue;
    for (let k = k0; k <= k1; k++) {
      const z = min[2] + (k + 0.5) * vz, qz = (z - p.z) / p.rz;
      for (let i = i0; i <= i1; i++) {
        const x = min[0] + (i + 0.5) * vx, qx = (x - p.x) / p.rx;
        const h2 = qx * qx + qz * qz;
        // (Columns wholly outside its band: nothing.)
        if (h2 > (1 + band / rm) * (1 + band / rm)) continue;
        const col = (k * nx + i) * ny;
        for (let j = j0; j <= j1; j++) {
          const y = min[1] + (j + 0.5) * vy, qy = (y - p.y) / p.ry;
          // Approximate signed distance near the ellipsoid's surface.
          const sd = (Math.sqrt(h2 + qy * qy) - 1) * rm;
          const v = 127.5 - sd * k255;
          if (v <= 0) continue;
          // (A smooth union, a little: the creases where lobes meet softened, not gone, as the blend's are.)
          const o = col + j, old = data[o], nv = v >= 255 ? 255 : v;
          const hh = Math.max(0, Math.min(1, 0.5 + (nv - old) / (2 * SMOOTH)));
          const u = old + (nv - old) * hh + SMOOTH * hh * (1 - hh);
          if (u > old) data[o] = u >= 255 ? 255 : u | 0;
        }
      }
    }
  }
  return { data, nx, ny, nz, min, max, band };
}
