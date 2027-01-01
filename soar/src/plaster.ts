import * as THREE from 'three';
import { MOSS_SURFACE, GARDEN_FROM, MOSS_COORDS, MOSS_FOOTPRINT, MOSS_COLOUR } from './moss';
import { brushTexture } from './brushstroke';
import { CLEAR } from './looks';
import { random } from './world';
import { WallAO, WALL_AO_GLSL } from './wallAO';
import { rubbleTile } from './rubblePaint';

/** How rich the buildings' colours are drawn (1 keeps the full palette). */
export const SATURATION = { value: 0.35 };

/** One set of uniforms per city, shared by the walls and their pencil lines. */
export class BuildingPaint {
  readonly paintConcrete = new THREE.Uniform(true);
  readonly occlusion = new WallAO();
  readonly gardens = new THREE.Uniform(CLEAR.gardens);
  readonly gardenMap = new THREE.Uniform<THREE.DataArrayTexture | null>(null);
  readonly plantShadows = new THREE.Uniform(CLEAR.plantShadows);
  readonly washWidth = new THREE.Uniform(CLEAR.washWidth);
  readonly washStrength = new THREE.Uniform(CLEAR.washStrength);
  readonly rain = new THREE.Uniform(new THREE.Vector2()); // rainfall and simulation time
}

let plaster: THREE.DataTexture | undefined, stipple: THREE.DataTexture | undefined;
let rubbleSlopes: THREE.DataTexture | undefined;

function paintTexture(data: Uint8Array, size: number, format: THREE.PixelFormat) {
  const texture = new THREE.DataTexture(data, size, size, format);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Stand the washes on end so the return strokes go up and down the wall.
 * Red and green carry value and warmth. The narrower brush picks out the
 * worn plaster in blue and the pressure of the reflected light in alpha.
 */
export function plasterTexture() {
  if (plaster) return plaster;
  const { width: size, data: wash } = brushTexture('wet').image;
  const { data: fine } = brushTexture('directional').image;
  if (!wash || !fine) throw new Error('Missing brush pixels');
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = 2 * (x * size + y), out = 4 * (y * size + x);
    const pressure = fine[at] - 128;
    data[out] = 128 + 1.35 * (wash[at] - 128) + 0.31 * pressure;
    data[out + 1] = 128 + 1.26 * (wash[at + 1] - 128);
    data[out + 2] = 128 + 1.23 * (fine[at + 1] - 128) + 0.35 * pressure;
    data[out + 3] = 128 + 1.48 * pressure;
  }
  plaster = paintTexture(new Uint8Array(data.buffer), size, THREE.RGBAFormat);
  return plaster;
}

// A small volume of value and colour samples. Filtering blends neighbours on
// all three axes, so the wash can wrap corners and continue onto the roof.
const WASH_SIZE = 32;
// Red and green hold the wall wash. Blue holds round drops of pigment for
// brushed shadow edges, as brushstroke.ts makes them for the clouds: the
// WebGPU building pass has no texture slot left for that volume. Cut on
// a slant, the spheres show as discs of every size with gaps between.
function washTexture() {
  const rnd = random(1781),
    n = WASH_SIZE;
  const data = new Uint8Array(4 * n ** 3);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rnd() * 256;
    data[i + 1] = rnd() * 256;
    data[i + 2] = 128;
    data[i + 3] = 255;
  }
  const dab = random(439);
  const wrap = (i: number) => ((i % n) + n) % n;
  const ease = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < 560; i++) {
    const cx = n * dab(),
      cy = n * dab(),
      cz = n * dab();
    const r = 1.6 + 2.6 * dab(),
      extent = Math.ceil(r);
    const ink = (dab() < 0.5 ? -1 : 1) * (72 + 55 * dab());
    // More pigment gathers near the drying rim.
    const rim = 0.62 + 0.25 * dab();
    const x0 = Math.floor(cx),
      y0 = Math.floor(cy),
      z0 = Math.floor(cz);
    for (let z = z0 - extent; z <= z0 + extent + 1; z++)
      for (let y = y0 - extent; y <= y0 + extent + 1; y++)
        for (let x = x0 - extent; x <= x0 + extent + 1; x++) {
          const d = ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) / (r * r);
          if (d > 1) continue;
          const colour = 128 + ink * (0.52 + 0.48 * ease(0.22, rim, d));
          const at = 4 * ((wrap(z) * n + wrap(y)) * n + wrap(x)) + 2;
          data[at] = Math.round(data[at] + (1 - ease(rim, 1, d)) * (colour - data[at]));
        }
  }
  const texture = new THREE.Data3DTexture(data, WASH_SIZE, WASH_SIZE, WASH_SIZE);
  texture.format = THREE.RGBAFormat;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
