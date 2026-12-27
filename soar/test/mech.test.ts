import { describe, expect, it } from 'vitest';
import { AIM_TURN, ARMS, BOXES, LAUNCHER, MECH_GIRTH, MUZZLE, Mechs, PARTS, PART_HP, STAGGER, STOMP, TURN, TWIST, WALKER, WARHEAD, armoured, partCentre, type ArmName, type Mech, type PartName } from '../src/mech';
import { Gunners, HEED, MISSILE_COST, MISSILE_SLOWEST, RADIO_DELAY, type Missile, type Target } from '../src/npcs';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-40, 0, -40], max: [40, 60, 40] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [5000, 0, 5000], yaw: 0 } };
const nowhere: Target = { pos: [0, -900, 0], vel: [0, 0, 0], mode: 'flying' };
const hover = (x: number, y = 70, z = 0): Target => ({ pos: [x, y, z], vel: [0, 0, 0], mode: 'flying' });

/** A mech on a roof with its crew stood down, so whatever is fired is the mech's. */
function alone(world = town) {
  const g = new Gunners(world), mechs = new Mechs(g, 1);
  for (const o of g.gunners) g.kill(o, [0, 0, 0]);
  const tick = (t: Target, seconds = DT) => { for (let k = 0; k < Math.round(seconds / DT); k++) { g.step(t, DT); mechs.step(t, DT); } };
  tick(nowhere, 0.6);
  const m = mechs.mechs[0];
  return { g, mechs, m, tick };
}
const wake = (m: Mech) => { m.detection = 1; m.hostile = true; };
const smash = (mechs: Mechs, m: Mech, part: PartName) => { let last; for (let i = 0; i < PART_HP[part]; i++) last = mechs.damage(m, part, partCentre(m, part)); return last!; };

describe('the mech on its roof', () => {
  it('is set down where it fits, clear of the crew, and keeps to the roof on its rounds', () => {
    const g = new Gunners(town), mechs = new Mechs(g, 1);
    expect(mechs.mechs).toHaveLength(1);
    const m = mechs.mechs[0];
    expect(m.placed).toBe(false);
    let far = 0, walked = false;
    for (let k = 0; k < 40 * 120; k++) {
      g.step(nowhere, DT); mechs.step(nowhere, DT);
      if (!m.placed) continue;
      far = Math.max(far, Math.hypot(m.pos[0] - m.home[0], m.pos[2] - m.home[2]));
      walked ||= m.moving;
      expect(m.pos[1]).toBe(60);
      expect(Math.max(Math.abs(m.pos[0]), Math.abs(m.pos[2]))).toBeLessThan(40 - MECH_GIRTH);
      // Its own grid has a cell wherever it stands.
      expect(mechs.nav!.at(m.pos[0], m.pos[1], m.pos[2], undefined, undefined, false)).toBeGreaterThanOrEqual(0);
    }
    expect(m.placed).toBe(true);
    for (const o of g.gunners) expect(Math.hypot(o.roofStart[0] - m.home[0], o.roofStart[2] - m.home[2])).toBeGreaterThan(4);
    expect(walked).toBe(true);
    expect(far).toBeGreaterThan(1.5);
    expect(far).toBeLessThan(12);
    expect(WALKER.leapAcross + WALKER.dropAcross).toBe(0);
  });

  it('goes only on roofs broad enough, one in every few', () => {
    const blocks: Block[] = [];
    for (let i = 0; i < 8; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 0], max: [i * 200 + 80, 60, 80] });
    for (let i = 0; i < 6; i++) blocks.push({ kind: 'rock', min: [i * 200, 0, 400], max: [i * 200 + 28, 60, 428] });
    const g = new Gunners({ ...empty, blocks, spawn: { pos: [9000, 0, 9000], yaw: 0 } });
    const mechs = new Mechs(g);
    expect(mechs.mechs).toHaveLength(2);
    for (const m of mechs.mechs) expect(m.block.max[0] - m.block.min[0]).toBe(80);
  });

  it('walks round what it is too tall to pass under', () => {
    // A beam across the roof, three metres up: the soldiers walk under it, and it can't.
    const beam: Block = { kind: 'rock', min: [-12, 63.05, -1], max: [12, 66, 1] };
    const g = new Gunners({ ...town, blocks: [roof, beam] }), mechs = new Mechs(g, 1);
    for (const o of g.gunners) g.kill(o, [0, 0, 0]);
    for (let k = 0; k < 120; k++) { g.step(nowhere, DT); mechs.step(nowhere, DT); }
    const m = mechs.mechs[0];
    expect(m.placed).toBe(true);
    m.pos = [0, 60, -9]; m.home = [...m.pos]; m.wait = 1e9;
    m.goal = [0, 9]; m.route = null; m.plan = null;
    let widest = 0;
    for (let k = 0; k < 40 * 120 && m.goal; k++) {
      g.step(nowhere, DT); mechs.step(nowhere, DT);
      widest = Math.max(widest, Math.abs(m.pos[0]));
      // Never under the beam.
      if (Math.abs(m.pos[0]) < 12) expect(Math.abs(m.pos[2])).toBeGreaterThan(1 + MECH_GIRTH - 0.6);
    }
    expect(Math.hypot(m.pos[0], m.pos[2] - 9)).toBeLessThan(3.5);
    expect(widest).toBeGreaterThan(12);
    // The soldiers' grid has floor under the beam. Its own doesn't.
    g.nav!.at(0, 60, 0); g.nav!.settle();
    expect(g.nav!.at(0, 60, 0)).toBeGreaterThanOrEqual(0);
    expect(mechs.nav!.at(0, 60, 0, undefined, undefined, false)).toBe(-1);
  });
});

