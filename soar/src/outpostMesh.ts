/** One vertex-painted mesh per piece and detail level. All pivots are at
 * the centre of the footprint, with +Z facing into the yard. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const black = 0x1e201e, iron = 0x393b37, steel = 0x555752, zinc = 0x77796f;
const olive = 0x52553f, field = 0x666a53, faded = 0x81836c, canvas = 0x95866a;
const rust = 0x744732, glass = 0x273e43, concrete = 0x928e7f, chalk = 0xbfb89d;
const sides = [-1, 1], halfPi = Math.PI / 2;

class Parts {
  private pieces: THREE.BufferGeometry[] = [];
  constructor(readonly far: boolean) {}

  add(color: number, geometry: THREE.BufferGeometry, x: number, y: number, z: number) {
    const part = geometry.index ? geometry.toNonIndexed() : geometry;
    part.translate(x, y, z);
    part.deleteAttribute('uv');
    const paint = new THREE.Color(color);
    const count = part.attributes.position.count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < colors.length; i += 3) paint.toArray(colors, i);
    if (!this.far && !part.hasAttribute('edges')) {
      part.setAttribute('edges', new THREE.BufferAttribute(new Float32Array(count * 4).fill(1), 4));
    }
    this.pieces.push(part.setAttribute('color', new THREE.BufferAttribute(colors, 3)));
  }

  box(c: number, x: number, y: number, z: number, w: number, h: number, d: number, tilt = 0, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (!this.far) {
      // Distances to the four sides of each plate in metres, before any
      // rotations. This keeps the wear off the triangles' internal diagonals.
      const { uv, normal } = g.attributes;
      const distances = new Float32Array(uv.count * 4);
      for (let i = 0; i < uv.count; i++) {
        const a = normal.getX(i) ? d : w, b = normal.getY(i) ? d : h;
        const u = uv.getX(i) * a, v = uv.getY(i) * b;
        distances.set([u, a - u, v, b - v], i * 4);
      }
      g.setAttribute('edges', new THREE.BufferAttribute(distances, 4));
    }
    this.add(c, g.rotateZ(tilt).rotateY(yaw), x, y, z);
  }

  drum(c: number, x: number, y: number, z: number, r: number, h: number, top = r, horizontal = false) {
    const g = new THREE.CylinderGeometry(top, r, h, this.far ? 8 : 16);
    if (horizontal) g.rotateX(halfPi);
    this.add(c, g, x, y, z);
  }

  profile(points: number[][], depth: number) {
    const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2);
  }

  // Each rail is centred on a face and the slats sit just proud of it.
  grille(x: number, y: number, z: number, w: number, h: number, rows: number, side = 1) {
    this.box(black, x, y, z, w, h, 0.08);
    if (this.far) return;
    for (let i = 0; i < rows; i++) {
      this.box(steel, x, y + h * ((i + 0.5) / rows - 0.5), z + side * 0.055, w - 0.1, h * 0.46 / rows, 0.085);
    }
  }

  finish() { return mergeGeometries(this.pieces); }
}

// Two lines of faded inventory markings and a small metal data plate.
function label(p: Parts, x: number, y: number, z: number) {
  if (p.far) return;
  p.box(iron, x - 0.25, y, z, 0.18, 0.19, 0.016);
  for (let i = 0; i < 6; i++) {
    p.box(chalk, x - 0.085 + i * 0.075, y + 0.04, z, i % 3 === 1 ? 0.024 : 0.058, 0.083, 0.012);
  }
  p.box(faded, x + 0.036, y - 0.047, z, 0.31, 0.029, 0.012);
}

function shelter(p: Parts) {
  // A shallow folded roof with a raised ridge on one side. The
  // load-bearing ribs run down the bevels into broad concrete feet.
  const shell = (c: number, z: number, depth: number, inset: number) => {
    const a = 3.49 - inset, b = 4.12 - inset;
    p.add(c, p.profile([[-a, 0], [a, 0], [a, 2.74], [a - 1.25, b], [1.3, b],
      [0.97, b - 0.29], [-a + 1.16, b - 0.29], [-a, 2.74]], depth), 0, 0, z);
  };
  shell(field, 0, 7.7, 0.14);
  p.box(iron, 0, 0.25, 0, 7.1, 0.5, 7.8);
  for (const z of p.far ? [-3.7, 3.7] : [-3.7, -1.85, 0, 1.85, 3.7]) {
    if (!p.far) shell(iron, z, 0.35, 0.075);
    shell(olive, z, 0.22, 0);
    if (!p.far) for (const s of sides) {
      p.box(steel, s * 3.5, 1.32, z, 0.16, 2.62, 0.27);
      // The end feet project 2 cm beyond the steel wall to avoid z-fighting.
      p.box(concrete, s * 3.33, 0.41, z, 0.54, 0.82, 0.57);
    }
  }
  p.box(iron, -0.65, 3.89, -1.87, 2.69, 0.24, 2.74);
  p.box(olive, -0.65, 4.13, -1.87, 2.48, 0.24, 2.52);
  p.box(steel, 1.81, 4.16, 0, 0.49, 0.22, 7.72);
  p.box(zinc, 1.79, 4.33, 0, 0.18, 0.14, 7.63);
  if (!p.far) {
    p.box(black, -0.65, 4.27, -1.87, 2.07, 0.06, 2.14);
    for (let i = 0; i < 13; i++) p.box(steel, -0.65, 4.32, -2.83 + i * 0.16, 1.98, 0.09, 0.081);
    for (let i = 0; i < 10; i++) p.box(faded, -1.98 + i * 0.29, 3.7, 1.85, 0.064, 0.07, 3.55);
    for (const s of sides) for (const z of [-2.78, -0.92, 0.92, 2.78]) {
      p.box(iron, s * 3.36, 2.12, z, 0.1, 0.68, 1.44);
      for (let k = 0; k < 4; k++) p.box(steel, s * 3.43, 1.91 + 0.143 * k, z, 0.1, 0.066, 1.36);
      p.box(olive, s * 3.36, 1.1, z, 0.12, 1.12, 1.45);
    }
  }
  const sill = 0.24;
  for (const s of sides) {
    p.box(iron, 0, 1.59, s * 3.9, 6.58, 3.18, 0.13);
    p.box(black, -0.57, 1.42, s * 3.99, 4.41, 2.84, 0.1);
    // A solid bottom rail seats 4 cm into the slab at both detail levels.
    // End the shutter at its top so only the rail meets the roof.
    p.box(iron, -0.57, (sill - 0.04) / 2, s * 4.085, 4, sill + 0.04, 0.17);
    p.box(steel, -0.57, (sill + 2.66) / 2, s * 4.05, 3.97, 2.66 - sill, 0.06);
    p.box(faded, 2.53, 1.48, s * 4.01, 1.36, 2.93, 0.18);
    p.box(olive, -0.54, 3.07, s * 4.02, 4.95, 0.32, 0.36);
    if (p.far) continue;
    // The short intake and a mesh guard fill the step below the ridge.
    p.grille(1.74, 3.54, s * 3.882, 1.32, 0.43, 3, s);
    p.box(field, -0.8, 3.443, s * 3.899, 3.33, 0.399, 0.096);
    label(p, -1.93, 3.452, s * 3.951);
    // Roller shutter, recessed service hatch and conduit.
    for (let i = 1; i < 13; i++) p.box(i < 3 ? iron : zinc, -0.57, 0.13 + i * 0.2, s * 4.093, 3.97, 0.045, 0.038);
    for (const x of [-2.78, 1.65]) {
      p.box(field, x, 1.46, s * 4.07, 0.28, 2.92, 0.24);
      p.box(iron, x, 0.35, s * 4.1, 0.34, 0.7, 0.2);
    }
    p.box(black, -0.57, 2.88, s * 4.09, 3.93, 0.1, 0.14);
    p.box(chalk, -0.57, 2.86, s * 4.161, 0.92, 0.048, 0.03);
    p.grille(2.54, 2.41, s * 4.11, 1.11, 0.66, 5, s);
    p.box(olive, 2.47, 1.2, s * 4.11, 0.92, 1.35, 0.09);
    p.box(iron, 2.19, 1.23, s * 4.17, 0.065, 0.37, 0.05);
    label(p, 2.45, 1.61, s * 4.16);
    for (const x of [-3.19, -3.05]) p.drum(x < -3.1 ? rust : zinc, x, 1.54, s * 4.05, 0.058, 3);
  }
}

function cargo(p: Parts) {
  // The communications rack bolts to the 5.32 m deck between the rails.
  p.box(iron, 0, 2.66, 0, 10.19, 5.32, 4.94);
  p.box(field, 0, 2.66, 0, 10.3, 4.63, 4.98);
  for (const s of sides) {
    // Step the rails, posts and corner castings out by 1 cm at each joint.
    for (const y of [0.2, 5.28]) p.box(olive, 0, y, s * 2.45, 10.5, 0.44, 0.26);
    for (const x of [-5.04, 1.79, 5.04]) p.box(olive, x, 2.67, s * 2.45, 0.38, 5.28, 0.28);
    p.box(steel, 3.44, 1.88, s * 2.51, 2.81, 2.48, 0.11);
    p.grille(3.45, 3.95, s * 2.516, 2.44, 1.34, 8, s);
    if (p.far) continue;
    for (let i = 0; i < 17; i++) p.box(i % 5 === 1 ? olive : field, -4.65 + i * 0.377, 2.73, s * 2.514, 0.171, 4.5, 0.14);
    for (const x of [-4.98, 5]) for (const y of [0.25, 5.22]) {
      p.box(steel, x, y, s * 2.33, 0.49, 0.5, 0.54);
      p.box(black, x, y, s * 2.603, 0.25, 0.14, 0.012);
    }
    for (const x of [2.83, 4.07]) {
      p.box(olive, x, 1.88, s * 2.57, 1.2, 2.38, 0.06);
      p.box(iron, x - 0.38, 1.87, s * 2.607, 0.08, 0.44, 0.024);
    }
    label(p, 4.11, 2.67, s * 2.608);
    // End doors with recessed locking bars and hinge plates.
    for (const t of sides) {
      p.box(olive, s * 5.16, 2.62, t * 1.13, 0.05, 4.51, 2.19);
      for (const z of [0.41, 1.69]) {
        p.drum(zinc, s * 5.193, 2.66, t * z, 0.052, 4.87);
        for (const y of [0.61, 1.97, 4.57]) p.box(iron, s * 5.19, y, t * z, 0.12, 0.13, 0.25);
      }
      for (const y of [0.88, 2.5, 4.29]) p.box(steel, s * 5.189, y, t * 2.11, 0.105, 0.23, 0.56);
    }
    for (const y of [0.48, 4.98]) p.box(steel, -1.63, y, s * 2.57, 6.1, 0.11, 0.06);
  }
  p.box(olive, 0.64, 5.39, 0, 1.05, 0.14, 4.65);
}

function tower(p: Parts) {
  p.box(concrete, 0, 0.27, 0, 3.2, 0.54, 3.2);
  p.box(olive, 0, 1.24, 0, 2.56, 1.45, 2.56);
  p.box(iron, 0, 3.98, 0, 1.62, 4.06, 1.62);
  p.box(steel, 0, 5.91, 0, 2.42, 0.3, 2.42);
  p.box(iron, 0, 6.13, 0, 4.8, 0.25, 4.8);
  p.box(field, 0, 6.78, -0.26, 3.72, 1.08, 3.55);
  p.box(glass, 0, 7.72, -0.26, 3.62, 0.81, 3.42);
  p.box(black, 0, 8.16, -0.15, 4.18, 0.16, 4.18);
  p.box(olive, 0, 8.34, -0.15, 4.04, 0.21, 4.02);
  p.box(steel, 0.69, 8.57, -0.75, 1.28, 0.29, 1.53);
  for (const [x, top] of [[-1.58, 10], [-1.25, 9.31], [1.68, 9.72]]) {
    p.drum(iron, x, (top + 8.4) / 2, -1.31, p.far ? 0.055 : 0.026, top - 8.4);
    if (!p.far) p.drum(zinc, x, 8.62, -1.31, 0.086, 0.4);
  }
  if (p.far) return;
  for (const s of sides) {
    for (const t of sides) {
      p.box(steel, s * 1.21, 1.14, t * 1.14, 0.41, 1.71, 0.45, s * 0.18);
      p.box(olive, s * 0.865, 3.94, t * 0.865, 0.24, 4, 0.24);
      p.box(steel, s * 1.31, 5.57, t * 0.86, 0.17, 1.49, 0.22, -s * 0.91);
      p.box(olive, s * 1.79, 7.68, t * 1.68 - 0.26, 0.17, 0.98, 0.17);
    }
    p.box(steel, 0, 3.96, s * 0.84, 1.4, 3.81, 0.1);
    p.box(black, s * 0.814, 4.07, 0, 0.05, 3.43, 1.36);
    for (let k = 0; k < 9; k++) p.box(steel, s * 0.874, 2.8 + k * 0.32, 0, 0.105, 0.13, 1.3);
    for (const i of [-1, 0, 1]) {
      p.box(iron, i * 0.88, 7.7, -0.26 + s * 1.714, 0.086, 0.92, 0.1);
      p.box(iron, s * 1.826, 7.7, -0.26 + i * 0.88, 0.1, 0.92, 0.086);
      p.box(zinc, s * 2.34, 6.72, i * 2.34, 0.059, 1.04, 0.059);
      p.box(zinc, i * 1.18, 6.72, s * 2.34, 0.055, 1.04, 0.055);
    }
    for (const y of [6.72, 7.24]) {
      p.box(steel, 0, y, s * 2.34, 4.72, 0.057, 0.057);
      p.box(steel, s * 2.34, y, 0, 0.057, 0.057, 4.72);
    }
    p.box(olive, 0, 7.23, s * 1.79 - 0.26, 3.81, 0.17, 0.15);
    p.box(olive, s * 1.86, 7.23, -0.26, 0.15, 0.17, 3.55);
    for (const t of [-1, 0, 1]) {
      p.box(olive, s * 1.88, 6.673, -0.26 + t * 1.117, 0.109, 0.73, 1.065);
      p.box(steel, s * 1.864, 6.951, -0.26 + t * 1.117, 0.193, 0.083, 0.44);
    }
    p.box(zinc, s * 0.332, 3.97, -1.025, 0.062, 4.05, 0.072);
  }
  // A raised gutter, removable roof access panel and two service ducts.
  for (const s of sides) {
    p.box(steel, s * 1.946, 8.47, -0.15, 0.12, 0.13, 3.99);
    p.box(steel, 0, 8.47, -0.15 + s * 1.936, 3.85, 0.13, 0.12);
    p.box(steel, 0.69 + s * 0.38, 8.473, 0.74, 0.129, 0.104, 1.47);
  }
  p.box(iron, -0.9, 8.463, 0.45, 1.47, 0.063, 1.93);
  p.box(field, -0.9, 8.51, 0.45, 1.34, 0.072, 1.83);
  for (let i = 0; i < 4; i++) p.box(olive, -0.9, 8.56, -0.121 + i * 0.38, 1.18, 0.058, 0.096);
  for (let i = 0; i < 13; i++) p.box(steel, 0, 2.11 + i * 0.31, -1.04, 0.72, 0.052, 0.064);
  p.grille(0, 1.26, 1.29, 1.96, 1.02, 6);
  label(p, 0.98, 6.95, 1.521);
  // Stencil 17 on one lift panel.
  p.box(chalk, -0.33, 4.02, 0.895, 0.119, 0.91, 0.018);
  p.box(chalk, -0.42, 4.35, 0.895, 0.105, 0.2, 0.018, -0.76);
  p.box(chalk, 0.198, 4.42, 0.895, 0.532, 0.11, 0.018);
  p.box(chalk, 0.246, 3.95, 0.895, 0.135, 0.78, 0.018, -0.38);
  for (let i = 0; i < 7; i++) p.box(iron, 0.69, 8.732, -1.34 + i * 0.19, 1.11, 0.052, 0.11);
}

function turbine(p: Parts) {
  p.box(iron, 0, 0.21, 0, 5.6, 0.42, 6.2);
  p.box(olive, 0, 0.82, 0, 4.3, 0.8, 5.6);
  const fan = (c: number, z: number, r: number, length: number) =>
    p.drum(c, 0, 2.18, z, r, length, r, true);
  fan(steel, 0, 1.7, 5.66);
  for (const s of sides) {
    fan(olive, s * 2.46, 1.92, 0.85);
    fan(iron, s * 2.89, 1.77, 0.12);
    fan(black, s * 2.95, 1.53, 0.04);
    fan(steel, s * 3, 0.4, 0.11);
    p.box(field, s * 2.17, 1.12, 0, 1.06, 1.42, 5.53);
    if (p.far) continue;
    fan(rust, s * 1.97, 1.76, 0.13);
    fan(iron, s * 1.15, 1.83, 0.27);
    fan(zinc, s * 1.14, 1.86, 0.1);
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8, x = Math.sin(a), y = Math.cos(a);
      p.box(steel, x * 0.92, 2.18 + y * 0.92, s * 2.989, 0.168, 1.11, 0.036, 0.27 - a);
      p.box(zinc, x * 1.655, 2.18 + y * 1.655, s * 2.96, 0.09, 0.09, 0.088, -a);
    }
    for (const r of [0.62, 1.03, 1.4]) {
      p.add(iron, new THREE.TorusGeometry(r, 0.029, 4, 24), 0, 2.18, s * 3.049);
    }
    for (let i = 0; i < 4; i++) p.box(iron, 0, 2.18, s * 3.076, 0.061, 3.09, 0.043, i * Math.PI / 4);
    for (const t of sides) {
      p.drum(t > 0 ? rust : steel, s * (2.21 + t * 0.21), 1.96, 0, 0.14, 5.13, 0.14, true);
    }
    for (const z of [-2.58, -1.12, 1.12, 2.58]) {
      p.box(iron, s * 2.2, 1.31, z, 1.01, 1.77, 0.19);
      p.box(steel, s * 2.23, 2.17, z, 1.02, 0.09, 0.22);
    }
  }
}

function tanks(p: Parts) {
  p.box(steel, 0, 0.16, 0, 5.4, 0.32, 3.1);
  p.box(iron, 0, 0.63, 0, 5.16, 0.64, 2.77);
  for (const s of sides) {
    const x = s * 1.255;
    const tank = (c: number, y: number, r: number, h: number, top = r) => p.drum(c, x, y, 0, r, h, top);
    tank(s < 0 ? canvas : faded, 2.38, 1.146, 3.32);
    tank(zinc, 4.17, 1.146, 0.26, 0.73);
    tank(iron, 4.37, 0.43, 0.18);
    tank(olive, 4.52, 0.5, 0.16);
    for (const h of [1.45, 3.53]) tank(iron, h, 1.173, 0.14);
    if (p.far) continue;
    tank(steel, 1.03, 1.178, 0.25);
    tank(rust, 4.02, 1.174, 0.074);
    for (const t of sides) {
      p.box(olive, s * 2.59, 2.23, t * 1.35, 0.179, 4.06, 0.2);
      p.box(olive, 0, 4.24, t * 1.35, 5.36, 0.16, 0.2);
      p.drum(rust, x - 0.57, 2.55, t * 1.22, 0.085, 3.19);
      for (const h of [1.45, 3.53]) p.box(steel, x - 0.57, h, t * 1.18, 0.24, 0.17, 0.34);
    }
    p.box(olive, s * 2.59, 4.24, 0, 0.179, 0.16, 2.8);
    p.box(iron, x, 2.61, 1.15, 0.72, 0.35, 0.073);
    label(p, x, 2.61, 1.19);
    p.box(zinc, 0.24 * s, 2.58, 1.425, 0.043, 3.68, 0.06);
  }
  if (!p.far) for (let i = 0; i < 11; i++) p.box(steel, 0, 0.99 + i * 0.326, 1.45, 0.51, 0.048, 0.048);
}

function pipes(p: Parts) {
  p.box(steel, 0, 0.14, 0, 3.2, 0.28, 2.1);
  for (const x of [-0.97, 0, 0.97]) {
    const c = x === 0 ? rust : zinc;
    if (p.far) {
      p.box(c, x, 0.81, 0, 0.57, 1.08, 1.54);
      continue;
    }
    p.add(c, new THREE.TorusGeometry(0.68, 0.26, 10, 14, Math.PI).rotateY(halfPi), x, 0.41, 0);
    for (const s of sides) {
      p.drum(iron, x, 0.43, s * 0.68, 0.36, 0.31);
      p.drum(steel, x, 0.53, s * 0.68, 0.375, 0.061);
    }
  }
}

function generator(p: Parts) {
  p.box(iron, 0, 0.19, 0, 3.2, 0.38, 2);
  p.box(field, 0, 1.55, 0, 3.03, 2.38, 1.76);
  p.box(olive, 0, 2.79, 0, 3.19, 0.17, 1.96);
  for (const s of sides) {
    p.grille(-0.58, 1.61, s * 0.895, 1.42, 1.79, 10, s);
    p.drum(iron, 1.02, 3.37, s * 0.43, 0.212, 1.05);
    p.drum(rust, 1.02, 4, s * 0.43, 0.151, 0.44);
    if (p.far) continue;
    p.drum(black, 1.02, 4.215, s * 0.43, 0.119, 0.02);
    for (const h of [3.04, 3.72]) p.drum(zinc, 1.02, h, s * 0.43, 0.246, 0.064);
    for (const x of [-1.45, 1.45]) p.box(iron, x, 1.55, s * 0.93, 0.143, 2.53, 0.134);
    p.box(steel, 0.774, 1.6, s * 0.886, 1.06, 1.98, 0.09);
    p.box(olive, 0.774, 1.6, s * 0.93, 0.985, 1.89, 0.056);
    p.box(black, 0.774, 2.1, s * 0.97, 0.664, 0.344, 0.04);
    label(p, 0.78, 0.98, s * 0.965);
  }
}

function relay(p: Parts) {
  p.box(iron, 0, 0.16, 0, 2, 0.32, 2);
  p.box(olive, 0, 0.62, 0, 1.32, 0.95, 1.32);
  p.drum(steel, 0, 2.45, 0, 0.185, 2.9, 0.09);
  p.drum(iron, 0, 3.79, 0, 0.044, 0.62);
  for (const s of sides) {
    p.box(zinc, s * 0.54, 2.88, 0, 0.19, 1.5, 0.41);
    p.box(iron, s * 0.26, 2.4, 0, 0.51, 0.094, 0.154);
    if (p.far) continue;
    p.box(iron, s * 0.26, 3.36, 0, 0.51, 0.094, 0.154);
    p.box(steel, s * 0.32, 1.46, 0, 0.12, 1.26, 0.135, s * 0.43);
    p.drum(iron, s * 0.848, 2.17, 0.45, 0.02, 3.84);
    p.drum(steel, s * 0.848, 0.68, 0.45, 0.056, 0.96);
  }
}

function mast(p: Parts) {
  p.box(concrete, 0, 0.22, 0, 1.8, 0.44, 1.8);
  p.box(olive, 0, 0.97, 0, 1.26, 1.18, 1.24);
  p.box(steel, 0, 6.69, 0, 1.78, 0.11, 0.24);
  if (p.far) p.box(iron, 0, 4.1, 0, 0.42, 5.25, 0.42);
  for (const s of sides) {
    p.box(iron, s * 0.456, 7.135, 0, 0.79, 0.79, 0.389);
    p.box(chalk, s * 0.456, 7.135, 0.203, 0.642, 0.616, 0.039);
    p.box(olive, s * 0.456, 7.555, 0.112, 0.85, 0.09, 0.62);
    if (p.far) continue;
    for (const x of [-0.14, 0.14]) p.box(iron, s * 0.456 + x, 7.14, 0.236, 0.036, 0.64, 0.035);
    p.box(iron, s * 0.456, 7.13, 0.235, 0.65, 0.044, 0.035);
    for (const t of sides) p.box(steel, s * 0.258, 4.08, t * 0.25, 0.075, 5.19, 0.076);
    for (let i = 0; i < 8; i++) {
      const angle = (i % 2 ? 1 : -1) * 0.67;
      p.box(iron, 0, 1.88 + i * 0.635, s * 0.25, 0.053, 0.82, 0.055, angle);
      p.box(iron, s * 0.258, 1.88 + i * 0.635, 0, 0.053, 0.82, 0.055, angle, halfPi);
    }
  }
  if (!p.far) {
    p.drum(black, 0, 4.11, 0, 0.067, 5.26);
    p.grille(0, 0.99, 0.63, 0.94, 0.84, 6);
  }
}

function barrier(p: Parts) {
  const profile = [[-0.5, 0], [0.5, 0], [0.5, 0.21], [0.238, 0.58], [0.171, 1.2],
    [-0.171, 1.2], [-0.238, 0.58], [-0.5, 0.21]];
  p.add(concrete, p.profile(profile, 4.4).rotateY(halfPi), 0, 0, 0);
  if (p.far) return;
  for (const s of sides) {
    p.box(iron, 1.24 * s, 0.079, 0, 0.42, 0.158, 1.007);
    p.box(steel, 1.5 * s, 1.197, 0, 0.186, 0.016, 0.094);
    for (const t of sides) p.box(olive, 1.94 * t, 0.79, s * 0.216, 0.183, 0.36, 0.046);
  }
}

function supplies(p: Parts) {
  p.box(iron, 0, 0.11, 0, 3.3, 0.22, 2.3);
  for (let level = 0; level < 2; level++) {
    const y = 0.665 + level * 0.89;
    p.box(level ? canvas : olive, -0.58, y, 0, 2.02, 0.86, 1.99);
    if (p.far) continue;
    p.box(level ? faded : field, -0.58, y + 0.302, 0, 2.072, 0.163, 2.04);
    p.box(iron, -0.58, y + 0.19, 0, 2.064, 0.052, 2.04);
    for (const s of sides) {
      p.box(iron, -0.58 + s * 0.681, y, 0, 0.119, 0.89, 2.1);
      p.box(steel, -0.58 + s * 0.681, y + 0.19, 0, 0.186, 0.207, 2.15);
      p.box(black, -0.58, y + 0.027, s * 1.008, 0.56, 0.146, 0.062);
      p.box(steel, -0.58, y + 0.055, s * 1.042, 0.489, 0.064, 0.03);
      label(p, -0.58, y - 0.237, s * 1.002);
    }
  }
  for (const s of sides) {
    p.drum(s > 0 ? rust : steel, 1.08, 0.917, s * 0.53, 0.47, 1.4);
    if (p.far) continue;
    for (const h of [0.267, 0.692, 1.16, 1.615]) p.drum(iron, 1.08, h, s * 0.53, 0.49, 0.057);
    p.drum(black, 1.32, 1.633, s * 0.53, 0.073, 0.06);
  }
}

function fence(p: Parts) {
  p.box(concrete, 0, 0.17, 0, 7.89, 0.34, 0.52);
  p.box(iron, 0, 2.16, 0, 7.8, 0.095, 0.1);
  for (const x of [-3.76, 0, 3.76]) {
    p.box(olive, x, 1.25, 0, 0.15, 2.5, 0.16);
    p.box(concrete, x, 0.355, 0, 0.48, 0.71, 0.8);
  }
  if (p.far) return;
  for (let i = 0; i < 9; i++) p.box(steel, 0, 0.46 + i * 0.204, 0, 7.5, 0.028, 0.03);
  for (let i = -17; i <= 17; i++) p.box(iron, i * 0.214, 1.25, 0, 0.028, 1.82, 0.03);
  p.box(iron, 0, 2.46, 0, 7.55, 0.029, 0.031);
  p.box(field, 2.78, 1.48, 0, 0.93, 0.57, 0.07);
  label(p, 2.78, 1.48, 0.041);
}

const models = { shelter, tower, cargo, turbine, tanks, pipes, generator, relay, mast, barrier, supplies, fence };
export const OUTPOST_MODELS = Object.keys(models) as (keyof typeof models)[];

export function outpostMesh(kind: keyof typeof models, far: boolean) {
  const parts = new Parts(far);
  models[kind](parts);
  return parts.finish();
}
