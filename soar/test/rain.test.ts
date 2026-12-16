import { Uniform, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { makeRain } from '../src/rain';
import { makeWorld } from '../src/world';

it('reuses the same drops as rainfall changes and stops updating when dry', () => {
  const rain = makeRain([], {}, new Uniform(new Vector3()));
  const { mesh } = rain;
  expect(mesh.visible).toBe(false);
  rain.setAmount(1);
  const drops = mesh.geometry.attributes.drop;
  expect(mesh.geometry.instanceCount).toBe(drops.count);
  rain.setAmount(0.5);
  expect(mesh.geometry.instanceCount).toBe(drops.count / 2);
  expect(mesh.geometry.attributes.drop).toBe(drops);
  rain.update(3, new Vector3(), [0, -10, 50]);
  const { seconds, travel } = mesh.material.uniforms;
  expect(travel.value.toArray()).toEqual([0, -10, 50]);
  rain.setAmount(0);
  rain.update(4, new Vector3(), [0, 0, 0]);
  expect(mesh.visible).toBe(false);
  expect(seconds.value).toBe(3);
});

it('keeps nearby tower interiors covered and clears the mask after a camera cut', () => {
  const { blocks } = makeWorld();
  const rain = makeRain(blocks, {}, new Uniform(new Vector3()));
  const { roofs, roofMax } = rain.mesh.material.uniforms;
  rain.setAmount(1);
  rain.update(0, new Vector3(0, 300, 0), [0, 0, 0]);
  expect(roofs.value).toBe(1);
  expect(roofMax.value[0].toArray()).toEqual(blocks[0].max);
  rain.update(0, new Vector3(0, 1200, 0), [0, 0, 0]);
  expect(roofs.value).toBe(0);
});
