import type { SplatData, Vec3 } from 'sploot';

/**
 * World collision from the splats themselves, for walking around a scene
 * (see physics.ts): the way splat-transform builds SuperSplat's walk
 * collision, on the CPU in a worker. Every splat's density (opacity times
 * its Gaussian falloff, at the point of each voxel nearest the splat) is
 * summed into a voxel grid, and a voxel whose opacity (1 - e^-density)
 * reaches `threshold` is solid. The grid is built a region of 32³ voxels at
 * a time, so memory stays small, and kept as the solid 4×4×4 blocks, each a
 * 64-bit mask, in a hash.
 */
export interface CollisionOptions {
  /**
   * Voxel size in world units. By default three times the median splat's
   * largest axis (about SuperSplat's 5 cm in a scene in metres), made
   * coarser if the scene would need more than 16384 voxels along an axis.
   */
  voxel?: number;
  /** Opacity, 0-1, a voxel needs to be solid (default 0.35). Lower fills more. */
  threshold?: number;
  /**
   * Keep only the pieces (solid voxels joined face to face) that reach into
   * this sphere, the scene's core: what's past it counts only joined to the
   * scene (the ground running out to the hills), not floating free (clouds).
   */
  core?: { center: [number, number, number]; radius: number };
  /**
   * The scene's up: the floors' surfaces are found inside the voxels along
   * the axis nearest it (see CollisionGrid.raycast). Default +y.
   */
  up?: [number, number, number];
  /** Stops the build (its worker is ended, and the promise rejects with an AbortError). */
  signal?: AbortSignal;
}

/** How the viewer builds a scene's collision (see `MonetViewer.setCollision`). */
export interface CollisionSettings {
  /** Opacity, 0-1, a voxel needs to be solid (default 0.35): lower turns fainter splats (haze, thin leaves) solid too. */
  threshold: number;
  /**
   * How far out the collision reaches, × the radius of the scene's core
   * (default 2): splats that cleanup put in the far background (past the
   * core) count up to this far from its centre. 1 leaves the background out.
   * A scene that brings its own environment has no far background: all of
   * it counts, whatever this is.
   */
  reach: number;
}

export const defaultCollision: CollisionSettings = { threshold: 0.35, reach: 2 };

export interface CollisionStats {
  /** Time to build, in ms (in the worker), and of that, finding the faces. */
  ms: number;
  msFaces: number;
  /** Time spent finding small pieces, and the solid voxels they held (dropped). */
  msPieces: number;
  dropped: number;
  /** Voxel size, world units. */
  voxel: number;
  /** Solid voxels, and the 4×4×4 blocks that hold them. */
  solid: number;
  blocks: number;
  /** Voxel faces between solid and empty (what `showCollision` draws). */
  faces: number;
  /** Splats it was built from. */
  splats: number;
}

/** What the worker sends back. */
interface Voxels {
  voxel: number;
  origin: [number, number, number];
  dims: [number, number, number];
  /** Per solid block: x, y, z in blocks, and its mask (bit lx + 4 ly + 16 lz), low and high 32 bits. */
  bx: Uint16Array; by: Uint16Array; bz: Uint16Array; lo: Uint32Array; hi: Uint32Array;
  /**
   * Per voxel of each block (64 a block, as the mask's bits): for a solid
   * one with nothing solid over it (a floor), how far under its top the
   * surface is, 0-255 of a voxel (see floorDepth); 0 for the rest.
   */
  top: Uint8Array;
  /** The axis nearest the scene's up (0 x, 1 y, 2 z), and which way along it up is (1 or -1). */
  upAxis: number;
  upSign: number;
  /**
   * Exposed faces, two words each: x | y << 16, z | face << 16 | depth << 24
   * (face: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z; depth: its voxel's `top`,
   * where the floor's surface is under its top).
   */
  faces: Uint32Array;
  stats: CollisionStats;
}

/**
 * The voxelizer, self-contained (it's run as a worker from its source).
 * `use[i]` = 1 for the splats to build from.
 */
