"""
Gaussian splat files to plain arrays, as the viewer's loaders read them
(src/loaders): binary PLY from the reference 3DGS trainer, PlayCanvas's
compressed PLY, antimatter15's and Polycam's .splat, and Niantic's .spz.

Every loader returns a SplatData: positions (n, 3), scales (n, 3; linear
standard deviations), rotations (n, 4; unit quaternions w, x, y, z) and
colors (n, 4; 0-255, alpha is the opacity), in the file's own frame, which
for a 3DGS capture is right-down-front (Y down).
"""
import gzip
import os

import numpy as np

SH_C0 = 0.28209479177387814


class SplatData:
    __slots__ = ('positions', 'scales', 'rotations', 'colors')

    def __init__(self, positions, scales, rotations, colors):
        self.positions = np.ascontiguousarray(positions, dtype=np.float32)
        self.scales = np.ascontiguousarray(scales, dtype=np.float32)
        self.rotations = np.ascontiguousarray(rotations, dtype=np.float32)
        self.colors = np.ascontiguousarray(colors, dtype=np.uint8)

    @property
    def count(self):
        return len(self.positions)

    def take(self, index):
        return SplatData(self.positions[index], self.scales[index], self.rotations[index], self.colors[index])


def _bytes255(v):
    return np.clip(np.round(v), 0, 255).astype(np.uint8)


def _unit(q):
    n = np.linalg.norm(q, axis=1, keepdims=True)
    n[n == 0] = 1
    return q / n


PLY_TYPES = {
    'char': 'i1', 'int8': 'i1', 'uchar': 'u1', 'uint8': 'u1',
    'short': 'i2', 'int16': 'i2', 'ushort': 'u2', 'uint16': 'u2',
    'int': 'i4', 'int32': 'i4', 'uint': 'u4', 'uint32': 'u4',
    'float': 'f4', 'float32': 'f4', 'double': 'f8', 'float64': 'f8',
}


def parse_ply(buf):
    end = -1
    for marker in (b'\nend_header\n', b'\nend_header\r\n'):
        at = buf.find(marker, 0, 1 << 16)
        if at >= 0:
            end = at + len(marker)
            break
    if end < 0 or not buf.startswith(b'ply'):
        raise ValueError('not a PLY file')
    fmt = ''
    elements = []
    for raw in buf[:end].decode('ascii', 'replace').splitlines():
        parts = raw.split()
        if not parts:
            continue
        if parts[0] == 'format':
            fmt = parts[1]
        elif parts[0] == 'element':
            elements.append({'name': parts[1], 'count': int(parts[2]), 'props': [], 'list': False})
        elif parts[0] == 'property' and elements:
            el = elements[-1]
            if parts[1] == 'list':
                el['list'] = True
                continue
            if parts[1] not in PLY_TYPES:
                raise ValueError('unsupported PLY property type "%s"' % parts[1])
            el['props'].append((parts[2], parts[1]))
    if fmt not in ('binary_little_endian', 'binary_big_endian'):
        raise ValueError('PLY format "%s" is not supported; use binary' % fmt)
    order = '<' if fmt == 'binary_little_endian' else '>'

    arrays = {}
    offset = end
    for el in elements:
        if el['list']:
            if el['name'] == 'vertex':
                raise ValueError('list properties on vertices are not supported')
            if 'vertex' not in arrays:
                raise ValueError('list elements before vertex are not supported')
            break
        dtype = np.dtype([(name, order + PLY_TYPES[t]) for name, t in el['props']])
        size = el['count'] * dtype.itemsize
        if offset + size > len(buf):
            raise ValueError('PLY %s data is cut short' % el['name'])
        arrays[el['name']] = np.frombuffer(buf, dtype=dtype, count=el['count'], offset=offset)
        offset += size
    v = arrays.get('vertex')
    if v is None or not len(v):
        raise ValueError('PLY has no vertices')
    names = v.dtype.names
    if 'chunk' in arrays and 'packed_position' in names:
        return _parse_compressed_ply(arrays['chunk'], v)
    if not all(k in names for k in 'xyz'):
        raise ValueError('PLY has no x/y/z')

    n = len(v)
    positions = np.stack([v['x'], v['y'], v['z']], axis=1).astype(np.float32)
    colors = np.full((n, 4), 128, dtype=np.uint8)
    for c, (dc, plain) in enumerate((('f_dc_0', 'red'), ('f_dc_1', 'green'), ('f_dc_2', 'blue'))):
        if dc in names:
            colors[:, c] = _bytes255((0.5 + SH_C0 * v[dc].astype(np.float64)) * 255)
        elif plain in names:
            a = v[plain]
            scale = 1 / 257 if a.dtype.kind == 'u' and a.dtype.itemsize == 2 else 255 if a.dtype.kind == 'f' else 1
            colors[:, c] = _bytes255(a.astype(np.float64) * scale)
    if 'opacity' in names:
        colors[:, 3] = _bytes255(255 / (1 + np.exp(-v['opacity'].astype(np.float64))))
    else:
        colors[:, 3] = 255
    if all(('scale_%d' % k) in names for k in range(3)):
        scales = np.exp(np.stack([v['scale_%d' % k] for k in range(3)], axis=1).astype(np.float64))
    else:
        # A bare point cloud: points are mostly on surfaces, so spacing ~ extent / sqrt(n).
        extent = float(np.max(positions.max(axis=0) - positions.min(axis=0))) or 1.0
        scales = np.full((n, 3), extent / np.sqrt(max(n, 1)) * 0.6)
    if all(('rot_%d' % k) in names for k in range(4)):
        rotations = _unit(np.stack([v['rot_%d' % k] for k in range(4)], axis=1).astype(np.float64))
    else:
        rotations = np.zeros((n, 4))
        rotations[:, 0] = 1
    return SplatData(positions, scales, rotations, colors)


