/**
 * Run from soar with the same offline dependencies as bake-city.mjs.
 *   node scripts/bake-facades.mjs [public/city/buildings.glb] [public/city/facades.glb]
 * The planes, coverage and painted plaster share one file.
 */
import { resolve } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { paintFacades } from './facade-paint.mjs';
import { bakeFacade } from './facade-geometry.mjs';

const [src = 'public/city/buildings.glb', out = 'public/city/facades.glb'] = process.argv.slice(2);
if (resolve(src) === resolve(out)) throw Error('Use a separate output file for the façades.');
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const source = await io.read(src);
const doc = new Document(), scene = doc.createScene('Facades'), buffer = doc.createBuffer();
doc.createExtension(EXTTextureWebP).setRequired(true);
const attr = (type, array) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(array);
// Filter the repeating photograph down to the density of the 2× wall raster.
// One repeat spans roughly 12 m on the original buildings.
const photoSize = 96;
const photos = new Map();
async function wallTexture(body) {
  const material = body.getMaterial(), info = material.getBaseColorTextureInfo();
  const map = material.getBaseColorTexture();
  if (!photos.has(map)) {
    const image = await sharp(map.getImage()).resize(photoSize, photoSize).removeAlpha().raw().toBuffer();
    photos.set(map, image);
  }
  const transform = info.getExtension('KHR_texture_transform');
  const [sx, sy] = transform?.getScale() ?? [1, 1];
  const [ox, oy] = transform?.getOffset() ?? [0, 0];
  const angle = transform?.getRotation() ?? 0, c = Math.cos(angle), s = Math.sin(angle);
  const coords = body.getAttribute('TEXCOORD_' + (transform?.getTexCoord() ?? info.getTexCoord()));
  const uv = new Float32Array(coords.getCount() * 2);
  for (let i = 0; i < coords.getCount(); i++) {
    const [u, v] = coords.getElement(i, []);
    uv[2 * i] = ox + c * sx * u - s * sy * v;
    uv[2 * i + 1] = oy + s * sx * u + c * sy * v;
  }
  return { uv, image: photos.get(map), size: photoSize };
}

let count = 0, pixels = 0;
for (const node of source.getRoot().listNodes()) {
  const id = /^(b\d+)_building_lod0$/.exec(node.getName())?.[1];
  if (!id) continue;
  const [body] = node.getMesh().listPrimitives();
  const pos = body.getAttribute('POSITION'), matrix = node.getWorldMatrix();
  const vertices = new Float32Array(pos.getCount() * 3);
  for (let i = 0; i < pos.getCount(); i++) {
    const [x, y, z] = pos.getElement(i, []);
    for (let k = 0; k < 3; k++) vertices[3 * i + k] = matrix[k] * x + matrix[k + 4] * y + matrix[k + 8] * z + matrix[k + 12];
  }
  const { position, normal, uv, uv1, index, rgba, width, height } =
    bakeFacade(vertices, body.getIndices().getArray(), await wallTexture(body));
  if (!index.length) throw Error('No façade planes found for ' + id);
  // The paint pass sees only the finished facade image, including its openings.
  const paint = paintFacades(rgba, width);
  // Keep the original and painted cutouts together for the Brushwork slider.
  const image = await sharp(paint, { raw: { width, height, channels: 3 } }).webp({ lossless: true, effort: 5 }).toBuffer();
  const atlas = doc.createTexture(id).setImage(image).setMimeType('image/webp');
  const material = doc.createMaterial().setDoubleSided(true).setBaseColorTexture(atlas);
  material.getBaseColorTextureInfo().setTexCoord(1);
  const walls = doc.createPrimitive().setMaterial(material)
    .setAttribute('POSITION', attr('VEC3', Float32Array.from(position)))
    .setAttribute('NORMAL', attr('VEC3', Float32Array.from(normal)))
    .setAttribute('TEXCOORD_0', attr('VEC2', Float32Array.from(uv)))
    .setAttribute('TEXCOORD_1', attr('VEC2', Float32Array.from(uv1)))
    .setIndices(attr('SCALAR', Uint16Array.from(index)));
  scene.addChild(doc.createNode(id).setMesh(doc.createMesh().addPrimitive(walls)));
  count += index.length / 3;
  pixels += width * height;
  console.log(id, index.length / 3, width, height);
}
if (!count) throw Error('No near building meshes found.');
await io.write(out, doc);
console.log(out, count, 'triangles,', pixels, 'mask texels');
