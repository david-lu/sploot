import { cross, normalize, type Vec3 } from './math';
import type { SplatData } from './types';

/** Small deterministic RNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise2(x: number, y: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function fbm(x: number, y: number, oct = 4) {
  let v = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) {
    v += amp * noise2(x * f, y * f);
    f *= 2.03;
    amp *= 0.5;
  }
  return v;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const hex = (h: string): Vec3 => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** Quaternion (w,x,y,z) whose rotation maps x,y,z axes to the given orthonormal columns. */
function quatFromBasis(a: Vec3, b: Vec3, c: Vec3): [number, number, number, number] {
  const m00 = a[0], m10 = a[1], m20 = a[2];
  const m01 = b[0], m11 = b[1], m21 = b[2];
  const m02 = c[0], m12 = c[1], m22 = c[2];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4;
  }
  return [w, x, y, z];
}

/** Basis whose first axis is `along` (projected perpendicular to `normal`). */
function basis(along: Vec3, normal: Vec3): [Vec3, Vec3, Vec3] {
  const n = normalize(normal);
  const d = along[0] * n[0] + along[1] * n[1] + along[2] * n[2];
  let t = normalize([along[0] - d * n[0], along[1] - d * n[1], along[2] - d * n[2]]);
  if (!isFinite(t[0])) t = normalize(cross(n, [0.3, 0.5, 0.8]));
  const b = cross(n, t);
  return [t, b, n];
}

class Builder {
  pos: number[] = [];
  scale: number[] = [];
  rot: number[] = [];
  col: number[] = [];

  /**
   * Add one splat whose long axis lies along `along`, flattened against `normal`.
   * `s` = [along, across, normal] standard deviations.
   */
  add(p: Vec3, along: Vec3, normal: Vec3, s: Vec3, c: Vec3, a = 1) {
    const [t, b, n] = basis(along, normal);
    const q = quatFromBasis(t, b, n);
    this.pos.push(p[0], p[1], p[2]);
    this.scale.push(s[0], s[1], s[2]);
    this.rot.push(q[0], q[1], q[2], q[3]);
    this.col.push(clamp01(c[0]) * 255, clamp01(c[1]) * 255, clamp01(c[2]) * 255, clamp01(a) * 255);
  }

  build(): SplatData {
    return {
      count: this.pos.length / 3,
      positions: new Float32Array(this.pos),
      scales: new Float32Array(this.scale),
      rotations: new Float32Array(this.rot),
      colors: new Uint8Array(this.col),
    };
  }
}

/**
 * A small painted landscape built from splats (sky, sun, hills, meadow,
 * lake, trees, grass and flowers), so the viewer has something to show
 * without downloading a capture. Y is up.
 */
