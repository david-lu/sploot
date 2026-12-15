/**
 * Run from soar with Mint's CC0 GLBs in one directory (see README).
 * Uses the same offline tools as bake-city.mjs.
 *   node scripts/bake-rooftops.mjs path/to/models
 */
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { prune, quantize, reorder, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = new Document(), buffer = doc.createBuffer(), scene = doc.createScene();
await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);

// Keep the source paint and normal maps. Both levels and both halves of
// each articulated model share them. Lighting comes from the city's shader.
async function read(name, dimensions) {
  const src = await io.read(process.argv[2] + '/sci-fi-' + name + '.glb');
  const p = src.getRoot().listMeshes()[0].listPrimitives()[0];
  const copy = t => doc.createTexture().setImage(t.getImage()).setMimeType(t.getMimeType());
  const paint = doc.createMaterial(name).setMetallicFactor(0)
    .setBaseColorTexture(copy(p.getMaterial().getBaseColorTexture()))
    .setNormalTexture(copy(p.getMaterial().getNormalTexture()));
  const g = new THREE.BufferGeometry();
  for (const [key, semantic] of [['position', 'POSITION'], ['normal', 'NORMAL'], ['uv', 'TEXCOORD_0']]) {
    const a = p.getAttribute(semantic);
    g.setAttribute(key, new THREE.BufferAttribute(a.getArray(), a.getElementSize()));
  }
  g.setIndex(new THREE.BufferAttribute(p.getIndices().getArray(), 1));
  g.computeBoundingBox();
  const { min, max } = g.boundingBox;
  const scale = dimensions.map((d, i) => d / (max.getComponent(i) - min.getComponent(i)));
  g.translate(-(max.x + min.x) / 2, -min.y, -(max.z + min.z) / 2).scale(...scale);
  return [g, paint];
}

function add(name, g, paint) {
  const attr = (array, type) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const p = doc.createPrimitive().setMaterial(paint);
  if (g.index) p.setIndices(attr(g.index.array, 'SCALAR'));
  for (const [key, semantic] of [['position', 'POSITION'], ['normal', 'NORMAL'], ['uv', 'TEXCOORD_0'], ['color', 'COLOR_0']]) {
    const a = g.attributes[key];
    if (a) p.setAttribute(semantic, attr(a.array, 'VEC' + a.itemSize));
  }
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(p)));
}

// Cut the one-piece model at a horizontal seam. Interpolate all attributes
// on the crossing edges so the paint lines up exactly when the lid shuts.
function split(g, height, seal = false) {
  const { position, normal, uv } = g.attributes;
  const vertex = i => [...position.array.slice(3 * i, 3 * i + 3), ...normal.array.slice(3 * i, 3 * i + 3), uv.getX(i), uv.getY(i)];
  const sides = [[], []];
  for (let i = 0; i < g.index.count; i += 3) {
    const tri = Array.from(g.index.array.subarray(i, i + 3), vertex);
    const polys = [[], []], seam = [];
    let a = tri[2];
    for (const b of tri) {
      if ((a[1] < height) !== (b[1] < height)) {
        const t = (height - a[1]) / (b[1] - a[1]);
        const cut = a.map((x, i) => x + t * (b[i] - x));
        for (const poly of polys) poly.push(cut);
        seam.push(cut);
      }
      polys[Number(b[1] >= height)].push(b);
      a = b;
    }
    for (const [k, poly] of polys.entries()) {
      for (let j = 2; j < poly.length; j++) sides[k].push(poly[0], poly[j - 1], poly[j]);
      if (!seal || !seam.length) continue;
      // Recess the liner behind the metal lip on both halves of the case.
      // Sample the strap and dark inset from the original texture.
      const sign = k ? -1 : 1, depth = k ? 0.065 : 0.26;
      const [u, v] = seam;
      if ((u[2] * v[0] - u[0] * v[2]) * sign < 0) seam.reverse();
      const rim = ([x, , z]) => [x, height, z, 0, sign, 0, 0.36, 0.035];
      const inside = seam.map(([x, , z]) => [x * 0.85, height, z * 0.8]);
      const wall = ([x, , z], h) => [x, h, z, -x, 0, -z, 0.68, 0.23];
      const floor = ([x, , z]) => [x, height - sign * depth, z, 0, sign, 0, 0.83, 0.35];
      const strip = ([a, b], [c, d]) => sides[k].push(a, b, c, c, b, d);
      strip(seam.map(rim), inside.map(rim));
      strip(inside.map(p => wall(p, height)), inside.map(p => wall(p, height - sign * depth)));
      sides[k].push(floor([0, 0, 0]), ...inside.map(floor));
    }
  }
  return sides.map(vs => {
    const part = new THREE.BufferGeometry()
      .setAttribute('position', new THREE.Float32BufferAttribute(vs.flatMap(v => v.slice(0, 3)), 3))
      .setAttribute('normal', new THREE.Float32BufferAttribute(vs.flatMap(v => v.slice(3, 6)), 3))
      .setAttribute('uv', new THREE.Float32BufferAttribute(vs.flatMap(v => v.slice(6)), 2));
    part.normalizeNormals();
    return part;
  });
}

