/**
 * An initial-value solver for systems of ordinary differential equations
 * y' = f(t, y): Dormand and Prince's embedded Runge–Kutta pair of orders
 * 5 and 4 (the method behind MATLAB's ode45 and SciPy's RK45). The step
 * adapts to keep the estimated error of every component inside its
 * tolerance. Each accepted step also carries a fourth-order interpolant,
 * so the solution can be read, and an event located, anywhere inside it
 * without more calls to f. No renderer and no game in here.
 *
 * E. Hairer, S. P. Nørsett and G. Wanner, Solving Ordinary Differential
 * Equations I, 2nd ed., section II.5 and the DOPRI5 code in its appendix.
 */

/** Writes dy/dt at (t, y) into `out`. It must not keep or change `y`. */
export type Derivative = (t: number, y: Float64Array, out: Float64Array) => void;

export interface Tolerance {
  /** Relative error allowed in each component. */
  relative?: number;
  /** Absolute error allowed: one value for all components, or one each. */
  absolute?: number | ArrayLike<number>;
  /** The longest step (in t) it may take. */
  longest?: number;
  /** The first step to try. The solver corrects a poor guess by itself. */
  first?: number;
}

// The nodes c, the stages' weights a, and the fifth-order weights b (the
// last row of a, which makes the seventh stage the next step's first).
const C2 = 1 / 5, C3 = 3 / 10, C4 = 4 / 5, C5 = 8 / 9;
const A21 = 1 / 5;
const A31 = 3 / 40, A32 = 9 / 40;
const A41 = 44 / 45, A42 = -56 / 15, A43 = 32 / 9;
const A51 = 19372 / 6561, A52 = -25360 / 2187, A53 = 64448 / 6561, A54 = -212 / 729;
const A61 = 9017 / 3168, A62 = -355 / 33, A63 = 46732 / 5247, A64 = 49 / 176, A65 = -5103 / 18656;
const B1 = 35 / 384, B3 = 500 / 1113, B4 = 125 / 192, B5 = -2187 / 6784, B6 = 11 / 84;
// The difference between the fifth- and fourth-order results: the error estimate.
const E1 = 71 / 57600, E3 = -71 / 16695, E4 = 71 / 1920, E5 = -17253 / 339200, E6 = 22 / 525, E7 = -1 / 40;
// The interpolant's last coefficient (Shampine's continuous extension).
const D1 = -12715105075 / 11282082432, D3 = 87487479700 / 32700410799, D4 = -10690763975 / 1880347072;
const D5 = 701980252875 / 199316789632, D6 = -1453857185 / 822651844, D7 = 69997945 / 29380423;

const SAFETY = 0.9, SHRINK = 0.2, GROW = 5;

export class Dopri5 {
  /** Where the solution has reached. */
  t = 0;
  readonly y: Float64Array;
  /** The start of the last accepted step and its length. */
  from = 0;
  taken = 0;
  /** Calls made to the derivative, and steps redone at a smaller size. */
  evaluations = 0;
  rejected = 0;
  private h = 0;
  private fresh = true;
  private readonly relative: number;
  private readonly absolute: number | ArrayLike<number>;
  private readonly longest: number;
  private readonly first: number;
  private readonly k: Float64Array[];
  private readonly stage: Float64Array;
  private readonly next: Float64Array;
  private readonly dense: Float64Array[];

  constructor(private readonly f: Derivative, readonly size: number, tolerance: Tolerance = {}) {
    this.relative = tolerance.relative ?? 1e-6;
    this.absolute = tolerance.absolute ?? 1e-9;
    this.longest = tolerance.longest ?? Infinity;
    this.first = tolerance.first ?? 0;
    const vector = () => new Float64Array(size);
    this.y = vector(); this.stage = vector(); this.next = vector();
    this.k = Array.from({ length: 7 }, vector);
    this.dense = Array.from({ length: 5 }, vector);
  }

  /** Begin from y at time t. */
  start(t: number, y: ArrayLike<number>) {
    this.t = this.from = t; this.taken = 0;
    this.y.set(y);
    this.h = this.first;
    this.fresh = true;
    return this;
  }

  private scale(i: number, a: number, b: number) {
    const absolute = typeof this.absolute === 'number' ? this.absolute : this.absolute[i];
    return absolute + this.relative * Math.max(Math.abs(a), Math.abs(b));
  }

  /** A first step that moves the solution about a hundredth of its own scale. */
  private guess(span: number) {
    const { y, k, size } = this;
    let d0 = 0, d1 = 0;
    for (let i = 0; i < size; i++) {
      const s = this.scale(i, y[i], y[i]);
      d0 += (y[i] / s) ** 2; d1 += (k[0][i] / s) ** 2;
    }
    const h = d0 < 1e-10 || d1 < 1e-10 ? 1e-6 : 0.01 * Math.sqrt(d0 / d1);
    return Math.min(h, span, this.longest);
  }

