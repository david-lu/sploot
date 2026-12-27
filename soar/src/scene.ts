/** Ground, platform markers and wisps winding around each updraft. City draws the buildings. */

import * as THREE from 'three';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { CLOUD_HAZE_GLSL } from './cloudHaze';
import { HAZE_GLSL } from './haze';
import { FADE_FROM, FADE_TO } from './paintsky';
import { surfaceShadows } from './shadowColour';
import { type Updraft, type UpdraftPoint, type UpdraftSample, type World, random, rotationRate, sampleUpdraft } from './world';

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

// Metres from the nearest edge of the updraft's bounds. Keep the full path
// close by, then join every second, third or fifth sample as it recedes.
const WISP_LODS = [{ distance: 400, step: 2 }, { distance: 1000, step: 3 }, { distance: 2200, step: 5 }];
/** Camera distance in metres over which bright nearby wisps fade to the distant opacity. */
export const WISP_FADE = { start: 320, end: 1350 } as const;

export class WorldView {
  readonly group = new THREE.Group();
  private flows: { wisps: THREE.Mesh; levels: THREE.InstancedBufferGeometry[]; level: number; tube?: THREE.Mesh }[] = [];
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
  private beacons?: THREE.InstancedMesh;
  private beaconOf: number[] = [];
  private landedShown = 0;

  constructor(readonly world: World) {
    // (With a bottom there's no ground and no floor: the sky goes on all the way down, under the puffs of the sea
    // of cloud, takram.ts and cloudvol.ts.)
    if (world.bottom === undefined) this.addGround();
    this.addPlatformMarks();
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

  /** Each sky platform: a yellow border on top, and a beacon over it (green once you've landed there). */
  private addPlatformMarks() {
    const plats = this.world.blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.kind === 'platform');
    if (!plats.length) return;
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
    const beacons = new THREE.InstancedMesh(beam, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }), plats.length);
    plats.forEach(({ b, i }, k) => {
      this.beaconOf.push(i);
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      beacons.setMatrixAt(k, m.makeScale(1.6, 140, 1.6).setPosition(cx, b.max[1], cz));
      beacons.setColorAt(k, new THREE.Color(0xffd23a));
    });
    this.beacons = beacons;
    beacons.renderOrder = 2;
    this.group.add(beacons);
  }

  setFlowTubes(on: boolean) { this.showTubes = on; }

  setFlowDisplay(unit: number, pixelRatio: number) {
    this.tubeMat.uniforms.uUnit.value = unit;
    this.tubeMat.uniforms.uPixelRatio.value = pixelRatio;
  }

  /** Lift the cloud palette by half a stop so the wisps stand out through the same tone curve. */
  setWispColours(sun: THREE.ColorRepresentation, shade: THREE.ColorRepresentation) {
    this.wispMat.uniforms.uSun.value.set(sun).multiplyScalar(Math.SQRT2);
    this.wispMat.uniforms.uShade.value.set(shade).multiplyScalar(Math.SQRT2);
  }

  /** Which way the sun is (for the light on the wisps). */
  setWispSun(dir: THREE.Vector3) { this.wispMat.uniforms.uSunDir.value.copy(dir).normalize(); }

  fullWisps = false;

  /** How far off (m) the wisps are drawn: they fade out over the last part of it. */
  setWispRange(m: number, percent = 100) {
    // Keep the nearby lift cues. Cull at the same distance the shader
    // fades to zero. Leave the debug tubes at the requested range.
    this.wispMat.uniforms.uRange.value = this.showTubes ? m : Math.min(m, Math.max(900, m * percent / 100));
  }

  /** Leave nearby wind cues legible while quieting the view across the city. */
  setDistantWisps(opacity: number) {
    this.wispMat.uniforms.uDistantOpacity.value = THREE.MathUtils.clamp(opacity, 0, 1);
  }

  /** The beacons over platforms landed on, green. */
  markLanded(landed: Set<number>) {
    const beacons = this.beacons;
    if (!beacons || landed.size === this.landedShown) return;
    this.landedShown = landed.size;
    this.beaconOf.forEach((i, k) => beacons.setColorAt(k, new THREE.Color(landed.has(i) ? 0x5be37a : 0xffd23a)));
    beacons.instanceColor!.needsUpdate = true;
  }

  private addUpdrafts() {
    for (const u of this.world.updrafts) {
      if (u.points.length < 2) continue;
      const path = wispGeometry(u);
      const levels = [path, ...WISP_LODS.map(({ step }) => coarserWisps(path, step))];
      const wisps = new THREE.Mesh(path, this.wispMat);
      // The paths are in world space. A sphere around a tall column can
      // include the camera even when its whole width lies out of view.
      wisps.intersectsFrustum = frustum => frustum.intersectsBox(path.boundingBox!);
      wisps.renderOrder = 2;
      this.group.add(wisps);
      this.flows.push({ wisps, levels, level: 0 });
    }
  }

  update(dt: number, eye?: THREE.Vector3) {
    const { uTime, uRange, uDistantOpacity } = this.wispMat.uniforms;
    uTime.value += dt;
    const range = uDistantOpacity.value === 0 ? Math.min(uRange.value, WISP_FADE.end) : uRange.value;
    for (const flow of this.flows) {
      const wisps = flow.wisps;
      const distance = eye ? wisps.geometry.boundingBox!.distanceToPoint(eye) : 0;
      const visible = distance < uRange.value;
      wisps.visible = !this.showTubes && distance < range;
      if (wisps.visible) {
        // Leave a margin on the way back in so a small camera movement can't flicker between levels.
        let level = this.fullWisps ? 0 : flow.level;
        while (!this.fullWisps && level < WISP_LODS.length && distance >= WISP_LODS[level].distance) level++;
        while (level > 0 && distance < WISP_LODS[level - 1].distance * 0.9) level--;
        wisps.geometry = flow.levels[level];
        flow.level = level;
      }
      // Build only the tubes that come into range while debugging. Reuse them across toggles.
      if (visible && this.showTubes && !flow.tube) {
        const tube = flow.tube = new THREE.Mesh(flowGeometry(flow.levels[0]), this.tubeMat);
        tube.intersectsFrustum = wisps.intersectsFrustum;
        tube.layers.mask = wisps.layers.mask;
        tube.renderOrder = wisps.renderOrder;
        this.group.add(tube);
      }
      if (flow.tube) flow.tube.visible = visible && this.showTubes;
    }
  }
}

