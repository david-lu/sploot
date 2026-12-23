/**
 * Loads a rigged character from glTF (.glb, or .gltf with its buffers) into
 * a SkinnedModel: its skeleton (every node of the scene, parents first),
 * its triangles (skinned ones bound to their skin's joints, rigid ones to
 * the node they hang from), their colours (vertex colours times the
 * material's base colour, and its base colour texture where it has one,
 * alpha tested for MASK materials), and its animations.
 *
 * Clips that walk off (root motion) are made to walk on the spot: the
 * character's own speed sets where it goes, the clip only how it moves.
 */
import { decompose, type Clip, type Joint, type SkinnedModel, type Track } from './rig';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Gltf = any;

interface GltfOptions {
  signal?: AbortSignal;
  /** Set to false to skip texture decoding when only the rig and geometry are needed. */
  images?: boolean;
  /** Keep root motion for these clips instead of walking on the spot. */
  travels?: string[];
}

async function fetchAsset(url: string, signal?: AbortSignal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`monet: ${url}: ${res.status}`);
  return res;
}

export async function fetchGltf(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  return (await fetchAsset(url, signal)).arrayBuffer();
}

export async function loadGltf(url: string, options?: GltfOptions): Promise<SkinnedModel> {
  return parseGltf(await fetchGltf(url, options?.signal), url, options);
}

/** Parse a shared buffer. The original URL resolves any external buffers or images. */
export async function parseGltf(data: ArrayBuffer, url: string, { images: wanted = true, travels = [], signal }: GltfOptions = {}): Promise<SkinnedModel> {
  signal?.throwIfAborted();
  const bytes = new Uint8Array(data);
  let json: Gltf;
  const buffers: Uint8Array<ArrayBuffer>[] = [];
  if (new TextDecoder().decode(bytes.subarray(0, 4)) === 'glTF') {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 12;
    while (at < bytes.length) {
      const len = dv.getUint32(at, true), type = dv.getUint32(at + 4, true);
      const chunk = bytes.subarray(at + 8, at + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
      else if (type === 0x004e4942) buffers[0] = chunk;
      at += 8 + len;
    }
  } else {
    json = JSON.parse(new TextDecoder().decode(bytes));
  }
  for (let i = 0; i < (json.buffers ?? []).length; i++) {
    const uri = json.buffers[i].uri;
    if (!uri) continue;  // the GLB's own
    buffers[i] = new Uint8Array(await fetchGltf(new URL(uri, new URL(url, location.href)).href, signal));
    signal?.throwIfAborted();
  }
  if (!wanted || !json.images?.length) return build(json, buffers, [], travels);

  // One bad image cancels its siblings. Only images used by the finished
  // model pass to the caller, even if construction throws after decoding.
  const batch = new AbortController();
  const decoding = signal ? AbortSignal.any([signal, batch.signal]) : batch.signal;
  const owned = new Set<ImageBitmap>();
  decoding.addEventListener('abort', () => {
    for (const image of owned) image.close();
  }, { once: true });
  try {
    const images = await Promise.all(json.images.map(async (im: any) => {
      let blob: Blob;
      if (im.bufferView !== undefined) {
        const v = json.bufferViews[im.bufferView], b = buffers[v.buffer];
        blob = new Blob([b.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)], { type: im.mimeType ?? 'image/png' });
      } else {
        const res = await fetchAsset(new URL(im.uri, new URL(url, location.href)).href, decoding);
        blob = await res.blob();
        decoding.throwIfAborted();
      }
      // createImageBitmap cannot itself be cancelled.
      const image = await createImageBitmap(blob);
      if (decoding.aborted) { image.close(); decoding.throwIfAborted(); }
      owned.add(image);
      return image;
    }));
    decoding.throwIfAborted();
    const model = build(json, buffers, images, travels);
    for (const texture of model.textures ?? []) owned.delete(texture.image);
    return model;
  } finally {
    batch.abort();
  }
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const COUNT: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

/** An accessor's numbers, as floats (normalised integers scaled to 0-1). */
function read(g: Gltf, buffers: Uint8Array[], index: number): { data: Float32Array; size: number } {
  const a = g.accessors[index], size = COUNT[a.type];
  const length = a.count * size;
  if (a.bufferView === undefined) return { data: new Float32Array(length), size };
  const v = g.bufferViews[a.bufferView], buf = buffers[v.buffer];
  const offset = buf.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  // Copy packed floats in bulk. Animation tracks can be edited in place,
  // so each read still owns its data even when accessors share a buffer.
  if (littleEndian && a.componentType === 5126 && offset % 4 === 0 && (!v.byteStride || v.byteStride === 4 * size))
    return { data: new Float32Array(buf.buffer, offset, length).slice(), size };
  const out = new Float32Array(length);
  const dv = new DataView(buf.buffer, offset);
  const bytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[a.componentType as 5126]!;
  const stride = v.byteStride || bytes * size;
  const norm = a.normalized;
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < size; c++) {
      const o = i * stride + c * bytes;
      let x: number;
      switch (a.componentType) {
        case 5126: x = dv.getFloat32(o, true); break;
        case 5125: x = dv.getUint32(o, true); break;
        case 5123: x = dv.getUint16(o, true); if (norm) x /= 65535; break;
        case 5122: x = dv.getInt16(o, true); if (norm) x = Math.max(x / 32767, -1); break;
        case 5121: x = dv.getUint8(o); if (norm) x /= 255; break;
        default: x = dv.getInt8(o); if (norm) x = Math.max(x / 127, -1);
      }
      out[i * size + c] = x;
    }
  }
  return { data: out, size };
}

