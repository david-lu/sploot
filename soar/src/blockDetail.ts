import { footprint, rng, type Foot, type KitBlock } from './kitBlocks';
import { coilHeight, fitGrille, fitPanel, isDeckPart, rearClearance, rearSocket, wallCooling, type Equipment, type PanelPart } from './blockEquipment';

type Point = [number, number];
type Tint = [number, number, number];
/** Every part, from a service rail to an entire concrete pier, is a convex
 * solid. Lower and upper rings have corresponding vertices and planar sides.
 * A panel can lap its neighbour at the start (−) or end (+) of the first edge
 * in the exterior draw. The solid itself keeps its original dimensions. */
export type Pour = (lower: Point[], y0: number, y1: number, tint: Tint, upper?: Point[], lap?: number, panel?: boolean) => void;
export interface ServicePipe {
  port: Point;
  normal: Point;
  low: number;
  high: number;
  depth: number;
  radius: number;
}

// Vary the aggregate between pours. Recesses get their depth from the
// geometry and its shadows, including when only the distant shell is drawn.
const bone: Tint = [1, 0.995, 0.975], chalk: Tint = [1.105, 1.09, 1.06], ash: Tint = [0.85, 0.86, 0.865];
const slate: Tint = [0.78, 0.79, 0.8], well: Tint = [0.84, 0.83, 0.81], charcoal: Tint = [0.74, 0.75, 0.755];

/** Full plate on top, recessed body below. Set the depth from the shorter
 * dimension so narrow annexes and shallow bridges still have a solid core. */
function setback(b: KitBlock) {
  if (b.face === 'spine' || b.face === 'ascent' || b.face === 'cowl' || isDeckPart(b.face) || b.face === 'conduit') return 0;
  if (b.face === 'access') return Math.max(0.51, Math.min(b.w, b.d) * 0.105);
  const width = Math.min(b.w, b.d);
  return Math.min((b.y1 - b.y0) * 0.36, width * (b.face === 'stilts' ? 0.24 : b.face === 'plinth' ? 0.06 : 0.105));
}
export function coreOf(b: KitBlock, t = 1) {
  if (b.round) return footprint({ ...b, w: b.w * (1 - 0.32 * t), d: b.d * (1 - 0.32 * t) }, 0);
  const s = setback(b) * t;
  return footprint({ ...b, w: b.w - 2 * s, d: b.d - 2 * s }, Math.max(0, b.corner - s * 0.586));
}

// The two ring profiles are shared with the floor finder. Interpolate
// corresponding corners, since the upper pad can overhang the base.
function loft(b: KitBlock) {
  const [low, high, scale] = b.face === 'transfer' ? [0.07, 0.94, 0.9] : [0.09, 0.91, 0.93];
  const ring = (p: Foot) =>
    footprint({ ...p, w: p.w * scale, d: p.d * scale }, b.corner * scale);
  return { low, high, bottom: ring(b), top: ring(b.pad!) };
}

export function supportOf(b: KitBlock) {
  const poly = coreOf(b);
  if (!b.pad) return { poly, y0: b.y0, y1: b.y1 };
  const { low, high, bottom, top } = loft(b);
  const at = (height: number) => {
    const t = Math.min(1, Math.max(0, ((height - b.y0) / (b.y1 - b.y0) - low) / (high - low)));
    return bottom.map(([x, z], i): Point => [x + t * (top[i][0] - x), z + t * (top[i][1] - z)]);
  };
  return { poly, y0: b.y0, y1: b.y1, at };
}

/** A continuous concrete vessel, with a belt of cooling fins and an
 * overhanging observation ring. Cross sections are homothetic so all
 * the sides stay planar even on wide, elliptical towers. */