function voxelize(positions: Float32Array, scales: Float32Array, rotations: Float32Array, colors: Uint8Array,
  use: Uint8Array, count: number, voxelOpt: number, threshold: number,
  core: { center: [number, number, number]; radius: number } | null = null, up: [number, number, number] | null = null): Voxels {
  const t0 = performance.now();
  // Bounds: 0.1% to 99.9% of the splats' centres per axis (a stray splat
  // far out would make the grid huge); splats outside are left out.
  let n = 0;
  for (let i = 0; i < count; i++) if (use[i]) n++;
  const stride = Math.max(1, Math.floor(n / 50000));
  const sample: number[][] = [[], [], []];
  const sizes: number[] = [];
  // (With `core`, the voxel size is from the splats in it: those past it,
  // far off, are bigger, and would make the scene's own collision coarser.)
  const inCoreSplat = (i: number) => !core || (positions[i * 3] - core.center[0]) ** 2 + (positions[i * 3 + 1] - core.center[1]) ** 2
    + (positions[i * 3 + 2] - core.center[2]) ** 2 <= core.radius ** 2;
  for (let i = 0, k = 0; i < count; i++) {
    if (!use[i]) continue;
    if (k++ % stride) continue;
    for (let a = 0; a < 3; a++) sample[a].push(positions[i * 3 + a]);
    if (inCoreSplat(i)) sizes.push(Math.max(scales[i * 3], scales[i * 3 + 1], scales[i * 3 + 2]));
  }
  const lo3 = [0, 0, 0], hi3 = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const s = sample[a].sort((x, y) => x - y);
    lo3[a] = s[Math.floor(s.length * 0.001)] ?? 0;
    hi3[a] = s[Math.min(s.length - 1, Math.ceil(s.length * 0.999))] ?? 0;
  }
  sizes.sort((x, y) => x - y);
  const extent = Math.max(hi3[0] - lo3[0], hi3[1] - lo3[1], hi3[2] - lo3[2], 1e-6);
  let v = voxelOpt > 0 ? voxelOpt : 3 * (sizes[sizes.length >> 1] ?? extent / 1000);
  v = Math.max(v, extent / 16000, 1e-6);
  // How many voxels a splat's box may hold, at most: a big one is cut down
  // to it (all axes alike), so a flat one (a patch of ground) still reaches
  // far along the ground, and a big round one doesn't take forever.
  const MAX_BOX = 24 ** 3;
  const MAXH = 64;  // voxels either side of its centre a splat reaches, at most
  const margin = 2 * v;
  const origin: [number, number, number] = [lo3[0] - margin, lo3[1] - margin, lo3[2] - margin];
  const R = 32;  // region size, voxels
  // Up: the axis nearest it, and which way along it.
  const upv = up ?? [0, 1, 0];
  const ua = Math.abs(upv[0]) > Math.abs(upv[1]) ? (Math.abs(upv[0]) > Math.abs(upv[2]) ? 0 : 2) : (Math.abs(upv[1]) > Math.abs(upv[2]) ? 1 : 2);
  const us = upv[ua] < 0 ? -1 : 1;
  const RX = Math.ceil((hi3[0] - lo3[0] + 2 * margin) / v / R) || 1;
  const RY = Math.ceil((hi3[1] - lo3[1] + 2 * margin) / v / R) || 1;
  const RZ = Math.ceil((hi3[2] - lo3[2] + 2 * margin) / v / R) || 1;
  const dims: [number, number, number] = [RX * R, RY * R, RZ * R];

  // Per splat: its rotation (local axes as rows) and its box in voxels.
  const rot = new Float64Array(9);
  const setRot = (i: number) => {
    const w = rotations[i * 4], x = rotations[i * 4 + 1], y = rotations[i * 4 + 2], z = rotations[i * 4 + 3];
    rot[0] = 1 - 2 * (y * y + z * z); rot[1] = 2 * (x * y + w * z); rot[2] = 2 * (x * z - w * y);
    rot[3] = 2 * (x * y - w * z); rot[4] = 1 - 2 * (x * x + z * z); rot[5] = 2 * (y * z + w * x);
    rot[6] = 2 * (x * z + w * y); rot[7] = 2 * (y * z - w * x); rot[8] = 1 - 2 * (x * x + y * y);
  };
  const box = new Int32Array(6);
  const half = new Float64Array(3);
  const setBox = (i: number) => {
    const sx = scales[i * 3], sy = scales[i * 3 + 1], sz = scales[i * 3 + 2];
    let vol = 1;
    for (let a = 0; a < 3; a++) {
      half[a] = Math.min(3 * Math.sqrt((rot[a] * sx) ** 2 + (rot[3 + a] * sy) ** 2 + (rot[6 + a] * sz) ** 2) / v, MAXH);
      vol *= 2 * half[a] + 1;
    }
    const k = vol > MAX_BOX ? Math.cbrt(MAX_BOX / vol) : 1;
    for (let a = 0; a < 3; a++) {
      const p = (positions[i * 3 + a] - origin[a]) / v;
      box[a] = Math.max(Math.floor(p - half[a] * k), 0);
      box[3 + a] = Math.min(Math.floor(p + half[a] * k), dims[a] - 1);
    }
    return box[0] <= box[3] && box[1] <= box[4] && box[2] <= box[5];
  };
  const inside = (i: number) => {
    for (let a = 0; a < 3; a++) {
      const p = positions[i * 3 + a];
      if (!(p >= lo3[a] && p <= hi3[a])) return false;
    }
    return true;
  };

  // Bucket the splats by the regions their boxes touch (count, then fill).
  const nRegions = RX * RY * RZ;
  const start = new Int32Array(nRegions + 1);
  // (Each region also sums the layer of voxels either side of it along the
  // up, to find where the floors' surfaces are: so a splat goes with every
  // region whose box, a voxel taller along it, it touches.)
  const widen = () => {
    box[ua] = Math.max(box[ua] - 1, 0);
    box[3 + ua] = Math.min(box[3 + ua] + 1, dims[ua] - 1);
  };
  for (let i = 0; i < count; i++) {
    if (!use[i] || !inside(i)) continue;
    setRot(i);
    if (!setBox(i)) continue;
    widen();
    for (let rz = box[2] >> 5; rz <= box[5] >> 5; rz++) for (let ry = box[1] >> 5; ry <= box[4] >> 5; ry++)
      for (let rx = box[0] >> 5; rx <= box[3] >> 5; rx++) start[rx + RX * (ry + RY * rz) + 1]++;
  }
  for (let r = 0; r < nRegions; r++) start[r + 1] += start[r];
  const items = new Int32Array(start[nRegions]);
  const fill = start.slice(0, nRegions);
  let splats = 0;
  for (let i = 0; i < count; i++) {
    if (!use[i] || !inside(i)) continue;
    setRot(i);
    if (!setBox(i)) continue;
    widen();
    splats++;
    for (let rz = box[2] >> 5; rz <= box[5] >> 5; rz++) for (let ry = box[1] >> 5; ry <= box[4] >> 5; ry++)
      for (let rx = box[0] >> 5; rx <= box[3] >> 5; rx++) items[fill[rx + RX * (ry + RY * rz)]++] = i;
  }

  // Region by region: sum the densities, then keep the solid blocks.
  const solidD = -Math.log(1 - Math.min(Math.max(threshold, 0.001), 0.999));
  // (A voxel wider each way, for the layers either side along the up.)
  const R2 = R + 2;
  const dens = new Float32Array(R2 * R2 * R2);
  const apron = [0, 0, 0];
  apron[ua] = 1;
  // Where a voxel's density is 0, every splat is past where its Gaussian is
  // cut off (3 sigmas): its density is under this, not nothing.
  const cut = Math.exp(-4.5);
  const lnSolid = Math.log(solidD);
  let cap = 1024, nb = 0;
  let bx = new Uint16Array(cap), by = new Uint16Array(cap), bz = new Uint16Array(cap), blo = new Uint32Array(cap), bhi = new Uint32Array(cap);
  let btop = new Uint8Array(cap * 64);
  let solid = 0;
  for (let rz = 0; rz < RZ; rz++) for (let ry = 0; ry < RY; ry++) for (let rx = 0; rx < RX; rx++) {
    const r = rx + RX * (ry + RY * rz);
    if (start[r] === start[r + 1]) continue;
    dens.fill(0);
    const ox = rx * R, oy = ry * R, oz = rz * R;
    for (let k = start[r]; k < start[r + 1]; k++) {
      const i = items[k];
      setRot(i);
      setBox(i);
      const a = colors[i * 4 + 3] / 255;
      const px = (positions[i * 3] - origin[0]) / v, py = (positions[i * 3 + 1] - origin[1]) / v, pz = (positions[i * 3 + 2] - origin[2]) / v;
      const isx = v / Math.max(scales[i * 3], 1e-9), isy = v / Math.max(scales[i * 3 + 1], 1e-9), isz = v / Math.max(scales[i * 3 + 2], 1e-9);
      const x0 = Math.max(box[0], ox - apron[0]), x1 = Math.min(box[3], ox + R - 1 + apron[0]);
      const y0 = Math.max(box[1], oy - apron[1]), y1 = Math.min(box[4], oy + R - 1 + apron[1]);
      const z0 = Math.max(box[2], oz - apron[2]), z1 = Math.min(box[5], oz + R - 1 + apron[2]);
      for (let iz = z0; iz <= z1; iz++) {
        const dz = Math.min(Math.max(pz, iz), iz + 1) - pz;
        for (let iy = y0; iy <= y1; iy++) {
          const dy = Math.min(Math.max(py, iy), iy + 1) - py;
          const row = ((iz - oz + 1) * R2 + (iy - oy + 1)) * R2 - ox + 1;
          for (let ix = x0; ix <= x1; ix++) {
            // The point of the voxel nearest the splat's centre, in its own axes, in sigmas.
            const dx = Math.min(Math.max(px, ix), ix + 1) - px;
            const lx = (rot[0] * dx + rot[1] * dy + rot[2] * dz) * isx;
            const ly = (rot[3] * dx + rot[4] * dy + rot[5] * dz) * isy;
            const lz = (rot[6] * dx + rot[7] * dy + rot[8] * dz) * isz;
            const m = lx * lx + ly * ly + lz * lz;
            if (m < 9) dens[row + ix] += a * Math.exp(-0.5 * m);
          }
        }
      }
    }
    // The step from a voxel to the one over it, in `dens`.
    const upStep = us * (ua === 0 ? 1 : ua === 1 ? R2 : R2 * R2);
    for (let qz = 0; qz < R; qz += 4) for (let qy = 0; qy < R; qy += 4) for (let qx = 0; qx < R; qx += 4) {
      let mlo = 0, mhi = 0;
      for (let b = 0; b < 64; b++) {
        const lx = b & 3, ly = (b >> 2) & 3, lz = b >> 4;
        if (dens[((qz + lz + 1) * R2 + qy + ly + 1) * R2 + qx + lx + 1] < solidD) continue;
        if (b < 32) mlo |= 1 << b; else mhi |= 1 << (b - 32);
        solid++;
      }
      if (!mlo && !mhi) continue;
      if (nb === cap) {
        cap *= 2;
        const g16 = (o: Uint16Array) => { const t = new Uint16Array(cap); t.set(o); return t; };
        const g32 = (o: Uint32Array) => { const t = new Uint32Array(cap); t.set(o); return t; };
        bx = g16(bx); by = g16(by); bz = g16(bz); blo = g32(blo); bhi = g32(bhi);
        const t8 = new Uint8Array(cap * 64); t8.set(btop); btop = t8;
      }
      // Each floor's surface, under its top: a voxel's density is that of
      // its nearest point to each splat, so for the ground under it, about
      // the density at its bottom; and the empty one over it, at their
      // shared face. The threshold is crossed between the two, where the
      // ground is seen: found there in log density (the Gaussians' falloff).
      for (let b = 0; b < 64; b++) {
        if (!((b < 32 ? mlo >>> b : mhi >>> (b - 32)) & 1)) continue;
        const k = ((qz + (b >> 4) + 1) * R2 + qy + ((b >> 2) & 3) + 1) * R2 + qx + (b & 3) + 1;
        const over = dens[k + upStep];
        if (over >= solidD) continue;
        const lnOver = Math.log(Math.max(over, cut));
        const f = (lnSolid - lnOver) / Math.max(Math.log(dens[k]) - lnOver, 1e-6);
        btop[nb * 64 + b] = Math.round(Math.min(Math.max(f, 0), 1) * 255);
      }
      bx[nb] = (ox + qx) >> 2; by[nb] = (oy + qy) >> 2; bz[nb] = (oz + qz) >> 2;
      blo[nb] = mlo >>> 0; bhi[nb] = mhi >>> 0;
      nb++;
    }
  }

  // The faces between solid and empty voxels, for the debug view.
  const tFaces = performance.now();
  let hcap = 16;
  while (hcap < nb * 2) hcap *= 2;
  const hmask = hcap - 1;
  const hkey = new Float64Array(hcap).fill(-1), hval = new Int32Array(hcap);
  const BK = 65536;
  const slot = (x: number, y: number, z: number, key: number) => {
    let s = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & hmask;
    while (hkey[s] !== key && hkey[s] !== -1) s = (s + 1) & hmask;
    return s;
  };
  for (let b = 0; b < nb; b++) {
    const key = bx[b] + BK * (by[b] + BK * bz[b]);
    const s = slot(bx[b], by[b], bz[b], key);
    hkey[s] = key; hval[s] = b;
  }
  const solidAt = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0) return false;
    const cx = x >> 2, cy = y >> 2, cz = z >> 2;
    const key = cx + BK * (cy + BK * cz);
    const s = slot(cx, cy, cz, key);
    if (hkey[s] !== key) return false;
    const bit = (x & 3) + 4 * (y & 3) + 16 * (z & 3);
    return bit < 32 ? (blo[hval[s]] >>> bit) & 1 : (bhi[hval[s]] >>> (bit - 32)) & 1;
  };
  const D = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]];
  const bitOn = (b: number, bit: number) => (bit < 32 ? (blo[b] >>> bit) & 1 : (bhi[b] >>> (bit - 32)) & 1) === 1;
  const blockAt = (cx: number, cy: number, cz: number) => {
    if (cx < 0 || cy < 0 || cz < 0) return -1;
    const key = cx + BK * (cy + BK * cz);
    const s = slot(cx, cy, cz, key);
    return hkey[s] === key ? hval[s] : -1;
  };

  // Small pieces: solid voxels joined (face to face) to fewer than MIN_PIECE
  // others are haze or stray splats, not something to bump into: dropped.
  // With `core`, so is any piece that doesn't reach into it (in voxels,
  // from the voxels' corners: near enough).
  const cc = core ? core.center.map((x, a) => (x - origin[a]) / v) : null;
  const cr2 = core ? (core.radius / v) ** 2 : 0;
  const tPieces = performance.now();
  const MIN_PIECE = 24;
  const seenLo = new Uint32Array(nb), seenHi = new Uint32Array(nb);
  const seen = (b: number, bit: number) => (bit < 32 ? (seenLo[b] >>> bit) & 1 : (seenHi[b] >>> (bit - 32)) & 1) === 1;
  const mark = (b: number, bit: number) => { if (bit < 32) seenLo[b] |= 1 << bit; else seenHi[b] |= 1 << (bit - 32); };
  let queue = new Int32Array(1024);
  let dropped = 0;
  for (let b0 = 0; b0 < nb; b0++) for (let bit0 = 0; bit0 < 64; bit0++) {
    if (!bitOn(b0, bit0) || seen(b0, bit0)) continue;
    let head = 0, tail = 0, inCore = !cc;
    queue[tail++] = b0 * 64 + bit0;
    mark(b0, bit0);
    while (head < tail) {
      const id = queue[head++], b = (id / 64) | 0, bit = id & 63;
      const x = bx[b] * 4 + (bit & 3), y = by[b] * 4 + ((bit >> 2) & 3), z = bz[b] * 4 + (bit >> 4);
      if (!inCore && (x - cc![0]) ** 2 + (y - cc![1]) ** 2 + (z - cc![2]) ** 2 <= cr2) inCore = true;
      for (let f = 0; f < 6; f++) {
        const nx = x + D[f][0], ny = y + D[f][1], nz = z + D[f][2];
        const nbk = (nx >> 2) === bx[b] && (ny >> 2) === by[b] && (nz >> 2) === bz[b] ? b : blockAt(nx >> 2, ny >> 2, nz >> 2);
        if (nbk < 0) continue;
        const nbit = (nx & 3) + 4 * (ny & 3) + 16 * (nz & 3);
        if (!bitOn(nbk, nbit) || seen(nbk, nbit)) continue;
        mark(nbk, nbit);
        if (tail === queue.length) { const t = new Int32Array(queue.length * 2); t.set(queue); queue = t; }
        queue[tail++] = nbk * 64 + nbit;
      }
    }
    if (tail >= MIN_PIECE && inCore) continue;
    for (let i = 0; i < tail; i++) {
      const b = (queue[i] / 64) | 0, bit = queue[i] & 63;
      if (bit < 32) blo[b] &= ~(1 << bit); else bhi[b] &= ~(1 << (bit - 32));
    }
    dropped += tail;
  }
  solid -= dropped;
  const msPieces = performance.now() - tPieces;

  let fcap = 1024, nf = 0;
  let faces = new Uint32Array(fcap * 2);
  for (let b = 0; b < nb; b++) {
    for (let bit = 0; bit < 64; bit++) {
      const on = bit < 32 ? (blo[b] >>> bit) & 1 : (bhi[b] >>> (bit - 32)) & 1;
      if (!on) continue;
      const x = bx[b] * 4 + (bit & 3), y = by[b] * 4 + ((bit >> 2) & 3), z = bz[b] * 4 + (bit >> 4);
      for (let f = 0; f < 6; f++) {
        if (solidAt(x + D[f][0], y + D[f][1], z + D[f][2])) continue;
        if (nf === fcap) { fcap *= 2; const t = new Uint32Array(fcap * 2); t.set(faces); faces = t; }
        faces[nf * 2] = (x | (y << 16)) >>> 0;
        faces[nf * 2 + 1] = (z | (f << 16) | (btop[b * 64 + bit] << 24)) >>> 0;
        nf++;
      }
    }
  }
  return {
    voxel: v, origin, dims,
    bx: bx.slice(0, nb), by: by.slice(0, nb), bz: bz.slice(0, nb), lo: blo.slice(0, nb), hi: bhi.slice(0, nb),
    top: btop.slice(0, nb * 64), upAxis: ua, upSign: us,
    faces: faces.slice(0, nf * 2),
    stats: { ms: performance.now() - t0, msFaces: performance.now() - tFaces - msPieces, msPieces, dropped, voxel: v, solid, blocks: nb, faces: nf, splats },
  };
}

