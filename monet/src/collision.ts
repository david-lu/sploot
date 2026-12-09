import type { SplatData, Vec3 } from 'sploot';

/**
 * World collision from the splats themselves, for walking around a scene
 * (see physics.ts): the way splat-transform builds SuperSplat's walk
 * collision, on the CPU in a worker. Every splat's density (opacity times
 * its Gaussian falloff, at the point of each voxel nearest the splat) is
 * summed into a voxel grid, and a voxel whose opacity (1 - e^-density)
 * reaches `threshold` is solid. The grid is built a region of 32³ voxels at
 * a time, so memory stays small, and kept as the solid 4×4×4 blocks, each a
 * 64-bit mask, in a hash. What's walked on isn't the voxels' boxes but a
 * smooth surface through them (see CollisionGrid.field): ramps for their
 * stairs, rounded edges, and floors where the ground is in their voxels.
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
  /** Make the smooth surface's mesh too, for the debug view (`faces`; it takes about a third as long again). */
  mesh?: boolean;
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
  /** Time to build, in ms (in the worker), and of that, making the surface's mesh (`faces`). */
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
  /** Quads in the smooth surface's mesh (what `showCollision` draws). */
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
  /** Whether `faces` was made (see CollisionOptions.mesh). */
  meshed: boolean;
  /**
   * The smooth surface (see CollisionGrid.field) as quads, four words each,
   * for the debug view: the voxel edge it crosses, from voxel x | y << 16,
   * z | axis << 16 | out << 18 (out: 1 if that lower voxel's the solid one,
   * so the surface faces along +axis); then the vertices in the four cells round
   * the edge (a step back along the next axis and the one after: -,-; 0,-;
   * 0,0; -,0), each 12 bits (4 per axis, 0-15 of the cell from a voxel's
   * centre to the next), two to a word.
   */
  faces: Uint32Array;
  stats: CollisionStats;
}

/**
 * The median splat's largest axis, from up to 50,000 of those `use` marks
 * (null if none): the voxels are three times it. With `core`, only the
 * splats in it count: those past it, far off, are bigger, and would make the
 * scene's own collision coarser. (Self-contained: it goes to the worker with
 * the voxelizer.)
 */
export function splatSize(positions: Float32Array, scales: Float32Array, use: Uint8Array, count: number,
  core: { center: [number, number, number]; radius: number } | null = null): number | null {
  let n = 0;
  for (let i = 0; i < count; i++) if (use[i]) n++;
  const stride = Math.max(1, Math.floor(n / 50000));
  const sizes: number[] = [];
  for (let i = 0, k = 0; i < count; i++) {
    if (!use[i]) continue;
    if (k++ % stride) continue;
    if (core && (positions[i * 3] - core.center[0]) ** 2 + (positions[i * 3 + 1] - core.center[1]) ** 2
      + (positions[i * 3 + 2] - core.center[2]) ** 2 > core.radius ** 2) continue;
    sizes.push(Math.max(scales[i * 3], scales[i * 3 + 1], scales[i * 3 + 2]));
  }
  sizes.sort((x, y) => x - y);
  return sizes.length ? sizes[sizes.length >> 1] : null;
}

/**
 * The voxelizer, self-contained but for splatSize (it's run as a worker from their source).
 * `use[i]` = 1 for the splats to build from.
 */
