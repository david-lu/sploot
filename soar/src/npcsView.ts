/**
 * Lamps and fallback figures for nearby soldiers, plus bolts and missiles in flight.
 * GunnerBodies chooses which soldiers are close enough to draw.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { charcoalMaterial, SOLDIER_PAINT } from './charcoal';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GunnerDrawList, Muzzle } from './gunnerBody';
import { jetpackGeometry } from './jetpackView';
import { GUNNER_BASE_HEIGHT, GUNNER_HEIGHT, GUNNER_SCALE } from './figureSize';
import { SOLDIER_LAYER } from './actorShadows';
import { uploadPrefix } from './uploads';
import { BEAM_FADE, BOLT_SPEED, GUNNER_HP, MUZZLE, REEL, blocked, facingYaw, turningYaw, type Gunner, type Gunners, type Kind } from './npcs';
import type { World } from './world';

const MAX_BOLTS = 96, MAX_MISSILES = 64;
const JET = new THREE.Color(0x47ebff), RIFLE = new THREE.Color(0xff3020), ROCKET = new THREE.Color(0xff8a14);
/** The lamp over each soldier says what it carries. */
const LAMP: Record<Kind, THREE.Color> = {
  rifle: RIFLE, rocket: ROCKET, shotgun: new THREE.Color(0xffd21c), marksman: new THREE.Color(0xf2f2ff),
  grenadier: new THREE.Color(0x7dff3a), blade: new THREE.Color(0xff2fd0),
};
/** How many lasers at once, and the red of one at full strength (the shader makes it dimmer or hotter by its charge). */
const MAX_SIGHTS = 32, SIGHT = new THREE.Color(1, 0.05, 0.065);
/** Half the width of a sighting laser's core and of a shot's as it leaves (m), and how far short of her middle the laser's spot is put (her side nearest the rifle). */
const SIGHT_WIDE = 0.004, SHOT_WIDE = 0.055, SPOT_SHORT = 0.24;
/** How far up a marksman's rifle has to be (0..1) before its laser shows. */
const SIGHTED = 0.8;
const Z = new THREE.Vector3(0, 0, 1), d = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), nothing = new THREE.Vector3(0, 0, 0);

function publish(mesh: THREE.InstancedMesh) {
  mesh.visible = mesh.count > 0;
  if (!mesh.visible) return;
  uploadPrefix(mesh.instanceMatrix, mesh.count * 16);
  if (mesh.instanceColor) uploadPrefix(mesh.instanceColor, mesh.count * 3);
}

/** Screen-space bars follow the overhead lights. Reuse the elements as crews come into view. */
export class SoldierHealthBars {
  private layer = document.createElement('div');
  private bars: HTMLDivElement[] = [];
  private visible = 0;
  private point = new THREE.Vector3();

  constructor(into: HTMLElement, private world: World) {
    this.layer.id = 'soldier-health';
    into.append(this.layer);
  }

  private create() {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'meter');
    bar.setAttribute('aria-label', 'Soldier health');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(GUNNER_HP));
    for (let i = 0; i < GUNNER_HP; i++) bar.append(document.createElement('i'));
    this.layer.append(bar);
    this.bars.push(bar);
    return bar;
  }

  update(nearby: readonly Gunner[], camera: THREE.Camera) {
    const eye = camera.position.toArray();
    let count = 0;
    for (const g of nearby) {
      if (g.down || !g.hp) continue;
      const [x, y, z] = g.pos;
      const p = this.point.set(x, y + GUNNER_HEIGHT + 0.45, z);
      const distanceSq = p.distanceToSquared(camera.position);
      if (distanceSq >= 55 * 55) continue;
      p.project(camera);
      if (Math.abs(p.z) > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) continue;
      if (blocked(this.world, eye, [x, y + GUNNER_HEIGHT - 0.25, z])) continue;

      const distance = Math.sqrt(distanceSq);
      const bar = this.bars[count] ?? this.create();
      if (count >= this.visible) bar.hidden = false;
      count++;
      bar.style.left = `${50 * (1 + p.x)}%`;
      bar.style.top = `${50 * (1 - p.y)}%`;
      bar.style.scale = String(1 - 0.48 * THREE.MathUtils.smoothstep(distance, 6, 32));
      bar.style.opacity = String(1 - THREE.MathUtils.smoothstep(distance, 40, 55));
      if (bar.getAttribute('aria-valuenow') !== String(g.hp)) {
        bar.setAttribute('aria-valuenow', String(g.hp));
        for (let i = 0; i < GUNNER_HP; i++) bar.children[i].classList.toggle('filled', i < g.hp);
      }
      // Leave a brief pale trace in the segment just lost, timed to the stagger.
      bar.style.setProperty('--hit', String(1 - THREE.MathUtils.smoothstep(REEL - g.reel, 0.06, 0.34)));
    }
    for (let i = count; i < this.visible; i++) this.bars[i].hidden = true;
    this.visible = count;
  }
}

