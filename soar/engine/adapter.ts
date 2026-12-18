import * as T from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Camera, Mesh } from './scene';

// Three is an asset/camera adapter only. No Three renderer, material
// hooks, shader strings or gameplay classes enter the rendering API.
export function snapshot(camera: T.PerspectiveCamera): Camera {
  camera.updateMatrixWorld();
  const vp = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  return {
    eye: camera.getWorldPosition(new T.Vector3()).toArray(),
    projectionView: new Float32Array(vp.elements),
    inverseProjectionView: new Float32Array(vp.invert().elements),
  };
}

export function readGLB(source: string | File) {
  const manager = new T.LoadingManager();
  if (typeof source !== 'string')
    manager.setURLModifier((url) => {
      if (/^(blob:|data:)/.test(url)) return url;
      throw new Error('Use a self-contained GLB with embedded resources.');
    });
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  return typeof source === 'string'
    ? loader.loadAsync(source)
    : source.arrayBuffer().then((data) => loader.parseAsync(data, ''));
}

// This first adapter samples base-colour textures at the cache vertices.
// Preserve linear vertex colours and material factors through instancing.
const pixels = new WeakMap<T.Texture, ImageData>();
function texel(map: T.Texture, uv: T.Vector2, col: T.Color) {
  let img = pixels.get(map);
  if (!img) {
    const canvas = document.createElement('canvas');
    const source = map.image as ImageBitmap | HTMLImageElement;
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    pixels.set(map, img);
    map.updateMatrix();
  }
  map.transformUv(uv);
  const x = T.MathUtils.clamp(Math.floor(uv.x * img.width), 0, img.width - 1);
  const y = T.MathUtils.clamp(Math.floor(uv.y * img.height), 0, img.height - 1);
  const at = (y * img.width + x) * 4;
  return col.setRGB(img.data[at] / 255, img.data[at + 1] / 255, img.data[at + 2] / 255, T.SRGBColorSpace);
}

export function meshesOf(root: T.Object3D, paintScale = 1.8): Mesh[] {
  const meshes: Mesh[] = [];
  root.updateMatrixWorld(true);
  root.traverseVisible((object) => {
    if (!(object instanceof T.Mesh)) return;
    const geometry: T.BufferGeometry = object.geometry;
    if (!geometry.hasAttribute('normal')) geometry.computeVertexNormals();
    const { position, normal, uv, color } = geometry.attributes;
    const index = geometry.index;
    const groups = Array.isArray(object.material)
      ? geometry.groups
      : [{ start: 0, count: index?.count ?? position.count, materialIndex: 0 }];
    const tint = new T.Color(),
      sample = new T.Color(),
      coord = new T.Vector2(),
      v = new T.Vector3();
    const instance = new T.Matrix4();
    for (let k = 0; k < (object instanceof T.InstancedMesh ? object.count : 1); k++) {
      const matrix = object.matrixWorld.clone();
      if (object instanceof T.InstancedMesh) {
        object.getMatrixAt(k, instance);
        matrix.multiply(instance);
      }
      const norm = new T.Matrix3().getNormalMatrix(matrix);
      for (const group of groups) {
        const mat: T.MeshStandardMaterial = Array.isArray(object.material)
          ? object.material[group.materialIndex ?? 0]
          : object.material;
        if (!mat.visible || group.count < 3) continue;
        const ids = new Map<number, number>();
        const pos: number[] = [],
          normals: number[] = [],
          colours: number[] = [];
        const indices = new Uint32Array(group.count);
        for (let j = 0; j < indices.length; j++) {
          const i = index ? index.getX(group.start + j) : group.start + j;
          let id = ids.get(i);
          if (id === undefined) {
            id = ids.size;
            ids.set(i, id);
            v.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(pos, pos.length);
            v.fromBufferAttribute(normal, i).applyNormalMatrix(norm);
            if (v.lengthSq() < 0.1) v.set(0, 1, 0);
            v.toArray(normals, normals.length);
            tint.copy(mat.color);
            if (mat.vertexColors && color) tint.multiply(sample.fromBufferAttribute(color, i));
            if (mat.map && uv) tint.multiply(texel(mat.map, coord.set(uv.getX(i), uv.getY(i)), sample));
            tint.toArray(colours, colours.length);
          }
          indices[j] = id;
        }
        meshes.push({
          position: new Float32Array(pos),
          normal: new Float32Array(normals),
          albedo: new Float32Array(colours),
          indices,
          roughness: mat.roughness ?? 0.8,
          metallic: mat.metalness ?? 0,
          paintScale,
        });
      }
    }
  });
  return meshes;
}