const STRANDS = 12, WISP_SIDES = 2, PITCH_RADIUS = 0.94;

/** Keep the same pitch at every depth so the inner wisps don't drift across the outer ones. */
function winding(p: UpdraftPoint) {
  return 2.1 * rotationRate(p, PITCH_RADIUS) / Math.max(1, p.directionIntensity);
}

/** Cover the full range in every updraft, shuffling each property independently
 * so the brightest wisps don't always land at the same angle or depth. */
function wispAttribute(rnd: () => number, sample: (t: number) => number) {
  const values = new Float32Array(STRANDS);
  for (let i = 0; i < STRANDS; i++) {
    const t = (i + rnd()) / STRANDS;
    const j = Math.floor(rnd() * (i + 1));
    values[i] = values[j];
    values[j] = sample(t);
  }
  return new THREE.InstancedBufferAttribute(values, 1, false, WISP_SIDES);
}

/** Transport a perpendicular frame along the curve without adding any roll.
 * Each sample supplies both sides of a strip. Split each wisp along its bright centre. */
function wispGeometry(u: Updraft): THREE.InstancedBufferGeometry {
  const [x, , z] = u.points[0].pos, rnd = random(Math.floor(x * 7 + z * 13));
  const positions: number[] = [], tangents: number[] = [], normals: number[] = [];
  const flow: number[] = [];
  const normal = new THREE.Vector3(), rotation = new THREE.Quaternion();
  let previous: UpdraftSample | undefined, time = 0, twist = 0, slope = 0, maxWidth = 0;
  const add = (at: number) => {
    const p = sampleUpdraft(u, at), tangent = new THREE.Vector3(...p.tangent), nextSlope = winding(p);
    if (previous) {
      normal.applyQuaternion(rotation.setFromUnitVectors(new THREE.Vector3(...previous.tangent), tangent));
      const a = previous.pos, b = p.pos;
      const ds = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      time += ds / Math.max(1, (previous.directionIntensity + p.directionIntensity) / 2);
      twist += ds * (slope + nextSlope) / 2;
    } else {
      normal.set(1, 0, 0);
      if (Math.abs(tangent.x) > 0.9) normal.set(0, 0, 1);
      normal.cross(tangent).normalize();
    }
    for (let side = 0; side < 2; side++) {
      positions.push(...p.pos);
      tangents.push(...p.tangent);
      normals.push(normal.x * p.width, normal.y * p.width, normal.z * p.width);
      flow.push(time, twist, p.power, p.directionIntensity);
    }
    maxWidth = Math.max(maxWidth, p.width);
    previous = p;
    slope = nextSlope;
  };
  for (let i = 0; i < u.points.length - 1; i++) {
    const a = u.points[i], b = u.points[i + 1];
    const ds = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    // Sample tight turns often enough to keep the strips smooth.
    const turn = ds * Math.max(Math.abs(winding(a)), Math.abs(winding(b)));
    const steps = Math.max(1, Math.ceil(ds / 9), Math.ceil(turn / 0.1));
    for (let j = 0; j < steps; j++) add(i + j / steps);
  }
  add(u.points.length - 1);

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(tangents, 3));
  geo.setAttribute('aNormal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  // The average length of a travelling stroke stays similar on fast jets and slow thermals.
  const meanSpeed = u.points.reduce((sum, p) => sum + p.directionIntensity, 0) / u.points.length;
  geo.instanceCount = STRANDS * WISP_SIDES;
  geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(new Float32Array([meanSpeed / 220, rnd()]), 2, false, geo.instanceCount));
  // Sample equal areas up to 30% of the diameter in from the rim.
  const inner = 1 - 2 * 0.30;
  geo.setAttribute('aRadius', wispAttribute(rnd, area => Math.sqrt(inner * inner + (1 - inner * inner) * area)));
  // Two faint paths, three bright ones, and a gradual spread between them.
  geo.setAttribute('aOpacity', wispAttribute(rnd, t => 0.3 + 0.6 * THREE.MathUtils.smoothstep(t, 2 / STRANDS, 1 - 3 / STRANDS)));
  geo.setIndex(wispIndices(geo.attributes.position.count, 1));
  geo.computeBoundingBox();
  geo.boundingBox!.expandByScalar(maxWidth);
  geo.boundingSphere = geo.boundingBox!.getBoundingSphere(new THREE.Sphere());
  return geo;
}

