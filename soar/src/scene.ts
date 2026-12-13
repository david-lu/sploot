/** The world drawn as blocks, ground and wisps winding around each updraft. */

import * as THREE from 'three';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { FADE_FROM, FADE_TO } from './paintsky';
import { surfaceShadows } from './shadowColour';
import { type Updraft, type UpdraftPoint, type UpdraftSample, type World, random, rotationRate, sampleUpdraft, updraftWeights } from './world';

// In the foreground, shade darkens the local paint. With distance it picks
// up the skylight, then the whole building fades into the horizon.
/** The sky overhead (deeper, cooler). */
export const SKY = 0x7fb0e8;
/** The air at the horizon, and what the distance fades to (paler, greyer, a touch warm). */
export const HAZE = 0xd6e0e8;
/** The sun's light: warm. The one key light, on the world, her and the clouds alike. */
export const SUN = 0xfff0dc;
/** Cool skylight in the distance. */
export const SKY_FILL = 0x9bb8e0;

export class WorldView {
  readonly group = new THREE.Group();
  private flows: { wisps: THREE.LineSegments; tube?: THREE.Mesh }[] = [];
  private wispMat = wispMaterial();
  private tubeMat = flowMaterial(this.wispMat.uniforms);
  private showTubes = false;
  /** Draw the updrafts among the clouds in takram.ts's SeeThroughPass. */
  drawWispsAfterClouds(layer: number, uniforms: Record<string, THREE.IUniform>) {
    Object.assign(this.wispMat.uniforms, uniforms);
    for (const material of [this.wispMat, this.tubeMat]) {
      material.depthTest = false;
      material.defines.AFTER_CLOUDS = '';
      material.needsUpdate = true;
    }
    for (const { wisps, tube } of this.flows) {
      wisps.layers.set(layer);
      tube?.layers.set(layer);
    }
  }
  /** The world's blocks as plain boxes (hidden once the buildings are drawn in their place: city.ts). */
  blocks!: THREE.InstancedMesh;
  private beacons!: THREE.InstancedMesh;
  private beaconOf: number[] = [];
  private landedShown = 0;

  constructor(readonly world: World) {
    // (With a bottom there's no ground and no floor: the sky goes on all the way down, under the puffs of the sea
    // of cloud, takram.ts and cloudvol.ts.)
    if (world.bottom === undefined) this.addGround();
    this.addBlocks();
    this.addUpdrafts();
  }

