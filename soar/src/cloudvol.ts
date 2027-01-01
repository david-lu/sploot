import { layout } from './mobile';
import { optimized } from './optimizations';
import type { Quality } from './quality';
import { frameTargets } from './frameSettings';
import * as THREE from 'three';
import { uploadPrefix } from './uploads';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { ACTOR_SHADOW_GLSL, CHARCOAL_STENCIL, FISH_STENCIL, GARDEN_STENCIL, PLAYER_STENCIL } from './actorShadows';
import { Effect, EffectAttribute } from 'postprocessing';
import { FADE_FROM, FADE_TO, PAINTED_SKY_GLSL } from './paintsky';
import { DistanceHaze, HAZE_GLSL } from './haze';
import { CLOUD_FADE_END, CLOUD_HAZE_GLSL, PUFF_FIELD_GLSL, puffTransmissionGLSL } from './cloudHaze';
import { CLOUD_DISTANCE_GLSL, CLOUD_LIGHTING_GLSL, PRESET_TRANSITION_WIDTH } from './cloudLighting';
import { CloudBandPalette, CLOUD_GRADIENT_GLSL } from './cloudGradientShader';
import { usesGradient, type DirectionalGradients } from './cloudGradient';
import { AWAY_KEYS, CLOUD_LIGHT_DEFAULTS } from './lookColours';
import type { Look } from './looks';
import { HAZE_LIGHTING_GLSL } from './hazeLighting';
import { CITY_SHADOW_GLSL, cityShadowUniforms } from './cityShadow';
import { Skyline, SKYLINE_END, type SkylineSource } from './skyline';
import { CLOUD_LAYERS_GLSL, SURFACE_DEPTH_GLSL, SURFACE_NORMAL_GLSL } from './cloudDepth';
import { BUILDING_SUN_GLSL, LIGHT_AND_SHADE, SHADOW_COLOUR_GLSL, SHADOW_UNIFORMS } from './shadowColour';
import { BILLOW_PARENT, SEA_RELIEF } from './puffs';
import { bakeClouds, BALLS_PER_ROW, BALL_STRIDE, CX, CY, CZ, SEA_RESOLUTION, type CloudBake } from './cloudBake';
import { curvedPuffGeometry } from './puffCurves';
import { PuffNoise, READ_NOISE_GLSL } from './puffNoise';
import { SEA_BASE, random, type Cloud } from './world';
// Charcoal grain for the silhouette line and brushed shadows.
import charcoalUrl from '../../src/brushes/charcoal.png?url';
import dabsUrl from '../../src/brushes/round.png?url';
import { BRUSHWORK, brushStrokes, brushTexture, cloudPaint, watercolourDabs, STROKE_ROWS } from './brushstroke';

/**
 * The same puffs cast shadows on the world before the aerial perspective (CloudShadowEffect) and are drawn
 * over it afterwards (CloudsEffect). Keep the clouds whole behind buildings until the full-resolution composite.
 * Otherwise a single depth sample can cut a moving hole through several pixels of cloud, its strokes and outline.
 */

export type { Balls } from './cloudBake';
export interface CloudLight { sun: THREE.Color; top: THREE.Color; bottom: THREE.Color; horizon: THREE.Color }

/** The coverage map and the noise, shared by both effects. */
export class CloudField {
  readonly cover = new THREE.Data3DTexture();
  readonly detail = worleyTexture(32, [3, 6, 12], [0.55, 0.3, 0.15], 17, true);
  readonly min = new THREE.Vector3();
  readonly max = new THREE.Vector3();
  // The distant sea is painted behind the world. Only the local puffs cast shadows and carry fog.
  readonly floorLow = 1e9;
  readonly floorHigh = 1e9;
  readonly puffs = new THREE.Data3DTexture();
  readonly puffMin = new THREE.Vector3();
  readonly puffMax = new THREE.Vector3();
  readonly sea: THREE.DataTexture | null = null;
  private baked: CloudBake;
  get cards() { return this.baked.cards; }
  get balls() { return this.baked.balls; }
  get paintSeed() { return this.baked.paintSeed; }
  /** Match the GPU's trilinear sampling at texel centres, including on a slow crossing of the cloud skin. */
  puffAt(x: number, y: number, z: number): number {
    const { min, max, nx, ny, nz, data } = this.baked.field;
    const u = (x - min[0]) * nx / (max[0] - min[0]) - 0.5;
    const v = (y - min[1]) * ny / (max[1] - min[1]) - 0.5;
    const w = (z - min[2]) * nz / (max[2] - min[2]) - 0.5;
    const i = Math.floor(u), j = Math.floor(v), k = Math.floor(w);
    // The outer cells are empty padding.
    if (i < 0 || j < 0 || k < 0 || i + 1 >= nx || j + 1 >= ny || k + 1 >= nz) return 0;
    const lerp = THREE.MathUtils.lerp;
    const row = (at: number) => lerp(data[at], data[at + 1], v - j);
    const plane = (at: number) => lerp(row(at), row(at + ny), u - i);
    const at = (k * nx + i) * ny + j;
    return lerp(plane(at), plane(at + nx * ny), w - k) / 255;
  }
  /** Skip per-pixel fog sampling in clear air. Include both neighbours of
   * every trilinear lookup, even at the very end of the dissolve. */
  fogInReach(eye: THREE.Vector3) {
    const { min, max, nx, ny, nz, data } = this.baked.field;
    const vx = nx / (max[0] - min[0]), vy = ny / (max[1] - min[1]), vz = nz / (max[2] - min[2]);
    const x = (eye.x - min[0]) * vx - 0.5, y = (eye.y - min[1]) * vy - 0.5, z = (eye.z - min[2]) * vz - 0.5;
    const lo = (a: number, v: number) => Math.max(0, Math.floor(a - CLOUD_FADE_END * v));
    const hi = (a: number, v: number, n: number) => Math.min(n - 1, Math.ceil(a + CLOUD_FADE_END * v));
    const x0 = lo(x, vx), x1 = hi(x, vx, nx), y0 = lo(y, vy), y1 = hi(y, vy, ny);
    for (let k = lo(z, vz), end = hi(z, vz, nz); k <= end; k++) {
      for (let i = x0; i <= x1; i++) {
        const row = (k * nx + i) * ny;
        for (let j = y0; j <= y1; j++) if (data[row + j] > 0.30 * 255) return true;
      }
    }
    return false;
  }
  /** The field's uniforms, one set shared by the clouds and their shadows (so they're the same clouds). */
  readonly uniforms: Record<string, THREE.Uniform>;
  constructor(boxes: readonly Cloud[] | CloudBake,
              readonly shape = worleyTexture(64, [4, 8, 16], [0.6, 0.28, 0.12], 11)) {
    this.baked = 'field' in boxes ? boxes : bakeClouds(boxes, !!layout);
    if (this.baked.sea) {
      const t = new THREE.DataTexture(this.baked.sea, SEA_RESOLUTION, SEA_RESOLUTION, THREE.RedFormat);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.LinearFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      this.sea = t;
    }
    for (const t of [this.cover, this.puffs]) {
      t.format = THREE.RedFormat;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
      t.unpackAlignment = 1;
    }
    this.puffs.minFilter = THREE.LinearMipmapLinearFilter;
    this.puffs.generateMipmaps = true;
    this.upload();
    this.uniforms = fieldUniforms(this);
  }

  /** Keep the uniforms and their textures shared by fog, shadows, fish and wisps.
   * The distance field dimensions can change, so release its old GPU storage. */
  replace(baked: CloudBake) {
    if (!!this.sea !== !!baked.sea) throw new Error('Cloud layout must retain the same horizon layer');
    this.puffs.dispose();
    this.baked = baked;
    this.upload();
  }

  private upload() {
    const { field, cover, sea } = this.baked;
    this.min.fromArray(cover.min);
    this.max.fromArray(cover.max);
    this.cover.image = { data: cover.data, width: CX, height: CY, depth: CZ };
    this.cover.needsUpdate = true;
    this.puffMin.fromArray(field.min);
    this.puffMax.fromArray(field.max);
    // Stored y fastest, sampled .yxz.
    this.puffs.image = { data: field.data, width: field.ny, height: field.nx, depth: field.nz };
    this.puffs.needsUpdate = true;
    if (this.sea && sea) {
      this.sea.image.data = sea;
      this.sea.needsUpdate = true;
    }
  }
}

/** The look of the clouds (the options' Clouds section). */
export interface CloudLook { density: number }

const FIELD_GLSL = /* glsl */ `
  ${PUFF_FIELD_GLSL}
  ${puffTransmissionGLSL(18, 1.32, 18)}
  ${puffTransmissionGLSL(18, 1.32, 18, SEA_BASE + SEA_RELIEF)}
  uniform highp sampler3D tCover, tShape, tDetail;
  uniform vec3 boundsMin, boundsMax;
  uniform float floorLow, floorHigh, cloudTime, billow, wisps, wind, puffOn;
  /** The puffs' distance field at p (puffs.ts): 0.5 on their surface, more inside, 0 well outside. */
  float puffAt(vec3 p) {
    vec3 uvw = (p - puffMin) / (puffMax - puffMin);
    return all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0))) ? textureLod(tPuff, uvw.yxz, 0.0).r : 0.0;
  }
  /** How much cloud there could be at p: the world's clouds, and the sea of it below, out to the horizon. */
  float coverAt(vec3 p) {
    if (puffOn > 0.5) return smoothstep(0.25, 0.45, puffAt(p));
    vec3 uvw = (p - boundsMin) / (boundsMax - boundsMin);
    float c = all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0))) ? texture(tCover, uvw).r : 0.0;
    if (floorHigh > 1e8) return c;
    float h = floorHigh - floorLow;
    float sea = smoothstep(floorLow, floorLow + 0.25 * h, p.y) * (1.0 - smoothstep(floorHigh - 0.35 * h, floorHigh, p.y));
    return max(c, sea * 0.85);
  }
  /** The cloud's density at p (0 to 1), given its coverage there; the fine wisps only if asked. */
  float cloudDensity(vec3 p, float cov, bool fine) {
    vec3 drift = vec3(cloudTime * 3.0, 0.0, cloudTime * 1.2) * wind;
    if (puffOn > 0.5) {
      // The puffs: solid inside their surface, its skin a few metres soft, only feathered a little at the very edge
      // (as the blend's alpha is), by the wisps.
      float f = puffAt(p);
      if (fine) f += (texture(tDetail, (p + drift * 1.5) / 90.0).r - 0.55) * 0.12 * wisps;
      return smoothstep(0.44, 0.56, f);
    }
    float n = texture(tShape, (p + drift) / billow).r;
    float d = clamp((n * 0.65 + 0.35 - (1.0 - cov)) / max(cov, 0.08), 0.0, 1.0);
    if (fine && d > 0.0 && d < 0.6) {
      float f = texture(tDetail, (p + drift * 1.5) / 150.0).r;
      float e = (1.0 - f) * wisps * (1.0 - d);
      d = clamp((d - e) / (1.0 - e + 1e-3), 0.0, 1.0);
    }
    return d;
  }
  /** How much of the sun gets through ground-level cloud to a surface at p. */
  float groundSunThrough(vec3 p, vec3 sunDir) {
    if (puffOn > 0.5) return groundTransmission(p, sunDir);
    float od = 0.0, s = 25.0, at = 0.0;
    for (int j = 0; j < 7; j++) {
      at += s;
      vec3 q = p + sunDir * at;
      float cov = coverAt(q) * belowCeiling(q.y);
      if (cov > 0.01) od += cloudDensity(q, cov, false) * s;
      s *= 1.7;
    }
    return exp(-od * SIGMA * densityScale);
  }`;

function fieldUniforms(f: CloudField): Record<string, THREE.Uniform> {
  return {
    tCover: new THREE.Uniform(f.cover), tShape: new THREE.Uniform(f.shape), tDetail: new THREE.Uniform(f.detail),
    boundsMin: new THREE.Uniform(f.min), boundsMax: new THREE.Uniform(f.max),
    tPuff: new THREE.Uniform(f.puffs), puffMin: new THREE.Uniform(f.puffMin), puffMax: new THREE.Uniform(f.puffMax), puffOn: new THREE.Uniform(1),
    floorLow: new THREE.Uniform(f.floorLow), floorHigh: new THREE.Uniform(f.floorHigh),
    cloudTime: new THREE.Uniform(0), densityScale: new THREE.Uniform(1), billow: new THREE.Uniform(430), wisps: new THREE.Uniform(0.55), wind: new THREE.Uniform(1),
  };
}

/** The clouds' shadows on the world: the sun's share of its light (`sunShare`) taken off by the cloud toward the sun. */
export class CloudShadowEffect extends Effect {
  cityNear?: THREE.DirectionalLight;
  cityWide?: THREE.DirectionalLight;
  // Red marks unlit attachments and green protects charcoal. The third
  // stencil draw belongs to the lighting pass that consumes this mask.
  private readonly masks = [[PLAYER_STENCIL, 0xffff00], [CHARCOAL_STENCIL, 0x00ff00], [FISH_STENCIL, 0x0000ff]]
    .map(([stencilRef, color]) => new FullScreenQuad(new THREE.MeshBasicMaterial({
      color,
      depthTest: false, depthWrite: false, stencilWrite: true, stencilWriteMask: 0,
      stencilFunc: THREE.EqualStencilFunc, stencilRef,
    })));
  private surfaceMask = false;

  /** Soar2 lights fish in their material. Reuse the third draw for plants
   * and Fey, even with cast shadows off. Add blue after the green pass so
   * that the figure keeps her original green silhouette for the brushes. */
  useSurfaceMask() {
    const [yellow, green, blue] = this.masks;
    yellow.material.stencilFuncMask = 0xff & ~GARDEN_STENCIL;
    green.material.stencilFuncMask = 0xff & ~GARDEN_STENCIL;
    blue.material.stencilFuncMask = GARDEN_STENCIL;
    blue.material.stencilRef = GARDEN_STENCIL;
    blue.material.blending = THREE.AdditiveBlending;
    this.surfaceMask = true;
  }

  constructor(private cam: THREE.PerspectiveCamera, field: CloudField, shadowDir: THREE.Vector3) {
    super('CloudShadowEffect', /* glsl */ `
      precision highp sampler3D;
      ${FIELD_GLSL}
      ${SURFACE_DEPTH_GLSL}
      ${SURFACE_NORMAL_GLSL}
      ${SHADOW_COLOUR_GLSL}
      uniform mat4 csProjInv, csViewInv;
      uniform vec3 shadowDir, csSun;
      uniform bool naturalLight;
      uniform vec3 shadowSky;
      uniform float csFar, cloudShade;
      ${ACTOR_SHADOW_GLSL}
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        float dSurface = surfaceDepth(uv, depth, inputColor.a);
        if (dSurface >= 1.0 || sunShare <= 0.0) return;
        vec3 mask = playerOn > 0.5 ? texelFetch(tActorMask, ivec2(gl_FragCoord.xy), 0).rgb : vec3(0.0);
        if (mask.b > 0.5) return;
        vec3 viewPos = surfaceViewAt(uv, dSurface, csProjInv);
        vec3 p = (csViewInv * vec4(viewPos, 1.0)).xyz;
        float d = length(viewPos);
        // Cloud cover is translucent. Keep enough directional light underneath
        // for a figure to cast a distinct shadow, even under a dense cloud.
        float sun = d > csFar || cloudShade <= 0.0 ? 1.0 : mix(1.0, groundSunThrough(p + csSun * 2.0, csSun), cloudShade);
        // Unlit player parts still need the moving casters, excluding self.
        bool onPlayer = mask.r > 0.5;
        float actor = onPlayer ? pastSoldiers(p) : 1.0;
        float blocked = 1.0 - sun, normalY = 1.0;
        // Cloud cover darkens the whole scene. Only tint the direct light it
        // removes, since shaded walls already carry the bounce colour.
        bool coloured = any(notEqual(localBounceGain, vec3(1.0))) || any(notEqual(bounceShift, vec3(0.0)));
        if (actor < 0.99999 || (sun < 0.99999 && (naturalLight || coloured))) {
          // Use the same unfiltered depth as the neighbours for the slope.
          // The MSAA correction in dSurface can pick a different surface.
          vec3 n = mat3(csViewInv) * surfaceViewNormal(uv, depth, csProjInv);
          normalY = n.y;
          float facing = smoothstep(0.0, 0.1, dot(n, shadowDir));
          blocked = 0.0;
          if (facing > 0.0) {
            float visibility = cityVisibility(p, n);
            if (!onPlayer) visibility = min(visibility, pastActors(p));
            float exposed = facing * visibility;
            blocked = (1.0 - sun * actor) * exposed;
            sun *= mix(1.0, actor, exposed);
          }
        }
        if (naturalLight) {
          outputColor.rgb *= 1.0 - blocked * sunShare;
          return;
        }
        // The input still carries the MSAA coverage of the world. This pass
        // can't tell moss from concrete, so every surface takes the shade's hue.
        outputColor.rgb = paintShadow(inputColor.rgb, (1.0 - sun) * sunShare, blocked, shadowSky,
          shadowView(mat3(csViewInv) * viewPos), p.y, normalY, 0.0, inputColor.a, 0.0, 0.0);
        if (mask.g > 0.5 && sun < 1.0) {
          // Preserve the same diffuse fill on characters and props under
          // dense cloud. Cap it at the original paint so ink stays dark.
          vec3 bounce = min(inputColor.rgb, shadowSky * (0.015 * inputColor.a));
          outputColor.rgb += 0.75 * max(bounce - outputColor.rgb, 0.0);
        }
      }`, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        ...field.uniforms,
        csProjInv: new THREE.Uniform(new THREE.Matrix4()), csViewInv: new THREE.Uniform(new THREE.Matrix4()),
        shadowDir: new THREE.Uniform(shadowDir), csSun: new THREE.Uniform(new THREE.Vector3()),
        shadowSky: new THREE.Uniform(new THREE.Vector3()),
        ...SHADOW_UNIFORMS,
        csFar: new THREE.Uniform(8000), cloudShade: new THREE.Uniform(LIGHT_AND_SHADE.cloudShadowStrength),
        tCityNear: new THREE.Uniform(null), cityNearMatrix: new THREE.Uniform(new THREE.Matrix4()),
        cityNearOn: new THREE.Uniform(false), cityNearBias: new THREE.Uniform(0), cityNearNormalBias: new THREE.Uniform(0),
        tCityWide: new THREE.Uniform(null), cityWideMatrix: new THREE.Uniform(new THREE.Matrix4()),
        cityWideOn: new THREE.Uniform(false), cityWideBias: new THREE.Uniform(0), cityWideNormalBias: new THREE.Uniform(0),
        tActorMask: new THREE.Uniform(null),
      })),
    });
  }
  u(name: string) { return this.uniforms.get(name)!; }
  // The composer resolves the charcoal stencil alongside the world
  // depth. Its spare colour attachment lets us sample the same mask in GLSL.
  override setDepthTexture(depth: THREE.Texture | null) {
    const target = depth?.renderTarget;
    this.u('tActorMask').value = target?.stencilBuffer ? target.texture : null;
  }
  // Read the maps after the world pass, including the frame that creates
  // them. Keep a complete comparison sampler bound while a map is off.
  private bindCityMap(name: 'Near' | 'Wide', light?: THREE.DirectionalLight) {
    const shadow = light?.castShadow ? light.shadow : null;
    const depth = shadow?.map?.depthTexture;
    const ready = !!shadow && depth?.compareFunction != null;
    this.u('city' + name + 'On').value = ready;
    this.u('tCity' + name).value = ready ? depth : this.u('tPlayer').value;
    if (ready) {
      this.u('city' + name + 'Matrix').value.copy(shadow.matrix);
      this.u('city' + name + 'Bias').value = shadow.camera.reversedDepth ? -shadow.bias : shadow.bias;
      this.u('city' + name + 'NormalBias').value = shadow.normalBias;
    }
  }
  override update(r: THREE.WebGLRenderer) {
    const playerOn = this.u('playerOn').value;
    const mask = this.u('tActorMask').value?.renderTarget;
    if ((playerOn || this.surfaceMask) && mask) {
      const previous = r.getRenderTarget(), auto = r.autoClear;
      try {
        r.autoClear = false;
        r.setRenderTarget(mask);
        r.clearColor();
        for (const quad of this.masks) quad.render(r);
      } finally {
        r.setRenderTarget(previous);
        r.autoClear = auto;
      }
    }
    this.bindCityMap('Near', r.shadowMap.enabled && (playerOn || this.surfaceMask) ? this.cityNear : undefined);
    // The wide map also casts shadows into the air, even without an actor.
    this.bindCityMap('Wide', r.shadowMap.enabled ? this.cityWide : undefined);
    this.u('csProjInv').value.copy(this.cam.projectionMatrixInverse);
    this.u('csViewInv').value.copy(this.cam.matrixWorld);
    this.u('csFar').value = this.cam.far;
  }
  override dispose() {
    for (const quad of this.masks) {
      quad.material.dispose();
      quad.dispose();
    }
    super.dispose();
  }
}

const BALL_SAMPLES = 4, BALL_NEAR = 4, FADE_START = 22, DITHER_END = 80;
const HANDOFF_END = CLOUD_FADE_END + 3;

// The finer mesh starts exactly on the preceding mesh. Each new vertex knows
// which edge to interpolate, including its noise and lighting normal.
function ballGeometry(level: number, threshold: number) {
  const base = new THREE.IcosahedronGeometry(1, 0);
  const vertices: THREE.Vector3[] = [];
  let index: number[] = [];
  const pos = base.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i);
    const id = vertices.findIndex(p => p.equals(v));
    index.push(id < 0 ? vertices.push(v) - 1 : id);
  }
  base.dispose();
  const parents = new Map<number, [number, number]>();
  for (let l = 1; l <= level; l++) {
    const midpoints = new Map<number, number>(), next: number[] = [];
    const mid = (a: number, b: number) => {
      const key = Math.min(a, b) * 65536 + Math.max(a, b);
      const found = midpoints.get(key);
      if (found !== undefined) return found;
      const i = vertices.push(vertices[a].clone().add(vertices[b]).normalize()) - 1;
      if (l === level) parents.set(i, [a, b]);
      midpoints.set(key, i);
      return i;
    };
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i + 1], c = index[i + 2];
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    index = next;
  }
  const geo = new THREE.InstancedBufferGeometry();
  const position = new Float32Array(vertices.length * 3), edgeA = new Float32Array(vertices.length * 4), edgeB = new Float32Array(vertices.length * 4);
  vertices.forEach((v, i) => v.toArray(position, 3 * i));
  for (const [i, [a, b]] of parents) {
    vertices[a].toArray(edgeA, 4 * i);
    edgeA[4 * i + 3] = threshold;
    vertices[b].toArray(edgeB, 4 * i);
    // The finest mesh has 642 possible parents. Pack the two indices
    // alongside the directions for the displacement cache.
    edgeB[4 * i + 3] = a * 1024 + b;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('edgeA', new THREE.BufferAttribute(edgeA, 4));
  geo.setAttribute('edgeB', new THREE.BufferAttribute(edgeB, 4));
  geo.setIndex(index);
  return geo;
}

const BALL_LODS = [{ cap: 220000, px: 2.5 }, { cap: 110000, px: 8 }, { cap: 30000, px: 25 }, { cap: 6000, px: 85 }, { cap: 1024, px: 310 }];
const TOP_LOD = BALL_LODS.length - 1;

// Round long projected edges on both the low deck and floating banks.
// Finish blending the split in before the next noise level starts.
// A curved mesh has four times the triangles of its source. The dense
// deck can use a coarser source for the same smooth outline.
export const DECK_CURVE_SCALE = 0.42;
const FIRST_CURVE = 2, CURVE_OFFSET = BALL_LODS.length - FIRST_CURVE;
const PUFF_LODS = [...BALL_LODS, { cap: 4096, px: 48 }, ...BALL_LODS.slice(FIRST_CURVE + 1)];

// Conservative bounds for the silhouette, pencil and wet brush. Each
// tile includes every source pixel. The second pass includes all eight
// neighbours, giving even a pixel on the tile boundary a full tile of margin.
const EDGE_TILE = 8;
function edgeBounds(source: THREE.Texture, near?: THREE.Texture) {
  const expand = !near;
  const start = expand ? -1 : 0, end = expand ? 2 : EDGE_TILE;
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  const material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
    uniforms: { source: { value: source }, nearLayer: { value: near } },
    vertexShader: QUAD_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform highp sampler2D source, nearLayer;
      out vec4 bounds;
      void main() {
        ivec2 last = textureSize(source, 0) - 1;
        ivec2 base = ivec2(gl_FragCoord.xy) * ${expand ? 1 : EDGE_TILE};
        // Minima of (alpha, -alpha, distance, -distance).
        bounds = vec4(1., 0., 65504., 0.);
        for (int y = ${start}; y < ${end}; ++y)
          for (int x = ${start}; x < ${end}; ++x) {
            ivec2 at = clamp(base + ivec2(x, y), ivec2(0), last);
            vec4 tap = texelFetch(source, at, 0);
            // The second channel only distinguishes clear sky from some coverage.
            // Reserve -2 for a tile that may contain the dissolving foreground.
            // Empty sky has no front. A partially covered puff's premultiplied
            // distance is a conservative lower bound for the whole brush.
            bounds = min(bounds, ${expand ? 'tap' : 'vec4(tap.a, texelFetch(nearLayer, at, 0).y > 0.0 ? -2.0 : -tap.a, tap.a > 0.0 ? tap.x : 65504.0, -tap.x)'});
          }
      }`,
  });
  return { target, material };
}

/**
 * The nearest edge of a near bank, for every pixel: the WebGL side of
 * gpu/nearField.ts. Mark where each bank nearer than RIM_DISTANCE covers
 * half a pixel, at half resolution, then flood the nearest such point
 * outward (jump flooding). The rim pass reads exactly where and how far the
 * nearest edge is, and that changes smoothly as the camera moves. Each cell
 * holds the point in full-resolution pixels, or -1.
 *
 * The composite has no texture unit to spare. So a last pass joins the
 * answer to the near layer at full resolution: the near layer's distance and
 * share stay in rg, and ba hold the nearest edge point less this pixel's
 * centre, or NO_NEAR_EDGE. Everything reading tCloudNear reads this.
 */
const NO_NEAR_EDGE = 6e4;
class NearFieldGL {
  private readonly targets = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.FloatType, format: THREE.RGFormat, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  }));
  private readonly edges: THREE.RawShaderMaterial;
  private readonly flood: THREE.RawShaderMaterial;
  private readonly joined = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly join: THREE.RawShaderMaterial;
  readonly texture = this.joined.texture;

  constructor(dist: THREE.Texture, near: THREE.Texture) {
    const base = { glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: QUAD_VERT };
    this.edges = new THREE.RawShaderMaterial({
      ...base,
      uniforms: { tDist: { value: dist } },
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform highp sampler2D tDist;
        out vec4 seed;
        // Coverage and distance at a full-resolution pixel.
        vec2 tapAt(ivec2 p) {
          vec4 d = texelFetch(tDist, clamp(p, ivec2(0), textureSize(tDist, 0) - 1), 0);
          return vec2(d.a, d.a > 0.001 ? d.x / max(d.a, 0.001) : 1e9);
        }
        // How much of a pixel the bank at this distance covers. A pixel split
        // between it and something farther carries their mean distance, so
        // this falls smoothly across the edge as the edge slides.
        float share(vec2 t, float front) { return t.x * (1.0 - smoothstep(1.15 * front, 1.5 * front, t.y)); }
        // One Newton step from the cell's centre to where the nearest bank
        // covers half a pixel. The cell is on the edge if that lies within it.
        void main() {
          ivec2 p = ivec2(gl_FragCoord.xy) * 2;
          vec2 taps[16];
          float front = 1e9;
          for (int k = 0; k < 16; k++) {
            taps[k] = tapAt(p + ivec2(k % 4, k / 4) - 1);
            if (taps[k].x > 0.5) front = min(front, taps[k].y);
          }
          seed = vec4(-1.0);
          if (front >= ${RIM_DISTANCE.toFixed(1)}) return;
          float w[16];
          for (int k = 0; k < 16; k++) w[k] = share(taps[k], front);
          float mid = 0.25 * (w[5] + w[6] + w[9] + w[10]);
          vec2 slope = vec2(w[7] + w[11] - w[4] - w[8], w[13] + w[14] - w[1] - w[2]) / 6.0;
          float g = dot(slope, slope);
          if (g <= 0.003) return;
          vec2 step = slope * (0.5 - mid) / g;
          if (all(lessThanEqual(abs(step), vec2(1.0)))) seed.xy = vec2(p) + 1.0 + step;
        }`,
    });
    this.flood = new THREE.RawShaderMaterial({
      ...base,
      uniforms: { tSeed: { value: null }, jump: { value: 1 } },
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform highp sampler2D tSeed;
        uniform int jump;
        out vec4 best;
        // Look one step away in eight directions and keep the nearest edge
        // any of them knows. The step halves from pass to pass.
        void main() {
          ivec2 cell = ivec2(gl_FragCoord.xy), size = textureSize(tSeed, 0);
          vec2 here = vec2(cell) * 2.0 + 1.0;
          best = vec4(-1.0);
          float closest = 1e30;
          for (int k = 0; k < 9; k++) {
            ivec2 q = cell + (ivec2(k % 3, k / 3) - 1) * jump;
            if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
            vec2 seed = texelFetch(tSeed, q, 0).xy;
            vec2 d = here - seed;
            if (seed.x >= 0.0 && dot(d, d) < closest) { closest = dot(d, d); best.xy = seed; }
          }
        }`,
    });
    this.join = new THREE.RawShaderMaterial({
      ...base,
      uniforms: { tSeed: { value: this.targets[0].texture }, tNear: { value: near } },
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform highp sampler2D tSeed, tNear;
        out vec4 joined;
        void main() {
          ivec2 size = textureSize(tSeed, 0);
          vec2 here = gl_FragCoord.xy;
          // Check the four cells around this pixel, so the answer does not
          // step from one cell to the next.
          ivec2 base = ivec2(floor(here * 0.5 - 0.5));
          vec2 best = vec2(${NO_NEAR_EDGE.toFixed(1)});
          float closest = 1e30;
          for (int k = 0; k < 4; k++) {
            vec2 seed = texelFetch(tSeed, clamp(base + ivec2(k % 2, k / 2), ivec2(0), size - 1), 0).xy;
            vec2 d = seed - here;
            if (seed.x >= 0.0 && dot(d, d) < closest) { closest = dot(d, d); best = d; }
          }
          joined = vec4(texelFetch(tNear, ivec2(here), 0).rg, best);
        }`,
    });
  }

  render(r: THREE.WebGLRenderer, quad: THREE.Mesh, scene: THREE.Scene, camera: THREE.Camera, width: number, height: number) {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    const [a, b] = this.targets;
    for (const t of this.targets) if (t.width !== w || t.height !== h) t.setSize(w, h);
    quad.material = this.edges;
    r.setRenderTarget(a);
    r.render(scene, camera);
    // Halve the step from half the larger side down to one. An even number
    // of passes leaves the answer back in the first target.
    const steps: number[] = [];
    for (let s = 2 ** Math.ceil(Math.log2(Math.max(w, h))) / 2; s >= 1; s /= 2) steps.push(s);
    if (steps.length % 2) steps.push(1);
    quad.material = this.flood;
    steps.forEach((s, i) => {
      const [src, dst] = i % 2 ? [b, a] : [a, b];
      this.flood.uniforms.tSeed.value = src.texture;
      this.flood.uniforms.jump.value = s;
      r.setRenderTarget(dst);
      r.render(scene, camera);
    });
    if (this.joined.width !== width || this.joined.height !== height) this.joined.setSize(width, height);
    quad.material = this.join;
    r.setRenderTarget(this.joined);
    r.render(scene, camera);
  }
}

