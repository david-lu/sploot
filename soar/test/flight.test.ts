import { beforeAll, describe, expect, it } from 'vitest';
import { Flyer, LANDING_TIME, NOCLIP_FAST, NOCLIP_SLOW, NOCLIP_SPEED, RECOVER_TIME, landingFor, impactCost, SCRAPE_SPEED, KNOCKOUT_SPEED } from '../src/flight';
import { HERO_HEIGHT } from '../src/figureSize';
import { RAG_POINTS, Ragdoll, ragdollReady, type RagName } from '../src/ragdoll';
import { sampleUpdraft, streamAt, type Vec3, type World } from '../src/world';
import { DT, STANCE, openSky, climb, deg, dot, empty, flying, gliding, heading, keys, len, onLine, run, tallest, world, wrap } from './helpers';

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** A flat field with one big platform over it. */
const field: World = { ...world, updrafts: [], blocks: [{ kind: 'platform', min: [-200, 94, -200], max: [200, 100, 200] }], spawn: { pos: [0, 100, 0], yaw: 0 } };

describe('on foot', () => {
  it('starts standing on the tower', () => {
    const f = new Flyer(world);
    expect(f.mode).toBe('ground');
    run(f, 1);
    expect(f.mode).toBe('ground');
    expect(len(f.vel)).toBeLessThan(0.01);
    expect(f.pos[1]).toBeCloseTo(world.spawn.pos[1] + f.hip, 3);
  });

  it('runs across the seam between two roofs side by side, and down a small step, without leaving her feet', () => {
    // Two roofs meeting at x = 0, the second with a step down 0.4 m along it, and the last a 3 m drop.
    const roofs: World = { ...world, updrafts: [], spawn: { pos: [-20, 100, 0], yaw: Math.PI / 2 }, blocks: [
      { kind: 'rock', min: [-40, 90, -10], max: [0, 100, 10] },
      { kind: 'rock', min: [0, 90, -10], max: [20, 100, 10] },
      { kind: 'rock', min: [20, 90, -10], max: [40, 99.6, 10] },
      { kind: 'rock', min: [40, 90, -10], max: [80, 96.6, 10] },
    ] };
    const f = new Flyer(roofs);
    let left = Infinity;
    // (Sprinting along +x, over the seam at 0 and the step at 20: on her feet all the way, until the drop at 40.)
    run(f, 8, keys({ forward: true, shift: true, cameraYaw: Math.PI / 2 }), (g) => { if (g.mode !== 'ground') { left = g.pos[0]; return true; } return false; });
    expect(left).toBeGreaterThan(39);
  });

  it('walks where the camera looks, and turns to face it', () => {
    for (const yaw of [0, 1.2, -2.5]) {
      const f = new Flyer(field);
      run(f, 1.5, keys({ forward: true, cameraYaw: yaw }));
      expect(wrap(heading(f.vel) - yaw)).toBeCloseTo(0, 2);
      expect(wrap(f.yaw - yaw)).toBeCloseTo(0, 1);
    }
  });

  it('walks slower than it runs, runs slower than it sprints', () => {
    const pace = (held: object) => { const f = new Flyer(field); run(f, 1.5, keys({ forward: true, ...held })); return Math.hypot(f.vel[0], f.vel[2]); };
    const walk = pace({ walk: true }), jog = pace({}), sprint = pace({ shift: true });
    expect(walk).toBeGreaterThan(0.5);
    expect(jog).toBeGreaterThan(walk + 0.5);
    expect(sprint).toBeGreaterThan(jog + 0.5);
  });

  it('jumps and comes down where it stood', () => {
    const f = new Flyer(field), y0 = f.pos[1];
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
    let top = y0;
    const t = run(f, 3, keys(), (g) => { top = Math.max(top, g.pos[1]); return g.mode === 'ground'; });
    expect(t).toBeLessThan(1.5);
    expect(top - y0).toBeGreaterThan(0.8);
    expect(f.pos[1]).toBeCloseTo(y0, 2);
    expect(f.landing).toBe('soft');
  });

  it('takes another step after a running jump with the keys released', () => {
    const f = new Flyer(field);
    run(f, 1, keys({ forward: true }));
    f.step(keys({ forward: true, jump: true }), DT);
    run(f, 2, keys(), g => g.mode === 'ground');
    expect(f.landing).toBe('run');
    expect(f.flightLanding).toBe(false);
    const z = f.pos[2];
    run(f, 1);
    expect(f.pos[2] - z).toBeGreaterThan(0.8);
    expect(len(f.vel)).toBeLessThan(0.05);
  });

  it.each([0.02, 0.6])('limits a jump to %s m of headroom without pushing her out sideways', gap => {
    const ceiling = HERO_HEIGHT + gap;
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 },
      blocks: [{ kind: 'rock', min: [-4, ceiling, -4], max: [4, ceiling + 0.1, 4] }] });
    run(f, 1, (_, t) => keys({ jump: t === 0 }), g => g.vel[1] <= 0);
    expect(f.pos[1] - f.hip).toBeCloseTo(gap, 2);
    expect(f.vel[1]).toBe(0);
    run(f, 1);
    expect(f.mode).toBe('ground');
    expect(f.pos).toEqual([0, f.hip, 0]);
  });

  it('offers the wingsuit only when a second jump can open it', () => {
    const f = new Flyer(field);
    f.step(keys({ jump: true }), DT);
    expect(f.canOpenSuit).toBe(false);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('air');
    f.pos[1] = 110;
    expect(f.canOpenSuit).toBe(true);
    f.step(keys({ jump: true }), DT);
    expect(f.mode).toBe('flying');
    expect(f.canOpenSuit).toBe(false);
  });

  it('runs off the tower, falls, and the suit opens by itself', () => {
    const f = new Flyer(world);
    const t = run(f, 15, keys({ forward: true, shift: true, cameraYaw: world.spawn.yaw }), (g) => g.mode === 'flying');
    expect(f.mode).toBe('flying');
    expect(t).toBeLessThan(15);
    run(f, 0.5);
    expect(f.suit).toBeGreaterThan(0.9);
  });
});

describe('gliding in still air', () => {
  it('settles into a steady glide', () => {
    const f = gliding();
    const before = [...f.vel];
    run(f, 2);
    expect(Math.abs(len(f.vel) - len(before as Vec3))).toBeLessThan(0.5);
    const ratio = Math.hypot(f.vel[0], f.vel[2]) / -f.vel[1];
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(5.5);
    expect(f.airspeed * 3.6).toBeGreaterThan(170);
    expect(f.airspeed * 3.6).toBeLessThan(260);
  });

  it('flies straight with no keys held', () => {
    const f = gliding();
    expect(Math.abs(f.pos[0])).toBeLessThan(1);
    expect(Math.abs(f.bank)).toBeLessThan(0.01);
    expect(Math.abs(f.slip)).toBeLessThan(0.01);
    expect(len(f.omega)).toBeLessThan(0.02);
  });

  it('her nose sits above her path by the angle of attack she holds', () => {
    const f = gliding();
    expect(f.alpha).toBeCloseTo(f.aoa, 2);
    expect(Math.asin(f.bodyForward[1]) - climb(f.vel)).toBeCloseTo(f.aoa, 2);
  });

  it('W dives faster, S flares slower, Space brakes', () => {
    const base = gliding().airspeed;
    const dive = gliding(); run(dive, 8, keys({ forward: true }));
    const flare = gliding(); run(flare, 8, keys({ back: true }));
    const brake = gliding(); run(brake, 5, keys({ brake: true }));
    expect(dive.airspeed).toBeGreaterThan(base * 1.35);
    expect(dive.vel[1]).toBeLessThan(-60);
    expect(flare.airspeed).toBeLessThan(base * 0.75);
    expect(brake.airspeed).toBeLessThan(base * 0.6);
    expect(brake.airBrake).toBeGreaterThan(0.95);
  });

  it('Shift tucks: less drag, less lift, faster', () => {
    const base = gliding().airspeed;
    const f = gliding(); run(f, 6, keys({ shift: true }));
    expect(f.tuck).toBeGreaterThan(0.95);
    expect(f.airspeed).toBeGreaterThan(base * 1.15);
  });

  it('pulls out of a vertical dive by itself', () => {
    const f = flying(empty, [0, 5000, 0], [0, -50, 2]);
    run(f, 10);
    expect(deg(climb(f.vel))).toBeGreaterThan(-25);
  });
});

