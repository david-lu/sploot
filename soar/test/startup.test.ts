import { Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { City } from '../src/city';
import { Flyer } from '../src/flight';
import { WorldView } from '../src/scene';
import { makeWorld } from '../src/world';
import { useCharacter } from './character';
import { DT, empty, keys } from './helpers';

it('never draws layout boxes, even if the city download fails', async () => {
  const world = { ...makeWorld(), updrafts: [] };
  const view = new WorldView(world);
  expect(world.blocks.length).toBeGreaterThan(0);
  expect(view.group.children).toHaveLength(0);
  const city = new City();
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockRejectedValue(new Error('missing city'));
  try {
    await expect(city.load('/city/buildings.glb', world)).rejects.toThrow('missing city');
    expect(city.ready).toBe(false);
    expect(city.group.children).toHaveLength(0);
  } finally {
    load.mockRestore();
  }
});

const requests: string[] = [];
const fey = useCharacter(url => requests.push(url));

it('downloads Fey once for both the visible mesh and the animation rig', () => {
  expect(requests.filter(url => url.endsWith('/characters/fey.glb'))).toHaveLength(1);
  expect(fey.root.getObjectByName('Fey')).toBeDefined();
  expect(fey.pace.walk).toBeGreaterThan(0);
});

it('draws a shared flight already in the glide pose before the clock starts', () => {
  const player = new Flyer(empty);
  player.placeAt([125, 475, 300], 0, true, [0, -6, 35]);
  fey.update(player, 0);
  expect(fey.state.suit).toBe(1);
  const spine = new Vector3(0, 1, 0).applyQuaternion(fey.root.quaternion);
  expect(spine.dot(new Vector3(...player.bodyForward))).toBeGreaterThan(0.99);
  expect(player.pos).toEqual([125, 475, 300]);
});

it('draws Fey upright at the checkpoint immediately, without turning or landing out of flight', () => {
  const player = new Flyer({ ...empty, spawn: { pos: [3, 0, 5], yaw: 1.2 } });
  player.placeAt([125, 475, 300], Math.PI, true, [0, -6, -35]);
  for (let i = 0; i < 30; i++) fey.update(player, 1 / 60);
  expect(fey.state.suit).toBe(1);
  player.renderPos = [...player.pos];
  player.respawn();
  const facing = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), player.checkpoint.yaw);
  for (const dt of [0, DT, DT]) {
    if (dt) player.step(keys(), dt);
    fey.update(player, dt);
    expect(fey.root.position.x).toBe(3);
    expect(fey.root.position.z).toBe(5);
    expect(fey.root.quaternion.angleTo(facing)).toBeLessThan(1e-6);
    expect(fey.state).toMatchObject({ idle: 1, jump: 0, fall: 0, land: 0, suit: 0 });
  }
});

it('snaps to the checkpoint heading even when respawning in the same spot on foot', () => {
  const player = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
  player.yaw = Math.PI;
  for (let i = 0; i < 30; i++) fey.update(player, 1 / 60);
  expect(Math.abs(fey.root.quaternion.y)).toBeGreaterThan(0.99);
  player.respawn();
  player.step(keys(), DT);
  fey.update(player, DT);
  expect(fey.root.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-6);
});