// Displacement retained at the silhouette, from broad rolls to fine noise.
const ORIGINAL_RIM = new THREE.Vector2(1, 1);
const DEFAULT_RIM = new THREE.Vector2(0.51, 0.04);
const SMOOTH_RIM = new THREE.Vector2(0.26, 0.04);

export interface VolumeRenderer {
  /** Signed premultiplied radiance and shade adjustments, independent of coverage. */
  readonly colourShift: THREE.Texture;
  /** Premultiplied radiance, depth / width / shade / opacity, and near depth / opacity. */
  render(renderer: THREE.WebGLRenderer, width: number, height: number): THREE.WebGLRenderTarget;
  dispose(): void;
}

/** The clouds themselves, laid over the finished picture with the haze. */
export class CloudsEffect extends Effect {
  private volume?: VolumeRenderer;

  // EffectPass calls update just before every composite, including direct
  // draws after edits that did not go through the full scene renderer.
  override update() {
    if (!this.volume) return;
    const sharedAir = optimized('sharedAir');
    const h = this.haze.uniforms;
    const ramps = this.u('paintRamps').value as THREE.Vector3;
    // Specialize the shape of the profile, never the actual colours or
    // distances. Ground haze fades with altitude, so leave it dynamic.
    const sixStops = optimized('linearHaze') && h.singlePalette.value && this.u('paintOn').value === 0
      && ramps.x === 0 && ramps.y === 0 && h.hazeCount.value === 6 && h.hazeBlend.value === 0
      && h.hazeAwayCount.value < 0 && !h.hazeHasBlur.value && h.hazeHeightRate.value === 0
      && h.upperHaze.value.y === 0;
    let changed = false;
    const define = (name: string, on: boolean) => {
      if (on === this.defines.has(name)) return;
      changed = true;
      if (on) this.defines.set(name, '1');
      else this.defines.delete(name);
    };
    define('SHARED_AIR', sharedAir);
    define('SIX_STOP_HAZE', sixStops);
    define('SKY_RAYS', optimized('skyRays') && this.uniforms.has('tRaySky'));
    define('AIR_VOLUME', optimized('airVolume') && this.uniforms.has('tAirVolume') && this.uniforms.get('skyHazeMix')!.value === 1);
    define('MERGE_CLOUD_AIR', optimized('mergeCloudAir'));
    if (!changed) return;
    this.setChanged();
  }

  /** An alternate source for the cloud layers. Keep the same world mask,
   * atmosphere, distant skyline and transparent-object depth bindings. */
  setVolume(volume: VolumeRenderer, analyticMist = false) {
    this.volume = volume;
    this.defines.set('CLOUD_VOLUME', '1');
    if (analyticMist) this.defines.set('ANALYTIC_MIST', '1');
    else this.defines.delete('ANALYTIC_MIST');
    this.defines.set('SKIP_PIGMENT', '1');
    this.defines.set('SKIP_INK', '1');
    this.setChanged();
  }

