import * as THREE from 'three';
import { BRUSHWORK } from './brushstroke';
import { FOLIAGE_GLSL, GARDEN_FROM } from './garden';
import { CLEAR } from './looks';
import { random } from './world';
import { WallAO, WALL_AO_GLSL } from './wallAO';

/** One set of uniforms per city, shared by the walls and their pencil lines. */
export class BuildingPaint {
  readonly paintConcrete = new THREE.Uniform(true);
  readonly occlusion = new WallAO();
  readonly gardens = new THREE.Uniform(CLEAR.gardens);
  readonly washWidth = new THREE.Uniform(CLEAR.washWidth);
  readonly washStrength = new THREE.Uniform(CLEAR.washStrength);
  readonly rain = new THREE.Uniform(new THREE.Vector2()); // rainfall and simulation time
}

// Small paired strokes of moss. Place them in loose sprays, leaving the
// middle grey between patches. The plaster's spare alpha channel lets the
// close moss use the same filtering and texture unit as the concrete.
function mossSprays(data: Uint8ClampedArray, size: number) {
  const rand = random(9812);
  function dab(cx: number, cy: number, angle: number, length: number, width: number, value: number) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const extent = Math.ceil(length + width);
    for (let y = -extent; y <= extent; y++) for (let x = -extent; x <= extent; x++) {
      const t = (x * c + y * s) / length, v = (y * c - x * s) / width - 0.32 * t * t;
      const radius = t * t + v * v * (1.1 + 0.53 * t);
      if (radius > 1) continue;
      const at = 4 * (((cx + x + size) % size) + size * ((cy + y + size) % size)) + 3;
      const amount = 1 - THREE.MathUtils.smoothstep(radius, 0.56, 1);
      data[at] = THREE.MathUtils.lerp(data[at], value + 24 * t, amount);
    }
  }
  for (let patch = 0; patch < 126; patch++) {
    const px = rand() * size, py = rand() * size, direction = rand() * Math.PI * 2;
    const n = 2 + Math.floor(rand() * 6);
    for (let i = 0; i < n; ++i) {
      const x = Math.round(px + (rand() - 0.5) * 53), y = Math.round(py + (rand() - 0.5) * 40);
      const angle = direction + rand() - 0.5, length = 3.4 + rand() * 6;
      dab(x, y, angle, length * 1.36, length * 0.76, 54 + rand() * 36);
      for (const side of [-1, 1]) {
        const a = angle + side * (0.42 + 0.51 * rand());
        const r = length * (0.53 + 0.44 * rand());
        dab(Math.round(x + r * Math.cos(a)), Math.round(y + r * Math.sin(a)), a, r, r * 0.45, 155 + rand() * 76);
      }
    }
  }
}

let plaster: THREE.DataTexture | undefined;

/**
 * Overlapping patches of flat colour. Red is value, green is warmth and blue
 * is where the top coat has worn away. Wrap everything at the tile boundary.
 */
