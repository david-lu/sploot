import { Euler, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { useCharacter } from './character';
import { CitySolid } from '../src/solid';
import { Flyer, FLIGHT_CONTACT, LANDING_TIME } from '../src/flight';
import { DT, empty, flying, keys, run, wrap } from './helpers';

const fey = useCharacter();
const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());

function approach(speed: number, sink: number, brake = false, fps = 60, height = 2.45) {
  const f = flying(empty, [0, height, 0], [0, -sink, speed]);
  f.hip = fey.hipHeight;
  f.runSpeed = fey.pace.run;
  f.sprintSpeed = fey.pace.sprint;
  f.landAssist = f.airBrake = brake ? 1 : 0;
  const input = keys({ brakeTrigger: brake });
  // Start in an established glide.
  for (let i = 0; i < 30; i++) fey.update(f, 1 / 30);
  const advance = () => {
    for (let i = 0; i < 120 / fps; i++) f.step(input, DT);
    fey.update(f, 1 / fps);
  };
  const prone = joint('head').sub(joint('hips'));
  expect(prone.dot(new Vector3(...f.bodyForward))).toBeGreaterThan(0.35);
  expect(fey.state.suit).toBeCloseTo(1);
  let lead = '', gathered = false, kneeDrive = false;
  for (let i = 0; i < 1.5 * fps && f.mode === 'flying'; i++) {
    const lower = joint('footL').y < joint('footR').y ? 'L' : 'R';
    advance();
    if (f.mode === 'flying' && f.contactIn > f.foldLead) expect(fey.state.land).toBe(0);
    if (fey.state.land > 0 && !lead) lead = lower;
    if (f.mode === 'flying' && fey.state.land > 0.25 && fey.state.land < 0.8) gathered = true;
    if (lead && f.mode === 'flying' && f.contactIn > 0.1 && f.landAs === 'run') {
      // Knee ahead of the hips, heel still tucked behind it, free leg
      // extended and chest pitched forward. A rigid rotation can't do this.
      const knee = joint('lowerLeg' + lead), hips = joint('hips');
      kneeDrive ||= knee.z > hips.z + 0.16 && knee.z > joint('toe' + lead).z + 0.23 &&
        joint(lead === 'L' ? 'toeR' : 'toeL').z < hips.z - 0.55 && joint('head').z > hips.z + 0.30;
    }
  }
  expect(f.mode).toBe('ground');
  expect(f.flightLanding).toBe(true);
  expect(joint('head').y).toBeLessThan(1.15);
  return { f, advance, lead, gathered, kneeDrive };
}

