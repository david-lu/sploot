/** Each parcel follows the tangent to a circular street. Its local X is
 * along the street and +Z faces away from the centre. */
import { rng, type KitBlock } from './kitBlocks';
import type { Deck, RuinBox, RuinLayoutOptions, Style } from './ruins';

export interface Lot {
  angle: number;
  radius: number;
  seed: number;
  boxes: RuinBox[];
  bridges: number;
  style: Style;
  damage: number;
  /** Link to the preceding podium along this arc, stopping at the avenues. */
  link?: { angle: number; height: number; width: number };
}

export const CITY_RADIUS = 1400;

/** Keep the launch run and the opposite gate on the first thermal's
 * axis. The other avenues divide the city into unequal wedges. */
export function avenues(seed: number) {
  const r = rng(seed ^ 0x5ac3);
  return Array.from({ length: 8 }, (_, i) => i * Math.PI / 4 + (i % 4 ? (r() - 0.5) * 0.25 : 0));
}

export function cityRings(seed: number, radius: number, o: RuinLayoutOptions): Lot[] {
  const lots: Lot[] = [], roads = avenues(seed), scale = radius / CITY_RADIUS;
  // Compare even the buried part of the buildings from the same floor.
  const ceiling = Math.min(332, (o.launch.top + o.floor) / 2);
  const roof = (share: number) => Math.floor(ceiling * share / 4) * 4;
  const block = (lot: Lot, x: number, w: number, d: number, top: number, base = o.floor) => {
    lot.boxes.push({ min: [x - w / 2, base, -d / 2], max: [x + w / 2, top, d / 2] });
  };

  // Subdivide each arc independently. Use its inner radius to fit even
  // the deepest corners between the two bounding rays. Vary frontages
  // and setbacks within the arc, keeping the circular flight lanes open.
  function ring(at: number, depth: number, spacing: number, lane: number, viaduct = 0, wall = false) {
    const inner = at - depth / 2, margin = Math.asin(lane / 2 / inner);
    for (const [ward, start] of roads.entries()) {
      const arc = (roads[ward + 1] ?? 2 * Math.PI) - start - 2 * margin;
      const key = Math.imul(seed, 65537) + at * 1000 + ward * 32;
      const layout = rng(key ^ 0x7e21);
      const count = Math.max(wall ? 3 : 1, Math.round(arc * at / spacing + layout() - 0.5));
      const weights = Array.from({ length: count }, () => wall ? 1 : 0.68 + 0.64 * layout());
      const step = arc / weights.reduce((a, b) => a + b, 0);
      let angle = start + margin, previous = angle;
      for (let i = 0; i < count; i++) {
        const span = step * weights[i], r = rng(key + i);
        const d = depth * scale * (wall ? 1 : 0.34 + 0.51 * r());
        const w = 2 * inner * scale * Math.tan(span / 2) * (wall ? 0.985 : 0.42 + 0.46 * r());
        const offset = (r() - 0.5) * (depth * scale - d);
        const lot: Lot = {
          angle: angle + span / 2, radius: at * scale + (viaduct ? 0 : offset),
          seed: key + i, boxes: [], bridges: 0, style: r() < 0.5 ? 'brutalist' : 'scifi', damage: 0.46,
        };
        angle += span;
        lots.push(lot);
        if (wall) {
          // Low parapets hold the edge together between the paired gate towers.
          const gate = i === 0 || i === count - 1, top = roof(0.24);
          block(lot, 0, w, d, top);
          if (gate || r() < 0.65) block(lot, 0, w * (gate ? 0.48 : 0.76), d * 0.68,
            roof(gate ? 0.65 : 0.31 + 0.19 * r()), top);
          lot.damage = gate ? 0.18 : 0.42;
          continue;
        }

        // Low halls, vertical blades, asymmetric twins and towers rising
        // from a shared plinth. The tallest accents favour the inner rings.
        const h = roof((0.29 + 0.71 * r() ** 1.5) * (1.08 - at / 4000));
        const side = r() < 0.5 ? -1 : 1, shape = r();
        if (viaduct) {
          // A concrete viaduct follows the chords between podiums, low
          // enough to leave the towers and their damaged tops independent.
          const height = roof(viaduct);
          const base = Math.min(Math.floor(h * 0.69), height + Math.round(h * (0.08 + 0.17 * r())));
          if (i) lot.link = { angle: lot.angle - previous, height, width: 24 * scale };
          previous = lot.angle;
          block(lot, 0, w, d, base);
          if (shape < 0.31 && w > 68 * scale) {
            block(lot, side * w * 0.22, w * 0.37, d * 0.72, h, base);
            block(lot, -side * w * 0.26, w * 0.28, d * 0.59, Math.round(base + (h - base) * 0.58), base);
          } else {
            const width = w * (0.36 + 0.49 * r());
            block(lot, side * (w - width) * 0.32, width, d * (0.36 + 0.51 * r()), h, base);
          }
        } else if (shape < 0.22) {
          block(lot, 0, w, d, roof(0.07 + 0.21 * r()));
        } else if (shape < 0.51 && w > 66 * scale) {
          block(lot, side * w * 0.29, w * 0.42, d, h);
          block(lot, -side * w * 0.34, w * 0.32, d * 0.76, Math.round(h * (0.45 + r() * 0.38)));
          lot.bridges = 1;
        } else if (shape < 0.72) {
          const terrace = Math.round(h * (0.27 + r() * 0.28));
          block(lot, 0, w, d, terrace);
          if (w > 95 * scale && r() < 0.45) {
            block(lot, side * w * 0.22, w * 0.37, d * 0.72, h, terrace);
            block(lot, -side * w * 0.26, w * 0.28, d * 0.59, Math.round(h * 0.78), terrace);
          } else block(lot, 0, w * (0.43 + 0.36 * r()), d * 0.69, h, terrace);
        } else {
          block(lot, 0, w * (0.57 + r() * 0.43), d, h);
        }
      }
    }
  }
  ring(430, 116, 114, 112);
  ring(648, 130, 138, 122, 0.14);
  ring(886, 112, 142, 130);
  ring(1110, 138, 160, 144, 0.09);
  ring(1355, 84, 172, 176, 0, true);
  return lots;
}

