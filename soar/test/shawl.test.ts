import { Bone, Box3, Raycaster, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Shawl } from '../src/shawl';

// Fey's joint positions relative to the neck, in metres. The garment
// only needs the world matrices, so these checks don't need WebGL.
interface Motion {
  stride?: boolean;
  sprint?: boolean;
  vel?: [number, number, number];
  dt?: number;
  time?: number;
  yaw?: number;
  x?: number;
}

function pose(shawl: Shawl, open: number, { stride, sprint, vel = [0, 0, 0], dt = 1 / 60, time = 0, yaw = 0, x = 0 }: Motion = {}) {
  const bones = new Map<string, Bone>();
  const root = new Bone();
  root.rotation.y = yaw;
  root.position.x = x;
  const add = (name: string, x: number, y: number, z: number) => {
    const bone = new Bone();
    bone.position.set(x, y, z);
    root.add(bone);
    bones.set(name, bone);
  };
  add('neck', 0, 0, 0);
  add('chest', 0, -0.159, 0);
  add('spine', 0, -0.277, 0.029);
  add('hips', 0, -0.395, 0.041);
  for (const side of ['L', 'R']) {
    const sign = side === 'L' ? 1 : -1;
    const arm = (name: string, x: number, y: number, wingX: number, wingY: number) =>
      add(name + side, sign * (x + open * (wingX - x)), y + open * (wingY - y), 0);
    arm('upperArm', 0.114, -0.028, 0.101, -0.063);
    arm('lowerArm', 0.19, -0.25, 0.34, -0.085);
    arm('hand', 0.25, -0.45, 0.574, -0.13);
    arm('middle1', 0.26, -0.54, 0.67, -0.15);
    arm('thumb3', 0.3, -0.53, 0.66, -0.09);
    add('upperLeg' + side, sign * 0.08, -0.45, 0);
    add('lowerLeg' + side, sign * (0.1 + open * 0.1), -0.83, 0);
    if (stride && side === 'R') {
      add('footR', -0.1, -0.83, -0.38);
      add('toeR', -0.1, -0.91, -0.47);
    } else {
      add('foot' + side, sign * (0.1 + open * 0.2), -1.2, 0);
      add('toe' + side, sign * (0.1 + open * 0.2), -1.25, 0.1);
    }
  }
  if (sprint) {
    // Her left elbow at the forward extreme of the sprint clip.
    bones.get('upperArmL')!.position.set(0.115, -0.016, 0.012);
    bones.get('lowerArmL')!.position.set(0.212, -0.039, 0.231);
    bones.get('handL')!.position.set(0.196, 0.085, 0.437);
    bones.get('middle1L')!.position.set(0.19, 0.134, 0.51);
    bones.get('thumb3L')!.position.set(0.16, 0.14, 0.47);
  }
  root.updateMatrixWorld();
  shawl.pose(bones, { vel, tuck: 0, lift: 0, airBrake: 0 }, open, 0, time, dt);
  shawl.updateMatrixWorld();
}

function backPoint(shawl: Shawl, t: number) {
  const { position, uv } = shawl.geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    if (uv.getX(i) === 0.5 && uv.getY(i) === t) return new Vector3().fromBufferAttribute(position, i);
  }
  throw new Error(`Missing centre point of the back at ${t}`);
}

const hemTip = (shawl: Shawl) => backPoint(shawl, 1);

