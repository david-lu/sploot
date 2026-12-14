import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import * as THREE from 'three';
import { CHARCOAL_STENCIL, SOLDIER_LAYER } from '../src/actorShadows';
import { Flyer } from '../src/flight';
import { Gunners } from '../src/npcs';
import { RoofProps, ROOF_REACH } from '../src/roofProps';
import { Rooftops } from '../src/rooftops';
import { CitySolid } from '../src/solid';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty } from './helpers';

const roof: Block = { kind: 'rock', min: [-30, 0, -30], max: [30, 80, 30] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [600, 0, 0], yaw: 0 } };
const eye: Vec3 = [0, 90, 0];
const tick = (npcs: Gunners) => npcs.step({ pos: eye, vel: [0, 0, 0], mode: 'crashed' }, DT);
const beside = (f: Flyer, [x, y, z]: Vec3) => f.placeAt([x, y + f.hip, z + 1.8], 0, false, [0, 0, 0]);

function station(preload = false) {
  const solid = new CitySolid([{
    roof,
    centre: [0, 86, 0], reach: 50,
    mesh: () => ({
      vertices: new Float32Array([-30,86,-30, 30,86,-30, 30,86,30, -30,86,30]),
      indices: new Uint32Array([0,2,1, 2,0,3]),
    }),
  }], preload ? new Map([[roof, true]]) : undefined, ROOF_REACH + 200);
  onTestFinished(() => solid.rapier.free());
  const npcs = new Gunners({ ...town, solid });
  npcs.onWalls = true;
  const sites = new Rooftops(npcs);
  if (!preload) solid.focus(eye, true);
  return { solid, npcs, sites };
}

function render(npcs: Gunners) {
  const kit = new THREE.Group();
  for (const kind of ['cargo', 'base', 'dish', 'chest', 'generator', 'relay', 'lid', 'core']) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    m.name = kind;
    kit.add(m);
    if (kind !== 'core') {
      const far = m.clone();
      far.geometry = m.geometry.clone();
      far.name += 'Far';
      kit.add(far);
    }
  }
  const view = new RoofProps(npcs, kit);
  const mesh = (kind: string) => view.group.getObjectByName(kind) as THREE.InstancedMesh;
  const fade = (kind: string, i = 0) => mesh(kind).geometry.getAttribute('fade').getX(i);
  return { view, mesh, fade };
}

