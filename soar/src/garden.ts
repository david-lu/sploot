import * as THREE from 'three';
import { maskBuildingLines } from './actorShadows';
import { uploadPrefix } from './uploads';
import { brushStrokes, STROKE_ROWS } from './brushstroke';
import { castShadows } from './shadowColour';
import { random } from './world';
import { PART, plantGeometry, type Plant } from './gardenPlants';
import { gardenShade } from './gardenShade';

export const GARDEN_FROM = 0.64;
export const GARDEN_REACH = 48;

// The moss and living leaves share a wash of cool sage through warm olive.
// Use roof coordinates so the colour follows each patch around a corner.
export const FOLIAGE_GLSL = /* glsl */ `
  vec3 foliage(vec2 roof, float variation, float value) {
    float warmth = 0.44 + 0.23 * sin(dot(roof, vec2(28.0, 14.0)))
                         + 0.19 * cos(dot(roof, vec2(-13.0, 33.0)));
    // Keep some sage in the deepest beds. Both the moss and the lower
    // leaves still receive cast shadows and cloud cover after this wash.
    vec3 green = mix(vec3(0.04, 0.195, 0.135), vec3(0.32, 0.445, 0.092),
                     clamp(warmth + variation, 0.0, 1.0));
    return mix(vec3(0.032, 0.10, 0.074), green, value);
  }
`;