def _parse_compressed_ply(chunk, v):
    """PlayCanvas's compressed PLY: chunks of 256 splats, each packed into its chunk's ranges."""
    n = len(v)
    need = ['min_x', 'min_y', 'min_z', 'max_x', 'max_y', 'max_z',
            'min_scale_x', 'min_scale_y', 'min_scale_z', 'max_scale_x', 'max_scale_y', 'max_scale_z']
    if any(k not in chunk.dtype.names for k in need):
        raise ValueError('compressed PLY chunks lack position or scale ranges')
    if len(chunk) * 256 < n:
        raise ValueError('compressed PLY has fewer chunks than its splats need')
    of = np.arange(n) >> 8

    def rng(k):
        return chunk[k].astype(np.float64)[of]

    def unpack111011(word):
        word = word.astype(np.uint32)
        return (word >> 21) / 2047.0, ((word >> 11) & 1023) / 1023.0, (word & 2047) / 2047.0

    positions = np.empty((n, 3))
    scales = np.empty((n, 3))
    for k, (axis, f) in enumerate(zip('xyz', unpack111011(v['packed_position']))):
        positions[:, k] = rng('min_' + axis) + (rng('max_' + axis) - rng('min_' + axis)) * f
    for k, (axis, f) in enumerate(zip('xyz', unpack111011(v['packed_scale']))):
        scales[:, k] = np.exp(rng('min_scale_' + axis) + (rng('max_scale_' + axis) - rng('min_scale_' + axis)) * f)
    col = v['packed_color'].astype(np.uint32)
    ranged = all(k in chunk.dtype.names for k in ('min_r', 'min_g', 'min_b', 'max_r', 'max_g', 'max_b'))
    colors = np.empty((n, 4), dtype=np.uint8)
    for k, ch in enumerate('rgb'):
        f = ((col >> (24 - 8 * k)) & 255) / 255.0
        if ranged:
            f = rng('min_' + ch) + (rng('max_' + ch) - rng('min_' + ch)) * f
        colors[:, k] = _bytes255(f * 255)
    colors[:, 3] = col & 255
    rot = v['packed_rotation'].astype(np.uint32)
    s = np.sqrt(0.5)
    small = np.stack([(((rot >> sh) & 1023) / 1023.0 - 0.5) * 2 * s for sh in (20, 10, 0)], axis=1)
    largest = (rot >> 30).astype(np.int64)
    m = np.sqrt(np.maximum(0, 1 - np.sum(small * small, axis=1)))
    rotations = np.empty((n, 4))
    for k in range(4):
        # The three stored components fill the slots other than the largest, in order.
        idx = np.clip(k - (largest < k), 0, 2)
        rotations[:, k] = np.where(largest == k, m, small[np.arange(n), idx])
    return SplatData(positions, scales, rotations, colors)


def parse_splat(buf):
    polycam = buf[:5] == b'splat'
    start = 64 if polycam else 0
    if polycam:
        if len(buf) < 64:
            raise ValueError('Polycam header is cut short')
        count = int(np.frombuffer(buf, dtype='<u4', count=1, offset=6)[0])
    else:
        if len(buf) % 32:
            raise ValueError('.splat file is cut short')
        count = len(buf) // 32
    if not count:
        raise ValueError('empty .splat file')
    if start + count * 32 > len(buf):
        raise ValueError('.splat file is cut short')
    row = np.dtype([('pos', '<f4', 3), ('scale', '<f4', 3), ('rgba', 'u1', 4), ('rot', 'u1', 4)])
    a = np.frombuffer(buf, dtype=row, count=count, offset=start)
    rotations = _unit((a['rot'].astype(np.float64) - 128) / 128)
    return SplatData(a['pos'], a['scale'], rotations, a['rgba'])


