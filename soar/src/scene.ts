/** Ground, platform markers and wisps winding around each updraft. City draws the buildings. */

import * as THREE from 'three';
import { BRUSHWORK, brushTexture } from './brushstroke';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { CITY_SHADOW_GLSL, SCATTER_LIGHT_GLSL } from './cityShadow';
import { CLOUD_HAZE_GLSL, puffTransmissionGLSL } from './cloudHaze';
import { HAZE_GLSL } from './haze';
import { FADE_FROM, FADE_TO } from './paintsky';
import { surfaceShadows, type SunFilter } from './shadowColour';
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
  private readonly wispMat: THREE.ShaderMaterial;
  private readonly tubeMat: THREE.ShaderMaterial;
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
  /** Draw only the part of each ribbon that its moving strokes can cover. */
  setTightWisps(on: boolean) { this.defineWisps('TIGHT_WISPS', on); }
  /** Read the sun through low clouds from the renderer's stored volume. */
  setWispSunVolume(on: boolean) { this.defineWisps('SUN_VOLUME', on); }
  private defineWisps(key: string, on: boolean) {
    if (on === (key in this.wispMat.defines)) return;
    if (on) this.wispMat.defines[key] = '';
    else delete this.wispMat.defines[key];
    this.wispMat.needsUpdate = true;
  }
  private beacons?: THREE.InstancedMesh;
  private beaconOf: number[] = [];
  private landedShown = 0;

  constructor(readonly world: World, wispSun?: SunFilter) {
    this.wispMat = wispMaterial(wispSun);
    this.tubeMat = flowMaterial(this.wispMat.uniforms);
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

const STRANDS = 12, WISP_ROW = 3, PITCH_RADIUS = 0.94, WISP_HALF_WIDTH = 0.2;

/** Keep the same pitch at every depth so the inner wisps don't drift across the outer ones. */
function winding(p: UpdraftPoint) {
  return 2.1 * rotationRate(p, PITCH_RADIUS) / Math.max(1, p.directionIntensity);
}

/** Cover the full range in every updraft, shuffling each property independently
 * so the brightest wisps don't always land at the same angle or depth. */
function wispValues(rnd: () => number, sample: (t: number) => number, count = STRANDS) {
  const values = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const t = (i + rnd()) / count;
    const j = Math.floor(rnd() * (i + 1));
    values[i] = values[j];
    values[j] = sample(t);
  }
  return values;
}

function addWispStrands(geo: THREE.InstancedBufferGeometry, meanSpeed: number, rnd: () => number) {
  // Sample by radius so the middle of the column gets visible strokes too.
  // Alternate the inner and middle paths, with a rim path in each gap.
  const inner = wispValues(rnd, t => 0.20 + 0.24 * t, STRANDS / 4);
  const middle = wispValues(rnd, t => 0.44 + 0.24 * t, STRANDS / 4);
  const rim = wispValues(rnd, t => 0.68 + 0.32 * t, STRANDS / 2);
  const radii = new Float32Array(STRANDS);
  const opacity = new Float32Array(STRANDS);
  const breadth = wispValues(rnd, t => 0.7 + 1.5 * t);
  const periods = wispValues(rnd, t => 300 + 420 * t);
  const phases = wispValues(rnd, t => t);

  const turn = 2 * Math.PI, step = turn / STRANDS;
  const profile = [], timing = [];
  // Vary which depth gets the first bright stroke from one updraft to the next.
  const start = rnd() * turn, offset = Math.floor(phases[0] * 4);
  let extent = 1;
  for (let i = 0; i < STRANDS; i++) {
    const slot = (i + offset) % STRANDS;
    const outer = slot % 2 === 1;
    const band = slot % 4 === 0 ? inner : middle;
    const radius = outer ? rim[Math.floor(slot / 2)] : band[Math.floor(slot / 4)];
    radii[i] = radius;
    // A rim path can swing either way until its distance to the next
    // radial line reaches 32% of the column radius, including across the seam.
    const swing = outer ? step - Math.asin(0.32 / radius) : 0;
    const angle = start + step * i + (2 * rnd() - 1) * swing;
    // The shader scales angular width by radius. Keep small spirals legible.
    const width = breadth[i] * step * Math.max(1, 0.44 / radius);
    profile.push(angle, width);
    // A screen-facing edge can extend beyond the rim.
    extent = Math.max(extent, radius * (1 + WISP_HALF_WIDTH * width));
    // A step of five visits all twelve opacity bands and separates the
    // brightest ones. Stagger speeds so neighbours can't travel in lockstep.
    const t = ((i * 5) % STRANDS + rnd()) / STRANDS;
    opacity[i] = 0.3 + 0.6 * THREE.MathUtils.smoothstep(t, 2 / STRANDS, 1 - 3 / STRANDS);
    const speed = 0.28 + 0.18 * (i % 2) + 0.12 * rnd();
    timing.push(meanSpeed / periods[i], phases[i], speed);
  }
  geo.instanceCount = STRANDS;
  geo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(radii, 1));
  geo.setAttribute('aOpacity', new THREE.InstancedBufferAttribute(opacity, 1));
  geo.setAttribute('aProfile', new THREE.InstancedBufferAttribute(new Float32Array(profile), 2));
  geo.setAttribute('aTiming', new THREE.InstancedBufferAttribute(new Float32Array(timing), 3));
  return extent;
}

