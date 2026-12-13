import * as THREE from 'three';
import { random } from './world';

export const GARDEN_FROM = 0.64;
export const GARDEN_REACH = 105;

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
  const roots: number[] = [], blooms: number[] = [];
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
    if (growth < 0.24 || rnd() > 0.42 + growth) continue;
    const sun = THREE.MathUtils.clamp(0.47 + 0.43 * fleck + 0.34 * (rnd() - 0.5), 0, 1);
    const petals = Math.sin(18 * x - 27 * z) + Math.cos(51 * z + 37 * x);
    // Keep the poppies together and fleck the breaks with small white flowers.
    const flower = rnd() < 0.24 + 0.26 * Math.abs(petals) ? (petals > 0.54 ? 2 : 1) : 0;
    roots.push(x, h, z, growth * (0.65 + 0.5 * rnd()));
    // A few golden seed heads above the tips in the sunniest patches.
    blooms.push(rnd() * Math.PI * 2, sun, !flower && sun > 0.62 ? 3 : flower);
  }
  const map = new THREE.DataTexture(data, width, width, THREE.RGFormat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { map, tufts: tuftGeometry(roots, blooms) };
}

// One spray of brush-shaped leaves, a stem and a loose cup of petals.
// Instance the spray, with its own rotation and pigments, at each root.
function tuftGeometry(roots: number[], blooms: number[]) {
  const vertices: number[] = [], colours: number[] = [], indices: number[] = [];
  const rnd = random(734);
  function point(x: number, y: number, z: number, light: number, part = 0) {
    vertices.push(x, y, z);
    colours.push(light, part, 0);
    return vertices.length / 3 - 1;
  }
  for (let i = 0; i < 20; i++) {
    const a = i * 2.4, dx = Math.cos(a), dz = Math.sin(a);
    const fine = i % 3 === 0;
    const r = 0.175 * Math.sqrt(rnd()), bend = 0.09 + 0.2 * rnd();
    const h = (0.22 + 0.32 * rnd()) * (1 - r * 1.8) * (fine ? 1.28 : 1);
    const w = (0.012 + 0.033 * rnd()) * (fine ? 0.45 : 1);
    const light = 0.32 + 0.68 * rnd();
    const blade = (t: number, width: number, value: number) => {
      const d = r * (0.45 + 0.55 * t) + bend * t * t;
      return point(dx * d - dz * width, h * t - 0.025, dz * d + dx * width, value);
    };
    const b = blade(0, -0.5 * w, 0.02);
    blade(0, 0.5 * w, 0.02);
    blade(0.52, -w, light * 0.47);
    blade(0.52, 0.6 * w, light * 0.47);
    blade(0.82, -0.44 * w, light * 0.84);
    blade(0.82, 0.36 * w, light * 0.84);
    blade(1, -w * 0.6, light);
    indices.push(b, b + 1, b + 2, b + 2, b + 1, b + 3, b + 2, b + 3, b + 4);
    indices.push(b + 3, b + 4, b + 5, b + 4, b + 5, b + 6);
  }
  const y = 0.55;
  for (let i = 0; i < 2; i++) {
    const dx = i * 0.008, dz = (1 - i) * 0.008;
    const b = point(-dx, 0, -dz, 0.15, 1);
    point(dx, 0, dz, 0.15, 1);
    point(0.07 - dx, y, -dz, 0.55, 1);
    point(0.07 + dx, y, dz, 0.55, 1);
    indices.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
  }
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * 0.4, dx = Math.cos(a), dz = Math.sin(a);
    const petal = (r: number, w: number, h: number, light: number) =>
      point(0.07 + dx * r - dz * w, y + h + 0.4 * dx * r, dz * r + dx * w, light, 2);
    const b = petal(0, 0, 0, 0.12);
    petal(0.038, -0.032, 0.022, 0.68);
    petal(0.038, 0.029, 0.016, 0.74);
    petal(0.059, 0.006, 0.034, 1);
    indices.push(b, b + 1, b + 2, b + 1, b + 2, b + 3);
    const centre = point(0.07, y + 0.024, 0, 1, 3);
    point(0.07 + 0.018 * dx, y + 0.007, 0.018 * dz, 0.44, 3);
    const next = a + Math.PI * 0.4;
    point(0.07 + 0.018 * Math.cos(next), y + 0.007, 0.018 * Math.sin(next), 0.44, 3);
    indices.push(centre, centre + 1, centre + 2);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setAttribute('root', new THREE.InstancedBufferAttribute(new Float32Array(roots), 4));
  geo.setAttribute('bloom', new THREE.InstancedBufferAttribute(new Float32Array(blooms), 3));
  geo.instanceCount = roots.length / 4;
  return geo;
}

export function gardenMaterial(time: THREE.Uniform<number>) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.windTime = time;
    // A leaf is a stroke of paint. Give both faces the light on the whole
    // tuft, so a gust doesn't flash dark/light as a blade turns edge-on.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
      'vec3 normal = viewMatrix[1].xyz;');
    shader.vertexShader = `
      uniform float windTime;
      attribute vec4 root;
      attribute vec3 bloom;
    ` + shader.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 place = (modelMatrix * vec4(root.xyz, 1.0)).xyz;
        vec3 size = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
        float fade = 1.0 - smoothstep(40.0, ${GARDEN_REACH}.0, distance(place, cameraPosition));
        float scale = clamp(sqrt(size.x * size.z) / 20.0, 0.6, 2.4) * fade;
        float c = cos(bloom.x), s = sin(bloom.x);
        vec3 p = position;
        if (color.g > 0.5 && bloom.z > 2.5) {
          p.y *= 1.28;
          if (color.g > 1.5) {
            p.xz = vec2(0.07, 0.0) + (p.xz - vec2(0.07, 0.0)) * 0.33;
            p.y += color.r * 0.07;
          }
        }
        p.xz = mat2(c, s, -s, c) * p.xz;
        p.y *= 0.22 + 0.91 * root.w;
        if (color.g > 0.5 && bloom.z < 0.5) p = vec3(0.0);
        float wave = dot(place.xz, vec2(1.1, 0.64)) - windTime * 2.4;
        float gust = 0.37 + 0.23 * sin(wave) + 0.09 * sin(wave * 2.3 + bloom.x);
        // Keep roots still. Project the breeze onto each rotated roof.
        vec2 wind = vec2(0.82, 0.57);
        p.xz += p.y * gust * vec2(dot(wind, modelMatrix[0].xz), dot(wind, modelMatrix[2].xz)) / size.xz;
        vec3 transformed = root.xyz + p * scale / size;
        vec3 shade = vec3(0.008, 0.034, 0.031);
        vec3 tip = mix(vec3(0.031, 0.178, 0.087), vec3(0.35, 0.53, 0.094), bloom.y * bloom.y);
        vColor.rgb = mix(shade, tip, color.r) * (0.85 + 0.36 * bloom.y);
        if (color.g > 1.5) {
          vColor.rgb = color.r * (bloom.z > 1.5 ? vec3(1.16, 0.031, 0.034) : vec3(1.25, 1.19, 0.98));
          if (color.g > 2.5 || bloom.z > 2.5) vColor.rgb = color.r * vec3(1.0, 0.55, 0.07);
        }
      `);
  };
  return material;
}