function voxelize(positions: Float32Array, scales: Float32Array, rotations: Float32Array, colors: Uint8Array,
  use: Uint8Array, count: number, voxelOpt: number, threshold: number,
  core: { center: [number, number, number]; radius: number } | null = null, up: [number, number, number] | null = null, mesh = false): Voxels {
  const t0 = performance.now();
  // Bounds: 0.1% to 99.9% of the splats' centres per axis (a stray splat
  // far out would make the grid huge); splats outside are left out.
  let n = 0;
  for (let i = 0; i < count; i++) if (use[i]) n++;
  const stride = Math.max(1, Math.floor(n / 50000));
  const sample: number[][] = [[], [], []];
  for (let i = 0, k = 0; i < count; i++) {
    if (!use[i]) continue;
    if (k++ % stride) continue;
    for (let a = 0; a < 3; a++) sample[a].push(positions[i * 3 + a]);
  }
  const lo3 = [0, 0, 0], hi3 = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const s = sample[a].sort((x, y) => x - y);
    lo3[a] = s[Math.floor(s.length * 0.001)] ?? 0;
    hi3[a] = s[Math.min(s.length - 1, Math.ceil(s.length * 0.999))] ?? 0;
  }
  const extent = Math.max(hi3[0] - lo3[0], hi3[1] - lo3[1], hi3[2] - lo3[2], 1e-6);
  let v = voxelOpt > 0 ? voxelOpt : 3 * (splatSize(positions, scales, use, count, core) ?? extent / 1000);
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
        let f = Math.min(Math.max((lnSolid - lnOver) / Math.max(Math.log(dens[k]) - lnOver, 1e-6), 0), 1);
        // A floor with nothing solid under it (ground a voxel thick: a layer
        // of big flat splats, a lip): the smooth field has it only blended
        // with the empty voxels over and under it, so it reaches the surface
        // (see floorValue) only if the surface is no lower than a third of
        // the way down it. Else the field passes it by, and the ground's
        // full of holes to anything that looks for it (the floor under the
        // body, the camera's boom).
        if (dens[k - upStep] < solidD) f = Math.min(f, 1 / 3);
        btop[nb * 64 + b] = Math.round(f * 255);
      }
      bx[nb] = (ox + qx) >> 2; by[nb] = (oy + qy) >> 2; bz[nb] = (oz + qz) >> 2;
      blo[nb] = mlo >>> 0; bhi[nb] = mhi >>> 0;
      nb++;
    }
  }

  // The blocks by where they are, for finding pieces and the surface.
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

  // The smooth surface the collision is (see CollisionGrid.field), for the
  // debug view, by surface nets: a vertex in each cell (between voxel
  // centres) the surface passes through, at the middle of where it crosses
  // the cell's edges, and a quad of the four cells round each edge it
  // crosses (between a voxel in the solid and its neighbour out of it).
  // (The field's value of a voxel, and its floors': CollisionGrid.value and
  // floorValue, which this can't share.)
  const ISO = 0.5;
  const values = new Float32Array(nb * 64);
  for (let b = 0; b < nb; b++) for (let bit = 0; bit < 64; bit++) {
    if (!bitOn(b, bit)) continue;
    const t = btop[b * 64 + bit], f = 1 - t / 255;
    values[b * 64 + bit] = !t ? 1 : f >= 0.5 ? 0.5 / (1.5 - f) : 1 - 0.5 / (f + 0.5);
  }
  // (The last block looked up, kept: most lookups are in the same one.)
  let lastKey = -1, lastBlock = -1;
  const valueAt = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0) return 0;
    const cx = x >> 2, cy = y >> 2, cz = z >> 2, key = cx + BK * (cy + BK * cz);
    if (key !== lastKey) { lastKey = key; lastBlock = blockAt(cx, cy, cz); }
    return lastBlock < 0 ? 0 : values[lastBlock * 64 + (x & 3) + 4 * (y & 3) + 16 * (z & 3)];
  };
  const cv = new Float64Array(8);
  // A cell's vertex (the cell from voxel x, y, z's centre), each axis 0-15
  // of the cell, packed in 12 bits (kept: a cell is in up to 12 quads).
  const cellVerts = new Map<number, number>();
  const cellVertex = (x: number, y: number, z: number) => {
    const key = x + 65536 * (y + 65536 * z);
    const had = cellVerts.get(key);
    if (had !== undefined) return had;
    const out = cellVertexOf(x, y, z);
    cellVerts.set(key, out);
    return out;
  };
  const cellVertexOf = (x: number, y: number, z: number) => {
    for (let k = 0; k < 8; k++) cv[k] = valueAt(x + (k & 1), y + ((k >> 1) & 1), z + (k >> 2));
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let k = 0; k < 8; k++) for (let a = 0; a < 3; a++) {
      const bitA = 1 << a;
      if (k & bitA) continue;
      const j = k | bitA, ik = cv[k] >= ISO, ij = cv[j] >= ISO;
      if (ik === ij) continue;
      const t = (ISO - cv[k]) / (cv[j] - cv[k]);
      sx += a === 0 ? t : k & 1; sy += a === 1 ? t : (k >> 1) & 1; sz += a === 2 ? t : k >> 2;
      n++;
    }
    if (!n) return 7 | (7 << 4) | (7 << 8);
    return Math.round((sx / n) * 15) | (Math.round((sy / n) * 15) << 4) | (Math.round((sz / n) * 15) << 8);
  };
  let fcap = 1024, nf = 0;
  let faces = new Uint32Array(fcap * 4);
  const cell = [0, 0, 0];
  for (let b = 0; mesh && b < nb; b++) {
    for (let bit = 0; bit < 64; bit++) {
      if (!bitOn(b, bit)) continue;
      const x = bx[b] * 4 + (bit & 3), y = by[b] * 4 + ((bit >> 2) & 3), z = bz[b] * 4 + (bit >> 4);
      if (valueAt(x, y, z) < ISO) continue;
      for (let f = 0; f < 6; f++) {
        const ax = f >> 1, pos = f & 1;
        const qx = x + D[f][0], qy = y + D[f][1], qz = z + D[f][2];
        if (valueAt(qx, qy, qz) >= ISO) continue;
        // The edge from the lower of the two voxels' centres, along ax; the
        // cells round it, a step back or not along the other two axes, in turn.
        const base = pos ? [x, y, z] : [qx, qy, qz];
        if (base[0] < 1 || base[1] < 1 || base[2] < 1) continue;
        const ab = (ax + 1) % 3, ac = (ax + 2) % 3;
        const vs = [0, 0, 0, 0];
        const ring = [[-1, -1], [0, -1], [0, 0], [-1, 0]];
        for (let j = 0; j < 4; j++) {
          cell[0] = base[0]; cell[1] = base[1]; cell[2] = base[2];
          cell[ab] += ring[j][0]; cell[ac] += ring[j][1];
          vs[j] = cellVertex(cell[0], cell[1], cell[2]);
        }
        if (nf === fcap) { fcap *= 2; const t = new Uint32Array(fcap * 4); t.set(faces); faces = t; }
        faces[nf * 4] = (base[0] | (base[1] << 16)) >>> 0;
        faces[nf * 4 + 1] = (base[2] | (ax << 16) | (pos << 18)) >>> 0;
        faces[nf * 4 + 2] = (vs[0] | (vs[1] << 12)) >>> 0;
        faces[nf * 4 + 3] = (vs[2] | (vs[3] << 12)) >>> 0;
        nf++;
      }
    }
  }
  return {
    voxel: v, origin, dims,
    bx: bx.slice(0, nb), by: by.slice(0, nb), bz: bz.slice(0, nb), lo: blo.slice(0, nb), hi: bhi.slice(0, nb),
    top: btop.slice(0, nb * 64), upAxis: ua, upSign: us, meshed: mesh,
    faces: faces.slice(0, nf * 4),
    stats: { ms: performance.now() - t0, msFaces: performance.now() - tFaces - msPieces, msPieces, dropped, voxel: v, solid, blocks: nb, faces: nf, splats },
  };
}

