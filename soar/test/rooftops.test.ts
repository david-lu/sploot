import { City } from '../src/city';
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import * as THREE from 'three';
import { CHARCOAL_STENCIL, SOLDIER_LAYER } from '../src/actorShadows';
import { Flyer } from '../src/flight';
import { Gunners } from '../src/npcs';
import { capacity, outpost, perimeter, SIZE } from '../src/outpost';
import { OUTPOST_MODELS, outpostMesh } from '../src/outpostMesh';
import { QUALITY_PRESETS } from '../src/quality';
import { RoofProps, ROOF_REACH } from '../src/roofProps';
import { addRoofConcrete } from '../src/roofConcrete';
import { serviceRoof } from '../src/roofLayout';
import { ruinKinds, type RuinPlan } from '../src/ruins';
import { Rooftops, type Prop } from '../src/rooftops';
import { CitySolid } from '../src/solid';
import { instanceRanges } from '../src/uploads';
import type { Block, Vec3, World } from '../src/world';
import { DT, empty, keys, run } from './helpers';

const roof: Block = { kind: 'rock', min: [-30, 0, -30], max: [30, 80, 30] };
const town: World = { ...empty, blocks: [roof], spawn: { pos: [600, 0, 0], yaw: 0 } };
const eye: Vec3 = [0, 90, 0];
const tick = (npcs: Gunners) => npcs.step({ pos: eye, vel: [0, 0, 0], mode: 'crashed' }, DT);
const beside = (f: Flyer, [x, y, z]: Vec3) => f.placeAt([x, y + f.hip, z + 1.8], 0, false, [0, 0, 0]);

function station(preload = false, block = roof) {
  const solid = new CitySolid([{
    roof: block,
    centre: [0, 86, 0], reach: 50,
    mesh: () => ({
      vertices: new Float32Array([-30,86,-30, 30,86,-30, 30,86,30, -30,86,30]),
      indices: new Uint32Array([0,2,1, 2,0,3]),
    }),
  }], preload ? new Map([[block, true]]) : undefined, ROOF_REACH + 200);
  onTestFinished(() => solid.rapier.free());
  const npcs = new Gunners({ ...town, blocks: [block], solid });
  npcs.onWalls = true;
  const sites = new Rooftops(npcs);
  if (!preload) solid.focus(eye, true);
  return { solid, npcs, sites };
}

function local(p: Prop, x: number, y: number, z: number): Vec3 {
  return new THREE.Vector3(x, y, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw)
    .multiplyScalar(p.scale).add(new THREE.Vector3(...p.foot)).toArray();
}

function render(npcs: Gunners, city?: City) {
  const kit = new THREE.Group();
  for (const kind of ['base', 'dish', 'chest', 'lid', 'metalScraps']) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    m.name = kind;
    kit.add(m);
    if (kind !== 'metalScraps') {
      const far = m.clone();
      far.geometry = m.geometry.clone();
      far.name += 'Far';
      kit.add(far);
    }
  }
  const view = new RoofProps(npcs, kit, city);
  const mesh = (kind: string) => view.group.getObjectByName(kind) as THREE.InstancedMesh;
  const threshold = (kind: string, i = 0) => mesh(kind).geometry.getAttribute('fade').getX(i);
  const fade = (kind: string, i = 0) => {
    const t = threshold(kind, i);
    return t < 0 ? 1 + t : t;
  };
  return { view, mesh, fade, threshold };
}

