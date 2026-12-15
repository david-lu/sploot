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
import { GUNNER_HP, MUZZLE, REEL, blocked, facingYaw, type Gunner, type Gunners } from './npcs';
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
    // A bolt: a white-hot core in a red glow, as a blaster's is. Two quads to each: one along the bolt, turned about
    // its length to face the camera, and one round one at its middle facing the camera outright (what's seen of a
    // bolt coming straight at her, where the first is edge-on). Added to the picture, bright enough to bloom.
    const boltGeo = new THREE.BufferGeometry();
    boltGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1]), 3));
    boltGeo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    this.boltMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: {
        uLen: { value: 9 }, uWide: { value: 1.1 }, uColour: { value: new THREE.Color(1, 0.1, 0.04) }, uGlow: { value: 1.6 }, uCore: { value: 4 },
        tSceneDepth: { value: null }, tCloudDist: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
      },
      vertexShader: /* glsl */ `
        uniform float uLen, uWide;
        varying vec2 vAt;
        varying vec3 vWorld;
        varying float vRound;
        varying float vEnd;
        void main() {
          mat4 m = modelMatrix * instanceMatrix;
          vec3 centre = (m * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vec3 axis = normalize((m * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
          vec3 toCam = normalize(cameraPosition - centre);
          // (How nearly end-on it's seen.)
          vEnd = abs(dot(axis, toCam));
          vRound = position.z;
          vec3 w;
          if (position.z < 0.5) {
            vec3 side = cross(axis, toCam);
            float sl = length(side);
            side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);
            vAt = vec2(position.x * uWide, position.y * (uLen * 0.5 + uWide));
            w = centre + axis * vAt.y + side * vAt.x;
          } else {
            vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
            vAt = position.xy * uWide;
            w = centre + right * vAt.x + up * vAt.y;
          }
          vWorld = w;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uLen, uWide, uGlow, uCore;
        uniform vec3 uColour;
        #ifdef AFTER_CLOUDS
          #include <logdepthbuf_pars_fragment>
          ${CLOUD_VISIBILITY_GLSL}
          uniform vec2 uRes;
        #endif
        varying vec2 vAt;
        varying vec3 vWorld;
        varying float vRound;
        varying float vEnd;
        void main() {
          // (How far from the bolt's line, or from its middle for the round one.)
          float d = vRound < 0.5 ? length(vec2(vAt.x, max(abs(vAt.y) - uLen * 0.5, 0.0))) : length(vAt);
          float core = smoothstep(0.2, 0.06, d);
          float glow = (exp(-d * d / 0.09) * 0.9 + exp(-d / 0.36) * 0.4) * (1.0 - smoothstep(uWide * 0.55, uWide, d));
          float k = vRound < 0.5 ? 1.0 - 0.6 * smoothstep(0.9, 1.0, vEnd) : smoothstep(0.85, 0.99, vEnd);
          vec3 c = (uColour * glow * uGlow + vec3(1.0, 0.82, 0.74) * core * uCore) * k;
          #ifdef AFTER_CLOUDS
            // (Drawn after the clouds: behind the world, nothing; behind a cloud, what the cloud lets through.)
            vec2 suv = gl_FragCoord.xy / uRes;
            float here = length(vWorld - cameraPosition);
            if (here > sceneDistance(suv)) discard;
            c *= throughCloud(suv, here, 10.0);
          #endif
          gl_FragColor = vec4(c, 1.0);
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

  update({ nearby, riggedCount }: GunnerDrawList) {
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
      this.bolts.setMatrixAt(i, m.compose(p.set(b.pos[0], b.pos[1], b.pos[2]), q.setFromUnitVectors(Z, d.set(b.vel[0], b.vel[1], b.vel[2]).normalize()), one));
    }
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