describe('robot rooftops', () => {
  beforeAll(async () => { await CitySolid.ready; });

  it('keeps the charcoal paint and cloud fill on every moving and static detail level', () => {
    const { view, mesh } = render(new Gunners(town));
    const near = mesh('cargo').material as THREE.MeshLambertMaterial;
    for (const batch of view.group.children) {
      const paint = (batch as THREE.InstancedMesh).material as THREE.MeshLambertMaterial;
      expect(paint.defines).toHaveProperty('CHARCOAL_PROP');
      expect(paint.color).toEqual(near.color);
      expect(paint.stencilWrite).toBe(true);
      expect(paint.stencilRef).toBe(CHARCOAL_STENCIL);
      expect(paint.stencilZPass).toBe(THREE.ReplaceStencilOp);
      expect(batch.renderOrder).toBeGreaterThan(0);
    }
  });

  it('waits for real footing, keeps the crew clear and streams the same cargo back on reset', () => {
    const { solid, npcs, sites } = station();
    expect(sites.update(...eye, 320)).toBe(false);
    tick(npcs);
    expect(sites.update(...eye, 320)).toBe(true);
    const props = structuredClone(sites.active[0].props);
    const cargo = props.find(p => p.kind === 'cargo')!;
    expect(cargo.foot[1]).toBeCloseTo(86);
    const [x, , z] = cargo.foot;
    solid.focus(eye);
    expect(solid.floorBelow(x, 100, z)!).toBeGreaterThan(90);
    expect(solid.floorBelow(x, 100, z, true)).toBeCloseTo(86);
    for (const { pos: [a, b, c] } of npcs.gunners) expect(solid.canStand(a, b, c, 2.3, 0.5)).toBe(true);
    npcs.gunners[0].pos[0] += 3;
    expect(sites.update(...eye, 320)).toBe(false);
    npcs.reset();
    tick(npcs);
    sites.update(...eye, 320);
    expect(sites.active[0].props).toEqual(props);
    sites.update(1000, 90, 0, 320);
    expect(sites.active).toHaveLength(0);
    solid.focus(eye);
    expect(solid.floorBelow(x, 100, z)).toBeCloseTo(86);
    sites.update(...eye, 320);
    expect(sites.active[0].props).toEqual(props);
  });

  it('avoids unsupported slabs, unstaffed buildings and the launch tower', () => {
    const { solid, npcs } = station();
    tick(npcs);
    solid.floorBelow = (x, _y, z) => Math.abs(x) < 0.5 && Math.abs(z) < 0.5 ? 86 : null;
    const sites = new Rooftops(npcs);
    sites.update(...eye, 320);
    expect(sites.active[0].props).toEqual([]);
    const unstaffed = new Rooftops(new Gunners(town, 0));
    expect(unstaffed.update(...eye, 320)).toBe(false);
    expect(unstaffed.active).toHaveLength(0);
  });

  it('requires a reachable chest on foot, and grants one core per roof across revisits', () => {
    const { solid, npcs, sites } = station();
    tick(npcs);
    sites.update(...eye, 320);
    const f = new Flyer(npcs.world);
    const chest = sites.active[0].props.find(p => p.kind === 'chest')!;
    expect(sites.open(f, 0)).toBe(false);
    beside(f, chest.foot);
    solid.focus(eye);
    expect(sites.nearbyChest(f)).toBeDefined();
    f.setNoclip(true);
    expect(sites.open(f, 0)).toBe(false);
    f.setNoclip(false);
    beside(f, chest.foot);
    const [x, y, z] = chest.foot;
    const remove = solid.addRoofProp([x, y, z + 1.2], [4, 3, 0.1], 0);
    solid.focus(eye);
    expect(sites.open(f, 0)).toBe(false);
    remove();
    solid.focus(eye);
    f.health = 0.75;
    expect(sites.open(f, 0)).toBe(true);
    expect(f.health).toBe(1);
    expect(sites.open(f, 1)).toBe(false);
    sites.update(0, 800, 0, 320);
    sites.update(...eye, 320);
    expect(sites.open(f, 2)).toBe(false);
    expect(sites.cores).toBe(1);
  });

  it('prepares only the roof outside AI range and fades the entire station both ways', () => {
    const { solid, npcs } = station(true);
    const { view, mesh, fade } = render(npcs);
    const eye = new THREE.Vector3(1350, 86, 0);
    solid.focus(eye.toArray());
    expect(solid.roofReady(roof)).toBe(true);
    expect(view.update(eye, ROOF_REACH, 0)).toBe(false);
    expect(npcs.awake).toHaveLength(0);
    expect(npcs.grounded(npcs.gunners[0])).toBe(true);
    expect(view.update(eye.setX(975), ROOF_REACH, 1)).toBe(true);
    expect(fade('cargoFar')).toBe(0);
    view.update(eye, ROOF_REACH, 1.15);
    expect(fade('cargoFar')).toBeGreaterThan(0);
    expect(fade('cargoFar')).toBeLessThan(0.5);
    expect(view.update(eye, ROOF_REACH, 2)).toBe(false);
    for (const kind of ['chestFar', 'lidFar', 'cargoFar', 'dishFar', 'baseFar']) {
      expect(mesh(kind).visible).toBe(true);
      expect(fade(kind)).toBeCloseTo(0.5);
    }
    view.update(eye.setX(700), ROOF_REACH, 3);
    expect(fade('cargoFar')).toBe(1);
    view.update(eye.setX(1200), ROOF_REACH, 4);
    expect(fade('cargoFar')).toBeLessThan(0.05);
    view.update(eye.setX(1300), ROOF_REACH, 5);
    expect(mesh('cargoFar').visible).toBe(false);
    solid.focus(eye.setX(1700).toArray());
    expect(solid.roofReady(roof)).toBe(false);
  });

  it('skips empty shadow tiles between roofs and reuses settled fades', () => {
    const other: Block = { kind: 'rock', min: [90, 0, -30], max: [150, 80, 30] };
    const { view, mesh } = render(new Gunners({ ...town, blocks: [roof, other] }));
    const eye = new THREE.Vector3(60, 90, 0);
    view.update(eye, 320, 0);
    view.update(eye, 320, 1);
    const dish = mesh('dish');
    expect(dish.count).toBe(2);
    const fade = dish.geometry.getAttribute('fade') as THREE.BufferAttribute;
    const version = fade.version;
    view.update(eye, 320, 2);
    expect(fade.version).toBe(version);

    const tile = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    const seesDish = (x: number, y: number) => {
      tile.position.set(x, y, 50);
      tile.updateMatrixWorld();
      const projection = new THREE.Matrix4().multiplyMatrices(tile.projectionMatrix, tile.matrixWorldInverse);
      return dish.intersectsFrustum(new THREE.Frustum().setFromProjectionMatrix(projection));
    };
    expect(seesDish(60, 80)).toBe(false);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < dish.count; i++) {
      dish.getMatrixAt(i, matrix);
      const { x, y } = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(seesDish(x, y)).toBe(true);
    }
  });

  it('batches roofs together and animates the dish, lid and core without rebuilding static shadows', () => {
    const other: Block = { kind: 'rock', min: [90, 0, -30], max: [150, 80, 30] };
    const npcs = new Gunners({ ...town, blocks: [roof, other] });
    const { view, mesh, fade } = render(npcs);
    const at = (kind: string) => {
      const matrix = new THREE.Matrix4();
      mesh(kind).getMatrixAt(0, matrix);
      return matrix;
    };
    const camera = new THREE.Vector3(60, 90, 0);
    expect(view.update(camera, 320, 0)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(mesh('cargo').castShadow).toBe(true);
    expect(mesh('dish').castShadow).toBe(false);
    expect(mesh('dish').layers.isEnabled(SOLDIER_LAYER)).toBe(true);
    const lid = at('lid'), dish = at('dish'), version = mesh('cargo').instanceMatrix.version;
    const f = new Flyer(npcs.world);
    beside(f, new THREE.Vector3().setFromMatrixPosition(at('chest')).toArray());
    expect(view.sites.open(f, 0)).toBe(true);
    expect(view.update(camera, 320, 0.65)).toBe(false);
    expect(at('dish')).not.toEqual(dish);
    expect(at('lid')).not.toEqual(lid);
    expect(mesh('core').count).toBe(1);
    view.update(camera, 320, 2);
    expect(mesh('core').visible).toBe(false);
    expect(mesh('cargo').instanceMatrix.version).toBe(version);
    expect(view.update(camera.set(-25, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(1);
    expect(mesh('chestFar').count).toBe(1);
    expect(mesh('lidFar').count).toBe(1);
    expect(view.update(camera.set(10, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(Math.min(fade('chest', 0), fade('chest', 1))).toBeCloseTo(-fade('chestFar'));
    expect(view.update(camera.set(15, 90, 0), 320, 2)).toBe(false);
    expect(view.update(camera.set(60, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(mesh('lidFar').visible).toBe(false);
    expect(view.update(camera.set(0, 900, 0), 320, 3)).toBe(true);
    expect(view.group.children.every(m => !m.visible)).toBe(true);
  });
});
