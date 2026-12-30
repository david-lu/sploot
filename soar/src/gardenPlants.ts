import * as THREE from 'three';
import { STROKE_ROWS } from './brushstroke';
import { random, type Vec3 } from './world';

export type Plant = 'grass' | 'dock' | 'daisy' | 'poppy' | 'oats' | 'sage' | 'buttercup' | 'fern';
export const PART = { blade: 0, leaf: 1, stem: 2, petal: 3, poppyPetal: 4, seed: 5, pollen: 6 };

const turn = Math.PI * 2;
const mix = THREE.MathUtils.lerp;
const cream = new THREE.Color(0xfff4e3), straw = new THREE.Color(0xffcb46);
const coral = new THREE.Color(0xe83743), lavender = new THREE.Color(0x9872f2);
const plum = new THREE.Color(0x713043), amber = new THREE.Color(0xd57920);
const oat = new THREE.Color(0xe4b665);

const species = new Map<Plant, ReturnType<typeof buildPlant>>();

/** Two index buffers per species share the same vertices, fold normals and
 * brush coordinates. Both levels bend around exactly the same roots. */
export function plantGeometry(kind: Plant) {
  let shape = species.get(kind);
  if (!shape) {
    shape = buildPlant(kind);
    species.set(kind, shape);
  }
  const { attributes, near, far, profile, height } = shape;
  // A second roof needs private instance attributes and counts only.
  const batch = (index: THREE.BufferAttribute) => {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setIndex(index);
    for (const name in attributes) geometry.setAttribute(name, attributes[name]);
    return geometry;
  };
  return { near: batch(near), far: batch(far), profile, height };
}

