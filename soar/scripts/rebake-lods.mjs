/**
 * Remakes the middle and far versions (lod1, lod2) of soar's baked buildings (public/city/buildings.glb) from the
 * near one (lod0) already in it, the careful way: edges collapsed only where the surface stays where it was (so a
 * flat wall stays a flat wall), and the small loose pieces (rubble, rebar) that can't be made out at that distance
 * dropped whole, in place of the vertices merged on a grid that bake-city.mjs's first version did. Textures are
 * left as they are.
 *
 *   node scripts/rebake-lods.mjs public/city/buildings.glb [out.glb]
 *   node scripts/rebake-lods.mjs public/city/buildings.glb preview.glb --visibility
 *
 * --visibility tries an exterior shell at the input file's current triangle
 * counts. Use --visibility=35,12 to keep 35% and 12% of the full triangles.
 *
 * Needs (as bake-city.mjs): npm i --no-save @gltf-transform/core @gltf-transform/functions @gltf-transform/extensions meshoptimizer
 */
import { resolve } from 'node:path';
import { exteriorIndices, rankExterior } from './building-visibility.mjs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, dequantize, prune, quantize, reorder, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const [src, out = src, option] = process.argv.slice(2);
const visibility = option?.match(/^--visibility(?:=(\d+),(\d+))?$/);
const shares = visibility?.[1] ? [100, Number(visibility[1]), Number(visibility[2])] : null;
if (!src || out.startsWith('--') || (option && !visibility) || process.argv.length > 5 ||
    (visibility && resolve(src) === resolve(out)) ||
    (shares && !(shares[1] <= 100 && shares[1] >= shares[2] && shares[2] > 0))) {
  console.error('usage: node scripts/rebake-lods.mjs buildings.glb [out.glb] [--visibility[=middle,far]]');
  console.error('For --visibility use a separate output file and optional percentages to keep, e.g. --visibility=35,12.');
  process.exit(1);
}
await MeshoptDecoder.ready; await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(src);
await doc.transform(dequantize());
const root = doc.getRoot();
const nodes = new Map(root.listNodes().map((n) => [n.getName(), n]));

/** Each version: its share of the near one's triangles, and how far (a share of the mesh's size) its surface may move. */
const LODS = { 1: { keep: 0.6, error: 0.015 }, 2: { keep: 0.2, error: 0.04 } };
const tally = {};
const rankings = new Map();
for (const [name, node] of nodes) {
  // Older bakes still contain panes at all three distances.
  if (name.includes('_window_')) { node.dispose(); continue; }
  const m = /^b\d+_([a-z]+)_lod([12])$/.exec(name);
  if (!m || !node.getMesh()) continue;
  if (visibility && m[1] !== 'building') continue;
  const near = nodes.get(name.replace(/lod\d$/, 'lod0'));
  if (!near?.getMesh()) continue;
  const lod = +m[2], { keep, error } = LODS[lod];
  // (In the near one's own space: its matrix with its geometry.)
  node.setMatrix(near.getMatrix());
  const farPrims = node.getMesh().listPrimitives(), nearPrims = near.getMesh().listPrimitives();
  nearPrims.forEach((p, i) => {
    const q = farPrims[i];
    for (const s of p.listSemantics()) q.setAttribute(s, p.getAttribute(s).clone());
    const indices = new Uint32Array(p.getIndices().getArray());
    const positions = new Float32Array(p.getAttribute('POSITION').getArray());
    const target = Math.floor((indices.length / 3) * keep) * 3;
    let res;
    if (visibility) {
      // Current buildings are uniformly scaled and y-up in their local space.
      if (!rankings.has(p)) rankings.set(p, rankExterior(positions, indices));
      const budget = shares ? Math.floor(indices.length / 3 * shares[lod] / 100) : q.getIndices().getCount() / 3;
      res = exteriorIndices(indices, rankings.get(p), budget);
    } else {
      [res] = MeshoptSimplifier.simplify(indices, positions, 3, target, error, ['Prune', 'Permissive']);
    }
    q.setIndices(p.getIndices().clone().setArray(new Uint32Array(res)));
    const t = (tally[`lod${lod} ${m[1]}`] ??= { from: 0, to: 0 });
    t.from += indices.length / 3; t.to += res.length / 3;
  });
}
console.table(Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, { ...v, kept: `${Math.round((100 * v.to) / v.from)}%` }])));
await doc.transform(prune(), dedup(), weld(), reorder({ encoder: MeshoptEncoder }), quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 12 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(out, doc);
console.log(`${out} written`);
