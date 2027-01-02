import * as THREE from 'three';
import { CELL_STEPS, type Shelter } from './shelter';
import { puffsOf, type PuffMeta } from './puffs';
import { FACADE_LIGHT_GLSL, SHADOW_UNIFORMS } from './shadowColour';
import { BRUSHWORK } from './brushstroke';
import { DISTANT_PAINT, plasterTexture } from './plaster';
import { random, SEA_BASE, SEA_SIZE, type Cloud } from './world';
import { dropAttachments } from './tileMemory';

// A repeating patch, wide enough that the wrap is always out of sight.
// These shapes never enter the collision, shadow or fog fields.
const TILE = 40000;
export const SKYLINE_END = 17500;
type Stack = readonly { kind: number; matrix: THREE.Matrix4 }[];
export interface SkylineSource {
  towers: Stack[];
  /** When present these are unique stacks, each placed at most once. */
  tops?: number[];
  profiles: { shelter: Shelter; seat: number }[];
  tone: THREE.Color;
  paintConcrete: THREE.IUniform<boolean>;
}

/** Scatter the horizon stacks, keeping adjacent rooflines staggered. */
export function skylineLayout(stacks: Stack[], tops?: number[]) {
  const rnd = random(125);
  const range = (lo: number, hi: number) => lo + (hi - lo) * rnd();
  const towers: { x: number; z: number; stack: Stack }[] = [];
  if (!stacks.length) return towers;
  const pool = tops?.map((_, i) => i);
  // Visit cells in seeded order so a finite pool fills all bearings.
  const cell = TILE / 16;
  const cells = Array.from({ length: 16 * 16 }, (_, i) => i);
  if (pool) for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  for (const n of cells) {
    const i = Math.floor(n / 16) - 8, j = n % 16 - 8;
    const cx = cell * (i + range(0.22, 0.78)), cz = cell * (j + range(0.22, 0.78));
    if (Math.max(Math.abs(cx), Math.abs(cz)) < SEA_SIZE / 2 || rnd() < 0.22) continue;
    const count = pool ? 2 + Math.floor(rnd() * 3) : 4 + Math.floor(rnd() * 6);
    const turn = rnd() * Math.PI, spacing = range(220, 405);
    const nearby: number[] = [];
    for (let k = 0; k < count; ++k) {
      const r = spacing * Math.sqrt(k), a = turn + k * 2.4;
      const x = cx + r * Math.cos(a), z = cz + r * Math.sin(a);
      if (Math.max(Math.abs(x), Math.abs(z)) < SEA_SIZE / 2 + 140) continue;
      if (!pool || !tops) {
        towers.push({ x, z, stack: stacks[Math.floor(rnd() * stacks.length)] });
        continue;
      }
      if (!pool.length) return towers;
      let pick = 0, best = -1;
      for (let attempt = 0; attempt < 8; attempt++) {
        const slot = Math.floor(rnd() * pool.length), h = tops[pool[slot]];
        const gap = Math.min(...nearby.map(v => Math.abs(h - v) / Math.max(h, v)));
        if (gap > best) { pick = slot; best = gap; }
        if (best > 0.2) break;
      }
      const [index] = pool.splice(pick, 1);
      nearby.push(tops[index]);
      towers.push({ x, z, stack: stacks[index] });
    }
  }
  return towers;
}

