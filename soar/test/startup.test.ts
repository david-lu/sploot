import { Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { City } from '../src/city';
import { Flyer } from '../src/flight';
import { WorldView } from '../src/scene';
import { makeWorld } from '../src/world';
import { useCharacter } from './character';
import { empty } from './helpers';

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
