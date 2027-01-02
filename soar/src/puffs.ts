import { BOTTOM, SEA_BASE, SEA_SIZE, random, type Cloud } from './world';
import { cumulus } from './cumulus';

/** A whole ellipsoid, shared by the visible cloud, fog and shadows. */
export interface Puff {
  x: number; y: number; z: number; rx: number; ry: number; rz: number;
  /** Strength of the local rising current, from a thinning edge to a fresh crest. */
  activity?: number;
}

/** A camera-facing card for the same cloud, with its lighting centre and half extents. */
export interface Card {
  x: number; y: number; z: number; w: number; h: number; flip: number; base: number;
  cx: number; cy: number; cz: number; ex: number; ey: number; ez: number;
}

/** Which cloud each puff belongs to, and the form it's shaded by (centre and extent, six numbers per cloud). */
export interface PuffMeta { cloud: number[]; form: number[] }

/**
 * Build the silhouette at three scales. Overlapping rolls carry the shoulders
 * and an off-centre crown. Smaller folds grow out of those volumes.
 * All three scales share one lighting form and feed the same shadow field.
 */
export function puffsOf(clouds: readonly Cloud[], seed = 11, cards?: Card[], meta?: PuffMeta, billows = false): Puff[] {
  const out: Puff[] = [];
  const starts: number[] = [];
  const rolls = random(seed), turns = random(seed + 1);
  // Give the small curls their own stream so changing their number doesn't
  // change the larger rolls or the shapes of subsequent banks.
  const curls = random(seed + 2);
  // How the folds bunch around each parent (folds).
  const bunches = random(seed + 5);
  for (const [ci, b] of clouds.entries()) {
    starts.push(out.length);
    // Authored skies keep the original streams. A generated bank can also
    // be grown in isolation to check how far its outer folds reach.
    const rnd = b.seed === undefined ? rolls : random(seed + b.seed);
    const drift = b.seed === undefined ? turns : random(seed + b.seed + 1);
    const curl = b.seed === undefined ? curls : random(seed + b.seed + 2);
    const bunch = b.seed === undefined ? bunches : random(seed + b.seed + 5);
    const curlRange = (a: number, b: number) => a + (b - a) * curl();
    const range = (a: number, b: number) => a + (b - a) * rnd();
    const [x, floor, z] = b.min;
    const a = (b.max[0] - x) * 0.5, h = b.max[1] - floor, c = (b.max[2] - z) * 0.5;
    const cx = x + a, cz = z + c, long = Math.max(a, c);
    const sea = b.shape === 'sea', streak = b.shape === 'streak';
    const solid = b.shape === 'bed' || b.shape === 'ball';
    const cy = floor + h * 0.33, ey = h * 0.67;
    const flip = rnd() < 0.5 ? -1 : 1;
    const floating = !sea && !solid;
    const angle = floating ? drift() * Math.PI * 2 : 0;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    const ex = Math.hypot(a * dx, c * dz), ez = Math.hypot(a * dz, c * dx);
    meta?.form.push(cx, cy, cz, ex, ey, ez);
    cards?.push({ x: cx, y: floor + 0.5 * h, z: cz, w: long * 1.25, h: h * 0.65, flip, base: floor, cx, cy, cz, ex, ey, ez });
    const emit = (p: Puff) => {
      out.push(p);
      meta?.cloud.push(ci);
      return p;
    };
    if (b.profile) {
      cumulus(b, angle, random(seed + (b.seed ?? ci * 7919) + 81), emit);
      if (b.seed !== undefined) continue;
    }
    // Unseeded heaps share the random streams below with the entire sky.
    // Consume their draws without storing a second copy of the bank.
    const add = b.profile ? (p: Puff) => p : emit;
    // The overlapping bed is submerged below the visible banks.
    if (solid) {
      add({ x: cx, y: floor + h / 2, z: cz, rx: a, ry: h / 2, rz: c });
      continue;
    }

    // Turn and bend the line of centres. Keep each floating billow round
    // in plan so its smaller folds don't inherit the stretch of the bank.
    const bend = sea ? 0 : (drift() - 0.5) * 0.58;
    const mass = (u: number, y: number, v: number, ru: number, ry: number, rv: number) => {
      if (sea) return add({
        x: cx + a * (a >= c ? flip * u : v), y: floor + h * y, z: cz + c * (a >= c ? v : flip * u),
        rx: a * (a >= c ? ru : rv), ry: h * ry, rz: c * (a >= c ? rv : ru),
      });
      const along = a * u, across = c * (v + bend * u * u);
      const r = Math.sqrt(a * ru * c * rv);
      return add({
        x: cx + dx * along - dz * across, y: floor + h * y, z: cz + dz * along + dx * across,
        rx: r, ry: h * ry, rz: r,
      });
    };

    const folds = (
      p: Puff, count: number, kind: 'shoulder' | 'fine' | 'flank' = 'shoulder',
      start = rnd() * Math.PI * 2, pick = range,
    ) => {
      const fine = kind !== 'shoulder', flank = kind === 'flank';
      let angle = start, up = 0;
      for (let i = 0; i < count; i++) {
        // Real folds bunch up: some sit beside the last one, others start a
        // new spot around the parent. Even spacing reads as a pattern. The
        // bunching draws on its own stream, so every fold still takes the
        // same draws from `pick` and the banks after it keep their shapes.
        const crowd = i > 0 && bunch() < 0.45;
        const spread = pick(-1.1, 1.1);
        // Wrap the flank on both sides of its widest point. Round these
        // curls out vertically even when their parent is shallow.
        const low = flank ? -0.52 : fine ? -0.34 : -0.14, high = flank ? 0.78 : 0.98;
        const rise = pick(low, high);
        angle = crowd ? angle + 0.68 * spread : start + i * 2.4 + spread;
        up = crowd ? Math.min(high, Math.max(low, up + 0.3 * (rise - (low + high) / 2))) : rise;
        const dx = Math.cos(angle), dz = Math.sin(angle);
        const side = Math.sqrt(1 - up * up);
        // Let the smaller scallops push out further, leaving an irregular
        // fringe of little sunlit lobes around each broad shoulder.
        const reach = flank ? pick(0.81, 0.94) : fine ? pick(0.89, 0.99) : pick(0.79, 0.95);
        // Many small folds and the odd large one. Reshape the same draw, and
        // decide whether a fold grows folds of its own from the draw as it
        // was, so the number of draws, and every bank after, is unchanged.
        const lo = fine ? 0.22 : 0.26, hi = fine ? 0.46 : 0.49;
        const drawn = pick(lo, hi);
        const k = lo - 0.06 + (hi - lo + 0.1) * ((drawn - lo) / (hi - lo)) ** 1.7;
        const rx = k * p.rx, ry = k * Math.min(p.ry, Math.max(p.rx, p.rz)), rz = k * p.rz;
        const q = add({
          x: p.x + dx * side * reach * p.rx,
          y: p.y + up * reach * p.ry,
          z: p.z + dz * side * reach * p.rz,
          rx, ry: flank ? 0.60 * rx + 0.35 * ry : ry, rz,
        });
        if (flank && drawn * p.rx > 40) folds(q, 4, 'fine', curlRange(0, Math.PI * 2), curlRange);
        if (!fine && drawn * Math.min(p.rx, p.rz) > 32) folds(q, 3 + Math.floor(rnd() * 3), 'fine');
      }
    };

    // Along the lower edge, sweep a thin fold out of the parent and
    // taper it towards the wind. Keep the tip overlapping its root.
    const skirt = (p: Puff, direction: number) => {
      const t = direction + range(-0.38, 0.38);
      const x = Math.cos(t), z = Math.sin(t);
      const r = p.rx * range(0.33, 0.56);
      const depth = Math.min(r * 0.44, p.ry * range(0.31, 0.42));
      const q = add({
        x: p.x + x * 0.56 * p.rx, z: p.z + z * 0.56 * p.rz,
        y: p.y - range(0.69, 0.82) * p.ry,
        rx: r, rz: r, ry: depth,
      });
      const arc = t + (x * dz > z * dx ? 1 : -1) * range(0.54, 2.1);
      const tip = r * range(0.52, 0.77);
      add({
        x: q.x + r * (0.73 * Math.cos(arc) + 0.23 * dx),
        z: q.z + r * (0.73 * Math.sin(arc) + 0.23 * dz),
        y: q.y + depth * range(-0.32, 0.23),
        rx: tip, rz: tip, ry: depth * range(0.56, 0.9),
      });
    };

    // Keep the core tucked inside the lower billows, even at their thin ends.
    mass(0, 0.14, 0, 0.8, sea ? 0.22 : 0.24, 0.76);
    if (sea && h < long * 0.68) {
      // In the troughs, sweep a low crest across the bank. Offset the
      // overlapping rolls sideways as they taper off into the next bank.
      const skew = range(-0.48, 0.48), peak = range(-0.42, 0.42);
      // Grow from the middle so the ends overlap an existing roll.
      for (const u of [-0.2, 0.2, -0.6, 0.6]) {
        const v = skew * u + range(-0.14, 0.14);
        const rise = range(0.37, 0.48) * (1 - 0.46 * Math.abs(u - peak));
        const roll = mass(u, rise - 0.05, v, range(0.28, 0.46), rise + 0.05, range(0.36, 0.66));
        folds(roll, 5, 'fine');
      }
      continue;
    }
    // A shallow cloud still needs rounded folds across its short axis.
    // Limit their depth on narrow columns and very tall thunderheads.
    const relief = Math.min(245, 0.33 * long, 0.72 * h, 0.42 * Math.max(h, Math.min(a, c))) / h;
    for (let i = 0; i < 8; i++) {
      const t = (i + rnd()) * Math.PI / 4;
      const reach = sea ? 1 : range(0.64, 1.05);
      const p = mass(reach * 0.68 * Math.cos(t), range(0.09, 0.2), reach * 0.64 * Math.sin(t),
        range(0.24, 0.39), range(0.11, 0.22), range(0.22, 0.42));
      const drop = range(0.01, 0.23) * relief;
      if (sea) continue;
      // Keep the rim anchored in the core as its lower edge rolls down.
      p.y = Math.max(floor + 0.08 * h, p.y - drop * h * 0.5);
      p.ry += drop * h * 0.5;
      const turn = rnd() * Math.PI * 2;
      skirt(p, Math.atan2(p.z - cz, p.x - cx));

      // One low shelf beneath the rising head breaks up into a shallower
      // trailing edge. Overlap the centres along the bend of the bank.
      const u = (i % 4 - 1.5) * 0.29 + range(-0.09, 0.09);
      const v = (i < 4 ? -1 : 1) * range(0.04, 0.39);
      const width = range(0.23, 0.39);
      const hang = relief * range(0.66, 0.96) * Math.max(0.12, 0.60 - u + 0.32 * v);
      const mid = 0.14 - 0.5 * hang;
      const roll = mass(u, mid, v, width * 1.08, mid + hang, 1.16 * width);
      skirt(roll, turn);
    }

    // A second, lower shoulder can spill out to either side of the crown.
    // Carry some of each roll's sideways offset into the next to keep
    // the shoulder connected as the longer ones taper to a smaller tip.
    if (!sea) {
      const count = 2 + Math.floor(rnd() * 4), side = range(-0.42, 0.42);
      let u = 0.48, v = side;
      for (let i = 0; i < count; i++) {
        v += 0.5 * (side - v) + range(-0.135, 0.135);
        const tip = count > 2 && i === count - 1;
        const width = range(0.31, 0.51) * (1 - 0.075 * i) * (tip ? 0.8 : 1);
        // Let the line of rolls run out into a thin tail. Keep the
        // footprint and the draws for all subsequent clouds unchanged.
        const rise = range(0.55, 1.1) * width * (1 - 0.54 * i / (count - 1));
        folds(mass(u, rise * range(0.32, 0.78), v, width, rise, width), 8, 'flank');
        u += width * range(0.57, 0.79);
      }
    }
    const peak = range(-0.44, -0.04), across = range(-0.28, 0.28);
    if (streak) {
      // The high banks have several smaller peaks around a low crown.
      folds(mass(peak, 0.39, across, 0.35, 0.45, 0.55), 13);
      for (let i = 0; i < 5; i++) {
        const u = range(-0.36, 0.43), rise = range(0.19, 0.37) * (1 - 0.45 * u);
        const p = mass(u, rise, range(-0.4, 0.4), range(0.26, 0.53), rise, range(0.23, 0.44));
        folds(p, 8, 'fine');
      }
      continue;
    }

    // Broad at the bottom, with a higher head on one side. On a tall cloud
    // the head leans out over the rising column and catches the sun separately.
    const tall = h > long * 0.93;
    const body = mass(peak * 0.7, tall ? 0.32 : 0.39, across, range(0.29, 0.47), tall ? 0.35 : 0.46, range(0.51, 0.69));
    folds(body, sea ? 9 : 15);
    if (tall) {
      // Some banks fork into twin peaks with a saddle catching shade
      // between them. Others carry a single head over a lower shoulder.
      const split = sea && rnd() < 0.45;
      folds(mass(peak, 0.66, across + range(-0.15, 0.15), range(0.32, 0.45), 0.27, range(0.41, 0.62)), 16);
      if (split) {
        folds(mass(peak + 0.53, range(0.54, 0.65), across, range(0.33, 0.4), 0.31, 0.42), 12);
      } else {
        folds(mass(peak + 0.32, 0.44, across * 0.65, range(0.28, 0.4), 0.31, 0.42), 12);
      }
    }

    if (sea && tall) {
      // Carry one long ridge under the forked heads. Its wide flank
      // joins their shadows without filling in the saddle at the top.
      mass(peak * 0.45, 0.48, across * 0.65, 0.75, 0.31, 0.54);
    } else if (!sea) {
      // Build up only one side of the bank. A broad shoulder, a higher
      // overlapping head and a last, smaller turn share the same lean.
      // Use a separate stream so the shelf, updraft clearance and shape
      // of the next bank don't depend on how many turns are visible.
      const plume = random(seed + 4 + (b.seed ?? ci * 7919));
      const lift = Math.min(0.79, 0.54 * long / h) * plume() ** 1.35;
      const turn = 2 * Math.PI * plume();
      const lean = 0.14 + 0.19 * plume();
      const base = tall ? 0.68 : 0.56;
      const radius = 0.36 + 0.09 * plume();
      const steps = 2 + Math.round(2 * lift);
      for (let j = 0; j <= steps; j++) {
        const t = j / steps;
        const r = radius * (1 - 0.4 * t);
        const angle = turn + 0.85 * t;
        const u = peak + lean * t * Math.cos(angle), v = across + lean * t * Math.sin(angle);
        const y = base + (0.18 + lift) * t;
        mass(u, y, v, r, r * (0.77 + 0.41 * lift), r);
      }
    }

    // Staggered shoulders step down into the base. Adjacent banks in the
    // sea already overlap on every side, so they need fewer small folds.
    const n = sea ? 3 : 7;
    const turn = range(0, Math.PI * 2);
    for (let j = 0; j < n; j++) {
      const angle = turn + (j + range(-0.25, 0.25)) * Math.PI * 2 / n;
      const u = Math.cos(angle) * range(0.38, 0.62), v = Math.sin(angle) * range(0.38, 0.66);
      const rise = range(0.15, 0.4) * (1 - 0.45 * Math.abs(peak - u));
      const p = mass(u, rise, v, range(0.25, 0.4), rise * 1.07, range(0.28, 0.49));
      folds(p, sea ? 5 : 9);
    }
    if (!sea && !b.profile) {
      // Draw the shoulders in to leave blue sky between banks. Keep
      // the first, load-bearing roll over the full width of the current.
      // Scale every fold with its parent, after drawing the last curl.
      const span = 0.76 + 0.24 * random(seed + 6 + (b.seed ?? ci * 7919))();
      for (let i = starts[ci] + 1; i < out.length; i++) {
        const p = out[i];
        p.x = cx + (p.x - cx) * span;
        p.z = cz + (p.z - cz) * span;
        p.rx *= span;
        p.rz *= span;
      }
    }
  }
  if (billows) {
    starts.push(out.length);
    for (const [ci, b] of clouds.entries()) {
      if (b.profile || b.shape === 'bed' || b.shape === 'ball') continue;
      const added = addBillows(out.slice(starts[ci], starts[ci + 1]), random(seed + 3 + (b.seed ?? ci * 7919)), b.shape === 'sea');
      for (const p of added) {
        if (b.shape === 'heap') {
          // Raise the small heads from their existing roots. Stop at the
          // shoulders so the largest domes don't swallow the next fold.
          const lift = 0.56 * Math.min(p.ry, 38, Math.max(0, p.y - b.min[1]));
          p.y += lift;
          p.ry += lift;
        }
        out.push(p);
        meta?.cloud.push(ci);
      }
    }
    // The paint on a puff depends on its index. Append the shoulder folds
    // after every bank's billows so the existing brushwork stays put.
    for (const [ci, b] of clouds.entries()) {
      if (b.profile || (b.shape && b.shape !== 'heap')) continue;
      const rolls = out.slice(starts[ci], starts[ci + 1]);
      const rnd = random(seed + 7 + (b.seed ?? ci * 7919));
      for (const p of shoulderFolds(rolls, b.min[1], rnd)) {
        out.push(p);
        meta?.cloud.push(ci);
      }
    }
    // Keep the paint indices of the shoulders, too. Only broad floating
    // heaps have room for another pair of rising heads.
    for (const [ci, b] of clouds.entries()) {
      if (b.profile || (b.shape && b.shape !== 'heap') || b.min[1] < 850 || out[starts[ci]].rx < 128) continue;
      const rolls = out.slice(starts[ci], starts[ci + 1]);
      const rnd = random(seed + 8 + (b.seed ?? ci * 7919));
      for (const p of risingHeads(rolls, b, rnd)) {
        out.push(p);
        meta?.cloud.push(ci);
      }
    }
  }
  return out;
}

