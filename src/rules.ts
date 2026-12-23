import { elongationRanks, elongations } from './pack';
import type { BrushCondition, BrushRule, ColorChannel, SplatData } from './types';

/** At most this many rules (each has its own brush tip). */
export const MAX_RULES = 8;
/** At most this many `or` groups across all rules. */
export const MAX_RULE_GROUPS = 16;

/** A rule's conditions split into its `or` groups (each a list to `and`). */
export function conditionGroups(r: BrushRule): BrushCondition[][] {
  const groups: BrushCondition[][] = [[]];
  (r.when ?? []).forEach((c, i) => {
    if (c.or && i > 0) groups.push([]);
    groups[groups.length - 1].push(c);
  });
  return groups;
}

/** What conditions test, in the order the shader packs them (two per vec4). */
export const QUANTITIES = ['ratio', 'opacity', 'rank', 'hue', 'saturation', 'brightness', 'lightness'] as const;
/** Bounds that mean "no condition". Hue's are far out of range, so any condition on it shows. */
const OPEN: Record<(typeof QUANTITIES)[number], [number, number]> = {
  ratio: [-1, 1e9], opacity: [-1, 1e9], rank: [-1, 1e9], hue: [-1e9, 1e9], saturation: [-1, 1e9], brightness: [-1, 1e9], lightness: [-1, 1e9],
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
export function ruleBoxes(rules: BrushRule[]): RuleBox[] {
  const boxes: RuleBox[] = [];
  rules.forEach((r, k) => {
    if (r.off) return;
    for (const g of conditionGroups(r)) {
      const box = { rule: k, ...Object.fromEntries(QUANTITIES.map((q) => [q, [...OPEN[q]]])) } as RuleBox;
      for (const c of g) {
        if (c.on === 'color') {
          for (const ch of COLOR_CHANNELS) {
            const r = c[ch];
            if (!r || r.off || !Number.isFinite(r.min) || !Number.isFinite(r.max)) continue;
            // Ends included (the shader's tests are strict).
            if (ch === 'hue') box.hue = [r.min - EPS, r.max + EPS];
            else box[ch] = [Math.max(box[ch][0], r.min - EPS), Math.min(box[ch][1], r.max + EPS)];
          }
          continue;
        }
        if (!Number.isFinite(c.value)) continue;
        const iv = box[c.on];
        if (!iv) continue;
        if (c.op === '>') iv[0] = Math.max(iv[0], c.value);
        else iv[1] = Math.min(iv[1], c.value);
      }
      if (boxes.length < MAX_RULE_GROUPS) boxes.push(box);
    }
  });
  return boxes;
}

export type RuleData = Pick<SplatData, 'count' | 'scales' | 'colors' | 'elongationRank'>;
const elongCache = new WeakMap<RuleData, { elong: Float32Array; rank?: Float32Array }>();

/**
 * The share of splats each rule paints (rules earlier in the list take
 * theirs first), then the share left for the default brush.
 */
export function ruleShares(data: RuleData, rules: BrushRule[]): number[] {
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
  const colour = QUANTITIES.slice(3).some(uses);
  const c = data.colors;
  for (let i = 0; i < n; i++) {
    const ratio = elong ? elong[i] : 0, rank = ranks ? ranks[i] : 0, opacity = c[i * 4 + 3] / 255;
    const q = colour ? colorQuantities(c[i * 4] / 255, c[i * 4 + 1] / 255, c[i * 4 + 2] / 255) : null;
    let k = rules.length;
    for (const b of boxes) {
      if (inside(ratio, b.ratio) && inside(opacity, b.opacity) && inside(rank, b.rank) &&
          (!q || (hueInside(q.hue, b.hue) && inside(q.saturation, b.saturation) && inside(q.brightness, b.brightness) && inside(q.lightness, b.lightness)))) {
        k = b.rule;
        break;
      }
    }
    counts[k]++;
  }
  return Array.from(counts, (c) => c / Math.max(n, 1));
}