/** The solid voxels, for queries (see physics.ts) and the debug view. */
export class CollisionGrid {
  readonly voxel: number;
  readonly origin: Vec3;
  readonly dims: [number, number, number];
  readonly faces: Uint32Array;
  readonly stats: CollisionStats;
  /** The axis nearest the scene's up when it was built (0 x, 1 y, 2 z), and which way along it up is (1 or -1). */
  readonly upAxis: number;
  readonly upSign: number;
  private top: Uint8Array;
  private keys: Float64Array;
  private vals: Int32Array;
  private mask: number;
  private lo: Uint32Array;
  private hi: Uint32Array;

  constructor(r: Voxels) {
    this.voxel = r.voxel;
    this.origin = r.origin;
    this.dims = r.dims;
    this.faces = r.faces;
    this.stats = r.stats;
    this.lo = r.lo;
    this.hi = r.hi;
    this.top = r.top;
    this.upAxis = r.upAxis;
    this.upSign = r.upSign;
    let cap = 16;
    while (cap < r.bx.length * 2) cap *= 2;
    this.mask = cap - 1;
    this.keys = new Float64Array(cap).fill(-1);
    this.vals = new Int32Array(cap);
    for (let b = 0; b < r.bx.length; b++) {
      const s = this.slot(r.bx[b], r.by[b], r.bz[b]);
      this.keys[s] = this.key(r.bx[b], r.by[b], r.bz[b]);
      this.vals[s] = b;
    }
  }

