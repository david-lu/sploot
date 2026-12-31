import * as THREE from 'three';
import { STROKE_ROWS } from './brushstroke';
import type { gardenMap } from './garden';
import { GARDEN_FROM } from './moss';
import { random } from './world';

export const TUFT_REACH = 5;
export const TUFT_SLACK = 1.25;
const pitch = 0.25;
const radius = Math.ceil((TUFT_REACH + TUFT_SLACK) / pitch);
export const TUFT_LIMIT = (2 * radius + 1) ** 2;

// A small family of pointed strokes with a common lean, plus two
// strays. One triangle per blade. The negative part number identifies
// these low shoots in the regular plant material.
export function tuftGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  const p: number[] = [], ink: number[] = [], uv: number[] = [], axis: number[] = [];
  const rnd = random(39151);
  for (let i = 0; i < 7; i++) {
    const a = 2.4 * i, r = 0.009 + i * 0.009;
    const x = Math.cos(a) * r, z = Math.sin(a) * r * 0.67;
    const b = a + 0.9 * rnd(), dx = -Math.sin(b), dz = Math.cos(b);
    const w = 0.006 + 0.007 * rnd(), h = 0.053 + 0.054 * rnd() - 0.005 * i;
    const row = Math.floor(rnd() * STROKE_ROWS);
    for (const side of [-1, 1, 0]) {
      if (side) p.push(x + side * w * dx, -0.009, z + side * w * dz);
      else p.push(1.48 * x + h * 0.41, h, 1.38 * z);
      axis.push(dx, 0, dz);
      ink.push(-1, row, 0, w);
      uv.push(side ? 0 : 1, side);
    }
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('ink', new THREE.Float32BufferAttribute(ink, 4));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(axis, 3));
  g.computeVertexNormals();
  g.userData.mossTufts = true;
  return g;
}

// Keep a guard ring beyond the fade distance. Only reseed after
// crossing that ring. A roof-local cell keeps its blades and colour
// as it enters the patch from any side, even after a return flight.
export function seedTufts(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4, eye: THREE.Vector3,
                          add: (blade: { root: THREE.Vector4; bloom: THREE.Vector4 }) => void) {
  const { top, height, map } = moss;
  const width = map.image.width, data = map.image.data!;
  const e = matrix.elements;
  const seed = 10891 ^ Math.imul(Math.round(10 * e[12]), 73856093) ^ Math.imul(Math.round(10 * e[14]), 19349663);
  const centre = eye.clone().applyMatrix4(matrix.clone().invert());
  const size = new THREE.Vector3().setFromMatrixScale(matrix);
  const nx = size.x / pitch, nz = size.z / pitch;
  const cx = Math.floor(centre.x * nx), cz = Math.floor(centre.z * nz);
  const tuft = { root: new THREE.Vector4(), bloom: new THREE.Vector4() };
  for (let z = Math.max(0, cz - radius); z <= cz + radius && z < nz; z++) {
    for (let x = Math.max(0, cx - radius); x <= cx + radius && x < nx; x++) {
      const rnd = random(seed ^ Math.imul(x, 83492791) ^ Math.imul(z, 1301081));
      const u = (x + rnd()) * width / nx - 0.5, v = (z + rnd()) * width / nz - 0.5;
      if (u < 0 || v < 0 || u >= width - 1 || v >= width - 1) continue;
      const ix = Math.floor(u), iz = Math.floor(v), i = ix + iz * width;
      const y = top[i];
      if (y < GARDEN_FROM * height || top[i + 1] !== y || top[i + width] !== y || top[i + width + 1] !== y) continue;
      const a = 4 * i, b = a + 4 * width;
      const upper = THREE.MathUtils.lerp(data[a], data[a + 4], u - ix);
      const lower = THREE.MathUtils.lerp(data[b], data[b + 4], u - ix);
      const cover = THREE.MathUtils.lerp(upper, lower, v - iz) / 255;
      if (cover < 0.49 + 0.34 * rnd()) continue;
      // Keep the shoots short even on exceptionally large buildings.
      const scale = (0.50 + 0.60 * rnd()) * (0.40 + 0.60 * cover);
      tuft.root.set((u + 0.5) / width, y / height, (v + 0.5) / width, scale);
      tuft.bloom.set(rnd() * 2 * Math.PI, rnd() * 0.36 - 0.18, 0.84 + 0.41 * rnd(), cover);
      add(tuft);
    }
  }
}
