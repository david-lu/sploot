import type { Vec3 as V } from './world';

export const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const delta = (p: V, q: V): V => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
export const dot = (p: V, q: V) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
export const times = (p: V, s: number): V => [p[0] * s, p[1] * s, p[2] * s];
export const along = (p: V, dir: V, t: number): V => [p[0] + dir[0] * t, p[1] + dir[1] * t, p[2] + dir[2] * t];
export const mix = (p: V, q: V, t: number) => along(p, delta(q, p), t);
export const length = (p: V) => Math.hypot(...p);
export const centreOf = (poly: V[]) => times(poly.reduce((sum, p) => along(sum, p, 1), [0, 0, 0] as V), 1 / poly.length);
// Key local detail by the fracture, so an extra trim piece at close range
// cannot move an entire pile of concrete.
export const seedAt = (seed: number, [x, y, z]: V) => seed ^ Math.imul(Math.round(x * 32), 73856093)
  ^ Math.imul(Math.round(y * 32), 19349663) ^ Math.imul(Math.round(z * 32), 83492791);