describe('landing from horizontal flight', () => {
  it.each([-1, 1])('banks the body and dips the inside hand when the brake steers toward side %i', side => {
    const f = flying({ ...empty, bottom: -90, blocks: [
      { kind: 'platform', min: [20 * side - 10, 93, 56], max: [20 * side + 10, 100, 114] },
    ] }, [0, 120, 0], [0, -12, 50]);
    for (let i = 0; i < 30; i++) fey.update(f, 1 / 30);
    const brake = keys({ brakeTrigger: true });
    for (let i = 0; i < 15; i++) {
      run(f, 1 / 60, brake);
      fey.update(f, 1 / 60);
    }
    // Flying toward +Z, her left hand is on the +X side.
    expect(f.vel[0] * side).toBeGreaterThan(0);
    expect(fey.state.bank * side).toBeLessThan(-0.15);
    expect(new Vector3(1, 0, 0).applyQuaternion(fey.root.quaternion).y * side).toBeLessThan(-0.12);
    expect((joint('handL').y - joint('handR').y) * side).toBeLessThan(-0.25);
  });

  it.each([false, true])('folds straight into the wide one-hand plant (brake %s)', (brake) => {
    const { f, advance } = approach(0.7, 1, brake, 60, 0.91);
    expect(f.landing).toBe('soft');
    while (f.modeTime < 0.105) advance();
    expect(fey.state.suit).toBe(0);
    expect(joint('lowerLegR').y).toBeCloseTo(0.03, 2);
    expect(joint('handR').y).toBeLessThan(0.06);
    expect(joint('handL').y).toBeGreaterThan(joint('head').y);
    expect(joint('footL').x - joint('lowerLegR').x).toBeGreaterThan(0.9);
    while (f.modeTime < LANDING_TIME.soft + 0.05) advance();
    expect(fey.state.land).toBe(0);
    expect(joint('hips').y).toBeCloseTo(f.hip, 1);
  });

  it('plants both hands without sliding on a slow, almost vertical arrival', () => {
    const { f, advance } = approach(0.7, 2.3, false, 60, 1.14);
    expect(f.landing).toBe('fourpoint');
    const at = [...f.pos];
    while (f.modeTime < 0.105) advance();
    for (const side of ['L', 'R']) {
      expect(joint('hand' + side).y).toBeCloseTo(0.04, 2);
      expect(joint('foot' + side).y).toBeCloseTo(0.07, 2);
      expect(joint('toe' + side).y).toBeCloseTo(0.02, 2);
    }
    const palm = joint('handR'), boot = joint('footL');
    while (f.modeTime < 0.14) advance();
    expect(joint('handR').distanceTo(palm)).toBeLessThan(0.01);
    while (f.modeTime < 0.3) advance();
    expect(joint('footL').distanceTo(boot)).toBeLessThan(0.01);
    while (f.modeTime < LANDING_TIME.fourpoint) advance();
    expect(f.pos).toEqual(at);
    expect(fey.state.land).toBe(0);
  });

  it.each([30, 60, 120])('plants both boots at impact and sits back without bouncing at %i fps', fps => {
    const { f, advance, lead, gathered } = approach(1, 9, false, fps, 2.7);
    expect(f.landing).toBe('brace');
    expect(gathered).toBe(true);
    const rear = lead === 'L' ? 'R' : 'L';
    const front = joint('foot' + lead), back = joint('foot' + rear);
    expect(front.z).toBeGreaterThan(back.z);
    expect(front.y).toBeCloseTo(0.07, 2);
    expect(back.y).toBeCloseTo(0.07, 2);
    let hips = joint('hips');
    while (f.modeTime < 0.22) {
      advance();
      expect(joint('foot' + lead).distanceTo(front)).toBeLessThan(0.01);
      expect(joint('foot' + rear).distanceTo(back)).toBeLessThan(0.01);
      const next = joint('hips');
      if (f.modeTime <= 0.10) expect(next.y).toBeLessThan(hips.y + 0.001);
      if (f.modeTime >= 0.10 && f.modeTime < 0.14) {
        expect(next.y).toBeLessThan(0.5);
        expect(next.z).toBeLessThan(back.z - 0.05);
        for (const side of ['L', 'R']) {
          expect(joint('hand' + side).y).toBeGreaterThan(0.4);
          expect(joint('hand' + side).z).toBeGreaterThan(joint('lowerLeg' + side).z);
        }
      }
      hips = next;
    }
    while (f.modeTime < 0.27) advance();
    expect(joint('foot' + lead).y).toBeGreaterThan(front.y + 0.02);
    expect(joint('foot' + rear).distanceTo(back)).toBeLessThan(0.01);
    while (f.modeTime < LANDING_TIME.brace) advance();
    expect(f.busy).toBe(false);
    expect(joint('hips').y).toBeCloseTo(f.hip, 1);
  });

  it('bends less on a gentle catch than on a steep drop', () => {
    const dip = (speed: number, sink: number, height: number) => {
      const { f, advance } = approach(speed, sink, false, 60, height);
      expect(f.landing).toBe('brace');
      const start = joint('hips').y;
      while (f.modeTime < 0.105) advance();
      return start - joint('hips').y;
    };
    const light = dip(2.4, 1, 1.47);
    expect(light).toBeGreaterThan(0.08);
    expect(dip(1, 9, 1.6)).toBeGreaterThan(light + 0.1);
  });

  it('gathers both feet before a hard fall lands with the suit closed', () => {
    const f = new Flyer(empty);
    f.mode = 'air';
    f.hip = fey.hipHeight;
    f.pos = [0, 3, 0];
    f.vel = [0, -10, 0.6];
    let gathered = false;
    for (let i = 0; i < 30 && f.mode === 'air'; i++) {
      run(f, 1 / 60);
      fey.update(f, 1 / 60);
      if (f.mode === 'air' && fey.state.land > 0.5) gathered = true;
    }
    expect(gathered).toBe(true);
    expect(f.landing).toBe('brace');
    expect(f.flightLanding).toBe(false);
    for (const side of ['L', 'R']) expect(joint('foot' + side).y).toBeCloseTo(0.07, 2);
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

  it.each([[18, true, 30], [18, false, 60], [43, false, 60], [18, false, 120]] as const)(
    'plants the lower foot, compresses and steps through at %i m/s (brake %s, %i fps)', (speed, brake, fps) => {
      const { f, advance, lead, gathered, kneeDrive } = approach(speed, 2, brake, fps);
      expect(f.landing).toBe('run');
      expect(kneeDrive).toBe(true);
      expect(f.busy).toBe(false);
      expect(gathered).toBe(true);
      const trail = lead === 'L' ? 'R' : 'L';
      const toe = () => joint('toe' + lead);
      const plant = toe(), height = joint('hips').y;
      expect(plant.y).toBeLessThan(0.04);
      expect(plant.z).toBeGreaterThan(f.pos[2] + 0.22);
      while (f.modeTime < 0.05) {
        advance();
        expect(toe().distanceTo(plant)).toBeLessThan(0.07);
      }
      expect(joint('hips').y).toBeLessThan(height - 0.04);
      expect(joint('foot' + trail).y).toBeGreaterThan(joint('foot' + lead).y + 0.1);
      while (f.modeTime < LANDING_TIME.run) advance();
      expect(fey.state.land).toBe(0);
      expect(fey.state.run + fey.state.sprint).toBeGreaterThan(0.95);
      expect(joint('foot' + trail).z).toBeGreaterThan(joint('foot' + lead).z + 0.5);
      while (f.modeTime < 0.38 && joint('toe' + trail).y > 0.055) advance();
      expect(joint('toe' + trail).y).toBeLessThan(0.055);
      expect(toe().y).toBeGreaterThan(0.2);
    });

  it('shortens the reach and takes more weight over one knee on a steeper run-out at the same speed', () => {
    const catchStep = (speed: number, sink: number, height: number) => {
      const { f, lead, advance } = approach(speed, sink, false, 60, height);
      expect(f.landing).toBe('run');
      const plant = joint('toe' + lead), reach = plant.z - f.pos[2], angle = f.landingAngle;
      while (f.modeTime < 0.067) {
        advance();
        expect(joint('toe' + lead).distanceTo(plant)).toBeLessThan(0.055);
      }
      expect(f.landingAngle).toBe(angle);
      return { speed: f.landSpeed, angle, reach, hips: joint('hips').y, hand: Math.min(joint('handL').y, joint('handR').y) };
    };
    const skim = catchStep(9, 1, 1.2), steep = catchStep(7.5, 2, 2.36);
    expect(Math.abs(steep.speed - skim.speed)).toBeLessThan(0.2);
    expect(steep.angle - skim.angle).toBeGreaterThan(0.30);
    expect(steep.reach).toBeLessThan(skim.reach - 0.03);
    expect(steep.hips).toBeLessThan(skim.hips - 0.07);
    expect(steep.hand).toBeLessThan(skim.hand - 0.12);
  });

  it.each([[18, 2], [8, 2]])('carries the lean through the next stride while running forward from %i m/s', (speed, sink) => {
    const { f, lead } = approach(speed, sink);
    const trail = lead === 'L' ? 'R' : 'L';
    const forward = keys({ forward: true });
    const lean = () => joint('head').sub(joint('hips'));
    const step = () => {
      const prev = lean();
      run(f, 1 / 60, forward);
      fey.update(f, 1 / 60);
      expect(f.busy).toBe(false);
      if (f.modeTime > 0.16) expect(lean().distanceTo(prev)).toBeLessThan(0.055);
    };
    while (f.modeTime < LANDING_TIME.run) step();
    expect(fey.state.land).toBe(0);
    const drive = lean().z;
    expect(drive).toBeGreaterThan(0.26);
    while (f.modeTime < 0.4 && joint('toe' + trail).y > 0.055) step();
    expect(joint('toe' + trail).y).toBeLessThan(0.055);
    expect(joint('toe' + lead).y).toBeGreaterThan(0.2);
    while (f.modeTime < 0.5) step();
    expect(lean().z).toBeLessThan(drive - 0.08);
  });

  it.each([[6, 10, 3.55], [7, 3, 2.45]])('lands on staggered boots and rolls from %i m/s forward and %i down', (speed, sink, height) => {
    const f = flying(empty, [0, height, 0], [0, -sink, speed]);
    f.hip = fey.hipHeight;
    for (let i = 0; i < 30; i++) fey.update(f, 1 / 30);
    const step = () => {
      run(f, 1 / 60, keys({ forward: true }));
      fey.update(f, 1 / 60);
    };
    const preview = new Set<string>();
    for (let i = 0; i < 30 && f.mode === 'flying'; i++) {
      step();
      if (Number.isFinite(f.contactIn)) preview.add(f.landAs);
    }
    expect([...preview]).toEqual(['roll']);
    expect(f.landing).toBe('roll');
    expect(f.rollStyle).toBe('tuck');
    expect(f.rollStop).toBe(false);
    expect(f.rollGather).toBeGreaterThan(0.75);
    while (f.modeTime < 0.05) step();
    const feet = [joint('toeL').y, joint('toeR').y];
    expect(Math.min(...feet)).toBeLessThan(0.04);
    expect(Math.max(...feet)).toBeGreaterThan(0.07);
    while (f.modeTime < 0.22) {
      step();
      expect(joint('head').y).toBeGreaterThan(0.09);
    }
    expect(joint('footL').y).toBeGreaterThan(joint('head').y);
  });

  it.each([30, 60, 120])('takes a stopping roll on the palms and settles on both boots at %i fps', fps => {
    const { f, advance } = approach(7, 3, false, fps);
    expect(f.landing).toBe('roll');
    expect(f.rollStop).toBe(true);
    const palms = [joint('handL'), joint('handR')];
    expect(Math.min(...palms.map(p => p.y))).toBeLessThan(0.045);
    expect(Math.min(joint('toeL').y, joint('toeR').y)).toBeGreaterThan(0.25);
    const chest = joint('chest').y;
    while (f.modeTime < 0.04) advance();
    expect(joint('chest').y).toBeLessThan(chest - 0.025);
    for (const [i, side] of ['L', 'R'].entries()) {
      expect(joint('hand' + side).distanceTo(palms[i])).toBeLessThan(0.055);
    }
    while (f.modeTime < 0.21) {
      advance();
      expect(joint('head').y).toBeGreaterThan(0.09);
    }
    expect(joint('footL').y).toBeGreaterThan(joint('head').y);
    while (f.modeTime < 0.445) advance();
    expect(Math.hypot(...f.vel)).toBeLessThan(0.01);
    expect(joint('hips').y).toBeLessThan(0.60);
    const at = f.pos[2];
    while (f.modeTime < LANDING_TIME.roll + 0.05) advance();
    expect(f.pos[2]).toBeCloseTo(at, 3);
    expect(f.busy).toBe(false);
  });

  it.each([[60, 6, 'shoulder'], [60, 2, 'dive'], [20, 11, 'tuck']] as const)(
    'rolls through a %i m/s approach dropping at %i m/s (%s)', (speed, sink, style) => {
      const { f, advance } = approach(speed, sink);
      expect(f.landing).toBe('roll');
      expect(f.rollStyle).toBe(style);
      if (style !== 'tuck') expect(f.rollGather).toBe(0);
      const z = f.pos[2];
      while (f.modeTime < 0.21) advance();
      expect(joint('footL').y).toBeGreaterThan(joint('head').y);
      expect(fey.state.roll).toBe(1);
      expect(joint('head').y).toBeGreaterThan(0.09);
      while (f.modeTime < LANDING_TIME.roll + 0.03) advance();
      expect(f.pos[2] - z).toBeGreaterThan(2);
      expect(f.busy).toBe(false);
      expect(fey.state.roll).toBe(0);
      if (style !== 'tuck') expect(fey.state.run + fey.state.sprint).toBeGreaterThan(0.95);
      else expect(fey.state.walk + fey.state.run).toBeGreaterThan(0.95);
    });

  it('prepares for a roll when a shallow approach will steepen before impact', () => {
    const f = flying(empty, [0, 2.45, 0], [0, -6, 21]);
    const predicted = new Set<string>();
    run(f, 1, keys(), g => {
      if (Number.isFinite(g.contactIn)) predicted.add(g.landAs);
      return g.mode !== 'flying';
    });
    expect(f.landing).toBe('roll');
    expect([...predicted]).toEqual(['roll']);
  });

  it('stays upright after a roof appears too late to reach for it in flight', () => {
    const f = flying(empty, [0, FLIGHT_CONTACT + 0.006, 0], [0, -2, 30]);
    f.hip = fey.hipHeight;
    for (let i = 0; i < 30; i++) fey.update(f, 1 / 30);
    for (let i = 0; i < 20; i++) {
      run(f, 2 * DT);
      fey.update(f, 2 * DT);
      if (f.modeTime > 0.13) expect(joint('head').y).toBeGreaterThan(1.05);
    }
    expect(f.landing).toBe('run');
    expect(fey.state.suit).toBe(0);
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
  f.hip = fey.hipHeight;
  for (let i = 0; i < 30; i++) fey.update(f, 1 / 30);
  f.step(keys(), DT);
  fey.update(f, DT);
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
    f.hip = fey.hipHeight;
    const height = { standUpSeated: 0.13, standUpFolded: 0.4, standUpKneeling: 0.48 }[clip] ?? 0.18;
    f.placeAt([0, height, 0], yaw, false, [0, 0, 0]);
    fey.preview = { clip, t: 0 };
    fey.update(f, 1 / 30);
    fey.preview = null;
    // Leave the lower arm stretched overhead so the hand can sweep round to the plant.
    if (roll) {
      const s = roll < 0 ? 'L' : 'R';
      fey.root.getObjectByName('upperArm' + s)!.rotation.set(0, 0, -roll);
      fey.root.getObjectByName('lowerArm' + s)!.rotation.set(0.3, 0, 0);
    }
    fey.root.quaternion.setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));
    fey.root.updateMatrixWorld(true);
    f.mode = 'crashed';
    fey.update(f, DT);
    expect(f.ragdoll).toBeTruthy();
    const joints = ['neck', 'hips', 'handL', 'handR', 'middle3L', 'middle3R', 'footL', 'footR'];
    const before = joints.map(joint);
    (f as unknown as { wake(to: 'ground'): void }).wake('ground');
    const seek = (time: number) => {
      run(f, time - f.modeTime);
      fey.update(f, 1 / 30);
    };
    seek(0);
    joints.forEach((name, i) => expect(joint(name).distanceTo(before[i])).toBeLessThan(0.005));
    return { f, seek, before: before[0].sub(before[1]) };
  }

  const starts = [
    ['idle', -Math.PI / 2, 0], ['idle', Math.PI / 2, 0],
    ['idle', 0, -Math.PI / 2], ['idle', 0, Math.PI / 2],
    ['standUpSeated', 0, 0], ['standUpFolded', 0, 0], ['standUpKneeling', 0, 0],
  ] as const;

  it.each(starts)('articulates both hands through the rise from %s, pitch %s, roll %s', (clip, pitch, roll) => {
    const { seek } = wake(clip, pitch, roll);
    const identity = new Quaternion();
    const hands = ['L', 'R'].map(s => {
      const wrist = fey.root.getObjectByName('hand' + s)!;
      const fingers = ['thumb', 'index', 'middle', 'ring', 'pinky'].map(name => ({
        bone: fey.root.getObjectByName(name + (name === 'thumb' ? '1' : '2') + s)!,
        tip: name + '3' + s,
        angles: [] as number[],
      }));
      return { wrist, fingers, previous: wrist.getWorldQuaternion(new Quaternion()) };
    });
    // Stop before the fade to idle so a static hand followed by a crossfade can't pass.
    for (let i = 1; i <= 48; i++) {
      seek(i / 60);
      for (const { wrist, fingers, previous } of hands) {
        const rotation = wrist.getWorldQuaternion(new Quaternion());
        expect(rotation.angleTo(previous)).toBeLessThan(0.55);
        previous.copy(rotation);
        expect(wrist.quaternion.angleTo(identity)).toBeLessThan(Math.PI / 2);
        for (const { bone, tip, angles } of fingers) {
          // Allow the first two frames to clear the original sprawl.
          if (i >= 3) expect(joint(tip).y).toBeGreaterThan(0);
          if (i >= 18) angles.push(bone.quaternion.angleTo(identity));
        }
      }
    }
    for (const { fingers } of hands) for (const { bone, angles } of fingers) {
      expect(Math.max(...angles) - Math.min(...angles), bone.name).toBeGreaterThan(0.04);
    }
  });

  it.each(starts)('moves from the first tenth of a second through to standing (%s, %s, %s)', (clip, pitch, roll) => {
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
    expect(joint('middle3' + side).y).toBeLessThan(0.03);
    expect(joint('middle3' + other).y).toBeGreaterThan(0.1);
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
    for (const s of ['L', 'R']) {
      const wrist = joint('hand' + s);
      expect(wrist.y).toBeLessThan(0.07);
      const across = new Vector3(s === 'L' ? 1 : -1, 0, 0).applyQuaternion(fey.root.quaternion);
      expect(joint('middle3' + s).sub(wrist).dot(across)).toBeGreaterThan(0.13);
    }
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
    seek(0.27);
    const pads = ['index3L', 'pinky3L', 'index3R', 'pinky3R'].map(name => ({ name, position: joint(name) }));
    seek(0.31);
    for (const { name, position } of pads) {
      expect(joint(name).distanceTo(position)).toBeLessThan(0.01);
      expect(joint(name).y).toBeLessThan(0.035);
    }
    expect(joint('head').y).toBeGreaterThan(head.y + 0.08);
    expect(joint('handL').distanceTo(left)).toBeLessThan(0.05);
    expect(joint('handR').distanceTo(right)).toBeLessThan(0.05);
    seek(0.5);
    expect(joint('footR').y).toBeLessThan(0.09);
    expect(joint('footL').y).toBeGreaterThan(0.12);
  });
});
