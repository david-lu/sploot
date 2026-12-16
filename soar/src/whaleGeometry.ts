import * as THREE from 'three';

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const PI = Math.PI;
const bell = (x: number, width: number) => Math.exp(-((x / width) ** 2));
const spine = (z: number) => clamp((6 - z) / 12, 0, 4);

// Interpolate landmark sections with non-uniform spacing. Close sections
// give the lip and the trailing edge a tight turn without pinching the cheek.
function profile(rows: number[][]) {
  const times = new Float32Array(rows.map(r => r[0]));
  const values = new Float32Array(rows.flatMap(r => r.slice(1)));
  const curve = new THREE.CubicInterpolant(times, values, rows[0].length - 1);
  return (t: number) => curve.evaluate(t);
}

// From the crown over the lips to the throat. Each horizontal slice
// runs around the nose from the cheek at z=23 to the tip on the midline.
// Fraction around flank, cheek x/y, nose z/y.
const face = profile([
  [0, 0, 9.6, 23, 9.6], [.08, 2.6, 9.14, 29.2, 8.5],
  [.16, 5.2, 7.95, 36.4, 6.55], [.24, 7.36, 6.12, 41.8, 5.28],
  [.32, 8.94, 3.98, 44.2, 4.54], [.4, 9.97, 1.56, 45.65, 3.82],
  [.445, 10.22, .2, 46.08, 3.21], [.475, 10.18, -.75, 46.14, 2.76],
  [.5, 9.68, -1.39, 45.62, 2.28], [.522, 10.53, -1.85, 46.64, 1.99],
  [.547, 10.8, -2.49, 46.89, 1.43], [.6, 10.46, -4.3, 46.36, .26],
  [.66, 9.77, -6.18, 44.4, -1.87], [.75, 8.21, -8.18, 40, -4.89],
  [.84, 5.81, -9.51, 34.5, -7.84], [.92, 3.02, -10.22, 28.7, -9.7],
  [1, 0, -10.47, 23, -10.47],
]);

// Distance aft of cheek, breadth, depth and centre height. The broad
// chest narrows into a tall, thin keel, then flattens into the flukes.
const trunk = profile([
  [0, 10.4, 10.14, -.38], [5, 10.61, 10.56, -.22], [10, 10.78, 10.78, -.08],
  [18, 10.02, 10.55, .1], [28, 7.97, 8.99, .25], [36, 5.55, 6.62, .42],
  [43, 3.61, 5.01, .52], [50, 2.41, 4.12, .35], [57, 1.56, 2.78, .14],
  [61, 1.74, 1.83, .06], [64, 1.9, 1.05, 0], [66, 0, 0, 0],
]);

const eyeZ = 22.2, eyeY = -.35;
const eyeLine = (z: number) => eyeY - .115 * (z - eyeZ);