/** Central load-bearing drum and a wing of the tower. Each wing is
 * instanced three times around the drum, with its own vertical scale.
 * Neighbouring shafts overlap through their recessed cores. */
export function citadelShaft(s: number, h: number) {
  const core: KitBlock[] = [], wing: KitBlock[] = [];
  const stage = (blocks: KitBlock[], face: KitBlock['face'], z: number, w: number, d: number, low: number, high: number) => {
    blocks.push({ face, x: 0, z: z * s, w: w * s, d: d * s, y0: low * h, y1: high * h, corner: Math.min(w, d) * s * 0.18 });
  };
  stage(core, 'fins', 0, 6.2, 6.2, 0, 0.35);
  stage(core, 'plates', 0, 4.55, 4.55, 0.35, 0.57);
  stage(core, 'fins', 0, 3.1, 3.1, 0.57, 0.74);
  stage(core, 'riser', 0, 1.94, 1.94, 0.74, 0.88);
  stage(core, 'fins', 0, 1.08, 1.08, 0.88, 1);

  // A stepped skyline along each arm, with distinct crowns and deep
  // vertical joints between the shafts. All rise from the same terrace.
  stage(wing, 'fins', 2.66, 3.8, 3.5, 0, 0.62);
  stage(wing, 'plates', 2.44, 3.12, 3.06, 0.62, 0.81);
  stage(wing, 'fins', 2.1, 2.32, 2.24, 0.81, 0.95);
  stage(wing, 'riser', 1.89, 1.23, 1.17, 0.95, 1);
  stage(wing, 'plates', 4.98, 3.08, 2.86, 0, 0.44);
  stage(wing, 'fins', 4.84, 2.62, 2.47, 0.44, 0.68);
  stage(wing, 'mantle', 4.84, 2.5, 2.28, 0.68, 0.715);
  stage(wing, 'riser', 4.62, 1.41, 1.4, 0.715, 0.79);
  stage(wing, 'fins', 6.96, 2.56, 2.45, 0, 0.36);
  stage(wing, 'plates', 6.86, 2.16, 2.04, 0.36, 0.51);
  stage(wing, 'head', 6.86, 2.1, 1.98, 0.51, 0.534);
  stage(wing, 'riser', 6.66, 1.24, 1.24, 0.534, 0.578);
  return { core, wing };
}

