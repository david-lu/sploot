import * as THREE from 'three';
import { charcoalMaterial } from './charcoal';
import type { Vec3 } from './world';

/** One metre from the nose (+Z) to the tips of the fork. A dark mantle,
 * a flash of gold along the lateral line and a pearl belly. */
export function fishGeometry() {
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
  const sections = [
    // z, half breadth, half depth, centre height
    [0.47, 0, 0.012, 0.009], [0.34, 0.066, 0.096, 0.012],
    [0.17, 0.084, 0.139, 0.006], [-0.025, 0.072, 0.124, 0.005],
    [-0.195, 0.036, 0.063, 0.014], [-0.31, 0, 0.033, 0.012],
  ];
  const profile = [[0, 1], [0.81, 0.63], [1, 0.12], [1, -0.07], [0.76, -0.66], [0, -1]];
  const bands = [[ink, blue], [blue, jade], [gold, gold], [pearl, 0xffce8d], [pearl, pearl]];
  for (const side of [-1, 1]) {
    for (let i = 0; i < bands.length; i++) {
      for (let j = 0; j < sections.length; j++) {
        const [z, w, h, y] = sections[j];
        for (let k = 0; k < 2; k++) {
          const [u, v] = profile[i + k];
          point([side * w * u, y + h * v, z], bands[i][k]);
        }
        const n = positions.length / 3 - 2;
        if (j) indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
      }
    }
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

    // Long, swept pectoral fins with a bright leading ray.
    const shoulder: Vec3 = [side * 0.068, 0, 0.21], elbow: Vec3 = [side * 0.19, 0.03, 0.015];
    const root: Vec3 = [side * 0.062, -0.035, 0.06], tip: Vec3 = [side * 0.31, 0.07, -0.22];
    fin(shoulder, elbow, tip, gold, pearl);
    fin(shoulder, root, elbow, vermilion, gold);
    fin(root, elbow, tip, coral, gold);
    fin([side * 0.025, -0.077, -0.095], [0, -0.055, -0.16], [side * 0.05, -0.13, -0.25], coral, gold);

    // The two scimitar-shaped lobes of the tail, above and below the spine.
    const fork: Vec3 = [0, 0.012, -0.406], edge: Vec3 = [0, 0.012 + side * 0.125, -0.398];
    const base: Vec3 = [0, 0.012 + side * 0.024, -0.275];
    fin(base, [0, 0.012, -0.275], fork, vermilion, coral);
    fin(base, fork, edge, coral, gold);
    fin(fork, edge, [0, 0.012 + side * 0.175, -0.535], coral, gold);
  }
  fin([0, 0.115, 0.13], [0, 0.1, -0.085], [0, 0.215, -0.103], vermilion, gold);
  fin([0, 0.1, -0.085], [0, 0.06, -0.19], [0, 0.215, -0.103], coral, gold);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** At a few pixels long, keep the two-tone body, swept fins and moving fork. */
export function distantFishGeometry() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0.47,  0, 0.16, 0.13,  0.09, 0, 0.13,  0, -0.13, 0.13,  -0.09, 0, 0.13,
    0, 0, -0.31,  0, 0, -0.41,  0, 0.175, -0.535,  0, -0.175, -0.535,
    0.31, 0.07, -0.22,  -0.31, 0.07, -0.22,
  ], 3));
  const colours = [0x21617b, 0x163249, 0x39a29e, 0xffedc1, 0x39a29e,
    0xe55830, 0xe55830, 0xffbc50, 0xffbc50, 0xffbc50, 0xffbc50];
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours.flatMap(c => new THREE.Color(c).toArray()), 3));
  geo.setIndex([
    0, 1, 2,  0, 2, 3,  0, 3, 4,  0, 4, 1,
    5, 2, 1,  5, 3, 2,  5, 4, 3,  5, 1, 4,
    5, 6, 7,  5, 8, 6,  2, 5, 9,  4, 10, 5,
  ]);
  geo.computeVertexNormals();
  return geo;
}

export function fishMaterial(time: THREE.Uniform<number>) {
  const material = charcoalMaterial(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true }), 'prop');
  const charcoal = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    charcoal(shader, renderer);
    shader.uniforms.swimTime = time;
    shader.vertexShader = 'uniform float swimTime;\n' + shader.vertexShader
      .replace('#include <beginnormal_vertex>', /* glsl */ `
        #include <beginnormal_vertex>
        float id = float(gl_InstanceID);
        float beat = swimTime * (10.0 + 3.0 * fract(id * 0.618)) + id * 2.4;
        float tail = max(0.0, 0.18 - position.z);
        float wave = sin(beat - 3.5 * tail);
        float swing = 0.29 * tail * tail * wave;
        float slope = 0.29 * tail * (2.0 * wave - 3.5 * tail * cos(beat - 3.5 * tail));
        objectNormal.z += slope * objectNormal.x;
      `)
      .replace('#include <begin_vertex>', /* glsl */ `
        #include <begin_vertex>
        transformed.x += swing;
        transformed.y += max(0.0, abs(position.x) - 0.084) * 0.32 * sin(0.5 * beat);
      `);
  };
  return material;
}
