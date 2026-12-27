import { Box3, type InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, SkinnedMesh, Texture, TextureLoader, Vector3 } from 'three';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SOLDIER_LAYER } from '../src/actorShadows';
import { Bow } from '../src/bow';
import { Effects } from '../src/effects';
import { GUNNER_HEIGHT, HERO_HEIGHT } from '../src/figureSize';
import { REACH } from '../src/flight';
import { GunnerBodies } from '../src/gunnerBody';
import { walkOf } from '../src/gunnerMotion';
import { takeOff } from '../src/jetpack';
import { BACK_OFF, DOWN, Gunners, MISSILE_RELOAD, MUZZLE, RELOAD, RUN, WALK, comeRound } from '../src/npcs';
import { GunnersView } from '../src/npcsView';
import { Ragdoll } from '../src/ragdoll';
import { CitySolid } from '../src/solid';
import type { World } from '../src/world';
import { DT, STANCE, empty, flying, keys } from './helpers';

const roof: World = {
  ...empty, blocks: [{ kind: 'rock', min: [-12, 0, -12], max: [12, 40, 12] }],
  spawn: { pos: [5000, 0, 5000], yaw: 0 },
};
const bodies = new GunnerBodies();
const distant = new GunnersView(new Gunners(roof));
const eye = new Vector3(0, 42, 4);
const away = new Vector3(1000, 40, 1000);
/** A frame of the bodies, each soldier's facing first brought round as the soldiers' own step does. */
const frame = (crew: Gunners, dt = 1 / 60) => { for (const g of crew.gunners) comeRound(g, dt); return bodies.update(crew, eye, dt); };
const joint = (name: string) => bodies.group.getObjectByName(name)!.getWorldPosition(new Vector3());

// Load the actual rig and props, with file URLs in place of the Vite server.
beforeAll(async () => {
  const fs = await import(/* @vite-ignore */ 'node:fs' as string);
  const fetch = globalThis.fetch;
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('ProgressEvent', Event);
  vi.stubGlobal('createImageBitmap', async () => ({}));
  vi.stubGlobal('fetch', async (input: string | Request) => {
    const url = typeof input === 'string' ? input : input.url;
    return url.startsWith('file:') ? new Response(fs.readFileSync(new URL(url))) : fetch(input);
  });
  const texture = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(new Texture());
  try {
    const assets = new URL('../public/', import.meta.url);
    await bodies.load(new URL('characters/gunner.glb', assets).href);
    await distant.loadFigures(new URL('characters/gunner-far.glb', assets).href);
  } finally {
    vi.unstubAllGlobals();
    texture.mockRestore();
  }
});
afterEach(() => bodies.update(new Gunners(empty), away, 0));

