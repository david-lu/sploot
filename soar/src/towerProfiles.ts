import { rng, type KitBlock } from './kitBlocks';
import type { KindSpec, RuinBuilding, RuinCity, RuinSection } from './ruins';
import type { Vec3 } from './world';

/** The identity of a structure is the shape of its solids. Ignore the
 * address, overall dimensions, heading, finish, damage and rooftop kit.
 * Compare the intervals in the same coordinate system across all tiers. */
export function towerProfile(parts: RuinSection[], kinds: KindSpec[]) {
  const root = parts.reduce((a, p) => p.pos[1] < a.pos[1] ? p : a);
  const size = kinds[root.kind].size;
  const width = size[0] * root.scale[0], depth = size[2] * root.scale[2];
  const height = Math.max(...parts.map(p => p.pos[1] + kinds[p.kind].size[1] * p.scale[1])) - root.pos[1];
  const round = (x: number) => Math.round(x * 100 + 1e-7);
  return parts.flatMap(p => {
    const [sx, sy, sz] = p.scale;
    const y = (v: number) => round((p.pos[1] - root.pos[1] + sy * v) / height);
    const cross = (b: Pick<KitBlock, 'w' | 'd' | 'x' | 'z'>) =>
      [round(b.w * sx / width), round(b.d * sz / depth), round(Math.abs(b.x) * sx / width), round(Math.abs(b.z) * sz / depth)];
    return (kinds[p.kind].blocks ?? []).filter(b => b.face !== 'plant').map(b =>
      [y(b.y0), y(b.y1), ...cross(b), ...cross(b.pad ?? b), Number(!!b.round)].join(','));
  }).sort().join('/');
}

/** Each lower mass has a solid footing and a complete slab supporting
 * the shaft. Tapers widen about the centre or take a single-axis step. */
function baseBlocks(form: number): KitBlock[] {
  const blocks: KitBlock[] = [];
  const add = (face: KitBlock['face'], y0: number, y1: number, w: number, d: number, x = 0) => {
    const b: KitBlock = { face, x, z: 0, w, d, y0, y1, corner: 1.6 };
    blocks.push(b);
    return b;
  };
  const foot = 12 + form % 3 * 6;
  add('plinth', 0, foot, 40, 40);
  if (form < 3) {
    const span = 26 + form * 4;
    add('fins', foot, 65, span, 36);
    add('transfer', 65, 89, span, 36).pad = { x: 0, z: 0, w: 40, d: 40 };
  } else if (form < 6) {
    const inset = 4 + (form - 3) * 2;
    add('plates', foot, 89, 40 - inset, 40);
    for (const side of [-1, 1]) add('riser', foot, 89, inset / 2 + 1.5, 18 + 2 * form, side * (19.25 - inset / 4));
  } else {
    add('mantle', foot, 43, 40, 40);
    add('transfer', 43, 75, 40, 40).pad = { x: 0, z: 0, w: 34, d: 32 + (form - 6) * 3 };
    add('stilts', 75, 89, 34, 32 + (form - 6) * 3);
  }
  add('head', 89, 100, 40, 40);
  return blocks;
}

/** Prefer contrasting neighbours, keeping the scale of this district.
 * A bridge needs enough wall at both ends, even on the lower tower. */
function chooseHeight(b: RuinBuilding, nearby: RuinBuilding[], floor: number, ceiling: number, random: () => number) {
  let top = b.top, best = -Infinity;
  for (let i = 0; i < 14; i++) {
    const h = i ? Math.min(ceiling, Math.max(floor, b.top * (0.54 + random() * 0.84))) : b.top;
    let score = i ? -0.08 * Math.abs(h / b.top - 1) : 0;
    for (const other of nearby) {
      const distance = Math.hypot(b.x - other.x, b.z - other.z);
      const gap = Math.max(22, Math.max(h, other.top) * 0.24);
      score -= (1 - distance / 480) * Math.max(0, 1 - Math.abs(other.top - h) / gap);
    }
    if (score > best) { best = score; top = h; }
    if (!score) break;
  }
  return top;
}

/** Reuse meshes for individual tiers, never for a finished tower. Assemble
 * in world metres before any roof equipment, wind, collision or shadows. */
