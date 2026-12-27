import * as THREE from 'three';
import { MOSS_PALETTE, MOSS_DABS, GARDEN_FROM, MOSS_COORDS, MOSS_WASH, MOSS_COLOUR, mossDabs } from './moss';
import { brushTexture } from './brushstroke';
import { CLEAR } from './looks';
import { random } from './world';
import { WallAO, WALL_AO_GLSL } from './wallAO';
import { rubblePaint } from './rubblePaint';

/** One set of uniforms per city, shared by the walls and their pencil lines. */
export class BuildingPaint {
  readonly paintConcrete = new THREE.Uniform(true);
  readonly occlusion = new WallAO();
  readonly gardens = new THREE.Uniform(CLEAR.gardens);
  readonly plantShadows = new THREE.Uniform(CLEAR.plantShadows);
  readonly washWidth = new THREE.Uniform(CLEAR.washWidth);
  readonly washStrength = new THREE.Uniform(CLEAR.washStrength);
  readonly rain = new THREE.Uniform(new THREE.Vector2()); // rainfall and simulation time
}

let plaster: THREE.DataTexture | undefined, stipple: THREE.DataTexture | undefined;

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
    const { data, size } = mossDabs();
    stipple = paintTexture(rubblePaint(size, data), size, THREE.RGBAFormat);
  }
  return stipple;
}

function bindMossTextures(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.uniforms.mossDabs = { value: stippleTexture() };
  shader.uniforms.washField = washField;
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
    vec4 broad = textureGrad(plaster, uv / 472.0, dx / 236.0, dy / 236.0) - 0.5;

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
export function bindConcrete(shader: THREE.WebGLProgramParametersWithUniforms, painted: BuildingPaint, garden: THREE.Texture) {
  const { occlusion, plantShadows: _rootMarks, ...uniforms } = painted;
  Object.assign(shader.uniforms, uniforms, occlusion);
  shader.uniforms.gardenMap = { value: garden };
  bindMossTextures(shader);
  const varyings = 'varying vec4 vConcrete; varying vec3 vWash; varying vec2 vFacade;\n';
  shader.vertexShader = 'attribute vec3 washScale; uniform float washWidth;\n' + varyings + shader.vertexShader.replace('#include <fog_vertex>', `
    #ifdef USE_INSTANCING
      vConcrete.xyz = (instanceMatrix * vec4(transformed, 1.0)).xyz;
      vFacade = (vConcrete.xz - fade.yw) * washScale.xz;
    #else
      vConcrete.xyz = worldPosition.xyz;
      vFacade = (vConcrete.xz - inst[3].xz) * washScale.xz;
    #endif
    vConcrete.w = inverseTransformDirection(transformedNormal, viewMatrix).y;
    vWash = vConcrete.xyz * washScale / max(washWidth, 0.01);
    #include <fog_vertex>`);
  shader.fragmentShader = varyings + `
    #define CITY_CONCRETE
    uniform highp sampler3D washField;
    uniform sampler2D gardenMap;
    uniform vec2 rain;
    uniform bool paintConcrete, gardens;
    uniform float washStrength;
    ${DISTANT_PAINT}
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
    ${MOSS_PALETTE}
    ${MOSS_DABS}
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
        if (dot(mossTilt, mossTilt) > 0.) {
          vec3 tilt = mat3(viewMatrix) * mossTilt;
          normal = normalize(normal + tilt - normal * dot(normal, tilt));
        }
      #endif`);
  bindPlaster(shader);
  bindRubble(shader);
}

/** The preview and game share the dry aggregate and split concrete.
 * Missing rubble weights on intact meshes default to zero in WebGL. */