function plasterTexture() {
  if (plaster) return plaster;
  const size = 512, rnd = random(3489);
  const patches = new Uint8Array(size * size * 2).fill(128);
  const pixel = (x: number, y: number) => (x & (size - 1)) + size * (y & (size - 1));
  // Start with broad, uneven squares, overlapping just enough to leave
  // little ledges of the colour underneath.
  for (let i = 0; i < 680; i++) {
    const x = Math.floor(size * rnd()), y = Math.floor(size * rnd());
    const w = 8 + Math.floor(72 * rnd()), h = 9 + Math.floor(74 * rnd());
    const value = rnd() * 255, warmth = rnd() * 255, opacity = 0.25 + 0.56 * rnd();
    const lean = (rnd() - 0.5) * 0.20;
    for (let j = 0; j < h; j++) {
      const row = x + Math.round(lean * j);
      for (let k = 0; k < w; k++) {
        const at = 2 * pixel(row + k, y + j);
        patches[at] += opacity * (value - patches[at]);
        patches[at + 1] += opacity * (warmth - patches[at + 1]);
      }
    }
  }

  // Break the edges at a few scales. Keep the colour inside each patch flat.
  const lattice = Float32Array.from({ length: size * size }, () => rnd() - 0.5);
  function noise(x: number, y: number, step: number) {
    const a = x - x % step, b = y - y % step;
    const u = (x - a) / step, v = (y - b) / step;
    const row = (j: number) => lattice[pixel(a, j)] * (1 - u) + lattice[pixel(a + step, j)] * u;
    return row(b) * (1 - v) + row(b + step) * v;
  }
  const warp = (a: number, b: number) => Math.round(16 * noise(a, b, 32) + 7 * noise(a, b, 8) + 3 * noise(a, b, 2));
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const grain = rnd() - 0.5;
    const at = 2 * pixel(x + warp(x, y), y + warp(y, x + 81));
    const out = 4 * pixel(x, y);
    data[out] = patches[at] + grain * 22;
    data[out + 1] = patches[at + 1];
    data[out + 2] = 128 + 210 * noise(x, y, 32) + 115 * noise(x, y, 8) + 65 * noise(x, y, 2) + grain * 30;
    data[out + 3] = 128;
  }
  mossSprays(data, size);
  plaster = new THREE.DataTexture(new Uint8Array(data.buffer), size, size);
  plaster.wrapS = plaster.wrapT = THREE.RepeatWrapping;
  plaster.magFilter = THREE.LinearFilter;
  plaster.minFilter = THREE.LinearMipmapLinearFilter;
  plaster.generateMipmaps = true;
  plaster.anisotropy = 4;
  plaster.needsUpdate = true;
  return plaster;
}

// A small volume of value and colour samples. Filtering blends neighbours on
// all three axes, so the wash can wrap corners and continue onto the roof.
const WASH_SIZE = 32;
function washTexture() {
  const rnd = random(1781);
  const data = Uint8Array.from({ length: 2 * WASH_SIZE ** 3 }, () => rnd() * 256);
  const texture = new THREE.Data3DTexture(data, WASH_SIZE, WASH_SIZE, WASH_SIZE);
  texture.format = THREE.RGFormat;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
const wash = new THREE.Uniform(washTexture());

// Use the same position on the wall and on its pencil line, before lighting.
export function bindConcrete(shader: THREE.WebGLProgramParametersWithUniforms, painted: BuildingPaint, garden: THREE.Texture) {
  const { occlusion, ...uniforms } = painted;
  Object.assign(shader.uniforms, uniforms, occlusion);
  shader.uniforms.gardenMap = { value: garden };
  shader.uniforms.brushwork = BRUSHWORK;
  shader.uniforms.plaster = { value: plasterTexture() };
  shader.uniforms.washField = wash;
  const varyings = 'varying vec4 vConcrete; varying vec3 vWash; varying vec2 vToSun, vFacade;\n';
  shader.vertexShader = 'attribute vec3 washScale; uniform float washWidth; uniform vec3 shadowSun;\n' + varyings + shader.vertexShader.replace('#include <fog_vertex>', `
    #ifdef USE_INSTANCING
      vConcrete.xyz = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      vFacade = (vConcrete.xz - fade.yw) * washScale.xz;
      mat3 axes = mat3(instanceMatrix);
    #else
      vConcrete.xyz = worldPosition.xyz;
      vFacade = (vConcrete.xz - inst[3].xz) * washScale.xz;
      mat3 axes = mat3(inst);
    #endif
    vToSun = vec2(dot(normalize(axes[0]), shadowSun), dot(normalize(axes[2]), shadowSun));
    vConcrete.w = abs(inverseTransformDirection(transformedNormal, viewMatrix).y);
    vWash = vConcrete.xyz * washScale / max(washWidth, 0.01);
    #include <fog_vertex>`);
  shader.fragmentShader = varyings + `
    #define CITY_CONCRETE
    uniform highp sampler3D washField;
    uniform sampler2D plaster, gardenMap;
    uniform vec2 rain;
    uniform bool paintConcrete, gardens;
    uniform float brushwork, washStrength;
    // Alpha is the fraction of the filter footprint on solid roof. Recover
    // its height without averaging in air. Ease the moss density to zero
    // at the rim while keeping full patches lush over the lip.
    vec2 gardenSample(vec4 texel) {
      return vec2(texel.r * (2.0 - texel.a), texel.g / max(texel.a, 1e-5));
    }
    // Pools follow the plaster. Break the reflection with short-lived
    // rings in world metres, fading them out before they become subpixel.
    float roofGloss(vec2 p, float range) {
      float pool = textureLod(plaster, p * vec2(0.075, 0.12), log2(max(1.0, range * 0.24))).r;
      float gloss = 0.7 + 3.6 * smoothstep(0.44, 0.55, pool);
      if (rain.x > 0.0 && range < 16.0) {
        vec2 cell = p * 1.7;
        vec3 seed = fract(floor(cell).xyx * vec3(0.1031, 0.11369, 0.13787));
        seed += dot(seed, seed.yzx + 19.19);
        vec3 rnd = fract((seed.xxy + seed.yzz) * seed.zyx);
        float age = fract(rain.y * (0.86 + 0.54 * rnd.x) + rnd.z) * 2.4;
        float radius = length(fract(cell) - 0.28 - 0.44 * rnd.xy);
        float ring = 1.0 - smoothstep(0.006, 0.035, abs(radius - 0.24 * age));
        gloss += 6.0 * rain.x * ring * max(0.0, 1.0 - age) * (1.0 - smoothstep(7.0, 16.0, range));
      }
      return mix(gloss, 1.0, smoothstep(20.0, 55.0, range));
    }
    ${FOLIAGE_GLSL}
  ` + shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + WALL_AO_GLSL)
    .replace('#include <color_fragment>', CONCRETE_PAINT + '\n#include <color_fragment>')
    .replace('#include <normal_fragment_maps>', `
      #ifdef USE_NORMALMAP
        vec3 flatNormal = normal;
        #include <normal_fragment_maps>
        normal = normalize(mix(flatNormal, normal, paintDetail));
      #endif`);
}

