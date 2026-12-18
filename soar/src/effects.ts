/**
 * Things that flare up and are gone: sparks and a flash where a bolt hits,
 * a missile's exhaust and the smoke it leaves behind it, and a missile
 * going off (a flash, a fireball, sparks thrown out and falling, and smoke
 * that hangs and drifts up).
 *
 * As games draw them: camera-facing quads, many to a draw. Two lots: what
 * glows (added to the picture, bright enough to bloom: flame, flash,
 * sparks), and smoke (laid over it, soft). A spark is a quad stretched
 * along the way it's going, so it reads as a streak.
 */
import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { random, type Vec3 } from './world';

type RGB = [number, number, number];
interface Particle {
  p: Vec3; v: Vec3; age: number; life: number;
  /** Size (m, radius) at birth and at death; colour at birth and death; opacity at birth and death. */
  s0: number; s1: number; c0: RGB; c1: RGB; a0: number; a1: number;
  /** Drag (1/s), and what pulls it (m/s², up +: gravity for sparks, a rise for smoke). */
  drag: number; lift: number;
  /** Streaked along its velocity (seconds of it, so a faster spark is a longer streak); 0: round. */
  streak: number;
  /** (Its own random number: which part of the noise its edge is broken by, and how that's turned.) */
  seed?: number;
}

const MAX = 2400;