  readonly haze = new DistanceHaze();
  readonly skyline: Skyline | null;
  /** The balls' picture as the composite reads it (colour with how much cloud, and the distances). */
  private readonly out = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 3, depthBuffer: false });
  private readonly edgeTiles = edgeBounds(this.out.textures[1], this.out.textures[2]);
  private readonly edgeLimits = edgeBounds(this.edgeTiles.target.texture);
  private readonly edgePasses = [this.edgeTiles, this.edgeLimits];
  private readonly nearField = new NearFieldGL(this.out.textures[1], this.out.textures[2]);
  /** The uniforms the balls share with the field (and so with the clouds' shadows on the world). */
  private readonly shared: Record<string, THREE.IUniform>;
  /** The size and lighting of the clouds' picture. */
  private readonly common: Record<string, THREE.IUniform>;
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private inCloud = 0;
  private frame = 0;
  readonly brushes: Promise<void>;
  private size = new THREE.Vector2(1, 1);
  /** The light the clouds are lit by (main.ts sets it from takram's sun and sky light each frame). */
  readonly light: CloudLight = { sun: new THREE.Color(1, 1, 1), top: new THREE.Color(0.3, 0.35, 0.45), bottom: new THREE.Color(0.2, 0.2, 0.22), horizon: new THREE.Color(0.5, 0.55, 0.65) };
  /**
   * The Ghibli look (the Ghibli Cloud blend's shading, on these volumes): its toon ramp, its blue gradient (the
   * bottoms) and its white one (the lit tops), as scene values that come out of the tone curve as its colours
   * (takram.ts works them out each frame).
   */
  readonly toon = { ramp: [0, 1, 2, 3].map(() => new THREE.Color()), blue: new THREE.Color(), white: new THREE.Color() };
  /** The buildings' shadows fall on the clouds too (the sun's shadow map), when there is one. */
  shadowLight: THREE.DirectionalLight | null = null;
  set lightSoftness(value: number) { this.ballMat.uniforms.lightSoftness.value = value; }
  private ballRT: THREE.WebGLRenderTarget | null = null;
  private readonly ballScene = new THREE.Scene();
  private readonly ballMat: THREE.RawShaderMaterial;
  readonly noise: PuffNoise;
  private readonly ballDepth: THREE.RawShaderMaterial;
  // Keep the fly-through separate so even a nearly invisible puff leaves
  // the multisample coverage of the bank behind it intact.
  private readonly fadeScene = new THREE.Scene();
  private readonly fadeMat: THREE.RawShaderMaterial;
  private readonly fadeRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2 });
  readonly fadeCounts = PUFF_LODS.map(() => 0);
  private readonly ballFixMat: THREE.RawShaderMaterial;
  private readonly ballLods: { geo: THREE.InstancedBufferGeometry; ids: THREE.InstancedBufferAttribute; mesh: THREE.Mesh }[] = [];
  private ballSeen = new Uint32Array(1);
  private bankPlanes: Uint8Array;
  private readonly ballProj = new THREE.Matrix4();
  /**
   * The clouds painted in brush strokes (`strokes`: the broadest brush's width in pixels, for a picture 800 high; 0,
   * none), Meier's way ("Painterly Rendering for Animation", 1996): the balls are the particles, each a brush stroke
   * laid on the screen where it is, as big as the ball is there (up to the brush), in the one colour the balls'
   * picture has there, turned to run round the cloud's form, with a brush's shape and its paint's thickness
   * (brushstroke.ts). Fixed to the balls, they move with the cloud, not with the screen. They're laid one over
   * another with no order to it (each has a weight of its own, and where they overlap the picture is their weighted
   * mean). Only colour breaks accept paint, bounded by the colour directly underneath.
   * Balls only a few pixels across get none: far clouds are left as the balls draw them. `strokeSoft` (0-1): how far
   * the strokes' edges melt.
   */
  strokes = 5;
  strokeSoft = 0.3;
  /** Master gain for edge paint. Keep the individual brush settings when muted. */
  set textureStrength(amount: number) { this.u('textureStrength').value = THREE.MathUtils.clamp(amount, 0, 2); }
  /** Scale the marks along a colour break independently of the width of the break. */
  set textureScale(size: number) { this.u('textureScale').value = THREE.MathUtils.clamp(size, 0.25, 4); }
  // The final paint filter compares the finished folds with the unbrushed
  // colours from the same frame, before any light or shade was pulled across.
  readonly basePigment = new THREE.Uniform<THREE.Texture | null>(null);
  readonly foldWash = new THREE.Uniform(0);
  private bleedWidth = 0;
  readonly foldRadius = new THREE.Uniform(new THREE.Vector2());
  /** Watercolour brush scale and softness, and how much each varies across a bank. */
  setEdgeTexture(size: number, blur: number, sizeJitter: number, blurJitter: number) {
    this.u('edgeBrush').value.set(THREE.MathUtils.clamp(size, 0.25, 4), THREE.MathUtils.clamp(blur, 0, 1),
      THREE.MathUtils.clamp(sizeJitter, 0, 1), THREE.MathUtils.clamp(blurJitter, 0, 1));
  }
  /** The silhouette and the colour breaks inside a cloud accept paint independently. */
  setWatercolour(edge: number, bleed: number, folds: number, variation = 1, widthJitter = 0) {
    this.u('edgeWash').value.x = THREE.MathUtils.clamp(edge, 0, 1);
    this.u('edgeWash').value.z = THREE.MathUtils.clamp(widthJitter, 0, 1);
    this.bleedWidth = THREE.MathUtils.clamp(bleed, 0, 1);
    this.foldWash.value = THREE.MathUtils.clamp(folds, 0, 1);
    this.u('washVariation').value = THREE.MathUtils.clamp(variation, 0, 1);
  }
  /** The shadow in so many flat tones (0: smooth). */
  set bands(n: number) { this.ballMat.uniforms.bands.value = Math.round(Math.max(n, 0)); }
  set dryLight(amount: number) { this.ballMat.uniforms.dryLight.value = THREE.MathUtils.clamp(amount, 0, 1); }
  set colourStrokeOpacity(amount: number) { this.u('colourStrokeOpacity').value = THREE.MathUtils.clamp(amount, 0, 1); }
  set specular(amount: number) { this.u('cloudSpecular').value = THREE.MathUtils.clamp(amount, 0, 1); }
  /**
   * The clouds' four colours chosen outright, as they come out on the screen (deepest shadow, shadow, half-tone,
   * light: the ramp's stops), in place of the palette's for the hour (takram.ts solves each through the tone curve).
   */
  customColours = false;
  readonly custom = [0x96a4cc, 0xb2c0e3, 0xd6def1, 0xfffbee].map((c) => new THREE.Color(c));
  readonly awayColours = AWAY_KEYS.map(() => new THREE.Color());
  readonly awayRamp = AWAY_KEYS.map(() => new THREE.Color());
  readonly oppositeSky = new THREE.Color();
  readonly bandPalette = new CloudBandPalette();

  setCloudLighting(look: Look & DirectionalGradients) {
    const unified = this.haze.uniforms.singlePalette.value;
    if (unified) look = { ...look, awayGradients: {} };
    this.bandPalette.set(look);
    // Keep the two editable palettes out of the puff shader for ordinary
    // styles. Moving a stop or turning the camera only changes uniforms.
    const gradients = !!usesGradient(look);
    this.u('colourWidth').value = gradients ? 1 : PRESET_TRANSITION_WIDTH;
    this.colourStrokeOpacity = look.cloudColourStrokes ? look.cloudColourOpacity : 0;
    if (gradients !== ('CUSTOM_BANDS' in this.ballMat.defines)) {
      for (const material of [this.ballMat, this.fadeMat]) {
        if (gradients) material.defines.CUSTOM_BANDS = 1;
        else delete material.defines.CUSTOM_BANDS;
        material.needsUpdate = true;
      }
    }
    this.customColours = true;
    [look.cloudColDeep, look.cloudColShade, look.cloudColMid, look.cloudColLit].forEach((c, i) => this.custom[i].set(c));
    if (!unified) AWAY_KEYS.forEach((key, i) => this.awayColours[i].set(look[key]));
    this.u('directionalClouds').value = unified ? 0 : look.directionalClouds;
    this.u('cloudHalfToneWidth').value = unified ? 0 : look.cloudHalfToneWidth;
    this.u('cloudHighlightSoftness').value = look.cloudHighlightSoftness;
    this.u('cloudAwaySoftness').value = unified ? 0 : look.cloudAwaySoftness;
    this.u('cloudSkylight').value = unified ? 0 : look.cloudSkylight;
    this.ballMat.uniforms.cloudShadowSoftness.value = look.cloudShadowSoftness;
    // The volume has its own internal extinction before the aerial fade.
    this.u('distantCloudContrast').value = this.volume ? Math.sqrt(look.distantCloudContrast) : look.distantCloudContrast;
    this.u('cloudFadeDistance').value = look.cloudFadeDistance;
  }

  /** How far the palette's two shadow tones are lifted toward its half-tone (0: as painted; 1: no darker than the half-tone). */
  shadowLift = 0.4;
  private readonly painted = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  /** The strokes summed: colour by weight and the weights; and how much paint. */
  private readonly strokeRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
  private readonly strokeScene = new THREE.Scene();
  private readonly strokeMat: THREE.RawShaderMaterial;
  private readonly strokeFixMat: THREE.RawShaderMaterial;
  private readonly strokeGeos: THREE.InstancedBufferGeometry[] = [];
  /** Instance counts for the ordinary meshes, then the curved meshes. */
  ballCounts = PUFF_LODS.map(() => 0);

  constructor(private cam: THREE.PerspectiveCamera, readonly field: CloudField, private sunDir: THREE.Vector3,
              cityShadows = cityShadowUniforms()) {
    super('SoarCloudsEffect', COMPOSITE_GLSL, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        ...cityShadows,
        resolveKnee: new THREE.Uniform(0.25), tClouds: new THREE.Uniform(null), tCloudDist: new THREE.Uniform(null), tCloudNear: new THREE.Uniform(null),
        nearPuffs: new THREE.Uniform(false), cloudSize: new THREE.Uniform(new THREE.Vector2(1, 1)),
        ccProjInv: new THREE.Uniform(new THREE.Matrix4()), ccViewInv: new THREE.Uniform(new THREE.Matrix4()),
        tSea: new THREE.Uniform(field.sea), seaOn: new THREE.Uniform(!!field.sea), cloudSpecular: new THREE.Uniform(0),
        seaSteps: new THREE.Uniform(12), hazeSamples: new THREE.Uniform(6),
        skyBrushwork: BRUSHWORK,
        textureStrength: new THREE.Uniform(1), textureScale: new THREE.Uniform(1), puffBlend: new THREE.Uniform(0.85),
        edgeWash: new THREE.Uniform(new THREE.Vector3()), tFringe: new THREE.Uniform(null),
        edgeBrush: new THREE.Uniform(new THREE.Vector4(1, 0, 0, 0)), washVariation: new THREE.Uniform(1),
        tDabs: SHADOW_UNIFORMS.tDabs,
        cloudHazeLayer: new THREE.Uniform(new THREE.Vector4(0, 0, 1, 0)), cloudHazeTint: new THREE.Uniform(new THREE.Vector4(0, 0, 0, 0)),
        awayHazeLayer: new THREE.Uniform(new THREE.Vector4(0, 0, 1, 0)), awayHazeRange: new THREE.Uniform(new THREE.Vector2()),
        awayHazeTint: new THREE.Uniform(new THREE.Vector4()), awayHazeLight: new THREE.Uniform(new THREE.Vector2(1, -1)),
        cloudHazePlayer: new THREE.Uniform(new THREE.Vector3()), cloudHazeRange: new THREE.Uniform(new THREE.Vector2()),
        hazeFill: new THREE.Uniform(new THREE.Vector3(1, 1, 1)), hazeBeam: new THREE.Uniform(new THREE.Vector3()),
        hazeBelow: new THREE.Uniform(new THREE.Vector3(1, 1, 1)),
        hazeDaylight: new THREE.Uniform(1), hazeShadowStrength: new THREE.Uniform(0), hazeHighlightFade: new THREE.Uniform(0),
        skyHazeMix: new THREE.Uniform(LIGHT_AND_SHADE.skyHazeMix),
        tPuff: field.uniforms.tPuff, puffMin: field.uniforms.puffMin, puffMax: field.uniforms.puffMax,
        densityScale: field.uniforms.densityScale,
        hazeColour: new THREE.Uniform(new THREE.Color()), hazeBeta: new THREE.Uniform(4e-5), shadowHaze: new THREE.Uniform(1), hazeFar: new THREE.Uniform(7000),
        sunWorld: new THREE.Uniform(new THREE.Vector3(0, 1, 0)), inCloud: new THREE.Uniform(0),
        fogInReach: new THREE.Uniform(false),
        softEdge: new THREE.Uniform(0), olWidth: new THREE.Uniform(0), olByDist: new THREE.Uniform(0.7), olDark: new THREE.Uniform(0.35), olGrain: new THREE.Uniform(0.5), olRatio: new THREE.Uniform(1), tOlBrush: new THREE.Uniform(null),
      })),
    });
    this.uniforms.set('nearDetailRange', this.nearDetailRange);
    this.uniforms.set('tEdgeBounds', new THREE.Uniform(this.edgeLimits.target.texture));
    this.skyline = field.sea ? new Skyline(this.u('sunWorld'), field.uniforms.tDetail) : null;
    this.uniforms.set('tSkyline', new THREE.Uniform(this.skyline?.target.texture ?? null));
    this.uniforms.set('skylineTone', new THREE.Uniform(new THREE.Color()));
    for (const key of ['distantSunlight', 'directionalBuildings', 'buildingAwaySunlight', 'buildingAwayLit'] as const)
      this.uniforms.set(key, SHADOW_UNIFORMS[key]);
    this.uniforms.set('toonRamp', new THREE.Uniform(this.toon.ramp));
    // The mesh and volume share the artist's reflected-light controls.
    this.uniforms.set('cloudBounce', new THREE.Uniform(0));
    this.uniforms.set('bounceTexture', new THREE.Uniform(0));
    this.uniforms.set('bounceColour', new THREE.Uniform(new THREE.Color(1, 0.9, 0.8)));
    for (const [name, uniform] of Object.entries(this.bandPalette.uniforms)) this.uniforms.set(name, uniform);
    this.uniforms.set('awayRamp', new THREE.Uniform(this.awayRamp));
    this.uniforms.set('directionalClouds', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.directionalClouds));
    this.uniforms.set('cloudHalfToneWidth', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.cloudHalfToneWidth));
    this.uniforms.set('cloudHighlightSoftness', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.cloudHighlightSoftness));
    this.uniforms.set('cloudAwaySoftness', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.cloudAwaySoftness));
    this.uniforms.set('cloudSkylight', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.cloudSkylight));
    this.uniforms.set('distantCloudContrast', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.distantCloudContrast));
    this.uniforms.set('cloudFadeDistance', new THREE.Uniform(CLOUD_LIGHT_DEFAULTS.cloudFadeDistance));
    this.uniforms.set('foldWash', this.foldWash);
    this.uniforms.set('foldRadius', this.foldRadius);
    this.uniforms.set('colourStrokeOpacity', new THREE.Uniform(0));
    this.uniforms.set('tBasePigment', this.basePigment);
    this.uniforms.set('colourWidth', new THREE.Uniform(PRESET_TRANSITION_WIDTH));
    this.uniforms.set('hazeSun', this.u('sunWorld'));
    for (const [name, uniform] of Object.entries(this.haze.uniforms)) this.uniforms.set(name, uniform);
    for (const t of this.out.textures) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    const uniforms: Record<string, THREE.IUniform> = {
      ...field.uniforms,
      camPos: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() },
      sunColour: { value: this.light.sun }, skyColour: { value: this.light.top }, groundColour: { value: this.light.bottom },
      fogFar: { value: 7000 }, frame: { value: 0 }, forward: { value: 0.6 }, stepScale: { value: 1 },
      tShadow: { value: null }, shadowMatrix: { value: new THREE.Matrix4() },
    };
    this.shared = uniforms;
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const cardUniforms: Record<string, THREE.IUniform> = {
      cloudSize: { value: new THREE.Vector2(1, 1) }, daylight: { value: 1 }, cardShade: { value: 1 },
    };
    this.common = cardUniforms;
    // The balls: five finenesses of one, each instanced from its own list (filled each frame with what's in sight).
    // Share the vertex shader and coverage test. Compile lighting out of
    // the depth draw so it doesn't carry unused texture bindings or varyings.
    const ballShader = {
      glslVersion: THREE.GLSL3, vertexShader: BALL_VERT, fragmentShader: BALL_FRAG, alphaToCoverage: true,
    } as const;
    this.ballMat = new THREE.RawShaderMaterial({
      ...ballShader,
      uniforms: {
        ...cityShadows,
        ...this.bandPalette.uniforms,
        viewProj: { value: new THREE.Matrix4() }, focal: { value: 1000 }, detailScale: this.detailScale, nearDetailRange: this.nearDetailRange,
        shadowFar: { value: 1000 }, tDetail: uniforms.tDetail, tPuff: uniforms.tPuff, puffMin: uniforms.puffMin, puffMax: uniforms.puffMax,
        camPos: uniforms.camPos, sunDir: uniforms.sunDir, cloudSize: cardUniforms.cloudSize,
        meshHeight: { value: 1 }, rimGain: { value: DEFAULT_RIM.clone() },
        daylight: cardUniforms.daylight, cardShade: cardUniforms.cardShade,
        shadowBias: { value: -0.0008 }, shadowStrength: { value: 1 }, lightSoftness: { value: 0 }, dryLight: { value: 0 },
        cloudSpecular: this.u('cloudSpecular'), textureStrength: this.u('textureStrength'), textureScale: this.u('textureScale'),
        tDabs: this.u('tDabs'), edgeBrush: this.u('edgeBrush'), edgeWash: this.u('edgeWash'),
        foldWash: this.foldWash, washVariation: this.u('washVariation'),
        singlePalette: this.haze.uniforms.singlePalette,
        tShadow: uniforms.tShadow, shadowMatrix: uniforms.shadowMatrix, toonRamp: this.u('toonRamp'), awayRamp: this.u('awayRamp'),
        directionalClouds: this.u('directionalClouds'), cloudHalfToneWidth: this.u('cloudHalfToneWidth'),
        cloudHighlightSoftness: this.u('cloudHighlightSoftness'), cloudAwaySoftness: this.u('cloudAwaySoftness'),
        cloudSkylight: this.u('cloudSkylight'), oppositeSky: { value: this.oppositeSky },
        cloudShadowSoftness: { value: CLOUD_LIGHT_DEFAULTS.cloudShadowSoftness },
        tBrush: { value: null }, brushShadow: { value: 0 }, cloudAO: { value: 0 }, brushSoft: { value: 1 }, edgeSoft: { value: 0.5 }, litNoise: { value: 0.15 }, puffBlend: this.u('puffBlend'), billows: { value: 1 }, bands: { value: 0 },
        cloudBounce: this.u('cloudBounce'), bounceTexture: this.u('bounceTexture'), bounceColour: this.u('bounceColour'),
      },
    });
    this.brushes = this.loadBrushes();
    const boundary = { tCur: this.basePigment, tCurDist: { value: null }, brushShadow: this.ballMat.uniforms.brushShadow,
      colourWidth: this.u('colourWidth') };
    this.ballFixMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: BALL_FIX_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        ...boundary, tDrag: { value: null }, nearPuffs: this.u('nearPuffs'),
        tFade: { value: this.fadeRT.textures[0] }, tFadeDist: { value: this.fadeRT.textures[1] },
        foldWash: this.foldWash, foldRadius: this.foldRadius, puffBlend: this.u('puffBlend'),
        nearDetailRange: this.nearDetailRange,
      },
    });
    this.out.textures[2].format = THREE.RGFormat;
    for (const t of [...this.painted.textures, ...this.strokeRT.textures]) { t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    this.strokeFixMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: STROKE_FIX_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tSum: { value: null }, tPaint: { value: null }, tUnder: { value: null },
        ...boundary, textureStrength: this.u('textureStrength'),
        soften: { value: new THREE.Vector2() }, norm: { value: 1 },
      },
    });
    const strokes = brushStrokes();
    const pigment = cloudPaint(strokes);
    const wash = new THREE.Data3DTexture(pigment.data, pigment.size, pigment.size, pigment.size);
    wash.format = THREE.RedFormat;
    wash.wrapS = wash.wrapT = wash.wrapR = THREE.RepeatWrapping;
    wash.minFilter = THREE.LinearMipmapLinearFilter;
    wash.magFilter = THREE.LinearFilter;
    wash.generateMipmaps = true;
    wash.needsUpdate = true;
    this.ballMat.uniforms.tWash = { value: wash };
    this.ballMat.uniforms.tField = { value: brushTexture() };
    this.ballMat.uniforms.brushwork = BRUSHWORK;
    const tStroke = new THREE.DataTexture(strokes.data, strokes.size, strokes.size, THREE.RGBAFormat);
    tStroke.minFilter = THREE.LinearMipmapLinearFilter; tStroke.magFilter = THREE.LinearFilter; tStroke.generateMipmaps = true;
    tStroke.needsUpdate = true;
    this.strokeMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: STROKE_VERT, fragmentShader: STROKE_FRAG,
      // (Summed: no depth, no order.)
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
      uniforms: {
        viewProj: this.ballMat.uniforms.viewProj, focal: { value: 1000 }, camPos: uniforms.camPos, sunDir: uniforms.sunDir,
        camRight: { value: new THREE.Vector3(1, 0, 0) }, camUp: { value: new THREE.Vector3(0, 1, 0) }, cloudSize: cardUniforms.cloudSize,
        tRef: { value: null }, tRefDist: { value: null }, tStroke: { value: tStroke },
        brush: { value: 8 }, norm: { value: 1 },
      },
    });
    // (A few strokes to a ball: one always, the rest only when it's big on the screen.)
    const corners: number[] = [], cornerIndex: number[] = [];
    for (let k = 0; k < STROKES_A_BALL; k++) {
      corners.push(-1, -1, k, 1, -1, k, 1, 1, k, -1, 1, k);
      cornerIndex.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
    const data = field.balls.data;
    const balls = new THREE.DataTexture(data, BALLS_PER_ROW * 4, data.length / (BALL_STRIDE * BALLS_PER_ROW), THREE.RGBAFormat, THREE.FloatType);
    balls.needsUpdate = true;
    this.ballMat.uniforms.tBalls = this.strokeMat.uniforms.tBalls = { value: balls };
    this.ballDepth = new THREE.RawShaderMaterial({
      ...ballShader, colorWrite: false, defines: { DEPTH_ONLY: 1 },
      uniforms: this.ballMat.uniforms,
    });
    this.fadeMat = new THREE.RawShaderMaterial({
      ...ballShader, alphaToCoverage: false, defines: { FLY_THROUGH: 1, SKIP_PIGMENT: 1 },
      uniforms: this.ballMat.uniforms,
    });
    let curved: ReturnType<typeof curvedPuffGeometry> | undefined;
    for (const [level, lod] of PUFF_LODS.entries()) {
      if (level > TOP_LOD) curved = curvedPuffGeometry(this.ballLods[level - CURVE_OFFSET].geo, lod.px, curved?.weights);
      const geo = curved?.geo ?? ballGeometry(level, lod.px);
      const ids = new THREE.InstancedBufferAttribute(new Uint32Array(lod.cap), 1).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('iBall', ids);
      geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, this.ballMat);
      mesh.frustumCulled = false;
      // Fill depth for the larger puffs before lighting any of them.
      // The cached displacement makes this worthwhile even on the
      // 80-triangle mesh. Leave the smallest silhouettes to a single draw.
      if (lod.px >= 8) {
        const depth = new THREE.Mesh(geo, this.ballDepth);
        depth.frustumCulled = false;
        depth.renderOrder = -PUFF_LODS.length - level;
        mesh.add(depth);
      }
      mesh.renderOrder = -level;
      this.ballScene.add(mesh);
      const fade = new THREE.Mesh(geo, this.fadeMat);
      fade.frustumCulled = false;
      this.fadeScene.add(fade);
      this.ballLods.push({ geo, ids, mesh });
      // (The same balls again, as strokes.)
      const sg = new THREE.InstancedBufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(corners), 3));
      sg.setIndex(cornerIndex);
      sg.setAttribute('iBall', ids);
      sg.instanceCount = 0;
      const sm = new THREE.Mesh(sg, this.strokeMat);
      sm.frustumCulled = false;
      this.strokeScene.add(sm);
      this.strokeGeos.push(sg);
    }
    this.noise = new PuffNoise(this.ballLods, balls, field.balls.radius.length, BALLS_PER_ROW, field.detail, () => this.restart());
    this.ballMat.uniforms.tDirections = { value: this.noise.directions };
    this.ballMat.uniforms.tNoise = this.noise.texture;
    this.ballSeen = new Uint32Array(field.balls.start.length);
    this.bankPlanes = new Uint8Array(field.balls.start.length * 7);
  }

  /**
   * Set the brush strength and softness at colour boundaries, ambient
   * occlusion between billows and reflected light on their lower curves.
   * `bounceTexture` controls how much of the brush pattern reaches that reflected light.
   */
  paint(shadow: number, occlusion = 0, soft = 1, bounce = 0, bounceTexture = 0) {
    this.u('cloudBounce').value = Math.max(bounce, 0);
    this.u('bounceTexture').value = THREE.MathUtils.clamp(bounceTexture, 0, 1);
    this.ballMat.uniforms.brushSoft.value = Math.min(Math.max(soft, 0), 2);
    this.ballMat.uniforms.brushShadow.value = Math.max(shadow, 0);
    this.ballMat.uniforms.cloudAO.value = Math.max(occlusion, 0);
  }

  /**
   * The clouds outlined, as monet outlines her: a line drawn round each heap where it meets the sky (or what's behind
   * it) and along the edge of a nearer heap over a farther, \`width\` page pixels (0: none), the cloud's own colour there
   * darkened by \`darken\` (0-1), broken by the paper's grain by \`grain\` (0-1; sploot's charcoal grain), its width
   * wandering a little as a hand's does; \`byDistance\` (0-1), how much thinner it's drawn on a cloud further off (and
   * thicker on a near one: 1500 m is as set). \`ratio\`: device pixels to a page pixel.
   */
  outline(width: number, darken: number, grain: number, ratio: number, byDistance = 0.7) {
    this.uniforms.get('olWidth')!.value = Math.max(width, 0);
    this.uniforms.get('olByDist')!.value = Math.min(Math.max(byDistance, 0), 1);
    this.uniforms.get('olDark')!.value = Math.min(Math.max(darken, 0), 1);
    this.uniforms.get('olGrain')!.value = Math.min(Math.max(grain, 0), 1);
    this.uniforms.get('olRatio')!.value = ratio;
  }

  /**
   * Draw the clouds at the screen's own resolution rather than the page's (on a sharp screen, twice as fine each way:
   * no blocky edges against the sky, at the cost of up to four times the clouds' work).
   */
  sharp = false;
  /** Keep mesh detail at the chosen resolution while adaptive rendering resizes the buffers. */
  meshPixelRatio?: number;

  targets(pageWidth: number, pageHeight: number, width: number, height: number, pixelRatio: number) {
    return frameTargets(pageWidth, pageHeight, width, height, this.meshPixelRatio ?? pixelRatio, this.sharp);
  }

  // Change mesh selection and the subdivision blend together. Colour,
  // depth, brush widths and all render targets stay at their normal size.
  private readonly detailScale = new THREE.Uniform(1);
  private readonly nearDetailRange = new THREE.Uniform(new THREE.Vector2());
  setQuality(q: Quality, nearCloudRange = 0) {
    const scale = q.cloudMesh ? 1 : 0.5;
    const nearby = nearCloudRange > 0;
    const range = this.nearDetailRange.value;
    const moved = range.x !== nearCloudRange;
    range.set(nearCloudRange, 1.5 * nearCloudRange);
    let changed = false;
    const toggle = (key: string, enabled: boolean, ...materials: THREE.RawShaderMaterial[]) => {
      if (enabled === this.defines.has(key)) return false;
      if (enabled) this.defines.set(key, '1');
      else this.defines.delete(key);
      for (const material of materials) {
        if (enabled) material.defines[key] = 1;
        else delete material.defines[key];
        material.needsUpdate = true;
      }
      changed = true;
      return true;
    };
    // Only a settings change selects a shader variant. Flying through the
    // transition changes neither programs nor render targets.
    toggle('NEAR_MESH', nearby && !q.cloudMesh, this.ballMat, this.ballDepth, this.fadeMat);
    toggle('NEAR_LIGHT', nearby && !q.cloudLight, this.ballMat, this.fadeMat);
    toggle('NEAR_PAINT', nearby && !q.cloudPaint, this.ballMat, this.ballFixMat);
    toggle('NEAR_INK', nearby && !q.cloudInk);
    if (toggle('SKIP_PIGMENT', !!this.volume || (!q.cloudPaint && !nearby), this.ballMat, this.ballDepth, this.ballFixMat)) {
      // Only brushwork changes the number of multisampled attachments.
      this.ballRT?.dispose();
      this.ballRT = null;
    }
    toggle('SKIP_INK', !!this.volume || (!q.cloudInk && !nearby));
    toggle('FAST_CLOUD_LIGHT', !q.cloudLight, this.ballMat, this.fadeMat);
    // Vary the composite's loop counts without compiling a shader per slider position.
    this.u('hazeSamples').value = q.hazeLight;
    this.u('seaSteps').value = q.distantClouds;
    toggle('FAST_LAYERS', !q.separateHaze && !nearby);
    toggle('NEAR_LAYERS', !q.separateHaze && nearby);
    if (changed) this.setChanged();
    if (changed || moved || scale !== this.detailScale.value) {
      this.detailScale.value = scale;
      this.restart();
    }
  }

  /** How strongly the light curls around nearby colour breaks. */
  setBillows(v: number) { this.ballMat.uniforms.billows.value = Math.max(v, 0); }

  /** Round off sharp tips first. Above halfway, soften only the larger rolls. */
  setRoundness(value: number) {
    const gain = this.ballMat.uniforms.rimGain.value as THREE.Vector2;
    const t = THREE.MathUtils.clamp(value, 0, 1) * 2;
    if (t <= 1) gain.lerpVectors(ORIGINAL_RIM, DEFAULT_RIM, t);
    else gain.lerpVectors(DEFAULT_RIM, SMOOTH_RIM, t - 1);
  }

  /** How much the clouds are lit by the puffs' smooth union rather than ball by ball (0: each ball its own sphere, the seams where they cut into each other showing; 1: one surface). */
  setPuffBlend(v: number) { this.ballMat.uniforms.puffBlend.value = Math.min(Math.max(v, 0), 1); }

  setLitNoise(v: number) { this.ballMat.uniforms.litNoise.value = Math.min(Math.max(v, 0), 1); }

  /**
   * How soft the clouds' edges are (0: as crisp as the balls' coverage makes them; 1: their outline blurred over about
   * 10 page pixels). Only the outline, over the finished picture: not each ball's rim faded wider, since a ball's
   * part-covered rim is drawn by alpha to coverage, four samples a pixel in a fixed pattern, and wherever a wide one
   * lay over another ball (inside the cloud, most of all on its shadow side) it showed as a stipple.
   */
  setEdgeSoftness(soft: number) {
    this.ballMat.uniforms.edgeSoft.value = 0;
    // The taps extend to both sides of the edge. Keep the full transition
    // near ten page pixels at 100% so distant scallops stay legible.
    this.uniforms.get('softEdge')!.value = Math.max(soft, 0) * 4.5;
  }

  /** The bounce light's colour (a scene value: main.ts solves the picked screen colour through the tone curve). */
  setBounceColour(c: THREE.Color) { (this.u('bounceColour').value as THREE.Color).copy(c); }

  /** The clouds as last drawn: their colour (premultiplied, its alpha how much cloud) and their distances. */
  get drawn() { return { colour: this.u('tClouds').value as THREE.Texture | null, dist: this.u('tCloudDist').value as THREE.Texture | null }; }

  updateFog(cp: THREE.Vector3, dt: number) {
    // (In a cloud: its fog.)
    const deep = THREE.MathUtils.smoothstep(this.field.puffAt(cp.x, cp.y, cp.z), 0.4, 0.75);
    this.inCloud += (deep - this.inCloud) * Math.min(1, dt * 6);
    this.u('inCloud').value = this.inCloud;
    this.u('fogInReach').value = this.inCloud < 0.9999 && this.field.fogInReach(cp);
  }

  /** Share the exact bank culling, LOD selection and transition widths between backends. */
  visiblePuffs(focal: number, detailScale: number) {
    this.placeBalls(this.cam, this.cam.position, focal, 0, detailScale);
    return this.ballLods;
  }

  get puffSettings() { return this.ballMat.uniforms; }

  /**
   * The balls in sight into their lists: cloud by cloud (nearest first, so the near hide the far before those are
   * shaded), each cloud's balls by how big they'd be on the screen: the finest for the biggest, none for those
   * under a few pixels.
   */
  private placeBalls(cam: THREE.PerspectiveCamera, eye: THREE.Vector3, focal: number, brush: number, detailScale = this.detailScale.value) {
    const far = this.shared.fogFar.value as number, B = this.field.balls;
    FRUSTUM.setFromProjectionMatrix(VP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const pl = PLANES;
    for (let k = 0; k < 6; k++) { const q = FRUSTUM.planes[k]; pl[k * 4] = q.normal.x; pl[k * 4 + 1] = q.normal.y; pl[k * 4 + 2] = q.normal.z; pl[k * 4 + 3] = q.constant; }
    const at = B.at, nc = B.start.length, seen = this.ballSeen, planes = this.bankPlanes;
    const ex = eye.x, ey = eye.y, ez = eye.z;
    let m = 0;
    const q = 131071 / Math.max(far * 1.2, 1);
    banks: for (let c = 0; c < nc; c++) {
      const o = c * 4, x = at[o], y = at[o + 1], z = at[o + 2], rad = at[o + 3];
      const dx = x - ex, dy = y - ey, dz = z - ez, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d - rad > far) continue;
      // Only planes that cut the bank need to be tested against its puffs.
      // Keep these offsets by bank index so sorting cannot separate them.
      const first = c * 7;
      let last = first;
      for (let k = 0; k < 24; k += 4) {
        const side = pl[k] * x + pl[k + 1] * y + pl[k + 2] * z + pl[k + 3];
        if (side < -rad) continue banks;
        if (side < rad) planes[++last] = k;
      }
      planes[first] = last - first;
      // (Its distance and which it is in one number, to sort by.)
      seen[m++] = Math.min(131071, (d * q) | 0) * 32768 + (c & 32767);
    }
    seen.subarray(0, m).sort();
    const strokePx = brush > 0 ? PUFF_LODS.map(() => 0) : null;
    const strokeFocal = this.strokeMat.uniforms.focal.value as number;
    const lods = this.ballLods, counts = this.ballCounts.fill(0), data = B.data, radius = B.radius;
    const detailFocal = focal * detailScale;
    const range = this.nearDetailRange.value;
    const boost = detailFocal < focal && range.y > 0;
    // Keep the front-of-sphere bound for bristles, which have their own size test.
    const margin = brush > 0 ? 1 : 0;
    const maxDistance = detailFocal / BALL_LODS[0].px + margin;
    const fineDistance = focal / BALL_LODS[0].px + margin;
    let changed = 0;
    this.fadeCounts.fill(0);
    for (let k = 0; k < m; k++) {
      const c = seen[k] % 32768, o = c * 4;
      const dx = at[o] - ex, dy = at[o + 1] - ey, dz = at[o + 2] - ez;
      // Radii are sorted. Skip the tail even at the nearest possible point of this bank.
      const bankFront = Math.sqrt(dx * dx + dy * dy + dz * dz) - at[o + 3];
      const close = boost && bankFront < range.y;
      const cut = BALL_LODS[0].px * Math.max(30, bankFront) / (close ? focal : detailFocal);
      const end = B.start[c] + B.count[c];
      const first = c * 7, last = first + planes[first];
      // Use the same distance as BALL_VERT at every range. Switching from the
      // bank's bounds to separate puffs used to change hundreds of meshes at once.
      puffs: for (let j = B.start[c]; j < end && radius[j] >= cut; j++) {
        const p = j * BALL_STRIDE, r = radius[j], x = data[p], y = data[p + 1], z = data[p + 2];
        const bx = x - ex, by = y - ey, bz = z - ez;
        // Solve the smallest projected size for distance first. Only visible
        // puffs need an exact distance and a level of detail.
        const d2 = bx * bx + by * by + bz * bz, limit = r * (close ? fineDistance : maxDistance);
        if (d2 > limit * limit) continue;
        for (let i = first + 1; i <= last; i++) {
          const q = planes[i];
          const side = pl[q] * x + pl[q + 1] * y + pl[q + 2] * z + pl[q + 3];
          if (side >= 0) continue;
          if (side < -r * 1.7) continue puffs;
          // Bristles can reach beyond the surface. Otherwise project the
          // displaced ellipsoid onto just the plane cutting its bounding
          // sphere. BALL_VERT scales by at most
          // 1.08 + .45 * (.34 + .19) * (1 + .45 * suspended).
          // Subdivision blends stay inside the same ellipsoid.
          if (!brush) {
            const a = pl[q] * data[p + 4], b = pl[q + 1] * data[p + 5], h = pl[q + 2] * data[p + 6];
            const extent = 1.33 + 0.11 * data[p + 7];
            if (side * side > (a * a + b * b + h * h) * extent * extent) continue puffs;
          }
        }
        // Most of the visible puffs use one of the two coarsest meshes.
        const dist = Math.sqrt(d2), front = dist - r;
        let puffFocal = detailFocal;
        if (close) {
          // Keep this blend identical to BALL_VERT, including the depth draw.
          puffFocal = THREE.MathUtils.lerp(focal, detailFocal, THREE.MathUtils.smoothstep(front, range.x, range.y));
          if (dist > r * (puffFocal / BALL_LODS[0].px + margin)) continue;
        }
        // The displacement coefficients give an outer radius below 1.7r,
        // and an inner ellipsoid of at least 0.65 radii at full size.
        // Inside it all facing weights are negative, even after subdivision.
        // Bristles have separate coverage, so keep their existing selection.
        if (!brush && dist < FADE_START + r) {
          if (dist + 1.7 * r < FADE_START - 0.01) continue;
          if (dist < 0.64 * r && r * puffFocal > 6.1 * Math.max(dist, 1)) {
            const u = bx / data[p+4], v = by / data[p+5], w = bz / data[p+6];
            if (u*u + v*v + w*w < 0.64 * 0.64) continue;
          }
        }
        const px = r * puffFocal / Math.max(front, 30);
        // Keep the ordinary meshes up to FIRST_CURVE on their original
        // thresholds. Only the curved levels use the deck scale.
        const curvePx = data[p + 7] > 0 ? px : px * DECK_CURVE_SCALE;
        let l = 0;
        while (l < TOP_LOD && (l < FIRST_CURVE ? px : curvePx) >= BALL_LODS[l + 1].px) l++;
        while (l > 0 && counts[l] >= BALL_LODS[l].cap) l--;
        if (counts[l] >= BALL_LODS[l].cap) continue;
        if (l >= FIRST_CURVE) {
          const curve = l + CURVE_OFFSET;
          if (curvePx >= PUFF_LODS[curve].px && counts[curve] < PUFF_LODS[curve].cap) l = curve;
        }
        // Keep a conservative upper bound even when a full LOD spills into another.
        if (strokePx) strokePx[l] = Math.max(strokePx[l], r * strokeFocal / Math.max(dist, 1));
        const ids = lods[l].ids.array, slot = counts[l]++;
        // Banks arrive front to back. Reuse the leading instances and the
        // noise cache, stopping at the last puff that can reach the fade.
        if (dist <= HANDOFF_END + r * 2.3) {
          // The cloud sea has wide, shallow puffs. Its bounding spheres
          // reach the launch roof even when the entire deck is far below.
          // Include the puff's lean and stretch as well as its noise.
          const extent = (1.33 + 0.11 * data[p + 7]) * (1 + PUFF_SWELL) * (1 + 0.6 * PUFF_STRETCH);
          const xGap = Math.max(0, Math.abs(bx) - extent * data[p + 4]);
          const yGap = Math.max(0, Math.abs(by) - extent * data[p + 5]);
          const zGap = Math.max(0, Math.abs(bz) - extent * data[p + 6]);
          if (xGap * xGap + yGap * yGap + zGap * zGap <= HANDOFF_END * HANDOFF_END) {
            this.fadeCounts[l] = slot + 1;
          }
        }
        if (ids[slot] !== j) {
          ids[slot] = j;
          changed |= 1 << l;
        }
      }
    }
    this.u('nearPuffs').value = this.fadeCounts.some(Boolean);
    for (let l = 0; l < PUFF_LODS.length; l++) {
      const L = lods[l];
      if (strokePx) {
        // A stroke whose weight is zero for the entire batch needs no vertices.
        // Round up with a small margin for the shader's float arithmetic.
        const strokes = 1 + Math.floor((strokePx[l] + 0.01) * STROKE_SCALE / (brush * STROKE_LENGTH * STROKE_SPACING));
        this.strokeGeos[l].setDrawRange(0, Math.min(strokes, STROKES_A_BALL) * 6);
      }
      // The view can move without changing a level's visible list.
      if ((changed & (1 << l)) || counts[l] > L.geo.instanceCount) uploadPrefix(L.ids, counts[l]);
      L.geo.instanceCount = counts[l]; L.mesh.visible = counts[l] > 0;
    }
  }

  private async loadBrushes() {
    const loader = new THREE.TextureLoader();
    const [grain, dabs] = await Promise.all([loader.loadAsync(charcoalUrl), loader.loadAsync(dabsUrl)]);
    grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
    grain.colorSpace = THREE.NoColorSpace;
    grain.anisotropy = 4;
    this.ballMat.uniforms.tBrush.value = grain;
    this.u('tOlBrush').value = grain;
    this.u('tDabs').value = watercolourDabs(dabs.image as HTMLImageElement);
    dabs.dispose();
  }

  private u(name: string) { return this.uniforms.get(name)!; }

  /** Commit the complete bake between frames, including the cached outlines. */
  replaceClouds(baked: CloudBake) {
    this.field.replace(baked);
    const { data, start, radius } = baked.balls;
    const balls: THREE.DataTexture = this.ballMat.uniforms.tBalls.value;
    balls.dispose();
    balls.image = { data, width: BALLS_PER_ROW * 4, height: data.length / (BALL_STRIDE * BALLS_PER_ROW) };
    balls.needsUpdate = true;
    this.noise.replaceBalls(radius.length);
    this.ballSeen = new Uint32Array(start.length);
    this.bankPlanes = new Uint8Array(start.length * 7);
    this.inCloud = 0;
    this.restart();
  }

  setSkyline(source: SkylineSource) {
    this.u('skylineTone').value = source.tone;
    this.skyline?.addTowers(source);
    this.restart();
  }

  /** The clouds' look: how dense (thicker, darker in their shade). */
  setLook(o: CloudLook) { this.shared.densityScale.value = o.density; }
  /** Bias both haze layers toward shade. Zero gives lit and shaded surfaces equal density. */
  setShadowHaze(v: number, away = v, direction = -1) {
    this.u('shadowHaze').value = Math.max(v, 0);
    this.u('awayHazeLight').value.set(Math.max(away, 0), direction);
  }

  /** Distance haze per metre and the draw distance where everything fades into the sky. */
  setHaze(beta: number, far: number) { this.u('hazeBeta').value = beta; this.u('hazeFar').value = far; this.shared.fogFar.value = far; }

  override setSize(w: number, h: number) { this.size.set(w, h); }

  /**
   * A near building and one behind a cloud can fill different samples of one pixel. After the world
   * resolves they have a single depth and full coverage. Clear just the samples behind opaque cloud
   * while the hardware can still test each one, leaving depth alone for the other effects.
   */
  makeOccluder(logDepth: boolean, view = this.cam) {
    const mesh = new THREE.Mesh(this.quad.geometry, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: OCCLUDER_FRAG,
      defines: logDepth ? { USE_LOGARITHMIC_DEPTH_BUFFER: 1 } : view.reversedDepth ? { USE_REVERSED_DEPTH_BUFFER: 1 } : {},
      depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        tCloudDist: this.u('tCloudDist'), tCloudNear: this.u('tCloudNear'), nearPuffs: this.u('nearPuffs'), ccProjInv: this.u('ccProjInv'),
        proj: new THREE.Uniform(view.projectionMatrix), hazeFar: this.u('hazeFar'),
      },
    }));
    mesh.frustumCulled = false;
    mesh.renderOrder = Infinity;
    return mesh;
  }

  setPaintSize(pagePixels: number, ch: number) {
    // Measure bleed in page pixels, including when the folds are rendered
    // at device resolution. Limit the reach on small views.
    const pageHeight = Math.max(1, pagePixels);
    const width = 3 + 28 * this.bleedWidth;
    this.u('edgeWash').value.y = width * Math.min(1, pageHeight / 320);
    // A close fold takes a broader wash. Keep the same minimum and maximum
    // bleed settings and scale both radii in page pixels.
    const closeWidth = 3 + 28 * Math.sqrt(this.bleedWidth);
    const scale = Math.min(1, pageHeight / 850);
    this.foldRadius.value.set(Math.max(3, width * scale), Math.max(3, closeWidth * scale)).multiplyScalar(ch / pageHeight);
  }

  prepare(r: THREE.WebGLRenderer, dt: number) {
    // The page-resolution option caps the cost on Retina screens. When the
    // drawing buffer shrinks below page size, never supersample the clouds.
    const cam = this.cam;
    const { x: pageWidth, y: pageHeight } = r.getSize(PAGE_SIZE);
    const { cloudWidth: cw, cloudHeight: ch, meshHeight } =
      this.targets(pageWidth, pageHeight, this.size.x, this.size.y, r.getPixelRatio());
    this.setPaintSize(pageHeight, ch);
    cam.updateMatrixWorld();
    const u = this.shared;
    (u.camPos.value as THREE.Vector3).setFromMatrixPosition(cam.matrixWorld);
    (u.sunDir.value as THREE.Vector3).copy(this.sunDir).normalize();
    this.u('sunWorld').value.copy(this.sunDir).normalize();
    u.cloudTime.value += dt;
    u.frame.value = this.frame++ % 1024;
    const shadow = this.shadowLight?.castShadow ? this.shadowLight.shadow : undefined;
    const map = shadow?.map?.depthTexture ?? null;
    u.tShadow.value = map;
    if (shadow) (u.shadowMatrix.value as THREE.Matrix4).copy(shadow.matrix);
    // (The puffs are the field: what the clouds' shadows on the world are cast by.)
    this.field.uniforms.puffOn.value = 1;
    const cu = this.common;
    cu.cloudSize.value.set(cw, ch);
    // (After sunset the light's still from where the sun went down, weaker: the clouds keep their shape.)
    cu.daylight.value = 0.55 + 0.45 * THREE.MathUtils.smoothstep(this.sunDir.y / Math.max(this.sunDir.length(), 1e-6), -0.04, 0.1);
    cu.cardShade.value = Math.pow(Math.max(u.densityScale.value as number, 0.1), -0.9);
    const cp = u.camPos.value as THREE.Vector3;
    this.updateFog(cp, dt);
    this.u('ccProjInv').value.copy(cam.projectionMatrixInverse);
    this.u('ccViewInv').value.copy(cam.matrixWorld);
    this.u('hazeColour').value.copy(this.light.horizon);
    if (this.volume) {
      const target = r.getRenderTarget();
      try {
        const layers = this.volume.render(r, cw, ch);
        this.u('tClouds').value = layers.textures[0];
        this.basePigment.value = this.volume.colourShift;
        this.u('tCloudDist').value = layers.textures[1];
        this.u('tCloudNear').value = layers.textures[2];
        this.u('nearPuffs').value = true;
        this.u('cloudSize').value.set(layers.width, layers.height);
        this.skyline?.render(r, cam, cw, ch);
      } finally {
        r.setRenderTarget(target);
      }
      return;
    }
    if (this.out.width !== cw || this.out.height !== ch) this.out.setSize(cw, ch);
    // The balls, into a target of their own with a depth buffer (they hide each other by it) and four samples a pixel
    // (their feathered rims are how many of the four they cover).
    if (!this.ballRT) {
      // Only the colour attachments are sampled. The hardware
      // depth buffer is local to this pass and cleared on the next draw.
      const skipPigment = this.defines.has('SKIP_PIGMENT');
      this.ballRT = new THREE.WebGLRenderTarget(cw, ch, {
        type: THREE.HalfFloatType, count: skipPigment ? 2 : 3, depthBuffer: true, samples: BALL_SAMPLES,
        resolveDepthBuffer: false, storeMultisampledDepthBuffer: false,
      });
      // Resolve brush pressure, pigment, moisture and bleed width with the
      // corresponding puff. Hidden puffs cannot stamp the visible edge.
      const drag = skipPigment ? null : this.ballRT.textures[2];
      if (drag) drag.type = THREE.UnsignedByteType;
      this.ballFixMat.uniforms.tDrag.value = drag;
      this.u('tFringe').value = drag;
    }
    if (this.ballRT.width !== cw || this.ballRT.height !== ch) this.ballRT.setSize(cw, ch);
    // A resolution step must not resize every puff, change its subdivision
    // and cull a different set of small folds in one frame. Only the brush
    // quads are measured in the current render target's pixels.
    const projection = 0.5 * cam.projectionMatrix.elements[5];
    const focal = meshHeight * projection;
    this.ballMat.uniforms.meshHeight.value = meshHeight;
    this.ballMat.uniforms.focal.value = focal;
    this.strokeMat.uniforms.focal.value = ch * projection;
    if (shadow) {
      this.ballMat.uniforms.shadowFar.value = (shadow.camera as THREE.OrthographicCamera).right;
      this.ballMat.uniforms.shadowStrength.value = shadow.intensity;
      this.ballMat.uniforms.shadowBias.value = shadow.camera.reversedDepth ? 0.0008 : -0.0008;
    }
    // (Their own near plane, metres out: the depth buffer's fineness spent on the kilometres the clouds are at.)
    const P = this.ballProj.copy(cam.projectionMatrix), near = BALL_NEAR, farZ = cam.far;
    P.elements[10] = -(farZ + near) / (farZ - near); P.elements[14] = (-2 * farZ * near) / (farZ - near);
    (this.ballMat.uniforms.viewProj.value as THREE.Matrix4).multiplyMatrices(P, cam.matrixWorldInverse);
    // A global bristle pass would stamp over intervals marked Smooth.
    const painting = (this.bandPalette.uniforms.bandCount.value === 0 || this.bandPalette.uniforms.awayBandCount.value === 0) && this.strokes > 0.25 && this.u('textureStrength').value > 0;
    this.u('tClouds').value = painting ? this.painted.texture : this.out.textures[0];
    this.u('tCloudDist').value = this.out.textures[1];
    this.u('tCloudNear').value = this.nearField.texture;
    this.u('cloudSize').value.set(cw, ch);
    // The field and fog still advance above. Only the cloud colour and
    // distance targets can be reused while looking at a stationary view.
    this.noise.bind(r);
    if (this.samePaint()) return;
    // Stroke culling and drawing must agree on the scaled width at this resolution.
    const brush = painting ? Math.max(this.strokes * this.u('textureScale').value * ch / 800, 1) : 0;
    this.placeBalls(cam, cp, focal, brush);
    const target = r.getRenderTarget(), autoClear = r.autoClear;
    if (!!map !== 'SHADOWS' in this.ballMat.defines) {
      for (const material of [this.ballMat, this.fadeMat]) {
        if (map) material.defines.SHADOWS = ''; else delete material.defines.SHADOWS;
        material.needsUpdate = true;
      }
    }
    const clearAlpha = r.getClearAlpha();
    r.getClearColor(CLEAR);
    r.setClearColor(0x000000, 0);
    r.autoClear = false;
    this.noise.update(r, cam);
    r.setRenderTarget(this.ballRT);
    r.clear(true, true, false);
    r.render(this.ballScene, cam);
    if (this.u('nearPuffs').value) {
      this.fadeRT.setSize(cw, ch);
      r.setRenderTarget(this.fadeRT);
      r.clear(true, true, false);
      for (const [l, lod] of this.ballLods.entries()) {
        lod.geo.instanceCount = this.fadeCounts[l];
        this.fadeScene.children[l].visible = this.fadeCounts[l] > 0;
      }
      try {
        r.render(this.fadeScene, cam);
      } finally {
        for (const [l, lod] of this.ballLods.entries()) lod.geo.instanceCount = this.ballCounts[l];
      }
    }
    this.skyline?.render(r, cam, cw, ch);
    r.setClearColor(CLEAR, clearAlpha);
    // Resolve the covered samples. Both textures stay premultiplied for filtering.
    const f = this.ballFixMat.uniforms;
    f.tCur.value = this.ballRT.textures[0]; f.tCurDist.value = this.ballRT.textures[1];
    this.quad.material = this.ballFixMat;
    r.setRenderTarget(this.out);
    r.render(this.quadScene, this.quadCam);
    for (const pass of this.edgePasses) {
      pass.target.setSize(Math.ceil(cw / EDGE_TILE), Math.ceil(ch / EDGE_TILE));
      this.quad.material = pass.material;
      r.setRenderTarget(pass.target);
      r.render(this.quadScene, this.quadCam);
    }
    this.nearField.render(r, this.quad, this.quadScene, this.quadCam, cw, ch);
    if (painting) this.paintStrokes(r, cam, cw, ch, clearAlpha, brush);
    r.setRenderTarget(target);
    r.autoClear = autoClear;
  }

  /** Strokes change the colour only. Both depth layers stay in `out`. */
  private paintStrokes(r: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, cw: number, ch: number, clearAlpha: number, brush: number) {
    if (this.painted.width !== cw || this.painted.height !== ch) this.painted.setSize(cw, ch);
    if (this.strokeRT.width !== cw || this.strokeRT.height !== ch) this.strokeRT.setSize(cw, ch);
    // (Colours measured against the clouds' brightest, so the sums stay small whatever the exposure; the brush's
    // size is for a picture 800 pixels high, the same share of the picture at any size.)
    const lit = this.toon.ramp[3];
    const norm = 1 / Math.max(0.2126 * lit.r + 0.7152 * lit.g + 0.0722 * lit.b, 1e-4);
    const s = this.strokeMat.uniforms;
    s.tRef.value = this.out.textures[0]; s.tRefDist.value = this.out.textures[1];
    s.camRight.value.set(1, 0, 0).applyQuaternion(cam.quaternion);
    s.camUp.value.set(0, 1, 0).applyQuaternion(cam.quaternion);
    s.brush.value = brush; s.norm.value = norm;
    this.ballLods.forEach((L, l) => { this.strokeGeos[l].instanceCount = L.geo.instanceCount; this.strokeScene.children[l].visible = L.mesh.visible; });
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.strokeRT);
    r.clear(true, false, false);
    r.render(this.strokeScene, cam);
    r.setClearColor(CLEAR, clearAlpha);
    const sf = this.strokeFixMat.uniforms;
    sf.tSum.value = this.strokeRT.textures[0]; sf.tPaint.value = this.strokeRT.textures[1];
    sf.tUnder.value = this.out.textures[0];
    sf.soften.value.set(1 / cw, 1 / ch).multiplyScalar(this.strokeSoft * brush * 0.5);
    sf.norm.value = norm;
    this.quad.material = this.strokeFixMat;
    r.setRenderTarget(this.painted); r.render(this.quadScene, this.quadCam);
  }

  // Snapshot the actual paint inputs, including textures that load asynchronously.
  // Match GPU uniform precision so sub-float exposure settling can finish on the CPU.
  private inputs: number[] = [];
  private previous: number[] = [];
  private readonly orientation = new THREE.Quaternion();
  private readonly paintedOrientation = new THREE.Quaternion();
  private readonly paintedPosition = new THREE.Vector3();
  private readonly paintedScale = new THREE.Vector2();
  private samePaint() {
    const a = this.inputs, b = this.previous;
    a.length = 0;
    a.push(this.strokes, this.strokeSoft, this.shared.fogFar.value, this.cam.zoom);
    const uniforms = this.ballMat.uniforms;
    // Test the moving parts of the camera together in screen space. Check
    // clipping planes, lens shift, lighting and paint settings separately.
    const projection = this.cam.projectionMatrix.elements;
    for (let i = 0; i < 16; i++) if (i !== 0 && i !== 5) a.push(projection[i]);
    for (const uniform of Object.values(uniforms)) {
      if (uniform === uniforms.viewProj || uniform === uniforms.camPos || uniform === uniforms.focal) continue;
      const { value } = uniform;
      if (typeof value === 'number' || typeof value === 'boolean') a.push(Number(value));
      else if (value == null) a.push(-1);
      else if (value.isTexture) a.push(value.id, value.version);
      else if (Array.isArray(value)) for (const c of value) c.toArray(a, a.length);
      else value.toArray(a, a.length);
    }
    this.cam.getWorldQuaternion(this.orientation);
    const position = uniforms.camPos.value as THREE.Vector3;
    if (a.length === b.length && a.every((v, i) => Math.fround(v) === Math.fround(b[i]))) {
      // Bound the shift even at the closest possible cloud and the corner
      // of the view. Compare with the last draw so slow pans never drift.
      const size = uniforms.cloudSize.value as THREE.Vector2;
      const focal = this.strokeMat.uniforms.focal.value as number;
      const pixelsPerRadian = focal + size.lengthSq() / (4 * focal);
      const turn = this.orientation.angleTo(this.paintedOrientation);
      // Puffs are transparent up to the start of the fly-through fade.
      // The projection's near plane is much closer than any paint.
      const travel = position.distanceTo(this.paintedPosition) / FADE_START;
      const zoom = 0.5 * (size.x * Math.abs(projection[0] / this.paintedScale.x - 1)
                        + size.y * Math.abs(projection[5] / this.paintedScale.y - 1));
      if ((turn + travel) * pixelsPerRadian + zoom < 1 / 32) return true;
    }
    this.paintedPosition.copy(position);
    this.paintedScale.set(projection[0], projection[5]);
    this.paintedOrientation.copy(this.orientation);
    this.inputs = b;
    this.previous = a;
    return false;
  }

  override dispose() {
    this.volume?.dispose();
    for (const pass of this.edgePasses) {
      pass.target.dispose();
      pass.material.dispose();
    }
    this.fadeMat.dispose();
    this.fadeRT.dispose();
    this.noise.dispose();
    super.dispose();
  }

  /** The sun can redraw into the same depth texture without changing its version. */
  restart() { this.previous.length = 0; }
}

