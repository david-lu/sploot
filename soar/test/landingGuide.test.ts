import { describe, expect, it } from 'vitest';
import { approachCost, canDescend, CUSHION_MAX, findLanding, FLIGHT_CONTACT, LAND_SINK, SETTLE_MAX } from '../src/landingGuide';
import { type Vec3, type World } from '../src/world';
import { empty } from './helpers';

describe('choosing a braked approach', () => {
  const drag = 0.006, speed = 50, height = 18, sink = 12;
  const p: Vec3 = [0, height + FLIGHT_CONTACT, 0], v: Vec3 = [0, -sink, speed];
  const cost = (t: number, lane = 0) => approachCost(t, height, sink, speed, lane, drag);

  it('matches the derivative of the integrated effort including sideways travel under drag', () => {
    const h = 1e-5;
    for (const lane of [0, -0.12, 0.3]) {
      for (const t of [1.4, 2.2, 3.8]) {
        const slope = (cost(t + h, lane).cost - cost(t - h, lane).cost) / (2 * h);
        expect(cost(t, lane).derivative).toBeCloseTo(slope, 5);
      }
    }
  });

  it('solves for a minimum between samples on an open field', () => {
    const best = findLanding(empty, p, v, drag, aim => ({
      aim, contact: aim, lowest: 1, cost: Math.abs(aim[0]),
    }))!;
    const time = Math.expm1(best.contact[2] * drag) / (speed * drag);
    expect(best.contact[0]).toBe(0);
    expect(Math.abs(cost(time).derivative)).toBeLessThan(0.01);
    expect(cost(time).cost).toBeLessThan(cost(Math.floor(time * 4) / 4).cost);
    expect(cost(time).cost).toBeLessThan(cost(Math.ceil(time * 4) / 4).cost);
  });

  it('can prefer a gentler verified arrival to the first feasible one', () => {
    const tried: Vec3[] = [];
    const best = findLanding(empty, p, v, drag, aim => {
      tried.push(aim);
      return { aim, contact: aim, lowest: 1, cost: tried.length === 2 ? 1 : 10 };
    });
    expect(best?.contact).toEqual(tried[1]);
    expect(best?.cost).toBe(1);
  });

  it('limits a descent by the push down at its start and the flare at its end', () => {
    // The cubic through both heights and sinks. Positive acceleration is up.
    const ends = (t: number, fall: number, from: number) => {
      const mean = -fall / t;
      return [(6 * mean + 4 * from + 2 * LAND_SINK) / t, (-6 * mean - 2 * from - 4 * LAND_SINK) / t];
    };
    for (const [t, from] of [[1.5, 14], [3, 14], [4, 6], [4, 20]]) {
      let lo = 0, hi = 400;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (canDescend(t, mid, from)) lo = mid;
        else hi = mid;
      }
      const [start, end] = ends(t, lo, from);
      expect(start).toBeGreaterThan(-SETTLE_MAX - 1e-6);
      expect(end).toBeLessThan(CUSHION_MAX + 1e-6);
      expect(Math.min(start + SETTLE_MAX, CUSHION_MAX - end)).toBeLessThan(1e-6);
    }
    expect(canDescend(4, 52, 14)).toBe(true);
    expect(canDescend(4, 85, 14)).toBe(true);
    expect(canDescend(4, 110, 14)).toBe(false);
    expect(canDescend(1, 30, 14)).toBe(false);
  });

  it('plunges only when no easy descent is in reach', () => {
    const roofs = (...tops: [number, number][]): World => ({ ...empty, bottom: -90, blocks: tops.map(([y, z]) => (
      { kind: 'platform' as const, min: [-30, y - 10, z], max: [30, y, z + 30] })) });
    const from: Vec3 = [0, 100, 0], glide: Vec3 = [0, -14, 58];
    const any = (aim: Vec3) => ({ aim, contact: aim, lowest: 1, cost: 1 });
    // 50 m down with three seconds to cover it.
    const low = findLanding(roofs([50, 90]), from, glide, drag, any)!;
    expect(low.contact[1]).toBe(50);
    // The same roof, with a gentler one beyond it.
    const both = findLanding(roofs([50, 90], [75, 125]), from, glide, drag, any)!;
    expect(both.contact[1]).toBe(75);
    // Out of reach even at the limits.
    expect(findLanding(roofs([0, 40]), from, glide, drag, any)).toBeNull();
  });
});
