import * as THREE from 'three';
import { CITY_SHADOW_GLSL, cityShadowUniforms } from './cityShadow';
import { gardenMap } from './garden';
import { mossAtlas, wallGardens } from './mossProjection';
import { CELL_STEPS } from './wallAO';
import { readShadow, saveShadows } from './shadowCache';
export { CELL_STEPS };

// In the building model's own coordinates, shared by all its instances and
// levels of detail. The supplied models are roughly 15 m wide and up to 96 m tall.
export const WIDTH = 48, HEIGHT = 160;
const RADIUS = 3;
// Cells from a floor to the slab over it, a low storey of these models.
const CEILING = 4;
// Cover one radius inside a straight edge. A jamb changes by this much.
const JAMB = RADIUS / Math.hypot(RADIUS, CEILING);

const REACH = 127 / CELL_STEPS;
const dimensions = [WIDTH, HEIGHT, WIDTH], strides = [1, WIDTH, WIDTH * HEIGHT];

/** Project a wall or slab along its normal. Record the location of the
 * nearest face along each column, including intersections without a shared
 * mesh edge. Sloping rubble retains the screen-space contact shading. */
function projectFace(data: Uint8Array, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3,
                     axis: number, aligned: boolean, projection: Float32Array) {
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const x = a.getComponent(u), y = a.getComponent(v), h = a.getComponent(axis);
  const bx = b.getComponent(u) - x, by = b.getComponent(v) - y, bh = b.getComponent(axis) - h;
  const cx = c.getComponent(u) - x, cy = c.getComponent(v) - y, ch = c.getComponent(axis) - h;
  const det = bx * cy - by * cx;
  if (Math.abs(det) < 1e-6) return;
  const x0 = Math.max(0, Math.floor(x + Math.min(0, bx, cx)));
  const x1 = Math.min(dimensions[u], Math.ceil(x + Math.max(0, bx, cx)));
  const y0 = Math.max(0, Math.floor(y + Math.min(0, by, cy)));
  const y1 = Math.min(dimensions[v], Math.ceil(y + Math.max(0, by, cy)));
  for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
    const dx = i + 0.5 - x, dy = j + 0.5 - y;
    const s = (dx * cy - dy * cx) / det, t = (dy * bx - dx * by) / det;
    if (s < -1e-5 || t < -1e-5 || s + t > 1.00001) continue;
    const height = h + s * bh + t * ch;
    // When projecting onto XZ, u is Z and v is X. Include sloping roofs
    // in the shelter and garden height even if they cannot form a wash.
    if (axis === 1) {
      projection[j + i * WIDTH] = Math.max(projection[j + i * WIDTH], height);
    } else {
      // Reduce the full-height wall samples to square elevation maps.
      // Both views of an axis use the same horizontal direction.
      const along = axis === 0 ? j : i, up = axis === 0 ? i : j;
      const side = axis === 0 ? 0 : 2;
      const at = along + WIDTH * (Math.floor(up * WIDTH / HEIGHT) + side * WIDTH);
      const far = at + WIDTH * WIDTH;
      projection[at] = Math.min(projection[at], Math.max(0, height));
      projection[far] = Math.min(projection[far], Math.max(0, WIDTH - height));
    }
    if (!aligned) continue;
    const plane = height - 0.5;
    const start = Math.max(0, Math.ceil(plane - REACH));
    const end = Math.min(dimensions[axis] - 1, Math.floor(plane + REACH));
    const row = i * strides[u] + j * strides[v];
    for (let k = start; k <= end; k++) {
      const at = 4 * (row + k * strides[axis]) + 1 + axis;
      const offset = Math.round((plane - k) * CELL_STEPS);
      if (Math.abs(offset) < Math.abs(data[at] - 128)) data[at] = 128 + offset;
    }
  }
}

export interface Shelter {
  texture: THREE.Data3DTexture;
  depths: Float32Array;
  toUV: THREE.Matrix4;
  garden: ReturnType<typeof gardenMap> & { atlas: THREE.DataArrayTexture; layer: number };
  shadows: ReturnType<typeof cityShadowUniforms>;
}

