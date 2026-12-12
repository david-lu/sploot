/**
 * soar: the buildings. Where the world has a rock or its tower (a box, in world.ts), there's a building drawn
 * (public/city/buildings.glb, baked from a pack of them by scripts/bake-city.mjs), fitted to the box's footprint,
 * and where one building isn't as tall as the box, one stood on another to the top: each storey of the stack
 * picked afresh from the buildings nearest the box's shape, turned about and tinted a little differently, so no
 * tower is one building repeated. They're ruins, broken off unevenly at the top, so each sits on the one below
 * where that one's walls still stand most of the way round (its "seat"), not on the tips of what's left; the top
 * one's seat is the box's top.
 *
 * There are a thousand or so storeys, so each building is kept three times: nearly as modelled for the ones near
 * the camera, at a third of that further off, and cut right down for the rest, each drawn as instances. A storey
 * going from one to the next is dissolved across (both drawn for a moment, each through the holes in the other),
 * and nothing past the draw distance is drawn at all.
 *
 * The buildings are also what she hits and stands on: `solids` hands each storey's walls (the near version's,
 * what she sees close to) to the physics (solid.ts), in place of the boxes.
 *
 * Without the file the boxes stay as they were.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { SolidPiece } from './solid';
import { random, type World } from './world';

/** How near (m, to its nearest side) a storey is drawn in full, and at a third; `detail` in update scales both. */
const NEAR = 900, MID = 2600;
/** How long (s) one version takes to dissolve into the next, and how far past a boundary a storey goes before it turns back (a share of the distance). */
const DISSOLVE = 0.6, SLACK = 0.08;
const PARTS = ['building', 'rebar', 'window'] as const;
const WHITE = new THREE.Color(1, 1, 1), M = new THREE.Matrix4();

interface Kind { size: THREE.Vector3; lods: THREE.InstancedMesh[][]; /** Its creases as lines (see `edges`), and their instances' matrices. */ edges?: { lines: THREE.Mesh; matrices: THREE.InstancedInterleavedBuffer } }
interface Storey {
  kind: number; matrix: THREE.Matrix4; centre: THREE.Vector3; reach: number; tint: THREE.Color;
  /** Which version it's drawn as (-1: not at all), which it's dissolving from (-1: none), and how far through (0-1). */
  lod: number; from: number; t: number;
}

export class City {
  readonly group = new THREE.Group();
  ready = false;
  private kinds: Kind[] = [];
  private storeys: Storey[] = [];
  /** Each building's walls for the physics: positions (as the file packs them) and triangles, and the matrix that unpacks them. */
  private walls: { at: THREE.BufferAttribute; index: Uint32Array; unpack: THREE.Matrix4 }[] = [];
  private clock = 1;
  /** A tally of what's near enough to cast shadows, and as which version (see update). */
  private casters = 0;
  /** The buildings' materials (their concrete's colour is the texture's, times a brightness and a tint: setTone). */
  private materials: THREE.MeshLambertMaterial[] = [];
  private tone = new THREE.Color(LIFT, LIFT, LIFT);
  /**
   * A stand-in for bevelled edges, the low-poly buildings' hard corners picked out (see `creases`): for now just a
   * line along each, on the storeys near the camera, fading out before `reach` (m). Off, none are drawn.
   */
  private edges = { on: true, reach: 300, material: edgeMaterial() };

