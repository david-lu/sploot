import { COV_SCALE, elongationRanks, elongations, halfToFloat, packCovariance } from './pack';
import type { BrushCondition, BrushRule, ColorChannel, SplatData } from './types';

/** At most this many rules (each has its own brush tip). */
export const MAX_RULES = 8;
/** At most this many `or` groups across all rules. */
export const MAX_RULE_GROUPS = 16;

type Test = Exclude<BrushCondition, { on: 'group' }>;

/**
 * Distribute AND over OR to keep the shader's first-match list of boxes.
 * For example (a OR b) AND c becomes [a, c] OR [b, c]. Stop one past the
 * limit so the editor can reject overflow without exponential expansion.
 */
export function conditionGroups({ when = [] }: Pick<BrushRule, 'when'>): Test[][] {
  const groups: Test[][] = [];
  let term: Test[][] = [[]];
  for (const [i, c] of when.entries()) {
    if (c.or && i > 0) {
      groups.push(...term);
      if (groups.length > MAX_RULE_GROUPS) return groups;
      term = [[]];
    }
    if (c.on !== 'group') {
      for (const row of term) row.push(c);
      continue;
    }
    const choices = conditionGroups(c);
    const product: Test[][] = [];
    outer: for (const row of term) for (const choice of choices) {
      product.push([...row, ...choice]);
      if (groups.length + product.length > MAX_RULE_GROUPS) break outer;
    }
    term = product;
  }
  return [...groups, ...term];
}

/** Whether a rule needs the view to count its matches. */
export function screenRule({ when = [] }: Pick<BrushRule, 'when'>): boolean {
  return when.some(c => c.on === 'group' ? screenRule(c) : c.on === 'screenAngle' || c.on === 'screenSize');
}

/** What conditions test, in the order the shader packs them (two per vec4). */
export const QUANTITIES = ['ratio', 'opacity', 'rank', 'hue', 'saturation', 'brightness', 'lightness', 'random', 'screenAngle', 'screenSize'] as const;
/** Bounds that mean "no condition". Hue's are far out of range, so any condition on it shows. */
const OPEN: Record<(typeof QUANTITIES)[number], [number, number]> = {
  ratio: [-1, 1e9], opacity: [-1, 1e9], rank: [-1, 1e9], hue: [-1e9, 1e9], saturation: [-1, 1e9], brightness: [-1, 1e9], lightness: [-1, 1e9],
  random: [-1, 1e9], screenAngle: [-1, 1e9], screenSize: [-1, 1e9],
};

/** One `or` group as open intervals on each quantity. */
export type RuleBox = { rule: number } & Record<(typeof QUANTITIES)[number], [number, number]>;

/** A colour's hue in degrees (-1 for greys), saturation and brightness (HSV), and lightness (luma), from 0-1 RGB. */
export function colorQuantities(r: number, g: number, b: number) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hue = -1;
  if (d > 1 / 255) {
    hue = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue *= 60;
  }
  return { hue, saturation: mx > 0 ? d / mx : 0, brightness: mx, lightness: 0.2126 * r + 0.7152 * g + 0.0722 * b };
}

/** Whether a hue is in a hue interval: none set holds for any, a wrapped one (low > high) goes past red, greys are in none. */
export function hueInside(h: number, [lo, hi]: [number, number]) {
  if (lo < -1e8 && hi > 1e8) return true;
  if (h < 0) return false;
  return lo <= hi ? h > lo && h < hi : h > lo || h < hi;
}

export const COLOR_CHANNELS: ColorChannel[] = ['hue', 'saturation', 'brightness', 'lightness', 'opacity'];
const EPS = 1e-4;

