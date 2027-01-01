import { Group, Matrix4, PerspectiveCamera, SkinnedMesh } from 'three';
import { expect, it } from 'vitest';
import { ActorShadows, PLAYER_LAYER } from '../src/actorShadows';
import { charcoalSurfaces } from '../src/charcoal';
import { FeyDetail } from '../../soar2/engine/feyDetail';
import { useCharacter } from './character';

const fey = useCharacter();

it('follows both bent legs and hands in world space and clears stale rider contact', () => {
  const detail = new FeyDetail(fey.root, new ArrayBuffer(0)), points = new Float32Array(40);
  const shown = fey.root.visible, position = fey.root.position.clone();
  try {
    fey.root.visible = true;
    for (const height of [0, 650]) {
      fey.root.position.set(-118, height, -170);
      fey.root.updateMatrixWorld(true);
      detail.writeRider(points);
      let i = 0;
      for (const side of ['L', 'R']) for (const part of ['upperLeg', 'lowerLeg', 'foot', 'toe', 'hand']) {
        const m = fey.root.getObjectByName(part + side)!.matrixWorld.elements;
        for (const value of m.slice(12, 15)) expect(points[i++]).toBe(Math.fround(value));
        expect(points[i++]).toBeGreaterThan(0);
      }
    }
    fey.root.visible = false;
    detail.writeRider(points);
    expect(points[3]).toBe(0);
    points[3] = 1;
    new FeyDetail(new Group(), new ArrayBuffer(0)).writeRider(points);
    expect(points[3]).toBe(0);
  } finally {
    fey.root.position.copy(position);
    fey.root.visible = shown;
    fey.root.updateMatrixWorld(true);
  }
});

it('tracks each posed heel and toe and removes contact for a hidden or incomplete rig', () => {
  const detail = new FeyDetail(fey.root, new ArrayBuffer(0)), lines = new Matrix4();
  const bone = (name: string) => fey.root.getObjectByName(name)!;
  const ankle = bone('footL'), saved = ankle.position.clone(), shown = fey.root.visible;
  try {
    fey.root.visible = true;
    for (const lift of [0, 0.17, 0.48]) {
      ankle.position.y = saved.y + lift;
      fey.root.updateMatrixWorld(true);
      detail.writeSoles(lines);
      const a = lines.elements;
      expect(a[3]).toBe(1);
      for (const side of ['L', 'R']) {
        const i = side === 'L' ? 0 : 8;
        const heel = bone('foot' + side).matrixWorld.elements;
        const toe = bone('toe' + side).matrixWorld.elements;
        expect(a[i + 1]).toBeCloseTo(heel[13] - 0.07);
        expect(a[i + 1] + a[i + 5]).toBeCloseTo(toe[13] - 0.02);
        expect(a[i] + a[i + 4]).toBeCloseTo(toe[12]);
        expect(a[i + 2] + a[i + 6]).toBeCloseTo(toe[14]);
        expect(a[i + 7]).toBeCloseTo(1 / Math.max(0.001, (toe[12] - heel[12]) ** 2 + (toe[14] - heel[14]) ** 2));
      }
    }
    fey.root.visible = false;
    detail.writeSoles(lines);
    expect(lines.elements[3]).toBe(0);
    lines.elements[3] = 1;
    new FeyDetail(new Group(), new ArrayBuffer(0)).writeSoles(lines);
    expect(lines.elements[3]).toBe(0);
  } finally {
    ankle.position.copy(saved);
    fey.root.visible = shown;
    fey.root.updateMatrixWorld(true);
  }
});

it('keeps the original close portrait and a fixed caster through zoom, distance and quality changes', async () => {
  const fs = await import(/* @vite-ignore */ 'node:fs' as string);
  const data = new Uint8Array(fs.readFileSync('../soar2/engine/fey-distance.bin')).buffer;
  const parts: SkinnedMesh[] = [];
  fey.root.traverse(o => { if (o instanceof SkinnedMesh) parts.push(o); });
  const source = parts.map(o => o.geometry.index);
  const count = () => parts.reduce((total, part) => total + part.geometry.index!.count / 3, 0);
  const full = count();
  for (const invalid of [data.slice(0, 80), data.slice(0, -1), new ArrayBuffer(0)]) {
    new FeyDetail(fey.root, invalid).setChase(true);
    expect(count()).toBe(full);
  }
  const detail = new FeyDetail(fey.root);
  const camera = new PerspectiveCamera(62);
  function view(z: number, fov = 62, detailed = false) {
    camera.position.copy(fey.root.position);
    camera.position.y += 0.85;
    camera.position.z += z;
    camera.fov = fov;
    camera.updateProjectionMatrix();
    detail.update(camera, 800, detailed);
    return count();
  }
  const reduced = view(4.5);
  expect(reduced).toBeLessThan(full * 0.4);
  const changed: string[] = [];
  parts.forEach(({ geometry, material }, i) => {
    if (geometry.index === source[i]) return;
    expect(geometry.index!.array.every(index => index < geometry.attributes.position.count)).toBe(true);
    if (!Array.isArray(material)) changed.push(String(charcoalSurfaces.get(material)));
  });
  expect(changed.sort()).toEqual(['guards', 'hair', 'wraps']);
  const atlas = new ActorShadows({ initRenderTarget() {} });
  atlas.batchPlayer(fey.root);
  const casters: SkinnedMesh[] = [];
  fey.root.traverse(o => { if (o instanceof SkinnedMesh && o.layers.isEnabled(PLAYER_LAYER)) casters.push(o); });
  expect(casters).toHaveLength(1);
  expect(view(2.9)).toBe(reduced);
  expect(view(2.5)).toBe(full);
  expect(view(2.9)).toBe(full);
  expect(view(4.5)).toBe(reduced);
  expect(view(4.5, 25)).toBe(full);
  expect(view(8, 62, true)).toBe(full);
  expect(parts.every((o, i) => o.geometry.index === source[i])).toBe(true);
  expect(casters[0].geometry.index!.count / 3).toBe(reduced);
});