  /** The buildings, if the file's there: fitted to the world's boxes. Says whether it was. */
  async load(url: string, world: World): Promise<boolean> {
    let scene: THREE.Group;
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (!res.ok || (res.headers.get('content-type') ?? '').startsWith('text/html')) return false;
      scene = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url)).scene;
    } catch { return false; }

    // Each building's meshes by its number and version; its materials lit as plainly as the rest of the world,
    // and able to dissolve (see `dissolving`).
    const lit = new Map<THREE.Material, THREE.Material>();
    const plain = (m: THREE.Material) => {
      if (!lit.has(m)) {
        const s = m as THREE.MeshStandardMaterial, cut = s.alphaTest > 0 || s.transparent;
        // (Lifted a little: the pack's concrete is dark, made for a lit scene with a bright sky in it.)
        const made = dissolving(new THREE.MeshLambertMaterial({ map: s.map, color: this.tone.clone(), alphaTest: cut ? 0.5 : 0, side: cut ? THREE.DoubleSide : THREE.FrontSide }));
        // (The pack has colour maps only: a relief made from each, so the concrete's cracks and pitting catch a
        // raking light.)
        // (Sharp at a slant: the walls are mostly seen edge-on in flight, where plain mipmapping blurs and crawls.)
        if (s.map) { s.map.anisotropy = 8; s.map.needsUpdate = true; }
        const bumps = s.map ? relief(s.map) : null;
        if (bumps) { made.normalMap = bumps; made.normalScale.set(RELIEF, RELIEF); }
        this.materials.push(made);
        lit.set(m, made);
      }
      return lit.get(m)!;
    };
    // (The file's positions are packed small, each mesh unpacked by its node's own matrix: kept, and put on every
    // instance of it.)
    scene.updateMatrixWorld(true);
    const found = new Map<number, Partial<Record<string, THREE.Mesh>>>();
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh, m = /^b(\d+)_([a-z]+)_lod([012])/.exec(o.name);
      if (!mesh.isMesh || !m) return;
      if (!found.has(+m[1])) found.set(+m[1], {});
      found.get(+m[1])![`${m[2]}${m[3]}`] = mesh;
    });
    const made: { size: THREE.Vector3; /** How far up it (0-1) its outer walls still stand most of the way round: where the next can sit. */ seat: number; parts: Partial<Record<string, THREE.Mesh>>; creases: Float32Array }[] = [];
    for (const parts of found.values()) {
      // (What she can hit and stand on is the near version's walls: what she sees when she's close enough to touch.)
      const body = parts.building0, walls = parts.building0;
      if (!body || !walls) continue;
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
      made.push({ size, seat: Math.min(1, Math.max(0.5, ring[Math.floor(ring.length * 0.3)])), parts, creases: creases(body) });
      this.walls.push({ at: walls.geometry.getAttribute('position') as THREE.BufferAttribute, index: Uint32Array.from(walls.geometry.getIndex()!.array), unpack: walls.matrixWorld.clone() });
    }
    if (!made.length) return false;

    // The storeys: for each box, buildings one on another from the cloud up to its top.
    const rnd = random(11), cloud = world.bottom === undefined ? 0 : world.bottom - 60;
    const counts = made.map(() => 0);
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
      const scaleOf = (fit: (typeof fits)[number]) => {
        const k = made[fit.i], sx = (fit.turned ? d : w) / k.size.x, sz = (fit.turned ? w : d) / k.size.z, sy = Math.sqrt(sx * sz);
        return { fit, sx, sz, sy, rise: k.size.y * sy * k.seat };
      };
      // (A box much lower than any building that fits its foot, such as a step on a roof or the tower's ledge, has
      // nothing: a building squashed flat into it would be a smear.)
      if (tall < Math.min(...fits.map((f) => scaleOf(f).rise)) * 0.4) continue;
      // One on another until they reach the top, then all stretched or squeezed a little to end exactly there. Each
      // sits on the one below at its seat, where that one's walls still stand most of the way round, not on the
      // tips of what's left above (it would hang in the air): the broken top of the lower is inside the upper. The
      // top one's seat is the box's top, its broken walls standing up past it; and it's the most whole of the
      // three, so they don't stand far.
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
      // (Each building its own shade of concrete, pale to dark; its storeys a little either side of that.)
      const shade = 0.62 + rnd() * 0.62;
      let y = y0;
      stack.forEach((s, level) => {
        const k = made[s.fit.i], sy = s.sy * stretch;
        // (Turned to fit, and half the time right about; a shade lighter or darker, warmer or cooler; and every
        // other one a touch narrower, so walls that share a face where two overlap don't flicker.)
        q.setFromAxisAngle(up, (s.fit.turned ? Math.PI / 2 : 0) + (rnd() < 0.5 ? Math.PI : 0));
        const inset = level % 2 ? 0.985 : 1;
        const matrix = new THREE.Matrix4().compose(new THREE.Vector3(cx, y, cz), q, new THREE.Vector3(s.sx * inset, sy, s.sz * inset));
        const h = k.size.y * sy, light = shade * (0.9 + rnd() * 0.2);
        this.storeys.push({ kind: s.fit.i, matrix, centre: new THREE.Vector3(cx, y + h / 2, cz), reach: Math.hypot(w, h, d) / 2, tint: new THREE.Color(light * (0.97 + rnd() * 0.06), light, light * (0.97 + rnd() * 0.06)), lod: -1, from: -1, t: 1 });
        counts[s.fit.i]++;
        y += h * k.seat;
      });
    }

    made.forEach((k, i) => {
      const set = (lod: number) => PARTS.flatMap((p) => {
        const mesh = k.parts[`${p}${lod}`] ?? k.parts[`${p}${lod - 1}`];
        if (!mesh || !counts[i]) return [];
        // (Twice over: one dissolving into another is in both for a moment.)
        const room = counts[i] * 2;
        const inst = new THREE.InstancedMesh(mesh.geometry.clone(), plain(mesh.material as THREE.Material), room);
        inst.userData.unpack = mesh.matrixWorld.clone();
        // (Its tints from the start: a colour first given after it's been drawn isn't taken up.)
        for (let j = 0; j < room; j++) inst.setColorAt(j, WHITE);
        inst.geometry.setAttribute('fade', new THREE.InstancedBufferAttribute(new Float32Array(room).fill(1), 1).setUsage(THREE.DynamicDrawUsage));
        inst.count = 0;
        inst.frustumCulled = false;
        // (Where the sun's shadows are on, the buildings cast them and take them.)
        inst.castShadow = inst.receiveShadow = true;
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.group.add(inst);
        return [inst];
      });
      // (Its creases: one set of lines, an instance per storey near enough to have them. Each instance's matrix is
      // four columns of an interleaved buffer, the lines already unpacked.)
      let edges: Kind['edges'];
      if (counts[i] && k.creases.length) {
        const geo = ribbons(k.creases);
        const matrices = new THREE.InstancedInterleavedBuffer(new Float32Array(counts[i] * 16), 16).setUsage(THREE.DynamicDrawUsage);
        for (let c = 0; c < 4; c++) geo.setAttribute(`m${c}`, new THREE.InterleavedBufferAttribute(matrices, 4, c * 4));
        geo.instanceCount = 0;
        const lines = new THREE.Mesh(geo, this.edges.material);
        lines.frustumCulled = false;
        lines.visible = this.edges.on;
        this.group.add(lines);
        edges = { lines, matrices };
      }
      this.kinds.push({ size: k.size, lods: [set(0), set(1), set(2)], edges });
    });
    this.ready = true;
    return true;
  }

  /** How bright the buildings are drawn (1: as their textures are; the pack's are dark) and the colour they're tinted. */
  setTone(brightness: number, tint: THREE.ColorRepresentation = 0xffffff) {
    this.tone.set(tint).multiplyScalar(brightness);
    for (const m of this.materials) m.color.copy(this.tone);
  }

  /** The edge lines' colour, as a scene value (main.ts gives the one that comes out bright red on the screen). */
  setEdgeColour(c: THREE.Color) { this.edges.material.uniforms.colour.value.copy(c); }

  /** The edge lines (see `edges`): on or off, and how far from the camera (m) they're drawn. */
  setEdges(on: boolean, reach: number) {
    this.edges.on = on;
    this.edges.reach = reach;
    this.edges.material.uniforms.reach.value = reach;
    for (const k of this.kinds) if (k.edges) k.edges.lines.visible = on;
  }

  /** How wide the edge lines are drawn (device pixels; main.ts keeps it at about two page pixels). */
  setEdgeWidth(pixels: number, bufferWidth: number, bufferHeight: number) {
    const u = this.edges.material.uniforms;
    u.width.value = pixels;
    u.resolution.value.set(bufferWidth, bufferHeight);
  }

  /** Every storey's walls, for the physics: where it is and how far it reaches, and its triangles when asked for. */
  solids(): SolidPiece[] {
    return this.storeys.map((s) => ({
      centre: [s.centre.x, s.centre.y, s.centre.z], reach: s.reach,
      mesh: () => {
        const w = this.walls[s.kind], m = M.multiplyMatrices(s.matrix, w.unpack).clone(), v = new THREE.Vector3();
        const vertices = new Float32Array(w.at.count * 3);
        for (let i = 0; i < w.at.count; i++) { v.fromBufferAttribute(w.at, i).applyMatrix4(m); vertices[i * 3] = v.x; vertices[i * 3 + 1] = v.y; vertices[i * 3 + 2] = v.z; }
        return { vertices, indices: w.index };
      },
    }));
  }

  /**
   * Which version each storey's drawn as by how far it is (none at all past `far`, m; `detail` scales how far the
   * better ones reach), one dissolving into the next where that's changed.
   */
  update(eye: THREE.Vector3, far: number, dt: number, detail = 1, camera?: THREE.Camera, shadowReach = Infinity): boolean {
    if (!this.ready) return false;
    // What the camera can't see isn't drawn at all: most of the city, most of the time. But for what's near enough to
    // throw its shadow into the picture (within the shadows' reach of the eye), which is drawn wherever it is; and
    // only the versions that near cast shadows, so the sun's shadow map isn't filled with the far city each time.
    if (camera) FRUSTUM.setFromProjectionMatrix(VIEW.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const casts = shadowReach * 1.5 + 100;
    let casters = 0;
    const look = (this.clock += dt) >= 0.2;
    if (look) this.clock = 0;
    const n = this.kinds.map(() => [0, 0, 0]), lined = this.kinds.map(() => 0);
    // (Edges only on what's drawn in full, and no further than that.)
    const edgeReach = this.edges.on ? Math.min(this.edges.reach, NEAR * detail) : -Infinity;
    const put = (s: Storey, lod: number, fade: number) => {
      const at = n[s.kind][lod]++;
      for (const mesh of this.kinds[s.kind].lods[lod]) {
        mesh.setMatrixAt(at, M.multiplyMatrices(s.matrix, mesh.userData.unpack as THREE.Matrix4));
        mesh.setColorAt(at, s.tint);
        (mesh.geometry.getAttribute('fade') as THREE.InstancedBufferAttribute).setX(at, fade);
      }
    };
    for (const s of this.storeys) {
      if (look && s.t >= 1) {
        const d = s.centre.distanceTo(eye) - s.reach;
        // (A little past a boundary before it changes, and as far back before it changes again.)
        const edge = (at: number, inside: boolean) => at * (inside ? 1 + SLACK : 1 - SLACK);
        const want = d > edge(far, s.lod >= 0) ? -1 : d < edge(NEAR * detail, s.lod === 0) ? 0 : d < edge(MID * detail, s.lod >= 0 && s.lod <= 1) ? 1 : 2;
        // (Into sight or out of it at the draw distance, the haze has it: no dissolve.)
        if (want !== s.lod) { s.from = want < 0 || s.lod < 0 ? -1 : s.lod; s.lod = want; s.t = s.from < 0 ? 1 : 0; }
      }
      if (s.lod < 0) continue;
      const d = s.centre.distanceTo(eye) - s.reach;
      const seen = !camera || FRUSTUM.intersectsSphere(BALL.set(s.centre, s.reach * 1.1 + 20));
      if (d < casts) casters = (casters * 31 + (s.lod + 1) * 7 + (s.t < 1 ? s.from + 2 : 0) + s.centre.x) | 0;
      else if (!seen) { if (s.t < 1) s.t = Math.min(1, s.t + dt / DISSOLVE); continue; }
      const edges = this.kinds[s.kind].edges;
      if (edges && seen && d < edgeReach) s.matrix.toArray(edges.matrices.array as Float32Array, lined[s.kind]++ * 16);
      if (s.t < 1) {
        s.t = Math.min(1, s.t + dt / DISSOLVE);
        // (The new one through the holes in the old: `fade` positive keeps that share of its dots, negative all but.)
        put(s, s.lod, Math.max(s.t, 1e-3));
        if (s.t < 1) put(s, s.from, -Math.max(s.t, 1e-3));
      } else put(s, s.lod, 1);
    }
    this.kinds.forEach((k, i) => {
      if (!k.edges) return;
      (k.edges.lines.geometry as THREE.InstancedBufferGeometry).instanceCount = lined[i];
      if (lined[i]) k.edges.matrices.addUpdateRange(0, lined[i] * 16);
      k.edges.matrices.needsUpdate = true;
    });
    this.kinds.forEach((k, i) => k.lods.forEach((list, lod) => {
      for (const mesh of list) {
        mesh.count = n[i][lod];
        // (The near version always casts; a further one only where the shadows reach as far as it starts.)
        mesh.castShadow = lod === 0 || shadowReach > (lod === 1 ? NEAR : MID) * detail * (1 - SLACK);
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        (mesh.geometry.getAttribute('fade') as THREE.InstancedBufferAttribute).needsUpdate = true;
      }
    }));
    // (Whether what casts shadows has changed since last time: the sun's shadow map need only be made again then.)
    const changed = casters !== this.casters;
    this.casters = casters;
    return changed;
  }
}
const FRUSTUM = new THREE.Frustum(), VIEW = new THREE.Matrix4(), BALL = new THREE.Sphere();