// Grow from a substantial upper roll. Leave the highest plumes alone
// so that the gaps between peaks stay open.
function risingHeads(rolls: readonly Puff[], bank: Cloud, rnd: () => number): Puff[] {
  const core = rolls[0], floor = bank.min[1];
  const radius = Math.min(180, 0.46 * core.rx, 2.1 * core.ry);
  let root = core;
  for (const p of rolls) {
    if (p.rx > 0.76 * radius && p.y + 0.4 * p.ry > root.y + 0.4 * root.ry) root = p;
  }
  const room = 1.52 - (root.y + root.ry - floor) / (bank.max[1] - floor);
  if (room < 0.24 || root.y - floor < 1.3 * radius) return [];

  const heads: Puff[] = [];
  const lobe = (parent: Puff, angle: number, offset: number, rise: number, r: number) => {
    const x = parent.x + offset * Math.cos(angle), z = parent.z + offset * Math.sin(angle);
    const y = parent.y + rise;
    // Leave clearance below even when the density field swells the lobe.
    const ry = Math.min(r * (0.96 + 0.30 * rnd()), (y - floor) / 1.2);
    const p = { x, y, z, rx: r, ry, rz: r };
    heads.push(p);
    return p;
  };
  const angle = 2 * Math.PI * rnd();
  const size = radius * (0.82 + 0.19 * rnd());
  const lift = Math.min(1.21, 0.45 + room * (0.96 + 0.72 * rnd()));
  for (let j = 0; j < 2; j++) {
    // A tall head near the centre and a shorter one leaning out to the side.
    const a = angle + j * (2.1 + 1.2 * rnd());
    const foot = lobe(root, a, (j ? 0.84 : 0.25) * root.rx, (j ? 0.1 : 0.36) * root.ry, size * (j ? 0.82 : 1));
    const head = lobe(foot, a + 0.58, foot.rx * (0.15 + 0.25 * rnd()),
      (j ? 0.65 : 1) * lift * foot.ry, foot.rx * (0.70 + 0.22 * rnd()));
    // Turn small folds around the upper half of each roll. A second
    // curl only reads on folds wider than a cell of the cloud field.
    for (const p of [foot, head]) {
      const turn = a + 2 * rnd();
      for (let k = 0; k < 6; k++) {
        const theta = turn + k * 2.4 + rnd() * 0.74;
        const up = 0.03 + 0.9 * rnd(), side = 0.89 * Math.sqrt(1 - up * up);
        const r = Math.max(36, p.rx * (0.43 + 0.26 * rnd()));
        const fold = lobe(p, theta, p.rx * side, up * p.ry, r);
        if (r > 55) lobe(fold, theta + 0.9, r * 0.62, fold.ry * 0.59, r * (0.50 + 0.16 * rnd()));
      }
    }
  }
  return heads;
}