export function createDemoScene(seed = 7): SplatData {
  const r = rng(seed);
  const B = new Builder();
  const sun = normalize([-0.55, 0.32, -0.77]);
  const lit = (n: Vec3) => 0.55 + 0.5 * Math.max(0, n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]);
  const up: Vec3 = [0, 1, 0];

  // --- Sky dome: horizontal sweeps, warm near the sun and the horizon.
  const R = 40;
  for (let i = 0; i < 16000; i++) {
    const az = r() * Math.PI * 2;
    const el = Math.asin(r() * 0.98) * 0.95;
    const n: Vec3 = [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)];
    const p: Vec3 = [n[0] * R, n[1] * R - 2, n[2] * R];
    const tangent: Vec3 = [-Math.sin(az), 0, Math.cos(az)];
    const h = Math.sin(el);
    const toSun = Math.max(0, n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]);
    let c = mix3(hex('#f6d9a6'), hex('#7fa6d9'), Math.pow(h, 0.6));
    c = mix3(c, hex('#4f7fc4'), clamp01((h - 0.5) * 2));
    c = mix3(c, hex('#ffe3a0'), Math.pow(toSun, 6) * 0.9);
    // Clouds.
    const cl = fbm(az * 3.2, el * 7 + 3, 5);
    const cloud = clamp01((cl - 0.52) * 4) * clamp01(1 - Math.abs(el - 0.35) * 3);
    c = mix3(c, mix3(hex('#fff7ea'), hex('#c9b8c8'), 1 - lit(n)), cloud);
    const s = 0.9 + r() * 0.8;
    B.add(p, tangent, [-n[0], -n[1], -n[2]], [s * 2.2, s * 0.7, 0.05], c, 0.95);
  }

  // --- Sun.
  for (let i = 0; i < 600; i++) {
    const a = r() * Math.PI * 2;
    const rr = Math.sqrt(r()) * 2.2;
    const t = normalize(cross(sun, up));
    const b = cross(t, sun);
    const p: Vec3 = [
      sun[0] * (R - 1) + (t[0] * Math.cos(a) + b[0] * Math.sin(a)) * rr,
      sun[1] * (R - 1) - 2 + (t[1] * Math.cos(a) + b[1] * Math.sin(a)) * rr,
      sun[2] * (R - 1) + (t[2] * Math.cos(a) + b[2] * Math.sin(a)) * rr,
    ];
    const dir: Vec3 = [-Math.sin(a) * t[0] + Math.cos(a) * b[0], -Math.sin(a) * t[1] + Math.cos(a) * b[1], -Math.sin(a) * t[2] + Math.cos(a) * b[2]];
    B.add(p, dir, sun, [0.5, 0.18, 0.05], mix3(hex('#fffbe8'), hex('#ffc96b'), rr / 2.2), 0.9);
  }

  // --- Distant hills, in hazy layers.
  for (let layer = 0; layer < 3; layer++) {
    const dist = 30 - layer * 6;
    const haze = mix3(hex('#9aa4c8'), hex('#5f7a6a'), layer / 2);
    for (let i = 0; i < 6000; i++) {
      const az = r() * Math.PI * 2;
      const hgt = (fbm(az * 2.5 + layer * 10, layer, 5) - 0.3) * (6 - layer * 1.2);
      const y = -2 + r() * Math.max(hgt, 0.2);
      const p: Vec3 = [Math.cos(az) * dist, y, Math.sin(az) * dist];
      const n = normalize([-Math.cos(az), 0.5, -Math.sin(az)]);
      const tangent: Vec3 = [-Math.sin(az), (r() - 0.5) * 0.6, Math.cos(az)];
      const shade = 0.85 + 0.25 * (y + 2) / Math.max(hgt, 0.2);
      const c: Vec3 = [haze[0] * shade, haze[1] * shade, haze[2] * shade];
      B.add(p, tangent, n, [0.9, 0.3, 0.05], c, 0.95);
    }
  }

  // --- Meadow and lake.
  const lake = (x: number, z: number) => ((x - 3.5) / 4.5) ** 2 + ((z + 2.5) / 2.6) ** 2;
  for (let i = 0; i < 55000; i++) {
    const a = r() * Math.PI * 2;
    const rad = Math.pow(r(), 0.6) * 26;
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
    const groundY = -2 + (fbm(x * 0.12, z * 0.12, 3) - 0.5) * 1.2 * clamp01((rad - 6) / 10);
    const L = lake(x, z);
    const near = clamp01(1 - rad / 26);
    const sz = mix(0.55, 0.12, near);
    if (L < 1) {
      // Water: horizontal ripples reflecting the sky.
      const ripple = fbm(x * 0.8, z * 3.5, 3);
      let c = mix3(hex('#4d79b3'), hex('#a9c4e6'), ripple);
      c = mix3(c, hex('#f7e2b2'), Math.pow(clamp01(1 - Math.abs(z + 2.5 + x * 0.25) * 0.8), 3) * 0.6);
      B.add([x, -2.05, z], [1, 0, 0.08], up, [sz * 1.6, sz * 0.35, 0.02], c, 0.95);
      continue;
    }
    const m = fbm(x * 0.25 + 10, z * 0.25, 4);
    let c = mix3(hex('#3f6b2a'), hex('#8fae45'), m);
    c = mix3(c, hex('#d9c25a'), clamp01((fbm(x * 0.15, z * 0.15 + 5, 3) - 0.55) * 3));
    if (L < 1.35) c = mix3(hex('#5b6d3a'), c, (L - 1) / 0.35); // damp shore
    const flow = fbm(x * 0.1, z * 0.1 + 20) * Math.PI * 2;
    const shade = 0.85 + 0.3 * m;
    B.add([x, groundY, z], [Math.cos(flow), 0, Math.sin(flow)], up, [sz * 1.4, sz * 0.6, 0.03],
      [c[0] * shade, c[1] * shade, c[2] * shade], 1);
  }

  // --- Trees: brown trunk strokes and round, sun-lit canopies.
  const trees: [number, number, number][] = [[-4, -3, 1.2], [-7, 2, 1.6], [-2.5, 6, 1], [8, 4, 1.4], [-11, -5, 1.8], [10, -8, 1.3]];
  for (const [tx, tz, ts] of trees) {
    const base = -2 + (fbm(tx * 0.12, tz * 0.12, 3) - 0.5) * 1.2 * clamp01((Math.hypot(tx, tz) - 6) / 10);
    const trunkH = 2.2 * ts;
    for (let i = 0; i < 400; i++) {
      const h = r() * trunkH;
      const a = r() * Math.PI * 2;
      const rr = 0.12 * ts * (1 - h / trunkH * 0.5);
      const n: Vec3 = [Math.cos(a), 0, Math.sin(a)];
      const c = mix3(hex('#3b2a1e'), hex('#7a5a3c'), lit(n) - 0.4);
      B.add([tx + n[0] * rr, base + h, tz + n[2] * rr], up, n, [0.18 * ts, 0.04, 0.02], c, 1);
    }
    const cy = base + trunkH + 0.6 * ts;
    for (let i = 0; i < 5000; i++) {
      const u = r() * 2 - 1, a = r() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const n: Vec3 = [s * Math.cos(a), u, s * Math.sin(a)];
      const clump = fbm(n[0] * 3 + tx, n[1] * 3 + n[2] * 3, 3);
      const bump = 0.8 + 0.35 * clump;
      const rr = 1.5 * ts * bump * Math.pow(r(), 0.15);
      const p: Vec3 = [tx + n[0] * rr, cy + n[1] * rr * 0.85, tz + n[2] * rr];
      const l = lit(n);
      // Sun light, sky light from above, and clumps of foliage catching light.
      const k = clamp01((l - 0.55) * 1.6 + 0.25 * (n[1] + 1) * 0.5 + (clump - 0.5) * 0.8 + (r() - 0.5) * 0.25);
      let c = mix3(hex('#203f1d'), hex('#5f8f35'), k);
      c = mix3(c, hex('#c9d67a'), clamp01((k - 0.7) * 2.5));
      const tangent = normalize(cross(n, [0.2, 1, 0.1]));
      B.add(p, tangent, n, [0.2 * ts, 0.08 * ts, 0.02], c, 1);
    }
  }

  // --- Grass blades in the foreground: thin vertical strokes.
  for (let i = 0; i < 30000; i++) {
    const a = r() * Math.PI * 2;
    const rad = 3 + Math.pow(r(), 1.3) * 14;
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
    if (lake(x, z) < 1.15) continue;
    const groundY = -2 + (fbm(x * 0.12, z * 0.12, 3) - 0.5) * 1.2 * clamp01((rad - 6) / 10);
    const hgt = 0.12 + r() * 0.25;
    const lean = normalize([(r() - 0.5) * 0.6, 1, (r() - 0.5) * 0.6]);
    const c = mix3(hex('#2e5a22'), hex('#a8c25a'), r() * 0.8 + 0.1);
    const toCam = normalize([x, 0, z]);
    B.add([x + lean[0] * hgt, groundY + hgt * 0.6, z + lean[2] * hgt], lean, toCam, [hgt * 0.5, 0.012, 0.01], c, 1);
  }

  // --- Wildflowers.
  const flowers = ['#e94b3c', '#f5f1e8', '#f3c623', '#8e5bc4', '#ef8fb0'].map(hex);
  for (let i = 0; i < 4000; i++) {
    const a = r() * Math.PI * 2;
    const rad = 2 + Math.pow(r(), 0.8) * 18;
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
    if (lake(x, z) < 1.2) continue;
    const patch = fbm(x * 0.3 + 40, z * 0.3);
    if (patch < 0.5) continue;
    const groundY = -2 + (fbm(x * 0.12, z * 0.12, 3) - 0.5) * 1.2 * clamp01((rad - 6) / 10);
    const c = flowers[Math.floor(fbm(x * 0.2, z * 0.2 + 70) * 7) % flowers.length];
    const s = 0.03 + r() * 0.03;
    B.add([x, groundY + 0.15 + r() * 0.15, z], [r() - 0.5, 0, r() - 0.5], up, [s, s * 0.8, s * 0.5], c, 1);
  }

  return B.build();
}