// Sample the same roof projection as shelter. The wall shader needs only
// approximate heights, but the stems must meet the original slab exactly.
export function gardenMap(top: Float32Array, width: number, height: number) {
  const data = new Uint8Array(width * width * 4);
  const rnd = random(812);
  // Broken islands of green, mostly along the margins. Leave bare stone
  // between them and a clear run through the centre of the roof.
  const pools = Array.from({ length: 48 }, (_, i) => {
    const a = rnd(), b = rnd() * 0.19;
    const x = [a, b, a, 1 - b][i % 4], z = [b, a, 1 - b, a][i % 4];
    return { x, z, r: 0.045 + 0.16 * rnd() };
  });
  for (let i = 0; i < top.length; i++) {
    const h = top[i] / height;
    if (h < GARDEN_FROM) continue;
    const x = (i % width + 0.5) / width, z = (Math.floor(i / width) + 0.5) / width;
    let cover = 0;
    for (const p of pools) {
      const d2 = ((x - p.x) ** 2 + (z - p.z) ** 2) / (p.r * p.r);
      cover = Math.max(cover, 1 - d2);
    }
    const fleck = Math.sin(32 * x + 9 * z) * Math.cos(29 * z - 12 * x);
    // A narrow break winding down to the parapet keeps the lip visible.
    const path = Math.abs(x - 0.685 - 0.026 * Math.sin(25 * z));
    const margin = THREE.MathUtils.smoothstep(path + 0.42 * z, 0.075, 0.15);
    // Two shoulders along the approach taper into the larger beds.
    const shoulder = 1 - ((path - 0.136) / 0.069) ** 2 - ((z - 0.19) / 0.21) ** 2;
    cover = Math.max(cover, shoulder);
    const growth = margin * THREE.MathUtils.clamp(cover + 0.18 * fleck + 0.21 * (rnd() - 0.5), 0, 1);
    data[4 * i] = Math.round(255 * growth);
    data[4 * i + 1] = Math.round(255 * h);
    // Filtering across a broken rim must distinguish bare stone from air.
    data[4 * i + 3] = 255;
  }

  const map = new THREE.DataTexture(data, width, width, THREE.RGBAFormat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { map, top, height };
}

// Keep the seeded layout when the camera moves. Reuse these records when
// the same garden slot is assigned to another roof.
class PlantRoot {
  readonly root = new THREE.Vector4();
  readonly bloom = new THREE.Vector3();
  readonly bounds = new THREE.Sphere();
  shade = 0;
  nearSq = 0;
  level = 0;
}

function plantBatch(geometry: THREE.InstancedBufferGeometry, material: THREE.Material, name: string, room: number) {
  const roots = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const blooms = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('root', roots);
  geometry.setAttribute('bloom', blooms);
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  maskBuildingLines(mesh);
  mesh.name = name;
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  mesh.receiveShadow = true;
  return {
    mesh,
    add({ root, bloom }: PlantRoot) {
      const i = geometry.instanceCount++;
      roots.setXYZW(i, root.x, root.y, root.z, root.w);
      blooms.setXYZ(i, bloom.x, bloom.y, bloom.z);
    },
    upload() {
      mesh.visible = geometry.instanceCount > 0;
      if (!mesh.visible) return;
      uploadPrefix(roots, 4 * geometry.instanceCount);
      uploadPrefix(blooms, 3 * geometry.instanceCount);
    },
  };
}

// A building only carries the moss and the roof projection. Fill reusable
// draw buffers from its position when it comes into view, never in the map.
export class RoofGarden extends THREE.Group {
  private readonly batches;
  private readonly shade;
  private source?: ReturnType<typeof gardenMap>;

  constructor(material: THREE.Material) {
    super();
    this.visible = false;
    this.matrixAutoUpdate = false;
    const layer = (kind: Plant, patches: number, radius: number, count: number) => {
      const shape = plantGeometry(kind);
      const room = patches * count;
      const near = plantBatch(shape.near, material, kind, room);
      const far = plantBatch(shape.far, material, kind + ' distant', room);
      this.add(near.mesh, far.mesh);
      const spreadM = kind === 'dock' ? 0.62 : kind === 'grass' ? 0.56 : 0.45;
      return { near, far, shape, patches, radius, count, spreadM, plants: [] as PlantRoot[], used: 0 };
    };
    this.batches = [
      layer('grass', 142, 1.75, 11), layer('dock', 60, 1.68, 6), layer('oats', 41, 1.6, 6),
      layer('daisy', 58, 1.7, 8), layer('poppy', 45, 1.5, 6), layer('sage', 38, 1.35, 7),
      layer('buttercup', 76, 1.28, 7),
    ];
    this.shade = gardenShade(this.batches.reduce((n, b) => n + b.patches * b.count, 0), GARDEN_REACH);
    this.add(this.shade.mesh);
  }

  show(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4, eye?: THREE.Vector3, frustum?: THREE.Frustum) {
    const rebuild = this.source !== moss || !this.matrix.equals(matrix);
    if (rebuild) this.seed(moss, matrix);
    let shadeChanged = rebuild;
    for (const { plants, used, near, far } of this.batches) {
      let changed = rebuild;
      for (let i = 0; i < used; i++) {
        const plant = plants[i];
        const d2 = eye ? plant.bounds.center.distanceToSquared(eye) : 0;
        const visible = d2 < GARDEN_REACH ** 2 && (!frustum || frustum.intersectsSphere(plant.bounds));
        const level = !visible ? 0 : d2 < plant.nearSq ? 1 : 2;
        if (plant.level === level) continue;
        if (!plant.level || !level) shadeChanged = true;
        plant.level = level;
        changed = true;
      }
      if (!changed) continue;
      near.mesh.geometry.instanceCount = far.mesh.geometry.instanceCount = 0;
      for (let i = 0; i < used; i++) {
        const plant = plants[i];
        if (plant.level) (plant.level === 1 ? near : far).add(plant);
      }
      near.upload();
      far.upload();
    }
    // Detail switches leave the contact marks in their original order.
    if (!shadeChanged) return;
    let total = 0;
    for (const { plants, used } of this.batches) {
      for (let i = 0; i < used; i++) {
        const { root, level, shade } = plants[i];
        if (level) this.shade.roots.setXYZW(total++, root.x, root.y, root.z, shade);
      }
    }
    this.shade.set(moss.map, total);
  }

  private seed(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4) {
    this.source = moss;
    this.matrix.copy(matrix);
    this.matrixWorldNeedsUpdate = true;
    this.visible = true;
    const x = matrix.elements[12], z = matrix.elements[14];
    // Roof position, independent of the city's random stream and visit order.
    const rnd = random(388_290_303 ^ Math.imul(Math.round(x * 10), 73856093) ^ Math.imul(Math.round(z * 10), 19349663));
    const { top, height, map } = moss;
    const width = map.image.width, data = map.image.data!;

    // Loose drifts share a species, colour and height. A thinner wash
    // produces shorter, more widely separated plants around the margins.
    const size = new THREE.Vector3().setFromMatrixScale(matrix);
    const metres = THREE.MathUtils.clamp(Math.sqrt(size.x * size.z) / 20, 0.6, 2.4);
    for (const batch of this.batches) {
      const { plants, shape, patches, radius, count, spreadM } = batch;
      let used = 0;
      for (let j = 0; j < patches; j++) {
        const cx = rnd() * width, cz = rnd() * width, angle = rnd() * 2 * Math.PI;
        const c = Math.cos(angle), s = Math.sin(angle);
        const spread = radius * (0.4 + 0.8 * rnd()), narrow = 0.34 + 0.6 * rnd();
        const warmth = rnd(), heightScale = 0.68 + 0.69 * rnd();
        const n = 1 + Math.floor(count * rnd());
        for (let k = 0; k < n; k++) {
          const a = k * 2.4 + 0.85 * rnd(), t = Math.sqrt((k + rnd()) / n);
          const dx = spread * t * Math.cos(a), dz = spread * t * Math.sin(a) * narrow;
          const u = cx + dx * c - dz * s, v = cz + dz * c + dx * s;
          if (u < 0.5 || v < 0.5 || u >= width - 0.5 || v >= width - 0.5) continue;
          // Match the filtered moss under the root, but never interpolate
          // the roof height across a step, a broken edge or a light well.
          const ix = Math.floor(u - 0.5), iz = Math.floor(v - 0.5), i = ix + width * iz;
          const y = top[i];
          if (y < GARDEN_FROM * height || top[i + 1] !== y || top[i + width] !== y || top[i + width + 1] !== y) continue;
          const a0 = i * 4, a1 = a0 + width * 4, f = u - 0.5 - ix;
          const upper = THREE.MathUtils.lerp(data[a0], data[a0 + 4], f);
          const lower = THREE.MathUtils.lerp(data[a1], data[a1 + 4], f);
          const growth = THREE.MathUtils.lerp(upper, lower, v - 0.5 - iz) / 255;
          if (growth < 0.31 + 0.34 * rnd()) continue;
          const scale = heightScale * (0.38 + 0.8 * growth) * (0.88 + 0.47 * rnd() - 0.27 * t);
          const plant = plants[used] ??= new PlantRoot();
          used++;
          plant.root.set(u / width, y / height, v / width, scale);
          plant.bloom.set(rnd() * Math.PI * 2, 0.54 * (warmth - 0.5) + 0.19 * (rnd() - 0.5), 0.76 + 0.53 * rnd());
          const breadth = 0.42 + 0.58 * scale;
          plant.shade = spreadM * breadth;
          // Bound the full gust plus lean from gardenMaterial, and the
          // corners of the shade quad. Both shrink with the same fade.
          const h = shape.height * scale;
          const r = shape.radius * breadth * plant.bloom.z + h * (0.32 + 0.56 * h) * 0.58;
          plant.bounds.center.set(u / width, y / height, v / width).applyMatrix4(matrix);
          plant.bounds.radius = metres * Math.max(Math.hypot(h, r), Math.SQRT2 * plant.shade) + 0.002;
          // Stagger changes by the seeded orientation so a whole bed never
          // changes at once. Taller plants keep their folds for longer.
          plant.nearSq = (16 + 0.7 * plant.bloom.x) ** 2 * Math.max(1, metres ** 2 * scale);
        }
      }
      batch.used = used;
    }
  }

  hide() {
    this.shade.set(null, 0);
    this.source = undefined;
    this.visible = false;
    for (const { near, far } of this.batches) near.mesh.geometry.instanceCount = far.mesh.geometry.instanceCount = 0;
  }
}

export function gardenMaterial(time: THREE.Uniform<number>) {
  const strokes = brushStrokes();
  const brush = new THREE.DataTexture(strokes.data, strokes.size, strokes.size);
  brush.magFilter = THREE.LinearFilter;
  brush.minFilter = THREE.LinearMipmapLinearFilter;
  brush.generateMipmaps = true;
  brush.needsUpdate = true;
  // Solid edges let the world's MSAA handle fine stems. Use the dry brush
  // for colour inside the leaf so it can't erase the tip or cut a stalk.
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    castShadows(shader);
    shader.uniforms.windTime = time;
    shader.uniforms.strokeMap = { value: brush };
    const varyings = /* glsl */ `
      varying vec4 vStroke; // length, signed width, part, brush row
      varying vec3 vLeafNormal;
      varying vec3 vDab;
    `;
    shader.fragmentShader = varyings + /* glsl */ `
      uniform sampler2D strokeMap;
    ` + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        float t = vStroke.x, side = vStroke.y, part = vStroke.z;
        float pixel = max(fwidth(t), 0.5 * fwidth(side));
        float detail = brushwork * (1. - smoothstep(0.09, 0.52, pixel));
        vec2 coords = vec2(0.12 + t * 0.74, (vStroke.w + 0.5 + 0.38 * side) / ${STROKE_ROWS}.);
        // Keep the thin-tip lighting even when the brush no longer
        // resolves. Take gradients before the per-fragment detail test.
        vec2 strokeX = dFdx(coords), strokeY = dFdy(coords);
        vec3 dabX = dFdx(vDab), dabY = dFdy(vDab);
        float wetDab = 0.;
        if (detail > 0. && part < ${PART.pollen}. - 0.5) {
          vec2 stroke = textureGrad(strokeMap, coords, strokeX, strokeY).rg;
          float bristle = stroke.y - 0.44 * stroke.x;
          float rim = smoothstep(0.68, 0.98, side + bristle);
          float mid = 1. - smoothstep(0.018, 0.09 + pixel, abs(side - 0.07 * bristle));
          float dab = smoothstep(0.51, 0.64, stroke.x + 0.24 * bristle);
          // Cut a different slice of the watercolour dabs for each blade.
          // Sample in leaf coordinates so the marks move with the gust.
          float pool = textureSize(tDabs, 0).x > 1 ? textureGrad(tDabs, vDab, dabX, dabY).r - 0.5 : 0.;
          float patchLight = smoothstep(0.055, 0.15, pool) - smoothstep(0.06, 0.17, -pool);
          wetDab = detail * patchLight;
          float raised = 0.;
          if (part < ${PART.stem}.0 - 0.5) {
            // Branching veins are soft, broken and confined to broad leaves.
            float veins = 0.;
            if (part > 0.5) {
              float fork = t * 5.5 - 1.45 * abs(side) + 0.41 * side * side + 0.2 * bristle;
              float line = abs(fract(fork) - 0.5);
              veins = (1. - smoothstep(0.015, 0.105, line)) * (1. - smoothstep(0.025, 0.12, pixel))
                    * (1. - abs(side)) * smoothstep(0.1, 0.32, t) * (1. - smoothstep(0.67, 0.95, t));
            }
            raised = (mid * 0.43 + veins * 0.52) * (0.8 + bristle) + rim * 0.27;
            float halfTone = smoothstep(0.44, 0.49, t + 0.22 * pool + 0.055 * side);
            diffuseColor.rgb *= 1. + detail * (0.28 * (smoothstep(-0.05, 0.06, side) - 0.5)
                              + 0.23 * (halfTone - 0.5) + patchLight * vec3(0.32, 0.21, 0.09));
          } else if (part > ${PART.petal}.0 - 0.5 && part < ${PART.poppyPetal}.0 + 0.5) {
            // Deeper pleats radiate out of the cup, with a broken dry edge.
            raised = 0.18 * patchLight + 0.23 * rim + 0.18 * mid - 0.21 * (1. - smoothstep(0.18, 0.8, t)) * dab;
          }
          diffuseColor.rgb *= 1. + detail * (0.66 * bristle + 0.16 * (dab - 0.5)
                              + raised * vec3(1.0, 0.87, 0.54));
        }
      `).replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vLeafNormal);')
      .replace('#include <lights_fragment_end>', /* glsl */ `
        #include <lights_fragment_end>
        // Thin tips warm in transmitted sunlight. Modulate only the beam
        // left by the city and actor shadow maps, never the ambient fill.
        #if NUM_DIR_LIGHTS > 0
          float towardSun = max(0., -dot(geometryViewDir, directionalLights[0].direction));
          float thin = smoothstep(0.34, 0.94, t) * (0.45 + 0.55 * abs(side));
          reflectedLight.directDiffuse *= 1. + vec3(0.68, 0.43, 0.06) * thin * towardSun * towardSun;
        #endif
      `).replace('#include <opaque_fragment>', /* glsl */ `
        #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
          if (surfaceWetness > 0.0) {
            vec3 sky = shGetIrradianceAt(vec3(0., 1., 0.), lightProbe);
            outgoingLight += wetReflection(normal * mat3(viewMatrix), geometryViewDir * mat3(viewMatrix),
              sky, directionalLights[0].color * (1.0 - soarCast), 0.48, wetDab);
          }
        #endif
        #include <opaque_fragment>
      `);
    shader.vertexShader = varyings + /* glsl */ `
      uniform float windTime;
      attribute vec4 root;
      attribute vec3 bloom;
      attribute vec3 ink;
      ${FOLIAGE_GLSL}
    ` + shader.vertexShader
      // Keep the shadow-map offset vertical. The folds have their own
      // lighting normals, shared by both sides of each translucent leaf.
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 place = (modelMatrix * vec4(root.xyz, 1.0)).xyz;
        vec3 size = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
        float fade = 1.0 - smoothstep(16.0, ${GARDEN_REACH}.0, distance(place, cameraPosition));
        float scale = clamp(sqrt(size.x * size.z) / 20.0, 0.6, 2.4) * fade;
        float c = cos(bloom.x), s = sin(bloom.x);
        mat2 turn = mat2(c, s, -s, c);
        float spread = bloom.z * (0.42 + 0.58 * root.w);
        vec3 stretch = vec3(spread, root.w, spread);
        vec3 p = position * stretch;
        p.xz = turn * p.xz;
        float wave = dot(place.xz, vec2(1.1, 0.64)) - windTime * 2.4;
        float gust = 0.22 + 0.19 * sin(wave) + 0.065 * sin(wave * 2.3 + bloom.x);
        // Shear the whole plant about its root, including its normals.
        // Short, springy blades move less than the seed heads above them.
        vec2 wind = vec2(0.82, 0.57);
        vec2 push = gust * vec2(dot(wind, modelMatrix[0].xz), dot(wind, modelMatrix[2].xz)) / size.xz;
        push += vec2(c, s) * (0.25 * bloom.y);
        float h = max(0., p.y);
        p.xz += h * (0.32 + 0.56 * h) * push;
        vec3 transformed = root.xyz + p * scale / size;
        vec3 n = normal / stretch;
        n.xz = turn * n.xz;
        n.y -= (0.32 + 1.12 * h) * dot(n.xz, push);
        n = normalize(n);
        vec3 tuft = normalize(vec3(p.x, 0.12 + 0.42 * h, p.z));
        // Wrap the sky around vertical blades. Keep petals facing up and
        // model the two planes of a leaf without a black reverse side.
        float form = ink.x < 1.5 ? 0.46 : 0.31;
        if (ink.x > 1.5) tuft = vec3(0., 1., 0.);
        vec3 litNormal = mix(tuft, n, form) + vec3(0., 0.13, 0.);
        vLeafNormal = mat3(modelViewMatrix) * (litNormal / size);
        vStroke = vec4(uv, ink.xy);
        vDab = vec3(root.x * 7.0 + 0.71 * uv.x, root.z * 9.0 + 0.17 * uv.y, ink.y * 0.23 + bloom.y);
        if (ink.x <= ${PART.stem}.0) {
          float open = smoothstep(0.05, 0.9, uv.x);
          float warmth = 0.18 * (open - 0.75) + 0.095 * (ink.y - 1.5);
          warmth -= 0.36 * (1. - smoothstep(0.12, 0.44, position.y));
          vec3 green = foliage(root.xz, bloom.y + warmth, ink.z);
          // Group the cooler inner leaves beneath a few yellow-green tips.
          float crown = smoothstep(0.018, 0.35, position.y);
          vec3 shade = mix(vec3(0.45, 0.61, 0.75), vec3(0.89, 0.97, 0.88), crown);
          vColor.rgb = green * shade * mix(vec3(0.65, 0.74, 0.86), vec3(1.04, 1.02, 0.85), open);
          vColor.rgb += vec3(0.052, 0.052, 0.012) * open * open * ink.z * crown;
        } else {
          vColor.rgb *= vec3(1.0 + 0.22 * bloom.y, 1.0, 1.0 - 0.27 * bloom.y);
          if (ink.x == ${PART.poppyPetal}.) {
            // Poppies range from cool rose to warm vermilion within a bed.
            float warm = clamp(0.5 + 1.9 * bloom.y, 0., 1.);
            vColor.rgb += color.r * mix(vec3(0., 0.012, 0.14), vec3(0.17, 0.13, 0.), warm);
            vColor.rgb += smoothstep(0.6, 1., uv.x) * vec3(0.15, 0.05, 0.034);
          }
        }
      `);
  };
  return material;
}