function buildPlant(kind: Plant) {
  const vertices: number[] = [], colours: number[] = [], uv: number[] = [], indices: number[] = [], ink: number[] = [];
  const distant: number[] = [];
  const rnd = random(734 + kind.charCodeAt(0) * 13 + kind.length);
  function vertex(p: Vec3, t: number, side: number, part: number, row: number, light: number,
                  paint?: THREE.Color, attachment = p[1], halfWidth = 0) {
    vertices.push(...p);
    uv.push(t, side);
    ink.push(part, row, attachment, halfWidth);
    if (paint) colours.push(paint.r * light, paint.g * light, paint.b * light);
    else colours.push(1, 1, 1);
  }

  // A folded strip has a third vertex along its midrib. The tips can
  // turn independently of the root, making a cupped or rolled edge.
  function strip(part: number, profile: number[], centre: (t: number) => Vec3,
                 angle: number, width: number, light: Vec3, twist = 0, fold = 0, paint?: THREE.Color) {
    const row = Math.floor(rnd() * STROKE_ROWS), across = fold ? 2 : 1;
    const tilt = (rnd() - 0.5) * 0.25;
    const base = vertices.length / 3;
    // Leaves keep the height of their attachment. On petals and florets
    // the same channel carries the direction in which the strip opens,
    // independent of the twist at its tip.
    const node = part >= PART.petal && part < PART.pollen ? angle % turn : centre(0)[1];
    for (let i = 0; i < profile.length; ++i) {
      const t = i / (profile.length - 1), p = centre(t), a = angle + twist * t;
      const w = width * profile[i], value = t < 0.5 ? mix(light[0], light[1], 2 * t) : mix(light[1], light[2], 2 * t - 1);
      const dx = -Math.sin(a), dz = Math.cos(a), slope = part === PART.stem ? 0 : tilt + twist * (t - 0.5);
      for (let j = 0; j <= across; ++j) {
        const s = 2 * j / across - 1, b = vertices.length / 3;
        const lift = fold * Math.abs(s) + s * slope;
        vertex([p[0] + dx * w * s, p[1] + lift * w, p[2] + dz * w * s],
          t, s, part, row, value, paint, part === PART.stem ? p[1] : node, w);
        // Stems and blades take their colour from the bed. Carry the
        // signed width here even where a fern bends back down and the
        // horizontal projection of its normal reverses.
        if (part <= PART.stem) {
          colours[3 * b] = dx;
          colours[3 * b + 1] = slope;
          colours[3 * b + 2] = dz;
        }
        if (i && j) {
          const prev = b - across - 1;
          indices.push(prev - 1, prev, b - 1, b - 1, prev, b);
        }
      }
    }
    // Keep the arch and both ends, spanning the midrib once it is too
    // narrow to see. The stalk keeps all its attachment points.
    if (part === PART.pollen) return;
    const last = profile.length - 1;
    const segments = part === PART.stem ? last : Math.ceil(last / 2);
    let prev = base;
    for (let i = 1; i <= segments; i++) {
      const next = base + Math.floor(i * last / segments) * (across + 1);
      distant.push(prev, prev + across, next);
      if (i < segments || profile[last] > 0.04) distant.push(next, prev + across, next + across);
      prev = next;
    }
  }

  const dock = kind === 'dock', grass = kind === 'grass';
  const buttercup = kind === 'buttercup', fern = kind === 'fern';
  const bladeProfile = fern ? [0.26, 1, 0.86, 0.52, 0.018] : [0.32, 0.86, 1, 0.84, 0.55, 0.018];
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
      strip(PART.blade, bladeProfile, centre, angle, width,
        [0.14, 0.61 * light, 1.09 * light], twist);
    }
  }

  const leaves = buttercup || fern ? 0 : grass ? 13 : dock ? 8 : 5;
  for (let i = 0; i < leaves; ++i) {
    const a = i * 2.4 + 0.58 * rnd(), flat = (i + rnd()) / leaves;
    const r = (0.09 + 0.38 * flat) * (0.86 + 0.26 * rnd());
    const h = (0.61 - 0.52 * flat) * (0.74 + 0.47 * rnd()) * (grass || dock ? 1 : 0.69);
    const w = dock ? 0.064 + rnd() * 0.052 : 0.009 + rnd() * 0.015;
    leaf([0.022 * Math.cos(a), -0.038, 0.022 * Math.sin(a)], a, r, h * (dock ? 0.71 : 1),
      w, 0.045 + flat * (dock ? 0.074 : 0.088), dock);
  }

  // Small domed flower centres catch the light above the petals. Place
  // darker seeds around the outer rim and a few bright pollen grains.
  function disc(head: Vec3, poppy: boolean) {
    const [x, y, z] = head, r = poppy ? 0.025 : 0.026, count = 12;
    const paint = poppy ? plum : amber;
    const base = vertices.length / 3;
    // The solid centre uses a negative radius instead of strip width.
    // Store its local XZ in the attachment and side slots. Length stays
    // zero so the centre cannot transmit light like a petal.
    function centre(dx: number, dy: number, dz: number, value: number, pigment: THREE.Color) {
      vertex([x + dx, y + dy, z + dz], 0, dz / r, PART.pollen, 0, value, pigment, dx / r, -r);
    }
    centre(0, 0.026, 0, 1.06, poppy ? plum : straw);
    for (let i = 0; i < count; ++i) {
      const a = i * turn / count, dx = Math.cos(a) * r, dz = Math.sin(a) * r;
      centre(dx * 0.73, 0.018 + dx * 0.17, dz * 0.73, 0.95, paint);
      centre(dx, 0.006 + dx * 0.25, dz, 0.67, poppy ? coral : paint);
      const k = base + 1 + 2 * i, next = base + 1 + 2 * ((i + 1) % count);
      indices.push(base, next, k, k, next, k + 1, k + 1, next, next + 1);
      // The flower centre still catches the light without separate grains.
      if (i % 2 === 0) distant.push(base, base + 2 + 2 * ((i + 2) % count), k + 1);
    }
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4, rad = r * (poppy ? 0.8 : 0.22 + i * 0.051);
      const px = x + Math.cos(a) * rad, pz = z + Math.sin(a) * rad;
      const h = y + 0.029 + (px - x) * 0.17 - (poppy ? 0.002 : 0.007 * i / 10);
      strip(PART.pollen, [0.35, 1, 0.34], t => [px + t * 0.006, h - 0.014 + t * 0.016, pz],
        a, 0.0042, [0.44, 1, 1.25], 0, 0, straw);
    }
  }

  if (fern) {
    // Inner fronds stand up while the longer outer ones bow over the moss.
    // Keep each pair of leaflets on a vertex of the curved stem so they
    // stay attached through the wind shear and both levels of detail.
    const spine = [1, 0.95, 0.9, 0.84, 0.76, 0.68, 0.6, 0.5, 0.38, 0.25];
    for (let i = 0; i < 5; i++) {
      const a = 2.4 * i + 0.32 * rnd(), c = Math.cos(a), s = Math.sin(a);
      const reach = 0.22 + 0.073 * i + 0.035 * rnd();
      const rise = 0.37 - 0.076 * i, curl = 0.055 * (rnd() - 0.5);
      const rib = (t: number): Vec3 => {
        const bow = 4 * t * (1 - t), r = reach * t * (0.66 + 0.34 * t);
        return [c * r - s * curl * bow, mix(-0.024, rise, t) + 0.14 * bow, s * r + c * curl * bow];
      };
      strip(PART.stem, spine, rib, a, 0.007, [1, 1, 1]);
      for (let node = 2; node < spine.length - 1; node++) {
        const t = node / (spine.length - 1);
        const size = Math.sin(Math.PI * (0.13 + 0.81 * t));
        for (const side of [-1, 1]) {
          const angle = a + side * (1.36 - 0.53 * t + 0.14 * rnd());
          leaf(rib(t), angle, size * (0.10 + 0.045 * rnd()), 0.035 - 0.049 * t,
            0.022 * size, 0.012, false);
        }
      }
      leaf(rib(1), a, 0.064, rise * 0.16 - 0.045, 0.015, 0.005, false);
    }
  } else if (buttercup) {
    // Low round leaves with little cups of yellow above them. A spray
    // uses one root and one soft contact even when seen from overhead.
    for (let i = 0; i < 8; ++i) {
      const a = 2.4 * i, r = 0.11 + 0.12 * rnd(), h = 0.05 + rnd() * 0.14;
      strip(PART.leaf, [0.06, 0.14, 0.8, 1, 0.45],
        t => [Math.cos(a) * r * t, -0.018 + h * t + 0.15 * t * (1 - t), Math.sin(a) * r * t],
        a, 0.04 + 0.026 * rnd(), [0.15, 0.62, 1.04], 0.39, 0.27);
    }
    for (let i = 0; i < 3; ++i) {
      const a = i * 2.4, h = 0.34 - i * 0.064, r = 0.054 + 0.075 * i;
      const x = r * Math.cos(a), z = r * Math.sin(a);
      for (const angle of [a, a + turn / 4]) {
        strip(PART.stem, [1, 0.63], t => [x * t, mix(-0.012, h, t), z * t], angle, 0.005, [0.22, 0.61, 0.85]);
      }
      for (let j = 0; j < 5; ++j) {
        const angle = a + turn * j / 5;
        strip(PART.petal, [0.22, 0.83, 1, 0.45],
          t => [x + Math.cos(angle) * t * 0.045, h + 0.018 * t * t + 0.012 * Math.sin(angle) * t, z + Math.sin(angle) * t * 0.045],
          angle, 0.023, [0.25, 0.84, 1.16], 0.28, 0, straw);
      }
    }
  } else if (!grass && !dock) {
    const oats = kind === 'oats', spike = kind === 'sage' || oats, poppy = kind === 'poppy';
    const height = oats ? 1.06 : poppy ? 0.81 : spike ? 0.85 : 0.67;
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
          const r = 0.063 * (1 - 0.65 * t);
          strip(PART.seed, [0.2, 0.54, 0.93, 1, 0.58],
            u => [x + u * (r * c + 0.017), y + u * (0.051 + 0.022 * t) + u * (1 - u) * 0.067, z + u * r * s],
            a, 0.031, [0.18, 0.58 + t * 0.28, 1.25 + 0.35 * t], 0.36, 0.23, lavender);
        }
      }
    } else {
      const head = stem(1), petals = poppy ? 6 : 12;
      for (let i = 0; i < petals; ++i) {
        const a = (i + 0.08 * rnd()) * turn / petals, x = Math.cos(a), z = Math.sin(a);
        const r = (poppy ? 0.119 : 0.088) * (0.86 + rnd() * 0.28);
        const curl = (poppy ? 0.036 : -0.026) + 0.027 * (i % 2) + 0.017 * rnd();
        strip(poppy ? PART.poppyPetal : PART.petal,
          poppy ? [0.1, 0.47, 0.81, 1, 0.97, 0.54] : [0.18, 0.61, 0.88, 1, 0.92, 0.38],
          t => [head[0] + x * r * t, head[1] + t * (0.35 * x * r + curl * t) + (poppy ? 0 : 0.074 * t * (1 - t)), z * r * t],
          a, poppy ? 0.071 : 0.022, [0.22, 0.64 + 0.21 * rnd(), 1.19],
          0.5 * (rnd() - 0.5), poppy ? 0.24 : 0.16, poppy ? coral : cream);
      }
      disc(head, poppy);
    }
  }
  // Low grass shares the root, contact shadow and draw call of the plant
  // above it. The outer blades turn down onto the moss between clumps.
  const blades = grass ? 18 : fern ? 4 : buttercup ? 8 : 12;
  for (let i = 0; i < blades; i++) {
    const a = i * 2.4 + rnd() * 0.65, c = Math.cos(a), s = Math.sin(a);
    const r = 0.08 + 0.14 * rnd(), h = 0.06 + 0.16 * rnd();
    const x = c * 0.066 * rnd(), z = s * 0.066 * rnd();
    strip(PART.blade, [0.14, 1, 0.72, 0.015],
      t => [x + c * r * t * t, -0.012 + t * h + 1.65 * r * t * (1 - t), z + s * r * t * t],
      a, 0.01 + 0.016 * rnd(), [0.08, 0.57, 0.77 + 0.45 * rnd()], rnd() - 0.5);
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setAttribute('ink', new THREE.Float32BufferAttribute(ink, 4));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  // A flower's low leaves spread much farther than its wind-blown crown.
  // Measure them separately, once per species, before scaling each root.
  let height = 0;
  for (let i = 1; i < vertices.length; i += 3) height = Math.max(height, vertices[i]);
  const bands = Array.from({ length: 6 }, () => ({ low: Infinity, high: -Infinity, radius: 0 }));
  for (let i = 0; i < vertices.length; i += 3) {
    const y = vertices[i + 1];
    const band = bands[Math.min(bands.length - 1, Math.floor(Math.max(y, 0) * bands.length / height))];
    band.low = Math.min(band.low, y);
    band.high = Math.max(band.high, y);
    band.radius = Math.max(band.radius, Math.hypot(vertices[i], vertices[i + 2]));
  }
  const profile = bands.filter(b => b.high >= b.low);
  return { attributes: geo.attributes, near: geo.index!, far: new THREE.Uint16BufferAttribute(distant, 1), profile, height };
}
