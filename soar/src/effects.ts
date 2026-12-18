/**
 * Things that flare up and are gone: sparks and a flash where a bolt hits,
 * a missile's exhaust and the smoke it leaves behind it, and a missile
 * going off (a flash, a fireball, sparks thrown out and falling, and smoke
 * that hangs and drifts up).
 *
 * Two instanced draws. Paint fire, smoke and debris back to front, then
 * add light from flashes and sparks. A spark stretches along its velocity.
 */
import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { random, type Vec3 } from './world';

type RGB = [number, number, number];
// Stored with the age and noise seed in aProfile. The same codes drive mesh.wgsl.
const enum Shape { Soft, Spark, Flash, Fire, Smoke }
interface Particle {
  shape?: Shape;
  p: Vec3; v: Vec3; age: number; life: number;
  /** Size (m, radius) at birth and at death; colour at birth and death; opacity at birth and death. */
  s0: number; s1: number; c0: RGB; c1: RGB; a0: number; a1: number;
  /** Drag (1/s), and what pulls it (m/s², up +: gravity for sparks, a rise for smoke). */
  drag: number; lift: number;
  /** Streaked along its velocity (seconds of it, so a faster spark is a longer streak); 0: round. */
  streak: number;
  /** (Its own random number: which part of the noise its edge is broken by, and how that's turned.) */
  seed?: number;
  /** Distance travelled since shedding smoke from a burning fragment. */
  since?: number;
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
  private profiles: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;

