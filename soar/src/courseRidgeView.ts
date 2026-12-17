import * as T from 'three';
import { random } from './world';

const { smoothstep } = T.MathUtils;

// A worn trail dips under the bridge and divides round the high outcrop.
function trail(x: number, z: number) {
  const bend = 30 + Math.sin(z * 0.46 - 1) * 0.7 + Math.sin(z * 0.83) * 0.25;
  const split = 7.1 * smoothstep(z, 53, 65) * (1 - smoothstep(z, 65, 75));
  return Math.abs(Math.abs(x - bend) - split);
}

export function ridgeView(scene: T.Scene, geo: T.BufferGeometry, meadow: boolean) {
  const rnd = random(532);
  const { position, normal } = geo.attributes;
  const colors = new Float32Array(position.count * 3);
  const moss = new T.Color(0x739b52), sun = new T.Color(0xc6cf6c), dirt = new T.Color(0xe0c795);
  const rock = new T.Color(0x767483), face = new T.Color(0xb69e86), cap = new T.Color(0xdac589);
  const paint = new T.Color();
  let shade = 1;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    if (meadow) {
      const green = 0.45 + 0.21 * Math.sin(x * 1.7 + z) + 0.16 * Math.sin(1.2 * z - x) + 0.18 * rnd();
      paint.copy(moss).lerp(sun, green).lerp(dirt, 1 - smoothstep(trail(x, z) + 0.38 * rnd(), 0.94, 1.95));
      paint.multiplyScalar(0.82 + 0.18 * smoothstep(y, -1.4, 1.6));
    } else {
      // Keep the stone's fracture planes readable even on a shaded face.
      if (i % 3 === 0) shade = 0.85 + 0.23 * rnd();
      paint.copy(rock).lerp(face, smoothstep(y + 0.2 * x - 6, -1.5, 8))
        .lerp(cap, smoothstep(normal.getY(i), 0.55, 0.98) * 0.87).multiplyScalar(shade);
    }
    paint.toArray(colors, 3 * i);
  }
  geo.setAttribute('color', new T.BufferAttribute(colors, 3));
  const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true }));
  mesh.castShadow = mesh.receiveShadow = true;
  scene.add(mesh);
  if (!meadow) return;

  // Small tufts root on the actual triangles, clear of the walking line.
  const points: number[] = [], blades: number[] = [], tri = geo.index!;
  const root = new T.Vector3(), temp = new T.Vector3();
  for (let i = 0; i < tri.count; i += 3) {
    if (rnd() > 0.36) continue;
    root.set(0, 0, 0);
    for (let j = 0; j < 3; j++) root.addScaledVector(temp.fromBufferAttribute(position, tri.getX(i + j)), 1 / 3);
    const { x, y, z } = root;
    if (trail(x, z) < 1.5 || z < 30) continue;
    const h = 0.08 + rnd() ** 2 * 0.26;
    const straw = rnd() < 0.2;
    for (let j = -2; j <= 2; j++) {
      const angle = rnd() * 6.28, dx = Math.cos(angle) * 0.034, dz = Math.sin(angle) * 0.034;
      points.push(x - dx, y - 0.03, z - dz, x + dx, y - 0.03, z + dz,
        x + 0.055 * j + 0.04, y + h * (0.65 + rnd() * 0.6), z + dz * 4);
      paint.set(straw ? 0xe8b053 : 0x639349);
      blades.push(...paint.toArray(), ...paint.toArray(), ...paint.set(straw ? 0xffe9a1 : 0xc4d853).toArray());
    }
  }
  const grass = new T.BufferGeometry();
  grass.setAttribute('position', new T.Float32BufferAttribute(points, 3));
  grass.setAttribute('color', new T.Float32BufferAttribute(blades, 3));
  const tufts = new T.Mesh(grass, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }));
  tufts.receiveShadow = true;
  scene.add(tufts);
}