const FRUSTUM = new THREE.Frustum(), VP = new THREE.Matrix4(), PLANES = new Float32Array(24);
const PAGE_SIZE = new THREE.Vector2();
const CLEAR = new THREE.Color();

const BALL_INPUTS = /* glsl */ `
  uniform highp sampler2D tBalls;
  in highp uint iBall;
  vec3 iAt, iRad, iFormC, iFormE;
  float iSeed, iSuspended, iSoft;
  void readBall() {
    ivec2 p = ivec2((iBall % ${BALLS_PER_ROW}u) * 4u, iBall / ${BALLS_PER_ROW}u);
    vec4 centre = texelFetch(tBalls, p, 0);
    iAt = centre.xyz;
    iSeed = centre.w;
    vec4 radii = texelFetchOffset(tBalls, p, 0, ivec2(1, 0));
    iRad = radii.xyz;
    iSuspended = radii.w;
    vec4 formC = texelFetchOffset(tBalls, p, 0, ivec2(2, 0));
    iFormC = formC.xyz;
    iSoft = formC.w;
    iFormE = texelFetchOffset(tBalls, p, 0, ivec2(3, 0)).xyz;
  }`;

/**
 * Instanced puffs provide the silhouettes and depth for every cloud. Their shared
 * density field gives the fragment shader its continuous slopes and light transport.
 */
const FAR_BRUSH = 3;
// Nearer than RIM_DISTANCE a rim keeps its width on the cloud, up to
// RIM_MOST times its page width (rimScale, cloud.wgsl).
const RIM_DISTANCE = 400, RIM_MOST = 6;
const FAR_SOFT = 4;
// The softest stretch of a rim reaches twice the bleed width up close.
const SOFT_REACH = 2;
// How far the smudge drags paint across a cloud within 320 m, in metres.
const SMUDGE_REACH = 9;
const SMUDGE_TAPS = 12;
// How far light travels inside a firm puff, in metres, and how much of it
// each scattering returns.
const SCATTER_LENGTH = 110;
const CLOUD_ALBEDO = 0.85;
// Nearer than this the brush marks keep their size on the page (cloud.wgsl).
const MARK_DISTANCE = 1200;
// Each puff's own lean (puffShape, cloud.wgsl).
const PUFF_SWELL = 0.4, PUFF_DENT = 0.16, PUFF_BASE = 0.3, PUFF_STRETCH = 0.22;
const NEAR_DETAIL_GLSL = /* glsl */ `
  uniform vec2 nearDetailRange;
  float nearbyDetail(float metres) {
    return 1.0 - smoothstep(nearDetailRange.x, nearDetailRange.y, metres);
  }
  // Paint changes with distance. Up close the whole surface carries soft,
  // blended strokes. Farther away the bank softens and fades into the sky.
  float farPaint(float metres) {
    return smoothstep(200.0, 1100.0, metres);
  }
  // The rims, their softness and the soft edge are measured in page
  // pixels. A near lobe fills the page, so a rim that width would vanish
  // on it. Nearer than RIM_DISTANCE they keep the width they have on the
  // cloud there instead. Match cloud.wgsl.
  float rimScale(float metres) {
    return clamp(${RIM_DISTANCE.toFixed(1)} / max(metres, 1.0), 1.0, ${RIM_MOST.toFixed(1)});
  }
  // The marks at colour boundaries and silhouettes break up each lobe's
  // round shading and outline. Up close the smudge reaches farther across
  // the cloud (rimScale) and blends the bands into each other itself, so the
  // marks give way to it: a texture laid over a near cloud reads as spots.
  float boundaryPaint(float metres) {
    float smudge = rimScale(metres);
    return smoothstep(${FADE_START.toFixed(1)}, ${CLOUD_FADE_END.toFixed(1)}, metres) / (smudge * smudge);
  }
  float brushReach(float metres) {
    return ${(SOFT_REACH * (1 + FAR_BRUSH)).toFixed(1)} * rimScale(metres);
  }`;

const BALL_VERT = /* glsl */ `
  precision highp float;
  ${NEAR_DETAIL_GLSL}
  precision highp sampler3D;
  in vec3 position;
  ${BALL_INPUTS}
  uniform mat4 viewProj;
  uniform sampler3D tDetail;
  uniform vec3 camPos;
  uniform float focal, detailScale, meshHeight;
  uniform vec2 rimGain;
  out vec3 vWorld;
  out vec3 vNs;
  out float vFacing;
  // Both programs must round position and coverage inputs identically.
  invariant gl_Position;
  invariant vWorld;
  invariant vFacing;
  flat out vec3 vFormC;
  flat out vec3 vFormE;
  flat out float vSuspended;
  flat out float vSoft;
  flat out float vR;
  in vec4 edgeA;
  in vec4 edgeB;
  ${READ_NOISE_GLSL}
  uniform highp sampler2D tDirections;
  in vec4 coarseA, coarseB;
  // A real lobe is never a ball. Each puff leans its own way: it swells out
  // on one side, mostly up and outward, sinks a little across from it, and
  // sits on a flattened base, and is drawn out along one level axis. Smooth over the whole puff, so it reshapes the
  // outline without faceting. Seeded by the centre. Match cloud.wgsl.
  vec3 puffShape(vec3 dir, vec3 centre) {
    vec3 q = fract(centre * vec3(0.1031, 0.103, 0.0973));
    q += dot(q, q.yxz + 33.33);
    vec3 h = fract((q.xxy + q.yzz) * q.zyx);
    float turn = h.x * 6.2831853;
    vec3 lean = normalize(vec3(cos(turn), 0.3 + 0.9 * h.y, sin(turn)));
    float side = dot(dir, lean);
    float outward = max(side, 0.0), back = max(-side, 0.0);
    float swell = 1.0 + ${PUFF_SWELL.toFixed(2)} * (0.4 + 0.6 * h.z) * outward * outward - ${PUFF_DENT.toFixed(2)} * back * back;
    float base = 1.0 - ${PUFF_BASE.toFixed(2)} * smoothstep(-0.1, -0.8, dir.y);
    float along = dot(dir.xz, vec2(sin(turn), -cos(turn)));
    float stretch = 1.0 + ${PUFF_STRETCH.toFixed(2)} * h.y * (along * along - 0.4);
    return vec3(dir.x, dir.y * base, dir.z) * swell * stretch;
  }
  // Apply all displacement before subdividing. Interpolating sphere directions
  // first would sample fresh noise and pop even on an otherwise flat triangle.
  void surface(int index, vec3 dir, float r, vec3 scale, out vec3 w, out vec3 ns, out float facing) {
    // Noise stays keyed to the round puff, as the noise cache stores it.
    vec2 noisePair = readNoise(index, iAt + dir * iRad, r, iSeed);
    vec3 shaped = puffShape(dir, iAt);
    // Ease corners back onto the puff's ellipse. Near the tangent the
    // projected inset is about radius * facing² / 2. Keep the band wide
    // enough for a close flyby and leave the face at full depth.
    vec3 eye = (camPos - iAt) / iRad - dir * scale.x;
    float invRange = inversesqrt(max(dot(eye, eye), 1e-6));
    float view = max(0.0, dot(dir, eye) * invRange);
    float radius = focal * invRange;
    float band = clamp(0.06 * meshHeight, 0.16 * radius, 0.28 * radius);
    float rim = 1.0 - smoothstep(0.04 * band, band, 0.5 * radius * view * view);
    // Small suspended lobes already have an extra curved mesh.
    rim *= 1.0 - iSuspended * (1.0 - smoothstep(90.0, 240.0, radius));
    vec2 gain = mix(vec2(1.0), rimGain, rim);
    // A lobe with billows takes its relief from them. Broad noise would
    // swell it by a fifth of its radius and bury them.
    gain.x *= 1.0 - smoothstep(${(BILLOW_PARENT - 10).toFixed(1)}, ${BILLOW_PARENT.toFixed(1)}, r);
    float roll = dot(scale.yz * gain, noisePair - 0.55);
    w = iAt + shaped * iRad * (scale.x + roll);
    ns = normalize(dir / iRad);
    facing = dot(dir, normalize((camPos - w) / iRad));
  }
  void curved(vec4 first, vec4 last, float r, vec3 scale, out vec3 w, out vec3 ns, out float facing) {
    w = vec3(0.0); ns = vec3(0.0); facing = 0.0;
    for (int i = 0; i < 7; ++i) {
      int tap = int(i < 4 ? first[i] : last[i - 4]);
      if (tap == 0) break;
      int j = tap / 256;
      float weight = float(tap % 256) / 128.0;
      vec3 dir = texelFetch(tDirections, ivec2(j % 64, j / 64), 0).xyz;
      vec3 a, n; float f;
      surface(j, dir, r, scale, a, n, f);
      w += a * weight; ns += n * weight; facing += f * weight;
    }
  }
  void main() {
    readBall();
    float r = max(iRad.x, max(iRad.y, iRad.z));
    float dist = length(iAt - camPos), px = r * focal / max(dist, 1.0);
    float detail = detailScale;
    #ifdef NEAR_MESH
      detail = mix(detailScale, 1.0, nearbyDetail(dist - r));
    #endif
    vec3 scale = smoothstep(${BALL_LODS[0].px.toFixed(1)}, 6.0, px * detail) * vec3(1.08, 0.34 * smoothstep(3.0, 8.0, px), 0.19 * smoothstep(8.0, 22.0, px));
    // Give the smaller lobes above the deck a ragged rim only once
    // their mesh can resolve it. The large core stays continuous.
    float lodPx = r * focal / max(dist - r, 30.0);
    vSuspended = iSuspended;
    vSoft = iSoft;
    scale.yz *= 1.0 + 0.45 * vSuspended * smoothstep(85.0, 140.0, lodPx);
    lodPx *= detail;
    if (edgeA.w < 0.0) {
      if (iSuspended == 0.0) lodPx *= ${DECK_CURVE_SCALE};
      curved(edgeB, edgeA, r, scale, vWorld, vNs, vFacing);
      if (lodPx < -1.65 * edgeA.w) {
        vec3 a, n; float f;
        curved(coarseB, coarseA, r, scale, a, n, f);
        float t = smoothstep(-edgeA.w, -1.65 * edgeA.w, lodPx);
        vWorld = mix(a, vWorld, t);
        vNs = mix(n, vNs, t);
        vFacing = mix(f, vFacing, t);
      }
    } else surface(gl_VertexID, position, r, scale, vWorld, vNs, vFacing);
    if (edgeA.w > 0.0 && lodPx < 1.65 * edgeA.w) {
      vec3 a, b, na, nb;
      float fa, fb;
      surface(int(edgeB.w) / 1024, edgeA.xyz, r, scale, a, na, fa);
      surface(int(edgeB.w) % 1024, edgeB.xyz, r, scale, b, nb, fb);
      float t = smoothstep(edgeA.w, 1.65 * edgeA.w, lodPx);
      vWorld = mix(0.5 * (a + b), vWorld, t);
      vNs = mix(0.5 * (na + nb), vNs, t);
      vFacing = mix(0.5 * (fa + fb), vFacing, t);
    }
    vFormC = iFormC; vFormE = iFormE; vR = r;
    gl_Position = viewProj * vec4(vWorld, 1.0);
  }`;

// A broad, soft reflection across the sunlit folds. Fade it at grazing
// angles so the existing silver lining still defines the silhouette.
const CLOUD_SHEEN_GLSL = /* glsl */ `
  uniform float cloudSpecular;
  const float sheenGain = 1.08;
  float cloudSheen(vec3 normal, vec3 lightDir, vec3 eyeDir) {
    float facing = min(dot(normal, lightDir), dot(normal, eyeDir));
    float alignment = dot(reflect(-lightDir, normal), eyeDir);
    float lobe = smoothstep(0.42, 1.0, alignment);
    return cloudSpecular * smoothstep(0.0, 0.04, lightDir.y)
         * smoothstep(0.0, 0.35, facing) * lobe * lobe;
  }`;

// Sample the same world-space pigment on the silhouettes, folds and distant deck.
const WATERCOLOUR_GLSL = /* glsl */ `
  uniform highp sampler3D tDabs;
  uniform vec4 edgeBrush; // size, blur, size jitter, blur jitter
  uniform vec3 edgeWash; // strength, maximum reach in page pixels, width jitter
  // Whole stretches of an edge dry together. Keep this field much broader
  // than the individual drops, independent of their size and the view.
  float wetness(vec3 world, float variation) {
    vec3 bend = sin(world.zxy * 0.011 + vec3(2.1, 0.5, 4.2));
    vec3 patches = sin(world * 0.017 + world.yzx * 0.009 + bend);
    return clamp(0.5 + variation * dot(patches, vec3(0.26, -0.20, 0.22)), 0.0, 1.0);
  }
  // Sample a separate, offset field for the breadth of the entire wash.
  // A crisp or a diffuse patch can each taper to a hairline or pool widely.
  // Paint dries unevenly along a rim. A dry stretch a few hundred metres
  // across keeps a shorter stroke and its bristles. A wet one runs soft.
  float dryBrush(vec3 world) {
    return smoothstep(0.38, 0.68, wetness(world.yxz * 1.7 + vec3(-88.0, 21.0, 140.0), 1.0));
  }
  float bleedScale(vec3 world) {
    float field = wetness(world.yzx * 1.23 + vec3(153.0, 37.0, -61.0), 1.0);
    // Add shorter swells so a small puff also gets more than one width.
    field += 0.16 * sin(dot(world, vec3(0.053, -0.033, 0.047)) + 2.0 * field);
    return mix(1.0, smoothstep(0.28, 0.62, field), 0.97 * edgeWash.z);
  }
  float washCoverage(float wet) {
    return smoothstep(0.29, 0.55, wet);
  }
  float pigmentPressure(float pigment) {
    return 2.0 * smoothstep(0.19, 0.81, pigment) - 1.0;
  }
  float diffusion(float wet, float variation) {
    return variation * (1.0 - smoothstep(0.51, 0.76, wet));
  }
  // Bend brush coordinates smoothly. Scaling a world position by a
  // rapidly changing field would squeeze the marks far from the origin.
  vec3 edgePoint(vec3 world, float unit) {
    vec3 p = world * unit;
    return p + edgeBrush.z * 0.42 * sin(p * 1.65 + p.yzx * 0.83);
  }
  float edgeBlur(vec3 world) {
    vec3 waves = sin(world * 0.026 + world.zxy * 0.039);
    float blur = clamp(edgeBrush.y + edgeBrush.w * dot(waves, vec3(0.38, -0.32, 0.3)), 0.0, 1.0);
    return 12.0 * blur * blur;
  }
  float dapple(vec3 world, float unit, float footprint, float soft) {
    vec3 p = edgePoint(world, unit);
    float blur = edgeBlur(world) + 1.85 * soft;
    float texels = float(textureSize(tDabs, 0).x) * footprint * unit;
    float lod = log2(max(1.0, texels * 0.64) + blur);
    float pools = textureLod(tDabs, p, lod).r;
    float drops = textureLod(tDabs, p.zxy * 2.41 + 0.17, lod + 1.08).r;
    return 0.72 * pools + 0.28 * drops;
  }
  // Nearer than MARK_DISTANCE the brush marks keep the size on the page
  // they have there instead of growing with the cloud. A mark fixed in
  // metres would cover a whole lobe up close. Blend the two fixed sizes
  // either side so no mark slides as the camera moves. Match cloud.wgsl.
  vec2 markOctave(float dist) {
    float s = log2(max(1.0, ${MARK_DISTANCE.toFixed(1)} / max(dist, 1.0)));
    return vec2(exp2(floor(s)), fract(s));
  }
  // Mixing two independent fields flattens them halfway. Restore the spread.
  float markBlend(float a, float b, float t) {
    return 0.5 + (mix(a, b, t) - 0.5) / max(length(vec2(1.0 - t, t)), 0.001);
  }
  float nearDapple(vec3 world, float unit, float footprint, float soft, float dist) {
    vec2 o = markOctave(dist);
    float a = dapple(world, unit * o.x, footprint, soft);
    if (o.y <= 0.0 && o.x <= 1.0) return a;
    return markBlend(a, dapple(world, 2.0 * unit * o.x, footprint, soft), o.y);
  }`;

const CLOSE_PAINT_GLSL = /* glsl */ `
  // Broad joins are visible across the valley. The much finer dry
  // brush still belongs on the nearest folds.
  float puffJoin(float metres) {
    return 1.0 - smoothstep(250.0, 2600.0, metres);
  }
  float closePaint(float metres) {
    return 1.0 - smoothstep(215.0, 655.0, metres);
  }`;

