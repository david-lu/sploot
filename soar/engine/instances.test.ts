import * as T from 'three';
import { describe, expect, it } from 'vitest';
import { compileModels, placeModels, staticModels } from './instances';
import { STRIDE } from './scene';

describe('two-level ray scene', () => {
  it('stores one tree for repeated geometry and maps non-uniform instances back to local space', () => {
    const copies = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 2);
    copies.position.x = -2;
    copies.setMatrixAt(0, new T.Matrix4().makeScale(3, 0.5, 2).setPosition(9, 0, -1));
    copies.setMatrixAt(1, new T.Matrix4().makeTranslation(-8, 0, 0));
    const models = staticModels(copies);
    const data = compileModels(models);
    const placed = placeModels(data.parts)!;
    expect(data.triangles.length).toBe(12 * 3);
    expect(placed.instances.length).toBe(2 * 20);
    expect(placed.nodes[0]).toBe(-10.5);
    expect(placed.nodes[4]).toBe(8.5);
    const inverse = new T.Matrix4().fromArray(placed.instances, 20);
    const point = new T.Vector3(8.5, 0.25, 0).applyMatrix4(inverse);
    for (const component of point.toArray()) expect(component).toBeCloseTo(0.5);
    models[0].transforms = [];
    expect(placeModels(data.parts)).toBeNull();
  });

  it('rebases skip links, leaf offsets and vertices for the second mesh', () => {
    const root = new T.Group();
    root.add(new T.Mesh(new T.BoxGeometry()), new T.Mesh(new T.PlaneGeometry()));
    const data = compileModels(staticModels(root));
    const words = new Uint32Array(data.nodes.buffer);
    const second = data.parts[1].root;
    expect(words[3]).toBe(second);
    expect(words[8*second + 3]).toBe(data.nodes.length/8);
    expect(words[8*second + 7] & 0x0fffffff).toBe(12);
    const firstPlaneVertex = data.vertices.length/STRIDE - 4;
    expect(Math.min(...data.triangles.slice(36))).toBe(firstPlaneVertex);
  });

  it('ignores invisible and transparent labels and singular placements', () => {
    const root = new T.Group();
    const hidden = new T.Mesh(new T.BoxGeometry());
    hidden.visible = false;
    const collapsed = new T.Mesh(new T.BoxGeometry());
    collapsed.scale.x = 0;
    root.add(hidden, collapsed, new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ transparent: true })));
    const models = staticModels(root);
    expect(models).toHaveLength(1);
    expect(placeModels(compileModels(models).parts)).toBeNull();
  });
});
