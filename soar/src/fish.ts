import type { Quality } from './quality';
/** A school follows one winding loop. Each fish samples the loop a little
 * earlier or later, so turns travel down the school without tracking neighbours in flight. */
import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { fishMeshes, fishMaterial, setFishDetail } from './fishMesh';
import { SchoolLight } from './fishLight';
import type { CloudShadowEffect } from './cloudvol';
import { random, type Block, type Vec3, type World } from './world';

const MIN_COUNT = 200, MAX_COUNT = 800, MAX_SCALE = 3;
const HALF_LENGTH = 26, WIDTH = 6, SWAY = 3.5, DRIFT = 0.5;
const DODGE = 7, BEND = 0.07, TAU = 2 * Math.PI;
const FLEE_AFTER = 1.5, FLEE_RADIUS = 16;
// An extra 132 m over three seconds peaks at 66 m/s above cruising speed.
const SPRINT_TIME = 3, SPRINT_DISTANCE = 132, LIFT = 26, RECOVER = 6;
const REACTION = 0.14, LAST_REACTION = REACTION + 0.11;
const RANGE = 390, MAX_RADIUS = 200, PATCH = 400;
// A metre along the loop moves at most 1.14 m including bend and climb.
// Each section spans at most one standard length. Allow 16 m for waves, dodge and fins.
const sectionRadius = (scale: number) => (1.14 * HALF_LENGTH / Math.ceil(scale) + WIDTH) * scale + 16;
// Even the widest loop fits within 1.1 radii of its origin, including
// the horizontal bend and vertical swell. Only adjacent cells can reach us.
const reach = (radius: number, extent: number) => RANGE + extent + radius * 1.1;
const CELL = reach(MAX_RADIUS, sectionRadius(MAX_SCALE)) + LIFT;
const cellKey = (x: number, y: number, z: number) => (x * 1009 + y) * 1009 + z;

interface Route {
  x: number; y: number; z: number; radius: number;
  start: number; speed: number; phase: number;
  id: number; sampled: number;
  nearSince: number; lastNear: number;
  escape?: { start: number; previousDistance: number; lift: number };
  count: number; scale: number; spread: number; extent: number; distance: number; planes: number;
}
interface Fish {
  along: number; side: number; up: number;
  phase: number; size: number; tint: THREE.Color;
  alert: number; delay: number; recovery: number; // Radius in metres, reaction and return times in seconds.
}

// The ruins project above their nominal roofs. Reserve the whole footprint
// at every height, including room for a full dodge, fins and broken edges.
// Test the continuous annulus, so even a narrow wall between samples counts.
function availableSpread(blocks: Block[], x: number, z: number, radius: number, border: number) {
  const margin = radius * BEND + SWAY + DRIFT + DODGE + 5;
  let room = Math.min(WIDTH * MAX_SCALE, border - radius - margin);
  for (const { min, max } of blocks) {
    const dx = Math.max(min[0] - x, x - max[0], 0), dz = Math.max(min[2] - z, z - max[2], 0);
    if (dx * dx + dz * dz > (radius + margin + room) ** 2) continue;
    const fx = Math.max(Math.abs(min[0] - x), Math.abs(max[0] - x));
    const fz = Math.max(Math.abs(min[2] - z), Math.abs(max[2] - z));
    const gap = Math.max(Math.sqrt(dx * dx + dz * dz) - radius, radius - Math.sqrt(fx * fx + fz * fz));
    room = Math.min(room, gap - margin);
    if (room <= WIDTH) return 0;
  }
  return room / WIDTH;
}

