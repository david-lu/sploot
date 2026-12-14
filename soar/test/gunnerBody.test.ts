import { Box3, type InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, SkinnedMesh, Texture, TextureLoader, Vector3 } from 'three';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SOLDIER_LAYER } from '../src/actorShadows';
import { GUNNER_HEIGHT, HERO_HEIGHT } from '../src/figureSize';
import { GunnerBodies } from '../src/gunnerBody';
import { BACK_OFF, DOWN, Gunners, RUN, WALK } from '../src/npcs';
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
const joint = (name: string) => bodies.group.getObjectByName(name)!.getWorldPosition(new Vector3());

// Load the actual rig and clips, with file URLs in place of the Vite server.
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
    await bodies.load(new URL('characters/gunner.glb', assets).href, new URL('animations/soldier.glb', assets).href);
    await distant.loadFigures(new URL('characters/gunner-far.glb', assets).href);
  } finally {
    vi.unstubAllGlobals();
    texture.mockRestore();
  }
});
afterEach(() => bodies.update(new Gunners(empty), away, 0));

describe('the rooftop soldiers', () => {
  it('fits the robot to 133% of Nessa’s height with its boots on the roof', () => {
    const rig = bodies.group.children[0];
    const robot = rig.getObjectByProperty('isSkinnedMesh', true)!;
    rig.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(robot, true);
    expect(bounds.min.y).toBeCloseTo(0, 4);
    expect(bounds.max.y / HERO_HEIGHT).toBeCloseTo(1.33, 4);
    expect(robot.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
  });

  it('keeps the right prop on each idle robot until it gets an animated rig', () => {
    const nearby = distant.npcs.gunners;
    const [rifles, lamps, bolts, missiles, launchers] = distant.group.children as InstancedMesh[];
    for (const figures of [rifles, launchers]) {
      expect(figures.geometry.hasAttribute('color')).toBe(true);
      expect((figures.material as MeshLambertMaterial).defines).toHaveProperty('CHARCOAL_METAL');
      figures.geometry.computeBoundingBox();
      expect(figures.geometry.boundingBox!.getSize(new Vector3()).y).toBeCloseTo(GUNNER_HEIGHT);
      expect(figures.layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    }
    expect(launchers.geometry).not.toBe(rifles.geometry);
    expect(launchers.material).toBe(rifles.material);
    for (const effect of [lamps, bolts, missiles]) expect(effect.layers.isEnabled(SOLDIER_LAYER)).toBe(false);
    nearby[0].kind = 'rifle';
    distant.update({ nearby, riggedCount: 0 });
    expect([rifles.count, launchers.count]).toEqual([1, 0]);
    nearby[0].kind = 'rocket';
    distant.update({ nearby, riggedCount: 0 });
    expect([rifles.count, launchers.count]).toEqual([0, 1]);
    distant.update({ nearby, riggedCount: 1 });
    expect([rifles.count, launchers.count]).toEqual([0, 0]);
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
    expect(props).toHaveLength(2);
    for (const prop of props) expect(prop.material.defines).toHaveProperty('CHARCOAL_PROP');
    const [held] = props.filter(o => o.visible);
    expect(held.name).toBe(kind === 'rifle' ? 'ScifiSMG' : 'RocketLauncher');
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
    expect(joint('hand_l').z).toBeGreaterThan(0.5);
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

  it('launches a robot across the roof in the direction of a fast execution', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    const f = flying(roof, [-60, 50, 0], [125, -20, 0]);
    expect(f.execute(g.pos, g.yaw)).toBe(true);
    for (let i = 0; i < 240 && !f.strike; i++) f.step(keys(), DT);
    bodies.update(crew, eye, DT);
    const start = joint('pelvis');
    crew.kill(g, f.pos, f.strike!.dropkick, f.strike!.blow);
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
    const rest = joint('Head');
    expect(rest.y).toBeGreaterThan(40);
    expect(rest.y).toBeLessThan(40.4);
    bodies.update(new Gunners(roof), eye, DT);
    expect(drop.parent).toBeNull();
    expect(joint('Head').y).toBeGreaterThan(41.5);
    bodies.update(crew, eye, DT);
    expect(joint('Head').distanceTo(rest)).toBeLessThan(0.001);
    expect(bodies.ragdolls).toHaveLength(0);
  });

  it('keeps a retreating soldier facing the player as it switches from a stand-in to a rig', () => {
    const crew = new Gunners(roof), g = crew.gunners[0];
    g.detection = 1;
    g.look = 0;
    crew.step({ pos: [0, 41, -3], vel: [0, 0, 0], mode: 'ground' }, DT);
    expect(g.speed).toBe(BACK_OFF);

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