// The high cloud field samples the bank about every 38 m across. Give
// exposed rolls one fold at that scale and a smaller one turning uphill.
function shoulderFolds(rolls: readonly Puff[], floor: number, rnd: () => number): Puff[] {
  const base = rolls[0], folds: Puff[] = [];
  for (const p of rolls) {
    if (p === base || p.y < 850 || p.y < base.y || p.rx < 44 || p.ry < 32) continue;
    const outward = Math.atan2(p.z - base.z, p.x - base.x) + 1.66 * (rnd() - 0.5);
    const radius = Math.min(83, p.rx * 0.41 + 18) * (0.87 + 0.31 * rnd());
    const turn = (rnd() < 0.5 ? -1 : 1) * radius / p.rx;
    const rise = 0.05 + 0.51 * rnd();
    for (let j = 0; j < 2; j++) {
      const angle = outward + turn * j, dx = Math.cos(angle), dz = Math.sin(angle);
      // Bury the centre in the parent so even a thin tip stays attached.
      const up = rise + j * 0.27, side = 0.85 * Math.sqrt(1 - up * up);
      const r = radius * (1 - 0.24 * j), ry = r * (0.72 + 0.34 * rnd());
      const x = p.x + side * p.rx * dx, y = p.y + up * p.ry, z = p.z + side * p.rz * dz;
      if (y - ry < floor) continue;
      // Leave a quiet join where the next roll would hide the fold.
      const tx = x + 0.65 * r * dx, tz = z + 0.65 * r * dz;
      if (rolls.some(q => ((tx - q.x) / q.rx) ** 2 + ((y - q.y) / q.ry) ** 2 + ((tz - q.z) / q.rz) ** 2 < 1)) continue;
      folds.push({ x, y, z, rx: r, ry, rz: r });
    }
  }
  return folds;
}