/** The solid voxels, for queries (see physics.ts) and the debug view. */
export class CollisionGrid {
  readonly voxel: number;
  readonly origin: Vec3;
  readonly dims: [number, number, number];
  readonly faces: Uint32Array;
  /** Whether `faces` was made (see CollisionOptions.mesh). */
  readonly meshed: boolean;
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
    this.meshed = r.meshed;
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
   * Voxel (x, y, z)'s value in the smooth field (see field): 1 solid, 0
   * empty. A floor's is set so that, blended with the solid one under it or
   * the empty one over it, the surface falls where the ground is in it (see
   * floorDepth), as the voxels have it.
   */
  private value(x: number, y: number, z: number): number {
    const i = this.index(x, y, z);
    if (i < 0) return 0;
    const t = this.top[i];
    return t ? floorValue(1 - t / 255) : 1;
  }

  /** The values of the 8 voxels round the cell from voxel (x, y, z)'s centre to (x+1, y+1, z+1)'s, into `out` (bit 0 x, 1 y, 2 z). */
  private corners(x: number, y: number, z: number, out: Float64Array) {
    for (let k = 0; k < 8; k++) out[k] = this.value(x + (k & 1), y + ((k >> 1) & 1), z + (k >> 2));
    return out;
  }
  private cv = new Float64Array(8);

  /**
   * The smooth field the collision is (0-1): the voxels' values (see
   * value) blended between their centres (trilinear), its surface where it's
   * ISO. So a flat floor is where the ground is, a wall is on its voxels'
   * faces, but a staircase of voxels is a ramp, a box's edges and corners
   * are rounded, and a lone voxel is a rounded nub. With `grad`, its
   * gradient there (per world unit: into the solid) too.
   */
  field(p: Vec3, grad?: Vec3): number {
    const v = this.voxel, o = this.origin;
    const gx = (p[0] - o[0]) / v - 0.5, gy = (p[1] - o[1]) / v - 0.5, gz = (p[2] - o[2]) / v - 0.5;
    const x = Math.floor(gx), y = Math.floor(gy), z = Math.floor(gz);
    return trilinear(this.corners(x, y, z, this.cv), gx - x, gy - y, gz - z, v, grad);
  }