export const washField = new THREE.Uniform(washTexture());

export function stippleTexture() {
  if (!stipple) {
    const { colour, size } = rubbleTile();
    stipple = paintTexture(colour, size, THREE.RGBAFormat);
  }
  return stipple;
}

export function rubbleReliefTexture() {
  if (!rubbleSlopes) {
    const { slopes, size } = rubbleTile();
    rubbleSlopes = paintTexture(slopes, size, THREE.RGBAFormat);
  }
  return rubbleSlopes;
}

export type MossPaint = Pick<BuildingPaint, 'gardens' | 'gardenMap'>;

export function bindMoss(shader: THREE.WebGLProgramParametersWithUniforms, paint: MossPaint) {
  shader.uniforms.mossDabs = { value: stippleTexture() };
  shader.uniforms.washField = washField;
  shader.uniforms.gardens = paint.gardens;
  shader.uniforms.gardenMap ??= paint.gardenMap;
  shader.fragmentShader = MOSS_SURFACE + shader.fragmentShader;
}

// Both concrete and exposed steel use the same paint for reflections.
export function bindPlaster(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.plaster = { value: plasterTexture() };
  shader.fragmentShader = '#define CITY_PLASTER\nuniform sampler2D plaster;\n' + shader.fragmentShader;
}

// A flat wall has no change in facing at its outline. Instead measure the
// gap to the supporting line of the storey's box, perpendicular to the
// view ray. The same cut goes through the front, side and recessed floors.
export const DISTANT_PAINT = /* glsl */ `
  uniform mat4 projectionMatrix;
  float roofGap(vec2 at, vec2 radius, vec2 eye) {
    if (dot(eye, eye) < 1e-8) return 1e6;
    vec2 n = vec2(-eye.y, eye.x);
    if (n.y < 0.0) n = -n;
    return (dot(abs(n), radius) - dot(n, at)) / length(n);
  }

  // Return a change in value and warmth, plus coverage. Both brushes
  // stay fixed to the tower as the camera approaches.
  vec3 distantPaint(vec3 p, vec3 at, vec3 radius, vec3 eye, bool crown, float strength) {
    // Metres across a frame at this range. Turning the camera alone
    // shouldn't change the mix or open a new notch in the silhouette.
    float span = 2.0 * (isOrthographic ? 1.0 : length(eye)) / projectionMatrix[1][1];
    float amount = strength * smoothstep(145.0, 395.0, span);
    vec2 uv = vec2(p.x - p.z, p.y + dot(p.xz, vec2(0.13, 0.21)));
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if (amount <= 0.0) return vec3(0.0, 0.0, 1.0);
    // Only fray the outer contour. A shared floor must stay closed, and
    // even a thin spire should retain most of its projected width.
    vec2 side = vec2(-eye.z, eye.x) / max(length(eye.xz), 1e-5);
    float halfWidth = max(dot(abs(side), radius.xz), min(radius.x, radius.z));
    float gap = halfWidth - abs(dot(side, at.xz));
    if (crown) {
      gap = min(gap, roofGap(at.xy, radius.xy, eye.xy));
      gap = min(gap, roofGap(at.zy, radius.zy, eye.zy));
    }
    float band = amount * min(0.0048 * span, 0.17 * halfWidth);
    #ifdef CONCRETE_RELIEF
      // Keep the loaded stroke in a narrow band along the projected
      // side or crown. Most of the wall never needs a paint sample.
      if (gap >= 3.6 * band) return vec3(0., 0., 1.);
      amount *= 1. - smoothstep(1.2 * band, 3.6 * band, gap);
    #endif
    vec4 broad = textureGrad(plaster, uv / 472.0, dx / 236.0, dy / 236.0) - 0.5;
    float coverage = 1.0;
    if (gap < 1.4 * band && band > 0.0) {
      // Filter the bristles together and feather both sides of the cut.
      vec4 fine = textureGrad(plaster, uv / 168.0, dx / 58.0, dy / 58.0) - 0.5;
      float bite = smoothstep(-0.18, 0.23, 0.82 * fine.b + 0.48 * broad.b + 0.09 * fine.r - 0.10 * broad.a);
      // Alpha controls both sample coverage and the premultiplied resolve.
      coverage = sqrt(smoothstep(bite - 0.4, bite + 0.4, max(gap, 0.0) / band));
      if (coverage == 0.0) discard;
    }

    // Only the loaded part of a long stroke tints the wall. Keep the
    // short, dry marks on the rim out of the wash.
    float stroke = sign(broad.a) * smoothstep(0.09, 0.31, abs(broad.a));
    return vec3(amount * stroke * vec2(0.22, 0.085), coverage);
  }
`;