  private addGround() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#7fae5d'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#74a454'; g.fillRect(0, 0, 32, 32); g.fillRect(32, 32, 32, 32);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.anisotropy = 8;
    tex.colorSpace = THREE.SRGBColorSpace;
    const tile = 100; // one light and one dark square every 50 m
    tex.repeat.set(this.world.size / tile, this.world.size / tile);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(this.world.size, this.world.size), new THREE.MeshLambertMaterial({ map: tex }));
    ground.material.onBeforeCompile = surfaceShadows;
    ground.rotation.x = -Math.PI / 2;
    this.group.add(ground);
  }

  private addBlocks() {
    const blocks = this.world.blocks;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), blocks.length);
    mesh.material.onBeforeCompile = surfaceShadows;
    this.blocks = mesh;
    // (The buildings: the only things that cast the sun's shadows.)
    mesh.castShadow = mesh.receiveShadow = true;
    const rnd = random(3);
    const m = new THREE.Matrix4(), col = new THREE.Color();
    blocks.forEach((b, i) => {
      const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
      m.makeScale(sx, sy, sz).setPosition((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      mesh.setMatrixAt(i, m);
      if (b.kind === 'tower') col.set(0x5a6070);
      else if (b.kind === 'platform') col.set(0x3d8f9a);
      else col.setHSL(0.07 + rnd() * 0.04, 0.18 + rnd() * 0.12, 0.42 + rnd() * 0.14);
      mesh.setColorAt(i, col);
    });
    this.group.add(mesh);
    this.addPlatformMarks();
  }

  /** Each sky platform: a yellow border on top, and a beacon over it (green once you've landed there). */
  private addPlatformMarks() {
    const plats = this.world.blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.kind === 'platform');
    const edges = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffd23a, emissive: 0x332200 }), plats.length * 4);
    edges.material.onBeforeCompile = surfaceShadows;
    edges.castShadow = edges.receiveShadow = true;
    const m = new THREE.Matrix4();
    plats.forEach(({ b }, k) => {
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, w = b.max[0] - b.min[0], y = b.max[1] + 0.05;
      const t = 1.2;
      edges.setMatrixAt(k * 4, m.makeScale(w, 0.1, t).setPosition(cx, y, b.min[2] + t / 2));
      edges.setMatrixAt(k * 4 + 1, m.makeScale(w, 0.1, t).setPosition(cx, y, b.max[2] - t / 2));
      edges.setMatrixAt(k * 4 + 2, m.makeScale(t, 0.1, w).setPosition(b.min[0] + t / 2, y, cz));
      edges.setMatrixAt(k * 4 + 3, m.makeScale(t, 0.1, w).setPosition(b.max[0] - t / 2, y, cz));
    });
    this.group.add(edges);
    const beam = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0);
    this.beacons = new THREE.InstancedMesh(beam, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }), plats.length);
    plats.forEach(({ b, i }, k) => {
      this.beaconOf.push(i);
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      this.beacons.setMatrixAt(k, m.makeScale(1.6, 140, 1.6).setPosition(cx, b.max[1], cz));
      this.beacons.setColorAt(k, new THREE.Color(0xffd23a));
    });
    this.beacons.renderOrder = 2;
    this.group.add(this.beacons);
  }

  setFlowTubes(on: boolean) { this.showTubes = on; }

  setFlowUnit(k: number) { this.tubeMat.uniforms.uUnit.value = k; }

  /** Lift the cloud palette by half a stop so the wisps stand out through the same tone curve. */
  setWispColours(sun: THREE.ColorRepresentation, shade: THREE.ColorRepresentation) {
    this.wispMat.uniforms.uSun.value.set(sun).multiplyScalar(Math.SQRT2);
    this.wispMat.uniforms.uShade.value.set(shade).multiplyScalar(Math.SQRT2);
  }

  /** Which way the sun is (for the light on the wisps). */
  setWispSun(dir: THREE.Vector3) { this.wispMat.uniforms.uSunDir.value.copy(dir).normalize(); }

  /** How far off (m) the wisps are drawn: they fade out over the last part of it. */
  setWispRange(m: number) { this.wispMat.uniforms.uRange.value = m; }

  /** The beacons over platforms landed on, green. */
  markLanded(landed: Set<number>) {
    if (landed.size === this.landedShown) return;
    this.landedShown = landed.size;
    this.beaconOf.forEach((i, k) => this.beacons.setColorAt(k, new THREE.Color(landed.has(i) ? 0x5be37a : 0xffd23a)));
    this.beacons.instanceColor!.needsUpdate = true;
  }

  private addUpdrafts() {
    for (const u of this.world.updrafts) {
      if (u.points.length < 2) continue;
      const lines = new THREE.LineSegments(wispGeometry(u), this.wispMat);
      lines.renderOrder = 2;
      this.group.add(lines);
      this.flows.push({ wisps: lines });
    }
  }

  update(dt: number, eye?: THREE.Vector3) {
    const { uTime, uRange } = this.wispMat.uniforms;
    uTime.value += dt;
    for (const flow of this.flows) {
      const lines = flow.wisps;
      const visible = !eye || lines.geometry.boundingBox!.distanceToPoint(eye) < uRange.value;
      lines.visible = visible && !this.showTubes;
      // Build only the tubes that come into range while debugging. Reuse them across toggles.
      if (visible && this.showTubes && !flow.tube) {
        const tube = flow.tube = new THREE.Mesh(flowGeometry(lines.geometry), this.tubeMat);
        tube.layers.mask = lines.layers.mask;
        tube.renderOrder = lines.renderOrder;
        this.group.add(tube);
      }
      if (flow.tube) flow.tube.visible = visible && this.showTubes;
    }
  }
}

