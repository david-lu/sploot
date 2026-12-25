import { describe, expect, it } from 'vitest';
import { Gunners, HUNT_RANGE, RADIO_DELAY, RADIO_RANGE, type Gunner, type Target } from '../src/npcs';
import type { Block, World } from '../src/world';
import { DT, empty } from './helpers';

/** A staffed roof, a lower one beside it that can be dropped onto, and a wall on that to hide behind. */
const high: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
const low: Block = { kind: 'rock', min: [37, 0, -20], max: [70, 52, 20] };
const wall: Block = { kind: 'rock', min: [50, 52, -6], max: [51, 56, 6] };
const town: World = { ...empty, blocks: [high, low, wall], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const onHigh = (g: Gunner) => g.pos[1] === 60, onLow = (g: Gunner) => g.pos[1] === 52;

/** She's seen on their roof, runs off its edge onto the lower one, and later ducks behind the wall. */
function chase(seconds: number, hideAt = 22) {
  const g = new Gunners(town);
  const t: Target = { pos: [28, 60.9, 0], vel: [0, 0, 0], mode: 'ground' };
  const leapt = new Set<Gunner>();
  for (let k = 0; k < Math.round(seconds / DT); k++) {
    const s = k * DT;
    if (s >= 3 && s < 4) { t.vel = [5, 0, 0]; t.pos = [28 + 5 * (s - 3), 60.9, 0]; }
    else if (s >= 4 && s < hideAt) { t.pos = [45, 52.9, 0]; t.vel = [0, 0, 0]; }
    else if (s >= hideAt) t.pos = [53, 52.9, 0];
    g.step(t, DT);
    for (const n of g.gunners) if (n.leap) leapt.add(n);
  }
  return { g, t, leapt };
}

describe('hunting on foot', () => {
  it('sends half the rifles down after her while the rest hold the high ground', () => {
    const { g, leapt } = chase(20);
    const rifles = g.gunners.filter(n => n.kind === 'rifle');
    expect(rifles).toHaveLength(3);
    // The nearer two of three rifles go. The launcher and the last rifle cover from the edge.
    expect([...leapt].every(n => n.kind === 'rifle')).toBe(true);
    expect(leapt.size).toBe(2);
    for (const n of g.gunners) {
      expect(leapt.has(n) ? onLow(n) : onHigh(n)).toBe(true);
      // Everyone ends up with a clear view of her, above or beside.
      expect(n.sees && n.hostile).toBe(true);
      if (!leapt.has(n)) expect(n.pos[0]).toBeGreaterThan(33);
    }
    // The hunters stopped to fight as soon as they saw her, well short of where she stands.
    for (const n of leapt) expect(n.pos[0]).toBeLessThan(42);
    expect(g.fired).toBeGreaterThan(8);
  });

  it('lands with both feet before it fires and takes longer over a deeper drop', () => {
    const g = new Gunners(town);
    const t: Target = { pos: [28, 60.9, 0], vel: [0, 0, 0], mode: 'ground' };
    let aired = 0, landed = 0;
    for (let k = 0; k < 20 * 120; k++) {
      const s = k * DT;
      if (s >= 3 && s < 4) { t.vel = [5, 0, 0]; t.pos = [28 + 5 * (s - 3), 60.9, 0]; }
      else if (s >= 4) { t.pos = [45, 52.9, 0]; t.vel = [0, 0, 0]; }
      const before = g.fired, flying = g.gunners.filter(n => n.leap || n.land > 0);
      g.step(t, DT);
      for (const n of flying) {
        if (n.leap) { aired++; expect(n.pos[1]).toBeGreaterThanOrEqual(52); expect(n.pos[1]).toBeLessThan(61.5); }
        else landed++;
        expect(n.burst).toBe(0);
      }
      if (flying.length === g.gunners.filter(n => n.sees).length) expect(g.fired).toBe(before);
    }
    // Two hunters, each most of a second and a half in the air and about half a second finding its feet.
    expect(aired * DT).toBeGreaterThan(2);
    expect(landed * DT).toBeGreaterThan(0.8);
    expect(landed * DT).toBeLessThan(1.5);
  });

  it('goes to where she was last seen, looks round, then keeps guard below with no way home', () => {
    const { g, leapt } = chase(31);
    const hunters = [...leapt];
    // She hid at 22 s. Nine seconds on they've reached the place and are still looking.
    for (const n of hunters) {
      expect(n.mind).toBe('search');
      expect(Math.hypot(n.pos[0] - 45, n.pos[2])).toBeLessThan(3);
      expect(n.speed).toBe(0);
    }
    // Not on the same spot.
    expect(Math.hypot(hunters[0].pos[0] - hunters[1].pos[0], hunters[0].pos[2] - hunters[1].pos[2])).toBeGreaterThan(1);
    const { g: later, leapt: same } = chase(60);
    for (const n of later.gunners) {
      expect(n.lastSeen).toBeNull();
      // Eight metres is more than they can climb: the hunters stay down and watch from there.
      expect(n.mind).toBe(same.has(n) ? 'guard' : 'patrol');
      expect(same.has(n) ? onLow(n) : onHigh(n)).toBe(true);
    }
    later.reset();
    expect(later.gunners.every(onHigh)).toBe(true);
    expect(later.gunners.every(n => !n.stranded && !n.path && n.mind === 'patrol')).toBe(true);
    expect(g.gunners.length).toBe(4);
  });

  it('stays on the roof for a flyer, and when she is on foot too far off to walk to', () => {
    for (const target of [
      { pos: [45, 70, 0], vel: [0, 0, 0], mode: 'flying' },
      { pos: [35 + HUNT_RANGE + 40, 0.9, 0], vel: [0, 0, 0], mode: 'ground' },
    ] as Target[]) {
      const g = new Gunners({ ...town, blocks: [high] });
      for (const n of g.gunners) { n.pos[0] = 33.5; n.detection = 1; n.look = 0; }
      for (let k = 0; k < 4 * 120; k++) g.step(target, DT);
      expect(g.gunners.some(n => n.sees && n.hostile)).toBe(true);
      // Out of sight for good.
      target.pos = [target.pos[0], -500, target.pos[2]];
      for (let k = 0; k < 8 * 120; k++) {
        g.step(target, DT);
        // (The pilot may be in the air after a flyer. Nobody walks or jumps off.)
        for (const n of g.gunners) { expect(!!n.jet || onHigh(n)).toBe(true); expect(n.leap).toBeNull(); }
      }
    }
  });
});

describe('radio between crews', () => {
  /** Two staffed roofs. She hovers where only the first has a view: a tall slab stands between her and the second. */
  const a: Block = { kind: 'rock', min: [-20, 0, -20], max: [20, 60, 20] };
  const far = 140;
  const b: Block = { kind: 'rock', min: [far - 20, 0, -20], max: [far + 20, 60, 20] };
  const screen: Block = { kind: 'rock', min: [far - 30, 0, -30], max: [far - 28, 80, 30] };
  const two: World = { ...empty, blocks: [a, b, screen], spawn: { pos: [5000, 0, 5000], yaw: 0 } };

  it('tells the crews in earshot where she is, after a moment, and leaves them to recognise her themselves', () => {
    expect(far).toBeLessThan(RADIO_RANGE);
    const g = new Gunners(two);
    const first = g.rooftops.get(a)!, second = g.rooftops.get(b)!;
    expect(first.length && second.length).toBeTruthy();
    const t: Target = { pos: [40, 62, 0], vel: [0, 0, 0], mode: 'flying' };
    let contact = -1, heard = -1;
    for (let k = 0; k < 8 * 120; k++) {
      g.step(t, DT);
      if (contact < 0 && first.some(n => n.sees && n.hostile)) contact = k * DT;
      if (heard < 0 && second.some(n => n.lastSeen)) heard = k * DT;
    }
    expect(contact).toBeGreaterThan(0);
    expect(heard - contact).toBeGreaterThanOrEqual(RADIO_DELAY - 2 * DT);
    expect(heard - contact).toBeLessThan(RADIO_DELAY + 0.1);
    for (const n of second.filter(n => !n.jet)) {
      // They know where to look and have run to that side of their roof.
      expect(n.lastSeen!.pos).toEqual(t.pos);
      expect(n.lastSeen!.confirmed).toBe(true);
      expect(n.pos[0]).toBeLessThan(far - 10);
      // The slab is still in the way: no one there has seen her, so no one is hostile or firing.
      expect(n.sees).toBe(false);
      expect(n.hostile).toBe(false);
      expect(n.detection).toBe(0);
    }
    // A call doesn't scramble another roof's pilot.
    expect(second.every(n => !n.jet)).toBe(true);
  });

  it('does not carry beyond earshot', () => {
    const away = RADIO_RANGE + 60;
    const c: Block = { kind: 'rock', min: [away - 20, 0, -20], max: [away + 20, 60, 20] };
    const hidden: Block = { kind: 'rock', min: [away - 30, 0, -30], max: [away - 28, 80, 30] };
    const g = new Gunners({ ...two, blocks: [a, c, hidden] });
    const t: Target = { pos: [40, 62, 0], vel: [0, 0, 0], mode: 'flying' };
    for (let k = 0; k < 8 * 120; k++) g.step(t, DT);
    expect(g.rooftops.get(a)!.some(n => n.hostile)).toBe(true);
    for (const n of g.rooftops.get(c)!) { expect(n.lastSeen).toBeNull(); expect(n.mind).toBe('patrol'); }
  });
});