describe('Fey’s shawl', () => {
  it('keeps the cloth guides and hair contact points on the cheaper surface', () => {
    const detailed = new Shawl(), fast = new Shawl();
    const original = fast.geometry;
    fast.setPerformanceMode(true);
    expect(fast.geometry.index!.count * 4).toBe(original.index!.count);
    for (const open of [0, 0.45, 1, 0.78, 0]) {
      for (const cape of [detailed, fast]) pose(cape, open, { vel: [4, -1, 19] });
      for (const t of [0, 0.25, 0.5, 1]) expect(backPoint(fast, t)).toEqual(backPoint(detailed, t));
      for (const x of [-0.1, 0, 0.1]) {
        const p = new Vector3(x, -0.06, -0.1);
        expect(fast.hairClearance(p)).toBe(detailed.hairClearance(p));
      }
    }
    fast.setPerformanceMode(false);
    expect(fast.geometry).toBe(original);
    for (const cape of [detailed, fast]) pose(cape, 0.9);
    expect(fast.geometry.attributes.position.array).toEqual(detailed.geometry.attributes.position.array);
  });

  it('matches indexed area-weighted normals and joins the two UV edges', () => {
    const shawl = new Shawl();
    for (const open of [0, 0.5, 1]) {
      pose(shawl, open, { stride: open === 0, vel: [4, -10, 35] });
      const reference = shawl.geometry.clone();
      reference.computeVertexNormals();
      const { normal, uv } = shawl.geometry.attributes;
      const a = new Vector3(), b = new Vector3();
      let worst = 0, start = 0;
      for (let i = 0; i < normal.count; i++) {
        a.fromBufferAttribute(normal, i);
        if (uv.getX(i) === 0) { start = i; continue; }
        if (uv.getX(i) === 1) {
          b.fromBufferAttribute(normal, start);
        } else b.fromBufferAttribute(reference.attributes.normal, i);
        worst = Math.max(worst, a.distanceTo(b));
      }
      expect(worst).toBeLessThan(1e-6);
      reference.dispose();
    }
  });

  it('wraps across the chest from shoulder to shoulder, with a longer point behind', () => {
    const shawl = new Shawl();
    pose(shawl, 0);
    const ray = new Raycaster();
    for (let i = -7; i <= 7; i++) {
      ray.set(new Vector3(i * 0.02, -0.1, 0.5), new Vector3(0, 0, -1));
      const hits = ray.intersectObject(shawl);
      expect(hits[0].point.z).toBeGreaterThan(0.03);
      expect(hits.at(-1)!.point.z).toBeLessThan(-0.05);
    }
    const tip = hemTip(shawl);
    expect(tip.z).toBeLessThan(-0.1);
    expect(Math.abs(tip.x)).toBeLessThan(0.04);
  });

  it('lifts the longer hem over a trailing foot and settles back down', () => {
    const shawl = new Shawl();
    pose(shawl, 0, { stride: true });
    const lifted = hemTip(shawl);
    expect(lifted.z).toBeLessThan(-0.47);
    pose(shawl, 0);
    expect(hemTip(shawl).z).toBeLessThan(-0.38);
    for (let i = 0; i < 40; i++) pose(shawl, 0);
    expect(hemTip(shawl).z).toBeGreaterThan(-0.2);
    expect(hemTip(shawl).y).toBeLessThan(lifted.y);
  });

  it('keeps the left shoulder covered when the elbow swings forward in a sprint', () => {
    const shawl = new Shawl();
    pose(shawl, 0, { sprint: true });
    const ray = new Raycaster();
    for (const t of [0, 0.1, 0.2, 0.3]) {
      const arm = new Vector3(0.115, -0.016, 0.012).lerp(new Vector3(0.212, -0.039, 0.231), t);
      ray.set(arm, new Vector3(0, 1, 0));
      const [cover] = ray.intersectObject(shawl);
      expect(cover.distance).toBeGreaterThan(0.045);
      expect(cover.distance).toBeLessThan(0.09);
    }
  });

  it('guides hanging locks around the shawl from the shoulders to the centre of her back', () => {
    const shawl = new Shawl();
    for (const sprint of [false, true]) {
      pose(shawl, 0, { sprint });
      for (const x of [-0.12, 0, 0.12]) {
        const p = new Vector3(x, 0.14, -0.1);
        const ray = new Raycaster();
        ray.far = 0.095;
        for (let i = 0; i < 8; i++) {
          const angle = Math.max(0, shawl.hairClearance(p));
          const down = new Vector3(0, -Math.cos(angle), -Math.sin(angle));
          ray.set(p, down);
          expect(ray.intersectObject(shawl)).toHaveLength(0);
          p.addScaledVector(down, ray.far);
        }
        expect(p.y).toBeLessThan(-0.4);
      }
    }
  });

  it('trails through a turn with the collar pinned, then settles', () => {
    const shawl = new Shawl();
    pose(shawl, 0);
    const rest = hemTip(shawl);
    const collar = backPoint(shawl, 0);
    const yaw = Math.PI / 2;
    for (let i = 1; i <= 8; i++) pose(shawl, 0, { yaw: yaw * i / 8 });
    expect(hemTip(shawl).x - rest.x).toBeGreaterThan(0.07);
    expect(backPoint(shawl, 0).distanceTo(collar)).toBeLessThan(1e-6);
    for (let i = 0; i < 75; i++) pose(shawl, 0, { yaw });
    expect(hemTip(shawl).distanceTo(rest)).toBeLessThan(0.035);
  });

  it('swings the lower folds past both legs while the shoulders stay in place', () => {
    const shawl = new Shawl();
    const hem = new Box3(), lower = new Box3(), yoke = new Box3(), bow = new Box3();
    for (let i = 0; i <= 90; i++) {
      pose(shawl, 0, { dt: 1 / 30, time: i / 30 });
      yoke.expandByPoint(backPoint(shawl, 0.25));
      const fold = backPoint(shawl, 0.75);
      lower.expandByPoint(fold);
      const tip = hemTip(shawl);
      hem.expandByPoint(tip);
      // Measure the bend independently of the whole panel swinging.
      const chord = backPoint(shawl, 0.5).lerp(tip, 0.5);
      bow.expandByPoint(fold.sub(chord));
    }
    expect(yoke.getSize(new Vector3()).length()).toBeLessThan(0.001);
    // Her calves are 10 cm either side of centre. The tip should clear
    // both, and the fabric above it should follow in each direction.
    expect(hem.min.x).toBeLessThan(-0.15);
    expect(hem.max.x).toBeGreaterThan(0.15);
    expect(lower.min.x).toBeLessThan(-0.06);
    expect(lower.max.x).toBeGreaterThan(0.06);
    const bend = bow.getSize(new Vector3());
    expect(bend.x).toBeGreaterThan(0.03);
    expect(bend.z).toBeGreaterThan(0.05);
  });

  it('catches wind at the same rate across frame rates and clears momentum on respawn', () => {
    const run = (fps: number) => {
      const shawl = new Shawl();
      pose(shawl, 0);
      for (let i = 1; i <= fps / 2; i++) pose(shawl, 0, { vel: [0, 0, 6], time: i / fps, dt: 1 / fps });
      return shawl;
    };
    const shawl = run(30);
    const trailing = hemTip(shawl);
    expect(trailing.z).toBeLessThan(-0.28);
    expect(hemTip(run(120)).distanceTo(trailing)).toBeLessThan(0.005);
    pose(shawl, 0, { x: 500 });
    expect(hemTip(shawl).z).toBeGreaterThan(-0.2);
    pose(shawl, 0, { x: 500 });
    expect(hemTip(shawl).z).toBeGreaterThan(-0.2);
  });

  it('opens to both hands and folds back without a gap at the front seam', () => {
    const shawl = new Shawl();
    const { position, normal, uv } = shawl.geometry.attributes;
    for (const open of [0, 0.4, 0.7, 1, 0]) {
      pose(shawl, open);
      let start = -1, joined = 0, left = 0, right = 0;
      for (let i = 0; i < position.count; i++) {
        if (uv.getX(i) === 0) start = i;
        if (uv.getX(i) === 1) {
          joined++;
          for (const attr of [position, normal]) {
            expect(new Vector3().fromBufferAttribute(attr, i)).toEqual(new Vector3().fromBufferAttribute(attr, start));
          }
        }
        left = Math.max(left, position.getX(i));
        right = Math.max(right, -position.getX(i));
      }
      expect(joined).toBeGreaterThan(1);
      // The same point reaches mid-calf both on foot and in flight.
      const tip = hemTip(shawl);
      expect(tip.y).toBeLessThan(-0.97);
      expect(tip.y).toBeGreaterThan(-1.12);
      if (open === 1) expect(Math.min(left, right)).toBeGreaterThan(0.58);
      if (open === 0) expect(Math.max(left, right)).toBeLessThan(0.32);
    }
  });
});