  private key(x: number, y: number, z: number) {
    return x + 65536 * (y + 65536 * z);
  }
  private slot(x: number, y: number, z: number) {
    const key = this.key(x, y, z), keys = this.keys, mask = this.mask;
    let s = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    while (keys[s] !== key && keys[s] !== -1) s = (s + 1) & mask;
    return s;
  }

  /** Voxel (x, y, z) as its block's index × 64 + its bit, if it's solid; else -1. */
  private index(x: number, y: number, z: number): number {
    if (x < 0 || y < 0 || z < 0 || x >= this.dims[0] || y >= this.dims[1] || z >= this.dims[2]) return -1;
    const cx = x >> 2, cy = y >> 2, cz = z >> 2;
    const s = this.slot(cx, cy, cz);
    if (this.keys[s] === -1) return -1;
    const bit = (x & 3) + 4 * (y & 3) + 16 * (z & 3);
    const b = this.vals[s];
    return (bit < 32 ? (this.lo[b] >>> bit) & 1 : (this.hi[b] >>> (bit - 32)) & 1) === 1 ? b * 64 + bit : -1;
  }

  /** Whether voxel (x, y, z) is solid. */
  solid(x: number, y: number, z: number): boolean {
    return this.index(x, y, z) >= 0;
  }

  /**
   * For a solid voxel with nothing solid over it (a floor), how far under
   * its top the ground's surface is, world units (0 to a voxel): where the
   * splats' density crosses the threshold, so where the ground is seen, not
   * rounded up to the voxel's top. 0 for any other.
   */
  floorDepth(x: number, y: number, z: number): number {
    const i = this.index(x, y, z);
    return i < 0 ? 0 : (this.top[i] / 255) * this.voxel;
  }