// Use the same position on the wall and on its pencil line, before lighting.
export function bindConcrete(shader: THREE.WebGLProgramParametersWithUniforms, painted: BuildingPaint) {
  const { occlusion, plantShadows: _rootMarks, gardenMap: _contacts, ...uniforms } = painted;
  Object.assign(shader.uniforms, uniforms, occlusion);
  const varyings = 'varying vec4 vConcrete; varying vec3 vWashScale; varying vec2 vFacade;\n';
  shader.vertexShader = 'attribute vec4 washScale; uniform float washWidth;\n' + varyings + shader.vertexShader.replace('#include <fog_vertex>', `
    #ifdef USE_INSTANCING
      vConcrete.xyz = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      vFacade = (vConcrete.xz - fade.yw) * washScale.xz;
    #else
      vConcrete.xyz = worldPosition.xyz;
      vFacade = (vConcrete.xz - inst[3].xz) * washScale.xz;
    #endif
    vConcrete.w = inverseTransformDirection(transformedNormal, viewMatrix).y;
    vWashScale = vec3(washScale.yw, washScale.y / max(washWidth, 0.01));
    #include <fog_vertex>`);
  shader.fragmentShader = varyings + `
    #define CITY_CONCRETE
    uniform vec2 rain;
    uniform bool paintConcrete;
    uniform float washStrength;
    // A few soft colour pools over the height of the entire tower. Sampling
    // in world space keeps the same pigment on both sides of a corner.
    vec3 towerWash(vec3 p) {
      const mat3 turn = mat3(0.36,-0.8,0.48, 0.48,0.6,0.64, -0.8,0.0,0.6);
      vec3 cell = turn * (p * vec3(2.25, 6.0, 2.25)) + vec3(6.34, 11.75, 9.27);
      vec3 t = fract(cell);
      vec3 uv = (floor(cell) + t*t*(3.0-2.0*t) + 0.5) / ${WASH_SIZE}.0;
      vec2 pool = smoothstep(0.18, 0.82, textureLod(washField, uv, 0.0).rg) - 0.5;
      return 0.34 * pool.x + vec3(0.29, 0.01, -0.33) * pool.y;
    }
    // Jamie Owen's Soft Light, with the blend centred at zero.
    // MIT license in public/city/paint/concrete-credits.txt.
    vec3 softLight(vec3 base, vec3 ink) {
      return base + 2.0 * ink * mix(base - base * base, sqrt(base) - base, step(vec3(0.), ink));
    }
    ${DISTANT_PAINT}
    float wallGrowth(vec2 uv, vec2 dx, vec2 dy, float depth, float side) {
      float layer = side + step(0.5, depth);
      vec2 bed = gardenSample(textureGrad(gardenMap, vec3(uv, layer), dx, dy));
      float gap = abs(min(depth, 1. - depth) - bed.y);
      return bed.x * (1. - smoothstep(0.018, 0.065, gap));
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
  ` + shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + WALL_AO_GLSL)
    .replace('#include <color_fragment>', CONCRETE_PAINT + '\n#include <color_fragment>')
    // Keep the original window cutoff. Only the outer contour uses partial coverage.
    .replace('#include <alphatest_fragment>', '#undef ALPHA_TO_COVERAGE\n#include <alphatest_fragment>')
    .replace('#include <opaque_fragment>', `
      #ifndef CITY_EDGE
        // Tint the whole lit surface together, including the sky fill
        // on shaded walls. The air in front keeps its own colour.
        outgoingLight *= (1.0 + dab.x) * (1.0 + vec3(0.85, -0.09, -1.05) * dab.y * saturation);
      #endif
      #include <opaque_fragment>
      #ifndef CITY_EDGE
        gl_FragColor = vec4(gl_FragColor.rgb, 1.0) * dab.z;
      #endif`)
    .replace('#include <normal_fragment_maps>', `
      #ifdef USE_NORMALMAP
        vec3 flatNormal = normal;
        #include <normal_fragment_maps>
        normal = normalize(mix(flatNormal, normal, paintDetail));
      #endif
      #ifndef CITY_EDGE
        #ifdef CONCRETE_RELIEF
          normal = normalize(normal + mat3(viewMatrix) * stone.slope);
        #endif
        #if defined(USE_NORMALMAP) || defined(CONCRETE_RELIEF)
          ${RUBBLE_NORMAL}
        #endif
        if (dot(mossTilt, mossTilt) > 0.) {
          vec3 tilt = mat3(viewMatrix) * mossTilt;
          normal = normalize(normal + tilt - normal * dot(normal, tilt));
        }
      #endif`);
  bindMoss(shader, painted);
  bindPlaster(shader);
  bindRubble(shader);
}