describe('turning', () => {
  const turn = (key: 'left' | 'right') => {
    const f = gliding(), h0 = heading(f.vel);
    let turned = 0, last = h0, slip = 0;
    run(f, 4, (g) => { const h = heading(g.vel); turned += wrap(h - last); last = h; slip = Math.max(slip, Math.abs(g.slip)); return keys({ [key]: true }); });
    return { f, turned, slip };
  };

  it('D banks and turns right, A left, the same amount', () => {
    const r = turn('right'), l = turn('left');
    expect(r.f.bank).toBeGreaterThan(0.8);
    expect(l.f.bank).toBeLessThan(-0.8);
    // (Looking along +z, right is -x: the heading falls.)
    expect(r.turned).toBeLessThan(-2);
    expect(l.turned).toBeGreaterThan(2);
    expect(r.turned).toBeCloseTo(-l.turned, 3);
    expect(r.f.bank).toBeCloseTo(-l.f.bank, 3);
  });

  it('she goes where she points: hardly any sideslip in a turn', () => {
    expect(deg(turn('right').slip)).toBeLessThan(8);
  });

  it('levels out when the key is let go', () => {
    const { f } = turn('right');
    run(f, 3);
    expect(Math.abs(f.bank)).toBeLessThan(0.05);
    expect(Math.abs(f.spin)).toBeLessThan(0.02);
    const h = heading(f.vel);
    run(f, 1);
    expect(Math.abs(wrap(heading(f.vel) - h))).toBeLessThan(0.02);
  });

  it('a turn has momentum: it builds, it does not start at full rate', () => {
    const f = gliding();
    run(f, 0.15, keys({ right: true }));
    const early = Math.abs(f.spin);
    run(f, 2, keys({ right: true }));
    expect(early).toBeLessThan(Math.abs(f.spin) * 0.35);
  });

  it('turns through a right angle in two seconds and coasts less than half that on release', () => {
    const f = gliding(), start = heading(f.vel);
    run(f, 2, keys({ right: true }));
    const release = heading(f.vel);
    expect(deg(wrap(start - release))).toBeGreaterThan(90);
    run(f, 3);
    expect(Math.abs(deg(wrap(heading(f.vel) - release)))).toBeLessThan(45);
  });
});

