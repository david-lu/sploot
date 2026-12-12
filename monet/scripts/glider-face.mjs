import { pieces, subPrim, normals, pngEncode } from './glb-lib.mjs';

// A frontal projection in Nessa's rest coordinates. Drawing across the lid
// and its surroundings in the same UV space keeps fine marks continuous.
const extent = 0.72, top = 4.24;
const uv = (x, y) => [0.5 + x / extent, (top - y) / extent];

export function gliderFace(face, head) {
  const { of, all } = pieces(face.I, face.P.length / 3);
  const [main] = [...all].sort((a, b) => b[1].length - a[1].length)[0];
  const surface = [], details = [];
  // Keep her ears and mouth. Discard the old lash, brow and socket meshes.
  for (let t = 0; t < face.I.length; t += 3) {
    const id = of[face.I[t]];
    if (id === main) surface.push(t);
    else if (all.get(id).every(i => face.P[3 * i + 1] < 3.74 || face.P[3 * i + 2] < 0.08)) details.push(t);
  }
  const mask = subPrim(face, surface);
  const P = [...mask.P], I = [...mask.I], J = [...mask.J], W = [...mask.W];
  const rim = new Map();
  for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = I[i + k], b = I[i + (k + 1) % 3];
    if (!rim.delete(b + ',' + a)) rim.set(a + ',' + b, [a, b]);
  }

  // Close each open socket with a shallow curved patch. Reuse the rim
  // indices so the skin and the new surface have continuous normals.
  const point = i => P.slice(i * 3, i * 3 + 3);
  function add(p) {
    J.push(head, 0, 0, 0);
    W.push(1, 0, 0, 0);
    return P.push(...p) / 3 - 1;
  }
  for (const sign of [-1, 1]) {
    const eye = [...rim.values()].filter(([i]) => {
      const [x, y, z] = point(i);
      return sign * x > 0.05 && y > 3.75 && y < 3.92 && z > 0.12;
    });
    const ring = new Map();
    const centre = [sign * 0.14, 3.833, 0.239];
    for (const [i] of eye) {
      const p = point(i).map((v, j) => 0.5 * (v + centre[j]));
      p[2] += 0.002 + 1.4 * (p[0] - centre[0]) ** 2;
      ring.set(i, add(p));
    }
    if (eye.length < 12 || eye.some(([, b]) => !ring.has(b))) throw new Error('Expected a closed eye rim');
    const c = add(centre);
    for (const [a, b] of eye) I.push(b, a, ring.get(a), b, ring.get(a), ring.get(b), ring.get(b), ring.get(a), c);
  }
  const UV = [];
  for (let i = 0; i < P.length; i += 3) UV.push(...uv(P[i], P[i + 1]));
  return { mask: { P, I, N: normals(P, I), J, W, UV }, details: subPrim(face, details), portrait: portrait() };
}

const clamp = t => Math.min(1, Math.max(0, t));
const bell = (x, y) => Math.exp(-x * x - y * y);
const ink = [36, 22, 22], umber = [96, 46, 33], sienna = [135, 63, 44];

// Half a portrait, mirrored across the bridge. Coordinates below are in
// thousandths of a model unit, relative to the line through the eyes.
function pigment(x, y) {
  const colour = [172, 115, 80];
  const wash = (rgb, amount) => {
    const a = clamp(amount);
    for (let k = 0; k < 3; k++) colour[k] += (rgb[k] - colour[k]) * a;
  };
  const line = (rgb, d, r, strength = 1) => wash(rgb, strength * clamp(r + 0.48 - Math.abs(d)));
  const tooth = 0.32 * Math.sin(0.47 * x) + 0.23 * Math.sin(0.84 * x + 1.2);
  wash([110, 54, 38], 0.35 * clamp((x - 175) / 80) + 0.3 * clamp((y - 100) / 90));
  wash([190, 83, 55], 0.27 * bell((x - 147) / 85, (y + 77) / 43));
  wash([211, 149, 102], 0.35 * bell(x / 29, (y + 51) / 83));

  // A little reflected colour under the lower lid and a warm socket wash.
  const u = (x - 52) / 155, t = clamp(u), arc = 4 * t * (1 - t);
  const corner = 7 * u - 3;
  const lid = corner + 28 * arc + tooth, lower = corner - 34 * arc ** 0.87;
  wash(umber, 0.44 * bell((x - 117) / 104, (y - lid - 9) / 38));
  wash(sienna, 0.36 * bell((x - 104) / 72, (y - lower + 5) / 14));
  if (u >= 0 && u <= 1) {
    if (y <= lid && y >= lower) {
      wash([255, 249, 224], 1);
      wash([177, 130, 97], 0.6 * clamp((y - lid + 10) / 9));
      const r = Math.hypot(x - 125, y - 7);
      wash([91, 58, 30], 36 - r);
      wash([128, 80, 39], 0.78 * clamp((5 - y) / 28) * clamp(32 - r));
      line([66, 38, 24], r - 34, 1.1);
      wash([25, 17, 15], 11.2 - r);
    }
    line(umber, y - lower + tooth, 0.65 + 1.2 * arc);
    line(umber, y - lid - 15 - 3 * arc, 0.9 * arc, 0.85);
    if (u < 0.82) line(umber, y - lower + 13 + 4 * arc, 0.7, 0.52 * arc);
  }
  if (u >= 0 && u < 1.15) {
    const flick = u > 1 ? 4 + 32 * (u - 1) : lid;
    const width = (1.4 + 3.7 * t + 1.2 * arc) * clamp((1.15 - u) / 0.17);
    line(ink, y - flick - 0.7 * width, width);
  }
  // The brow rises gently above the inside corner and tapers at the temple.
  const b = (x - 39) / 174;
  if (b > 0 && b < 1) {
    const rise = 39 + 42 * 4 * b * (1 - b) + 9 * b;
    const pressure = (9 - 5.5 * b) * clamp(b * 9) * clamp((1 - b) * 5);
    line(ink, y - rise + tooth, pressure);
    line(umber, y - rise - pressure - 2 + 2 * tooth, 0.65, 0.65);
  }

  // Fine nostril and lip accents survive the flatter light on the face.
  if (x < 36) {
    const a = Math.sin(x * 0.087);
    line(umber, y + 118 - 9 * a, 2.8 * a);
    wash(umber, 0.15 * bell((x - 22) / 18, (y + 112) / 5));
  }
  if (y > -105 && y < 56) {
    const k = (y + 105) / 161;
    const bridge = 25 + 19 * k ** 3 - 19 * Math.sin(k * 3.1);
    wash(umber, 0.32 * bell((x - bridge - 12) / 12, (y + 8) / 62));
  }
  const lip = y + 185 - 3 * (x / 66) ** 2;
  if (x < 68) {
    const f = 1 - (x / 68) ** 2;
    wash([133, 45, 36], clamp(9 * f + 5 * bell((x - 19) / 11, 0) - lip) * clamp(13 * f + lip));
    line([70, 28, 23], lip + 1.6 * Math.cos(x / 9), 1.85 * f + 0.55);
    line([221, 127, 85], lip + 8, 0.86, 0.68 * f);
  }
  return colour;
}

function portrait() {
  const n = 1024, px = new Uint8Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n / 2; i++) {
    const x = (0.5 - (i + 0.5) / n) * extent;
    const y = top - (j + 0.5) / n * extent;
    const colour = pigment(x * 1000, (y - 3.835) * 1000).map(Math.round);
    px.set(colour, 3 * (j * n + i));
    px.set(colour, 3 * (j * n + n - i - 1));
  }
  return pngEncode(n, n, 3, px);
}