// Use the fragment's own projection, including mirrored faces. The
// gradient points uphill, so tilt the normal in the opposite direction.
const RUBBLE_NORMAL = /* glsl */ `
  #if defined(USE_MAP) && !defined(CITY_EDGE)
    vec3 rx = cross(dFdy(-vViewPosition), nonPerturbedNormal);
    vec3 ry = cross(nonPerturbedNormal, dFdx(-vViewPosition));
    float strengthR = 0.62 * (1.0 - smoothstep(6.0, 32.0, length(vViewPosition)));
    #ifdef CONCRETE_RELIEF
      if (!deepRelief) strengthR = 0.0;
    #endif
    if (strengthR > 0.0 && weightsR.x + weightsR.y > 0.0) {
      vec4 slopes = (textureGrad(rubbleRelief, vRubble.zw * scaleR, dxR * scaleR, dyR * scaleR) * 255.0 - 128.0) / 127.0;
      vec2 tiltR = (slopes.rg * weightsR.x + slopes.ba * weightsR.y) * strengthR;
      vec3 tu = rx * dxR.x + ry * dyR.x, tv = rx * dxR.y + ry * dyR.y;
      float inv = inversesqrt(max(1e-20, max(dot(tu, tu), dot(tv, tv))));
      normal = normalize(mix(normal, nonPerturbedNormal, 0.85 * (weightsR.x + weightsR.y))
        - (tu * tiltR.x + tv * tiltR.y) * inv);
    }
  #endif
`;