SPZ_MAGIC = 0x5053474e  # "NGSP"
SPZ_COORDINATE_SYSTEM = 0xadbe0003
SPZ_FRAMES = ['LDB', 'RDB', 'LUB', 'RUB', 'LDF', 'RDF', 'LUF', 'RUF', 'LFD', 'RFD', 'LFU', 'RFU', 'LBD', 'RBD', 'LBU', 'RBU']
SPZ_DIRS = {'R': (1, 0, 0), 'L': (-1, 0, 0), 'D': (0, 1, 0), 'U': (0, -1, 0), 'F': (0, 0, 1), 'B': (0, 0, -1)}
SPZ_SH_BYTES = [0, 9, 24, 45, 72]


def parse_spz(buf):
    if buf[:2] == b'\x1f\x8b':
        return _spz_legacy(gzip.decompress(buf))
    if len(buf) < 16 or int.from_bytes(buf[:4], 'little') != SPZ_MAGIC:
        raise ValueError('not an SPZ file')
    return _spz_zstd(buf) if int.from_bytes(buf[4:8], 'little') >= 4 else _spz_legacy(buf)


def _u32(buf, o):
    return int.from_bytes(buf[o:o + 4], 'little')


def _spz_frame(buf, start, end):
    o = start
    while o + 8 <= end:
        kind, length = _u32(buf, o), _u32(buf, o + 4)
        if kind == SPZ_COORDINATE_SYSTEM and length >= 4 and o + 12 <= end:
            c = _u32(buf, o + 8)
            return c if 1 <= c <= 16 else 4
        o += 8 + length
    return 4


def _spz_legacy(raw):
    if len(raw) < 16 or _u32(raw, 0) != SPZ_MAGIC:
        raise ValueError('not an SPZ file')
    version = _u32(raw, 4)
    if not 1 <= version <= 3:
        raise ValueError("SPZ version %d isn't supported" % version)
    n = _u32(raw, 8)
    sh_degree, fractional, flags = raw[12], raw[13], raw[14]
    sizes = [n * (6 if version == 1 else 9), n, n * 3, n * 3, n * (4 if version >= 3 else 3)]
    o = 16
    parts = []
    for size in sizes:
        parts.append(np.frombuffer(raw, dtype=np.uint8, count=size, offset=o) if o + size <= len(raw) else None)
        o += size
    o += n * (SPZ_SH_BYTES[sh_degree] if sh_degree < len(SPZ_SH_BYTES) else 0)
    if o > len(raw) or any(p is None for p in parts):
        raise ValueError('SPZ file is cut short')
    frame = _spz_frame(raw, o, len(raw)) if flags & 2 else 4
    return _spz_decode(version, n, fractional, frame, *parts)


def _spz_zstd(buf):
    if len(buf) < 32:
        raise ValueError('SPZ file is cut short')
    version = _u32(buf, 4)
    if version != 4:
        raise ValueError("SPZ version %d isn't supported" % version)
    n = _u32(buf, 8)
    fractional, flags, streams = buf[13], buf[14], buf[15]
    toc = _u32(buf, 16)
    if n == 0:
        return SplatData(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 4)), np.zeros((0, 4)))
    if streams < 5:
        raise ValueError('SPZ file has too few arrays')
    if toc < 32 or toc + streams * 16 > len(buf):
        raise ValueError('SPZ table of contents is cut short')
    frame = _spz_frame(buf, 32, toc) if flags & 2 else 4
    try:
        import zstandard
    except ImportError as e:
        raise ValueError('SPZ version 4 needs the zstandard module, which this Blender lacks') from e
    o = toc + streams * 16
    parts = []
    for s, stride in enumerate((9, 1, 3, 3, 4)):  # positions, alphas, colours, scales, rotations; SH skipped
        size = int.from_bytes(buf[toc + s * 16:toc + s * 16 + 8], 'little')
        plain = int.from_bytes(buf[toc + s * 16 + 8:toc + s * 16 + 16], 'little')
        if not size or o + size > len(buf):
            raise ValueError('SPZ file is cut short')
        if plain != n * stride:
            raise ValueError('invalid SPZ array size')
        data = zstandard.ZstdDecompressor().decompress(buf[o:o + size], max_output_size=plain)
        parts.append(np.frombuffer(data, dtype=np.uint8))
        o += size
    return _spz_decode(version, n, fractional, frame, *parts)


