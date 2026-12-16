import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { charcoalMaterial } from './charcoal';
import type { Vec3 } from './world';

/** One metre from the nose (+Z) to the tips of the fork. A dark mantle,
 * a flash of gold along the lateral line and a pearl belly. */
function fishGeometry(detail: 'near' | 'far') {
  const far = detail === 'far';
  const positions: number[] = [], colours: number[] = [], indices: number[] = [];
  const ink = 0x163249, blue = 0x21617b, jade = 0x39a29e, gold = 0xffbc50;
  const pearl = 0xffedc1, coral = 0xe55830, vermilion = 0xb83623;
  function point(p: Vec3, paint: number) {
    new THREE.Color(paint).toArray(colours, positions.length);
    positions.push(...p);
    return positions.length / 3 - 1;
  }
  function fin(a: Vec3, b: Vec3, c: Vec3, root: number, tip: number) {
    indices.push(point(a, root), point(b, root), point(c, tip));
  }

  // Sections from snout to tail stock, with a hard edge between painted bands.
  // In the distance, two full sections and pointed ends keep the silhouette.
  // Keep the gold stripe, belly and fins separate at both levels so their
  // colours and lighting normals never interpolate into the back.
  const sections = far ? [
    [0.28, 0.084, 0.137, 0.009], [-0.095, 0.073, 0.123, 0.006],
  ] : [
    // z, half breadth, half depth, centre height
    [0.47, 0, 0.012, 0.009], [0.34, 0.066, 0.096, 0.012],
    [0.17, 0.084, 0.139, 0.006], [-0.025, 0.072, 0.124, 0.005],
    [-0.195, 0.036, 0.063, 0.014], [-0.31, 0, 0.033, 0.012],
  ];
  const profile = far ? [[0, 1], [1, 0.12], [1, -0.07], [0, -1]]
    : [[0, 1], [0.81, 0.63], [1, 0.12], [1, -0.07], [0.76, -0.66], [0, -1]];
  const bands = far ? [[ink, 0x328985], [gold, gold], [pearl, 0xffce8d]]
    : [[ink, blue], [blue, jade], [gold, gold], [pearl, 0xffce8d], [pearl, pearl]];
  for (const side of [-1, 1]) {
    for (let i = 0; i < bands.length; i++) {
      const start = positions.length / 3;
      for (let j = 0; j < sections.length; j++) {
        const [z, w, h, y] = sections[j];
        for (let k = 0; k < 2; k++) {
          const [u, v] = profile[i + k];
          point([side * w * u, y + h * v, z], bands[i][k]);
        }
        const n = positions.length / 3 - 2;
        if (j) indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
      }
      if (far) {
        const paint = [blue, gold, pearl][i];
        indices.push(start, point([0, 0.009, 0.47], paint), start + 1);
        indices.push(start + 2, start + 3, point([0, 0.012, -0.31], paint));
      }
    }
    if (!far) {
      // A small inky eye inset into the sloping cheek.
      const eye = (x: number, y: number, z: number, radius: number, paint: number) => {
        const centre = point([side * x, y, z], paint);
        for (let i = 0; i < 8; i++) {
          const a = i * Math.PI / 4, dy = radius * Math.sin(a), dz = radius * Math.cos(a);
          point([side * (x - 0.23 * dy - 0.22 * dz), y + dy, z + dz], paint);
          indices.push(centre, centre + 1 + i, centre + 1 + (i + 1) % 8);
        }
      };
      eye(0.065, 0.052, 0.318, 0.026, 0x091529);
      eye(0.064, 0.061, 0.325, 0.008, pearl);
    }

    // Long, swept pectoral fins with a bright leading ray.
    const shoulder: Vec3 = [side * 0.068, 0, 0.21], elbow: Vec3 = [side * 0.19, 0.03, 0.015];
    const root: Vec3 = [side * 0.062, -0.035, 0.06], tip: Vec3 = [side * 0.31, 0.07, -0.22];
    fin(shoulder, elbow, tip, gold, pearl);
    fin(shoulder, root, elbow, vermilion, gold);
    fin(root, elbow, tip, coral, gold);
    if (!far) fin([side * 0.025, -0.077, -0.095], [0, -0.055, -0.16], [side * 0.05, -0.13, -0.25], coral, gold);

    // The two scimitar-shaped lobes of the tail, above and below the spine.
    const fork: Vec3 = [0, 0.012, -0.406], edge: Vec3 = [0, 0.012 + side * 0.125, -0.398];
    const base: Vec3 = [0, 0.012 + (far ? 0 : side * 0.024), -0.275];
    if (!far) fin(base, [0, 0.012, -0.275], fork, vermilion, coral);
    fin(base, fork, edge, coral, gold);
    fin(fork, edge, [0, 0.012 + side * 0.175, -0.535], coral, gold);
  }
  fin([0, 0.115, 0.13], [0, 0.1, -0.085], [0, 0.215, -0.103], vermilion, gold);
  fin([0, 0.1, -0.085], [0, 0.06, -0.19], [0, 0.215, -0.103], coral, gold);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setAttribute('fishLevel', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3).fill(far ? -1 : 1), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Adjacent index ranges can draw either model or both in one call.
export function fishMeshes() {
  const near = fishGeometry('near'), far = fishGeometry('far');
  return { geometry: mergeGeometries([near, far])!, near: near.index!.count, far: far.index!.count };
}

export function setFishDetail(mesh: THREE.InstancedMesh, near: number, far: number, detail: number, fullMesh = false, individualLight = false) {
  // The two index ranges share a single draw only while dissolving.
  const geometryShare = fullMesh ? 1 : detail;
  const start = geometryShare === 0 ? near : 0;
  const end = geometryShare === 1 ? near : near + far;
  mesh.geometry.setDrawRange(start, end - start);
  mesh.receiveShadow = individualLight || detail > 0; // The far model reads the school's shadow texel.
  const school = mesh.geometry.getAttribute('school');
  school.setZ(0, detail);
  school.needsUpdate = true;
}

export function fishMaterial(time: THREE.Uniform<number>, lighting: Record<string, THREE.Uniform>) {
  return charcoalMaterial(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true }), { kind: 'fish', time, lighting });
}
