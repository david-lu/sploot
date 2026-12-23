import type { SplatData } from '../types';

const SH_C0 = 0.28209479177387814;

const TYPE_SIZES: Record<string, number> = {
  char: 1, uchar: 1, int8: 1, uint8: 1,
  short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4,
  float: 4, float32: 4,
  double: 8, float64: 8,
};

interface Prop {
  name: string;
  type: string;
  offset: number;
}

function reader(view: DataView, type: string, le: boolean): (o: number) => number {
  switch (type) {
    case 'char': case 'int8': return (o) => view.getInt8(o);
    case 'uchar': case 'uint8': return (o) => view.getUint8(o);
    case 'short': case 'int16': return (o) => view.getInt16(o, le);
    case 'ushort': case 'uint16': return (o) => view.getUint16(o, le);
    case 'int': case 'int32': return (o) => view.getInt32(o, le);
    case 'uint': case 'uint32': return (o) => view.getUint32(o, le);
    case 'float': case 'float32': return (o) => view.getFloat32(o, le);
    case 'double': case 'float64': return (o) => view.getFloat64(o, le);
    default: throw new Error(`sploot: unsupported PLY property type "${type}"`);
  }
}

interface Element {
  name: string;
  count: number;
  props: Prop[];
  stride: number;
  /** Byte offset of its data from the end of the header. */
  start: number;
}

/**
 * Binary PLY as written by the reference 3D Gaussian Splatting trainer
 * (x/y/z, f_dc_*, opacity, scale_*, rot_*), or compressed by PlayCanvas
 * (SuperSplat's .compressed.ply). Plain coloured point clouds
 * (red/green/blue, no scales) also load, as small round splats.
 */
