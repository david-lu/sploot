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

/**
 * Binary PLY as written by the reference 3D Gaussian Splatting trainer
 * (x/y/z, f_dc_*, opacity, scale_*, rot_*). Plain coloured point clouds
 * (red/green/blue, no scales) also load, as small round splats.
 */
export function parsePly(buffer: ArrayBuffer): SplatData {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header');
  let headerEnd = -1;
  outer: for (let i = 0; i < Math.min(bytes.length, 1 << 16); i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    headerEnd = i + marker.length;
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
  let count = 0;
  let inVertex = false;
  let stride = 0;
  let preVertexBytes = 0; // bytes of elements declared before "vertex"
  let seenVertex = false;
  let pendingElement: { count: number; size: number } | null = null;
  const props: Prop[] = [];

  for (const raw of lines) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === 'format') format = parts[1];
    else if (parts[0] === 'element') {
      if (pendingElement && !seenVertex) preVertexBytes += pendingElement.count * pendingElement.size;
      pendingElement = null;
      inVertex = parts[1] === 'vertex';
      if (inVertex) {
        count = parseInt(parts[2], 10);
        seenVertex = true;
      } else if (!seenVertex) {
        pendingElement = { count: parseInt(parts[2], 10), size: 0 };
      }
    } else if (parts[0] === 'property') {
      if (parts[1] === 'list') {
        if (inVertex) throw new Error('sploot: list properties on vertices are not supported');
        if (pendingElement) throw new Error('sploot: list elements before vertex are not supported');
        continue;
      }
      const size = TYPE_SIZES[parts[1]];
      if (!size) throw new Error(`sploot: unsupported PLY property type "${parts[1]}"`);
      if (inVertex) {
        props.push({ name: parts[2], type: parts[1], offset: stride });
        stride += size;
      } else if (pendingElement) {
        pendingElement.size += size;
      }
    }
  }

  if (format !== 'binary_little_endian' && format !== 'binary_big_endian') {
    throw new Error(`sploot: PLY format "${format}" is not supported; use binary`);
  }
  const le = format === 'binary_little_endian';
  const view = new DataView(buffer, headerEnd + preVertexBytes);
  const get = (name: string) => {
    const p = props.find((q) => q.name === name);
    return p ? { read: reader(view, p.type, le), offset: p.offset, type: p.type } : null;
  };

  const px = get('x'), py = get('y'), pz = get('z');
  if (!px || !py || !pz) throw new Error('sploot: PLY has no x/y/z');

  const dc = [get('f_dc_0'), get('f_dc_1'), get('f_dc_2')];
  const rgb = [get('red'), get('green'), get('blue')];
  const op = get('opacity');
  const sc = [get('scale_0'), get('scale_1'), get('scale_2')];
  const rot = [get('rot_0'), get('rot_1'), get('rot_2'), get('rot_3')];
  const hasScale = sc.every(Boolean);
  const hasRot = rot.every(Boolean);

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const rotations = new Float32Array(count * 4);
  const colors = new Uint8Array(count * 4);

  const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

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
      for (let c = 0; c < 3; c++) scales[i * 3 + c] = Math.exp(sc[c]!.read(o + sc[c]!.offset));
    } else {
      scales[i * 3 + 0] = scales[i * 3 + 1] = scales[i * 3 + 2] = NaN; // filled below
    }

    if (hasRot) {
      let w = rot[0]!.read(o + rot[0]!.offset);
      let x = rot[1]!.read(o + rot[1]!.offset);
      let y = rot[2]!.read(o + rot[2]!.offset);
      let z = rot[3]!.read(o + rot[3]!.offset);
      const n = Math.hypot(w, x, y, z) || 1;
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
