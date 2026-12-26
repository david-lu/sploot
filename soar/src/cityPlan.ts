/**
 * soar: a district of the ruined city laid out on purpose, as the blocks and cutters of a ruin map (ruinMap.ts).
 *
 * The plan, not a scatter:
 *  - An avenue runs down the middle (along z), a canyon to fly down. Cross streets cut it at a regular pitch, and
 *    beyond the first row of city blocks a back street runs alongside it.
 *  - Each city block between the streets is built one of a few ways: a podium filling the block with towers stood
 *    on it; separate towers with slots to fly through between them; a long slab along the avenue with a low wing
 *    behind; or a perimeter block round a court with one tower at its corner. Every one keeps the street line: its
 *    fronts are in line with the others'.
 *  - Each city block has one tall tower, at its corner nearest the head; the rest of it is lower, stepping up to it.
 *    So the skyline has peaks on a rhythm, not an even carpet.
 *  - The heights rise up the avenue to a landmark that closes its head, square on its axis, the tallest thing in the
 *    district; the front rows on the avenue are taller than the back ones. So from the landmark the roofs step down
 *    the avenue to a low plaza at its foot: a glide path.
 *  - A lintel spans the avenue between two front towers facing each other: a gate to fly under. A tall tower now
 *    and then has a waist, its top as broad as its foot over a middle set back.
 *  - Towers step back as they rise, most on the side they face the avenue from, so the canyon opens as it climbs and
 *    each step is a ledge looking down it. Two gate towers, one the mirror of the other, stand either side of the
 *    avenue at its foot.
 *  - The damage tells something: straight paths torn through the district, each descending across the avenue, a
 *    chunk out of everything it passed through, the tallest tower near each broken off; a bite out of the
 *    landmark's top; a quarter of the tall tops with a corner gone; gouges out of the faces along the avenue.
 *
 * Everything is snapped: plans to 2 m, heights to storeys (4 m).
 */
import { rng, type RuinBox, type RuinPrism, type Style } from './ruins';

export interface DistrictOptions {
  /** City blocks down the avenue, each side (default 3). */
  blocks?: number;
  /** Rows of city blocks each side of the avenue (1 or 2; default 1). */
  rows?: number;
}

/** What a district's made of: the blocks and the cutters, and (to check it by) its parts. */
export interface District {
  blocks: RuinBox[];
  cuts: RuinPrism[];
  /** The avenue's half width, the z its foot and head are at, and the landmark's top. */
  avenue: { half: number; foot: number; head: number };
  landmark: { top: number };
  /** The blocks that span: held up at their two ends, nothing under them (a lintel across the avenue). */
  spans: RuinBox[];
  /** Each city block: its rectangle, how it's built, and the tops of its blocks. */
  lots: { x0: number; x1: number; z0: number; z1: number; kind: string; side: number; row: number }[];
}

/** The district's dimensions (m). */
export const DISTRICT = {
  /** Between the avenue's two street walls. */
  avenue: 56,
  /** A cross street, and the back street. */
  street: 28,
  /** A city block's depth along the avenue (the pitch less a street) and its width across it. */
  depth: [84, 112] as [number, number],
  width: [76, 92] as [number, number],
  /** The landmark's top, and the street towers' tops at the foot of the avenue and at its head. */
  landmark: [400, 460] as [number, number],
  foot: 100,
  head: 300,
  /** The back rows' share of the front rows' heights. */
  back: 0.7,
};

type Rect = { x0: number; x1: number; z0: number; z1: number };
const s2 = (v: number) => Math.round(v / 2) * 2;
/** (For a size that's halved: so its halves are on the 2 m grid too.) */
const s4 = (v: number) => Math.round(v / 4) * 4;
const q4 = (v: number) => Math.round(v / 4) * 4;
const box = (r: Rect, y0: number, y1: number, style?: Style): RuinBox => ({ min: [r.x0, y0, r.z0], max: [r.x1, y1, r.z1], ...(style ? { style } : {}) });
const inset = (r: Rect, x0: number, x1: number, z0: number, z1: number): Rect => ({ x0: r.x0 + x0, x1: r.x1 - x1, z0: r.z0 + z0, z1: r.z1 - z1 });
const mirror = (b: RuinBox): RuinBox => ({ ...b, min: [-b.max[0], b.min[1], b.min[2]], max: [-b.min[0], b.max[1], b.max[2]] });

