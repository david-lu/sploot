import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { City } from '../src/city';
import { CityDetail, detailData, encodeVolume, loadCityPack, loadDetail, meshData, pack, type CityModel } from '../src/cityPack';
import { CityShadowScene } from '../src/cityShadow';
import { indexedRuin, kindGeometry } from '../src/ruinMeshes';
import { ruinKinds, type RuinPlan } from '../src/ruins';
import { buildingShelter, WIDTH } from '../src/shelter';
import { empty } from './helpers';

const spec = ruinKinds()[0];
const ruins: RuinPlan = {
  kinds: [spec], buildings: [{ x: 0, z: 0, base: 0, top: spec.size[1], style: spec.style }],
  sections: [{ kind: 0, pos: [0, 0, 0], scale: [1, 1, 1], turn: 0, building: 0, column: true }],
};
const world = { ...empty, ruins };
function response(data: unknown) {
  return new Response(new Response(pack(data)).body!.pipeThrough(new CompressionStream('gzip')));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps full collisions and shelter while replacing distant walls with nearby detail', async () => {
  vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async () => new THREE.Texture());
  vi.spyOn(THREE.ImageLoader.prototype, 'loadAsync').mockRejectedValue(new Error('no paint'));
  const full = kindGeometry(spec, 0).building, detail = detailData(spec, full);
  const far = indexedRuin(kindGeometry(spec, 2).building);
  const shelter = buildingShelter(new THREE.Mesh(full));
  const bounds = [...full.boundingBox!.min.toArray(), ...full.boundingBox!.max.toArray()];
  const model: CityModel = {
    id: spec.id, seat: 1, bounds, fullBounds: bounds, solidCount: detail.contacts.length / 3,
    far: meshData(far), top: shelter.garden.top, depths: shelter.depths,
    volume: encodeVolume(shelter.texture.image.data as Uint8Array, WIDTH),
  };

  let arrive!: (r: Response) => void;
  const fetch = vi.fn().mockResolvedValueOnce(response([model]))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { arrive = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const city = new City([new THREE.DirectionalLight(), new THREE.DirectionalLight()], new CityShadowScene(), () => {});
  const edges = vi.spyOn(city, 'makeEdges');
  await city.load('buildings.glb', world, loadCityPack('/kit/', ruins), [5000, 0, 0]);
  expect(edges).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/kit/page-0.bin');
  const volume = city.skylineSource().profiles[0].shelter.texture.image.data;
  expect(volume!.every((x, i) => x === shelter.texture.image.data![i])).toBe(true);

  const before = city.solids()[0].mesh();
  expect(before.vertices).toEqual(detail.contacts);
  expect(before.indices.every((x, i) => x === i)).toBe(true);
  const update = () => {
    city.update(new THREE.Vector3(), 3000, 0.25);
    return city.group.children.filter((m): m is THREE.InstancedMesh =>
      m instanceof THREE.InstancedMesh && m.visible && !m.castShadow);
  };
  // The casters rest in a group of their own between shadow updates.
  const shadows = () => city.group.children.flatMap(m => [m, ...m.children]).filter((m): m is THREE.InstancedMesh =>
    m instanceof THREE.InstancedMesh && m.castShadow && m.intersectsFrustum(new THREE.Frustum()));
  const visible = update();
  expect(fetch).toHaveBeenLastCalledWith('/kit/detail-' + spec.id + '.bin');
  expect(visible).toHaveLength(1);
  expect(visible[0].geometry.index!.array).toEqual(model.far.index);
  expect(shadows()).toHaveLength(2);
  expect(shadows().every(m => m.geometry === visible[0].geometry)).toBe(true);
  arrive(response(detail));
  await vi.waitFor(() => {
    const near = update();
    expect(near).toHaveLength(1);
    expect(near[0]).not.toBe(visible[0]);
    expect(near[0].geometry.index!.array).toEqual(detail.near.index);
  });
  const loaded = update();
  expect(shadows()).toHaveLength(2);
  expect(shadows().every(m => m.geometry === loaded[0].geometry)).toBe(true);
  expect(city.solids()[0].mesh()).toEqual(before);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('falls back on missing assets and keeps pencil strokes in the original renderer', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async () => new THREE.Texture());
  vi.spyOn(THREE.ImageLoader.prototype, 'loadAsync').mockRejectedValue(new Error('no paint'));
  const city = new City();
  const edges = vi.spyOn(city, 'makeEdges').mockReturnValue(undefined);
  await city.load('buildings.glb', world, loadCityPack('/missing/', ruins));
  expect(edges).toHaveBeenCalledOnce();
  const detail = await loadDetail('/missing/', spec);
  expect(city.solids()[0].mesh().vertices).toEqual(detail.contacts);
});

it('fetches three kinds at once and reprioritizes queued work after a teleport', async () => {
  const detail = new CityDetail(), started: number[] = [];
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const storeys = [10, 5, 20, 1, 1000].map((x, kind) => {
    detail.add(kind, async () => { started.push(kind); await wait; });
    return { kind, box: new THREE.Box3().expandByPoint(new THREE.Vector3(x, 0, 0)) };
  });
  const first = detail.request(storeys, new THREE.Vector3(), 100);
  expect(started).toEqual([3, 1, 0]);
  await detail.request(storeys, new THREE.Vector3(1000, 0, 0), 100);
  resume();
  await first;
  expect(started).toEqual([3, 1, 0, 4]);
});