/** How much brighter than its texture a building's drawn. */
const LIFT = 1.7;
/** How rich the buildings' colours are drawn (1: as their textures are; the pack's moss and rust are strong). */
export const SATURATION = { value: 0.35 };

/** How strongly the relief made from the concrete's colours tilts its surface. */
const RELIEF = 0.5;
const reliefs = new Map<THREE.Texture, THREE.Texture | null>();
/**
 * A normal map made from a colour map (its darks read as hollows, the usual trick when there's no height map): the
 * gradient of its brightness, wrapped as the map tiles, laid on exactly as the map is (its repeat, offset and flip).
 */
function relief(map: THREE.Texture): THREE.Texture | null {
  if (reliefs.has(map)) return reliefs.get(map)!;
  const img = map.image as (CanvasImageSource & { width: number; height: number }) | undefined;
  let made: THREE.Texture | null = null;
  if (img && img.width > 0 && typeof document !== 'undefined') {
    const w = Math.min(img.width, 1024), h = Math.max(1, Math.round(img.height * w / img.width));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) L[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
    const at = (x: number, y: number) => L[((y + h) % h) * w + ((x + w) % w)];
    const out = g.createImageData(w, h), o = out.data, k = 3 * (w / 512);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      // (Sobel.)
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      // (glTF: v runs down the image, as y does here.)
      let nx = -dx * k / 4, ny = -dy * k / 4, nz = 1;
      const len = Math.hypot(nx, ny, nz); nx /= len; ny /= len; nz /= len;
      const i = (y * w + x) * 4;
      o[i] = (nx * 0.5 + 0.5) * 255; o[i + 1] = (ny * 0.5 + 0.5) * 255; o[i + 2] = (nz * 0.5 + 0.5) * 255; o[i + 3] = 255;
    }
    g.putImageData(out, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.NoColorSpace;
    t.flipY = map.flipY;
    t.wrapS = map.wrapS; t.wrapT = map.wrapT;
    t.repeat.copy(map.repeat); t.offset.copy(map.offset); t.center.copy(map.center); t.rotation = map.rotation;
    t.channel = map.channel;
    t.anisotropy = map.anisotropy;
    t.needsUpdate = true;
    made = t;
  }
  reliefs.set(map, made);
  return made;
}