// A slab can cover a whole floor even after the walls have fallen away.
// Estimate the width of the opening visible from each point using the
// four elevations already projected for the gardens. Broad openings let
// in reflected sky around surviving posts. A single window stays recessed.
function sideLight(depths: Float32Array) {
  const n = WIDTH / 2, radius = 7;
  const open = new Uint8Array(n * WIDTH * n);
  for (let side = 0; side < 4; side++) for (let y = 0; y < WIDTH; y++) {
    const row = (side * WIDTH + y) * WIDTH;
    for (let u = 0; u < n; u++) {
      const lo = Math.max(0, 2 * u + 1 - radius), hi = Math.min(WIDTH, 2 * u + 1 + radius);
      for (let d = 0; d < n; d++) {
        // Count rays reaching this depth, allowing for half a cell at
        // the receiving wall. Exclude the intact skin of the building.
        const depth = Math.max(RADIUS, 2 * d);
        let visible = 0;
        for (let i = lo; i < hi; i++) if (depths[row + i] >= depth) visible++;
        const reach = THREE.MathUtils.smoothstep(visible / (hi - lo), 0.28, 0.68);
        if (!reach) break; // No deeper point can see more of this opening.
        const across = side % 2 ? n - 1 - d : d;
        const x = side < 2 ? across : u, z = side < 2 ? u : across;
        // Eight Z slices per layer. Four fit in RGBA, another four
        // beside them. Native and WebGL both interpolate between slices.
        const at = 4 * (x + n * ((z >> 2) & 1) + WIDTH * (y + WIDTH * (z >> 3))) + (z & 3);
        open[at] = Math.max(open[at], Math.round(255 * reach));
      }
    }
  }
  return open;
}

/** Share one small record between several buildings. Stream the records
 * in order so we never need a second copy of the city's volume textures. */
const topBytes = WIDTH * WIDTH * 4, volumeBytes = topBytes * HEIGHT, depthBytes = 4 * topBytes;
export async function cachedShelters(meshes: THREE.Mesh[], keys: string[], shadows: Shelter['shadows']) {
  const shelters: Shelter[] = [], pending: { slot: string; key: string; first: number; count: number }[] = [];
  const stride = topBytes + volumeBytes + depthBytes, batch = 8;
  for (let first = 0; first < meshes.length; first += batch) {
    const count = Math.min(batch, meshes.length - first);
    const slot = 'shelter-' + first;
    const key = ['v2', WIDTH, HEIGHT, RADIUS, CEILING, CELL_STEPS, ...keys.slice(first, first + count)].join('/');
    const saved = await readShadow(slot, key, count * stride);
    if (!saved) pending.push({ slot, key, first, count });
    for (let i = 0; i < count; i++) {
      shelters.push(buildingShelter(meshes[first + i], shadows, first + i, saved?.subarray(i * stride, (i + 1) * stride)));
    }
  }
  function* records() {
    for (const { slot, key, first, count } of pending) {
      const bytes = new Uint8Array(count * stride);
      for (let i = 0; i < count; i++) {
        const { garden, texture, depths } = shelters[first + i];
        bytes.set(new Uint8Array(garden.top.buffer, garden.top.byteOffset, topBytes), i * stride);
        bytes.set(texture.image.data as Uint8Array, i * stride + topBytes);
        bytes.set(new Uint8Array(depths.buffer, depths.byteOffset, depthBytes), i * stride + topBytes + volumeBytes);
      }
      yield { slot, key, bytes };
    }
  }
  void saveShadows(records());
  return shelters;
}

/** Project the solid triangles from above. Leave missing slabs and light wells open. */
export function buildingShelter(mesh: THREE.Mesh, shadows = cityShadowUniforms(), model = 0, saved?: Uint8Array): Shelter {
  const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
  const top = saved ? new Float32Array(saved.buffer, saved.byteOffset, WIDTH * WIDTH) : new Float32Array(WIDTH * WIDTH);
  const data = saved ? saved.subarray(topBytes, topBytes + volumeBytes) : new Uint8Array(volumeBytes);
  const depths = saved ? new Float32Array(saved.buffer, saved.byteOffset + topBytes + volumeBytes, 4 * WIDTH * WIDTH)
    : new Float32Array(4 * WIDTH * WIDTH).fill(Infinity);
  if (!saved) {
    const toUV = shelterTransform(box);
    const transform = new THREE.Matrix4().makeScale(WIDTH, HEIGHT, WIDTH).multiply(toUV).multiply(mesh.matrixWorld);
    projectShelter(position, index, transform, top, data, depths);
  }
  return restoreShelter(box, shadows, model, top, data, depths);
}

function shelterTransform(box: THREE.Box3) {
  const size = box.getSize(new THREE.Vector3());
  return new THREE.Matrix4().makeScale(1 / size.x, 1 / size.y, 1 / size.z)
    .multiply(new THREE.Matrix4().makeTranslation(-box.min.x, -box.min.y, -box.min.z));
}