  /**
   * Take one step toward `until`, no further, at whatever size keeps the
   * error in tolerance. Returns false once the solution is at `until`.
   */
  step(until: number): boolean {
    const { f, y, k, stage, next, size } = this;
    const span = until - this.t;
    if (!(span > 0)) return false;
    if (this.fresh) { f(this.t, y, k[0]); this.evaluations++; this.fresh = false; }
    if (!(this.h > 0)) this.h = this.guess(span);
    const [k1, k2, k3, k4, k5, k6, k7] = k;
    for (;;) {
      // Never leave a sliver of a step for the end of the span.
      let h = Math.min(this.h, this.longest), last = false;
      if (h >= span * (1 - 1e-12)) { h = span; last = true; }
      const t = this.t;
      for (let i = 0; i < size; i++) stage[i] = y[i] + h * A21 * k1[i];
      f(t + C2 * h, stage, k2);
      for (let i = 0; i < size; i++) stage[i] = y[i] + h * (A31 * k1[i] + A32 * k2[i]);
      f(t + C3 * h, stage, k3);
      for (let i = 0; i < size; i++) stage[i] = y[i] + h * (A41 * k1[i] + A42 * k2[i] + A43 * k3[i]);
      f(t + C4 * h, stage, k4);
      for (let i = 0; i < size; i++) stage[i] = y[i] + h * (A51 * k1[i] + A52 * k2[i] + A53 * k3[i] + A54 * k4[i]);
      f(t + C5 * h, stage, k5);
      for (let i = 0; i < size; i++) stage[i] = y[i] + h * (A61 * k1[i] + A62 * k2[i] + A63 * k3[i] + A64 * k4[i] + A65 * k5[i]);
      f(t + h, stage, k6);
      for (let i = 0; i < size; i++) next[i] = y[i] + h * (B1 * k1[i] + B3 * k3[i] + B4 * k4[i] + B5 * k5[i] + B6 * k6[i]);
      f(t + h, next, k7);
      this.evaluations += 6;

      let error = 0;
      for (let i = 0; i < size; i++) {
        const e = h * (E1 * k1[i] + E3 * k3[i] + E4 * k4[i] + E5 * k5[i] + E6 * k6[i] + E7 * k7[i]);
        error += (e / this.scale(i, y[i], next[i])) ** 2;
      }
      error = Math.sqrt(error / size);
      const factor = error > 0 ? Math.min(GROW, Math.max(SHRINK, SAFETY * error ** -0.2)) : GROW;
      if (!(error <= 1)) {
        // Too coarse (or not a number at all): try again, shorter.
        this.h = h * (Number.isFinite(error) ? Math.min(1, factor) : SHRINK);
        this.rejected++;
        if (this.h < 1e-14 * Math.max(1, Math.abs(t))) throw new Error('The step size underflowed at t = ' + t);
        continue;
      }

      const [r1, r2, r3, r4, r5] = this.dense;
      for (let i = 0; i < size; i++) {
        const change = next[i] - y[i], bend = h * k1[i] - change;
        r1[i] = y[i]; r2[i] = change; r3[i] = bend;
        r4[i] = change - h * k7[i] - bend;
        r5[i] = h * (D1 * k1[i] + D3 * k3[i] + D4 * k4[i] + D5 * k5[i] + D6 * k6[i] + D7 * k7[i]);
      }
      y.set(next);
      k1.set(k7);
      this.from = t; this.taken = h;
      this.t = last ? until : t + h;
      // A step cut short by `until` says nothing about the size the problem allows.
      if (!last || factor < 1) this.h = h * factor;
      return true;
    }
  }

  /** The solution at any t inside the last accepted step. */
  at(t: number, out = new Float64Array(this.size)) {
    const [r1, r2, r3, r4, r5] = this.dense;
    const s = this.taken > 0 ? (t - this.from) / this.taken : 1, c = 1 - s;
    for (let i = 0; i < this.size; i++) out[i] = r1[i] + s * (r2[i] + c * (r3[i] + s * (r4[i] + c * r5[i])));
    return out;
  }

  /**
   * Where `event` first crosses zero inside the last accepted step, given it
   * has opposite signs at the step's ends: bisection on the interpolant, to
   * within `within` of t. Leaves the state at the crossing in `out`.
   */
  crossing(event: (t: number, y: Float64Array) => number, out = new Float64Array(this.size), within = 1e-6) {
    let lo = this.from, hi = this.from + this.taken;
    const rising = event(lo, this.at(lo, out)) < 0;
    while (hi - lo > within) {
      const mid = (lo + hi) / 2;
      if ((event(mid, this.at(mid, out)) < 0) === rising) lo = mid;
      else hi = mid;
    }
    this.at(hi, out);
    return hi;
  }
}

/** The solution of y' = f(t, y) at `until`, from y at t. */
export function solve(f: Derivative, t: number, y: ArrayLike<number>, until: number, tolerance?: Tolerance) {
  const solver = new Dopri5(f, y.length, tolerance).start(t, y);
  while (solver.step(until));
  return solver.y;
}