const BALL_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  ${CLOSE_PAINT_GLSL}
  ${NEAR_DETAIL_GLSL}
  ${CLOUD_SHEEN_GLSL}
  ${WATERCOLOUR_GLSL}
  in vec3 vWorld;
  in vec3 vNs;
  in float vFacing;
  flat in vec3 vFormC;
  flat in vec3 vFormE;
  flat in float vSuspended;
  flat in float vSoft;
  flat in float vR;
  uniform sampler3D tDetail, tPuff, tWash;
  uniform vec3 puffMin, puffMax;
  uniform vec3 camPos, sunDir;
  uniform bool singlePalette;
  uniform float daylight, cardShade, shadowFar, shadowStrength, lightSoftness;
  ${CLOUD_LIGHTING_GLSL}
  uniform vec3 oppositeSky;
  uniform float cloudShadowSoftness;
  uniform float bands, dryLight;
  // The shadow's tones in so many flat bands (bands; under 1, smooth): each step a narrow blend, which the
  // strokes then break up.
  float banded(float x) {
    if (bands < 0.5) return x;
    if (bands < 1.5) return 0.5;
    float n = bands - 1.0, y = clamp(x, 0.0, 1.0) * n;
    return (floor(y) + cloudTransition(0.42, 0.58, fract(y), 0.0)) / n;
  }
  uniform sampler2D tBrush, tField;
  uniform float brushwork, textureStrength, textureScale, foldWash, washVariation;
  ${CLOUD_GRADIENT_GLSL}
  uniform float brushShadow, cloudAO, brushSoft, cloudBounce, bounceTexture, edgeSoft, litNoise, puffBlend, billows;
  // At a join, both puffs share the field's outward normal (xyz). The
  // gradient magnitude (w) fades to zero outside the field's surface band.
  vec4 unionFacing(vec3 p, float detail) {
    vec3 span = puffMax - puffMin, uvw = (p - puffMin) / span;
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    // Smaller folds under the bank and along its flanks can fit inside
    // one coarse texel. Narrow the gradient there to keep their curvature.
    vec3 e = vec3(mix(42.0, 26.0, detail)) / span;
    float lod = mix(1.45, 0.7, detail);
    vec3 g = vec3(
      textureLod(tPuff, (uvw + vec3(e.x, 0.0, 0.0)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(e.x, 0.0, 0.0)).yxz, lod).r,
      textureLod(tPuff, (uvw + vec3(0.0, e.y, 0.0)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(0.0, e.y, 0.0)).yxz, lod).r,
      textureLod(tPuff, (uvw + vec3(0.0, 0.0, e.z)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(0.0, 0.0, e.z)).yxz, lod).r);
    float m = length(g);
    // (The field rises inward, so outward is down its slope.)
    return m > 1e-4 ? vec4(-g / m, m) : vec4(0.0);
  }
  uniform vec3 bounceColour;
  // The field has 22 m voxels. Average a larger neighbourhood as the probes spread out.
  float volumeAt(vec3 p, float lod) {
    vec3 uvw = (p - puffMin) / (puffMax - puffMin);
    // Issue the independent sunlight and occlusion reads together. Mask
    // out-of-volume samples so clamped edge texels never cast a shadow.
    float density = textureLod(tPuff, uvw.yxz, lod).r;
    return any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0))) ? 0.0 : density;
  }
  float cloudAt(vec3 p, float reach, float width) {
    float density = volumeAt(p, log2(max(reach / 44.0, 1.0)));
    return clamp((density - 0.5) / width + 0.5, 0.0, 1.0);
  }
  // Start near the surface even on large clouds. A neighbouring lobe can shade a
  // crest well before the ray leaves the bounding sphere of the cloud it belongs to.
  float sunlight(vec3 p, float metres) {
    float opticalDepth = 0.0;
    // A coarser march gives each probe the weight of both intervals.
    #ifdef FAST_CLOUD_LIGHT
      const int stepSize = 2;
    #else
      const int stepSize = 1;
    #endif
    for (int j = 0; j < 6; j += stepSize) {
      float d = 36.0 * exp2(float(j));
      opticalDepth += cloudAt(p + sunDir * d, d, 0.4 + 0.6 * cloudShadowSoftness) * (1.0 + 0.18 * float(j)) * float(stepSize);
    }
    #ifdef NEAR_LIGHT
      // The fast march already has the even samples, each counted twice.
      // Blend in the other three without re-reading the first three.
      if (metres < nearDetailRange.y) {
        float fine = 0.5 * opticalDepth;
        for (int j = 1; j < 6; j += 2) {
          float d = 36.0 * exp2(float(j));
          fine += cloudAt(p + sunDir * d, d, 0.4 + 0.6 * cloudShadowSoftness) * (1.0 + 0.18 * float(j));
        }
        opticalDepth = mix(opticalDepth, fine, nearbyDetail(metres));
      }
    #endif
    return exp(-1.45 * opticalDepth / max(cardShade, 0.1));
  }

  // Sample an open patch of sky just beyond the surface. World axes keep the
  // probes from rotating abruptly where two puffs meet.
  float occlusion(vec3 p, vec3 n, float underside) {
    // Stay close enough to the lower surface to catch the sides of a
    // neighbouring roll blocking reflected light in a shallow trough.
    vec3 q = p + n * mix(52.0, 27.0, underside);
    const vec3 dx = vec3(63.0, 0.0, 0.0), dz = vec3(0.0, 0.0, 63.0);
    return 0.25 * (cloudAt(q + dx, 105.0, 0.4) + cloudAt(q - dx, 105.0, 0.4)
                 + cloudAt(q + dz, 105.0, 0.4) + cloudAt(q - dz, 105.0, 0.4));
  }

  // Fine charcoal at the break, wider strokes between the sunlit colours.
  // Project both onto the same three planes of the bank, using its shared
  // normal to carry the paint continuously over the crown.
  vec3 paintGrain(vec3 p, vec3 n) {
    vec3 w = pow(abs(n), vec3(4.0));
    w /= w.x + w.y + w.z;
    vec3 q = p * 0.52 + 0.31;
    float a = texture(tBrush, p.yz, 2.2).r * w.x + texture(tBrush, p.zx, 2.2).r * w.y + texture(tBrush, p.xy, 2.2).r * w.z;
    vec2 b = texture(tField, q.zy, 0.6).rg * w.x + texture(tField, q.xz, 0.6).rg * w.y + texture(tField, q.xy, 0.6).rg * w.z;
    return vec3(a, b) - 0.5;
  }
  // Broad, wind-swept passages and a second cross-stroke. The brush marks
  // belong to the bank in world space, including at seams between puffs.
  float washes(vec3 p, float foot) {
    vec3 q = p + 31.0 * (textureLod(tDetail, p / 535.0, 0.0).r - 0.5) * vec3(0.5, 1.0, -0.3);
    float lod = log2(foot * float(textureSize(tWash, 0).x) / 610.0);
    float broad = textureLod(tWash, q / 610.0, lod).r;
    float cross = textureLod(tWash, q.zyx * vec3(1.0, 1.45, 0.8) / 172.0, lod + 1.85).r;
    return (broad - 0.5) * 1.8 + (cross - 0.5) * 0.82;
  }
  #ifdef SHADOWS
    ${CITY_SHADOW_GLSL}
    uniform highp sampler2DShadow tShadow;
    uniform float shadowBias;
    uniform mat4 shadowMatrix;
    float buildingCover(vec3 p, float dist) {
      float fade = smoothstep(0.55 * shadowFar, 0.86 * shadowFar, dist);
      if (fade >= 1.0) return bakedCover(p, dist);
      vec4 c = shadowMatrix * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w;
      if (any(lessThan(sc, vec3(0.0))) || any(greaterThan(sc, vec3(1.0)))) return bakedCover(p, dist);
      float o = 1.5 / float(textureSize(tShadow, 0).x), lit = 0.0;
      // Average visibility before applying either colour. Only the shadow
    // cast onto the cloud widens, leaving the outer silhouette untouched.
    float radius = o * (0.5 + 2.5 * cloudShadowSoftness);
    for (int j = -1; j <= 1; j += 2) for (int i = -1; i <= 1; i += 2) {
      lit += texture(tShadow, vec3(sc.xy + vec2(i, j) * radius, sc.z + shadowBias));
    }
    lit *= 0.25;
    if (cloudShadowSoftness > 0.0) {
      float crossLight = 0.0;
      for (int i = -1; i <= 1; i += 2) {
        crossLight += texture(tShadow, vec3(sc.xy + vec2(i, 0) * radius, sc.z + shadowBias));
        crossLight += texture(tShadow, vec3(sc.xy + vec2(0, i) * radius, sc.z + shadowBias));
      }
      float centre = texture(tShadow, vec3(sc.xy, sc.z + shadowBias));
      lit = mix(lit, (lit + 0.5 * crossLight + centre) * 0.25, smoothstep(0.0, 0.3, cloudShadowSoftness));
    }
      return fade > 0.0 ? mix(1.0 - lit, bakedCover(p, dist), fade) : 1.0 - lit;
    }
  #endif
  // Shape the edge of the ivory cap independently of the lower bands.
  // Evaluate these before blending the part covered by a building.
  vec3 cloudTones(float light, float feather, float width, float soft) {
    float penumbra = 0.22 * lightSoftness;
    // Ease the narrow colour steps where cool shade meets warm light.
    // Keep their centres fixed so the bright areas hold their shape.
    float edge = feather + 0.07 * soft;
    float sun = mix(cloudTransition(-0.32 - penumbra, 0.45 + penumbra, light, 0.0),
                    cloudTransition(0.055 - edge, 0.055 + edge, light, 0.0), 0.82);
    sun = mix(sun, cloudTransition(-0.08 - feather, 0.84 + feather, light, 0.0), width);
    float shoulder = 0.6 * feather + 0.14 * soft;
    float face = cloudTransition(0.28 - shoulder, 0.33 + shoulder, light, 0.0);
    float peak = cloudHighlight(0.63 - 0.55 * feather, 0.67 + 0.55 * feather, light, soft);
    float highlight = smoothstep(0.37, 0.96, light);
    return vec3(sun, face, 0.02 * face + 0.62 * peak + 0.32 * highlight * highlight);
  }
  // Signed pressure, in world space. None of these samples feed the normals,
  // lighting, coverage or the decision that two cloud colours meet.
  float brushDrag(vec3 p, vec3 n, float foot, float sun, float beam, float bounce) {
    if (textureStrength <= 0.0) return 0.0;
    float drag = 0.0;
    float strength = billows * (1.0 - smoothstep(1.8, 6.5, foot));
    if (strength > 0.0) {
      vec4 broad = textureLod(tDetail, p / 265.0, 0.0);
      float detail = (1.0 - smoothstep(0.8, 2.9, foot)) * smoothstep(0.24, 0.62, broad.r);
      vec4 small = detail > 0.0 ? textureLod(tDetail, p.zxy / 93.0 + 0.43, 0.0) : vec4(0.5);
      vec3 slope = 3.25 * (broad.gba - 0.5) + 2.4 * detail * (small.bag - 0.5);
      slope -= dot(slope, n) * n;
      drag = strength * (broad.r - 0.5 + 0.62 * detail * (small.r - 0.5)
                       - dot(slope, vec3(0.0, 0.45, 0.0) + 0.55 * sunDir));
    }
    if (brushShadow > 0.0) {
      vec3 grain = paintGrain(p / 175.0, n);
      float wash = washes(p, foot) + 0.12 * grain.x;
      float strokes = 1.45 * brushwork * (grain.y + 0.5 * grain.z);
      drag += min(brushShadow * 2.2, 2.5) * (wash * (1.0 + bounce * bounceTexture) + strokes);
    }
    if (litNoise > 0.0 && foot < 1.5 && sun > 0.0) {
      float noise = textureLod(tDetail, p / 43.0, 0.0).r - 0.5;
      drag += litNoise * sun * noise * (1.0 - smoothstep(0.4, 1.5, foot));
    }
    if (dryLight > 0.0 && beam > 0.0) {
      vec3 sweep = vec3(p.x + 0.47 * p.z, p.y, p.z - 0.47 * p.x);
      float lod = log2(foot * float(textureSize(tWash, 0).x) / 320.0);
      float dab = textureLod(tWash, sweep * vec3(0.54, 1.6, 1.0) / 320.0, lod).r - 0.5;
      float grit = textureLod(tWash, sweep.zyx * vec3(0.75, 2.0, 1.0) / 110.0, lod + 1.7).r - 0.5;
      drag += dryLight * daylight * beam * smoothstep(0.016, 0.155, 1.9 * dab + 0.8 * grit);
    }
    return drag;
  }

  // Spread the four MSAA coverage steps across neighbouring pixels during
  // the fly-through. Use the same thresholds on overlapping puffs, so that
  // an uncovered sample sees the next bank at its own depth.
  // The facing term is the length of the sightline through the puff, as a
  // share of its longest. A firm puff turns opaque a short way in from its
  // rim. A soft one is thin, so it stays translucent much farther in. Dither
  // its few coverage levels and let the composite blur them.
  float puffCoverage(float rim, float metres, float soft) {
    const float samples = ${BALL_SAMPLES}.0;
    float firm = smoothstep(0.02, 0.30 + 0.45 * edgeSoft, rim);
    float thin = (1.0 - exp(-2.2 * max(rim - 0.02, 0.0))) / 0.889;
    float a = mix(firm, min(firm, thin), soft);
    #ifdef FLY_THROUGH
    // Let the bank fill its filter footprint before releasing the close layer.
    const float end = ${CLOUD_FADE_END.toFixed(1)};
    return a * smoothstep(${FADE_START}.0, end, metres) * (1.0 - smoothstep(end, ${HANDOFF_END.toFixed(1)}, metres));
    #else
    if (metres < ${CLOUD_FADE_END.toFixed(1)}) return 0.0;
    float threshold = 0.5;
    float dither = max(soft, 1.0 - smoothstep(${CLOUD_FADE_END.toFixed(1)}, ${DITHER_END}.0, metres));
    if (dither > 0.0) {
      const mat3 order = mat3(0, 7, 3, 6, 5, 2, 4, 1, 8);
      ivec2 px = ivec2(gl_FragCoord.xy) % 3;
      threshold = mix(0.5, (order[px.x][px.y] + 0.5) / 9.0, dither);
    }
    return floor(a * samples + threshold) / samples;
    #endif
  }

  #ifndef DEPTH_ONLY
  // Work soft strokes over the whole surface of a nearby cloud, as if the
  // neighbouring paint were still wet. Every stroke in the wash volume holds
  // one value, so each one turns hue, saturation and value together by a
  // small amount. Two coats cross each other. The shifts multiply the paint,
  // so a shadow keeps its place below the light beside it. Sample a level
  // above the sharpest one, so the strokes have soft edges and never speckle.
  vec3 blendedPaint(vec3 rgb, vec3 p, float foot, float metres) {
    float amount = min(1.0, textureStrength) * (1.0 - farPaint(metres));
    if (amount <= 0.0) return rgb;
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    vec3 q = p / textureScale;
    float texel = foot * float(textureSize(tWash, 0).x) / textureScale;
    float first = textureLod(tWash, vec3(q.x + 0.47 * q.z, q.y, q.z - 0.47 * q.x) / 58.0, log2(max(1.0, texel / 58.0)) + 1.0).r - 0.5;
    float second = textureLod(tWash, vec3(q.z - 0.36 * q.y, q.x + 0.28 * q.z, q.y + 0.36 * q.x) / 91.0 + 0.37, log2(max(1.0, texel / 91.0)) + 1.0).r - 0.5;
    float hue = amount * 0.16 * (first - 0.5 * second);
    // Mixing in the paint beside it can dull a stroke more than it can enrich it.
    float mixed = second + 0.4 * first;
    float chroma = amount * 0.3 * min(mixed, 0.35 * mixed);
    float value = amount * 0.1 * (0.8 * first - 0.6 * second);
    // White paint has no hue to turn, so lean it warmer or cooler as well.
    float warmth = amount * 0.05 * (second - 0.6 * first);
    float y = max(dot(rgb, luma), 1e-6);
    const vec3 axis = vec3(0.57735);
    vec3 c = rgb * cos(hue) + cross(axis, rgb) * sin(hue) + axis * dot(axis, rgb) * (1.0 - cos(hue));
    c = max(vec3(0.0), mix(vec3(dot(c, luma)), c, 1.0 + chroma)) * (1.0 + warmth * vec3(1.0, 0.1, -1.1));
    return c * (y * (1.0 + value) / max(dot(c, luma), 1e-6));
  }
  #endif

  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  #ifndef SKIP_PIGMENT
    layout(location = 2) out vec4 outDrag;
  #endif
  void main() {
    vec3 toEye = camPos - vWorld;
    float fragD = length(toEye);
    #ifndef DEPTH_ONLY
      float foot = max(max(length(dFdx(vWorld)), length(dFdy(vWorld))), 1e-3);
    #endif
    float rim = vFacing;
    float a = puffCoverage(rim, fragD, vSoft);
    if (a == 0.0) discard;
    #ifdef FLY_THROUGH
      // Adjacent lobes form one surface. Keep the strongest one without
      // building up opacity as more lobes enter the same sightline.
      gl_FragDepth = 1.0 - a;
    #endif
    #ifdef DEPTH_ONLY
      // Colour writes are masked, but alpha still selects the depth samples.
      outColour = vec4(0.0, 0.0, 0.0, a);
      outDist = vec4(0.0);
      #ifndef SKIP_PIGMENT
        outDrag = vec4(0.0);
      #endif
    #else
    vec3 V = toEye / fragD, Ns = normalize(vNs);
    vec3 paintPos = vWorld / textureScale;
    // These lookups all use explicit mip levels, so they can wait until
    // after the coverage test without losing derivatives at the silhouette.
    vec3 form = (vWorld - vFormC) / vFormE;
    float deck = 1.0 - smoothstep(${(SEA_BASE + SEA_RELIEF).toFixed(1)}, ${(SEA_BASE + SEA_RELIEF + 100).toFixed(1)}, vFormC.y);
    // The nominal base is at form.y = -0.33 / 0.67. Keep the light on
    // the upper shoulders as the lower folds roll out from underneath.
    float underside = 1.0 - smoothstep(-0.69, -0.36, form.y);
    float flank = (1.0 - deck) * (1.0 - underside);
    float base = vSuspended * (1.0 - smoothstep(-0.63, -0.18, form.y)) * puffBlend;
    // Share the slope and rim across touching puffs. On the low deck,
    // read a finer patch of the field to keep its shallow folds visible.
    float close = puffBlend * puffJoin(fragD);
    float sea = puffBlend * closePaint(fragD) * deck;
    float joint = mix(0.53, 0.21, deck) * close;
    float merge = 0.0;
    #ifndef SKIP_PIGMENT
      // In shade a different normal per lobe reads as a row of discs.
      // Let the shared density field carry the slope through these joins.
      merge = close * (1.0 - smoothstep(0.65, 1.0, vR / max(vFormE.x, vFormE.z)));
      #ifdef NEAR_PAINT
        merge *= nearbyDetail(fragD);
      #endif
      joint = mix(joint, 1.0, merge);
    #endif
    vec3 Nb = Ns;
    if (puffBlend > 0.0) {
      // Read a broader patch across the base. A shared downward slope
      // keeps the neighbouring rolls in the same plane of shade.
      vec3 sampleAt = vWorld;
      if (base > 0.0 || sea > 0.0) {
        // Bend the shared slope into broad, wind-stretched folds.
        vec3 sweep = vec3(vWorld.x + 0.7 * vWorld.z, vWorld.y, vWorld.z);
        vec4 curl = textureLod(tDetail, sweep / vec3(430.0, 140.0, 215.0), 0.0);
        sampleAt += (base + 0.48 * sea) * (curl.gra - 0.5) * vec3(120.0, 66.0, 135.0);
      }
      // Carry one slope through soft, adjoining rolls. Let the firmer
      // folds keep a short, distinct turn into the sun.
      float detail = max(underside, 0.72 * (1.0 - deck) + 0.97 * sea - 0.33 * deck * merge);
      vec4 u = unionFacing(sampleAt, detail * (1.0 - 0.38 * base) * (1.0 - 0.26 * vSoft));
      Nb = normalize(mix(Ns, u.xyz, mix(puffBlend, 1.0, max(base, joint)) * smoothstep(0.03, 0.12, u.w)));
      Nb = normalize(Nb - vec3(0.0, 0.18 * base, 0.0));
    }
    // The same lighting for an isolated cloud and for a continuous deck. The field
    // supplies the main slope. The formation and its individual lobes add curvature.
    vec3 formN = mix(0.39, 0.16, underside) * (1.0 - 0.24 * sea) * normalize(form) * (1.0 - merge);
    vec3 own = normalize(Nb + formN + mix(0.20, 0.38, underside) * (1.0 - base) * (1.0 - joint) * Ns);
    // Light that enters a cloud scatters many times before it leaves. Out of
    // direct sun that is the only light, and it keeps no trace of a lobe
    // narrower than the distance it travels. Blend the normal of such a lobe
    // toward the form of the whole cloud. Light travels farther in a soft puff.
    float shaded = 1.0 - smoothstep(-0.1, 0.35, dot(own, sunDir));
    float through = exp(-vR / (${SCATTER_LENGTH}.0 * (1.0 + 2.0 * vSoft)));
    // Hold the shared slope through a thin rim. On a solid face let
    // the local fold turn away from the light, even in partial shade.
    float relief = close * smoothstep(0.08, 0.54, vFacing) * (1.0 - 0.6 * vSoft);
    vec3 N = normalize(mix(own, normalize(form), shaded * through * (1.0 - 0.45 * relief)));
    float diffuse = dot(N, sunDir);
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    // Seen from a high bank the horizon dips by about sqrt(2h / R).
    // Let the last sliver of sun leave the low folds before the high ones.
    float height = max(vWorld.y - ${SEA_BASE.toFixed(1)}, 0.0);
    float horizon = sqrt(2.0 * height / 6371000.0);
    float lowSun = smoothstep(-0.005, 0.005, sunDir.y + horizon) * (1.0 - smoothstep(0.0, 0.42, sunDir.y));
    float grazing = lowSun * smoothstep(0.0, 0.55, -N.y) * smoothstep(0.0, 0.28, diffuse);
    // At grazing incidence start half a field voxel outside the surface.
    // Otherwise the first taps read the puff's own soft boundary as cover.
    float direct = sunlight(vWorld + N * (11.0 * grazing), fragD), cityCover = 0.0;
    #ifdef SHADOWS
      cityCover = buildingCover(vWorld, fragD);
    #endif
    float beam = direct * (1.0 - cityCover * shadowStrength);

    // Broad skylight falls off where cloud fills the surrounding 200 m. Local
    // occlusion adds depth to the narrower clefts between adjoining billows.
    float cover = smoothstep(0.05, 0.62, volumeAt(vWorld + vec3(0.0, 30.0, 0.0), 3.18));
    float occ = cloudAO > 0.0 ? occlusion(vWorld, N, underside) * cloudAO : 0.0;
    // The same scattering lights the creases between lobes from within. A
    // bright surface that lights itself loses most of its shallow occlusion.
    float bounceBack = ${CLOUD_ALBEDO} * (1.0 - (1.0 - shaded) * direct);
    occ *= (1.0 - bounceBack) / (1.0 - bounceBack * clamp(occ, 0.0, 1.0));
    // Altitude only moves the edge of the sunlight. Let exposure and
    // occlusion choose the shade within each bank, whatever its height.
    float basin = 1.0 - smoothstep(${(SEA_BASE + SEA_RELIEF * 0.16).toFixed(1)}, ${(SEA_BASE + SEA_RELIEF * 0.72).toFixed(1)}, vWorld.y);
    float exposed = clamp(0.58 + 0.4 * N.y - 1.4 * occ - 0.81 * cover, 0.0, 1.0);
    float edge = (1.0 - ndv) * (1.0 - ndv);
    float scatter = (0.3 + 0.7 * exposed) * (0.5 + 0.5 * beam);
    // A roll sees the bright horizon on the sunward side. Where several
    // rolls overlap, less sky reaches their shared hollow.
    float openSky = 1.0 - smoothstep(0.02, 0.54, occ + 0.18 * cover);
    float sideLight = dot(N.xz, sunDir.xz);
    float margin = smoothstep(0.26, 1.08, length(form.xz));
    // The low deck reflects light along the whole rim. On a floating
    // bank the next roll can block that light even at the outer edge.
    float deckFill = (1.0 - smoothstep(-0.44, 0.08, form.y)) * (0.12 + 0.39 * margin);
    float fill = mix(0.06 + 0.09 * openSky, deckFill, deck);
    fill = mix(fill, 0.09 + openSky * (0.24 + 0.19 * sideLight) * (1.0 - 0.42 * base), underside);
    float skyFill = mix(0.62, 0.39, flank) * exposed;
    float dark = clamp(0.06 + skyFill + 0.18 * diffuse + 0.10 * scatter + 0.08 * edge + fill, 0.0, 1.0);

    // Lay in the large colour masses from the form and illumination alone.
    // Changing the brush must leave this reference image identical.
    float light = -0.15 + 0.19 * N.y + 0.71 * diffuse + 0.61 * (direct - 0.45)
                - 0.94 * occ - (0.28 + 0.76 * max(sunDir.y, 0.0)) * cover
                - basin * (0.28 - 0.14 * exposed) - 0.35 * (1.0 - cardShade);
    light = mix(light * 0.5 - 0.02, light, daylight);
    // The overhead bank shades skylight. An open path sideways can still
    // carry direct light onto a downward curve that faces the low sun.
    float lowLight = grazing * direct * max(0.12 + 0.92 * diffuse - light, 0.0);
    light += lowLight;
    // Sunlight crosses a thin puff and leaves its far side, so the light
    // wraps past the terminator of a soft puff. Seen against the sun, its
    // thin rim glows. The sun march already shades a puff buried in a bank.
    float density = mix(8.0, 2.2, vSoft);
    float back = max(-diffuse, 0.0);
    float against = pow(clamp(dot(-V, sunDir), 0.0, 1.0), 3.0);
    light += vSoft * direct * daylight * (1.5 * back * exp(-2.0 * density * back)
                                         + 0.35 * against * exp(-density * clamp(vFacing, 0.0, 1.0)));
    float feather = 0.008 + 0.015 * brushSoft + 0.04 * lightSoftness + min(0.075, 0.006 * foot);
    // Keep a shorter turn from shadow into the sun on a nearby fold.
    feather = (feather + close * mix(0.055, 0.014, deck)) * (1.0 - 0.69 * relief);
    float away = cloudAway(-V, sunDir);
    float width = away * cloudHalfToneWidth;
    #ifdef CUSTOM_BANDS
      float custom = bandShare(bandCount, awayBandCount, away);
      float customBounce = bandShare(bounceBandCount, awayBounceCount, away);
    #else
      const float custom = 0.0, customBounce = 0.0;
    #endif
    float soft = (1.0 - custom) * awayBandSoftness(away);
    vec3 tones = cloudTones(light, feather, width, soft);
    // Attenuating the beam before the palette steps makes a whole fold
    // cross a threshold together as the camera descends into shadow range.
    if (cityCover > 0.0) {
      float loss = (0.61 * direct * mix(0.5, 1.0, daylight) + lowLight) * shadowStrength;
      tones = mix(tones, cloudTones(light - loss, feather, width, soft), cityCover);
      light -= loss * cityCover;
    }
    float sun = tones.x;
    float shade = 0.1 * dark + 0.25 * cloudTransition(0.24, 0.56, dark, custom)
                + 0.39 * cloudTransition(0.20, 0.49, dark, custom) + 0.26 * cloudTransition(0.49, 0.73, dark, custom);
    // Separate the sheltered creases from the open curves within the
    // narrower range of skylight on the shaded side.
    float sideShade = 0.08 * dark + 0.48 * cloudTransition(0.20, 0.37, dark, custom) + 0.44 * cloudTransition(0.43, 0.62, dark, custom);
    // Separate open shoulders from sheltered creases even when the whole
    // bank is out of the sun. Keep the reflected light in shade ink.
    float folds = smoothstep(0.03, 1.04, 0.12 + 0.44 * exposed + 0.18 * diffuse + 0.31 * N.y + 0.11 * openSky - 0.28 * cover);
    shade = mix(mix(shade, sideShade, flank), folds, 0.32 * sea);
    shade = mix(shade, smoothstep(0.30, 0.70, shade), 0.76 * relief * (1.0 - custom));
    // Deep folds use the selected pigment. Soften all three channels equally
    // so a neutral or warm shadow swatch stays that way.
    vec3 deepInk = cloudStop(0, away), shadeInk = cloudStop(1, away);
    vec3 halfInk = cloudStop(2, away), crestInk = cloudStop(3, away);
    vec3 deep = deepInk * mix(0.82, 1.0, lightSoftness);
    vec3 shadow = mix(deep, shadeInk, banded(shade));
    shadow = mix(shadow, halfInk, 0.13 * (bands < 0.5 ? smoothstep(0.66, 1.0, exposed) : smoothstep(0.8, 0.86, exposed)));
    vec3 fillInk = min(crestInk, mix(1.9 * shadeInk, halfInk, 0.08));
    shadow = mix(shadow, fillInk, 0.21 * sea * folds * exposed);
    vec3 shadePaint = sqrt(shadow), midPaint = sqrt(halfInk);
    float skylight = smoothstep(-0.26, 0.41, 0.34 * Nb.y);
    shadePaint = mix(shadePaint, sqrt(deep), 0.27 * (1.0 - skylight));
    float pressure = 0.0;
    if (custom > 0.0) {
      float value = cloudBandValue(shade, light, away);
      shadePaint = mix(shadePaint, sqrt(cloudBandPaint(value, away, vWorld, foot, false, pressure)), custom);
      shadeInk = min(shadeInk, crestInk);
    }
    float bounce = 0.0, bouncePressure = 0.0;
    if (cloudBounce > 0.0) {
      float openness = 1.0 - smoothstep(0.04, 0.67, occ + 0.22 * cover);
      float strength = cloudBounce * (0.65 + 0.35 * daylight);
      // Little folds can turn away from the sun even on a high crown.
      // Keep reflected light strongest below, away from the direct beam.
      strength *= 1.0 - smoothstep(0.08, 0.58, form.y) * (0.62 + 0.38 * beam);
      // A little sky colour reaches even a sheltered fold. Only add light
      // where the paint is darker, preserving the bright half-tones.
      vec3 sky = sqrt(shadeInk);
      shadePaint += max(sky - shadePaint, vec3(0.0)) * min(0.53, (0.15 + 0.21 * openness) * strength);
      // The sunlit deck reflects more light on the side facing the sun.
      // Use the local curve and the gap between rolls, even under the core.
      float below = smoothstep(-0.16, 0.82, -N.y) * (0.28 + 0.72 * margin);
      float lobe = smoothstep(-0.22, 0.95, -0.64 * N.y + 0.74 * sideLight);
      float reflected = (0.07 + 0.93 * mix(below, lobe, underside))
                      * (0.10 + 0.90 * mix(openness, openSky, underside));
      // Wrap some colour around the turn into sunlight. Add it to the shadow
      // pigment so it fades out at the crest and never darkens a half-tone.
      float wrap = smoothstep(-0.15 - feather, 0.055, light) * beam;
      float incoming = 0.44 * reflected + 0.19 * wrap;
      float lift = min(0.65, incoming * strength);
      vec3 reflectedInk = mix(bounceColour, awayRamp[4], directionalClouds * away);
      if (customBounce > 0.0 && lift > 0.0) {
        // The amount of incident bounce selects the colour. The strength
        // control scales the result without moving any transition.
        float value = clamp(incoming / 0.44, 0.0, 1.0);
        vec3 tint = bandPaint(bounceStart, bounceBandCount, value, away, vWorld, foot, false, bouncePressure);
        float undersideWeight = customBounce * smoothstep(0.0, 0.38, below);
        reflectedInk = mix(reflectedInk, tint, undersideWeight);
        bouncePressure *= smoothstep(0.0, 0.14, lift) * (1.0 - sun) * undersideWeight;
      }
      vec3 reflectedLight = sqrt(reflectedInk) * lift;
      reflectedLight = mix(reflectedLight, min(reflectedLight, max(sqrt(crestInk) - shadePaint, vec3(0.0))), max(custom, customBounce));
      shadePaint += reflectedLight;
      bounce = (1.0 - sun) * (strength * (0.15 + 0.21 * openness) + lift);
    }
    vec3 filled = openCloudShade(shadePaint, sqrt(oppositeSky), sqrt(shadeInk), away, (0.28 + 0.72 * exposed) * openSky);
    shadePaint = mix(filled, min(filled, max(shadePaint, sqrt(crestInk))), custom);
    float face = tones.y, highlight = tones.z;
    vec3 cool = mix(midPaint, sqrt(shadeInk), 0.60 - 0.38 * face);
    cool = mix(cool, sqrt(deepInk), 0.19 * (1.0 - face));
    vec3 high = mix(cool, sqrt(crestInk), highlight);
    // Adding direct light cannot take reflected light away from a fold.
    vec3 pigment = mix(shadePaint, max(shadePaint, high), sun * (1.0 - custom));
    float sheen = cloudSheen(N, sunDir, V) * beam * sun;
    pigment += max(sheenGain * sqrt(crestInk) - pigment, vec3(0.0)) * sheen;
    vec3 c = pigment * pigment;
    // Pick out the sunward arc of a scallop inside the broader silver lining.
    float arc = (0.75 - mix(rim, ndv, joint)) * smoothstep(-0.1, 0.6, dot(mix(Ns, Nb, max(base, joint)), sunDir));
    float crest = smoothstep(0.32, 0.88, max(edge, arc)) * smoothstep(0.22, 0.78, beam);
    c = mix(c, max(c, crestInk), crest * 0.56 * smoothstep(-0.34, 0.45, diffuse) * daylight);
    c = blendedPaint(c, vWorld, foot, fragD);
    // The bank uses alpha to coverage. The close layer premultiplies below.
    outColour = vec4(c, a);
    // At distance a small puff and the next can differ in depth by more than a whole contact fade
    // in a single pixel. Keep the fade at least a small fraction of the viewing distance.
    // Distance, soft intersection length (metres), shadow and coverage. Empty MSAA samples are all zero,
    // so filtering this and the colour together gives the distance of just the cloud, even at a thin rim.
    outDist = vec4(fragD, max(clamp(vR * 0.3, 8.0, 60.0), fragD * 0.035), 1.0 - sun, 1.0);
    #ifdef FLY_THROUGH
      outColour.rgb *= a;
      outDist *= a;
    #endif
    #ifndef SKIP_PIGMENT
    #ifdef NEAR_PAINT
      if (fragD >= nearDetailRange.y) {
        outDrag = vec4(128.0 / 255.0, 0.5, 0.5, 1.0);
        return;
      }
    #endif
    float drag = pressure;
    if (custom < 1.0) {
      // Paint a near puff as it would look from MARK_DISTANCE, so the coat
      // keeps its size on the page. Blend the two fixed sizes either side.
      vec2 o = markOctave(fragD);
      float ft = foot / textureScale;
      drag = brushDrag(paintPos * o.x, Nb, ft * o.x, sun, beam, bounce);
      if (o.y > 0.0) {
        float finer = brushDrag(2.0 * paintPos * o.x, Nb, 2.0 * ft * o.x, sun, beam, bounce);
        drag = mix(drag, finer, o.y) / max(length(vec2(1.0 - o.y, o.y)), 0.001);
      }
    }
    float pigmentLoad = 0.5, moisture = 0.5, breadth = 1.0;
    float sheenDabs = 0.0;
    if (textureStrength > 0.0 && (edgeWash.x > 0.0 || foldWash > 0.0) && textureSize(tDabs, 0).x > 1) {
      float size = textureLod(tWash, vFormC / 815.0, 1.0).r;
      float unit = 0.009 * (1.0 + (size - 0.5) * 1.25 * edgeBrush.z) / (textureScale * edgeBrush.x);
      moisture = wetness(vWorld, washVariation);
      // A firm puff takes a narrower wash at its rim than a soft one.
      breadth = bleedScale(vWorld) * mix(0.45, 1.0, vSoft);
      // A distant bank is soft. Let its marks run into each other instead
      // of keeping the outline of each dab. A firm puff keeps more of them.
      // Nearer than MARK_DISTANCE the marks keep the softness they have
      // there as well as the size (markSoft, cloud.wgsl).
      float soft = diffusion(moisture, washVariation)
                 + ${FAR_SOFT}.0 * farPaint(max(fragD, ${MARK_DISTANCE.toFixed(1)})) * mix(0.25, 1.0, vSoft);
      pigmentLoad = nearDapple(vWorld, unit, foot, soft, fragD);
      // At range the fine texture filters to grey. Crossfade to broader
      // world-fixed marks before resolve, keeping the brush on the puff.
      if (fragD > 540.0) {
        float broad = dapple(vWorld, unit * 0.34, foot, soft);
        float ink = clamp(0.5 + 1.85 * (broad - 0.5), 0.0, 1.0);
        pigmentLoad = mix(pigmentLoad, ink, smoothstep(540.0, 1750.0, fragD));
      }
      // Keep round dabs in the glint even where close strokes take over.
      // The resolve admits this pressure only across a real colour break.
      sheenDabs = foldWash * (2.0 * smoothstep(0.34, 0.66, pigmentLoad) - 1.0);
      // Bend short dabs with the wind. Sample their finer tips along
      // the same arc so each dab breaks up as the brush trails off.
      float close = closePaint(fragD);
      if (close > 0.0) {
        vec3 p = vec3(vWorld.x + 0.42 * vWorld.z, vWorld.y, vWorld.z - 0.42 * vWorld.x);
        p.y += 4.5 * sin(0.048 * p.x + 0.08 * p.y);
        vec2 o = markOctave(fragD);
        float pressure = 0.0;
        for (int k = 0; k < 2; k++) {
          float fine = unit * 4.1 * o.x * float(k + 1);
          vec3 q = edgePoint(p * vec3(0.30, 1.1, 0.90), fine);
          float lod = log2(max(1.0, foot * fine * float(textureSize(tWash, 0).x)) + edgeBlur(vWorld) + 1.85 * soft);
          float sweep = textureLod(tWash, q, lod).r;
          float tip = textureLod(tWash, q.zyx * 2.5, lod + 1.18).r;
          pressure += (2.0 * (sweep - 0.5) + 1.4 * (tip - 0.5)) * (k == 1 ? o.y : 1.0 - o.y);
        }
        pressure /= max(length(vec2(1.0 - o.y, o.y)), 0.001);
        pigmentLoad = clamp(mix(pigmentLoad, 0.5 + pressure, 0.76 * close), 0.0, 1.0);
      }
      float drops = pigmentPressure(pigmentLoad);
      float amount = 1.0 - pow(1.0 - foldWash, 2.2 + 1.6 * deck);
      // A thin stain can remain on a shaded fold even where the outer
      // contour is dry. A whole small bank can fit within one dry patch.
      float stain = mix(0.48, 1.0, washCoverage(moisture));
      drag = mix(drag, drops * stain, amount);
    }
    drag = mix(drag, pressure, custom) + bouncePressure;
    drag += 4.0 * brushwork * sheenDabs * sheen * (1.0 - sheen);
    // The marks dissolve with the puff itself.
    drag *= boundaryPaint(fragD);
    // Byte 128 is neutral. Only the later colour-boundary test admits drag.
    outDrag = vec4((128.0 + 127.0 * clamp(drag * (1.65 * textureStrength), -1.0, 1.0)) / 255.0,
                   pigmentLoad, moisture, breadth);
    #ifdef NEAR_PAINT
      // Neighbouring strokes sample the wetness and width across the fade too.
      outDrag = mix(vec4(128.0 / 255.0, 0.5, 0.5, 1.0), outDrag, nearbyDetail(fragD));
    #endif
    #endif
    #endif
  }`;

const COLOUR_WIDTH_GLSL = /* glsl */ `
  uniform float colourWidth;
  // Shade is stored pre-multiplied by coverage. Taper the extra reach
  // out in full sun where the half-tone turns into the lightest paint.
  float colourReach(vec4 data) {
    return mix(1.0, colourWidth, smoothstep(0.0, 0.12, data.z / max(data.a, 0.001)));
  }`;

// Both paint passes look at the same untextured, depth-tested colours.
// Neither a wash nor the tip of a wide stroke can extend the boundary.
const CLOUD_BOUNDARY_GLSL = /* glsl */ `
  ${COLOUR_WIDTH_GLSL}
  uniform highp sampler2D tCur, tCurDist;
  uniform float brushShadow;
  float dryRadius() {
    float pixels = clamp(float(textureSize(tCur, 0).y) / 165.0, 3.0, 5.0);
    return min(pixels * (0.86 + 0.4 * brushShadow), 6.0);
  }
  float colourBoundary(vec3 rgb, vec4 data, float direction, float radius, float fold, out vec4 pull) {
    pull = vec4(0.0);
    if (data.a < 0.5) return 0.0;
    vec2 size = vec2(textureSize(tCur, 0));
    vec4 centre = vec4(sqrt(rgb / data.a), data.z / data.a);
    // A close half-tone can spread across many pixels. Let the wet brush
    // pick up these smaller differences while retaining the flat-fill cutoff.
    float sensitivity = 1.0 + fold * smoothstep(3.0, 7.0, radius);
    float weight = 0.0, boundary = 0.0;
    for (int i = 0; i < 4; ++i) {
      vec2 axis = i < 2 ? vec2(1, 0) : vec2(0, 1);
      vec2 uv = (gl_FragCoord.xy + axis * (i % 2 == 0 ? radius : -radius)) / size;
      vec4 tap = textureLod(tCurDist, uv, 0.0);
      // Compare pigment at equal coverage. Reject sky and unrelated banks
      // further down the ray, even when one only fills a few MSAA samples.
      float coverage = max(tap.a, 0.001);
      vec4 other = vec4(sqrt(textureLod(tCur, uv, 0.0).rgb / coverage), tap.z / coverage);
      float gap = abs(tap.x * data.a - data.x * tap.a);
      float reach = tap.y * data.a + data.y * tap.a;
      float sameBank = tap.a * (1.0 - smoothstep(0.5, 1.5, gap / max(reach, 0.001)));
      vec4 delta = other - centre;
      float scale = max(length(other.rgb + centre.rgb), 1e-5);
      float contrast = length(delta.rgb) / scale;
      // A broad gradient from reflected light is still one wash of colour.
      // Require a distinct local break before putting brush marks in shade.
      float shade = min(centre.a, other.a);
      float edge = sameBank * smoothstep(0.018 + 0.024 * shade, 0.055 + 0.05 * shade, contrast * sensitivity);
      boundary = max(boundary, edge);
      // Positive pressure borrows lighter paint, negative pressure darker.
      // Move the shade fraction with it so the haze still sees that light.
      float value = dot(delta.rgb, vec3(0.2126, 0.7152, 0.0722)) / scale;
      float w = edge * smoothstep(0.0, 0.01, sign(direction) * value);
      // A glint on a thin rim should not leave a second bright line.
      pull += w * delta * min(1.0, 0.12 / max(contrast, 0.001));
      weight += w;
    }
    pull /= max(weight, 1.0);
    return boundary;
  }`;

// Alpha-to-coverage uses the colour's alpha as a mask. The second target counts the samples that survived.
const BALL_FIX_FRAG = /* glsl */ `
  precision highp float;
  ${CLOSE_PAINT_GLSL}
  ${CLOUD_BOUNDARY_GLSL}
  uniform highp sampler2D tDrag, tFade, tFadeDist;
  uniform bool nearPuffs;
  uniform float foldWash;
  uniform vec2 foldRadius;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  layout(location = 2) out vec2 outNear;
  ${NEAR_DETAIL_GLSL}
  uniform float puffBlend;
  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy);
    vec4 raw = texelFetch(tCur, px, 0);
    outDist = texelFetch(tCurDist, px, 0);
    // Smooth the bank before adding the continuous foreground.
    vec2 stepUV = 1.0 / vec2(textureSize(tCur, 0));
    vec4 c = vec4(0.0), d = vec4(0.0);
    for (int y = -1; y <= 1; y += 2) for (int x = -1; x <= 1; x += 2) {
      // Four bilinear samples at two thirds of a texel give each of the
      // nine coverage thresholds in puffCoverage exactly the same weight.
      vec2 uv = (gl_FragCoord.xy + vec2(x, y) * (2.0 / 3.0)) * stepUV;
      c += texture(tCur, uv) * 0.25;
      d += texture(tCurDist, uv) * 0.25;
    }
    #ifndef SKIP_PIGMENT
    vec3 original = raw.rgb;
    vec4 originalDist = outDist;
    // Reuse the resolved neighbourhood to soften small joins. Leave the
    // original coverage and both depths intact for contact and haze.
    if (outDist.a >= 0.999 && d.a >= 0.999) {
      float blend = puffBlend * mix(closePaint(outDist.x), puffJoin(outDist.x), 0.5) * smoothstep(28.0, 74.0, outDist.x);
      #ifdef NEAR_PAINT
        blend *= nearbyDetail(outDist.x);
      #endif
      blend *= 1.0 - smoothstep(0.25, 0.75, abs(outDist.x - d.x) / outDist.y);
      raw.rgb = mix(raw.rgb, c.rgb, blend);
      outDist.z = mix(outDist.z, d.z, blend);
    }
    vec4 paint = texelFetch(tDrag, px, 0);
    float drag = (paint.r * 255.0 - 128.0 * outDist.a) / 127.0;
    if (abs(drag) > 0.001) {
      vec4 pull;
      // Vary the reach so the wash cannot trace a parallel copy of the boundary.
      float wet = smoothstep(0.0, 0.4, foldWash);
      float breadth = paint.a / max(outDist.a, 0.001);
      // On a small target, a thin wash needs a few texels to span a
      // filtered transition. Vary its reach with pressure as detail resolves.
      float detail = smoothstep(160.0, 480.0, float(textureSize(tCur, 0).y));
      float close = detail * closePaint(outDist.x / max(outDist.a, 0.001));
      float radius = mix(foldRadius.x, 1.85 * foldRadius.y, close);
      radius = mix(min(3.0, radius), radius, breadth);
      float wash = mix(min(4.0, radius + 0.75), radius * (0.47 + 0.53 * abs(drag)), detail);
      float reach = mix(dryRadius(), wash, wet) * colourReach(originalDist);
      float fold = wet * close;
      float boundary = colourBoundary(original, originalDist, drag, reach, fold, pull);
      // Carry more pigment at the root than the tip. Both taps use the
      // unpainted bank so a wide stroke cannot grow into a flat fill.
      if (wet > 0.0 && reach > 5.0) {
        vec4 body;
        float inner = colourBoundary(original, originalDist, drag, min(7.0, reach * 0.52), fold, body);
        float taper = smoothstep(5.0, 14.0, reach) * 0.43 * wet;
        // A distant colour may supply pigment, but only the local edge
        // can admit it. A wider brush must not texture a smooth fill.
        float localEdge = mix(1.0, smoothstep(0.0, 0.25, inner), smoothstep(5.0, 10.0, reach));
        pull = mix(pull * localEdge, body, taper);
        boundary = max(boundary, inner);
      }
      if (boundary > 0.0) {
        float amount = abs(drag) * mix(1.0, 0.84, fold);
        vec3 pigment = sqrt(raw.rgb / outDist.a) + amount * pull.rgb;
        raw.rgb = pigment * pigment * outDist.a;
        outDist.z += amount * pull.a * outDist.a;
      }
    }
    #endif
    // Premultiplied depths detect breaks against both clouds and open sky.
    float edge = abs(d.x - outDist.x) / max(d.y, 1.0);
    float weight = 0.88 * smoothstep(0.0, 0.45, edge);
    outDist = mix(outDist, d, weight);
    outColour = vec4(mix(raw.rgb, c.rgb, weight), outDist.a);
    outNear = vec2(0.0);
    if (nearPuffs) {
      vec4 fg = texelFetch(tFade, px, 0);
      vec4 fd = texelFetch(tFadeDist, px, 0);
      outNear = fd.xw;
      outColour = fg + (1.0 - fg.a) * outColour;
      outDist = fd + (1.0 - fg.a) * outDist;
    }
    if (any(isnan(outColour)) || any(isinf(outColour))) {
      outColour = outDist = vec4(0.0);
      outNear = vec2(0.0);
    }
  }`;

/** How many strokes a ball can have (the first always; the others as it grows on the screen past the broadest brush). */
const STROKES_A_BALL = 6;
// Shared by the vertex shader and the per-batch stroke limit in placeBalls.
const STROKE_LENGTH = 3.4, STROKE_SCALE = 1.4, STROKE_SPACING = 0.55;

/**
 * A ball as a brush stroke (Meier's way: a particle in the world, a stroke on the screen). Where the ball is on the
 * screen, a quad: as long as the ball's big there, up to the brush's longest (a bigger ball gets more strokes, not
 * longer ones; one only a few pixels across, none), turned to run round the cloud's form (across its normal, as
 * seen) with a little of its own way, in the one colour the balls' picture has under it (a touch lighter or darker,
 * warmer or cooler, stroke by stroke). None where the ball's hidden; fading, near that, not all at once.
 */
const STROKE_VERT = /* glsl */ `
  precision highp float;
  in vec3 position;
  ${BALL_INPUTS}
  uniform mat4 viewProj;
  uniform highp sampler2D tRef, tRefDist;
  uniform vec3 camPos, camRight, camUp, sunDir;
  uniform vec2 cloudSize;
  uniform float focal, brush;
  out vec2 vUv;
  out vec3 vCol;
  out float vD;
  flat out float vSeen;
  flat out float vWeight;
  flat out vec2 vLightUv;
  flat out vec2 vRow;
  float hash(float n) { return fract(sin(n) * 43758.5453123); }
  void main() {
    readBall();
    float k = position.z;
    float seed = dot(iAt, vec3(0.129, 0.317, 0.211)) + iSeed * 17.0 + k * 5.7;
    float h1 = hash(seed), h2 = hash(seed + 1.3), h3 = hash(seed + 2.7), h4 = hash(seed + 4.1), h5 = hash(seed + 5.9), h6 = hash(seed + 7.3), h7 = hash(seed + 8.9);
    float r = max(iRad.x, max(iRad.y, iRad.z));
    vec3 c = iAt;
    vec3 toCam = camPos - c;
    float dist = max(length(toCam), 1.0);
    toCam /= dist;
    float px = r / dist * focal;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0); vCol = vec3(0.0); vD = dist; vSeen = 0.0; vWeight = 0.0; vLightUv = vec2(0.0); vRow = vec2(0.0);
    // How long: the ball's size on the screen, never more than the brush makes; and no stroke at all for a ball
    // only a few pixels across (a stroke bigger than what it paints is a smear): it comes in as the ball grows.
    float longest = brush * ${STROKE_LENGTH}, want = px * ${STROKE_SCALE};
    float len = min(want, longest) * (0.75 + 0.5 * h1);
    float keep = k < 0.5 ? smoothstep(3.0, 7.0, px) : smoothstep(0.0, 0.3, want / longest - ${STROKE_SPACING} * k);
    if (keep <= 0.0 || dist < 10.0) return;
    float wid = len * mix(0.3, 0.44, h3);
    vec4 clip = viewProj * vec4(c + toCam * r * 0.5, 1.0);
    if (clip.w <= 0.0) return;
    vec2 at = clip.xy / clip.w * 0.5 * cloudSize;
    // (The further strokes of a big ball, scattered over its disc.)
    float spread = k < 0.5 ? 0.25 : 0.85;
    at += (vec2(h5, h6) * 2.0 - 1.0) * px * spread;
    vec2 uv = at / cloudSize + 0.5;
    if (uv.x < -0.1 || uv.y < -0.1 || uv.x > 1.1 || uv.y > 1.1) return;
    // Which way: round the form (across its normal as the camera sees it), where that's plain; else nearly level.
    vec3 n = normalize((c - iFormC) / iFormE);
    vec2 ns = vec2(dot(n, camRight), dot(n, camUp));
    float plain = length(ns);
    // Fade a stroke viewed end-on before its projected tangent is undefined.
    // Never flip the bristled tip as it turns past vertical.
    keep *= smoothstep(0.06, 0.28, plain);
    if (keep <= 0.0) return;
    vec2 dir = vec2(-ns.y, ns.x) / plain;
    float turn = (h2 - 0.5) * 0.9;
    dir = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * dir;
    if (h3 > 0.5) dir = -dir;
    vec2 side = vec2(-dir.y, dir.x);
    // The balls' picture there, taken over the stroke's own extent (its middle and four points round it), so its
    // colour holds steady as the picture shifts under it. No cloud there (the sky, or something in front), or the
    // ball's behind what's drawn: none; and near either, fading, so a stroke doesn't come and go all at once.
    vec4 ref = textureLod(tRef, uv, 0.0);
    vec4 refD = textureLod(tRefDist, uv, 0.0);
    float there = refD.x / max(refD.w, 1e-3);
    float seen = smoothstep(0.3, 0.8, ref.a) * (1.0 - smoothstep(0.0, r * 0.8 + 30.0, dist - r * 1.6 - 40.0 - there));
    if (seen <= 0.0) return;
    vec4 sum = ref * 2.0;
    sum += textureLod(tRef, uv + dir * len * 0.5 / cloudSize, 0.0) + textureLod(tRef, uv - dir * len * 0.5 / cloudSize, 0.0);
    sum += textureLod(tRef, uv + side * wid * 0.6 / cloudSize, 0.0) + textureLod(tRef, uv - side * wid * 0.6 / cloudSize, 0.0);
    vec3 col = sum.rgb / max(sum.a, 1e-3);
    col *= 1.0 + (h4 - 0.5) * 0.045 + (h7 - 0.5) * vec3(0.025, 0.0, -0.03);
    vec2 p = at + dir * position.x * len + side * position.y * wid;
    gl_Position = vec4(p / (0.5 * cloudSize) * clip.w, clip.z, clip.w);
    vRow = vec2(floor(h1 * ${STROKE_ROWS}.0 * 0.999), 0.0);
    vUv = vec2(position.x * 0.5 + 0.5, position.y * 0.5 + 0.5);
    vCol = col;
    vSeen = seen * keep;
    // (Its weight where strokes overlap: its own, by chance, over a wide range, so one of them mostly has the place.)
    vWeight = exp2(3.0 * hash(seed + 11.3));
    // (The light the paint's thickness is seen by: from where the sun is on the screen, or the upper left.)
    vec2 sun = vec2(dot(sunDir, camRight), dot(sunDir, camUp));
    sun /= max(length(sun), 0.2);
    vLightUv = vec2(dot(sun, dir) / (2.0 * len), dot(sun, side) / (2.0 * wid));
  }`;

/**
 * The stroke, summed with the others: the brush's shape as how much paint, its one colour, and its paint's thickness
 * lit from the side (a ridge's lit flank lighter, its far one darker: Hertzmann's paint texture, a stroke at a time).
 * Colour by paint by weight, and the paint by weight, into the first; the paint itself into the second.
 */
const STROKE_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  in vec3 vCol;
  in float vD;
  flat in float vSeen;
  flat in float vWeight;
  flat in vec2 vLightUv;
  flat in vec2 vRow;
  uniform sampler2D tStroke;
  uniform float norm;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  vec2 paint(vec2 uv) {
    uv = clamp(uv, 0.0, 1.0);
    return texture(tStroke, vec2(uv.x, (vRow.x + uv.y) / ${STROKE_ROWS}.0)).rg;
  }
  void main() {
    vec2 t = paint(vUv);
    float a = t.r * vSeen;
    a *= smoothstep(10.0, 70.0, vD);
    if (a < 0.004) discard;
    float relief = t.g - paint(vUv + vLightUv * 1.5).g;
    vec3 c = vCol * (1.0 + clamp(relief * 0.45, -0.06, 0.06) + (t.g - 0.45) * 0.05);
    float w = a * vWeight;
    outColour = vec4(min(c * norm, vec3(4.0)) * w, w);
    outDist = vec4(a, 0.0, 0.0, 0.0);
  }`;