export function restoreShelter(box: THREE.Box3, shadows: Shelter['shadows'], model: number, top: Float32Array,
                               data: Uint8Array, depths: Float32Array): Shelter {
  const toUV = shelterTransform(box);
  const texture = new THREE.Data3DTexture(data, WIDTH, HEIGHT, WIDTH);
  texture.format = THREE.RGBAFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const roof = gardenMap(top, WIDTH, HEIGHT);
  const garden = { ...roof, atlas: mossAtlas(roof, wallGardens(roof, depths), sideLight(depths)), layer: model };
  return { texture, depths, toUV, garden, shadows };
}

function projectShelter(position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, index: THREE.BufferAttribute | null,
                        transform: THREE.Matrix4, top: Float32Array, data: Uint8Array, depths: Float32Array) {
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const point = (v: THREE.Vector3, i: number) => v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < (index ? index.count : position.count); t += 3) {
    point(a, t); point(b, t + 1); point(c, t + 2);
    const n = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
    projectFace(data, a, b, c, 1, Math.abs(n.y) > 0.99, top);
    if (Math.abs(n.x) > 0.55) projectFace(data, a, b, c, 0, Math.abs(n.x) > 0.99, depths);
    if (Math.abs(n.z) > 0.55) projectFace(data, a, b, c, 2, Math.abs(n.z) > 0.99, depths);
  }

  // Each roof cell hides the share of the sky it fills from a floor one
  // storey below. An outside wall has half the sky overhead, so store the
  // rest of the cover: x / hypot(x, CEILING) at x cells inside a straight
  // edge. It keeps rising across the floor and leaves no contour inside.
  // The roofs only gain cells going down, so add each one once.
  const kernel = new Float32Array(WIDTH * WIDTH);
  for (let z = 0; z < WIDTH; z++) for (let x = 0; x < WIDTH; x++) {
    kernel[x + WIDTH * z] = CEILING ** 2 / (Math.PI * (x * x + z * z + CEILING ** 2) ** 2);
  }
  const order = Array.from(top.keys()).sort((i, j) => top[j] - top[i]);
  const cover = new Float32Array(WIDTH * WIDTH);
  let next = 0;
  for (let y = HEIGHT - 1; y >= 0; y--) {
    // One cell of clearance prevents a roof from covering itself.
    for (; next < order.length && top[order[next]] > y + 1.5; next++) {
      const ax = order[next] % WIDTH, az = Math.floor(order[next] / WIDTH);
      for (let z = 0; z < WIDTH; z++) {
        const row = WIDTH * Math.abs(z - az), at = WIDTH * z;
        for (let x = 0; x < WIDTH; x++) cover[at + x] += kernel[row + Math.abs(x - ax)];
      }
    }
    if (!next) continue;
    for (let z = 0; z < WIDTH; z++) for (let x = 0; x < WIDTH; x++) {
      data[4 * (x + WIDTH * (y + HEIGHT * z))] = Math.round(255 * THREE.MathUtils.clamp(2 * cover[x + WIDTH * z] - 1, 0, 1));
    }
  }
}

const VOLUME = /* glsl */ `
  varying vec3 vShelter;
  flat varying vec3 vWallExtent;
  flat varying vec2 vWallX;
  flat varying vec2 vSlabAbove;
`;

