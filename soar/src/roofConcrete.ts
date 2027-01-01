import { rearClearance, rearSocket, type DeckPart } from './blockEquipment';
import parts from './blockParts.json';
import type { KitBlock } from './kitBlocks';
import { SIZE } from './outpost';
import type { RuinPlan, RuinSection } from './ruins';
import type { Vec3 } from './world';

export type Machine = 'tanks' | 'generator' | 'turbine';
export type RoofForm = 'intake' | 'lift' | 'exhaust' | 'parapet' | Station | Machine;
export interface RoofPart { form: RoofForm; foot: Vec3; size: Vec3; yaw: number; group?: number }
export interface Plinth { foot: Vec3; yaw: number; width: number; depth: number; corner: number }

// World metres. The rear chase runs right through every machine bed,
// with two short branches turning into the back of the equipment.
export const bedHeight = 0.47, bedOffset = 1.05;
const headerOffset = 1.24;
export function machineBed(kind: Machine): Vec3 {
  const [w, , d] = SIZE[kind];
  return [w + 0.94, 1.72, d + 3.2];
}

// Each assembly has a single, measured footprint. Keep it together
// through scaling, clearance checks, damage and the crew's floor search.
const supply = {
  uplink: null, relay: null, repeater: 'generator', switchroom: 'generator',
  manifold: 'tanks', pump: 'tanks', rectifier: 'generator', chillers: 'turbine', scrubber: 'turbine',
} as const;
export type Station = keyof typeof supply;
function isStation(form: RoofForm): form is Station {
  return Object.hasOwn(supply, form);
}

function assembly() {
  const blocks: KitBlock[] = [];
  function slab(face: KitBlock['face'], x: number, z: number, w: number, d: number,
      y0: number, y1: number, corner = 0.12) {
    const block: KitBlock = { face, x, z, w, d, y0, y1, corner: face === 'conduit' ? 0 : corner };
    blocks.push(block);
    return block;
  }
  function fit(face: DeckPart, x: number, z: number, w: number, floor: number) {
    const { rise, reach } = parts[face];
    return slab(face, x, z, w, w * reach, floor, floor + w * rise);
  }

  // The same end supports and pipe centres on either side of a joint,
  // including the exposed ends of a stand-alone cooling plant.
  function header(w: number, back: number, sign: number) {
    const z = back + headerOffset - sign * 0.39, y = 1.09 + sign * 0.22;
    slab('conduit', 0, z, w, 0.38, y - 0.19, y + 0.19);
    slab('spine', sign * (w / 2 - 0.23), back + headerOffset, 0.33, 1.51, bedHeight, 1.55, 0.06);
    return { y, z };
  }
  // Mount each pair on the face of its receiver. Width sets both
  // reach and height. Their noses follow the actual rake of the kit.
  function ducts(wall: KitBlock, face: 'trunk' | 'cooler', left: number, right = left) {
    const back = wall.z + wall.d / 2;
    const seam = wall.x + (left - right) / 2;
    fit(face, seam - (left + 0.12) / 2, back + left * parts[face].reach / 2, left, wall.y0);
    fit(face, seam + (right + 0.12) / 2, back + right * parts[face].reach / 2, right, wall.y0);
  }

  // A high crossing between the solid sides of two service bays.
  // The gap below stays open. Collars bear on the two walls.
  function bridge(left: KitBlock, right: KitBlock) {
    const a = left.x + left.w / 2, b = right.x - right.w / 2;
    const rear = Math.max(left.z - left.d / 2, right.z - right.d / 2);
    const front = Math.min(left.z + left.d / 2, right.z + right.d / 2);
    const z = (rear + front) / 2, y = Math.min(left.y1, right.y1) - 0.82;
    for (const sign of [-1, 1]) {
      const height = y + sign * 0.13;
      slab('conduit', (a + b) / 2, z + sign * 0.34, b - a, 0.46, height - 0.23, height + 0.23);
    }
    for (const x of [a + 0.14, b - 0.14]) slab('spine', x, z, 0.28, 1.44, y - 0.49, y + 0.49, 0.06);
  }
  return { blocks, slab, fit, header, ducts, bridge };
}

type Assembly = ReturnType<typeof assembly>;

