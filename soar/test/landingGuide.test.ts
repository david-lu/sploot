import { describe, expect, it } from 'vitest';
import { approachCost, findLanding, FLIGHT_CONTACT } from '../src/landingGuide';
import { type Vec3 } from '../src/world';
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
});