describe('its weapons', () => {
  it('turns its hull on her, then fires four from one arm and four from the other: slow, heavy missiles', () => {
    const { g, m, tick } = alone(), t = hover(m.pos[0] + 70, 75, m.pos[2]);
    wake(m);
    const launched: { at: number; arm: ArmName; missile: Missile }[] = [];
    let fastest = 0, direct = 0;
    // (It has a quarter turn to make first, and that takes it a while. Then to the end of whatever it's part-way through.)
    for (let k = 0; k < 24 * 120 || ARMS.some(a => m.launchers[a].left > 0); k++) {
      const before = new Set(g.missiles);
      tick(t);
      for (const missile of g.missiles) {
        if (!before.has(missile)) launched.push({ at: k * DT, arm: m.launchers.armL.since < m.launchers.armR.since ? 'armL' : 'armR', missile });
        fastest = Math.max(fastest, Math.hypot(...missile.vel));
      }
      for (const b of g.blasts) if (b.direct) { direct++; expect(b.hurt).toBe(WARHEAD.cost); }
    }
    expect(m.sees).toBe(true);
    expect(Math.abs(Math.atan2(Math.sin(m.aim - Math.PI / 2), Math.cos(m.aim - Math.PI / 2)))).toBeLessThan(0.1);
    expect(m.pitch).toBeGreaterThan(0);
    expect(g.shots).toHaveLength(0);
    expect(launched.length).toBeGreaterThanOrEqual(2 * LAUNCHER.burst);
    expect(launched.length % LAUNCHER.burst).toBe(0);
    expect(launched[0].at).toBeGreaterThan(LAUNCHER.lock - 0.2);
    for (let i = 0; i < launched.length; i += LAUNCHER.burst) {
      // Each burst is one arm's, a tube at a time. The next is the other arm's, after a pause.
      const burst = launched.slice(i, i + LAUNCHER.burst);
      for (const one of burst) { expect(one.arm).toBe(burst[0].arm); expect(one.missile.warhead).toBe(WARHEAD); }
      for (let j = 1; j < burst.length; j++) expect(burst[j].at - burst[j - 1].at).toBeCloseTo(LAUNCHER.gap, 1);
      if (i) {
        expect(burst[0].arm).not.toBe(launched[i - 1].arm);
        expect(burst[0].at - launched[i - 1].at).toBeGreaterThan(LAUNCHER.between - 0.05);
      }
    }
    // Slower than the slowest a soldier fires, and worth more when one lands.
    expect(fastest).toBeLessThanOrEqual(WARHEAD.fastest + 1e-6);
    expect(WARHEAD.fastest).toBeLessThan(MISSILE_SLOWEST);
    expect(WARHEAD.cost).toBeGreaterThan(MISSILE_COST);
    expect(direct).toBeGreaterThan(0);
  });

  it('its missiles can be outrun, and come round on anyone who stands', () => {
    const fly = (t: Target, seconds: number) => {
      const g = new Gunners(town);
      for (const o of g.gunners) g.kill(o, [0, 0, 0]);
      g.fireMissile([0, 70, 0], t, { missile: null, cool: 0 }, WARHEAD, [0, 0, 1]);
      let hurt = 0, nearest = Infinity;
      for (let k = 0; k < seconds * 120; k++) {
        t.pos = [t.pos[0] + t.vel[0] * DT, t.pos[1] + t.vel[1] * DT, t.pos[2] + t.vel[2] * DT];
        g.step(t, DT);
        for (const b of g.blasts) hurt += b.hurt;
        for (const x of g.missiles) nearest = Math.min(nearest, Math.hypot(x.pos[0] - t.pos[0], x.pos[1] - t.pos[1], x.pos[2] - t.pos[2]));
      }
      return { hurt, nearest };
    };
    // In the air, going away from it at an easy glide: it never closes.
    const fled = fly({ pos: [0, 70, 20], vel: [0, 0, 30], mode: 'flying' }, 10);
    expect(fled.hurt).toBe(0);
    expect(fled.nearest).toBeGreaterThan(15);
    // Standing a dozen metres off to one side of where it was pointed: it turns in and lands on her.
    const stood = fly({ pos: [12, 70, 6], vel: [0, 0, 0], mode: 'flying' }, 6);
    expect(stood.hurt).toBe(WARHEAD.cost);
  });

  it('comes about slowly: nothing is fired until the hull is on her, and she can keep behind it on foot', () => {
    // Straight behind it. Half a turn at its pace before the first missile.
    const a = alone(), behind = hover(a.m.pos[0] - Math.sin(a.m.aim) * 70, 75, a.m.pos[2] - Math.cos(a.m.aim) * 70);
    wake(a.m);
    let first = -1;
    for (let k = 0; k < 14 * 120 && first < 0; k++) { a.tick(behind); if (a.g.launches.length) first = k * DT; }
    expect(first).toBeGreaterThan((Math.PI - 0.2) / Math.max(TURN, AIM_TURN));
    // The hull never gets far ahead of the feet.
    expect(Math.abs(Math.atan2(Math.sin(a.m.aim - a.m.yaw), Math.cos(a.m.aim - a.m.yaw)))).toBeLessThanOrEqual(TWIST + 1e-6);

    // Running round it 9 m out at a sprint, she is always ahead of where it points.
    const b = alone(), pace = 7, r = 9, heading = b.m.aim;
    wake(b.m);
    let fired = 0, widest = 0;
    for (let k = 0; k < 12 * 120; k++) {
      const at = heading + Math.PI + (pace / r) * k * DT;
      b.tick({ pos: [b.m.pos[0] + Math.sin(at) * r, 60.9, b.m.pos[2] + Math.cos(at) * r], vel: [Math.cos(at) * pace, 0, -Math.sin(at) * pace], mode: 'ground' });
      fired += b.g.shots.length + b.g.launches.length;
      widest = Math.max(widest, Math.abs(Math.atan2(Math.sin(b.m.aim - b.m.yaw), Math.cos(b.m.aim - b.m.yaw))));
    }
    expect(fired).toBe(0);
    expect(widest).toBeLessThanOrEqual(TWIST + 1e-6);
  });

  it('holds its fire at anyone under its arms', () => {
    const { g, m, tick } = alone();
    wake(m);
    // Dead ahead of it and well inside what its own blast would reach. (Not so near that it treads on her instead.)
    const t: Target = { pos: [m.pos[0] + Math.sin(m.aim) * (LAUNCHER.safe - 1.5), 60.9, m.pos[2] + Math.cos(m.aim) * (LAUNCHER.safe - 1.5)], vel: [0, 0, 0], mode: 'ground' };
    for (let k = 0; k < 8 * 120; k++) { tick(t); expect(g.launches).toHaveLength(0); }
    expect(m.sees && m.hostile).toBe(true);
  });

  it('only makes her out in front of where its hull is turned', () => {
    const { m, tick } = alone();
    // (Kept 20 m off its back, or its front, however it turns on its rounds.)
    const off = (d: number): Target => ({ pos: [m.pos[0] + Math.sin(m.aim) * d, 70, m.pos[2] + Math.cos(m.aim) * d], vel: [0, 0, 0], mode: 'flying' });
    for (let k = 0; k < 5 * 120; k++) tick(off(-20));
    expect(m).toMatchObject({ sees: false, hostile: false, detection: 0 });
    for (let k = 0; k < 3 * 120 && !m.hostile; k++) tick(off(20));
    expect(m.hostile).toBe(true);
  });

  it('takes time to make her out, and tells the other crews when it has', () => {
    const other: Block = { kind: 'rock', min: [110, 0, -30], max: [170, 60, 30] };
    const screen: Block = { kind: 'rock', min: [100, 0, -40], max: [102, 90, 40] };
    const g = new Gunners({ ...town, blocks: [roof, other, screen] }), mechs = new Mechs(g, 1);
    const m = mechs.mechs.find(x => x.block === roof)!;
    for (const o of g.rooftops.get(roof)!) g.kill(o, [0, 0, 0]);
    const t = hover(60, 70);
    let hostileAt = -1, heardAt = -1;
    for (let k = 0; k < 10 * 120; k++) {
      g.step(t, DT); mechs.step(t, DT);
      if (hostileAt < 0 && m.hostile) hostileAt = k * DT;
      if (heardAt < 0 && g.rooftops.get(other)!.some(o => o.lastSeen)) heardAt = k * DT;
    }
    expect(hostileAt).toBeGreaterThan(0.5);
    expect(heardAt - hostileAt).toBeGreaterThan(RADIO_DELAY + HEED[0] - 0.1);
    expect(heardAt - hostileAt).toBeLessThan(RADIO_DELAY + HEED[0] + HEED[1] + 0.2);
    for (const o of g.rooftops.get(other)!) expect(o.hostile).toBe(false);
  });

  it('brings a foot down beside anyone at its feet, after a warning', () => {
    const { mechs, m, tick } = alone();
    wake(m);
    const t: Target = { pos: [m.pos[0] + 2.6, 60.9, m.pos[2]], vel: [0, 0, 0], mode: 'ground' };
    let began = -1, landed = -1, hurt = 0;
    for (let k = 0; k < 3 * 120; k++) {
      tick(t);
      if (began < 0 && m.stomp !== null) began = k * DT;
      for (const s of mechs.stomps) { if (landed < 0) landed = k * DT; hurt = s.hurt; expect(s.push[1]).toBeGreaterThan(0); }
    }
    expect(began).toBeGreaterThanOrEqual(0);
    expect(landed - began).toBeCloseTo(STOMP.windup, 1);
    expect(hurt).toBeGreaterThan(STOMP.cost / 2);
    expect(hurt).toBeLessThanOrEqual(STOMP.cost);
    // Gone by the time it lands: nothing felt.
    const again = alone();
    wake(again.m);
    const s: Target = { pos: [again.m.pos[0] + 2.6, 60.9, again.m.pos[2]], vel: [0, 0, 0], mode: 'ground' };
    let felt = 0, came = 0;
    for (let k = 0; k < 3 * 120; k++) {
      if (again.m.stomp !== null) s.pos = [again.m.pos[0] + 2.6 + STOMP.reach + 1, 60.9, again.m.pos[2]];
      again.tick(s);
      for (const x of again.mechs.stomps) { came++; felt += x.hurt; }
    }
    expect(came).toBe(1);
    expect(felt).toBe(0);
  });
});

