/** The unstaffed roofs use the same models and footing sizes as the camps. */
import { rng } from './kitBlocks';
import { propFootprint, SIZE, type Bay } from './outpost';
import type { KindSpec, RoofSite, RuinSection } from './ruins';
import type { Vec3 } from './world';

const quarter = Math.PI / 2;

// +Z looks into the service aisle. A manifold sits against its tank or
// behind its generator, leaving the control face accessible. The fans
// breathe along Z, so only their solid sides can stand beside one another.
const pump: Bay = [['tanks', 0, 0], ['pipes', 0, 2.85]];
const power: Bay = [['generator', 0, 0], ['pipes', 0, -2.3]];
const fans: Bay = [['turbine', 0, 0], ['turbine', 6.55, 0]];
const backup: Bay = [['generator', 0, 0], ['generator', 3.85, 0]];
const radio: Bay = [['relay', 0, 0], ['generator', 3.35, 0]];
// The dish sweeps around its base. Keep the separate aerial outside it.
const uplink: Bay = [['base', 0, 0], ['relay', 5.65, 0]];
const watch: Bay = [['tower', 0, 0, 2], ['relay', 4.15, 0]];
// The mast is a pair of floodlights. Illuminate the yard beside the
// shutter. Pallets flank the long wall of a container, clear of both doors.
const garage: Bay = [['shelter', 0, 0], ['mast', -5.45, -3.15]];
const freight: Bay = [['cargo', 0, 0], ['supplies', -3.2, 4.2], ['supplies', 0.45, 4.2]];
const store: Bay = [['barrier', 0, 0], ['barrier', 4.45, 0],
  ['supplies', 0.4, 2.1], ['supplies', 4.05, 2.1], ['mast', 8.1, 0.4]];
const parts: Bay = [['supplies', 0, 0], ['supplies', 3.65, 0]];

// A roof has one use. Each row is ordered from the first installation to
// optional extensions. Smaller roofs stop at the last complete module.
const cooling = [[fans, fans, backup], [pump, pump, power]];
const plant = [[pump, pump, pump], [power, power, fans]];
const depot = [[freight, freight], [garage, store, parts]];
const workshop = [[garage, garage, power], [freight, store]];
const communications = [[uplink, radio, backup], [garage, power, parts]];
const patrol = [[watch, garage, parts], [store, power, radio]];
const plans = [cooling, plant, depot, workshop, communications, patrol];

function measure(bay: Bay) {
  let left = Infinity, right = -Infinity, back = Infinity, front = -Infinity;
  for (const [kind, x, z, turn = 0] of bay) {
    const { halfWidth, halfDepth } = propFootprint(kind, turn * quarter);
    // Reserve the reflector's full circle and an unloading apron at
    // the short ends of each container, even next to another container.
    const w = kind === 'base' ? 3.65 : kind === 'cargo' ? halfWidth + 2.6 : halfWidth;
    const d = kind === 'base' ? 3.65 : halfDepth;
    left = Math.min(left, x - w); right = Math.max(right, x + w);
    back = Math.min(back, z - d); front = Math.max(front, z + d);
  }
  return { left, back, width: right - left, depth: front - back };
}

/** Keep both ends of a five metre landing lane open on a full roof.
 * A narrow ledge can carry a short utility run across its closed end. */
