import { Euler, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { useCharacter } from './character';
import { CitySolid } from '../src/solid';
import { Flyer, FLIGHT_CONTACT, LAND_FOLD_LEAD, LANDING_TIME } from '../src/flight';
import { DT, empty, flying, keys, run, wrap } from './helpers';

const nessa = useCharacter();
const joint = (name: string) => nessa.root.getObjectByName(name)!.getWorldPosition(new Vector3());

function approach(speed: number, sink: number, brake = false) {
  const f = flying(empty, [0, 2.45, 0], [0, -sink, speed]);
  f.hip = nessa.hipHeight;
  f.landAssist = f.airBrake = brake ? 1 : 0;
  const input = keys({ brakeTrigger: brake });
  // Start in an established glide, then advance the simulation at twice the render rate.
  for (let i = 0; i < 30; i++) nessa.update(f, 1 / 30);
  const advance = () => {
    f.step(input, DT);
    f.step(input, DT);
    nessa.update(f, 2 * DT);
  };
  expect(joint('head').z - joint('hips').z).toBeGreaterThan(0.35);
  expect(nessa.state.suit).toBeCloseTo(1);
  for (let i = 0; i < 90 && f.mode === 'flying'; i++) {
    advance();
    if (f.mode === 'flying' && f.contactIn > LAND_FOLD_LEAD) expect(nessa.state.land).toBe(0);
  }
  expect(f.mode).toBe('ground');
  expect(f.flightLanding).toBe(true);
  expect(joint('head').y).toBeLessThan(1.15);
  while (f.modeTime < 0.105) advance();
  return { f, advance };
}

describe('landing from horizontal flight', () => {
  it.each([false, true])('folds straight into the wide one-hand plant (brake %s)', (brake) => {
    const { f, advance } = approach(18, 2, brake);
    expect(f.landing).toBe('soft');
    expect(nessa.state.suit).toBe(0);
    expect(joint('lowerLegR').y).toBeCloseTo(0.03, 2);
    expect(joint('handR').y).toBeLessThan(0.06);
    expect(joint('handL').y).toBeGreaterThan(joint('head').y);
    expect(joint('footL').x - joint('lowerLegR').x).toBeGreaterThan(0.9);
    while (f.modeTime < LANDING_TIME.soft + 0.05) advance();
    expect(nessa.state.land).toBe(0);
    expect(joint('hips').y).toBeCloseTo(f.hip, 1);
  });

  it('takes a steeper drop on both hands', () => {
    const { f } = approach(9, 8);
    expect(f.landing).toBe('fourpoint');
    for (const side of ['L', 'R']) expect(joint('hand' + side).y).toBeLessThan(0.06);
  });

  it('stays prone when the roof ends before contact', () => {
    const f = flying({ ...empty, blocks: [{ kind: 'platform', min: [-10, 96, -10], max: [10, 100, 1] }] },
      [0, 100 + FLIGHT_CONTACT + 0.25, 0], [0, -4, 42]);
    f.step(keys(), DT);
    expect(f.pos[2]).toBeLessThan(1);
    expect(f.contactIn).toBe(Infinity);
    run(f, 0.2);
    expect(f.mode).toBe('flying');
  });

  it('runs out a shallow approach and rolls through a fast one', () => {
    const runOut = approach(43, 2);
    expect(runOut.f.landing).toBe('run');
    expect(runOut.f.busy).toBe(false);
    expect(joint('footR').y).toBeGreaterThan(joint('footL').y + 0.1);
    const { f, advance } = approach(60, 6);
    expect(f.landing).toBe('roll');
    while (f.modeTime < 0.21) advance();
    expect(joint('footL').y).toBeGreaterThan(joint('head').y);
    while (f.modeTime < LANDING_TIME.roll + 0.03) advance();
    expect(f.busy).toBe(false);
    expect(nessa.state.roll).toBe(0);
  });

  it('keeps flying over a low pass and clears the landing on respawn', () => {
    const f = flying(empty, [0, FLIGHT_CONTACT + 0.16, 0], [0, 1, 24]);
    f.landAssist = 1;
    f.step(keys({ brakeTrigger: true }), DT);
    expect(f.mode).toBe('flying');
    expect(f.contactIn).toBe(Infinity);
    run(f, 2, keys(), g => g.mode !== 'flying');
    expect(f.flightLanding).toBe(true);
    f.respawn();
    expect(f.flightLanding).toBe(false);
    expect(f.busy).toBe(false);
  });
});

it('keeps the whole flight pose outside a thin wall through impact and recovery', async () => {
  await CitySolid.ready;
  const solid = new CitySolid([{
    centre: [0, 100, 0], reach: 150, mesh: () => ({
      vertices: new Float32Array([-100, 0, 0, 100, 0, 0, 100, 200, 0, -100, 200, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }),
  }]);
  solid.focus([0, 100, 0], true);
  const f = flying({ ...empty, solid }, [0, 100, -0.62], [0, 0, 160]);
  f.hip = nessa.hipHeight;
  for (let i = 0; i < 30; i++) nessa.update(f, 1 / 30);
  f.step(keys(), DT);
  nessa.update(f, DT);
  expect(f.mode).toBe('crashed');
  expect(f.ragdoll!.points.crown.p[2]).toBeLessThan(-0.1);
  let closest = -Infinity;
  run(f, 3, keys({ forward: true }), g => {
    if (!g.ragdoll) return true;
    closest = Math.max(closest, ...Object.values(g.ragdoll.points).map(j => j.p[2]));
    return false;
  });
  expect(closest).toBeLessThan(0);
  expect(f.mode).toBe('flying');
  expect(f.pos[2]).toBeGreaterThan(-12);
  expect(f.vel[2]).toBeLessThan(0);
  solid.rapier.free();
});

describe('getting up from a ragdoll', () => {
  const yaw = 2.7;
  // Put the rig in a known lie and hand it to Rapier. Wake it immediately so the
  // solver doesn't have time to tip a balanced pose over onto another side.
  function wake(clip: string, pitch = 0, roll = 0) {
    const f = new Flyer(empty);
    f.hip = nessa.hipHeight;
    const height = { standUpSeated: 0.13, standUpFolded: 0.4, standUpKneeling: 0.48 }[clip] ?? 0.18;
    f.placeAt([0, height, 0], yaw, false, [0, 0, 0]);
    nessa.preview = { clip, t: 0 };
    nessa.update(f, 1 / 30);
    nessa.preview = null;
    // Leave the lower arm stretched overhead so the hand can sweep round to the plant.
    if (roll) {
      const s = roll < 0 ? 'L' : 'R';
      nessa.root.getObjectByName('upperArm' + s)!.rotation.set(0, 0, -roll);
      nessa.root.getObjectByName('lowerArm' + s)!.rotation.set(0.3, 0, 0);
    }
    nessa.root.quaternion.setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));
    nessa.root.updateMatrixWorld(true);
    f.mode = 'crashed';
    nessa.update(f, DT);
    expect(f.ragdoll).toBeTruthy();
    const joints = ['neck', 'hips', 'handL', 'handR', 'footL', 'footR'];
    const before = joints.map(joint);
    (f as unknown as { wake(to: 'ground'): void }).wake('ground');
    const seek = (time: number) => {
      run(f, time - f.modeTime);
      nessa.update(f, 1 / 30);
    };
    seek(0);
    joints.forEach((name, i) => expect(joint(name).distanceTo(before[i])).toBeLessThan(0.005));
    return { f, seek, before: before[0].sub(before[1]) };
  }

  it.each([
    ['idle', -Math.PI / 2, 0], ['idle', Math.PI / 2, 0],
    ['idle', 0, -Math.PI / 2], ['idle', 0, Math.PI / 2],
    ['standUpSeated', 0, 0], ['standUpFolded', 0, 0], ['standUpKneeling', 0, 0],
  ] as const)('moves from the first tenth of a second through to standing (%s, %s, %s)', (clip, pitch, roll) => {
    const { f, seek } = wake(clip, pitch, roll);
    const joints = () => ['head', 'hips', 'handL', 'handR', 'footL', 'footR'].map(joint);
    let last = joints();
    for (let i = 1; i <= 9; i++) {
      seek(i / 10);
      const now = joints();
      expect(Math.max(...now.map((p, j) => p.distanceTo(last[j])))).toBeGreaterThan(0.03);
      last = now;
    }
    seek(1);
    expect(f.busy).toBe(false);
    expect(joint('hips').y).toBeCloseTo(f.hip, 1);
  });

  it.each(['L', 'R'])('pushes off the %s side without turning over or lifting on a trapped arm', side => {
    const other = side === 'L' ? 'R' : 'L';
    const { f, seek, before } = wake('idle', 0, (side === 'L' ? -1 : 1) * Math.PI / 2);
    expect(f.getUpClip).toBe(side === 'L' ? 'standUpLeft' : 'standUpRight');
    expect(Math.abs(wrap(f.yaw - yaw))).toBeLessThan(0.12);
    for (let i = 1; i <= 10; i++) {
      seek(i / 60);
      expect(joint('hips').y).toBeLessThan(0.28);
      expect(joint('neck').sub(joint('hips')).normalize().dot(before.clone().normalize())).toBeGreaterThan(0.95);
      expect(joint('upperArm' + other).y - joint('upperArm' + side).y).toBeGreaterThan(0.14);
    }
    seek(0.42);
    expect(joint('hand' + side).y).toBeLessThan(0.07);
    expect(joint('hand' + other).y).toBeGreaterThan(0.18);
    expect(joint('foot' + other).y).toBeLessThan(0.09);
    expect(f.busy).toBe(true);
    seek(LANDING_TIME.getup + 0.05);
    expect(f.busy).toBe(false);
    expect(joint('hips').y).toBeCloseTo(f.hip, 1);
  });

  it('braces behind the hips when seated and rocks forward over both planted feet', () => {
    const { f, seek } = wake('standUpSeated');
    expect(f.getUpClip).toBe('standUpSeated');
    seek(0.2);
    expect(joint('hips').y).toBeLessThan(0.2);
    expect(joint('head').y).toBeGreaterThan(0.5);
    for (const s of ['L', 'R']) expect(joint('hand' + s).y).toBeLessThan(0.07);
    seek(0.45);
    const left = joint('footL'), right = joint('footR');
    seek(0.69);
    expect(joint('hips').y).toBeGreaterThan(0.6);
    expect(joint('footL').distanceTo(left)).toBeLessThan(0.02);
    expect(joint('footR').distanceTo(right)).toBeLessThan(0.02);
  });

  it.each(['standUpFolded', 'standUpKneeling'])('steps through a lunge from %s', clip => {
    const { f, seek } = wake(clip);
    expect(f.getUpClip).toBe(clip);
    seek(0.08);
    expect(joint('lowerLegR').y).toBeLessThan(0.09);
    if (clip === 'standUpFolded') {
      expect(joint('handL').y).toBeLessThan(0.08);
      expect(joint('handR').y).toBeLessThan(0.08);
    } else expect(joint('head').y).toBeGreaterThan(0.7);
    seek(0.5);
    expect(joint('lowerLegR').y).toBeLessThan(0.09);
    expect(joint('lowerLegL').y).toBeGreaterThan(0.35);
    expect(joint('footL').y).toBeLessThan(0.09);
  });

  it('tucks both heels and rocks up from the back onto both feet', () => {
    const { f, seek } = wake('idle', -Math.PI / 2);
    expect(f.getUpClip).toBe('standUp');
    seek(0.22);
    expect(joint('head').y).toBeGreaterThan(0.35);
    for (const s of ['L', 'R']) expect(joint('foot' + s).y).toBeGreaterThan(0.15);
    seek(0.5);
    expect(joint('hips').y).toBeGreaterThan(0.25);
    for (const s of ['L', 'R']) expect(joint('foot' + s).y).toBeLessThan(0.09);
  });

  it('pushes straight off both palms and steps through from face down', () => {
    const { f, seek } = wake('idle', Math.PI / 2);
    expect(f.getUpClip).toBe('standUpFront');
    seek(0.23);
    const left = joint('handL'), right = joint('handR'), head = joint('head');
    expect(Math.max(left.y, right.y)).toBeLessThan(0.06);
    seek(0.31);
    expect(joint('head').y).toBeGreaterThan(head.y + 0.08);
    expect(joint('handL').distanceTo(left)).toBeLessThan(0.05);
    expect(joint('handR').distanceTo(right)).toBeLessThan(0.05);
    seek(0.5);
    expect(joint('footR').y).toBeLessThan(0.09);
    expect(joint('footL').y).toBeGreaterThan(0.12);
  });
});