function routes(world: World) {
  const grid = new Map<number, Route[]>(), rnd = random(390), sizes = random(392);
  let routeCount = 0;
  const add = (x: number, y: number, z: number, radius: number, start: number, speed: number, phase: number, size?: number) => {
    const border = world.size / 2 - Math.max(Math.abs(x), Math.abs(z));
    if (radius + 40 > border) return false;
    const maxSpread = availableSpread(world.blocks, x, z, radius, border);
    if (!maxSpread) return false;
    const key = cellKey(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
    let cell = grid.get(key);
    if (!cell) grid.set(key, cell = []);
    // Most flights encounter compact groups, with the largest schools on 2% of routes.
    size ??= Math.min(1, (sizes() / 0.98) ** 3);
    const count = MIN_COUNT + Math.round(size * (MAX_COUNT - MIN_COUNT));
    const scale = 0.8 + (MAX_SCALE - 0.8) * size;
    const spread = Math.min(scale, maxSpread);
    cell.push({ id: routeCount++, sampled: -Infinity, nearSince: Infinity, lastNear: -Infinity,
      x, y, z, radius, start, speed, phase,
      count, scale, spread, extent: sectionRadius(scale), distance: Infinity, planes: 0 });
    return true;
  };
  // One crossing visible from the launch roof, another down in the first dive.
  const [x, y, z] = world.spawn.pos;
  add(x, y + 16, z, 62, -0.55, 6.2, 0.3, 0.18);
  add(x, y - 98, z, 56, 1.12, -7, 3.1, 1);

  const radius = () => 65 + (MAX_RADIUS - 65) * rnd();
  const loop = (x: number, y: number, z: number, r: number) =>
    add(x, y, z, r, rnd() * TAU, (rnd() < 0.5 ? -1 : 1) * (7 + 6 * rnd()), rnd() * TAU);
  // Cross the current at several heights along a climb.
  for (const { points } of world.updrafts) {
    if (!points.length) continue;
    for (let band = 0; band < 3; band++) {
      const [x, y, z] = points[Math.floor(points.length * (band + 0.2 + 0.6 * rnd()) / 3)].pos;
      for (let i = 0; i < 6; i++) {
        const a = rnd() * TAU, r = radius();
        if (loop(x - r * Math.sin(a), y, z - r * Math.cos(a), r)) break;
      }
    }
  }
  // Scatter a loop in each patch of sky. Use thinner bands at typical
  // gliding heights and leave more space between schools high above the city.
  const half = world.size / 2;
  for (let x = -half; x < half; x += PATCH) for (let z = -half; z < half; z += PATCH) {
    for (let band = 0; band < 8; band++) {
      const y = band < 4 ? 65 + (band + rnd()) * 240 : 1025 + (band - 4 + rnd()) * 560;
      for (let i = 0; i < 6; i++) {
        if (loop(x + PATCH * rnd(), y, z + PATCH * rnd(), radius())) break;
      }
    }
  }
  return { grid, routeCount };
}

// A rounded leading edge tapering into a looser tail. Space the resting
// positions once, before any school starts moving.
function formation() {
  const fish: Fish[] = [], rnd = random(391), reaction = random(393);
  const warm = new THREE.Color(1.4, 0.74, 0.48);
  let retries = 0;
  while (fish.length < MAX_COUNT) {
    const x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = rnd() * 2 - 1;
    if (x * x + y * y + z * z > 1) continue;
    const width = WIDTH * (0.78 + 0.22 * x);
    const along = x * HALF_LENGTH, side = z * width, up = y * width * 0.85;
    // Only larger schools draw the later entries, with more space between them.
    const spacing = 1.4 / Math.max(1, Math.cbrt(fish.length / 400));
    if (retries < 64 && fish.some(f => (f.along - along) ** 2 + (f.side - side) ** 2 + (f.up - up) ** 2 < spacing ** 2)) {
      retries++;
      continue;
    }
    retries = 0;
    fish.push({
      along, side, up, phase: rnd() * TAU, size: 1.15 + 0.68 * rnd(),
      tint: new THREE.Color().lerp(warm, rnd() ** 3).multiplyScalar(0.78 + 0.6 * rnd()),
      alert: 11 + 3 * reaction(), delay: 0.03 + 0.1 * reaction(), recovery: 0.42 + 0.24 * reaction(),
    });
  }
  return fish;
}

function onLoop(out: THREE.Vector3, route: Route, t: number, along = 0, side = 0, up = 0) {
  const { x, y, z, radius, start, speed, phase } = route;
  const a = start + (t * speed + along * Math.sign(speed)) / radius;
  const r = radius * (1 + BEND * Math.sin(3 * a + phase)) + side;
  return out.set(x + r * Math.sin(a), y + 0.15 * radius * Math.sin(2 * a + phase) + up, z + r * Math.cos(a));
}

// Ease into short surges and glides. The same clock drives the whole school
// and its visibility bounds, even after a long spell offscreen.
function schoolTime(route: Route, t: number) {
  return t + 0.24 * Math.sin(0.45 * t + route.start) + 0.08 * Math.sin(0.78 * t + route.phase);
}

// Keep the distance gained after a sprint. Only the vertical detour returns
// to zero. Both can be evaluated directly after the school goes out of view.
function escaping(route: Route, t: number) {
  return route.escape && t >= route.escape.start && t < route.escape.start + RECOVER + LAST_REACTION;
}

function runProgress(route: Route, t: number) {
  return route.escape ? THREE.MathUtils.smoothstep(t - route.escape.start - REACTION, 0, SPRINT_TIME) : 0;
}

function runDistance(route: Route, t: number) {
  return route.escape ? route.escape.previousDistance + SPRINT_DISTANCE * runProgress(route, t) : 0;
}

function runLift(route: Route, t: number) {
  if (!route.escape) return 0;
  const age = t - route.escape.start - REACTION;
  return route.escape.lift * (THREE.MathUtils.smoothstep(age, 0, 1.8) - THREE.MathUtils.smoothstep(age, SPRINT_TIME, RECOVER));
}

function swim(out: THREE.Vector3, route: Route, f: Fish, t: number, distance: number, lift: number) {
  const beat = t * (0.85 + 0.2 * f.size) + f.phase;
  const glide = Math.sin(beat * 0.6);
  const along = f.along * route.scale + 0.85 * glide;
  // A slower meander changes the timing of each turn and rise. Fish on
  // different sides follow a little out of step, within the same clearance.
  const meander = Math.sin(0.53 * t + 0.055 * along + route.start);
  const wave = 1.5 * t + 0.14 * along + route.phase + 0.12 * glide;
  const turn = Math.sin(wave + 0.55 * meander + 0.06 * f.up);
  const rise = Math.sin(0.78 * wave + route.phase - 0.65 * meander + 0.06 * f.side);
  const side = f.side * route.spread + SWAY * (0.7 * turn + 0.3 * meander) + DRIFT * Math.sin(beat);
  const up = f.up * route.scale + SWAY * rise + DRIFT * Math.cos(1.3 * beat);
  onLoop(out, route, t, along + distance, side, up + lift);
  return turn;
}

const offset = new THREE.Vector3(), relative = new THREE.Vector3();
/** Open a gap perpendicular to the passing direction. Reach ahead a little
 * at speed and leave a short wake, then return to the undisturbed path. */
function avoid(pos: THREE.Vector3, velocity: THREE.Vector3, hero: Vec3, flight: Vec3, f: Fish) {
  offset.set(pos.x - hero[0], pos.y - hero[1], pos.z - hero[2]);
  relative.fromArray(flight).sub(velocity);
  const speed = relative.length();
  if (speed > 0) relative.divideScalar(speed);
  const along = offset.dot(relative);
  const lead = f.alert + Math.min(80, speed * (0.24 - f.delay));
  const wake = f.alert + Math.min(80, speed * f.recovery);
  if (along >= lead || along <= -wake) return;
  offset.addScaledVector(relative, -along);
  const side = offset.length();
  if (side >= f.alert) return;
  if (side < 1e-5) {
    // Exactly on course, even in a vertical dive.
    if (Math.abs(relative.y) > 0.9) offset.set(1, 0, 0);
    else offset.set(0, 1, 0);
    offset.addScaledVector(relative, -offset.dot(relative)).normalize();
  } else offset.divideScalar(side);
  // Peak just behind the flyer. Limit the lag so even the slowest responder
  // has made over 90% of its dodge by the time a fast dive reaches it.
  const lag = Math.min(speed * f.delay * 0.5, lead * 0.2);
  const phase = (along + lag) / (along > -lag ? lead + lag : wake - lag);
  const strength = 1 - THREE.MathUtils.smoothstep(side, 0, f.alert);
  const push = strength * (1 - THREE.MathUtils.smoothstep(Math.abs(phase), 0, 1));
  pos.addScaledVector(offset, DODGE * push);
  // Follow the slope of the dodge, turning back in as the fish rejoins.
  const turn = 4 * phase * (1 - Math.abs(phase));
  velocity.addScaledVector(offset, 8 * strength * turn);
}

/** Rotate the first two basis vectors around the nose and write the
 * scaled frame directly. The affine bottom row stays at its initial identity. */
function writeFish(target: THREE.TypedArray, i: number, roll: number, size: number) {
  // The up vector is always +Y. Build the same frame as lookAt straight
  // into the instance buffer, including the vertical and stationary cases.
  if (velocity.lengthSq() === 0) velocity.z = 1;
  velocity.normalize();
  if (velocity.x === 0 && velocity.z === 0) {
    velocity.z = 0.0001;
    velocity.normalize();
  }
  const { x, y, z } = velocity;
  const inv = 1 / Math.sqrt(x * x + z * z);
  const rightX = z * inv, rightZ = -x * inv;
  const upX = y * rightZ, upY = z * rightX - x * rightZ, upZ = -y * rightX;
  const c = Math.cos(roll), s = Math.sin(roll), start = i * 16;
  target[start] = (rightX * c + upX * s) * size;
  target[start + 1] = upY * s * size;
  target[start + 2] = (rightZ * c + upZ * s) * size;
  target[start + 4] = (upX * c - rightX * s) * size;
  target[start + 5] = upY * c * size;
  target[start + 6] = (upZ * c - rightZ * s) * size;
  target[start + 8] = x * size;
  target[start + 9] = y * size;
  target[start + 10] = z * size;
  pos.toArray(target, start + 12);
}

// Both poses needed for the heading lie inside the same four uniform
// samples. Interpolate the undisturbed path only. The player's wake and
// the basis are evaluated at display time, even on a repeated frame.
const PATH_RATE = 20; // The heading looks 50 ms ahead.
class SwimPath {
  // Four samples determine the pose. Build the fifth a few fish at a
  // time between ticks so every school doesn't refresh on the same frame.
  private readonly samples = Array.from({ length: 5 }, () => new Float64Array(MAX_COUNT * 4));
  private readonly ticks = [NaN, NaN, NaN, NaN, NaN];
  private readonly filled = new Uint16Array(5);
  private escape?: Route['escape'];
  route?: Route;

  sample(route: Route, fish: Fish[], tick: number, count: number) {
    // The lookahead may already contain cruising poses past a new escape.
    if (route !== this.route || this.escape !== route.escape) {
      this.route = route;
      this.escape = route.escape;
      this.ticks.fill(NaN);
    }
    const slot = THREE.MathUtils.euclideanModulo(tick, 5), data = this.samples[slot];
    if (this.ticks[slot] !== tick) {
      this.ticks[slot] = tick;
      this.filled[slot] = 0;
    }
    if (this.filled[slot] < count) {
      const seconds = tick / PATH_RATE;
      const t = schoolTime(route, seconds), distance = runDistance(route, seconds);
      const fleeing = escaping(route, seconds);
      for (let i = this.filled[slot]; i < count; i++) {
        const f = fish[i];
        // The front reacts first. Reuse each fish's dodge delay to break up
        // the wave, at most 110 ms either side of the school's response.
        if (fleeing) {
          const at = seconds + 0.06 * f.along / HALF_LENGTH + (0.08 - f.delay);
          data[4 * i + 3] = swim(pos, route, f, t, runDistance(route, at), runLift(route, at));
        } else data[4 * i + 3] = swim(pos, route, f, t, distance, 0);
        pos.toArray(data, 4 * i);
      }
      this.filled[slot] = count;
    }
    return data;
  }
}

// Lagrange weights at u for samples at -1, 0, 1, 2.
function weights(w: THREE.Vector4, u: number) {
  return w.set(-u * (u - 1) * (u - 2) / 6, (u + 1) * (u - 1) * (u - 2) / 2,
    -(u + 1) * u * (u - 2) / 2, (u + 1) * u * (u - 1) / 6);
}

function interpolate(w: THREE.Vector4, a: Float64Array, b: Float64Array, c: Float64Array, d: Float64Array, i: number) {
  return w.x * a[i] + w.y * b[i] + w.z * c[i] + w.w * d[i];
}

// All fish in a draw share a light texel, detail blend and extra tail beats. A single
// instanced attribute keeps those values private while sharing the material.
function schoolBatch(source: THREE.BufferGeometry, material: THREE.Material) {
  const paint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_COUNT * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const school = new THREE.InstancedBufferAttribute(new Float32Array(4), 4, false, MAX_COUNT).setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.BufferGeometry();
  for (const name in source.attributes) geometry.setAttribute(name, source.attributes[name]);
  geometry.setIndex(source.index);
  geometry.setAttribute('fishPaint', paint);
  geometry.setAttribute('school', school);
  const mesh = new THREE.InstancedMesh(geometry, material, MAX_COUNT);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return { mesh, paint, school };
}

/** One instanced draw per visible school. Offscreen schools need no simulation. */
export class SkyFish extends THREE.Group {
  readonly lighting: SchoolLight;
  private distantPercent = 100;

  setQuality(q: Quality) {
    this.distantPercent = q.denseFish;
    this.lighting.uniforms.fullFishMesh.value = q.fishDetail;
    this.lighting.uniforms.individualFishLight.value = q.fishLight;
  }
  private readonly routes: Map<number, Route[]>;
  private cell = NaN;
  private readonly nearby: Route[] = [];
  private readonly fish = formation();
  private readonly time = new THREE.Uniform(0);
  private readonly meshes = fishMeshes();
  private readonly material: THREE.Material;
  private readonly paths: SwimPath[] = [];
  private readonly visibleRoutes: Route[] = [];
  private readonly batches: ReturnType<typeof schoolBatch>[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly clip = new THREE.Matrix4();
  private readonly centre = new THREE.Vector3();

  constructor(world: World, shadows?: CloudShadowEffect) {
    super();
    const { grid, routeCount } = routes(world);
    this.routes = grid;
    this.lighting = new SchoolLight(routeCount, shadows);
    this.material = fishMaterial(this.time, this.lighting.uniforms);
  }

  private batch() {
    const batch = schoolBatch(this.meshes.geometry, this.material);
    this.add(batch.mesh);
    this.batches.push(batch);
    return batch;
  }

  // Reserve paths for all schools still in view before taking a spare.
  // A school entering early in draw order mustn't evict the ones after it.
  private path(route: Route) {
    let spare: SwimPath | undefined;
    for (const path of this.paths) {
      if (path.route === route) return path;
      if (!path.route || path.route.distance >= RANGE) spare = path;
    }
    if (spare) return spare;
    const path = new SwimPath();
    this.paths.push(path);
    return path;
  }

  private collectNearbyRoutes(eye: THREE.Vector3) {
    const x = Math.floor(eye.x / CELL), y = Math.floor(eye.y / CELL), z = Math.floor(eye.z / CELL);
    const key = cellKey(x, y, z);
    if (key === this.cell) return;
    this.cell = key;
    this.nearby.length = 0;
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) for (let k = z - 1; k <= z + 1; k++) {
      const cell = this.routes.get(cellKey(i, j, k));
      if (cell) this.nearby.push(...cell);
    }
  }

  // Cover the curve with up to three spheres. Use one distance for the entire
  // school so the fade stays continuous as its ends enter and leave the frame.
  private visibleDistance(route: Route, t: number, eye: THREE.Vector3) {
    const sections = Math.ceil(route.scale);
    const now = schoolTime(route, t), distance = runDistance(route, t), lift = runLift(route, t);
    // During the stagger, allow for 110 ms at peak sprint and climb speeds.
    const extent = route.extent + (escaping(route, t) ? 12 : 0);
    const planes = this.frustum.planes;
    route.planes = 0;
    let nearest = Infinity, visible = false;
    for (let i = 0; i < sections; i++) {
      const along = HALF_LENGTH * route.scale * ((2 * i + 1) / sections - 1);
      const centre = onLoop(this.centre, route, now, along + distance, 0, lift);
      nearest = Math.min(nearest, eye.distanceToSquared(centre));
      // A plane that contains every section (including the wake) cannot
      // clip an individual fish. Keep only the other planes for this school.
      let outside = false;
      for (let j = 0; j < planes.length; j++) {
        const d = planes[j].distanceToPoint(centre);
        if (d < extent) route.planes |= 1 << j;
        if (d < -extent) outside = true;
      }
      visible ||= !outside;
    }
    return visible ? Math.sqrt(nearest) - route.extent : Infinity;
  }

  private inView(mask: number) {
    // The longest fish at full tail swing fits inside 1.2 m.
    while (mask) {
      const i = 31 - Math.clz32(mask);
      if (this.frustum.planes[i].distanceToPoint(pos) < -1.2) return false;
      mask ^= 1 << i;
    }
    return true;
  }

  private updateEncounter(route: Route, t: number, previous: number, hero: Vec3, flight: Vec3, near: boolean) {
    if (!near || escaping(route, t)) {
      route.lastNear = -Infinity;
      return;
    }
    // A gap in visibility or proximity breaks the continuous encounter.
    if (route.lastNear !== previous || t < previous) route.nearSince = t;
    route.lastNear = t;
    if (t - route.nearSince < FLEE_AFTER) return;

    const previousDistance = runDistance(route, t);
    const centre = onLoop(this.centre, route, schoolTime(route, t), previousDistance);
    // Break away vertically from the flyer's projected path, even if she's
    // directly ahead. The horizontal sprint stays on the cleared loop.
    const lift = centre.y >= hero[1] + 0.55 * flight[1] ? LIFT : -LIFT;
    route.escape = { start: t, previousDistance, lift };
    route.lastNear = -Infinity;
  }

  update(t: number, camera: THREE.Camera, hero: Vec3, flight: Vec3, flying = true) {
    const previous = this.time.value;
    this.time.value = t;
    this.lighting.begin();
    const { fullFishMesh, individualFishLight } = this.lighting.uniforms;
    this.collectNearbyRoutes(camera.position);
    this.frustum.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const tick = Math.floor(t * PATH_RATE), u = t * PATH_RATE - tick;
    weights(current, u);
    weights(ahead, u + 1).sub(current).multiplyScalar(PATH_RATE);
    for (const route of this.visibleRoutes) route.distance = Infinity;
    this.visibleRoutes.length = 0;
    for (const route of this.nearby) {
      const range = reach(route.radius, route.extent) + (escaping(route, t) ? LIFT : 0);
      if (camera.position.distanceToSquared(route) > range * range) continue;
      route.distance = this.visibleDistance(route, t, camera.position);
      if (route.distance < RANGE) this.visibleRoutes.push(route);
    }
    let used = 0;
    for (const route of this.visibleRoutes) {
      const distance = route.distance;
      // The formation is built in random order. Retain a stable subset in
      // the distance and shrink the rest out of view before dropping their
      // path samples. Keep the complete school near the player's wake.
      const thin = this.distantPercent < 100 ? THREE.MathUtils.smoothstep(distance, 75, 145) : 0;
      const keep = Math.ceil(route.count * this.distantPercent / 100);
      const population = thin === 1 ? keep : route.count;
      const path = this.path(route);
      const continuing = path.route === route;
      const a = path.sample(route, this.fish, tick - 1, population), b = path.sample(route, this.fish, tick, population);
      const c = path.sample(route, this.fish, tick + 1, population), d = path.sample(route, this.fish, tick + 2, population);
      if (continuing) path.sample(route, this.fish, tick + 3, Math.floor(u * population));
      const fade = 1 - THREE.MathUtils.smoothstep(distance, 200, RANGE);
      // Only allocate a draw when the first fish enters the view.
      let batch = this.batches[used], count = 0, repaint = false, near = false;
      for (let i = 0; i < population; i++) {
        const f = this.fish[i], k = i * 4;
        pos.set(interpolate(current, a, b, c, d, k),
          interpolate(current, a, b, c, d, k + 1), interpolate(current, a, b, c, d, k + 2));
        // A fish in the wake can dodge into view. Test those after avoidance.
        const separation = (pos.x - hero[0]) ** 2 + (pos.y - hero[1]) ** 2 + (pos.z - hero[2]) ** 2;
        const close = separation <= 100 * 100;
        if (separation <= FLEE_RADIUS * FLEE_RADIUS) near = true;
        if (!close && !this.inView(route.planes)) continue;
        velocity.set(interpolate(ahead, a, b, c, d, k),
          interpolate(ahead, a, b, c, d, k + 1), interpolate(ahead, a, b, c, d, k + 2));
        if (close) {
          avoid(pos, velocity, hero, flight, f);
          if (!this.inView(route.planes)) continue;
        }
        const turn = interpolate(current, a, b, c, d, k + 3);
        const roll = 0.3 * turn + 0.12 * Math.sin(t * 3 + f.phase);
        batch ??= this.batch();
        const { mesh, paint } = batch;
        const slot = count++;
        writeFish(mesh.instanceMatrix.array, slot, roll, f.size * fade * (i < keep ? 1 : 1 - thin));
        // Slot order changes as neighbours leave the screen. Keep the same
        // tint and swim beat, and upload only when the mapping changes.
        if (paint.getW(slot) !== i + 1) {
          paint.setXYZW(slot, f.tint.r, f.tint.g, f.tint.b, i + 1);
          repaint = true;
        }
      }
      this.updateEncounter(route, t, previous, hero, flight, flying && near);
      if (!count) continue;
      used++;
      const { mesh, paint, school } = batch;
      // Centre the dissolve at 115 m. Both models use the same poses
      // and tail phases even when only part of a school is in view.
      const detail = 1 - THREE.MathUtils.smoothstep(distance, 95, 135);
      if (!individualFishLight.value && detail < 1) {
        const centre = onLoop(this.centre, route, schoolTime(route, t), runDistance(route, t), 0, runLift(route, t));
        this.lighting.sample(route.id, centre, t - route.sampled, school);
        route.sampled = t;
      }
      school.setW(0, runProgress(route, t) * 6 * TAU);
      setFishDetail(mesh, this.meshes.near, this.meshes.far, detail, fullFishMesh.value, individualFishLight.value);
      mesh.count = count;
      mesh.userData.schoolSize = route.count;
      mesh.visible = true;
      if (repaint) uploadPrefix(paint, mesh.count * 4);
      uploadPrefix(mesh.instanceMatrix, mesh.count * 16);
    }
    while (used < this.batches.length) this.batches[used++].mesh.visible = false;
  }
}

const pos = new THREE.Vector3(), velocity = new THREE.Vector3();
const current = new THREE.Vector4(), ahead = new THREE.Vector4();