/** Every rule's `or` groups, in order (at most MAX_RULE_GROUPS). */
export function ruleBoxes(rules: BrushRule[], limit = MAX_RULE_GROUPS): RuleBox[] {
  const boxes: RuleBox[] = [];
  rules.forEach((r, k) => {
    if (r.off || boxes.length >= limit) return;
    for (const g of conditionGroups(r)) {
      const box = { rule: k, ...Object.fromEntries(QUANTITIES.map((q) => [q, [...OPEN[q]]])) } as RuleBox;
      let hues: [number, number][] = [box.hue];
      for (const c of g) {
        if (c.on === 'color') {
          for (const ch of COLOR_CHANNELS) {
            const r = c[ch];
            if (!r || r.off || !Number.isFinite(r.min) || !Number.isFinite(r.max)) continue;
            // Ends included (the shader's tests are strict).
            const lo = r.min - EPS, hi = r.max + EPS;
            if (ch !== 'hue') box[ch] = [Math.max(box[ch][0], lo), Math.min(box[ch][1], hi)];
            else if (hues[0] === box.hue) hues = [[lo, hi]];
            else {
              // Two wrapped hue tests can intersect in disjoint arcs.
              const parts = ([a, b]: [number, number]) => a <= b ? [[a, b]] : [[-1, b], [a, 361]];
              const arcs: [number, number][] = [];
              for (const [a, b] of hues.flatMap(parts)) for (const [x, y] of parts([lo, hi])) {
                if (a < y && x < b) arcs.push([Math.max(a, x), Math.min(b, y)]);
              }
              hues = arcs;
            }
          }
          continue;
        }
        if (!Number.isFinite(c.value)) continue;
        const iv = box[c.on];
        if (!iv) continue;
        if (c.op === '>') iv[0] = Math.max(iv[0], c.value);
        else iv[1] = Math.min(iv[1], c.value);
      }
      for (const hue of hues) {
        boxes.push(hue === box.hue ? box : { ...box, hue });
        if (boxes.length >= limit) return;
      }
    }
  });
  return boxes;
}

// Match rnd(i, 60u) in projectFrag. One draw per original splat, shared
// by all comparisons, independent of depth order and animation.
function hash(x: number) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return x ^ (x >>> 16);
}
const RANDOM_SEED = hash(Math.imul(60, 0x9e3779b9) + 0x85ebca6b);

export type RuleData = Pick<SplatData, 'count' | 'scales' | 'colors' | 'elongationRank'> &
  Partial<Pick<SplatData, 'positions' | 'rotations'>>;

/** The camera and viewport for screen conditions. Dimensions in CSS pixels. */
export interface RuleView {
  view: Float32Array;
  proj: Float32Array;
  width: number;
  height: number;
}

// The same projected covariance as projectFrag, only for centres in the
// viewport. Reuse the scratch space across the whole scene.
function screenProjector({ positions, rotations, scales }: RuleData, camera?: RuleView) {
  if (!camera || !positions || !rotations) throw new Error('sploot: screen rules need positions, rotations and a RuleView');
  const { view: v, proj: p, width, height } = camera;
  const fx = p[0] * width / 2, fy = p[5] * height / 2;
  const packed = new Uint32Array(3), shape = { rotations, scales };
  const out = { screenAngle: 0, screenSize: 0 };
  return (i: number) => {
    const x = positions[3*i], y = positions[3*i+1], z = positions[3*i+2];
    const depth = -(v[2]*x + v[6]*y + v[10]*z + v[14]);
    if (depth <= 0 || Math.abs(p[14] - p[10]*depth) > depth) return null;
    const u = (v[0]*x + v[4]*y + v[8]*z + v[12]) / depth;
    const w = (v[1]*x + v[5]*y + v[9]*z + v[13]) / depth;
    if (Math.abs(p[0]*u) > 1 || Math.abs(p[5]*w) > 1) return null;

    packCovariance(shape, i, packed, 0);
    const xx = halfToFloat(packed[0] & 65535), xy = halfToFloat(packed[0] >>> 16);
    const xz = halfToFloat(packed[1] & 65535), yy = halfToFloat(packed[1] >>> 16);
    const yz = halfToFloat(packed[2] & 65535), zz = halfToFloat(packed[2] >>> 16);
    // Rows of J * view, then the three distinct entries of T * covariance * Tᵀ.
    const ax = v[0] + u*v[2], ay = v[4] + u*v[6], az = v[8] + u*v[10];
    const bx = v[1] + w*v[2], by = v[5] + w*v[6], bz = v[9] + w*v[10];
    const tx = ax*xx + ay*xy + az*xz, ty = ax*xy + ay*yy + az*yz, tz = ax*xz + ay*yz + az*zz;
    const a = fx*fx * (tx*ax + ty*ay + tz*az);
    const b = fx*fy * (tx*bx + ty*by + tz*bz);
    const d = fy*fy * (bx*(bx*xx + by*xy + bz*xz) + by*(bx*xy + by*yy + bz*yz) + bz*(bx*xz + by*yz + bz*zz));
    const l1 = (a + d + Math.hypot(a - d, 2*b)) / 2;
    const angle = b === 0 ? (a >= d ? 0 : 90) : Math.atan2(2*b, a-d) * 90 / Math.PI;
    out.screenAngle = angle < 0 ? angle + 180 : angle;
    out.screenSize = 4 * Math.sqrt(Math.max(l1, 0) / COV_SCALE) / depth;
    return out;
  };
}

