/**
 * Bakes a pack of building models into the one small .glb soar draws its buildings from
 * (public/city/buildings.glb; see src/city.ts). Made for "Post-Apocalyptic City Buildings" (a Sketchfab download:
 * nine buildings, each a Building, a Rebar and a Window mesh, sharing three materials), and for anything laid out
 * the same way: top-level nodes named Building1, Building2..., each with meshes under it.
 * Leave the openings clear: the Window meshes hold both the dark panes and the broken glass.
 *
 *   node scripts/bake-city.mjs path/to/Post-Apocalyptic_City_Buildings.gltf [public/city/buildings.glb]
 *
 * Each building is stood upright in metres with the middle of its foot at the origin, and kept three times: as it
 * is modelled but for what can go unnoticed (lod0, for near, and what the game's physics hits), at about a third of its triangles (lod1, further off),
 * and at about a tenth (lod2, for the hundreds far away). Only the base colour textures are kept (the game's light is plain), at 1024 px, as WebP. The meshes are
 * named b<n>_<part>_lod<k>.
 *
 * Needs (not in package.json: only this script uses them):
 *   npm i --no-save @gltf-transform/core @gltf-transform/functions @gltf-transform/extensions meshoptimizer sharp
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, textureCompress, transformMesh, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const [src, out = 'public/city/buildings.glb'] = process.argv.slice(2);
if (!src) { console.error('usage: node scripts/bake-city.mjs pack.gltf [out.glb]'); process.exit(1); }
await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(src);
const root = doc.getRoot();

// Only the base colour is kept: the other textures go, and what points at them.
for (const m of root.listMaterials()) {
  m.setMetallicRoughnessTexture(null).setNormalTexture(null).setOcclusionTexture(null).setEmissiveTexture(null);
  m.setMetallicFactor(0).setRoughnessFactor(1);
}
for (const c of root.listCameras()) c.dispose();

// The buildings: every node named Building<n> with meshes under it. Each mesh into the world's terms (metres,
// y up), then all of a building's moved so the middle of its foot is the origin.
const buildings = new Map();
const scene = root.listScenes()[0];
scene.traverse((node) => {
  const mesh = node.getMesh();
  if (!mesh) return;
  const m = /^Building(\d+)_([A-Za-z]+)/.exec(node.getName() || mesh.getName() || '');
  if (!m || m[2].toLowerCase() === 'window') return;
  transformMesh(mesh, node.getWorldMatrix());
  for (const p of mesh.listPrimitives()) p.setAttribute('TANGENT', null);
  if (!buildings.has(m[1])) buildings.set(m[1], []);
  buildings.get(m[1]).push({ part: m[2].toLowerCase(), mesh });
});
const fresh = doc.createScene('buildings');
for (const [n, parts] of buildings) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const { mesh } of parts) for (const p of mesh.listPrimitives()) {
    const a = p.getAttribute('POSITION'), mn = a.getMin([]), mx = a.getMax([]);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], mn[k]); hi[k] = Math.max(hi[k], mx[k]); }
  }
  const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2, 1];
  for (const { part, mesh } of parts) {
    transformMesh(mesh, move);
    mesh.setName(`b${n}_${part}_lod0`);
    fresh.addChild(doc.createNode(mesh.getName()).setMesh(mesh));
    // (The middle and far ones: copies, to be cut down further below.)
    for (const lod of [1, 2]) {
      const far = doc.createMesh(`b${n}_${part}_lod${lod}`);
      for (const p of mesh.listPrimitives()) {
        const q = doc.createPrimitive().setMaterial(p.getMaterial()).setMode(p.getMode()).setIndices(p.getIndices()?.clone() ?? null);
        for (const s of p.listSemantics()) q.setAttribute(s, p.getAttribute(s).clone());
        far.addPrimitive(q);
      }
      fresh.addChild(doc.createNode(far.getName()).setMesh(far));
    }
  }
  console.log(`building ${n}: ${(hi[0] - lo[0]).toFixed(1)} x ${(hi[1] - lo[1]).toFixed(1)} x ${(hi[2] - lo[2]).toFixed(1)} m`);
}
for (const s of root.listScenes()) if (s !== fresh) s.dispose();
root.setDefaultScene(fresh);
await doc.transform(prune());

// Fewer triangles for each level of detail.
const count = () => root.listMeshes().reduce((t, m) => t + m.listPrimitives().reduce((u, p) => u + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0), 0);
const before = count();
await doc.transform(weld());
const tally = {};
for (const mesh of root.listMeshes()) {
  const lod = +mesh.getName().slice(-1);
  for (const p of mesh.listPrimitives()) {
    const idx = p.getIndices(), pos = p.getAttribute('POSITION');
    const all = new Uint32Array(idx.getArray()), at = new Float32Array(pos.getArray());
    // Near: what can go without the surface moving more than a hundredth of the building's size. Middle and far:
    // about a third and a tenth of the triangles, still the careful way (edges collapsed only where the surface stays
    // put, so flat walls stay flat), allowed across the texture's seams (Permissive), and with the small loose
    // pieces (rubble, rebar) that can't be made out that far off dropped whole (Prune). (Not simplifySloppy: it
    // merges vertices on a grid, whatever surface they're on, and makes a mess of the walls.)
    const [res] = lod
      ? MeshoptSimplifier.simplify(all, at, 3, Math.floor((all.length / 3) * (lod === 1 ? 0.3 : 0.1)) * 3, lod === 1 ? 0.015 : 0.04, ['Prune', 'Permissive'])
      : MeshoptSimplifier.simplify(all, at, 3, Math.floor((all.length / 3) * 0.5) * 3, 0.01);
    idx.setArray(new Uint32Array(res));
    tally[`lod${lod}`] = (tally[`lod${lod}`] ?? 0) + res.length / 3;
  }
}
console.log('triangles:', tally);
await doc.transform(prune(), dedup());
// (Vertices no triangle uses any more are dropped by weld's compaction on the way out.)
await doc.transform(weld(), reorder({ encoder: MeshoptEncoder }), quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 12 }));
await doc.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
mkdirSync(dirname(out), { recursive: true });
await io.write(out, doc);
console.log(`${out}: ${buildings.size} buildings, ${Math.round(before)} triangles to ${Math.round(count())}`);