// The aerials share a single beam over the control room. A lower wing
// across the pipe bridge takes the air ducts, leaving a deep open court.
function relay({ slab, fit, bridge, ducts }: Assembly) {
  const room = slab('access', -4, 0, 5, 7.24, bedHeight, 4.15, 0.27);
  const lid = slab('spine', room.x, 0, 5.36, 7.56, room.y1, 4.5, 0.31);
  const beam = slab('spine', room.x, -1.91, 4.42, 1.94, lid.y1, 4.81, 0.17);
  fit('aerial', beam.x - 0.86, beam.z, 1.98, beam.y1);
  fit('aerial', beam.x + 1.12, beam.z, 1.14, beam.y1);
  const panel = fit('regulator', room.x - 0.42, 1.72, 3.08, lid.y1);
  const a = beam.z + beam.d / 2, b = panel.z - panel.d / 2;
  for (const dx of [-0.32, 0.32]) slab('conduit', room.x + dx, (a + b) / 2, 0.22, b - a, lid.y1, lid.y1 + 0.22);

  const bank = slab('spine', 3.81, -2.23, 5.48, 2.8, bedHeight, 4.07, 0.19);
  bank.ports = true;
  slab('spine', bank.x, bank.z, bank.w + 0.24, bank.d + 0.24, bank.y1, 4.32, 0.18);
  slab('cowl', bank.x, bank.z, 4.75, 2.44, 4.32, 4.97, 0.34);
  ducts(bank, 'trunk', 1.94, 2.48);
  bridge(room, bank);
}

// The duct bank and the door share a low roofline on sheltered ledges.
// Extend the rear receivers out to the generator connections on each end.
function switchroom({ slab, fit, ducts }: Assembly, width: number, bus: number) {
  const room = slab('access', 1.68, 0, 4.12, 4.52, bedHeight, 3.32, 0.24);
  const cap = slab('spine', room.x, 0, 4.36, 4.78, room.y1, 3.6, 0.24);
  const panel = fit('regulator', room.x - 0.34, 0.74, 2.78, cap.y1);
  const rear = panel.z - panel.d / 2;
  const inlet = slab('spine', panel.x, bus - 0.28, panel.w, 0.72, cap.y1, 4.08);
  const end = inlet.z + inlet.d / 2;
  for (const sign of [-1, 1]) {
    slab('conduit', panel.x + sign * 0.59, (end + rear) / 2, 0.28, rear - end, cap.y1, cap.y1 + 0.28);
  }
  const wall = room.x - room.w / 2, edge = width / 2;
  const bank = slab('spine', (wall - edge) / 2, bus, wall + edge, 1.68, bedHeight, 2.88, 0.11);
  slab('spine', bank.x, bank.z, bank.w - 0.2, bank.d - 0.16, bank.y1, 3.05);
  ducts(bank, 'trunk', 1.31, 1.38);
  const right = room.x + room.w / 2;
  slab('spine', (right + edge) / 2, bus, edge - right, bank.d, bedHeight, 1.54, 0.06);
}

// The two pressure columns step forward as they drop in height. Each
// has a pair of short lines between its flat back and the tank main.
function manifold({ slab, fit }: Assembly, width: number, bus: number) {
  const bank = slab('spine', 0, bus, width, 1.74, bedHeight, 2.34, 0.11);
  const start = bus + bank.d / 2;
  const controller = fit('regulator', 2.37, 0.93, 4.33, bedHeight);
  const target = controller.z - controller.d / 2;
  const lid = slab('spine', controller.x, bus, 4.4, 1.53, bank.y1, 2.52);
  for (const dx of [-1.34, 0, 1.34]) {
    fit('rack', lid.x + dx, lid.z, 1.08, lid.y1);
    slab('conduit', lid.x + dx, (start + target) / 2, 0.27, target - start, bedHeight, bedHeight + 0.27);
  }
  for (const [x, z, w] of [[-3.27, 0.62, 2.51], [-0.87, 1.53, 1.84]]) {
    const tank = fit('vessel', x, z, w, bedHeight);
    const end = z - tank.d / 2;
    for (const sign of [-1, 1]) {
      const y = 1.44 + sign * 0.32;
      slab('conduit', x + sign * 0.24, (start + end) / 2, 0.35, end - start, y - 0.175, y + 0.175);
    }
  }
}

