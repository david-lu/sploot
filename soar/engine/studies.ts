import * as T from 'three';
import { TeapotGeometry } from 'three/examples/jsm/geometries/TeapotGeometry.js';
import { brushStrokes, cloudPaint } from '../src/brushstroke';
import { bakePuffs, puffsOf } from '../src/puffs';
import { random, type Cloud } from '../src/world';
import { meshesOf, readGLB } from './adapter';
import type { Light, Vec3, Volume, World } from './scene';

export interface Study {
  world: World;
  camera: { eye: Vec3; aim: Vec3; fov: number };
  light: Light;
  haze: number;
  sunAngle: number;
}
export const brush = cloudPaint(brushStrokes(), 96);
const sun: Light = {
  direction: [1, 1, 1],
  sun: [5.7, 4.3, 3.1],
  zenith: [0.12, 0.3, 0.78],
  horizon: [1.2, 0.57, 0.32],
  ground: [0.13, 0.09, 0.27],
};
function solid(g: T.BufferGeometry, rgb: number, location: Vec3, metalness = 0, roughness = 0.8) {
  const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ color: rgb, metalness, roughness }));
  mesh.position.set(...location);
  return mesh;
}
function box(size: Vec3, position: Vec3, colour: number, step = 0.18) {
  const [x, y, z] = size.map((n) => Math.ceil(n / step));
  return solid(new T.BoxGeometry(...size, x, y, z), colour, position);
}
function sphere(position: Vec3, radius: number, colour: number, metal = 0, rough = 0.65) {
  return solid(new T.SphereGeometry(radius, 48, 28), colour, position, metal, rough);
}

export function studio(wall = 0xe5542c, covered = false): Study {
  const root = new T.Group();
  root.add(
    box([6, 0.16, 6], [0, -0.08, 0], 0xe1d3c1, 0.13),
    box([0.18, 4.8, 6], [-3.09, 2.4, 0], wall),
    box([0.18, 4.8, 6], [3.09, 2.4, 0], 0x298f85),
    box([6, 4.8, 0.18], [0, 2.4, -3.09], 0xe4ddce),
    box([6, 0.18, 1.25], [0, 4.89, -2.375], 0xfef0dd),
    box([1.55, 0.76, 1.55], [0.79, 0.38, -0.95], 0x83a6ba),
    sphere([0.79, 1.53, -0.95], 0.77, 0xebf0f5, 0.97, 0.14),
    sphere([-1.86, 0.97, -0.65], 0.97, 0xfaf4e6),
    sphere([-0.55, 0.38, 0.84], 0.38, 0xe58432),
    solid(new TeapotGeometry(0.64, 10), 0x74bcb3, [1.25, 0.64, 1.03]),
  );
  // Interpose a separate opaque panel. The original wall stays in the BVH.
  if (covered) root.add(box([0.1, 4.8, 6], [-2.945, 2.4, 0], 0x383838));
  return {
    world: { meshes: meshesOf(root) },
    camera: { eye: [0.15, 2.6, 9.4], aim: [0, 1.37, -0.22], fov: 32 },
    light: { ...sun, sun: [5.1, 4.4, 3.75], zenith: [0.37, 0.52, 0.79], horizon: [0.69, 0.72, 0.84] },
    haze: 0,
    sunAngle: 72,
  };
}

// Reuse Soar's form generator as a volume authoring tool. Convert the
// distance band to actual extinction density once, in XYZ texture order.
function weather(): Volume {
  const rnd = random(216);
  const forms: Cloud[] = [];
  function bank(x: number, y: number, z: number, w: number, h: number) {
    forms.push({ min: [x - w, y, z - w * 0.66], max: [x + w, y + h, z + w * 0.66], shape: 'heap' });
  }
  for (let z = -57; z <= 8; z += 16)
    for (let x = -48; x <= 48; x += 16) {
      bank(x + 4 * rnd(), -28, z, 14 + 7 * rnd(), 14 + 10 * rnd());
    }
  bank(-26, -14, -41, 20, 28);
  bank(14, -13, -47, 19, 26);
  bank(-5, -14, -28, 12, 16);
  const field = bakePuffs(puffsOf(forms), 0.5, [288, 128, 224]);
  const { nx, ny, nz, min, max, data } = field;
  const density = new Uint8Array(data.length);
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++) {
        const v = data[(z * nx + x) * ny + y];
        density[(z * ny + y) * nx + x] = Math.round(255 * T.MathUtils.smoothstep(v, 106, 154));
      }
  return {
    origin: min,
    extent: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    dimensions: [nx, ny, nz],
    density,
    extinction: 0.72,
  };
}

