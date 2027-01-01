import {
  Box3, Color, InstancedMesh, LoadingManager, Matrix3, Matrix4, Mesh, MirroredRepeatWrapping, RepeatWrapping,
  SkinnedMesh, Vector2, Vector3, type Material, type MeshStandardMaterial, type Object3D, type Texture,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export interface ImageMap {
  data: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

// Interleaved for a single upload per primitive. The sampler reads the very
// same positions, normals, vertex colours, transformed UVs and part IDs.
export const stride = 17; // xyz, normal, rgba, uv, part, metallic-roughness UV, normal UV
export interface SamplePrimitive {
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** First vertex at the same position, including UV and normal splits. */
  welded: Uint32Array;
  map: ImageMap;
  wrap: [number, number];
  cutoff: number;
}
export interface Primitive extends SamplePrimitive {
  finish: [number, number, number, number]; // roughness, metalness, normal scale XY
  metalRough: ImageMap;
  normalMap: ImageMap;
  detailWrap: [number, number, number, number];
}
export interface Model {
  primitives: Primitive[];
  parts: number;
  triangles: number;
  bounds: Box3;
}
const white: ImageMap = { data: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1 };
const wrap = (value?: number) => value === RepeatWrapping ? 1 : value === MirroredRepeatWrapping ? 2 : 0;

function pixels(tex: Texture): ImageMap {
  const image = tex.image as ImageBitmap;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
  const width = canvas.width = Math.max(1, Math.round(image.width * scale));
  const height = canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0, width, height);
  const data = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
  return { data, width, height };
}

// A single glTF primitive can contain several disconnected pieces. Weld
// matching positions across duplicated UV and hard-normal seams first.
function labelParts(vertices: Float32Array, indices: Uint32Array, next: number) {
  const parent = new Uint32Array(vertices.length / stride);
  const positions = new Map<string, number>();
  function root(i: number) {
    while (i !== parent[i]) i = parent[i] = parent[parent[i]];
    return i;
  }
  for (let i = 0; i < parent.length; i++) {
    const k = stride * i;
    const key = vertices[k] + ',' + vertices[k + 1] + ',' + vertices[k + 2];
    const other = positions.get(key);
    if (other === undefined) positions.set(key, i);
    parent[i] = other ?? i;
  }
  const welded = parent.slice();
  for (let i = 0; i < indices.length; i += 3) {
    const a = root(indices[i]);
    parent[root(indices[i + 1])] = a;
    parent[root(indices[i + 2])] = a;
  }
  const ids = new Map<number, number>();
  for (let i = 0; i < parent.length; i++) {
    const k = root(i);
    if (!ids.has(k)) ids.set(k, ++next);
    vertices[i * stride + 12] = ids.get(k)!;
  }
  return { parts: next, welded };
}

/** Freeze the visible pose, including node transforms, skins and instances.
 * Centre and scale uniformly for Sploot's half-float covariance storage. */
export function prepareModel(scene: Object3D): Model {
  const bounds = new Box3(), primitives: Primitive[] = [];
  const images = new Map<Texture, ImageMap>();
  let parts = 0, triangles = 0;
  scene.updateMatrixWorld(true);
  function append(mesh: Mesh, matrix: Matrix4, material: Material, first: number, count: number) {
    if (!material.visible || material.opacity <= 0 || count < 3) return;
    const geo = mesh.geometry;
    const mat = material as Partial<MeshStandardMaterial>;
    function layer(tex?: Texture | null) {
      const attr = geo.getAttribute(tex?.channel ? 'uv' + tex.channel : 'uv');
      if (!tex || !attr) return;
      if (!images.has(tex)) images.set(tex, pixels(tex));
      if (tex.matrixAutoUpdate) tex.updateMatrix();
      const uv = new Vector2();
      return {
        map: images.get(tex)!, u: wrap(tex.wrapS), v: wrap(tex.wrapT),
        write(i: number, to: Float32Array, offset: number) {
          uv.set(attr.getX(i), attr.getY(i)).applyMatrix3(tex.matrix);
          to[offset] = uv.x;
          to[offset + 1] = tex.flipY ? 1 - uv.y : uv.y;
        },
      };
    }
    // glTF packs roughness in G and metalness in B. Each layer can have
    // its own UV channel and texture transform.
    const base = layer(mat.map), mr = layer(mat.roughnessMap ?? mat.metalnessMap), detail = layer(mat.normalMap);
    const normals = geo.getAttribute('normal'), colors = geo.getAttribute('color');
    const pos = new Vector3(), n = new Vector3(), color = new Color();
    const normalMatrix = new Matrix3().getNormalMatrix(matrix);
    const indices = new Uint32Array(count - count % 3);
    const remap = new Map<number, number>();
    for (let i = 0; i < indices.length; i++) {
      const src = geo.index?.getX(first + i) ?? first + i;
      if (!remap.has(src)) remap.set(src, remap.size);
      indices[i] = remap.get(src)!;
    }
    const vertices = new Float32Array(remap.size * stride);
    for (const [i, j] of remap) {
      mesh.getVertexPosition(i, pos);
      n.fromBufferAttribute(normals, i);
      if (mesh instanceof SkinnedMesh) {
        n.add(new Vector3().fromBufferAttribute(geo.getAttribute('position'), i));
        mesh.applyBoneTransform(i, n).sub(pos);
      }
      pos.applyMatrix4(matrix);
      if (!Number.isFinite(pos.x + pos.y + pos.z)) throw Error('Invalid mesh positions');
      bounds.expandByPoint(pos);
      n.applyNormalMatrix(normalMatrix);
      color.setRGB(1, 1, 1);
      if (mat.color) color.copy(mat.color);
      let alpha = material.opacity;
      if (colors && material.vertexColors) {
        color.r *= colors.getX(i);
        color.g *= colors.getY(i);
        color.b *= colors.getZ(i);
        if (colors.itemSize === 4) alpha *= colors.getW(i);
      }
      color.convertLinearToSRGB();
      vertices.set([pos.x, pos.y, pos.z, n.x, n.y, n.z, color.r, color.g, color.b, alpha], j * stride);
      base?.write(i, vertices, j * stride + 10);
      mr?.write(i, vertices, j * stride + 13);
      detail?.write(i, vertices, j * stride + 15);
    }
    const labels = labelParts(vertices, indices, parts);
    parts = labels.parts;
    triangles += indices.length / 3;
    primitives.push({
      vertices, indices, welded: labels.welded, map: base?.map ?? white,
      wrap: [base?.u ?? 0, base?.v ?? 0],
      metalRough: mr?.map ?? white, normalMap: detail?.map ?? white,
      detailWrap: [mr?.u ?? 0, mr?.v ?? 0, detail?.u ?? 0, detail?.v ?? 0],
      finish: [mat.roughness ?? .68, mat.metalness ?? 0, detail ? mat.normalScale?.x ?? 1 : 0, detail ? mat.normalScale?.y ?? 1 : 0],
      cutoff: mat.alphaTest || (mat.transparent ? 0.1 : 0),
    });
  }
  scene.traverseVisible(mesh => {
    if (!(mesh instanceof Mesh)) return;
    const geo = mesh.geometry;
    if (!geo.getAttribute('position')) return;
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const total = geo.index?.count ?? geo.getAttribute('position').count;
    const groups = Array.isArray(mesh.material) ? geo.groups : [{ start: 0, count: total, materialIndex: 0 }];
    for (let i = 0; i < (mesh instanceof InstancedMesh ? mesh.count : 1); i++) {
      const matrix = mesh.matrixWorld.clone();
      if (mesh instanceof InstancedMesh) {
        const local = new Matrix4();
        mesh.getMatrixAt(i, local);
        matrix.multiply(local);
      }
      for (const group of groups) {
        const material = Array.isArray(mesh.material) ? mesh.material[group.materialIndex ?? 0] : mesh.material;
        const start = Math.max(geo.drawRange.start, group.start);
        const end = Math.min(total, geo.drawRange.start + geo.drawRange.count, group.start + group.count);
        if (material) append(mesh, matrix, material, start, end - start);
      }
    }
  });
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  if (!triangles || !size.length()) throw Error('No triangle mesh found');
  const scale = 2 / Math.max(size.x, size.y, size.z);
  bounds.makeEmpty();
  const p = new Vector3();
  for (const { vertices } of primitives) {
    for (let j = 0; j < vertices.length; j += stride) {
      p.fromArray(vertices, j).sub(center).multiplyScalar(scale).toArray(vertices, j);
      bounds.expandByPoint(p);
    }
  }
  return { primitives, parts, triangles, bounds };
}

export async function loadModel(src: File | string, signal: AbortSignal): Promise<Model> {
  const url = typeof src === 'string' ? new URL(src, location.href) : null;
  const name = typeof src === 'string' ? url!.pathname : src.name;
  let bytes: ArrayBuffer;
  if (typeof src === 'string') {
    const response = await fetch(src, { signal });
    if (!response.ok) throw Error('Model request failed (' + response.status + ')');
    bytes = await response.arrayBuffer();
  } else bytes = await src.arrayBuffer();
  signal.throwIfAborted();
  let scene: Object3D;
  if (/\.obj$/i.test(name)) scene = new OBJLoader().parse(new TextDecoder().decode(bytes));
  else {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    // Local files are self-contained. Do not let a dropped model request
    // arbitrary external resources when resolving its textures or buffers.
    if (!url) loader.manager = new LoadingManager().setURLModifier(path => {
      if (!/^(data|blob):/i.test(path)) throw Error('Use a self-contained GLB or a glTF URL with its supporting files');
      return path;
    });
    scene = (await loader.parseAsync(bytes, url ? new URL('.', url).href : '')).scene;
  }
  try {
    signal.throwIfAborted();
    return prepareModel(scene);
  } finally {
    scene.traverse(obj => {
      if (!(obj instanceof Mesh)) return;
      for (const mat of [obj.material].flat()) {
        for (const t of Object.values(mat)) if (t && typeof t === 'object' && 'isTexture' in t)
          ((t as Texture).image as ImageBitmap)?.close?.();
        mat.dispose();
      }
      obj.geometry.dispose();
    });
  }
}
