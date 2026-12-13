/**
 * What the make-emma-* scripts share: a glb read into its JSON and binary
 * chunk, its accessors read, a primitive's pieces, a primitive cut from
 * another's triangles, PNGs made and read, and the glb written back with
 * only what it still uses.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';

/** A glb: its JSON and its binary chunk. */
export function loadGlb(path) {
  const file = readFileSync(path);
  let json, data;
  for (let at = 12; at < file.length;) {
    const len = file.readUInt32LE(at), type = file.readUInt32LE(at + 4), body = file.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942) data = Buffer.from(body);
    at += 8 + len;
  }
  return [json, data];
}

export const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPED = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array, 5121: Uint8Array };

/** Accessor i's values (a copy). */
export function read(gl, data, i) {
  const a = gl.accessors[i], v = gl.bufferViews[a.bufferView], T = TYPED[a.componentType], n = SIZE[a.type];
  if (v.byteStride && v.byteStride !== n * T.BYTES_PER_ELEMENT) throw new Error('interleaved accessors not handled');
  const off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return new T(data.buffer.slice(data.byteOffset + off, data.byteOffset + off + a.count * n * T.BYTES_PER_ELEMENT));
}

/** A primitive's vertices and triangles. */
export function readPrim(gl, data, prim) {
  const at = prim.attributes, r = (i) => read(gl, data, i);
  return { P: r(at.POSITION), N: r(at.NORMAL), UV: r(at.TEXCOORD_0), J: r(at.JOINTS_0), W: r(at.WEIGHTS_0), I: r(prim.indices) };
}

/** Its pieces (connected by triangles): each vertex's piece, and each piece's vertices. */
export function pieces(I, nv) {
  const up = Int32Array.from({ length: nv }, (_, i) => i), find = (i) => (up[i] === i ? i : (up[i] = find(up[i])));
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 2; e++) up[find(I[t + e])] = find(I[t + e + 1]);
  const of = Int32Array.from({ length: nv }, (_, i) => find(i)), all = new Map();
  of.forEach((p, v) => { if (!all.has(p)) all.set(p, []); all.get(p).push(v); });
  return { of, all };
}

/** A primitive from some of a primitive's triangles (their first index), its vertices compacted, joints mapped by `joint`, positions by `move`. */
export function subPrim(d, tris, joint = (j) => j, move = (p) => p) {
  const map = new Map(), at = (v) => { if (!map.has(v)) map.set(v, map.size); return map.get(v); };
  const I = new Uint32Array(tris.length * 3);
  tris.forEach((t, k) => { for (let c = 0; c < 3; c++) I[k * 3 + c] = at(d.I[t + c]); });
  const n = map.size, P = new Float32Array(n * 3), N = new Float32Array(n * 3), UV = new Float32Array(n * 2), J = new Uint16Array(n * 4), W = new Float32Array(n * 4);
  for (const [v, i] of map) {
    P.set(move([d.P[v * 3], d.P[v * 3 + 1], d.P[v * 3 + 2]], v), i * 3);
    N.set(d.N.subarray(v * 3, v * 3 + 3), i * 3); UV.set(d.UV.subarray(v * 2, v * 2 + 2), i * 2);
    for (let k = 0; k < 4; k++) { J[i * 4 + k] = d.W[v * 4 + k] > 0 ? joint(d.J[v * 4 + k]) : 0; W[i * 4 + k] = d.W[v * 4 + k]; }
  }
  return { P, N, UV, J, W, I, from: [...map.keys()] };
}

/** Normals for a primitive's positions and triangles: each vertex's faces', by area. */
export function normals(P, I) {
  const N = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[v + k] += n[k];
  }
  for (let v = 0; v < N.length; v += 3) { const l = Math.hypot(N[v], N[v + 1], N[v + 2]) || 1; for (let k = 0; k < 3; k++) N[v + k] /= l; }
  return N;
}

/**
 * Writing a glb back out: new primitives and images added to the binary
 * chunk, then (save) only what the primitives, the skin and the images use
 * kept, the rest dropped, and the file written.
 */
