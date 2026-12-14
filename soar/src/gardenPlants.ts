import * as THREE from 'three';
import { STROKE_ROWS } from './brushstroke';
import { random, type Vec3 } from './world';

export type Plant = 'grass' | 'dock' | 'daisy' | 'poppy' | 'oats' | 'sage';
export const PART = { blade: 0, leaf: 1, stem: 2, petal: 3, seed: 4, pollen: 5 };

const turn = Math.PI * 2;
const mix = THREE.MathUtils.lerp;
const cream = new THREE.Color(0xfff2ce), straw = new THREE.Color(0xffca63);
const coral = new THREE.Color(0xf35537), lavender = new THREE.Color(0xb3a1ef);
const plum = new THREE.Color(0x713043), amber = new THREE.Color(0xd57920);
const oat = new THREE.Color(0xe4b665);

/** One mesh per species. Keep the silhouette and fold in the geometry, so
 * a petal stays attached even when its painted detail is smaller than a pixel. */
export function plantGeometry(kind: Plant) {
  const vertices: number[] = [], colours: number[] = [], uv: number[] = [], indices: number[] = [], ink: number[] = [];
  const rnd = random(734 + kind.charCodeAt(0) * 13 + kind.length);
  function vertex(p: Vec3, t: number, side: number, part: number, row: number, light: number, paint?: THREE.Color) {
    vertices.push(...p);
    uv.push(t, side);
    ink.push(part, row, light);
    if (paint) colours.push(paint.r * light, paint.g * light, paint.b * light);
    else colours.push(1, 1, 1);
  }

  // A folded strip has a third vertex along its midrib. The tips can
  // turn independently of the root, making a cupped or rolled edge.
  function strip(part: number, profile: number[], centre: (t: number) => Vec3,
                 angle: number, width: number, light: Vec3, twist = 0, fold = 0, paint?: THREE.Color) {
    const row = Math.floor(rnd() * STROKE_ROWS), across = fold ? 2 : 1;
    const tilt = (rnd() - 0.5) * 0.25;
    for (let i = 0; i < profile.length; ++i) {
      const t = i / (profile.length - 1), p = centre(t), a = angle + twist * t;
      const w = width * profile[i], value = t < 0.5 ? mix(light[0], light[1], 2 * t) : mix(light[1], light[2], 2 * t - 1);
      for (let j = 0; j <= across; ++j) {
        const s = 2 * j / across - 1, b = vertices.length / 3;
        const lift = fold * Math.abs(s) + (part === PART.stem ? 0 : s * (tilt + twist * (t - 0.5)));
        vertex([p[0] - Math.sin(a) * w * s, p[1] + lift * w, p[2] + Math.cos(a) * w * s], t, s, part, row, value, paint);
        if (i && j) {
          const prev = b - across - 1;
          indices.push(prev - 1, prev, b - 1, b - 1, prev, b);
        }
      }
    }
  }

  function leaf(start: Vec3, angle: number, reach: number, rise: number, width: number, arch: number, broad: boolean) {
    const x = Math.cos(angle), z = Math.sin(angle), curl = (rnd() - 0.5) * reach * 0.48;
    const light = 0.68 + 0.44 * rnd(), twist = (rnd() - 0.5) * 1.18;
    const centre = (t: number): Vec3 => {
      const bow = 4 * t * (1 - t), r = reach * t * (0.42 + 0.58 * t);
      return [start[0] + x * r - z * bow * curl, start[1] + rise * t + arch * bow,
              start[2] + z * r + x * bow * curl];
    };
    if (broad) {
      strip(PART.leaf, [0.08, 0.37, 0.83, 1, 0.92, 0.74, 0.43, 0.03], centre, angle, width,
        [0.17, 0.66 * light, light], twist, 0.21);
    } else {
      strip(PART.blade, [0.36, 0.79, 0.94, 1, 0.86, 0.67, 0.41, 0.018], centre, angle, width,
        [0.14, 0.61 * light, 1.09 * light], twist);
    }
  }

  const dock = kind === 'dock', grass = kind === 'grass';
  const leaves = grass ? 13 : dock ? 8 : 5;
  for (let i = 0; i < leaves; ++i) {
    const a = i * 2.4 + 0.58 * rnd(), flat = (i + rnd()) / leaves;
    const r = (0.09 + 0.38 * flat) * (0.86 + 0.26 * rnd());
    const h = (0.61 - 0.52 * flat) * (0.74 + 0.47 * rnd()) * (grass || dock ? 1 : 0.69);
    const w = dock ? 0.057 + rnd() * 0.046 : 0.011 + rnd() * 0.021;
    leaf([0.022 * Math.cos(a), -0.038, 0.022 * Math.sin(a)], a, r, h * (dock ? 0.71 : 1),
      w, 0.045 + flat * (dock ? 0.074 : 0.088), dock);
  }

  // Small domed flower centres catch the light above the petals. Place
  // darker seeds around the outer rim and a few bright pollen grains.
  function disc(head: Vec3, poppy: boolean) {
    const [x, y, z] = head, r = poppy ? 0.025 : 0.026, count = 12;
    const paint = poppy ? plum : amber;
    const base = vertices.length / 3;
    vertex([x, y + 0.026, z], 0, 0, PART.pollen, 0, 1.06, poppy ? plum : straw);
    for (let i = 0; i < count; ++i) {
      const a = i * turn / count, dx = Math.cos(a) * r, dz = Math.sin(a) * r;
      vertex([x + dx * 0.73, y + 0.018 + dx * 0.17, z + dz * 0.73], 0, 0, PART.pollen, 0, 0.95, paint);
      vertex([x + dx, y + 0.006 + dx * 0.25, z + dz], 0, 0, PART.pollen, 0, 0.67, poppy ? coral : paint);
      const k = base + 1 + 2 * i, next = base + 1 + 2 * ((i + 1) % count);
      indices.push(base, next, k, k, next, k + 1, k + 1, next, next + 1);
    }
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4, rad = r * (poppy ? 0.8 : 0.22 + i * 0.051);
      const px = x + Math.cos(a) * rad, pz = z + Math.sin(a) * rad;
      const h = y + 0.029 + (px - x) * 0.17 - (poppy ? 0.002 : 0.007 * i / 10);
      strip(PART.pollen, [0.35, 1, 0.34], t => [px + t * 0.006, h - 0.014 + t * 0.016, pz],
        a, 0.0042, [0.44, 1, 1.25], 0, 0, straw);
    }
  }

  if (!grass && !dock) {
    const oats = kind === 'oats', spike = kind === 'sage' || oats, poppy = kind === 'poppy';
    const height = oats ? 0.99 : poppy ? 0.74 : spike ? 0.77 : 0.63;
    const stem = (t: number): Vec3 => [0.122 * t * t, mix(-0.026, height, t), 0.025 * Math.sin(Math.PI * t)];
    // The leaves and florets grow from actual nodes of the curved stem.
    const stalk = [1, 0.9, 0.84, 0.79, 0.74, 0.69, 0.63, 0.58, 0.51];
    for (const angle of [0, Math.PI / 2]) {
      strip(PART.stem, stalk, stem, angle, 0.009, [0.24, 0.68, 0.92]);
    }
    for (let i = 1; i <= 3; i++) {
      leaf(stem(i / 8), i * 2.4, 0.18 - i * 0.025, 0.13, oats ? 0.012 : 0.023, 0.026, !oats);
    }
    if (spike) {
      for (let i = 0; i < 15; ++i) {
        const t = i / 15, a = i * 2.4, c = Math.cos(a), s = Math.sin(a);
        const [x, y, z] = stem(0.625 + 0.375 * t);
        if (oats) {
          // Arch fine branches out from the stalk and let each seed droop.
          const r = (0.093 + 0.038 * rnd()) * (1 - 0.77 * t), h = 0.045 + t * 0.06;
          strip(PART.stem, [1, 0.84, 0.76, 0.55],
            u => [x + c * r * u, y + u * h + u * (1 - u) * r, z + s * r * u],
            a, 0.0036, [0.45, 0.78, 0.95], 0, 0, oat);
          strip(PART.seed, [0.14, 0.94, 1, 0.42, 0.035],
            u => [x + c * (r + u * 0.034), y + h - u * (0.032 + 0.061 * u), z + s * (r + u * 0.034)],
            a, 0.012, [0.85, 1.06, 0.66], 0.34, 0.22, oat);
        } else {
          const r = 0.049 * (1 - 0.65 * t);
          strip(PART.seed, [0.28, 0.88, 1, 0.5],
            u => [x + u * (r * c + 0.017), y + u * 0.068 + u * (1 - u) * 0.05, z + u * r * s],
            a, 0.023, [0.26, 0.6 + t * 0.28, 1.12], 0.36, 0, lavender);
        }
      }
    } else {
      const head = stem(1), petals = poppy ? 6 : 12;
      for (let i = 0; i < petals; ++i) {
        const a = (i + 0.08 * rnd()) * turn / petals, x = Math.cos(a), z = Math.sin(a);
        const r = (poppy ? 0.099 : 0.081) * (0.89 + rnd() * 0.2);
        const curl = (poppy ? 0.052 : -0.011) + 0.018 * (i % 2) + 0.012 * rnd();
        strip(PART.petal, poppy ? [0.1, 0.55, 0.86, 1, 0.71, 0.17] : [0.18, 0.61, 0.92, 1, 0.74, 0.18],
          t => [head[0] + x * r * t, head[1] + t * (0.29 * x * r + curl * t) + (poppy ? 0 : 0.036 * t * (1 - t)), z * r * t],
          a, poppy ? 0.055 : 0.018, [0.25, 0.72 + 0.16 * rnd(), 1.08],
          0.4 * (rnd() - 0.5), poppy ? 0.25 : 0.16, poppy ? coral : cream);
      }
      disc(head, poppy);
    }
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setAttribute('ink', new THREE.Float32BufferAttribute(ink, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}