export function whaleGeometry(coarse: number[] = []) {
  const positions: number[] = [], uv: number[] = [], indices: number[] = [];
  const blade: number[] = [];
  const joints: number[] = [], weights: number[] = [], tint: number[] = [];
  function vertex(x: number, y: number, z: number, u: number, v: number, bone: number, value = 1) {
    const index = positions.length / 3;
    positions.push(x, y, z);
    uv.push(u, 1 - v);
    tint.push(value, value, value);
    blade.push(0, 0, 0);
    const i = Math.floor(bone), blend = bone - i;
    joints.push(i, Math.ceil(bone), 0, 0);
    weights.push(1 - blend, blend, 0, 0);
    return index;
  }

  function skin(id: number, from: number, to: number, blend: number) {
    joints[4 * id] = from;
    joints[4 * id + 1] = to;
    weights[4 * id] = 1 - blend;
    weights[4 * id + 1] = blend;
  }

  // A single continuous surface across the back, jaw, belly and nose.
  // Share indices along the symmetry plane and collapse poles to one vertex.
  function grid(rows: number, cols: number, point: (i: number, j: number) => number, reverse: boolean,
    rowCuts: number[] = [], colCuts: number[] = []) {
    // The physics mesh can collapse distant vertices to a coarser grid.
    // Keep the seams and the corners of the shoulder openings in both.
    const coarseCols: number[] = [];
    const row: number[] = [];
    for (let i = 0; i <= rows; i++) {
      const keepRow = i % 8 === 0 || i === rows || rowCuts.includes(i);
      let previous = -1, corner = -1;
      for (let j = 0; j <= cols; j++) {
        const a = previous, b = previous = row[j], d = row[j - 1], c = row[j] = point(i, j);
        if (keepRow) {
          if (j % 8 === 0 || j === cols || colCuts.includes(j)) corner = c;
          coarseCols[j] = corner;
        }
        if (c >= 0) coarse[c] ??= coarse[coarseCols[j]] ?? coarseCols[j];
        if (!i || !j || a < 0 || b < 0 || c < 0 || d < 0) continue;
        if (a !== b && a !== d) reverse ? indices.push(a, d, b) : indices.push(a, b, d);
        if (b !== c && c !== d) reverse ? indices.push(b, d, c) : indices.push(b, c, d);
      }
    }
  }

  // Concentrate rings near the mouth, shoulder and the narrow dorsal.
  const distances = [0], fractions = [0];
  function span(values: number[], to: number, count: number) {
    const start = values[values.length - 1];
    for (let i = 1; i <= count; i++) values.push(lerp(start, to, i / count));
  }
  span(distances, 9, 22); span(distances, 32, 26);
  span(distances, 44, 25); span(distances, 62, 19); span(distances, 66, 9);
  span(fractions, .1, 15); span(fractions, .4, 25); span(fractions, .56, 28); span(fractions, 1, 60);
  const nose = 68, last = nose + distances.length - 1, belly = fractions.length - 1;
  // Leave a loop in each flank. The flipper grows from these very vertices.
  const shoulders: { id: number; angle: number }[][] = [[], []];
  const front = nose + 12, rear = nose + 34, upper = 40, lower = 86;
  const seam = new Map<number, number>();
  for (const side of [-1, 1]) {
    grid(last, belly, (i, j) => {
      if (i > front && i < rear && j > upper && j < lower) return -1;
      const key = i === last ? -1 : i <= nose && (j === 0 || j === belly) ? j : i * (belly + 1) + j;
      const shared = !i || !j || j === belly || i === last;
      if (shared && seam.has(key)) return seam.get(key)!;
      const t = fractions[j], sin = Math.sin(PI * t), cos = Math.cos(PI * t);
      const [cx, cy, nz, ny] = face(t);
      const angle = Math.min(i / nose, 1) * PI / 2;
      const across = Math.sin(angle), forward = Math.cos(angle);
      const distance = distances[Math.max(0, i - nose)];
      const [w, h, centre] = trunk(distance);
      const blend = smoothstep(distance, 0, 8);
      let x = lerp(cx * across, w * sin, blend);
      let y = lerp(lerp(cy, ny, forward ** 2.45), centre + h * cos, blend);
      let z = 23 + (nz - 23) * forward - distance;
      let value = 1;

      // Pleats wrap the chin, sweep back under the flippers and converge
      // under the chest. Darken just the recessed valleys.
      const throat = smoothstep(t, .549, .6) * smoothstep(z, -6, 10)
        * (1 - bell(z - 11, 9) * bell(t - .61, .11));
      if (throat) {
        const rib = 25 * (1 - t) * across * (1 + .21 * smoothstep(distance, 3, 30));
        const groove = (.5 - .5 * Math.cos(2 * PI * rib)) ** 2;
        const relief = throat * (.066 - .226 * groove);
        x += relief * sin * across;
        y += relief * cos;
        z += relief * sin * forward;
        value *= 1 - .48 * groove * throat;
      }

      if (z > 13) {
        // The brow wraps around a recessed socket and trails into the shoulder.
        const lid = y - eyeLine(z);
        const orbit = Math.hypot((z - eyeZ) / 1.82, lid / 1.06);
        x += .51 * bell(orbit - 1.06, .42) - .52 * bell(orbit, .78)
          + .43 * bell(lid - 1.44, .97) * bell(z - 21, 3.45);
        value *= 1 - .67 * bell(orbit, 1.19);
        const lip = bell(t - .5, .013) * (1 - blend);
        value *= 1 - .8 * lip;

        // Raised median ridge, paired blowholes and rows of tubercles.
        // Sculpt them in the same grid so feet and shadows follow the relief.
        if (t < .43) {
          const ridge = bell(x, .78) * bell(z - 36, 8.1);
          y += .47 * ridge;
          const blow = Math.hypot((x - .56 - .13 * (26 - z)) / .41, (z - 26) / 1.21);
          y += .36 * bell(blow - 1.18, .54) - .36 * bell(blow, .75);
          value *= 1 - .93 * bell(blow, .85);
          const row = (z - 27) / 2.74;
          const knots = bell(x, .46) * bell(row - Math.round(row), .21);
          const flank = (z - 30) / 2.43 + .19 * side;
          const warts = bell(x - 5.21 + .016 * (z - 35) ** 2, .53)
            * bell(flank - Math.round(flank), .23) * smoothstep(x, .5, 2);
          const bumps = (knots + warts) * smoothstep(z, 27, 31) * smoothstep(.43 - t, 0, .11);
          y += bumps * .43;
          value += bumps * .54;
        }
      }

      // Muscle above the flipper root, a low ridge along the tail stock,
      // then the swept hook of the dorsal growing out of that ridge.
      x += .63 * bell(z - 12, 7.4) * bell(t - .54, .15);
      if (t < .26 && distance > 24) {
        const keel = bell(t, .065) * bell(z + 23, 10);
        const fin = bell(t, .051) * bell(z + 14.6, 3.78);
        y += .77 * keel + 5.03 * fin ** 1.7;
        z -= 5.8 * fin ** 2;
        value += .27 * keel;
      }

      const u = (23.8 * (1 - forward * smoothstep(sin, 0, .72)) + distance) / 89.8;
      const id = vertex(side * x, y, z, u, .8 * t, spine(z), value);
      if (shared) seam.set(key, id);
      if (i >= front && i <= rear && j >= upper && j <= lower) {
        const angle = Math.atan2((y + 2) / 4.7, (z - 10.8) / 7.35);
        shoulders[side < 0 ? 0 : 1].push({ id, angle });
      }
      return id;
    }, side < 0, [nose, front, rear], [upper, lower]);
  }

  // A convex cornea set inside overlapping upper and lower eyelids.
  // Negative U marks the cornea. Keep the iris coordinates continuous
  // across the lid seam so it can't repeat the highlight during a blink.
  const eye = profile([
    [0, 10.78], [.48, 10.705], [.84, 10.505], [1, 10.38],
    [1.06, 10.63], [1.18, 10.81], [1.32, 10.82], [1.53, 10.68], [1.88, 9.72],
  ]);
  for (const side of [-1, 1]) {
    let start = 0, pupil = 0;
    const socket = vertex(side * 8.5, eyeY, eyeZ, .274, .365, 0);
    grid(26, 64, (i, j) => {
      // Close the eye behind the cheek, including while the lids move.
      if (i === 26) return socket;
      if (!i && j) return pupil;
      if (j === 64) return start;
      const r = i <= 12 ? i / 12 : lerp(1.01, 1.88, (i - 13) / 12);
      const a = j * PI / 32, dz = 1.42 * r * Math.cos(a);
      const dy = .766 * r * Math.sin(a) * (1 - .27 * Math.cos(a) ** 2);
      const z = eyeZ + dz, y = eyeLine(z) + dy;
      const x = eye(r)[0] + .105 * dy - .037 * dz;
      const id = i <= 12
        ? vertex(side * x, y, z, -.274, .365, 0)
        : vertex(side * x, y, z, (46.8 - z) / 89.8, .365 - .026 * dy, 0,
          .21 + .87 * smoothstep(r, 1.05, 1.32));
      blade[3 * id] = dz;
      blade[3 * id + 1] = dy;
      if (i > 12) {
        const lid = (side < 0 ? 9 : 11) + (dy < 0 ? 1 : 0);
        const influence = Math.abs(dy) / (.766 * r) * (1 - smoothstep(r, 1.16, 1.87));
        skin(id, 0, lid, influence);
      }
      if (!i) pupil = id;
      if (!j) start = id;
      return id;
    }, side < 0, [12, 13]);
  }

  // Span, leading and trailing edges, camber, half thickness and twist.
  // Keep a full leading edge and sharpen the blade towards the trailing edge.
  const flipper = profile([
    [13.8, 15, 5.9, -3.6, 1.68, .76], [17.5, 13.5, 2.55, -5.25, 1.39, 1],
    [22, 10.15, -2, -6.65, 1.12, .85], [26, 6.05, -5.13, -7.14, .87, .45],
    [29, 1.71, -7.8, -7.12, .71, .08], [32, -4.1, -10.4, -6.62, .5, -.24],
    [34.3, -10, -13.64, -5.6, .29, -.31], [35.6, -16.6, -16.6, -4.35, 0, 0],
  ]);
  const fluke = profile([
    [0, -36, -43.2, .12, 1.48, 0], [.64, -36.17, -44.98, .14, 1.42, 0],
    [2.6, -36.92, -46.73, .19, 1.26, .25], [6, -37.52, -47.8, .18, 1.08, .51],
    [11, -38.98, -48.13, .34, .97, .65], [16, -41.65, -48.91, .97, .7, .58],
    [19, -44.81, -50.55, 1.88, .44, .21], [21.6, -49.53, -52.6, 3.28, .27, -.07],
    [22.8, -54.3, -54.3, 4.45, 0, 0],
  ]);
  for (const tail of [false, true]) {
    const centre: number[] = [];
    for (const side of [-1, 1]) {
      let start = 0, tip = 0;
      const rim = shoulders[side < 0 ? 0 : 1].sort((a, b) => a.angle - b.angle);
      const base = tail ? 0 : 10, sides = tail ? 40 : rim.length;
      grid(100, sides, (i, j) => {
        // The shared root rings bypass vertex creation. Wrap their last
        // column to their own first vertex too, never to the head.
        if (!i && tail && side === 1) return centre[j % sides];
        if (!i && !tail) return rim[j % sides].id;
        if (i === 100 && j) return tip;
        if (j === sides) return start;
        const span = Math.sin(Math.max(i - base, 0) * PI / (2 * (100 - base)));
        const x = tail ? 22.8 * span : 13.8 + 21.8 * span;
        const [front, back, y, h, twist] = (tail ? fluke : flipper)(x);
        const a = tail ? j * PI / 20 : rim[j].angle;
        const s = Math.sin(a), c = Math.cos(a);
        const flex = smoothstep(span, .07, .38) * smoothstep(1 - span, 0, .19);
        const wave = x * (tail ? 3.35 : 2.6) + .54 * Math.sin(x * 1.42) + side * .24;
        const scallop = (.5 + .5 * Math.sin(wave)) ** 2;
        const edge = (tail ? .06 : .59) * scallop * Math.max(c, 0) ** 4
          + (.24 * Math.sin(1.69 * wave) + .1 * Math.sin(3.61 * wave)) * Math.max(-c, 0) ** 4;
        const z = lerp(back, front, (c + 1) / 2) + flex * edge;
        const thickness = h * s * (1 + .43 * c + .12 * flex * scallop);
        const camber = twist * (c + .41 * s * s);
        const joint = side < 0 ? 5 : 7;
        const bone = tail ? spine(z) : joint + smoothstep(x, 14, 30);
        const id = vertex(side * x, y + camber + thickness, z, span, .9 - .09 * c,
          bone, .82 + .18 * smoothstep(span, .05, .42) + .12 * flex * scallop);
        if (tail && bone === 4) {
          skin(id, 4, side < 0 ? 13 : 14, smoothstep(span, .3, 1) * smoothstep(-z, 42, 47));
        } else if (!tail) {
          // Roll from the flank into the shoulder. Gradually hand its weight
          // from the trunk to the moving arm, and its paint to the blade.
          const root = rim[j].id, t = Math.min(i / base, 1);
          const blend = smoothstep(x + 3 * (t - 1), 11, 18);
          blade[3 * id] = span;
          blade[3 * id + 1] = .1 + .09 * c;
          blade[3 * id + 2] = blend;
          uv[2 * id] = lerp(uv[2 * root], (46.8 - z) / 89.8, t);
          uv[2 * id + 1] = lerp(uv[2 * root + 1], .6 + .024 * (y + camber + thickness), t);
          if (i < base) {
            const curve = (a: number, b: number, c: number) => lerp(lerp(a, b, t), lerp(b, c, t), t);
            const k = 3 * id, r = 3 * root;
            positions[k] = curve(positions[r], 11.36 * side, positions[k]);
            positions[k + 1] = curve(positions[r + 1], positions[k + 1] + .85, positions[k + 1]);
            positions[k + 2] = curve(positions[r + 2], z + .74, z);
            skin(id, 0, joint, smoothstep(t, 0, 1));
          }
        }
        if (!j) start = id;
        if (i === 100) tip = id;
        if (tail && !i) centre.push(id);
        return id;
      }, side > 0);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('blade', new THREE.Float32BufferAttribute(blade, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
