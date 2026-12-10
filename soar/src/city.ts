/**
 * soar: the buildings. The world's rocks and its tower are plain boxes to the physics; drawn, each is a building
 * (public/city/buildings.glb, baked from a pack of them by scripts/bake-city.mjs), fitted to its box's footprint,
 * and where one building isn't as tall as the box, one stood on another to the top: each storey of the stack
 * picked afresh from the buildings nearest the box's shape, turned about and tinted a little differently, so no
 * tower is one building repeated. They're ruins, broken off unevenly at the top, so each sits on the one below
 * where that one's walls still stand most of the way round (its "seat"), not on the tips of what's left. A flat
 * roof slab caps each at the box's top (what she and the gunners stand on), the top building's seat under it.
 *
 * There are a thousand or so storeys, so each building is kept twice: nearly as modelled for the ones near the
 * camera, and cut right down for the rest, each drawn as instances. Which is which is sorted out a few times a
 * second, and nothing past the draw distance is drawn at all.
 *
 * Without the file the boxes stay as they were.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { random, type World } from './world';

/** How near (m, to its nearest side) a storey is drawn in full, and how often (s) that's looked at again. */
const NEAR = 450, EVERY = 0.2;
/** How thick (m) the roof slab is. */
const SLAB = 1.2;
/** How much brighter than its texture a building's drawn. */
const LIFT = 1.7;
const PARTS = ['building', 'rebar', 'window'] as const;
const WHITE = new THREE.Color(1, 1, 1), M = new THREE.Matrix4();

interface Kind { size: THREE.Vector3; near: THREE.InstancedMesh[]; far: THREE.InstancedMesh[] }
interface Storey { kind: number; matrix: THREE.Matrix4; centre: THREE.Vector3; reach: number; tint: THREE.Color }

export class City {
  readonly group = new THREE.Group();
  ready = false;
  private kinds: Kind[] = [];
  private storeys: Storey[] = [];
  private clock = EVERY;