// Both switchboards terminate the supply at the back of the plinth.
// Modules share that datum, so their individual depths set the stagger
// of the front edge without moving a single cable socket.
function switchboard({ slab, fit }: Assembly, width: number, depth: number, pump: boolean) {
  const bus = headerOffset - depth / 2;
  const edge = width / 2, split = pump ? 0.94 : -0.62;
  const tall = pump ? 3.36 : 2.06;
  const left = slab('spine', (split - edge) / 2, bus, split + edge, 1.72, bedHeight, tall);
  const right = slab('spine', (split + edge) / 2, bus, edge - split, 1.72, bedHeight, 1.56);
  const start = left.z + left.d / 2;
  if (pump) {
    // Two narrow returns against the high side. A pitched hatch opens
    // alongside them. Keep the shutoffs closest to the tank row.
    const w = 2.91;
    fit('hatch', -3.12, start + w * parts.hatch.reach / 2, w, bedHeight);
    for (const [x, bore] of [[-0.93, 0.74], [0.14, 0.85]]) {
      fit('feeder', x, start + bore * parts.feeder.reach / 2, bore, bedHeight);
    }
    slab('cowl', left.x, bus, left.w - 0.49, 1.54, tall, tall + 0.55, 0.17);
  } else {
    // A pair of generators feeds the two pack contacts. Run the
    // shorter pack up to the same bus, leaving room at its nose.
    const w = 1.87;
    for (const sign of [-1, 1]) {
      const span = w + sign * 0.14;
      fit('powerPack', right.x + sign * 1.09, start + span * parts.powerPack.reach / 2, span, bedHeight);
    }
    slab('spine', right.x, bus, right.w - 0.27, 1.42, right.y1, 1.76);
  }
  const bank = pump ? right : left;
  for (const sign of [-1, 1]) {
    const x = bank.x + sign * bank.w * 0.228;
    const end = start + (sign < 0 ? 0.96 : 0.51);
    // Shallow generator beds limit the hood's reach. Keep the front
    // lip of the plinth clear without moving the rear connections.
    const span = Math.min(bank.w * (sign < 0 ? 0.318 : 0.405), (depth / 2 - end - 0.18) / parts.terminal.reach);
    const reach = span * parts.terminal.reach;
    fit('terminal', x, end + reach / 2, span, bedHeight);
    for (const lead of [-1, 1]) {
      const y = 1.05 + lead * 0.21;
      slab('conduit', x + lead * span * 0.2, (start + end) / 2, 0.23, end - start, y - 0.115, y + 0.115);
    }
  }
}

function scrubber({ slab, ducts, bridge }: Assembly, depth: number) {
  const shaft = slab('spine', -4.68, -0.37, 4.52, 3.6, bedHeight, 5.7, 0.29);
  shaft.sill = depth / 2 - (shaft.z + shaft.d / 2) - 0.4;
  slab('spine', shaft.x, shaft.z, 4.82, 3.94, shaft.y1, 6, 0.43);
  slab('cowl', shaft.x, shaft.z, 4.36, 3.53, 6, 7.21, 0.48);
  const wing = slab('spine', 3.19, -0.94, 7.58, 1.92, bedHeight, 2.66, 0.16);
  slab('spine', wing.x, wing.z, wing.w + 0.18, wing.d + 0.2, wing.y1, 2.9, 0.18);
  ducts(wing, 'cooler', 3.54);
  bridge(shaft, wing);
  return [shaft, wing];
}

function chillers({ slab, fit }: Assembly, width: number, depth: number) {
  const back = -depth / 2, floor = bedHeight;
  // Put the compressor and cooler side by side with a supply and
  // return behind them. Both intakes face out across the clear apron.
  const left = -width / 2 + 4.04, right = 4.02;
  const w = 7.15, small = 5.6;
  const rear = back + headerOffset + 0.65;
  const end = depth / 2 - 0.39 - small * (parts.cooler.reach + rearClearance);
  const compressor = fit('compressor', left, rear + w * (rearClearance + parts.compressor.reach / 2), w, floor);
  const cooler = fit('cooler', right, end + small * (rearClearance + parts.cooler.reach / 2), small, floor);
  // The air plant has a pair of electrical enclosures in the
  // space left behind the shorter cooler.
  slab('spine', right, (rear + end) / 2, 2.45, end - rear, floor, floor + 0.22, 0.08);
  slab('spine', right, (rear + end) / 2, 4.96, end - rear, floor + 0.22, floor + 0.37, 0.08);
  for (const sign of [-1, 1]) fit('switchgear', right + sign * 1.24, (rear + end) / 2, 1.51, floor + 0.37);
  return [compressor, cooler];
}

