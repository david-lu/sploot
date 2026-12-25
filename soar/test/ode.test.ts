import { describe, expect, it } from 'vitest';
import { Dopri5, solve, type Derivative } from '../src/ode';

/** A unit oscillator: y = (position, velocity). */
const spring: Derivative = (_t, y, out) => { out[0] = y[1]; out[1] = -y[0]; };
/** Quadratic drag, dv/dt = -k v², with its distance: v = v0 / (1 + k v0 t), x = ln(1 + k v0 t) / k. */
const K = 0.006;
const drag: Derivative = (_t, y, out) => { out[0] = y[1]; out[1] = -K * y[1] * y[1]; };

describe('the differential equation solver', () => {
  it('follows an oscillator round many times to within its tolerance', () => {
    for (const relative of [1e-4, 1e-7, 1e-10]) {
      const solver = new Dopri5(spring, 2, { relative, absolute: relative }).start(0, [1, 0]);
      const until = 20 * Math.PI;
      while (solver.step(until));
      expect(solver.t).toBe(until);
      expect(Math.hypot(solver.y[0] - 1, solver.y[1])).toBeLessThan(600 * relative);
    }
  });

  it('is a fifth-order method: a tenth of the tolerance costs about 10^(1/5) more steps', () => {
    const cost = (relative: number) => {
      const solver = new Dopri5(spring, 2, { relative, absolute: relative }).start(0, [1, 0]);
      let steps = 0;
      while (solver.step(30)) steps++;
      return steps;
    };
    const ratio = cost(1e-10) / cost(1e-8);
    expect(ratio).toBeGreaterThan(100 ** 0.2 * 0.85);
    expect(ratio).toBeLessThan(100 ** 0.2 * 1.15);
  });

  it('matches the closed form for braking by quadratic drag', () => {
    const v0 = 58;
    for (const t of [0.25, 1, 4, 30]) {
      const y = solve(drag, 0, [0, v0], t, { relative: 1e-9, absolute: 1e-9 });
      expect(y[0]).toBeCloseTo(Math.log1p(K * v0 * t) / K, 6);
      expect(y[1]).toBeCloseTo(v0 / (1 + K * v0 * t), 7);
    }
  });

  it('solves a problem whose rate depends on time, and one that grows', () => {
    // y' = cos t, y(0) = 0; and y' = y, y(0) = 1.
    expect(solve((t, _y, out) => { out[0] = Math.cos(t); }, 0, [0], 2.5, { relative: 1e-9 })[0]).toBeCloseTo(Math.sin(2.5), 8);
    expect(solve((_t, y, out) => { out[0] = y[0]; }, 0, [1], 5, { relative: 1e-9 })[0] / Math.exp(5)).toBeCloseTo(1, 7);
  });

  it('reads the solution anywhere inside a step without calling the derivative again', () => {
    const solver = new Dopri5(spring, 2, { relative: 1e-8, absolute: 1e-8 }).start(0, [1, 0]);
    const out = new Float64Array(2);
    let worst = 0, widest = 0;
    while (solver.step(12)) {
      const calls = solver.evaluations;
      for (const part of [0, 0.13, 0.5, 0.87, 1]) {
        const t = solver.from + part * solver.taken;
        solver.at(t, out);
        worst = Math.max(worst, Math.hypot(out[0] - Math.cos(t), out[1] + Math.sin(t)));
      }
      expect(solver.evaluations).toBe(calls);
      widest = Math.max(widest, solver.taken);
    }
    expect(widest).toBeGreaterThan(0.1);
    expect(worst).toBeLessThan(2e-6);
  });

  it('locates an event between steps: a thrown ball coming back down', () => {
    // Up at 20 m/s under gravity from 1.5 m: back at the ground when 1.5 + 20 t - g t²/2 = 0.
    const g = 9.81, landed = (20 + Math.sqrt(400 + 2 * g * 1.5)) / g;
    const solver = new Dopri5((_t, y, out) => { out[0] = y[1]; out[1] = -g; }, 2, { relative: 1e-9 }).start(0, [1.5, 20]);
    const height = (_t: number, y: Float64Array) => y[0];
    const at = new Float64Array(2);
    let t = NaN;
    while (solver.step(10)) {
      if (solver.y[0] < 0) { t = solver.crossing(height, at, 1e-9); break; }
    }
    expect(t).toBeCloseTo(landed, 7);
    expect(at[0]).toBeCloseTo(0, 6);
    expect(at[1]).toBeCloseTo(20 - g * landed, 6);
  });

  it('keeps to the longest step asked for and stops exactly at the end', () => {
    const solver = new Dopri5(spring, 2, { longest: 0.25 }).start(3, [0, 1]);
    let steps = 0;
    while (solver.step(5)) { steps++; expect(solver.taken).toBeLessThanOrEqual(0.25 + 1e-12); }
    expect(solver.t).toBe(5);
    expect(steps).toBeGreaterThanOrEqual(8);
    expect(solver.step(5)).toBe(false);
  });

  it('holds each component to its own absolute tolerance', () => {
    // A large slow component beside a small fast one.
    const pair: Derivative = (_t, y, out) => { out[0] = 1000; out[1] = y[2]; out[2] = -400 * y[1]; };
    const y = solve(pair, 0, [0, 1e-3, 0], 2, { relative: 1e-12, absolute: [1, 1e-9, 1e-7] });
    expect(y[0]).toBeCloseTo(2000, 6);
    expect(y[1]).toBeCloseTo(1e-3 * Math.cos(40), 7);
  });

  it('shortens the step through a sudden change instead of stepping over it', () => {
    // The rate jumps at t = 1.
    const solver = new Dopri5((t, _y, out) => { out[0] = t < 1 ? 0 : 50; }, 1, { relative: 1e-8, absolute: 1e-8, first: 0.7 }).start(0, [0]);
    while (solver.step(2));
    expect(solver.rejected).toBeGreaterThan(0);
    expect(solver.y[0]).toBeCloseTo(50, 5);
  });
});