function place(source: T.Object3D, name: string, at: Vec3, height: number, tint: number, angle = 0) {
  const original = source.getObjectByName(name) as T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
  if (!original) throw new Error('Missing mesh ' + name);
  const model = original.clone();
  model.material = original.material.clone();
  model.material.color.setHex(tint);
  model.material.roughness = 0.78;
  const group = new T.Group();
  group.add(model);
  const box = new T.Box3().setFromObject(group, true);
  const centre = box.getCenter(new T.Vector3());
  model.position.sub(centre);
  group.rotation.y = angle;
  group.scale.setScalar(height / (box.max.y - box.min.y));
  group.position.set(...at);
  group.position.y += height * 0.5;
  return group;
}

export async function terrace(): Promise<Study> {
  const [city, props] = await Promise.all(
    ['buildings', 'rooftops'].map((name) => readGLB('/city/' + name + '.glb')),
  );
  const root = new T.Group();
  root.add(
    box([12, 1, 8], [0, -0.5, 1.6], 0xd7bfb0, 0.25),
    box([1, 0.46, 7], [-5.48, 0.23, 1.1], 0xcaae99),
    box([3.4, 0.44, 0.65], [4.3, 0.22, -2], 0xd7bca4),
    place(props.scene, 'cargoFar', [-2.8, 0, -0.1], 1.54, 0xffffff, 0.36),
    place(props.scene, 'generatorFar', [-1.15, 0, -0.8], 1.28, 0xffffff, -0.14),
    sphere([1.3, 0.86, 0.1], 0.86, 0xf7e4c7, 0.89, 0.2),
    sphere([0, 0.42, 0.85], 0.42, 0xd65222),
  );
  for (const [id, x, z, h, angle] of [
    [6, -18, -23, 41, -0.76],
    [5, 9, -34, 41, -0.74],
    [9, -3, -48, 46, 0.5],
  ]) {
    root.add(place(city.scene, 'b' + id + '_building_lod1', [x, -31, z], h, 0xfff1e4, angle));
  }
  return {
    world: { meshes: meshesOf(root, 3.6), volume: weather() },
    camera: { eye: [2, 2.48, 6.65], aim: [-0.35, 1.85, -1.6], fov: 47 },
    light: { ...sun, sun: [7.2, 4.0, 2.3], horizon: [1.45, 0.65, 0.41], zenith: [0.095, 0.22, 0.63] },
    haze: 0.0055,
    sunAngle: -83,
  };
}

export async function fromFile(file: File): Promise<Study> {
  const { scene } = await readGLB(file);
  const box3 = new T.Box3().setFromObject(scene, true);
  if (box3.isEmpty()) throw new Error('The GLB has no visible geometry.');
  const size = box3.getSize(new T.Vector3());
  const scale = 3.7 / Math.max(...size.toArray());
  const centre = box3.getCenter(new T.Vector3());
  scene.position.sub(centre.setY(box3.min.y));
  const group = new T.Group();
  group.scale.setScalar(scale);
  group.add(scene);
  const meshes = meshesOf(group);
  meshes.push(...meshesOf(box([12, 0.1, 12], [0, -0.05, 0], 0xc1af9d)));
  return {
    world: { meshes },
    camera: { eye: [4.3, 3.2, 5.9], aim: [0, 0.43 * size.y * scale, 0], fov: 38 },
    light: sun,
    haze: 0.005,
    sunAngle: -46,
  };
}