export function bindRubble(shader: THREE.WebGLProgramParametersWithUniforms) {
  const preview = !shader.uniforms.mossDabs;
  if (preview) shader.uniforms.mossDabs = { value: stippleTexture() };
  const vary = 'varying vec2 vRubble;\n';
  shader.vertexShader = 'attribute vec2 rubble;\n' + vary + shader.vertexShader.replace('#include <begin_vertex>', `
    #include <begin_vertex>
    vRubble = rubble;`);
  shader.fragmentShader = vary + (preview ? 'uniform sampler2D mossDabs;\n' : '') +
    shader.fragmentShader.replace('#include <color_fragment>', `
      #if defined(USE_MAP) && !defined(CITY_EDGE)
        vec2 dxR = dFdx(vMapUv), dyR = dFdy(vMapUv);
        if (vRubble.x + vRubble.y > 0.0) {
          vec2 grit = textureGrad(mossDabs, vMapUv, dxR, dyR).ba;
          diffuseColor.rgb *= max(0.08, 1.0 + dot(vRubble, (grit - vec2(0.43, 0.52)) * vec2(2.45, 2.05)));
        }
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
  if (paintConcrete) {
    // Carry the colour up through neighbouring storeys. Keep the
    // horizontal coordinates independent of height on upright faces.
    vec3 q = vec3(vWash.x - 0.23 * vWash.z, 0.46 * vWash.y, vWash.z + 0.33 * vWash.x) / ${WASH_SIZE}.0;
    vec2 pigment = texture(washField, q).rg - 0.5;
    pigment += 0.28 * (texture(washField, q * 2.37).rg - 0.5);

    #ifdef CITY_EDGE
      float up = abs(dot(viewMatrix[1].xyz, normal));
    #else
      float up = abs(vConcrete.w);
    #endif
    // Lay the brush flat across the roof. On walls let the bristles
    // follow the height, with the wash varying where they lift off.
    vec2 uv = up > 0.7 ? vWash.xz + vWash.y * vec2(0.31, 0.73)
                       : vec2(vWash.x - vWash.z, vWash.y);
    vec3 pools = texture(plaster, uv * 0.48 + vec2(0.018, 0.12) * pigment).rgb - 0.5;
    polish = 0.16 + 0.84 * smoothstep(-0.14, 0.16, pools.r);
    pigment += 0.53 * pools.rg;

    // Keep quiet areas of plaster between blue-grey and ivory patches.
    float pale = smoothstep(0.015, 0.21, pigment.x);
    float dark = 1.0 - smoothstep(-0.235, -0.04, pigment.x);
    float cool = 1.0 - smoothstep(-0.28, -0.07, pigment.y);
    float ochre = smoothstep(0.07, 0.28, pigment.y);
    const vec3 base = vec3(0.207, 0.201, 0.192);
    vec3 ground = mix(base, vec3(0.157, 0.166, 0.19), dark);
    ground = mix(ground, vec3(0.271, 0.262, 0.222), pale);
    ground *= 1.0 + ochre * vec3(0.19, -0.14, -0.32) + cool * vec3(-0.25, -0.11, 0.23);
    float chalk = smoothstep(0.14, 0.36, pools.b + 0.24 * pigment.x);
    ground *= 1.0 + 0.21 * pigment.x + 0.44 * pools.r + 0.10 * chalk;
    ground = mix(base, ground, washStrength);
    // The exposed faces weather most. Keep the recesses behind windows quiet,
    // and every face that looks down: rain and sun never reach it.
    ground = mix(ground, vec3(0.122, 0.122, 0.125), 0.8 * max(wallShelter, faceDown()));

    // Measure each point on the wall so a long facade fades continuously.
    // Keep just the grain of the concrete map (mean linear luminance 0.117).
    paintDetail = 1.0 - smoothstep(20.0, 145.0, length(vViewPosition));
    #ifdef USE_MAP
      float grain = luminance(diffuseColor.rgb) / max(0.117 * luminance(diffuse), 0.0001);
      diffuseColor.rgb = diffuse * mix(1.0, grain, 0.17 * paintDetail);
    #endif
    diffuseColor.rgb *= ground;
    if (paintDetail > 0.0 && brushwork > 0.0) {
      // Keep the bristles the same size in metres. A little chalk
      // shows through the thinner parts of the brush mark.
      vec3 p = vConcrete.xyz;
      vec3 wall = texture(plaster, vec2(p.x - p.z, p.y) / 12.0 + vec2(0.018, 0.12) * pigment).rgb;
      vec3 roof = texture(plaster, (p.xz + p.y * vec2(0.31, 0.73)) / 9.0 + 0.12 * pigment).rgb;
      vec3 coat = mix(wall, roof, smoothstep(0.45, 0.85, up)) - 0.5;
      vec3 tint = 0.72 * coat.r + vec3(0.65, -0.08, -0.73) * coat.g;
      float worn = smoothstep(0.13, 0.34, coat.b + 0.21 * pigment.x);
      tint += worn * vec3(0.16, 0.20, 0.24);
      diffuseColor.rgb *= 1.0 + tint * brushwork * paintDetail;
    }
  }
  if (gardens) {
    vec2 roofX = dFdx(vShelter.xz), roofY = dFdy(vShelter.xz);
    ${MOSS_COORDS}
    // Only the crown can grow moss. Include the longest trail down
    // the wall, with room for rounding in the filtered height map.
    // The procedural kit maps a whole tower into one shelter volume.
    // A fraction of that height can be dozens of storeys of bare wall.
    bool gardenSurface = true;
    #if defined(USE_COLOR) && !defined(CITY_EDGE)
      gardenSurface = vConcrete.w > 0.98;
    #endif
    if (gardenSurface && vShelter.y > ${GARDEN_FROM} - 0.36 - 0.02) {
      vec2 roof = gardenSample(textureGrad(gardenMap, vShelter.xz, roofX, roofY));
      float depth = abs(roof.g - vShelter.y);
      if (roof.r > 0.0 && depth < 0.36) {
        ${MOSS_WASH}
        if (cover > 0.0) {
          ${MOSS_COLOUR}
          #ifndef CITY_EDGE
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
          diffuseColor.rgb = mix(diffuseColor.rgb, moss, cover);
          materialKeepHue = mix(materialKeepHue, KEEP_HUE_MOSS, cover);
          // Lose the concrete relief under moss. End both the broad reflection
          // and the sharp glint in the thin outer fringe of the wash.
          paintDetail *= 1.0 - cover;
          bareConcrete = 1.0 - smoothstep(0.0, 0.18, cover);
        }
      }
    }
  }
  #ifndef CITY_EDGE
    vec3 dab = vec3(0.0, 0.0, 1.0);
    if (paintConcrete && brushwork > 0.0 && !wallMask) {
      vec3 eye = wallNormal(isOrthographic ? vec3(0.0, 0.0, 1.0) : vViewPosition);
      dab = distantPaint(vConcrete.xyz, (vShelter - 0.5) * vWallExtent, 0.5 * vWallExtent,
        eye, vSlabAbove.x == 0.0, brushwork);
    }
  #endif`;