/**
 * A building's material: its colours drawn as rich as SATURATION says, and able to be dissolved, an instance at a time: by its `fade` (1: all there), a share of its dots on
 * the screen are left out, in a pattern too fine to see as one. Positive, that share of them is kept; negative,
 * the others are: so one version at `t` and another at `-t` fill each other's holes exactly.
 */
function dissolving<T extends THREE.Material>(m: T): T {
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute float fade;\nvarying float vFade;\nvoid main() {\n\tvFade = fade;');
    shader.uniforms.saturation = SATURATION;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.rgb = max(mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, saturation), 0.0);')
      .replace('void main() {', 'uniform float saturation;\nvoid main() {')
      .replace('void main() {', 'varying float vFade;\nvoid main() {\n\tif (vFade < 1.0) {\n\t\tfloat dot_ = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\n\t\tif (vFade >= 0.0 ? dot_ >= vFade : dot_ < -vFade) discard;\n\t}');
  };
  return m;
}

/** How sharp a corner (degrees between its two faces' facings) has to be for its edge to be drawn. */
const CREASE = 30;

/**
 * A building's hard edges, as line segments (pairs of points, unpacked to metres as modelled): every edge where its
 * two faces meet at more than CREASE, and every edge with a face on one side only (the broken tops, the holes' rims).
 * It's how CAD views and LDraw draw a model's edges (three.js's EdgesGeometry), done once as it loads. They stand in
 * for bevels: in life no corner is knife-sharp, and the round of it catches the light; a low-poly model has none.
 */
