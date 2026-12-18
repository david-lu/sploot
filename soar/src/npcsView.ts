/**
 * Lamps and fallback figures for nearby soldiers, plus bolts and missiles in flight.
 * GunnerBodies chooses which soldiers are close enough to draw.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { charcoalMaterial, ROOFTOP_PAINT } from './charcoal';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GunnerDrawList } from './gunnerBody';
import { jetpackGeometry } from './jetpackView';
import { GUNNER_BASE_HEIGHT, GUNNER_HEIGHT, GUNNER_SCALE } from './figureSize';
import { SOLDIER_LAYER } from './actorShadows';
import { uploadPrefix } from './uploads';
import { BOLT_LIFE, BOLT_SPEED, GUNNER_HP, MUZZLE, REEL, blocked, facingYaw, type Gunner, type Gunners } from './npcs';
import type { World } from './world';

const MAX_BOLTS = 96, MAX_MISSILES = 64;
const JET = new THREE.Color(0x47ebff), RIFLE = new THREE.Color(0xff3020), ROCKET = new THREE.Color(0xff8a14);
const Z = new THREE.Vector3(0, 0, 1), d = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);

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
  private tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), Y: new THREE.Vector3(0, 1, 0), flat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2) };

  constructor(readonly npcs: Gunners) {
    const n = npcs.gunners.length;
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
    this.group.add(this.figures, this.lamps, this.bolts, this.missiles);
  }

  /** One instanced draw per prop for soldiers beyond the animated pool.
   * Each mesh has the two-handed idle pose and colours baked into its vertices. */
  async loadFigures(url: string) {
    const model = await new GLTFLoader().loadAsync(url);
    const robot = model.scene.getObjectByName('ScifiSMGIdle');
    const heavy = model.scene.getObjectByName('RocketLauncherIdle');
    if (!(robot instanceof THREE.Mesh && heavy instanceof THREE.Mesh)) throw new Error('soar: missing distant soldier mesh');
    this.figures.geometry.dispose();
    this.figures.geometry = robot.geometry.scale(GUNNER_SCALE, GUNNER_SCALE, GUNNER_SCALE);
    const paint = this.figures.material as THREE.MeshLambertMaterial;
    paint.color.copy(ROOFTOP_PAINT);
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

  update({ nearby, riggedCount }: GunnerDrawList, unit = 1) {
    const { m, q, p } = this.tmp;
    const n = Math.min(this.npcs.bolts.length, MAX_BOLTS);
    const launchers = this.launcherFigures;
    if (launchers) launchers.count = 0;
    const packs = this.packs;
    if (packs) packs.count = 0;
    this.figures.count = this.lamps.count = 0;
    for (let i = 0; i < nearby.length; i++) {
      const g = nearby[i];
      if (g.down === Infinity) continue;
      const [x, y, z] = g.pos;
      if (i >= riggedCount) {
        q.setFromAxisAngle(this.tmp.Y, facingYaw(g));
        if (g.down > 0) q.multiply(this.tmp.flat);
        const batch = g.kind === 'rocket' && launchers ? launchers : this.figures;
        batch.setMatrixAt(batch.count++, m.compose(p.set(x, y + (g.down > 0 ? 0.2 * GUNNER_SCALE : 0), z), q, one));
        if (packs && g.jetpack) packs.setMatrixAt(packs.count++, m);
      }
      if (g.down > 0) continue;
      this.lamps.setColorAt(this.lamps.count, g.jetpack ? JET : g.kind === 'rocket' ? ROCKET : RIFLE);
      this.lamps.setMatrixAt(this.lamps.count++, m.makeTranslation(x, y + GUNNER_HEIGHT + 0.3, z));
    }
    publish(this.figures);
    if (launchers) publish(launchers);
    if (packs) publish(packs);
    publish(this.lamps);
    for (let i = 0; i < n; i++) {
      const b = this.npcs.bolts[i];
      // The tip follows the collision point. Grow the wake out of the barrel.
      this.trail.z = THREE.MathUtils.clamp((BOLT_LIFE - b.life) * BOLT_SPEED, 0, 8);
      this.bolts.setMatrixAt(i, m.compose(p.fromArray(b.pos), q.setFromUnitVectors(Z, d.fromArray(b.vel).normalize()), this.trail));
    }
    this.boltMat.uniforms.uUnit.value = unit;
    this.bolts.count = n;
    publish(this.bolts);
    const k = Math.min(this.npcs.missiles.length, MAX_MISSILES);
    for (let i = 0; i < k; i++) {
      const s = this.npcs.missiles[i];
      this.missiles.setMatrixAt(i, m.compose(p.set(s.pos[0], s.pos[1], s.pos[2]), q.setFromUnitVectors(Z, d.set(s.vel[0], s.vel[1], s.vel[2]).normalize()), one));
    }
    this.missiles.count = k;
    publish(this.missiles);
  }
}
