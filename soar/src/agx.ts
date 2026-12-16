import * as THREE from 'three';

/** AgxEffect's curve on the CPU, starting with the already exposed scene colour. */
export function agxForward(x: number[], power: number, sat: number): number[] {
  const a = x.map((v) => Math.max(v, 1e-10));
  // (GLSL's mat3 is by columns.)
  const inset = [[0.842479062253094, 0.0423282422610123, 0.0423756549057051], [0.0784335999999992, 0.878468636469772, 0.0784336], [0.0792237451477643, 0.0791661274605434, 0.879142973793104]];
  const outset = [[1.19687900512017, -0.0528968517574562, -0.0529716355144438], [-0.0980208811401368, 1.15190312990417, -0.0980434501171241], [-0.0990297440797205, -0.0989611768448433, 1.15107367264116]];
  const mul = (m: number[][], v: number[]) => [0, 1, 2].map((r) => m[0][r] * v[0] + m[1][r] * v[1] + m[2][r] * v[2]);
  const minEv = -12.47393, maxEv = 4.026069;
  let v = mul(inset, a).map((c) => (Math.min(maxEv, Math.max(minEv, Math.log2(Math.max(c, 1e-10)))) - minEv) / (maxEv - minEv));
  v = v.map((c) => { const c2 = c * c, c4 = c2 * c2; return 15.5 * c4 * c2 - 40.14 * c4 * c + 31.96 * c4 - 6.868 * c2 * c + 0.4298 * c2 + 0.1191 * c - 0.00232; });
  v = v.map((c) => Math.pow(Math.max(c, 0), power));
  const l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  v = v.map((c) => l + sat * (c - l));
  return mul(outset, v).map((c) => Math.pow(Math.max(c, 0), 2.2));
}

// Exposure is a scalar before the curve. Solve each swatch at unit exposure
// once, then rescale it as the eye adapts. Store a separate answer because
// the caller can reuse or modify its output colour between frames.
const swatches = new WeakMap<THREE.Color, { target: THREE.Color; power: number; sat: number; scene: THREE.Color }>();
export function solveAgx(target: THREE.Color, exposure: number, power: number, sat: number, out: THREE.Color): THREE.Color {
  let cached = swatches.get(out);
  if (!cached || !cached.target.equals(target) || cached.power !== power || cached.sat !== sat) {
    cached = { target: target.clone(), power, sat, scene: invertAgx(target, power, sat) };
    swatches.set(out, cached);
  }
  return out.copy(cached.scene).multiplyScalar(1 / exposure);
}

/** Invert the tone curve by Newton's method in log space. */
function invertAgx(target: THREE.Color, power: number, sat: number) {
  const T = [target.r, target.g, target.b].map((v) => Math.max(v, 1e-4));
  let y = T.map(Math.log);
  for (let it = 0; it < 12; it++) {
    const f = agxForward(y.map(Math.exp), power, sat).map((v, i) => v - T[i]);
    if (Math.max(...f.map(Math.abs)) < 1e-5) break;
    const J: number[][] = [[], [], []];
    for (let j = 0; j < 3; j++) {
      const yj = y.slice(); yj[j] += 1e-3;
      const fj = agxForward(yj.map(Math.exp), power, sat);
      for (let i = 0; i < 3; i++) J[i][j] = (fj[i] - T[i] - f[i]) / 1e-3;
    }
    const d = solve3(J, f.map((v) => -v));
    if (!d) break;
    y = y.map((v, i) => v + Math.max(-2, Math.min(2, d[i])));
  }
  const x = y.map(Math.exp);
  return new THREE.Color(x[0], x[1], x[2]);
}
function solve3(A: number[][], b: number[]): number[] | null {
  const [a, bb, c] = A, det = a[0] * (bb[1] * c[2] - bb[2] * c[1]) - a[1] * (bb[0] * c[2] - bb[2] * c[0]) + a[2] * (bb[0] * c[1] - bb[1] * c[0]);
  if (Math.abs(det) < 1e-12) return null;
  const col = (k: number) => A.map((r, i) => r.map((v, j) => (j === k ? b[i] : v)));
  const d3 = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  return [d3(col(0)) / det, d3(col(1)) / det, d3(col(2)) / det];
}