  /** Whether `p` is inside the smooth surface (see field), where raycast won't start from. */
  inSmoothSolid(p: Vec3): boolean {
    return this.field(p) >= ISO;
  }

  /**
   * How far along `dir` (a unit vector) from `p` the smooth surface is (see
   * field), up to `max`; null if none, or if p is in the solid. Marched a
   * quarter of a voxel at a time (the smallest thing, a lone voxel, is one
   * across), then found to a few thousandths of one. Only where the ray's in
   * the grid's box (a voxel round it, where the smooth solid can reach):
   * there's nothing outside it, however far `max` is (a scene's bounds, with
   * splats far out, can be millions of voxels across).
   */
  raycast(p: Vec3, dir: Vec3, max: number): number | null {
    if (this.field(p) >= ISO) return null;
    const v = this.voxel, o = this.origin;
    let from = 0;
    for (let a = 0; a < 3; a++) {
      const lo = o[a] - v, hi = o[a] + (this.dims[a] + 1) * v;
      if (Math.abs(dir[a]) < 1e-12) {
        if (p[a] < lo || p[a] > hi) return null;
        continue;
      }
      let t0 = (lo - p[a]) / dir[a], t1 = (hi - p[a]) / dir[a];
      if (t0 > t1) [t0, t1] = [t1, t0];
      from = Math.max(from, t0);
      max = Math.min(max, t1);
    }
    if (from >= max) return null;
    const at = this.rayPoint;
    const f = (t: number) => {
      at[0] = p[0] + dir[0] * t; at[1] = p[1] + dir[1] * t; at[2] = p[2] + dir[2] * t;
      return this.field(at);
    };
    const step = v / 4;
    for (let t0 = from; t0 < max;) {
      const t1 = Math.min(t0 + step, max);
      if (f(t1) >= ISO) {
        let a = t0, b = t1;
        for (let k = 0; k < 8; k++) {
          const m = (a + b) / 2;
          if (f(m) >= ISO) b = m; else a = m;
        }
        return (a + b) / 2;
      }
      t0 = t1;
    }
    return null;
  }
  private rayPoint: Vec3 = [0, 0, 0];

  /**
   * Whether a sphere reaches into the smooth solid (see field). With `push`,
   * also adds into it the way out, weighted by how deep it is: per cell
   * (between voxel centres) it reaches, out from where the cell's solid is,
   * through the field's surface there, as the plane it has at the cell's
   * point nearest the centre. So a slope or a rounded edge pushes along its
   * own slant, not straight out of a voxel's face.
   */
  sphere(c: Vec3, r: number, push?: Vec3): boolean {
    const v = this.voxel, o = this.origin;
    // The voxels round the cells it reaches, and their values.
    const lo = [0, 1, 2].map((a) => Math.floor((c[a] - r - o[a]) / v - 0.5));
    const hi = [0, 1, 2].map((a) => Math.floor((c[a] + r - o[a]) / v - 0.5));
    const nx = hi[0] - lo[0] + 2, ny = hi[1] - lo[1] + 2, nz = hi[2] - lo[2] + 2;
    if (this.around.length < nx * ny * nz) this.around = new Float64Array(nx * ny * nz * 2);
    const vals = this.around;
    let any = false;
    for (let z = 0, k = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, k++) {
      vals[k] = this.value(lo[0] + x, lo[1] + y, lo[2] + z);
      if (vals[k] > 0) any = true;
    }
    if (!any) return false;
    const cv = this.cv, g: Vec3 = [0, 0, 0];
    let hit = false;
    for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      let mx = 0, mn = 1;
      for (let k = 0; k < 8; k++) {
        const val = vals[x + (k & 1) + nx * (y + ((k >> 1) & 1) + ny * (z + (k >> 2)))];
        cv[k] = val;
        if (val > mx) mx = val;
        if (val < mn) mn = val;
      }
      if (mx < ISO) continue;
      // The cell's point nearest the centre.
      const b0x = o[0] + (lo[0] + x + 0.5) * v, b0y = o[1] + (lo[1] + y + 0.5) * v, b0z = o[2] + (lo[2] + z + 0.5) * v;
      const qx = Math.min(Math.max(c[0], b0x), b0x + v), qy = Math.min(Math.max(c[1], b0y), b0y + v), qz = Math.min(Math.max(c[2], b0z), b0z + v);
      const dx = c[0] - qx, dy = c[1] - qy, dz = c[2] - qz;
      const dbox = Math.hypot(dx, dy, dz);
      if (dbox > r) continue;
      let d = dbox, nxv = 0, nyv = 0, nzv = 0, haveN = false;
      if (mn < ISO) {
        // Part solid: how far the centre is past the surface, on the open side.
        const f = trilinear(cv, (qx - b0x) / v, (qy - b0y) / v, (qz - b0z) / v, v, g);
        const gl = Math.hypot(g[0], g[1], g[2]);
        if (gl < 1e-12) continue;
        const dp = (ISO - (f + g[0] * dx + g[1] * dy + g[2] * dz)) / gl;
        if (dp > r) continue;
        if (dp > d || dbox < 1e-9) {
          if (dp > d) d = dp;
          nxv = -g[0] / gl; nyv = -g[1] / gl; nzv = -g[2] / gl; haveN = true;
        }
      }
      if (!push) return true;
      hit = true;
      if (!haveN) {
        if (dbox > 1e-9) { nxv = dx / dbox; nyv = dy / dbox; nzv = dz / dbox; }
        else {
          // In a solid cell: out from its middle.
          const mx2 = c[0] - (b0x + v / 2), my2 = c[1] - (b0y + v / 2), mz2 = c[2] - (b0z + v / 2);
          const ml = Math.hypot(mx2, my2, mz2) || 1;
          nxv = mx2 / ml; nyv = my2 / ml; nzv = mz2 / ml;
        }
      }
      const w = r - Math.max(d, 0);
      push[0] += nxv * w; push[1] += nyv * w; push[2] += nzv * w;
    }
    return hit;
  }
  private around = new Float64Array(512);
}