function creases(mesh: THREE.Mesh): Float32Array {
  // (Unpacked first: the file's positions are packed by a matrix that isn't the same each way, which would bend the
  // angles between faces.)
  const at = mesh.geometry.getAttribute('position'), v = new THREE.Vector3(), out = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) v.fromBufferAttribute(at, i).applyMatrix4(mesh.matrixWorld).toArray(out, i * 3);
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(out, 3));
  const index = mesh.geometry.getIndex();
  if (index) g.setIndex(Array.from(index.array));
  const edges = new THREE.EdgesGeometry(g, CREASE);
  const lines = edges.getAttribute('position').array as Float32Array;
  g.dispose(); edges.dispose();
  return lines;
}

/**
 * Each segment as a ribbon of two triangles (four corners, each knowing both ends of its segment, which end it's at
 * and which side), so the shader can widen it across the screen: WebGL's own lines are one device pixel wide, half a
 * page pixel on a sharp screen. As three.js's fat lines (LineSegments2) do it, but instanced per storey.
 */
function ribbons(segments: Float32Array): THREE.InstancedBufferGeometry {
  const n = segments.length / 6, a = new Float32Array(n * 12), b = new Float32Array(n * 12), corner = new Float32Array(n * 8), index = new Uint32Array(n * 6);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 4; c++) {
      for (let k = 0; k < 3; k++) { a[(i * 4 + c) * 3 + k] = segments[i * 6 + k]; b[(i * 4 + c) * 3 + k] = segments[i * 6 + 3 + k]; }
      corner[(i * 4 + c) * 2] = c >> 1; corner[(i * 4 + c) * 2 + 1] = c & 1 ? 1 : -1;
    }
    index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
  }
  const geo = new THREE.InstancedBufferGeometry();
  // ('position' is the start too, so three.js has one to count by.)
  geo.setAttribute('position', new THREE.BufferAttribute(a, 3));
  geo.setAttribute('b', new THREE.BufferAttribute(b, 3));
  geo.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