  constructor(private readonly additive: boolean) {
    const geo = (this.geo = new THREE.InstancedBufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.offset = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); // xyz, size
    this.colour = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4); // rgb, opacity
    this.stretch = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    this.profiles = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
    for (const a of [this.offset, this.colour, this.stretch, this.profiles]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aProfile', this.profiles);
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
        attribute vec3 aProfile;
        varying vec2 vBillows;
        varying vec2 vAt;
        varying vec4 vColour;
        varying float vLong;
        varying vec3 vProfile;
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
            if (aProfile.z == 1.0) {
              // Both tips stay on the projected flight path at grazing angles.
              w = centre + 0.5 * (position.y - 1.0) * aStretch
                + size * (side * position.x + cross(toCam, side) * position.y);
            } else {
              w = centre - aStretch * 0.5 + axis * position.y * reach + side * position.x * size;
            }
            vLong = reach / size;
          } else {
            w = centre + (right * position.x + up * position.y) * size;
          }
          vAt = position.xy;
          vColour = aColour;
          vProfile = vec3(aProfile.yz, size);
          float a = aProfile.x * 6.2832;
          if (aProfile.z >= 3.0) a += (aProfile.x - 0.5) * aProfile.y * 2.4;
          vBillows = mat2(cos(a), -sin(a), sin(a), cos(a)) * position.xy * 0.1 + aProfile.x * vec2(2.31, 3.73);
          vWorld = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vAt;
        varying vec4 vColour;
        varying float vLong;
        varying vec3 vProfile;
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
          float age = vProfile.x, shape = floor(vProfile.y + 0.5);
          if (shape == 0.0) r += (n - 0.5) * 0.55;
          if (r >= 1.0) discard;
          // (Drawn after the clouds, as the bolts are: behind the world, nothing; behind a cloud, what it lets through.)
          float seen = 1.0, spill = 0.0;
          #ifdef AFTER_CLOUDS
            vec2 suv = gl_FragCoord.xy / uRes;
            float here = length(vWorld - cameraPosition);
            // Fade across the last half metre in front of a surface.
            float gap = sceneDistance(suv) - here;
            seen = smoothstep(0.0, 0.5, gap);
            if (shape == 2.0) {
              // Restrict the light reflected off a wall to the flash radius.
              float depth = gap / vProfile.z;
              spill = exp(-5.0 * (r * r + depth * depth));
              seen = smoothstep(0.0, 0.09, gap);
            }
            if (seen <= 0.0) discard;
            seen *= throughCloud(suv, here, 10.0);
          #endif
          if (shape == 1.0) {
            // A shard pulls a fine streak behind its incandescent tip.
            float tip = clamp(0.5 + 0.5 * vAt.y, 0.0, 1.0);
            float width = 0.07 + 0.84 * min(tip, (1.0 - tip) * 3.2);
            float edge = 1.0 - smoothstep(width * 0.58, width + 0.16, abs(vAt.x));
            float cover = edge * smoothstep(0.0, 0.4, tip) * (1.0 - smoothstep(0.86, 1.0, tip));
            gl_FragColor = vec4(vColour.rgb * uUnit * (0.25 + 1.35 * tip), cover * vColour.a * seen);
            return;
          }
          #ifdef GLOW
            if (shape == 2.0) {
              vec2 ray = abs(vAt);
              float glint = exp(-32.0 * ray.y - 3.8 * ray.x) + 0.6 * exp(-45.0 * ray.x - 6.0 * ray.y);
              float hot = exp(-80.0 * r * r);
              float falloff = (hot + glint + (0.22 + 0.64 * spill) * exp(-6.0 * r * r)) * (1.0 - smoothstep(0.65, 1.0, r));
              gl_FragColor = vec4((vColour.rgb * falloff + vec3(1.0, 0.89, 0.62) * hot) * uUnit * vColour.a * seen, 1.0);
              return;
            }
            float k = (exp(-r * r * 3.0) + 0.5 * (1.0 - smoothstep(0.0, 0.35, r))) * (1.0 - smoothstep(0.7, 1.0, r));
            gl_FragColor = vec4(vColour.rgb * uUnit * k * vColour.a * (0.75 + 0.5 * n) * seen, 1.0);
          #else
            if (shape >= 3.0) {
              // Large rolling folds and smaller breaks along the flame edge.
              float rolls = texture2D(tBillows, vBillows * 0.54 + vec2(0.0, 0.075 * age)).r;
              float curl = texture2D(tBillows, vBillows * 2.35 + vec2(rolls, n) * 0.17 - vec2(0.0, 0.24 * age)).r;
              float fold = 0.68 * (n - 0.5) + 0.52 * (rolls - 0.5) + 0.28 * (curl - 0.5);
              float shell = 0.735 - r + fold * 0.82;
              float erosion = smoothstep(0.28, 1.0, age);
              float cover = smoothstep(-0.045, 0.035 + 0.3 * erosion, shell - 0.29 * erosion);
              float top = dot(vAt, vec2(-0.35, 0.8)) + 0.82 * fold;
              float shade = 0.68 + 0.7 * smoothstep(-0.06, 0.05, top) + 0.68 * smoothstep(0.37, 0.48, top);
              vec3 paint = vColour.rgb * shade;
              // A warm rim on the lit side as the soot breaks apart.
              float rim = smoothstep(0.08, 0.48, top) * (1.0 - smoothstep(0.0, 0.18, shell));
              paint += vec3(0.13, 0.079, 0.04) * rim;
              if (shape == 3.0) {
                // The outer skin cools first, leaving pockets of fire below it.
                float heat = 0.60 + 0.48 * shell + 0.92 * fold - 0.21 * vAt.y - 2.6 * age;
                paint += vec3(0.096, 0.014, 0.002) * smoothstep(-0.4, 0.02, heat);
                paint = mix(paint, vec3(0.38, 0.033, 0.008), smoothstep(0.02, 0.14, heat));
                paint = mix(paint, vec3(1.4, 0.116, 0.003), smoothstep(0.16, 0.27, heat));
                paint = mix(paint, vec3(2.7, 0.61, 0.026), smoothstep(0.34, 0.49, heat));
                paint = mix(paint, vec3(5.8, 2.8, 0.6), smoothstep(0.56, 0.74, heat));
              }
              gl_FragColor = vec4(paint * uUnit, cover * vColour.a * seen);
              return;
            }
            // (Soft all round, denser in the middle; lit from above, a little: its top lighter, its underside darker.)
            float k = 1.0 - smoothstep(0.2, 1.0, r);
            vec3 c = vColour.rgb * uUnit * (0.82 + 0.3 * vAt.y + 0.25 * (n - 0.5));
            gl_FragColor = vec4(c, k * vColour.a * seen);
          #endif
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    // Light the painted smoke with the initial flash and hot fragments.
    this.mesh.renderOrder = additive ? 11 : 10;
  }

  add(p: Particle) { if (this.parts.length < MAX) { p.seed ??= Math.random(); this.parts.push(p); } }

  step(dt: number, eye: THREE.Vector3, smoke?: Batch) {
    const P = this.parts;
    for (let i = P.length - 1; i >= 0; i--) {
      const q = P[i];
      q.age += dt;
      if (q.age >= q.life) { P[i] = P[P.length - 1]; P.pop(); continue; }
      const k = Math.exp(-q.drag * dt);
      q.v[0] *= k; q.v[1] = q.v[1] * k + q.lift * dt; q.v[2] *= k;
      if (smoke && q.since !== undefined && q.age < 0.42) {
        // Sample by distance, even when a frame covers several puffs.
        const speed = Math.hypot(...q.v), gap = 2.25 * q.s0;
        q.since += speed * dt;
        while (speed > 0 && q.since >= gap && smoke.parts.length < MAX) {
          q.since -= gap;
          const t = dt - q.since / speed;
          const p: Vec3 = [q.p[0] + q.v[0] * t, q.p[1] + q.v[1] * t, q.p[2] + q.v[2] * t];
          const radius = q.s0 * rnd(1.4, 2.1);
          smoke.add({ shape: Shape.Smoke, p, v: scaled(q.v, 0.09), age: 0, life: rnd(0.38, 0.69),
            s0: radius, s1: radius * 2.7, c0: [0.21, 0.048, 0.008], c1: [0.063, 0.055, 0.076],
            a0: 0.88, a1: 0, drag: 3.2, lift: 1.2, streak: 0 });
        }
        // When the batch fills, skip missed puffs instead of emitting them behind a later frame.
        if (q.since >= gap) q.since %= gap;
      }
      q.p[0] += q.v[0] * dt; q.p[1] += q.v[1] * dt; q.p[2] += q.v[2] * dt;
    }
    // (Back to front, so smoke over smoke lies right; the glow's added, so its order doesn't matter.)
    if (!this.additive && P.length > 1) {
      P.sort((a, b) => dist2(b.p, eye) - dist2(a.p, eye));
    }
    const o = this.offset.array, c = this.colour.array, s = this.stretch.array, profile = this.profiles.array;
    for (let i = 0; i < P.length; i++) {
      const q = P[i], t = q.age / q.life;
      const fire = q.shape === Shape.Fire, spark = q.shape === Shape.Spark;
      const expansion = fire ? 1 - Math.exp(-8 * t) : 1 - (1 - t) * (1 - t);
      o[i * 4] = q.p[0]; o[i * 4 + 1] = q.p[1]; o[i * 4 + 2] = q.p[2];
      o[i * 4 + 3] = q.s0 + (q.s1 - q.s0) * expansion;
      for (let j = 0; j < 3; j++) c[i * 4 + j] = q.c0[j] + (q.c1[j] - q.c0[j]) * t;
      // Fire ignites in a frame, then loses opacity as the smoke disperses.
      const rise = fire || spark || q.life < 0.2 ? 1 : Math.min(1, t * 10);
      c[i * 4 + 3] = (q.a0 + (q.a1 - q.a0) * (fire ? t * t : t)) * rise;
      const streak = spark ? Math.min(q.age, q.streak) : q.streak;
      for (let j = 0; j < 3; j++) s[i * 3 + j] = q.v[j] * streak;
      profile[i * 3] = q.seed ?? 0;
      profile[i * 3 + 1] = t;
      profile[i * 3 + 2] = q.shape ?? Shape.Soft;
    }
    this.geo.instanceCount = P.length;
    this.mesh.visible = P.length > 0;
    if (P.length) for (const a of [this.offset, this.colour, this.stretch, this.profiles]) uploadPrefix(a, P.length * a.itemSize);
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

  private flash(at: Vec3, radius: number, life: number, colour: RGB) {
    this.glow.add({ shape: Shape.Flash, p: [...at], v: [0, 0, 0], age: 0, life, s0: radius, s1: radius * 0.48,
      c0: colour, c1: [colour[0], 0.08, 0.01], a0: 1, a1: 0, drag: 0, lift: 0, streak: 0 });
  }

  /** A single pulse at the barrel, including shots that hit in their first step. */
  muzzle(at: Vec3) {
    this.flash(at, 1.45, 0.078, [4.2, 0.34, 0.06]);
  }

  /** A hot point at contact followed by a fan of splinters and ejected dust. */
  boltImpact(at: Vec3, normal: Vec3) {
    const p: Vec3 = [at[0] + normal[0] * 0.14, at[1] + normal[1] * 0.14, at[2] + normal[2] * 0.14];
    this.flash(p, 1.85, 0.11, [5.5, 0.46, 0.05]);
    for (let i = 0; i < 17; i++) {
      const shard = i < 5;
      const v = scaled(around(normal, 0.49), shard ? rnd(12, 23) : rnd(5, 18));
      (shard ? this.smoke : this.glow).add({ shape: Shape.Spark, p: [...p], v, age: 0,
        life: shard ? rnd(0.11, 0.19) : rnd(0.16, 0.4), s0: shard ? rnd(0.058, 0.096) : rnd(0.021, 0.044), s1: 0.008,
        c0: shard ? [3.2, 0.45, 0.03] : [5, 2.3, 0.73], c1: [1.7, 0.029, 0.002],
        a0: 1, a1: 0, drag: 3.4, lift: -9.8, streak: shard ? 0.083 : 0.031 });
    }
    for (let i = 0; i < 4; i++) {
      this.smoke.add({ shape: Shape.Smoke, p: [...p], v: scaled(around(normal, 0.45), rnd(1.6, 4.6)),
        age: 0, life: rnd(0.27, 0.51), s0: 0.07, s1: rnd(0.23, 0.48),
        c0: [0.34, 0.091, 0.04], c1: [0.19, 0.165, 0.2], a0: 0.73, a1: 0, drag: 5, lift: 1, streak: 0 });
    }
  }

  /** A bolt finding her: a hot flash at the spot, sparks thrown back off her and some on through, a wisp of smoke. */
  hit(at: Vec3, dir: Vec3, hard = 1) {
    this.flash(at, 1.18 * hard, 0.098, [3.2, 0.88, 0.13]);
    const back: Vec3 = [-dir[0], -dir[1], -dir[2]];
    for (let i = 0; i < 16 * hard; i++) {
      const d = around(i % 3 === 0 ? dir : back, 0.45), sp = rnd(5, 14);
      this.glow.add({ shape: Shape.Spark, p: [...at], v: scaled(d, sp), age: 0, life: rnd(0.15, 0.4), s0: 0.025, s1: 0.015, c0: [3, 1.5, 0.5], c1: [1.4, 0.25, 0.05], a0: 1, a1: 0, drag: 2, lift: -9.8, streak: 0.035 });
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

  /** A pressure flash, rolling pockets of flame, then falling embers. */
  explosion(at: Vec3, size = 1) {
    if (!(size > 0)) return;
    this.flash(at, 7 * size, 0.15, [6.4, 2.1, 0.39]);
    // Scattered light hangs around the hot gas after the pressure flash.
    this.glow.add({ p: [...at], v: [0, size, 0], age: 0, life: 0.49, s0: 2.2 * size, s1: 6.2 * size,
      c0: [1.25, 0.28, 0.024], c1: [0.23, 0.014, 0.001], a0: 0.86, a1: 0, drag: 0, lift: 0, streak: 0 });
    // A hot centre surrounded by faster, smaller lobes that cool first.
    // Each lobe becomes its own smoke so the silhouette survives ignition.
    for (let i = 0; i < 17; i++) {
      const inner = i < 5;
      const d = around([0, 0.5, 0], 1);
      const v = scaled(d, (inner ? rnd(3, 7) : rnd(9, 19)) * size);
      const radius = (inner ? rnd(2.9, 3.7) : rnd(1.38, 2.32)) * size;
      this.smoke.add({ shape: Shape.Fire, p: [...at], v, age: 0, life: inner ? rnd(1.8, 2.35) : rnd(1.06, 1.85),
        s0: 0.18 * radius, s1: radius, c0: [0.024, 0.016, 0.028], c1: [0.144, 0.12, 0.164],
        a0: 1, a1: 0, drag: 4.65, lift: 7.4 * size, streak: 0 });
    }
    // A few heavier pieces draw tapered plumes across the edge of the fireball.
    const phase = rnd(0, 2 * Math.PI);
    for (let i = 0; i < 6; i++) {
      // Spread the fragments around the sphere without a regular starburst.
      const angle = phase + i * 2.4 + rnd(-0.33, 0.33);
      const y = (i + rnd(0.3, 0.95)) / 3 - 1, r = Math.sqrt(1 - y * y);
      const d: Vec3 = [Math.cos(angle) * r, y, Math.sin(angle) * r];
      const speed = rnd(23, 36) * size;
      this.glow.add({ shape: Shape.Spark, p: [...at], v: scaled(d, speed), age: 0, life: 0.65, since: 0,
        s0: 0.089 * size, s1: 0.019 * size, c0: [6, 2.1, 0.32], c1: [1, 0.08, 0.01],
        a0: 1, a1: 0, drag: 2.85, lift: -9.8, streak: 0.067 });
    }
    for (let i = 0; i < 46; i++) {
      const d = around([0, 0.35, 0], 1);
      const shard = i < 10;
      (shard ? this.smoke : this.glow).add({ shape: Shape.Spark, p: [...at], v: scaled(d, rnd(12, 39) * size),
        age: 0, life: shard ? rnd(0.2, 0.42) : rnd(0.39, 1.16),
        s0: (shard ? rnd(0.1, 0.21) : rnd(0.035, 0.073)) * size, s1: 0.016 * size,
        c0: shard ? [2.4, 0.29, 0.006] : [5.6, 2.5, 0.52], c1: [1, 0.084, 0.004],
        a0: 1, a1: 0, drag: 2.25, lift: -9.8, streak: shard ? 0.094 : rnd(0.014, 0.046) });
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
    const nozzle: Vec3 = [tail[0] - back[0] * 9 * dt, tail[1] - back[1] * 9 * dt, tail[2] - back[2] * 9 * dt];
    this.glow.add({ shape: Shape.Spark, p: nozzle, v: scaled(back, 9), age: 0, life: dt * 1.5,
      s0: 0.24, s1: 0.12, c0: [6, 4, 1.7], c1: [4, 0.66, 0.024], a0: 1, a1: 0.7, drag: 0, lift: 0, streak: -0.13 });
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
      this.smoke.add({ shape: Shape.Smoke, p: at, v: scaled(around([0, 1, 0], 1), 0.48),
        age: 0, life: rnd(2.6, 3.4), s0: 0.47, s1: rnd(1.34, 2.03),
        c0: [0.126, 0.105, 0.107], c1: [0.31, 0.3, 0.34], a0: 0.69, a1: 0, drag: 1, lift: 0.4, streak: 0 });
    }
    t.last = tail;
  }

  update(dt: number, eye: THREE.Vector3) {
    this.glow.step(dt, eye, this.smoke);
    this.smoke.step(dt, eye);
  }
}