  /**
   * The ground under `p`: how far under it (world units, along the up's
   * axis) the top of the lowest solid run in the column of voxels from p
   * down `max` is, at the ground's surface in it (see floorDepth). The
   * lowest, as there's nothing under the ground: a branch or a canopy over
   * it isn't it. A run already solid at p is something p's in (a trunk, a
   * cliff), not ground under it. Null if there's none.
   */
  groundBelow(p: Vec3, max: number): number | null {
    const a = this.upAxis, us = this.upSign, v = this.voxel, o = this.origin;
    const c = [0, 1, 2].map((i) => Math.floor((p[i] - o[i]) / v));
    const hp = (us * (p[a] - o[a])) / v;  // p's height, voxels
    let top = -1, inside = false;
    for (let k = 0; k <= Math.ceil(max / v) + 1; k++) {
      const solid = this.solid(c[0], c[1], c[2]);
      if (solid && !inside && k > 0) top = c[a];
      inside = solid;
      c[a] -= us;
    }
    if (top < 0) return null;
    c[a] = top;
    const surface = (us > 0 ? top + 1 : -top) - this.floorDepth(c[0], c[1], c[2]) / v;
    return (hp - surface) * v;
  }

  /** Whether the voxel holding world point p is solid. */
  solidAt(p: Vec3): boolean {
    const v = this.voxel, o = this.origin;
    return this.solid(Math.floor((p[0] - o[0]) / v), Math.floor((p[1] - o[1]) / v), Math.floor((p[2] - o[2]) / v));
  }