/** Transport a perpendicular frame along the curve without adding any roll.
 * Give each strip a centre vertex so the stroke follows the curve
 * without zigzagging along the triangle diagonals on tight turns. */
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
    for (let side = 0; side < WISP_ROW; side++) {
      positions.push(...p.pos);
      tangents.push(...p.tangent, nextSlope);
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
  geo.setAttribute('aTan', new THREE.Float32BufferAttribute(tangents, 4));
  geo.setAttribute('aNormal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  // The longest step in travel time to a neighbour at any level of detail.
  // The shader widens its search for a passing stroke by this much.
  const rows = flow.length / 4 / WISP_ROW, farthest = WISP_LODS.at(-1)!.step;
  const when = (row: number) => flow[4 * WISP_ROW * THREE.MathUtils.clamp(row, 0, rows - 1)];
  const spans = new Float32Array(rows * WISP_ROW);
  for (let i = 0; i < rows; i++) {
    spans.fill(Math.max(when(i + farthest) - when(i), when(i) - when(i - farthest)), i * WISP_ROW, (i + 1) * WISP_ROW);
  }
  geo.setAttribute('aSpan', new THREE.BufferAttribute(spans, 1));
  // The average length of a travelling stroke stays similar on fast jets and slow thermals.
  const meanSpeed = u.points.reduce((sum, p) => sum + p.directionIntensity, 0) / u.points.length;
  const extent = addWispStrands(geo, meanSpeed, rnd);
  geo.setIndex(wispIndices(geo.attributes.position.count, 1));
  geo.computeBoundingBox();
  geo.boundingBox!.expandByScalar(maxWidth * extent);
  geo.boundingSphere = geo.boundingBox!.getBoundingSphere(new THREE.Sphere());
  return geo;
}

function wispIndices(vertices: number, step: number) {
  const indices: number[] = [];
  const end = vertices - WISP_ROW;
  for (let i = 0; i < end; i += WISP_ROW * step) {
    const j = Math.min(end, i + WISP_ROW * step);
    indices.push(i, i + 1, j, j, i + 1, j + 1,
                 i + 1, i + 2, j + 1, j + 1, i + 2, j + 2);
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

// The share of a wisp's light that the air and mist leave at a point.
const UPDRAFT_AIR = /* glsl */ `
  uniform bool singlePalette;
  ${HAZE_GLSL}
  ${CLOUD_HAZE_GLSL}
  uniform float hazeBeta, hazeFar;
  float clearAir(vec3 point, float here) {
    vec3 ray = (point - cameraPosition) / max(here, 1e-5);
    float away = hazeAway(ray);
    float scale = hazeHeightScale(cameraPosition.y, ray.y * here, hazeRate(away));
    float air = hazeDepth(hazeSpan(here, false), here, hazeBeta, scale);
    if (hazeAwayCount >= 0 && away > 0.0) air = mix(air, hazeDepth(hazeSpan(here, true), here, hazeBeta, scale), away);
    float mist = cloudHazePath(cameraPosition, ray, here, away).x + upperHazePath(cameraPosition.y, ray.y, here).x;
    return exp(-(air + mist)) * (1.0 - smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, here))
      * (1.0 - cloudFogAmount(cameraPosition, ray, here));
  }`;

const UPDRAFT_VISIBILITY = /* glsl */ `
  uniform float uRange;
  varying vec3 vWorld;
  #ifdef AFTER_CLOUDS
    #include <logdepthbuf_pars_fragment>
    ${CLOUD_VISIBILITY_GLSL}
    ${UPDRAFT_AIR}
    uniform vec2 uRes;
  #endif
  float rangeFade(float here) {
    return 1.0 - smoothstep(uRange * 0.65, uRange, here);
  }
  // Discards what the scene or opaque cloud hides. Returns the light that
  // thinner cloud lets through.
  float unhidden(float here) {
    #ifdef AFTER_CLOUDS
      vec2 uv = gl_FragCoord.xy / uRes;
      if (here >= hazeFar * ${FADE_TO.toFixed(3)} || here > sceneDistance(uv)) discard;
      // Avoid tracing both volumes for strands behind opaque cloud.
      float transmission = throughCloud(uv, here, 30.0);
      if (transmission <= 0.0) discard;
      return transmission;
    #else
      return 1.0;
    #endif
  }
  float visibility(float here) {
    float through = unhidden(here);
    #ifdef AFTER_CLOUDS
      return clearAir(vWorld, here) * through;
    #else
      return through;
    #endif
  }`;

function wispMaterial(sun?: SunFilter): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...sun?.uniforms,
      uTime: { value: 0 }, uRange: { value: 2500 }, uUnit: { value: 1 }, uPixelRatio: { value: 1 },
      uDistantOpacity: { value: 1 },
      uBrush: { value: brushTexture() }, uBristles: { value: brushTexture('directional') },
      brushwork: BRUSHWORK,
      uSun: { value: new THREE.Color('#fff6e4') },
      uShade: { value: new THREE.Color('#6aa6f0') },
      uSunDir: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
      uRes: { value: new THREE.Vector2(1600, 900) },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    vertexShader: /* glsl */ `
      attribute vec4 aTan; // centreline tangent, radians of twist per metre
      attribute vec3 aNormal;
      attribute vec4 aFlow; // travel time, integrated twist, end fade, axial speed
      attribute float aRadius, aOpacity;
      attribute vec2 aProfile; // angle, angular width
      attribute vec3 aTiming; // cycles per second of flow, phase, speed as a fraction of flow
      uniform float uTime;
      varying vec3 vWorld, vRadial;
      varying vec3 vFlow, vTravel;
      flat varying vec2 vStrand;
      #ifdef TIGHT_WISPS
        attribute float aSpan; // most travel time to the next row
        #ifdef AFTER_CLOUDS
          ${UPDRAFT_AIR}
          varying float vAir;
        #endif
        uniform vec2 uRes;
        // The widest half-stroke between two points along one period. The
        // same length, taper and thickness as in the fragment shader.
        float reach(float period, vec2 between) {
          vec3 shape = fract(period * vec3(0.618034, 0.414214, 0.754878) + aTiming.y * vec3(7.0, 11.0, 17.0));
          vec2 phase = (between - period) / mix(0.34, 0.64, shape.x);
          if (phase.y < 0.0 || phase.x >= 1.0) return 0.0;
          float peak = mix(0.45, 0.79, shape.y);
          float at = clamp(peak, phase.x, phase.y);
          float pulse = smoothstep(0.0, peak - 0.10, at) * (1.0 - smoothstep(peak + 0.10, 1.0, at));
          return 1.34 * mix(0.035, 0.145, pulse) * mix(0.62, 1.0, shape.z);
        }
      #endif
      void main() {
        float x = ${WISP_HALF_WIDTH} * float(gl_VertexID % ${WISP_ROW} - 1);
        float angle = aFlow.y + aProfile.x;
        vRadial = aNormal * cos(angle) + cross(aTan.xyz, aNormal) * sin(angle);
        vec3 centre = position + aRadius * vRadial;

        // Keep the spiral fixed. Turn its cross section towards the eye so a
        // stroke on the silhouette still has room for the paint to show.
        vec3 eye = isOrthographic ? vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z)
                                 : cameraPosition - centre;
        eye *= inversesqrt(max(0.0001, dot(eye, eye)));
        float radius = length(vRadial);
        float facing = dot(vRadial, eye) / max(radius, 0.0001);
        vec3 tangent = normalize(aTan.xyz + aTan.w * aRadius * cross(aTan.xyz, vRadial));
        vec3 across = cross(tangent, eye);
        // Narrow smoothly when looking straight down the strand.
        across *= inversesqrt(max(0.08, dot(across, across)));
        float width = aRadius * radius * aProfile.y * mix(0.55, 1.0, facing * facing);
        #ifdef TIGHT_WISPS
          // Most of a ribbon is a gap between strokes. Pinch it shut there and
          // trim the rest to the stroke, with room for its soft edge.
          float middle = (aFlow.x - uTime * aTiming.z) * aTiming.x + aTiming.y;
          vec2 between = middle + aSpan * aTiming.x * vec2(-1.0, 1.0);
          float widest = 1.0;
          if (between.y - between.x < 0.9) {
            widest = max(reach(floor(between.x), between), reach(floor(between.y), between));
            // (One and a half pixels across the ribbon, as a share of its width.)
            float texel = 3.0 * length(cameraPosition - centre)
              / (projectionMatrix[1][1] * uRes.y * max(1e-5, width * length(across)));
            if (!isOrthographic) x *= widest > 0.0 ? min(1.0, (widest + texel) / ${WISP_HALF_WIDTH}) : 0.0;
          }
        #endif
        vWorld = centre + across * (x * width);
        // Air changes slowly along a strand. No stroke reaches a pinched row.
        #if defined(TIGHT_WISPS) && defined(AFTER_CLOUDS)
          vAir = widest > 0.0 ? clearAir(vWorld, length(cameraPosition - vWorld)) : 1.0;
        #endif
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
        vFlow = vec3(x, aFlow.z, facing);
        vStrand = vec2(aTiming.y, aOpacity);
        // Only the mask travels at full speed. The wash and dry paint drift
        // continuously along the path, even between successive masks.
        vec3 drift = uTime * aTiming.z * vec3(1.0, 0.14, 0.39);
        vTravel = (aFlow.x - drift) * aTiming.x + aTiming.y;
      }`,
    fragmentShader: /* glsl */ `
      ${UPDRAFT_VISIBILITY}
      uniform vec3 uSun, uShade, uSunDir;
      #ifdef AFTER_CLOUDS
        ${CITY_SHADOW_GLSL}
        ${SCATTER_LIGHT_GLSL}
        uniform vec3 hazeBeam;
        uniform float hazeShadowStrength, cloudShade;
        ${sun?.glsl ?? puffTransmissionGLSL(72, 2.1, 6)}
        // The eye ray points outwards, so it aligns with the sun when
        // light travels through the wisp towards the eye. Match mesh.wgsl.
        vec3 wispScatter(float here) {
          float mu = min(1.0, dot((vWorld - cameraPosition) / max(here, 1e-5), hazeSun));
          if (mu <= 0.8 || !any(greaterThan(hazeBeam, vec3(0.0)))) return vec3(0.0);
          float direct = 1.0;
          if (hazeShadowStrength > 0.0) {
            direct = citySun(vWorld, here);
            if (direct > 0.0 && cloudShade > 0.0) {
              direct *= ${sun ? 'cloudSun(vWorld, hazeSun, 0.7).x' : 'mix(1.0, puffTransmission(vWorld, hazeSun), cloudShade)'};
            }
            direct = mix(1.0, direct, hazeShadowStrength);
          }
          // Half-strength Henyey-Greenstein (g = 0.8), tapered to zero
          // outside the forward lobe so side-lit strokes keep their paint.
          float f = 1.64 - 1.60 * mu;
          float scatter = 0.18 * smoothstep(0.8, 0.95, mu) / (f * sqrt(f));
          return hazeBeam * (direct * scatter / hazeExposure);
        }
      #endif
      uniform float uDistantOpacity;
      uniform sampler2D uBrush, uBristles;
      uniform float brushwork;
      varying vec3 vRadial;
      varying vec3 vFlow, vTravel;
      flat varying vec2 vStrand;
      #if defined(TIGHT_WISPS) && defined(AFTER_CLOUDS)
        varying float vAir;
      #endif
      // Soften each brush stroke by half a pixel and fade subpixel lines.
      float stroke(float x, float width, float pixel) {
        float edge = smoothstep(max(0.0, 0.25 * width - 0.5 * pixel), width + 0.5 * pixel, abs(x));
        return (1.0 - edge) * min(1.0, 2.0 * width / pixel);
      }
      void main() {
        float here = length(cameraPosition - vWorld);
        float fade = vFlow.y * smoothstep(2.0, 20.0, here) * rangeFade(here);
        float x = vFlow.x;
        // Both layers have the same spatial derivatives. Take them before
        // discarding gaps so the bristles filter out cleanly at a distance.
        vec2 uv = vec2(vTravel.y, x) + vStrand.x * vec2(3.0, 7.0);
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        float pixel = max(0.0001, abs(dx.y) + abs(dy.y));
        float near = 1.0 - smoothstep(${WISP_FADE.start}.0, ${WISP_FADE.end}.0, here);
        float opacity = vStrand.y * mix(1.0, uDistantOpacity, 1.0 - near);
        if (opacity * fade < 0.003) discard;

        // Vary the length, taper and thickness once per moving stroke. Leave
        // a clear gap even after the longest strokes.
        vec3 shape = fract(floor(vTravel.x) * vec3(0.618034, 0.414214, 0.754878)
                         + vStrand.x * vec3(7.0, 11.0, 17.0));
        float phase = fract(vTravel.x) / mix(0.34, 0.64, shape.x);
        if (phase >= 1.0) discard;
        float peak = mix(0.45, 0.79, shape.y);
        float pulse = smoothstep(0.0, peak - 0.10, phase) * (1.0 - smoothstep(peak + 0.10, 1.0, phase));
        float width = mix(0.035, 0.145, pulse) * mix(0.62, 1.0, shape.z);
        if (abs(x) > 1.34 * width + 0.5 * pixel) discard;
        #if defined(TIGHT_WISPS) && defined(AFTER_CLOUDS)
          float seen = vAir * unhidden(here);
        #else
          #define seen visibility(here)
        #endif

        // Broad, slow wash. Sample along the centre for brush pressure and
        // across the width for the wet edges of individual dabs.
        float span = (abs(dx.x) + abs(dy.x)) * 1.45 * float(textureSize(uBrush, 0).x);
        vec2 pressure = textureLod(uBrush, vec2(1.45 * uv.x, vStrand.x + 0.34 * uv.x), log2(max(8.0, span))).rg - 0.5;
        vec2 scale = vec2(1.8, 0.60);
        vec2 dabs = textureGrad(uBrush, uv * scale, dx * scale, dy * scale).rg - 0.5;
        float drag = brushwork * (0.95 * pressure.x + 0.55 * dabs.y);
        float wet = brushwork * (1.5 * pressure.y + 1.1 * dabs.x);
        // Keep even the displaced wash within the strip's two edges.
        float wash = stroke(x - width * clamp(0.45 * drag, -0.22, 0.22), width * 1.12, pixel);

        // A second pass of dry paint slips over the wash. The same taper
        // reveals both, so their overlap never produces a second wisp.
        vec2 dryUV = vec2(vTravel.z, x) + vStrand.x * vec2(5.0, 2.0);
        scale = vec2(3.95, 0.95);
        vec2 bristles = textureGrad(uBristles, dryUV * scale, dx * scale, dy * scale).rg - 0.5;
        float dry = brushwork * 1.65 * bristles.x;
        float load = 0.72 * wet + dry;
        drag += brushwork * 0.75 * bristles.y;
        float tip = width * mix(0.40, 0.62, near) + min(0.025, pixel * 0.40);
        float paint = stroke(x - width * drag, tip * clamp(1.0 + load, 0.28, 1.65), pixel);
        float a = wash * (clamp(0.24 + 0.42 * wet, 0.10, 0.48) + paint * clamp(0.70 + load, 0.08, 0.9)) * pulse;

        // An outside view sees the far wall through the near one. Inside, keep that wall legible.
        float farWall = smoothstep(85.0, 300.0, here) * smoothstep(-0.25, 0.25, -vFlow.z);
        a *= mix(1.0, 0.16, farWall);
        a *= 1.0 - 0.37 * smoothstep(320.0, 1700.0, here);
        a = min(1.0, a) * opacity;
        if (a * fade < 0.003) discard;
        float light = 0.5 + 0.5 * dot(normalize(vRadial), uSunDir);
        float warmth = 0.12 + 0.38 * light + 0.18 * pulse + 0.28 * paint + 0.35 * load;
        vec3 colour = mix(uShade, uSun, clamp(warmth, 0.0, 1.0)) * (1.0 + 0.28 * near * paint);
        float alpha = a * fade * seen;
        #ifdef AFTER_CLOUDS
          colour += wispScatter(here);
        #endif
        gl_FragColor = vec4(colour, alpha);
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
  for (let i = 0; i < aFlow.count - WISP_ROW; i += WISP_ROW) {
    end(i);
    end(i + WISP_ROW);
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