export function serviceRoof(centre: Vec3, width: number, depth: number, yaw: number, seed: number, terrace: boolean): RoofSite {
  const props: RoofSite['props'] = [], random = rng(seed);
  const w = Math.max(width, depth), d = Math.min(width, depth);
  const angle = yaw + (width < depth ? quarter : 0) + (random() < 0.5 ? Math.PI : 0);
  const c = Math.cos(angle), s = Math.sin(angle);
  const margin = Math.min(2.2, 0.85 + d * 0.045);
  const lane = 2.65;
  let group = 0;
  function row(bays: Bay[], rotation: number, span: number, reach: number) {
    const cos = Math.round(Math.cos(rotation)), sin = Math.round(Math.sin(rotation));
    let edge = margin - span / 2;
    for (const bay of bays) {
      const bounds = measure(bay);
      if (edge + bounds.width > span / 2 - margin || bounds.depth + margin > reach / 2 - lane) {
        if (edge === margin - span / 2) return;
        continue;
      }
      const x = edge - bounds.left, z = margin - reach / 2 - bounds.back;
      for (const [kind, dx, dz, turn = 0] of bay) {
        const u = cos * (x + dx) + sin * (z + dz), v = cos * (z + dz) - sin * (x + dx);
        const foot: Vec3 = [centre[0] + c * u + s * v, centre[1], centre[2] + c * v - s * u];
        props.push({ kind, foot, yaw: angle + rotation + turn * quarter, group });
      }
      group++;
      edge += bounds.width + 1.65;
    }
  }

  if (!terrace && d >= 18) {
    // A low loading deck favours freight. The highest unobstructed
    // roofs favour communications and observation.
    const options = centre[1] < 100 ? [plant, cooling, depot, workshop] : plans;
    const plan = options[Math.floor(random() * options.length)];
    row(plan[0], 0, w, d);
    row(plan[1], Math.PI, w, d);
  }
  if (!props.length) {
    // Only service equipment belongs on setbacks. A short ledge can
    // take a smaller installation or stay empty.
    const compact = terrace ? [power, pump, backup] : [radio, pump, power, backup];
    const first = Math.floor(random() * compact.length);
    for (let i = 0; i < compact.length && !props.length; i++) {
      const bay = compact[(first + i) % compact.length];
      row([bay], 0, w, d);
      if (!props.length) row([bay], quarter, d, w);
    }
  }
  return { centre, props };
}

/** A missing support invalidates the complete installation. Never leave
 * disconnected pipework, floodlights or freight from the same group. */
export function keepInstallations(site: RoofSite, accepts: (p: RoofSite['props'][number]) => boolean) {
  const blocked = new Set<number>();
  site.props = site.props.filter(p => {
    if (accepts(p)) return true;
    if (p.group !== undefined) blocked.add(p.group);
    return false;
  });
  if (blocked.size) site.props = site.props.filter(p => p.group === undefined || !blocked.has(p.group));
}

/** Fused towers and arms of the central spire can cover a neighbouring
 * rooftop. Reserve their full width, including the projecting ribs. */
export function roofClearance(sections: RuinSection[], kinds: KindSpec[]) {
  const volumes = sections.flatMap(section => {
    const k = kinds[section.kind], [x, y, z] = section.pos, [sx, sy, sz] = section.scale;
    const a = section.turn * Math.PI / 2, c = Math.cos(a), t = Math.sin(a);
    // One envelope per storey, except the long, irregular spire wings.
    const parts = k.role === 'launch' && k.blocks ? k.blocks : [
      { x: 0, z: 0, w: k.size[0], d: k.size[2], y0: 0, y1: k.size[1] },
    ];
    return parts.map(b => ({
      section, x: x + c * b.x * sx + t * b.z * sz, z: z + c * b.z * sz - t * b.x * sx,
      y0: y + sy * b.y0, y1: y + sy * b.y1, c, t, w: b.w * sx / 2, d: b.d * sz / 2,
    }));
  });
  return (s: RuinSection, site: RoofSite) => {
    const [x, y, z] = site.centre;
    const reach = Math.hypot(kinds[s.kind].size[0] * s.scale[0], kinds[s.kind].size[2] * s.scale[2]);
    const near = volumes.filter(v => v.section !== s && v.y1 > y + 0.01 && v.y0 < y + 10 &&
      Math.abs(v.x - x) < v.w + v.d + reach && Math.abs(v.z - z) < v.w + v.d + reach);
    if (near.length) keepInstallations(site, ({ kind, foot: [a, , b] }) => {
      const [w, h, d] = SIZE[kind], radius = kind === 'base' ? 3.65 : Math.hypot(w, d) / 2;
      return !near.some(v => v.y0 < y + (kind === 'base' ? 9 : h) &&
        Math.abs(v.c * (a - v.x) - v.t * (b - v.z)) < v.w + radius &&
        Math.abs(v.t * (a - v.x) + v.c * (b - v.z)) < v.d + radius);
    });
    return site.props.length > 0;
  };
}
