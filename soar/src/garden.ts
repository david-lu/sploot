import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { BRUSHWORK, brushStrokes, STROKE_ROWS } from './brushstroke';
import { castShadows } from './shadowColour';
import { random, type Vec3 } from './world';

export const GARDEN_FROM = 0.64;
export const GARDEN_REACH = 48;

// The moss and living leaves share a wash of cool sage through warm olive.
// Use roof coordinates so the colour follows each patch around a corner.
export const FOLIAGE_GLSL = /* glsl */ `
  vec3 foliage(vec2 roof, float variation, float value) {
    float warmth = 0.44 + 0.23 * sin(dot(roof, vec2(28.0, 14.0)))
                         + 0.19 * cos(dot(roof, vec2(-13.0, 33.0)));
    vec3 green = mix(vec3(0.061, 0.162, 0.119), vec3(0.30, 0.38, 0.14),
                     clamp(warmth + variation, 0.0, 1.0));
    return mix(vec3(0.016, 0.037, 0.033), green, value);
  }
`;

type Plant = 'grass' | 'dock' | 'daisy' | 'poppy' | 'oats' | 'sage';

// Sample the same roof projection as shelter. The wall shader needs only
// approximate heights, but the stems must meet the original slab exactly.
export function gardenMap(top: Float32Array, width: number, height: number) {
  const data = new Uint8Array(width * width * 2);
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
    const growth = margin * THREE.MathUtils.clamp(cover + 0.18 * fleck + 0.21 * (rnd() - 0.5), 0, 1);
    data[2 * i] = Math.round(255 * growth);
    data[2 * i + 1] = Math.round(255 * h);
  }

  const map = new THREE.DataTexture(data, width, width, THREE.RGFormat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { map, top, height };
}

// A building only carries the moss and the roof projection. Fill reusable
// draw buffers from its position when it comes into view, never in the map.
export class RoofGarden extends THREE.Group {
  private readonly batches;
  private source?: ReturnType<typeof gardenMap>;

  constructor(material: THREE.Material) {
    super();
    this.visible = false;
    this.matrixAutoUpdate = false;
    const layer = (kind: Plant, patches: number, radius: number, count: number) => {
      const geometry = plantGeometry(kind);
      const room = patches * count;
      const roots = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
      const blooms = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('root', roots);
      geometry.setAttribute('bloom', blooms);
      geometry.instanceCount = 0;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = kind;
      mesh.frustumCulled = mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      this.add(mesh);
      return { mesh, roots, blooms, patches, radius, count };
    };
    this.batches = [
      layer('grass', 155, 2.45, 10), layer('dock', 64, 1.8, 6), layer('oats', 38, 1.8, 6),
      layer('daisy', 55, 1.55, 6), layer('poppy', 30, 1.35, 5), layer('sage', 27, 1.1, 5),
    ];
  }

  show(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4) {
    if (this.source === moss && this.matrix.equals(matrix)) return;
    this.source = moss;
    this.matrix.copy(matrix);
    this.matrixWorldNeedsUpdate = true;
    this.visible = true;
    const x = matrix.elements[12], z = matrix.elements[14];
    // Roof position, independent of the city's random stream and visit order.
    const rnd = random(731 ^ Math.imul(Math.round(x * 10), 73856093) ^ Math.imul(Math.round(z * 10), 19349663));
    const { top, height, map } = moss;
    const width = map.image.width, data = map.image.data!;

    // Loose drifts share a species, colour and height. A thinner wash
    // produces shorter, more widely separated plants around the margins.
    for (const { mesh, roots, blooms, patches, radius, count } of this.batches) {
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
          const a0 = i * 2, a1 = a0 + width * 2, f = u - 0.5 - ix;
          const upper = THREE.MathUtils.lerp(data[a0], data[a0 + 2], f);
          const lower = THREE.MathUtils.lerp(data[a1], data[a1 + 2], f);
          const growth = THREE.MathUtils.lerp(upper, lower, v - 0.5 - iz) / 255;
          if (growth < 0.31 + 0.34 * rnd()) continue;
          const scale = heightScale * (0.34 + 0.74 * growth) * (0.86 + 0.5 * rnd() - 0.34 * t);
          roots.setXYZW(used, u / width, y / height, v / width, scale);
          blooms.setXYZ(used++, rnd() * Math.PI * 2, 0.47 * (warmth - 0.5) + 0.2 * (rnd() - 0.5), 0.72 + 0.56 * rnd());
        }
      }
      mesh.geometry.instanceCount = used;
      mesh.visible = used > 0;
      if (used) for (const attribute of [roots, blooms]) uploadPrefix(attribute, used * attribute.itemSize);
    }
  }

  hide() {
    this.source = undefined;
    this.visible = false;
    for (const { mesh } of this.batches) mesh.geometry.instanceCount = 0;
  }
}