/** Lobes at least this large (their longest radius, in metres) carry
 * billows. The renderer gives them no broad noise, which would swell them
 * over their billows (cloud.wgsl and BALL_VERT). */
export const BILLOW_PARENT = 90;
/** The billows stand out by at most this fraction of their parent. The
 * rendered lobe already swells by up to a fifth of its radius, and a smaller
 * crown would sink into it. */
const BILLOW_REACH = 0.3;

/** A billow at least this large grows a few small heads of its own. */
const BILLOW_CHILD = 32;

/**
 * How hard each part of a bank is boiling, from 0 to 1: a smooth field a few
 * hundred metres across, so whole stretches crowd with heads and others stay
 * bare rather than every lobe getting its share.
 */
function boiling(rnd: () => number) {
  const waves = Array.from({ length: 4 }, () => {
    const theta = rnd() * Math.PI * 2, tilt = (rnd() - 0.5) * 0.8;
    const k = (Math.PI * 2) / (220 + 520 * rnd());
    return [Math.cos(theta) * Math.cos(tilt) * k, Math.sin(tilt) * k, Math.sin(theta) * Math.cos(tilt) * k, rnd() * Math.PI * 2];
  });
  return (x: number, y: number, z: number) => {
    let sum = 0;
    for (const [kx, ky, kz, phase] of waves) sum += Math.sin(kx * x + ky * y + kz * z + phase);
    // Much of the bank is calm; the rest ramps up to a full boil.
    const t = Math.min(1, Math.max(0, (sum / 4 + 0.15) / 0.6));
    return t * t * (3 - 2 * t);
  };
}