function wispIndices(vertices: number, step: number) {
  const indices: number[] = [];
  const end = vertices - 2;
  for (let i = 0; i < end; i += 2 * step) {
    const j = Math.min(end, i + 2 * step);
    indices.push(i, i + 1, j, j, i + 1, j + 1);
  }
  return indices;
}

// Only the index buffer changes. All levels share the same vertex data, so
// winding, travel time and the random variation of each strand stay in sync.
function coarserWisps(path: THREE.InstancedBufferGeometry, step: number) {
  const geo = new THREE.InstancedBufferGeometry();
  for (const [key, attribute] of Object.entries(path.attributes)) geo.setAttribute(key, attribute);
  geo.instanceCount = path.instanceCount;
  geo.boundingBox = path.boundingBox;
  geo.boundingSphere = path.boundingSphere;
  geo.setIndex(wispIndices(path.attributes.position.count, step));
  return geo;
}

const UPDRAFT_SURFACE = /* glsl */ `
  attribute vec3 aTan, aNormal;
  attribute vec4 aFlow; // travel time, integrated twist, end fade, axial speed
  attribute float aRadius;
  varying vec3 vWorld, vRadial, vFlow;
  float stripFraction() {
    return float(gl_InstanceID % SIDES + gl_VertexID % 2) / float(SIDES);
  }
  void surface(float angle, float across) {
    vRadial = aNormal * cos(angle) + cross(aTan, aNormal) * sin(angle);
    vWorld = position + aRadius * vRadial;
    vFlow = vec3(aFlow.x, across, aFlow.z);
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  }`;