// Collapse the city's existing shelter volumes onto four facades. The
// first wall or slab along each column gives us the broken outline,
// window recesses and floor spacing, even at a few pixels per storey.
function facades(profiles: SkylineSource['profiles']) {
  const { width: w, height: h } = profiles[0].shelter.texture.image;
  const data = new Uint8Array(w * h * 4 * profiles.length);
  for (const [layer, { shelter }] of profiles.entries()) {
    const cells = shelter.texture.image.data as Uint8Array;
    const wall = (v: number) => Math.abs(v - 128) <= CELL_STEPS / 2;
    for (let z = 0; z < w; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = 4 * (x + w * (y + h * z));
      const slab = wall(cells[i + 2]);
      const row = (layer * h + y) * w;
      if (slab || wall(cells[i + 1])) {
        const k = 4 * (row + z);
        data[k] = Math.max(data[k], 255 - x * 240 / w);
        data[k + 1] = Math.max(data[k + 1], 255 - (w - 1 - x) * 240 / w);
      }
      if (slab || wall(cells[i + 3])) {
        const k = 4 * (row + x) + 2;
        data[k] = Math.max(data[k], 255 - z * 240 / w);
        data[k + 1] = Math.max(data[k + 1], 255 - (w - 1 - z) * 240 / w);
      }
    }
  }
  const t = new THREE.DataArrayTexture(data, w, h, profiles.length);
  t.generateMipmaps = true;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

// Use the same wind-stretched rolls and split crowns as the local deck,
// on a larger scale. Occasional high banks interrupt the roof line.
function cloudBanks() {
  const rnd = random(125);
  const range = (lo: number, hi: number) => lo + (hi - lo) * rnd();
  const banks: Cloud[] = [];
  for (let i = 0; i < 400; ++i) {
    const x = range(-TILE / 2, TILE / 2), z = range(-TILE / 2, TILE / 2);
    if (Math.max(Math.abs(x), Math.abs(z)) < SEA_SIZE / 2 + 450) continue;
    const w = range(475, 1120), d = w * range(0.48, 0.91);
    const h = rnd() < 0.1 ? range(770, 1480) : range(340, 710);
    banks.push({ min: [x - w, SEA_BASE, z - d], max: [x + w, SEA_BASE + h, z + d], shape: 'sea' });
  }
  const meta: PuffMeta = { cloud: [], form: [] };
  const centres: number[] = [], extents: number[] = [], forms: number[] = [];
  for (const [i, p] of puffsOf(banks, 91, undefined, meta).entries()) {
    if (Math.max(p.rx, p.rz) < 42 || p.y + p.ry < 0) continue;
    centres.push(p.x, p.y, p.z);
    extents.push(p.rx, p.ry, p.rz);
    forms.push(meta.form[6 * meta.cloud[i] + 1], meta.form[6 * meta.cloud[i] + 4]);
  }
  const geo = new THREE.InstancedBufferGeometry(), quad = new THREE.PlaneGeometry(2, 2);
  geo.setIndex(quad.index);
  geo.setAttribute('position', quad.attributes.position);
  geo.setAttribute('centre', new THREE.InstancedBufferAttribute(new Float32Array(centres), 3));
  geo.setAttribute('extent', new THREE.InstancedBufferAttribute(new Float32Array(extents), 3));
  geo.setAttribute('form', new THREE.InstancedBufferAttribute(new Float32Array(forms), 2));
  geo.instanceCount = centres.length / 3;
  return geo;
}

const VERT = /* glsl */ `
  out vec3 vRay;
  #ifdef BANK
    in vec3 centre, extent;
    in vec2 form;
    flat out vec2 vForm;
    flat out vec3 vEye, vRadius;
  #else
    in vec4 profile; // model, roof seat (positive at crown), shared tower centre (x,z)
    out vec3 vUv, vPaint, vOffset;
    flat out vec4 vBox;
    flat out vec3 vNormal;
    flat out int vSide;
  #endif
  void main() {
    #ifdef BANK
      vec3 c = centre;
    #else
      vec3 c = vec3(profile.z, 0.0, profile.w);
    #endif
    c.xz -= ${TILE}.0 * round((c.xz - cameraPosition.xz) / ${TILE}.0);
    float range = length(c.xz - cameraPosition.xz);
    // Beyond the playable district the scenery recedes under the deck
    // well before it could pass for a reachable roof.
    float rise = smoothstep(2300.0, 4150.0, range);
    if (rise == 0.0 || range > ${SKYLINE_END}.0 + 2200.0) {
      gl_Position = vec4(2.0, 0.0, 0.0, 1.0);
      return;
    }
    #ifdef BANK
      // In unit-sphere space, bound the apparent disc with a tangent
      // quad. The fragment finds the actual front, including its depth.
      c.y = mix(${SEA_BASE.toFixed(1)}, c.y, rise);
      vRadius = extent * vec3(1.0, rise, 1.0);
      vEye = (cameraPosition - c) / vRadius;
      vec3 n = normalize(vEye);
      vec3 side = normalize(vec3(n.z, 0.0, -n.x));
      vec3 plane = position.x * side + position.y * cross(n, side);
      vec3 world = c + vRadius * plane * 1.12 * inversesqrt(1.0 - 1.0 / dot(vEye, vEye));
      vForm = vec2(mix(${SEA_BASE.toFixed(1)}, form.x, rise), form.y * rise);
      vRay = world - cameraPosition;
    #else
      vec3 p = position + 0.5;
      vNormal = normalize(mat3(instanceMatrix) * normal);
      vSide = abs(normal.x) > 0.5 ? (normal.x > 0.0 ? 1 : 0) : (normal.z > 0.0 ? 3 : 2);
      vUv = vec3(abs(normal.x) > 0.5 ? p.z : p.x, p.y, profile.x);
      // Tuck the roof down inside the broken parapet at the same height
      // where the next model sits in the playable tower.
      if (normal.y > 0.5) p.y = abs(profile.y);
      vec3 world = (instanceMatrix * vec4(p, 1.0)).xyz;
      // Keep the pigment on the original tower as it wraps and sinks.
      vPaint = world;
      mat3 axes = mat3(instanceMatrix);
      vec3 size = vec3(length(axes[0]), length(axes[1]), length(axes[2]));
      vOffset = size * (p - 0.5);
      vBox = vec4(0.5 * size, profile.y);
      world.xz += c.xz - profile.zw;
      world.y -= (1.0 - rise) * 1500.0;
      // Rotate into the box's axes. Height and range are unchanged.
      vRay = ((world - cameraPosition) * axes) / size;
    #endif
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
    // The backdrop has its own linear depth buffer, beyond camera.far.
    gl_Position.z = 0.0;
  }`;

const FRAG = /* glsl */ `
  uniform vec3 sun;
  in vec3 vRay;
  #ifdef BANK
    uniform highp sampler3D tDetail;
    flat in vec2 vForm;
    flat in vec3 vEye, vRadius;
  #else
    uniform highp sampler2DArray tFacades;
    uniform sampler2D plaster;
    uniform bool paintConcrete;
    uniform float brushwork;
    ${DISTANT_PAINT}
    ${FACADE_LIGHT_GLSL}
    in vec3 vUv, vPaint, vOffset;
    flat in vec4 vBox;
    flat in vec3 vNormal;
    flat in int vSide;
  #endif
  out vec4 sampleData;
  void main() {
    float dist = length(vRay);
    #ifdef BANK
      vec3 dir = normalize(vRay / vRadius);
      vec3 nearest = vEye - dir * dot(dir, vEye);
      float chord = 1.0 - dot(nearest, nearest);
      // The same billow field as the near puffs breaks the silhouette.
      // Sample the tangent plane so small moves don't crawl along the rim.
      vec3 tangent = cameraPosition + (nearest - vEye) * vRadius;
      float swell = textureLod(tDetail, tangent / 510.0, 0.0).r - 0.5;
      chord += 0.34 * swell;
      if (chord <= 0.0) discard;
      vec3 hit = nearest - dir * sqrt(chord);
      vec3 n = normalize(hit / vRadius);
      dist = length((hit - vEye) * vRadius);
      float height = (cameraPosition.y + vRay.y * dist / length(vRay) - vForm.x) / vForm.y;
      // Group the little folds by their parent bank's exposure to the sky.
      float light = 0.56 * dot(n, sun) + 0.18 * n.y + 0.54 * height - 0.40 - 0.23 * sun.y;
      sampleData = vec4(dist, light, 1.0, 1.0);
    #else
      float wall = abs(vNormal.y) > 0.5 ? 1.0 : texture(tFacades, vUv, -0.8)[vSide];
      vec3 dab = distantPaint(vPaint, vOffset, vBox.xyz, -vRay, vBox.w > 0.0, paintConcrete ? brushwork : 0.0);
      if (wall < 0.16) discard;
      float facing = dot(vNormal, sun);
      float light = (0.32 + 0.28 * facing + 0.66 * max(facing, 0.0)) * wall * wall;
      // Keep the sunlight threshold independent of the wall's value.
      float value = abs(vNormal.y) > 0.5 ? 1.0 : facadeValue(vNormal.xz, sun.xz);
      // The composite reserves positive values in this channel for clouds.
      sampleData = vec4(dist, light, min(value * (1.0 + dab.x) - 1.0, 0.0), 1.0) * dab.z;
    #endif
    // Submerged fragments must not erase the ridge behind them.
    if (cameraPosition.y + vRay.y * dist / length(vRay) < -65.0) discard;
    gl_FragDepth = dist / ${SKYLINE_END}.0;
  }`;

export function skylineTowers({ towers, profiles, tops, paintConcrete }: SkylineSource, sun: THREE.IUniform) {
  const layout = skylineLayout(towers, tops);
  if (!layout.length) return;
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG,
    alphaToCoverage: true,
    uniforms: {
      sun, facadeContrast: SHADOW_UNIFORMS.facadeContrast, tFacades: { value: facades(profiles) },
      paintConcrete, brushwork: BRUSHWORK, plaster: { value: plasterTexture() },
    },
  });
  const count = layout.reduce((n, t) => n + t.stack.length, 0);
  const profile = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, count);
  mesh.geometry.setAttribute('profile', profile);
  const unpack = profiles.map(p => p.shelter.toUV.clone().invert());
  const m = new THREE.Matrix4();
  let i = 0;
  for (const { x, z, stack } of layout) {
    for (const [level, { kind, matrix }] of stack.entries()) {
      m.copy(matrix).setPosition(x, matrix.elements[13], z).multiply(unpack[kind]);
      mesh.setMatrixAt(i, m);
      const seat = profiles[kind].seat;
      profile.setXYZW(i++, kind, level === stack.length - 1 ? seat : -seat, x, z);
    }
  }
  mesh.frustumCulled = false;
  return mesh;
}