/**
 * Up close a broad lobe reads as one smooth dome. Cover its top and sides
 * with smaller billows. Real heads come in all sizes, so most are small and
 * a few are large. They crowd and pile onto each other where the bank is
 * boiling and thin out over calm stretches (boiling). Rejecting any whose crown
 * is buried in a neighbour keeps calm stretches sparse; a boiling stretch
 * lets crowns sink partway into each other, so heads clump instead of
 * spacing out evenly. The larger billows grow small heads too.
 */
function addBillows(bank: readonly Puff[], rnd: () => number, sea: boolean): Puff[] {
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const boil = boiling(rnd);
  const all = [...bank], added: Puff[] = [];
  // A crown deeper than `depth` of the way into another puff is hidden.
  const buried = (x: number, y: number, z: number, parent: Puff, depth: number) => all.some(q => {
    if (q === parent) return false;
    const dx = (x - q.x) / q.rx, dy = (y - q.y) / q.ry, dz = (z - q.z) / q.rz;
    return dx * dx + dy * dy + dz * dz < (1 - depth) ** 2;
  });
  const grow = (p: Puff, depth: number) => {
    // Keep the full parent volume for fog and shadow. Taper small
    // billows into the mist between sea level and the flight floor.
    const exposed = sea ? Math.min(1, (p.y + p.ry - BOTTOM) / -BOTTOM) : 1;
    if (exposed <= 0) return;
    const size = Math.cbrt(p.rx * p.ry * p.rz);
    const longest = Math.max(p.rx, p.ry, p.rz);
    if (depth === 0 ? longest < BILLOW_PARENT : depth > 1 || longest < BILLOW_CHILD) return;
    // Boiling stretches crowd with heads; calm ones carry fewer, but enough
    // that no broad lobe is left a bare dome.
    const heat = boil(p.x, p.y, p.z);
    const tries = Math.round((depth === 0 ? 9 + 30 * heat ** 1.5 : 2 + 6 * heat) * range(0.7, 1.3) * exposed);
    // Bunch the heads around a few spots on the lobe.
    const spots = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => [rnd() * Math.PI * 2, range(0.15, 1)]);
    for (let i = 0; i < tries; i++) {
      let angle: number, up: number;
      if (rnd() < 0.82) {
        const [a, u] = spots[Math.floor(rnd() * spots.length)];
        angle = a + range(-0.65, 0.65);
        up = Math.min(1, Math.max(-0.3, u + range(-0.32, 0.32)));
      } else {
        angle = rnd() * Math.PI * 2;
        // Mostly the crown and shoulders, sometimes down past the widest point.
        up = 1 - 1.3 * rnd() ** 0.8;
      }
      const side = Math.sqrt(Math.max(0, 1 - up * up));
      const dx = Math.cos(angle) * side, dz = Math.sin(angle) * side;
      // The surface point and its outward normal.
      const sx = p.x + dx * p.rx, sy = p.y + up * p.ry, sz = p.z + dz * p.rz;
      let nx = dx / p.rx, ny = up / p.ry, nz = dz / p.rz;
      const nl = Math.hypot(nx, ny, nz);
      nx /= nl; ny /= nl; nz /= nl;
      // Many small heads and a few large ones. A boiling stretch breaks into
      // smaller heads; a calm one carries the odd large swell.
      const here = boil(sx, sy, sz);
      const r = size * (depth === 0 ? 0.1 + 0.34 * rnd() ** (1.4 + 2 * here) : 0.16 + 0.22 * rnd() ** 1.6);
      const out = Math.min(range(0.35, 1) * r, BILLOW_REACH * size);
      const x = sx + nx * (out - r), y = sy + ny * (out - r), z = sz + nz * (out - r);
      if (buried(sx + nx * out, sy + ny * out, sz + nz * out, p, 0.4 * here)) continue;
      // Some heads tower, others are flattened against their neighbours.
      const q = { x, y, z, rx: r * range(0.85, 1.15), ry: r * range(0.65, 1.05), rz: r * range(0.85, 1.15) };
      all.push(q);
      added.push(q);
      grow(q, depth + 1);
    }
  };
  for (const p of bank) grow(p, 0);
  return added;
}