function station(form: Station) {
  const kit = assembly();
  const { blocks, slab, fit, header } = kit;
  const feed = supply[form];
  const depth = feed ? machineBed(feed)[2] : 9.44;
  const width = feed ? depth * houseAspect : 14;
  const back = -depth / 2, bus = back + headerOffset, floor = bedHeight;
  slab('spine', 0, 0, width, depth, 0, floor, 0.42);

  if (form === 'relay') relay(kit);
  else if (form === 'pump' || form === 'rectifier') switchboard(kit, width, depth, form === 'pump');
  else if (form === 'manifold') manifold(kit, width, bus);
  else if (form === 'switchroom') switchroom(kit, width, bus);
  else if (form === 'uplink') {
    // One wall across the back, with the door on the centreline. Each
    // bay has a mast above, intake in front and services on the rear.
    // Nothing crosses the walk from the edge to the shutter.
    const bay = 4.38, axis = (4.4 + bay) / 2, front = 0.18, centre = -1.78;
    slab('access', 0, -1.54, 4.4, 4.4, floor, 3.84, 0.23);
    slab('spine', 0, -1.54, 4.58, 4.63, 3.84, 4.12, 0.24);
    fit('switchgear', 0, centre, 2.56, 4.12);
    for (const side of [-1, 1]) {
      const x = side * axis;
      slab('spine', x, centre, bay, 2 * (front - centre), floor, 3.12, 0.14).ports = true;
      slab('spine', x + side * 0.06, centre, bay + 0.12, 4.12, 3.12, 3.43, 0.22);
      slab('spine', x, centre, 2.68, 1.96, 3.43, 3.68, 0.17);
      fit('aerial', x, centre, 1.86, 3.68);
      const inlet = 4.16, reach = inlet * parts.cooler.reach;
      slab('spine', x, front + (reach + 0.19) / 2, bay, reach + 0.19, floor, 0.74, 0.14);
      fit('cooler', x, front + reach / 2, inlet, 0.74);
      // Twin leads run from the raised antenna base into the control room.
      const start = 2.2, end = axis - 2.68 / 2;
      for (const dz of [-0.32, 0.32]) {
        slab('conduit', side * (start + end) / 2, centre + dz, end - start, 0.16, 3.43, 3.59);
      }
    }
  } else if (form === 'repeater') {
    // The mast bears on the centre of the switchroom. Both battery
    // cabinets sit on a common trunk, immediately behind their panel.
    const room = -1.68, wall = room + 4.12 / 2;
    slab('access', room, 0, 4.12, 4.52, floor, 3.32, 0.24);
    slab('spine', room, 0, 4.36, 4.78, 3.32, 3.63, 0.24);
    slab('spine', room, -0.34, 2.82, 2.08, 3.63, 3.88, 0.17);
    fit('aerial', room, -0.34, 1.96, 3.88);
    const x = 2.22, z = 1.0, board = 2.44, rack = 1.13;
    const busDepth = 1.64, edge = width / 2;
    slab('spine', (wall + edge) / 2, bus, edge - wall, busDepth, floor, 1.54, 0.09);
    const left = room - 4.12 / 2;
    slab('spine', (left - edge) / 2, bus, left + edge, busDepth, floor, 1.54, 0.06);
    fit('switchgear', x, z, board, floor);
    for (const sign of [-1, 1]) {
      const u = x + sign * 0.72;
      fit('rack', u, bus, rack, 1.54);
      const a = bus + busDepth / 2, b = z - board * parts.switchgear.reach / 2;
      slab('conduit', u, (a + b) / 2, 0.19, b - a, floor, floor + 0.19);
    }
  } else {
    const housings = form === 'scrubber' ? scrubber(kit, depth) : chillers(kit, width, depth);
    for (const housing of housings) housing.ports = true;
    for (const sign of [-1, 1]) {
      const { y, z } = header(width, back, sign);
      for (const housing of housings) {
        // A low branch runs under the electrical cabinets to the pipe
        // pair on the rear of each machine.
        const port = rearSocket(housing, sign), target = port.z - port.depth;
        slab('spine', port.x, z, 0.46, 0.46, floor, y + 0.21, 0.06);
        slab('conduit', port.x, (z + target) / 2, 0.23, target - z, floor, floor + 0.22);
      }
    }
  }
  const height = Math.max(...blocks.map(b => b.y1));
  return { size: [width, height, depth] as Vec3, blocks, plinthCorner: blocks[0].corner };
}