const CONCRETE_PAINT = /* glsl */ `
  #ifdef CITY_EDGE
    // A bevel bisects two faces. Recover the first normal by reflecting
    // the second about that bisector, so a stroke meeting a third wall
    // picks up the wash even if the wall and slab don't share an edge.
    bool inner = vInnerFace.w > 0.5;
    vec3 firstN = inner ? normal : reflect(-vInnerFace.xyz, normal);
    vec3 wallAO = wallOcclusion(wallNormal(firstN), inner, length(vViewPosition));
    if (!inner) wallAO = min(wallAO, wallOcclusion(wallNormal(vInnerFace.xyz), false, length(vViewPosition)));
  #else
    vec3 slope = cross(dFdx(vShelter), dFdy(vShelter));
    vec3 wallAO = wallOcclusion(slope / max(length(slope), 1e-20), false, length(vViewPosition));
  #endif
  float paintDetail = 1.0;
  float polish = 0.5;
  float bareConcrete = 1.0;
  if (paintConcrete) {
    // Skew the broad shapes across the floors.
    vec3 q = (vWash + vWash.yzx * vec3(0.14, -0.27, 0.33)) / ${WASH_SIZE}.0;
    vec2 pigment = texture(washField, q).rg - 0.5;
    pigment += 0.36 * (texture(washField, q * 2.37).rg - 0.5);

    // A few broken edges keep the washes distinct without outlining them.
    vec2 uv = vec2(vWash.x - vWash.z, vWash.y + dot(vWash.xz, vec2(0.09, 0.15)));
    vec3 pools = texture(plaster, uv * 0.48 + 0.12 * pigment).rgb - 0.5;
    polish = 0.16 + 0.84 * smoothstep(-0.14, 0.16, pools.r);
    pigment += 0.35 * pools.rg;

    // Keep quiet areas of plaster between blue-grey and ivory patches.
    float pale = smoothstep(0.066, 0.137, pigment.x);
    float dark = 1.0 - smoothstep(-0.171, -0.095, pigment.x);
    float cool = 1.0 - smoothstep(-0.22, -0.133, pigment.y);
    float ochre = smoothstep(0.13, 0.218, pigment.y);
    const vec3 base = vec3(0.207, 0.201, 0.192);
    vec3 ground = mix(base, vec3(0.157, 0.166, 0.19), dark);
    ground = mix(ground, vec3(0.271, 0.262, 0.222), pale);
    ground *= 1.0 + ochre * vec3(0.19, -0.14, -0.32) + cool * vec3(-0.25, -0.11, 0.23);
    float chalk = smoothstep(0.22, 0.30, pools.b + 0.24 * pigment.x);
    ground *= 1.0 + 0.21 * pigment.x + 0.31 * pools.r + 0.16 * chalk;
    ground = mix(base, ground, washStrength);
    // The exposed faces weather most. Keep the recesses behind windows quiet.
    ground = mix(ground, vec3(0.122, 0.122, 0.125), 0.8 * texture(tShelter, vShelter).r);

    // Measure each point on the wall so a long facade fades continuously.
    // Keep just the grain of the concrete map (mean linear luminance 0.117).
    paintDetail = 1.0 - smoothstep(20.0, 145.0, length(vViewPosition));
    #ifdef USE_MAP
      float grain = luminance(diffuseColor.rgb) / max(0.117 * luminance(diffuse), 0.0001);
      diffuseColor.rgb = diffuse * mix(1.0, grain, 0.26 * paintDetail);
    #endif
    diffuseColor.rgb *= ground;
    if (paintDetail > 0.0 && brushwork > 0.0) {
      // The worn paint stays the same size in metres. Let chalk show in
      // small islands where the finish has worn thin.
      vec3 p = vConcrete.xyz;
      vec3 wall = texture(plaster, vec2(p.x - p.z, p.y) / 17.0 + 0.23 * pigment).rgb;
      vec3 roof = texture(plaster, (p.xz + p.y * vec2(0.31, 0.73)) / 9.0 + 0.23 * pigment).rgb;
      #ifdef CITY_EDGE
        // The two sides of an inside pencil corner can be a wall and a floor.
        float up = abs(dot(viewMatrix[1].xyz, normal));
      #else
        float up = vConcrete.w;
      #endif
      vec3 coat = mix(wall, roof, smoothstep(0.45, 0.85, up)) - 0.5;
      vec3 tint = 0.52 * coat.r + vec3(0.62, -0.08, -0.68) * coat.g;
      float worn = smoothstep(0.20, 0.29, coat.b + 0.28 * pigment.x);
      tint += worn * vec3(0.25, 0.33, 0.41);
      diffuseColor.rgb *= 1.0 + tint * brushwork * paintDetail;
    }
  }
  if (gardens) {
    vec2 roofX = dFdx(vShelter.xz), roofY = dFdy(vShelter.xz);
    // Take derivatives before skipping the unplanted parts of the city.
    vec3 p = vConcrete.xyz;
    vec2 along = vec2(p.x - p.z + p.y, 0.57 * p.x + p.z - 0.22 * p.y);
    vec2 dx = dFdx(along), dy = dFdy(along);
    // The roof gives even small gardens a few changes of colour. World
    // position breaks up long stretches and varies repeated building models.
    vec3 patchUV = vec3(vFacade.x, vShelter.y, vFacade.y) * 0.11 + p * 0.0026;
    patchUV += patchUV.zxy * vec3(0.21, -0.37, 0.29);
    vec3 patchX = dFdx(patchUV), patchY = dFdy(patchUV);
    // Only the crown can grow moss. Include the longest trail down
    // the wall, with room for rounding in the filtered height map.
    if (vShelter.y > ${GARDEN_FROM} - 0.36 - 0.02) {
      vec2 roof = gardenSample(textureGrad(gardenMap, vShelter.xz, roofX, roofY));
      float depth = abs(roof.g - vShelter.y);
      vec2 canopy = vec2(0.0);
      if (vShelter.y > ${GARDEN_FROM} - 0.045 - 0.02) {
        // The sunlight offset is constant on each instance. Scale the
        // gradients to retain the canopy's 0.8 mip bias inside the branch.
        canopy = gardenSample(textureGrad(gardenMap, vShelter.xz + vToSun * 0.025,
                                            roofX * exp2(0.8), roofY * exp2(0.8)));
      }
      float gap = abs(canopy.g - vShelter.y);
      if ((roof.r > 0.0 && depth < 0.36) || (canopy.r > 0.0 && gap < 0.045)) {
        // Keep the roof wash and projected shade beyond the reach of
        // individual strokes. Let each layer of brushwork recede smoothly.
        vec2 drift = textureGrad(washField, patchUV, patchX, patchY).rg - 0.5;
        float distanceM = length(vViewPosition);
        float closeUp = 1.0 - smoothstep(12.0, 65.0, distanceM);
        float strokes = brushwork * (1.0 - smoothstep(90.0, 180.0, distanceM));
        vec2 pigment = vec2(0.0);
        if (strokes > 0.0) {
          vec2 wash = textureGrad(skyBrush, 0.115 * along + 0.68 * drift, 0.115 * dx, 0.115 * dy).rg - 0.5;
          pigment = 0.48 * wash;
          if (closeUp > 0.0) {
            mat2 turn = mat2(0.27, 0.17, -0.21, 0.31);
            vec2 dabs = textureGrad(skyBrush, turn * along - drift.yx + 0.11 * wash, turn * dx, turn * dy).rg - 0.5;
            pigment += closeUp * (0.24 * wash + 0.43 * dabs);
          }
          pigment *= strokes;
        }
        float pool = roof.r + 0.58 * pigment.g + 0.24 * pigment.r
                   + 0.48 * drift.g * (1.0 - smoothstep(0.12, 0.36, roof.r));
        float reach = 0.017 + 0.23 * max(0.0, pool - 0.25);
        float cover = smoothstep(0.055, 0.41, pool) * smoothstep(0.0, 0.15, roof.r)
                    * (1.0 - smoothstep(0.0, reach, depth));
        if (cover > 0.0) {
          // Cool, deeper cushions under the taller growth with a lighter
          // yellow-green fringe where the moss breaks back into bare stone.
          float cushion = smoothstep(0.36, 0.94, pool + 0.54 * drift.r);
          vec3 moss = foliage(vShelter.xz + 0.095 * drift,
                              pigment.g + 0.5 * drift.g + 0.09 - 0.32 * cushion,
                              clamp(0.67 + 0.44 * drift.r + 0.82 * pigment.r - 0.23 * cushion, 0.2, 1.0));
          if (closeUp > 0.0 && brushwork > 0.0) {
            // Ground the blades in darker cushions, with brighter groups of
            // small shoots on their edges. The strokes stay fixed in metres.
            vec2 marks = along * 0.39 + 0.16 * drift;
            float sprigs = textureGrad(plaster, marks, 0.39 * dx, 0.39 * dy).a - 0.502;
            float soil = smoothstep(-0.03, 0.17, pigment.g - 0.47 * drift.r);
            float fine = closeUp * brushwork;
            moss *= 1. + fine * (min(0., sprigs) * vec3(1.09, 0.84, 0.61)
                               - soil * vec3(0.32, 0.21, 0.05));
            moss += fine * max(0., sprigs) * vec3(0.32, 0.35, 0.115);
            cover *= 1. + fine * min(0., sprigs) * 0.55 * (1. - cover);
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, moss, cover);
          // Lose the concrete relief under moss. End both the broad reflection
          // and the sharp glint in the thin outer fringe of the wash.
          paintDetail *= 1.0 - cover;
          bareConcrete = 1.0 - smoothstep(0.0, 0.18, cover);
        }
        // Project the canopy toward the sun for a soft contact shadow.
        float contact = smoothstep(0.08, 0.8, canopy.r + 0.32 * pigment.g)
                      * (1.0 - smoothstep(0.015, 0.045, gap));
        diffuseColor.rgb *= 1.0 - contact * vec3(0.20, 0.16, 0.10);
      }
    }
  }`;