  /**
   * How far along `dir` (a unit vector) from `p` the first solid voxel is,
   * up to `max`; null if none, or if p is in one. Coming down onto a floor
   * (into a voxel through its top, along the up's axis), as far as the
   * ground's surface in it (see floorDepth), not its top.
   */
  raycast(p: Vec3, dir: Vec3, max: number): number | null {
    const v = this.voxel, o = this.origin;
    const g = [(p[0] - o[0]) / v, (p[1] - o[1]) / v, (p[2] - o[2]) / v];
    const c = g.map(Math.floor);
    if (this.solid(c[0], c[1], c[2])) return null;
    const step = [0, 0, 0], tMax = [Infinity, Infinity, Infinity], tDelta = [Infinity, Infinity, Infinity];
    for (let a = 0; a < 3; a++) {
      if (dir[a] > 1e-12) { step[a] = 1; tDelta[a] = v / dir[a]; tMax[a] = (c[a] + 1 - g[a]) * tDelta[a]; }
      else if (dir[a] < -1e-12) { step[a] = -1; tDelta[a] = -v / dir[a]; tMax[a] = (g[a] - c[a]) * tDelta[a]; }
    }
    for (;;) {
      const a = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
      const t = tMax[a];
      if (t > max) return null;
      c[a] += step[a];
      tMax[a] += tDelta[a];
      if (c[a] < -1 || c[a] > this.dims[a]) return null;
      if (this.solid(c[0], c[1], c[2])) {
        return a === this.upAxis && step[a] === -this.upSign ? t + this.floorDepth(c[0], c[1], c[2]) / Math.abs(dir[a]) : t;
      }
    }
  }