/**
 * The edge lines' material: for now plain bright red, unlit (`setEdgeColour` is given the scene value that the tone
 * curve turns into it), so they're easy to see, about two page pixels wide (`setEdgeWidth`); fading out over the
 * last third of `reach` from the camera so they don't pop. Each end is drawn a little toward the camera, so the faces
 * it lies on don't hide it (the further off, the more, as the depth buffer coarsens), and an end behind the camera is
 * brought forward along its segment to just in front of it.
 */
function edgeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { reach: { value: 300 }, colour: { value: new THREE.Color(1, 0, 0) }, width: { value: 3 }, resolution: { value: new THREE.Vector2(1, 1) } },
    vertexShader: /* glsl */ `
      attribute vec4 m0, m1, m2, m3;
      attribute vec3 b;
      attribute vec2 corner;
      uniform float reach, width;
      uniform vec2 resolution;
      varying float vFade;
      vec4 pulled(vec4 v) {
        float far = length(v.xyz);
        v.xyz -= v.xyz / max(far, 1e-3) * (0.04 + far * 0.0015);
        return v;
      }
      void main() {
        mat4 mv = modelViewMatrix * mat4(m0, m1, m2, m3);
        vec4 va = mv * vec4(position, 1.0), vb = mv * vec4(b, 1.0);
        // (Clipped to just in front of the camera: an end behind it would throw the ribbon across the screen.)
        float near = -0.05;
        if (va.z > near && vb.z > near) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vFade = 0.0; return; }
        if (va.z > near) va = mix(va, vb, (va.z - near) / (va.z - vb.z));
        if (vb.z > near) vb = mix(vb, va, (vb.z - near) / (vb.z - va.z));
        vec4 me = corner.x < 0.5 ? va : vb;
        vFade = 1.0 - smoothstep(reach * 0.66, reach, length(me.xyz));
        vec4 ca = projectionMatrix * pulled(va), cb = projectionMatrix * pulled(vb);
        vec2 sa = ca.xy / ca.w * resolution, sb = cb.xy / cb.w * resolution;
        vec2 dir = sb - sa;
        dir = length(dir) < 1e-4 ? vec2(1.0, 0.0) : normalize(dir);
        vec2 across = vec2(-dir.y, dir.x) * corner.y * width / resolution;
        vec4 c = corner.x < 0.5 ? ca : cb;
        c.xy += across * c.w;
        gl_Position = c;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 colour;
      varying float vFade;
      void main() {
        if (vFade <= 0.0) discard;
        gl_FragColor = vec4(colour, vFade);
      }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
}