def _quat_of(m):
    """The unit quaternion (w, x, y, z) of a 3x3 rotation matrix."""
    t = m[0][0] + m[1][1] + m[2][2]
    if t > 0:
        s = 2 * np.sqrt(t + 1)
        return (s / 4, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s)
    if m[0][0] > m[1][1] and m[0][0] > m[2][2]:
        s = 2 * np.sqrt(1 + m[0][0] - m[1][1] - m[2][2])
        return ((m[2][1] - m[1][2]) / s, s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s)
    if m[1][1] > m[2][2]:
        s = 2 * np.sqrt(1 + m[1][1] - m[0][0] - m[2][2])
        return ((m[0][2] - m[2][0]) / s, (m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s)
    s = 2 * np.sqrt(1 + m[2][2] - m[0][0] - m[1][1])
    return ((m[1][0] - m[0][1]) / s, (m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4)


def _spz_decode(version, n, fractional, frame, pos, alpha, color, scale, rot):
    # From the file's named frame to right-down-front, the frame of a 3DGS .ply.
    name = SPZ_FRAMES[frame - 1] if 1 <= frame <= 16 else 'RUB'
    m = np.array([SPZ_DIRS[k] for k in name], dtype=np.float64).T
    pw, px, py, pz = _quat_of(m * np.linalg.det(m))

    if version == 1:
        p = np.frombuffer(pos.tobytes(), dtype='<f2').reshape(n, 3).astype(np.float64)
    else:
        b = pos.reshape(n, 3, 3).astype(np.int32)
        x = b[:, :, 0] | (b[:, :, 1] << 8) | (b[:, :, 2] << 16)
        x = np.where(x & 0x800000, x - 0x1000000, x)
        p = x / float(1 << fractional)
    positions = p @ m.T
    scales = np.exp(scale.reshape(n, 3).astype(np.float64) / 16 - 10)
    colors = np.empty((n, 4), dtype=np.uint8)
    # Colours are SH DC scaled by 0.15 around 0.5; shown as 0.5 + C0 * dc.
    colors[:, :3] = _bytes255((0.5 + SH_C0 * (color.reshape(n, 3) / 255.0 - 0.5) / 0.15) * 255)
    colors[:, 3] = alpha[:n]

    q = np.zeros((n, 4))  # x, y, z, w
    if version >= 3:
        # Smallest three: the largest component's index in the top 2 bits, then
        # the other three (last first) as 9-bit magnitudes and a sign bit.
        c = np.frombuffer(rot.tobytes(), dtype='<u4').astype(np.uint64)
        largest = (c >> 30).astype(np.int64)
        total = np.zeros(n)
        for k in (3, 2, 1, 0):
            skip = largest == k
            val = np.sqrt(0.5) * (c & 511).astype(np.float64) / 511
            signed = np.where((c >> 9) & 1, -val, val)
            q[:, k] = np.where(skip, 0, signed)
            total += np.where(skip, 0, val * val)
            c = np.where(skip, c, c >> 10)
        q[np.arange(n), largest] = np.sqrt(np.maximum(0, 1 - total))
    else:
        q[:, :3] = rot.reshape(n, 3) / 127.5 - 1
        q[:, 3] = np.sqrt(np.maximum(0, 1 - np.sum(q[:, :3] ** 2, axis=1)))
    x, y, z, w = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
    rotations = np.stack([
        pw * w - px * x - py * y - pz * z,
        pw * x + px * w + py * z - pz * y,
        pw * y - px * z + py * w + pz * x,
        pw * z + px * y - py * x + pz * w,
    ], axis=1)
    return SplatData(positions, scales, rotations, colors)


def parse(buf, name=''):
    """Any supported file, told apart by its content and then its name."""
    if buf[:3] == b'ply':
        return parse_ply(buf)
    if buf[:2] == b'\x1f\x8b' or (len(buf) >= 4 and int.from_bytes(buf[:4], 'little') == SPZ_MAGIC):
        return parse_spz(buf)
    ext = os.path.splitext(name)[1].lower()
    if ext == '.spz':
        return parse_spz(buf)
    if ext == '.ply':
        return parse_ply(buf)
    return parse_splat(buf)


def load(path):
    with open(path, 'rb') as f:
        buf = f.read()
    data = parse(buf, path)
    ok = np.isfinite(data.positions).all(axis=1) & np.isfinite(data.scales).all(axis=1)
    return data if ok.all() else data.take(np.nonzero(ok)[0])