const SHELTER_GLSL = /* glsl */ `
  #define CITY_SHELTER
  ${CITY_SHADOW_GLSL}
  uniform highp sampler3D tShelter;
  #ifndef CITY_CONCRETE
    uniform highp sampler2DArray gardenMap;
  #endif
  float sideSlice(vec2 xy, int z) {
    float halfWidth = float(textureSize(gardenMap, 0).x) * 0.5;
    float x = clamp(xy.x * halfWidth, 0.5, halfWidth - 0.5);
    x += float((z >> 2) & 1) * halfWidth;
    vec3 uv = vec3(x / (2. * halfWidth), xy.y, float(5 + (z >> 3)));
    return textureLod(gardenMap, uv, 0.)[z & 3];
  }
  float openSide() {
    float z = clamp(vShelter.z * 24. - 0.5, 0., 23.);
    return mix(sideSlice(vShelter.xy, int(z)), sideSlice(vShelter.xy, int(ceil(z))), fract(z));
  }

  // The volume ends at the broken roof of one model. In a stack the
  // next model starts with a broad floor. It hides the same share of the
  // sky as a roof in the volume: x / hypot(x, gap) at x metres inside its
  // nearest edge and gap metres below it.
  float slabShelter() {
    float gap = (vSlabAbove.x - vShelter.y) * vWallExtent.y;
    if (vSlabAbove.y <= 0.0 || gap < 0.0) return 0.0;
    vec2 inset = (vSlabAbove.y - abs(vShelter.xz - 0.5)) * vWallExtent.xz;
    float edge = max(0.0, min(inset.x, inset.y));
    return edge / max(length(vec2(edge, gap)), 1e-6);
  }

  // Sun glints and bare-wall exposure stop within a shelter radius of an opening.
  float recessed(float cover) {
    return smoothstep(0.0, ${JAMB.toFixed(4)}, cover);
  }

  // How far the face looks down, from 0 for a wall to 1 for a ceiling.
  float faceDown() {
    vec3 face = cross(dFdx(vShelter), dFdy(vShelter)) / vWallExtent;
    return max(0.0, -face.y / max(length(face), 1e-20));
  }

  // A slab does not shelter its own underside. Read the cover from the
  // air below it. Nothing covers the air under the model.
  float skyCover() {
    float y = vShelter.y * ${HEIGHT.toFixed(1)} - 1.5 * faceDown();
    return texture(tShelter, vec3(vShelter.x, y / ${HEIGHT.toFixed(1)}, vShelter.z)).r * clamp(y + 1.0, 0.0, 1.0);
  }

  vec3 wallNormal(vec3 viewN) {
    vec3 worldN = viewN * mat3(viewMatrix);
    return vec3(dot(worldN.xz, vWallX), worldN.y, dot(worldN.xz, vec2(-vWallX.y, vWallX.x)));
  }

  // Sample one shelter radius each way along a surface. Convert the
  // world tangent to cells before measuring it on a stretched instance.
  // Return the share of the change across a straight edge.
  float shelterChange(vec2 tangent) {
    vec2 stepUV = tangent / vWallExtent.xz;
    float cells = length(stepUV * vec2(textureSize(tShelter, 0).xz));
    vec3 offset = vec3(stepUV.x, 0.0, stepUV.y) * (${RADIUS.toFixed(1)} / max(cells, 1e-6));
    return clamp((textureLod(tShelter, vShelter - offset, 0.0).r
                - textureLod(tShelter, vShelter + offset, 0.0).r) / ${JAMB.toFixed(4)}, -1.0, 1.0);
  }

  float distantShelter(vec3 sun, vec3 viewPos, vec3 viewN) {
    if (cityBakedOn) {
      vec3 world = cameraPosition + (viewPos + viewN * cityBakedBias.y) * mat3(viewMatrix);
      return bakedCover(world, length(viewPos));
    }
    // Standalone buildings without a city map can still shade their own openings.
    vec3 ray = wallNormal(sun) / vWallExtent;
    ray /= max(length(ray.xz), abs(ray.y));
    float nearCover = textureLod(tShelter, vShelter + ${RADIUS / WIDTH} * ray, 0.0).r;
    float farCover = textureLod(tShelter, vShelter + 0.25 * ray, 0.0).r;
    return recessed(max(nearCover, farCover));
  }
`;

/** Packed meshes need their unpacking matrix. Pencil vertices are already in model space. */
export function bindShelter(shader: THREE.WebGLProgramParametersWithUniforms, shelter: Shelter, unpack?: THREE.Matrix4) {
  Object.assign(shader.uniforms, shelter.shadows);
  shader.uniforms.shelterUV = { value: unpack ? shelter.toUV.clone().multiply(unpack) : shelter.toUV };
  shader.uniforms.tShelter = { value: shelter.texture };
  shader.uniforms.gardenMap = { value: shelter.garden.atlas };
  shader.vertexShader = 'uniform mat4 shelterUV;\nattribute vec2 slabAbove;\n' + VOLUME + shader.vertexShader.replace(
    '#include <fog_vertex>', `
    vSlabAbove = slabAbove;
    vShelter = (shelterUV * vec4(${unpack ? 'position' : 'mix(position, b, edgeT)'}, 1.0)).xyz;
    // Recover the scale and turn of the volume for both wall contacts
    // and sunlight, including the instance's non-uniform stretch.
    mat3 wallAxes = mat3(modelMatrix);
    #ifdef USE_INSTANCING
      wallAxes *= mat3(instanceMatrix);
    #else
      ${unpack ? '' : 'wallAxes *= mat3(inst);'}
    #endif
    wallAxes *= inverse(mat3(shelterUV));
    vWallExtent = vec3(length(wallAxes[0]), length(wallAxes[1]), length(wallAxes[2]));
    vWallX = normalize(wallAxes[0].xz);
    #include <fog_vertex>`);
  shader.fragmentShader = VOLUME + SHELTER_GLSL + shader.fragmentShader;
}
