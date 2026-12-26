import * as T from 'three';
import { buildTree, hierarchy } from './bvh';
import { meshesOf } from './adapter';
import { pack, STRIDE } from './scene';

/** One local-space tree per model. A change to an instance only changes
 * its world-space box and inverse transform, never the triangle buffers. */
export interface Model {
  mesh: T.Mesh;
  transforms: readonly T.Matrix4[];
}

interface Part {
  bounds: T.Box3;
  root: number;
  model: Model;
}

export function compileModels(models: readonly Model[]) {
  let vertex = 0, triangle = 0, node = 0;
  const chunks = models.map(model => {
    const { geometry, material } = model.mesh;
    const local = new T.Mesh(geometry, material);
    const { vertices, indices } = pack({ meshes: meshesOf(local) });
    const { nodes, triangles } = buildTree(vertices, indices);
    const words = new Uint32Array(nodes.buffer);
    const bounds = new T.Box3(new T.Vector3().fromArray(nodes), new T.Vector3().fromArray(nodes, 4));
    const part = { bounds, root: node, model };
    for (let j = 0; j < triangles.length; j++) triangles[j] += vertex;
    for (let j = 0; j < words.length; j += 8) {
      words[j + 3] += node;
      if (words[j + 7]) words[j + 7] += triangle;
    }
    vertex += vertices.length / STRIDE;
    triangle += triangles.length / 3;
    node += nodes.length / 8;
    return { vertices, triangles, nodes, part };
  });
  const vertices = new Float32Array(vertex * STRIDE);
  const triangles = new Uint32Array(triangle * 3);
  const nodes = new Float32Array(node * 8);
  let v = 0, t = 0;
  for (const chunk of chunks) {
    vertices.set(chunk.vertices, v);
    triangles.set(chunk.triangles, t);
    nodes.set(chunk.nodes, chunk.part.root * 8);
    v += chunk.vertices.length;
    t += chunk.triangles.length;
  }
  return { vertices, triangles, nodes, parts: chunks.map(c => c.part) };
}

// The second level uses one instance per leaf. Store the inverse transform
// as a full matrix so non-uniform scale preserves distances along the ray.
// Boxes and inverses of models in `frozen` never change, so they're worked
// out once and copied after that.
const frozenCache = new WeakMap<Part, { boxes: Float32Array; transforms: Float32Array; n: number }>();
export function placeModels(parts: readonly Part[], frozen?: (model: Model) => boolean) {
  const count = parts.reduce((n, { model }) => n + model.transforms.length, 0);
  const boxes = new Float32Array(6 * count);
  const transforms = new Float32Array(20 * count);
  const box = new T.Box3(), inverse = new T.Matrix4();
  let n = 0;
  const place = (part: Part, boxes: Float32Array, transforms: Float32Array, n: number) => {
    const { bounds, root, model } = part;
    for (const m of model.transforms) {
      if (!m.determinant()) continue;
      box.copy(bounds).applyMatrix4(m);
      box.min.toArray(boxes, 6 * n);
      box.max.toArray(boxes, 6 * n + 3);
      inverse.copy(m).invert().toArray(transforms, 20 * n);
      transforms[20 * n + 16] = root;
      n++;
    }
    return n;
  };
  for (const part of parts) {
    if (frozen?.(part.model)) {
      let cached = frozenCache.get(part);
      if (!cached) {
        const size = part.model.transforms.length;
        const own = { boxes: new Float32Array(6 * size), transforms: new Float32Array(20 * size), n: 0 };
        own.n = place(part, own.boxes, own.transforms, 0);
        frozenCache.set(part, (cached = own));
      }
      boxes.set(cached.boxes.subarray(0, 6 * cached.n), 6 * n);
      transforms.set(cached.transforms.subarray(0, 20 * cached.n), 20 * n);
      n += cached.n;
    } else n = place(part, boxes, transforms, n);
  }
  if (!n) return null;
  const { nodes, order } = hierarchy(boxes.subarray(0, n * 6), 1);
  const instances = new Float32Array(20 * n);
  for (let j = 0; j < n; j++) {
    const first = order[j] * 20;
    instances.set(transforms.subarray(first, first + 20), j * 20);
  }
  return { nodes, instances };
}

/** A frozen copy of a mesh's placement. Repeated models share one tree. */
export function staticModels(root: T.Object3D): Model[] {
  const models: Model[] = [];
  root.updateWorldMatrix(true, true);
  root.traverseVisible(mesh => {
    if (!(mesh instanceof T.Mesh) || mesh instanceof T.SkinnedMesh ||
        mesh.geometry instanceof T.InstancedBufferGeometry || mesh.material.transparent) return;
    const transforms: T.Matrix4[] = [];
    if (mesh instanceof T.InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        const m = new T.Matrix4();
        mesh.getMatrixAt(i, m);
        transforms.push(m.premultiply(mesh.matrixWorld));
      }
    } else transforms.push(mesh.matrixWorld.clone());
    if (transforms.length) models.push({ mesh, transforms });
  });
  return models;
}