/** On the west side the buttress itself forms a climbing route. Each
 * pitch costs at most 66% of a full bar before the initial jump. The
 * top of each course is the footing for the next, even at distant LOD. */
export function westAscent(s: number, base: number, terrace: number, headAt: number, top: number) {
  const summit = s * 0.2;
  const entry = Math.min(12, terrace - 12);
  const flight = (floor: number, from: number, to: number, outer: number, inner: number, wide: number, narrow: number, back = 0) => {
    const count = Math.ceil((to - from) / 12);
    const weights = Array.from({ length: count }, (_, i) => i % 8 === 7 ? 2.5 : 1);
    const depth = (outer - inner) / weights.reduce((a, b) => a + b, 0);
    const blocks: KitBlock[] = [], decks: Deck[] = [];
    let radius = outer;
    for (let i = 0; i < count; i++) {
      const y0 = from - floor + (to - from) * i / count, y1 = from - floor + (to - from) * (i + 1) / count;
      const next = radius - depth * weights[i], width = wide + (narrow - wide) * i / count;
      const end = back && i === count - 1 ? inner : back;
      blocks.push({ face: 'ascent', x: -(radius + end) / 2, z: 0, w: radius - end, d: width, y0, y1, corner: width * 0.09 });
      decks.push({ min: [-radius, -width * 0.34], max: [-next, width * 0.34], y: y1, thick: y1 - y0 });
      radius = next;
    }
    return { blocks, decks };
  };
  const podium = flight(base, entry, terrace, 11 * s, 9.5 * s, s, 0.8 * s, 8.5 * s);
  podium.blocks.unshift({ face: 'fins', x: -10 * s, z: 0, w: 3 * s, d: 1.22 * s, y0: 0, y1: entry - base, corner: 0.14 * s });
  podium.decks.unshift({ min: [-11.5 * s, -0.36 * s], max: [-11 * s, 0.36 * s], y: entry - base });
  const shaft = flight(terrace, terrace, headAt, 7.8 * s, 0.64 * s, 0.72 * s, 0.25 * s);
  // The sides of the stair are a stepped wing of their own. Each pair
  // of piers opens onto a landing. Keep the centre free for the climb.
  const steps = shaft.blocks.length;
  for (let i = 0; i < 7; i++) {
    const t = (i + 1) / 8, step = shaft.blocks[Math.floor(t * steps)];
    const x = step.x - step.w / 2, w = s * (1.46 - 0.63 * t), d = s * (1.27 - 0.84 * t);
    for (const sign of [-1, 1]) {
      const z = sign * (step.d * 0.38 + d / 2), y = step.y1;
      const pier = { x, z, w, d, corner: d * 0.15 };
      shaft.blocks.push(
        { ...pier, face: i % 2 ? 'plates' : 'fins', y0: 0, y1: y - s },
        { ...pier, face: 'riser', w: w * 0.79, d: d * 0.82, y0: y - s, y1: y - 0.18 * s },
        { ...pier, face: 'head', w: w * 0.77, d: d * 0.8, y0: y - 0.18 * s, y1: y },
      );
    }
  }
  const last = (top - headAt) / Math.ceil((top - headAt) / 12);
  const head = flight(headAt, headAt, top - last, 0.64 * s, summit, 0.25 * s, 0.19 * s);
  const neck = top - headAt - last;
  head.blocks.push(
    { face: 'fins', x: 0, z: 0, w: 2 * summit, d: 2 * summit, y0: 0, y1: neck, corner: 0.08 * s },
    { face: 'ascent', x: 0, z: 0, w: 2 * summit, d: 2 * summit, y0: neck, y1: top - headAt, corner: 0.2 * summit },
  );
  head.decks.unshift({ min: [-summit, -summit * 0.8], max: [summit, summit * 0.8], y: top - headAt });
  return { podium, shaft, head };
}
