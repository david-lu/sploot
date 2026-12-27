/** The unstaffed roofs use the same models and footing sizes as the camps. */
import { rng } from './kitBlocks';
import { propFootprint, SIZE, type Bay } from './outpost';
import type { KindSpec, RoofSite, RuinSection } from './ruins';
import type { RoofForm, RoofPart } from './roofConcrete';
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

// The main shaft continues through the roof. The plant backing onto it
// determines its termination. Work outwards from there in complete bays.
const plans: { form: RoofForm; bays: Bay[] }[] = [
  { form: 'intake', bays: [fans, pump, fans, power, pump] },
  { form: 'exhaust', bays: [pump, pump, power, power, fans] },
  { form: 'lift', bays: [freight, garage, freight, store] },
  { form: 'intake', bays: [garage, power, garage, freight, store] },
  { form: 'lift', bays: [uplink, radio, power, garage, backup] },
  { form: 'exhaust', bays: [watch, garage, store, power, radio] },
];

type Layout = RoofSite & { concrete: RoofPart[] };
type Fitting = RoofSite['props'][number] | RoofPart;
export function fittingBounds(p: Fitting, angle: number) {
  const [w, h, d] = 'form' in p ? p.size : SIZE[p.kind];
  const c = Math.abs(Math.cos(p.yaw - angle)), s = Math.abs(Math.sin(p.yaw - angle));
  return { halfWidth: (w * c + d * s) / 2, halfDepth: (w * s + d * c) / 2, height: h };
}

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

/** Use the long axis of the actual slab, independent of the camera. The
 * roofhouse, plant, and short sections of coping share the same setbacks. */