function build(g: Gltf, buffers: Uint8Array[], images: ImageBitmap[] = [], travels: string[] = []): SkinnedModel {
  const nodes: any[] = g.nodes ?? [];
  // The joints: every node under the scene, parents first.
  const scene = g.scenes?.[g.scene ?? 0];
  const roots: number[] = scene?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i)));
  const joints: Joint[] = [];
  const jointOf = new Map<number, number>();
  const visit = (n: number, parent: number) => {
    const node = nodes[n];
    let t: [number, number, number] = node.translation ?? [0, 0, 0];
    let r: [number, number, number, number] = node.rotation ?? [0, 0, 0, 1];
    let s: [number, number, number] = node.scale ?? [1, 1, 1];
    if (node.matrix) ({ t, r, s } = decompose(node.matrix));
    jointOf.set(n, joints.length);
    joints.push({ name: node.name ?? `node${n}`, parent, t: [...t], r: [...r], s: [...s] });
    const me = joints.length - 1;
    for (const c of node.children ?? []) visit(c, me);
  };
  for (const r of roots) visit(r, -1);

  // Bone slots: (joint, inverse bind matrix), shared where they're the same.
  const slots: { joint: number; ibm: Float32Array }[] = [];
  const slotKey = new Map<string, number>();
  const slot = (joint: number, ibm: Float32Array | null, key: string) => {
    if (!slotKey.has(key)) {
      slotKey.set(key, slots.length);
      slots.push({ joint, ibm: ibm ?? new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) });
    }
    return slotKey.get(key)!;
  };

  const pos: number[] = [], nrm: number[] = [], col: number[] = [], bones: number[] = [], wts: number[] = [], idx: number[] = [];
  const uvs: number[] = [], texOf: number[] = [];
  // The textures drawn from: an image and an alpha cutoff each.
  // (Soft: skin, a face, eyes: painted smoother; see SkinnedModel.textures.)
  const textures: { image: ImageBitmap; cutoff: number; soft: number }[] = [];
  const texKey = new Map<string, number>();
  const textureFor = (mat: any): number => {
    const t = mat?.pbrMetallicRoughness?.baseColorTexture?.index;
    const image = t !== undefined ? images[g.textures?.[t]?.source] : undefined;
    if (!image) return -1;
    const cutoff = mat.alphaMode === 'MASK' ? mat.alphaCutoff ?? 0.5 : 0;
    const soft = typeof mat.extras?.soft === 'number' ? mat.extras.soft : /face|skin|eye|brow|mouth/i.test(mat.name ?? '') ? 1 : 0;
    const key = `${g.textures[t].source}:${cutoff}:${soft}`;
    if (!texKey.has(key)) { texKey.set(key, textures.length); textures.push({ image, cutoff, soft }); }
    return texKey.get(key)!;
  };
  nodes.forEach((node, n) => {
    if (node.mesh === undefined || !jointOf.has(n)) return;
    const skin = node.skin !== undefined ? g.skins[node.skin] : null;
    const ibms = skin?.inverseBindMatrices !== undefined ? read(g, buffers, skin.inverseBindMatrices).data : null;
    // Resolve slots in first-use order. A joint can influence thousands
    // of vertices across primitives, but its bind matrix only needs one copy.
    const skinSlots: number[] = [];
    const bone = (j: number) => skinSlots[j] ??= slot(jointOf.get(skin.joints[j]) ?? 0,
      ibms ? ibms.slice(j * 16, j * 16 + 16) : null, `skin${node.skin}:${j}`);
    for (const prim of g.meshes[node.mesh].primitives) {
      if ((prim.mode ?? 4) !== 4) continue;
      const at = prim.attributes;
      const P = read(g, buffers, at.POSITION).data;
      const count = P.length / 3, base = pos.length / 3;
      const N = at.NORMAL !== undefined ? read(g, buffers, at.NORMAL).data : null;
      const CO = at.COLOR_0 !== undefined ? read(g, buffers, at.COLOR_0) : null;
      const mat = prim.material !== undefined ? g.materials[prim.material] : null;
      const f: number[] = mat?.pbrMetallicRoughness?.baseColorFactor ?? [0.8, 0.8, 0.8, 1];
      // Base colours are linear. Convert a uniform material just once.
      const color = (x: number) => Math.pow(x, 1 / 2.2);
      const red = color(f[0]), green = color(f[1]), blue = color(f[2]);
      const tex = textureFor(mat);
      const UV = tex >= 0 && at.TEXCOORD_0 !== undefined ? read(g, buffers, at.TEXCOORD_0).data : null;
      const JN = skin && at.JOINTS_0 !== undefined ? read(g, buffers, at.JOINTS_0).data : null;
      const WT = skin && at.WEIGHTS_0 !== undefined ? read(g, buffers, at.WEIGHTS_0).data : null;
      const rigid = slot(jointOf.get(n)!, null, `node${n}`);
      for (let i = 0; i < count; i++) {
        pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
        if (N) nrm.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]); else nrm.push(0, 0, 0);
        if (CO) {
          const j = i * CO.size;
          col.push(color(CO.data[j] * f[0]), color(CO.data[j + 1] * f[1]), color(CO.data[j + 2] * f[2]));
        } else col.push(red, green, blue);
        uvs.push(UV ? UV[i * 2] : 0, UV ? UV[i * 2 + 1] : 0);
        texOf.push(UV ? tex : -1);
        if (JN && WT) {
          let total = 0;
          for (let k = 0; k < 4; k++) total += WT[i * 4 + k];
          for (let k = 0; k < 4; k++) {
            const j = JN[i * 4 + k], w = WT[i * 4 + k] / (total || 1);
            bones.push(w > 0 ? bone(j) : 0);
            wts.push(w);
          }
        } else {
          bones.push(rigid, 0, 0, 0);
          wts.push(1, 0, 0, 0);
        }
      }
      const I = prim.indices !== undefined ? read(g, buffers, prim.indices).data : Float32Array.from({ length: count }, (_, i) => i);
      for (let i = 0; i < I.length; i++) idx.push(base + I[i]);
      if (!N) smoothNormals(pos, nrm, idx, base, count, I.length);
    }
  });

  const clips: Clip[] = (g.animations ?? []).map((a: any, i: number) => {
    const tracks: Track[] = [];
    let duration = 0;
    for (const ch of a.channels) {
      const path = ch.target.path;
      if (!['translation', 'rotation', 'scale'].includes(path) || !jointOf.has(ch.target.node)) continue;
      const s = a.samplers[ch.sampler];
      const times = read(g, buffers, s.input).data;
      const values = read(g, buffers, s.output).data;
      duration = Math.max(duration, times[times.length - 1] ?? 0);
      tracks.push({ joint: jointOf.get(ch.target.node)!, path, times, values, interp: s.interpolation ?? 'LINEAR' });
    }
    return { name: a.name ?? `clip${i}`, duration, tracks };
  });
  for (const c of clips) if (!travels.includes(c.name)) stayOnTheSpot(c, joints);

  return {
    joints, slots,
    positions: new Float32Array(pos), normals: new Float32Array(nrm), colors: new Float32Array(col),
    bones: new Uint16Array(bones), weights: new Float32Array(wts), indices: new Uint32Array(idx),
    ...(textures.length ? { uvs: new Float32Array(uvs), textureOf: new Float32Array(texOf), textures } : {}),
    clips,
    feet: joints.map((j) => j.name).filter((n) => /foot|ankle|toe/i.test(n)),
    // (Hints a model can carry for monet: its eye height, a share of its height, and armOut.)
    ...(typeof g.asset?.extras?.eye === 'number' ? { eye: g.asset.extras.eye } : {}),
    ...(typeof g.asset?.extras?.armOut === 'number' ? { armOut: g.asset.extras.armOut } : {}),
  };
}