export function glbWriter(g, bin) {
  const chunks = [bin];
  let length = bin.length;
  function addView(typed, target) {
    const pad = (4 - (length % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    g.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: buf.length, ...(target ? { target } : {}) });
    chunks.push(buf); length += buf.length;
    return g.bufferViews.length - 1;
  }
  function addAccessor(typed, type, componentType, target, extra = {}) {
    g.accessors.push({ bufferView: addView(typed, target), componentType, count: typed.length / SIZE[type], type, ...extra });
    return g.accessors.length - 1;
  }
  const bounds = (P) => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { mn[i % 3] = Math.min(mn[i % 3], P[i]); mx[i % 3] = Math.max(mx[i % 3], P[i]); } return { min: mn, max: mx }; };
  /** A primitive (P N UV J W I, and C: vertex colours, if it has them) as accessors. */
  const primOf = (d, material) => ({
    attributes: {
      POSITION: addAccessor(Float32Array.from(d.P), 'VEC3', 5126, 34962, bounds(d.P)),
      NORMAL: addAccessor(Float32Array.from(d.N), 'VEC3', 5126, 34962),
      TEXCOORD_0: addAccessor(Float32Array.from(d.UV), 'VEC2', 5126, 34962),
      JOINTS_0: addAccessor(Uint16Array.from(d.J), 'VEC4', 5123, 34962),
      WEIGHTS_0: addAccessor(Float32Array.from(d.W), 'VEC4', 5126, 34962),
      ...(d.C ? { COLOR_0: addAccessor(Float32Array.from(d.C), 'VEC3', 5126, 34962) } : {}),
    },
    indices: addAccessor(Uint32Array.from(d.I), 'SCALAR', 5125, 34963),
    material,
  });
  /** A material of one flat colour (sRGB 0-255), or of an image (PNG bytes) tinted by it. */
  const material = (name, rgb = [255, 255, 255], png) => {
    const m = { name, pbrMetallicRoughness: { baseColorFactor: [...rgb.map((c) => (c / 255) ** 2.2), 1], metallicFactor: 0, roughnessFactor: 1 } };
    if (png) {
      g.images.push({ bufferView: addView(png), mimeType: 'image/png', name });
      g.textures.push({ source: g.images.length - 1 });
      m.pbrMetallicRoughness.baseColorTexture = { index: g.textures.length - 1 };
    }
    g.materials.push(m);
    return g.materials.length - 1;
  };
  function save(out) {
    const skin = g.skins[0];
    const usedAcc = new Set([skin.inverseBindMatrices]);
    for (const m of g.meshes) for (const pr of m.primitives) { Object.values(pr.attributes).forEach((a) => usedAcc.add(a)); if (pr.indices !== undefined) usedAcc.add(pr.indices); }
    const accMap = new Map([...usedAcc].sort((a, b) => a - b).map((a, k) => [a, k]));
    const usedViews = new Set([...usedAcc].map((a) => g.accessors[a].bufferView).concat(g.images.map((im) => im.bufferView)));
    const whole = Buffer.concat(chunks), packed = [];
    let packedLength = 0;
    const viewMap = new Map();
    for (const v of [...usedViews].sort((a, b) => a - b)) {
      const bv = g.bufferViews[v], pad = (4 - (packedLength % 4)) % 4;
      if (pad) { packed.push(Buffer.alloc(pad)); packedLength += pad; }
      packed.push(whole.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
      viewMap.set(v, { ...bv, byteOffset: packedLength });
      packedLength += bv.byteLength;
    }
    g.bufferViews = [...viewMap.values()];
    const viewIndex = new Map([...viewMap.keys()].map((v, k) => [v, k]));
    g.accessors = [...accMap.keys()].map((a) => ({ ...g.accessors[a], bufferView: viewIndex.get(g.accessors[a].bufferView) }));
    for (const m of g.meshes) for (const pr of m.primitives) { for (const k in pr.attributes) pr.attributes[k] = accMap.get(pr.attributes[k]); if (pr.indices !== undefined) pr.indices = accMap.get(pr.indices); }
    skin.inverseBindMatrices = accMap.get(skin.inverseBindMatrices);
    for (const im of g.images) im.bufferView = viewIndex.get(im.bufferView);
    { const pad = (4 - (packedLength % 4)) % 4; if (pad) { packed.push(Buffer.alloc(pad)); packedLength += pad; } }
    g.buffers[0].byteLength = packedLength;
    let json = Buffer.from(JSON.stringify(g), 'utf8');
    json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
    const binAll = Buffer.concat(packed);
    const header = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
    header.write('glTF', 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + binAll.length, 8);
    jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
    bh.writeUInt32LE(binAll.length, 0); bh.writeUInt32LE(0x004e4942, 4);
    writeFileSync(out, Buffer.concat([header, jh, json, bh, binAll]));
  }
  return { addView, addAccessor, primOf, material, save };
}

/** A PNG of 8-bit RGB (3) or RGBA (4) pixels, rows unfiltered. */
export function pngEncode(W, H, ch, px) {
  const raw = Buffer.alloc((W * ch + 1) * H);
  for (let y = 0; y < H; y++) Buffer.from(px.buffer, px.byteOffset + y * W * ch, W * ch).copy(raw, y * (W * ch + 1) + 1);
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'latin1'), data]), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(body)); return Buffer.concat([len, body, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A PNG's pixels (8-bit grayscale, RGB or RGBA, not interlaced): { W, H, ch, px }. */
export function pngDecode(buf) {
  let at = 8, W = 0, H = 0, ch = 0; const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), data = buf.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      W = data.readUInt32BE(0); H = data.readUInt32BE(4);
      ch = { 0: 1, 2: 3, 6: 4 }[data[9]];
      if (data[8] !== 8 || data[12] !== 0 || !ch) throw new Error('expected non-interlaced 8-bit grayscale, RGB or RGBA');
    }
    if (type === 'IDAT') idat.push(data);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), px = new Uint8Array(W * H * ch), stride = W * ch;
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[o + x - ch] : 0, b = y > 0 ? px[o - stride + x] : 0, c = x >= ch && y > 0 ? px[o - stride + x - ch] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      px[o + x] = (row[x] + pred) & 255;
    }
  }
  return { W, H, ch, px };
}

/** How far along a ray from o, direction d, it hits each of triangles `tris` (their first indices into I) of positions P that it hits. */
export function rayHits(P, I, tris, o, d) {
  const hits = [];
  for (const t of tris) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-12) continue;
    const f = 1 / det, s = [o[0] - P[a], o[1] - P[a + 1], o[2] - P[a + 2]], u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]);
    if (u < 0 || u > 1) continue;
    const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], w = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]);
    if (w < 0 || u + w > 1) continue;
    hits.push(f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]));
  }
  return hits;
}