// Double the visible turns per metre of climb, preserving the sign and the calm centre.
const WISP_TWIST = 2;
const wispSpin = (p: UpdraftPoint) => WISP_TWIST * rotationRate(p, 1);
const twistPerMetre = (p: UpdraftPoint) => Math.abs(wispSpin(p)) / Math.max(1, p.directionIntensity);

/**
 * Carry a perpendicular frame along the curve without adding any twist.
 * Only the air's rotation winds the strokes around it. Travel time gives
 * the shader a continuous phase even when speed changes along the path.
 */
function wispGeometry(u: Updraft): THREE.InstancedBufferGeometry {
  const [x, , z] = u.points[0].pos, rnd = random(Math.floor(x * 7 + z * 13));
  const positions: number[] = [], tangents: number[] = [], normals: number[] = [];
  const flow: number[] = [], spin: number[] = [], indices: number[] = [];
  const normal = new THREE.Vector3(), rotation = new THREE.Quaternion();
  let previous: UpdraftSample | undefined, time = 0, twist = 0, maxWidth = 0;
  const add = (at: number) => {
    const p = sampleUpdraft(u, at), tangent = new THREE.Vector3(...p.tangent), rate = wispSpin(p);
    if (previous) {
      normal.applyQuaternion(rotation.setFromUnitVectors(new THREE.Vector3(...previous.tangent), tangent));
      const a = previous.pos, b = p.pos;
      const ds = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const dt = ds / Math.max(1, (previous.directionIntensity + p.directionIntensity) / 2);
      twist += dt * (spin[spin.length - 1] + rate) / 2;
      time += dt;
      indices.push(spin.length - 1, spin.length);
    } else {
      normal.set(1, 0, 0);
      if (Math.abs(tangent.x) > 0.9) normal.set(0, 0, 1);
      normal.cross(tangent).normalize();
    }
    positions.push(...p.pos);
    tangents.push(...p.tangent);
    normals.push(normal.x * p.width, normal.y * p.width, normal.z * p.width);
    flow.push(time, twist, p.power, p.directionIntensity);
    spin.push(rate);
    maxWidth = Math.max(maxWidth, p.width);
    previous = p;
  };
  for (let i = 0; i < u.points.length - 1; i++) {
    const a = u.points[i], b = u.points[i + 1];
    const ds = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    // Keep tight corkscrews smooth by sampling about every seven degrees or nine metres.
    const twist = ds * Math.max(twistPerMetre(a), twistPerMetre(b));
    const steps = Math.max(1, Math.ceil(ds / 9), Math.ceil(twist / 0.12));
    for (let j = 0; j < steps; j++) add(i + j / steps);
  }
  add(u.points.length - 1);

  // Reuse the same centreline for every stroke. Each has a fine centre and two soft edges.
  const count = 14, strokes: number[] = [];
  // Space the strokes in travel time, with a similar average length on fast jets and slow thermals.
  // Scale the gap with the stroke so neighbouring tails stay distinct.
  const meanSpeed = u.points.reduce((sum, p) => sum + p.directionIntensity, 0) / u.points.length;
  for (let k = 0; k < count; k++) {
    const radius = 0.76 + 0.21 * rnd(), seed = rnd(), angle = (k + rnd() * 0.65) * 2 * Math.PI / count;
    for (const edge of [0, -1, 1]) strokes.push(radius, angle, seed, edge);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(tangents, 3));
  geo.setAttribute('aNormal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  geo.setAttribute('aSpin', new THREE.Float32BufferAttribute(spin, 1));
  geo.setAttribute('aStroke', new THREE.InstancedBufferAttribute(new Float32Array(strokes), 4));
  geo.setAttribute('aPeriod', new THREE.InstancedBufferAttribute(
    new Float32Array(Array.from({ length: count }, () => (285 + 165 * rnd()) / Math.max(1, meanSpeed))), 1, false, 3));
  geo.instanceCount = strokes.length / 4;
  geo.setIndex(indices);
  geo.computeBoundingBox();
  geo.boundingBox!.expandByScalar(maxWidth);
  geo.boundingSphere = geo.boundingBox!.getBoundingSphere(new THREE.Sphere());
  return geo;
}

const UPDRAFT_VISIBILITY = /* glsl */ `
  uniform float uRange;
  varying vec3 vWorld;
  #ifdef AFTER_CLOUDS
    #include <logdepthbuf_pars_fragment>
    ${CLOUD_VISIBILITY_GLSL}
    uniform vec2 uRes;
    uniform float hazeBeta, hazeFar, inCloud;
  #endif
  float rangeFade(float here) {
    return 1.0 - smoothstep(uRange * 0.65, uRange, here);
  }
  float visibility(float here) {
    float a = 1.0;
    #ifdef AFTER_CLOUDS
      vec2 uv = gl_FragCoord.xy / uRes;
      if (here > sceneDistance(uv)) discard;
      a *= exp(-hazeBeta * here) * (1.0 - smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, here));
      a *= mix(1.0, exp(-here / 60.0), inCloud);
      a *= throughCloud(uv, here, 30.0);
    #endif
    return a;
  }`;

function wispMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uRange: { value: 2500 }, uUnit: { value: 1 },
      uSun: { value: new THREE.Color('#fff6e4') },
      uShade: { value: new THREE.Color('#6aa6f0') },
      uSunDir: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
      uRes: { value: new THREE.Vector2(1600, 900) },
    },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform vec2 uRes;
      uniform float uTime;
      uniform vec3 uSunDir;
      attribute vec3 aTan, aNormal; // axis and a perpendicular vector of length width
      attribute vec4 aFlow;         // travel time, integrated twist, fade at ends, axial speed
      attribute float aPeriod;      // typical time between wisps on this path
      attribute float aSpin;        // signed angular speed at the edge
      attribute vec4 aStroke;       // radius fraction, starting angle, phase seed, edge
      varying vec3 vWorld;
      varying vec4 vWisp;
      varying vec2 vSweep;
      varying float vEdge, vLight;
      void main() {
        // A fixed corkscrew in the local normal plane. Only the stroke along it moves.
        float rate = aSpin * aStroke.x;
        float angle = aStroke.y + aFlow.y * aStroke.x;
        vec3 radial = aStroke.x * (aNormal * cos(angle) + cross(aTan, aNormal) * sin(angle));
        vWorld = position + radial;
        // Wisps climb at half speed. A highlight follows the same helix at full speed.
        float travel = aFlow.x - 0.5 * uTime;
        vWisp = vec4(travel / aPeriod + 7.0 * aStroke.z, aStroke.z, aFlow.z, min(1.0, aFlow.w / 120.0));
        vEdge = abs(aStroke.w);
        vec3 swirl = rate * cross(aTan, radial);
        float rise = max(1.0, aFlow.w);
        vec3 direction = normalize(aTan * rise + swirl);
        // Emphasise the sweep where the path turns, leaving straight air alone.
        vSweep.x = 3.0 * (aFlow.x - uTime) / aPeriod + aStroke.z;
        vSweep.y = smoothstep(0.0, 0.45, length(swirl) / rise);
        // Keep the far side cooler and fainter so the corkscrew reads in depth.
        float front = dot(radial, normalize(cameraPosition - position)) / max(length(radial), 0.001);
        vLight = 0.5 + 0.35 * front + 0.15 * abs(dot(direction, uSunDir));
        vec4 c = viewMatrix * vec4(vWorld, 1.0);
        vec3 d = mat3(viewMatrix) * direction;
        vec2 forward = d.xy * -c.z + c.xy * d.z;
        vec2 across = vec2(-forward.y, forward.x) / max(length(forward), 0.0001);
        float pixels = mix(0.55, 0.9, aStroke.z);
        // Include the outer half-pixel of each one-pixel edge line in the stroke width.
        pixels = (pixels + 0.5) * 1.3 - 0.5;
        gl_Position = projectionMatrix * c;
        gl_Position.xy += across * aStroke.w * pixels * 2.0 * gl_Position.w / uRes;
      }`,
    fragmentShader: /* glsl */ `
      ${UPDRAFT_VISIBILITY}
      uniform vec3 uSun, uShade;
      varying vec4 vWisp;
      varying vec2 vSweep;
      varying float vEdge, vLight;
      // Stable per moving stroke, including while it crosses a centreline point.
      vec3 variation(float cell, float seed) {
        vec3 p = fract(vec3(cell, seed, cell + seed) * vec3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yxz + 33.33);
        return fract((p.xxy + p.yxx) * p.zyx);
      }
      void main() {
        float here = length(vWorld - cameraPosition);
        float fade = vWisp.z * smoothstep(6.0, 45.0, here) * rangeFade(here);
        // A denser pattern has shorter cells. Compensate so length stays independent of spacing.
        const float density = 1.2, lengthScale = 1.5;
        float phase = vWisp.x * density;
        vec3 random = variation(floor(phase), vWisp.y);
        float span = mix(0.19, 0.48, random.x) * density * lengthScale;
        float start = 0.06 + random.y * (0.88 - span);
        float x = (fract(phase) - start) / span;
        float tail = smoothstep(0.0, 0.6, x);
        float stroke = tail * (1.0 - smoothstep(0.72, 1.0, x));
        // Keep the heads legible up close and thin out overlapping strokes in the distance.
        float near = 1.0 - smoothstep(300.0, 1550.0, here);
        float strength = (0.18 + 1.35 * near) * (0.82 + 0.30 * vWisp.w) * mix(0.78, 1.0, random.z);
        float edge = (0.12 + 0.38 * near) * stroke * (0.45 + 0.55 * random.x);
        // Subtract the squared crest's mean (3/8) to redistribute light along the wisp.
        float crest = 0.5 + 0.5 * cos(6.2831853 * vSweep.x);
        float sweep = vSweep.y * (crest * crest - 0.375);
        float a = min(1.0, fade * stroke * strength * (0.65 + 0.55 * vLight) * mix(1.0, edge, vEdge) * (1.0 + sweep));
        vec3 colour = mix(uShade, uSun, 0.1 + 0.45 * vLight + 0.45 * tail) * (1.0 + 0.85 * sweep);
        if (a < 0.003) discard;
        gl_FragColor = vec4(colour, a * visibility(here));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// Repeat one strip around the axis, drawing whole shells from the rim inwards
// so the blend order stays the same all the way around a bend.
const SHELLS = [1, 0.76, 0.49, 0.33, 0.21, 0.09];
const SIDES = 32;
function flowGeometry(path: THREE.BufferGeometry) {
  const { position, aNormal, aTan, aFlow, aSpin } = path.attributes;
  const geo = new THREE.InstancedBufferGeometry();
  const attribute = (name: string, size: number) => {
    const attr = new THREE.BufferAttribute(new Float32Array(position.count * 2 * size), size);
    geo.setAttribute(name, attr);
    return attr;
  };
  const centre = attribute('position', 3), normal = attribute('aNormal', 3), tangent = attribute('aTan', 3);
  const flow = attribute('aFlow', 4), outer = attribute('aOuter', 3), inner = attribute('aInner', 3);
  const indices: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const width = Math.hypot(aNormal.getX(i), aNormal.getY(i), aNormal.getZ(i));
    const power = aFlow.getZ(i), spin = aSpin.getX(i) / WISP_TWIST;
    // The two wind components are perpendicular. Undo the wisps' exaggerated rotation.
    const speeds = SHELLS.map(r => {
      const { axial, sideways } = updraftWeights(width, power, r * width);
      return Math.hypot(axial * aFlow.getW(i), sideways * spin * width * r * r);
    });
    const j = 2 * i;
    if (i > 0) indices.push(j - 2, j - 1, j, j, j - 1, j + 1);
    for (let v = j; v <= j + 1; v++) {
      centre.setXYZ(v, position.getX(i), position.getY(i), position.getZ(i));
      normal.setXYZ(v, aNormal.getX(i), aNormal.getY(i), aNormal.getZ(i));
      tangent.setXYZ(v, aTan.getX(i), aTan.getY(i), aTan.getZ(i));
      flow.setXYZW(v, aFlow.getX(i), aFlow.getY(i) / WISP_TWIST, power, v - j);
      outer.setXYZ(v, speeds[0], speeds[1], speeds[2]);
      inner.setXYZ(v, speeds[3], speeds[4], speeds[5]);
    }
  }
  geo.setIndex(indices);
  geo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(new Float32Array(SHELLS), 1, false, SIDES));
  geo.instanceCount = SIDES * SHELLS.length;
  geo.boundingBox = path.boundingBox;
  geo.boundingSphere = path.boundingSphere;
  return geo;
}

