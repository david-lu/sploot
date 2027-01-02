import type { Cloud } from './world';
import type { Puff } from './puffs';

// Measure the whole formation in units of its span. In this local frame u is
// along the wind, v is height above the base and s cuts across the wind.
type Point = { u: number; v: number; s: number };
type Roll = Point & { r: number; h: number };
type Lift = Point & { radius: number };
type Random = () => number;
const circle = 2 * Math.PI;
const goldenAngle = 2.4;
const minFold = 19; // metres, smaller folds are lost in the density field

/** Grow a connected cumulus from a single condensation level. */
export function cumulus(bank: Cloud, bearing: number, rnd: Random, add: (p: Puff) => void) {
  const [x, floor, z] = bank.min;
  const width = bank.max[0] - x, depth = bank.max[2] - z, span = Math.sqrt(width * depth);
  const tower = bank.profile === 'tower';
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const rise = Math.min((bank.max[1] - floor) * 1.79 / span, tower ? range(0.91, 1.171) : range(0.661, 0.872));
  const hand = rnd() < 0.5 ? -1 : 1;
  const shear = range(0.087, 0.227), crosswind = range(-0.103, 0.107);
  const spread = rnd();

  const mass: Roll[] = [], surface: Roll[] = [], lifts: Lift[] = [];
  const put = (u: number, v: number, s: number, r: number, h: number) => {
    const p = { u, v, s, r, h: Math.min(v + 0.025, h) };
    mass.push(p);
    return p;
  };
  const cloud = { mass, surface, lifts, put, rnd, range };
  put(0, 0.062, 0, 0.35 * Math.max(width, depth) / span, 0.086);
  shelf(cloud);

  // In a tower the neighbouring cells stop partway up. A bank has a
  // second high head. Offset the next two in depth for the view in flight.
  const drift = shear * (tower ? 1 : 0.79);
  const peak = tower ? range(0.094, 0.174) : range(0.171, 0.233);
  const bulk = tower ? range(0.152, 0.197) : range(0.132, 0.173);
  const second = (tower ? 0.413 : 0.651) + 0.196 * spread;
  const back = -0.162 - spread * 0.054;
  const high = 0.51 + 0.301 * rnd();
  const reach = range(-0.147, -0.027), shoulder = range(0.111, 0.137);
  thermal(cloud, peak - drift, hand * 0.072, rise * 0.945, bulk, drift, crosswind);
  thermal(cloud, back, hand * 0.053, rise * second, shoulder, 0.26 * drift, 0.61 * crosswind);
  thermal(cloud, reach, -hand * 0.136, rise * high, range(0.11, 0.147), 0.714 * drift, 0.39 * crosswind);
  if (spread > 0.29) thermal(cloud, 0.103, -hand * 0.13, rise * range(0.333, 0.547), 0.127, 0.524 * drift, 0.042 * hand);
  shoulders(cloud);
  folds(cloud, rise, span);

  // Turn the centres, leaving the billows round in plan.
  const cx = x + width / 2, cz = z + depth / 2;
  const dx = Math.cos(bearing), dz = Math.sin(bearing);
  for (const p of mass) {
    add({
      x: cx + (dx * p.u - dz * p.s) * span, y: floor + p.v * span, z: cz + (dz * p.u + dx * p.s) * span,
      rx: p.r * span, ry: p.h * span, rz: p.r * span,
      activity: activity(lifts, p.u, p.v, p.s),
    });
  }
}

type Formation = {
  mass: Roll[];
  surface: Roll[];
  lifts: Lift[];
  put: (u: number, v: number, s: number, r: number, h: number) => Roll;
  rnd: Random;
  range: (a: number, b: number) => number;
};

// Stretch the edges into thin overlapping patches, longest on the trailing side.
function shelf({ put, rnd, range }: Formation) {
  const veil = (angle: number, length: number, thickness: number) => {
    const n = Math.ceil((length - 0.169) / 0.063);
    const a = Math.cos(angle), b = Math.sin(angle);
    const tilt = range(-0.156, 0.169);
    for (let i = 0; i <= n; i++) {
      const t = i / n, d = 0.169 + (length - 0.169) * t;
      const r = range(0.134, 0.181) * (1 - 0.51 * t);
      const v = range(0.047, 0.065);
      const u = d * a + 0.12 * rnd() * r, s = d * (b + tilt * t);
      const h = thickness * (1 - 0.62 * t) * range(0.79, 1.08);
      put(u, v, s, r, h);
      if (rnd() < 0.61) put(u + 0.35 * r, v + 0.461 * h, s + 0.526 * r, r * 0.826, h * 0.516);
    }
  };
  veil(range(2.95, 3.34), range(0.422, 0.541), 0.09);
  veil(range(-0.32, 0.32), range(0.324, 0.441), 0.083);
  veil(range(1.18, 1.91), range(0.299, 0.391), 0.071);
  veil(range(4.42, 5.1), range(0.312, 0.384), 0.084);
}

