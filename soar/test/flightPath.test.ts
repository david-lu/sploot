import { describe, expect, it } from 'vitest';
import { BRAKE_DRAG } from '../src/aero';
import { type Controls, type Flyer } from '../src/flight';
import { FLIGHT_SIZE, FLIGHT_TOLERANCE, FORWARD, POS, UP, VEL, flightEquations, type Held } from '../src/flightPath';
import { Dopri5 } from '../src/ode';
import { type Vec3, type World } from '../src/world';
import { empty, flying, keys, openSky, tallest, onLine } from './helpers';

/** The controls as the equations hold them. */
const held = (c: Controls): Held => ({ right: c.moveRight, pull: -c.moveForward, brake: !!c.brake, tuck: c.shift, up: [0, 1, 0] });

/** Fly the game's own step at `rate` Hz and integrate the equations from the same start. Returns how far apart they end (m). */
function apart(start: () => Flyer, c: Controls, seconds: number, rate = 120, w: World = empty) {
  const f = start();
  const solver = new Dopri5(flightEquations(w, held(c)), FLIGHT_SIZE, FLIGHT_TOLERANCE).start(0, f.flightState());
  while (solver.step(seconds));
  for (let i = 0; i < Math.round(seconds * rate); i++) f.step(c, 1 / rate);
  const y = solver.y;
  return { gap: Math.hypot(f.pos[0] - y[POS], f.pos[1] - y[POS + 1], f.pos[2] - y[POS + 2]), f, y, solver };
}

/** In a steady glide with the brake and tuck free to act (each needs its key let go once first). */
const glide = (pos: Vec3 = [0, 5000, 0], vel: Vec3 = [0, -14, 58]) => () => {
  const f = flying(empty, pos, vel);
  for (let i = 0; i < 12 * 120; i++) f.step(keys(), 1 / 120);
  return f;
};

describe("Fey's flight as differential equations", () => {
  const cases: [string, Controls][] = [
    ['hands off', keys()],
    ['diving', keys({ forward: true })],
    ['flaring', keys({ back: true })],
    ['banking', keys({ right: true })],
    ['a climbing turn', keys({ back: true, left: true })],
    ['braking', keys({ brake: true })],
    ['tucked', keys({ shift: true })],
    ['a braked turn', keys({ brake: true, left: true })],
  ];

  it.each(cases)('agrees with the stepped flight: %s', (_name, c) => {
    // Four seconds covers some 250 m. The game's step is first order, so the gap is its own error.
    const { gap, f, y } = apart(glide(), c, 4);
    expect(gap).toBeLessThan(2);
    expect(Math.hypot(f.vel[0] - y[VEL], f.vel[1] - y[VEL + 1], f.vel[2] - y[VEL + 2])).toBeLessThan(1);
    expect(f.bodyForward[0] * y[FORWARD] + f.bodyForward[1] * y[FORWARD + 1] + f.bodyForward[2] * y[FORWARD + 2]).toBeGreaterThan(0.995);
    expect(f.bodyUp[0] * y[UP] + f.bodyUp[1] * y[UP + 1] + f.bodyUp[2] * y[UP + 2]).toBeGreaterThan(0.97);
  });

  it.each(cases)('is what the stepped flight converges to as its step shrinks: %s', (_name, c) => {
    // Eight times the steps, an eighth of the gap.
    const coarse = apart(glide(), c, 3, 120).gap, fine = apart(glide(), c, 3, 960).gap;
    expect(fine).toBeLessThan(0.25);
    if (coarse > 0.05) expect(fine).toBeLessThan(coarse / 6);
  });

  it('follows a pull-out from a vertical dive and a tumble recovering into flight', () => {
    expect(apart(() => flying(empty, [0, 5000, 0], [0, -80, 2]), keys(), 5).gap).toBeLessThan(2.5);
    const upset = () => {
      const f = flying(empty, [0, 5000, 0], [5, -30, 40]);
      f.bodyForward = [0.6, 0, 0.8]; f.bodyUp = [0, -1, 0];
      return f;
    };
    expect(apart(upset, keys(), 3).gap).toBeLessThan(2.5);
  });

  it('rides a stream the way the stepped flight does', () => {
    const start = () => onLine(tallest('thermal'), 55, 8);
    const { gap } = apart(start, keys(), 2.5, 120, openSky);
    expect(gap).toBeLessThan(2.5);
  });

  it('bears out the landing guide\'s closed form for braking, to a few percent', () => {
    // The guide times an approach by dv/dt = -BRAKE_DRAG v² along the ground alone, the brake open at once.
    const f = glide()();
    const solver = new Dopri5(flightEquations(empty, held(keys({ brake: true }))), FLIGHT_SIZE, FLIGHT_TOLERANCE).start(0, f.flightState());
    const from = f.pos[2], speed = f.vel[2];
    for (const t of [1, 2, 3, 4]) {
      while (solver.step(t));
      const guide = Math.log1p(BRAKE_DRAG * speed * t) / BRAKE_DRAG;
      expect(Math.abs(solver.y[POS + 2] - from - guide) / guide).toBeLessThan(0.06);
    }
  });

  it('takes a few dozen evaluations for a path the game takes hundreds of steps over', () => {
    const { solver } = apart(glide(), keys({ brake: true }), 4);
    expect(solver.evaluations).toBeLessThan(260);
  });
});