export function composeTowers(city: RuinCity, seed: number, lookout: number, districtRadius: number) {
  const { buildings, sections, kinds } = city;
  const stacks = buildings.map(() => [] as RuinSection[]);
  const bridges = sections.filter(p => kinds[p.kind].role === 'bridge' || kinds[p.kind].role === 'span');
  for (const p of sections) if (p.column && kinds[p.kind].role === 'block') stacks[p.building].push(p);
  const bases = new Map<number, number>();
  function lower(form: number) {
    let kind = bases.get(form);
    if (kind !== undefined) return kind;
    kind = kinds.length;
    kinds.push({ id: Math.max(...kinds.map(k => k.id)) + 1, role: 'block', style: 'brutalist', system: 'monolith',
      seed: seed * 131 + form, family: 0, plan: 'rect', size: [40, 100, 40], blocks: baseBlocks(form), decks: [] });
    bases.set(form, kind);
    return kind;
  }

  const registered = new Set<string>(), neighbours: RuinBuilding[] = [];
  const centre = buildings[0];
  const index = new Map(sections.map((s, i) => [s, i]));
  const horizon: RuinSection[][] = [];
  function claim(parts: RuinSection[]) {
    const profile = towerProfile(parts, kinds);
    if (registered.has(profile)) return false;
    registered.add(profile);
    return true;
  }

  // Enumerate support shapes, landing heights and setbacks in seeded
  // order, checking the final geometry before committing a combination.
  const forms = Array.from({ length: 9 }, (_, i) => i);
  function assemble(stack: RuinSection[], base: number, oldHeight: number, top: number, tied: boolean,
    random: () => number, available = forms) {
    const root = stack[0], [w, , d] = kinds[root.kind].size;
    const height = top - base;
    const first = Math.floor(random() * available.length), start = Math.floor(random() * 24);
    const widths = tied || stack.length > 1 ? [1] : [0.64, 0.72, 0.8, 0.88, 0.96];
    const step = Math.floor(random() * widths.length);
    for (let j = 0; j < widths.length; j++) for (let l = 0; l < 24; l++) {
      const waist = widths[(step + j) % widths.length], level = (start + l * 7) % 24;
      const rise = height * ((top < 130 ? 0.43 : 0.21) + level * 0.014);
      const sy = (height - rise) / oldHeight;
      const tiers = stack.map(p => transform(p, base, rise, waist, sy));
      for (let f = 0; f < available.length; f++) {
        const kind = lower(available[(first + f) % available.length]);
        const foot: RuinSection = { building: root.building, column: true, kind,
          turn: root.turn, pos: [...root.pos], scale: [w * root.scale[0] / 40, rise / 100, d * root.scale[2] / 40] };
        if (claim([foot, ...tiers])) return { foot, tiers, waist, rise, sy };
      }
    }
    throw new Error('No unused tower profile fits the lot');
  }

  // Claim the lookout first so its landing and the starting camera stay fixed.
  const order = stacks.map((_, i) => i).filter(i => i !== lookout);
  order.unshift(lookout);
  for (const i of order) {
    const stack = stacks[i];
    if (!stack.length) continue;
    const b = buildings[i], root = stack[0], [w, , d] = kinds[root.kind].size;
    const random = rng(Math.imul(seed, 65537) ^ Math.imul(i, 104729));
    const width = w * root.scale[0], depth = d * root.scale[2], radius = Math.hypot(width, depth) / 2;
    let tie = 0;
    for (const p of bridges) {
      const length = kinds[p.kind].size[0] * p.scale[0];
      if (Math.hypot(p.pos[0] - b.x, p.pos[2] - b.z) <= length / 2 + radius + 6)
        tie = Math.max(tie, p.pos[1] + 32);
    }
    const distance = Math.hypot(b.x - centre.x, b.z - centre.z);
    // Keep the climb up the spire and the parapets at the gates intact.
    const outside = distance > districtRadius;
    const ward = distance > 350 && distance < districtRadius - 100;
    // A taller roof in the first glide can force the ribbon out of reach.
    const nearLaunch = Math.hypot(b.x - buildings[lookout].x, b.z - buildings[lookout].z) < 500;
    const ceiling = nearLaunch ? b.top : outside ? 945 : 332;
    const nearby = neighbours.filter(q => (q.x - b.x) ** 2 + (q.z - b.z) ** 2 < 480 ** 2);
    const top = (outside || (ward && !tie)) && i !== lookout
      ? chooseHeight(b, nearby, Math.min(tie, b.top), ceiling, random) : b.top;
    neighbours.push(b);

    const oldHeight = b.top - b.base, stretch = (top - b.base) / oldHeight;
    // Set aside one unplaced shaft for the distant skyline. It will
    // receive a different supporting structure after all real lots.
    if (top >= 150 && stack.length === 1) {
      horizon.push([{ kind: root.kind, building: i, column: true, turn: root.turn,
        pos: [0, b.base, 0], scale: [root.scale[0], root.scale[1] * stretch, root.scale[2]] }]);
    }
    const plain = stack.map(p => transform(p, b.base, 0, 1, stretch));
    const { foot, tiers, waist, rise, sy } = claim(plain)
      ? { foot: undefined, tiers: plain, waist: 1, rise: 0, sy: stretch }
      : assemble(stack, b.base, oldHeight, top, !!tie, random);
    if (foot) {
      foot.above = index.get(root);
      sections.push(foot);
    }
    for (const [j, p] of stack.entries()) {
      Object.assign(p, tiers[j]);
      for (const floor of p.roofs ?? []) {
        for (const point of [floor.min, floor.max]) {
          point[0] = b.x + (point[0] - b.x) * waist;
          point[2] = b.z + (point[2] - b.z) * waist;
          if (point[1] > b.base) point[1] = b.base + rise + (point[1] - b.base) * sy;
        }
      }
    }
    b.top = top;
  }

  // These are facade instances only. Share the same catalogue and
  // registry without adding physics, roof sites or shadow casters.
  const random = rng(seed ^ 0x53fc), available = [...bases.keys()];
  if (!available.length) return [];
  return horizon.map(stack => {
    const { base, top } = buildings[stack[0].building];
    const { foot, tiers } = assemble(stack, base, top - base, top, false, random, available);
    return [foot, ...tiers];
  });
}

function transform(p: RuinSection, base: number, rise: number, waist: number, sy: number): RuinSection {
  const pos: Vec3 = [p.pos[0], base + rise + (p.pos[1] - base) * sy, p.pos[2]];
  return { ...p, pos, scale: [p.scale[0] * waist, p.scale[1] * sy, p.scale[2] * waist] };
}
