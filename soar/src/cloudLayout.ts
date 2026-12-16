import { puffsOf, type Puff } from './puffs';
import { cloudsOver, random, type Block, type Cloud, type World } from './world';

export type MapLayout = Pick<World, 'blocks' | 'updrafts' | 'size'>;

const RIM = 28, ROOF_APPROACH = 80;
const SWELL = 1.2;

// Test the nearest point of the whole roof, including room for the camera
// beyond its edge. The rendered lobes swell a little beyond their ellipsoids.
function verticalReach(p: Puff, b: Block, x = p.x, z = p.z) {
  const dx = Math.max(0, b.min[0] - x - RIM, x - b.max[0] - RIM) / p.rx;
  const dz = Math.max(0, b.min[2] - z - RIM, z - b.max[2] - RIM) / p.rz;
  const h2 = SWELL ** 2 - dx * dx - dz * dz;
  return h2 > 0 ? Math.sqrt(h2) * p.ry : 0;
}

function nearby(blocks: Block[], c: Cloud) {
  // The turned shoulders and trailing curls can extend outside the box.
  const x = (c.min[0] + c.max[0]) / 2, z = (c.min[2] + c.max[2]) / 2;
  const r = 1.3 * Math.max(c.max[0] - c.min[0], c.max[2] - c.min[2]) + RIM;
  return blocks.filter(b => b.min[0] < x + r && b.max[0] > x - r && b.min[2] < z + r && b.max[2] > z - r);
}

// Lower whole banks, keeping their roots in the continuous bed. Changing
// height can switch a forked crown to a single head and then to a low roll,
// so check the new silhouette again at each step.
function fitSea(c: Cloud, roofs: Block[]) {
  const base = c.min[1];
  // Let the sea hide the foot of a building, leaving most of the wall visible.
  const ceilingAt = (b: Block) => Math.min(b.max[1] - 40, b.max[1] * 0.35);
  const low = roofs.filter(b => ceilingAt(b) < base + 1.5 * (c.max[1] - base));
  if (!low.length) return;
  for (let i = 0; i < 3; i++) {
    let scale = 1;
    for (const p of puffsOf([c])) for (const b of low) {
      const ceiling = ceilingAt(b);
      if (p.y + SWELL * p.ry <= ceiling) continue;
      const h = verticalReach(p, b);
      if (h) scale = Math.min(scale, (ceiling - base) / (p.y + h - base));
    }
    if (scale >= 1) break;
    c.max[1] = base + (c.max[1] - base) * Math.max(0.1, scale * 0.98);
  }
}

// Keep the first bank over each updraft. Other large heaps can rise over
// a neighbourhood or grow from the sea in a gap between neighbourhoods.
function liftHeap(c: Cloud, roofs: Block[], launch: number, cap?: number) {
  // Keep a window for grazing sunlight across the starting district.
  const sun = c.max[0] > -800 && c.max[2] > -620 && c.min[2] < 620
    ? launch + (c.max[0] + 800) * Math.tan(8 * Math.PI / 180) : -Infinity;
  // Give the shallower heaps a rising head before measuring the underside.
  // The high streaks keep their long, low profiles.
  const width = c.max[0] - c.min[0], height = c.max[1] - c.min[1];
  c.max[1] += 0.65 * Math.max(0, 0.58 * width - height);
  let lift = Math.max(0, sun - c.min[1]);
  for (const p of puffsOf([c])) {
    const bottom = p.y - SWELL * p.ry;
    if (cap !== undefined) lift = Math.max(lift, cap + 14 - bottom);
    for (const b of roofs) {
      if (bottom + lift >= b.max[1] + ROOF_APPROACH) continue;
      const h = verticalReach(p, b);
      if (h) lift = Math.max(lift, b.max[1] + ROOF_APPROACH - (p.y - h));
    }
  }
  c.min[1] += lift;
  c.max[1] += lift;
}