// Bake three scales of smooth value noise once. The grid wraps in both
// directions so a puff can sample any rotated patch without a seam.
function billowTexture() {
  const size = 256, rng = random(927);
  const data = new Uint8Array(size * size);
  const { lerp, smoothstep } = THREE.MathUtils;
  for (const [cells, weight] of [[16, 0.55], [34, 0.3], [69, 0.15]]) {
    const grid = Float32Array.from({ length: cells * cells }, rng);
    for (let y = 0; y < size; y++) {
      const v = y * cells / size, j = Math.floor(v), fy = smoothstep(v - j, 0, 1);
      const a = j * cells, b = ((j + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const u = x * cells / size, i = Math.floor(u), fx = smoothstep(u - i, 0, 1);
        const k = (i + 1) % cells;
        const n = lerp(lerp(grid[a + i], grid[a + k], fx), lerp(grid[b + i], grid[b + k], fx), fy);
        data[y * size + x] += Math.round(255 * weight * n);
      }
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
const billows = billowTexture();

class Batch {
  readonly mesh: THREE.Mesh;
  readonly parts: Particle[] = [];
  private offset: THREE.InstancedBufferAttribute;
  private colour: THREE.InstancedBufferAttribute;
  private stretch: THREE.InstancedBufferAttribute;
  private seeds: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;

  constructor(private readonly additive: boolean) {
    const geo = (this.geo = new THREE.InstancedBufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.offset = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); // xyz, size
    this.colour = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); // rgb, opacity
    this.stretch = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.seeds = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    for (const a of [this.offset, this.colour, this.stretch, this.seeds]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aSeed', this.seeds);
    geo.setAttribute('aOffset', this.offset);
    geo.setAttribute('aColour', this.colour);
    geo.setAttribute('aStretch', this.stretch);
    geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uUnit: { value: 1 }, tBillows: { value: billows } },
      transparent: true, depthWrite: false, depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      defines: additive ? { GLOW: '' } : {},
      vertexShader: /* glsl */ `
        attribute vec4 aOffset;
        attribute vec4 aColour;
        attribute vec3 aStretch;
        attribute float aSeed;
        varying vec2 vBillows;
        varying vec2 vAt;
        varying vec4 vColour;
        varying float vLong;
        varying vec3 vWorld;
        void main() {
          vec3 centre = aOffset.xyz;
          float size = aOffset.w;
          vec3 toCam = normalize(cameraPosition - centre);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          float sl = length(aStretch);
          vec3 w;
          vLong = 0.0;
          if (sl > 1e-4) {
            // (A streak: its length along the way it's going, as seen, and its width across.)
            vec3 axis = aStretch / sl;
            vec3 side = cross(axis, toCam);
            float s2 = length(side);
            side = s2 > 1e-4 ? side / s2 : right;
            float reach = sl * 0.5 * s2 + size;
            w = centre - aStretch * 0.5 + axis * position.y * reach + side * position.x * size;
            vLong = reach / size;
          } else {
            w = centre + (right * position.x + up * position.y) * size;
          }
          vAt = position.xy;
          vColour = aColour;
          float a = aSeed * 6.2832;
          vBillows = mat2(cos(a), -sin(a), sin(a), cos(a)) * position.xy * 0.1 + aSeed * vec2(2.31, 3.73);
          vWorld = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vAt;
        varying vec4 vColour;
        varying float vLong;
        varying vec2 vBillows;
        uniform sampler2D tBillows;
        varying vec3 vWorld;
        uniform float uUnit;
        #ifdef AFTER_CLOUDS
          #include <logdepthbuf_pars_fragment>
          ${CLOUD_VISIBILITY_GLSL}
          uniform vec2 uRes;
        #endif
        void main() {
          // (A streak's ends rounded: the distance along it measured from where its round ends start.)
          vec2 q = vAt;
          if (vLong > 1.0) q.y = max(abs(q.y) * vLong - (vLong - 1.0), 0.0);
          float r = length(q);
          float n = vLong > 1.0 ? 0.5 : texture2D(tBillows, vBillows).r;
          if (r > 1.0) discard;
          r += (n - 0.5) * 0.55;
          if (r >= 1.0) discard;
          // (Drawn after the clouds, as the bolts are: behind the world, nothing; behind a cloud, what it lets through.)
          float seen = 1.0;
          #ifdef AFTER_CLOUDS
            vec2 suv = gl_FragCoord.xy / uRes;
            float here = length(vWorld - cameraPosition);
            // Fade across the last half metre in front of a surface.
            seen = smoothstep(0.0, 0.5, sceneDistance(suv) - here);
            if (seen <= 0.0) discard;
            seen *= throughCloud(suv, here, 10.0);
          #endif
          #ifdef GLOW
            float k = (exp(-r * r * 3.0) + 0.5 * smoothstep(0.35, 0.0, r)) * smoothstep(1.0, 0.7, r);
            gl_FragColor = vec4(vColour.rgb * uUnit * k * vColour.a * (0.75 + 0.5 * n) * seen, 1.0);
          #else
            // (Soft all round, denser in the middle; lit from above, a little: its top lighter, its underside darker.)
            float k = smoothstep(1.0, 0.2, r);
            vec3 c = vColour.rgb * uUnit * (0.82 + 0.3 * vAt.y + 0.25 * (n - 0.5));
            gl_FragColor = vec4(c, k * vColour.a * seen);
          #endif
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    // (Smoke after the glow: over the bright core of a fireball, not under it.)
    this.mesh.renderOrder = additive ? 10 : 11;
  }

  add(p: Particle) { if (this.parts.length < MAX) { p.seed ??= Math.random(); this.parts.push(p); } }

  step(dt: number, eye: THREE.Vector3) {
    const P = this.parts;
    for (let i = P.length - 1; i >= 0; i--) {
      const q = P[i];
      q.age += dt;
      if (q.age >= q.life) { P[i] = P[P.length - 1]; P.pop(); continue; }
      const k = Math.exp(-q.drag * dt);
      q.v[0] *= k; q.v[1] = q.v[1] * k + q.lift * dt; q.v[2] *= k;
      q.p[0] += q.v[0] * dt; q.p[1] += q.v[1] * dt; q.p[2] += q.v[2] * dt;
    }
    // (Back to front, so smoke over smoke lies right; the glow's added, so its order doesn't matter.)
    if (!this.additive && P.length > 1) {
      P.sort((a, b) => dist2(b.p, eye) - dist2(a.p, eye));
    }
    const o = this.offset.array as Float32Array, c = this.colour.array as Float32Array, s = this.stretch.array as Float32Array, sd = this.seeds.array as Float32Array;
    for (let i = 0; i < P.length; i++) {
      const q = P[i], t = q.age / q.life, e = 1 - (1 - t) * (1 - t);
      o[i * 4] = q.p[0]; o[i * 4 + 1] = q.p[1]; o[i * 4 + 2] = q.p[2]; o[i * 4 + 3] = q.s0 + (q.s1 - q.s0) * e;
      for (let j = 0; j < 3; j++) c[i * 4 + j] = q.c0[j] + (q.c1[j] - q.c0[j]) * t;
      // (Fading in over its first tenth, so nothing pops.)
      c[i * 4 + 3] = (q.a0 + (q.a1 - q.a0) * t) * Math.min(1, t * 10 + (q.life < 0.2 ? 1 : 0));
      for (let j = 0; j < 3; j++) s[i * 3 + j] = q.v[j] * q.streak;
      sd[i] = q.seed ?? 0;
    }
    this.geo.instanceCount = P.length;
    this.mesh.visible = P.length > 0;
    if (P.length) for (const a of [this.offset, this.colour, this.stretch, this.seeds]) uploadPrefix(a, P.length * a.itemSize);
  }
}

const dist2 = (a: Vec3, b: THREE.Vector3) => (a[0] - b.x) ** 2 + (a[1] - b.y) ** 2 + (a[2] - b.z) ** 2;
const rnd = (a: number, b: number) => a + (b - a) * Math.random();
/** A random direction, within `spread` (0: straight along `dir`, 1: anywhere) of `dir`. */
function around(dir: Vec3, spread: number): Vec3 {
  let x = 0, y = 0, z = 0, l = 0;
  do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = Math.hypot(x, y, z); } while (l > 1 || l < 1e-3);
  x = dir[0] + (x / l) * spread * 2; y = dir[1] + (y / l) * spread * 2; z = dir[2] + (z / l) * spread * 2;
  l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
const scaled = (d: Vec3, k: number): Vec3 => [d[0] * k, d[1] * k, d[2] * k];

export class Effects {
  readonly group = new THREE.Group();
  private glow = new Batch(true);
  private smoke = new Batch(false);
  /** How far each missile's gone since its last puff of smoke (m), and where it was. */
  private trails = new WeakMap<object, { since: number; last: Vec3 }>();

  constructor() { this.group.add(this.glow.mesh, this.smoke.mesh); }

  reset() {
    this.glow.parts.length = this.smoke.parts.length = 0;
    this.trails = new WeakMap();
  }

  /**
   * How bright, in the world's light, a colour of 1 is: so the colours here are as they come out on the screen
   * (0.5: a mid grey), whatever the exposure. Set each frame (Picture.screenColour solves it).
   */
  setUnit(k: number) {
    for (const b of [this.glow, this.smoke]) (b.mesh.material as THREE.ShaderMaterial).uniforms.uUnit.value = k;
  }

  /**
   * Drawn after the clouds, in a pass of their own (takram.ts), as the bolts are: drawn with the world, they don't
   * write its depth, so the sky and the clouds are laid over them wherever there's only sky behind.
   */
  drawAfterClouds(layer: number, uniforms: Record<string, THREE.IUniform>) {
    for (const b of [this.glow, this.smoke]) {
      const m = b.mesh.material as THREE.ShaderMaterial;
      for (const k of ['tSceneDepth', 'tCloudDist', 'tCloudNear', 'uRes', 'uProjInv']) m.uniforms[k] = uniforms[k];
      m.depthTest = false;
      m.defines = { ...m.defines, AFTER_CLOUDS: '' };
      m.needsUpdate = true;
      b.mesh.layers.set(layer);
    }
  }

  /** A low fan of dust kicked behind the trailing boot at push-off. */
  lungeDust(at: Vec3, velocity: Vec3) {
    const yaw = Math.atan2(velocity[0], velocity[2]);
    for (let i = 0; i < 8; i++) {
      const angle = yaw + (i % 2 ? -1 : 1) * rnd(0.25, 1.2);
      const speed = rnd(2, 5.5);
      this.smoke.add({
        p: [...at], v: [-Math.sin(angle) * speed, rnd(0.35, 1.15), -Math.cos(angle) * speed],
        age: 0, life: rnd(0.23, 0.39), s0: 0.05, s1: rnd(0.13, 0.28),
        c0: [0.6, 0.57, 0.53], c1: [0.7, 0.67, 0.61], a0: 0.3, a1: 0, drag: 5, lift: 0.25, streak: 0.045,
      });
    }
  }

  /** The bolt's white core flares red, throwing sparks off the struck face. */
  boltImpact(at: Vec3, normal: Vec3) {
    // Lift the flare just clear of the surface where soft particles fade out.
    const p: Vec3 = [at[0] + normal[0] * 0.14, at[1] + normal[1] * 0.14, at[2] + normal[2] * 0.14];
    this.glow.add({ p: [...p], v: [0, 0, 0], age: 0, life: 0.09, s0: 0.3, s1: 0.16,
      c0: [16, 13, 11], c1: [5, 2, 0.5], a0: 1, a1: 0, drag: 0, lift: 0, streak: 0 });
    this.glow.add({ p, v: [0, 0, 0], age: 0, life: 0.14, s0: 0.48, s1: 0.85,
      c0: [7, 0.65, 0.21], c1: [2, 0.12, 0.03], a0: 1, a1: 0, drag: 0, lift: 0, streak: 0 });
    for (let i = 0; i < 12; i++) {
      const v = scaled(around(normal, 0.49), rnd(7, 16));
      this.glow.add({ p: [...at], v, age: 0, life: rnd(0.16, 0.34), s0: rnd(0.03, 0.05), s1: 0.008,
        c0: [5, 2.4, 1.1], c1: [2, 0.16, 0.03], a0: 1, a1: 0, drag: 4, lift: -9.8, streak: 0.035 });
    }
    this.smoke.add({ p: [...at], v: scaled(normal, 2.4), age: 0, life: 0.5, s0: 0.12, s1: 0.55,
      c0: [0.26, 0.2, 0.18], c1: [0.52, 0.5, 0.48], a0: 0.42, a1: 0, drag: 4, lift: 0.8, streak: 0 });
  }

  /** A bolt finding her: a hot flash at the spot, sparks thrown back off her and some on through, a wisp of smoke. */
  hit(at: Vec3, dir: Vec3, hard = 1) {
    this.glow.add({ p: [...at], v: [0, 0, 0], age: 0, life: 0.1, s0: 0.3 * hard, s1: 0.45 * hard, c0: [3, 1.4, 0.5], c1: [1.2, 0.2, 0.05], a0: 1, a1: 0, drag: 0, lift: 0, streak: 0 });
    const back: Vec3 = [-dir[0], -dir[1], -dir[2]];
    for (let i = 0; i < 16 * hard; i++) {
      const d = around(i % 3 === 0 ? dir : back, 0.45), sp = rnd(5, 14);
      this.glow.add({ p: [...at], v: scaled(d, sp), age: 0, life: rnd(0.15, 0.4), s0: 0.025, s1: 0.015, c0: [3, 1.5, 0.5], c1: [1.4, 0.25, 0.05], a0: 1, a1: 0, drag: 2, lift: -9.8, streak: 0.035 });
    }
    for (let i = 0; i < 3; i++) {
      this.smoke.add({ p: [...at], v: scaled(around(back, 0.6), rnd(0.5, 1.5)), age: 0, life: rnd(0.6, 1.1), s0: 0.15, s1: 0.6, c0: [0.35, 0.33, 0.32], c1: [0.5, 0.5, 0.5], a0: 0.45, a1: 0, drag: 2.5, lift: 0.6, streak: 0 });
    }
  }

  /** A brief radial burst across the flight path where her heel connects. */
  kick(at: Vec3, dir: Vec3, left: Vec3, up: Vec3) {
    this.hit(at, dir, 2);
    for (let i = 0; i < 20; i++) {
      const angle = (i + rnd(-0.28, 0.28)) * Math.PI / 10;
      const speed = i % 2 ? rnd(7, 12) : rnd(14, 20);
      const x = speed * Math.cos(angle), y = speed * Math.sin(angle);
      const v: Vec3 = [0, 0, 0];
      for (let j = 0; j < 3; j++) v[j] = x * left[j] + y * up[j];
      this.glow.add({ p: [...at], v, age: 0, life: rnd(0.11, 0.18), s0: rnd(0.028, 0.047), s1: 0.006,
        c0: [5, 3.5, 1.7], c1: [3.4, 0.68, 0.07], a0: 1, a1: 0, drag: 6, lift: 0, streak: 0.042 });
    }
  }

  /** A missile going off (`size` 1: the usual blast, out to about eight metres). */
  explosion(at: Vec3, size = 1) {
    const s = size;
    this.glow.add({ p: [...at], v: [0, 0, 0], age: 0, life: 0.12, s0: 2.5 * s, s1: 4 * s, c0: [3.5, 3, 2.2], c1: [1.5, 0.6, 0.15], a0: 1, a1: 0, drag: 0, lift: 0, streak: 0 });
    // The fireball: a cluster of hot blobs thrown out and slowing, swelling as they cool from yellow to dull red.
    for (let i = 0; i < 14; i++) {
      const d = around([0, 1, 0], 0.9), sp = rnd(3, 8) * s;
      this.glow.add({ p: [...at], v: scaled(d, sp), age: 0, life: rnd(0.4, 0.75), s0: rnd(0.5, 0.9) * s, s1: rnd(1.4, 2.2) * s, c0: [2.6, 1.1, 0.25], c1: [0.6, 0.08, 0.01], a0: 1, a1: 0, drag: 5, lift: 2, streak: 0 });
    }
    // Sparks and burning bits: thrown hard, falling, streaked.
    for (let i = 0; i < 36; i++) {
      const d = around([0, 1, 0], 0.95), sp = rnd(10, 28) * s;
      this.glow.add({ p: [...at], v: scaled(d, sp), age: 0, life: rnd(0.5, 1.1), s0: 0.04, s1: 0.025, c0: [3, 1.6, 0.6], c1: [1.2, 0.3, 0.05], a0: 1, a1: 0, drag: 1.2, lift: -9.8, streak: 0.03 });
    }
    // The smoke: dark where it starts, greying as it spreads and drifts up, a few seconds hanging there.
    for (let i = 0; i < 12; i++) {
      const d = around([0, 1, 0], 0.8), sp = rnd(1.5, 4.5) * s;
      this.smoke.add({ p: [at[0] + d[0] * 0.5, at[1] + d[1] * 0.5, at[2] + d[2] * 0.5], v: scaled(d, sp), age: 0, life: rnd(2.2, 3.5), s0: rnd(0.7, 1.1) * s, s1: rnd(2.4, 3.6) * s, c0: [0.07, 0.065, 0.06], c1: [0.38, 0.37, 0.36], a0: 0.7, a1: 0, drag: 1.8, lift: 1.0, streak: 0 });
    }
  }

  /** Blue-white exhaust at the moving nozzle and a short fading wake.
   * Place the core at the end of this frame's particle step even at low fps. */
  jet(at: Vec3, velocity: Vec3, dt: number) {
    const [x, y, z] = velocity;
    const flow: Vec3 = [-0.55 * x, -26 - 0.25 * y, -0.55 * z];
    const v = scaled(flow, rnd(0.86, 1.12));
    const p: Vec3 = [at[0] - v[0] * dt, at[1] - v[1] * dt, at[2] - v[2] * dt];
    this.glow.add({ p, v, age: 0, life: dt * 1.5, s0: 0.26, s1: 0.15,
      c0: [2, 6, 7], c1: [0.08, 1.6, 4], a0: 1, a1: 0.7, drag: 0, lift: 0, streak: -0.029 });
    this.smoke.add({ p: [...at], v: scaled(flow, 0.47), age: 0, life: rnd(0.18, 0.32),
      s0: 0.13, s1: 0.42, c0: [0.15, 0.65, 0.83], c1: [0.29, 0.43, 0.52],
      a0: Math.min(0.55, dt * 19), a1: 0, drag: 6, lift: 1, streak: 0.024 });
  }

  /** A missile in flight: the flame at its tail, and a puff of smoke every so far it goes. */
  missile(m: { pos: Vec3; vel: Vec3 }, dt: number) {
    const v = m.vel, sp = Math.hypot(v[0], v[1], v[2]) || 1, back: Vec3 = [-v[0] / sp, -v[1] / sp, -v[2] / sp];
    const tail: Vec3 = [m.pos[0] + back[0] * 0.35, m.pos[1] + back[1] * 0.35, m.pos[2] + back[2] * 0.35];
    this.glow.add({ p: tail, v: scaled(back, 6), age: 0, life: Math.max(dt * 1.5, 0.03), s0: 0.32, s1: 0.18, c0: [4, 2.4, 0.9], c1: [2, 0.6, 0.1], a0: 1, a1: 0.6, drag: 0, lift: 0, streak: 0.02 });
    let t = this.trails.get(m);
    if (!t) { t = { since: 0, last: [...tail] }; this.trails.set(m, t); }
    const step = Math.hypot(tail[0] - t.last[0], tail[1] - t.last[1], tail[2] - t.last[2]);
    t.since += step;
    // (A puff every 0.7 m, laid along the way it came, so the trail's unbroken however fast it goes.)
    const GAP = 0.7;
    while (t.since >= GAP) {
      t.since -= GAP;
      const k = step > 1e-6 ? 1 - t.since / step : 1, at: Vec3 = [t.last[0] + (tail[0] - t.last[0]) * k, t.last[1] + (tail[1] - t.last[1]) * k, t.last[2] + (tail[2] - t.last[2]) * k];
      // (Dark, so it shows against the sky and the clouds alike: greying and thinning as it spreads.)
      this.smoke.add({ p: at, v: scaled(around([0, 1, 0], 1), 0.4), age: 0, life: rnd(2.6, 3.4), s0: 0.28, s1: rnd(1.6, 2.3), c0: [0.13, 0.125, 0.12], c1: [0.32, 0.31, 0.3], a0: 0.8, a1: 0, drag: 1, lift: 0.3, streak: 0 });
    }
    t.last = tail;
  }

  update(dt: number, eye: THREE.Vector3) {
    this.glow.step(dt, eye);
    this.smoke.step(dt, eye);
  }
}