// Each strip carries one stroke of the brush, from the heel to the dry end.
// Bend it in three dimensions so leaves keep their depth as the camera turns.
function plantGeometry(kind: Plant) {
  const vertices: number[] = [], colours: number[] = [], uv: number[] = [], indices: number[] = [], leaf: number[] = [];
  const rnd = random(734);
  const cream = new THREE.Color(0xfff1d0), red = new THREE.Color(0xce6252), centre = new THREE.Color(0x482f26);
  const straw = new THREE.Color(0xdfc485), lavender = new THREE.Color(0x928fbd);
  function stroke(from: Vec3, to: Vec3, arc: Vec3, side: Vec3, widths: Vec3, light: Vec3, paint?: THREE.Color, end = 1) {
    const row = Math.floor(rnd() * STROKE_ROWS);
    const segments = paint ? 2 : 3;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, bow = 4 * t * (1 - t);
      const w = widths[0] * (1 - t) + widths[2] * t + (widths[1] - 0.5 * (widths[0] + widths[2])) * bow;
      const value = t < 0.5 ? THREE.MathUtils.lerp(light[0], light[1], 2 * t) : THREE.MathUtils.lerp(light[1], light[2], 2 * t - 1);
      const b = vertices.length / 3;
      for (const sign of [-1, 1]) {
        for (let axis = 0; axis < 3; axis++) {
          const pos = THREE.MathUtils.lerp(from[axis], to[axis], t) + arc[axis] * bow;
          vertices.push(pos + side[axis] * sign * w);
        }
        if (paint) colours.push(paint.r * value, paint.g * value, paint.b * value);
        else colours.push(0, 0, 0);
        leaf.push(paint ? -1 : value);
        uv.push(t * end, (row + 0.5 + 0.5 * sign) / STROKE_ROWS);
      }
      if (i > 0) indices.push(b - 2, b - 1, b, b, b - 1, b + 1);
    }
  }
  const broad = kind === 'dock', grass = kind === 'grass';
  const leaves = grass ? 10 : broad ? 7 : 3;
  for (let i = 0; i < leaves; i++) {
    const a = i * 2.4 + 0.35 * rnd(), x = Math.cos(a), z = Math.sin(a);
    const r = 0.15 + 0.37 * rnd(), h = (0.72 - r) * (0.48 + 0.78 * rnd());
    const w = broad ? 0.135 + rnd() * 0.105 : 0.021 + rnd() * 0.059;
    const lift = broad ? 0.11 : 0.068;
    const light = (0.33 + 0.78 * rnd()) * (broad ? 0.68 : 1);
    stroke([x * 0.035, -0.09, z * 0.035], [x * r, h * (broad ? 0.54 : 1), z * r],
      [-x * 0.053, lift, -z * 0.053], [-z, rnd() - 0.5, x],
      [w * 0.3, w, w * (broad ? 0.5 : 0.19)], [0, light * 0.36, light]);
  }
  if (!grass && !broad) {
    const oats = kind === 'oats', spike = kind === 'sage' || oats, poppy = kind === 'poppy';
    const y = oats ? 0.82 : poppy ? 0.73 : 0.63;
    const head: Vec3 = [0.115, y, 0];
    // End the stem on wet paint so the flower stays attached in a gust.
    const stem: Vec3 = spike ? [0.13, y + 0.1, 0] : head;
    for (const axis of [[1, 0, 0], [0, 0, 1]] as Vec3[]) {
      stroke([0, -0.11, 0], stem, [-0.045, 0, 0], axis,
        [0.016, 0.011, 0.008], [0.04, 0.37, 0.75], undefined, 0.64);
    }
    if (spike) {
      // Pairs of oat grains or little lavender whorls up the stalk.
      for (let i = 0; i < 12; i++) {
        const t = i / 12, a = i * 2.4, x = Math.cos(a), z = Math.sin(a);
        const r = (oats ? 0.077 : 0.052) * (1 - 0.64 * t), w = oats ? 0.019 : 0.037;
        const base = 0.068 + t * 0.065, h = y - 0.12 + t * 0.22;
        stroke([base, h, 0], [base + x * r + 0.024, h + (oats ? 0.14 : 0.074), z * r],
          [0, 0.012, 0], [-z, 0, x], [w * 0.5, w, w * 0.36], [0.3, 0.54 + t * 0.35, 1], oats ? straw : lavender);
      }
    } else {
      const petals = poppy ? 5 : 8;
      for (let i = 0; i < petals; i++) {
        const a = i * Math.PI * 2 / petals, x = Math.cos(a), z = Math.sin(a);
        const r = (poppy ? 0.101 : 0.072) * (0.88 + rnd() * 0.23), w = poppy ? 0.078 : 0.032;
        stroke(head, [head[0] + x * r, y + (poppy ? 0.064 : 0.015) + x * r * 0.45, z * r],
          [0, poppy ? -0.008 : 0.014, 0], [-z, 0.15, x], [0.012, w, w * 0.8],
          [0.18, 0.58 + rnd() * 0.28, 1], poppy ? red : cream);
      }
      stroke([0.115, y, -0.03], [0.115, y + 0.028, 0.03], [0, 0.01, 0],
        [1, 0, 0], [0.02, 0.032, 0.02], [0.54, 1, 0.72], poppy ? centre : straw);
    }
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setAttribute('leaf', new THREE.Float32BufferAttribute(leaf, 1));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

export function gardenMaterial(time: THREE.Uniform<number>) {
  const strokes = brushStrokes();
  const brush = new THREE.DataTexture(strokes.data, strokes.size, strokes.size);
  brush.magFilter = THREE.LinearFilter;
  brush.minFilter = THREE.LinearMipmapLinearFilter;
  brush.generateMipmaps = true;
  brush.needsUpdate = true;
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: true, forceSinglePass: true, alphaTest: 0.1,
  });
  material.onBeforeCompile = shader => {
    castShadows(shader);
    shader.uniforms.windTime = time;
    shader.uniforms.brushwork = BRUSHWORK;
    shader.uniforms.strokeMap = { value: brush };
    // Keep the brush on the plant as it bends. Soften the dry tips and
    // lose the fine bristle marks once the whole stroke is a few pixels wide.
    shader.fragmentShader = /* glsl */ `
      uniform sampler2D strokeMap;
      uniform float brushwork;
      varying vec2 vStroke;
      varying vec3 vTuft;
    ` + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        vec2 load = texture(strokeMap, vStroke, -0.45).rg;
        float across = vStroke.y * ${STROKE_ROWS}.0;
        float detail = 1.0 - smoothstep(0.16, 0.85, fwidth(across));
        diffuseColor.a *= smoothstep(0.08, 0.73, mix(0.75, load.r, detail));
        // Drag the lighter colour along one side, catching the raised bristles.
        float streak = load.g - 0.43 * load.r;
        float trail = fract(across) - 0.63 + 0.21 * streak + 0.1 * (vStroke.x - 0.5);
        float glint = 1.0 - smoothstep(0.02, 0.23, abs(trail));
        diffuseColor.rgb *= 1.0 + brushwork * detail * (1.62 * streak - 0.11
                            + glint * load.r * vec3(0.58, 0.49, 0.29));
      `).replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vTuft);');
    shader.vertexShader = `
      uniform float windTime;
      attribute vec4 root;
      attribute vec3 bloom;
      attribute float leaf;
      varying vec2 vStroke;
      varying vec3 vTuft;
      ${FOLIAGE_GLSL}
    ` + shader.vertexShader
      // Keep the shadow-map offset vertical. Both sides of a painted
      // blade share the same lighting normal, computed after the gust.
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 place = (modelMatrix * vec4(root.xyz, 1.0)).xyz;
        vec3 size = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
        float fade = 1.0 - smoothstep(16.0, ${GARDEN_REACH}.0, distance(place, cameraPosition));
        float scale = clamp(sqrt(size.x * size.z) / 20.0, 0.6, 2.4) * fade;
        float c = cos(bloom.x), s = sin(bloom.x);
        vec3 p = position;
        p.xz = mat2(c, s, -s, c) * p.xz * bloom.z * (0.42 + 0.58 * root.w);
        p.y *= root.w;
        float wave = dot(place.xz, vec2(1.1, 0.64)) - windTime * 2.4;
        float gust = 0.37 + 0.23 * sin(wave) + 0.09 * sin(wave * 2.3 + bloom.x);
        // Keep roots still. Project the breeze onto each rotated roof.
        vec2 wind = vec2(0.82, 0.57);
        p.xz += p.y * gust * vec2(dot(wind, modelMatrix[0].xz), dot(wind, modelMatrix[2].xz)) / size.xz;
        vec3 transformed = root.xyz + p * scale / size;
        // Round each tuft out from the root. Remove the building's scale
        // so a tall tower and a short one light the same patch alike.
        vec3 tuft = vec3(p.x, 0.04 + 0.42 * max(p.y, 0.0), p.z);
        vTuft = mat3(modelViewMatrix) * (tuft / size);
        vStroke = uv;
        if (leaf >= 0.0) {
          float openness = mix(0.37, 1.06, smoothstep(0.0, 0.81, uv.x));
          vColor.rgb = foliage(root.xz, bloom.y, leaf) * openness;
        }
      `);
  };
  return material;
}