/**
 * The strokes over the balls' picture: their weighted mean colour, laid on as thick as there's paint (and softened
 * a little, by `soften`), only where there's cloud (so the clouds keep their shape, and their distances as they were).
 */
const STROKE_FIX_FRAG = /* glsl */ `
  precision highp float;
  ${CLOUD_BOUNDARY_GLSL}
  in vec2 vUv;
  uniform highp sampler2D tSum, tPaint, tUnder;
  uniform vec2 soften;
  uniform float norm, textureStrength;
  layout(location = 0) out vec4 outColour;
  void main() {
    vec4 sum = texture(tSum, vUv) * 2.0;
    float paint = texture(tPaint, vUv).r * 2.0, w = 2.0;
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 2.39996, rad = sqrt((float(i) + 0.5) / 8.0);
      vec2 o = vec2(cos(ang), sin(ang)) * rad * soften;
      sum += texture(tSum, vUv + o); paint += texture(tPaint, vUv + o).r; w += 1.0;
    }
    sum /= w; paint /= w;
    ivec2 px = ivec2(gl_FragCoord.xy);
    vec4 under = texelFetch(tUnder, px, 0);
    outColour = under;
    if (!(sum.a > 1e-5) || any(isnan(sum)) || any(isinf(sum))) return;
    vec4 unused;
    vec4 data = texelFetch(tCurDist, px, 0);
    float boundary = colourBoundary(texelFetch(tCur, px, 0).rgb, data, 0.0, dryRadius() * colourReach(data), 0.0, unused);
    float cov = boundary * min(1.0, 0.85 * textureStrength * (1.0 - exp(-1.8 * paint))) * smoothstep(0.05, 0.6, under.a);
    // The stroke centre and tip can land on different cloud banks. Limit the
    // contrast against the local pigment so a glimpse of a bright background
    // cannot flash across the whole stroke. Scale all channels together.
    vec3 delta = sum.rgb / sum.a / norm * under.a - under.rgb;
    vec3 relative = abs(delta) / max(under.rgb, vec3(1e-5));
    float contrast = max(relative.r, max(relative.g, relative.b));
    outColour = vec4(under.rgb + delta * (cov / (1.0 + 1.6 * contrast)), under.a);
  }`;

const QUAD_VERT = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Both passes use the same footprint. Only mask samples beyond *all* the local contact fades.
// Near a boundary, filter each puff's visibility against this one surface before combining them.
const CLOUD_CONTACT_GLSL = /* glsl */ `
  ${CLOUD_LAYERS_GLSL}
  uniform highp sampler2D tCloudDist;
  uniform float hazeFar;
  uniform bool nearPuffs;
  vec4 contactLayers(vec2 uv, vec4 data) {
    if (nearPuffs) return cloudLayers(uv, data);
    float mean = data.x / max(data.a, 0.001);
    return vec4(mean, mean, 0.0, 1.0);
  }
  float cloudContact(vec2 uv, vec4 centre, vec4 layers, float here, float span, out float back) {
    float sum = layerContact(layers, here, span) * 2.0, weight = 2.0;
    float opacity = centre.a;
    back = layers.y + centre.y;
    vec2 stepUV = 0.75 / vec2(textureSize(tCloudDist, 0));
    for (int y = -1; y <= 1; y += 2) for (int x = -1; x <= 1; x += 2) {
      vec2 q = uv + vec2(x, y) * stepUV;
      vec4 tap = texture(tCloudDist, q);
      vec4 pair = contactLayers(q, tap);
      sum += tap.a * layerContact(pair, here, max(tap.y / max(tap.a, 0.001), 1.0));
      weight += tap.a;
      back = max(back, pair.y + tap.y);
      opacity = min(opacity, tap.a);
    }
    if (opacity < 0.999 || back >= hazeFar * ${FADE_FROM.toFixed(3)}) back = 0.0;
    return sum / weight;
  }`;

const OCCLUDER_FRAG = /* glsl */ `
  precision highp float;
  uniform mat4 ccProjInv, proj;
  uniform float logDepthBufFC;
  in vec2 vUv;
  out vec4 colour;
  ${CLOUD_CONTACT_GLSL}
  void main() {
    vec4 data = texture(tCloudDist, vUv);
    if (data.a < 0.999) discard;
    float back;
    cloudContact(vUv, data, contactLayers(vUv, data), 0.0, 1.0, back);
    if (back <= 0.0) discard;
    vec3 ray = normalize((ccProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0)).xyz);
    vec4 clip = proj * vec4(ray * back, 1.0);
    #ifdef USE_LOGARITHMIC_DEPTH_BUFFER
      gl_FragDepth = log2(1.0 + clip.w) * logDepthBufFC * 0.5;
    #elif defined(USE_REVERSED_DEPTH_BUFFER)
      gl_FragDepth = clip.z / clip.w;
    #else
      gl_FragDepth = 0.5 + 0.5 * clip.z / clip.w;
    #endif
    colour = vec4(0.0);
  }`;

