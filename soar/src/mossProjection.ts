import * as THREE from 'three';
import { random } from './world';
import type { gardenMap } from './garden';

type Garden = ReturnType<typeof gardenMap>;

// Each building model gets five independent projections in one sampler.
// The roof and the four elevations (-X, +X, -Z, +Z) filter separately,
// even when a whole facade fits into a few pixels.
export function mossAtlas({ map, top, height }: Garden, walls: Uint8Array, openings: Uint8Array) {
  const width = map.image.width, stride = width * width * 4;
  const pixels = new Uint8Array(stride * 8);
  pixels.set(map.image.data!);
  // Keep 16-bit heights for contacts on tall instances. Leave the
  // original map alone for the CPU scatter and plant shadows.
  for (let i = 0; i < top.length; i++) {
    const at = i * 4;
    if (pixels[at + 3]) {
      const h = Math.round(65535 * top[i] / height);
      pixels[at + 1] = h >> 8;
      pixels[at + 2] = h & 255;
    }
  }
  pixels.set(walls, stride);
  // The pencil already uses all 16 WebGL samplers. Share the last
  // three layers with the side-light slices at full resolution.
  pixels.set(openings, 5 * stride);
  const atlas = new THREE.DataArrayTexture(pixels, width, width, 8);
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.generateMipmaps = true;
  atlas.needsUpdate = true;
  return atlas;
}

// A prop batch can stand on hundreds of models. Share only their roofs,
// at full resolution. Stack several per layer to fit WebGL's minimum limit.
export function roofContacts(models: THREE.DataArrayTexture[]) {
  const width = models[0].image.width, stride = width * width * 4;
  const rows = Math.ceil(models.length / 256), depth = Math.ceil(models.length / rows);
  const pixels = new Uint8Array(stride * rows * depth);
  models.forEach(({ image }, i) => pixels.set(image.data!.subarray(0, stride), i * stride));
  const atlas = new THREE.DataArrayTexture(pixels, width, width * rows, depth);
  atlas.magFilter = atlas.minFilter = THREE.LinearFilter;
  atlas.needsUpdate = true;
  return atlas;
}

// In each elevation, depth is the distance to the first wall seen from
// outside. Keep the wash near that plane so it cannot paint a room behind it.
export function wallGardens({ map, top, height }: Garden, depths: Float32Array) {
  const n = map.image.width, roof = map.image.data!;
  const data = new Uint8Array(4 * depths.length);
  for (let side = 0; side < 4; side++) {
    const start = side * n * n;
    const rnd = random(137 + side * 7919);
    const ledges: number[] = [];
    // Project overlapping lobes down and across the wall. A short upper
    // shoulder and a longer, drifting skirt give each patch a direction.
    function spill(u: number, y: number, radius: number, drop: number, strength: number) {
      const drift = (rnd() - 0.5) * radius;
      for (let j = Math.max(0, Math.floor(y - drop)); j < Math.min(n, y + 0.32 * drop); j++) {
        const t = (y - j - 0.5) / drop;
        const x = u + drift * t;
        for (let i = Math.max(0, Math.floor(x - radius)); i < Math.min(n, x + radius); i++) {
          const at = start + j * n + i;
          if (!data[4 * at + 3]) continue;
          const d = ((i + 0.5 - x) / radius) ** 2 + (t < 0 ? t / 0.32 : t) ** 2;
          data[4 * at] = Math.max(data[4 * at], Math.round(255 * strength * (1 - d)));
        }
      }
    }
    for (let i = 0; i < n * n; i++) {
      const at = start + i, depth = depths[at];
      if (depth > n * 0.25) continue;
      data[4 * at + 1] = data[4 * at + 2] = Math.round(255 * depth / n);
      data[4 * at + 3] = 255;
      // The wall steps out beneath a window, a terrace or a broken slab.
      if (i >= n * 0.1 * n && i < n * 0.92 * n && depths[at + n] > depth + 1) ledges.push(i);
    }
    // Find the actual broken roof line, including a recessed parapet.
    // Strong beds feed wide runs, the thinner ones just turn over the lip.
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < n / 5; k++) {
        const v = side % 2 ? n - k - 1 : k;
        const at = side < 2 ? v + i * n : i + v * n;
        if (!roof[4 * at + 3]) continue;
        const bed = roof[4 * at] / 255;
        if (bed > 0.36) {
          const y = n * top[at] / height;
          spill(i + 0.5, y, n * (0.04 + 0.081 * bed), n * (0.05 + bed * (0.12 + 0.27 * rnd())), bed);
          i += 1 + Math.floor(rnd() * 4);
        }
        break;
      }
    }
    // Seed a few separate colonies below the roof. Cluster smaller lobes
    // around the same water source and leave dry stretches between them.
    for (let j = 0; j < 8 && ledges.length; j++) {
      const i = ledges[Math.floor(rnd() * ledges.length)];
      const u = i % n + 0.5, y = Math.floor(i / n) + 1;
      const r = n * (0.06 + 0.12 * rnd()), drop = n * (0.08 + 0.16 * rnd());
      spill(u, y, r, drop, 0.78 + 0.22 * rnd());
      spill(u + (rnd() - 0.5) * r * 1.6, y - 0.36 * drop, 0.65 * r, drop, 0.84);
    }
  }
  return data;
}