function flowMaterial(uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    defines: { SIDES },
    vertexShader: /* glsl */ `
      attribute vec3 aTan, aNormal;
      attribute vec4 aFlow;           // travel time, twist, end fade, side of strip
      attribute vec3 aOuter, aInner;  // speed (m/s) at each radius from rim to core
      attribute float aRadius;
      varying vec3 vWorld, vRadial;
      varying vec4 vFlow;
      varying float vRadius;
      void main() {
        int shell = gl_InstanceID / SIDES;
        float speed = shell < 3 ? aOuter[shell] : aInner[shell - 3];
        float angle = (float(gl_InstanceID % SIDES) + aFlow.w) * 6.2831853 / float(SIDES);
        vRadial = aNormal * cos(angle) + cross(aTan, aNormal) * sin(angle);
        vRadius = aRadius;
        vWorld = position + vRadius * vRadial;
        vFlow = vec4(aFlow.x, angle - aFlow.y * vRadius, aFlow.z, speed);
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${UPDRAFT_VISIBILITY}
      uniform float uTime, uUnit;
      varying vec3 vRadial;
      varying vec4 vFlow;
      varying float vRadius;
      // A fixed speed scale lets two different updrafts be compared side by side.
      vec3 heat(float speed) {
        vec3 colour = mix(vec3(0.005, 0.06, 0.85), vec3(0.0, 0.85, 0.65), smoothstep(0.0, 14.0, speed));
        colour = mix(colour, vec3(1.0, 0.65, 0.005), smoothstep(14.0, 40.0, speed));
        return mix(colour, vec3(1.25, 0.005, 0.002), smoothstep(40.0, 100.0, speed));
      }
      void main() {
        vec3 toEye = cameraPosition - vWorld;
        float here = length(toEye);
        float fade = vFlow.z * smoothstep(2.0, 22.0, here) * rangeFade(here);
        if (fade < 0.003) discard;
        // Keep a clear view through the far wall when flying inside the tube.
        fade *= gl_FrontFacing ? 1.0 : mix(0.16, 0.55, smoothstep(15.0, 160.0, here));
        float a = mix(0.61, 0.12, smoothstep(0.08, 0.46, vRadius));
        vec3 colour = heat(vFlow.w);
        float facing = abs(dot(normalize(vRadial), normalize(toEye)));
        // Bright bands travel up the outer wall, following the signed twist of the current.
        if (vRadius > 0.99) {
          float rim = 1.0 - smoothstep(0.0, 0.42, facing);
          float wave = 0.5 + 0.5 * cos(3.1415927 * (vFlow.x - uTime));
          float streak = 0.5 + 0.5 * cos(6.0 * vFlow.y);
          float band = pow(wave, 56.0) * (0.52 + 0.48 * streak);
          a += 0.40 * rim + 0.48 * band;
          colour += vec3(0.48, 1.28, 1.50) * band;
        } else {
          // Soften the inner silhouettes to blend between neighbouring speeds.
          a *= mix(0.08, 1.0, smoothstep(0.0, 0.88, facing));
        }
        gl_FragColor = vec4(colour * uUnit, a * fade * visibility(here));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