describe('robot rooftops', () => {
  beforeAll(async () => { await CitySolid.ready; });

  it('retains machines on their shared beds when a crew guards the roof', () => {
    const plant = serviceRoof([500, 80, 0], 60, 60, 0, 1, false);
    const ruins: RuinPlan = { kinds: ruinKinds().slice(0, 1), buildings: [], sections: [], roofSites: [plant] };
    addRoofConcrete(ruins, plant.concrete.map(part => ({ building: 0, part })));
    const block: Block = { kind: 'rock', min: [470, 0, -30], max: [530, 80, 30] };
    const npcs = new Gunners({ ...town, blocks: [block], ruins, spawn: { pos: [0, 600, 0], yaw: 0 } });
    const sites = new Rooftops(npcs);
    sites.update(500, 90, 0, 100);
    const camp = sites.active.find(r => r.crew.length)!;
    expect(sites.active.find(r => r.decor)?.props.map(p => p.foot)).toEqual(plant.props.map(p => p.foot));
    expect(camp.props.some(p => p.kind === 'chest')).toBe(true);
    for (const p of camp.props) {
      expect(['chest', 'supplies']).toContain(p.kind);
      const [x, , z] = p.foot;
      expect(camp.reserved!.every(o => Math.abs(o.x - x) > o.w / 2 || Math.abs(o.z - z) > o.d / 2)).toBe(true);
    }
  });

  it('prefers the walking ring to the top of the radio station', () => {
    const ruins: RuinPlan = { kinds: ruinKinds().slice(0, 1), buildings: [], sections: [] };
    addRoofConcrete(ruins, [{ building: 0, part: { form: 'uplink', foot: [500, 80, 0], size: [18, 12, 12], yaw: 0 } }]);
    const block: Block = { kind: 'rock', min: [480, 0, -20], max: [520, 80, 20] };
    const npcs = new Gunners({ ...town, blocks: [block], ruins, spawn: { pos: [0, 600, 0], yaw: 0 }, solid: {
      floorBelow: (x, _, z) => Math.abs(x - 500) < 9 && Math.abs(z) < 6 ? 92 : 80,
      touches: () => false, canStand: () => true, sweep: () => null, pushOut: () => null, blocked: () => false,
    } });
    npcs.onWalls = true;
    npcs.prepareRoof(npcs.gunners);
    expect(npcs.gunners.length).toBeGreaterThan(0);
    for (const g of npcs.gunners) expect(g.roofStart[1]).toBe(80);
  });

  it('varies the compound and its crew even on identical slabs, retaining a central yard', () => {
    const blocks = Array.from({ length: 32 }, (_, i): Block => ({
      kind: 'rock', min: [i * 100 - 30, 0, -30], max: [i * 100 + 30, 80, 30],
    }));
    const npcs = new Gunners({ ...town, blocks, spawn: { pos: [0, 0, 5000], yaw: 0 } });
    const sites = new Rooftops(npcs);
    sites.update(...eye, 5000);
    expect(sites.active).toHaveLength(blocks.length);
    const plans = new Set<string>(), counts = new Set<number>();
    for (const { block, crew, props } of sites.active) {
      const { plan, turn } = outpost(block);
      plans.add(plan.name);
      counts.add(crew.length);
      expect(crew.length).toBe(plan.crew);
      expect(props.filter(p => p.kind === 'chest')).toHaveLength(1);
      expect(props.map(p => p.kind)).not.toContain('pad');
      const pieces = props.filter(p => p.foot[1] === block.max[1]);
      const [[landmark]] = plan.bays[0];
      expect(pieces.some(p => p.kind === landmark)).toBe(true);
      const panels = perimeter.flat().filter(([kind]) => kind === 'fence');
      expect(pieces.filter(p => p.kind === 'fence')).toHaveLength(panels.length);
      const chest = pieces.find(p => p.kind === 'chest')!;
      expect(pieces.some(p => p.kind === 'supplies' &&
        Math.hypot(p.foot[0] - chest.foot[0], p.foot[2] - chest.foot[2]) < 4)).toBe(true);
      const bounds = pieces.map(({ kind, scale, foot, yaw }) => {
        const [w, , d] = SIZE[kind], turned = Math.round(Math.sin(yaw)) !== 0;
        return { kind, foot, dx: (turned ? d : w) * scale / 2, dz: (turned ? w : d) * scale / 2 };
      });
      // Follow the actual entrance through all rotations and reflections.
      const [cx, cy, cz] = crew[0].roofStart, angle = turn * Math.PI / 2;
      const lane: Vec3 = [cx + 8 * Math.sin(angle), cy, cz + 8 * Math.cos(angle)];
      for (const [i, { kind, foot: [x, , z], dx, dz }] of bounds.entries()) {
        const clear = ([a, , b]: Vec3, w: number, d: number) =>
          Math.abs(a - x) >= dx + w || Math.abs(b - z) >= dz + d;
        expect(crew.every(g => clear(g.roofStart, 2, 2))).toBe(true);
        expect(clear(crew[0].roofStart, 4.5, 4.5)).toBe(true);
        expect(clear(lane, turn % 2 ? 8 : 3, turn % 2 ? 3 : 8)).toBe(true);
        // Each panel joins the next panel or a concrete return.
        if (kind === 'fence') expect(bounds.some((b, j) => i !== j &&
          (b.kind === 'fence' || b.kind === 'barrier') && !clear(b.foot, b.dx + 0.01, b.dz + 0.01))).toBe(true);
        // Adjacent fence panels share a boundary after the plan rotates.
        expect(bounds.slice(i + 1).every(b => clear(b.foot, b.dx - 1e-7, b.dz - 1e-7))).toBe(true);
      }
    }
    expect(plans.size).toBe(4);
    expect(counts).toEqual(new Set([2, 3, 4]));
  });

  it('keeps the defining building and the case on narrow roof strips', () => {
    const blocks = Array.from({ length: 24 }, (_, i): Block => ({
      kind: 'rock', min: [i * 100 - 6, 0, -27], max: [i * 100 + 6, 80, 27],
    }));
    const sites = new Rooftops(new Gunners({ ...town, blocks, spawn: { pos: [0, 0, 5000], yaw: 0 } }));
    sites.update(...eye, 5000);
    expect(sites.active).toHaveLength(blocks.length);
    for (const { block, props } of sites.active) {
      const [[landmark]] = outpost(block).plan.bays[0];
      expect(props.some(p => p.kind === landmark), landmark).toBe(true);
      expect(props.filter(p => p.kind === 'chest')).toHaveLength(1);
      for (const p of props) {
        expect(props.filter(q => q.kind === p.kind).length).toBeLessThanOrEqual(capacity(p.kind));
      }
    }
  });

  it('fits both detail levels inside the placement bounds and allocates every repeated bay', () => {
    const { mesh } = render(new Gunners(town));
    for (const kind of OUTPOST_MODELS) {
      const [w, h, d] = SIZE[kind];
      for (const m of [mesh(kind), mesh(kind + 'Far')]) {
        m.geometry.computeBoundingBox();
        const { min, max } = m.geometry.boundingBox!;
        expect(Math.max(-min.x, max.x), kind).toBeLessThanOrEqual(w / 2 + 0.025);
        expect(Math.max(-min.z, max.z), kind).toBeLessThanOrEqual(d / 2 + 0.025);
        expect(min.y, kind).toBeCloseTo(0, 1);
        expect(max.y, kind).toBeCloseTo(h, 1);
        expect(m.geometry.hasAttribute('color')).toBe(true);
        expect(m.castShadow).toBe(true);
        expect(m.instanceMatrix.count).toBe(capacity(kind));
      }
      const near = mesh(kind).geometry, far = mesh(kind + 'Far').geometry;
      expect(near.attributes.edges.count).toBe(near.attributes.position.count);
      expect(near.attributes.edges.itemSize).toBe(4);
      expect(near.attributes.oxidation.count).toBe(near.attributes.position.count);
      expect(near.attributes.oxidation.normalized).toBe(true);
      expect(far.hasAttribute('edges')).toBe(false);
      expect(far.hasAttribute('oxidation')).toBe(false);
      expect(far.attributes.position.count).toBeLessThan(near.attributes.position.count);
    }
    expect(mesh('shelter').instanceMatrix.count).toBe(3);
    expect(mesh('supplies').instanceMatrix.count).toBe(10);
  });

  it('weathers the centre pipe more heavily than the zinc pair and spares concrete', () => {
    const pipes = outpostMesh('pipes', false).attributes;
    const { position, oxidation } = pipes;
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) < 0.8) continue;
      const middle = Math.abs(position.getX(i)) < 0.5;
      expect(oxidation.getX(i) > 0.5).toBe(middle);
    }
    const barrier = outpostMesh('barrier', false).attributes.oxidation;
    expect(barrier.getX(0)).toBe(0);
    expect(barrier.array.some(value => value > 0)).toBe(true);
  });

  it('keeps a single visible face at the garage feet and freight frame joints', () => {
    const ray = new THREE.Raycaster();
    function check(kind: 'shelter' | 'cargo', far: boolean, xs: number[], heights: number[]) {
      const model = new THREE.Mesh(outpostMesh(kind, far));
      for (const side of [-1, 1]) for (const x of xs) for (const y of heights) {
        ray.set(new THREE.Vector3(x, y, side * 6), new THREE.Vector3(0, 0, -side));
        const [first, next] = ray.intersectObject(model);
        expect(first).toBeDefined();
        if (next) expect(next.distance - first.distance, `${kind} at ${x}, ${y}, side ${side}`).toBeGreaterThan(0.001);
      }
    }
    check('shelter', false, [-3.27, 3.19], [0.18, 0.63]);
    for (const far of [false, true]) check('cargo', far, [-5.12, 1.72, 5.12], [0.32, 5.12]);
  });

  it('keeps one continuous bottom rail across the roof line on both garage doors', () => {
    for (const far of [false, true]) {
      const garage = new THREE.Mesh(outpostMesh('shelter', far));
      for (const side of [-1, 1]) {
        // Only sample the shutter assembly in front of its recessed backing.
        const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -side), 0, 0.45);
        for (const x of [-2.4, 0, 1.3]) for (const height of [-0.01, 0.13, 0.22]) {
          ray.ray.origin.set(x, height, side * 4.5);
          const hits = ray.intersectObject(garage);
          expect(hits).toHaveLength(1);
          expect(hits[0].point.z * side).toBeCloseTo(4.17, 3);
        }
      }
    }
  });

  it('can use a lower terrace for the case', () => {
    const { solid, npcs, sites } = station();
    tick(npcs);
    solid.floorBelow = (x, _y, z) => Math.abs(x) < 1 && Math.abs(z) < 1 ? 86 : 84.8;
    sites.update(...eye, 320);
    const { props } = sites.active[0];
    expect(props.find(p => p.kind === 'chest')!.foot[1]).toBe(84.8);
  });

  it('moves a crew off an otherwise level spot that lacks clearance', () => {
    const { solid, npcs, sites } = station();
    solid.canStand = (x, _floor, z) => Math.hypot(x, z) > 1;
    tick(npcs);
    sites.update(...eye, 320);
    expect(sites.active).toHaveLength(1);
    for (const { roofStart: [x, , z] } of npcs.gunners) expect(Math.hypot(x, z)).toBeGreaterThan(1);
  });

  it('matches the visible decks, bevels and round tops on the barracks roof', () => {
    const { solid, npcs, sites } = station();
    tick(npcs);
    sites.update(...eye, 320);
    solid.focus(eye);
    function check(kind: typeof OUTPOST_MODELS[number], ...samples: [number, number][]) {
      const p = sites.active[0].props.find(p => p.kind === kind)!;
      const mesh = new THREE.Mesh(outpostMesh(kind, false));
      const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
      for (const [u, v] of samples) {
        ray.ray.origin.set(u, 12, v);
        const h = ray.intersectObject(mesh)[0].point.y;
        const floor = solid.floorBelow(...local(p, u, 12, v))!;
        const height = (floor - p.foot[1]) / p.scale;
        expect(Math.abs(height - h), `${kind} at ${u}, ${v} (mesh ${h}, collider ${height})`).toBeLessThan(0.07);
      }
    }
    check('supplies', [-0.58, 0], [1.08, 0.53], [1.08, -0.53], [1.53, 0.94]);
    check('shelter', [-2.8, 1], [0, 1], [2.86, 1], [-0.65, -1.87]);
    check('generator', [0, 0], [1.02, 0.43], [1.02, -0.43]);
    check('cargo', [-0.5, 0], [-0.5, 2.45]);
    check('tower', [0, 1.8], [0, 2.1], [0.69, -0.75]);
    check('tanks', [1.255, 0], [-2.18, 0], [0, 0]);
    check('pipes', [0.01, 0.01], [0.98, 0.5], [0.5, 0]);
    check('mast', [0.6, 0], [0.79, 0.79]);
    check('relay', [0.54, 0], [0.5, 0.5]);
    check('barrier', [0, 0], [0, 0.38]);
    check('fence', [1, 0.24], [0, 0.35]);
    const pipes = sites.active[0].props.find(p => p.kind === 'pipes')!;
    expect(solid.touches(...local(pipes, 0, 0.5, 0), 0.15)).toBe(false);
    const shelter = sites.active[0].props.find(p => p.kind === 'shelter')!;
    const slope = solid.footContact(...local(shelter, -2.8, 3.25, 1));
    expect(slope?.normal[1]).toBeCloseTo(0.76, 1);
    const base = sites.active[0].props.find(p => p.kind === 'base')!;
    expect(solid.touches(...local(base, 1.12, 1, 0), 0.3)).toBe(false);
    expect(solid.touches(...local(base, 1, 1, 1), 0.1)).toBe(true);
  });

  it.each([[-1, 1], [1, 1], [-1, 0.8], [1, 0.8]])('hops onto the fence from side %i and crosses a joint at scale %s', (side, scale) => {
    const { solid, npcs, sites } = station(false, scale === 1 ? roof : { kind: 'rock', min: [-29, 0, -30], max: [5, 80, 0] });
    tick(npcs);
    sites.update(...eye, 320);
    solid.focus(eye);
    const p = sites.active[0].props.find(p => p.kind === 'fence')!;
    expect(p.scale).toBe(scale);
    expect(solid.touches(...local(p, -2.5, 1, 0.2), 0.08)).toBe(false);
    const f = new Flyer(npcs.world);
    const yaw = p.yaw + (side > 0 ? Math.PI : 0);
    f.placeAt(local(p, -2.5, f.hip / scale, side * 0.6), yaw, false, [0, 0, 0]);
    run(f, 0.3, keys({ cameraYaw: yaw, forward: true }));
    f.step(keys({ cameraYaw: yaw, jump: true }), DT);
    run(f, 0.6, keys(), g => !!g.climb);
    expect(f.climb?.narrow).toBe(true);
    run(f, 1.4);
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(p.foot[1] + 2.5 * scale);
    run(f, 1.5, keys({ cameraYaw: p.yaw - Math.PI / 2, forward: true, walk: true }));
    expect(f.mode).toBe('ground');
    expect(f.pos[1] - f.hip).toBeCloseTo(p.foot[1] + 2.5 * scale);
    expect(Math.hypot(f.pos[0] - p.foot[0], f.pos[2] - p.foot[2])).toBeGreaterThan(4.5 * scale);
  });

  it('steps from the crate down to the drums, crosses the seam and steps back up', () => {
    const { solid, npcs, sites } = station();
    tick(npcs);
    sites.update(...eye, 320);
    solid.focus(eye);
    const [p, outer] = sites.active[0].props.filter(p => p.kind === 'supplies');
    // The corner beyond the round rim is a drop unless the neighbouring
    // crate leaves too little space for the body to fit between them.
    const corner = (prop: Prop) => {
      const [x, y, z] = local(prop, 1.53, 2.5, 0.94);
      return solid.propGapFloor(x, y, z, 0.35, solid.floorBelow(x, y, z)!) - prop.foot[1];
    };
    expect(corner(p)).toBeCloseTo(1.64);
    expect(corner(outer)).toBeCloseTo(0.22);
    const f = new Flyer(npcs.world);
    f.placeAt(local(p, -0.58, 2 + f.hip, -0.53), p.yaw, false, [0, 0, 0]);
    const walk = (angle: number, distance: number) => {
      run(f, distance / f.walkSpeed, keys({ forward: true, walk: true, cameraYaw: p.yaw + angle }));
      run(f, 0.6);
      expect(f.mode).toBe('ground');
      return f.pos[1] - f.hip - p.foot[1];
    };
    expect(walk(Math.PI / 2, 1.66)).toBeCloseTo(1.64);
    expect(walk(0, 0.53)).toBeCloseTo(1.64);
    expect(walk(0, 0.53)).toBeCloseTo(1.64);
    expect(walk(-Math.PI / 2, 1.66)).toBeCloseTo(2);
  });

  it('scales and turns the curved turbine housing and side platforms with their outpost', () => {
    const { solid, npcs, sites } = station(false, { kind: 'rock', min: [-29, 0, -30], max: [1, 80, 0] });
    tick(npcs);
    sites.update(...eye, 320);
    solid.focus(eye);
    const p = sites.active[0].props.find(p => p.kind === 'turbine')!;
    expect(p.scale).toBe(0.8);
    expect(Math.abs(Math.sin(p.yaw))).toBeCloseTo(1);
    for (const [u, v, height] of [[0, 0, 3.88], [0, 2.46, 4.1], [2.2, 0, 2.1]]) {
      expect(solid.floorBelow(...local(p, u, 5, v))).toBeCloseTo(p.foot[1] + height * p.scale);
    }
    expect(solid.touches(...local(p, 2.2, 3.4, 0), 0.25)).toBe(false);
  });

  it('leaves the area under the tower canopy clear and removes its colliders on departure', () => {
    const { solid, npcs, sites } = station();
    tick(npcs);
    sites.update(...eye, 320);
    solid.focus(eye);
    const [x, y, z] = sites.active[0].props.find(p => p.kind === 'tower')!.foot;
    expect(solid.canStand(x, y, z, 2, 0.4)).toBe(false);
    expect(solid.canStand(x, y, z, 2, 0.4, true)).toBe(true);
    expect(solid.canStand(x + 2.1, y, z, 2, 0.4)).toBe(true);
    // The balcony extends beyond the edge of the cabin roof.
    expect(solid.floorBelow(x + 1.8, y + 12, z)).toBeCloseTo(y + 8.5);
    expect(solid.floorBelow(x + 2.1, y + 12, z)).toBeCloseTo(y + 6.255);
    sites.update(1000, 90, 0, 320);
    solid.focus(eye);
    expect(solid.rapier.colliders.len()).toBe(1);
    expect(solid.floorBelow(x, y + 12, z)).toBeCloseTo(y);
  });

  it('shares matching paint without sharing the fade or the case and dish tints', () => {
    const { mesh } = render(new Gunners(town));
    const paint = (name: string) => mesh(name).material as THREE.MeshLambertMaterial;
    expect(paint('cargo')).toBe(paint('tower'));
    expect(paint('cargo')).not.toBe(paint('cargoFar'));
    expect(mesh('cargo').geometry.getAttribute('fade')).not.toBe(mesh('tower').geometry.getAttribute('fade'));
    expect(paint('base')).toBe(paint('dish'));
    expect(paint('lid')).toBe(paint('chest'));
    expect(paint('dish')).not.toBe(paint('chest'));

    // Both use one program, but switching between them must update the paint.
    const compile = (m: THREE.MeshLambertMaterial) => {
      const shader = { ...THREE.ShaderLib.lambert, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
      m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      return shader;
    };
    const dish = compile(paint('dish')), chest = compile(paint('chest'));
    expect(paint('dish').defines).toEqual(paint('chest').defines);
    expect(paint('dish').customProgramCacheKey()).toBe(paint('chest').customProgramCacheKey());
    expect(dish.vertexShader).toBe(chest.vertexShader);
    expect(dish.fragmentShader).toBe(chest.fragmentShader);
    expect(dish.uniforms.panelTint.value).not.toEqual(chest.uniforms.panelTint.value);
    expect(dish.uniforms.tActorBrush.value).toBe(chest.uniforms.tActorBrush.value);
  });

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
    expect(solid.canStand(x, 86, z, 2.3, 0.5)).toBe(false);
    expect(solid.canStand(x, 86, z, 2.3, 0.5, true)).toBe(true);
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

  it('only awards Metal Scraps from a reachable crate on foot, once per roof', () => {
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
    expect(solid.floorBelow(x, y + 2, z)).toBeCloseTo(y + 1.2);
    const remove = solid.addRoofProp([x, y, z + 1.2], [4, 3, 0.1], 0);
    solid.focus(eye);
    expect(sites.open(f, 0)).toBe(false);
    remove();
    solid.focus(eye);
    expect(f.inventory.count('metalScraps')).toBe(0);
    f.health = 0.75;
    expect(sites.open(f, 0)).toBe(true);
    solid.focus(eye);
    expect(solid.floorBelow(x, y + 2, z)).toBeCloseTo(y + 0.8);
    expect(f.health).toBe(1);
    expect(f.inventory.count('metalScraps')).toBe(1);
    expect(sites.open(f, 1)).toBe(false);
    sites.update(0, 800, 0, 320);
    sites.update(...eye, 320);
    solid.focus(eye);
    expect(solid.floorBelow(x, y + 2, z)).toBeCloseTo(y + 0.8);
    expect(sites.open(f, 2)).toBe(false);
    expect(f.inventory.count('metalScraps')).toBe(1);
  });

  it('stacks loot across rooftops and keeps it through respawns and tower returns', () => {
    const other: Block = { kind: 'rock', min: [90, 0, -30], max: [150, 80, 30] };
    const npcs = new Gunners({ ...town, blocks: [roof, other] });
    const sites = new Rooftops(npcs);
    const f = new Flyer(npcs.world);
    sites.update(...eye, 320);
    expect(sites.active).toHaveLength(2);
    for (const site of sites.active) {
      const chest = site.props.find(p => p.kind === 'chest')!;
      beside(f, chest.foot);
      expect(sites.open(f, 0)).toBe(true);
      f.respawn();
      beside(f, chest.foot);
      expect(sites.open(f, 1)).toBe(false);
    }
    f.toTower();
    expect([...f.inventory.entries()]).toEqual([['metalScraps', 2]]);
    expect(new Flyer(npcs.world).inventory.count('metalScraps')).toBe(0);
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

  it('projects both detail levels onto the same rotated slab and excludes moving parts', () => {
    const city = new City(), npcs = new Gunners(town);
    const toUV = new THREE.Matrix4().makeScale(1 / 60, 1 / 80, 1 / 70)
      .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)).setPosition(0.5, 0, 0.5);
    city.roofProjections.set(roof, { toUV, layer: 10 });
    const { view, mesh } = render(npcs, city);
    const camera = new THREE.Vector3(...npcs.gunners[0].roofStart).add(new THREE.Vector3(115, 0, 0));
    view.update(camera, ROOF_REACH, 0);
    const attribute = (name: string, id = 'mossBase') => mesh(name).geometry.getAttribute(id) as THREE.InterleavedBufferAttribute;
    const prop = view.sites.active[0].props.find(p => p.kind === 'cargo')!;
    const expected = new THREE.Vector3(...prop.foot).applyMatrix4(toUV);
    for (const suffix of ['', 'Far']) {
      const base = attribute('cargo' + suffix), axes = attribute('cargo' + suffix, 'mossAxes');
      expect(new THREE.Vector3().fromBufferAttribute(base, 0).distanceTo(expected)).toBeLessThan(1e-6);
      expect(base.getW(0)).toBe(10);
      expect(axes.getX(0)).toBeCloseTo(0);
      expect(axes.getY(0)).toBeCloseTo(1 / 60);
      expect(axes.getZ(0)).toBeCloseTo(1 / 70);
      expect(axes.getW(0)).toBeCloseTo(1 / 80);
      expect(attribute('lid' + suffix).getW(0)).toBe(-1);
      expect(attribute('dish' + suffix).getW(0)).toBe(-1);
    }
    const version = attribute('cargo').data.version;
    city.paint.gardens.value = false;
    view.update(camera.setX(camera.x + 2), ROOF_REACH, 1);
    expect(attribute('cargo').data.version).toBe(version);
  });

  it('keeps the far dissolve on the same pixels when a roof arrives during a detail change', () => {
    const npcs = new Gunners(town);
    const { view, threshold, fade } = render(npcs);
    const anchor = new THREE.Vector3(...npcs.gunners[0].roofStart);
    const at = (d: number, clock: number) => view.update(anchor.clone().add(new THREE.Vector3(d, 0, 0)), ROOF_REACH, clock);
    at(150, 1);
    at(140, 1.3);
    const far = threshold('cargoFar');
    expect(fade('cargoFar')).toBeCloseTo(0.5);
    at(139.99, 1.3);
    expect(threshold('cargoFar')).toBeCloseTo(far, 5);
    at(115, 1.3);
    expect(fade('cargo')).toBeCloseTo(0.25);
    expect(fade('cargoFar')).toBeCloseTo(0.25);
    at(140, 1.3);
    expect(threshold('cargoFar')).toBe(far);
  });

  it('shortens the visual fade without unloading distant roofs or their collision shapes', () => {
    const { solid, npcs } = station(true);
    const { view, mesh, fade } = render(npcs);
    const eye = new THREE.Vector3(975, 86, 0);
    solid.focus(eye.toArray());
    view.update(eye, ROOF_REACH, 0);
    expect(mesh('cargoFar').visible).toBe(true);
    const site = view.sites.active[0];
    const shapes = site.release.slice();
    expect(shapes.length).toBeGreaterThan(0);
    expect(view.update(eye, ROOF_REACH, 1, QUALITY_PRESETS.Low)).toBe(true);
    expect(mesh('cargoFar').visible).toBe(false);
    expect(view.sites.active[0]).toBe(site);
    expect(site.release).toEqual(shapes);
    view.update(eye, ROOF_REACH, 1.5, { longProps: 1050, propDetail: 110 });
    expect(fade('cargoFar')).toBeGreaterThan(0);
    expect(fade('cargoFar')).toBeLessThan(1);
    view.update(eye.setX(520), ROOF_REACH, 2, QUALITY_PRESETS.Low);
    expect(fade('cargoFar')).toBeGreaterThan(0);
    expect(fade('cargoFar')).toBeLessThan(1);
    view.update(eye.setX(320), ROOF_REACH, 3, QUALITY_PRESETS.Low);
    expect(fade('cargoFar')).toBe(1);
    view.update(eye.setX(975), ROOF_REACH, 4);
    expect(mesh('cargoFar').visible).toBe(true);
    expect(site.release).toEqual(shapes);
  });

  it('batches distant shadow changes, flushes at rest and updates nearby ray meshes immediately', () => {
    const npcs = new Gunners(town);
    const { view } = render(npcs);
    const anchor = new THREE.Vector3(...npcs.gunners[0].roofStart);
    const at = (distance: number, time: number) => {
      const eye = anchor.clone().add(new THREE.Vector3(distance, 0, 0));
      view.update(eye, ROOF_REACH, time, QUALITY_PRESETS.Medium);
      return [view.refreshShadows(eye, time), view.raysChanged];
    };
    expect(at(649, 1)).toEqual([true, false]);
    expect(at(651, 1.01)).toEqual([false, false]);
    expect(at(651, 1.25)).toEqual([true, false]);
    expect(at(651, 2)).toEqual([false, false]);
    expect(at(648, 2.1)).toEqual([true, false]);
    expect(at(141, 2.11)).toEqual([false, false]);
    expect(at(138, 2.12)).toEqual([true, true]);
    expect(at(137, 2.13)).toEqual([false, false]);
    expect(at(141, 2.14)).toEqual([true, true]);
    expect(at(91, 2.15)).toEqual([true, true]);
    expect(at(89, 2.16)).toEqual([true, false]);
    expect(at(91, 2.17)).toEqual([true, false]);
  });

  it('keeps removed equipment in the shadow bounds until the delayed refresh', () => {
    const npcs = new Gunners(town);
    const { view } = render(npcs);
    const eye = new THREE.Vector3(...npcs.gunners[0].roofStart);
    eye.x += 649;
    view.update(eye, ROOF_REACH, 1, QUALITY_PRESETS.Medium);
    expect(view.refreshShadows(eye, 1)).toBe(true);
    const first = view.shadowBounds.clone();
    expect(first.isEmpty()).toBe(false);
    eye.x += 2;
    view.update(eye, ROOF_REACH, 1.01, QUALITY_PRESETS.Medium);
    expect(view.refreshShadows(eye, 1.01)).toBe(false);
    view.update(eye, ROOF_REACH, 1.25, QUALITY_PRESETS.Medium);
    expect(view.refreshShadows(eye, 1.25)).toBe(true);
    expect(view.shadowBounds).toEqual(first);
  });

  it('skips empty shadow tiles between roofs and reuses settled fades', () => {
    const other: Block = { kind: 'rock', min: [90, 0, -30], max: [150, 80, 30] };
    const { view, mesh } = render(new Gunners({ ...town, blocks: [roof, other] }));
    const eye = new THREE.Vector3(60, 90, 0);
    view.update(eye, 320, 0);
    const lidVersion = mesh('lid').instanceMatrix.version;
    view.update(eye, 320, 1);
    expect(mesh('lid').instanceMatrix.version).toBe(lidVersion);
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
    expect(instanceRanges.get(dish)).toEqual([]);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < dish.count; i++) {
      dish.getMatrixAt(i, matrix);
      const { x, y } = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(seesDish(x, y)).toBe(true);
      expect(instanceRanges.get(dish)).toEqual([i, 1]);
      expect(dish.count).toBe(2);
    }
    tile.left = -150;
    tile.right = 150;
    tile.updateProjectionMatrix();
    expect(seesDish(60, 80)).toBe(true);
    expect(instanceRanges.get(dish)).toEqual([0, 2]);
  });

  it('batches roofs together and animates the dish, lid and scraps without rebuilding static shadows', () => {
    const other: Block = { kind: 'rock', min: [90, 0, -30], max: [150, 80, 30] };
    const npcs = new Gunners({ ...town, blocks: [roof, other] });
    const { view, mesh, fade, threshold } = render(npcs);
    const at = (kind: string) => {
      const matrix = new THREE.Matrix4();
      mesh(kind).getMatrixAt(0, matrix);
      return matrix;
    };
    const camera = new THREE.Vector3(60, 90, 0);
    expect(view.update(camera, 320, 0)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(fade('chest', 0)).toBe(1);
    expect(fade('chest', 1)).toBe(1);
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
    const openVersion = mesh('lid').instanceMatrix.version;
    expect(mesh('metalScraps').count).toBe(1);
    expect(at('metalScraps').elements[13]).toBeGreaterThan(at('chest').elements[13] + 0.8);
    view.update(camera, 320, 2);
    expect(mesh('lid').instanceMatrix.version).toBe(openVersion);
    expect(mesh('metalScraps').visible).toBe(false);
    expect(mesh('cargo').instanceMatrix.version).toBe(version);
    expect(view.update(camera.set(-25, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(1);
    expect(mesh('chestFar').count).toBe(1);
    expect(mesh('lidFar').count).toBe(1);
    expect(view.update(camera.set(10, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(Math.min(fade('chest', 0), fade('chest', 1))).toBeCloseTo(-threshold('chestFar'));
    expect(view.update(camera.set(15, 90, 0), 320, 2)).toBe(false);
    expect(view.update(camera.set(60, 90, 0), 320, 2)).toBe(true);
    expect(mesh('chest').count).toBe(2);
    expect(mesh('lidFar').visible).toBe(false);
    expect(view.update(camera.set(0, 900, 0), 320, 3)).toBe(true);
    expect(view.group.children.every(m => !m.visible)).toBe(true);
  });
});
