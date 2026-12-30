// Run from soar with npm run bake:fey after changing Monet's model.
// Bake indices only. The chase mesh still uses the original vertex data.
import { readFile, writeFile } from 'node:fs/promises';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({});
const file = await readFile('../monet/public/characters/fey.glb');
const gltf = await new GLTFLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), '');
await MeshoptSimplifier.ready;
const blocks = [];
gltf.scene.traverse(mesh => {
  if (!mesh.isSkinnedMesh || !['hair', 'guards', 'wraps'].includes(mesh.material.name)) return;
  const { position, normal, uv, skinIndex, skinWeight } = mesh.geometry.attributes;
  const full = new Uint32Array(mesh.geometry.index.array);
  if (position.count > 65535) throw Error('Fey detail needs 32-bit indices');
  // Preserve bends, UVs and the weight gradients down a strand. Adjacent
  // joints in the hair chains use consecutive numbers. Reuse channels
  // across disconnected locks to stay below meshoptimizer's 32 attributes.
  const channels = 16;
  const weights = [0.012, 0.012, 0.012, 0.085, 0.085, ...Array(channels).fill(0.05)];
  const attrs = new Float32Array(position.count * weights.length);
  for (let i = 0; i < position.count; i++) {
    const start = i * weights.length;
    for (let c = 0; c < 3; c++) attrs[start + c] = normal.getComponent(i, c);
    for (let c = 0; c < 2; c++) attrs[start + 3 + c] = uv.getComponent(i, c);
    for (let c = 0; c < skinIndex.itemSize; c++) {
      attrs[start + 5 + skinIndex.getComponent(i, c) % channels] += skinWeight.getComponent(i, c);
    }
  }
  const [kept, error] = MeshoptSimplifier.simplifyWithAttributes(full, position.array, 3,
    attrs, weights.length, weights, null, 3 * Math.floor(full.length / 18), 0.0036, ['ErrorAbsolute']);
  console.log(mesh.material.name, full.length / 3, '→', kept.length / 3, 'triangles, error', error);
  // Original vertex count, original index count, new count, then 16-bit indices.
  blocks.push(Buffer.from(new Uint32Array([position.count, full.length, kept.length]).buffer),
    Buffer.from(new Uint16Array(kept).buffer));
});
if (blocks.length !== 6) throw Error('Fey material layout changed');
await writeFile('../soar2/engine/fey-distance.bin', Buffer.concat(blocks));