/** The preview and game share the dry aggregate and split concrete.
 * Missing rubble weights on intact meshes default to zero in WebGL. */
export function bindRubble(shader: THREE.WebGLProgramParametersWithUniforms) {
  const preview = !shader.uniforms.mossDabs;
  if (preview) {
    shader.uniforms.mossDabs = { value: stippleTexture() };
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>',
      '#include <normal_fragment_maps>\n' + RUBBLE_NORMAL);
  }
  shader.uniforms.rubbleRelief = { value: rubbleReliefTexture() };
  const vary = 'varying vec4 vRubble;\n';
  shader.vertexShader = 'attribute vec2 rubble;\n' + vary + shader.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    vRubble = vec4(rubble, uv);`);
  shader.fragmentShader = vary + 'uniform sampler2D rubbleRelief;\n' + (preview ? 'uniform sampler2D mossDabs;\n' : '') +
    shader.fragmentShader.replace('#include <color_fragment>', `
      #if defined(USE_MAP) && !defined(CITY_EDGE)
        vec2 dxR = dFdx(vRubble.zw), dyR = dFdy(vRubble.zw);
        vec2 weightsR = vec2(0.), marks = vec2(0.);
        float scaleR = 1.;
        if (vRubble.x + vRubble.y > 1.01) {
          // Same strength and distance field as gpu/mesh.wgsl.
          vec2 scar = (vRubble.xy * 255.0 - 130.0) / 125.0;
          float d = scar.y * 32.0;
          if (d < 7.0) {
            scaleR = .74;
            marks = textureGrad(mossDabs, vRubble.zw * scaleR, dxR * scaleR, dyR * scaleR).ba;
            float flake = 1.0 - smoothstep(.12, 1.78, d + 2.1 * (marks.x - .47));
            float cracks = 1.0 - smoothstep(.7, 6.9, d);
            weightsR = scar.x * vec2(.48 * flake, cracks * (1.0 - .48 * flake));
            float value = clamp(1.0 + cracks * (3.05 * (marks.y - .52) - .095)
              + flake * (0.78 * (marks.x - .43) - .38), .055, 1.4);
            diffuseColor.rgb *= mix(1.0, value, scar.x);
          }
        } else if (vRubble.x + vRubble.y > 0.0) {
          weightsR = vRubble.xy;
          marks = textureGrad(mossDabs, vRubble.zw, dxR, dyR).ba;
          diffuseColor.rgb *= max(0.08, 1.0 + dot(weightsR, (marks - vec2(0.43, 0.52)) * vec2(1.68, 1.86)));
        }
        #ifdef CONCRETE_RELIEF
          // Both scarred and broken faces share the gravel and fracture
          // masks. Keep the matte nap where moss covers a broken edge.
          float grit = dot(weightsR, marks - vec2(0.43, 0.52));
          stone.roughness = mappedRoughness(stone.roughness, 0.33 * grit * bareConcrete);
        #endif
      #endif
      #include <color_fragment>`);
}

