// npm run test:loaders. All binary fixtures are constructed in memory.
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { parsePly, parseSplatBuffer, parseSpz } from '../dist/sploot.js';

function ply(header, bytes) {
  const prefix = new TextEncoder().encode('ply\n' + header + 'end_header\n');
  const buffer = new ArrayBuffer(prefix.length + bytes);
  new Uint8Array(buffer).set(prefix);
  return new DataView(buffer, prefix.length);
}

const props = (type, names) => names.map(name => 'property ' + type + ' ' + name + '\n').join('');
const xyz = props('float', ['x', 'y', 'z']);

// Choose colour encodings per channel. A DC value takes priority over RGB.
for (const le of [true, false]) {
  const format = 'format binary_' + (le ? 'little' : 'big') + '_endian 1.0\n';
  const point = ply(format + 'element vertex 1\n' + xyz +
    'property uchar red\nproperty ushort green\nproperty double blue\nproperty float f_dc_0\n', 27);
  point.setFloat32(4, -7, le);
  point.setUint8(12, 17);
  point.setUint16(13, 257 * 85, le);
  point.setFloat64(15, .75, le);
  point.setFloat32(23, 0, le);
  const plain = parsePly(point.buffer);
  assert.deepEqual([...plain.positions], [0, -7, 0]);
  assert.deepEqual([...plain.colors], [128, 85, 191, 255]);
  assert.deepEqual([...plain.rotations], [1, 0, 0, 0]);
  assert.ok(plain.scales.every(x => x === Math.fround(.6)));

  // A plain RGB cloud with reordered properties, padding and an odd stride.
  const rgb = ply(format + 'element vertex 2\nproperty uchar blue\nproperty float32 z\n' +
    'property ushort ignored\nproperty uint8 red\nproperty float x\nproperty uchar green\nproperty float y\n', 34);
  for (let i = 0; i < 2; i++) {
    const o = i * 17;
    rgb.setUint8(o, 5 + i);
    rgb.setFloat32(o + 1, -1 - i, le);
    rgb.setUint8(o + 7, 80 + i);
    rgb.setFloat32(o + 8, i, le);
    rgb.setUint8(o + 12, 255 - i);
    rgb.setFloat32(o + 13, 7 + i, le);
  }
  const cloud = parsePly(rgb.buffer);
  assert.deepEqual([...cloud.positions], [0, 7, -1, 1, 8, -2]);
  assert.deepEqual([...cloud.colors], [80, 255, 5, 255, 81, 254, 6, 255]);
  assert.deepEqual([...cloud.rotations], [1, 0, 0, 0, 1, 0, 0, 0]);
  assert.ok(cloud.scales.every(x => x > 0 && x === cloud.scales[0]));

  // Four float32 components can be squared directly. Float64 data can
  // also contain values whose squares overflow or underflow.
  for (const [type, width, magnitude] of [['float', 4, 1], ['double', 8, 1e250], ['float64', 8, 1e-220]]) {
    const q = ply(format + 'element vertex 1\n' + xyz + props(type, ['rot_0', 'rot_1', 'rot_2', 'rot_3']), 12 + 4 * width);
    q['setFloat' + width * 8](12, magnitude * 3, le);
    q['setFloat' + width * 8](12 + width, -magnitude * 4, le);
    assert.deepEqual(parsePly(q.buffer).rotations, new Float32Array([.6, -.8, 0, 0]));
  }

  // Packed rotations can omit any of the four components.
  const chunk = 'element chunk 1\n' + props('float', ['min_x', 'min_y', 'min_z', 'max_x', 'max_y', 'max_z',
    'min_scale_x', 'min_scale_y', 'min_scale_z', 'max_scale_x', 'max_scale_y', 'max_scale_z']);
  const packed = props('uint', ['packed_position', 'packed_rotation', 'packed_scale', 'packed_color']);
  const compressed = ply(format + chunk + 'element vertex 4\n' + packed, 48 + 4 * 16);
  const codes = [450, 650, 430];
  for (let i = 0; i < 4; i++) {
    compressed.setUint32(48 + 16 * i + 4, i << 30 | codes[0] << 20 | codes[1] << 10 | codes[2], le);
  }
  const { rotations } = parsePly(compressed.buffer);
  const values = codes.map(code => (code / 1023 - .5) * Math.SQRT2);
  const missing = Math.sqrt(1 - values.reduce((sum, v) => sum + v*v, 0));
  for (let i = 0; i < 4; i++) {
    const expected = values.slice();
    expected.splice(i, 0, missing);
    assert.deepEqual(rotations.slice(4*i, 4*i+4), new Float32Array(expected));
  }
  const incomplete = ply(format + chunk + 'element vertex 257\n' + packed, 48 + 257 * 16);
  assert.throws(() => parsePly(incomplete.buffer), /fewer chunks/);
}

// Exercise every byte code and both signed limits of 24-bit coordinates.
// The default SPZ frame flips y and z on import.
for (const version of [2, 3]) {
  const n = 256, data = new Uint8Array(16 + n * (version === 2 ? 19 : 20));
  data.set([78, 71, 83, 80, version, 0, 0, 0, 0, 1, 0, 0, 0, 12]);
  data.set([0xff,0xff,0x7f, 0,0,0x80, 0xff,0xff,0xff], 16);
  for (let i = 0; i < n; i++) {
    data[16 + n * 10 + i * 3] = i;
    data[16 + n * 13 + i * 3] = i;
  }
  const gzip = Uint8Array.from(gzipSync(data));
  const result = await parseSplatBuffer(gzip.buffer);
  assert.deepEqual([...result.positions.slice(0, 3)], [0x7fffff / 4096, 2048, 1 / 4096]);
  for (let i = 0; i < n; i++) {
    const color = (0.5 + (0.28209479177387814 * (i / 255 - 0.5)) / 0.15) * 255;
    assert.equal(result.colors[4*i], Math.max(0, Math.min(255, Math.round(color))));
    assert.equal(result.scales[3*i], Math.fround(Math.exp(i / 16 - 10)));
  }
  for (const bits of [31, 32]) {
    data[13] = bits;
    assert.equal((await parseSpz(data.buffer)).positions[0], Math.fround(0x7fffff * 2 ** -bits));
  }
}

console.log('PLY and SPZ decoding passed');