export const houseAspect = 1.58;
const stations = new Map<Station, ReturnType<typeof station>>();
function stationModel(form: Station) {
  if (!stations.has(form)) stations.set(form, station(form));
  return stations.get(form)!;
}
export const stationSize = (form: Station) => stationModel(form).size;

// Shared solids in local metres. The tall volumes sit over a full plinth.
// Only the fins and the ends of the cap extend beyond the walls below.
function model(form: RoofForm) {
  if (isStation(form)) return stationModel(form);
  const { blocks, slab, header, fit } = assembly();
  if (form === 'generator' || form === 'tanks' || form === 'turbine') {
    const size = machineBed(form), [w, , d] = size, back = -d / 2;
    slab('spine', 0, 0, w, d, 0, bedHeight, 0.18);
    // Stagger the two feeds so one branch can cross above the other.
    // A shoe under each port takes it down into the metal baseplate,
    // keeping the grilles and access doors free.
    for (const s of [-1, 1]) {
      const x = s * (form === 'tanks' ? 1.255 : 0.94);
      const { y, z } = header(w, back, s);
      const rear = bedOffset - SIZE[form][2] / 2, port = rear - 0.29;
      slab('conduit', x, (z + port) / 2, 0.31, port - z, y - 0.155, y + 0.155);
      slab('spine', x, port, 0.48, 0.58, bedHeight, y + 0.22, 0.06);
      slab('spine', x, z, 0.48, 0.48, y - 0.235, y + 0.235, 0.06);
    }
    return { size, blocks, plinthCorner: blocks[0].corner };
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

  slab('spine', 0, 0, 12, 8, 0, bedHeight, 0.38);
  // Paired receivers on the back corners of the main shaft.
  for (const s of [-1, 1]) slab('spine', 5.46 * s, -2.45, 1.08, 2.52, bedHeight, 1.93, 0.11);
  if (form === 'lift') {
    // On narrow roofs the hoist has to carry its own drive and backup
    // pack. Stagger both from the same rear rail, below the height limit.
    const top = 6 - 3.25 * parts.powerPack.rise;
    slab('access', -1.85, 0, 7.9, 7.56, bedHeight, top - 0.52, 0.52);
    slab('spine', -1.85, 0, 8.1, 7.77, top - 0.52, top, 0.56);
    slab('riser', 3.83, -0.4, 3.6, 5.8, bedHeight, 3.65, 0.34);
    const rail = slab('spine', -1.85, -2.68, 6.82, 0.92, top, top + 0.63);
    for (const [x, w] of [[-3.46, 3.25], [-0.12, 2.61]]) {
      fit('powerPack', x, rail.z + rail.d / 2 + w * parts.powerPack.reach / 2, w, top);
    }
  } else if (form === 'exhaust') {
    slab('plenum', 0, 0, 11.3, 7.66, 0.47, 2.3, 0.43);
    // The collar and vented cap share their footprint with the stack.
    for (const x of [-2.82, 2.82]) {
      const h = x < 0 ? 4.9 : 3.62;
      slab('fins', x, 0, 4.95, 6.54, 2.3, h, 0.48);
      slab('cowl', x, 0, 4.95, 6.54, h, h + 1.1, 0.95);
    }
  } else {
    slab('plenum', 0, 0, 11.58, 7.5, 0.47, 3.12, 0.65);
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
      const seed = { intake: 117, lift: 83, exhaust: 547, parapet: 499, uplink: 617, repeater: 618, chillers: 619,
        relay: 620, switchroom: 621, manifold: 622, scrubber: 623, pump: 624, rectifier: 625,
        generator: 27, turbine: 28, tanks: 29 }[form];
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