/** Height range in metres above the banks' base, encoded in a single byte. */
export const SEA_RELIEF = 480;

/** Project just the low banks from above. A puff straddling a tile edge also paints the opposite edge. */
export function bakeSea(clouds: readonly Cloud[], puffs: readonly Puff[], meta: PuffMeta, size: number) {
  if (!clouds.some(c => c.shape === 'sea')) return null;
  const data = new Uint8Array(size * size);
  const scale = size / SEA_SIZE;
  for (let i = 0; i < puffs.length; i++) {
    if (clouds[meta.cloud[i]].shape !== 'sea') continue;
    const p = puffs[i], rx = p.rx * scale, rz = p.rz * scale;
    const cx = p.x * scale + (size - 1) / 2, cz = p.z * scale + (size - 1) / 2;
    for (let z = Math.ceil(cz - rz); z <= cz + rz; z++) {
      const row = ((z + size) % size) * size;
      const h = 1 - ((z - cz) / rz) ** 2;
      for (let x = Math.ceil(cx - rx); x <= cx + rx; x++) {
        const y2 = h - ((x - cx) / rx) ** 2;
        if (y2 <= 0) continue;
        const top = p.y + p.ry * Math.sqrt(y2) - SEA_BASE;
        const at = row + (x + size) % size;
        data[at] = Math.max(data[at], Math.min(255, Math.round(top * 255 / SEA_RELIEF)));
      }
    }
  }
  return data;
}