const UPDRAFT_VISIBILITY = /* glsl */ `
  uniform float uRange;
  varying vec3 vWorld;
  #ifdef AFTER_CLOUDS
    #include <logdepthbuf_pars_fragment>
    ${CLOUD_VISIBILITY_GLSL}
    ${HAZE_GLSL}
    ${CLOUD_HAZE_GLSL}
    uniform vec2 uRes;
    uniform float hazeBeta, hazeFar;
  #endif
  float rangeFade(float here) {
    return 1.0 - smoothstep(uRange * 0.65, uRange, here);
  }
  float visibility(float here) {
    float a = 1.0;
    #ifdef AFTER_CLOUDS
      vec2 uv = gl_FragCoord.xy / uRes;
      if (here >= hazeFar * ${FADE_TO.toFixed(3)} || here > sceneDistance(uv)) discard;
      // Avoid tracing both volumes for strands behind opaque cloud.
      float transmission = throughCloud(uv, here, 30.0);
      if (transmission <= 0.0) discard;
      vec3 ray = (vWorld - cameraPosition) / max(here, 1e-5);
      float away = hazeAway(ray);
      float scale = hazeHeightScale(cameraPosition.y, ray.y * here, hazeRate(away));
      float air = hazeDepth(hazeSpan(here, false), here, hazeBeta, scale);
      if (hazeAwayCount >= 0 && away > 0.0) air = mix(air, hazeDepth(hazeSpan(here, true), here, hazeBeta, scale), away);
      float mist = cloudHazePath(cameraPosition, ray, here, away).x + upperHazePath(cameraPosition.y, ray.y, here).x;
      a *= exp(-(air + mist)) * (1.0 - smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, here));
      a *= 1.0 - cloudFogAmount(cameraPosition, ray, here);
      a *= transmission;
    #endif
    return a;
  }`;

function wispMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uRange: { value: 2500 }, uUnit: { value: 1 }, uPixelRatio: { value: 1 },
      uDistantOpacity: { value: 1 },
      uSun: { value: new THREE.Color('#fff6e4') },
      uShade: { value: new THREE.Color('#6aa6f0') },
      uSunDir: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
      uRes: { value: new THREE.Vector2(1600, 900) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    defines: { STRANDS, SIDES: WISP_SIDES },
    vertexShader: /* glsl */ `
      ${UPDRAFT_SURFACE}
      attribute vec2 aTiming;
      attribute float aOpacity;
      uniform float uTime;
      varying vec2 vTravel;
      flat varying vec3 vStrand;
      void main() {
        float id = float(gl_InstanceID / SIDES);
        float n = id + aTiming.y;
        float offset = 0.70 * (fract(0.37 * n * n * n) - 0.5);
        float breadth = mix(0.9, 1.55, fract(0.43 * n * n)) + 0.74 * smoothstep(0.65, 0.9, aOpacity);
        float x = 0.4 * (stripFraction() - 0.5);
        surface(aFlow.y + (id + offset + breadth * x) * 6.2831853 / float(STRANDS), x);
        vStrand = vec3(id, n, aOpacity);
        vTravel = (aFlow.x - uTime * vec2(0.415, 0.78)) * aTiming.x + aTiming.y;
      }`,
    fragmentShader: /* glsl */ `
      ${UPDRAFT_VISIBILITY}
      uniform vec3 uSun, uShade, uSunDir;
      uniform float uDistantOpacity;
      varying vec3 vRadial, vFlow;
      varying vec2 vTravel;
      flat varying vec3 vStrand;
      // A soft stroke: densest along its centre and thinning all the way to its edge, with no flat
      // middle or crisp rim. A pixel of softness keeps thin, distant strokes from reading as hard
      // lines, and subpixel lines fade.
      float stroke(float x, float width, float pixel) {
        float edge = smoothstep(0.0, width + pixel, abs(x));
        return (1.0 - edge) * (1.0 - edge) * min(1.0, 2.0 * width / pixel);
      }
      void main() {
        float here = length(cameraPosition - vWorld);
        float fade = vFlow.z * smoothstep(2.0, 20.0, here) * rangeFade(here);
        float pixel = max(0.0001, fwidth(vFlow.y));
        float id = vStrand.x, n = vStrand.y;
        float x = vFlow.y;
        float near = 1.0 - smoothstep(${WISP_FADE.start}.0, ${WISP_FADE.end}.0, here);
        float opacity = vStrand.z * mix(1.0, uDistantOpacity, 1.0 - near);
        // The stroke is clamped to one before its opacity and fade.
        if (opacity * fade < 0.003 || abs(x) > 0.15 + pixel) discard;

        // Each moving wisp has a different length. Fade to zero before the next one.
        float seed = fract(0.318 + id * 0.618034);
        float sail = smoothstep(0.65, 0.9, vStrand.z);
        float travel = vTravel.x * (0.8 + 0.4 * seed) + seed;
        float lengthSeed = fract((floor(travel) + n) * 0.7548777);
        float phase = fract(travel) / mix(0.40, 0.88, lengthSeed);
        if (phase >= 1.0) discard;
        float pulse = smoothstep(0.0, 0.56, phase) * (1.0 - smoothstep(0.67, 1.0, phase));
        float glint = pow(0.5 + 0.5 * cos(6.2831853 * (1.45 * vTravel.y + id * 0.36)), 4.0);
        // A thin sun-facing seam sweeps through the broad wash. Its
        // broken second edge catches the light a little behind the tip.
        x -= (phase - 0.5) * 0.07;
        float width = mix(0.035, 0.143, pulse);
        float mist = stroke(x, width, pixel);
        float core = stroke(x + 0.26 * width, 0.31 * width + min(0.025, 0.45 * pixel), pixel);
        float split = stroke(x - 0.55 * width, 0.13 * width, pixel) * sail * glint;
        float a = (0.42 * mist + 0.78 * core + 0.58 * split) * pulse * (1.0 + 0.24 * glint);

        // An outside view sees the far wall through the near one. Inside, keep that wall legible.
        if (!gl_FrontFacing) a *= mix(1.0, 0.16, smoothstep(85.0, 300.0, here));
        a *= 1.0 - 0.37 * smoothstep(320.0, 1700.0, here);
        a = min(1.0, a) * opacity;
        if (a * fade < 0.003) discard;
        float light = 0.5 + 0.5 * dot(normalize(vRadial), uSunDir);
        vec3 wash = mix(uShade, uSun, 0.24 + 0.36 * light) * vec3(0.65, 1.18, 1.45);
        vec3 pearl = mix(uSun, vec3(dot(uSun, vec3(0.3, 0.6, 0.1))), 0.52);
        vec3 colour = mix(wash, pearl, min(1.0, 0.72 * core + 0.22 * pulse + split));
        colour *= 1.08 + 0.92 * core + 0.65 * glint + 0.64 * split;
        gl_FragColor = vec4(colour, a * fade * visibility(here));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// One draw per spline. Each instance is a step along the path or a ring.
// Narrow screen-facing strips give the wires a consistent width even on
// devices that only support one-pixel WebGL lines.
const TUBE_SIDES = 8;
function flowGeometry(path: THREE.BufferGeometry) {
  const geo = new THREE.InstancedBufferGeometry();
  const corners: number[] = [], indices: number[] = [];
  for (let rail = 0; rail <= TUBE_SIDES; rail++) {
    const angle = rail === TUBE_SIDES ? -1 : rail * 2 * Math.PI / TUBE_SIDES;
    const i = rail * 4;
    corners.push(0, -1, angle, 0, 1, angle, 1, -1, angle, 1, 1, angle);
    indices.push(i, i + 2, i + 1, i + 2, i + 3, i + 1);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  geo.setIndex(indices);

  // Store both endpoint frames once for all eight rails and the centreline.
  // A ring joins a frame to itself rotated by one side, once per second of flow.
  const { position, aNormal, aTan, aFlow } = path.attributes;
  const frames: number[] = [];
  const end = (i: number, turn = 0) => {
    for (const a of [position, aNormal, aTan]) frames.push(a.getX(i), a.getY(i), a.getZ(i));
    frames.push(aFlow.getX(i), aFlow.getY(i) + turn, aFlow.getZ(i), aFlow.getW(i));
  };
  let nextRing = 1;
  for (let i = 0; i < aFlow.count - 2; i += 2) {
    end(i);
    end(i + 2);
    if (aFlow.getX(i) >= nextRing) {
      end(i);
      end(i, 2 * Math.PI / TUBE_SIDES);
      nextRing++;
    }
  }
  const frameSize = 3 + 3 + 3 + 4;
  const data = new THREE.InstancedInterleavedBuffer(new Float32Array(frames), 2 * frameSize);
  for (const [suffix, offset] of [['A', 0], ['B', frameSize]] as const) {
    geo.setAttribute('centre' + suffix, new THREE.InterleavedBufferAttribute(data, 3, offset));
    geo.setAttribute('normal' + suffix, new THREE.InterleavedBufferAttribute(data, 3, offset + 3));
    geo.setAttribute('tangent' + suffix, new THREE.InterleavedBufferAttribute(data, 3, offset + 6));
    geo.setAttribute('flow' + suffix, new THREE.InterleavedBufferAttribute(data, 4, offset + 9));
  }
  geo.instanceCount = data.count;
  geo.boundingBox = path.boundingBox;
  geo.boundingSphere = path.boundingSphere;
  return geo;
}

function flowMaterial(uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec3 centreA, centreB, normalA, normalB, tangentA, tangentB;
      attribute vec4 flowA, flowB;
      uniform vec2 uRes;
      uniform float uPixelRatio;
      varying vec3 vWorld, vFlow, vColour;
      varying vec2 vStroke;
      vec3 wire(vec3 centre, vec3 radial, vec3 axis, float twist) {
        if (position.z < 0.0) return centre;
        float angle = twist + position.z;
        return centre + radial * cos(angle) + cross(axis, radial) * sin(angle);
      }
      vec3 heat(float speed) {
        vec3 colour = mix(vec3(0.005, 0.06, 0.85), vec3(0.0, 0.85, 0.65), smoothstep(0.0, 14.0, speed));
        colour = mix(colour, vec3(1.0, 0.65, 0.005), smoothstep(14.0, 40.0, speed));
        return mix(colour, vec3(1.25, 0.005, 0.002), smoothstep(40.0, 100.0, speed));
      }
      void main() {
        vec3 a = wire(centreA, normalA, tangentA, flowA.y);
        vec3 b = wire(centreB, normalB, tangentB, flowB.y);
        vec4 ca = projectionMatrix * viewMatrix * vec4(a, 1.0);
        vec4 cb = projectionMatrix * viewMatrix * vec4(b, 1.0);
        // Homogeneous difference stays finite when a wire crosses the eye plane.
        vec2 delta = (cb.xy * ca.w - ca.xy * cb.w) * uRes;
        vec2 side = vec2(-delta.y, delta.x) / max(length(delta), 1e-6);
        vec4 clip = mix(ca, cb, position.x);
        float rim = step(0.0, position.z);
        // Allow half a pixel on either edge for antialiasing. Multiplying by w
        // keeps the lateral distance linear on screen after interpolation.
        float extent = mix(1.9, 1.5, rim) * uPixelRatio + 0.5;
        vStroke = vec2(position.y * extent * clip.w, extent);
        clip.xy += side * vStroke.x * 2.0 / uRes;
        gl_Position = clip;
        vWorld = mix(a, b, position.x);
        vec4 flow = mix(flowA, flowB, position.x);
        vFlow = vec3(flow.x, rim, flow.z);
        vColour = rim > 0.0 ? vec3(0.005, 0.18, 1.2) : heat(flow.w * flow.z);
      }`,
    fragmentShader: /* glsl */ `
      ${UPDRAFT_VISIBILITY}
      uniform float uTime, uUnit;
      varying vec3 vFlow, vColour;
      varying vec2 vStroke;
      void main() {
        float here = length(cameraPosition - vWorld);
        float coverage = clamp(vStroke.y - abs(vStroke.x * gl_FragCoord.w), 0.0, 1.0);
        float opacity = mix(1.0, 0.22, smoothstep(120.0, 2200.0, here));
        float fade = coverage * opacity * vFlow.z * smoothstep(2.0, 22.0, here) * rangeFade(here);
        if (fade < 0.003) discard;
        float pulse = 0.5 + 0.5 * cos(3.1415927 * (vFlow.x - uTime));
        vec3 colour = vColour + vec3(0.2, 1.1, 0.8) * vFlow.y * pulse * pulse;
        gl_FragColor = vec4(colour * uUnit, (0.84 + 0.16 * pulse) * fade * visibility(here));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