/** A district from a seed: the same seed, the same district. */
export function planDistrict(seed: number, o: DistrictOptions = {}): District {
  const rnd = rng(seed * 7919 + 101);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const D = DISTRICT, n = Math.max(1, Math.round(o.blocks ?? 3)), rows = o.rows === 2 ? 2 : 1;
  const half = D.avenue / 2, depth = s2(range(...D.depth)), width = s2(range(...D.width)), pitch = depth + D.street;
  // Down the avenue: the city blocks from its foot (-z) to its head (+z), the plaza before them, the landmark after.
  const length = n * pitch - D.street, z0 = s2(-length / 2);
  const foot = z0 - D.street, head = z0 + length + D.street;
  const blocks: RuinBox[] = [], lots: District['lots'] = [];
  // The front rows lean one way, the back rows and the podiums the other: a district has a character, not a mix.
  const lean: Style = rnd() < 0.5 ? 'scifi' : 'brutalist', other: Style = lean === 'scifi' ? 'brutalist' : 'scifi';
  const top = q4(range(...D.landmark));
  /** A street tower's top here: rising up the avenue, lower off it, a little different lot to lot. */
  const height = (z: number, row: number, k = 1) => {
    const t = Math.min(1, Math.max(0, (z - z0) / length));
    return q4((D.foot + (D.head - D.foot) * t ** 1.2) * (row ? D.back : 1) * k * range(0.9, 1.1));
  };

  /**
   * A tower on a footprint, from y0 to its top: one block, or two or three stepping back as it rises. `toward`: which
   * way the avenue is (-1: -x, 1: +x, 0: it's on the axis, so it steps back evenly all round). Each step takes most
   * off the side facing the avenue and a little off the two sides along the street; its back stays flush.
   */
  const tower = (r: Rect, y0: number, y1: number, style: Style, toward: number) => {
    const out: RuinBox[] = [], tall = y1 - y0;
    const steps = tall > 170 ? [0.58, 0.82, 1] : tall > 90 ? [0.7, 1] : [1];
    // (A tall one now and then has a waist: its middle set back, its top out again as broad as its foot, hanging
    // out over the street side of the waist.)
    const waist = steps.length === 3 && toward !== 0 && rnd() < 0.3;
    let at = r, y = y0;
    steps.forEach((f, i) => {
      const yt = i === steps.length - 1 ? y1 : q4(y0 + tall * f);
      if (waist && i === 2) at = inset(r, 2, 2, 2, 2);
      out.push(box(at, y, yt, style));
      y = yt;
      const w = at.x1 - at.x0, d = at.z1 - at.z0, front = s4(Math.max(8, w * 0.16)), side = s2(Math.max(2, d * 0.08));
      const next = toward === 0 ? inset(at, front / 2 + 2, front / 2 + 2, side + 2, side + 2)
        : inset(at, toward < 0 ? front : 0, toward > 0 ? front : 0, side, side);
      if (next.x1 - next.x0 < 18 || next.z1 - next.z0 < 18) steps.length = i + 1;
      at = next;
    });
    return out;
  };

  /** One city block: its rectangle, which side of the avenue, which row out from it, and where along it. */
  const cityBlock = (r: Rect, side: number, row: number, kind: string) => {
    const toward = -side, front = (b: number) => (side < 0 ? inset(r, 0, b, 0, 0) : inset(r, b, 0, 0, 0));
    const zm = (r.z0 + r.z1) / 2, style = row ? other : lean;
    const along = r.z1 - r.z0, splits = along > 100 ? 3 : 2;
    /** The block cut into lots along the avenue, each with a gap between: a slot to fly through. */
    const lotsOf = (rr: Rect, count: number, gap: number) => Array.from({ length: count }, (_, i): Rect => {
      const each = (rr.z1 - rr.z0 - gap * (count - 1)) / count;
      return { ...rr, z0: s2(rr.z0 + i * (each + gap)), z1: s2(rr.z0 + i * (each + gap) + each) };
    });
    switch (kind) {
      case 'podium': {
        // A podium filling the block, the street line at its edges; towers on it, set back from its edges.
        const p = q4(range(28, 52));
        blocks.push(box(r, 0, p, 'brutalist'));
        const on = inset(r, side < 0 ? 6 : 8, side < 0 ? 8 : 6, 6, 6);
        const count = along > 100 && rnd() < 0.5 ? 2 : rnd() < 0.6 ? 2 : 1;
        // (The one nearest the head the block's tower; any other well under it.)
        lotsOf(on, count, 14).forEach((l, i) => blocks.push(...tower(l, p, Math.max(p + 60, height((l.z0 + l.z1) / 2, row, i === count - 1 ? 1.12 : 0.62)), style, toward)));
        break;
      }
      case 'towers': {
        // Separate towers to the street line, a slot between each two.
        // (Each block has one tall one, at its corner nearest the head; the others lower, stepping up to it.)
        lotsOf(r, splits, 12).forEach((l, i) => blocks.push(...tower(l, 0, height((l.z0 + l.z1) / 2, row, i === splits - 1 ? 1.1 : 0.55 + 0.15 * i), style, toward)));
        break;
      }
      case 'slab': {
        // A long slab along the avenue, its full length; a low wing behind it.
        const deep = s2(range(24, 30));
        const slab = side < 0 ? { ...r, x0: r.x1 - deep } : { ...r, x1: r.x0 + deep };
        blocks.push(...tower(slab, 0, q4(height(zm, row) * 0.75), style, toward));
        blocks.push(box(front(deep + 6), 0, q4(range(40, 64)), 'brutalist'));
        break;
      }
      default: {
        // A perimeter block round a court; one tower rising from its corner nearest the head and the avenue.
        const bar = s2(range(16, 20)), y = q4(range(56, 84));
        blocks.push(box({ ...r, z1: r.z0 + bar }, 0, y, 'brutalist'), box({ ...r, z0: r.z1 - bar }, 0, y, 'brutalist'));
        blocks.push(box({ ...r, z0: r.z0 + bar, z1: r.z1 - bar, x1: r.x0 + bar }, 0, y, 'brutalist'), box({ ...r, z0: r.z0 + bar, z1: r.z1 - bar, x0: r.x1 - bar }, 0, y, 'brutalist'));
        const c = s2(Math.min(34, (r.x1 - r.x0) * 0.44)), corner = side < 0 ? { x0: r.x1 - c, x1: r.x1, z0: r.z1 - c, z1: r.z1 } : { x0: r.x0, x1: r.x0 + c, z0: r.z1 - c, z1: r.z1 };
        // (From the ground, the two bars it stands at the end of driven into it.)
        blocks.push(...tower(corner, 0, Math.max(y + 60, height(zm, row, 1.1)), style, toward));
      }
    }
    lots.push({ ...r, kind, side, row });
  };

  // The gate: the pair of city blocks nearest the plaza, either side of the avenue, one the mirror of the other.
  const KINDS: [string, number][] = [['podium', 0.38], ['towers', 0.3], ['slab', 0.17], ['court', 0.15]];
  const pick = (no?: string) => { for (;;) { let u = rnd(); for (const [k, w] of KINDS) if ((u -= w) < 0) { if (k !== no) return k; break; } } };
  for (let k = 0; k < n; k++) {
    const zb0 = s2(z0 + k * pitch), zb1 = s2(zb0 + depth);
    for (let row = 0; row < rows; row++) {
      const x0 = half + row * (width + D.street), x1 = x0 + width;
      if (k === 0 && row === 0) {
        // (The gate towers: separate towers to the street line, the same either side.)
        const was = blocks.length;
        cityBlock({ x0: -x1, x1: -x0, z0: zb0, z1: zb1 }, -1, 0, 'towers');
        for (const b of blocks.slice(was)) blocks.push(mirror(b));
        lots.push({ x0, x1, z0: zb0, z1: zb1, kind: 'towers', side: 1, row: 0 });
        continue;
      }
      // (Not the same either side of the avenue at once, but the street line the same.)
      const left = pick(), right = pick(left);
      cityBlock({ x0: -x1, x1: -x0, z0: zb0, z1: zb1 }, -1, row, left);
      cityBlock({ x0, x1, z0: zb0, z1: zb1 }, 1, row, right);
    }
  }

  // The landmark: a podium across the avenue's head, a tower square on its axis stepping back evenly three times.
  const lw = s4(D.avenue + width * 1.2), ld = s4(range(90, 110)), lz = head + ld / 2;
  const plinth = { x0: -lw / 2, x1: lw / 2, z0: head, z1: head + ld };
  blocks.push(box(plinth, 0, 44, 'brutalist'));
  const shaft = s4(Math.min(64, lw * 0.5)), sd = s4(Math.min(58, ld * 0.6));
  const landmark = tower({ x0: -shaft / 2, x1: shaft / 2, z0: lz - sd / 2, z1: lz + sd / 2 }, 44, top, lean, 0);
  blocks.push(...landmark);
  // The plaza at the foot: a broad deck just out of the cloud, the avenue's width and more, somewhere to come down.
  blocks.push(box({ x0: -s2(half + 30), x1: s2(half + 30), z0: s2(foot - 64), z1: foot }, 0, 16, 'brutalist'));

  // A lintel across the avenue: a block held up between two front towers facing each other across it, a gate to fly
  // under. Where a pair overlaps far enough along the avenue and both stand tall enough; the one nearest the middle
  // of the avenue (and in a long district, another).
  const spans: RuinBox[] = [];
  // (A front tower: its face on the avenue at the street line, or set back from it a little, on a podium.)
  const fronts = (sign: number) => blocks.filter(b => (sign < 0 ? b.max[0] <= -half + 0.5 && b.max[0] >= -half - 12 : b.min[0] >= half - 0.5 && b.min[0] <= half + 12) && b.max[2] < head && b.min[2] > foot);
  const pairs = fronts(-1).flatMap(l => fronts(1).map(r => {
    const z0_ = Math.max(l.min[2], r.min[2]), z1_ = Math.min(l.max[2], r.max[2]), y1 = Math.min(l.max[1], r.max[1]) - 8;
    return { z0: z0_, z1: z1_, y1, y0: Math.max(l.min[1], r.min[1]), x0: l.max[0] - 6, x1: r.min[0] + 6 };
  })).filter(p => p.z1 - p.z0 >= 24 && p.y1 - 44 >= Math.max(64, p.y0 + 24)).sort((p, r) => Math.abs((p.z0 + p.z1) / 2) - Math.abs((r.z0 + r.z1) / 2));
  for (const p of pairs.slice(0, n >= 5 ? 2 : 1)) {
    const zm = s2((p.z0 + p.z1) / 2), deep = s4(Math.min(28, p.z1 - p.z0 - 4)), y1 = q4(Math.min(p.y1, range(0.45, 0.6) * D.head + 40));
    if (spans.some(sp => Math.abs((sp.min[2] + sp.max[2]) / 2 - zm) < 60)) continue;
    const lintel = box({ x0: p.x0, x1: p.x1, z0: zm - deep / 2, z1: zm - deep / 2 + deep }, y1 - 44, y1, 'brutalist');
    spans.push(lintel);
    blocks.push(lintel);
  }

  // ---- The damage. ----
  const cuts: RuinPrism[] = [];
  /** A ragged band along a line in plan from a to b, `hw` either side of it, its ends pointed. */
  const band = (ax: number, az: number, bx: number, bz: number, hw: number): [number, number][] => {
    const l = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / l, uz = (bz - az) / l, vx = -uz, vz = ux;
    const steps = Math.max(2, Math.round(l / 10)), left: [number, number][] = [], right: [number, number][] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, px = ax + (bx - ax) * t, pz = az + (bz - az) * t, wl = hw * range(0.75, 1.2), wr = hw * range(0.75, 1.2);
      left.push([s2(px + vx * wl), s2(pz + vz * wl)]);
      right.push([s2(px - vx * wr), s2(pz - vz * wr)]);
    }
    return [[s2(ax - ux * hw * 0.8), s2(az - uz * hw * 0.8)], ...left, [s2(bx + ux * hw * 0.8), s2(bz + uz * hw * 0.8)], ...right.reverse()];
  };
  const inside = (bx: RuinBox, x: number, y: number, z: number) => x > bx.min[0] && x < bx.max[0] && z > bx.min[2] && z < bx.max[2] && y > bx.min[1] && y < bx.max[1];
  /** A bite out of a block's top: a ragged five-sided chunk over one of its corners, `deep` down from its top. */
  const bite = (bx: RuinBox, deep: number, cx = rnd() < 0.5 ? -1 : 1, cz = rnd() < 0.5 ? -1 : 1, share = range(0.45, 0.65)): RuinPrism => {
    const w = bx.max[0] - bx.min[0], d = bx.max[2] - bx.min[2], x = cx < 0 ? bx.min[0] : bx.max[0], z = cz < 0 ? bx.min[2] : bx.max[2];
    const ix = w * share, iz = d * share;
    const poly: [number, number][] = [
      [x + cx * 6, z + cz * 6], [x - cx * ix * range(0.8, 1.1), z + cz * 6], [x - cx * ix * range(0.6, 0.9), z - cz * iz * range(0.3, 0.6)],
      [x - cx * ix * range(0.2, 0.45), z - cz * iz * range(0.8, 1.1)], [x + cx * 6, z - cz * iz * range(0.9, 1.15)],
    ];
    return { poly: poly.map(([px, pz]) => [s2(px), s2(pz)]), y0: q4(bx.max[1] - deep), y1: bx.max[1] + 12 };
  };
  // The tops: blocks nothing stands on (the landmark's aside).
  const tops = blocks.filter(bx => !landmark.includes(bx) && !spans.includes(bx) && !blocks.some(o => o !== bx && Math.abs(o.min[1] - bx.max[1]) < 0.5 && o.min[0] >= bx.min[0] - 0.5 && o.max[0] <= bx.max[0] + 0.5 && o.min[2] >= bx.min[2] - 0.5 && o.max[2] <= bx.max[2] + 0.5));
  const used = new Set<RuinBox>();

  // The paths: each from high on one side to low on the other, diagonally across the avenue, a chunk out of
  // everything it went through; the tallest tower near it broken off. One in a small district, more in a big one.
  const reach = half + rows * width + (rows - 1) * D.street + 30, paths = 1 + Math.floor(n / 3) + (rows - 1);
  for (let k = 0; k < paths; k++) {
    const dir = rnd() < 0.5 ? 1 : -1, zs = z0 + length * (k + range(0.3, 0.9)) / paths, drop = length * range(0.15, 0.35) / Math.max(1, paths * 0.7);
    const a = { x: -reach * dir, z: zs, y: range(0.55, 0.75) * D.head };
    const b = { x: reach * dir, z: zs - drop, y: range(0.3, 0.42) * D.head };
    const L = Math.hypot(b.x - a.x, b.z - a.z), at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    let run: { from: number; to: number } | undefined;
    const hits: { from: number; to: number }[] = [];
    for (let s = 0; s <= L; s += 2) {
      const t = s / L, p = at(t), hit = blocks.some(bx => inside(bx, p.x, p.y, p.z));
      if (hit) run = run ? { ...run, to: t } : { from: t, to: t };
      else if (run) { hits.push(run); run = undefined; }
    }
    if (run) hits.push(run);
    for (const h of hits) {
      const pad = 10 / L, p0 = at(Math.max(0, h.from - pad)), p1 = at(Math.min(1, h.to + pad)), ym = (p0.y + p1.y) / 2, tall = range(12, 18);
      cuts.push({ poly: band(p0.x, p0.z, p1.x, p1.z, range(10, 15)), y0: q4(ym - tall), y1: q4(ym + tall) });
    }
    const near = (bx: RuinBox) => { const cx = (bx.min[0] + bx.max[0]) / 2, cz = (bx.min[2] + bx.max[2]) / 2, ux = (b.x - a.x) / L, uz = (b.z - a.z) / L; return Math.abs((cx - a.x) * uz - (cz - a.z) * ux); };
    const broken = tops.filter(bx => !used.has(bx) && bx.max[1] > 150 && near(bx) < 90).sort((p, r) => r.max[1] - p.max[1])[0];
    if (broken) { used.add(broken); cuts.push(bite(broken, Math.min(64, (broken.max[1] - broken.min[1]) * 0.85), undefined, undefined, range(0.7, 0.9))); }
  }
  // The landmark's top: a bite out of its corner on the avenue's side.
  const crown = landmark[landmark.length - 1];
  cuts.push(bite(crown, Math.min(48, (crown.max[1] - crown.min[1]) * 0.7), rnd() < 0.5 ? -1 : 1, -1));
  // A quarter of the other tall tops weathered: a corner gone, some deep.
  const worn = tops.filter(t => !used.has(t) && t.max[1] > 140);
  for (let i = Math.ceil(worn.length * 0.25); i > 0 && worn.length; i--) cuts.push(bite(worn.splice(Math.floor(rnd() * worn.length), 1)[0], range(16, 44), undefined, undefined, range(0.35, 0.7)));
  // Gouges out of the faces on the avenue: a chunk out of a front tower's face somewhere up it, half the city blocks.
  for (const l of lots.filter(l => l.row === 0)) {
    if (rnd() < 0.5) continue;
    const face = l.side < 0 ? l.x1 : l.x0, on = blocks.filter(bx => !spans.includes(bx) && bx.max[1] > 90 && (l.side < 0 ? Math.abs(bx.max[0] - face) < 14 : Math.abs(bx.min[0] - face) < 14) && bx.min[2] >= l.z0 - 0.5 && bx.max[2] <= l.z1 + 0.5);
    if (!on.length) continue;
    const bx = on[Math.floor(rnd() * on.length)], wall = l.side < 0 ? bx.max[0] : bx.min[0], inward = -l.side;
    const zc = range(bx.min[2] + 10, bx.max[2] - 10), wide = range(14, 26), deep = range(8, 16);
    const yc = range(Math.max(bx.min[1] + 16, 40), bx.max[1] - 20), tall = range(10, 16);
    if (yc - tall < bx.min[1]) continue;
    const poly: [number, number][] = [
      [wall - inward * 6, zc - wide * 0.5], [wall + inward * deep * range(0.5, 0.8), zc - wide * range(0.4, 0.55)],
      [wall + inward * deep, zc + wide * range(-0.1, 0.15)], [wall + inward * deep * range(0.4, 0.7), zc + wide * range(0.45, 0.6)], [wall - inward * 6, zc + wide * 0.5],
    ];
    cuts.push({ poly: poly.map(([x, z]) => [s2(x), s2(z)]), y0: q4(yc - tall), y1: q4(yc + tall) });
  }

  // (No negative zeros: what's saved as JSON reads back the same.)
  const z = (v: number) => v + 0;
  for (const b of blocks) { b.min = b.min.map(z) as RuinBox['min']; b.max = b.max.map(z) as RuinBox['max']; }
  for (const c of cuts) c.poly = c.poly.map(([x, y]) => [z(x), z(y)]);
  return { blocks, cuts, avenue: { half, foot, head }, landmark: { top }, lots, spans };
}