describe('her attitude', () => {
  it('stays a proper frame through anything the keys can do', () => {
    const f = gliding();
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let held = keys();
    run(f, 60, (g, t) => {
      if (Math.round(t / DT) % 40 === 0) held = keys({ forward: rnd() < 0.3, back: rnd() < 0.3, left: rnd() < 0.4, right: rnd() < 0.4, shift: rnd() < 0.2, brake: rnd() < 0.2 });
      expect(len(g.bodyForward)).toBeCloseTo(1, 6);
      expect(len(g.bodyUp)).toBeCloseTo(1, 6);
      expect(Math.abs(dot(g.bodyForward, g.bodyUp))).toBeLessThan(1e-6);
      return held;
    }, (g) => g.mode !== 'flying');
    expect([...f.pos, ...f.vel, ...f.omega, f.bank, f.alpha, f.slip].every(Number.isFinite)).toBe(true);
  });

  it('weathervanes: knocked sideways to her motion, she comes round to face it', () => {
    const f = gliding();
    // (Her nose swung 80° off to one side.)
    const a = 1.4, [x, , z] = f.bodyForward, c = Math.cos(a), s = Math.sin(a);
    f.bodyForward = [x * c + z * s, f.bodyForward[1], -x * s + z * c];
    const k = dot(f.bodyUp, f.bodyForward);
    const u: Vec3 = [f.bodyUp[0] - f.bodyForward[0] * k, f.bodyUp[1] - f.bodyForward[1] * k, f.bodyUp[2] - f.bodyForward[2] * k], ul = len(u), fl = len(f.bodyForward);
    f.bodyUp = [u[0] / ul, u[1] / ul, u[2] / ul]; f.bodyForward = [f.bodyForward[0] / fl, f.bodyForward[1] / fl, f.bodyForward[2] / fl];
    run(f, DT);
    expect(Math.abs(f.slip)).toBeGreaterThan(1);
    run(f, 3);
    expect(Math.abs(f.slip)).toBeLessThan(0.05);
    expect(Math.abs(f.bank)).toBeLessThan(0.1);
  });

  it('rights herself from upside down', () => {
    const f = gliding();
    f.bodyUp = [-f.bodyUp[0], -f.bodyUp[1], -f.bodyUp[2]];
    run(f, 4);
    expect(f.bodyUp[1]).toBeGreaterThan(0.8);
    expect(f.alpha).toBeCloseTo(f.aoa, 1);
  });

  it('rotation has diminishing returns: however far out she is, she is never whipped round', () => {
    let worst = 0;
    for (const flip of [[1, 0, 0], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as Vec3[]) {
      const f = gliding();
      const up: Vec3 = Math.abs(flip[1]) > 0.9 ? [1, 0, 0] : [0, -1, 0];
      f.bodyForward = flip; f.bodyUp = cross(cross(flip, up), flip);
      run(f, 3, keys({ left: true, back: true }), (g) => { worst = Math.max(worst, len(g.omega)); return false; });
    }
    expect(worst).toBeGreaterThan(1);
    expect(worst).toBeLessThan(4.5);
  });

  it('a small push turns her in proportion, a huge one not much more', () => {
    // (Twice the error near level gives about twice the rate; far out it levels off.)
    const rate = (a: number) => {
      const f = gliding(), r = cross(f.bodyForward, f.bodyUp), c = Math.cos(a), s = Math.sin(a);
      f.bodyUp = [f.bodyUp[0] * c + r[0] * s, f.bodyUp[1] * c + r[1] * s, f.bodyUp[2] * c + r[2] * s];
      let w = 0;
      run(f, 0.6, keys(), (g) => { w = Math.max(w, len(g.omega)); return false; });
      return w;
    };
    const small = rate(0.1), twice = rate(0.2), big = rate(1.4), bigger = rate(2.8);
    expect(twice / small).toBeGreaterThan(1.7);
    expect(bigger / big).toBeLessThan(1.4);
  });
});

describe('riding updrafts', () => {
  it('a line carries her up it', () => {
    for (const kind of ['rail', 'staircase', 'column'] as const) {
      const f = onLine(tallest(kind)), y0 = f.pos[1];
      // (Hands off, it has her for the first few seconds; round a bend it's hers to stay on after that, by steering.)
      run(f, 3);
      expect(f.mode, kind).toBe('flying');
      expect(f.pos[1] - y0, kind).toBeGreaterThan(60);
      expect(f.lift, kind).toBeGreaterThan(5);
      expect(f.updraft?.kind, kind).toBe(kind);
      run(f, 3);
      expect(f.mode, kind).toBe('flying');
      expect(f.pos[1] - y0, kind).toBeGreaterThan(120);
    }
  });

  it('her nose comes up with her path: carried up, she points up', () => {
    for (const kind of ['rail', 'staircase', 'column'] as const) {
      const f = onLine(tallest(kind));
      run(f, 2);
      run(f, 4, keys(), (g) => {
        if (g.nearLine < 0.5) return false;
        const nose = Math.asin(g.bodyForward[1]), path = climb(g.vel);
        expect(path, kind).toBeGreaterThan(0);
        expect(nose, kind).toBeGreaterThan(path);
        expect(deg(nose - path), kind).toBeLessThan(25);
        return false;
      });
    }
    const f = onLine(tallest('rail'));
    run(f, 4);
    expect(deg(Math.asin(f.bodyForward[1]))).toBeGreaterThan(50);
  });

  it('she leans into the curve a line carries her round, and not in still air', () => {
    const f = onLine(tallest('staircase'));
    let lean = 0, n = 0;
    run(f, 8, keys(), (g) => {
      if (Math.abs(g.ride) > 0.15) { lean += Math.sign(g.ride) === Math.sign(g.bank) ? 1 : 0; n++; }
      return false;
    });
    expect(n).toBeGreaterThan(100);
    expect(lean / n).toBeGreaterThan(0.7);
    expect(Math.abs(gliding().ride)).toBe(0);
  });

  it('the player keeps control: on any line, a held bank turns her that way from where the line would take her', () => {
    const turned = (f: Flyer, held: object) => {
      let sum = 0, last = heading(f.vel);
      run(f, 2, (g) => { const h = heading(g.vel); sum += wrap(h - last); last = h; return keys(held); });
      return sum;
    };
    const still = Math.abs(turned(gliding(), { left: true }));
    for (const kind of ['rail', 'staircase', 'column', 'ribbon', 'twister', 'thermal', 'pulse'] as const) {
      const start = () => { const f = onLine(tallest(kind)); run(f, 1); return f; };
      const free = turned(start(), {});
      // (A low bar, and known: a line drags her back toward its own way hard, so against its curve she gets as little as a tenth of her still-air turn in the first two seconds.)
      const share = 0.08;
      expect(turned(start(), { left: true }) - free, `${kind} left`).toBeGreaterThan(still * share);
      expect(turned(start(), { right: true }) - free, `${kind} right`).toBeLessThan(-still * share);
    }
  });

  it('and takes her off the line she was on', () => {
    for (const kind of ['rail', 'staircase', 'jet'] as const) {
      const u = tallest(kind), pts = u.points.map(p => p.pos), f = onLine(u);
      run(f, 1.5);
      const away = (g: Flyer) => Math.min(...pts.map((p) => Math.hypot(p[0] - g.pos[0], p[1] - g.pos[1], p[2] - g.pos[2])));
      const t = run(f, 8, keys({ right: true }), (g) => away(g) > 60);
      expect(t, kind).toBeLessThan(8);
    }
  });

  it('holding nothing is never faster than flying it: no reward for letting go', () => {
    // (Steering along the line gains at least as much height as hands off, within a little.)
    const u = tallest('column'), pts = u.points.map(p => p.pos);
    const along = (g: Flyer) => {
      let best = Infinity, bi = 0;
      for (let j = 0; j < pts.length; j++) { const p = pts[j], d = Math.hypot(p[0] - g.pos[0], p[1] - g.pos[1], p[2] - g.pos[2]); if (d < best) { best = d; bi = j; } }
      const a = pts[Math.min(pts.length - 1, bi + 4)], e = wrap(Math.atan2(a[0] - g.pos[0], a[2] - g.pos[2]) - heading(g.vel));
      return keys({ left: e > 0.08, right: e < -0.08 });
    };
    const steered = onLine(u), free = onLine(u), y0 = free.pos[1];
    run(steered, 12, along); run(free, 12);
    expect(steered.pos[1] - y0).toBeGreaterThan((free.pos[1] - y0) * 0.9);
  });

  it('she is not flung about: a line never spins her fast', () => {
    for (const kind of ['rail', 'staircase', 'column', 'ribbon', 'twister', 'thermal', 'pulse'] as const) {
      const f = onLine(tallest(kind));
      let worst = 0;
      run(f, 10, keys(), (g) => { worst = Math.max(worst, len(g.omega)); return g.mode !== 'flying'; });
      expect(worst, kind).toBeLessThan(3);
    }
  });

  it('nothing holds her: let go anywhere on any updraft, she is never left hanging in the air', () => {
    // Start near the foot and the top, both on the axis and inside the rotating air.
    let runs = 0;
    for (const u of world.updrafts) for (const radius of [0, 0.65]) for (const at of [8, u.points.length - 12]) {
      const { pos, tangent: t, width } = sampleUpdraft(u, at);
      const k = radius * width / Math.hypot(t[0], t[2]);
      const start: Vec3 = [pos[0] + k * t[2], pos[1], pos[2] - k * t[0]];
      const f = flying(openSky, start, [t[0] * 55, t[1] * 55, t[2] * 55]);
      let slow = 0, worst = 0;
      run(f, 40, keys(), (g) => { slow = g.airspeed < 6 ? slow + DT : 0; worst = Math.max(worst, slow); return g.mode !== 'flying'; });
      // (Thrown up out of a jet she stalls at the top of her arc for a second; that's all.)
      expect(worst, `${u.kind} at ${Math.round(pos[0])},${Math.round(pos[2])} r=${radius}`).toBeLessThan(2);
      runs++;
    }
    expect(runs).toBeGreaterThan(300);
  }, 60000);

  it('at rest at the top of a line, it does not hold her up', () => {
    for (const u of world.updrafts) {
      const p = u.points.at(-1)!.pos;
      for (const dy of [0, 6, 20]) {
        const up = streamAt({ ...world, updrafts: [u] }, p[0], p[1] + dy, p[2], [0, 0, 0]).accel[1];
        expect(up, u.kind).toBeLessThan(9.81 * 0.8);
      }
    }
  });

  it('outside the updraft she glides as in still air', () => {
    const u = tallest('column'), { pos, width } = u.points[Math.floor(u.points.length / 2)];
    const start: Vec3 = [pos[0] + width * 3, pos[1], pos[2]];
    const a = flying({ ...empty, updrafts: [u] }, start, [58, -14, 0]);
    const b = flying(empty, start, [58, -14, 0]);
    run(a, 1); run(b, 1);
    expect(a.nearLine).toBe(0);
    expect(a.pos).toEqual(b.pos);
  });
});

describe('landing', () => {
  const land = (vel: Vec3, w: World = field) => {
    const f = flying(w, [0, 103, 0], vel);
    run(f, 3, keys(), (g) => g.mode !== 'flying');
    return f;
  };

  it('steps down, runs out or rolls with increasing speed on a clear approach', () => {
    for (const [forward, sink, how] of [[1, 2, 'brace'], [9, 2, 'run'], [22, 3, 'run'], [42, 4, 'run'], [60, 8, 'roll'], [60, 2, 'roll']] as const) {
      const f = land([0, -sink, forward]);
      expect(f.mode).toBe('ground');
      expect(f.landing).toBe(how);
      expect(f.landAs).toBe(how);
      expect(f.landingWarning).toBeNull();
    }
  });

  it('predicts a tucked roll for a steep glide below the hard fall threshold', () => {
    const f = land([0, -2, 7]);
    expect(f.landing).toBe('roll');
    expect(f.rollStyle).toBe('tuck');
    expect(f.landDrop).toBeLessThan(8);
    expect(f.landingAngle).toBeGreaterThan(40 * Math.PI / 180);
    // Same sink rate with more forward travel, or an ordinary running jump.
    expect(landingFor(Math.hypot(10, 6), 6)).toBe('run');
    expect(landingFor(Math.hypot(6, 6), 6)).toBe('roll');
    expect(landingFor(Math.hypot(6, 6), 6, false)).toBe('run');
    expect(landingFor(Math.hypot(3, 6), 6)).toBe('brace');
    expect(landingFor(Math.hypot(4, 4), 4)).toBe('run');
  });

  it('brakes over more steps with more forward speed, even without input', () => {
    const distance = (speed: number) => {
      const f = land([0, -3, speed]), z = f.pos[2];
      expect(f.landing).toBe('run');
      expect(f.busy).toBe(false);
      run(f, 0.35);
      expect(f.vel[2]).toBeGreaterThan(f.runSpeed);
      run(f, 1.5);
      expect(len(f.vel)).toBeLessThan(0.05);
      return f.pos[2] - z;
    };
    const slower = distance(18), faster = distance(42);
    expect(slower).toBeGreaterThan(2);
    expect(faster).toBeGreaterThan(slower + 1);
    expect(faster).toBeLessThan(5.5);
  });

  it('can steer the first stride and keep running out of it', () => {
    const f = land([0, -3, 22]);
    run(f, 0.1, keys({ left: true }));
    expect(f.vel[0]).toBeGreaterThan(0);
    expect(f.vel[2]).toBeGreaterThan(f.runSpeed);
    run(f, 1, keys({ forward: true }));
    expect(f.vel[2]).toBeCloseTo(f.runSpeed, 1);
  });

  it('reserves both hand plants for a nearly stationary touchdown', () => {
    expect(landingFor(Math.hypot(1, 2), 2)).toBe('soft');
    expect(landingFor(Math.hypot(1, 3), 3)).toBe('fourpoint');
    expect(landingFor(Math.hypot(2, 3), 3)).toBe('brace');
    expect(landingFor(5, 5)).toBe('brace');
    expect(landingFor(12, 9)).toBe('roll');
    expect(landingFor(35, 14)).toBe('roll');
    expect(landingFor(45, 14)).toBe('roll');
    expect(landingFor(15, 13)).toBe('roll');
    const f = land([0, -7, 10]);
    expect(f.landing).toBe('roll');
    expect(f.rollStyle).toBe('tuck');
    expect(f.busy).toBe(true);
    run(f, LANDING_TIME.roll + 0.1);
    expect(f.busy).toBe(false);
  });

  it('a crash on a platform earns no checkpoint, with or without the suit', () => {
    const f = new Flyer(field);
    f.pos = [0, 100 + f.hip + 2, 0]; f.vel = [0, -20, 0];
    (f as unknown as { mode: string }).mode = 'air';
    run(f, 4, keys(), (g) => g.mode !== 'air');
    expect(f.mode).toBe('crashed');
    expect(f.message).toMatch(/crash landing/i);
    const g = land([0, -20, 8]);
    expect(g.mode).toBe('crashed');
    expect(g.message).toMatch(/crash landing/i);
    for (const flyer of [f, g]) {
      expect(flyer.checkpoint).toBe(field.spawn);
      expect(flyer.landed.size).toBe(0);
      expect(flyer.justLanded).toBeNull();
    }
  });

  it('limits total speed and sink independently, even on a shallow path', () => {
    expect(landingFor(64.9, 2)).toBe('roll');
    expect(landingFor(65, 2)).toBe('crash');
    expect(landingFor(60, 17.9)).toBe('roll');
    expect(landingFor(60, 18)).toBe('crash');
    for (const [forward, sink, warning] of [
      [70, 2, 'speed'], [55, 20, 'descent'], [20, 55, 'descent'],
    ] as const) {
      const f = land([0, -sink, forward]);
      expect(f.mode).toBe('crashed');
      expect(f.landAs).toBe('crash');
      expect(f.landingWarning).toBe(warning);
      expect(f.crashVel).toEqual(f.vel);
      expect(f.landed.size).toBe(0);
    }
  });

  it('folds and runs out of banked, inverted, sideways and backwards approaches at safe speeds', () => {
    for (const [up, forward] of [
      [[0.866, 0.5, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, 1]],
      [[0, 1, 0], [1, 0, 0]], [[0, 1, 0], [0, 0, -1]],
    ] as [Vec3, Vec3][]) {
      const f = flying(field, [0, 100.8, 0], [0, -4, 22]);
      f.bodyUp = up;
      f.bodyForward = forward;
      f.step(keys(), DT);
      expect(f.landAs).toBe('run');
      expect(f.landingWarning).toBeNull();
      expect(f.contactIn).toBeLessThan(f.foldLead);
      f.step(keys(), DT);
      expect(f.mode).toBe('ground');
      expect(f.landing).toBe('run');
      expect(f.yaw).toBeCloseTo(heading(f.vel), 3);
    }
  });

  it('accepts steep and vertical arrivals with and without the wingsuit', () => {
    for (const v of [[0, -14, 35], [0, -8, 2], [0, -12, 0]] as Vec3[]) {
      const f = land(v);
      expect(f.mode).toBe('ground');
      expect(f.landingWarning).toBeNull();
      expect(f.landed.size).toBe(1);
    }
    const jump = new Flyer(field);
    jump.mode = 'air';
    jump.pos = [0, 100 + jump.hip + 7.5, 0];
    run(jump, 4, keys(), g => g.mode !== 'air');
    expect(jump.landing).toBe('brace');
    expect(jump.landed.size).toBe(1);
  });

  it('clipping a roof edge hits the wall and never lifts her onto the platform', () => {
    const ledge: World = { ...world, updrafts: [], blocks: [{ kind: 'platform', min: [-50, 90, 20], max: [50, 100, 120] }], spawn: { pos: [0, 100, 50], yaw: 0 } };
    for (const below of [0.5, 1.5, 2, 4]) {
      const f = flying(ledge, [0, 100 - below, 10], [0, -0.5, 40]);
      run(f, 2, keys(), (g) => g.mode !== 'flying');
      expect(f.mode).toBe('crashed');
      expect(f.pos[2]).toBeLessThan(20);
      expect(f.landed.size).toBe(0);
    }
  });

  it('keeps flying when clearing an edge from below with room under the suit', () => {
    const f = flying(field, [0, 100.55, -200.1], [0, 3, 30]);
    f.step(keys(), DT);
    expect(f.pos[2]).toBeGreaterThan(-200);
    expect(f.mode).toBe('flying');
    expect(f.landed.size).toBe(0);
  });

  it('she cannot steer while she rolls, and sheds her speed', () => {
    const f = land([0, -8, 60]);
    expect(f.busy).toBe(true);
    const h = heading(f.vel);
    run(f, 0.5, keys({ left: true, forward: true, cameraYaw: 1.5 }));
    expect(wrap(heading(f.vel) - h)).toBeCloseTo(0, 3);
    run(f, LANDING_TIME.roll - 0.5 + 0.18);
    expect(f.busy).toBe(false);
    expect(len(f.vel)).toBeGreaterThan(3);
    run(f, 3);
    expect(len(f.vel)).toBeLessThan(0.5);
  });

  it('landing on a platform makes it the checkpoint', () => {
    const f = land([0, -3, 22]);
    expect(f.landed.size).toBe(1);
    expect(f.justLanded?.kind).toBe('platform');
    expect(f.checkpoint.pos[1]).toBe(100);
    f.pos = [500, 400, 500];
    f.respawn();
    expect(f.pos[1]).toBeCloseTo(100 + f.hip, 3);
    f.toTower();
    expect(f.checkpoint).toBe(field.spawn);
  });
});

describe('the auto-lander (Space held, coming in)', () => {
  /** A field 4 km across, the top at 100. */
  const wide: World = { ...world, updrafts: [], blocks: [{ kind: 'platform', min: [-2000, 94, -2000], max: [2000, 100, 2000] }], spawn: { pos: [0, 100, 0], yaw: 0 } };
  /** Space held (let go for a moment first, as it has to be once the suit's open), with any other keys. */
  const space = (held: object = {}) => (_f: Flyer, t: number) => keys(t < 0.05 ? {} : { brake: true, ...held });
  const come = (w: World, pos: Vec3, vel: Vec3, c: Parameters<typeof run>[2] = space()) => {
    const f = flying(w, pos, vel);
    run(f, 20, c, (g) => g.mode !== 'flying');
    return f;
  };

  it('brings her down on her feet, gently, from a glide or a dive', () => {
    for (const [pos, vel] of [[[0, 160, -1500], [0, -14, 58]], [[0, 130, -1500], [0, -14, 58]], [[0, 115, -1500], [0, -14, 58]], [[0, 160, -1500], [0, -35, 70]]] as [Vec3, Vec3][]) {
      const f = come(wide, pos, vel);
      expect(f.mode).toBe('ground');
      expect(f.landing).toBe('run');
      expect(f.landDrop).toBeLessThan(6);
    }
    // (Left alone, the same glide comes in at full speed and rolls.)
    expect(come(wide, [0, 160, -1500], [0, -14, 58], keys()).landing).toBe('roll');
  });

  it('the brake must have time to slow a steep dive before impact', () => {
    const f = come(wide, [0, 130, -1500], [0, -35, 70]);
    expect(f.mode).toBe('ground');
    expect(f.landDrop).toBeLessThan(11);
    const late = flying(wide, [0, 110, -1500], [0, -35, 70]);
    run(late, 1, space(), g => {
      expect(g.landingMarker).toBeNull();
      return g.mode !== 'flying';
    });
    expect(late.mode).toBe('crashed');
  });

  it('predicts touchdown immediately after releasing a strong dive', () => {
    const f = flying(wide, [0, 145, 0], [0, -14, 58]);
    f.diveStrength = 1.5;
    run(f, 0.3, keys({ forward: true }));
    const brake = keys({ brake: true });
    f.step(brake, DT);
    const marker = f.landingMarker;
    run(f, 6, brake, g => g.mode !== 'flying');
    expect(f.mode).toBe('ground');
    expect(marker).toEqual([f.pos[0], 100, f.pos[2]]);
  });

  it('lifts her over a roof edge she would have clipped, onto the roof', () => {
    const ledge: World = { ...world, updrafts: [], blocks: [{ kind: 'platform', min: [-50, 90, 20], max: [50, 100, 120] }], spawn: { pos: [0, 100, 50], yaw: 0 } };
    for (const [pos, vel] of [
      [[0, 97.5, -40], [0, -1, 40]], [[0, 99, -60], [0, -2, 55]],
      // Starts above the roof but dips below it before the flare.
      [[0, 103, -32], [0, -6.8, 43]],
    ] as [Vec3, Vec3][]) {
      const f = flying(ledge, pos, vel);
      let contact: Vec3 | null = null;
      run(f, 5, space(), g => {
        if (contact && g.mode === 'flying') expect(g.landingMarker).toEqual(contact);
        if (g.landingMarker) {
          expect(g.landingMarker[1]).toBeLessThan(g.pos[1]);
          contact ??= g.landingMarker;
        }
        return g.mode !== 'flying';
      });
      expect(f.mode).toBe('ground');
      expect(contact).toEqual([f.pos[0], 100, f.pos[2]]);
      expect(f.pos[1] - f.hip).toBeCloseTo(100, 1);
      expect(f.landed.size).toBe(1);
    }
  });

  it('lands her on a small sky platform in her path, not past it', () => {
    const sky: World = { ...world, updrafts: [], blocks: [{ kind: 'platform', min: [-15, 494, 200], max: [15, 500, 230] }], spawn: { pos: [0, 500, 210], yaw: 0 } };
    const f = come(sky, [0, 525, 100], [0, -14, 58]);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(500, 1);
    expect(f.landing).toBe('run');
    run(f, 2, keys({ brake: true }));
    expect(f.mode).toBe('ground');
    expect(f.pos[2]).toBeLessThan(230);
    expect(len(f.vel)).toBeLessThan(0.05);
  });

  it.each([-1, 1])('turns around a wall to reach a clear roof on side %i while braking', side => {
    const w: World = { ...empty, bottom: -90, blocks: [
      { kind: 'rock', min: [-4, 70, 38], max: [4, 180, 39] },
      { kind: 'platform', min: [20 * side - 15, 93, 56], max: [20 * side + 15, 100, 114] },
    ] };
    const start: Vec3 = [0, 120, 0], v: Vec3 = [0, -12, 50];
    expect(come(w, start, v, keys()).mode).toBe('crashed');
    const f = flying(w, start, v);
    run(f, 0.3, space());
    const spot = f.landingMarker!;
    expect(spot[0] * side).toBeGreaterThan(6);
    expect(spot[1]).toBe(100);
    expect(spot[2]).toBeGreaterThan(56);
    expect(f.vel[0] * side).toBeGreaterThan(0);
    expect(f.visualBank * side).toBeLessThan(-0.15);
    run(f, 1, keys({ brake: true }));
    expect(f.mode).toBe('flying');
    expect(Math.abs(f.visualBank)).toBeLessThan(0.05);
    run(f, 5, keys({ brake: true }), g => g.mode !== 'flying');
    expect(f.mode).toBe('ground');
    expect(f.landed.size).toBe(1);
    expect([f.pos[0], f.pos[1] - f.hip, f.pos[2]]).toEqual(spot);
    expect(f.landingMarker).toBeNull();
    expect(f.touchdown).toBeNull();
    expect(f.visualBank).toBe(f.bank);
    run(f, 2);
    expect(f.mode).toBe('ground');
  });

  it('plunges onto a roof she is too high for and still flares to a soft touchdown', () => {
    // Each is higher than an easy descent can lose before the roof ends.
    for (const [height, back, depth] of [[50, 116, 20], [60, 116, 30], [40, 90, 30], [50, 90, 40], [70, 116, 40], [70, 150, 20]]) {
      const w: World = { ...empty, bottom: -90, blocks: [{ kind: 'platform', min: [-30, 90, 0], max: [30, 100, depth] }] };
      const f = come(w, [0, 100 + height, -back], [0, -14, 58]);
      expect(f.mode).toBe('ground');
      expect(f.pos[2]).toBeGreaterThan(0);
      expect(f.pos[2]).toBeLessThan(depth);
      expect(f.landing).toBe('run');
      expect(f.landDrop).toBeLessThan(6);
    }
  });

  it('keeps the brake open through a timed descent, never outrunning the plan', () => {
    const w: World = { ...empty, bottom: -90, blocks: [{ kind: 'platform', min: [-30, 90, 0], max: [30, 100, 60] }] };
    const f = flying(w, [0, 160, -116], [0, -14, 58]);
    run(f, 0.6, space());
    expect(f.landingMarker).not.toBeNull();
    // The guide times the descent by quadratic drag with the brake open.
    const drag = 0.0045 * (0.07 + 1.3), from = Math.hypot(f.vel[0], f.vel[2]);
    let fastest = -Infinity, t = 0;
    run(f, 8, keys({ brake: true }), g => {
      t += DT;
      if (g.mode === 'flying') fastest = Math.max(fastest, Math.hypot(g.vel[0], g.vel[2]) - from / (1 + drag * from * t));
      return g.mode !== 'flying';
    });
    expect(fastest).toBeLessThan(0.5);
    expect(f.mode).toBe('ground');
    expect(f.landDrop).toBeLessThan(4);
  });

  it('does not steer to an unreachable roof or hold the target after release', () => {
    const roof: World = { ...empty, bottom: -90, blocks: [
      { kind: 'platform', min: [8, 90, 55], max: [30, 100, 104] },
    ] };
    const f = flying(roof, [0, 118, 0], [0, -10, 45]);
    run(f, 0.1, space());
    expect(f.touchdown?.[0]).toBeGreaterThan(8);
    expect(f.landingMarker).toEqual(f.touchdown);
    const bank = f.visualBank;
    expect(bank).toBeLessThan(-0.1);
    f.step(keys(), DT);
    expect(f.touchdown).toBeNull();
    expect(f.landingMarker).toBeNull();
    expect(f.visualBank).toBeGreaterThan(bank);
    expect(f.visualBank).toBeLessThan(0);
    run(f, 0.5);
    expect(f.visualBank).toBeCloseTo(f.bank, 2);
    const sealed: World = { ...roof, blocks: [...roof.blocks, { kind: 'tower', min: [-50, 60, 35], max: [50, 200, 35.1] }] };
    const g = flying(sealed, [0, 118, 0], [0, -10, 45]);
    run(g, 0.4, space());
    expect(g.touchdown).toBeNull();
    expect(g.vel[0]).toBeCloseTo(0, 4);
    expect(g.visualBank).toBe(g.bank);
  });

  it('never marks a roof above her, one she sinks below before the edge, or one past braking range', () => {
    const tryRoof = (height: number, sink: number, start: number) => {
      const w: World = { ...empty, bottom: -90, blocks: [
        { kind: 'platform', min: [-15, 93, start], max: [15, 100, start + 50] },
      ] };
      const f = flying(w, [0, height, 0], [0, -sink, 50]);
      run(f, 4, space(), g => {
        expect(g.landingMarker).toBeNull();
        return g.mode !== 'flying';
      });
    };
    tryRoof(98, 9, 60);
    tryRoof(104, 15, 60);
    tryRoof(120, 12, 175);
  });

  it('marks first contact on a slow vertical arrival and clears the marker on manual steering', () => {
    const f = flying(wide, [0, 104, 0], [0, -3, 0.8]);
    run(f, 0.15, space());
    const spot = f.landingMarker;
    run(f, 3, keys({ brake: true }), g => g.mode !== 'flying');
    expect(f.mode).toBe('ground');
    expect(spot).toEqual([f.pos[0], 100, f.pos[2]]);
    const g = flying(wide, [0, 120, 0], [0, -12, 50]);
    run(g, 0.1);
    expect(g.landingMarker).toBeNull();
    g.step(keys({ brake: true }), DT);
    expect(g.landingMarker).not.toBeNull();
    g.step(keys({ brake: true, left: true }), DT);
    expect(g.landingMarker).toBeNull();
  });

  it('shows where and how she will come down', () => {
    const f = flying(wide, [0, 130, -1500], [0, -14, 58]);
    run(f, 1, space());
    expect(f.landAssist).toBeGreaterThan(0.5);
    expect(f.touchdown![1]).toBe(100);
    expect(f.touchdown![2]).toBeGreaterThan(f.pos[2]);
    expect(f.landIn).toBeLessThan(5);
    expect(['soft', 'run', 'roll', 'fourpoint', 'brace', 'crash']).toContain(f.landAs);
  });

  it('works only while Space is held, and only with somewhere to land', () => {
    // High up, Space is just the air brake.
    const high = flying(wide, [0, 2000, -1500], [0, -14, 58]);
    run(high, 4, space());
    expect(high.landAssist).toBe(0);
    expect(high.airBrake).toBeGreaterThan(0.9);
    // Low, with Space let go, it lets go.
    const low = flying(wide, [0, 140, -1500], [0, -14, 58]);
    run(low, 1, space());
    expect(low.landAssist).toBeGreaterThan(0.3);
    run(low, 0.8);
    expect(low.landAssist).toBeLessThan(0.1);
    // Over the sea of cloud at the bottom of the world there's nowhere to land.
    const sea = flying({ ...empty, bottom: 0 }, [0, 40, 0], [0, -14, 58]);
    run(sea, 1, space());
    expect(sea.touchdown).toBeNull();
    expect(sea.landAssist).toBe(0);
  });

  it('A and D still bank her while it has her', () => {
    const f = flying(wide, [0, 160, -1500], [0, -14, 58]);
    run(f, 1.5, space({ left: true }));
    expect(f.landAssist).toBeGreaterThan(0.3);
    expect(Math.abs(f.bank)).toBeGreaterThan(0.5);
  });
});

describe('getting up', () => {
  it('recovers on foot within a second and keeps the longer airborne recovery', () => {
    expect(LANDING_TIME.getup).toBeLessThanOrEqual(1);
    expect(RECOVER_TIME).toBeGreaterThanOrEqual(1.5);
  });
});

describe('crashing', () => {
  beforeAll(() => ragdollReady);
  const wall: World = { ...world, updrafts: [], blocks: [{ kind: 'rock', min: [-50, 0, 100], max: [50, 2000, 120] }] };

  it('flying into a rock knocks her out, keeping the speed she hit at', () => {
    const f = flying(wall, [0, 1000, 0], [0, -10, 55]);
    run(f, 5, keys(), (g) => g.mode === 'crashed');
    expect(f.mode).toBe('crashed');
    expect(f.message).toMatch(/rock/);
    expect(len(f.crashVel)).toBeGreaterThan(30);
  });

  it('grazing a wall she slides along it, unhurt and still flying', () => {
    // (Going along the face at 50 m/s, 2 m/s of it into the wall.)
    const f = flying(wall, [0, 1000, 99], [50, -3, 2]);
    run(f, 1, keys(), (g) => g.mode !== 'flying');
    expect(f.mode).toBe('flying');
    expect(f.health).toBe(1);
    expect(f.pos[2]).toBeLessThan(100);
    expect(f.vel[0]).toBeGreaterThan(40);
  });

  it('flying into a wall at an angle costs health by how hard she hit it, and she flies on', () => {
    // (40 m/s, 20 degrees into the face: about 13.7 m/s into it.)
    const into = 40 * Math.sin(0.35);
    const f = flying(wall, [0, 1000, 96], [40 * Math.cos(0.35), -3, into]);
    run(f, 0.5, keys(), (g) => g.mode !== 'flying' || g.health < 1);
    run(f, 0.5, keys(), (g) => g.mode !== 'flying');
    expect(f.mode).toBe('flying');
    expect(f.health).toBeLessThan(1 - impactCost(into) + 0.05);
    expect(f.health).toBeGreaterThan(1 - impactCost(into) - 0.05);
    expect(f.hurt).toBeLessThan(1);
    expect(f.vel[2]).toBeLessThan(0);
    expect(f.pos[2]).toBeLessThan(100);
    expect(f.bumps.length).toBeGreaterThan(0);
    expect(f.bumps.every((b) => !b.down)).toBe(true);
  });

  it('a hit that takes the last of her health knocks her out, however gentle', () => {
    const f = flying(wall, [0, 1000, 96], [40 * Math.cos(0.35), -3, 40 * Math.sin(0.35)]);
    f.health = 0.1;
    run(f, 1, keys(), (g) => g.mode === 'crashed');
    expect(f.mode).toBe('crashed');
    expect(f.health).toBe(0);
    expect(f.message).toMatch(/rock/);
  });

  it('the cost grows with the speed into the surface, and only a hard hit knocks her out by itself', () => {
    expect(impactCost(SCRAPE_SPEED)).toBe(0);
    expect(impactCost(SCRAPE_SPEED + 6)).toBeGreaterThan(0);
    expect(impactCost(KNOCKOUT_SPEED - 1)).toBeLessThan(1);
    expect(impactCost(KNOCKOUT_SPEED - 1)).toBeGreaterThan(impactCost(SCRAPE_SPEED + 6));
  });

  it('flying into a gunner or a mech is judged by speed too', () => {
    const slow = flying({ ...world, updrafts: [], blocks: [] }, [0, 1000, 0], [0, -1, 12]);
    slow.ram('Flew into a gunner', [0, -0.2]);
    expect(slow.mode).toBe('flying');
    expect(slow.health).toBeCloseTo(1 - impactCost(12), 3);
    expect(slow.vel[2]).toBeLessThan(0);
    const fast = flying({ ...world, updrafts: [], blocks: [] }, [0, 1000, 0], [0, -1, 45]);
    fast.ram('Flew into a mech', [0, -0.2]);
    expect(fast.mode).toBe('crashed');
    expect(fast.message).toBe('Flew into a mech');
  });

  /** A body for her, as the character would build: a few points about her hips. */
  const body = (f: Flyer, spin: Vec3 = [0, 0, 0]) => {
    const at = Object.fromEntries(RAG_POINTS.map((n, i) => [n, [f.pos[0] + STANCE[n][0], f.pos[1] + STANCE[n][1], f.pos[2] + STANCE[n][2] + i * 0] as Vec3])) as Record<RagName, Vec3>;
    f.ragdoll = new Ragdoll(f.world, at, f.crashVel, DT, spin);
  };

  it('high up, she tumbles a while, comes round, and flies on', () => {
    const f = flying(wall, [0, 1000, 0], [0, -10, 55]);
    run(f, 5, keys(), (g) => g.mode === 'crashed');
    body(f, [3, 0, 0]);
    const t = run(f, 6, keys(), (g) => g.mode === 'flying');
    expect(t).toBeGreaterThan(1.5);
    expect(t).toBeLessThan(4);
    // (Just woken: still limp, the suit shut, clear of the wall.)
    expect(f.recover).toBeGreaterThan(0.9);
    expect(f.suit).toBeLessThan(0.1);
    expect(f.ragdoll).toBeNull();
    // She gathers herself slowly: the suit opens over the recovery, not at once.
    run(f, RECOVER_TIME * 0.4);
    expect(f.suit).toBeLessThan(0.5);
    run(f, RECOVER_TIME * 0.6 + 1);
    expect(f.recover).toBe(0);
    expect(f.suit).toBeGreaterThan(0.9);
    // And she does not fly straight back into it.
    run(f, 4);
    expect(f.mode).toBe('flying');
  });

  it('the player chooses which way she comes round: the way the keys pointed while she tumbled', () => {
    for (const [held, cameraYaw, to] of [[{ forward: true }, 1.2, 1.2], [{ back: true }, 0, Math.PI], [{ left: true }, 0, Math.PI / 2], [{ right: true }, -0.5, -0.5 - Math.PI / 2]] as [object, number, number][]) {
      const f = flying({ ...world, updrafts: [], blocks: [] }, [0, 1000, 0], [0, -10, 55]);
      (f as unknown as { crash(why: string): void }).crash('test');
      body(f, [3, 0, 0]);
      // (Tapped early in the tumble, then let go: it's remembered.)
      run(f, 0.5, keys({ ...held, cameraYaw }));
      run(f, 6, keys({ cameraYaw }), (g) => g.mode === 'flying');
      expect(f.mode).toBe('flying');
      expect(wrap(heading(f.vel) - to)).toBeCloseTo(0, 2);
      expect(wrap(f.yaw - to)).toBeCloseTo(0, 2);
      expect(Math.hypot(f.vel[0], f.vel[2])).toBeGreaterThanOrEqual(15.9);
      // (And she does fly off that way.)
      run(f, RECOVER_TIME + 1.5);
      expect(Math.abs(wrap(heading(f.vel) - to))).toBeLessThan(0.3);
    }
  });

  it('asked to come round into the wall she hit, she goes along it instead of back into it', () => {
    const f = flying(wall, [0, 1000, 0], [0, -10, 55]);
    run(f, 5, keys(), (g) => g.mode === 'crashed');
    body(f, [3, 0, 0]);
    // (The wall is ahead, at +z; W with the camera looking that way asks for it. D as well: to her right, -x.)
    run(f, 6, keys({ forward: true, right: true }), (g) => g.mode === 'flying');
    expect(f.vel[2]).toBeLessThan(0);
    expect(f.vel[0]).toBeLessThan(-5);
    run(f, 4);
    expect(f.mode).toBe('flying');
  });

  it('with no key touched, she comes round the way she was going, or out from the wall', () => {
    const f = flying(wall, [0, 1000, 0], [0, -10, 55]);
    run(f, 5, keys(), (g) => g.mode === 'crashed');
    body(f, [3, 0, 0]);
    run(f, 6, keys(), (g) => g.mode === 'flying');
    expect(f.comeRound).toBeNull();
    expect(f.vel[2]).toBeLessThan(0);
    run(f, 4);
    expect(f.mode).toBe('flying');
  });

  it('getting up, she turns to the keys as she comes to her feet, not while she lies', () => {
    const f = flying({ ...world, updrafts: [], blocks: [] }, [0, 12, 0], [0, -70, 30]);
    run(f, 3, keys(), (g) => g.mode === 'crashed');
    body(f);
    run(f, 12, keys(), (g) => g.mode === 'ground');
    const lay = f.yaw, to = lay + 2;
    const held = keys({ forward: true, cameraYaw: to });
    run(f, 0.4, held);
    expect(f.yaw).toBe(lay);
    run(f, 0.5, held);
    expect(f.busy).toBe(true);
    expect(wrap(f.yaw - to)).toBeCloseTo(0, 1);
    run(f, 0.1, held);
    expect(f.busy).toBe(false);
    expect(len(f.vel)).toBeGreaterThan(0);
  });

  it('starts rising as soon as the grounded ragdoll has stopped bouncing', () => {
    const f = flying({ ...world, updrafts: [], blocks: [] }, [0, 12, 0], [0, -70, 30]);
    run(f, 3, keys(), (g) => g.mode === 'crashed');
    expect(f.mode).toBe('crashed');
    body(f);
    let still = 0;
    const t = run(f, 12, keys(), (g) => { if (g.ragdoll && g.ragdoll.speed() < 0.4) still += DT; return g.mode === 'ground'; });
    expect(f.mode).toBe('ground');
    expect(t).toBeLessThan(11);
    expect(still).toBeGreaterThan(0.08);
    expect(still).toBeLessThan(0.2);
    expect(f.landing).toBe('getup');
    expect(f.busy).toBe(true);
    expect(len(f.vel)).toBe(0);
    expect(f.pos[1]).toBeCloseTo(f.hip, 3);
    expect(Number.isFinite(f.yaw)).toBe(true);
    run(f, LANDING_TIME.getup + 0.1);
    expect(f.busy).toBe(false);
  });

  it('with no body to tumble, she is back at the checkpoint in a moment', () => {
    const f = flying(wall, [0, 1000, 0], [0, -10, 55]);
    run(f, 5, keys(), (g) => g.mode === 'crashed');
    run(f, 2.5);
    expect(f.mode).not.toBe('crashed');
    expect(f.pos[0]).toBeCloseTo(wall.spawn.pos[0], 3);
    expect(f.pos[2]).toBeCloseTo(wall.spawn.pos[2], 3);
  });
});

describe('leaning into a bend', () => {
  it('she holds one lean round a line\'s bend: no weaving from side to side across it', () => {
    for (const kind of ['column', 'staircase', 'thermal'] as const) {
      const f = onLine(tallest(kind));
      run(f, 0.8);
      const side = Math.sign(f.bank);
      let flips = 0, last = side;
      run(f, 2.5, (g) => { const s = Math.abs(g.bank) > 0.2 ? Math.sign(g.bank) : last; if (s !== last) { flips++; last = s; } return keys(); });
      expect(flips, kind).toBe(0);
    }
  });
});

describe('pitching', () => {
  it.each([1, -1])('scales a short pitch input (%i) independently of the opposite control', (moveForward) => {
    const change = (dive: number, flare: number, amount = 1) => {
      const f = gliding(), start = climb(f.vel);
      f.diveStrength = dive;
      f.flareStrength = flare;
      run(f, 0.3, keys({ moveForward: moveForward * amount }));
      return moveForward * deg(start - climb(f.vel));
    };
    const normal = change(1, 1);
    expect(normal).toBeGreaterThan(4);
    expect(change(1, 1, 0.5)).toBeCloseTo(normal / 2, 0);
    expect(change(0.5, 0.5)).toBeCloseTo(change(1, 1, 0.5));
    expect(change(1.5, 1.5)).toBeGreaterThan(normal + 1);
    expect(moveForward > 0 ? change(1, 0.25) : change(0.25, 1)).toBeCloseTo(normal);
  });

  it('holds a long dive on heading and can pull out decisively even near vertical', () => {
    const f = gliding();
    run(f, 8, keys({ forward: true }));
    expect(deg(climb(f.vel))).toBeLessThan(-80);
    expect(f.vel[2]).toBeGreaterThan(0);
    const height = f.pos[1];
    run(f, 2, keys({ back: true }), g => g.vel[1] >= 0);
    expect(f.vel[1]).toBeGreaterThanOrEqual(0);
    expect(height - f.pos[1]).toBeLessThan(120);
    expect(f.vel[2]).toBeGreaterThan(70);
  });

  it('gives a partial flare more lift than the automatic pullout from vertical', () => {
    const after = (amount: number) => {
      const f = flying(empty, [0, 5000, 0], [0, -100, 0]);
      run(f, 0.5, keys({ moveForward: -amount }));
      return deg(climb(f.vel));
    };
    const gentle = after(0.5);
    expect(gentle).toBeGreaterThan(after(0) + 5);
    expect(after(1)).toBeGreaterThan(gentle + 5);
  });

  it('steepens promptly and starts pulling out within half a second of releasing forward', () => {
    const f = gliding(), start = climb(f.vel);
    run(f, 1, keys({ forward: true }));
    expect(deg(start - climb(f.vel))).toBeGreaterThan(18);
    run(f, 0.25);
    const low = climb(f.vel);
    run(f, 0.25);
    expect(climb(f.vel)).toBeGreaterThan(low);
  });

  it('pulls her path up fast: from a glide to climbing inside two seconds of holding back', () => {
    const f = gliding();
    const before = climb(f.vel);
    run(f, 2, keys({ back: true }));
    expect(deg(climb(f.vel) - before)).toBeGreaterThan(30);
    expect(climb(f.vel)).toBeGreaterThan(0);
  });
  it('pushes her over as fast: a good 25° steeper after two seconds of holding forward', () => {
    const f = gliding();
    const before = climb(f.vel);
    run(f, 2, keys({ forward: true }));
    expect(deg(before - climb(f.vel))).toBeGreaterThan(25);
  });
  it('lets go back to the glide: the extra lift is only while she works the stick', () => {
    const f = gliding();
    run(f, 1.5, keys({ back: true }));
    run(f, 6);
    expect(f.work).toBeLessThan(0.01);
    expect(deg(climb(f.vel))).toBeLessThan(0);
  });
});

describe('steering by the camera', () => {
  const turned = (f: Flyer, held: object, t = 2) => { const h0 = heading(f.vel); run(f, t, keys(held)); return wrap(heading(f.vel) - h0); };
  /** A camera level behind her: its right and up. */
  const behind = (f: Flyer): [Vec3, Vec3] => { const h = heading(f.vel); return [[-Math.cos(h), 0, Math.sin(h)], [0, 1, 0]]; };

  it('level and behind her, it is the same as the keys alone', () => {
    const a = gliding(), b = gliding();
    const plain = turned(a, { right: true }), by = turned(b, { right: true, steer: behind(b) });
    expect(plain).not.toBe(0);
    expect(by).toBeCloseTo(plain, 1);
    const c = gliding(), d = gliding();
    run(c, 1.5, keys({ back: true })); run(d, 1.5, keys({ back: true, steer: behind(d) }));
    expect(climb(d.vel)).toBeCloseTo(climb(c.vel), 1);
  });

  it('goes by the picture, not by her: with the camera the other way up, right on the screen is her left', () => {
    const f = gliding(), [r, u] = behind(f);
    const flipped: [Vec3, Vec3] = [[-r[0], -r[1], -r[2]], [-u[0], -u[1], -u[2]]];
    const plain = turned(gliding(), { right: true });
    expect(Math.sign(turned(f, { right: true, steer: flipped }))).toBe(-Math.sign(plain));
  });

  it('straight up, where the world has no horizon to bank from, she banks and turns by the picture', () => {
    // (The camera under her, looking up: its right is +x, its up +z.)
    const steer: [Vec3, Vec3] = [[1, 0, 0], [0, 0, 1]];
    for (const back of [[0, 0, 1], [0, 0, -1], [1, 0, 0]] as Vec3[]) {
      const f = flying(empty, [0, 5000, 0], [0, 70, 0]);
      f.bodyForward = [0, 1, 0]; f.bodyUp = back;
      run(f, 2.2, keys({ right: true, steer }));
      expect(f.vel[0], `back to ${back}`).toBeGreaterThan(4);
      expect(Math.abs(f.vel[2]), `back to ${back}`).toBeLessThan(f.vel[0]);
    }
    // (Started with her back turned right away from it, she has to roll round first: it takes longer, and she gets there.)
    const f = flying(empty, [0, 5000, 0], [0, 70, 0]);
    f.bodyForward = [0, 1, 0]; f.bodyUp = [-1, 0, 0];
    const before = f.vel[0];
    run(f, 1.5, keys({ right: true, steer }));
    const mid = f.vel[0];
    run(f, 2, keys({ right: true, steer }));
    expect(f.vel[0]).toBeGreaterThan(mid);
    expect(before).toBe(0);
  });

  it('over the top of a loop nothing swaps: her bank stays what it was, by the picture', () => {
    // (Nose through the vertical and onto her back, the camera's up carried round with her: by the world's up her bank would jump half a turn.)
    const tip = (pitch: number): [Vec3, Vec3] => [[Math.sin(pitch), Math.cos(pitch), 0], [-Math.cos(pitch), Math.sin(pitch), 0]]; // [nose, back], pitching up about z
    let last = 0, worst = 0;
    for (let p = 1.2; p < 1.95; p += 0.02) {
      const f = flying(empty, [0, 5000, 0], [60, 0, 0]);
      const [nose, back] = tip(p);
      f.bodyForward = nose; f.bodyUp = back; f.vel = [nose[0] * 60, nose[1] * 60, nose[2] * 60];
      f.step(keys({ steer: [[0, 0, 1], back] }), DT);
      if (p > 1.2) worst = Math.max(worst, Math.abs(f.bank - last));
      last = f.bank;
    }
    expect(worst).toBeLessThan(0.1);
  });

});

describe('noclip', () => {
  /** A block of rock in her way, 20 m ahead of where she stands on the platform, and the cloud at the bottom 300 m down. */
  const walled: World = { ...field, bottom: -200, blocks: [...field.blocks, { kind: 'rock', min: [-50, 100, 20], max: [50, 200, 40] }] };

  it('hangs where she is: nothing pulls on her, and she\'s still until a key is held', () => {
    const f = new Flyer(field);
    f.pos = [0, 400, 0];
    f.setNoclip(true);
    run(f, 3);
    expect(f.pos).toEqual([0, 400, 0]);
    expect(f.vel).toEqual([0, 0, 0]);
    expect(f.mode).toBe('air');
  });

  it('goes along the camera\'s look, straight through what\'s solid, and stops when the key is let go', () => {
    const f = new Flyer(walled);
    f.setNoclip(true);
    const from = [...f.pos];
    // (Looking along +z, level: through the rock that stands from z = 20 to 40.)
    run(f, 2, keys({ forward: true, look: [0, 0, 1] }));
    expect(f.pos[2]).toBeGreaterThan(45);
    expect(f.pos[0]).toBeCloseTo(from[0], 6);
    expect(f.pos[1]).toBeCloseTo(from[1], 6);
    expect(len(f.vel)).toBeCloseTo(NOCLIP_SPEED, 1);
    expect(f.mode).toBe('air');
    run(f, 1.5);
    expect(len(f.vel)).toBe(0);
  });

  it('goes up and down the look\'s slope, to its sides, and straight up and down by the keys', () => {
    const at = (c: Partial<Parameters<typeof keys>[0]>) => { const f = new Flyer(field); f.setNoclip(true); const a = [...f.pos]; run(f, 1, keys(c)); return f.pos.map((v, i) => v - a[i]); };
    // (Looking 30 degrees down, along +z.)
    const down = at({ forward: true, look: [0, -0.5, Math.sqrt(0.75)] });
    expect(down[1] / down[2]).toBeCloseTo(-0.5 / Math.sqrt(0.75), 4);
    // (Looking along +z, right is -x: the walk's own right.)
    expect(at({ right: true, look: [0, 0, 1] })[0]).toBeLessThan(-20);
    expect(at({ left: true, look: [0, 0, 1] })[0]).toBeGreaterThan(20);
    expect(at({ rise: true, look: [0, 0, 1] })[1]).toBeGreaterThan(20);
    expect(at({ brake: true, look: [0, 0, 1] })[1]).toBeGreaterThan(20);
    expect(at({ sink: true, look: [0, 0, 1] })[1]).toBeLessThan(-20);
    // (Faster with Shift, slower with C.)
    expect(at({ forward: true, shift: true, look: [0, 0, 1] })[2]).toBeGreaterThan(NOCLIP_FAST * 0.8);
    expect(at({ forward: true, walk: true, look: [0, 0, 1] })[2]).toBeLessThan(NOCLIP_SLOW);
  });

  it('isn\'t sent back by the cloud at the bottom, hurt, or taken into an execution', () => {
    const f = new Flyer(walled);
    f.setNoclip(true);
    run(f, 4, keys({ sink: true, shift: true }));
    expect(f.pos[1]).toBeLessThan(-300);
    expect(f.lost).toBe(0);
    expect(f.shot([1, 0, 0], 2)).toBe(false);
    expect(f.health).toBe(1);
    expect(f.execute([0, 0, 0])).toBe(false);
    expect(f.mode).toBe('air');
  });

  it('turned on out cold, she\'s taken out of it; turned off in the air, she falls and the suit opens', () => {
    const f = flying(field, [0, 600, 0], [0, -14, 58]);
    f.shot([1, 0, 0], 2);
    expect(f.mode).toBe('crashed');
    f.setNoclip(true);
    expect(f.mode).toBe('air');
    expect(f.ragdoll).toBeNull();
    run(f, 1, keys({ rise: true }));
    const top = f.pos[1];
    f.setNoclip(false);
    run(f, 3);
    expect(f.pos[1]).toBeLessThan(top - 5);
    expect(f.mode).toBe('flying');
  });

  it('turned off just over a floor, she\'s on her feet', () => {
    const f = new Flyer(field);
    f.setNoclip(true);
    run(f, 0.5, keys({ rise: true, walk: true }));
    f.setNoclip(false);
    run(f, 2);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(100 + f.hip, 2);
  });
});