/** A new sky for this map. No live objects, renderer state or gameplay RNG. */
export function generateClouds({ blocks, updrafts, size }: MapLayout, seed: number): Cloud[] {
  const rnd = random(seed), roll = () => Math.floor(rnd() * 0x100000000);
  const range = (a: number, b: number) => a + (b - a) * rnd();
  const clouds: Cloud[] = [];
  const launch = blocks.find(b => b.kind === 'tower')?.max[1] ?? 600;
  for (const [i, c] of cloudsOver(seed, size, updrafts).entries()) {
    c.seed = roll();
    if (c.shape === 'sea') fitSea(c, nearby(blocks, c));
    if (c.shape === 'heap') {
      const cap = updrafts[i]?.points.at(-1)?.pos[1];
      const roofs = nearby(blocks, c);
      // Replace low heaps over buildings with smaller banks along their walls.
      if (cap === undefined && c.min[1] < 0 && roofs.some(b => b.max[0] > c.min[0] && b.min[0] < c.max[0]
        && b.max[2] > c.min[2] && b.min[2] < c.max[2])) continue;
      liftHeap(c, roofs, launch, cap);
    }
    clouds.push(c);
  }

  // Choose one side of a tall facade. Try other bearings around the same
  // tower if its neighbours, an updraft or another bank fill that opening.
  const banks: { x: number; z: number; radius: number }[] = [];
  // Sample the winding paths roughly every 48 m through the occupied heights.
  const paths = updrafts.map(u => u.points.filter((p, i) => i % 4 === 0 && p.pos[1] < launch + 100));
  for (const tower of blocks) {
    if (tower.kind !== 'rock' || tower.min[1] > 0 || tower.max[1] < 370 || rnd() > 0.72) continue;
    const cx = (tower.min[0] + tower.max[0]) / 2, cz = (tower.min[2] + tower.max[2]) / 2;
    const w = range(280, Math.min(610, tower.max[1])), d = w * range(0.76, 0.95);
    const h = Math.max(175, w * range(0.52, 0.78));
    // Raise the crown toward the roof, keeping the base partway up the wall.
    const base = Math.min(range(0.36, 0.6) * tower.max[1], tower.max[1] - 0.9 * h - 60, launch - 0.88 * h - 10);
    // Grow once in local coordinates and slide that same silhouette around the tower.
    const bankSeed = roll();
    const bank = (x: number, z: number): Cloud => ({
      min: [x - w / 2, base, z - d / 2], max: [x + w / 2, base + h, z + d / 2], shape: 'heap', seed: bankSeed,
    });
    const puffs = puffsOf([bank(0, 0)]);
    const gap = range(-4, 22), angle = rnd() * 2 * Math.PI;
    const radius = 0.56 * w, distance = Math.hypot(cx, cz);
    for (let attempt = 0; attempt < 8; attempt++) {
      const a = angle + attempt * 2.4, dx = Math.cos(a), dz = Math.sin(a);
      // Find the fold furthest toward this wall. Floating puffs are round
      // in plan. Align that fold with the facing corner so only the outer
      // rim can brush the building, even on a long, asymmetric bank.
      const reach = (p: Puff) => p.rx - dx * p.x - dz * p.z;
      const tip = puffs.reduce((best, p) => reach(p) > reach(best) ? p : best);
      const x = (dx > 0 ? tower.max[0] : tower.min[0]) + dx * (tip.rx + gap) - tip.x;
      const z = (dz > 0 ? tower.max[2] : tower.min[2]) + dz * (tip.rx + gap) - tip.z;
      if (Math.hypot(x, z) < 520 + radius || Math.max(Math.abs(x), Math.abs(z)) > size / 2) continue;
      // Avoid putting the bulk of a bank directly in front of a nearby tower
      // when looking out from launch.
      if (distance < 1800 && x * cx + z * cz < distance ** 2 && Math.abs(x * cz - z * cx) < radius * distance) continue;
      if (banks.some(b => Math.hypot(x - b.x, z - b.z) < radius + b.radius + 100)) continue;
      if (paths.some(path => path.some(({ pos: [px, y, pz], width }) =>
        y > base - h && y < base + 1.4 * h && Math.hypot(px - x, pz - z) < radius + width))) continue;
      const c = bank(x, z), neighbours = nearby(blocks, c);
      // Protect the anchor's roof and the full walls of its neighbours.
      if (puffs.some(p => neighbours.some(b => {
        const reachY = verticalReach(p, b, p.x + x, p.z + z);
        const floor = b === tower ? b.max[1] - 48 : b.min[1];
        return reachY && p.y - reachY < b.max[1] + ROOF_APPROACH && p.y + reachY > floor;
      }))) continue;
      clouds.push(c);
      banks.push({ x, z, radius });
      break;
    }
  }
  return clouds;
}