const CONCRETE_PAINT = /* glsl */ `
  #ifdef CITY_EDGE
    float wallShelter = shelterAtEdge;
  #else
    float wallShelter = skyCover();
    vec3 slope = cross(dFdx(vShelter), dFdy(vShelter));
    vec3 wallAO = wallOcclusion(slope / max(length(slope), 1e-20), length(vViewPosition));
  #endif
  materialKeepHue = KEEP_HUE_CONCRETE;
  float paintDetail = 1.0;
  float polish = 0.5;
  float bareConcrete = 1.0;
  vec3 mossTilt = vec3(0.);
  #ifdef CONCRETE_RELIEF
    vec3 planeNormal = normalize(vNormal) * mat3(viewMatrix);
    ConcreteSample stone = sampleConcrete(vConcrete.xyz, planeNormal);
    if (paintConcrete) {
      #ifdef USE_MAP
        float detail = 1. - smoothstep(4., 36., length(vViewPosition));
        // Keep some of the original aggregate between the strokes.
        // The service runs share these UVs but have their own metal skin.
        float aggregate = vServicePipe > 0.5 ? 0. : 0.64 - 0.14 * min(1., brushwork);
        diffuseColor.rgb = mix(diffuse, diffuseColor.rgb / vec3(0.560, 0.530, 0.492), aggregate * detail);
      #endif
      diffuseColor.rgb *= vec3(0.215, 0.212, 0.205);
    }
    diffuseColor.rgb *= stone.pigment;
    polish = 1.0 - stone.roughness;
  #else
  if (paintConcrete) {
    #ifdef CITY_EDGE
      float up = abs(dot(viewMatrix[1].xyz, normal));
    #else
      float up = abs(vConcrete.w);
    #endif
    vec3 vWash = vConcrete.xyz * vWashScale.z;
    // Remove the fine pressure marks packed into red for the broad wash.
    vec2 uv = up > 0.7 ? vWash.xz + vWash.y * vec2(0.31, 0.73)
                       : vec2(vWash.x - vWash.z, vWash.y);
    vec2 broadUV = uv * vec2(0.32, 1.12) + vec2(0.047, -0.16) * uv.yx;
    vec4 broad = texture(plaster, broadUV, 0.8) - 0.5;
    float value = broad.r - 0.21 * broad.a;
    polish = 0.16 + 0.84 * smoothstep(-0.14, 0.16, value);
    vec3 ink = towerWash(vConcrete.xyz * vWashScale.xyx);
    ink += 0.28 * value + vec3(0.16, -0.025, -0.18) * broad.g;

    // Match Cozy Concrete's mean linear colour to the wall palette.
    // Let the pores and their relief disappear together.
    float range = length(vViewPosition);
    paintDetail = 1.0 - smoothstep(4.0, 26.0, range);
    const vec3 mean = vec3(0.560, 0.530, 0.492);
    vec3 ground = softLight(0.38 * mean, washStrength * ink);
    // Shelter affects the light reaching the concrete, not its base pigment.
    #ifdef USE_MAP
      diffuseColor.rgb = mix(diffuse, diffuseColor.rgb / mean, paintDetail);
    #endif
    diffuseColor.rgb *= ground;
    if (brushwork > 0.0) {
      // A second coat in metres, independent of the width of the tower.
      vec2 p = up > 0.7 ? vConcrete.xz + vConcrete.y * vec2(0.31, 0.73)
                        : vec2(vConcrete.x - vConcrete.z, vConcrete.y);
      vec3 coat = texture(plaster, p / (up > 0.7 ? 9.0 : 12.0)).rgb - 0.5;
      vec3 tint = 0.72 * coat.r + vec3(0.65, -0.08, -0.73) * coat.g;
      tint += smoothstep(0.13, 0.34, coat.b) * vec3(0.16, 0.20, 0.24);
      float medium = 0.35 * (1.0 - smoothstep(20.0, 145.0, range));
      diffuseColor.rgb *= 1.0 + brushwork * medium * tint;
    }
  }
  #endif
  if (gardens) {
    vec3 p = vConcrete.xyz;
    // Match the roof axes used by stems and prop feet even on inset storeys.
    vec2 facade = mat2(vWallX, vec2(-vWallX.y, vWallX.x)) * (vShelter.xz - 0.5);
    vec3 patchUV = washCoords(p, facade, vShelter.y);
    vec3 sx = dFdx(vShelter), sy = dFdy(vShelter);
    ${MOSS_COORDS}
    float growth = 0.;
    if (vShelter.y > ${GARDEN_FROM} - 0.04) {
      vec2 roof = gardenSample(textureGrad(gardenMap, vec3(vShelter.xz, 0.), sx.xz, sy.xz));
      growth = roof.x * (1. - smoothstep(0.003, 0.036, abs(roof.y - vShelter.y)));
    }
    // Let a patch turn a corner. Both projections reach the return face
    // but stop before the next room. Keep flat roof beds and paths intact.
    if (mossWeight.x + mossWeight.z > 0.) {
      float wall = 0.;
      if (abs(vShelter.x - 0.5) > 0.18)
        wall = wallGrowth(vShelter.zy, sx.zy, sy.zy, vShelter.x, 1.);
      if (abs(vShelter.z - 0.5) > 0.18)
        wall = max(wall, wallGrowth(vShelter.xy, sx.xy, sy.xy, vShelter.z, 3.));
      if (wall > 0.) {
        // Thin whole portions of a run differently on repeated instances.
        float damp = textureGrad(washField, patchUV * 0.48, patchX * 0.48, patchY * 0.48).r;
        wall *= smoothstep(0.12, 0.59, damp) * (1. - 0.86 * wallShelter);
        growth = max(growth, wall * (mossWeight.x + mossWeight.z));
      }
    }
    if (growth > 0.) {
      ${MOSS_FOOTPRINT}
      vec3 drift = mossWash(patchUV, patchX, patchY, farPaint);
      float cover = mossCover(growth, drift, farPaint);
      #ifdef CONCRETE_RELIEF
        mossMargin(stone, diffuseColor.rgb, cover, p, planeNormal, pX, pY, growth, drift);
      #endif
      if (cover > 0.0) {
        #ifdef CONCRETE_RELIEF
          vec3 moss = growMoss(stone, p, planeNormal, pX, pY, drift, cover, growth, footprint);
          cover = stone.moss;
        #else
        ${MOSS_COLOUR}
        #ifndef CITY_EDGE
          float distanceM = length(vViewPosition);
          float relief = cover * (1. - smoothstep(8., 34., distanceM));
          if (relief > 0.) {
            // Fine nap at the scale of the dabs, independent of the wash.
            const float napScale = 0.68;
            vec3 stepU = vec3(0.6 / ${WASH_SIZE}.0, 0., 0.), stepV = stepU.yxz;
            for (int i = 0; i < 3; i++) if (mossWeight[i] > 0.) {
              vec3 q = vec3(mossAlong(i, p) * napScale, 0.5);
              vec3 du = vec3(mossAlong(i, pX) * napScale, 0.), dv = vec3(mossAlong(i, pY) * napScale, 0.);
              float u = textureGrad(washField, q - stepU, du, dv).r - textureGrad(washField, q + stepU, du, dv).r;
              float v = textureGrad(washField, q - stepV, du, dv).r - textureGrad(washField, q + stepV, du, dv).r;
              mossTilt += mossWeight[i] * (u * MOSS_U[i] + v * MOSS_V[i]);
            }
            mossTilt *= relief * 0.065;
          }
        #endif
        #endif
        diffuseColor.rgb = mix(diffuseColor.rgb, moss, cover);
        materialKeepHue = mix(materialKeepHue, KEEP_HUE_MOSS, cover);
        // Lose the concrete relief under moss. End both the broad reflection
        // and the sharp glint in the thin outer fringe of the wash.
        paintDetail *= 1.0 - cover;
        bareConcrete = 1.0 - smoothstep(0.0, 0.18, cover);
      }
    }
  }
  #ifndef CITY_EDGE
    vec3 dab = vec3(0.0, 0.0, 1.0);
    #ifndef CONCRETE_RELIEF
    if (paintConcrete && brushwork > 0.0 && !wallMask) {
      vec3 eye = wallNormal(isOrthographic ? vec3(0.0, 0.0, 1.0) : vViewPosition);
      dab = distantPaint(vConcrete.xyz, (vShelter - 0.5) * vWallExtent, 0.5 * vWallExtent,
        eye, vSlabAbove.x == 0.0, brushwork);
    }
    #endif
  #endif`;