/** Light the haze at the depth of each contributor before resolving silhouettes. */
export const COMPOSITE_GLSL = /* glsl */ `
  uniform highp sampler2D tClouds, tBasePigment;
  uniform highp sampler2D tSkyline, tEdgeBounds;
  ${NEAR_DETAIL_GLSL}
  uniform vec3 skylineTone;
  uniform float distantSunlight;
  ${BUILDING_SUN_GLSL}
  uniform vec2 cloudSize;
  uniform int seaSteps;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 hazeColour, sunWorld;
  #ifdef CLOUD_VOLUME
    uniform sampler2D tSkyView;
    #ifdef SKY_RAYS
      uniform sampler2D tRaySky, tRayMist;
    #endif
    uniform float skyAzimuth;
    uniform float distantViewCutoff;
    uniform vec3 atmosphereTint;
    uniform vec3 skyScatter;
  #endif
  uniform float hazeBeta, shadowHaze, resolveKnee;
  uniform float olWidth, olByDist, olDark, olGrain, olRatio, softEdge, textureStrength, textureScale;
  uniform sampler2D tOlBrush;
  uniform sampler2D tFringe;
  uniform float foldWash, washVariation, puffBlend, colourStrokeOpacity;
  ${COLOUR_WIDTH_GLSL}
  uniform vec2 foldRadius;
  ${WATERCOLOUR_GLSL}
  uniform vec4 cloudHazeTint, awayHazeTint;
  uniform vec2 awayHazeLight;
  uniform float skyBrushwork;
  ${PAINTED_SKY_GLSL}
  ${CLOUD_LIGHTING_GLSL}
  ${CLOUD_GRADIENT_GLSL}
  ${CLOUD_SHEEN_GLSL}
  ${HAZE_GLSL}
  ${CLOUD_HAZE_GLSL}
  ${CLOUD_CONTACT_GLSL}
  ${SURFACE_DEPTH_GLSL}

  /** How far the scene is at a depth (6e4 for the sky). */
  float distAt(vec2 uv, float d) {
    if (d >= 1.0) return 6e4;
    vec4 vp = ccProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return min(length(vp.xyz / vp.w), 6e4);
  }

  // Carry the foreground's premultiplied distance and coverage through
  // every silhouette filter with the same weights as the total. Otherwise
  // one rear sample can move the whole softened edge to the foreground.
  vec2 foreground(vec2 uv) {
    return nearPuffs ? textureLod(tCloudNear, uv, 0.0).rg : vec2(0.0);
  }
  float cloudFront(vec4 data) { return data.a > 0.001 ? data.x / data.a : 6e4; }

  // Anchor brush marks to the visible bank. A coverage-weighted mean
  // can move by metres when a nearly transparent puff passes in front.
  float rimDepth(vec4 data, vec2 front) {
    float back = data.a - front.y;
    return back > 0.001 ? (data.x - front.x) / back : cloudFront(data);
  }

  float olHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float olNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    return mix(mix(olHash(i), olHash(i + vec2(1, 0)), u.x), mix(olHash(i + vec2(0, 1)), olHash(i + vec2(1, 1)), u.x), u.y);
  }

  /**
   * The clouds' outline over \`cl\` (premultiplied), as monet's lines round her: looked for a line's width away all
   * round in the clouds' picture. Where there's cloud on one side and none on the other (the sky, or the world behind),
   * that's a heap's silhouette; where both are cloud but one's a good deal further, that's the edge of a nearer heap
   * over a farther, drawn on the near one's side. The line is the cloud's own colour there, darkened; its width
   * wanders a little as a hand's does, and sploot's charcoal grain breaks it.
   */
  void outlineCloud(vec2 uv, vec3 ray, vec4 cc, vec4 dc, float wash, inout vec4 cl, inout vec4 data, inout vec2 front) {
    vec2 res = 1.0 / texelSize;
    // Anchor the pencil to directions in the sky. A silhouette can have
    // several depths in one pixel, but the viewing ray stays continuous.
    float wob = olNoise((ray.xy + ray.z * vec2(0.73, -0.42)) * 7.0) - 0.5;
    // (Thinner on a cloud further off, thicker on a near one, as a draughtsman weights a line for depth.)
    vec2 inkFront = foreground(uv);
    float d0 = rimDepth(dc, inkFront);
    float byD = mix(1.0, clamp(pow(1500.0 / max(d0, 1.0), 0.7), 0.3, 2.5), olByDist);
    float r = max(olWidth * byD * olRatio * cloudSize.x / res.x * (1.0 + 0.4 * wob), 0.6);
    // (The clouds' picture read smoothly, not texel by texel, so the line slides with the cloud as it moves rather
    // than jumping from texel to texel.)
    // Use a continuous measure of the edge and average the ink on the
    // covered side. Selecting the strongest tap switched both the colour and
    // the contact depth abruptly as a second cloud passed behind the first.
    float edge = 0.0;
    // Four directions instead of eight. Halve the centre weight and keep the edge response on its original scale.
    vec4 ink = cc, inkData = dc;
    for (int k = 0; k < 4; k++) {
      float ang = float(k) * 1.5707964 + 0.3927;
      vec2 q = uv + vec2(cos(ang), sin(ang)) * r / cloudSize;
      // The resolve writes identical coverage into colour and distance.
      // Only a neighbour with more coverage can supply any extra ink.
      vec4 dn = texture(tCloudDist, q);
      float silhouette = abs(dn.a - cc.a);
      float overlap = cc.a * dn.a * smoothstep(0.1, 0.25, (cloudFront(dn) - d0) / max(d0, 1.0));
      edge += max(silhouette, overlap);
      if (dn.a > cc.a) {
        float extra = dn.a - cc.a;
        ink += textureLod(tClouds, q, 0.0) * extra;
        inkData += dn * extra;
        inkFront += foreground(q) * extra;
      }
    }
    edge = smoothstep(0.12, 3.7, edge * 2.0);
    if (edge <= 0.0 || ink.a < 0.001) return;
    // Blend projections to avoid seams overhead. Use the angular pixel
    // size for filtering, even where the adjacent pixel has no outline.
    vec3 w = ray * ray;
    w *= w;
    w /= w.x + w.y + w.z;
    vec3 q = ray * (2.0 / textureScale);
    float lod = log2(max(1.0, 4.0 * ccProjInv[1][1] * texelSize.y * float(textureSize(tOlBrush, 0).x) / textureScale));
    float tooth = dot(w, vec3(textureLod(tOlBrush, q.zy, lod).r, textureLod(tOlBrush, q.xz, lod).r, textureLod(tOlBrush, q.xy, lod).r));
    float grain = min(1.0, olGrain * textureStrength);
    float ln = edge * mix(0.48, 1.0, smoothstep(0.0, 0.25, olDark)) * mix(1.0 - grain, 1.0, smoothstep(0.25, 0.75, tooth));
    // A pencil laid over the wet fringe should not seal it back up.
    ln *= mix(1.0, smoothstep(0.5, 1.0, cl.a), wash);
    #ifdef NEAR_INK
      // On the sky side of an outline the ink supplies the cloud depth.
      ln *= nearbyDetail(rimDepth(inkData, inkFront));
    #endif
    cl = mix(cl, vec4(ink.rgb * (1.0 - olDark) / ink.a, 1.0), ln);
    data = mix(data, inkData / inkData.a, ln);
    front = mix(front, inkFront / inkData.a, ln);
  }

  // Soften only the cloud's own silhouette. Apply the same weights to its depth so a blurred rim still
  // belongs to the cloud. Buildings enter the picture later, so none can get caught in this blur.
  // The nearest edge of a bank nearer than RIM_DISTANCE, flooded out from
  // the edges at half resolution (NearFieldGL). The edge is where the bank
  // covers half a pixel, and the distance is in pixels. Match composite.wgsl.
  struct NearEdge { vec2 uv; float pixels; bool found; float metres; };
  // NearFieldGL keeps the nearest edge beside the near layer, as an offset
  // from each pixel's centre.
  NearEdge nearEdge(vec2 uv) {
    vec2 here = uv * cloudSize;
    ivec2 texel = clamp(ivec2(here), ivec2(0), ivec2(cloudSize) - 1);
    vec2 offset = texelFetch(tCloudNear, texel, 0).ba;
    if (offset.x >= ${(NO_NEAR_EDGE / 2).toFixed(1)}) return NearEdge(vec2(0.0), 1e9, false, 6e4);
    vec2 best = vec2(texel) + 0.5 + offset;
    float closest = dot(here - best, here - best);
    // The edge pixel is half sky or half the bank behind. Its bank is the
    // nearer of the pixels either side of it.
    vec2 across = 2.0 * normalize(here - best + vec2(1e-4, 0.0)) / cloudSize;
    vec2 at = best / cloudSize;
    float metres = min(cloudFront(textureLod(tCloudDist, at + across, 0.0)), cloudFront(textureLod(tCloudDist, at - across, 0.0)));
    return NearEdge(at, sqrt(closest) / (cloudSize.y * texelSize.y), true, metres);
  }
  // A nearer bank's rim reaches over this pixel as far as its own scale
  // allows (rimScale). Grow to that scale near its edge and back to this
  // pixel's own across the outer part of the reach. The distance changes
  // smoothly as the view moves, so the reach does too.
  float rimGrowAround(vec2 uv, float centre) {
    float grow = rimScale(centre);
    NearEdge edge = nearEdge(uv);
    if (!edge.found || edge.metres * 1.5 > centre) return grow;
    float scale = rimScale(edge.metres);
    float most = edgeWash.y * olRatio * ${(SOFT_REACH * (1 + FAR_BRUSH)).toFixed(1)} * scale;
    return max(grow, mix(grow, scale, 1.0 - smoothstep(0.6 * most, most, edge.pixels)));
  }
  void softenCloud(vec2 uv, float grow, inout vec4 cl, inout vec4 data, inout vec2 front) {
    vec2 radius = softEdge * grow * olRatio * texelSize;
    vec4 outerData = vec4(0.0);
    float lo = cl.a, hi = cl.a;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982 + 0.39;
      vec2 q = uv + vec2(cos(ang), sin(ang)) * radius;
      vec4 d = texture(tCloudDist, q);
      outerData += d;
      lo = min(lo, d.a); hi = max(hi, d.a);
    }
    float partial = 1.0 - abs(cl.a * 2.0 - 1.0);
    float amount = max(smoothstep(0.02, 0.2, hi - lo), smoothstep(0.05, 0.4, partial));
    if (amount <= 0.0) return;
    vec4 outer = vec4(0.0), inner = vec4(0.0), innerData = vec4(0.0);
    vec2 otherFront = vec2(0.0);
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982;
      vec2 outside = uv + vec2(cos(ang + 0.39), sin(ang + 0.39)) * radius;
      outer += textureLod(tClouds, outside, 0.0);
      vec2 q = uv + vec2(cos(ang), sin(ang)) * radius * 0.5;
      inner += texture(tClouds, q); innerData += texture(tCloudDist, q);
      otherFront += 0.7 * foreground(q) + 0.35 * foreground(outside);
    }
    const float weight = 1.0 + 8.0 * (0.7 + 0.35);
    cl = mix(cl, (cl + inner * 0.7 + outer * 0.35) / weight, amount);
    data = mix(data, (data + innerData * 0.7 + outerData * 0.35) / weight, amount);
    front = mix(front, (front + otherFront) / weight, amount);
  }

  // Looking through to a second cloud, only the nearer bank contributes
  // to this stroke. Against the sky every covered sample contributes.
  float fringeCoverage(vec4 tap, float back) {
    // Low banks can overlap by just a few dozen metres even when seen
    // from high above. Keep the separation test on the scale of a puff.
    float separation = (back - cloudFront(tap)) / max(1.0, min(back, 520.0));
    return tap.a * smoothstep(0.08, 0.23, separation);
  }
  float fringeAt(vec2 uv, float back) {
    return fringeCoverage(textureLod(tCloudDist, uv, 0.0), back);
  }
  // Only the visible share of the bank supplies pigment to the brush.
  vec4 fringePaint(vec2 uv) {
    return textureLod(tFringe, uv, 0.0) * (1.0 - foreground(uv).y);
  }
  vec3 localWashAt(vec2 uv) {
    return vec3(fringePaint(uv).ba, textureLod(tCloudDist, uv, 0.0).a);
  }

  // Bristles share a slowly varying load along the surface. Moving across
  // the contour runs through the brush much faster than following it.
  float contourPaint(vec3 p, float across, float lod) {
    vec3 q = p / 168.0;
    q += 0.035 * edgeBrush.z * sin(q.yzx * 2.0 + q.zxy);
    float sweep = textureLod(tDabs, q + vec3(0.0, across * 0.22, 0.0), lod).r;
    float tip = textureLod(tDabs, q.zxy * 1.82 + vec3(across * 0.57, 0.0, 0.0), lod + 0.55).r;
    return clamp(2.94 * (sweep - 0.5) + 2.03 * (tip - 0.5), -1.0, 1.0);
  }

  // At a mixed pixel the resolved depth can jump between banks as we pan.
  // Fade the bristles when the root falls behind the nearest surface by
  // several brush widths. The pigment painted before MSAA resolve stays put.
  float contourWeight(float metres, float nearest) {
    float offset = (metres - nearest) / (textureScale * edgeBrush.x);
    return 1.0 - smoothstep(4.0, 40.0, offset);
  }
  vec3 contourPoint(vec2 uv, float metres) {
    vec4 view = ccProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    return ccViewInv[3].xyz + normalize(mat3(ccViewInv) * view.xyz) * metres;
  }

  // Patches a few hundred metres across set how far a distant rim frays.
  // Smaller ones break up each patch.
  float raggedRim(vec3 world) {
    float broad = wetness(world.zxy * 0.83 + vec3(71.0, -133.0, 40.0), 1.0);
    float fine = wetness(world.yzx * 3.1 + vec3(-17.0, 59.0, 23.0), 1.0);
    return smoothstep(0.2, 0.8, 0.62 * broad + 0.38 * fine);
  }

  // Smudge the wet paint with a loaded brush. Each pixel mixes with the
  // paint upstream of it, along one of two directions fixed in the world.
  // How far it reaches changes smoothly from one streak to the next and
  // hardly at all along a streak, and it pulls either way. So a boundary
  // between two shades is combed forward and back into soft fingers. Flat
  // colour stays flat.
  //
  // The reach is a smooth field with no edges of its own, so the smudge can
  // add none. Do not mask it with strokes or dabs: their edges show as hard
  // lines and rings.
  //
  // The streaks have one size, fixed on the cloud, and only the reach grows
  // with distance to stay the same length on the page. Do not cross-fade
  // between sizes by distance as the rim bristles do: the whole blend then
  // shifts as the camera flies toward a cloud, and it flickers.
  const vec3 FIRST_ALONG = vec3(0.902, 0.0, 0.431);
  const vec3 SECOND_ALONG = vec3(-0.25, 0.5, 0.829);
  vec3 smudgeDrag(vec3 world, float scale) {
    vec3 q = world / scale;
    vec3 a = vec3(dot(q, FIRST_ALONG), dot(q, vec3(-0.431, 0.0, 0.902)), -q.y);
    vec3 b = vec3(dot(q, SECOND_ALONG), dot(q, vec3(-0.958, 0.0, -0.288)), dot(q, vec3(-0.144, -0.866, 0.478)));
    float first = sin(0.09 * a.y + 1.7 * sin(0.061 * a.z + 0.4) + 0.011 * a.x)
      + 0.6 * sin(0.17 * a.z - 1.3 * sin(0.05 * a.y) + 0.008 * a.x + 2.1);
    float second = sin(0.057 * b.y + 1.5 * sin(0.043 * b.z + 1.9) + 0.007 * b.x + 0.8)
      + 0.6 * sin(0.11 * b.z - 1.2 * sin(0.034 * b.y) + 0.006 * b.x + 4.4);
    // Some stretches of a cloud are worked more than others.
    float worked = 0.65 + 0.35 * sin(0.013 * q.x + 0.021 * q.y + 0.017 * q.z + 1.3 * sin(0.009 * q.z - 0.011 * q.x));
    return scale * worked * (first * FIRST_ALONG + second * SECOND_ALONG) / 1.6;
  }
  void smudge(vec2 uv, inout vec4 cl, vec4 data, vec2 front) {
    if (data.a <= 0.0 || textureStrength <= 0.0) return;
    float metres = rimDepth(data, front);
    vec3 world = contourPoint(uv, metres);
    vec3 flow = smudgeDrag(world, textureScale);
    // A near cloud is blended with longer strokes, as wide on the cloud as
    // its rims (rimScale). Match composite.wgsl.
    vec3 drag = min(1.0, textureStrength) * ${SMUDGE_REACH}.0 * max(1.0, metres / 320.0) * rimScale(metres) * flow;
    // Find the step in pixels that moves this far across the surface.
    vec3 ax = contourPoint(uv + vec2(1.0 / cloudSize.x, 0.0), metres) - world;
    vec3 ay = contourPoint(uv + vec2(0.0, 1.0 / cloudSize.y), metres) - world;
    float xx = dot(ax, ax), xy = dot(ax, ay), yy = dot(ay, ay);
    vec2 stride = vec2(yy * dot(ax, drag) - xy * dot(ay, drag), xx * dot(ay, drag) - xy * dot(ax, drag))
      / max(xx * yy - xy * xy, 1e-8);
    // Ease into the longest reach the taps can cover without leaving steps,
    // as a share of the picture so it does not change with the resolution.
    float far = length(stride);
    float most = 0.03 * cloudSize.y * rimScale(metres);
    stride *= most * (1.0 - exp(-far / most)) / max(far, 1e-4) / cloudSize;
    // Take paint only from where the drag runs the same way. Across a
    // silhouette the drag jumps, and the two sides would trade paint: lit
    // paint lands outside a lit lobe and shade inside it, and the swap
    // flickers as the camera moves. Compare the drag where the stroke ends,
    // and let each tap share that as far as its depth has moved toward the
    // end's.
    float end = rimDepth(texture(tCloudDist, uv - stride), foreground(uv - stride));
    vec3 other = smudgeDrag(contourPoint(uv - stride, end), textureScale);
    float agree = smoothstep(0.0, 0.5, dot(flow, other) / max(max(dot(flow, flow), dot(other, other)), 1e-8));
    float toEnd = end - metres + (end < metres ? -1e-3 : 1e-3);
    vec3 rgb = cl.rgb;
    float cover = data.a;
    for (int k = 1; k <= ${SMUDGE_TAPS}; k++) {
      vec2 q = uv - stride * (float(k) / ${SMUDGE_TAPS}.0);
      vec4 tap = texture(tCloudDist, q);
      float there = rimDepth(tap, foreground(q));
      // Only paint about twice as far away, or half as far, belongs to
      // another cloud. A tighter test leaves the paint in a gap between two
      // lobes unsmudged, as a hard line.
      float weight = 1.0 - smoothstep(0.6, 1.2, abs(log2(there / metres)));
      weight *= mix(1.0, agree, clamp((there - metres) / toEnd, 0.0, 1.0));
      rgb += texture(tClouds, q).rgb * weight;
      cover += tap.a * weight;
    }
    cl.rgb = rgb * (data.a / max(cover, 1e-5));
  }

  void laidStroke(vec2 uv, vec2 n, vec2 radius, float reachScale, float dist, bool layered, float back, float centre,
                  float nearest, float span, float limit, inout float wash, inout vec4 cl, inout vec4 data, inout vec2 close, inout vec3 overlap);
  // Trace the silhouette and overlapping banks. The outer taps find the
  // direction and nearest surface without averaging the cloud into the sky.
  void paintFringe(vec2 uv, float grow, float limit, inout float wash, inout vec4 cl, inout vec4 data, inout vec2 close, out vec3 overlap) {
    overlap = vec3(0.0);
    float centre = cloudFront(data);
    // Open sky has no depth of its own. Search the full reach of the brush
    // at this scale (rimScale), then shorten the stroke for the bank it
    // finds. Leave a bank farther than limit to its own, narrower pass.
    float reachScale = ${(SOFT_REACH * (1 + FAR_BRUSH)).toFixed(1)} * grow;
    vec2 radius = edgeWash.y * reachScale * olRatio * texelSize;
    vec2 inward = vec2(0.0), nearer = vec2(0.0);
    float nearest = centre;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982;
      vec2 dir = vec2(cos(ang), sin(ang));
      vec4 tap = texture(tCloudDist, uv + dir * radius);
      inward += dir * tap.a;
      nearer += dir * fringeCoverage(tap, centre);
      nearest = min(nearest, cloudFront(tap));
    }
    // At a junction, fade the overlap stroke before switching back to
    // the open-sky contour. Avoid flipping between two brush directions.
    float outline = length(inward);
    bool layered = outline < 0.25;
    if (layered) {
      if (cl.a <= 0.75 || dot(nearer, nearer) < 0.001) return;
      wash *= smoothstep(0.75, 1.0, cl.a) * (1.0 - smoothstep(0.0, 0.25, outline));
      inward = nearer;
    } else wash *= smoothstep(0.25, 0.55, outline);
    float back = layered ? centre : 1e6;
    // A second, staggered ring keeps the stroke from snapping to a new
    // angle as the silhouette crosses one of the outer samples.
    for (int k = 0; k < 8; k++) {
      float ang = (float(k) + 0.5) * 0.7853982;
      vec2 dir = vec2(cos(ang), sin(ang));
      inward += dir * fringeAt(uv + dir * radius * 0.56, back);
    }
    float span = length(inward);
    if (span < 0.05) return;
    vec2 n = inward / span;
    vec2 normal = n * radius;
    // Integrate coverage across the stroke to find its root on the cloud.
    float inside = 0.0;
    for (int k = 0; k < 8; k++) {
      inside += fringeAt(uv + normal * (float(k) * 0.25 - 0.875), back);
    }
    float dist = 1.0 - 0.25 * inside;
    // The long stroke samples can be several pixels apart. Resolve the
    // crossing a second time locally, at the resolution of the cloud.
    float fine = 0.0;
    for (int k = 0; k < 6; ++k) {
      fine += fringeAt(uv + normal * (dist + (float(k) - 2.5) * 0.052), back);
    }
    dist += (3.0 - fine) * 0.052;
    laidStroke(uv, n, radius, reachScale, dist, layered, back, centre, nearest, span, limit, wash, cl, data, close, overlap);
  }

  // Lay the stroke a contour was found for: n points from the pixel into
  // the bank, radius is the reach on the page, dist is how far the contour
  // lies along n in that reach.
  void laidStroke(vec2 uv, vec2 n, vec2 radius, float reachScale, float dist, bool layered, float back, float centre,
                  float nearest, float span, float limit, inout float wash, inout vec4 cl, inout vec4 data, inout vec2 close, inout vec3 overlap) {
    vec2 normal = n * radius;
    vec2 root = uv + normal * (dist + 0.24);
    vec4 front = textureLod(tCloudDist, root, 0.0);
    vec2 rootClose = foreground(root);
    float metres = rimDepth(front, rootClose);
    if (wash <= 0.0 || metres > limit) return;
    // Average moisture and width along the contour, keeping both consistent
    // across the band even at the join between puffs at different depths.
    vec2 along = vec2(-n.y, n.x) * radius * 0.38;
    vec3 paint = fringePaint(root).gba;
    vec3 localWash = vec3(paint.yz, front.a) + 0.6 * (localWashAt(root - along) + localWashAt(root + along));
    float wet = localWash.x / max(localWash.z, 0.001);
    float width = clamp(localWash.y / max(localWash.z, 0.001), 0.03, 1.0);
    // The depth transition between opaque banks already spans several
    // texels. Let the narrowest wash cross that transition on small views.
    if (layered) width = mix(min(0.5, 5.0 / edgeWash.y), 1.0, width);
    // Leave some stretches of the rim nearly crisp and pull long flicks from
    // others. The dry stretches keep a lighter touch.
    vec3 rimPoint = contourPoint(root, metres);
    // A distant rim is a soft wash where the paint was wet. A dry stretch
    // keeps a shorter stroke and its bristles.
    float dry = dryBrush(rimPoint);
    float soft = 1.0 - 0.7 * dry;
    // One lobe over another of the same cloud lands on wet paint, so the
    // stroke blends in at any distance. Bristles there would leave hard
    // lines inside the cloud, where the smudge has softened everything else.
    if (layered) soft = max(soft, 1.0 - smoothstep(0.6, 1.2, abs(log2(centre / metres))));
    // The crisp stretches keep their width as the soft ones reach farther.
    width *= brushReach(metres) * mix((0.12 + 0.2 * soft) / ${SOFT_REACH}.0, 1.0, raggedRim(rimPoint)) * (1.0 - 0.45 * dry) / reachScale;
    wash *= mix(0.45, 1.0, washCoverage(wet));
    if (wash <= 0.0 || abs(dist) >= width || front.a <= 0.001) return;
    // Shift the coverage transition within the wash. Leave room for the
    // entire feather on either side so no bristle clips at the width limit.
    float shift = 0.16 + 0.76 * (paint.x / front.a - 0.5);
    // Double the brush with each doubling of distance from 320 m, and
    // halve it with each halving nearer. Each size stays fixed on the cloud
    // and the two nearest sizes cross-fade, so the marks keep a steady
    // width on the page and a near rim keeps fine bristles. Match cloud.wgsl.
    float octave = log2(max(metres, 20.0) / 320.0);
    float size = exp2(floor(octave));
    float detail = 1.0 - smoothstep(4.0, 40.0, (metres - nearest) / (size * textureScale * edgeBrush.x));
    if (detail > 0.0) {
      vec3 world = contourPoint(root, metres);
      float scale = textureScale * edgeBrush.x * size;
      float foot = 2.0 * ccProjInv[1][1] * texelSize.y * metres / scale;
      float lod = log2(max(1.0, foot * float(textureSize(tDabs, 0).x) / 120.0) + edgeBlur(world)
                       + 1.85 * diffusion(wet, washVariation));
      float load = dist * min(1.0, edgeWash.y / 16.0) / (textureScale * edgeBrush.x);
      float bristles = contourPaint(world / scale, load, lod);
      float next = fract(octave);
      if (next > 0.0) bristles = mix(bristles, contourPaint(world / (2.0 * scale), load, max(0.0, lod - 1.0)), next);
      // Single bristles show in a loaded stroke. A soft wash blends them.
      shift += 0.52 * (1.0 - 0.8 * soft) * bristles * detail;
    }
    shift = clamp(shift, -0.58, 0.58);
    float across = dist / width;
    float touch = wash * smoothstep(0.1, 3.2, span) * front.a;
    float pressure = touch * (1.0 - smoothstep(0.58, 1.0, abs(across)));
    float add = smoothstep(-0.42, 0.42, shift - across);
    // Anchor the outer bristles to the rim even when the stroke is
    // several pixels wide. Shorten the dry tips as pressure falls.
    float tip = smoothstep(0.0, width * clamp(0.68 + shift, 0.22, 1.0), dist);
    add = max(add, 0.48 * (1.0 - tip) * smoothstep(-0.42, 0.0, shift));
    // Up close the rim is a loaded stroke laid over the sky. A soft rim
    // thins on both sides of the contour, so the bank fades into the sky.
    // A lighter touch narrows that fade instead of leaving a faint halo
    // beside a crisp edge.
    float reach = max(width * mix(0.5, 1.0, clamp(shift + 0.5, 0.0, 1.0)) * touch, 1.5 * texelSize.y / radius.y);
    float fade = 1.0 - smoothstep(-reach, reach, dist);
    float laid = mix(pressure * add, fade, soft);
    if (layered) {
      // The two layers need their own light and haze. Carry the location
      // of the brush tip forward without changing either depth.
      overlap = vec3(root, laid * fringeCoverage(front, back));
      return;
    }
    // Keep depth and shade with the paint as it crosses the silhouette.
    float lay = laid * (1.0 - cl.a);
    // Past the contour there should be open sky. Where the bank still
    // covers the pixel, the contour was misjudged at a gap between puffs.
    // Thinning it there would cut a dark hole through the cloud.
    float solid = cl.a * smoothstep(-0.5 * reach, 0.5 * reach, dist);
    float keep = mix(1.0 - lay - 0.73 * pressure * (1.0 - add), 1.0 - (1.0 - fade) * (1.0 - solid), soft);
    // The stroke carries the smudged paint of the bank it comes from. Raw
    // paint here would leave a seam of the unsmudged shade along the rim.
    // Under a fully covered pixel nothing is laid, so skip the smudge there.
    vec4 carried = textureLod(tClouds, root, 0.0);
    if (lay > 0.001) smudge(root, carried, front, rootClose);
    cl = cl * keep + carried * lay;
    data = data * keep + front * lay;
    close = close * keep + rootClose * lay;
  }

  // The inner side of a near bank's own rim, from the flooded edge. A
  // search this wide from each pixel would flip as the view moves.
  void ownNearRim(vec2 uv, float centre, inout float wash, inout vec4 cl, inout vec4 data, inout vec2 close) {
    NearEdge edge = nearEdge(uv);
    // Only this pixel's own bank, not one beside it at another depth.
    if (!edge.found || abs(log2(edge.metres / centre)) > 0.6) return;
    float scale = ${(SOFT_REACH * (1 + FAR_BRUSH)).toFixed(1)} * rimScale(edge.metres);
    float reach = edgeWash.y * olRatio * scale;
    if (edge.pixels >= reach) return;
    // Into the bank, away from its edge.
    vec2 n = normalize((uv - edge.uv) / texelSize + vec2(1e-4, 0.0));
    vec3 overlap = vec3(0.0);
    laidStroke(uv, n, reach * texelSize, scale, -edge.pixels / reach, false, 1e6, centre, edge.metres, 3.2, 6e4, wash, cl, data, close, overlap);
  }
  // A nearer bank's rim reaches out over this pixel, from the flooded edge.
  // Lay it over this pixel's own stroke. Over a farther bank, lay it only
  // where the sky shows behind; the stroke itself goes on later (overlap).
  void nearRim(vec2 uv, float centre, bool sky, float wash, inout vec4 cl, inout vec4 data, inout vec2 close, inout vec3 overlap) {
    NearEdge edge = nearEdge(uv);
    if (!edge.found || edge.metres * 1.5 > centre) return;
    float scale = ${(SOFT_REACH * (1 + FAR_BRUSH)).toFixed(1)} * rimScale(edge.metres);
    float reach = edgeWash.y * olRatio * scale;
    if (edge.pixels >= reach) return;
    bool layered = data.a > 0.5;
    if (layered && !sky) return;
    if (layered) wash *= smoothstep(0.75, 1.0, data.a);
    vec2 n = normalize((edge.uv - uv) / texelSize + vec2(1e-4, 0.0));
    vec3 wide = vec3(0.0);
    laidStroke(uv, n, reach * texelSize, scale, edge.pixels / reach, layered, layered ? centre : 1e6, centre, edge.metres, 3.2, 6e4, wash, cl, data, close, wide);
    if (wide.z > overlap.z) overlap = wide;
  }

  float distanceFade(float d) {
    return smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, d);
  }

  #ifdef FAST_CLOUD_LIGHT
    ${puffTransmissionGLSL(72, 2.1, 6)}
  #else
    ${puffTransmissionGLSL(42, 1.45, 12)}
  #endif
  ${HAZE_LIGHTING_GLSL}
  ${CLOUD_DISTANCE_GLSL}

  // Hand off the last few rows of low puffs to the repeating banks. Keep
  // their full silhouettes when flying close or looking level across them.
  float seaEdge(vec3 p, float dist, float down) {
    float edge = max(abs(p.x), abs(p.z)) - 0.5 * seaSize;
    return smoothstep(-800.0, 0.0, edge) * (1.0 - smoothstep(seaBase + relief, seaBase + relief + 100.0, p.y))
         * smoothstep(400.0, 1400.0, dist) * smoothstep(0.0, 0.2, down);
  }

  vec3 seaNormal(vec2 uv, float lod) {
    vec2 stepUV = vec2(19.0 / seaSize, 0.0);
    vec2 slope = vec2(
      textureLod(tSea, uv - stepUV, lod).r - textureLod(tSea, uv + stepUV, lod).r,
      textureLod(tSea, uv - stepUV.yx, lod).r - textureLod(tSea, uv + stepUV.yx, lod).r
    );
    return normalize(vec3(slope.x, 38.0 / relief, slope.y));
  }

  // The distant deck is a height field with no silhouette against the
  // sky. Borrow pigment only across a real change of light on its slopes.
  float seaWash(vec2 uv, float height, float lod, float footprint, float light, vec3 normal, out float sheenDabs) {
    sheenDabs = 0.0;
    float strength = min(1.0, textureStrength * (edgeWash.x + (1.0 - edgeWash.x) * 0.6 * foldWash));
    if (strength <= 0.0 || textureSize(tDabs, 0).x < 2) return light;
    vec2 along = sunWorld.xz + vec2(0.32, 0.45);
    along /= max(0.1, length(along));
    vec3 world = vec3((uv.x - 0.5) * seaSize, seaBase + height * relief, (uv.y - 0.5) * seaSize);
    float reach = min(58.0, edgeWash.y * 0.55 * footprint * olRatio) * bleedScale(world);
    vec2 stepUV = along * reach / seaSize;
    vec2 nearUV = uv - stepUV, farUV = uv + stepUV;
    float a = 0.52 * dot(seaNormal(nearUV, lod) - normal, sunWorld)
            + 0.62 * (textureLod(tSea, nearUV, lod).r - height);
    float b = 0.52 * dot(seaNormal(farUV, lod) - normal, sunWorld)
            + 0.62 * (textureLod(tSea, farUV, lod).r - height);
    float edge = smoothstep(0.04, 0.24, max(abs(a), abs(b)));
    if (edge <= 0.0) return light;
    float unit = 0.0035 / (textureScale * edgeBrush.x);
    float wet = wetness(world, washVariation);
    float ink = dapple(world, unit, footprint, diffusion(wet, washVariation));
    float drag = smoothstep(0.24, 0.74, ink) * 2.0 - 1.0;
    sheenDabs = drag * edge * min(1.0, foldWash * textureStrength);
    float pull = drag > 0.0 ? max(0.0, max(a, b)) : min(0.0, min(a, b));
    return light + clamp(pull, -0.24, 0.24) * abs(drag) * edge * strength * washCoverage(wet);
  }

  vec3 distantShade(float away, float exposed) {
    vec3 ink = cloudStop(1, away);
    vec3 shade = mix(cloudStop(0, away), ink, exposed);
    return openCloudShade(shade, paintAnti, ink, away, exposed);
  }
  float distantBeam(float away, float light, float sun) {
    return mix(sun, cloudTransition(-0.08, 0.62, light, 0.0), away * cloudHalfToneWidth);
  }

  // Continue the low banks under the whole sky. Project in world space so they
  // stay put as the camera moves. At grazing angles one pixel spans many billows.
  vec4 distantSea(vec3 ray, HazeView v, vec4 horizon) {
    vec3 eye = ccViewInv[3].xyz;
    float altitude = eye.y - seaBase;
    if (!seaOn || ray.y >= 0.0 || altitude <= 0.0) return vec4(0.0);
    float down = max(-ray.y, 0.001);
    float dist = altitude / down;
    // There is no deck contribution past the end of the horizon fade.
    if (dist >= 22000.0) return vec4(0.0);
    vec2 p = eye.xz + ray.xz * dist;
    vec2 uv = p / seaSize + 0.5;
    // Keep the first tile aligned with the puffs, then bend the long ridges
    // differently on each repeat.
    vec2 bend = vec2(olNoise(uv * 3.7), olNoise(uv * 4.1 + 17.5)) - 0.5;
    uv += bend * 0.1 * smoothstep(0.5, 0.85, max(abs(p.x), abs(p.y)) / seaSize);
    float footprint = 2.0 * ccProjInv[1][1] * texelSize.y * dist / down;
    float lod = max(0.6, log2(footprint * float(textureSize(tSea, 0).x) / seaSize));
    // Trace toward the base from the tops, interpolating the first crossing.
    // Limit the sideways travel as the view levels out.
    vec2 offset = ray.xz * min(altitude, relief) * 0.5 / ((down + 0.27) * seaSize);
    float height = 1.0, gap = 1.0;
    for (int i = 0; i <= seaSteps; i++) {
      height = 1.0 - float(i) / float(seaSteps);
      float above = height - textureLod(tSea, uv - height * offset, lod).r;
      if (above <= 0.0) {
        height += (-above / (gap - above)) / float(seaSteps);
        break;
      }
      gap = above;
    }
    uv -= height * offset;
    // Light the slope in the active cloud palette. The valleys hold more shade.
    vec3 normal = seaNormal(uv, lod);
    // Carry the same pools of cool light out to the horizon. Use the
    // average height across a bank to group the small bright ripples.
    float bank = textureLod(tSea, uv, max(lod, 4.5)).r;
    float light = dot(normal, sunWorld) * 0.52 + 0.62 * height + 0.28 * (bank - 0.36)
                - 0.34 - 0.11 * sunWorld.y + bend.x * 0.18;
    float away = cloudAway(ray, sunWorld);
    float custom = bandShare(bandCount, awayBandCount, away);
    float sheenDabs = 0.0;
    if (custom < 1.0) light = mix(seaWash(uv, height, lod, footprint, light, normal, sheenDabs), light, custom);
    vec3 crest = cloudStop(3, away);
    vec3 shade = distantShade(away, cloudTransition(-0.46, 0.24, light, 0.0));
    vec3 lit = mix(cloudStop(2, away), crest, cloudHighlight(0.26, 0.65, light, awayBandSoftness(away)));
    float sun = distantBeam(away, light, cloudTransition(0.03, 0.3, light, 0.0));
    vec3 colour = mix(shade, max(shade, lit), sun);
    if (custom > 0.0) {
      float value = cloudBandValue(smoothstep(-0.46, 0.24, light), light, away);
      float pressure;
      colour = mix(colour, cloudBandPaint(value, away, vec3(p.x, seaBase + height * relief, p.y), footprint, true, pressure), custom);
    }
    float sheen = cloudSheen(normal, sunWorld, -ray) * sun;
    // The distant deck has no boundary pass. Use the slope break measured
    // by seaWash and taper to zero at either end of the reflection.
    sheen += skyBrushwork * (1.0 - custom) * sheenDabs * sheen * (1.0 - sheen);
    // The sea uses linear colour, so square the pigment gain.
    colour += max(sheenGain * sheenGain * crest - colour, vec3(0.0)) * sheen;
    colour = cloudInAir(colour, ray, dist, v, horizon, 1.0 - sun);
    return vec4(colour, smoothstep(0.0, 0.16, down) * (1.0 - smoothstep(6000.0, 22000.0, dist)));
  }

  // The skyline has depth of its own, beyond the playable draw limit.
  // Its lower floors disappear into the bank directly underneath them.
  vec4 skylineLayer(vec2 uv, vec3 ray, HazeView v, vec4 horizon, out float d) {
    vec4 data = textureLod(tSkyline, uv, 0.0);
    d = 0.0;
    if (data.a <= 0.001) return vec4(0.0);
    vec3 surface = data.rgb / data.a;
    d = surface.x;
    if (d >= ${SKYLINE_END}.0) return vec4(0.0);
    // Positive values identify cloud banks. Towers store their
    // brightness adjustment below zero, separate from light exposure.
    float light = surface.y, bank = max(surface.z, 0.0);
    float wallValue = 1.0 + min(surface.z, 0.0);
    vec3 p = ccViewInv[3].xyz + ray * d;
    float base = seaBase + relief * textureLod(tSea, p.xz / seaSize + 0.5, 3.0).r;
    float above = p.y - base;
    float opacity = data.a * smoothstep(-40.0, mix(315.0, 145.0, bank), above);
    if (opacity <= 0.001) return vec4(0.0);

    // Let the same watercolour break up the half-tone and highlight
    // boundaries as on the local billows. Leave solid colour untouched.
    float away = cloudAway(ray, sunWorld);
    float custom = bandShare(bandCount, awayBandCount, away);
    if (custom < 1.0 && bank > 0.0 && foldWash * textureStrength > 0.0 && light > -0.12 && light < 0.62 && textureSize(tDabs, 0).x > 1) {
      float foot = 2.0 * ccProjInv[1][1] * texelSize.y * d;
      float edge = smoothstep(-0.12, 0.08, light) * (1.0 - smoothstep(0.41, 0.62, light));
      float ink = dapple(p, 0.002 / (textureScale * edgeBrush.x), foot, 0.0);
      light += 1.35 * (ink - 0.5) * edge * foldWash * textureStrength * bank * (1.0 - custom);
    }
    vec3 shade = distantShade(away, cloudTransition(-0.68, 0.18, light, 0.0));
    vec3 lit = mix(cloudStop(2, away), cloudStop(3, away), cloudHighlight(0.24, 0.58, light, awayBandSoftness(away)));
    float sun = distantBeam(away, light, cloudTransition(0.04, 0.25, light, 0.0));
    vec3 cloud = mix(shade, max(shade, lit), sun);
    if (custom > 0.0 && bank > 0.0) {
      float value = cloudBandValue(smoothstep(-0.68, 0.18, light), light, away);
      float pressure;
      cloud = mix(cloud, cloudBandPaint(value, away, p, 2.0 * ccProjInv[1][1] * texelSize.y * d, true, pressure), custom);
    }
    // Recesses hold cool light. The exposed slabs and strips of concrete
    // facing the sun take the city's tint and distance boost.
    vec3 fill = mix(cloudStop(0, away), cloudStop(1, away), 0.55) * (0.04 + 0.92 * max(light, 0.0));
    vec3 sunlight = hazeBeam * buildingSunGain(hazeBeam, directionalBuildings * away);
    vec3 beam = hazeDaylight * sunlight * max(light - 0.32, 0.0) * (1.0 + distantSunlight);
    vec3 wall = (fill + 0.29 * beam) * skylineTone * wallValue;
    vec3 colour = mix(wall, cloud, bank);
    float contrast = mix(1.0, cloudContrastAt(d), bank);
    float sunShare = bank * cloudSunShare(cloud, v.sky, sun, contrast, d);
    colour = mix(v.sky, colour, mix(contrast, 1.0, sunShare));
    vec4 hazed = litHaze(colour, ray, d, v, (1.0 - sun) * contrast, bank < 0.5, 0.0);
    // The last editable haze key can be well inside the playable city.
    // Keep losing contrast beyond it, through to the last visible ridge.
    float air = smoothstep(3000.0, ${SKYLINE_END}.0, d);
    // Group the far towers against the opposite sky. Use one transmission
    // for the entire face, including the gaps in the concrete, so even
    // grazing sunlight stays brighter than shade after the final grade.
    float ridge = smoothstep(2300.0, 5100.0, d) * (1.0 - bank) * directionalBuildings * away;
    hazed.rgb = mix(horizon.rgb, hazed.rgb, 1.0 / (1.0 + 8.0 * ridge));
    hazed.a = mix(1.0, hazed.a, bank);
    colour = mix(cloudAtHorizon(hazed, horizon, d, contrast, sunShare), horizon.rgb, air);
    opacity *= 1.0 - smoothstep(13500.0, ${SKYLINE_END}.0, d);
    return vec4(colour, opacity);
  }

  // Only trace the height field where it is visible through the skyline.
  vec4 distantView(vec2 uv, vec3 ray, HazeView v, vec4 horizon, out float dist) {
    dist = 0.0;
    if (!seaOn) return vec4(0.0);
    vec4 ridge = skylineLayer(uv, ray, v, horizon, dist);
    if (ridge.a >= 1.0) return ridge;
    vec4 sea = distantSea(ray, v, horizon);
    float coverage = ridge.a + sea.a * (1.0 - ridge.a);
    float share = ridge.a / max(coverage, 1e-6);
    float deck = (ccViewInv[3].y - seaBase) / max(-ray.y, 0.001);
    dist = mix(deck, dist, share);
    return vec4(mix(sea.rgb, ridge.rgb, share), coverage);
  }

  // Uncovered samples at a silhouette see sky. After dusk take the physical sky from a nearby sky
  // pixel when possible. By day the painted sky is available directly along this ray.
  vec3 backgroundAt(vec2 uv, vec3 ray, vec3 skyCol) {
    if (paintDay > 0.999 && paintOn > 0.5) return paintedSky(ray, vec3(0.0, 1.0, 0.0), sunWorld, true);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec4 sample_ = texture(inputBuffer, uv + vec2(i, j) * texelSize);
      if (sample_.a == 0.0) return sample_.rgb;
    }
    return skyCol;
  }

  // Resolve partial pixels in a compressed range. In linear HDR a single sunlit sample already
  // saturates the tone curve, making the edge look luminous and snap by a whole pixel.
  vec3 resolveEdge(vec3 bg, vec3 fg, float coverage) {
    if (coverage <= 0.0) return bg;
    if (coverage >= 1.0) return fg;
    vec3 a = 1.0 / (max(bg, 0.0) + resolveKnee);
    vec3 b = 1.0 / (max(fg, 0.0) + resolveKnee);
    return 1.0 / mix(a, b, coverage) - resolveKnee;
  }

  float cloudWeight(float front, vec3 ray) {
    float weight = 1.0 - distanceFade(front);
    if (seaOn) weight *= 1.0 - seaEdge(ccViewInv[3].xyz + ray * front, front, -ray.y);
    return weight;
  }

  vec4 hazeCloud(vec4 cl, vec4 data, float front, float weight, vec3 ray, HazeView v, vec4 horizon) {
    if (cl.a <= 0.001 || weight <= 0.0) return vec4(0.0);
    cl.rgb = cl.a * cloudInAir(cl.rgb / cl.a, ray, front, v, horizon, data.z / max(data.a, 0.001));
    return cl * weight;
  }

  #ifndef SKIP_PIGMENT
  // Follow a change of paint on one surface. The silhouette and overlapping
  // banks have their own depth-driven brush below.
  vec3 brushColour(vec2 uv, vec3 ray, vec3 colour, vec4 data) {
    float metres = cloudFront(data);
    float strength = skyBrushwork * textureStrength;
    #ifdef NEAR_PAINT
      strength *= nearbyDetail(metres);
    #endif
    if (strength <= 0.0 || textureSize(tDabs, 0).x <= 1) return colour;

    // Keep a small readable stroke when the six-metre brush projects
    // to only a couple of pixels. Let it taper away at the horizon.
    float footprint = 2.0 * ccProjInv[1][1] * metres / cloudSize.y;
    float minimum = 6.5 * (1.0 - smoothstep(2200.0, 3600.0, metres));
    float radius = min(0.045 * cloudSize.y, max(minimum, 6.0 * textureScale / max(footprint, 0.001))) * colourReach(data);
    float opacity = colourStrokeOpacity * smoothstep(2.0, 7.0, radius) * boundaryPaint(metres);
    if (opacity <= 0.0) return colour;

    // Measure the original tones. A dab from the fold wash must never
    // turn into a new boundary or steer a longer stroke.
    vec4 base = textureLod(tBasePigment, uv, 0.0);
    if (base.a < 0.999) return colour;
    const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
    vec2 axis = vec2(cos(0.47), -sin(0.47));
    vec2 gradient = vec2(0.0);
    vec3 hi = vec3(0.0), lo = vec3(0.0);
    for (int i = 0; i < 4; ++i) {
      vec2 q = uv + axis * radius * (i % 2 == 0 ? 1.0 : 0.79) / cloudSize;
      vec4 tap = textureLod(tCloudDist, q, 0.0);
      float gap = abs(tap.x - metres * tap.a);
      float same = smoothstep(0.94, 1.0, tap.a) * (1.0 - smoothstep(0.5, 1.5, gap / max(data.y + tap.y, 1.0)));
      vec4 paint = textureLod(tBasePigment, q, 0.0);
      vec3 delta = (paint.rgb - base.rgb * paint.a) * same;
      gradient += axis * dot(delta, luma);
      if (dot(delta - hi, luma) > 0.0) hi = delta;
      if (dot(delta - lo, luma) < 0.0) lo = delta;
      axis = vec2(axis.y, -axis.x);
    }
    float range = dot(hi - lo, luma);
    float middle = max(dot(base.rgb + 0.5 * (lo + hi), luma), 1e-5);
    float coherence = length(gradient) / max(range, 1e-6);
    opacity *= smoothstep(0.025, 0.23, range / middle) * smoothstep(0.25, 1.0, coherence);
    if (opacity <= 0.0) return colour;

    // Locate the half-tone along the normal, then refine the position
    // on the scale of a bristle. Opacity never changes the brush path.
    vec2 stepUV = normalize(gradient) * radius / cloudSize;
    vec4 level = vec4(luma, -middle) / max(range, 0.36 * middle);
    float across = 0.0;
    for (int i = 0; i < 6; ++i) {
      vec4 tap = textureLod(tBasePigment, uv + stepUV * ((float(i) - 2.5) / 3.0), 0.0);
      across += clamp(dot(tap, level), -0.5, 0.5) / 3.0;
    }
    vec2 root = uv - stepUV * across;
    for (int i = 0; i < 4; ++i) {
      vec4 tap = textureLod(tBasePigment, root + stepUV * ((float(i) - 1.5) * 0.095), 0.0);
      across += 0.095 * clamp(dot(tap, level), -0.5, 0.5);
    }
    vec3 p = (ccViewInv[3].xyz + ray * metres) / textureScale;
    float lod = log2(max(1.0, footprint * float(textureSize(tDabs, 0).x) / (100.0 * textureScale)));
    float load = smoothstep(0.38, 0.67, textureLod(tDabs, p / 340.0, max(1.4, lod - 2.0)).r);
    float along = across + 0.09 * log2(middle);
    float pressure = contourPaint(p, along, lod);
    // Filter the tips as they shrink, then pick up wider bristles on
    // the same colour break. Never rescale world coordinates in flight.
    float farBrush = smoothstep(1.25, 3.0, footprint / textureScale);
    if (farBrush > 0.0) {
      float broad = contourPaint(p * 0.35, along, max(0.0, lod - 1.5));
      pressure = mix(pressure, clamp(1.6 * broad, -1.0, 1.0), farBrush);
    }
    float shift = pressure * mix(0.37, 0.66, load) * min(1.15, sqrt(1.5 * strength));
    float ink = smoothstep(-0.5, 0.5, across + shift);
    return mix(colour, base.rgb + mix(lo, hi, ink), opacity * min(1.0, 1.65 * strength));
  }

  // Find the rim of a nearby puff against another bank. All measurements
  // here use coverage and depth. The two paints are lit separately below.
  void brushJoin(vec2 uv, vec4 data, inout vec3 overlap) {
    float centre = cloudFront(data);
    float radius = 2.5 * foldRadius.y;
    float strength = min(1.0, edgeWash.x * textureStrength) * min(1.0, 1.65 * skyBrushwork * puffBlend);
    strength *= smoothstep(2.0, 12.0, radius);
    if (strength <= 0.0 || textureSize(tDabs, 0).x <= 1) return;

    vec2 inward = vec2(0.0);
    float nearest = centre, farthest = centre, coverage = data.a;
    for (int i = 0; i < 8; ++i) {
      float angle = float(i) * 0.7853982;
      vec2 dir = vec2(cos(angle), sin(angle));
      vec4 tap = textureLod(tCloudDist, uv + dir * radius / cloudSize, 0.0);
      coverage = min(coverage, tap.a);
      if (coverage <= 0.75) return; // paintFringe handles open sky.
      float d = cloudFront(tap);
      nearest = min(nearest, d);
      farthest = max(farthest, d);
      inward += dir * (centre - d);
    }
    float gap = farthest - nearest;
    float span = max(max(2.5, 0.025 * min(nearest, 300.0)), 0.012 * nearest);
    if (nearest >= 3000.0 || gap <= span) return;
    // Fade when a ring tap crosses the sky or two contours meet. A hard
    // switch here would remove the entire stroke as a single sample moves.
    strength *= smoothstep(0.4, 1.0, length(inward) / gap);
    if (strength <= 0.0) return;

    // Integrate the near layer along the normal to locate the crossing.
    // Refine at the tip so a moving edge slides between the coarse taps.
    vec2 stepUV = normalize(inward) * radius / cloudSize;
    float across = 0.0;
    for (int i = 0; i < 6; ++i) {
      float d = cloudFront(textureLod(tCloudDist, uv + stepUV * ((float(i) - 2.5) / 3.0), 0.0));
      across += (0.5 - smoothstep(0.22, 0.78, (d - nearest) / gap)) / 3.0;
    }
    vec2 root = uv - stepUV * across;
    for (int i = 0; i < 4; ++i) {
      float d = cloudFront(textureLod(tCloudDist, root + stepUV * ((float(i) - 1.5) * 0.095), 0.0));
      across += (0.5 - smoothstep(0.22, 0.78, (d - nearest) / gap)) * 0.095;
    }
    root = uv - stepUV * across;
    vec2 frontUV = root + stepUV * 0.24, backUV = root - stepUV * 0.24;
    vec4 front = textureLod(tCloudDist, frontUV, 0.0), back = textureLod(tCloudDist, backUV, 0.0);
    float metres = cloudFront(front);
    float jump = cloudFront(back) - metres;
    // On a continuous slope these two taps span only 24% of the depth
    // range. Require a step concentrated at the root of the brush.
    // Use the front depth on both sides. Scaling each half by the
    // surface underneath it leaves a second rim behind the stroke.
    strength *= smoothstep(28.0, 74.0, metres) * (1.0 - smoothstep(850.0, 3000.0, metres));
    #ifdef NEAR_PAINT
      strength *= nearbyDetail(metres);
    #endif
    strength *= smoothstep(0.30, 0.60, jump / gap) * smoothstep(span, 2.2 * span, jump);
    strength *= smoothstep(0.75, 1.0, min(coverage, min(front.a, back.a)));
    if (strength <= 0.0) return;
    // Hand off the narrow fringe to the wider stroke at opaque joins.
    overlap.z *= 1.0 - smoothstep(0.0, 0.5, strength);
    float shade = smoothstep(0.65, 0.98, min(front.z, back.z));

    // Read the same wash controls as the outer silhouette. Anchor them on
    // the front layer so both sides of the stroke share its width and gaps.
    vec3 wash = fringePaint(frontUV).gba / front.a;
    float wet = wash.y;
    float width = mix(min(0.5, 3.0 / radius), 1.0, clamp(wash.z, 0.0, 1.0));
    // Taper a drying brush before it lifts off so the last bristles
    // still carry the full colour of the puff.
    float load = mix(1.0, washCoverage(wet), washVariation);
    // Two shaded layers share a broad base even when the brush runs dry.
    width = mix(0.58, 1.15, shade) * mix(0.66 * shade, 1.0, width);
    // Limit the physical width on distant puffs. A page-width stroke
    // would otherwise reach across a whole small bank from both sides.
    float foot = 2.0 * ccProjInv[1][1] * metres / cloudSize.y;
    width *= min(1.0, 46.0 / max(radius * foot, 0.001));
    across /= width * mix(0.68, 1.0, load);
    strength *= mix(0.85 * shade, 1.0, smoothstep(0.0, 0.19, load)) * (1.0 - smoothstep(0.5, 0.94, abs(across)));
    if (strength <= overlap.z) return;
    // The wider overlap brush can hold detail farther than the sky rim.
    float bristles = pigmentPressure(wash.x);
    float detail = contourWeight(metres, nearest) * (1.0 - smoothstep(850.0, 1750.0, metres));
    if (detail > 0.0) {
      vec3 world = contourPoint(frontUV, metres);
      float scale = textureScale * edgeBrush.x;
      float lod = log2(max(1.0, foot * float(textureSize(tDabs, 0).x) / (100.0 * scale))
                       + 0.6 * edgeBlur(world) + 0.28 * diffusion(wet, washVariation));
      bristles = mix(bristles, contourPaint(world / scale, across * 0.42 / scale, lod), detail);
    }
    float soft = mix(0.46, 0.94, shade);
    float ink = smoothstep(-soft, soft, across + 0.12 * (1.0 - shade) + mix(0.50, 0.23, shade) * bristles);
    float cover = clamp((cloudFront(back) - centre) / jump, 0.0, 1.0);
    // Carry paint in either direction, accounting for the part of the
    // rim already covered by the foreground in the antialiased image.
    float pull = ink - cover;
    float amount = strength * abs(pull) / max(pull > 0.0 ? 1.0 - cover : cover, 0.001);
    if (amount > overlap.z) overlap = vec3(pull > 0.0 ? frontUV : backUV, amount);
  }
  #endif

  // The sky behind everything and the light of the mist across a whole ray
  // depend on its direction alone.
  vec3 rayAt(vec2 uv) {
    vec4 vp = ccProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    return normalize((ccViewInv * vec4(vp.xyz / vp.w, 0.0)).xyz);
  }
  vec3 skyAlong(vec3 ray) {
    vec3 skyCol = hazeColour;
    if (paintOn > 0.5) skyCol = mix(hazeColour, paintedGradient(ray, vec3(0.0, 1.0, 0.0), sunWorld), paintDay);

    #ifdef CLOUD_VOLUME
      if (paintOn < 0.5) {
        float azimuth = dot(ray.xz, ray.xz) > 1e-9 ? (atan(ray.z, ray.x) - skyAzimuth) / 6.28318530718 + 0.5 : 0.5;
        float h = max(0., ray.y);
        skyCol = textureLod(tSkyView, vec2(azimuth, h), 0.).rgb + skyScatter * (1. - 0.55 * h);
        skyCol *= atmosphereTint;
        skyCol = skyWithEdits(skyCol, ray, vec3(0., 1., 0.), sunWorld, h);
      }
    #endif
    return skyCol;
  }
  HazeView viewAlong(vec3 ray, vec3 skyCol) {
    HazeView v = hazeView(ray, skyCol);
    #ifdef CLOUD_VOLUME
      // Sky irradiance supplies the diffuse mist light. The ray march
      // already accounts for the warm light scattered by the sun.
      // The low deck reflects illumination from both hemispheres.
      // A vertical view through mist sees little of the bright horizon.
      vec3 fill = (0.61 * hazeFill + 0.39 * hazeBelow) / hazeExposure;
      v.bank = mix(fill, cloudStop(1, 0.), 0.43);
      v.bank = mix(v.bank, cloudHazeTint.rgb / hazeExposure, 0.045 * cloudHazeTint.a);
      v.upper = v.sky;
    #endif
    return v;
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    // Sample the same sky behind clouds and city. Only open sky sees the disc.
    vec3 ray = rayAt(uv);
    #ifdef SKY_RAYS
      vec3 skyCol = textureLod(tRaySky, uv, 0.).rgb;
    #else
      vec3 skyCol = skyAlong(ray);
    #endif
    float coverage = inputColor.a;
    float surfaceShade = 0.;
    #ifdef CLOUD_VOLUME
      // Only fully covered pixels carry a sunlight estimate. Never
      // treat a bright subpixel edge as additional sky coverage.
      coverage = min(1., 2. * inputColor.a);
      surfaceShade = 1. - max(0., 2. * inputColor.a - 1.);
    #endif
    float here = distAt(uv, surfaceDepth(uv, depth, coverage));
    float fade = distanceFade(here);
    vec3 overlap = vec3(0.0);
    #ifdef CLOUD_VOLUME
    vec4 cl = textureLod(tClouds, uv, 0.0);
    vec4 data = textureLod(tCloudDist, uv, 0.0);
    // Only the colour difference uses the finer brush grid. Keep
    // coverage and layer depths on their native optical samples.
    vec4 change = textureLod(tBasePigment, uv, 0.) * smoothstep(0.5, 0.72, data.a);
    cl.rgb = max(vec3(0.), cl.rgb + change.rgb);
    data.z = clamp(data.z + change.a, 0., data.a);
    vec4 front = textureLod(tCloudNear, uv, 0.);
    // Finish a billow on the display grid, after filtering. Use the same
    // cutoff as hazeCloud so the thin outer wash can't leave a second rim.
    float footprint = fwidth(cl.a);
    if (cl.a > 0.001 && cl.a < 1.) {
      float press = min(1., skyBrushwork * 1.5) * min(1., textureStrength);
      vec2 mark = front.ba / max(data.a, 0.001);
      float dry = smoothstep(0.05, 0.55, mark.y);
      float distanceM = data.x / max(data.a, 0.001);
      dry *= smoothstep(45., 160., distanceM) * (1. - smoothstep(2600., 4700., distanceM));
      float curl = cl.a + cl.a * (1. - cl.a) * clamp(0.78 * mark.x, -0.58, 0.58);
      // Tighten only the driest strokes. Keep a pixel of transition on
      // steep edges and carry the tip a little farther into thin cloud.
      float firm = smoothstep(0.24, 0.68, mark.y);
      float width = mix(0.24, clamp(0.56 * footprint, 0.065, 0.24), firm);
      float cut = smoothstep(0.44 - width, 0.44 + width, curl + 0.045 * firm);
      cl *= mix(1., cut / cl.a, mix(0.67, 0.90, firm) * press * dry);
    }
    vec4 layers = splitCloud(data, front.rg);
    #else
    // The outer taps decide whether a filter can contribute. Wider
    // brushes always take the full path. Reserve one texel for filtering.
    vec4 bounds = texelFetch(tEdgeBounds, ivec2(uv * cloudSize) / ${EDGE_TILE}, 0);
    bool sky = bounds.y == 0.0;
    bool solid = bounds.x == 1.0;
    float ratio = olRatio * max(cloudSize.x * texelSize.x, cloudSize.y * texelSize.y);
    const float margin = ${EDGE_TILE - 1}.0;
    // A distant silhouette takes the longest stroke.
    float farReach = edgeWash.y * ${SOFT_REACH * (1 + FAR_BRUSH) * RIM_MOST}.0;
    bool silhouette = !(sky || solid) || softEdge * ${RIM_MOST.toFixed(1)} * ratio > margin;
    // An opaque wall nearer than every contact sample receives no cloud.
    // Mixed silhouettes, dissolves and wide brushes still take the full path.
    bool blocked = solid && !silhouette && bounds.y >= -1.0 && coverage == 1.0 && fade == 0.0
      && here + 1.0 < bounds.z && max(farReach, 3.0 * olWidth) * ratio <= margin;
    vec4 dc = vec4(0.0), cl = vec4(0.0), data = vec4(0.0), layers = vec4(0.0);
    if (!blocked) {
      vec4 cc = texture(tClouds, uv);
      dc = texture(tCloudDist, uv);
      cl = cc;
      data = dc;
      vec2 front = foreground(uv);
      float own = cloudFront(dc);
      float grow = rimGrowAround(uv, own);
      if (softEdge > 0.0 && silhouette) softenCloud(uv, grow, cl, data, front);
      #ifndef SKIP_PIGMENT
      if (!sky) smudge(uv, cl, data, front);
      #endif
      float wash = 0.0;
      #ifndef SKIP_PIGMENT
      #ifdef NEAR_PAINT
        if (bounds.z < nearDetailRange.y || farReach * ratio > margin)
      #endif
      wash = min(1.0, edgeWash.x * textureStrength);
      // At full coverage, a wash only reaches from a nearer bank and
      // pencil only marks a farther neighbour. Test each direction against
      // this pixel, leaving headroom below the 8% and 10% shader thresholds.
      // Keep the layered wash on the sky samples of a partial wall pixel.
      bool wet = solid && coverage < 1.0 && dc.x - bounds.z > 0.075 * min(dc.x, 520.0);
      if (wash > 0.0 && (silhouette || wet || farReach * ratio > margin)) {
        float nearWash = wash;
        // A near bank's rim is laid from the flooded edge, on both sides.
        if (own < ${RIM_DISTANCE.toFixed(1)}) ownNearRim(uv, own, wash, cl, data, front);
        else paintFringe(uv, rimScale(own), 6e4, wash, cl, data, front, overlap);
        nearRim(uv, own, coverage < 1.0, nearWash, cl, data, front, overlap);
      }
      if (coverage < 1.0 && dc.a > 0.75) brushJoin(uv, dc, overlap);
      #endif
      #ifndef SKIP_INK
      // The largest pencil is 2.5 times its width with another 20% of wobble.
      // At full coverage no neighbour can add ink. With darkening off the
      // pencil would blend the original colour and depth back into themselves.
      bool pencil = olDark > 0.0 || cc.a < 1.0 || cl.a < 1.0;
      bool ink = solid && -bounds.w - dc.x > 0.095 * dc.x;
      #ifdef NEAR_INK
        pencil = pencil && (bounds.z < nearDetailRange.y || 3.0 * olWidth * ratio > margin);
      #endif
      if (olWidth > 0.0 && pencil && (silhouette || ink || 3.0 * olWidth * ratio > margin)) outlineCloud(uv, ray, cc, dc, wash, cl, data, front);
      #endif
      layers = splitCloud(data, front);
    }
    #endif
    #ifdef CLOUD_VOLUME
      float band = 1.0 - smoothstep(0.055, 0.24, abs(ray.y));
    #else
      float band = paintOn * paintDay * (1.0 - smoothstep(0.095, 0.265, abs(ray.y)));
    #endif
    // Resolve contact before tracing the air. A fully covered wall in
    // front of both layers needs no lighting from the hidden cloud column.
    float farWeight = cloudWeight(layers.y, ray);
    float nearWeight = layers.z > 0.0 ? cloudWeight(layers.x, ray) : farWeight;
    float opacity = cl.a > 0.001 ? cl.a * mix(farWeight, nearWeight, layers.z) : 0.0;
    float visible = 0.0, fogPath = here;
    if (coverage > 0.0 && opacity > 0.0) {
      float back, span = max(data.y / max(data.a, 0.001), 1.0);
      visible = mix(cloudContact(uv, data, layers, here, span, back), 1.0, fade);
      #ifdef CLOUD_VOLUME
        // Let the low bank tint a wall rising out of it. Height above
        // the local deck controls the falloff, but a distant bank behind
        // a detached tower cannot colour it. Use each layer's own depth.
        vec3 foot = ccViewInv[3].xyz + ray * here;
        if (seaOn && here > 65. && visible < 1. && foot.y < seaBase + relief + 240.
            && min(layers.x, layers.y) < here + 620.) {
          float top = seaBase + relief * textureLod(tSea, foot.xz / seaSize + 0.5, 2.).r;
          float collar = 1. - smoothstep(-18., 240., foot.y - top);
          float reach = smoothstep(65., 610., here);
          vec2 gap = layers.xy - here;
          vec2 wash = 1. - smoothstep(vec2(0.), vec2(620.), gap);
          float share = dot(wash, layers.zw) * (0.92 * reach * collar);
          // Preserve actual foreground coverage and count it only once.
          visible = max(visible, share);
        }
      #endif
      // If all nearby depths belong to the masked background, a surviving sample is in front.
      if (coverage < 1.0 && back > 0.0 && here > back) {
        visible = 0.0;
        // Pencil tips can overhang the wall. Without a surface depth,
        // skip distance haze but keep the local fog up to the cloud front.
        fogPath = layers.x;
        here = 0.0;
        fade = 0.0;
      }
    }

    // Opaque foreground clouds can hide even the horizon. A low contrast
    // setting can dissolve them into its colour before horizonStart.
    // The two fades in cloudContrastAt bottom out at contrast squared.
    // At 0.35 or more this stays above cloudAtHorizon's 0.12 dissolve.
    HazeView v = viewAlong(ray, skyCol);
    vec4 mist = vec4(0.0);
    bool background = coverage < 1.0 || fade > 0.0;
    float seaCutoff = 1.0;
    bool opaqueSky = opacity == 1.0;
    #ifdef CLOUD_VOLUME
      // Only open sky attenuates the entire distant view by 1 - cl.a.
      // Even one covered MSAA sample can show a wall between cloud layers.
      if (coverage == 0.0) {
        seaCutoff = distantViewCutoff;
        opaqueSky = opacity >= seaCutoff;
      }
    #endif
    // Sky mist is a background layer too. Still light the entire column
    // if a distant cloud needs the horizon colour for its own paint.
    bool hidesHorizon = coverage == 0.0 && opaqueSky && overlap.z <= 0.001
      && max(layers.x, layers.y) <= horizonStart && distantCloudContrast >= 0.35;
    bool needsHorizon = band > 0.0;
    #ifdef CLOUD_VOLUME
      // A distant bank can disappear in mist even above the horizon band.
      needsHorizon = needsHorizon || (opacity > 0.0 && max(layers.x, layers.y) > horizonStart);
    #endif
    if ((background && opacity < seaCutoff) || (needsHorizon && !hidesHorizon && (background || here > horizonStart)))
      #ifdef SKY_RAYS
        mist = textureLod(tRayMist, uv, 0.);
      #else
        mist = skyMist(v, ray);
      #endif
    vec4 horizon = vec4(mix(skyCol, mist.rgb, mist.a), band);
    vec4 farCloud = vec4(0.0), nearCloud = vec4(0.0);
    if (coverage < 1.0 || visible > 0.0) {
      #ifndef SKIP_PIGMENT
        if (colourStrokeOpacity > 0.0 && data.a >= 0.999) cl.rgb = brushColour(uv, ray, cl.rgb, data);
      #endif
      #if defined(FAST_LAYERS) || defined(NEAR_LAYERS)
        // Merge the lighting distances, keeping both depths for contact.
        float mean = mix(layers.y, layers.x, layers.z);
        vec2 depths = vec2(mean);
        #ifdef NEAR_LAYERS
          // Short ranges can end inside the two-layer band.
          if (layers.z > 0.0) depths = mix(depths, layers.xy, nearbyDetail(layers.x));
        #endif
        vec4 paint = hazeCloud(cl, data, depths.y, 1.0, ray, v, horizon);
        farCloud = paint * farWeight;
        nearCloud = paint * nearWeight;
        #ifdef NEAR_LAYERS
          if (depths.x != depths.y) nearCloud = hazeCloud(cl, data, depths.x, nearWeight, ray, v, horizon);
        #endif
      #elif defined(MERGE_CLOUD_AIR)
        // Two folds of one bank share a column of air. Its light is close
        // to linear over the gap, so the weighted distance stands for both.
        bool apart = layers.z > 0.0 && layers.y - layers.x > 0.12 * layers.x;
        vec4 paint = hazeCloud(cl, data, apart ? layers.y : mix(layers.y, layers.x, layers.z), 1.0, ray, v, horizon);
        farCloud = paint * farWeight;
        nearCloud = apart ? hazeCloud(cl, data, layers.x, nearWeight, ray, v, horizon) : paint * nearWeight;
      #else
        farCloud = hazeCloud(cl, data, layers.y, farWeight, ray, v, horizon);
        nearCloud = layers.z > 0.0 ? hazeCloud(cl, data, layers.x, nearWeight, ray, v, horizon) : farCloud;
      #endif
    }
    cl = mix(farCloud, nearCloud, layers.z);
    #ifndef SKIP_PIGMENT
    if (overlap.z > 0.001 && coverage < 1.0) {
      vec4 fg = textureLod(tClouds, overlap.xy, 0.0);
      vec4 fd = textureLod(tCloudDist, overlap.xy, 0.0);
      smudge(overlap.xy, fg, fd, foreground(overlap.xy));
      float front = cloudFront(fd);
      fg = hazeCloud(fg, fd, front, cloudWeight(front, ray), ray, v, horizon);
      cl = cl * (1.0 - fg.a * overlap.z) + fg * overlap.z;
    }
    #endif

    // MSAA coverage is independent of which sample won the depth resolve. The uncovered samples always
    // see the cloud. For the covered samples, fade the cloud into the surface over the puff's own scale.
    float seaDist = 0.0;
    vec4 sea = cl.a < seaCutoff && background ? distantView(uv, ray, v, horizon, seaDist) : vec4(0.0);
    vec3 scene = inputColor.rgb;
    vec3 fogInk = v.fog;
    if (coverage > 0.0) {
      // A wall between the layers receives just the foreground share.
      vec4 cover = nearCloud * min(visible, layers.z) + farCloud * max(0.0, visible - layers.z);
      if (cover.a < 1.0) {
        scene = litHaze(scene, ray, here, v, surfaceShade, true, fade).rgb;
        scene = mix(horizonPaint(scene, horizon, here), horizon.rgb, fade * band);
        scene = mix(scene, sea.rgb, sea.a * fade);
      }
      if (cover.a > 0.0) scene = resolveEdge(scene, cover.rgb / cover.a, cover.a);
      #ifndef CLOUD_VOLUME
        scene = mix(scene, fogInk, cloudFogAmount(ccViewInv[3].xyz, ray, fogPath));
      #endif
    }
    if (coverage < 1.0) {
      vec3 bg = coverage > 0.0 ? backgroundAt(uv, ray, skyCol) : inputColor.rgb;
      bg = mix(bg, mist.rgb, mist.a);
      bg = mix(bg, sea.rgb, sea.a);
      bg = bg * (1.0 - cl.a) + cl.rgb;
      #ifndef CLOUD_VOLUME
        bg = mix(bg, fogInk, cloudFogAmount(ccViewInv[3].xyz, ray, 6e4));
      #endif
      scene = resolveEdge(bg, scene, coverage);
    }
    // (Nor a NaN on to the bloom, which would spread it over everything.)
    if (any(isnan(scene)) || any(isinf(scene))) scene = vec3(0.0);
    // Coverage is resolved. Carry sharpness to the optional blur passes,
    // using the visible clouds' distance even in front of a much farther wall.
    float blur = 0.0;
    if (hazeHasBlur) {
      float eyeY = ccViewInv[3].y;
      float seaBlur = sea.a * hazeBlur(seaDist, eyeY, ray, v.away);
      float cloudBlur = hazeBlur(layers.y, eyeY, ray, v.away);
      if (layers.z > 0.0) cloudBlur = mix(cloudBlur, hazeBlur(layers.x, eyeY, ray, v.away), layers.z);
      float covered = mix(hazeBlur(here, eyeY, ray, v.away), seaBlur, fade);
      blur = mix(mix(seaBlur, cloudBlur, cl.a), mix(covered, cloudBlur, cl.a * visible), coverage);
    }
    outputColor = vec4(scene, 1.0 - blur);
  }`;

