import * as THREE from 'three';
import { gardenMap } from './garden';

// In the building model's own coordinates, shared by all its instances and
// levels of detail. The supplied models are roughly 15 m wide and up to 96 m tall.
const WIDTH = 48, HEIGHT = 160, RADIUS = 3;

export interface Shelter { texture: THREE.Data3DTexture; toUV: THREE.Matrix4; garden: ReturnType<typeof gardenMap> }

/** Project the solid triangles from above. Leave missing slabs and light wells open. */
export function buildingShelter(mesh: THREE.Mesh): Shelter {
  const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
  const size = box.getSize(new THREE.Vector3());
  const toUV = new THREE.Matrix4().makeScale(1 / size.x, 1 / size.y, 1 / size.z)
    .multiply(new THREE.Matrix4().makeTranslation(-box.min.x, -box.min.y, -box.min.z));
  const transform = new THREE.Matrix4().makeScale(WIDTH, HEIGHT, WIDTH).multiply(toUV).multiply(mesh.matrixWorld);
  const top = new Float32Array(WIDTH * WIDTH);
  const point = (v: THREE.Vector3, i: number) => v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < (index ? index.count : position.count); t += 3) {
    point(a, t); point(b, t + 1); point(c, t + 2);
    const det = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
    if (Math.abs(det) < 1e-6) continue;
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))), x1 = Math.min(WIDTH, Math.ceil(Math.max(a.x, b.x, c.x)));
    const z0 = Math.max(0, Math.floor(Math.min(a.z, b.z, c.z))), z1 = Math.min(WIDTH, Math.ceil(Math.max(a.z, b.z, c.z)));
    for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) {
      const dx = x + 0.5 - a.x, dz = z + 0.5 - a.z;
      const u = (dx * (c.z - a.z) - dz * (c.x - a.x)) / det;
      const v = (dz * (b.x - a.x) - dx * (b.z - a.z)) / det;
      if (u >= -1e-5 && v >= -1e-5 && u + v <= 1.00001) {
        const i = x + z * WIDTH;
        top[i] = Math.max(top[i], a.y + u * (b.y - a.y) + v * (c.y - a.y));
      }
    }
  }

  // An outside wall has at most half the neighbourhood overhead. A floor
  // deeper inside sees less sky. Sum each horizontal slice once and store
  // the soft falloff in a single channel for one filtered lookup per pixel.
  const data = new Uint8Array(WIDTH * WIDTH * HEIGHT);
  const stride = WIDTH + 1, sum = new Uint16Array(stride * stride);
  const area = (2 * RADIUS + 1) ** 2;
  for (let y = 0; y < HEIGHT; y++) {
    for (let z = 0; z < WIDTH; z++) {
      let row = 0;
      for (let x = 0; x < WIDTH; x++) {
        // One cell of clearance prevents a roof from covering itself.
        if (top[x + WIDTH * z] > y + 1.5) row++;
        const i = x + 1 + stride * (z + 1);
        sum[i] = row + sum[i - stride];
      }
    }
    for (let z = 0; z < WIDTH; z++) for (let x = 0; x < WIDTH; x++) {
      const l = Math.max(x - RADIUS, 0), r = Math.min(x + RADIUS + 1, WIDTH);
      const t = Math.max(z - RADIUS, 0) * stride, b = Math.min(z + RADIUS + 1, WIDTH) * stride;
      const cover = (sum[b + r] - sum[b + l] - sum[t + r] + sum[t + l]) / area;
      data[x + WIDTH * (y + HEIGHT * z)] = Math.round(255 * THREE.MathUtils.smoothstep(cover, 0.55, 1));
    }
  }
  const texture = new THREE.Data3DTexture(data, WIDTH, HEIGHT, WIDTH);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, toUV, garden: gardenMap(top, WIDTH, HEIGHT) };
}

/** Packed meshes need their unpacking matrix. Pencil vertices are already in model space. */
export function bindShelter(shader: THREE.WebGLProgramParametersWithUniforms, shelter: Shelter, unpack?: THREE.Matrix4) {
  shader.uniforms.shelterUV = { value: unpack ? shelter.toUV.clone().multiply(unpack) : shelter.toUV };
  shader.uniforms.tShelter = { value: shelter.texture };
  shader.vertexShader = 'uniform mat4 shelterUV; varying vec3 vShelter;\n' + shader.vertexShader.replace(
    '#include <fog_vertex>', `vShelter = (shelterUV * vec4(${unpack ? 'position' : 'mix(position, b, edgeT)'}, 1.0)).xyz;
    #include <fog_vertex>`);
  shader.fragmentShader = '#define CITY_SHELTER\nuniform highp sampler3D tShelter; varying vec3 vShelter;\n' + shader.fragmentShader;
}