function vessel(b: KitBlock, lod: number, cast: Tint, pour: Pour) {
  const y = (t: number) => b.y0 + t * (b.y1 - b.y0);
  const ring = (k: number) => {
    const points = footprint({ ...b, w: b.w * k, d: b.d * k }, 0);
    return lod === 2 ? points.filter((_, i) => i % 2 === 0) : points;
  };
  const course = (a: number, z: number, k: number, tint: Tint, top = k) =>
    pour(ring(k), y(a), y(z), tint, k === top ? undefined : ring(top));
  course(0, 0.085, 0.98, slate, 0.81);
  course(0.085, 0.19, 0.81, cast, 0.68);
  course(0.19, 0.695, 0.68, ash);
  if (lod === 2) {
    course(0.695, 0.77, 0.69, slate, 0.94);
    course(0.77, 0.85, 0.76, well);
    course(0.85, 1, 1, cast);
    return;
  }
  course(0.695, 0.745, 0.69, charcoal, 0.91);
  course(0.745, 0.771, 0.94, bone);
  course(0.771, 0.828, 0.76, well);
  course(0.828, 0.85, 0.81, slate, 1);
  course(0.85, 0.938, 1, cast);
  course(0.938, 0.963, 0.88, charcoal);
  course(0.963, 1, 1, ash);
  // Each fin crosses the skin of the shaft. The dies around the high
  // gallery are shorter, so the dark reveal reads from a distance.
  const blade = (i: number, a: number, z: number, radius: number, width: number, tint: Tint) => {
    const t = i * Math.PI / 8, c = Math.cos(t), s = Math.sin(t);
    const at = (r: number, u: number): Point => [b.x + (r * c - u * s) * b.w / 2, b.z + (r * s + u * c) * b.d / 2];
    pour([at(0.65, -width), at(0.65, width), at(radius, width), at(radius, -width)], y(a), y(z), tint);
  };
  for (let i = 0; i < 16; i += lod === 0 ? 1 : 2) {
    blade(i, 0.13, 0.742, i % 4 ? 0.79 : 0.9, i % 4 ? 0.043 : 0.081, i % 4 ? cast : slate);
    if (lod === 0) blade(i + 0.5, 0.771, 0.845, 0.86, 0.032, slate);
  }
  if (lod === 0) {
    course(0.21, 0.225, 0.815, charcoal);
    course(0.62, 0.639, 0.82, slate);
  }
}

