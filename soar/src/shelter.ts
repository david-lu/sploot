import * as THREE from 'three';
import { CITY_SHADOW_GLSL, cityShadowUniforms } from './cityShadow';
import { gardenMap } from './garden';
import { CELL_STEPS } from './wallAO';
export { CELL_STEPS };

// In the building model's own coordinates, shared by all its instances and
// levels of detail. The supplied models are roughly 15 m wide and up to 96 m tall.
const WIDTH = 48, HEIGHT = 160, RADIUS = 3;

const REACH = 127 / CELL_STEPS;
const dimensions = [WIDTH, HEIGHT, WIDTH], strides = [1, WIDTH, WIDTH * HEIGHT];

/** Project a wall or slab along its normal. Record the location of the
 * nearest face along each column, including intersections without a shared
 * mesh edge. Sloping rubble retains the screen-space contact shading. */
function projectFace(data: Uint8Array, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3,
                     axis: number, aligned: boolean, top?: Float32Array) {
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
    if (top) top[j + i * WIDTH] = Math.max(top[j + i * WIDTH], height);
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
  toUV: THREE.Matrix4;
  garden: ReturnType<typeof gardenMap>;
  shadows: ReturnType<typeof cityShadowUniforms>;
}

/** Project the solid triangles from above. Leave missing slabs and light wells open. */
export function buildingShelter(mesh: THREE.Mesh, shadows = cityShadowUniforms()): Shelter {
  const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
  const size = box.getSize(new THREE.Vector3());
  const toUV = new THREE.Matrix4().makeScale(1 / size.x, 1 / size.y, 1 / size.z)
    .multiply(new THREE.Matrix4().makeTranslation(-box.min.x, -box.min.y, -box.min.z));
  const transform = new THREE.Matrix4().makeScale(WIDTH, HEIGHT, WIDTH).multiply(toUV).multiply(mesh.matrixWorld);
  const top = new Float32Array(WIDTH * WIDTH);
  const data = new Uint8Array(WIDTH * WIDTH * HEIGHT * 4);
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const point = (v: THREE.Vector3, i: number) => v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(transform);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < (index ? index.count : position.count); t += 3) {
    point(a, t); point(b, t + 1); point(c, t + 2);
    const n = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
    projectFace(data, a, b, c, 1, Math.abs(n.y) > 0.99, top);
    if (Math.abs(n.x) > 0.99) projectFace(data, a, b, c, 0, true);
    if (Math.abs(n.z) > 0.99) projectFace(data, a, b, c, 2, true);
  }

  // An outside wall has at most half the neighbourhood overhead. A floor
  // deeper inside sees less sky. Sum each horizontal slice once and store
  // the soft falloff in red for one filtered lookup per pixel.
  const stride = WIDTH + 1, sum = new Uint16Array(stride * stride);
  const area = (2 * RADIUS + 1) ** 2;
  for (let y = 0; y < HEIGHT; y++) {
    for (let z = 0; z < WIDTH; z++) {
      let row = 0;
      for (let x = 0; x < WIDTH; x++) {
        // One cell of clearance prevents a roof from covering itself.
        if (top[x + WIDTH * z] > y + 1.5) row++;
        const i = x + 1 + stride * (z + 1);
        sum[i] = row + sum[i - stride];
      }
    }
    for (let z = 0; z < WIDTH; z++) for (let x = 0; x < WIDTH; x++) {
      const l = Math.max(x - RADIUS, 0), r = Math.min(x + RADIUS + 1, WIDTH);
      const t = Math.max(z - RADIUS, 0) * stride, b = Math.min(z + RADIUS + 1, WIDTH) * stride;
      const cover = (sum[b + r] - sum[b + l] - sum[t + r] + sum[t + l]) / area;
      data[4 * (x + WIDTH * (y + HEIGHT * z))] = Math.round(255 * THREE.MathUtils.smoothstep(cover, 0.55, 1));
    }
  }
  const texture = new THREE.Data3DTexture(data, WIDTH, HEIGHT, WIDTH);
  texture.format = THREE.RGBAFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, toUV, garden: gardenMap(top, WIDTH, HEIGHT), shadows };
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
  // The volume ends at the broken roof of one model. In a stack the
  // next model starts with a broad floor. Estimate its share of the sky
  // from the gap below it and the distance inside its nearest open edge.
  float slabShelter() {
    float gap = (vSlabAbove.x - vShelter.y) * vWallExtent.y;
    if (vSlabAbove.y <= 0.0 || gap < 0.0) return 0.0;
    vec2 inset = (vSlabAbove.y - abs(vShelter.xz - 0.5)) * vWallExtent.xz;
    float span = min(vWallExtent.x, vWallExtent.z);
    float edge = min(inset.x, inset.y);
    float cover = smoothstep(-0.045 * span, 0.03 * span, edge);
    float reach = 0.32 * span + max(0.0, edge);
    return cover * (1.0 - smoothstep(0.0, reach, gap));
  }

  vec3 wallNormal(vec3 viewN) {
    vec3 worldN = viewN * mat3(viewMatrix);
    return vec3(dot(worldN.xz, vWallX), worldN.y, dot(worldN.xz, vec2(-vWallX.y, vWallX.x)));
  }

  // Sample one shelter radius each way along a surface. Convert the
  // world tangent to cells before measuring it on a stretched instance.
  float shelterChange(vec2 tangent) {
    vec2 stepUV = tangent / vWallExtent.xz;
    float cells = length(stepUV * vec2(textureSize(tShelter, 0).xz));
    vec3 offset = vec3(stepUV.x, 0.0, stepUV.y) * (${RADIUS.toFixed(1)} / max(cells, 1e-6));
    return textureLod(tShelter, vShelter - offset, 0.0).r
         - textureLod(tShelter, vShelter + offset, 0.0).r;
  }

  float distantShelter(vec3 sun, vec3 viewPos, vec3 viewN) {
    if (cityBakedOn) {
      vec3 world = cameraPosition + (viewPos + viewN * cityBakedBias.y) * mat3(viewMatrix);
      return bakedCover(world);
    }
    // Standalone buildings without a city map can still shade their own openings.
    vec3 ray = wallNormal(sun) / vWallExtent;
    ray /= max(length(ray.xz), abs(ray.y));
    float nearCover = textureLod(tShelter, vShelter + ${RADIUS / WIDTH} * ray, 0.0).r;
    float farCover = textureLod(tShelter, vShelter + 0.25 * ray, 0.0).r;
    return max(nearCover, farCover);
  }
`;

/** Packed meshes need their unpacking matrix. Pencil vertices are already in model space. */
export function bindShelter(shader: THREE.WebGLProgramParametersWithUniforms, shelter: Shelter, unpack?: THREE.Matrix4) {
  Object.assign(shader.uniforms, shelter.shadows);
  shader.uniforms.shelterUV = { value: unpack ? shelter.toUV.clone().multiply(unpack) : shelter.toUV };
  shader.uniforms.tShelter = { value: shelter.texture };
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