// A column follows a bent path, narrowing below the head. Shorter
// streams spiral out of it. Let them overlap before growing any fine detail.
function thermal(
  { put, surface, lifts, rnd, range }: Formation,
  u: number, s: number, top: number, size: number, drift: number, lean: number,
) {
  const base = 0.121, distance = Math.max(0.065, top - size - base);
  const bow = range(-0.041, 0.043), curve = range(-0.042, 0.038);
  const pinch = range(0.043, 0.136), waist = range(0.57, 0.85);
  const root = range(0.159, 0.346);
  const centre = (t: number) => {
    const turn = Math.sin(Math.PI * t);
    return {
      u: u + drift * t + bow * turn, v: base + t * distance, s: s + lean * t + curve * turn,
      r: size * (1 + root * (1 - t) + 0.096 * Math.sin(3.42 * t) - pinch * Math.exp(-28 * (t - waist) ** 2)),
    };
  };
  const n = Math.max(2, Math.ceil(Math.hypot(distance, drift, lean) / (0.57 * size)));
  for (let i = 0; i <= n; i++) {
    const p = centre(i / n);
    const b = put(p.u, p.v, p.s, p.r, p.r * range(0.922, 1.08));
    if (i === n || i % 2 === 0) surface.push(b);
  }

  // One rising patch on the head, another on the opposite flank of a tall
  // column. Nearby rolls can share a patch across the join between cells.
  const a = rnd() * circle, apex = centre(1);
  lifts.push({
    u: apex.u + size * Math.cos(a), s: apex.s + size * Math.sin(a),
    v: apex.v + size * range(0.02, 0.98), radius: size * range(1.38, 2.12),
  });
  if (distance > 0.26) {
    const mid = centre(range(0.34, 0.77));
    lifts.push({
      u: mid.u - size * Math.cos(a), v: mid.v, s: mid.s - size * Math.sin(a), radius: size * range(1.01, 1.72),
    });
  }

  // Tuck the leading roll into the head, then draw the shorter streams
  // back in toward it at their highest point. This keeps a rounded crown.
  const count = 5 + Math.ceil(5 * distance + 3 * rnd());
  const spin = rnd() < 0.5 ? -1 : 1, arc = a + spin * 0.71;
  const leader = 0.742 * size;
  surface.push(put(apex.u + 0.184 * size * Math.cos(arc), apex.v + size * 0.498,
    apex.s + 0.184 * size * Math.sin(arc), leader, leader * 1.013));
  for (let j = 0; j < count; j++) {
    const time = Math.min(1, (j + rnd()) / count + 0.106);
    const radius = size * range(0.392, 0.731);
    const end = a + j * goldenAngle + range(-0.69, 0.69);
    const twist = spin * range(-0.38, 1.16), reach = range(0.73, 1.059);
    const length = Math.min(distance * time, radius * range(1.52, 3.48));
    const steps = Math.max(2, Math.ceil(length / (0.66 * radius)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, p = centre(time - (1 - t) * length / distance);
      const d = (1 - 0.22 * time ** 3) * p.r * reach * (0.45 + 0.55 * t * (2 - t));
      const angle = end - twist * (1 - t);
      const r = radius * (1 + 0.126 * Math.sin(5.641 * t));
      const v = p.v + r * 0.191 * t * time;
      const b = put(p.u + d * Math.cos(angle), v, p.s + d * Math.sin(angle), r, r * range(0.88, 1.15));
      if (i === steps || i === steps - 2) surface.push(b);
    }
  }
}

// Join the columns above the shelf with two low, curving ridges.
function shoulders({ surface, put, rnd, range }: Formation) {
  put(-0.032, 0.143, 0, 0.252, 0.169);
  const angle = range(-0.74, 0.74);
  const a = Math.cos(angle), b = Math.sin(angle);
  for (const sign of [-1, 1]) {
    const ridge = range(0.12, 0.239), y = range(0.142, 0.205);
    const length = range(0.241, 0.33), n = Math.ceil(5 + 4 * rnd());
    const roll = range(0.83, 1.347);
    for (let i = 0; i < n; i++) {
      const t = 2 * (i + rnd()) / n - 1, d = t * length;
      const shift = sign * ridge * (1 - 0.36 * t * t);
      const r = range(0.111, 0.156) * (1 - 0.227 * t * t);
      const u = a * d + b * shift - 0.038, s = a * shift - b * d;
      const v = y * (1 - 0.38 * t * t);
      put(0.77 * u, 0.71 * v, 0.77 * s, r * 1.12, 0.881 * r);
      surface.push(put(u, v, s, r, r * roll * range(0.742, 1.012)));
    }
  }
}

// Bin along the wind so a new tip only has to check nearby ellipsoids.
function occupancy(mass: Roll[]) {
  const bins: Roll[][] = Array.from({ length: 25 }, () => []);
  const bucket = (u: number) => Math.max(0, Math.min(bins.length - 1, Math.floor(u * 20 + 12)));
  const index = (p: Roll) => {
    for (let i = bucket(p.u - p.r), hi = bucket(p.u + p.r); i <= hi; i++) bins[i].push(p);
  };
  mass.forEach(index);
  const hidden = (u: number, v: number, s: number) => {
    for (const p of bins[bucket(u)]) {
      if (Math.abs(v - p.v) >= p.h || Math.abs(s - p.s) >= p.r) continue;
      if (((u - p.u) ** 2 + (s - p.s) ** 2) / (p.r * p.r) + ((v - p.v) / p.h) ** 2 < 1) return true;
    }
    return false;
  };
  return { index, hidden };
}

// Take the strongest current. Summing would fill in the quiet areas
// wherever two neighbouring cells overlap.
function activity(lifts: Lift[], u: number, v: number, s: number) {
  let heat = 0;
  for (const p of lifts) {
    const d = ((u - p.u) ** 2 + (v - p.v) ** 2 + (s - p.s) ** 2) / (p.radius * p.radius);
    heat = Math.max(heat, 1 - d);
  }
  return heat;
}

function folds({ mass, surface, lifts, put, rnd, range }: Formation, rise: number, span: number) {
  const { index, hidden } = occupancy(mass);
  // Inset each curl into its parent. Keep it only when the tip would
  // protrude into open air, including on the shaded side of the cloud.
  const curl = (b: Roll, angle: number, pitch: number, r: number, inset: number) => {
    if (r * span < minFold) return;
    const up = Math.sin(pitch), flat = Math.cos(pitch);
    const a = flat * Math.cos(angle), c = flat * Math.sin(angle);
    const h = r * range(0.836, 1.116);
    const u = b.u + (b.r - inset * r) * a, s = b.s + (b.r - inset * r) * c;
    const v = b.v + (b.h - inset * h) * up;
    if (v < h || hidden(u + 0.81 * r * a, v + 0.81 * h * up, s + 0.81 * r * c)) return;
    const p = put(u, v, s, r, h);
    index(p);
    return p;
  };

  // Establish every broad crest before the small tips compete for space.
  // The falloff controls both their grouping and how far they push out.
  const crests = [];
  for (const b of surface) {
    const n = Math.ceil(29 * (b.r / 0.14) ** 1.29);
    const start = rnd() * circle;
    const tuck = 0.089 * Math.max(0, (b.v / rise - 0.7) * 4);
    for (let j = 0; j < n; j++) {
      const a = start + goldenAngle * j + range(-0.91, 0.91);
      const up = range(-0.162, 0.991), pitch = Math.asin(up);
      const d = b.r * Math.sqrt(1 - up * up);
      const heat = activity(lifts, b.u + d * Math.cos(a), b.v + b.h * up, b.s + d * Math.sin(a));
      if (rnd() > 0.171 + 1.211 * heat * heat) continue;
      const r = b.r * (0.215 + 0.369 * rnd() ** 1.31);
      const p = curl(b, a, pitch, r, range(0.327, 0.573) - 0.231 * heat + tuck);
      if (p) crests.push({ p, a, pitch, heat });
    }
  }
  for (const { p, a, pitch, heat } of crests) {
    const count = 3 + Math.ceil(17 * heat * heat);
    const angle = a + range(-1.56, -0.37), width = range(1.46, 3.26);
    const twist = rnd() < 0.5 ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const t = (i + rnd()) / count;
      const az = angle + width * t + range(-0.77, 0.74);
      const arc = pitch * 0.54 + twist * 0.92 * (t - 0.5) + range(-0.49, 0.53);
      const r = p.r * range(0.33, 0.715);
      const q = curl(p, az, arc, r, range(0.178, 0.391));
      if (!q || rnd() > heat) continue;
      for (let j = 0; j < 6; j++) {
        curl(q, az + range(-1.67, 1.57), arc + range(-0.67, 1.057), r * range(0.356, 0.688), range(0.193, 0.371));
      }
    }
  }
}
