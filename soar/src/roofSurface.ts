import type { Pour } from './blockDetail';
import { roofCourses, type KitBlock } from './kitBlocks';
import { cutBy } from './ruins';

type Point = [number, number];
const groove: [number, number, number] = [0.46, 0.49, 0.51];
const rim: [number, number, number] = [0.94, 0.94, 0.92];

/** Finish just the exposed lid. The field and the rim retain the deck
 * elevation. The recessed bed underneath both stays solid through cuts. */
export function roofSurface(b: KitBlock, pour: Pour): Pour {
  const { x, z, w, d } = b.pad ?? b;
  const { axis, span, breadth, count, inspection, reach, covers } = roofCourses(b);
  if (breadth < 6) return pour;
  return (ring, bottom, top, tint, upper, lap, panel) => {
    if (panel || upper || Math.abs(top - b.y1) > 1e-6 || top - bottom < 0.14) {
      pour(ring, bottom, top, tint, upper, lap, panel);
      return;
    }
    const bed = top - Math.min(0.065, breadth * 0.005);
    const edge = Math.min(1.65, breadth * 0.069);
    const inset = (m: number) => ring.map(([a, c]): Point =>
      [a + (x - a) * (2 * m / w), c + (z - c) * (2 * m / d)]);
    const inner = inset(edge), field = inset(edge + Math.min(0.23, breadth * 0.012));
    pour(ring, bottom, bed, tint);
    // Short breaks in the inner course drain into the dark channel.
    // Follow corresponding edges, including those on round drums.
    const channel = inset(edge * 0.42);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const length = Math.hypot(ring[j][0] - ring[i][0], ring[j][1] - ring[i][1]);
      const at = (r: Point[], t: number): Point => [
        r[i][0] + (r[j][0] - r[i][0]) * t, r[i][1] + (r[j][1] - r[i][1]) * t];
      const band = (outer: Point[], inside: Point[], a: number, c: number) =>
        [at(outer, a), at(outer, c), at(inside, c), at(inside, a)];
      pour(band(ring, channel, 0, 1), bed, top, rim);
      pour(band(channel, field, 0, 1), bed, bed + 0.012, groove);
      const gap = !b.round && length > 6 ? Math.min(1.65 / length, 0.12) : 0;
      const segments = gap ? [[0, 0.2 - gap / 2], [0.2 + gap / 2, 0.8 - gap / 2], [0.8 + gap / 2, 1]] : [[0, 1]];
      for (const [a, c] of segments) pour(band(channel, inner, a, c), bed + 0.012, top, tint);
    }
    // A few long expansion joints across the short span. Keep the centre
    // of a round crown intact and the perimeter concentric.
    const across = axis ? 0 : 1, centre = axis ? z : x;
    for (let i = 0; i < count; i++) {
      const a = centre + span * (i / count - 0.5), c = a + span / count;
      const slab = cutBy(cutBy(field, axis, a + 0.07, true), axis, c - 0.07, false);
      if (i !== inspection || !covers.length) {
        pour(slab, bed, top, tint);
        continue;
      }
      // A pair of flush inspection covers at the ends of one course.
      // Cut actual rebates out of the pour, leaving a recessed lid
      // and two recessed lifting slots below the walking surface.
      const u = (a + c) / 2, v = axis ? x : z;
      const end = breadth / 2 - reach;
      pour(cutBy(cutBy(slab, across, v - end, true), across, v + end, false), bed, top, tint);
      for (const cover of covers) {
        const mid = axis ? cover.x : cover.z, sign = Math.sign(mid - v);
        const half = (axis ? cover.d : cover.w) / 2, radius = (axis ? cover.w : cover.d) / 2;
        const strip = cutBy(slab, across, v + sign * end, sign > 0);
        const rect = (du: number, dv: number, du0 = 0) =>
          cutBy(cutBy(cutBy(cutBy(strip, axis, u + du0 - du, true), axis, u + du0 + du, false),
            across, mid - dv, true), across, mid + dv, false);
        for (const s of [-1, 1]) pour(cutBy(strip, axis, u + s * half, s > 0), bed, top, tint);
        const bay = cutBy(cutBy(strip, axis, u - half, true), axis, u + half, false);
        for (const s of [-1, 1]) pour(cutBy(bay, across, mid + s * radius, s > 0), bed, top, tint);
        pour(rect(half, radius), bed, bed + 0.012, groove);
        pour(rect(half - 0.15, radius - 0.13), bed + 0.012, top - 0.029, rim);
        for (const s of [-1, 1]) pour(rect(0.11, radius * 0.47, s * (half - 0.49)), top - 0.029, top - 0.019, groove);
      }
    }
  };
}