/** Tiling billowy noise: inverted Worley at a few frequencies, summed. */
function worleyTexture(N: number, cells: number[], weights: number[], seed: number, slopes = false) {
  const out = new Float32Array(N * N * N);
  cells.forEach((C, octave) => {
    const rnd = random(seed + octave * 101);
    const pts = new Float32Array(C * C * C * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rnd();
    for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const px = ((x + 0.5) / N) * C, py = ((y + 0.5) / N) * C, pz = ((z + 0.5) / N) * C;
      const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
      let best = 9;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx, iy = cy + dy, iz = cz + dz;
        const wx = ((ix % C) + C) % C, wy = ((iy % C) + C) % C, wz = ((iz % C) + C) % C;
        const o = ((wz * C + wy) * C + wx) * 3;
        const qx = ix + pts[o] - px, qy = iy + pts[o + 1] - py, qz = iz + pts[o + 2] - pz;
        const d = qx * qx + qy * qy + qz * qz;
        if (d < best) best = d;
      }
      out[(z * N + y) * N + x] += weights[octave] * (1 - Math.min(1, Math.sqrt(best)));
    }
  });
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  // Store centred differences alongside the height so lighting a second
  // scale of folds still costs only two texture reads. Wrap at each tile face.
  const channels = slopes ? 4 : 1, data = new Uint8Array(out.length * channels);
  const scale = 255 / (hi - lo);
  for (let i = 0; i < out.length; i++) {
    data[i * channels] = Math.round((out[i] - lo) * scale);
    if (!slopes) continue;
    for (let axis = 0, step = 1; axis < 3; axis++, step *= N) {
      const at = Math.floor(i / step) % N;
      const next = i + (at === N - 1 ? 1 - N : 1) * step;
      const prev = i - (at === 0 ? 1 - N : 1) * step;
      data[i * channels + axis + 1] = Math.round(127.5 + 0.5 * (out[next] - out[prev]) * scale);
    }
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = slopes ? THREE.RGBAFormat : THREE.RedFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