export function detailBlock(b: KitBlock, seed: number, lod: number, pour: Pour, pipe?: (run: ServicePipe) => void,
    install?: (unit: Equipment) => void) {
  const { face, y0, y1, w, d, x, z } = b, h = y1 - y0, width = Math.min(w, d);
  const r = rng(seed), near = lod === 0, mid = lod < 2;
  const edge = coreOf(b, 0), core = coreOf(b), depth = setback(b);
  const plate = (a: number, end: number, t: number, tint: Tint) => pour(coreOf(b, t), a, end, tint);
  const ribs = face === 'fins', head = face === 'head', base = face === 'plinth';
  const cast = r() < 0.52 ? bone : r() < 0.48 ? ash : chalk;
  if (face === 'access') {
    // The lift opens onto the cleared service apron. Its shutter sits
    // on the common base and retreats under a projecting lintel.
    const wall = z + d / 2 - depth;
    pour(core, y0, y1, slate);
    pour(edge, y1 - 0.15 * h, y1, cast);
    for (const side of [-1, 1]) {
      pour(footprint({ x: x + side * w * 0.36, z, w: w * 0.28, d }, 0.35), y0, y1 - 0.15 * h, ash);
    }
    const door = near && fitPanel('shutter', { mount: [x, y0, wall], normal: [0, 1],
      width: 0.43 * w, height: 0.84 * h, depth }, 1.7);
    if (door) install?.(door);
    return;
  }
  if (face === 'conduit') {
    // Octagonal horizontal runs. At a distance keep only the centre band.
    const section = (scale: number) => footprint({ x, z, w: w < d ? w * scale : w, d: d < w ? d * scale : d }, 0);
    const tint: Tint = [0.48, 0.51, 0.53];
    if (!near) pour(edge, y0, y1, tint);
    else {
      const cap = section(0.414);
      pour(cap, y0, y0 + h * 0.293, tint, edge);
      pour(edge, y0 + h * 0.293, y1 - h * 0.293, tint);
      pour(edge, y1 - h * 0.293, y1, tint, cap);
    }
    return;
  }
  if (b.round) {
    vessel(b, lod, cast, pour);
    return;
  }
  function rearPorts() {
    if (!near || !install || !b.ports) return;
    const back = z - d / 2;
    // The exchanger sits between two supply/return pairs. Both
    // pairs start on the same curb and turn into the rear wall.
    install({ kind: 'exchanger', mount: [x, y0 + (h - w * coilHeight) / 2, back], normal: [0, -1],
      width: w * 0.4, height: w * coilHeight, depth: w * rearClearance });
    for (const side of [-1, 1]) {
      const port = rearSocket(b, side);
      install({ kind: 'pair', mount: [port.x, y0, port.z], normal: [0, -1],
        width: w * 0.17, height: h * 0.78, depth: port.depth });
    }
  }
  if (face === 'cowl' || isDeckPart(face)) {
    // Mount on the stack or curb. Keep the larger housings through
    // middle distance, then retain the rake facing the access apron.
    if (install && (face === 'cowl' ? near : mid)) {
      const back = z - d / 2;
      install({ kind: face, mount: [x, y0, back], normal: [0, 1], width: w, height: h, depth: d });
      rearPorts();
    } else if (face === 'aerial') {
      // Preserve the thin silhouette and its base in the skyline.
      pour(edge, y0, y0 + h * 0.14, slate);
      pour(footprint({ x, z, w: w * 0.09, d: d * 0.13 }, 0), y0 + h * 0.14, y1, charcoal);
      pour(footprint({ x, z, w: w * 0.3, d: d * 0.08 }, 0), y0 + h * 0.48, y0 + h * 0.9, ash);
    } else if (face === 'cowl' || face === 'rack' || face === 'vessel' || face === 'terminal') pour(edge, y0, y1, ash);
    else {
      const rake = d * (face === 'cooler' ? 0.29 : 0.42);
      pour(edge, y0, y1, [0.44, 0.49, 0.52], footprint({ x, z: z - rake / 2, w, d: d - rake }, b.corner));
    }
    return;
  }
  if (face === 'spine') {
    pour(core, y0, y1, slate);
    if (b.sill && mid && install) {
      const inlet = fitGrille({ mount: [x, y0, z + d / 2], normal: [0, 1],
        width: w - 2 * b.corner, height: h, depth: b.sill }, { sill: b.sill });
      if (inlet) {
        install(inlet);
        const low = y0 + inlet.height;
        const coil = near && fitPanel('exchanger', { ...inlet, mount: [x, low, z + d / 2], height: y1 - low });
        if (coil) install(coil);
      }
    }
    rearPorts();
    return;
  }
  if (face === 'ascent') {
    // Flush joints across the climbing face. A pale band at the lip
    // marks every rest without catching the player's hands or camera.
    pour(edge, y0, y1 - 0.45, ash);
    pour(edge, y1 - 0.45, y1, chalk);
    return;
  }
  if (b.pad) {
    // A sheared, flat-topped wedge, with a pair of cast rails flanking a
    // recessed sloping face. Both rings have exactly parallel edges.
    const f = b.pad, y = (t: number) => y0 + h * t;
    const profile = loft(b);
    const ring = (p: typeof f, k: number) => footprint({ ...p, w: p.w * k, d: p.d * k }, b.corner * k);
    if (face === 'transfer') {
      pour(edge, y0, y(0.07), charcoal);
      pour(profile.bottom, y(profile.low), y(profile.high), ash, profile.top);
      pour(ring(f, 1), y(0.94), y1, slate);
      if (!mid) return;
      // Deep paired ribs follow the rake, so even a long cantilever
      // reads as a load-bearing part of the tower from below.
      const strut = (p: typeof f, along: boolean, u: number, v: number, width: number) =>
        footprint({ x: p.x + p.w * (along ? u : v), z: p.z + p.d * (along ? v : u),
          w: p.w * (along ? width : 0.092), d: p.d * (along ? 0.092 : width) }, 0);
      for (const along of [false, true]) for (const s of [-1, 1]) {
        for (const u of [-0.32, 0.32]) {
          const rib = (p: typeof f) => strut(p, along, u, s * 0.446, 0.135);
          pour(rib(b), y(0.07), y(0.94), cast, rib(f));
        }
        if (near) for (const u of [-0.19, 0.19]) {
          const seam = (p: typeof f) => strut(p, along, u, s * 0.415, 0.03);
          pour(seam(b), y(0.07), y(0.94), slate, seam(f));
        }
      }
      return;
    }
    pour(edge, y0, y(0.09), slate);
    pour(profile.bottom, y(profile.low), y(profile.high), cast, profile.top);
    const rail = (p: typeof f, s: number) => footprint({ ...p, x: p.x + p.w * 0.38 * s, w: p.w * 0.084, d: p.d * 0.995 }, 0);
    for (const s of [-1, 1]) pour(rail(b, s), y(0.09), y(0.91), chalk, rail(f, s));
    pour(ring(f, 0.92), y(0.91), y(0.961), well);
    pour(ring(f, 1), y(0.961), y1, ash);
    if (mid) {
      const slat = (t: number, s: number) => {
        const u = (t - 0.09) / 0.82, l = (1 - u) * d + u * f.d;
        return footprint({ x: x + (f.x - x) * u, z: z + (f.z - z) * u + s * l * 0.47,
          w: ((1 - u) * w + u * f.w) * 0.42, d: l * 0.04 }, 0);
      };
      for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
        const t = 0.25 + i * 0.08;
        pour(slat(t, s), y(t), y(t + 0.04), slate, slat(t + 0.04, s));
      }
    }
    return;
  }

  if (face === 'plant' || face === 'plenum') {
    // The intake and exhaust houses face the service aisle (+Z). Feed
    // the louvres from the side, below the stacks and above the plinth.
    // The relay platform has the same service space under its aerials.
    const relay = face === 'plant';
    const bottom = y0 + h * (relay ? 0.09 : 0.1), top = y0 + h * (relay ? 0.21 : 0.88);
    plate(y0, bottom, 0, ash);
    plate(bottom, top, 1, charcoal);
    plate(top, relay ? y0 + h * 0.26 : y1, relay ? 0.25 : 0, well);
    if (near) {
      const span = (w - 2 * depth - 2 * Math.max(0, b.corner - depth * 0.586)) * 0.92;
      const rise = Math.min((top - bottom) * 0.86, span * 0.19, depth * 3);
      const foot = (top + bottom - rise) / 2, reach = Math.min(depth * 0.94, rise * 0.44);
      const wall = z + d / 2 - depth;
      // The projecting top of the bottom plate is the bearing surface.
      const vent = fitGrille({ mount: [x, bottom, wall], normal: [0, 1],
        width: span * 0.4, height: rise, depth: depth * 0.94 }, { sill: depth });
      const run = vent ? span - vent.width - rise * 0.12 : span;
      if (rise > 0.42 && run < 24 * rise) {
        if (vent) {
          vent.mount[0] += (span - vent.width) / 2;
          install?.(vent);
        }
        install?.({ kind: 'header', mount: [x - (span - run) / 2, foot, wall], normal: [0, 1],
          width: run, height: rise, depth: reach });
        install?.({ kind: 'duct', mount: [x, foot, z - d / 2 + depth], normal: [0, -1],
          width: Math.min(span, rise * 6), height: rise, depth: reach });
      }
    }
    if (!relay) return;
    const stem = (u: number, v: number, diameter: number, low: number, high: number, tint: Tint) =>
      pour(footprint({ x: x + w * u, z: z + d * v, w: width * diameter, d: width * diameter }, width * diameter * 0.26), y0 + h * low, y0 + h * high, tint);
    // One tall relay and two shorter receivers.
    const side = r() > 0.5 ? 1 : -1;
    for (const [u, v, height] of [[-0.17 * side, 0, 1], [0.23 * side, -0.18, 0.54 + r() * 0.28], [0.23 * side, 0.2, 0.53]]) {
      const pitch = (height - 0.26) * 0.49;
      stem(u, v, 0.21, 0.26, 0.26 + pitch, slate);
      stem(u, v, 0.072, 0.26 + pitch, height, ash);
      if (near) {
        stem(u, v, 0.093, height - pitch * 0.2, height - pitch * 0.05, charcoal);
        if (height === 1) stem(u, v, 0.28, 0.62, 0.64, charcoal);
      }
    }
    return;
  }

  if (face === 'stilts') {
    // Stacks of bearing plates and a recessed lift core, lit through the gaps.
    const t = Math.min(h * 0.13, width * 0.047);
    pour(core, y0, y1 - t, charcoal);
    plate(y1 - t, y1, 0, ash);
    for (const along of [true, false]) {
      const length = along ? w : d, span = along ? d : w;
      const n = Math.min(9, Math.max(2, Math.round(length / (width * 0.26))));
      for (const s of [-1, 1]) for (let i = 0; i < n; i++) {
        if (!along && (i === 0 || i === n - 1)) continue;
        const u = (length - 2 * Math.max(b.corner, depth * 0.47)) * (i / (n - 1) - 0.5);
        const v = s * (span / 2 - depth * 0.51);
        const post = (size: number) => footprint({ x: x + (along ? u : v), z: z + (along ? v : u), w: size, d: size }, 0);
        const corner = i === 0 || i === n - 1;
        if (!near) {
          pour(post(depth * 0.54), y0, y1 - t, corner ? cast : slate);
          continue;
        }
        const neck = y1 - t - 0.23 * (h - t);
        pour(post(depth * 0.5), y0, neck, corner ? cast : slate);
        pour(post(depth * 0.5), neck, y1 - t, corner ? cast : ash, post(depth * 0.84));
        pour(post(depth * 0.59), neck - t * 0.32, neck, charcoal);
      }
    }
    return;
  }

  const lid = Math.min(h * (head ? 0.17 : 0.058), width * (head ? 0.065 : 0.042));
  const sill = Math.min(h * 0.14, width * 0.075);
  const low = y0 + sill, high = y1 - lid, height = high - low;
  // The spine is visible in reveals, between the vertical piers and in the
  // shadow line immediately under the roof. Keep these recesses at all LODs.
  pour(core, y0, high, cast);
  pour(edge, high, y1, head ? chalk : ash);
  if (head || base) {
    plate(y0, low, 0.18, slate);
    if (mid) plate(y0 + sill * 0.35, low - sill * 0.08, 0, cast);
  } else {
    plate(y0 + sill * 0.08, low, 0.18, ash);
  }

  const bias = (r() - 0.5) * 0.22, middle = 0.32 + r() * 0.37;
  const levels = Math.min(6, Math.max(1, Math.round(height / (width * 1.6))));
  const band = Math.min(height / levels * 0.05, width * 0.04);
  const side = Math.floor(r() * 2);
  const services = rng(seed ^ 0x2be91);
  const utility = services() < 0.78, paired = services() < 0.54, hand = services() < 0.5 ? 1 : -1;
  // Each wall has a local coordinate system. U, V are fractions of its
  // length and height. N runs from the recessed core out to the block limit.
  for (let i = 0; i < core.length; i++) {
    const [ax, az] = core[i], [bx, bz] = core[(i + 1) % core.length];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
    const point = (u: number, n: number): Point => [ax + dx * u - dz / L * n * depth, az + dz * u + dx / L * n * depth];
    const panels: { left: number; right: number; bottom: number; top: number; back: number; front: number }[] = [];
    const panel = (u: number, v: number, left: number, right: number, n: number, tint: Tint, back = -0.025, topN = n, lap = 0) => {
      if (v <= u || right <= left) return;
      if (near) panels.push({ left, right, bottom: u, top: v, back, front: Math.min(n, topN) });
      const ring = (out: number) => [point(left, back), point(right, back), point(right, out), point(left, out)];
      pour(ring(n), low + height * u, low + height * v, tint, topN === n ? undefined : ring(topN), lap, true);
    };
    if (dx && dz) {
      // Folded corner guards with a narrow joint down the middle.
      if (L > width * 0.06 && mid) {
        panel(0.013, 0.976, 0.06, 0.42, 0.82, ash);
        panel(0.013, 0.976, 0.58, 0.94, 0.82, ash);
      }
      continue;
    }
    const primary = (dx === 0 ? 0 : 1) === side;
    const joint = Math.min(0.019, band / height);
    const gap = Math.min(0.018, 0.09 / L);
    // A separate stream per face keeps the architecture and the opposite
    // wall fixed if a small bay cannot take a fitting. Work in metres so
    // a long slab never stretches a grille across the whole building.
    const fittings = rng(seed ^ Math.imul(i + 1, 0x51b37));
    const mount = (kind: 'bank' | 'header' | 'duct' | 'single' | 'pair', centre: number, bottom: number, front: number,
        width: number, height: number, depth: number): Equipment => {
      const [mx, mz] = point(centre, front);
      return { kind, mount: [mx, bottom, mz], normal: [-dz / L, dx / L], width, height, depth };
    };
    const circuit = (left: number, right: number, u: number, v: number, front: number, mirror = false) => {
      if (!near) return;
      const [mx, mz] = point((left + right) / 2, front);
      return wallCooling({ mount: [mx, low + u * height, mz], normal: [-dz / L, dx / L],
        width: (right - left) * L, height: (v - u) * height, depth: (0.99 - front) * depth }, mirror);
    };
    const casting = (kind: PanelPart, left: number, right: number, u: number, v: number, front: number, limit = 0.99) => {
      if (!near) return;
      const [mx, mz] = point((left + right) / 2, front);
      return fitPanel(kind, { mount: [mx, low + u * height, mz], normal: [-dz / L, dx / L],
        width: (right - left) * L, height: (v - u) * height, depth: (limit - front) * depth });
    };
    // Find concave edges in the actual panel layout. An adjoining pier
    // must reach the backing plane and continue the full height of the
    // opening. Seams, shoulders and partial returns cannot carry a vent.
    const intake = (left: number, right: number, u: number, v: number, front: number) => {
      if (!near) return;
      let backed = front === 0, l = 0, r = 0, sill = 0;
      const eps = 1e-6;
      for (const p of panels) {
        const tall = p.bottom <= u + eps && p.top >= v - eps;
        const wide = p.left <= left + eps && p.right >= right - eps;
        if (tall && wide && Math.abs(p.front - front) < eps) backed = true;
        if (p.front <= front + eps) continue;
        if (p.left < right - eps && p.right > left + eps && p.bottom < v - eps && p.top > u + eps) return;
        if (p.back > front + eps) continue;
        const reach = (p.front - front) * depth;
        if (tall && Math.abs(p.right - left) < eps) l = Math.max(l, reach);
        if (tall && Math.abs(p.left - right) < eps) r = Math.max(r, reach);
        if (wide && Math.abs(p.top - u) < eps) sill = Math.max(sill, reach);
      }
      if (!backed) return;
      const [mx, mz] = point((left + right) / 2, front);
      return fitGrille({ mount: [mx, low + u * height, mz], normal: [-dz / L, dx / L],
        width: (right - left) * L, height: (v - u) * height, depth: (0.99 - front) * depth },
        { left: l, right: r, sill });
    };
    // Use the full distance between the two ports. Size the collector
    // and pipe bores to the narrower dimension and available wall depth.
    const lines = (kind: 'bank' | 'header', left: number, right: number, u: number, v: number, front: number) => {
      if (!near) return;
      const across = kind === 'header', room = height * (v - u), run = L * (right - left);
      const length = across ? run : room, reach = depth * (0.99 - front);
      const span = Math.min(across ? room : run, reach * 3.4, length * 0.38, 12);
      if (span < 2.4 || length > 24 * span) return;
      return mount(kind, (left + right) / 2, low + height * u + (across ? (room - span) / 2 : 0),
        front, across ? length : span, across ? span : length, Math.min(reach, span * 0.44));
    };
    const fit = (left: number, right: number, u: number, v: number, front: number, duct = false): Equipment | undefined => {
      if (!near) return;
      const room = (v - u) * height, reach = depth * (0.99 - front);
      const width = (right - left) * L;
      if (!duct && width > room * 1.45) {
        const header = lines('header', left, right, u, v, front);
        if (header) return header;
      }
      const run = !duct && room >= 7 && room > width * 0.95 && fittings() < 0.88;
      const span = Math.min(width, reach * (run ? 5 : 7), room / (run ? 1.75 : 0.2), 17);
      if (span < 4) return;
      const size = run ? Math.min(room, span * 6) : span * 0.2;
      // Anchor the equipment at a floor joint or just below a lintel.
      const bottom = low + height * u + (room - size) * (fittings() < 0.35 ? 0 : 1);
      const kind = !run ? 'duct' : fittings() < 0.7 ? 'pair' : 'single';
      return mount(kind, (left + right) / 2, bottom, front, span, size, Math.min(reach, span * 0.3));
    };
    const racks = (a: number, b: number, u: number, v: number, n: number) => {
      if (!mid) return;
      const count = Math.max(3, Math.min(near ? 18 : 5, Math.round((v - u) * height / 1.3)));
      for (let j = 0; j < count; j++) {
        const start = u + (v - u) * j / count;
        panel(start, start + (v - u) * 0.42 / count, a, b, n, slate);
      }
    };
    if (face === 'mantle') {
      // Broad armoured cheeks flanking a deep horizontal intake. The
      // backslope of each cheek catches a strip of sky under the shoulder.
      for (const [a, b] of [[0, 0.17], [0.83, 1]]) {
        panel(0.015, 0.31, a, b, 0.18, cast, -0.025, 1);
        panel(0.31, 0.965, a, b, 1, cast);
      }
      panel(0.04, 0.26, 0.18, 0.82, 0.46, slate);
      const feed = primary ? lines('header', 0.24, 0.76, 0.34, 0.66, 0.58)
        : casting('exchanger', 0.24, 0.76, 0.34, 0.66, 0.58);
      panel(0.31, 0.69, 0.18, 0.82, feed ? 0.58 : 0.78, cast);
      panel(0.882, 0.965, 0.18, 0.82, 0.82, ash);
      if (mid) {
        racks(0.225, 0.775, 0.7, 0.875, 0.6);
        for (const a of [0.19, 0.77]) panel(0.37, 0.84, a, a + 0.04, 0.89, ash);
        const unit = feed || (primary && fit(0.25, 0.75, 0.34, 0.65, 0.78, true));
        if (unit) install?.(unit);
      }
      continue;
    }
    if (head || face === 'bridge') {
      // Deep horizontal vision slit under a projecting command deck.
      // Run headers down the long sides and filters across the ends.
      const header = (w >= d ? dx : dz) ? lines('header', 0.09, 0.91, 0.43, 0.87, 0.61)
        : circuit(0.09, 0.91, 0.43, 0.87, 0.61);
      panel(0, 0.18, 0, 1, 0.74, ash);
      panel(0.37, 0.93, 0.01, 0.99, header ? 0.61 : 0.98, cast);
      if (header) install?.(header);
      for (const u of [0, 0.88]) panel(0.13, 0.38, u, u + 0.12, 0.9, cast);
      if (mid) {
        const n = Math.min(16, Math.max(4, Math.round(L / 2.5)));
        for (let j = 1; j < n; j++) panel(0.18, 0.37, j / n - 0.013, j / n + 0.013, 0.45, slate);
        panel(0.94, 0.98, 0.02, 0.98, 0.87, slate);
      }
      continue;
    }
    if (base) {
      // A vertical feed between the feet, or a distribution channel
      // tucked under the projecting sill on the other two faces.
      const n = Math.min(8, Math.max(2, Math.round(L / (width * 0.34))));
      const a = primary ? 0.18 : 0;
      const unit = primary ? lines('bank', 0.02, a - 0.01, 0.06, 0.92, 0)
        : lines('header', 0.05, 0.95, 0.67, 0.86, 0.28);
      const shoulder = unit?.kind === 'header' ? 0.65 : 0.81;
      for (let j = 0; j < n; j++) {
        const left = a + (1 - a) * j / n, right = left + (1 - a) / n;
        // Set one buttress back vertically to open a loading bay. The
        // shoes must stand wholly on the projecting base plate (N=.82).
        const door = primary && j === Math.floor(n / 2) &&
          casting('shutter', left + 2 * gap, right - 2 * gap, 0, 0.65, 0.14, 0.81);
        if (door) {
          panel(0, shoulder, left + gap, right - gap, 0.14, charcoal);
          install?.(door);
        } else panel(0, mid ? shoulder : 0.985, left + gap, right - gap, 1, cast, -0.02, 0.38);
        if (mid) panel(0.885, 0.985, left + gap, right - gap, 0.9, ash);
        if (near) panel(shoulder, 0.87, left + gap * 1.4, right - gap * 1.4, 0.28, charcoal);
      }
      if (unit) install?.(unit);
      else if (primary) racks(0.02, a - 0.01, 0.08, 0.91, 0.28);
      continue;
    }

    // Reserve a full-height service bay on one of the broad faces. The
    // elbows return into the core, clear of the roof and the corner piers.
    const bay = utility && (w >= d ? dx * hand > 0 : dz * hand > 0)
      && height > depth * 7 && L > 5 * depth && depth > 0.52;
    if (!bay && face === 'plates' && !primary && L > width * 0.64) {
      // An armoured run with a battered underside and framed vents near
      // the top, opposite the narrow vertical trenches.
      const n = Math.min(4, Math.max(1, Math.round(height / width)));
      const machine = Math.floor(fittings() * n);
      for (let j = 0; j < n; j++) {
        const y = (v: number) => (j + v) / n;
        const unit = j === machine ? fit(0.21, 0.79, y(0.19), y(0.79), 0.63)
          : j === (machine + 1) % n && casting('exchanger', 0.21, 0.79, y(0.56), y(0.79), 0.63);
        const front = unit ? 0.63 : 0.93;
        panel(y(0.014), y(0.16), 0.03, 0.97, 0.26, ash, -0.02, front);
        panel(y(0.16), y(0.81), 0.03, 0.97, front, cast);
        panel(y(0.92), y(0.985), 0.03, 0.97, 0.93, cast);
        if (mid) {
          for (const u of [0.1, 0.84]) panel(y(0.12), y(0.955), u, u + 0.06, 1, ash, 0.61);
          racks(0.17, 0.83, y(0.814), y(0.918), 0.57);
        }
        if (unit) {
          const vent = unit.kind === 'duct' && intake(0.16, 0.84, y(0.19), y(0.79), front);
          install?.(vent || unit);
        }
      }
      continue;
    }
    const slot = bay ? (paired ? 0.37 : 0.28) : primary ? (ribs ? 0.34 : 0.26) : 0.13;
    const a = 0.5 + bias - slot / 2, b = a + slot;
    const screen = face === 'riser' ? !primary : ribs && primary;
    if (!bay && screen) {
      // Bridge the upper expansion joint with a hydraulic brace. Split
      // just the two fins that terminate against its end plates.
      const n = Math.min(13, Math.max(4, Math.round(L / (width * 0.095))));
      const first = Math.floor(n / 2) - 1, left = (first + 0.04) / n, right = (first + 1.65) / n;
      const candidate = casting('brace', left, right, 0.79, 0.97, 0.4);
      const brace = candidate && candidate.width > 1.17 * L / n ? candidate : undefined;
      const half = brace ? 0.5 * brace.height / height : 0;
      // Use the two fins already interrupted by the crosspiece. The
      // lower cross rail and the brace frame a single cooling circuit.
      const underside = 0.88 - half - 0.025;
      const loop = circuit(left + gap, right - gap, 0.075, underside, 0.4, hand < 0);
      for (let j = 0; j < n; j++) {
        const a = (j + 0.04) / n, b = (j + 0.65) / n, tint = j % 4 ? ash : bone;
        if ((brace || loop) && (j === first || j === first + 1)) {
          panel(0, loop ? 0.075 : 0.88 - half, a, b, 1, tint);
          if (loop) panel(underside, 0.88 - half, a, b, 1, tint);
          panel(0.88 + half, 0.991, a, b, 1, tint);
        } else panel(0, 0.991, a, b, 1, tint);
      }
      if (mid) {
        panel(0.045, 0.075, 0, 1, 0.63, slate);
        if (loop) {
          panel(0.075, underside, left, right, 0.4, slate);
          install?.(loop);
        }
        if (brace) {
          panel(0.87, 0.89, 0, left, 0.65, slate);
          panel(0.87, 0.89, right, 1, 0.65, slate);
          panel(0.88 - half, 0.88 + half, left, right, 0.4, slate);
          install?.(brace);
        } else panel(0.87, 0.89, 0, 1, 0.65, slate);
      }
      continue;
    }

    // Replace the shallow trunking in deep shafts with a supported bank
    // rising to the cooling vent. Don't double up beside a full pipe bay.
    const bank = !bay && height > L * 0.85 && lines('bank', a + slot * 0.07, b - slot * 0.07, 0.035, 0.8, 0);
    // Only the broader cheek carries machinery. Leave the other as a
    // continuous wash and keep the seam and the raised spine clear.
    const machineLeft = a > 1 - b;
    for (const [left, right] of [[0, a], [b, 1]]) {
      const n = primary ? levels : Math.ceil(levels * 0.5);
      const machine = near && !bank && (left === 0) === machineLeft && (bay || primary || fittings() < 0.68);
      const storey = Math.floor(fittings() * n);
      const s = left + (right - left) * (left === 0 ? 0.21 : 0.79);
      const start = left === 0 ? s + gap + 0.01 : left + 0.07, end = left === 0 ? right - 0.07 : s - 0.01;
      // A filter stack beside a vertical bank shares its collector level.
      // Stop at the first floor joint, leaving the upper intake clear.
      const filter = bank && (left === 0) === machineLeft &&
        casting('filter', start, end, 0.035, 0.8 / n - joint, 0.49);
      // On a long run, centre the heat exchanger over the filters at
      // the upper outlet. Keep its entire case within a single panel.
      const outlet = Math.ceil(0.8 * n) - 1;
      const cooler = filter && height > 4 * filter.height && casting('exchanger', start, end,
        Math.max(0.7, outlet / n + joint), Math.min(0.8, (outlet + 1) / n - joint), 0.49);
      // Face the grate toward the main riser. Keep the supply and return
      // in one panel, with the lower housing just above its floor joint.
      const foot = (storey + 0.04) / n, lintel = (storey + 0.96) / n - joint;
      const unit = machine && ((bay && circuit(start, end, foot, lintel, 0.64, !machineLeft))
        || fit(start, end, foot, lintel, 0.64));
      for (let j = 0; j < n; j++) {
        const y = j / n, top = (j + 1) / n - joint;
        const cooling = (filter && j === 0) || (cooler && j === outlet);
        const ext = cooling ? 0.49 : bay || (unit && j === storey) ? 0.64 : left === 0 ? 0.84 : 0.95;
        panel(y, top, left, right, ext, (j + i) % 4 === 1 ? bone : cast);
        if (near) {
          // A narrow seam between the formwork panels.
          panel(y, top, s, s + gap, ext + 0.013, ash, ext - 0.05);
        }
      }
      if (filter) install?.(filter);
      if (cooler) install?.(cooler);
      if (unit) install?.(unit);
      // Spines kick out at the foot, then die back into the mass.
      if (mid) {
        const u = left === 0 ? a - 0.056 : b;
        const rim = bay ? 0.78 : 1, back = filter ? 0.4 : bay || unit ? 0.55 : 0.76;
        // On a single panel the spine and the side of the panel end
        // in the same plane. Let the spine cover the sunlit joint.
        // Leave the pipe bay and the joints between levels open.
        const lap = !bay && levels === 1 ? (left === 0 ? 1 : -1) * Math.min(0.012, 0.005 * L) : 0;
        panel(0.015, 0.78, u, u + 0.056, rim, chalk, back, rim, lap);
        panel(0.78, 0.85, u, u + 0.056, rim, chalk, back, back + 0.02, lap);
      }
    }
    if (bank) {
      install?.(bank);
      const n = primary ? levels : Math.ceil(levels * 0.5);
      const vent = intake(a, b, Math.max(0.82, 1 - 1 / n), 0.98, 0);
      if (vent) install?.(vent);
      else racks(a + slot * 0.09, b - slot * 0.09, 0.82, 0.98, 0.42);
      continue;
    }
    if (bay) {
      if (!mid) continue;
      const radius = depth * (paired ? 0.21 : 0.25);
      // Cast port housings at either end. Collars on the long runs
      // sit on brackets that tie straight back into the recessed wall.
      for (const y of [0.1, 0.9]) panel(y - 0.06, y + 0.06, a, b, 0.19, ash);
      for (const y of [0.34, 0.66]) panel(y - joint, y + joint, a, b, 0.7, slate);
      for (const offset of paired ? [-1, 1] : [0]) pipe?.({
        port: point((a + b) / 2 + offset * radius * 1.56 / L, 0), normal: [-dz / L, dx / L],
        low: low + height * 0.1, high: low + height * 0.9, depth, radius,
      });
      continue;
    }
    // Exposed service trench. Vents and paired trunk lines stay grouped in
    // one narrow recess so most of the concrete is a quiet, unbroken plane.
    if (mid) {
      const trunk = (u: number, v: number, n: number, tint: Tint) => panel(0.008, 0.99, a + slot * u, a + slot * v, n, tint);
      trunk(0.04, 0.16, 0.47, slate);
      trunk(0.79, 0.94, 0.53, ash);
      if (near) {
        trunk(0.23, 0.31, 0.23, ash);
        racks(a + slot * 0.36, b - slot * 0.28, middle, middle + 0.22, 0.37);
        racks(a + slot * 0.36, b - slot * 0.28, 0.03, 0.19, 0.34);
      }
      for (let j = 1; j <= levels; j++) {
        const t = (j - 0.25) / levels;
        panel(t, t + 1.55 * joint, a, b, 0.7, slate);
      }
    }
  }
}