describe('the rooftop soldiers', () => {
  it('fits the robot to 133% of Fey’s height with its boots on the roof', () => {
    const rig = bodies.group.children[0];
    const robot = rig.getObjectByProperty('isSkinnedMesh', true)!;
    rig.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(robot, true);
    expect(bounds.min.y).toBeCloseTo(0, 4);
    expect(bounds.max.y / HERO_HEIGHT).toBeCloseTo(1.33, 4);
    expect(robot.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
  });

  it('skips idle skeletons and updates them again on their first visible frame', () => {
    const rig = bodies.group.children[0];
    const head = rig.getObjectByName('Head')!;
    const visit = vi.spyOn(head, 'updateMatrixWorld');
    try {
      expect(rig.visible).toBe(false);
      bodies.group.updateMatrixWorld(true);
      expect(visit).not.toHaveBeenCalled();
      bodies.update(new Gunners(roof), eye, DT);
      expect(rig.visible).toBe(true);
      visit.mockClear();
      bodies.group.updateMatrixWorld(true);
      expect(visit).toHaveBeenCalled();
    } finally {
      visit.mockRestore();
    }
  });

  it('follows the animated helmet for a one-arrow defeat', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.speed = RUN;
    g.yaw = Math.PI / 2;
    for (let i = 0; i < 40; i++) bodies.update(crew, eye, DT);
    const centre = new Vector3();
    expect(bodies.headCentre(g, centre)).toBe(true);
    expect(centre.distanceTo(joint('Head'))).toBeLessThan(0.12);
    const f = flying(roof, [0, 46, -10], [0, -1, 20]);
    const bow = new Bow(crew, bodies);
    bow.aiming = true;
    const camera = new Vector3(-0.72, 47, -12);
    bow.fire(f, camera, centre.sub(camera).toArray());
    for (let i = 0; i < 10; i++) bow.step(DT, () => {});
    expect(g).toMatchObject({ hp: 0, lastHit: 'headshot' });
    expect(crew.killed).toBe(1);
  });

  it('keeps the right prop on each idle robot until it gets an animated rig', () => {
    const nearby = distant.npcs.gunners;
    // (The sixth is the marksmen's glare.)
    const [rifles, lamps, bolts, missiles, sights, launchers] = distant.group.children as InstancedMesh[];
    for (const figures of [rifles, launchers]) {
      expect(figures.geometry.hasAttribute('color')).toBe(true);
      expect((figures.material as MeshLambertMaterial).defines).toHaveProperty('CHARCOAL_METAL');
      figures.geometry.computeBoundingBox();
      // (Posed as the animated one stands at rest, so the two swap unseen: settled a little under its full height.)
      const tall = figures.geometry.boundingBox!.getSize(new Vector3()).y;
      expect(tall).toBeGreaterThan(GUNNER_HEIGHT - 0.12);
      expect(tall).toBeLessThanOrEqual(GUNNER_HEIGHT + 0.005);
      expect(figures.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    }
    expect(launchers.geometry).not.toBe(rifles.geometry);
    expect(launchers.material).toBe(rifles.material);
    for (const effect of [lamps, bolts, missiles, sights]) expect(effect.layers.isEnabled(SOLDIER_LAYER)).toBe(false);
    nearby[0].kind = 'rifle';
    distant.update({ nearby, riggedCount: 0 });
    expect([rifles.count, launchers.count]).toEqual([1, 0]);
    nearby[0].kind = 'rocket';
    distant.update({ nearby, riggedCount: 0 });
    expect([rifles.count, launchers.count]).toEqual([0, 1]);
    distant.update({ nearby, riggedCount: 1 });
    expect([rifles.count, launchers.count]).toEqual([0, 0]);
  });

  it('keeps the pack on both models and lights the two jets only in flight', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.jetpack = true;
    const effects = new Effects(), exhaust = vi.spyOn(effects, 'jet');
    bodies.update(crew, eye, DT, 1, effects);
    const pack = bodies.group.getObjectByName('Jetpack')!;
    expect(pack.visible).toBe(true);
    expect(pack.parent?.name).toBe('spine_03');
    expect(pack.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    expect(exhaust).not.toHaveBeenCalled();
    g.jet = takeOff(40);
    bodies.update(crew, eye, DT, 1, effects);
    expect(exhaust).toHaveBeenCalledTimes(2);

    const packs = distant.group.children[6] as InstancedMesh;
    distant.update({ nearby: [g], riggedCount: 0 });
    expect(packs.count).toBe(1);
    expect(packs.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    distant.update({ nearby: [g], riggedCount: 1 });
    expect(packs.count).toBe(0);
    bodies.update(new Gunners(roof), eye, DT);
    expect(pack.visible).toBe(false);
  });

  it('shares the textured robot material across the pool', () => {
    const armor: MeshLambertMaterial[] = [];
    bodies.group.traverse(o => {
      if (o instanceof SkinnedMesh) armor.push(o.material);
    });
    expect(armor).toHaveLength(8);
    expect(new Set(armor).size).toBe(1);
    expect(armor[0].map).toBeInstanceOf(Texture);
    expect(armor[0].defines).toHaveProperty('CHARCOAL_METAL');
  });

  it.each(['rifle', 'rocket'] as const)('shares the %s model across the pool and its dropped copy', (kind) => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.kind = kind;
    bodies.update(crew, eye, DT);
    const props = bodies.group.getObjectByName('hand_r')!.children.filter(o => o instanceof Mesh);
    // One for each kind of soldier, of which only its own shows.
    expect(props).toHaveLength(6);
    for (const prop of props) expect(prop.material.defines).toHaveProperty('CHARCOAL_PROP');
    expect(props.filter(o => o.visible)).toHaveLength(1);
    const [held] = props.filter(o => o.visible);
    expect(held.name).toBe(kind === 'rifle' ? 'Rifle' : 'RocketLauncher');
    expect(held.geometry.hasAttribute('color')).toBe(true);
    expect(held.material.vertexColors).toBe(true);
    expect((bodies.group.children[1].getObjectByName(held.name) as Mesh).geometry).toBe(held.geometry);
    crew.kill(g, [0, 41, 1]);
    bodies.update(crew, eye, DT);
    const dropped = bodies.group.children.find(o => o instanceof Mesh)!;
    expect(dropped.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    expect(dropped.material).toBe(held.material);
    expect(dropped.geometry).toBe(held.geometry);
  });

  it.each([['shotgun', 'Shotgun'], ['marksman', 'LongRifle'], ['grenadier', 'GrenadeLauncher'], ['blade', 'Blade']] as const)('puts the %s in its hand and drops it with it', (kind, name) => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.kind = kind;
    bodies.update(crew, eye, DT);
    const held = bodies.group.getObjectByName('hand_r')!.children.filter(o => o instanceof Mesh && o.visible) as Mesh[];
    expect(held).toHaveLength(1);
    expect(held[0].name).toBe(name);
    // The parts added to the modelled gun go where it goes.
    if (kind !== 'blade') expect(held[0].children.some(o => o instanceof Mesh)).toBe(true);
    crew.kill(g, [0, 41, 1]);
    bodies.update(crew, eye, DT);
    const dropped = bodies.group.children.find(o => o instanceof Mesh) as Mesh;
    expect(dropped.geometry).toBe(held[0].geometry);
    expect(dropped.children.length).toBe(held[0].children.length);
  });

  it('draws neither a stand-in nor a lamp when a robot leaves view or its roof is unloaded', () => {
    const crew = new Gunners(roof), view = new GunnersView(crew);
    const [figures, lamps] = view.group.children as InstancedMesh[];
    view.update(bodies.update(crew, eye, DT));
    expect(figures.count).toBe(0);
    expect(lamps.count).toBe(1);
    view.update(bodies.update(crew, new Vector3(0, 40, 321), DT));
    expect(figures.count).toBe(0);
    expect(lamps.count).toBe(0);
    expect(bodies.group.children.some(o => o.visible)).toBe(false);
    crew.onWalls = true;
    view.update(bodies.update(crew, eye, DT));
    expect(figures.count + lamps.count).toBe(0);
  });

  it('only uses life-size stand-ins for nearby robots waiting for a rig', () => {
    const crew = new Gunners(roof), view = new GunnersView(crew), loading = new GunnerBodies();
    const [figures, lamps] = view.group.children as InstancedMesh[];
    view.update(loading.update(crew, eye, DT));
    expect(figures.count).toBe(1);
    figures.computeBoundingBox();
    expect(figures.boundingBox!.getSize(new Vector3()).y).toBeCloseTo(GUNNER_HEIGHT);
    view.update(loading.update(crew, away, DT));
    expect(figures.count + lamps.count).toBe(0);
  });

  it('keeps nearby crews visible when all eight rigs are busy and skips distant crews', () => {
    const blocks: World['blocks'] = [-80, 0, 80, 500].map(x => ({
      kind: 'rock', min: [x - 30, 0, -30], max: [x + 30, 40, 30],
    }));
    const crew = new Gunners({ ...roof, blocks }), view = new GunnersView(crew);
    const [figures, lamps] = view.group.children as InstancedMesh[];
    view.update(bodies.update(crew, eye, DT));
    expect(bodies.group.children.filter(o => o.visible)).toHaveLength(8);
    expect(figures.count).toBe(4);
    expect(lamps.count).toBe(12);
    expect(bodies.setDetail(16)).toBe(true);
    try {
      const expanded = bodies.update(crew, eye, DT);
      view.update(expanded);
      expect(expanded.riggedCount).toBe(12);
      expect(figures.count).toBe(0);
      expect(lamps.count).toBe(12);
      expect(expanded.nearby.filter(g => bodies.headCentre(g, new Vector3()))).toHaveLength(8);
      expect(bodies.setDetail(16)).toBe(false);
      expect(bodies.setDetail(10)).toBe(false);
      view.update(bodies.update(crew, eye, DT));
      expect(figures.count).toBe(2);
    } finally {
      bodies.setDetail(8);
    }
    view.update(bodies.update(crew, eye, DT));
    expect(figures.count).toBe(4);
    expect(bodies.group.children.filter(o => o.visible)).toHaveLength(8);
  });

  it.each(['rifle', 'rocket'] as const)('keeps both hands on the %s through idle, movement and raising it', (kind) => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.kind = kind;
    g.yaw = 0;
    bodies.update(crew, eye, 0);
    const prop = bodies.group.getObjectByName('hand_r')!.children.find(o => o instanceof Mesh && o.visible) as Mesh;
    prop.geometry.computeBoundingBox();
    const bounds = prop.geometry.boundingBox!;
    let gap = 0;
    for (const speed of [0, WALK, RUN, 0, BACK_OFF]) {
      g.speed = speed;
      g.sees = speed === BACK_OFF;
      g.aim = g.sees ? 1 : 0;
      g.yaw = g.sees ? Math.PI : 0;
      for (let i = 0; i < 60; i++) {
        g.pos[2] += (g.sees ? -speed : speed) / 60;
        // (She's ahead of it, the way it faces: it backs away from her.)
        g.at = [g.pos[0], 40 + MUZZLE, g.pos[2] + 10];
        bodies.update(crew, eye, 1 / 60);
        for (const side of ['l', 'r']) {
          const knuckle = prop.worldToLocal(joint('middle_01_' + side));
          gap = Math.max(gap, bounds.distanceToPoint(knuckle));
        }
      }
      if (speed === 0) {
        expect(joint('hand_l').y).toBeGreaterThan(41.08);
        expect(joint('hand_r').y).toBeGreaterThan(joint('hand_l').y + 0.09);
        expect(joint('hand_l').x - joint('hand_r').x).toBeGreaterThan(0.3);
      }
    }
    expect(gap).toBeLessThan(0.08);
    expect(joint('hand_l').z - g.pos[2]).toBeGreaterThan(0.5);
  });

  it.each([WALK, RUN, BACK_OFF])('plants each boot during the stride at %s m/s', speed => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.speed = speed;
    g.sees = speed === BACK_OFF;
    g.yaw = g.sees ? Math.PI : 0;
    const velocity = g.sees ? -speed : speed;
    const step = () => {
      g.pos[2] += velocity * DT;
      bodies.update(crew, eye, DT);
    };
    for (let i = 0; i < 90; i++) step();
    for (const name of ['foot_l', 'foot_r']) {
      let last = joint(name), planted = 0, highest = 0, longest = 0;
      for (let i = 0; i < 240; i++) {
        step();
        const foot = joint(name);
        highest = Math.max(highest, foot.y - 40);
        // Check world-space contact, including when the root is backing up.
        // (The ankle is 0.152 over the sole.)
        planted = foot.y < 40.156 && foot.distanceTo(last) < 0.001 ? planted + 1 : 0;
        longest = Math.max(longest, planted);
        last = foot;
      }
      // (Down for a share of the stride: a short-striding soldier's boots come up and down that much quicker.)
      expect(longest * DT).toBeGreaterThan((speed === RUN ? 0.05 : 0.12) * Math.min(1, walkOf(g.roofStart).stride));
      expect(highest).toBeGreaterThan(speed === RUN ? 0.45 : 0.23);
    }
  });

  it('scans over planted feet, then steps through a turn without spinning both boots', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.yaw = g.face = 0;
    frame(crew, 0);
    const left = joint('foot_l'), right = joint('foot_r');
    const head = bodies.group.getObjectByName('Head')!;
    let min = 1, max = -1;
    for (let i = 0; i < 210; i++) {
      frame(crew);
      const x = head.getWorldDirection(new Vector3()).x;
      min = Math.min(min, x);
      max = Math.max(max, x);
    }
    expect(max - min).toBeGreaterThan(0.6);
    expect(joint('foot_l').distanceTo(left)).toBeLessThan(0.003);
    expect(joint('foot_r').distanceTo(right)).toBeLessThan(0.003);
    g.yaw = 1.7;
    let lifted = 0;
    for (let i = 0; i < 60; i++) {
      frame(crew);
      const a = joint('foot_l').y, b = joint('foot_r').y;
      lifted = Math.max(lifted, a - 40, b - 40);
      expect(Math.min(a, b)).toBeLessThan(40.17);
    }
    expect(lifted).toBeGreaterThan(0.2);
    expect(joint('foot_r').distanceTo(right)).toBeGreaterThan(0.3);
  });

  it('comes about on its feet: head first, the hips only as the boots are stepped round, and quicker with her to turn to', () => {
    const about = (hostile: boolean) => {
      const crew = new Gunners(roof), g = crew.gunners[0];
      g.yaw = g.face = 0;
      // (A different soldier each time: each has its own rig.)
      frame(crew, 0);
      const rig = bodies.group.children[0], head = bodies.group.getObjectByName('Head')!;
      for (let i = 0; i < 30; i++) frame(crew);
      const facing = () => { const d = head.getWorldDirection(new Vector3()); return Math.atan2(d.x, d.z); };
      const before = facing(), ground = Math.max(joint('foot_l').y, joint('foot_r').y);
      g.yaw = 2.4; g.hostile = hostile;
      const hips: number[] = [], looks: number[] = [];
      let steps = 0, up = false, both = 0;
      for (let i = 0; i < 180; i++) {
        frame(crew);
        hips.push(rig.rotation.y); looks.push(facing() - before);
        const l = joint('foot_l').y - ground > 0.04, r = joint('foot_r').y - ground > 0.04;
        if (l && r) both++;
        if ((l || r) && !up) steps++;
        up = l || r;
      }
      return { hips, looks, steps, both };
    };
    const { hips, looks, steps, both } = about(false);
    // A tenth of a second in, the head is well on its way and the hips have hardly begun.
    expect(looks[5]).toBeGreaterThan(0.3);
    expect(hips[5]).toBeLessThan(0.1);
    // The hips never go backwards, and end on the new heading.
    for (let i = 1; i < hips.length; i++) expect(hips[i] - hips[i - 1]).toBeGreaterThanOrEqual(-1e-9);
    expect(hips[hips.length - 1]).toBeCloseTo(2.4, 1);
    // Round on three or four steps, a boot at a time.
    expect(steps).toBeGreaterThanOrEqual(3);
    expect(steps).toBeLessThanOrEqual(5);
    expect(both).toBe(0);
    const end = hips.findIndex(y => y > 2.3) / 60;
    expect(end).toBeGreaterThan(0.8);
    expect(end).toBeLessThan(1.5);
    // After her, it comes about in a good deal less time.
    const hurried = about(true).hips.findIndex(y => y > 2.3) / 60;
    expect(hurried / end).toBeGreaterThan(0.4);
    expect(hurried / end).toBeLessThan(0.75);
  });

  it('takes a small change of heading in its back over planted boots, and a quarter turn in two long steps', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.yaw = g.face = 0; g.hostile = true;
    frame(crew, 0);
    const rig = bodies.group.children.find(c => c.visible)!, head = bodies.group.getObjectByName('Head')!;
    for (let i = 0; i < 30; i++) frame(crew);
    const left = joint('foot_l'), right = joint('foot_r'), ground = Math.max(left.y, right.y);
    const looking = () => { const d = head.getWorldDirection(new Vector3()); return Math.atan2(d.x, d.z); };
    const before = looking();
    g.yaw = 0.35;
    for (let i = 0; i < 40; i++) frame(crew);
    // The head has gone with it. The boots and the hips haven't moved.
    expect(looking() - before).toBeGreaterThan(0.2);
    expect(joint('foot_l').distanceTo(left)).toBeLessThan(0.003);
    expect(joint('foot_r').distanceTo(right)).toBeLessThan(0.003);
    expect(rig.rotation.y).toBeCloseTo(0, 3);
    g.yaw = 1.5;
    let steps = 0, up = false, highest = 0;
    const hips: number[] = [];
    for (let i = 0; i < 60; i++) {
      frame(crew);
      hips.push(rig.rotation.y);
      const l = joint('foot_l').y - ground, r = joint('foot_r').y - ground, air = Math.max(l, r) > 0.03;
      expect(Math.min(l, r)).toBeLessThan(0.03);
      highest = Math.max(highest, l, r);
      if (air && !up) steps++;
      up = air;
    }
    // One sweep of the hips, never back, on two steps that are steps: a boot well clear of the roof and set down somewhere else.
    for (let i = 1; i < hips.length; i++) expect(hips[i] - hips[i - 1]).toBeGreaterThanOrEqual(-1e-9);
    expect(hips[hips.length - 1]).toBeCloseTo(1.5, 2);
    expect(steps).toBe(2);
    expect(highest).toBeGreaterThan(0.09);
    expect(joint('foot_l').distanceTo(left)).toBeGreaterThan(0.25);
    expect(joint('foot_r').distanceTo(right)).toBeGreaterThan(0.25);
  });

  it('lays a raised gun on the line to her, and steps round to keep it there as she goes round it', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.kind = 'marksman';
    g.yaw = g.face = 0;
    g.sees = g.hostile = true;
    g.aim = 0.5;
    const rig = () => bodies.group.children.find(c => c.visible)!;
    const her = new Vector3();
    let lifted = 0, worst = 0;
    for (let i = 0; i < 300; i++) {
      // Half a second standing, then round it she goes: a radian a second, 20 m off and a little above it.
      const a = Math.max(0, i / 60 - 0.5);
      her.set(g.pos[0] + 20 * Math.sin(a), 43, g.pos[2] + 20 * Math.cos(a));
      g.at = [her.x, her.y, her.z]; g.yaw = a;
      const { muzzles } = frame(crew);
      if (i < 30) continue;
      const m = muzzles!.get(g)!;
      expect(m.aimed).toBeGreaterThan(0.9);
      // How far off her the barrel's own line passes.
      const to = her.clone().sub(m.from), miss = to.clone().addScaledVector(m.along, -to.dot(m.along)).length();
      worst = Math.max(worst, miss);
      lifted = Math.max(lifted, Math.min(joint('foot_l').y, joint('foot_r').y) < 40.17 ? Math.max(joint('foot_l').y, joint('foot_r').y) - 40.152 : 0);
    }
    expect(worst).toBeLessThan(0.12);
    // Four radians round: its boots have been picked up and put down to follow, not slid.
    expect(lifted).toBeGreaterThan(0.06);
    expect(Math.abs(Math.atan2(Math.sin(rig().rotation.y - 4.5), Math.cos(rig().rotation.y - 4.5)))).toBeLessThan(0.4);
  });

  it('lands the run and turns on the same pair of steps', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.speed = RUN;
    g.yaw = 0;
    for (let i = 0; i < 80; i++) {
      g.pos[2] += RUN * DT;
      bodies.update(crew, eye, DT);
    }
    g.speed = 0;
    g.yaw = -1.15;
    for (let i = 0; i < 120; i++) {
      bodies.update(crew, eye, DT);
      if (i > 10) {
        const low = Math.min(joint('foot_l').y, joint('foot_r').y);
        expect(low).toBeLessThan(40.18);
      }
    }
    expect(joint('foot_l').distanceTo(joint('foot_r'))).toBeGreaterThan(0.45);
  });

  it.each(['rifle', 'rocket'] as const)('braces, recoils and returns the free hand on the %s', kind => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.kind = kind;
    g.yaw = 0;
    g.sees = g.hostile = true;
    g.aim = 1;
    g.at = [0, 40 + MUZZLE, 10];
    for (let i = 0; i < 90; i++) bodies.update(crew, eye, 1 / 60);
    const grip = () => joint('hand_l').distanceTo(joint('hand_r'));
    const held = grip(), height = joint('hand_l').y, start = joint('hand_r').z;
    let lowest = height, back = start;
    const duration = kind === 'rocket' ? MISSILE_RELOAD : RELOAD;
    for (let i = 0; i <= duration * 60; i++) {
      g.since = i / 60;
      bodies.update(crew, eye, 1 / 60);
      if (g.since < 0.15) back = Math.min(back, joint('hand_r').z);
      lowest = Math.min(lowest, joint('hand_l').y);
    }
    expect(start - back).toBeGreaterThan(0.05);
    expect(height - lowest).toBeGreaterThan(0.38);
    expect(grip()).toBeCloseTo(held, 3);
    expect(joint('hand_l').y).toBeCloseTo(height, 1);
  });

  it('keeps the armour clear of the roof and the elbows continuous through the fall and rise', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    const rig = bodies.group.children[0];
    const mesh = rig.getObjectByProperty('isSkinnedMesh', true)!;
    bodies.update(crew, eye, 0);
    let last = joint('lowerarm_l'), largest = 0, lowest = Infinity;
    for (let i = 0; i <= 180; i++) {
      // Skip the motionless middle of the twelve-second recovery.
      g.down = i < 72 ? DOWN - i / 60 : (180 - i) / 60;
      bodies.update(crew, eye, 1 / 60);
      const elbow = joint('lowerarm_l');
      largest = Math.max(largest, elbow.distanceTo(last));
      last = elbow;
      if (i % 6 === 0) {
        rig.updateMatrixWorld(true);
        lowest = Math.min(lowest, new Box3().setFromObject(mesh, true).min.y);
      }
    }
    expect(largest).toBeLessThan(0.18);
    expect(lowest).toBeGreaterThan(39.99);
    expect(joint('Head').y).toBeGreaterThan(41.8);
  });

  it('recovers from a temporary knockdown without starting a death simulation', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.down = DOWN - 2;
    bodies.update(crew, eye, 1 / 60);
    expect(bodies.ragdolls).toHaveLength(0);
    expect(joint('Head').y).toBeLessThan(40.3);
    g.down = 0;
    bodies.update(crew, eye, 1 / 60);
    expect(joint('Head').y).toBeGreaterThan(41.5);
  });

  it('starts a single ragdoll from the stagger pose on the third ground hit', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    const strike = () => crew.hit([0, 41, g.pos[2] - 1], [0, 0, 1], REACH, g, 'kick');
    bodies.update(crew, eye, DT);
    for (const hp of [2, 1]) {
      expect(strike()).toBe(g);
      for (let i = 0; i < 30; i++) {
        crew.step({ mode: 'ground', pos: [0, 41, -1], vel: [0, 0, 0] }, DT);
        bodies.update(crew, eye, DT);
      }
      expect(g.hp).toBe(hp);
      expect(bodies.ragdolls).toHaveLength(0);
    }
    const before = joint('pelvis');
    expect(strike()).toBe(g);
    bodies.update(crew, eye, DT);
    expect(bodies.ragdolls).toHaveLength(1);
    expect(joint('pelvis').distanceTo(before)).toBeLessThan(0.001);
    expect(strike()).toBeNull();
    for (let i = 0; i < 36; i++) {
      Ragdoll.stepAll(DT, bodies.ragdolls);
      bodies.update(crew, eye, DT);
    }
    expect(joint('pelvis').z).toBeGreaterThan(before.z + 2);
    expect(crew.killed).toBe(1);
  });

  it('launches a robot across the roof in the direction of a fast execution', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    const f = flying(roof, [-60, 50, 0], [125, -20, 0]);
    expect(f.execute(g.pos, g.yaw)).toBe(true);
    for (let i = 0; i < 240 && !f.strike; i++) f.step(keys(), DT);
    bodies.update(crew, eye, DT);
    const start = joint('pelvis');
    crew.damage(g, 'execution', f.strike!, f.strike!.dropkick);
    bodies.update(crew, eye, DT);
    expect(joint('pelvis').distanceTo(start)).toBeLessThan(0.001);
    for (let i = 0; i < 120; i++) {
      Ragdoll.stepAll(DT, bodies.ragdolls);
      if (i % 2) bodies.update(crew, eye, DT * 2);
    }
    const travel = joint('pelvis').sub(start);
    expect(travel.x).toBeGreaterThan(31);
    expect(travel.y).toBeGreaterThan(6);
    expect(Math.abs(travel.z)).toBeLessThan(1);
    crew.reset();
    expect(g.launch).toBe(0);
  });

  it('stops a thrown soldier at rooftop cargo and supports its armour and dropped prop', () => {
    const solid = new CitySolid([]);
    solid.addRoofProp([0, 39, 0], [24, 1, 24], 0);
    solid.addRoofProp([0, 40, -3], [12, 6, 1], 0);
    solid.focus([0, 42, 0]);
    const crew = new Gunners({ ...roof, solid }), g = crew.gunners[0];
    g.yaw = 0;
    try {
      bodies.update(crew, eye, DT);
      crew.kill(g, [0, 41, 1], 1);
      bodies.update(crew, eye, DT);
      const drop = bodies.group.children.find(o => o instanceof Mesh)!;
      let clearance = Infinity;
      for (let i = 0; i < 120 * 4 && bodies.ragdolls.length; i++) {
        Ragdoll.stepAll(DT, bodies.ragdolls);
        const [, y, z] = bodies.ragdolls[0].points.neck.p;
        clearance = Math.min(clearance, y - 40, z + 2.5);
        bodies.update(crew, eye, DT);
      }
      expect(clearance).toBeGreaterThan(0.22);
      expect(joint('pelvis').y).toBeGreaterThan(40);
      expect(joint('pelvis').z).toBeGreaterThan(-2.5);
      expect(drop.position.y).toBeGreaterThan(39.99);
      expect(drop.position.y).toBeLessThan(40.15);
    } finally {
      bodies.reset();
      solid.rapier.free();
    }
  });

  it.each([
    ['punch', 3, 0.5], ['kick', 4.8, 1.1], ['uppercut', 3, 2.1],
  ] as const)('throws a soldier away from a %s execution before it hits the roof', (blow, distance, rise) => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    bodies.update(crew, eye, DT);
    const start = joint('pelvis');
    crew.kill(g, [0, 41, 1], 0, blow);
    bodies.update(crew, eye, DT);
    for (let i = 0; i < 48; i++) {
      Ragdoll.stepAll(DT, bodies.ragdolls);
      bodies.update(crew, eye, DT);
    }
    const travel = joint('pelvis').sub(start);
    expect(-travel.z).toBeGreaterThan(distance);
    expect(travel.y).toBeGreaterThan(rise);
    expect(Math.abs(travel.x)).toBeLessThan(0.4);
  });

  it('falls from the last pose, drops the prop and retains the resting pose across pool reuse', () => {
    // Leave room for the throw and slide to finish on the roof.
    const crew = new Gunners({ ...roof, blocks: [{ kind: 'rock', min: [-8, 0, -32], max: [8, 40, 32] }] }), g = crew.gunners[0];
    g.yaw = 0;
    bodies.update(crew, eye, DT);
    const hand = joint('hand_l');
    const finger = bodies.group.getObjectByName('middle_02_r')!;
    const curled = finger.quaternion.clone();
    crew.kill(g, [0, 41, 1]);
    bodies.update(crew, eye, DT);
    expect(bodies.ragdolls).toHaveLength(1);
    expect(joint('hand_l').distanceTo(hand)).toBeLessThan(0.001);
    const drop = bodies.group.children.find(o => o instanceof Mesh)!;
    expect(drop.position.y).toBeGreaterThan(41);
    for (let i = 0; i < 120 * 7; i++) {
      Ragdoll.stepAll(DT, bodies.ragdolls);
      if (i % 2) bodies.update(crew, eye, DT * 2);
      if (i === 47) {
        const r = bodies.ragdolls[0];
        expect(joint('hand_l').distanceTo(new Vector3(...r.points.handL.p))).toBeLessThan(0.02);
        expect(joint('pelvis').z).toBeLessThan(-1);
      }
    }
    expect(bodies.ragdolls).toHaveLength(0);
    expect(drop.position.y).toBeGreaterThan(39.99);
    expect(drop.position.y).toBeLessThan(40.15);
    expect(finger.quaternion.angleTo(curled)).toBeGreaterThan(0.45);
    const rest = joint('Head');
    expect(rest.y).toBeGreaterThan(40);
    expect(rest.y).toBeLessThan(40.4);
    bodies.update(new Gunners(roof), eye, DT);
    expect(drop.parent).toBeNull();
    expect(finger.quaternion.angleTo(curled)).toBeLessThan(0.002);
    expect(joint('Head').y).toBeGreaterThan(41.5);
    bodies.update(crew, eye, DT);
    expect(joint('Head').distanceTo(rest)).toBeLessThan(0.001);
    expect(bodies.ragdolls).toHaveLength(0);
  });

  it('keeps a retreating soldier facing the player as it switches from a stand-in to a rig', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.sees = true;
    g.speed = BACK_OFF;
    // (Backing off a while now: come round to face her, the other way from where it's going.)
    g.face = g.yaw + Math.PI;

    distant.update({ nearby: [g], riggedCount: 0 });
    const matrix = new Matrix4();
    (distant.group.children[0] as InstancedMesh).getMatrixAt(0, matrix);
    expect(new Vector3(0, 0, 1).transformDirection(matrix).z).toBeCloseTo(-1);

    bodies.update(crew, eye, DT);
    expect(bodies.group.children[0].getWorldDirection(new Vector3()).z).toBeCloseTo(-1);
  });

  it('faces the player when a combo target reuses a fallen soldier’s rig', () => {
    const crew = new Gunners(roof), first = crew.gunners[0];
    first.yaw = Math.PI;
    bodies.update(crew, eye, DT);
    crew.kill(first, [0, 41, -1]);
    bodies.update(crew, eye, DT);

    const next = new Gunners(roof), target = next.gunners[0];
    // (Taken from in front: it's facing her.)
    target.face = Math.PI;
    next.pin(target);
    next.step({ pos: [0, 41, -3], vel: [0, 0, 0], mode: 'air', executing: true }, DT);
    bodies.update(next, eye, DT);

    // A correct yaw alone can still leave the model facing backwards.
    const rig = bodies.group.children[0];
    expect(rig.getWorldDirection(new Vector3()).z).toBeCloseTo(-1);
    expect(rig.getObjectByName('Head')!.getWorldDirection(new Vector3()).z).toBeLessThan(-0.8);
  });

  it('clears active and offscreen falls on reset so the same soldier can stand and fall again', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    for (const leave of [false, true]) {
      bodies.update(crew, eye, DT);
      crew.kill(g, [0, 41, 1]);
      bodies.update(crew, eye, DT);
      expect(bodies.ragdolls).toHaveLength(1);
      if (leave) bodies.update(crew, away, DT);

      crew.reset();
      bodies.reset();
      expect(bodies.ragdolls).toHaveLength(0);
      expect(bodies.group.children.some(o => o instanceof Mesh)).toBe(false);
      expect(bodies.update(crew, eye, DT).riggedCount).toBe(1);
      expect(joint('Head').y).toBeGreaterThan(41.5);
    }
  });

  it('continues over a roof edge and retires the body below the clouds', () => {
    const crew = new Gunners({ ...roof, bottom: 30 }), g = crew.gunners[0];
    g.pos[2] = -10.8;
    g.yaw = 0;
    bodies.update(crew, eye, DT);
    crew.kill(g, [0, 41, -10]);
    bodies.update(crew, eye, DT);
    for (let i = 0; i < 120 * 3; i++) {
      Ragdoll.stepAll(DT, bodies.ragdolls);
      if (i % 2) bodies.update(crew, eye, DT * 2);
      if (i === 95) expect(joint('pelvis').z).toBeLessThan(-17);
      if (i === 191) expect(joint('pelvis').y).toBeLessThan(38);
    }
    expect(bodies.ragdolls).toHaveLength(0);
    expect(bodies.group.children.some(o => o.visible)).toBe(false);
  });

  it('steps the player and two falling soldiers together and frees offscreen bodies', () => {
    const solid = new CitySolid([]);
    const town: World = { ...roof, solid, blocks: [{ kind: 'rock', min: [-20, 0, -20], max: [20, 40, 20] }] };
    const crew = new Gunners(town), flyer = flying(town, [0, 80, 0], [0, -2, 30]);
    bodies.update(crew, eye, DT);
    for (const g of crew.gunners) crew.kill(g, [0, 41, 3]);
    bodies.update(crew, eye, DT);
    expect(bodies.ragdolls).toHaveLength(2);
    flyer.knock('Crash');
    const at = structuredClone(STANCE);
    for (const p of Object.values(at)) p[1] += 80;
    flyer.ragdoll = new Ragdoll(town, at, [0, -2, 0], DT);
    const tick = vi.spyOn(solid.rapier, 'step');
    flyer.step(keys(), DT, bodies.ragdolls);
    expect(tick).toHaveBeenCalledTimes(1);
    tick.mockRestore();
    bodies.update(crew, away, DT);
    expect(bodies.ragdolls).toHaveLength(0);
    expect(flyer.ragdoll.centre[1]).toBeLessThan(80);
    flyer.respawn();
    expect(solid.rapier.bodies.len()).toBe(0);
    bodies.update(crew, eye, DT);
    expect(bodies.ragdolls).toHaveLength(0);
    solid.rapier.free();
  });
});