  /**
   * Whether a sphere overlaps a solid voxel. With `push`, also adds into it
   * the way out (from the solid voxels toward the centre, weighted by how
   * deep each is).
   */
  sphere(c: Vec3, r: number, push?: Vec3): boolean {
    const v = this.voxel, o = this.origin;
    const lo = [0, 1, 2].map((a) => Math.floor((c[a] - r - o[a]) / v));
    const hi = [0, 1, 2].map((a) => Math.floor((c[a] + r - o[a]) / v));
    const r2 = r * r;
    let hit = false;
    for (let z = lo[2]; z <= hi[2]; z++) {
      const z0 = o[2] + z * v;
      const dz = Math.min(Math.max(c[2], z0), z0 + v) - c[2];
      for (let y = lo[1]; y <= hi[1]; y++) {
        const y0 = o[1] + y * v;
        const dy = Math.min(Math.max(c[1], y0), y0 + v) - c[1];
        if (dy * dy + dz * dz > r2) continue;
        for (let x = lo[0]; x <= hi[0]; x++) {
          const x0 = o[0] + x * v;
          const dx = Math.min(Math.max(c[0], x0), x0 + v) - c[0];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r2 || !this.solid(x, y, z)) continue;
          if (!push) return true;
          hit = true;
          const d = Math.sqrt(d2);
          if (d > 1e-9) {
            const w = (r - d) / d;
            push[0] -= dx * w; push[1] -= dy * w; push[2] -= dz * w;
          } else {
            // The centre is in the voxel: out from the voxel's centre.
            push[0] += c[0] - (x0 + v / 2); push[1] += c[1] - (y0 + v / 2); push[2] += c[2] - (z0 + v / 2);
          }
        }
      }
    }
    return hit;
  }
}

