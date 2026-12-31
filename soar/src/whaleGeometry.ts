import * as THREE from 'three';

/** A joint's parent, then its rest position in model space. */
export type WhaleJoint = [parent: number, x: number, y: number, z: number];

/** Read `public/characters/whale.bin`, which scripts/bake-whale.py writes.
 * Little-endian throughout:
 *   three Uint32: the counts of vertices, indices and joints;
 *   four Float32 for each joint: its parent, then its rest position;
 *   six Float32: the two corners of the box that positions span;
 *   Uint16 × 3 positions, Uint16 × 2 UVs, then Uint16 indices;
 *   Int8 × 3 normals, then Uint8 × 3 skin: two joints and the second's
 *   share out of 255.
 * The nose points along +Z. A vertex repeats only along the seams between
 * the eight sheets of the colour map, so the surface is closed once those
 * are matched by position. */
export function whaleGeometry(data: ArrayBuffer) {
  const [vertices, indices, jointCount] = new Uint32Array(data, 0, 3);
  let at = 12;
  const joints: WhaleJoint[] = [];
  const rest = new Float32Array(data, at, 4 * jointCount);
  for (let i = 0; i < jointCount; i++) joints.push([rest[4 * i], rest[4 * i + 1], rest[4 * i + 2], rest[4 * i + 3]]);
  at += 16 * jointCount;
  const box = new Float32Array(data, at, 6);
  at += 24;
  const packed = new Uint16Array(data, at, 3 * vertices);
  at += 6 * vertices;
  const sheet = new Uint16Array(data, at, 2 * vertices);
  at += 4 * vertices;
  const index = new Uint16Array(data, at, indices);
  at += 2 * indices;
  const facing = new Int8Array(data, at, 3 * vertices);
  at += 3 * vertices;
  const skin = new Uint8Array(data, at, 3 * vertices);

  const positions = new Float32Array(3 * vertices), normals = new Float32Array(3 * vertices);
  const uv = new Float32Array(2 * vertices);
  const skinIndex = new Uint16Array(4 * vertices), skinWeight = new Float32Array(4 * vertices);
  for (let i = 0; i < vertices; i++) {
    for (let c = 0; c < 3; c++) {
      positions[3 * i + c] = box[c] + (box[3 + c] - box[c]) * packed[3 * i + c] / 65535;
      normals[3 * i + c] = facing[3 * i + c] / 127;
    }
    uv[2 * i] = sheet[2 * i] / 65535;
    uv[2 * i + 1] = sheet[2 * i + 1] / 65535;
    const blend = skin[3 * i + 2] / 255;
    skinIndex[4 * i] = skin[3 * i];
    skinIndex[4 * i + 1] = skin[3 * i + 1];
    skinWeight[4 * i] = 1 - blend;
    skinWeight[4 * i + 1] = blend;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  geometry.setIndex(new THREE.BufferAttribute(index.slice(), 1));
  return { geometry, joints };
}

/** For the far side of the collision mesh, stand each vertex in for the
 * first one in its cell that faces the same way. Matching the facing
 * keeps the two sides of a fin apart. Both copies of a seam vertex land
 * in one group, which closes the seams. */
export function coarseVertices(geometry: THREE.BufferGeometry, cell = 4) {
  const { position, normal } = geometry.attributes;
  const coarse = new Uint32Array(position.count), first = new Map<number, number>();
  for (let i = 0; i < position.count; i++) {
    const x = normal.getX(i), y = normal.getY(i), z = normal.getZ(i);
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    const face = ax > ay && ax > az ? (x < 0 ? 0 : 1) : ay > az ? (y < 0 ? 2 : 3) : z < 0 ? 4 : 5;
    const key = (((Math.floor(position.getX(i) / cell) + 512) * 1024 + Math.floor(position.getY(i) / cell) + 512) * 1024
      + Math.floor(position.getZ(i) / cell) + 512) * 6 + face;
    let corner = first.get(key);
    if (corner === undefined) first.set(key, corner = i);
    coarse[i] = corner;
  }
  return coarse;
}