export function parsePly(buffer: ArrayBuffer): SplatData {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header');
  let headerEnd = -1;
  outer: for (let i = 0; i < Math.min(bytes.length, 1 << 16); i++) {
    // A comment can mention "end_header" too. Match the directive alone.
    if (i && bytes[i - 1] !== 0x0a) continue;
    while (bytes[i] === 32 || bytes[i] === 9) i++;
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    let end = i + marker.length;
    while (bytes[end] === 32 || bytes[end] === 9) end++;
    if (end < bytes.length && bytes[end] !== 0x0d && bytes[end] !== 0x0a) continue;
    headerEnd = end;
    break;
  }
  if (headerEnd < 0) throw new Error('sploot: not a PLY file (no end_header)');
  // Skip the newline after end_header (\n or \r\n).
  if (bytes[headerEnd] === 0x0d) headerEnd++;
  if (bytes[headerEnd] === 0x0a) headerEnd++;

  const header = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  const lines = header.split(/\r?\n/);
  if (lines[0].trim() !== 'ply') throw new Error('sploot: not a PLY file');

  let format = '';
  const elements: Element[] = [];
  let listed = false;  // an element before the vertices has a list, so where they start is unknown

  for (const raw of lines) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === 'format') format = parts[1];
    else if (parts[0] === 'element') {
      const prev = elements[elements.length - 1];
      const count = Number(parts[2]);
      if (!/^\d+$/.test(parts[2]) || !Number.isSafeInteger(count)) throw new Error('sploot: invalid PLY element count');
      elements.push({ name: parts[1], count, props: [], stride: 0, start: prev ? prev.start + prev.count * prev.stride : 0 });
    } else if (parts[0] === 'property') {
      const el = elements[elements.length - 1];
      if (!el) continue;
      if (parts[1] === 'list') {
        if (el.name === 'vertex') throw new Error('sploot: list properties on vertices are not supported');
        if (!elements.some((e) => e.name === 'vertex')) listed = true;
        continue;
      }
      const size = TYPE_SIZES[parts[1]];
      if (typeof size !== 'number') throw new Error(`sploot: unsupported PLY property type "${parts[1]}"`);
      el.props.push({ name: parts[2], type: parts[1], offset: el.stride });
      el.stride += size;
    }
  }
  if (format !== 'binary_little_endian' && format !== 'binary_big_endian') {
    throw new Error(`sploot: PLY format "${format}" is not supported; use binary`);
  }
  const vertex = elements.find((e) => e.name === 'vertex');
  if (!vertex?.count) throw new Error('sploot: PLY has no vertices');
  if (listed) throw new Error('sploot: list elements before vertex are not supported');
  const le = format === 'binary_little_endian';
  const count = vertex.count;
  const stride = vertex.stride;
  const props = vertex.props;
  // Check the declared payload before allocating any per-splat arrays.
  const dataView = (element: Element) => {
    const offset = headerEnd + element.start, length = element.count * element.stride;
    if (offset + length > buffer.byteLength) throw new Error(`sploot: PLY ${element.name} data is cut short`);
    return new DataView(buffer, offset, length);
  };
  const view = dataView(vertex);
  const get = (name: string) => {
    const p = props.find((q) => q.name === name);
    return p ? { read: reader(view, p.type, le), offset: p.offset, type: p.type } : null;
  };

  const chunk = elements.find((e) => e.name === 'chunk');
  if (chunk && get('packed_position')) {
    return parseCompressed(dataView(chunk), chunk, view, vertex, le);
  }

  const px = get('x'), py = get('y'), pz = get('z');
  if (!px || !py || !pz) throw new Error('sploot: PLY has no x/y/z');

  const dc = [get('f_dc_0'), get('f_dc_1'), get('f_dc_2')];
  const rgb = [get('red'), get('green'), get('blue')];
  const op = get('opacity');
  const sx = get('scale_0'), sy = get('scale_1'), sz = get('scale_2');
  const rot = [get('rot_0'), get('rot_1'), get('rot_2'), get('rot_3')];
  const hasScale = sx && sy && sz;
  const hasRot = rot.every(Boolean);
  // Any finite float32 or integer quaternion fits safely when squared
  // in float64. Keep the scaled norm for double-precision PLY properties.
  const doubleRot = rot.some(r => r?.type === 'double' || r?.type === 'float64');

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const colors = new Uint8Array(count * 4);

  const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

  // Plain RGB point clouds usually store positions as float32 and colours
  // as bytes. Read those directly, respecting property order and padding.
  if (!hasScale && !hasRot && !op && !dc.some(Boolean) &&
      [px, py, pz].every(p => p.type === 'float' || p.type === 'float32') &&
      rgb.every(p => p?.type === 'uchar' || p?.type === 'uint8')) {
    const [r, g, b] = rgb.map(p => p!.offset);
    for (let i = 0; i < count; i++) {
      const o = i * stride;
      positions[i * 3 + 0] = view.getFloat32(o + px.offset, le);
      positions[i * 3 + 1] = view.getFloat32(o + py.offset, le);
      positions[i * 3 + 2] = view.getFloat32(o + pz.offset, le);
      colors[i * 4 + 0] = view.getUint8(o + r);
      colors[i * 4 + 1] = view.getUint8(o + g);
      colors[i * 4 + 2] = view.getUint8(o + b);
      colors[i * 4 + 3] = 255;
      rotations[i * 4] = 1;
    }
    fillPointCloudScales(positions, scales, count);
    return { count, positions, scales, rotations, colors };
  }

  for (let i = 0; i < count; i++) {
    const o = i * stride;
    positions[i * 3 + 0] = px.read(o + px.offset);
    positions[i * 3 + 1] = py.read(o + py.offset);
    positions[i * 3 + 2] = pz.read(o + pz.offset);

    for (let c = 0; c < 3; c++) {
      const d = dc[c];
      const r = rgb[c];
      let v = 128;
      if (d) v = (0.5 + SH_C0 * d.read(o + d.offset)) * 255;
      else if (r) {
        const raw = r.read(o + r.offset);
        if (r.type === 'ushort' || r.type === 'uint16') v = raw / 257;
        else if (r.type.startsWith('float') || r.type === 'double') v = raw * 255;
        else v = raw;
      }
      colors[i * 4 + c] = clamp255(v);
    }
    colors[i * 4 + 3] = op ? clamp255(255 / (1 + Math.exp(-op.read(o + op.offset)))) : 255;

    if (hasScale) {
      scales[i * 3 + 0] = Math.exp(sx.read(o + sx.offset));
      scales[i * 3 + 1] = Math.exp(sy.read(o + sy.offset));
      scales[i * 3 + 2] = Math.exp(sz.read(o + sz.offset));
    }

    if (hasRot) {
      const w = rot[0]!.read(o + rot[0]!.offset);
      const x = rot[1]!.read(o + rot[1]!.offset);
      const y = rot[2]!.read(o + rot[2]!.offset);
      const z = rot[3]!.read(o + rot[3]!.offset);
      const n = (doubleRot ? Math.hypot(w, x, y, z) : Math.sqrt(w * w + x * x + y * y + z * z)) || 1;
      rotations[i * 4 + 0] = w / n;
      rotations[i * 4 + 1] = x / n;
      rotations[i * 4 + 2] = y / n;
      rotations[i * 4 + 3] = z / n;
    } else {
      rotations[i * 4 + 0] = 1;
    }
  }

  if (!hasScale) fillPointCloudScales(positions, scales, count);

  return { count, positions, scales, rotations, colors };
}

/**
 * PlayCanvas's compressed PLY: splats in chunks of 256, each chunk with the
 * range of its positions, (log) scales and colours, and each splat those
 * packed into 32-bit words as fractions of its chunk's range: position and
 * scale 11/10/11 bits, colour and opacity 8 bits each, and rotation as its
 * largest component's index and the other three in 10 bits each.
 * Spherical harmonics past the base colour (the `sh` element) are skipped.
 */
