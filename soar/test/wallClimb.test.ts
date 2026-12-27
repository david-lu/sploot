import { Raycaster, Vector3 } from 'three';
import { describe, expect, it, onTestFinished } from 'vitest';
import { canAim } from '../src/bow';
import { Flyer, STAMINA } from '../src/flight';
import { WALL_LEAP } from '../src/wallClimb';
import { CitySolid } from '../src/solid';
import { RuinCity } from '../src/ruins';
import { kindGeometry } from '../src/ruinMeshes';
import type { World } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, flying, keys, run, wrap } from './helpers';

const fey = useCharacter();
const up = keys({ forward: true });
function face(height = 12, width = 6): World {
  return { ...empty, spawn: { pos: [0, 0, -0.35], yaw: 0 },
    blocks: [{ kind: 'platform', min: [-width / 2, 0, 0], max: [width / 2, height, 5] }] };
}
function grab(w = face()) {
  const f = new Flyer(w);
  f.hip = fey.hipHeight;
  f.respawn();
  f.step(keys({ jump: true }), DT);
  expect(f.vel[1]).toBeGreaterThan(5);
  expect(f.climbing).toBe(false);
  run(f, 0.8);
  expect(f.wall).toBeTruthy();
  return f;
}

describe('free climbing', () => {
  it('can ascend the entire west buttress on the tower meshes without flying or exhausting a bar', async () => {
    await CitySolid.ready;
    const city = new RuinCity({ cloud: -150, floor: -290 });
    city.launchTower(28, 1280, true);
    const solid = new CitySolid(city.sections.map(s => {
      const mesh = kindGeometry(city.kinds[s.kind], 0).building;
      mesh.scale(...s.scale).rotateY(s.turn * Math.PI / 2).translate(...s.pos);
      mesh.computeBoundingSphere();
      const vertices = mesh.getAttribute('position').array as Float32Array;
      const indices = Uint32Array.from(mesh.getIndex()!.array);
      return { centre: mesh.boundingSphere!.center.toArray(), reach: mesh.boundingSphere!.radius, mesh: () => ({ vertices, indices }) };
    }));
    onTestFinished(() => solid.rapier.free());
    const yaw = Math.PI / 2;
    const f = new Flyer({ ...empty, solid, blocks: city.blocks, spawn: { pos: [-314, 12, 0], yaw } });
    f.hip = fey.hipHeight;
    f.respawn();
    const forward = keys({ forward: true, cameraYaw: yaw }), rest = keys({ cameraYaw: yaw });
    let stopped = 0, stamina = 1;
    // Walk until the next wall, recover on the flat and jump once. There
    // are no forced landings, stamina resets or position changes en route.
    for (let frame = 0; frame < 1200 / DT; frame++) {
      if (frame % 120 === 0) solid.focus(f.pos, true);
      const x = f.pos[0], ready = stopped > 24;
      f.step(ready ? f.stamina >= 0.89 ? { ...forward, jump: true } : rest : forward, DT);
      stopped = f.mode === 'ground' && Math.abs(f.pos[0] - x) < 0.00005 ? stopped + 1 : 0;
      stamina = Math.min(stamina, f.stamina);
      if (f.mode === 'flying' || f.mode === 'crashed' || (f.mode === 'ground' && f.pos[1] > 1280)) break;
    }
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(1280);
    expect(stamina).toBeGreaterThan(0.3);
  }, 30000);

  it('requires a jump at the face, even after sprinting into it or falling alongside it', () => {
    const f = new Flyer(face());
    run(f, 1.5, keys({ forward: true, shift: true }));
    expect(f.climbing).toBe(false);
    expect(f.mode).toBe('ground');
    f.placeAt([0, 5, -0.35], 0, false, [0, 0, 0]);
    run(f, 0.7, up);
    expect(f.mode).toBe('air');
    expect(f.climbing).toBe(false);
    expect(f.vel[1]).toBeLessThan(-6);
    run(f, 0.6, up);
    f.step(keys({ jump: true, forward: true }), DT);
    run(f, 0.65, up);
    expect(f.wall).toBeTruthy();
  });

  it('catches a running jump but ignores a post and a jump facing away', () => {
    const f = new Flyer(face());
    f.pos[2] = -3;
    run(f, 0.46, up);
    f.step(keys({ jump: true, forward: true }), DT);
    run(f, 0.8, up);
    expect(f.wall).toBeTruthy();
    for (const w of [face(6, 0.4), { ...face(), spawn: { ...face().spawn, yaw: Math.PI } }]) {
      const miss = new Flyer(w);
      miss.step(keys({ jump: true }), DT);
      run(miss, 1.3);
      expect(miss.climbing).toBe(false);
      expect(miss.mode).toBe('ground');
    }
  });

  it('hangs without recovering, scales with the stick, traverses and climbs down to the floor', () => {
    const f = grab(), y = f.pos[1];
    f.stamina = 0.65;
    run(f, 2, keys({ melee: true }));
    expect(f.busy).toBe(true);
    expect(f.canJumpKick || f.canOpenSuit || canAim(f) || f.canSummon).toBe(false);
    expect(f.stamina).toBe(0.65);
    expect(f.pos[1]).toBe(y);
    run(f, 1, keys({ moveForward: 0.5, cameraYaw: Math.PI }));
    const rise = f.pos[1] - y;
    expect(rise).toBeGreaterThan(0.5);
    run(f, 1, keys({ right: true }));
    expect(f.pos[0]).toBeCloseTo(-2 * rise);
    expect(f.stamina).toBeCloseTo(0.65 - 3 * rise * STAMINA.wallPerMetre, 6);
    run(f, 2.5, keys({ back: true }), g => g.mode === 'ground');
    expect(f.wall).toBeNull();
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(f.hip);
  });

  it('hands off to a two-handed pull-up, then earns the roof checkpoint', () => {
    const f = grab(face(6));
    run(f, 4, up, g => !!g.climb);
    expect(f.climb?.edge[1]).toBeCloseTo(6);
    expect(f.wall).toBeNull();
    expect(f.landed.size).toBe(0);
    run(f, 1.25);
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(6 + f.hip);
    expect(f.landed.size).toBe(1);
  });

  it('keeps reaching after a kick away from the wall even when jump is released', () => {
    const w = face();
    w.blocks.push({ kind: 'platform', min: [-4, 0, -8], max: [4, 3.65, -4] });
    const f = grab(w);
    f.step(keys({ jump: true, back: true }), DT);
    run(f, 1, keys(), g => !!g.climb);
    expect(f.climb?.edge[2]).toBeCloseTo(-4, 2);
    run(f, 1.3);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(3.65);
  });

  it('keeps both shoulders covered and the cape behind the hips through reaches and a wall leap', () => {
    const f = grab();
    const { position, uv } = fey.wings.geometry.attributes;
    const ray = new Raycaster();
    let coverage = Infinity, clearance = Infinity;
    for (let frame = 0; frame < 150; frame++) {
      f.step({ ...up, jump: frame === 80 }, DT);
      f.step(up, DT);
      fey.update(f, 2 * DT);
      if (frame === 80) expect(f.wall?.leap).toBeTruthy();
      if (frame < 24) continue;
      fey.wings.updateMatrixWorld();
      const back = new Vector3(0, 0, -1).applyQuaternion(fey.wings.quaternion);
      for (const side of ['L', 'R']) {
        const shoulder = fey.root.getObjectByName('upperArm' + side)!.getWorldPosition(new Vector3());
        const elbow = fey.root.getObjectByName('lowerArm' + side)!.getWorldPosition(new Vector3());
        ray.set(shoulder.lerp(elbow, 0.3), back);
        const [cloth] = ray.intersectObject(fey.wings);
        coverage = Math.min(coverage, cloth?.distance ?? 0);
      }
      for (let i = 0; i < position.count; i++) {
        if (uv.getX(i) !== 0.5 || uv.getY(i) !== 1) continue;
        const hem = fey.wings.localToWorld(new Vector3().fromBufferAttribute(position, i));
        clearance = Math.min(clearance, f.pos[2] - hem.z);
      }
    }
    expect(coverage).toBeGreaterThan(0.045);
    expect(clearance).toBeGreaterThan(0.1);
    expect(clearance).toBeLessThan(0.75);
  });

  it('stops at a side edge and under a thin overhang without charging for blocked movement', () => {
    const w = face(9, 2);
    w.blocks[0].max[2] = 0.12; // too thin for a hold on the return face
    w.blocks.push({ kind: 'rock', min: [-3, 4.1, -2], max: [3, 4.12, 0] });
    const f = grab(w);
    run(f, 1.3, keys({ left: true }));
    expect(f.pos[0]).toBeGreaterThan(0.6);
    expect(f.pos[0]).toBeLessThan(0.7);
    run(f, 2, up);
    expect(f.pos[1] - f.hip + f.height).toBeLessThanOrEqual(4.1);
    expect(f.pos[1]).toBeGreaterThan(3);
    const stamina = f.stamina;
    run(f, 1, up);
    expect(f.stamina).toBe(stamina);
    expect(f.wall).toBeTruthy();
  });

  it.each([-1, 1])('turns smoothly around an outside corner in direction %i', side => {
    const f = grab(face(9, 2));
    const across = keys({ moveRight: -side });
    run(f, 1, across, g => !!g.wall?.corner);
    expect(f.wall?.corner).toBeTruthy();
    let frames = 0;
    const anchors: Vector3[] = [];
    while (f.wall?.corner && ++frames < 200) {
      const yaw = f.yaw, pos = f.pos;
      f.step(across, DT);
      fey.update(f, DT);
      const turn = f.wall?.corner?.progress ?? 1;
      if (turn > 0.34 && turn < 0.52) {
        anchors.push(fey.root.getObjectByName(side === 1 ? 'handL' : 'handR')!.getWorldPosition(new Vector3()));
      }
      expect(Math.abs(wrap(f.yaw - yaw))).toBeLessThan(0.04);
      expect(Math.hypot(...f.pos.map((v, i) => v - pos[i]))).toBeLessThan(0.026);
    }
    expect(frames).toBeGreaterThan(80);
    expect(anchors.length).toBeGreaterThan(16);
    expect(Math.max(...anchors.map(p => p.distanceTo(anchors[0])))).toBeLessThan(0.025);
    expect(f.yaw).toBeCloseTo(-side * Math.PI / 2);
    expect(f.pos[0]).toBeCloseTo(side * 1.4);
    run(f, 0.5, across);
    expect(f.pos[2]).toBeGreaterThan(0.88);
    expect(f.wall).toBeTruthy();
  });

  it('turns in an inside corner and can keep ascending the adjoining face', () => {
    const w = face();
    w.blocks.push({ kind: 'rock', min: [1, 0, -5], max: [3, 10, 0] });
    const f = grab(w);
    run(f, 2.2, keys({ left: true }));
    expect(f.wall).toBeTruthy();
    expect(f.yaw).toBeCloseTo(Math.PI / 2);
    expect(f.pos[2]).toBeLessThan(-0.75);
    const y = f.pos[1];
    run(f, 1, up);
    expect(f.pos[1] - y).toBeCloseTo(1.326);
  });

  it('allows a deliberate slow flying catch and keeps other wall impacts', () => {
    // (Unbraked at 22 m/s she bounces off, hurt; at 45 she's knocked out.)
    for (const [speed, brake, catchWall, after] of [[22, true, true, 'air'], [29, true, true, 'air'], [22, false, false, 'flying'], [45, true, false, 'crashed']] as const) {
      const f = flying(face(), [0, 6, -1.35], [0, -1, speed]);
      run(f, 0.3, keys({ brake }), g => g.mode !== 'flying');
      expect(!!f.wall).toBe(catchWall);
      expect(f.mode).toBe(after);
      if (after === 'flying') { expect(f.health).toBeLessThan(0.7); expect(f.vel[2]).toBeLessThan(0); }
      if (catchWall) {
        const y = f.pos[1];
        run(f, 0.75, keys({ forward: true, brake: true }));
        expect(f.pos[1] - y).toBeGreaterThan(0.55);
        expect(f.wall?.leap).toBeNull();
      }
    }
  });

  it('leaps up or across for a single cost and pushes away with back + jump', () => {
    const f = grab(), y = f.pos[1];
    for (const right of [false, true]) {
      f.step(keys({ jump: true, right }), DT);
      expect(f.wall?.leap).toBeTruthy();
      run(f, WALL_LEAP.end - DT);
      expect(f.wall?.leap).toBeNull();
    }
    expect(f.pos[1] - y).toBeCloseTo(1.8);
    expect(f.pos[0]).toBeCloseTo(-1.8);
    expect(f.stamina).toBeCloseTo(1 - 2 * STAMINA.wallLeap, 6);
    f.step(keys({ jump: true, back: true }), DT);
    expect(f.climbing).toBe(false);
    expect(f.vel[1]).toBeGreaterThan(4);
    expect(f.vel[2]).toBeLessThan(-4);
  });

  it('reaches up during the initial jump without interrupting the ascent', () => {
    const f = new Flyer(face());
    f.step(keys({ jump: true }), DT);
    run(f, 0.37);
    expect(f.wallReach).toBeTruthy();
    expect(f.wall).toBeNull();
    expect(f.vel[1]).toBeGreaterThan(1);
    run(f, 0.2);
    expect(f.wallReach).toBeNull();
    expect(f.wall).toBeTruthy();
  });

  it.each([0, -1, 1])('loads the legs, leaves the face, catches with one hand then replants (%i)', left => {
    const f = grab();
    const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    fey.update(f, DT);
    const y = joint('hips').y, start = f.pos[1];
    const hand = 'hand' + (left < 0 ? 'R' : 'L'), anchors: Vector3[] = [];
    let lowest = y, gap = 0, rise = 0, free = 0;
    for (let n = 0; n < 78; n++) {
      f.step(keys({ jump: n === 0, moveRight: -left }), DT);
      fey.update(f, DT);
      const t = (n + 1) * DT;
      if (t <= WALL_LEAP.push) lowest = Math.min(lowest, joint('hips').y);
      gap = Math.max(gap, -f.pos[2]);
      rise = Math.max(rise, f.pos[1] - start);
      if (['handL', 'handR', 'toeL', 'toeR'].every(name => joint(name).z < -0.10)) free++;
      if (t >= WALL_LEAP.catch) anchors.push(joint(hand));
    }
    expect(y - lowest).toBeGreaterThan(0.10);
    expect(gap).toBeGreaterThan(0.52);
    expect(rise).toBeGreaterThan(left ? 0.22 : 1.7);
    expect(f.pos[1] - start).toBeCloseTo(left ? 0 : 1.8, 4);
    expect(f.pos[2]).toBeCloseTo(-0.4);
    expect(free).toBeGreaterThan(12);
    expect(Math.max(...anchors.map(v => v.distanceTo(anchors[0])))).toBeLessThan(0.02);
    expect(f.wall?.leap).toBeNull();
  });

  it('spans missing holds with a clear path and rejects an obstructed launch', () => {
    const w = face(12, 2);
    w.blocks[0].max[0] = 0.45;
    w.blocks.push({ kind: 'rock', min: [1.25, 0, 0], max: [4, 12, 5] });
    const f = grab(w);
    f.step(keys({ jump: true, left: true }), DT);
    run(f, WALL_LEAP.end);
    expect(f.pos[0]).toBeCloseTo(1.8);
    expect(f.wall).toBeTruthy();
    const blocked = face();
    blocked.blocks.push({ kind: 'rock', min: [-3, 3.36, -2], max: [3, 3.4, 0] });
    const g = grab(blocked);
    const stamina = g.stamina;
    g.step(keys({ jump: true }), DT);
    expect(g.wall?.leap).toBeNull();
    expect(g.stamina).toBe(stamina);
  });

  it('lands a diagonal jump on an angled wall and transfers directly to a reachable lip', () => {
    const f = ramp(80);
    run(f, 1, up);
    f.step(keys({ jump: true, forward: true }), DT);
    run(f, 1, up, g => !!g.wall);
    run(f, 0.35);
    const y = f.pos[1];
    f.step(keys({ jump: true, forward: true, right: true }), DT);
    run(f, WALL_LEAP.end);
    expect(f.pos[1] - y).toBeCloseTo(Math.sin(80 * Math.PI / 180) * 1.8 / Math.SQRT2, 2);
    expect(f.wall?.face.distance).toBeCloseTo(0.4);
    run(f, 0.55, up);
    f.step(keys({ jump: true }), DT);
    run(f, 2);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(6, 2);
  });

  it.each([[-1, -1], [1, -1], [0.8, -0.2]])('kicks off along both axes of the stick (%f, %f)', (right, forward) => {
    const f = grab();
    f.step(keys({ moveRight: right, moveForward: forward, jump: true }), DT);
    expect(f.climbing).toBe(false);
    expect(f.vel[0]).toBeCloseTo(-4.8 * right / Math.hypot(right, forward));
    expect(f.vel[2]).toBeCloseTo(4.8 * forward / Math.hypot(right, forward));
    expect(f.vel[1]).toBeGreaterThan(4);
  });

  it.each([-1, 1])('carries an unsupported sideways jump off the edge (%i)', side => {
    const f = grab(face(12, 2));
    f.step(keys({ moveRight: side, jump: true }), DT);
    expect(f.climbing).toBe(false);
    expect(f.vel[0] * side).toBeLessThan(-4);
    run(f, 0.75, keys({ moveRight: side }));
    expect(f.wall).toBeNull();
    expect(f.vel[1]).toBeLessThan(0);
    expect(f.pos[0] * side).toBeLessThan(-2);
  });

  it('covers more wall per stroke and braces on curled fingertips', () => {
    const f = grab();
    const joint = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    fey.update(f, DT);
    const first = joint('handL').y;
    expect(joint('handL').z).toBeLessThan(-0.075);
    expect(joint('middle3L').z - joint('middle1L').z).toBeGreaterThan(0.045);
    run(f, 0.3, up);
    fey.update(f, DT);
    expect(joint('handL').y - first).toBeGreaterThan(0.6);
  });

  it('falls on letting go or exhaustion, even with forward held, then permits the wingsuit', () => {
    for (const tired of [false, true]) {
      const f = grab();
      run(f, 4.6, up);
      if (tired) f.stamina = 0.0001;
      else f.toggleCrouch();
      f.step(up, DT);
      expect(f.stamina === 0).toBe(tired);
      expect(f.wall).toBeNull();
      expect(f.canOpenSuit).toBe(true);
      run(f, 0.14, up);
      expect(f.climbing).toBe(false);
      expect(f.vel[1]).toBeLessThan(-1);
      f.step(keys({ jump: true }), DT);
      expect(f.mode).toBe('flying');
    }
  });

  it('clears grips and pending catches on reset, noclip and knockout', () => {
    for (const reset of [(f: Flyer) => f.respawn(), (f: Flyer) => f.setNoclip(true), (f: Flyer) => f.shot([0, 0, -1], 1)]) {
      const f = grab();
      reset(f);
      expect(f.wall).toBeNull();
    }
    const f = new Flyer(face());
    f.step(keys({ jump: true }), DT);
    f.setNoclip(true);
    f.setNoclip(false);
    run(f, 0.7, up);
    expect(f.mode).toBe('ground');
  });

  it('uses the oriented Rapier face and can finish on its roof', async () => {
    await CitySolid.ready;
    const solid = new CitySolid([]);
    onTestFinished(() => solid.rapier.free());
    const yaw = 0.67, x = Math.sin(yaw), z = Math.cos(yaw);
    solid.addRoofProp([0, 99, 0], [18, 1, 18], 0);
    solid.addRoofProp([x * 2, 100, z * 2], [6, 6, 4], yaw);
    solid.focus([0, 101, 0], true);
    const f = grab({ ...empty, solid, spawn: { pos: [-0.35 * x, 100, -0.35 * z], yaw: yaw - 0.25 } });
    expect(f.yaw).toBeCloseTo(yaw, 2);
    run(f, 0.6, keys({ left: true }));
    expect(f.pos[0] * z - f.pos[2] * x).toBeGreaterThan(0.58);
    expect(f.pos[0] * x + f.pos[2] * z).toBeCloseTo(-0.40, 2);
    run(f, 5, up, g => g.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(106 + f.hip, 2);
  });

  it('climbs around both corners of a rotated column across the yaw wrap', async () => {
    await CitySolid.ready;
    const solid = new CitySolid([]);
    onTestFinished(() => solid.rapier.free());
    const yaw = -2.7, x = Math.sin(yaw), z = Math.cos(yaw);
    solid.addRoofProp([0, 99, 0], [18, 1, 18], 0);
    solid.addRoofProp([x, 100, z], [2, 9, 2], yaw);
    solid.focus([0, 101, 0], true);
    const f = grab({ ...empty, solid, spawn: { pos: [-0.35 * x, 100, -0.35 * z], yaw } });
    run(f, 4.4 / 1.3, keys({ left: true }));
    expect(f.wall).toBeTruthy();
    expect(wrap(f.yaw - yaw + Math.PI)).toBeCloseTo(0, 2);
    expect(f.pos[0] * x + f.pos[2] * z).toBeCloseTo(2.4, 2);
  });

  it('keeps the supporting wrist and opposite boot on their holds between reaches', () => {
    const f = grab();
    const point = (name: string) => fey.root.getObjectByName(name)!.getWorldPosition(new Vector3());
    let fixed = 0;
    for (let i = 0; i < 130; i++) {
      const wrist = point('handR'), foot = point('footL');
      f.step(up, DT);
      fey.update(f, DT);
      if (i < 1) continue;
      if (f.wall!.hands[0].lift > 0.15) {
        expect(point('handR').distanceTo(wrist)).toBeLessThan(0.003);
        expect(point('footL').distanceTo(foot)).toBeLessThan(0.003);
        fixed++;
      }
      for (const s of ['L', 'R']) {
        for (const joint of ['hand', 'middle3', 'lowerLeg', 'foot', 'toe']) {
          expect(point(joint + s).z, joint + s).toBeLessThan(0.005);
        }
      }
    }
    expect(fixed).toBeGreaterThan(40);
  });
});

function ramp(degrees: number, forward = 0, across = 0, height = 6) {
  const angle = degrees * Math.PI / 180;
  const depth = height / Math.tan(angle);
  return hillside([[0, -10], [0, 0], [height, depth], [height + forward * 4, depth + 4]], across, angle);
}

function hillside(profile: number[][], across = 0, angle = Math.PI / 2) {
  const vertices: number[] = [], indices: number[] = [];
  for (const [y, z] of profile) {
    const i = vertices.length / 3;
    for (const x of [-4, 4]) {
      const rise = i >= 4 ? x * across : 0;
      vertices.push(x, y + rise, z + rise / Math.tan(angle));
    }
    if (i) indices.push(i - 2, i, i + 1, i - 2, i + 1, i - 1);
  }
  const solid = new CitySolid([{ centre: [0, 3, 0], reach: 20, mesh: () => ({
    vertices: new Float32Array(vertices), indices: new Uint32Array(indices),
  }) }]);
  onTestFinished(() => solid.rapier.free());
  solid.focus([0, 0, 0], true);
  const f = new Flyer({ ...empty, solid, spawn: { pos: [0, 0, -1], yaw: 0 } });
  f.hip = fey.hipHeight;
  f.respawn();
  return f;
}

describe('climbing inclines', () => {
  it.each([[46, 44], [55, 30], [65, 35], [75, 40]])('walks through a %i° climb and straightens up at %i°', (steep, top) => {
    const end = 4 / Math.tan(steep * Math.PI / 180);
    const f = hillside([[0, -4], [0, -1], [0.5, 0], [4.5, end], [4.5 + 6 * Math.tan(top * Math.PI / 180), end + 6]]);
    run(f, 1, up, g => !!g.wall);
    expect(f.wall).toBeTruthy();
    const start = [...f.pos];
    run(f, 0.08, up);
    expect(Math.hypot(...f.pos.map((x, i) => x - start[i]))).toBeGreaterThan(0.08);
    let largestStep = 0;
    run(f, 6, up, g => {
      largestStep = Math.max(largestStep, Math.hypot(...g.pos.map((x, i) => x - g.prevPos[i])));
      return !g.wall;
    });
    expect(f.mode).toBe('ground');
    expect(f.pos[2]).toBeCloseTo(end, 1);
    expect(largestStep).toBeLessThan(0.08);
    run(f, 0.6, up);
    expect(f.pos[2]).toBeGreaterThan(end + 1);
    expect(f.mode).toBe('ground');
  });

  it.each([[0.4, 1, 0, true], [0.36, 0.7, 0.09, true], [0.45, 1, 0.08, false], [0.24, 1.2, 0.08, false]] as const)(
    'checks the actual rim of a %s m step with grade %s and bevel %s', (height, grade, bevel, pass) => {
      const f = hillside([[0, -4], [0, 0], [height, bevel], [height + 4 * grade, 4 + bevel]]);
      run(f, 1, up);
      expect(f.pos[2] > 0.8).toBe(pass);
      expect(f.mode).toBe('ground');
    });

  it.each([45, 60, 80, 90])('brakes into a %i° mesh, grips it, then climbs down to walk', a => {
    const { world } = ramp(a);
    const z = 3 / Math.tan(a * Math.PI / 180);
    const f = flying(world, [0, 3, z - 1.4], [0, -3, 28]);
    f.step(keys({ jump: true, brake: true }), DT);
    run(f, 0.2, keys({ brake: true }), g => g.mode !== 'flying');
    expect(f.wall).toBeTruthy();
    run(f, 6, keys({ back: true }), g => g.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(f.wall).toBeNull();
  });

  it.each([[90, 1, 0], [90, -0.85, 0], [90, 0, 0.8], [80, 0.65, 0],
    [80, 0, -0.7], [60, -0.6, 0], [46, 1, 0]])('pulls over %i° onto a grade of %f forward and %f across', (a, grade, side) => {
    const f = ramp(a, grade, side);
    run(f, 1, up);
    f.step(keys({ forward: true, jump: true }), DT);
    run(f, 10, up, g => !!g.climb);
    expect(f.climb?.narrow).toBe(false);
    run(f, 1.5);
    expect(f.mode).toBe('ground');
    const depth = f.pos[2] - 6 / Math.tan(a * Math.PI / 180);
    expect(depth).toBeGreaterThan(0.35);
    expect(f.pos[1] - f.hip).toBeCloseTo(6 + grade * depth + side * f.pos[0], 2);
  });

  it('plants the hands at different heights along a sloped lip', () => {
    const f = ramp(90, 0, 0.6);
    run(f, 1, up);
    f.step(keys({ forward: true, jump: true }), DT);
    run(f, 8, up, g => !!g.climb);
    let samples = 0;
    while (f.climb) {
      f.step(keys(), DT);
      fey.update(f, DT);
      const t = f.climb?.time ?? 1;
      if (t > 0.23 && t < 0.35) {
        for (const hand of ['handL', 'handR']) {
          const p = fey.root.getObjectByName(hand)!.getWorldPosition(new Vector3());
          expect(Math.abs(p.y - (6.04 + p.x * 0.6))).toBeLessThan(0.035);
        }
        samples++;
      }
    }
    expect(samples).toBeGreaterThan(10);
  });

  it('uses the landing slope for a low step too, and rejects a top steeper than 45°', () => {
    for (const grade of [0.9, 1.2]) {
      const f = ramp(90, grade, 0, 1.5);
      run(f, 0.5, up);
      f.step(keys({ jump: true }), DT);
      expect(!!f.climb).toBe(grade < 1);
    }
  });

  it.each([30, 44, 45, 46, 50, 60, 75, 80, 89, 90, 95])('approaches %i degrees on foot', a => {
    const f = ramp(a);
    run(f, 1.5, keys({ forward: true, shift: true }));
    expect(f.climbing).toBe(false);
    if (a <= 45) expect(f.pos[1] - f.hip).toBeGreaterThan(1);
    else expect(f.pos[1] - f.hip).toBeLessThan(0.04);
  });

  it.each([44, 45, 46, 50, 60, 70, 75, 80, 85, 89, 90, 95])('jumps towards a %i degree face', a => {
    const f = ramp(a);
    run(f, a <= 45 ? 0.37 : 1, up);
    f.step(keys({ forward: true, jump: true }), DT);
    run(f, 1.2, up, g => g.climbing);
    if (a < 45 || a > 90) {
      expect(f.climbing).toBe(false);
      return;
    }
    expect(f.wall).toBeTruthy();
    run(f, 9, up, g => g.mode === 'ground');
    expect(f.mode).toBe('ground');
    expect(f.pos[1]).toBeCloseTo(6 + f.hip, 2);
  });
});