add('cargo', ...await read('cargo-crate', [10.5, 5.5, 5.2]));
add('generator', ...await read('power-generator', [3.2, 4.22, 2]));
add('relay', ...await read('tech-pillar', [2, 4.1, 2]));
const [antenna, steel] = await read('antenna-dish', [6.5, 8.73, 4.4]);
// The mast is half a metre behind the centre of the reflector's bounds.
const [feet, dish] = split(antenna.translate(0, 0, 0.49), 2.5);
add('base', feet, steel);
add('dish', dish, steel);
const [toolbox, orange] = await read('repair-toolbox', [1.9, 1.2, 1.2]);
const [tray, lid] = split(toolbox, 0.8, true);
add('chest', tray, orange);
add('lid', lid.translate(0, -0.8, 0.57), orange);

await doc.transform(weld());
for (const mesh of doc.getRoot().listMeshes()) {
  const name = mesh.getName() + 'Far';
  const p = mesh.listPrimitives()[0];
  const indices = p.getIndices(), all = new Uint32Array(indices.getArray());
  const [small] = MeshoptSimplifier.simplify(all, p.getAttribute('POSITION').getArray(), 3,
    Math.floor(all.length * 0.12 / 3) * 3, 0.025, ['Permissive', 'Prune']);
  const far = p.clone().setIndices(indices.clone().setArray(small));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(far)));
  console.log(mesh.getName(), all.length / 3, small.length / 3);
}

function tint(g, hex) {
  const c = new THREE.Color(hex);
  const a = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
  for (let i = 0; i < a.count; i++) a.setXYZ(i, c.r, c.g, c.b);
  g.deleteAttribute('uv');
  return g.setAttribute('color', a);
}

// A copper strap holds three offcuts together. The top plate still has
// its bolt holes and a torn corner. Only visible up close, as the lid opens.
const plate = new THREE.Shape([
  [-0.38, -0.16], [0.27, -0.16], [0.23, -0.08], [0.38, -0.05],
  [0.32, 0.02], [0.4, 0.16], [-0.32, 0.16], [-0.38, 0.1],
].map(([x, y]) => new THREE.Vector2(x, y)));
for (const y of [-0.075, 0.075]) plate.holes.push(new THREE.Path().absarc(-0.27, y, 0.039, 0, Math.PI * 2, true));
const top = new THREE.ExtrudeGeometry(plate, { depth: 0.055, bevelEnabled: false, curveSegments: 6 });
const bar = (w, h, d) => new THREE.BoxGeometry(w, h, d).toNonIndexed();
const scraps = mergeGeometries([
  tint(bar(0.72, 0.065, 0.36).rotateY(0.16).translate(0.04, -0.065, 0), 0x74899b),
  tint(bar(0.86, 0.065, 0.27).rotateY(-0.22), 0xa05434),
  tint(top.rotateX(-Math.PI / 2).translate(0, 0.0325, 0), 0xc2d1d4),
  ...[-1, 1].flatMap(s => [
    tint(bar(0.1, 0.02, 0.42).translate(-0.04, 0.103 * s - 0.005, 0), 0xef9b3e),
    tint(bar(0.1, 0.19, 0.02).translate(-0.04, -0.005, s * 0.2), 0xd17830),
  ]),
]);
add('metalScraps', scraps.rotateX(0.45).rotateZ(0.25), doc.createMaterial('metalScraps').setMetallicFactor(0));

// Leave positions in metres so instance transforms can use the baked pivots.
await doc.transform(prune(), weld(), reorder({ encoder: MeshoptEncoder }),
  quantize({ pattern: /^(NORMAL|TEXCOORD_0|COLOR_0)$/, quantizeTexcoord: 13 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 88 }));
doc.createExtension(EXTMeshoptCompression).setRequired(true)
  .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write('public/city/rooftops.glb', doc);