export class GunnersView {
  readonly group = new THREE.Group();
  private figures: THREE.InstancedMesh;
  private launcherFigures?: THREE.InstancedMesh;
  private packs?: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private bolts: THREE.InstancedMesh;
  private missiles: THREE.InstancedMesh;
  /** A marksman's laser: on her from the moment it starts to charge, and the measure of how near the shot is. */
  private sights: THREE.InstancedMesh;
  /** The glare of that laser at its muzzle. Pointed at her, the beam is seen nearly end on: this is what she sees swell. */
  private sightTime = { value: 0 };
  private boltMat!: THREE.ShaderMaterial;
  /** The bolts drawn after the clouds (a pass of their own, takram.ts: or the clouds would be laid over their glow), testing the world's depth and the clouds' themselves. */
  drawBoltsAfterClouds(layer: number, uniforms: Record<string, THREE.IUniform>) {
    for (const k of ['tSceneDepth', 'tCloudDist', 'tCloudNear', 'uRes', 'uProjInv']) this.boltMat.uniforms[k] = uniforms[k];
    this.boltMat.depthTest = false;
    this.boltMat.defines = { ...this.boltMat.defines, AFTER_CLOUDS: '' };
    this.boltMat.needsUpdate = true;
    this.bolts.layers.set(layer);
  }
  private readonly trail = new THREE.Vector3(1, 1, 1);
  private tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3(), c: new THREE.Color(), res: new THREE.Vector2(), Y: new THREE.Vector3(0, 1, 0), flat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2) };

  /** `room`: how many it may have to draw, where more can be posted than it starts with (the gallery). */
  constructor(readonly npcs: Gunners, room = 0) {
    const n = Math.max(npcs.gunners.length, room);
    // The figure: legs, trunk and head, and the weapon held out ahead (+z).
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
    const figure = mergeGeometries([
      part(new THREE.BoxGeometry(0.15, 0.9, 0.19), -0.12, 0.45, 0), part(new THREE.BoxGeometry(0.15, 0.9, 0.19), 0.12, 0.45, 0),
      part(new THREE.BoxGeometry(0.42, 0.7, 0.28), 0, 1.24, 0),
      part(new THREE.SphereGeometry(0.135, 8, 6), 0, GUNNER_BASE_HEIGHT - 0.135, 0),
      part(new THREE.BoxGeometry(0.09, 0.13, 0.8), 0.2, MUZZLE / GUNNER_SCALE, 0.36),
    ])!;
    figure.scale(GUNNER_SCALE, GUNNER_SCALE, GUNNER_SCALE);
    this.figures = new THREE.InstancedMesh(figure, charcoalMaterial(new THREE.MeshLambertMaterial({ color: 0x51534b }), 'metal'), n);
    this.figures.layers.enable(SOLDIER_LAYER);
    this.figures.renderOrder = 1;
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
    // Allocate instance colours before the empty loading draw picks the shader.
    if (n) this.lamps.setColorAt(0, RIFLE);
    this.figures.count = this.lamps.count = 0;
    this.figures.frustumCulled = false; this.lamps.frustumCulled = false;
    // Project the bolt first, then round its ends in the image plane. A shot
    // straight at the camera shrinks to a single disc with the same red rim.
    const boltGeo = new THREE.PlaneGeometry(2, 2);
    boltGeo.userData.bolt = true;
    this.boltMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, premultipliedAlpha: true,
      uniforms: {
        uUnit: { value: 1 },
        tSceneDepth: { value: null }, tCloudDist: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
      },
      vertexShader: /* glsl */ `
        uniform vec2 uRes;
        varying vec2 vAt, vRay, vInvDepth;
        varying float vHalf, vPixel;
        void main() {
          mat4 m = modelViewMatrix * instanceMatrix;
          vec3 b = m[3].xyz, a = b - m[2].xyz;
          // Keep tail and tip in flight order, even when the shot passes us.
          const float nearZ = -0.1;
          if (min(a.z, b.z) >= nearZ) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          if (a.z > nearZ) a = mix(b, a, (nearZ - b.z) / (a.z - b.z));
          if (b.z > nearZ) b = mix(a, b, (nearZ - a.z) / (b.z - a.z));
          vInvDepth = -1.0 / vec2(a.z, b.z);
          vec2 start = a.xy * vInvDepth.x, end = b.xy * vInvDepth.y;
          float span = length(end - start);
          vec2 along = span > 1e-6 ? (end - start) / span : vec2(0.0, 1.0);
          vec2 across = vec2(along.y, -along.x);
          // Keep a red line at range, fading the pale centre as it gets
          // narrower than a pixel. Limit the size of a very close flyby.
          float depth = max(-b.z, 3.5);
          float pixel = uRes.y > 1.0 ? 2.0 * depth / (uRes.y * projectionMatrix[1][1]) : 0.0;
          float width = max(1.0, 9.0 * pixel) / depth;
          vPixel = pixel / (width * depth);
          vHalf = 0.5 * span / width;
          vAt = position.xy * vec2(1.0, vHalf + 1.0);
          vRay = 0.5 * (start + end) + width * (across * vAt.x + along * vAt.y);
          gl_Position = projectionMatrix * vec4(vRay * depth, -depth, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uUnit;
        #ifdef AFTER_CLOUDS
          #include <logdepthbuf_pars_fragment>
          ${CLOUD_VISIBILITY_GLSL}
          uniform vec2 uRes;
        #endif
        varying vec2 vAt, vRay, vInvDepth;
        varying float vHalf, vPixel;
        void main() {
          float d = length(vec2(vAt.x, max(abs(vAt.y) - vHalf, 0.0)));
          if (d >= 1.0) discard;
          float seen = 1.0;
          #ifdef AFTER_CLOUDS
            // Interpolate reciprocal depth along the original 3D segment.
            float t = clamp(0.5 + 0.5 * vAt.y / max(vHalf, 0.0001), 0.0, 1.0);
            // Where the caps coincide, the nearer one covers the farther one.
            t = mix(step(vInvDepth.x, vInvDepth.y), t, smoothstep(0.0, 0.18, vHalf));
            float here = length(vec3(vRay, 1.0)) / mix(vInvDepth.x, vInvDepth.y, t);
            vec2 suv = gl_FragCoord.xy / uRes;
            if (here > sceneDistance(suv)) discard;
            seen = throughCloud(suv, here, 10.0);
          #endif
          // A hot point drawing out a thin crimson wake. Foreshortening
          // collapses the taper before the shaft gets narrower than the tip.
          float wake = max(vHalf - vAt.y, 0.0) * smoothstep(0.0, 0.18, vHalf);
          float heat = 1.0 - smoothstep(0.0, max(0.48, 2.0 * vHalf), wake);
          float tip = length(vec2(vAt.x, vAt.y - vHalf));
          float head = exp(-10.0 * tip * tip);
          float radius = 0.023 + heat * 0.087 + head * 0.055;
          float x = d / radius;
          float body = (1.0 - smoothstep(0.55, 1.35, x)) * smoothstep(0.0, 0.38, heat);
          // Filter the luminous filament to a pixel while conserving its energy.
          float filament = 0.18 * radius;
          float variance = filament * filament + 0.26 * vPixel * vPixel;
          float core = exp(-d * d / variance) * heat * filament * inversesqrt(variance);
          float glow = (0.38 * exp(-13.0 * d * d) * heat + 0.78 * exp(-4.0 * tip * tip)) * (1.0 - smoothstep(0.68, 1.0, d));
          float flare = exp(-36.0 * abs(vAt.y - vHalf) - 7.0 * abs(vAt.x)) * (1.0 - smoothstep(0.03, 0.104, vPixel));
          vec3 light = vec3(0.95, 0.003, 0.014) * (body + glow)
                     + vec3(2.8, 0.92, 0.48) * core
                     + vec3(3.4, 0.48, 0.16) * flare * (1.0 - smoothstep(0.07, 0.1, d) * body);
          gl_FragColor = vec4(light * uUnit, body) * seen;
        }`,
    });
    this.bolts = new THREE.InstancedMesh(boltGeo, this.boltMat, MAX_BOLTS);
    this.bolts.frustumCulled = false; this.bolts.count = 0;
    // A missile: a slim body (60 cm, 12 across) with a pointed nose and four small fins at the tail, along +z.
    const fin = (a: number) => new THREE.BoxGeometry(0.005, 0.07, 0.12).translate(0, 0.075, -0.22).rotateZ(a);
    const missile = mergeGeometries([
      new THREE.CylinderGeometry(0.055, 0.055, 0.46, 10).rotateX(Math.PI / 2).translate(0, 0, -0.05),
      new THREE.ConeGeometry(0.055, 0.16, 10).rotateX(Math.PI / 2).translate(0, 0, 0.26),
      fin(0), fin(Math.PI / 2), fin(Math.PI), fin(-Math.PI / 2),
    ].map((g) => g.toNonIndexed()))!;
    this.missiles = new THREE.InstancedMesh(missile, charcoalMaterial(new THREE.MeshLambertMaterial({ color: 0x5a5e52 }), 'prop'), MAX_MISSILES);
    this.missiles.renderOrder = 1;
    this.missiles.frustumCulled = false; this.missiles.count = 0;
    // A laser is a ribbon turned to face the eye, as wide on the screen at its far end as at its near one: a hard
    // core, never thinner than a pixel across however far off and never fatter than a few however near, inside a
    // soft glow, with the dust in the air drifting through it. Its two ends are points of light drawn the same
    // way: the glare at the muzzle and the spot where it falls. (Laid over what's behind it, not added to it:
    // added light goes pink against a bright sky or a pale roof.)
    //
    // Each instance's matrix is not a placement but four facts: where it starts (the last column), the way and
    // how far it goes (the third; nothing, for a point of light), half the core's width in metres (the first
    // column's w) and its heat (the second's: a sighting laser's charge, 0 to 1, or 2 and up for a shot on its
    // way out). Drawn as an ordinary mesh that comes to nothing, so it casts no shadow. The WebGPU picture draws
    // the same thing from the same instances: sightVertex and sightColour in gpu/mesh.wgsl, kept in step with this.
    const sightGeo = new THREE.PlaneGeometry(2, 2);
    sightGeo.userData.sight = true;
    const resY = { value: 900 };
    const ribbon = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, premultipliedAlpha: true, side: THREE.DoubleSide,
      uniforms: { uResY: resY, uTime: this.sightTime },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        uniform float uResY;
        varying vec3 vColor;
        varying vec2 vAt;
        varying float vDepth, vFocal;
        varying vec4 vShape;
        void main() {
          vec3 a = (modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz, ab = (modelViewMatrix * vec4(instanceMatrix[2].xyz, 0.0)).xyz;
          float len = length(ab), wide = instanceMatrix[0].w, heat = instanceMatrix[1].w;
          float focal = 0.5 * uResY * projectionMatrix[1][1];
          vColor = instanceColor; vFocal = focal;
          vec3 p;
          if (len < 1e-4) {
            // A point of light: a hand's width nearer than what it sits on, and never smaller than a couple of pixels.
            vec3 c = a - normalize(a) * 0.07;
            float radius = max(wide, 2.2 * -c.z / focal) * 3.0;
            p = c + vec3(position.xy * radius, 0.0);
            vAt = position.xy * 3.0; vShape = vec4(0.0, wide, heat, 1.0);
          } else {
            float shot = step(1.5, heat), last = smoothstep(0.86, 0.92, heat) * (1.0 - shot);
            float core = mix(1.1 + 0.5 * last, 16.0, shot);
            float halfWide = core + mix(2.5 + 2.5 * min(heat, 1.0) + 2.0 * last, 4.0 + 1.2 * core, shot);
            float t = position.y * 0.5 + 0.5;
            p = a + ab * t;
            // (The same way across at both ends, and so many pixels at each. Behind the eye that comes out
            // backwards, which is what keeps the part in front of it straight.)
            vec3 across = cross(ab / len, a);
            p += across / max(length(across), 1e-6) * (position.x * halfWide * -p.z / focal);
            vAt = vec2(position.x, t * len); vShape = vec4(halfWide, wide, heat, 0.0);
          }
          vDepth = -p.z;
          gl_Position = projectionMatrix * vec4(p, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        uniform float uTime;
        varying vec3 vColor;
        varying vec2 vAt;
        varying float vDepth, vFocal;
        varying vec4 vShape;
        void main() {
          #include <logdepthbuf_fragment>
          float heat = vShape.z, shot = step(1.5, heat), charge = min(heat, 1.0), last = smoothstep(0.86, 0.92, heat) * (1.0 - shot);
          // Its heart: dim red at first, brighter and brighter as the charge builds, white-hot for the last of it
          // (and a shot whiter still, cooling as it fades). The light around it stays the laser's own red.
          float hot = charge * charge * charge, left = heat - 2.0;
          vec3 heart = vColor.r * mix(
            vec3(0.42 + 1.5 * charge + 2.2 * last, 0.01 + 0.2 * hot + 1.5 * last, 0.02 + 0.14 * hot + 1.1 * last),
            vec3(3.4, 1.9 + 1.2 * left, 1.5 + 1.2 * left), shot);
          vec3 around = mix(vColor * (0.55 + 0.6 * charge + 0.25 * last), vColor + 0.5 * vColor.r, shot);
          float hard, soft;
          if (vShape.w > 0.5) {
            // A soft disc with a level streak through it, as a lens gives a point of light.
            float r = length(vAt), halo = exp(-1.3 * r * r);
            float streak = exp(-0.6 * abs(vAt.x) - 14.0 * abs(vAt.y)) * (0.8 + 0.2 * sin(uTime * 31.0));
            hard = 1.0 - smoothstep(0.7, 1.05, r);
            soft = clamp(0.6 * halo + 0.55 * streak, 0.0, 1.0) * (1.0 - smoothstep(2.2, 3.0, r));
          } else {
            float pixels = vShape.y * vFocal / max(vDepth, 0.01);
            float core = clamp(pixels, 0.55, mix(1.1 + 0.5 * last, 16.0, shot));
            float glowWide = mix(2.5 + 2.5 * charge + 2.0 * last, 4.0 + 1.2 * core, shot);
            float r = abs(vAt.x) * vShape.x;
            // (Thinner than a pixel across, it's drawn a pixel across and that much fainter.)
            hard = (1.0 - smoothstep(core - 0.5, core + 0.5, r)) * mix(min(1.0, pixels / 0.55), 1.0, 0.4);
            float off = clamp((r - core) / glowWide, 0.0, 1.0), glow = (1.0 - off) * (1.0 - off) * (1.0 - off);
            // Dust in the beam: slow swells along it, and now and then a mote lit as it crosses.
            float swell = 0.72 + 0.28 * sin(vAt.y * 1.7 - uTime * 5.0) * sin(vAt.y * 0.41 + uTime * 1.3);
            float mote = pow(max(0.0, sin(vAt.y * 9.0 - uTime * 13.0) * sin(vAt.y * 3.7 + uTime * 4.1)), 8.0);
            soft = clamp(glow * (mix(0.14 + 0.24 * charge + 0.3 * last, 0.6, shot) * swell + 0.45 * mote * (1.0 - shot)), 0.0, 1.0);
            // (Nothing of it right in front of the lens.)
            float near = smoothstep(0.15, 1.6, vDepth);
            hard *= near; soft *= near;
          }
          soft *= 1.0 - hard;
          gl_FragColor = vec4(heart * hard + around * soft, hard + soft);
        }`,
    });
    this.sights = new THREE.InstancedMesh(sightGeo, ribbon, 3 * MAX_SIGHTS);
    this.sights.setColorAt(0, SIGHT);
    this.sights.frustumCulled = false; this.sights.count = 0;
    this.sights.onBeforeRender = (renderer) => {
      const target = renderer.getRenderTarget();
      resY.value = target ? target.height : renderer.getDrawingBufferSize(this.tmp.res).y;
    };
    this.group.add(this.figures, this.lamps, this.bolts, this.missiles, this.sights);
  }

  /** One instanced draw per prop for soldiers beyond the animated pool.
   * Each mesh has the two-handed idle pose and colours baked into its vertices. */
  async loadFigures(url: string) {
    const model = await new GLTFLoader().loadAsync(url);
    const robot = model.scene.getObjectByName('RifleIdle');
    const heavy = model.scene.getObjectByName('RocketLauncherIdle');
    if (!(robot instanceof THREE.Mesh && heavy instanceof THREE.Mesh)) throw new Error('soar: missing distant soldier mesh');
    this.figures.geometry.dispose();
    this.figures.geometry = robot.geometry.scale(GUNNER_SCALE, GUNNER_SCALE, GUNNER_SCALE);
    const paint = this.figures.material as THREE.MeshLambertMaterial;
    paint.color.copy(SOLDIER_PAINT);
    paint.vertexColors = true;
    paint.needsUpdate = true;
    const launchers = this.figures.clone();
    launchers.geometry = heavy.geometry.scale(GUNNER_SCALE, GUNNER_SCALE, GUNNER_SCALE);
    launchers.count = 0;
    this.group.add(launchers);
    this.launcherFigures = launchers;
    // Match the chest in the baked idle pose when all animated rigs are busy.
    const packs = this.figures.clone();
    packs.geometry = jetpackGeometry().rotateX(0.13).translate(0, 1.6, 0);
    packs.count = 0;
    this.group.add(packs);
    this.packs = packs;
  }

  /**
   * Where a marksman's rifle ends: the animated body's own muzzle where it has one, or else where the far
   * figure's gun is drawn (see the gun in the constructor: at its right side, pointing the way it faces).
   */
  private muzzleOf(g: Gunner, rigged: Map<Gunner, Muzzle> | undefined, out: THREE.Vector3) {
    const known = rigged?.get(g);
    if (known) return out.copy(known.from);
    // (A far figure stands with its rifle carried across it: the muzzle is where scripts/bake-far.py left it.)
    const yaw = facingYaw(g), s = Math.sin(yaw), c = Math.cos(yaw), side = 0.3, ahead = 0.7, up = 1.43;
    return out.set(g.pos[0] + side * c + ahead * s, g.pos[1] + up, g.pos[2] - side * s + ahead * c);
  }

  /** One more line of laser light for this frame, from a point and along a way, or with no way to go a point of light there, in the colour that's in tmp.c. */
  private light(from: THREE.Vector3, along: THREE.Vector3 | null, wide: number, heat: number) {
    const mesh = this.sights;
    if (mesh.count >= mesh.instanceMatrix.count) return;
    const e = this.tmp.m.elements.fill(0);
    if (along) { e[8] = along.x; e[9] = along.y; e[10] = along.z; }
    e[12] = from.x; e[13] = from.y; e[14] = from.z; e[15] = 1;
    e[3] = wide; e[7] = heat;
    mesh.setColorAt(mesh.count, this.tmp.c);
    mesh.setMatrixAt(mesh.count++, this.tmp.m);
  }

  update({ nearby, riggedCount, muzzles, headings }: GunnerDrawList, unit = 1) {
    const { m, q, p } = this.tmp;
    const n = Math.min(this.npcs.bolts.length, MAX_BOLTS);
    const launchers = this.launcherFigures;
    if (launchers) launchers.count = 0;
    const packs = this.packs;
    if (packs) packs.count = 0;
    this.figures.count = this.lamps.count = this.sights.count = 0;
    for (let i = 0; i < nearby.length; i++) {
      const g = nearby[i];
      if (g.down === Infinity) continue;
      const [x, y, z] = g.pos;
      if (i >= riggedCount) {
        q.setFromAxisAngle(this.tmp.Y, headings?.get(g) ?? turningYaw(g));
        if (g.down > 0) q.multiply(this.tmp.flat);
        const batch = (g.kind === 'rocket' || g.kind === 'grenadier') && launchers ? launchers : this.figures;
        batch.setMatrixAt(batch.count++, m.compose(p.set(x, y + (g.down > 0 ? 0.2 * GUNNER_SCALE : 0), z), q, one));
        if (packs && g.jetpack) packs.setMatrixAt(packs.count++, m);
      }
      if (g.down > 0) continue;
      this.lamps.setColorAt(this.lamps.count, g.jetpack ? JET : LAMP[g.kind]);
      this.lamps.setMatrixAt(this.lamps.count++, m.makeTranslation(x, y + GUNNER_HEIGHT + 0.3, z));
      if (g.kind === 'marksman' && g.sees && g.hostile && g.aim > 0 && g.burst === 0) {
        // From the rifle's muzzle to her: a hair of a line all the way through, dim red at first and brighter and
        // brighter as the charge builds, white-hot for the last half second. That's the moment to break the line.
        // The line is the rifle's own: out of its muzzle and along its barrel, as far as she is. The soldier lays the
        // rifle on her (gunnerMotion.ts), so that's where it ends; while the rifle is still coming up there's none.
        const rifle = muzzles?.get(g);
        if (rifle && rifle.aimed < SIGHTED) continue;
        const from = this.muzzleOf(g, muzzles, p), to = d.fromArray(g.at).sub(from), far = to.length();
        if (rifle) to.copy(rifle.along).multiplyScalar(far);
        const charge = g.aim, last = THREE.MathUtils.smoothstep(charge, 0.86, 0.92), hot = charge * charge * charge;
        this.tmp.c.copy(SIGHT).multiplyScalar(unit);
        this.light(from, to, SIGHT_WIDE, charge);
        // (The glint at the muzzle: small, and brightening with it. Pointed at her, the line itself is seen end on.)
        this.light(from, null, 0.012 + 0.02 * hot + 0.03 * last, charge);
        // (And the spot it puts on her, on the side of her it comes from.)
        this.light(from.addScaledVector(to, Math.max(0, 1 - SPOT_SHORT / (far || 1))), null, 0.016 + 0.014 * hot + 0.03 * last, charge);
      }
    }
    // Their shots: one hard line from the muzzle to as far as each has got, thinning away once it lands.
    for (const beam of this.npcs.beams) {
      const from = this.muzzleOf(beam.owner, muzzles, p), to = d.fromArray(beam.to).sub(from);
      const left = 1 - beam.age / BEAM_FADE;
      this.tmp.c.copy(SIGHT).multiplyScalar(unit);
      this.light(from, to, SHOT_WIDE * left * left, 2 + left);
      this.light(from, null, 0.07 * left, 2 + left);
      this.light(from.add(to), null, 0.12 * left, 2 + left);
    }
    this.sightTime.value = performance.now() / 1000 % 1000;
    publish(this.sights);
    publish(this.figures);
    if (launchers) publish(launchers);
    if (packs) publish(packs);
    publish(this.lamps);
    for (let i = 0; i < n; i++) {
      const b = this.npcs.bolts[i];
      // The tip follows the collision point. Grow the wake out of the barrel.
      this.trail.z = THREE.MathUtils.clamp((b.age ?? 0) * BOLT_SPEED, 0, 8);
      // (A marksman's shot is drawn whole as its beam, above, not as a bolt.)
      this.bolts.setMatrixAt(i, m.compose(p.fromArray(b.pos), q.setFromUnitVectors(Z, d.fromArray(b.vel).normalize()), b.beam ? nothing : this.trail));
    }
    this.boltMat.uniforms.uUnit.value = unit;
    this.bolts.count = n;
    publish(this.bolts);
    let k = Math.min(this.npcs.missiles.length, MAX_MISSILES);
    for (let i = 0; i < k; i++) {
      const s = this.npcs.missiles[i];
      this.missiles.setMatrixAt(i, m.compose(p.set(s.pos[0], s.pos[1], s.pos[2]), q.setFromUnitVectors(Z, d.set(s.vel[0], s.vel[1], s.vel[2]).normalize()), s.warhead ? this.tmp.s.setScalar(s.warhead.size) : one));
    }
    // A grenadier's shells: the same shape, stubbier, nose along the arc.
    for (const s of this.npcs.shells) {
      if (k >= MAX_MISSILES) break;
      this.missiles.setMatrixAt(k++, m.compose(p.set(s.pos[0], s.pos[1], s.pos[2]), q.setFromUnitVectors(Z, d.set(s.vel[0], s.vel[1], s.vel[2]).normalize()), this.tmp.s.set(1.5, 1.5, 0.55)));
    }
    this.missiles.count = k;
    publish(this.missiles);
  }
}
