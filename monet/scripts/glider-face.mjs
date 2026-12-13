import { readFileSync } from 'node:fs';
import { pieces, subPrim, normals, pngDecode, pngEncode } from './glb-lib.mjs';

// A frontal projection in Nessa's rest coordinates. Drawing across the lid
// and its surroundings in the same UV space keeps fine marks continuous.
const extent = 0.72, top = 4.24;
const uv = (x, y) => [0.5 + x / extent, (top - y) / extent];

export function gliderFace(face, head) {
  const { of, all } = pieces(face.I, face.P.length / 3);
  const [main] = [...all].sort((a, b) => b[1].length - a[1].length)[0];
  const surface = [], details = [];
  // Keep the ears. The remaining facial details are drawn on the mask.
  for (let t = 0; t < face.I.length; t += 3) {
    const id = of[face.I[t]];
    if (id === main) surface.push(t);
    else if (all.get(id).every(i => face.P[3 * i + 2] < 0.08)) details.push(t);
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
  // Stitch the two sides of the original open mouth along their matching
  // edges. This leaves one continuous surface for the pencil line.
  const mouth = [...rim.values()].filter(([i]) => {
    const [x, y, z] = point(i);
    return Math.abs(x) < 0.07 && y > 3.64 && y < 3.66 && z > 0.22;
  });
  const edge = dir => mouth.filter(([a, b]) => dir * (P[b * 3] - P[a * 3]) > 0)
    .map(([a, b]) => dir > 0 ? [a, b] : [b, a]).sort(([a], [b]) => P[3 * a] - P[3 * b]);
  const upper = edge(1), lower = edge(-1);
  if (!upper.length || upper.length !== lower.length) throw new Error('Unexpected mouth topology');
  upper.forEach(([a, b], i) => {
    const [c, d] = lower[i];
    // The lip rims curl inward and overlap in projection. Unfold each
    // pair once, leaving the shared corners fixed.
    if (c !== a) {
      P[3 * a + 1] += 0.003;
      P[3 * c + 1] -= 0.003;
      I.push(c, b, a);
    }
    if (d !== b) I.push(c, d, b);
  });
  const UV = [];
  for (let i = 0; i < P.length; i += 3) UV.push(...uv(P[i], P[i + 1]));
  // Give the eye sockets and bridge the same light as the cheeks.
  // Let only the underside of the nose catch a little extra shadow.
  const N = normals(P, I);
  for (let i = 0; i < P.length; i += 3) {
    const [x, y, z] = P.slice(i, i + 3);
    const cheek = clamp((z - 0.12) / 0.09) * clamp((y - 3.55) / 0.063) * clamp((4.02 - y) / 0.1);
    const centre = clamp((0.14 - Math.abs(x)) / 0.07);
    const underside = bell(x / 0.035, (y - 3.715) / 0.013);
    const mix = cheek * (0.8 + 0.2 * centre - 0.37 * underside);
    const plane = [2.55 * x, 0.42 * (y - 3.81), 1].map((v, k) => mix * v + (1 - mix) * N[i + k]);
    const len = Math.hypot(...plane) || 1;
    N.set(plane.map(v => v / len), i);
  }
  return { mask: { P, I, N, J, W, UV }, details: subPrim(face, details), texture: portrait() };
}

const clamp = t => Math.min(1, Math.max(0, t));
const bell = (x, y) => Math.exp(-x * x - y * y);
const ink = [30, 26, 26], graphite = [56, 45, 39], umber = [98, 57, 44];
const irisScale = 0.75;

// Stipple with the same charcoal as the light/shadow edges. Bake the
// grain into the portrait so the marks stay put as she turns her head.
const brush = pngDecode(readFileSync(new URL('../../src/brushes/charcoal.png', import.meta.url)));
function charcoal(x, y) {
  const i = Math.floor(x) % brush.W, j = Math.floor(y) % brush.H;
  return brush.px[(j * brush.W + i) * brush.ch] / 255;
}

// The two sides share landmarks but differ in expression. Distances are in
// thousandths of a model unit, relative to the line through the eyes.
function pigment(x, y, side) {
  const colour = [162, 117, 94];
  const wash = (rgb, amount) => {
    const a = clamp(amount);
    for (let k = 0; k < 3; k++) colour[k] += (rgb[k] - colour[k]) * a;
  };
  // The fine grain varies across the page. A lighter pass beside the
  // darker core leaves a broken edge even on a single thick stroke.
  const hash = Math.sin(x * 12.9898 * side + y * 78.233) * 43758.5453;
  const grit = hash - Math.floor(hash);
  const line = (rgb, d, r, strength = 1) => {
    const edge = r - Math.abs(d);
    if (edge < -1.75) return;
    const core = clamp(edge + 0.15 + 0.7 * grit);
    const dust = 0.32 * clamp(edge + 1.6) * grit;
    wash(rgb, strength * (core * (0.76 + 0.24 * grit) + (1 - core) * dust));
  };
  const tooth = 0.55 * Math.sin(0.47 * x) + 0.36 * Math.sin(0.84 * x + 1.2 * side);
  wash([110, 54, 38], 0.35 * clamp((x - 175) / 80) + 0.3 * clamp((y - 100) / 90));

  // A muted rose brown deepens the tan base, with darker flecks
  // where the paper catches the charcoal. Thin it out below the eye.
  if (y > -207 && y < 5) {
    const dx = x - 148, dy = y + 58 - 0.2 * dx;
    const rub = bell(dx / 85, dy / 59) * clamp((5 - y) / 34) * clamp((x - 27) / 52);
    const paper = charcoal(390 + x * side, 110 - y * 0.9);
    const dust = charcoal(230 + (y + 0.26 * x) * side * 0.73, 35 + x * 0.67);
    const deposit = clamp((0.38 * dust + 0.26 * paper + 0.36 * grit + 0.34 * rub - 0.81) * 5);
    wash([114, 57, 55], rub * (0.26 + 0.33 * paper));
    wash([86, 43, 42], deposit * 0.47 * clamp(3 * rub));
  }

  // A single swept lid over each iris, a little higher under the raised brow.
  const high = side < 0 ? 1 : 0;
  const u = (x - 45) / 166, t = clamp(u), arc = 4 * t * (1 - t);
  const corner = 21 * u - 11;
  const lid = corner + (26 + 5 * high) * arc * (1.16 - 0.32 * t) + tooth;
  wash(umber, 0.18 * bell((x - 128) / 90, (y - lid - 9) / 26));
  if (u >= 0 && u <= 1) {
    if (y <= lid) {
      // Leave the sclera unpainted. Scale iris, pupil and rim together
      // about the same gaze point, independent of the eyelid shape.
      const dx = (x - 122 + 1.5 * side) / irisScale, dy = (y - 9) / irisScale;
      const r = Math.hypot(dx, dy);
      const stroke = Math.sin(2.6 * dx - 1.7 * dy + 0.5 * tooth);
      wash(graphite, clamp(37 - r) * (0.59 + 0.17 * grit + 0.07 * stroke - 0.006 * dy));
      line(ink, r - 35.8 + 0.6 * tooth, 1.35);
      wash([24, 20, 20], clamp(14.8 - r) * (0.95 + 0.05 * grit));
    }
    line(graphite, y - lid - 13 - 3 * arc + tooth, 1.05 * arc, 0.88);
  }
  // Pull the upper line through the corner and lift the pencil to finish.
  if (u > -0.02 && u < 1.17) {
    const flick = u > 1 ? 10 + 56 * (u - 1) : lid;
    const width = (1.4 + 3.5 * t + 1.5 * arc) * clamp((1.17 - u) / 0.19) * clamp(9 * (u + 0.02));
    line(ink, y - flick - width * 0.63, width);
    line(ink, y - flick - width * 1.6 - tooth * 2.2 - 1.6, 0.85, 0.72);
    if (u > 0.95) line(ink, y - 11 - 133 * (u - 0.98), 2.6 * clamp((1.12 - u) / 0.12));
  }

  const b = (x - 34) / 184;
  if (b > 0 && b < 1) {
    const rise = 32 + high * 15 + (92 + high * 6) * b - 72 * b ** 4 + 9 * Math.sin(Math.PI * b);
    const pressure = (10.2 - 5.1 * b) * clamp(12 * b) * clamp((1 - b) * 4);
    const d = y - rise + tooth;
    line(graphite, d, pressure, 0.5);
    for (let k = -2; k <= 2; k++) {
      const mark = k * 0.4 * pressure + 0.83 * Math.sin(17 * b + 2.4 * k);
      line(ink, d - mark, (1.4 - 0.28 * Math.abs(k)) * clamp(pressure / 4), 0.94);
    }
    line(ink, y - rise - pressure - 2.2 + 2 * tooth, 1.15, 0.68);
    if (b < 0.72) line(umber, y - rise + pressure + 1 - 3 * tooth, 0.88, 0.72);
  }

  // Two short, angled touches of sienna at the tip, finished with a
  // broken pencil mark under each nostril. Leave the bridge bare.
  if (x < 52 && y > -146 && y < -70) {
    const v = y + 113 + side;
    const dust = charcoal(310 + x * side, 195 + y);
    wash([214, 104, 80], (0.24 + 0.3 * dust) * bell((x - 18) / 22, (v - 6) / 13));
    const k = (v + 5) / (27 + side * 3);
    if (k > 0 && k < 1) {
      const width = Math.sin(Math.PI * k) ** 0.62 * (0.65 + 0.7 * dust);
      line([151, 78, 60], x - 35 + 12 * k + tooth, 5.5 * width, 0.46 + 0.45 * grit);
      line([212, 105, 78], x - 25 + 14 * k - tooth, 6.8 * width, 0.4 + 0.45 * dust);
    }
    const u = (x - 6) / (21 + side);
    if (u > 0 && u < 1) {
      const pressure = Math.sin(Math.PI * u) ** 0.68;
      line([79, 43, 34], v + 5 * u - 1.8 * pressure + tooth, 4.2 * pressure, 0.95);
    }
  }
  // One unfilled graphite stroke, lifted at the corners.
  if (x < 76) {
    const u = x / 76;
    const mouth = y + 185 - (side < 0 ? 8 : 5) * u * u + 1.1 * Math.sin(x / 12) + 0.62 * tooth;
    const pressure = (2.55 - 1.15 * u + 0.32 * Math.sin(0.13 * x)) * clamp((1 - u) * 9);
    line(ink, mouth, pressure);
  }
  return colour;
}

function portrait() {
  const n = 1024, px = new Uint8Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * extent;
    const y = top - (j + 0.5) / n * extent;
    const colour = pigment(Math.abs(x) * 1000, (y - 3.835) * 1000, Math.sign(x)).map(Math.round);
    px.set(colour, 3 * (j * n + i));
  }
  return pngEncode(n, n, 3, px);
}