function parseCompressed(chunkView: DataView, chunk: Element, view: DataView, vertex: Element, le: boolean): SplatData {
  const count = vertex.count;
  if (chunk.count < Math.ceil(count / 256)) throw new Error('sploot: compressed PLY has fewer chunks than its splats need');
  const cp = (name: string) => chunk.props.find((p) => p.name === name && (p.type === 'float' || p.type === 'float32'))?.offset ?? -1;
  const ranges = ['min_x', 'min_y', 'min_z', 'max_x', 'max_y', 'max_z',
    'min_scale_x', 'min_scale_y', 'min_scale_z', 'max_scale_x', 'max_scale_y', 'max_scale_z',
    'min_r', 'min_g', 'min_b', 'max_r', 'max_g', 'max_b'].map(cp);
  if (ranges.slice(0, 12).some((o) => o < 0)) throw new Error('sploot: compressed PLY chunks lack position or scale ranges');
  const hasColorRange = ranges.slice(12).every((o) => o >= 0);
  const vp = (name: string) => {
    const p = vertex.props.find((q) => q.name === name);
    if (!p || (p.type !== 'uint' && p.type !== 'uint32')) throw new Error(`sploot: compressed PLY has no ${name}`);
    return p.offset;
  };
  const oPos = vp('packed_position'), oRot = vp('packed_rotation'), oScale = vp('packed_scale'), oColor = vp('packed_color');

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const colors = new Uint8Array(count * 4);
  const range = new Float32Array(18);
  const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  const SQRT1_2 = Math.SQRT1_2;

  for (let i = 0; i < count; i++) {
    if ((i & 255) === 0) {
      const c = i >>> 8;
      const base = c * chunk.stride;
      for (let k = 0; k < 18; k++) range[k] = ranges[k] >= 0 ? chunkView.getFloat32(base + ranges[k], le) : 0;
    }
    const o = i * vertex.stride;
    const pos = view.getUint32(o + oPos, le);
    const sc = view.getUint32(o + oScale, le);
    const col = view.getUint32(o + oColor, le);
    const rot = view.getUint32(o + oRot, le);

    const fx = (pos >>> 21) / 2047, fy = ((pos >>> 11) & 1023) / 1023, fz = (pos & 2047) / 2047;
    positions[i * 3 + 0] = range[0] + (range[3] - range[0]) * fx;
    positions[i * 3 + 1] = range[1] + (range[4] - range[1]) * fy;
    positions[i * 3 + 2] = range[2] + (range[5] - range[2]) * fz;

    const sx = (sc >>> 21) / 2047, sy = ((sc >>> 11) & 1023) / 1023, sz = (sc & 2047) / 2047;
    scales[i * 3 + 0] = Math.exp(range[6] + (range[9] - range[6]) * sx);
    scales[i * 3 + 1] = Math.exp(range[7] + (range[10] - range[7]) * sy);
    scales[i * 3 + 2] = Math.exp(range[8] + (range[11] - range[8]) * sz);

    // Colour is 0.5 + SH_C0 * f_dc (as plain PLY's is), opacity already through its sigmoid.
    for (let k = 0; k < 3; k++) {
      const f = ((col >>> (24 - 8 * k)) & 255) / 255;
      const v = hasColorRange ? range[12 + k] + (range[15 + k] - range[12 + k]) * f : f;
      colors[i * 4 + k] = clamp255(v * 255);
    }
    colors[i * 4 + 3] = col & 255;

    // The three smaller components lie within ±1/√2; the largest is what's left.
    const a = (((rot >>> 20) & 1023) / 1023 - 0.5) * 2 * SQRT1_2;
    const b = (((rot >>> 10) & 1023) / 1023 - 0.5) * 2 * SQRT1_2;
    const d = ((rot & 1023) / 1023 - 0.5) * 2 * SQRT1_2;
    const m = Math.sqrt(Math.max(0, 1 - (a * a + b * b + d * d)));
    const largest = rot >>> 30;
    // In w, x, y, z order (rot_0..rot_3) as PlayCanvas packs them, the same as ours.
    // Insert m in its original slot without allocating a tuple per vertex.
    rotations[i * 4 + 0] = largest === 0 ? m : a;
    rotations[i * 4 + 1] = largest === 0 ? a : largest === 1 ? m : b;
    rotations[i * 4 + 2] = largest === 2 ? m : largest < 2 ? b : d;
    rotations[i * 4 + 3] = largest === 3 ? m : d;
  }
  return { count, positions, scales, rotations, colors };
}

/** Give a bare point cloud a sensible splat size from its average spacing. */
function fillPointCloudScales(positions: Float32Array, scales: Float32Array, count: number) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  // Points are mostly on surfaces, so spacing ~ extent / sqrt(N).
  const s = (extent / Math.sqrt(Math.max(count, 1))) * 0.6;
  scales.fill(s);
}
