import { elongationRanks, elongations } from './pack';
import type { BrushCondition, BrushRule, SplatData } from './types';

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

/** One `or` group as open intervals on each quantity. */
export interface RuleBox {
  /** Index of its rule. */
  rule: number;
  ratio: [number, number];
  opacity: [number, number];
  rank: [number, number];
}

/** Every rule's `or` groups, in order (at most MAX_RULE_GROUPS). */
export function ruleBoxes(rules: BrushRule[]): RuleBox[] {
  const boxes: RuleBox[] = [];
  rules.forEach((r, k) => {
    for (const g of conditionGroups(r)) {
      const box: RuleBox = { rule: k, ratio: [-1, 1e9], opacity: [-1, 1e9], rank: [-1, 1e9] };
      for (const c of g) {
        if (!Number.isFinite(c.value)) continue;
        const iv = box[c.on];
        if (c.op === '>') iv[0] = Math.max(iv[0], c.value);
        else iv[1] = Math.min(iv[1], c.value);
      }
      if (boxes.length < MAX_RULE_GROUPS) boxes.push(box);
    }
  });
  return boxes;
}

const elongCache = new WeakMap<SplatData, { elong: Float32Array; rank: Float32Array }>();

/**
 * The share of splats each rule paints (rules earlier in the list take
 * theirs first), then the share left for the default brush.
 */
export function ruleShares(data: SplatData, rules: BrushRule[]): number[] {
  let e = elongCache.get(data);
  if (!e) {
    const elong = elongations(data);
    const rank = data.elongationRank && data.elongationRank.length >= data.count ? data.elongationRank : elongationRanks(data, elong);
    e = { elong, rank };
    elongCache.set(data, e);
  }
  const boxes = ruleBoxes(rules);
  const counts = new Float64Array(rules.length + 1);
  const n = data.count;
  const inside = (v: number, iv: [number, number]) => v > iv[0] && v < iv[1];
  for (let i = 0; i < n; i++) {
    const ratio = e.elong[i], rank = e.rank[i], opacity = data.colors[i * 4 + 3] / 255;
    let k = rules.length;
    for (const b of boxes) {
      if (inside(ratio, b.ratio) && inside(opacity, b.opacity) && inside(rank, b.rank)) { k = b.rule; break; }
    }
    counts[k]++;
  }
  return Array.from(counts, (c) => c / Math.max(n, 1));
}
