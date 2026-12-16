import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { QUALITY_PRESETS } from '../src/quality';
import { SkyFish } from '../src/fish';
import { makeWorld, type Vec3, type World } from '../src/world';

const still: Vec3 = [0, 0, 0], far: Vec3 = [1000, 500, 1000];
const launch: World = {
  size: 208, bottom: -90, clouds: [], updrafts: [], spawn: { pos: [0, 600, 0], yaw: 0 },
  blocks: [{ kind: 'tower', min: [-10, -290, -10], max: [10, 600, 10] }],
};
function view() {
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 5000);
  camera.position.set(0, 616, 0);
  camera.lookAt(0, 616, 60);
  camera.updateMatrixWorld();
  return camera;
}
function overhead() {
  const camera = view();
  camera.position.set(0, 860, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}
function drawn(fish: SkyFish) {
  return fish.children.filter((m): m is THREE.InstancedMesh => m.visible && m instanceof THREE.InstancedMesh);
}
function positions(mesh: THREE.InstancedMesh) {
  const m = new THREE.Matrix4();
  return Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, m);
    return new THREE.Vector3().setFromMatrixPosition(m);
  });
}

describe('sky fish', () => {
  it('controls distant mesh detail and light sampling independently of fish count', () => {
    const fish = new SkyFish(launch), camera = overhead();
    for (const fishDetail of [true, false]) for (const fishLight of [false, true]) {
      fish.setQuality({ ...QUALITY_PRESETS.Low, fishDetail, fishLight });
      fish.update(9, camera, far, still);
      const school = drawn(fish).find(m => m.userData.schoolSize === 800)!;
      expect(school.count).toBe(400);
      expect(school.geometry.drawRange.start === 0).toBe(fishDetail);
      expect(school.receiveShadow).toBe(fishLight);
      expect(fish.lighting.uniforms.fullFishMesh.value).toBe(fishDetail);
      expect(fish.lighting.uniforms.individualFishLight.value).toBe(fishLight);
    }
  });

  it('thins distant schools without moving the survivors and restores all nearby fish', () => {
    const fish = new SkyFish(launch), camera = overhead();
    const school = () => drawn(fish).find(m => m.userData.schoolSize === 800)!;
    fish.update(9, camera, far, still);
    const poses = school().instanceMatrix.array.slice();
    expect(school().count).toBe(800);
    fish.setQuality({ ...QUALITY_PRESETS.Low, denseFish: 75 });
    fish.update(9, camera, far, still);
    expect(school().count).toBe(600);
    expect(school().instanceMatrix.array.slice(0, 600 * 16)).toEqual(poses.slice(0, 600 * 16));
    fish.setQuality(QUALITY_PRESETS.Low);
    fish.update(9, camera, far, still);
    expect(school().count).toBe(400);
    expect(school().instanceMatrix.array.slice(0, 400 * 16)).toEqual(poses.slice(0, 400 * 16));
    // After several path-cache rotations, approach the same school.
    for (let i = 1; i <= 12; i++) fish.update(9 + i / 30, camera, far, still);
    camera.fov = 90;
    camera.updateProjectionMatrix();
    camera.position.set(0, 608, 0);
    camera.updateMatrixWorld();
    fish.update(9.4, camera, far, still);
    const near = school().instanceMatrix.array.slice();
    expect(school().count).toBe(800);
    fish.setQuality(QUALITY_PRESETS.High);
    fish.update(9.4, camera, far, still);
    expect(school().instanceMatrix.array).toEqual(near);
  });

  it('varies school sizes across the city and high sky, reusing batches between views', () => {
    const fish = new SkyFish(makeWorld()), camera = view();
    const sizes = new Set<number>();
    let peak = 0;
    for (const y of [150, 600, 1500, 2700]) {
      let sightings = 0;
      for (let x = -3000; x <= 3000; x += 1000) for (let z = -3000; z <= 3000; z += 1000) {
        camera.position.set(x, y, z);
        camera.lookAt(x, y - 0.2, z + 1);
        camera.updateMatrixWorld();
        fish.update(5, camera, far, still);
        const schools = drawn(fish);
        if (schools.length) sightings++;
        peak = Math.max(peak, schools.length);
        for (const school of schools) sizes.add(school.userData.schoolSize);
      }
      expect(sightings).toBeGreaterThan(12);
    }
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(200);
    expect(Math.max(...sizes)).toBe(800);
    expect(sizes.size).toBeGreaterThan(20);
    expect(fish.children).toHaveLength(peak);
  });

  it('grows the formation along the arc, across it and vertically without enlarging individual fish', () => {
    const fish = new SkyFish(launch), camera = view();
    camera.position.set(0, 750, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    fish.update(9, camera, far, still);
    const schools = drawn(fish);
    const large = schools.find(m => m.count === 800)!, small = schools.find(m => m.count < 800)!;
    const pts = positions(large);
    const span = (a: number[]) => Math.max(...a) - Math.min(...a);
    // The school is crossing +Z on the 56 m loop. Measure along the curve.
    expect(span(pts.map(p => 56 * Math.atan2(p.x, p.z)))).toBeGreaterThan(140);
    expect(span(pts.map(p => Math.hypot(p.x, p.z)))).toBeGreaterThan(24);
    expect(span(pts.map(p => p.y))).toBeGreaterThan(24);
    const a = new THREE.Matrix4(), b = new THREE.Matrix4();
    small.getMatrixAt(0, a);
    large.getMatrixAt(0, b);
    expect(a.getMaxScaleOnAxis()).toBeCloseTo(b.getMaxScaleOnAxis());
  });

  it('keeps a long school visible when only its end is in the frame', () => {
    const fish = new SkyFish(launch), camera = view();
    camera.position.set(0, 502, 160);
    camera.lookAt(0, 502, 56);
    camera.updateMatrixWorld();
    fish.update(9, camera, far, still);
    const school = drawn(fish).find(m => m.count === 800)!;
    const end = positions(school).reduce((a, b) => a.z < b.z ? a : b);
    camera.fov = 2;
    camera.updateProjectionMatrix();
    camera.position.copy(end).y += 150;
    camera.lookAt(end);
    camera.updateMatrixWorld();
    fish.update(9, camera, far, still);
    const tip = drawn(fish).find(m => m.userData.schoolSize === 800)!;
    expect(tip.count).toBeLessThan(800);
    expect(positions(tip).some(p => p.equals(end))).toBe(true);
  });

  it('keeps each visible tint, tail phase and pose while packing a partial school', () => {
    const fish = new SkyFish(launch), camera = view();
    camera.position.set(0, 502, 160);
    camera.lookAt(0, 502, 56);
    camera.updateMatrixWorld();
    const t = 9.037;
    fish.update(t, camera, far, still);
    const full = drawn(fish).find(m => m.count === 800)!;
    const poses = full.instanceMatrix.array.slice();
    const colours = full.geometry.getAttribute('fishPaint').array.slice();
    camera.fov = 6;
    camera.updateProjectionMatrix();
    fish.update(t, camera, far, still);
    const partial = drawn(fish).find(m => m.userData.schoolSize === 800)!;
    expect(partial.count).toBeGreaterThan(0);
    expect(partial.count).toBeLessThan(800);
    const packed = partial.geometry.getAttribute('fishPaint');
    // Compare the school's reduced plane mask with all six frustum planes.
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const body = new THREE.Sphere(new THREE.Vector3(), 1.2);
    const expected: number[] = [];
    for (let i = 0; i < poses.length / 16; i++) {
      body.center.fromArray(poses, i * 16 + 12);
      if (frustum.intersectsSphere(body)) expected.push(colours[i * 4 + 3]);
    }
    expect(Array.from({ length: partial.count }, (_, i) => packed.getW(i))).toEqual(expected);
    for (let i = 0; i < partial.count; i++) {
      const id = packed.getW(i) - 1;
      expect(packed.array.slice(i * 4, i * 4 + 4)).toEqual(colours.slice(id * 4, id * 4 + 4));
      expect(partial.instanceMatrix.array.slice(i * 16, i * 16 + 16)).toEqual(poses.slice(id * 16, id * 16 + 16));
    }
    // The sampling window can be refilled after an arbitrary jump.
    fish.update(40.19, camera, far, still);
    camera.fov = 55;
    camera.updateProjectionMatrix();
    fish.update(t, camera, far, still);
    expect(drawn(fish).find(m => m.count === 800)!.instanceMatrix.array).toEqual(poses);
  });

  it('matches a fresh swim path across partial samples, skipped frames and rewinds', () => {
    const camera = view(), fish = new SkyFish(launch);
    camera.position.set(0, 502, 160);
    camera.lookAt(0, 502, 56);
    camera.updateMatrixWorld();
    for (const t of [0, 0.016, 0.033, 0.051, 0.065, 0.2, 0.234, 0.23, 0.253, 0.017]) {
      const fresh = new SkyFish(launch);
      for (const scene of [fish, fresh]) scene.update(t, camera, far, still);
      const expected = drawn(fresh).find(m => m.userData.schoolSize === 800)!;
      const actual = drawn(fish).find(m => m.userData.schoolSize === 800)!;
      expect(actual.count).toBe(expected.count);
      const poses = actual.instanceMatrix.array.subarray(0, actual.count * 16);
      expect(poses.every((value, i) => value === expected.instanceMatrix.array[i])).toBe(true);
    }
  });

  it('narrows the 800-fish school to fit a tight route around a building', () => {
    const fish = new SkyFish({ ...launch, blocks: [
      ...launch.blocks, { kind: 'tower', min: [84, 0, -10], max: [94, 600, 10] },
    ] });
    const camera = view();
    // See the entire arc, including both ends at right angles to the centre.
    camera.position.set(-100, 502, 0);
    camera.lookAt(84, 502, 0);
    camera.updateMatrixWorld();
    // The 56 m loop passes the wall at +X. Leave room for dodge, fins and overhang.
    const t = (1.12 + 1.5 * Math.PI) * 56 / 7;
    fish.update(t, camera, far, still);
    const [school] = drawn(fish);
    expect(school.count).toBe(800);
    const outside = Math.max(...positions(school).map(p => Math.hypot(p.x, p.z)));
    expect(outside).toBeLessThan(84 - 7 - 5);
  });

  it('keeps the same fish across cell and detail changes and stops updating them out of view', () => {
    const fish = new SkyFish(launch), camera = view();
    fish.update(5, camera, far, still);
    const [school] = drawn(fish), near = positions(school), detail = school.geometry.drawRange.count;
    camera.position.z = -140;
    camera.updateMatrixWorld();
    fish.update(5, camera, far, still);
    expect(school.geometry.drawRange.count).toBeLessThan(detail / 4);
    expect(positions(school)).toEqual(near);
    const version = school.instanceMatrix.version;
    camera.lookAt(0, 616, -200);
    camera.updateMatrixWorld();
    fish.update(6, camera, far, still);
    expect(drawn(fish)).toHaveLength(0);
    expect(school.instanceMatrix.version).toBe(version);
  });

  it('dissolves both ways in one draw without changing the fish or the shared light sample', () => {
    const fish = new SkyFish(launch), camera = view();
    fish.update(5, camera, far, still);
    const [mesh] = drawn(fish);
    const { geometry } = mesh, paint = geometry.getAttribute('fishPaint');
    const poses = mesh.instanceMatrix.array.slice(), colours = paint.array.slice();
    const school = geometry.getAttribute('school') as THREE.InstancedBufferAttribute;
    const near = geometry.drawRange.count, total = geometry.index!.count;
    expect(school.meshPerAttribute).toBeGreaterThanOrEqual(mesh.count);
    const approach: number[] = [];
    let texel;
    for (const z of [-140, -120, -110, -100, -90, -80, -60, -80, -90, -100, -110, -120, -140]) {
      camera.position.z = z;
      camera.updateMatrixWorld();
      fish.update(5, camera, far, still);
      expect(drawn(fish).filter(m => m.userData.schoolSize === mesh.userData.schoolSize)).toHaveLength(1);
      const detail = school.getZ(0);
      approach.push(detail);
      expect(mesh.receiveShadow).toBe(detail > 0);
      if (detail < 1) {
        texel ??= [school.getX(0), school.getY(0)];
        expect([school.getX(0), school.getY(0)]).toEqual(texel);
      }
      expect(geometry.drawRange.start).toBe(detail === 0 ? near : 0);
      expect(geometry.drawRange.count).toBe(detail === 0 ? total - near : detail === 1 ? near : total);
      expect(mesh.instanceMatrix.array).toEqual(poses);
      expect(paint.array).toEqual(colours);
    }
    expect(approach[0]).toBe(0);
    expect(approach[6]).toBe(1);
    expect(new Set(approach).size).toBeGreaterThanOrEqual(5);
    expect(approach.slice(0, 7)).toEqual(approach.slice(6).reverse());
    expect(approach.slice(0, 7)).toEqual(approach.slice(0, 7).sort((a, b) => a - b));
  });

  it('draws hundreds in one batch, bends the formation and resumes at the same phase after culling', () => {
    const fish = new SkyFish(launch), camera = view();
    fish.update(5, camera, far, still);
    const [school] = drawn(fish);
    expect(school.count).toBeGreaterThanOrEqual(200);
    const pts = positions(school);
    const first = school.instanceMatrix.array.slice();
    // Positions are world transforms. No perspective terms from the culling matrix.
    expect([first[3], first[7], first[11], first[15]]).toEqual([0, 0, 0, 1]);
    camera.position.y += 1000;
    camera.updateMatrixWorld();
    fish.update(6, camera, far, still);
    expect(drawn(fish)).toHaveLength(0);
    fish.update(5, view(), far, still);
    expect(drawn(fish)[0]).toBe(school);
    expect(school.instanceMatrix.array).toEqual(first);
    fish.update(6, view(), far, still);
    const moved = positions(school).map((p, i) => p.sub(pts[i]));
    expect(moved.every(d => d.x > 0)).toBe(true);
    expect(moved.some(d => d.distanceTo(moved[0]) > 2)).toBe(true);
  });

  it('eases between faster and slower swimming without sudden changes of pace', () => {
    const fish = new SkyFish(launch), camera = view();
    // Keep the full school in view as it turns.
    camera.position.set(0, 810, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    // Measure forward progress on the 62 m loop independently of lateral sway.
    const progress = (t: number) => {
      fish.update(t, camera, far, still);
      const pts = positions(drawn(fish).find(m => m.count < 800)!);
      return 62 * pts.reduce((sum, p) => sum + Math.atan2(p.x, p.z), 0) / pts.length;
    };
    const path = Array.from({ length: 81 }, (_, i) => progress(i / 4));
    const speeds = path.slice(1).map((p, i) => (p - path[i]) * 4);
    expect(Math.max(...speeds) - Math.min(...speeds)).toBeGreaterThan(1);
    expect(speeds.every((v, i) => v > 0 && (!i || Math.abs(v - speeds[i - 1]) < 0.4))).toBe(true);
  });

  it('rejects a loop crossing even a thin wall, and ignores the same volume of cloud', () => {
    const camera = view(), min: Vec3 = [42, 400, 42], max: Vec3 = [42.1, 700, 42.1];
    const clear = new SkyFish(launch);
    const cloudy = new SkyFish({ ...launch, clouds: [{ min, max }, { min: [-80, 400, -80], max: [80, 700, 80] }] });
    const blocked = new SkyFish({ ...launch, blocks: [...launch.blocks, { min, max, kind: 'rock' }] });
    for (const fish of [clear, cloudy, blocked]) fish.update(5, camera, far, still);
    expect(drawn(clear).length).toBeGreaterThan(0);
    expect(drawn(cloudy)[0].instanceMatrix.array).toEqual(drawn(clear)[0].instanceMatrix.array);
    expect(drawn(blocked)).toHaveLength(0);
  });

  it('staggers the dodge and return for fish facing the same pass', () => {
    const fish = new SkyFish(launch), camera = view();
    const t = 5.5, dt = 0.05;
    fish.update(t, camera, far, still);
    const school = drawn(fish)[0], baseline = positions(school).slice(0, 32);
    fish.update(t + dt, camera, far, still);
    const ahead = positions(school);
    // Match each fish's own motion, then dive past it at 60 m/s.
    const flights = baseline.map((p, i) => {
      const velocity = ahead[i].sub(p).divideScalar(dt);
      velocity.y -= 60;
      return velocity.toArray();
    });
    const displacement = (along: number) => baseline.map((p, i) => {
      fish.update(t, camera, [p.x, p.y + along, p.z], flights[i]);
      return new THREE.Vector3().fromArray(school.instanceMatrix.array, i * 16 + 12).distanceTo(p);
    });
    const approach = displacement(20);
    expect(Math.min(...approach)).toBe(0);
    expect(Math.max(...approach)).toBeGreaterThan(0.3);
    const passing = displacement(0), behind = displacement(-2);
    expect(behind.every((d, i) => d > passing[i])).toBe(true);
    const returning = displacement(-40);
    expect(Math.min(...returning)).toBe(0);
    expect(Math.max(...returning)).toBeGreaterThan(0.3);
    expect(displacement(20)).toEqual(approach);
  });

  it('opens a gap even on a direct hit, leaves the far side alone and closes up again', () => {
    const fish = new SkyFish(launch), camera = view();
    fish.update(5.5, camera, far, still);
    const school = drawn(fish)[0], baseline = positions(school);
    const hero = baseline[0].toArray();
    fish.update(5.5, camera, hero, [0, -140, 0]);
    const displaced = positions(school);
    expect(Math.min(...displaced.map(p => p.distanceTo(baseline[0])))).toBeGreaterThan(6);
    expect(displaced.some((p, i) => p.equals(baseline[i]))).toBe(true);
    expect(displaced.every((p, i) => p.distanceTo(baseline[i]) < 7.01)).toBe(true);
    fish.update(5.5, camera, far, still);
    expect(positions(school)).toEqual(baseline);
  });

  it('requires sustained flight near the same school, ignoring pauses and separate flybys', () => {
    const fish = new SkyFish(launch), calm = new SkyFish(launch), camera = overhead();
    const hero: Vec3 = [0, 620, 62], passing: Vec3 = [7, 0, 0];
    for (let i = 0; i <= 20; i++) fish.update(2 + i / 10, camera, hero, passing, false);
    for (let i = 0; i <= 12; i++) fish.update(4 + i / 10, camera, hero, passing, true);
    fish.update(5.3, camera, far, passing, true);
    for (let i = 0; i < 100; i++) fish.update(5.4, camera, hero, passing, true);
    for (let i = 0; i <= 12; i++) fish.update(5.4 + i / 10, camera, hero, passing, true);
    for (const scene of [fish, calm]) scene.update(8, camera, far, still);
    expect(positions(drawn(fish)[0])).toEqual(positions(drawn(calm)[0]));
  });

  it('accelerates away, beats its tails faster and keeps the ground gained after slowing down', () => {
    const fish = new SkyFish(launch), calm = new SkyFish(launch), camera = overhead();
    for (let i = 0; i <= 30; i++) fish.update(4 + i / 20, camera, [0, 620, 62], [7, -6, 0], true);
    // Compare angular travel on the launch loop to its undisturbed path.
    const gain = (t: number) => {
      for (const scene of [fish, calm]) scene.update(t, camera, far, still);
      const [school, other] = drawn(fish);
      const pts = positions(school), base = positions(drawn(calm)[0]);
      const ahead = pts.map((p, i) => 62 * Math.atan2(p.x * base[i].z - p.z * base[i].x,
        p.x * base[i].x + p.z * base[i].z));
      return { min: Math.min(...ahead), max: Math.max(...ahead), y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
        beat: school.geometry.getAttribute('school').getW(0), other };
    };
    const early = gain(6), sprint = gain(7);
    expect(early.min).toBeGreaterThan(0);
    expect(early.max).toBeLessThan(12);
    expect(sprint.min).toBeGreaterThan(40);
    expect(sprint.max - sprint.min).toBeGreaterThan(4);
    expect(sprint.y).toBeGreaterThan(635);
    expect(sprint.beat).toBeGreaterThan(early.beat);
    expect(positions(sprint.other)).toEqual(positions(drawn(calm)[1]));
    const escaped = gain(9), settled = gain(12);
    expect(escaped.min).toBeGreaterThan(120);
    expect(settled.max).toBeCloseTo(escaped.min, 2);
    expect(settled.y).toBeLessThan(630);
  });

  it('reacts near the end of a long school and continues the escape while out of view', () => {
    const a = new SkyFish(launch), b = new SkyFish(launch), camera = overhead();
    const large = (fish: SkyFish) => drawn(fish).find(m => m.count === 800)!;
    a.update(9, camera, far, still);
    const tip = positions(large(a)).reduce((p, q) => p.x > q.x ? p : q);
    expect(tip.x).toBeGreaterThan(50);
    for (let i = 0; i <= 30; i++) for (const scene of [a, b]) {
      scene.update(9 + i / 20, camera, tip.toArray(), [0, 12, 0], true);
    }
    const hidden = overhead();
    hidden.position.y += 1000;
    hidden.updateMatrixWorld();
    for (let i = 1; i < 30; i++) {
      a.update(10.5 + i / 20, camera, far, still);
      b.update(10.5 + i / 20, hidden, far, still);
    }
    expect(drawn(b)).toHaveLength(0);
    for (const scene of [a, b]) scene.update(12.017, camera, far, still);
    const pts = positions(large(a));
    expect(pts.reduce((sum, p) => sum + p.y, 0) / pts.length).toBeLessThan(490);
    expect(positions(large(b))).toEqual(pts);
  });

  it('keeps the launch schools clear of the tower through a full circuit, including a fly-through', () => {
    const fish = new SkyFish(makeWorld()), camera = view();
    camera.position.set(0, 790, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    let nearest = Infinity, passed = false;
    for (let i = 0; i <= 128; i++) {
      const t = i / 2, hero = new THREE.Vector3(0, 620, 62 + 55 * (t - 5.5));
      fish.update(t, camera, hero.toArray(), [0, 0, 55]);
      const schools = drawn(fish);
      expect(schools.length).toBeGreaterThanOrEqual(2);
      for (const school of schools) for (const p of positions(school)) {
        nearest = Math.min(nearest, Math.hypot(p.x, p.z));
        if (t === 5.5 && p.distanceTo(hero) < 11) passed = true;
      }
    }
    expect(passed).toBe(true);
    expect(nearest).toBeGreaterThan(25);
  });
});