/** Normals for a primitive that has none: each vertex's, from the triangles round it. */
function smoothNormals(pos: number[], nrm: number[], idx: number[], base: number, count: number, n: number) {
  const tris = idx.slice(idx.length - n);
  for (let t = 0; t < tris.length; t += 3) {
    const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
    const e1 = [0, 1, 2].map((k) => pos[b * 3 + k] - pos[a * 3 + k]), e2 = [0, 1, 2].map((k) => pos[c * 3 + k] - pos[a * 3 + k]);
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) nrm[v * 3 + k] += fn[k];
  }
  for (let v = base; v < base + count; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) nrm[v * 3 + k] /= l;
  }
}

/**
 * Root motion off: the highest joint the clip moves (the hips, usually)
 * goes back by the drift it builds up over the clip, a share at a time, so
 * it bobs and sways as before but ends where it started.
 */
function stayOnTheSpot(clip: Clip, joints: Joint[]) {
  const depth = (j: number) => { let d = 0; for (let p = joints[j].parent; p >= 0; p = joints[p].parent) d++; return d; };
  const moves = clip.tracks.filter((t) => t.path === 'translation' && t.interp !== 'CUBICSPLINE' && t.times.length > 1);
  if (!moves.length) return;
  const top = Math.min(...moves.map((t) => depth(t.joint)));
  for (const t of moves.filter((m) => depth(m.joint) === top)) {
    const n = t.times.length, v = t.values, d = t.times[n - 1] - t.times[0];
    const drift = [0, 1, 2].map((k) => v[(n - 1) * 3 + k] - v[k]);
    if (Math.hypot(...drift) < 1e-6 || d <= 0) continue;
    for (let i = 0; i < n; i++) {
      const f = (t.times[i] - t.times[0]) / d;
      for (let k = 0; k < 3; k++) v[i * 3 + k] -= drift[k] * f;
    }
  }
}
