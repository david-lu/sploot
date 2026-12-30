import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { RoofFootings } from '../../soar2/engine/roofFootings';
import { addRoofConcrete, type Plinth } from '../src/roofConcrete';
import { ruinKinds, type RuinPlan } from '../src/ruins';
import type { Block } from '../src/world';
import type { Prop } from '../src/rooftops';

const block: Block = { kind: 'tower', min: [-10, 0, -10], max: [10, 7, 10] };
const eye = new Vector3(0, 8, 0);
const slab = (x: number): Plinth => ({ foot: [x, 7, 0], width: 1, depth: 3, yaw: 0, corner: 0.08 });

describe('light below the rooftop fittings', () => {
  it('uses the actual solid bottom of a kit, leaving the upper trim out', () => {
    const plan: RuinPlan = { kinds: ruinKinds().slice(0, 1), buildings: [], sections: [] };
    addRoofConcrete(plan, (['parapet', 'intake', 'lift', 'exhaust'] as const).map(form => ({
      building: 0, part: { form, size: [4, 1, 2], foot: [0, 7, 0], yaw: 1.2 },
    })));
    expect(plan.kinds).toHaveLength(5);
    for (const kind of plan.kinds.slice(1)) {
      expect(kind.plinthCorner).toBeGreaterThan(0);
      expect(kind.blocks![0]).toMatchObject({
        x: 0, z: 0, y0: 0, w: kind.size[0], d: kind.size[2], corner: kind.plinthCorner,
      });
    }
  });

  it('packs the actual orientation, height and scaled footprint, skipping open legs', () => {
    const light = new RoofFootings();
    const prop: Prop = { foot: [-2, 7, 1], yaw: 0.85, scale: 0.75, kind: 'pipes' };
    const site = { block, coverage: 1, props: [prop, { ...prop, kind: 'base' as const }] };
    light.update(eye, [], [site]);
    expect(light.count.value).toBe(1);
    expect(light.bases.value.slice(0, 8)).toEqual(new Float32Array([
      -2, 7, 1, 0, 1.6 * 0.75, 1.05 * 0.75, Math.cos(prop.yaw), Math.sin(prop.yaw),
    ]));
    site.coverage = 0.5;
    light.update(eye, [], [site]);
    expect(light.bases.value[3]).toBeLessThan(-0.3);
    site.coverage = 0;
    light.update(eye, [], [site]);
    expect(light.count.value).toBe(0);
  });

  it('ranks by the nearest point and lets a wash disappear before changing slots', () => {
    const light = new RoofFootings();
    const near = Array.from({ length: 7 }, (_, i) => slab(i - 3));
    const outer = [slab(10), slab(-10)];
    const shift = (x: number, list = near) => {
      light.update(new Vector3(x, 8, 0), [...outer, ...list], []);
      return light.bases.value.slice(0, 8 * light.count.value);
    };
    expect(shift(0)).toHaveLength(7 * 8);
    for (const x of [-0.001, 0.001]) {
      const data = shift(x);
      expect(data).toHaveLength(8 * 8);
      expect(data[56]).toBe(Math.sign(x) * 10);
      expect(data[59] - 0.08 * 0.83).toBeLessThan(-0.70);
    }
    const close = shift(0, [slab(-1), { ...slab(5), width: 10 }]);
    expect(close[0]).toBe(5);
    expect(close[3] + close[4]).toBeCloseTo(5);
    light.update(new Vector3(0, 39, 0), near, []);
    expect(light.count.value).toBe(0);
  });
});
