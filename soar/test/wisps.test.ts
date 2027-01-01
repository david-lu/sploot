import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BRUSHWORK, brushTexture } from '../src/brushstroke';
import { WISP_FADE, WorldView } from '../src/scene';
import { makeWorld, streamAt, type Updraft, type World } from '../src/world';

const ROW = 3; // Left edge, bright centre, right edge
const SEGMENT = 12; // Two quads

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
  expect(drawn[0]).toBeInstanceOf(THREE.Mesh);
  const surface = drawn[0] as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  const tube = () => view.group.children.find(obj => obj !== surface && obj.layers.test(layer) && obj instanceof THREE.Mesh) as
    THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> | undefined;
  return { view, surface, attributes: surface.geometry.attributes, tube };
}

describe('updraft wisps', () => {
  it('matches the shorter fade to culling and respects smaller user limits', () => {
    const { view, surface } = wisps(25);
    const full = surface.geometry;
    const range = surface.material.uniforms.uRange;
    const eye = new THREE.Vector3(300, 400, surface.geometry.boundingBox!.max.z + 1400);
    view.setWispRange(2500, 50);
    view.update(0, eye);
    expect(range.value).toBe(1250);
    expect(surface.visible).toBe(false);
    view.setWispRange(2500, 75);
    view.update(0, eye);
    expect(range.value).toBe(1875);
    expect(surface.visible).toBe(true);
    view.setWispRange(2500, 100);
    view.update(0, eye);
    expect(surface.visible).toBe(true);
    expect(surface.geometry).not.toBe(full);
    view.fullWisps = true;
    view.update(0, eye);
    expect(surface.geometry).toBe(full);
    view.fullWisps = false;
    view.update(0, eye);
    expect(surface.geometry).not.toBe(full);
    view.setWispRange(500, 50);
    expect(range.value).toBe(500);
  });

  it('skips fully transparent distant strands but keeps nearby strands and debug tubes', () => {
    const { view, surface, tube } = wisps(25);
    const edge = surface.geometry.boundingBox!.max.z;
    const eye = new THREE.Vector3(300, 400, edge + WISP_FADE.end);
    view.setDistantWisps(0);
    view.update(0, eye);
    expect(surface.visible).toBe(false);
    view.setFlowTubes(true);
    view.update(0, eye);
    expect(tube()!.visible).toBe(true);
    view.setFlowTubes(false);
    eye.z = edge + 450;
    view.update(0, eye);
    expect(surface.visible).toBe(true);
    view.setWispRange(400);
    view.update(0, eye);
    expect(surface.visible).toBe(false);
  });

  it('controls distant opacity independently of draw range and individual wisp opacity', () => {
    const { view, surface, attributes } = wisps(25);
    const { uDistantOpacity, uRange } = surface.material.uniforms;
    const original = Array.from(attributes.aOpacity.array);
    view.setWispRange(1600);
    for (const level of [0.08, 0, 1]) {
      view.setDistantWisps(level);
      expect(uDistantOpacity.value).toBe(level);
      expect(uRange.value).toBe(1600);
      expect(Array.from(attributes.aOpacity.array)).toEqual(original);
    }
  });

  it('shares the sky wash and brushwork control, with the dry bristles aligned along the flow', () => {
    const { surface } = wisps(25);
    expect(surface.material.uniforms.uBrush.value).toBe(brushTexture());
    expect(surface.material.uniforms.brushwork).toBe(BRUSHWORK);
    const dry = brushTexture('directional');
    expect(surface.material.uniforms.uBristles.value).toBe(dry);
    // Neighbouring pixels should change much more across the bristles than along them.
    const { data, width, height } = dry.image;
    if (!data) throw new Error('Missing dry brush pixels');
    let across = 0, along = 0;
    for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
      const p = 2 * (y * width + x);
      along += Math.abs(data[p] - data[p + 2]);
      across += Math.abs(data[p] - data[p + 2 * width]);
    }
    expect(across).toBeGreaterThan(4 * along);
  });

  it('keeps both wisp colours half a stop above the clouds across lighting updates', () => {
    const { view, surface } = wisps(25);
    const sun = new THREE.Color('#e4ebf6'), shade = new THREE.Color('#abc6e5');
    const { uSun, uShade } = surface.material.uniforms;
    for (let frame = 0; frame < 2; frame++) {
      view.setWispColours(sun, shade);
      for (const channel of ['r', 'g', 'b'] as const) {
        expect(Math.log2(uSun.value[channel] / sun[channel])).toBeCloseTo(0.5);
        expect(Math.log2(uShade.value[channel] / shade[channel])).toBeCloseTo(0.5);
      }
    }
  });

  it('keeps the paint translucent and shares the live sunlight and shadow inputs', () => {
    const { view, surface } = wisps(25);
    const hazeBeam = new THREE.Uniform(new THREE.Vector3());
    const hazeSun = new THREE.Uniform(new THREE.Vector3());
    const tCityWide = new THREE.Uniform(new THREE.DepthTexture(1, 1));
    view.drawWispsAfterClouds(8, { hazeBeam, hazeSun, tCityWide });
    const { material } = surface;
    expect(material.transparent).toBe(true);
    expect(material.blending).toBe(THREE.NormalBlending);
    expect(material.uniforms.hazeBeam).toBe(hazeBeam);
    expect(material.uniforms.hazeSun).toBe(hazeSun);
    expect(material.uniforms.tCityWide).toBe(tCityWide);
  });

  it('sweeps a single strip per path around a perpendicular frame', () => {
    const { surface, attributes: { aTan, aNormal, aFlow } } = wisps(25);
    expect(surface.geometry.instanceCount).toBe(12);
    expect(surface.material.side).toBe(THREE.DoubleSide);
    expect(surface.material.forceSinglePass).toBe(true);
    expect(surface.geometry.index!.count).toBe(SEGMENT * (aTan.count / ROW - 1));
    for (let i = 0; i < aTan.count; i += ROW) {
      const tangent = new THREE.Vector3().fromBufferAttribute(aTan, i);
      const normal = new THREE.Vector3().fromBufferAttribute(aNormal, i);
      expect(tangent.dot(normal)).toBeCloseTo(0);
      expect(normal.length()).toBeCloseTo(50);
      expect(aFlow.getY(i + 1)).toBe(aFlow.getY(i));
      expect(aFlow.getY(i + 2)).toBe(aFlow.getY(i));
    }
  });

  it('spreads the paths reproducibly from the centre to the rim', () => {
    const { surface, attributes } = wisps(25);
    const radii = attributes.aRadius as THREE.InstancedBufferAttribute;
    expect(radii.count).toBe(surface.geometry.instanceCount);
    expect(radii.meshPerAttribute).toBe(1);
    expect(radii.array).toEqual(wisps(25).attributes.aRadius.array);
    const sorted = Array.from(radii.array).sort((a, b) => a - b);
    expect(sorted[0]).toBeGreaterThanOrEqual(0.20);
    expect(sorted[0]).toBeLessThan(0.28);
    expect(sorted.at(-1)).toBeGreaterThan(0.94);
    expect(sorted.at(-1)).toBeLessThanOrEqual(1);
    expect(sorted).not.toEqual(Array.from(radii.array));
  });

  it('gives each wisp a stable peak opacity from 30% to 90%', () => {
    const { surface, attributes } = wisps(25);
    const opacity = attributes.aOpacity as THREE.InstancedBufferAttribute;
    expect(opacity.count).toBe(surface.geometry.instanceCount);
    expect(opacity.meshPerAttribute).toBe(1);
    expect(opacity.array).toEqual(wisps(25).attributes.aOpacity.array);
    const sorted = Array.from(opacity.array).sort((a, b) => a - b);
    expect(sorted[0]).toBeCloseTo(0.3);
    expect(sorted[1]).toBeCloseTo(0.3);
    expect(sorted.at(-3)).toBeCloseTo(0.9);
    expect(sorted.at(-1)).toBeCloseTo(0.9);
    expect(new Set(sorted).size).toBeGreaterThanOrEqual(8);
    expect(sorted).not.toEqual(Array.from(opacity.array));
  });

  it('separates neighbouring paths, bright peaks and speeds around every updraft, including the seam', () => {
    const world = makeWorld();
    const view = new WorldView({ ...world, blocks: [] });
    expect(view.group.children).toHaveLength(world.updrafts.length);
    for (const mesh of view.group.children) {
      const { aRadius, aProfile, aOpacity, aTiming } = (mesh as THREE.Mesh).geometry.attributes;
      const centre = (i: number) => new THREE.Vector2(Math.cos(aProfile.getX(i)), Math.sin(aProfile.getX(i)))
        .multiplyScalar(aRadius.getX(i));
      const radii = Array.from(aRadius.array);
      expect(radii.filter(r => r < 0.44)).toHaveLength(3);
      expect(radii.filter(r => r >= 0.44 && r < 0.68)).toHaveLength(3);
      expect(radii.filter(r => r >= 0.68)).toHaveLength(6);
      for (let i = 0; i < aRadius.count; i++) {
        for (let k = 0; k < i; k++) {
          expect(centre(i).distanceTo(centre(k))).toBeGreaterThanOrEqual(0.32);
        }
        const j = (i + 1) % aRadius.count;
        expect(Math.min(aOpacity.getX(i), aOpacity.getX(j))).toBeLessThan(0.8);
        expect(Math.abs(aTiming.getZ(i) - aTiming.getZ(j))).toBeGreaterThan(0.05);
      }
    }
  });

  it('keeps the loose pitch for either spin direction and leaves climb time unchanged', () => {
    for (const spin of [-25, 0, 25]) for (const speed of [50, 100]) {
      const { attributes: { aFlow, aTan } } = wisps(spin, speed);
      const last = aFlow.count - 1;
      const travelTime = 1000 / speed;
      const angularSpeed = spin * 0.94 / 50;
      expect(aFlow.getX(last)).toBeCloseTo(travelTime);
      expect(aFlow.getY(last)).toBeCloseTo(2.1 * angularSpeed * travelTime, 4);
      // The screen-facing strip follows the same helix as its centre.
      expect(aTan.getW(last)).toBeCloseTo(aFlow.getY(last) / 1000, 6);
    }
  });

  it('keeps the outer edges of the turning strips inside the culling bounds', () => {
    const { surface, attributes: { aRadius, aProfile } } = wisps(25);
    const bounds = surface.geometry.boundingBox!;
    for (let i = 0; i < aRadius.count; i++) {
      const reach = 50 * aRadius.getX(i) * (1 + 0.2 * aProfile.getY(i));
      expect(bounds.max.z).toBeGreaterThanOrEqual(reach - 1e-5);
      expect(bounds.min.z).toBeLessThanOrEqual(-reach + 1e-5);
    }
  });

  it('keeps winding continuous through full turns and eases the pitch as the path widens', () => {
    const { aFlow, aTan } = wisps(-60, 50, 100).attributes;
    const middle = (aFlow.count - ROW) / 2;
    expect(aTan.getW(middle)).toBeCloseTo(aTan.getW(0) / 2, 6);
    for (let i = ROW; i < aFlow.count; i += ROW) {
      expect(aFlow.getY(i)).toBeLessThan(aFlow.getY(i - ROW));
    }
    expect(aFlow.getY(middle)).toBeCloseTo(aFlow.getY(aFlow.count - 1) / 2);
    expect(aFlow.getY(middle - ROW) - aFlow.getY(middle)).toBeLessThan(-0.6 * aFlow.getY(ROW));
  });

  it('varies widths and long stroke intervals reproducibly and keeps their length in faster air', () => {
    const { aTiming: slow, aProfile } = wisps(25, 50).attributes;
    const fast = wisps(25, 150).attributes.aTiming;
    expect(slow.array).toEqual(wisps(25, 50).attributes.aTiming.array);
    expect(aProfile.array).toEqual(wisps(25, 50).attributes.aProfile.array);
    expect(slow.count).toBe(12);
    const intervals = [], widths = [], phases = [];
    for (let i = 0; i < slow.count; i++) {
      expect(50 / slow.getX(i)).toBeCloseTo(150 / fast.getX(i));
      intervals.push(50 / slow.getX(i));
      widths.push(aProfile.getY(i));
      phases.push(slow.getY(i));
    }
    expect(Math.min(...intervals)).toBeGreaterThanOrEqual(300);
    expect(Math.max(...intervals)).toBeGreaterThan(680);
    expect(Math.max(...widths)).toBeGreaterThan(2.5 * Math.min(...widths));
    expect(new Set(phases).size).toBe(12);
  });

  it('joins fewer samples with distance without changing the path, phase or ends', () => {
    const { view, surface } = wisps(25);
    const full = surface.geometry;
    const eye = new THREE.Vector3(300, 400, 0);
    const at = (distance: number) => {
      eye.z = full.boundingBox!.max.z + distance;
      view.update(0, eye);
      return surface.geometry;
    };
    const medium = at(420), far = at(1100), distant = at(2300);
    let count = full.index!.count;
    for (const level of [medium, far, distant]) {
      expect(level.index!.count).toBeLessThan(count);
      count = level.index!.count;
      expect(level.instanceCount).toBe(full.instanceCount);
      expect(level.boundingBox).toBe(full.boundingBox);
      for (const key of Object.keys(full.attributes)) expect(level.attributes[key]).toBe(full.attributes[key]);
      const indices = level.index!.array;
      expect(indices[0]).toBe(0);
      expect(indices[count - 1]).toBe(full.attributes.position.count - 1);
      for (let i = 0; i < count; i += SEGMENT) {
        const a = indices[i], b = indices[i + 2];
        if (i > 0) expect(a).toBe(indices[i - SEGMENT + 2]);
        expect(Array.from(indices.slice(i, i + SEGMENT))).toEqual([
          a, a + 1, b, b, a + 1, b + 1, a + 1, a + 2, b + 1, b + 1, a + 2, b + 2,
        ]);
      }
    }
    expect(at(390)).toBe(medium);
    expect(at(300)).toBe(full);
    expect(at(390)).toBe(full);
    expect(at(2300)).toBe(distant);
  });

  it('uses the full path for debug tubes even when first enabled in the distance', () => {
    const { view, surface, tube } = wisps(25);
    const full = surface.geometry;
    const eye = new THREE.Vector3(300, 400, 1800);
    view.update(0, eye);
    expect(surface.geometry).not.toBe(full);
    view.setFlowTubes(true);
    view.update(0, eye);
    const wire = tube()!.geometry;
    const { centreA, centreB, flowA, flowB } = wire.attributes;
    let segment = 0;
    for (let i = 0; i < wire.instanceCount; i++) {
      if (flowA.getX(i) === flowB.getX(i)) continue; // Ring
      const j = ROW * segment++;
      expect(centreA.getY(i)).toBe(full.attributes.position.getY(j));
      expect(centreB.getY(i)).toBe(full.attributes.position.getY(j + ROW));
      expect(flowA.getY(i)).toBe(full.attributes.aFlow.getY(j));
      expect(flowB.getY(i)).toBe(full.attributes.aFlow.getY(j + ROW));
    }
    expect(segment).toBe(full.index!.count / SEGMENT);
  });

  it('swaps wisps for tubes only in range and reuses the tube across toggles', () => {
    const { view, surface, tube } = wisps(25);
    const near = new THREE.Vector3(300, 400, 340), far = new THREE.Vector3(300, 400, 360);
    view.setWispRange(300);
    view.update(1, near);
    expect(surface.visible).toBe(true);
    expect(tube()).toBeUndefined();
    view.setFlowTubes(true);
    view.update(0.5, far);
    expect(tube()).toBeUndefined();
    view.update(0, near);
    const wire = tube()!;
    expect(wire.visible).toBe(true);
    expect(surface.visible).toBe(false);
    expect(wire.material.uniforms.uTime.value).toBeCloseTo(1.5);
    expect(wire.material.uniforms.uRange.value).toBe(300);
    expect(wire.material.defines).toHaveProperty('AFTER_CLOUDS');
    expect(wire.material.depthWrite).toBe(false);
    view.update(0, far);
    expect(wire.visible).toBe(false);
    view.setFlowTubes(false);
    view.update(0, near);
    expect(surface.visible).toBe(true);
    expect(wire.visible).toBe(false);
    view.setFlowTubes(true);
    view.update(0, near);
    expect(tube()).toBe(wire);
    expect(wire.visible).toBe(true);
  });

  it('draws eight rails, a centreline and a ring for each second of flow', () => {
    const { view, tube } = wisps(-65, 90, 100);
    view.setFlowTubes(true);
    view.update(0);
    const wire = tube()!;
    const geo = wire.geometry;
    const { position, centreA, normalA, flowA, flowB } = geo.attributes;
    // Each wire has a quad with two sides at each endpoint.
    expect(geo.index!.count).toBe(9 * 6);
    for (let rail = 0; rail < 9; rail++) {
      for (let c = 0; c < 4; c++) {
        const j = 4 * rail + c;
        expect(position.getX(j)).toBe(c >> 1);
        expect(position.getY(j)).toBe(c % 2 ? 1 : -1);
        expect(position.getZ(j)).toBeCloseTo(rail < 8 ? rail * Math.PI / 4 : -1);
      }
    }
    let rings = 0;
    for (let i = 0; i < geo.instanceCount; i++) {
      if (flowA.getX(i) !== flowB.getX(i)) continue;
      rings++;
      expect(flowA.getX(i)).toBeGreaterThanOrEqual(rings);
      expect(flowA.getX(i - 1)).toBeCloseTo(flowA.getX(i));
      expect(flowB.getY(i) - flowA.getY(i)).toBeCloseTo(Math.PI / 4);
    }
    expect(rings).toBe(11); // 1000 m at 90 m/s
    for (const j of [0, 2, Math.floor(geo.instanceCount / 2), geo.instanceCount - 1]) {
      const width = new THREE.Vector3().fromBufferAttribute(normalA, j).length();
      expect(width).toBeCloseTo(50 + Math.min(centreA.getY(j), 800 - centreA.getY(j)) / 8);
      const sample = (z: number) => streamAt(view.world, centreA.getX(j), centreA.getY(j), z, [0, 0, 0]);
      expect(sample(width).line).toBeCloseTo(0);
      expect(sample(0).line * 90).toBeCloseTo(flowA.getW(j) * flowA.getZ(j), 3);
    }
  });
});