/** How much the union's smoothed where puffs meet (in the field's units, of 255). */
const SMOOTH = 18;

/** The baked field: a 3D texture's data (y fastest, then x, then z), its size, and the box it covers. */
export interface PuffField { data: Uint8Array; nx: number; ny: number; nz: number; min: [number, number, number]; max: [number, number, number]; band: number }

/**
 * The puffs baked into a distance field at about `voxel` metres: 0.5 on the surface of their union, falling to 0
 * outside it and rising to 1 inside it over `band` metres either way.
 */
export function bakePuffs(puffs: readonly Puff[], voxel = 22, maxDims: [number, number, number] = [480, 224, 480]): PuffField {
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of puffs) {
    min[0] = Math.min(min[0], p.x - p.rx); max[0] = Math.max(max[0], p.x + p.rx);
    min[1] = Math.min(min[1], p.y - p.ry); max[1] = Math.max(max[1], p.y + p.ry);
    min[2] = Math.min(min[2], p.z - p.rz); max[2] = Math.max(max[2], p.z + p.rz);
  }
  const pad = voxel * 4;
  for (let i = 0; i < 3; i++) { min[i] -= pad; max[i] += pad; }
  const nx = Math.min(maxDims[0], Math.ceil((max[0] - min[0]) / voxel));
  const ny = Math.min(maxDims[1], Math.ceil((max[1] - min[1]) / voxel));
  const nz = Math.min(maxDims[2], Math.ceil((max[2] - min[2]) / voxel));
  const vx = (max[0] - min[0]) / nx, vy = (max[1] - min[1]) / ny, vz = (max[2] - min[2]) / nz;
  // The lighting probes have fixed distances in metres. Keep their
  // density transition at two nominal voxels even when the wider map
  // hits the texture limit. Allow at least one actual voxel for filtering.
  const band = Math.max(2 * voxel, vx, vy, vz);
  const data = new Uint8Array(nx * ny * nz);
  const k255 = 255 / (2 * band);
  for (const p of puffs) {
    const ex = p.rx + band, ey = p.ry + band, ez = p.rz + band, rm = Math.min(p.rx, p.ry, p.rz);
    const i0 = Math.max(0, Math.floor((p.x - ex - min[0]) / vx - 0.5)), i1 = Math.min(nx - 1, Math.ceil((p.x + ex - min[0]) / vx - 0.5));
    const k0 = Math.max(0, Math.floor((p.z - ez - min[2]) / vz - 0.5)), k1 = Math.min(nz - 1, Math.ceil((p.z + ez - min[2]) / vz - 0.5));
    const j0 = Math.max(0, Math.floor((p.y - ey - min[1]) / vy - 0.5)), j1 = Math.min(ny - 1, Math.ceil((p.y + ey - min[1]) / vy - 0.5));
    if (j1 < j0) continue;
    for (let k = k0; k <= k1; k++) {
      const z = min[2] + (k + 0.5) * vz, qz = (z - p.z) / p.rz;
      for (let i = i0; i <= i1; i++) {
        const x = min[0] + (i + 0.5) * vx, qx = (x - p.x) / p.rx;
        const h2 = qx * qx + qz * qz;
        // (Columns wholly outside its band: nothing.)
        if (h2 > (1 + band / rm) * (1 + band / rm)) continue;
        const col = (k * nx + i) * ny;
        for (let j = j0; j <= j1; j++) {
          const y = min[1] + (j + 0.5) * vy, qy = (y - p.y) / p.ry;
          // Approximate signed distance near the ellipsoid's surface.
          const sd = (Math.sqrt(h2 + qy * qy) - 1) * rm;
          const v = 127.5 - sd * k255;
          if (v <= 0) continue;
          // (A smooth union, a little: the creases where lobes meet softened, not gone, as the blend's are.)
          const o = col + j, old = data[o], nv = v >= 255 ? 255 : v;
          const hh = Math.max(0, Math.min(1, 0.5 + (nv - old) / (2 * SMOOTH)));
          const u = old + (nv - old) * hh + SMOOTH * hh * (1 - hh);
          if (u > old) data[o] = u >= 255 ? 255 : u | 0;
        }
      }
    }
  }
  return { data, nx, ny, nz, min, max, band };
}
