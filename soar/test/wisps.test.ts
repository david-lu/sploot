import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WorldView } from '../src/scene';
import { streamAt, type Updraft, type World } from '../src/world';

function wisps(spin: number, speed = 50, middleWidth = 50) {
  const u: Updraft = {
    kind: 'rail',
    points: [0, 1, 2].map(i => ({
      pos: [300 * i, 400 * i, 0], directionIntensity: speed, width: i === 1 ? middleWidth : 50, rotationIntensity: spin,
    })),
  };
  const world: World = { size: 2000, blocks: [], clouds: [], bottom: -90, spawn: { pos: [0, 0, 0], yaw: 0 }, updrafts: [u] };
  const view = new WorldView(world);
  view.drawWispsAfterClouds(8, {});
  const layer = new THREE.Layers();
  layer.set(8);
  const drawn = view.group.children.filter(obj => obj.layers.test(layer));
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toBeInstanceOf(THREE.LineSegments);
  const lines = drawn[0] as THREE.LineSegments<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  const tube = () => view.group.children.find(obj => obj.layers.test(layer) && obj instanceof THREE.Mesh) as
    THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> | undefined;
  return { view, lines, attributes: lines.geometry.attributes, tube };
}

describe('updraft wisps', () => {
  it('keeps both wisp colours half a stop above the clouds across lighting updates', () => {
    const { view, lines } = wisps(25);
    const sun = new THREE.Color('#e4ebf6'), shade = new THREE.Color('#abc6e5');
    const { uSun, uShade } = lines.material.uniforms;
    for (let frame = 0; frame < 2; frame++) {
      view.setWispColours(sun, shade);
      for (const channel of ['r', 'g', 'b'] as const) {
        expect(Math.log2(uSun.value[channel] / sun[channel])).toBeCloseTo(0.5);
        expect(Math.log2(uShade.value[channel] / shade[channel])).toBeCloseTo(0.5);
      }
    }
  });

  it('instances strokes around the whole circumference in the local normal plane', () => {
    const { attributes: { aTan, aNormal, aStroke } } = wisps(25);
    const quadrants = new Set<number>();
    for (let i = 0; i < aStroke.count; i++) {
      expect(aStroke.getX(i)).toBeGreaterThan(0.7);
      expect(aStroke.getX(i)).toBeLessThanOrEqual(1);
      quadrants.add(Math.floor(aStroke.getY(i) / (Math.PI / 2)));
    }
    expect(quadrants.size).toBe(4);
    for (let i = 0; i < aTan.count; i++) {
      const tangent = new THREE.Vector3().fromBufferAttribute(aTan, i);
      const normal = new THREE.Vector3().fromBufferAttribute(aNormal, i);
      expect(tangent.dot(normal)).toBeCloseTo(0);
      expect(normal.length()).toBeCloseTo(50);
    }
  });

  it('doubles the visible winding in either direction without changing climb time', () => {
    for (const spin of [-25, 0, 25]) for (const speed of [50, 100]) {
      const { attributes: { aFlow, aSpin } } = wisps(spin, speed);
      const last = aFlow.count - 1;
      const rate = 2 * spin / 50;
      expect(aFlow.getX(last)).toBeCloseTo(1000 / speed);
      expect(aSpin.getX(last)).toBeCloseTo(rate);
      expect(aFlow.getY(last)).toBeCloseTo(rate * (1000 / speed));
    }
  });

  it('samples tight corkscrews finely enough to keep the strokes smooth', () => {
    const { aFlow } = wisps(-60, 50).attributes;
    for (let i = 1; i < aFlow.count; i++) {
      expect(Math.abs(aFlow.getY(i) - aFlow.getY(i - 1))).toBeLessThan(0.121);
    }
  });

  it('varies spacing reproducibly and keeps the same stroke lengths in faster air', () => {
    const slow = wisps(25, 50).attributes.aPeriod;
    const fast = wisps(25, 150).attributes.aPeriod;
    expect(new Set(slow.array).size).toBeGreaterThan(1);
    expect(slow.array).toEqual(wisps(25, 50).attributes.aPeriod.array);
    for (let i = 0; i < slow.count; i++) {
      expect(slow.getX(i) * 50).toBeCloseTo(fast.getX(i) * 150);
    }
  });

  it('swaps wisps for tubes only in range and reuses the tube across toggles', () => {
    const { view, lines, tube } = wisps(25);
    const near = new THREE.Vector3(300, 400, 340), far = new THREE.Vector3(300, 400, 360);
    view.setWispRange(300);
    view.update(1, near);
    expect(lines.visible).toBe(true);
    expect(tube()).toBeUndefined();
    view.setFlowTubes(true);
    view.update(0.5, far);
    expect(tube()).toBeUndefined();
    view.update(0, near);
    const mesh = tube()!;
    expect(mesh.visible).toBe(true);
    expect(lines.visible).toBe(false);
    expect(mesh.material.uniforms.uTime.value).toBeCloseTo(1.5);
    expect(mesh.material.uniforms.uRange.value).toBe(300);
    expect(mesh.material.defines).toHaveProperty('AFTER_CLOUDS');
    expect(mesh.material.depthWrite).toBe(false);
    view.update(0, far);
    expect(mesh.visible).toBe(false);
    view.setFlowTubes(false);
    view.update(0, near);
    expect(lines.visible).toBe(true);
    expect(mesh.visible).toBe(false);
    view.setFlowTubes(true);
    view.update(0, near);
    expect(tube()).toBe(mesh);
    expect(mesh.visible).toBe(true);
  });

  it('sweeps the full varying radius and colours each shell by the local wind including spin and end fade', () => {
    const { view, tube, attributes } = wisps(-65, 90, 100);
    view.setFlowTubes(true);
    view.update(0);
    const geo = tube()!.geometry;
    const { position, aNormal, aFlow, aOuter, aInner } = geo.attributes;
    const radii = geo.getAttribute('aRadius') as THREE.InstancedBufferAttribute;
    expect(radii.getX(0)).toBe(1);
    expect(radii.getX(radii.count - 1)).toBeLessThan(0.15);
    expect(geo.instanceCount).toBe(radii.count * radii.meshPerAttribute);
    expect(geo.index!.count).toBe(6 * (attributes.position.count - 1));
    for (const i of [0, 2, attributes.position.count >> 1, attributes.position.count - 1]) {
      const j = 2 * i;
      const width = new THREE.Vector3().fromBufferAttribute(aNormal, j).length();
      expect(width).toBeCloseTo(50 + Math.min(position.getY(j), 800 - position.getY(j)) / 8);
      expect(aFlow.getY(j)).toBeCloseTo(attributes.aFlow.getY(i) / 2);
      const speeds = [aOuter, aInner].flatMap(a => [a.getX(j), a.getY(j), a.getZ(j)]);
      for (let k = 0; k < radii.count; k++) {
        const s = streamAt(view.world, position.getX(j), position.getY(j), width * radii.getX(k), [0, 0, 0]);
        // On this rail the tangent is (0.6, 0.8, 0) and the spin at +z points along (0.8, -0.6, 0).
        const axial = 90 * s.line, swirl = (0.8 * axial - s.lift) / 0.6;
        expect(speeds[k]).toBeCloseTo(Math.hypot(axial, swirl), 3);
      }
    }
  });
});
