/**
 * The gunners, drawn: a dark figure on each roof with a red lamp over it (to
 * be seen from a distance; orange over one with a launcher), the thin beam it
 * aims along while a shot charges (orange while a launcher locks on), the
 * bolts in flight, and the missiles (small: a dart of a thing, seen mostly by
 * its flame and its smoke, effects.ts).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MUZZLE, type Gunner, type Gunners } from './npcs';

const MAX_BOLTS = 96, MAX_MISSILES = 64;
const RIFLE = new THREE.Color(0xff3020), ROCKET = new THREE.Color(0xff8a14);
/** How big the figures are drawn (1: her size), and how far above the weapon's real height that puts it. */
const SIZE = 2, LIFT = MUZZLE * (SIZE - 1);

export class GunnersView {
  readonly group = new THREE.Group();
  private figures: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private beams: THREE.LineSegments;
  private bolts: THREE.InstancedMesh;
  private missiles: THREE.InstancedMesh;
  private boltMat!: THREE.ShaderMaterial;
  /** The bolts drawn after the clouds (a pass of their own, takram.ts: or the clouds would be laid over their glow), testing the world's depth and the clouds' themselves. */
  drawBoltsAfterClouds(layer: number, uniforms: Record<string, THREE.IUniform>) {
    for (const k of ['tSceneDepth', 'tCloudCol', 'tCloudDist', 'uRes', 'uProjInv']) this.boltMat.uniforms[k] = uniforms[k];
    this.boltMat.depthTest = false;
    this.boltMat.defines = { ...this.boltMat.defines, AFTER_CLOUDS: '' };
    this.boltMat.needsUpdate = true;
    this.bolts.layers.set(layer);
  }
  private index = new Map<Gunner, number>();
  private wasAwake: Gunner[] = [];
  private blink = false;
  private tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), Y: new THREE.Vector3(0, 1, 0), size: new THREE.Vector3(SIZE, SIZE, SIZE), none: new THREE.Vector3(0, 0, 0), flat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2) };

  constructor(readonly npcs: Gunners) {
    const n = npcs.gunners.length;
    // The figure: legs, trunk and head, and the weapon held out ahead (+z).
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
    const figure = mergeGeometries([
      part(new THREE.BoxGeometry(0.22, 0.9, 0.26), -0.16, 0.45, 0), part(new THREE.BoxGeometry(0.22, 0.9, 0.26), 0.16, 0.45, 0),
      part(new THREE.BoxGeometry(0.62, 0.75, 0.36), 0, 1.27, 0),
      part(new THREE.SphereGeometry(0.2, 8, 6), 0, 1.85, 0),
      part(new THREE.BoxGeometry(0.12, 0.14, 1.3), 0.22, MUZZLE, 0.55),
    ])!;
    this.figures = new THREE.InstancedMesh(figure, new THREE.MeshLambertMaterial({ color: 0x23262e }), n);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.4, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
    npcs.gunners.forEach((g, i) => this.lamps.setColorAt(i, g.kind === 'rocket' ? ROCKET : RIFLE));
    this.figures.frustumCulled = false; this.lamps.frustumCulled = false;
    const beamGeo = new THREE.BufferGeometry();
    beamGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    const beamColour = new Float32Array(n * 6);
    npcs.gunners.forEach((g, i) => { const c = g.kind === 'rocket' ? ROCKET : RIFLE; beamColour.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6); });
    beamGeo.setAttribute('color', new THREE.BufferAttribute(beamColour, 3));
    this.beams = new THREE.LineSegments(beamGeo, new THREE.LineBasicMaterial({ vertexColors: true }));
    this.beams.frustumCulled = false;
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
        tSceneDepth: { value: null }, tCloudCol: { value: null }, tCloudDist: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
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
          uniform sampler2D tSceneDepth;
          uniform sampler2D tCloudCol;
          uniform sampler2D tCloudDist;
          uniform vec2 uRes;
          uniform mat4 uProjInv;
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
            float sd = texture2D(tSceneDepth, suv).r;
            if (sd < 1.0) {
              vec4 vp = uProjInv * vec4(suv * 2.0 - 1.0, sd * 2.0 - 1.0, 1.0);
              if (here > length(vp.xyz / vp.w)) discard;
            }
            float ca = texture2D(tCloudCol, suv).a;
            if (ca > 0.01) {
              float front = (texture2D(tCloudDist, suv).x - 6e4 * (1.0 - ca)) / ca;
              c *= 1.0 - ca * smoothstep(front - 10.0, front + 10.0, here);
            }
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
    this.missiles = new THREE.InstancedMesh(missile, new THREE.MeshLambertMaterial({ color: 0x5a5e52 }), MAX_MISSILES);
    this.missiles.frustumCulled = false; this.missiles.count = 0;
    this.group.add(this.figures, this.lamps, this.beams, this.bolts, this.missiles);
    npcs.gunners.forEach((g, i) => this.index.set(g, i));
    for (const g of npcs.gunners) this.place(g, false);
    this.update();
  }

  /** One gunner's figure, lamp and beam, put where it is now. */
  private place(g: Gunner, body: boolean) {
    const i = this.index.get(g)!, { m, q, p } = this.tmp;
    // (Down, the plain figure lies on its back, and its lamp's out.)
    q.setFromAxisAngle(this.tmp.Y, g.yaw);
    if (g.down > 0) q.multiply(this.tmp.flat);
    // (Not yet on top of its building, it isn't anywhere to be drawn: npcs.ts, grounded.)
    const shown = !body && this.npcs.grounded(g);
    this.figures.setMatrixAt(i, m.compose(p.set(g.pos[0], g.pos[1] + (g.down > 0 ? 0.4 : 0), g.pos[2]), q, shown ? this.tmp.size : this.tmp.none));
    this.lamps.setMatrixAt(i, g.down > 0 ? m.makeScale(0, 0, 0) : m.makeTranslation(g.pos[0], g.pos[1] + (body ? 2.6 : 5), g.pos[2]));
    // The aiming beam: from the weapon to her while the shot charges, steady at first and flickering as it's about to fire.
    const pos = this.beams.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = this.npcs.muzzle(g), on = g.sees ? Math.max(g.aim, g.burst > 0 ? 1 : 0) : 0, b = on > 0.02 && (on < 0.65 || this.blink) ? g.at : a;
    pos.setXYZ(i * 2, a[0], a[1] + (body ? 0 : LIFT), a[2]); pos.setXYZ(i * 2 + 1, b[0], b[1], b[2]);
  }

  /** Every gunner put where it is now (once the city's walls are what they stand on, say: npcs.ts, onWalls). */
  placeAll() {
    for (const g of this.npcs.gunners) this.place(g, false);
    this.figures.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true;
    (this.beams.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** (`bodies`: the gunners drawn as rigged characters this frame, so not as plain figures too.) */
  update(bodies?: Set<Gunner>) {
    const { m, q, p } = this.tmp;
    this.blink = Math.floor(performance.now() / 55) % 2 === 0;
    // (Only the ones awake can have moved or be aiming: the rest are as they were last drawn.)
    for (const g of this.wasAwake) if (!this.npcs.awake.includes(g)) this.place(g, false);
    this.wasAwake = this.npcs.awake;
    for (const g of this.npcs.awake) this.place(g, !!bodies?.has(g));
    this.figures.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true;
    (this.beams.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const n = Math.min(this.npcs.bolts.length, MAX_BOLTS), Z = new THREE.Vector3(0, 0, 1), d = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const b = this.npcs.bolts[i];
      this.bolts.setMatrixAt(i, m.compose(p.set(b.pos[0], b.pos[1], b.pos[2]), q.setFromUnitVectors(Z, d.set(b.vel[0], b.vel[1], b.vel[2]).normalize()), one));
    }
    this.bolts.count = n;
    this.bolts.instanceMatrix.needsUpdate = n > 0;
    const k = Math.min(this.npcs.missiles.length, MAX_MISSILES);
    for (let i = 0; i < k; i++) {
      const s = this.npcs.missiles[i];
      this.missiles.setMatrixAt(i, m.compose(p.set(s.pos[0], s.pos[1], s.pos[2]), q.setFromUnitVectors(Z, d.set(s.vel[0], s.vel[1], s.vel[2]).normalize()), one));
    }
    this.missiles.count = k;
    this.missiles.instanceMatrix.needsUpdate = k > 0;
  }
}
