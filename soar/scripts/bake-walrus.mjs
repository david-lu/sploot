// Run from soar with npm run bake:walrus when the procedural skin changes.
// Only indices are baked. The original vertices carry every pose and blink.
import { writeFile } from 'node:fs/promises';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false } });
try {
  const { walrusGeometry } = await server.ssrLoadModule('/src/walrusGeometry.ts');
  const geometry = walrusGeometry();
  const full = new Uint32Array(geometry.index.array);
  const { position, normal, color, skinIndex, skinWeight } = geometry.attributes;
  if (position.count > 65535) throw Error('Walrus detail needs 32-bit indices');
  // Match weights by bone, since adjacent vertices can store the same
  // joint in different slots at the shoulder, heel and neck.
  let bones = 0;
  for (const joint of skinIndex.array) bones = Math.max(bones, joint + 1);
  // Give changes in the surface normal enough weight to retain the
  // curve of the tusks even where the ivory is nearly uniform.
  const weights = [0.08, 0.08, 0.08, 0.1, 0.1, 0.1, ...Array(bones).fill(0.1)];
  const attributes = new Float32Array(position.count * weights.length);
  for (let i = 0; i < position.count; i++) {
    const start = i * weights.length;
    for (let c = 0; c < 3; c++) {
      attributes[start + c] = normal.getComponent(i, c);
      attributes[start + 3 + c] = color.getComponent(i, c);
    }
    for (let c = 0; c < skinIndex.itemSize; c++) {
      attributes[start + 6 + skinIndex.getComponent(i, c)] += skinWeight.getComponent(i, c);
    }
  }
  await MeshoptSimplifier.ready;
  function reduce(triangles, error) {
    const [indices, actual] = MeshoptSimplifier.simplifyWithAttributes(full, position.array, 3,
      attributes, weights.length, weights, null, triangles * 3, error, ['ErrorAbsolute']);
    console.log(indices.length / 3, 'triangles, error', actual);
    return indices;
  }
  const middle = reduce(14000, 0.007), far = reduce(3500, 0.028);
  const header = new Uint32Array([position.count, full.length, middle.length, far.length]);
  const data = new Uint16Array(2 * header.length + middle.length + far.length);
  data.set(new Uint16Array(header.buffer));
  data.set(middle, 2 * header.length);
  data.set(far, 2 * header.length + middle.length);
  await writeFile('public/characters/walrus-lods.bin', data);
} finally {
  await server.close();
}