export function serviceRoof(centre: Vec3, width: number, depth: number, yaw: number, seed: number, terrace: boolean): Layout {
  const props: RoofSite['props'] = [], concrete: RoofPart[] = [], random = rng(seed);
  const w = Math.max(width, depth), d = Math.min(width, depth);
  const angle = yaw + (width < depth ? quarter : 0) + (random() < 0.5 ? 0 : Math.PI);
  const c = Math.cos(angle), s = Math.sin(angle);
  const at = (x: number, z: number): Vec3 =>
    [centre[0] + c * x + s * z, centre[1], centre[2] + c * z - s * x];
  const margin = Math.min(1.45, 0.25 + d * 0.034);
  const plan = plans[Math.floor(random() * (centre[1] < 100 ? 4 : plans.length))];
  const compact = d < 15 || terrace;
  const occupied: { x: number; z: number; a: number; b: number }[] = [];
  const fits = (x: number, z: number, a: number, b: number, gap: number) =>
    Math.abs(x) + a <= w / 2 - 0.12 && Math.abs(z) + b <= d / 2 - 0.12 &&
    occupied.every(o => Math.abs(x - o.x) >= a + o.a + gap || Math.abs(z - o.z) >= b + o.b + gap);
  function build(form: RoofForm, x: number, z: number, a: number, b: number, h: number, turn = 0) {
    if (!fits(x, z, a, b, 0.22)) return;
    const size: Vec3 = turn % 2 ? [2 * b, h, 2 * a] : [2 * a, h, 2 * b];
    concrete.push({ form, foot: at(x, z), size, yaw: angle + turn * quarter });
    occupied.push({ x, z, a, b });
  }

  const a = Math.min(10, w * (0.15 + random() * 0.06)), b = Math.min(6.5, d * 0.19, a * 0.92);
  const x = compact ? -w / 2 + margin + a : (random() - 0.5) * (w - 2 * a) * 0.62;
  const z = compact ? -d / 2 + margin + b : (random() - 0.5) * (d - 2 * b) * 0.58;
  if (!terrace && w >= 6 && d >= 4.5) {
    const h = Math.min(9.5, b * (1.18 + random() * 0.66));
    build(plan.form, x, z, a, b, h);
  }
  // Parapets return over selected wall piers. Vary the return lengths
  // independently, with breaks at the chamfered corners.
  if (d >= 5) {
    const lip = Math.min(0.66, d * 0.043);
    const span = Math.min(16, w * (0.14 + 0.16 * random()));
    build('parapet', w / 2 - span - margin, d / 2 - lip - 0.18, span, lip, 0.65 + random() * 0.51);
    if (!compact) {
      build('parapet', -w * 0.21, lip + 0.2 - d / 2, w * 0.23, lip, 0.83);
      build('parapet', w / 2 - lip - 0.2, -d * 0.21, lip, d * 0.2, 1.35, 1);
    }
  }

  let group = 0;
  function place(bay: Bay) {
    const bounds = measure(bay), gap = compact ? 0.45 : 1.12;
    // Back the equipment against one wall of the core, or continue
    // another bay on its alignment. Leave access at the control face.
    for (let i = 0; i < 4; i++) {
      const turn = (group + i) % 4;
      const cos = Math.round(Math.cos(turn * quarter)), sin = Math.round(Math.sin(turn * quarter));
      const hw = (sin ? bounds.depth : bounds.width) / 2, hd = (sin ? bounds.width : bounds.depth) / 2;
      if (hw + margin > w / 2 || hd + margin > d / 2) continue;
      const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));
      const u = w / 2 - hw - margin, v = d / 2 - hd - margin;
      const candidates: [number, number][] = [];
      for (const o of occupied) {
        if (o.a < 1 || o.b < 1) continue;
        candidates.push([o.x + sin * (o.a + hw + gap), o.z + cos * (o.b + hd + gap)]);
        for (const side of [-1, 1]) candidates.push([
          o.x + side * cos * (o.a + hw + gap), o.z + side * sin * (o.b + hd + gap)]);
      }
      candidates.push([-u, -v], [u, v], [u, -v], [-u, v], [0, 0]);
      for (const [px, pz] of candidates) {
        const cx = clamp(px, u), cz = clamp(pz, v);
        if (!fits(cx, cz, hw, hd, gap - 1e-6)) continue;
        for (const [kind, dx, dz, facing = 0] of bay) {
          const du = dx - bounds.left - bounds.width / 2, dv = dz - bounds.back - bounds.depth / 2;
          const foot = at(cx + cos * du + sin * dv, cz + cos * dv - sin * du);
          props.push({ kind, foot, yaw: angle + (turn + facing) * quarter, group });
        }
        occupied.push({ x: cx, z: cz, a: hw, b: hd });
        group++;
        return true;
      }
    }
    return false;
  }

  if (!compact) for (const bay of plan.bays) place(bay);
  if (!props.length) {
    const small = terrace ? [power, pump, backup] : [radio, pump, power, backup];
    const first = Math.floor(random() * small.length);
    for (let i = 0; i < small.length; i++) if (place(small[(first + i) % small.length])) break;
  }
  return { centre, props, concrete };
}

/** A missing support invalidates the complete installation. Never leave
 * disconnected pipework, floodlights or freight from the same group. */
export function keepInstallations(site: RoofSite & { concrete?: RoofPart[] }, accepts: (p: Fitting) => boolean) {
  if (site.concrete) site.concrete = site.concrete.filter(accepts);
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
    if (near.length) keepInstallations(site, p => {
      const [a, , b] = p.foot, dish = 'kind' in p && p.kind === 'base';
      const [w, h, d] = 'form' in p ? p.size : SIZE[p.kind];
      const radius = dish ? 3.65 : Math.hypot(w, d) / 2;
      return !near.some(v => v.y0 < y + (dish ? 9 : h) &&
        Math.abs(v.c * (a - v.x) - v.t * (b - v.z)) < v.w + radius &&
        Math.abs(v.t * (a - v.x) + v.c * (b - v.z)) < v.d + radius);
    });
    return site.props.length > 0;
  };
}