  /** The buildings, if the file's there: fitted to the world's boxes. Says whether it was. */
  async load(url: string, world: World): Promise<boolean> {
    let scene: THREE.Group;
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (!res.ok || (res.headers.get('content-type') ?? '').startsWith('text/html')) return false;
      scene = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url)).scene;
    } catch { return false; }

    // Each building's meshes, near and far, by its number; its materials lit as plainly as the rest of the world.
    const lit = new Map<THREE.Material, THREE.Material>();
    const plain = (m: THREE.Material) => {
      if (!lit.has(m)) {
        const s = m as THREE.MeshStandardMaterial, cut = s.alphaTest > 0 || s.transparent;
        // (Lifted a little: the pack's concrete is dark, made for a lit scene with a bright sky in it.)
        lit.set(m, new THREE.MeshLambertMaterial({ map: s.map, color: new THREE.Color(LIFT, LIFT, LIFT), alphaTest: cut ? 0.5 : 0, side: cut ? THREE.DoubleSide : THREE.FrontSide }));
      }
      return lit.get(m)!;
    };
    // (The file's positions are packed small, each mesh unpacked by its node's own matrix: kept, and put on every
    // instance of it.)
    scene.updateMatrixWorld(true);
    const found = new Map<number, Partial<Record<string, THREE.Mesh>>>();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh, m = /^b(\d+)_([a-z]+)_lod([01])/.exec(o.name);
      if (!mesh.isMesh || !m) return;
      if (!found.has(+m[1])) found.set(+m[1], {});
      found.get(+m[1])![`${m[2]}${m[3]}`] = mesh;
    });
    const made: { size: THREE.Vector3; /** How far up it (0-1) its outer walls still stand most of the way round: where the next can sit. */ seat: number; parts: Partial<Record<string, THREE.Mesh>> }[] = [];
    for (const parts of found.values()) {
      const body = parts.building0;
      if (!body) continue;
      body.geometry.computeBoundingBox();
      const box = body.geometry.boundingBox!.clone().applyMatrix4(body.matrixWorld), size = box.getSize(new THREE.Vector3());
      // These are ruins, their tops broken off unevenly. How high the outer walls still stand: the highest point in
      // each cell round the edge of the foot (an 8 by 8 grid over it), and the height seven in ten of them reach.
      const N = 8, tops = new Float32Array(N * N), at = body.geometry.getAttribute('position'), v = new THREE.Vector3();
      for (let j = 0; j < at.count; j++) {
        v.fromBufferAttribute(at, j).applyMatrix4(body.matrixWorld);
        const cx = Math.min(N - 1, Math.floor(((v.x - box.min.x) / size.x) * N)), cz = Math.min(N - 1, Math.floor(((v.z - box.min.z) / size.z) * N));
        tops[cz * N + cx] = Math.max(tops[cz * N + cx], (v.y - box.min.y) / size.y);
      }
      const ring = [...tops].filter((_, c) => c % N === 0 || c % N === N - 1 || c < N || c >= N * (N - 1)).sort((a, c) => a - c);
      made.push({ size, seat: Math.min(1, Math.max(0.5, ring[Math.floor(ring.length * 0.3)])), parts });
    }
    if (!made.length) return false;

    // The storeys: for each box, buildings one on another from the cloud up to its top.
    const rnd = random(11), cloud = world.bottom === undefined ? 0 : world.bottom - 60;
    const counts = made.map(() => 0), slabs: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (const b of world.blocks) {
      if (b.kind === 'platform') continue;
      const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], y0 = Math.max(b.min[1], cloud), tall = b.max[1] - y0;
      if (tall <= 0) continue;
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      // (The buildings whose foot is nearest the box's shape, one way round or the other: any of the best three.)
      const fits = made.map((k, i) => {
        const straight = Math.abs(Math.log((w / d) / (k.size.x / k.size.z))), turned = Math.abs(Math.log((w / d) / (k.size.z / k.size.x)));
        return { i, turned: turned < straight, off: Math.min(straight, turned) };
      }).sort((a, c) => a.off - c.off).slice(0, 3);
      // (A box much lower than any building that fits its foot, such as a step on a roof or the tower's ledge, is
      // plain concrete: a building squashed flat into it would be a smear.)
      const least = Math.min(...fits.map((f) => made[f.i].seat * made[f.i].size.y * Math.sqrt(((f.turned ? d : w) / made[f.i].size.x) * ((f.turned ? w : d) / made[f.i].size.z))));
      if (tall < least * 0.4) { slabs.push(new THREE.Matrix4().makeScale(w, tall, d).setPosition(cx, y0 + tall / 2, cz)); continue; }
      // One on another until they reach the top, then all stretched or squeezed a little to end exactly there. Each
      // sits on the one below at its seat, where that one's walls still stand most of the way round, not on the
      // tips of what's left above (it would hang in the air): the broken top of the lower is inside the upper. The
      // top one's seat is the box's top, under the roof slab, its broken walls standing up past it; and it's the
      // most whole of the three, so they don't stand far.
      const scaleOf = (fit: (typeof fits)[number]) => {
        const k = made[fit.i], sx = (fit.turned ? d : w) / k.size.x, sz = (fit.turned ? w : d) / k.size.z, sy = Math.sqrt(sx * sz);
        return { fit, sx, sz, sy, rise: k.size.y * sy * k.seat };
      };
      const top = scaleOf(fits.reduce((a, c) => (made[c.i].seat > made[a.i].seat ? c : a)));
      const stack: ReturnType<typeof scaleOf>[] = [];
      let sum = top.rise;
      while (sum < tall * 0.999) {
        const s = scaleOf(fits[Math.floor(rnd() * fits.length)]);
        // (The last isn't begun for a sliver: the rest take it up between them.)
        if (tall - sum < s.rise * 0.45) break;
        stack.push(s);
        sum += s.rise;
      }
      stack.push(top);
      const stretch = tall / sum;
      let y = y0;
      stack.forEach((s, level) => {
        const k = made[s.fit.i], sy = s.sy * stretch;
        // (Turned to fit, and half the time right about; a shade lighter or darker, warmer or cooler; and every
        // other one a touch narrower, so walls that share a face where two overlap don't flicker.)
        q.setFromAxisAngle(up, (s.fit.turned ? Math.PI / 2 : 0) + (rnd() < 0.5 ? Math.PI : 0));
        const inset = level % 2 ? 0.985 : 1;
        const matrix = new THREE.Matrix4().compose(new THREE.Vector3(cx, y, cz), q, new THREE.Vector3(s.sx * inset, sy, s.sz * inset));
        const h = k.size.y * sy, light = 0.82 + rnd() * 0.3;
        this.storeys.push({ kind: s.fit.i, matrix, centre: new THREE.Vector3(cx, y + h / 2, cz), reach: Math.hypot(w, h, d) / 2, tint: new THREE.Color(light * (0.97 + rnd() * 0.06), light, light * (0.97 + rnd() * 0.06)) });
        counts[s.fit.i]++;
        y += h * k.seat;
      });
      slabs.push(new THREE.Matrix4().makeScale(w, SLAB, d).setPosition(cx, b.max[1] - SLAB / 2, cz));
    }

    made.forEach((k, i) => {
      const set = (lod: 0 | 1) => PARTS.flatMap((p) => {
        const mesh = k.parts[`${p}${lod}`];
        if (!mesh || !counts[i]) return [];
        const inst = new THREE.InstancedMesh(mesh.geometry, plain(mesh.material as THREE.Material), counts[i]);
        inst.userData.unpack = mesh.matrixWorld.clone();
        // (Its tints from the start: a colour first given after it's been drawn isn't taken up.)
        for (let j = 0; j < counts[i]; j++) inst.setColorAt(j, WHITE);
        inst.count = 0;
        inst.frustumCulled = false;
        // (Where the sun's shadows are on, the buildings cast them and take them.)
        inst.castShadow = inst.receiveShadow = true;
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.group.add(inst);
        return [inst];
      });
      this.kinds.push({ size: k.size, near: set(0), far: set(1) });
    });
    const roof = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0x8d8a83, emissive: 0x1c1b19 }), slabs.length);
    slabs.forEach((m, i) => roof.setMatrixAt(i, m));
    roof.frustumCulled = false;
    roof.castShadow = roof.receiveShadow = true;
    this.group.add(roof);
    this.ready = true;
    return true;
  }

  /** Which storeys are drawn in full (the near ones), which cut down, and which not at all (past `far`, m). */
  update(eye: THREE.Vector3, far: number, dt: number) {
    if (!this.ready || (this.clock += dt) < EVERY) return;
    this.clock = 0;
    const n = this.kinds.map(() => [0, 0]);
    for (const s of this.storeys) {
      const d = s.centre.distanceTo(eye) - s.reach;
      if (d > far) continue;
      const k = this.kinds[s.kind], lod = d < NEAR ? 0 : 1, at = n[s.kind][lod]++;
      for (const mesh of lod ? k.far : k.near) { mesh.setMatrixAt(at, M.multiplyMatrices(s.matrix, mesh.userData.unpack as THREE.Matrix4)); mesh.setColorAt(at, s.tint); }
    }
    this.kinds.forEach((k, i) => {
      for (const [list, count] of [[k.near, n[i][0]], [k.far, n[i][1]]] as const) for (const mesh of list) {
        mesh.count = count;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    });
  }
}
