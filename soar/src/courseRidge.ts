import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, MathUtils } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { random } from './world';

// The ground replaces a patch of deck so the trail can also dip below it.
export const ridge = { left: 17, right: 45, near: 28, far: 75 };

function elevation(x: number, z: number) {
  const { left, right, near, far } = ridge;
  const hill = (cx: number, cz: number, rx: number, rz: number) =>
    Math.exp(-(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));
  const edge = Math.min(x - left, right - x, z - near - 2, far - z);
  const ridges = 2.5 * hill(26, 39, 6, 4.7) + 2.9 * hill(39, 45, 5, 7)
    + 4.4 * hill(39, 60, 5.5, 9) + 3.6 * hill(23, 64, 6, 7)
    + 2.1 * hill(32, 68, 7, 7) - 1.6 * hill(30, 49, 4.7, 6);
  const ripples = 0.32 * Math.sin(0.75 * x + 0.5 * z) + 0.22 * Math.sin(0.69 * z - 0.3 * x)
    + 0.11 * Math.cos(x * 1.3 + Math.sin(z)) + 0.046 * Math.sin(x * 2 - z * 1.9);
  return MathUtils.smoothstep(edge, 0, 4) * (ridges + ripples);
}

function geometry(points: number[], faces: number[]) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(points, 3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}

export function hillside() {
  const { left, right, near, far } = ridge;
  const points: number[] = [], faces: number[] = [];
  const step = 0.5, stride = (right - left) / step + 1;
  for (let z = near; z <= far; z += step) for (let x = left; x <= right; x += step) {
    const i = points.length / 3;
    points.push(x, elevation(x, z), z);
    if (x === left || z === near) continue;
    const a = i - stride - 1, b = i - stride, c = i - 1;
    // Span the smaller change in height to avoid ridges on a fixed diagonal.
    if (Math.abs(points[a * 3 + 1] - points[i * 3 + 1]) < Math.abs(points[b * 3 + 1] - points[c * 3 + 1]))
      faces.push(a, c, i, a, i, b);
    else faces.push(a, c, b, b, c, i);
  }
  return geometry(points, faces);
}

export function outcrops() {
  const rnd = random(1471);
  const pieces: BufferGeometry[] = [];
  // Fracture the outline and pitch the crown. Taper each wall along a
  // plane so a climber has broad facets to traverse on an asymmetric rock.
  function crag(x: number, z: number, rx: number, rz: number, top: number, taper: number,
      yaw: number, pitch: number, base = -2.5) {
    const points: number[] = [x, base, z, x, top + Math.min(rx, rz) * 0.17, z], faces: number[] = [];
    const n = 7 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      const angle = (i - 0.5 + (rnd() - 0.5) * 0.28) * 2 * Math.PI / n;
      const radius = 0.84 + rnd() * 0.25;
      const u = rx * radius * Math.sin(angle), v = -rz * radius * Math.cos(angle);
      const dx = u * Math.cos(yaw) - v * Math.sin(yaw), dz = u * Math.sin(yaw) + v * Math.cos(yaw);
      const y = top + pitch * u + 0.12 * v + (rnd() - 0.5) * 0.32;
      const width = 1 - taper * (y - base) / (top - base);
      points.push(x + dx, base, z + dz, x + dx * width, y, z + dz * width);
      const j = 2 + i * 2, k = 2 + ((i + 1) % n) * 2;
      faces.push(0, j, k, j, j + 1, k, k, j + 1, k + 1, 1, k + 1, j + 1);
    }
    pieces.push(geometry(points, faces).toNonIndexed());
  }

  // Split buttress on the right. Low foothills on the left lead up to the bridge.
  crag(23.2, 39, 4.5, 4.3, 6.7, 0.26, -0.28, 0.19);
  crag(22.3, 42.5, 4.4, 3.6, 8.3, 0.46, 0.37, -0.24);
  crag(36.5, 42, 3.3, 2.7, 3.8, 0.33, 0.16, 0.18);
  crag(41, 43.5, 3.4, 4, 6.1, 0.48, 0.24, -0.13);

  // A fallen stone spans two pillars. Both its underside and its sloping
  // upper surface are part of the same collision mesh as the pillars.
  crag(24, 49, 4.7, 4.6, 5.7, 0.35, 0.34, -0.12);
  crag(36.8, 49.7, 4.9, 4.8, 6.4, 0.39, -0.15, 0.29);
  crag(30.2, 49, 7.1, 2.65, 5.2, 0.14, 0.09, 0.1, 3.3);

  // Broken ridge with a taller summit, lower shelves, and a saddle behind it.
  crag(30, 65, 5.8, 5.4, 9.7, 0.4, 0.07, -0.22);
  crag(25.5, 63.5, 4.2, 5.8, 6.9, 0.39, -0.39, 0.15);
  crag(35.8, 65, 4.5, 4, 7.1, 0.46, 0.57, -0.12);
  crag(23.4, 68, 3.5, 4.1, 10.2, 0.51, -0.19, 0.21);
  crag(39.2, 66.5, 3.8, 4.8, 5.2, 0.24, -0.6, 0.12);

  // Rounder, eroded stones with partly buried bases. Displace by position
  // so faces sharing a vertex still meet after the distortion.
  function stone(x: number, z: number, rx: number, ry: number, rz: number) {
    const g = new IcosahedronGeometry(1, 1);
    const p = g.attributes.position, phase = rnd() * 6;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i), v = p.getY(i), w = p.getZ(i);
      const r = 1 + 0.13 * Math.sin(u * 3 + w * 4 + phase) + 0.06 * Math.cos(v * 5 - w * 2);
      p.setXYZ(i, u * r, v * r + 0.15 * u, w * r);
    }
    g.deleteAttribute('uv');
    g.scale(rx, ry, rz).rotateY(phase).translate(x, elevation(x, z) - 0.1, z);
    pieces.push(g);
  }
  stone(26.2, 33.7, 1.15, 0.85, 1.4);
  stone(34.5, 33.1, 1, 0.64, 1.65);
  stone(35.8, 36, 1.75, 1.05, 1.3);
  stone(37.5, 39.1, 1.45, 1.26, 1.65);
  stone(25.9, 45.4, 1.8, 1.6, 1.45);
  stone(39.6, 54.4, 2.5, 2.1, 2.6);
  stone(24.3, 55, 2.4, 2.7, 2.1);
  stone(33.8, 56, 1.65, 1.5, 1.8);
  stone(26.5, 58, 2.1, 1.9, 2.5);
  for (let i = 0; i < 40; i++) {
    const x = 30 + (i % 2 ? -1 : 1) * (3 + 8 * rnd()), z = 31 + rnd() * 40;
    const r = 0.19 + 0.55 * rnd();
    stone(x, z, r, r * (0.5 + rnd()), r * 1.2);
  }
  const rocks = mergeGeometries(pieces);
  rocks.computeVertexNormals();
  return rocks;
}