describe('where she will come down', () => {
  /** A field 4 km across, the top at 100. */
  const field: World = { ...empty, blocks: [{ kind: 'platform', min: [-2000, 94, -2000], max: [2000, 100, 2000] }], spawn: { pos: [0, 100, 0], yaw: 0 } };
  /** Her first prediction with these controls, and where and when she then meets the field. */
  const flown = (pos: Vec3, vel: Vec3, c: Controls) => {
    const f = flying(field, pos, vel);
    f.step(c, 1 / 120);
    const said = f.touchdown, when = f.landIn;
    let t = 1 / 120;
    for (; t < 8 && f.mode === 'flying'; t += 1 / 120) f.step(c, 1 / 120);
    return { said, when, f, t };
  };

  it.each([
    ['a glide', [0, 160, 0], [0, -14, 58], keys()],
    ['a steep dive she pulls out of by herself', [0, 190, 0], [0, -60, 35], keys()],
    ['a held dive', [0, 190, 0], [0, -14, 58], keys({ forward: true })],
    ['a banked descent', [0, 130, 0], [0, -14, 58], keys({ right: true })],
  ] as [string, Vec3, Vec3, Controls][])('predicts the touchdown of %s to within a stride and a few steps', (_name, pos, vel, c) => {
    const { said, when, f, t } = flown(pos, vel, c);
    expect(said).not.toBeNull();
    expect(f.mode).not.toBe('flying');
    expect(Math.hypot(f.pos[0] - said![0], f.pos[2] - said![2])).toBeLessThan(2.5);
    expect(Math.abs(t - when)).toBeLessThan(0.06);
  });

  it('counts down to the same point between solutions', () => {
    const f = flying(field, [0, 160, 0], [0, -14, 58]);
    f.step(keys(), 1 / 120);
    const spot = f.touchdown, first = f.landIn;
    for (let i = 1; i <= 10; i++) {
      f.step(keys(), 1 / 120);
      expect(f.touchdown).toBe(spot);
      expect(f.landIn).toBeCloseTo(first - i / 120, 9);
      expect(Math.abs(f.landHeight - (f.pos[1] - 100))).toBeLessThan(0.2);
    }
    for (let i = 0; i < 10; i++) f.step(keys(), 1 / 120);
    expect(f.touchdown).not.toBe(spot);
    expect(Math.hypot(f.touchdown![0] - spot![0], f.touchdown![2] - spot![2])).toBeLessThan(0.3);
  });

  it.each([
    ['a fast, flat start that floats on', [0, 112, 0], [0, -3, 75], keys()],
    ['a held flare that climbs away', [0, 108, 0], [0, -14, 58], keys({ back: true })],
  ] as [string, Vec3, Vec3, Controls][])('sees no landing ahead of %s, where a straight line would meet the ground', (_name, pos, vel, c) => {
    expect((pos[1] - 100.74) / -vel[1]).toBeLessThan(4);
    const { said, f } = flown(pos, vel, c);
    expect(said).toBeNull();
    expect(f.mode).toBe('flying');
  });
});