/**
 * Build the collision grid from a scene's splats (all of them, or those
 * `use` marks), in a Web Worker (on the main thread if there are none).
 */
export async function buildCollision(data: SplatData, use: Uint8Array | null = null, opts: CollisionOptions = {}): Promise<CollisionGrid> {
  const u = use ?? new Uint8Array(data.count).fill(1);
  const voxel = opts.voxel ?? 0, threshold = opts.threshold ?? 0.35;
  if (typeof Worker === 'undefined') {
    return new CollisionGrid(voxelize(data.positions, data.scales, data.rotations, data.colors, u, data.count, voxel, threshold, opts.core ?? null, opts.up ?? null));
  }
  const src = `const voxelize = ${voxelize.toString()};
    self.onmessage = (e) => {
      const d = e.data;
      const r = voxelize(d.positions, d.scales, d.rotations, d.colors, d.use, d.count, d.voxel, d.threshold, d.core, d.up);
      self.postMessage(r, [r.bx.buffer, r.by.buffer, r.bz.buffer, r.lo.buffer, r.hi.buffer, r.top.buffer, r.faces.buffer]);
    };`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const worker = new Worker(url);
  const signal = opts.signal;
  let onAbort = () => {};
  try {
    const r: Voxels = await new Promise((resolve, reject) => {
      onAbort = () => reject(new DOMException('Collision build stopped', 'AbortError'));
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort);
      worker.onmessage = (e) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(`sploot: collision failed: ${e.message}`));
      worker.postMessage({ positions: data.positions, scales: data.scales, rotations: data.rotations, colors: data.colors, use: u, count: data.count, voxel, threshold, core: opts.core ?? null, up: opts.up ?? null });
    });
    return new CollisionGrid(r);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}