/** The smooth field's level at the surface (see CollisionGrid.field). */
const ISO = 0.5;

/**
 * A floor voxel's value in the smooth field, from how much of it is under
 * the ground's surface (`f`, 0-1): blended with the solid voxel under it
 * (1) or the empty one over it (0), the field crosses ISO exactly there.
 * (Its twin is in voxelize, which can't share it.)
 */
function floorValue(f: number) {
  return f >= 0.5 ? 0.5 / (1.5 - f) : 1 - 0.5 / (f + 0.5);
}

/**
 * Trilinear interpolation of a cell's 8 corner values (bit 0 x, 1 y, 2 z)
 * at (fx, fy, fz) in it (0-1); with `grad`, the gradient too, per world
 * unit for a cell `size` across.
 */
function trilinear(c: Float64Array, fx: number, fy: number, fz: number, size: number, grad?: Vec3) {
  const a00 = c[0] + (c[1] - c[0]) * fx, a10 = c[2] + (c[3] - c[2]) * fx;
  const a01 = c[4] + (c[5] - c[4]) * fx, a11 = c[6] + (c[7] - c[6]) * fx;
  const b0 = a00 + (a10 - a00) * fy, b1 = a01 + (a11 - a01) * fy;
  if (grad) {
    const gy = 1 - fy, gz = 1 - fz;
    grad[0] = ((c[1] - c[0]) * gy * gz + (c[3] - c[2]) * fy * gz + (c[5] - c[4]) * gy * fz + (c[7] - c[6]) * fy * fz) / size;
    grad[1] = ((a10 - a00) * gz + (a11 - a01) * fz) / size;
    grad[2] = (b1 - b0) / size;
  }
  return b0 + (b1 - b0) * fz;
}

/**
 * Build the collision grid from a scene's splats (all of them, or those
 * `use` marks), in a Web Worker (on the main thread if there are none).
 */
export async function buildCollision(data: SplatData, use: Uint8Array | null = null, opts: CollisionOptions = {}): Promise<CollisionGrid> {
  const u = use ?? new Uint8Array(data.count).fill(1);
  const voxel = opts.voxel ?? 0, threshold = opts.threshold ?? 0.35;
  if (typeof Worker === 'undefined') {
    return new CollisionGrid(voxelize(data.positions, data.scales, data.rotations, data.colors, u, data.count, voxel, threshold, opts.core ?? null, opts.up ?? null, !!opts.mesh));
  }
  // (splatSize goes in as the declaration it is, under the name the bundle
  // gave it, as that's the name the voxelizer calls it by.)
  const src = `${splatSize.toString()}
    const voxelize = ${voxelize.toString()};
    self.onmessage = (e) => {
      const d = e.data;
      const r = voxelize(d.positions, d.scales, d.rotations, d.colors, d.use, d.count, d.voxel, d.threshold, d.core, d.up, d.mesh);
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
      worker.postMessage({ positions: data.positions, scales: data.scales, rotations: data.rotations, colors: data.colors, use: u, count: data.count, voxel, threshold, core: opts.core ?? null, up: opts.up ?? null, mesh: !!opts.mesh });
    });
    return new CollisionGrid(r);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}
