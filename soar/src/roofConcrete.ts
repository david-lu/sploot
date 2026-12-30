import type { KitBlock } from './kitBlocks';
import type { RuinPlan, RuinSection } from './ruins';
import type { Vec3 } from './world';

export type RoofForm = 'intake' | 'lift' | 'exhaust' | 'parapet';
export interface RoofPart { form: RoofForm; foot: Vec3; size: Vec3; yaw: number }
export interface Plinth { foot: Vec3; yaw: number; width: number; depth: number; corner: number }

// Shared solids in local metres. The tall volumes sit over a full plinth.
// Only the fins and the ends of the cap extend beyond the walls below.
function model(form: RoofForm) {
  const blocks: KitBlock[] = [];
  function slab(face: KitBlock['face'], x: number, z: number, w: number, d: number, y0: number, y1: number, corner = 0.12) {
    const part: KitBlock = { face, x, z, w, d, y0, y1, corner };
    blocks.push(part);
    return part;
  }
  if (form === 'parapet') {
    // Three keyed lengths of battered coping. The two deep returns
    // line up with the end piers instead of tracing the whole perimeter.
    slab('spine', 0, 0, 12, 1, 0, 0.22, 0.07);
    for (const x of [-4, 0, 4]) {
      const h = x === 0 ? 0.54 : 0.76;
      slab('spine', x, 0, 3.96, 0.68, 0.22, h, 0.06);
      slab('spine', x, 0, 3.96, 0.87, h, h + 0.14, 0.06);
    }
    for (const x of [-5.6, 5.6]) slab('spine', x, 0, 0.47, 0.99, 0.22, 1, 0.08);
    return { size: [12, 1, 1] as Vec3, blocks, plinthCorner: blocks[0].corner };
  }

  slab('spine', 0, 0, 12, 8, 0, 0.47, 0.6);
  if (form === 'lift') {
    slab('mantle', -1.85, 0, 7.9, 7.56, 0.47, 4.9, 0.52);
    slab('spine', -1.85, 0, 8.1, 7.77, 4.9, 5.5, 0.56);
    slab('riser', 3.83, -0.4, 3.6, 5.8, 0.47, 3.65, 0.34);
    for (const x of [-4.82, 1.12]) slab('spine', x, 0, 0.79, 7.46, 5.5, 6);
  } else if (form === 'exhaust') {
    slab('plates', 0, 0, 11.3, 7.66, 0.47, 2.3, 0.43);
    // A pair of shielded exhausts with recessed louvres in their tops.
    for (const x of [-2.82, 2.82]) {
      const h = x < 0 ? 5.32 : 4.04;
      slab('fins', x, 0, 4.95, 6.54, 2.3, h, 0.48);
      for (const side of [-1, 1]) slab('spine', x + side * 2.05, 0, 0.79, 6.44, h, h + 0.68);
      for (let i = -3; i <= 3; i++) slab('spine', x, i * 0.83, 3.25, 0.41, h, h + 0.39, 0.04);
    }
  } else {
    slab('mantle', 0, 0, 11.58, 7.5, 0.47, 3.12, 0.65);
    slab('slope', 0, 0, 11.36, 7.28, 3.12, 5.45, 0.45).pad = { x: 0, z: -0.86, w: 10.5, d: 4.66 };
    for (let i = -4; i <= 4; i++) slab('spine', i * 1.08, -0.86, 0.62, 4.17, 5.45, 6, 0.06);
  }
  return { size: [12, 6, 8] as Vec3, blocks, plinthCorner: blocks[0].corner };
}

/** Add the roof concrete to the same instanced, shaded and collidable
 * geometry as the walls. It never creates another NPC post or roof site. */
export function addRoofConcrete(plan: RuinPlan, parts: { building: number; part: RoofPart }[]) {
  const types = new Map<RoofForm, number>();
  let id = Math.max(...plan.kinds.map(k => k.id));
  for (const { building, part: { form, size, foot, yaw } } of parts) {
    let kind = types.get(form);
    if (kind === undefined) {
      kind = plan.kinds.length;
      const seed = { intake: 117, lift: 83, exhaust: 547, parapet: 499 }[form];
      plan.kinds.push({ id: ++id, seed, role: 'block', system: 'monolith', family: 0,
        style: 'brutalist', plan: 'rect', ...model(form), decks: [] });
      types.set(form, kind);
    }
    const [w, h, d] = plan.kinds[kind].size;
    const section: RuinSection = { kind, building, column: false, pos: foot, turn: yaw * 2 / Math.PI,
      scale: [size[0] / w, size[1] / h, size[2] / d] };
    plan.sections.push(section);
  }
}