describe('taking it apart', () => {
  it('has to lose both arms before its head can be touched', () => {
    const { mechs, m } = alone();
    expect(PARTS).toEqual(['armL', 'armR', 'head']);
    expect(armoured(m)).toBe(true);
    for (let i = 0; i < 10; i++) expect(mechs.damage(m, 'head', partCentre(m, 'head')).deflected).toBe(true);
    expect(m.parts.head.hp).toBe(PART_HP.head);
    expect(m.down).toBe(false);
    const order: PartName[] = ['armR', 'armL'];
    order.forEach((part, i) => {
      // Each takes its own share of hits, whatever state the other is in.
      for (let h = 1; h < PART_HP[part]; h++) {
        const hit = mechs.damage(m, part, partCentre(m, part));
        expect(hit.broke || hit.deflected).toBe(false);
        expect(m.parts[part].hp).toBe(PART_HP[part] - h);
      }
      const last = mechs.damage(m, part, partCentre(m, part));
      expect(last.broke).toBe(true);
      expect(last.final).toBe(false);
      expect(m.down).toBe(false);
      expect(armoured(m)).toBe(i < order.length - 1);
      for (const rest of order.slice(i + 1)) expect(m.parts[rest].hp).toBe(PART_HP[rest]);
      // A part that's out takes no more, and a hit on it doesn't count against anything else.
      expect(mechs.damage(m, part, partCentre(m, part)).deflected).toBe(true);
      if (i < order.length - 1) expect(mechs.damage(m, 'head', partCentre(m, 'head')).deflected).toBe(true);
    });
    expect(m.parts.head.hp).toBe(PART_HP.head);
    for (let h = 1; h < PART_HP.head; h++) expect(mechs.damage(m, 'head', partCentre(m, 'head')).final).toBe(false);
    const end = mechs.damage(m, 'head', partCentre(m, 'head'));
    expect(end.final && end.broke).toBe(true);
    expect(m.down).toBe(true);
    expect(mechs.destroyed).toBe(1);
    expect(PARTS.every(p => m.parts[p].hp === 0)).toBe(true);
  });

  it('fires only from the arm it has left, and from neither once both are gone', () => {
    const { g, mechs, m, tick } = alone(), t = hover(m.pos[0] + 70, 75, m.pos[2]);
    wake(m);
    tick(t, 3);
    smash(mechs, m, 'armL');
    // It reels as the part goes, then carries on with what it has left.
    expect(m.stagger).toBe(STAGGER);
    tick(t, STAGGER);
    let left = 0, right = 0;
    for (let k = 0; k < 20 * 120; k++) {
      const n = g.launched;
      tick(t);
      if (g.launched > n) { if (m.launchers.armL.since < m.launchers.armR.since) left++; else right++; }
    }
    expect(left).toBe(0);
    expect(right).toBeGreaterThanOrEqual(2 * LAUNCHER.burst);
    // (Half as often as with both: its one arm has to reload between bursts.)
    expect(right).toBeLessThanOrEqual(LAUNCHER.burst * Math.ceil(20 / LAUNCHER.reload));
    smash(mechs, m, 'armR');
    tick(t, STAGGER);
    const spent = g.launched;
    tick(t, 12);
    expect(g.launched).toBe(spent);
  });

  it('stands off while it can fire, and comes for her on foot once it cannot', () => {
    const closes = (arms: boolean) => {
      const a = alone();
      if (!arms) { smash(a.mechs, a.m, 'armL'); smash(a.mechs, a.m, 'armR'); }
      a.tick(nowhere, STAGGER + 0.1);
      a.m.pos = [0, 60, -15]; a.m.home = [...a.m.pos]; a.m.yaw = a.m.aim = 0; a.m.wait = 1e9; a.m.goal = null; a.m.route = null;
      wake(a.m);
      const t: Target = { pos: [0, 60.9, 15], vel: [0, 0, 0], mode: 'ground' };
      let stomped = 0, nearest = Infinity;
      for (let k = 0; k < 22 * 120; k++) { a.tick(t); stomped += a.mechs.stomps.length; nearest = Math.min(nearest, Math.hypot(a.m.pos[0] - t.pos[0], a.m.pos[2] - t.pos[2])); }
      return { stomped, nearest };
    };
    const armed = closes(true), bare = closes(false);
    expect(armed.nearest).toBeGreaterThan(LAUNCHER.safe);
    expect(armed.stomped).toBe(0);
    expect(bare.nearest).toBeLessThan(STOMP.range);
    expect(bare.stomped).toBeGreaterThan(0);
  });

  it('stops for good when the head goes', () => {
    const { g, mechs, m, tick } = alone(), t = hover(m.pos[0] + 60, 72, m.pos[2]);
    wake(m);
    for (const part of PARTS) smash(mechs, m, part);
    expect(m.down).toBe(true);
    g.bolts.length = g.missiles.length = 0;
    const at = [...m.pos];
    for (let k = 0; k < 6 * 120; k++) { tick(t); expect(g.shots.length + g.missiles.length).toBe(0); }
    expect(m.pos).toEqual(at);
    expect(m.wrecked).toBeGreaterThan(5);
    expect(mechs.active(m)).toBe(false);
    mechs.reset();
    expect(m.down).toBe(false);
    expect(PARTS.every(p => m.parts[p].hp === PART_HP[p])).toBe(true);
  });
});

