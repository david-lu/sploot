import { describe, expect, it } from 'vitest';
import { Gunners, HEED, HUNT_RANGE, RADIO_DELAY, RADIO_RANGE, SEARCH_TIME, type Gunner, type Target } from '../src/npcs';
import type { Block, World } from '../src/world';
import { DT, empty } from './helpers';

/** A staffed roof, a lower one beside it that can be dropped onto, and a wall on that to hide behind. */
const high: Block = { kind: 'rock', min: [-35, 0, -35], max: [35, 60, 35] };
const low: Block = { kind: 'rock', min: [37, 0, -20], max: [70, 52, 20] };
const wall: Block = { kind: 'rock', min: [50, 52, -6], max: [51, 56, 6] };
const town: World = { ...empty, blocks: [high, low, wall], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const onHigh = (g: Gunner) => g.pos[1] === 60, onLow = (g: Gunner) => g.pos[1] === 52;
/** The crew, each turned to where she first shows herself: they only notice her in front of them. */
const crew = () => { const g = new Gunners(town); for (const n of g.gunners) n.yaw = n.face = Math.atan2(28 - n.pos[0], -n.pos[2]); return g; };

/** She's seen on their roof, runs off its edge onto the lower one, and later ducks behind the wall. */
function chase(seconds: number, hideAt = 22, goneAt = Infinity) {
  const g = crew();
  const t: Target = { pos: [28, 60.9, 0], vel: [0, 0, 0], mode: 'ground' };
  const leapt = new Set<Gunner>();
  for (let k = 0; k < Math.round(seconds / DT); k++) {
    const s = k * DT;
    if (s >= 3 && s < 4) { t.vel = [5, 0, 0]; t.pos = [28 + 5 * (s - 3), 60.9, 0]; }
    else if (s >= 4 && s < hideAt) { t.pos = [45, 52.9, 0]; t.vel = [0, 0, 0]; }
    else if (s >= goneAt) t.pos = [53, -500, 0];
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
    const g = crew();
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

  it('goes to where she was last seen, looks round, then goes on round the wall and finds her', () => {
    const { leapt } = chase(27);
    const hunters = [...leapt];
    // She hid at 22 s. Five seconds on they've reached the place and are looking.
    for (const n of hunters) {
      expect(n.mind).toBe('search');
      expect(Math.hypot(n.pos[0] - 45, n.pos[2])).toBeLessThan(3);
      expect(n.speed).toBe(0);
    }
    // Not on the same spot.
    expect(Math.hypot(hunters[0].pos[0] - hunters[1].pos[0], hunters[0].pos[2] - hunters[1].pos[2])).toBeGreaterThan(1);
    // Nothing there, so they go on the way they were looking, one to each side: round both ends of the wall.
    const { leapt: found, t } = chase(45);
    for (const n of found) {
      expect(n).toMatchObject({ sees: true, hostile: true, mind: 'engage' });
      // (Level with the wall's end, or past it: the wall is from 50 to 51.)
      expect(n.pos[0]).toBeGreaterThan(50);
      // (Round the end: out past it, or behind the wall, which is only to be got to round an end.)
      expect(Math.abs(n.pos[2]) > 6 || n.pos[0] > 51).toBe(true);
      expect(n.at).toEqual(t.pos);
    }
    expect(new Set([...found].map(n => Math.sign(n.pos[2]))).size).toBe(2);
  });

  it('combs the roof she vanished from for half a minute, then keeps guard below with no way home', () => {
    // She hides at 22 s and is gone altogether a second later.
    const places = new Map<Gunner, Set<string>>();
    const g = crew();
    const t: Target = { pos: [28, 60.9, 0], vel: [0, 0, 0], mode: 'ground' };
    const leapt = new Set<Gunner>();
    let searched = 0;
    for (let k = 0; k < Math.round(90 / DT); k++) {
      const s = k * DT;
      if (s >= 3 && s < 4) { t.vel = [5, 0, 0]; t.pos = [28 + 5 * (s - 3), 60.9, 0]; }
      else if (s >= 4 && s < 22) { t.pos = [45, 52.9, 0]; t.vel = [0, 0, 0]; }
      else if (s >= 22) t.pos = [53, s < 23 ? 52.9 : -500, 0];
      g.step(t, DT);
      for (const n of g.gunners) {
        if (n.leap) leapt.add(n);
        if (s > 23 && n.mind === 'search') {
          if (leapt.has(n)) searched = Math.max(searched, s - 22);
          if (n.speed === 0) (places.get(n) ?? places.set(n, new Set()).get(n)!).add(`${Math.round(n.pos[0] / 3)},${Math.round(n.pos[2] / 3)}`);
        }
      }
    }
    expect(searched).toBeGreaterThan(SEARCH_TIME - 1);
    expect(searched).toBeLessThan(SEARCH_TIME + 1);
    // Each of them stopped to look in several places, those on the roof along its edge.
    for (const n of g.gunners) expect(places.get(n)!.size).toBeGreaterThanOrEqual(3);
    for (const n of g.gunners) {
      expect(n.lastSeen).toBeNull();
      // Eight metres is more than they can climb: a hunter stays down and watches from there. The pilot flies back.
      const below = leapt.has(n) && !n.jetpack;
      expect(n.mind).toBe(below ? 'guard' : 'patrol');
      expect(below ? onLow(n) : onHigh(n)).toBe(true);
    }
    expect([...leapt].some(n => !n.jetpack)).toBe(true);
    g.reset();
    expect(g.gunners.every(onHigh)).toBe(true);
    expect(g.gunners.every(n => !n.stranded && !n.path && n.mind === 'patrol')).toBe(true);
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
    // (The call takes RADIO_DELAY, and each listener a moment of its own to take it in.)
    expect(heard - contact).toBeGreaterThanOrEqual(RADIO_DELAY + HEED[0] - 2 * DT);
    expect(heard - contact).toBeLessThan(RADIO_DELAY + HEED[0] + HEED[1] + 0.1);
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