const elongCache = new WeakMap<RuleData, { elong: Float32Array; rank?: Float32Array }>();

/**
 * The share of splats each rule paints (rules earlier in the list take
 * theirs first), then the share left for the default brush. With screen
 * rules supply a camera and full splat data. Counts then use centres in view.
 */
export function ruleShares(data: RuleData, rules: BrushRule[], camera?: RuleView): number[] {
  if (!data.count || rules.every(r => r.off)) return [...rules.map(() => 0), data.count ? 1 : 0];
  const boxes = ruleBoxes(rules);
  const uses = (q: (typeof QUANTITIES)[number]) => boxes.some(b => b[q][0] !== OPEN[q][0] || b[q][1] !== OPEN[q][1]);
  // Colour and opacity rules need no shape pass. A supplied rank also
  // suffices on its own when no condition tests the actual axis ratio.
  const needsRank = uses('rank');
  let ranks = data.elongationRank && data.elongationRank.length >= data.count ? data.elongationRank : undefined;
  let elong: Float32Array | undefined;
  if (uses('ratio') || (needsRank && !ranks)) {
    let cached = elongCache.get(data);
    if (!cached) {
      cached = { elong: elongations(data) };
      elongCache.set(data, cached);
    }
    elong = cached.elong;
    if (needsRank && !ranks) ranks = cached.rank ??= elongationRanks(data, elong);
  }
  const counts = new Float64Array(rules.length + 1);
  const n = data.count;
  const inside = (v: number, iv: [number, number]) => v > iv[0] && v < iv[1];
  const colour = uses('hue') || uses('saturation') || uses('brightness') || uses('lightness');
  const random = uses('random');
  const project = rules.some(r => !r.off && screenRule(r)) ? screenProjector(data, camera) : null;
  let total = 0;
  const c = data.colors;
  for (let i = 0; i < n; i++) {
    const screen = project?.(i);
    if (screen === null) continue;
    total++;
    const draw = random ? (hash(i ^ RANDOM_SEED) & 0xffffff) / 16777216 : 0;
    const ratio = elong ? elong[i] : 0, rank = ranks ? ranks[i] : 0, opacity = c[i * 4 + 3] / 255;
    const q = colour ? colorQuantities(c[i * 4] / 255, c[i * 4 + 1] / 255, c[i * 4 + 2] / 255) : null;
    let k = rules.length;
    for (const b of boxes) {
      if (inside(ratio, b.ratio) && inside(opacity, b.opacity) && inside(rank, b.rank) &&
          (!random || inside(draw, b.random)) &&
          (!screen || (inside(screen.screenAngle, b.screenAngle) && inside(screen.screenSize, b.screenSize))) &&
          (!q || (hueInside(q.hue, b.hue) && inside(q.saturation, b.saturation) && inside(q.brightness, b.brightness) && inside(q.lightness, b.lightness)))) {
        k = b.rule;
        break;
      }
    }
    counts[k]++;
  }
  return Array.from(counts, (c) => c / Math.max(total, 1));
}