describe('hitting it', () => {
  const toward = (from: Vec3, to: Vec3): [Vec3, number] => {
    const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], l = Math.hypot(...d);
    return [[d[0] / l, d[1] / l, d[2] / l], l];
  };
  it('an arrow finds the part it is aimed at, wherever the hull is turned', () => {
    const { mechs, m } = alone();
    for (const aim of [0, 1.2, -2.5]) {
      m.aim = aim; m.yaw = aim * 0.5;
      for (const part of PARTS) {
        const c = partCentre(m, part);
        // From out in front of that part, a little above.
        const s = Math.sin(m.aim), k = Math.cos(m.aim);
        const from: Vec3 = [c[0] + s * 30, c[1] + 4, c[2] + k * 30];
        const [dir, l] = toward(from, c), hit = mechs.trace(from, dir, 60)!;
        expect(hit.part).toBe(part);
        // (It's met at the part's own surface: within the box's half-diagonal of its centre.)
        const size = Math.hypot(...BOXES[part].half);
        expect(hit.distance).toBeLessThan(l);
        expect(hit.distance).toBeGreaterThan(l - size);
        expect(mechs.trace(from, dir, l - size - 0.5)).toBeNull();
      }
    }
    // An arm that's gone isn't there to stop one. The shot goes on to whatever is behind: its other arm.
    m.aim = m.yaw = 0;
    const c = partCentre(m, 'armL'), from: Vec3 = [c[0] + 30, c[1], c[2]], [dir] = toward(from, c);
    expect(mechs.trace(from, dir, 60)!.part).toBe('armL');
    smash(mechs, m, 'armL');
    expect(mechs.trace(from, dir, 60)!.part).toBe('armR');
    expect(mechs.trace([m.pos[0] + 30, m.pos[1] + 20, m.pos[2]], [-1, 0, 0], 60)).toBeNull();
  });

  it('its launchers tip from the elbow: the tubes and what an arrow can hit tip with them', () => {
    const { mechs, m } = alone();
    m.aim = m.yaw = 0;
    const pivot = BOXES.armL.pivot!, out = Math.hypot(MUZZLE[1] - pivot[1], MUZZLE[2] - pivot[2]), rest = Math.atan2(MUZZLE[1] - pivot[1], MUZZLE[2] - pivot[2]);
    for (const pitch of [0, 0.8, -0.4]) {
      m.pitch = pitch;
      const tubes = [0, 1, 2, 3].map(i => mechs.muzzle(m, 'armL', i));
      const mid = [0, 1, 2].map(i => tubes.reduce((sum, p) => sum + p[i], 0) / 4) as Vec3;
      // Four mouths, none the same, about a middle that swings round the elbow.
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(Math.hypot(tubes[i][0] - tubes[j][0], tubes[i][1] - tubes[j][1], tubes[i][2] - tubes[j][2])).toBeGreaterThan(0.15);
      expect(Math.hypot(mid[1] - (m.pos[1] + pivot[1]), mid[2] - (m.pos[2] + pivot[2]))).toBeCloseTo(out, 5);
      expect(Math.atan2(mid[1] - (m.pos[1] + pivot[1]), mid[2] - (m.pos[2] + pivot[2]))).toBeCloseTo(rest + pitch, 5);
      // The other arm's are the same, mirrored.
      const other = mechs.muzzle(m, 'armR', 1);
      expect([other[0] - m.pos[0], other[1], other[2]]).toEqual([-(tubes[0][0] - m.pos[0]), tubes[0][1], tubes[0][2]]);
      // An arrow across its front finds the tubes where they now are, and nothing where they were.
      const back = 0.4, tip: Vec3 = [mid[0], mid[1] - back * Math.sin(pitch), mid[2] - back * Math.cos(pitch)];
      expect(mechs.trace([tip[0] + 20, tip[1], tip[2]], [-1, 0, 0], 22)?.part).toBe('armL');
      if (pitch) expect(mechs.trace([m.pos[0] + 20, m.pos[1] + MUZZLE[1], m.pos[2] + MUZZLE[2] - back], [-1, 0, 0], 40)).toBeNull();
    }
  });

  it('is out of reach of her fists from the ground: its arms from level with them, its head once they are gone', () => {
    const { mechs, m } = alone();
    m.aim = m.yaw = 0;
    // At its feet, whichever way she faces: nothing to hit.
    for (const dir of [[-1, 0, 0], [0, 0, -1], [1, 0, 0]] as Vec3[]) expect(mechs.strike([m.pos[0] + 1.6, 61.1, m.pos[2] + 1.2], dir, 1.2)).toBeNull();
    // Up level with an arm, beside it.
    const arm = partCentre(m, 'armL'), at: Vec3 = [arm[0] + 1.4, arm[1], arm[2]];
    const first = mechs.strike(at, [-1, 0, 0], 1.2)!;
    expect(first.part).toBe('armL');
    expect(m.parts.armL.hp).toBe(PART_HP.armL - 1);
    // Facing away, or out of reach: nothing.
    expect(mechs.strike(at, [1, 0, 0], 1.2)).toBeNull();
    expect(mechs.strike([arm[0] + 5, arm[1], arm[2]], [-1, 0, 0], 1.2)).toBeNull();
    // In its face: armoured while it has an arm.
    const head = partCentre(m, 'head'), front: Vec3 = [head[0], head[1], head[2] + 1.4];
    const glance = mechs.strike(front, [0, 0, -1], 1.2)!;
    expect(glance.part).toBe('head');
    expect(glance.deflected).toBe(true);
    expect(m.parts.head.hp).toBe(PART_HP.head);
    for (const part of ARMS) while (m.parts[part].hp) mechs.damage(m, part, partCentre(m, part));
    let final = false;
    for (let i = 0; i < PART_HP.head; i++) { const hit = mechs.strike(front, [0, 0, -1], 1.2)!; expect(hit.part).toBe('head'); final = hit.final; }
    expect(final).toBe(true);
  });

  it('is solid to walk into', () => {
    const { mechs, m } = alone();
    const into = mechs.touching([m.pos[0] + 0.5, 61, m.pos[2]], 0.35, 60, 1.8)!;
    expect(into.mech).toBe(m);
    expect(into.push[0]).toBeGreaterThan(0.5);
    expect(mechs.touching([m.pos[0] + 3, 61, m.pos[2]], 0.35, 60, 1.8)).toBeNull();
    expect(mechs.touching([m.pos[0], 70, m.pos[2]], 0.35, 69, 1.8)).toBeNull();
  });
});