// Only depth, light, material and coverage are stored. Colour and mist
// are applied once to the visible surface by the cloud composite.
export class Skyline {
  readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, samples: 4, resolveDepthBuffer: false, storeMultisampledDepthBuffer: false,
  });
  private readonly scene = new THREE.Scene();
  readonly banks = cloudBanks();
  towers?: ReturnType<typeof skylineTowers>;

  constructor(private readonly sun: THREE.IUniform, tDetail: THREE.IUniform) {
    const banks = new THREE.Mesh(this.banks, new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: FRAG, defines: { BANK: 1 }, uniforms: { sun, tDetail },
    }));
    banks.frustumCulled = false;
    this.add(banks);
  }

  private add(mesh: THREE.Mesh) {
    mesh.renderOrder = this.scene.children.length;
    this.scene.add(mesh);
    // The resolve that follows the last draw reads only colour.
    mesh.onAfterRender = renderer => {
      if (mesh === this.scene.children.at(-1)) dropAttachments(renderer, 'DEPTH');
    };
  }

  addTowers(source: SkylineSource) {
    const mesh = skylineTowers(source, this.sun);
    this.towers = mesh;
    if (mesh) this.add(mesh);
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera, width: number, height: number) {
    this.target.setSize(width, height);
    renderer.setRenderTarget(this.target);
    renderer.clear(true, true, false);
    renderer.render(this.scene, camera);
  }
}
