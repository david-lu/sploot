import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { FADE_FROM, FADE_TO, PAINTED_SKY_GLSL } from './paintsky';
import { bakePuffs, puffsOf, type Card, type Puff, type PuffField, type PuffMeta } from './puffs';
import type { Cloud } from './world';
// (sploot's dry-brush grain, the one its strokes and monet's are drawn with: the clouds' rough edges and shadows drag along it.)
import charcoalUrl from '../../src/brushes/charcoal.png?url';
import { random } from './world';

/**
 * soar's own clouds: the volumes it was drawing before takram (raymarched through a coverage map made from the
 * world's cloud blocks, eaten into by billowy Worley noise, lit by Beer's law with a few octaves of multiple
 * scattering and a dual-lobe phase, shadowed by the buildings), now lit by takram's sun and sky and set into its
 * picture. takram's own clouds are one planet-wide layer shaped by a weather map, made to be seen from far off;
 * these are the heaps she flies past and through.
 *
 * Three effects, for pmndrs' postprocessing:
 * - CloudShadowEffect (before the aerial perspective): the clouds' shadows on the world, the sun's share of the
 *   light taken off where the cloud between a point and the sun is thick.
 * - CloudsEffect (after it): marches the clouds at a lower resolution against the depth, averages them over frames
 *   (reprojected, clamped to their neighbours), and lays them over the finished picture, upsampled against the
 *   depth (so a building's edge in front of a cloud stays sharp), seen through the haze in front of them; and the
 *   same haze on the world, thickening to the draw distance.
 */

const CX = 256, CY = 112, CZ = 256;

export interface CloudLight { sun: THREE.Color; top: THREE.Color; bottom: THREE.Color; horizon: THREE.Color }

/** The coverage map and the noise, shared by both effects. */
export class CloudField {
  readonly cover: THREE.Data3DTexture;
  readonly shape = worleyTexture(64, [4, 8, 16], [0.6, 0.28, 0.12], 11);
  readonly detail = worleyTexture(32, [3, 6, 12], [0.55, 0.3, 0.15], 17);
  readonly min: THREE.Vector3;
  readonly max: THREE.Vector3;
  readonly floorLow: number;
  readonly floorHigh: number;
  /** The clouds as the Ghibli look draws them: clusters of round puffs, baked into a distance field (puffs.ts). */
  readonly puffs: THREE.Data3DTexture;
  readonly puffMin: THREE.Vector3;
  readonly puffMax: THREE.Vector3;
  /** The Ghibli Cloud blend's cards for the same clouds (puffs.ts), grown with the puffs so they're where they are. */
  readonly cards: Card[] = [];
  /** The same puffs as balls to draw (the Ghibli look's own way: see BALL_FRAG), cloud by cloud, biggest first. */
  readonly balls: Balls;
  private readonly puffField: PuffField;
  /** How deep in a puff a point is: 0 outside, 0.5 on its surface, 1 well inside (the baked field, its nearest cell). */
  puffAt(x: number, y: number, z: number): number {
    const f = this.puffField;
    const i = Math.floor(((x - f.min[0]) / (f.max[0] - f.min[0])) * f.nx), j = Math.floor(((y - f.min[1]) / (f.max[1] - f.min[1])) * f.ny), k = Math.floor(((z - f.min[2]) / (f.max[2] - f.min[2])) * f.nz);
    if (i < 0 || j < 0 || k < 0 || i >= f.nx || j >= f.ny || k >= f.nz) return 0;
    return f.data[(k * f.nx + i) * f.ny + j] / 255;
  }
  /** The field's uniforms, one set shared by the clouds and their shadows (so they're the same clouds). */
  readonly uniforms: Record<string, THREE.Uniform>;
  constructor(boxes: readonly Cloud[]) {
    const { cover, min, max } = coverage(boxes);
    this.cover = cover; this.min = min; this.max = max;
    // (No sea of cloud carried on to the horizon: the sky goes on all the way down. The sea's puffs, the boxes
    // lying low, are in the coverage map with the rest, under the world only.)
    void boxes;
    this.floorLow = this.floorHigh = 1e9;
    const meta: PuffMeta = { cloud: [], form: [] };
    const list = puffsOf(boxes, 11, this.cards, meta);
    const pf = bakePuffs(list);
    this.balls = ballData(list, meta);
    // (Stored y fastest, so it's laid out as y by x by z: sampled .yxz.)
    const t = new THREE.Data3DTexture(pf.data, pf.ny, pf.nx, pf.nz);
    t.format = THREE.RedFormat;
    // (With mips: the shadows read it coarsely, far along the sun's way.)
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
    t.unpackAlignment = 1;
    this.puffField = pf;
    t.needsUpdate = true;
    this.puffs = t;
    this.puffMin = new THREE.Vector3(...pf.min);
    this.puffMax = new THREE.Vector3(...pf.max);
    this.uniforms = fieldUniforms(this);
  }
}

/** The look of the clouds (the options' Clouds section). */
export interface CloudLook { density: number; billow: number; wisps: number; forward: number; wind: number; resolution: number; steps: number; smoothing: number }

const FIELD_GLSL = /* glsl */ `
  uniform highp sampler3D tCover, tShape, tDetail, tPuff;
  uniform vec3 boundsMin, boundsMax, puffMin, puffMax;
  uniform float floorLow, floorHigh, cloudTime, densityScale, billow, wisps, wind, puffOn;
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
  const float SIGMA = 0.07;
  /** How much of the sun gets through the clouds to p. */
  float sunThrough(vec3 p, vec3 sunDir) {
    if (puffOn > 0.5) {
      // (The puffs: all the way up through them, some 8 km, in steps that grow; each step read from the field
      // averaged over about its own length (its mips), so no cloud between two samples is missed, and the shadow's
      // edge is softer the further its cloud is.)
      float od = 0.0, s = 18.0, at = 0.0;
      for (int j = 0; j < 18; j++) {
        vec3 uvw = (p + sunDir * (at + 0.5 * s) - puffMin) / (puffMax - puffMin);
        if (uvw.y > 1.0 && sunDir.y > 0.0) break;
        if (all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0))))
          od += clamp((textureLod(tPuff, uvw.yxz, log2(max(s / 22.0, 1.0))).r - 0.3) / 0.4, 0.0, 1.0) * s;
        at += s;
        s *= 1.32;
      }
      return exp(-od * SIGMA * densityScale);
    }
    float od = 0.0, s = 25.0, at = 0.0;
    for (int j = 0; j < 7; j++) {
      at += s;
      vec3 q = p + sunDir * at;
      float cov = coverAt(q);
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
  constructor(private cam: THREE.PerspectiveCamera, field: CloudField, private sunDir: THREE.Vector3) {
    super('CloudShadowEffect', /* glsl */ `
      precision highp sampler3D;
      ${FIELD_GLSL}
      uniform mat4 csProjInv, csViewInv;
      uniform vec3 csSun;
      uniform float sunShare, csFar, cloudShade;
      uniform highp sampler2DShadow tPlayer;
      uniform mat4 playerViewProj;
      uniform float playerOn, playerBias;
      /** How much of the sun gets past her to p (her own small shadow map, softened over a few texels). */
      float pastPlayer(vec3 p) {
        if (playerOn < 0.5) return 1.0;
        vec4 c = playerViewProj * vec4(p, 1.0);
        vec3 sc = c.xyz / c.w * 0.5 + 0.5;
        if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
        float d = sc.z - playerBias, o = 1.5 / float(textureSize(tPlayer, 0).x), lit = 0.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) lit += texture(tPlayer, vec3(sc.xy + vec2(x, y) * o, d));
        return lit / 9.0;
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        if (depth >= 1.0 || sunShare <= 0.0) return;
        vec4 v = csProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec3 p = (csViewInv * vec4(v.xyz / v.w, 1.0)).xyz;
        float d = length(v.xyz / v.w);
        // The sun that reaches this point: past the clouds (softened: their edges are thin, and light scatters in
        // under them) and past her. One share of the light taken off for both, so under a cloud she casts none.
        float sun = d > csFar ? 1.0 : mix(1.0, sunThrough(p + csSun * 2.0, csSun), cloudShade);
        sun *= pastPlayer(p);
        outputColor.rgb *= mix(1.0, sun, sunShare);
      }`, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        ...field.uniforms,
        csProjInv: new THREE.Uniform(new THREE.Matrix4()), csViewInv: new THREE.Uniform(new THREE.Matrix4()),
        csSun: new THREE.Uniform(new THREE.Vector3()), sunShare: new THREE.Uniform(0.7), csFar: new THREE.Uniform(8000), cloudShade: new THREE.Uniform(0.62),
        tPlayer: new THREE.Uniform(null), playerViewProj: new THREE.Uniform(new THREE.Matrix4()), playerOn: new THREE.Uniform(0), playerBias: new THREE.Uniform(0.0004),
      })),
    });
  }
  u(name: string) { return this.uniforms.get(name)!; }
  override update(_r: THREE.WebGLRenderer, _i: THREE.WebGLRenderTarget, dt = 0) {
    this.u('csProjInv').value.copy(this.cam.projectionMatrixInverse);
    this.u('csViewInv').value.copy(this.cam.matrixWorld);
    this.u('csSun').value.copy(this.sunDir).normalize();
    this.u('csFar').value = this.cam.far;
    void dt;
  }
}

/** Floats to a ball: where, its radii, its flat base's height (or far below) and a seed, the centre and extent of the form it's shaded by. */
const BALL_STRIDE = 14;
export interface Balls { data: Float32Array; radius: Float32Array; start: Int32Array; count: Int32Array; at: Float32Array }
function ballData(puffs: readonly Puff[], meta: PuffMeta): Balls {
  const n = puffs.length, R = new Float32Array(n);
  for (let i = 0; i < n; i++) R[i] = Math.max(puffs[i].rx, puffs[i].ry, puffs[i].rz);
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => meta.cloud[a] - meta.cloud[b] || R[b] - R[a]);
  const data = new Float32Array(n * BALL_STRIDE), radius = new Float32Array(n);
  const start: number[] = [], count: number[] = [], at: number[] = [];
  let last = -1, lo = [0, 0, 0], hi = [0, 0, 0];
  const close = () => {
    if (!start.length) return;
    const c = start.length - 1, cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = (lo[2] + hi[2]) / 2;
    at[c * 4] = cx; at[c * 4 + 1] = cy; at[c * 4 + 2] = cz; at[c * 4 + 3] = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  };
  order.forEach((i, k) => {
    const p = puffs[i], c = meta.cloud[i], o = k * BALL_STRIDE, r = R[i];
    if (c !== last) { close(); last = c; start.push(k); count.push(0); lo = [1e9, 1e9, 1e9]; hi = [-1e9, -1e9, -1e9]; }
    count[count.length - 1]++;
    // (As far as its roughening can push it out.)
    const e = r * 1.5;
    lo[0] = Math.min(lo[0], p.x - e); lo[1] = Math.min(lo[1], p.y - e); lo[2] = Math.min(lo[2], p.z - e);
    hi[0] = Math.max(hi[0], p.x + e); hi[1] = Math.max(hi[1], p.y + e); hi[2] = Math.max(hi[2], p.z + e);
    data[o] = p.x; data[o + 1] = p.y; data[o + 2] = p.z; data[o + 3] = p.rx; data[o + 4] = p.ry; data[o + 5] = p.rz;
    data[o + 6] = Math.max(p.base, -1e6); data[o + 7] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    for (let j = 0; j < 6; j++) data[o + 8 + j] = meta.form[c * 6 + j];
    radius[k] = r;
  });
  close();
  return { data, radius, start: Int32Array.from(start), count: Int32Array.from(count), at: Float32Array.from(at) };
}

/** A ball of triangles (an icosahedron, its edges divided), its corners shared. */
function ballGeometry(detail: number): { position: Float32Array; index: number[] } {
  const g = new THREE.IcosahedronGeometry(1, detail), src = g.getAttribute('position').array as ArrayLike<number>;
  const seen = new Map<string, number>(), position: number[] = [], index: number[] = [];
  for (let i = 0; i < src.length; i += 3) {
    const key = `${Math.round(src[i] * 1e4)},${Math.round(src[i + 1] * 1e4)},${Math.round(src[i + 2] * 1e4)}`;
    let k = seen.get(key);
    if (k === undefined) { k = position.length / 3; seen.set(key, k); position.push(src[i], src[i + 1], src[i + 2]); }
    index.push(k);
  }
  g.dispose();
  return { position: Float32Array.from(position), index };
}
/** The balls' four finenesses (their edges' divisions), how many of each can be drawn, and how big on the screen (its radius, in pixels) a ball's to be for each. */
const BALL_LODS = [{ detail: 0, cap: 220000, px: 2.5 }, { detail: 1, cap: 110000, px: 9 }, { detail: 3, cap: 30000, px: 30 }, { detail: 7, cap: 6000, px: 120 }];

/** The clouds themselves, marched, averaged and laid over the finished picture with the haze. */
export class CloudsEffect extends Effect {
  private readonly cloudRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
  private readonly history = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false }));
  private readonly cloudMat: THREE.RawShaderMaterial;
  private readonly resolveMat: THREE.RawShaderMaterial;
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly dissolveMat: THREE.RawShaderMaterial;
  private lastWasCards = false;
  private fresh = true;
  private inCloud = 0;
  /** True when the last frame's clouds were the cards (their distances are then weighted by their alpha). */
  cardsDrawn = false;
  private frame = 0;
  private size = new THREE.Vector2(1, 1);
  /** How many cloud pixels to a page pixel, each way. */
  scale = 0.5;
  /** The light the clouds are lit by (main.ts sets it from takram's sun and sky light each frame). */
  readonly light: CloudLight = { sun: new THREE.Color(1, 1, 1), top: new THREE.Color(0.3, 0.35, 0.45), bottom: new THREE.Color(0.2, 0.2, 0.22), horizon: new THREE.Color(0.5, 0.55, 0.65) };
  /**
   * The Ghibli look (the Ghibli Cloud blend's shading, on these volumes): its toon ramp, its blue gradient (the
   * bottoms) and its white one (the lit tops), as scene values that come out of the tone curve as its colours
   * (takram.ts works them out each frame). Off: lit physically.
   */
  readonly toon = { on: true, ramp: [0, 1, 2, 3].map(() => new THREE.Color()), blue: new THREE.Color(), white: new THREE.Color() };
  /** The buildings' shadows fall on the clouds too (the sun's shadow map), when there is one. */
  shadowLight: THREE.DirectionalLight | null = null;
  /**
   * Drawn as the Ghibli Cloud blend draws its cloud: cards (its own, baked: the normal it shades with and its alpha),
   * one to each core of a cloud, turned to the camera and lit as its material lights them. Off: the volumes (the
   * puffs, in the Ghibli look; the billows, in the realistic one).
   */
  cardsOn = true;
  /**
   * Drawn as balls: each puff a real ball of triangles in the world, its surface roughened by noise, lit not by its
   * own roundness but by the whole cloud's smooth form (so a cloud's one mass of light and one of shadow, lumpy only
   * along its edges), its rim feathered. No order to them: they hide each other by depth. (With cardsOn.)
   */
  ballsOn = true;
  private ballRT: THREE.WebGLRenderTarget | null = null;
  private readonly ballScene = new THREE.Scene();
  private readonly ballMat: THREE.RawShaderMaterial;
  private readonly ballFixMat: THREE.RawShaderMaterial;
  private readonly ballLods: { geo: THREE.InstancedBufferGeometry; buf: THREE.InstancedInterleavedBuffer; mesh: THREE.Mesh; n: number }[] = [];
  private ballSeen = new Uint32Array(1);
  private readonly ballProj = new THREE.Matrix4();
  /** How many balls were drawn last frame, coarsest to finest. */
  ballCounts = [0, 0, 0, 0];
  private readonly cardGeo = new THREE.InstancedBufferGeometry();
  private readonly cardMat: THREE.RawShaderMaterial;
  private readonly prepMat: THREE.RawShaderMaterial;
  private readonly cardScene = new THREE.Scene();
  private readonly cardAt: THREE.InstancedBufferAttribute;
  private readonly cardSize: THREE.InstancedBufferAttribute;
  private readonly cardMacro: THREE.InstancedBufferAttribute;
  private readonly cardExtent: THREE.InstancedBufferAttribute;
  private readonly cardOrder: Int32Array;
  private readonly cardKey: Uint16Array;
  private readonly cardSorted: Int32Array;
  private cardFlat: Float32Array | null = null;

  constructor(private cam: THREE.PerspectiveCamera, private field: CloudField, private sunDir: THREE.Vector3) {
    super('SoarCloudsEffect', COMPOSITE_GLSL, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        tClouds: new THREE.Uniform(null), tCloudDist: new THREE.Uniform(null), cloudSize: new THREE.Uniform(new THREE.Vector2(1, 1)),
        ccProjInv: new THREE.Uniform(new THREE.Matrix4()), ccViewInv: new THREE.Uniform(new THREE.Matrix4()),
        hazeColour: new THREE.Uniform(new THREE.Color()), hazeBeta: new THREE.Uniform(4e-5), hazeFar: new THREE.Uniform(7000),
        sunWorld: new THREE.Uniform(new THREE.Vector3(0, 1, 0)), inCloud: new THREE.Uniform(0), cloudFog: new THREE.Uniform(new THREE.Color()),
        olWidth: new THREE.Uniform(0), olByDist: new THREE.Uniform(0.7), olDark: new THREE.Uniform(0.35), olGrain: new THREE.Uniform(0.5), olRatio: new THREE.Uniform(1), tOlBrush: new THREE.Uniform(null),
      })),
    });
    for (const t of [...this.cloudRT.textures, ...this.history.flatMap((h) => h.textures)]) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    this.cloudRT.textures[1].minFilter = this.cloudRT.textures[1].magFilter = THREE.NearestFilter;
    for (const h of this.history) h.textures[1].minFilter = h.textures[1].magFilter = THREE.NearestFilter;
    const uniforms: Record<string, THREE.IUniform> = {
      ...field.uniforms,
      tDepth: { value: null },
      projInv: { value: new THREE.Matrix4() }, viewInv: { value: new THREE.Matrix4() },
      camPos: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() },
      sunColour: { value: this.light.sun }, skyColour: { value: this.light.top }, groundColour: { value: this.light.bottom },
      fogFar: { value: 7000 }, frame: { value: 0 }, forward: { value: 0.6 }, stepScale: { value: 1 },
      tShadow: { value: null }, shadowMatrix: { value: new THREE.Matrix4() },
      toonRamp: { value: [0, 1, 2, 3].map(() => new THREE.Color()) }, toonBlue: { value: new THREE.Color() }, toonWhite: { value: new THREE.Color() },
    };
    this.cloudMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, uniforms, vertexShader: QUAD_VERT, fragmentShader: CLOUD_FRAG, depthTest: false, depthWrite: false });
    this.dissolveMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: CARD_DISSOLVE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tCur: { value: this.cloudRT.textures[0] }, tCurDist: { value: this.cloudRT.textures[1] }, tHist: { value: null }, tHistDist: { value: null },
        projInv: { value: new THREE.Matrix4() }, viewInv: { value: new THREE.Matrix4() }, prevViewProj: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() }, fresh: { value: 1 },
      },
    });
    this.resolveMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tCur: { value: this.cloudRT.textures[0] }, tCurDist: { value: this.cloudRT.textures[1] }, tHist: { value: null }, tHistDist: { value: null },
        projInv: { value: new THREE.Matrix4() }, viewInv: { value: new THREE.Matrix4() }, prevViewProj: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() }, texel: { value: new THREE.Vector2() }, fresh: { value: 1 }, smoothing: { value: 0.9 },
      },
      vertexShader: QUAD_VERT, fragmentShader: RESOLVE_FRAG, depthTest: false, depthWrite: false,
    });
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    // The cards: a quad, instanced, its corners turned to the camera in the vertex shader.
    const n = field.cards.length;
    this.cardGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.cardGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.cardAt = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.cardSize = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.cardMacro = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.cardExtent = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, n) * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.cardGeo.setAttribute('aCentre', this.cardMacro);
    this.cardGeo.setAttribute('aExtent', this.cardExtent);
    this.cardGeo.setAttribute('aAt', this.cardAt);
    this.cardGeo.setAttribute('aSize', this.cardSize);
    this.cardGeo.instanceCount = 0;
    this.cardOrder = new Int32Array(n);
    this.cardKey = new Uint16Array(n);
    this.cardSorted = new Int32Array(n);
    const cardUniforms: Record<string, THREE.IUniform> = {
      tCard: { value: null }, tDepth: { value: null },
      projInv: uniforms.projInv, camPos: uniforms.camPos, sunDir: uniforms.sunDir, cloudSize: { value: new THREE.Vector2(1, 1) },
      camUp: { value: new THREE.Vector3(0, 1, 0) }, daylight: { value: 1 }, fogFar: uniforms.fogFar, cardShade: { value: 1 },
      tShadow: uniforms.tShadow, shadowMatrix: uniforms.shadowMatrix,
      toonRamp: uniforms.toonRamp, toonBlue: uniforms.toonBlue, toonWhite: uniforms.toonWhite,
    };
    this.cardMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: cardUniforms, vertexShader: CARD_VERT, fragmentShader: CARD_FRAG,
      depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.prepMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: { tDepth: cardUniforms.tDepth, projInv: uniforms.projInv },
      vertexShader: QUAD_VERT, fragmentShader: CARD_PREP_FRAG, depthTest: false, depthWrite: false,
    });
    // The balls: four finenesses of one, each instanced from its own list (filled each frame with what's in sight).
    this.ballMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BALL_VERT, fragmentShader: BALL_FRAG, alphaToCoverage: true,
      uniforms: {
        viewProj: { value: new THREE.Matrix4() }, focal: { value: 1000 }, shadowFar: { value: 1000 }, tDetail: uniforms.tDetail, tPuff: uniforms.tPuff, puffMin: uniforms.puffMin, puffMax: uniforms.puffMax, tDepth: cardUniforms.tDepth,
        projInv: uniforms.projInv, camPos: uniforms.camPos, sunDir: uniforms.sunDir, cloudSize: cardUniforms.cloudSize,
        daylight: cardUniforms.daylight, fogFar: uniforms.fogFar, cardShade: cardUniforms.cardShade,
        tShadow: uniforms.tShadow, shadowMatrix: uniforms.shadowMatrix, toonRamp: uniforms.toonRamp,
        tBrush: { value: null }, roughEdge: { value: 0 }, brushShadow: { value: 0 }, cloudAO: { value: 0 }, brushSoft: { value: 1 }, edgeSoft: { value: 0.5 }, cloudBounce: { value: 0 }, bounceColour: { value: new THREE.Color(1, 0.9, 0.8) },
      },
    });
    // (The brush's grain, tiled: see `paint`.)
    new THREE.TextureLoader().load(charcoalUrl, (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.NoColorSpace;
      t.anisotropy = 4;
      this.ballMat.uniforms.tBrush.value = t;
      this.uniforms.get('tOlBrush')!.value = t;
    });
    this.ballFixMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: BALL_FIX_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tCur: { value: null }, tCurDist: { value: null }, tDepth: cardUniforms.tDepth, projInv: uniforms.projInv },
    });
    for (const lod of BALL_LODS) {
      const g = ballGeometry(lod.detail), geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(g.position, 3));
      geo.setIndex(g.index);
      const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(lod.cap * BALL_STRIDE), BALL_STRIDE).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
      geo.setAttribute('iAt', new THREE.InterleavedBufferAttribute(buf, 3, 0));
      geo.setAttribute('iRad', new THREE.InterleavedBufferAttribute(buf, 3, 3));
      geo.setAttribute('iBase', new THREE.InterleavedBufferAttribute(buf, 2, 6));
      geo.setAttribute('iFormC', new THREE.InterleavedBufferAttribute(buf, 3, 8));
      geo.setAttribute('iFormE', new THREE.InterleavedBufferAttribute(buf, 3, 11));
      geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, this.ballMat);
      mesh.frustumCulled = false;
      this.ballScene.add(mesh);
      this.ballLods.push({ geo, buf, mesh, n: 0 });
    }
    this.ballSeen = new Uint32Array(field.balls.start.length);
    const cardMesh = new THREE.Mesh(this.cardGeo, this.cardMat);
    cardMesh.frustumCulled = false;
    this.cardScene.add(cardMesh);
  }

  /**
   * The Ghibli balls painted rougher, as monet paints her (with sploot's dry-brush grain, src/brushes/charcoal.png):
   * `edge`, their outlines as monet's character's are (SkinnedLayer's rough and ragged): cut hard instead of faded,
   * broken by dry-brush gaps where they turn edge-on and bitten into in notches a few pixels deep (0: as they were;
   * 1: as monet's; up to 2); `shadow`, the change from the shadow into the light (and the dark into the shadow) dragged
   * on in the brush's streaks across a wider band instead of a smooth gradient (0: as it was; 1: dragged; up to 2),
   * each streak's edge as soft as `soft` (0: hard, each pixel one value or the other; 1: soft as a wet brush; 2: softer
   * still, the streaks melting into the plain blend); `occlusion`, ambient occlusion between them: darker where other cloud crowds close
   * round a ball (in the crevices between billows, and where one heap tucks under another; 0: none, 1: as tuned);
   * `bounce`, light thrown back into the darkest of the shadow side (0: none; 1: as tuned).
   */
  paint(edge: number, shadow: number, occlusion = 0, soft = 1, bounce = 0) {
    this.ballMat.uniforms.cloudBounce.value = Math.max(bounce, 0);
    this.ballMat.uniforms.brushSoft.value = Math.min(Math.max(soft, 0), 2);
    this.ballMat.uniforms.roughEdge.value = Math.max(edge, 0);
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

  /** How soft the clouds' edges are (0: as they were; 1: their rims fade out over about twice as wide). */
  setEdgeSoftness(soft: number) { this.ballMat.uniforms.edgeSoft.value = Math.min(Math.max(soft, 0), 1.5); }

  /** The bounce light's colour (a scene value: main.ts solves the picked screen colour through the tone curve). */
  setBounceColour(c: THREE.Color) { (this.ballMat.uniforms.bounceColour.value as THREE.Color).copy(c); }

  /** The clouds as last drawn: their colour (premultiplied, its alpha how much cloud) and their distances. */
  get drawn() { return { colour: this.u('tClouds').value as THREE.Texture | null, dist: this.u('tCloudDist').value as THREE.Texture | null }; }

  /** The blend's card, baked (rgb: the normal it shades with, in the card's frame; a: its alpha). */
  setCardTexture(t: THREE.Texture) { this.cardMat.uniforms.tCard.value = t; }

  /**
   * The cards in sight, far to near (they're laid over each other, not depth-tested among themselves): out to the
   * draw distance, in front of the camera.
   */
  private placeCards(cam: THREE.PerspectiveCamera, eye: THREE.Vector3) {
    const far = this.cloudMat.uniforms.fogFar.value as number;
    // (Their places and reaches flat in one array, made once: this runs every frame over tens of thousands.)
    if (!this.cardFlat) {
      const cards = this.field.cards, f = this.cardFlat = new Float32Array(cards.length * 4);
      cards.forEach((c, i) => { f[i * 4] = c.x; f[i * 4 + 1] = c.y; f[i * 4 + 2] = c.z; f[i * 4 + 3] = Math.max(c.w, c.h) * 1.42; });
    }
    FRUSTUM.setFromProjectionMatrix(VP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const pl = PLANES;
    for (let k = 0; k < 6; k++) { const q = FRUSTUM.planes[k]; pl[k * 4] = q.normal.x; pl[k * 4 + 1] = q.normal.y; pl[k * 4 + 2] = q.normal.z; pl[k * 4 + 3] = q.constant; }
    const f = this.cardFlat, n = f.length / 4, ex = eye.x, ey = eye.y, ez = eye.z, seen = this.cardOrder, key = this.cardKey;
    // In sight: within the draw distance and the camera's view. Then far to near, by a counting sort on distance
    // (a few metres' buckets: finer than their overlaps need).
    const BUCKETS = 2048, count = COUNTS.fill(0), scale = (BUCKETS - 1) / Math.max(far, 1);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4, x = f[o], y = f[o + 1], z = f[o + 2], rad = f[o + 3];
      const dx = x - ex, dy = y - ey, dz = z - ez, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d - rad > far) continue;
      let out = false;
      for (let k = 0; k < 24; k += 4) if (pl[k] * x + pl[k + 1] * y + pl[k + 2] * z + pl[k + 3] < -rad) { out = true; break; }
      if (out) continue;
      const b = Math.min(BUCKETS - 1, (d * scale) | 0);
      seen[m] = i; key[m] = b; count[b]++; m++;
    }
    // (Far first: each bucket's place counted down from the far end.)
    let at0 = 0;
    for (let b = BUCKETS - 1; b >= 0; b--) { const c = count[b]; count[b] = at0; at0 += c; }
    const order = this.cardSorted;
    for (let k = 0; k < m; k++) order[count[key[k]]++] = seen[k];
    const cards = this.field.cards;
    const at = this.cardAt.array as Float32Array, sz = this.cardSize.array as Float32Array, mc = this.cardMacro.array as Float32Array, me = this.cardExtent.array as Float32Array;
    for (let k = 0; k < m; k++) {
      const c = cards[order[k]];
      at[k * 3] = c.x; at[k * 3 + 1] = c.y; at[k * 3 + 2] = c.z;
      sz[k * 4] = c.w; sz[k * 4 + 1] = c.h; sz[k * 4 + 2] = c.flip; sz[k * 4 + 3] = c.base;
      mc[k * 3] = c.cx; mc[k * 3 + 1] = c.cy; mc[k * 3 + 2] = c.cz;
      me[k * 3] = c.ex; me[k * 3 + 1] = c.ey; me[k * 3 + 2] = c.ez;
    }
    this.cardAt.clearUpdateRanges(); this.cardAt.addUpdateRange(0, m * 3); this.cardAt.needsUpdate = true;
    this.cardSize.clearUpdateRanges(); this.cardSize.addUpdateRange(0, m * 4); this.cardSize.needsUpdate = true;
    this.cardMacro.clearUpdateRanges(); this.cardMacro.addUpdateRange(0, m * 3); this.cardMacro.needsUpdate = true;
    this.cardExtent.clearUpdateRanges(); this.cardExtent.addUpdateRange(0, m * 3); this.cardExtent.needsUpdate = true;
    this.cardGeo.instanceCount = m;
  }

  /**
   * The balls in sight into their lists: cloud by cloud (nearest first, so the near hide the far before those are
   * shaded), each cloud's balls by how big they'd be on the screen: the finest for the biggest, none for those
   * under a few pixels.
   */
  private placeBalls(cam: THREE.PerspectiveCamera, eye: THREE.Vector3, focal: number) {
    const far = this.cloudMat.uniforms.fogFar.value as number, B = this.field.balls;
    FRUSTUM.setFromProjectionMatrix(VP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const pl = PLANES;
    for (let k = 0; k < 6; k++) { const q = FRUSTUM.planes[k]; pl[k * 4] = q.normal.x; pl[k * 4 + 1] = q.normal.y; pl[k * 4 + 2] = q.normal.z; pl[k * 4 + 3] = q.constant; }
    const at = B.at, nc = B.start.length, seen = this.ballSeen, ex = eye.x, ey = eye.y, ez = eye.z;
    let m = 0;
    const q = 131071 / Math.max(far * 1.2, 1);
    for (let c = 0; c < nc; c++) {
      const o = c * 4, x = at[o], y = at[o + 1], z = at[o + 2], rad = at[o + 3];
      const dx = x - ex, dy = y - ey, dz = z - ez, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d - rad > far) continue;
      let out = false;
      for (let k = 0; k < 24; k += 4) if (pl[k] * x + pl[k + 1] * y + pl[k + 2] * z + pl[k + 3] < -rad) { out = true; break; }
      if (out) continue;
      // (Its distance and which it is in one number, to sort by.)
      seen[m++] = Math.min(131071, (d * q) | 0) * 32768 + (c & 32767);
    }
    seen.subarray(0, m).sort();
    const lods = this.ballLods, counts = [0, 0, 0, 0], data = B.data, radius = B.radius;
    for (let k = 0; k < m; k++) {
      const c = seen[k] % 32768, o = c * 4;
      const dx = at[o] - ex, dy = at[o + 1] - ey, dz = at[o + 2] - ez;
      const D = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) - at[o + 3], 30) / focal;
      let i = B.start[c];
      const end = i + B.count[c];
      for (let l = 3; l >= 0 && i < end; l--) {
        const cut = BALL_LODS[l].px * D;
        let j = i;
        while (j < end && radius[j] >= cut) j++;
        const room = BALL_LODS[l].cap - counts[l], n = Math.min(j - i, room);
        if (n > 0) {
          (lods[l].buf.array as Float32Array).set(data.subarray(i * BALL_STRIDE, (i + n) * BALL_STRIDE), counts[l] * BALL_STRIDE);
          counts[l] += n;
        }
        i = j;
      }
    }
    for (let l = 0; l < 4; l++) {
      const L = lods[l];
      L.geo.instanceCount = counts[l]; L.mesh.visible = counts[l] > 0;
      if (counts[l] > 0) { L.buf.clearUpdateRanges(); L.buf.addUpdateRange(0, counts[l] * BALL_STRIDE); L.buf.needsUpdate = true; }
    }
    this.ballCounts = counts;
  }

  private u(name: string) { return this.uniforms.get(name)!; }

  /** The clouds' look: density, billow size (m), wisps, silver lining, wind, resolution, step quality, smoothing. */
  setLook(o: CloudLook) {
    const u = this.cloudMat.uniforms;
    u.densityScale.value = o.density; u.billow.value = o.billow; u.wisps.value = o.wisps; u.forward.value = o.forward; u.wind.value = o.wind;
    u.stepScale.value = 1 / o.steps;
    this.resolveMat.uniforms.smoothing.value = o.smoothing;
    if (o.resolution !== this.scale) { this.scale = o.resolution; this.fresh = true; }
  }
  /** The haze: how thick (per metre) and where everything's gone into it (the draw distance). */
  setHaze(beta: number, far: number) { this.u('hazeBeta').value = beta; this.u('hazeFar').value = far; this.cloudMat.uniforms.fogFar.value = far; }

  override setDepthTexture(depthTexture: THREE.Texture) { this.cloudMat.uniforms.tDepth.value = depthTexture; this.cardMat.uniforms.tDepth.value = depthTexture; }
  override setSize(w: number, h: number) { this.size.set(w, h); }

  override update(r: THREE.WebGLRenderer, _input: THREE.WebGLRenderTarget, dt = 0) {
    // (The cards at the page's full resolution: they're cheap, and crisp-edged. With \`sharp\`, at the screen's own:
    // on a sharp screen, two by two of its pixels to each of the page's, a page pixel's cloud shows as a block.)
    const cards = this.cardsOn && this.toon.on && (this.ballsOn || !!this.cardMat.uniforms.tCard.value);
    this.cardsDrawn = cards;
    const cam = this.cam, k = (cards ? 1 : this.scale) / (this.sharp ? 1 : r.getPixelRatio());
    const cw = Math.max(1, Math.round(this.size.x * k)), ch = Math.max(1, Math.round(this.size.y * k));
    if (this.cloudRT.width !== cw || this.cloudRT.height !== ch) {
      this.cloudRT.setSize(cw, ch);
      for (const hh of this.history) hh.setSize(cw, ch);
      this.fresh = true;
    }
    cam.updateMatrixWorld();
    const u = this.cloudMat.uniforms;
    u.projInv.value.copy(cam.projectionMatrixInverse);
    u.viewInv.value.copy(cam.matrixWorld);
    u.camPos.value.setFromMatrixPosition(cam.matrixWorld);
    u.sunDir.value.copy(this.sunDir).normalize();
    this.u('sunWorld').value.copy(this.sunDir).normalize();
    u.cloudTime.value += dt;
    u.frame.value = this.frame++ % 1024;
    const shadow = this.shadowLight?.castShadow ? this.shadowLight.shadow : undefined;
    const map = shadow?.map?.depthTexture ?? null;
    if (!!map !== 'SHADOWS' in this.cardMat.defines) {
      if (map) this.cardMat.defines.SHADOWS = ''; else delete this.cardMat.defines.SHADOWS;
      this.cardMat.needsUpdate = true;
    }
    if (!!map !== 'SHADOWS' in this.cloudMat.defines) {
      if (map) this.cloudMat.defines.SHADOWS = ''; else delete this.cloudMat.defines.SHADOWS;
      this.cloudMat.needsUpdate = true;
    }
    u.tShadow.value = map;
    if (shadow) u.shadowMatrix.value.copy(shadow.matrix);
    // (The Ghibli look draws the puffs; the realistic one the coverage and its billows. Shared with the shadows.)
    this.field.uniforms.puffOn.value = this.toon.on ? 1 : 0;
    if (this.toon.on !== 'TOON' in this.cloudMat.defines) {
      if (this.toon.on) this.cloudMat.defines.TOON = ''; else delete this.cloudMat.defines.TOON;
      this.cloudMat.needsUpdate = true;
    }
    this.toon.ramp.forEach((c, i) => (u.toonRamp.value as THREE.Color[])[i].copy(c));
    u.toonBlue.value.copy(this.toon.blue);
    u.toonWhite.value.copy(this.toon.white);

    const target = r.getRenderTarget(), autoClear = r.autoClear;
    r.autoClear = true;
    if (cards) {
      // The cards: first what's behind them (nothing, and how far the world is there), then them over it.
      const cu = this.cardMat.uniforms;
      cu.cloudSize.value.set(cw, ch);
      cu.camUp.value.set(0, 1, 0).applyQuaternion(cam.quaternion);
      // (After sunset the light's still from where the sun went down, weaker: the clouds keep their shape.)
      cu.daylight.value = 0.55 + 0.45 * THREE.MathUtils.smoothstep(this.sunDir.y / Math.max(this.sunDir.length(), 1e-6), -0.04, 0.1);
      cu.cardShade.value = Math.pow(Math.max(u.densityScale.value as number, 0.1), -0.9);
      // (In a cloud: its fog. The cards themselves are gone that close.)
      const cp = u.camPos.value as THREE.Vector3;
      const deep = THREE.MathUtils.smoothstep(this.field.puffAt(cp.x, cp.y, cp.z), 0.4, 0.75);
      this.inCloud += (deep - this.inCloud) * Math.min(1, dt * 6 + (this.fresh ? 1 : 0));
      this.u('inCloud').value = this.inCloud;
      this.u('cloudFog').value.copy(this.toon.ramp[2]);
      if (this.ballsOn) {
        // The balls, into a target of their own with a depth buffer (they hide each other by it) and four samples
        // a pixel (their feathered rims are how many of the four they cover).
        if (!this.ballRT) this.ballRT = new THREE.WebGLRenderTarget(cw, ch, { type: THREE.HalfFloatType, count: 2, depthBuffer: true, samples: 4 });
        if (this.ballRT.width !== cw || this.ballRT.height !== ch) this.ballRT.setSize(cw, ch);
        const focal = (ch / 2) / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
        this.ballMat.uniforms.focal.value = focal;
        if (shadow) this.ballMat.uniforms.shadowFar.value = (shadow.camera as THREE.OrthographicCamera).right;
        this.placeBalls(cam, u.camPos.value, focal);
        // (Their own near plane, metres out: the depth buffer's fineness spent on the kilometres the clouds are at.)
        const P = this.ballProj.copy(cam.projectionMatrix), near = 4, farZ = cam.far;
        P.elements[10] = -(farZ + near) / (farZ - near); P.elements[14] = (-2 * farZ * near) / (farZ - near);
        (this.ballMat.uniforms.viewProj.value as THREE.Matrix4).multiplyMatrices(P, cam.matrixWorldInverse);
        if (!!map !== 'SHADOWS' in this.ballMat.defines) {
          if (map) this.ballMat.defines.SHADOWS = ''; else delete this.ballMat.defines.SHADOWS;
          this.ballMat.needsUpdate = true;
        }
        const clearAlpha = r.getClearAlpha();
        r.getClearColor(CLEAR);
        r.setClearColor(0x000000, 0);
        r.setRenderTarget(this.ballRT);
        r.clear(true, true, false);
        r.autoClear = false;
        r.render(this.ballScene, cam);
        r.setClearColor(CLEAR, clearAlpha);
        // (Then as the cards leave theirs: colour with how much cloud, and the distances, the sky's where there's none.)
        const next = this.history[0], f = this.ballFixMat.uniforms;
        f.tCur.value = this.ballRT.textures[0]; f.tCurDist.value = this.ballRT.textures[1];
        this.quad.material = this.ballFixMat;
        r.setRenderTarget(next);
        r.render(this.quadScene, this.quadCam);
        r.setRenderTarget(target);
        r.autoClear = autoClear;
        this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        this.fresh = true; this.lastWasCards = false;
        this.u('tClouds').value = next.textures[0];
        this.u('tCloudDist').value = next.textures[1];
        this.u('cloudSize').value.set(cw, ch);
        this.u('ccProjInv').value.copy(cam.projectionMatrixInverse);
        this.u('ccViewInv').value.copy(cam.matrixWorld);
        this.u('hazeColour').value.copy(this.light.horizon);
        return;
      }
      this.placeCards(cam, u.camPos.value);
      this.quad.material = this.prepMat;
      r.setRenderTarget(this.cloudRT);
      r.render(this.quadScene, this.quadCam);
      r.autoClear = false;
      r.render(this.cardScene, cam);
      // Cards are laid one over another far to near, so where two that overlap change places as the camera moves,
      // their overlap would change all at once (a pop). So what's changed suddenly from the frame before (moved to
      // where it was on the screen then) is let change over a few frames; what hasn't is left as drawn, crisp.
      const [prev, next] = this.frame % 2 ? this.history : [this.history[1], this.history[0]];
      const v = this.dissolveMat.uniforms;
      v.tHist.value = prev.textures[0]; v.tHistDist.value = prev.textures[1];
      v.projInv.value.copy(cam.projectionMatrixInverse); v.viewInv.value.copy(cam.matrixWorld);
      v.prevViewProj.value.copy(this.prevViewProj);
      v.camPos.value.setFromMatrixPosition(cam.matrixWorld);
      v.fresh.value = this.fresh || !this.lastWasCards ? 1 : 0;
      this.quad.material = this.dissolveMat;
      r.autoClear = true;
      r.setRenderTarget(next);
      r.render(this.quadScene, this.quadCam);
      r.setRenderTarget(target);
      r.autoClear = autoClear;
      this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.fresh = false; this.lastWasCards = true;
      this.u('tClouds').value = next.textures[0];
      this.u('tCloudDist').value = next.textures[1];
      this.u('cloudSize').value.set(cw, ch);
      this.u('ccProjInv').value.copy(cam.projectionMatrixInverse);
      this.u('ccViewInv').value.copy(cam.matrixWorld);
      this.u('hazeColour').value.copy(this.light.horizon);
      return;
    }
    this.u('inCloud').value = 0;
    if (this.lastWasCards) { this.fresh = true; this.lastWasCards = false; }
    this.quad.material = this.cloudMat;
    r.setRenderTarget(this.cloudRT);
    r.render(this.quadScene, this.quadCam);
    // Averaged with the frames before, each moved to where it was on the screen then.
    const [prev, next] = this.frame % 2 ? this.history : [this.history[1], this.history[0]];
    const v = this.resolveMat.uniforms;
    v.tHist.value = prev.textures[0]; v.tHistDist.value = prev.textures[1];
    v.projInv.value.copy(cam.projectionMatrixInverse); v.viewInv.value.copy(cam.matrixWorld);
    v.prevViewProj.value.copy(this.prevViewProj);
    v.camPos.value.setFromMatrixPosition(cam.matrixWorld);
    v.texel.value.set(1 / cw, 1 / ch);
    v.fresh.value = this.fresh ? 1 : 0;
    this.quad.material = this.resolveMat;
    r.setRenderTarget(next);
    r.render(this.quadScene, this.quadCam);
    r.setRenderTarget(target);
    r.autoClear = autoClear;
    this.prevViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.fresh = false;

    this.u('tClouds').value = next.textures[0];
    this.u('tCloudDist').value = next.textures[1];
    this.u('cloudSize').value.set(cw, ch);
    this.u('ccProjInv').value.copy(cam.projectionMatrixInverse);
    this.u('ccViewInv').value.copy(cam.matrixWorld);
    this.u('hazeColour').value.copy(this.light.horizon);
  }

  /** The history's over (after a cut: a respawn, a jump of the camera). */
  restart() { this.fresh = true; }
}

const FRUSTUM = new THREE.Frustum(), VP = new THREE.Matrix4(), PLANES = new Float32Array(24), COUNTS = new Int32Array(2048);
const CLEAR = new THREE.Color();

/** Behind the cards: no cloud, and how far the world is (for the composite, as the volumes give it). */
const CARD_PREP_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tDepth;
  uniform mat4 projInv;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    float depth = texture(tDepth, vUv).r;
    float sceneD = 6e4;
    if (depth < 1.0) { vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); sceneD = min(length(vp.xyz / vp.w), 6e4); }
    outColour = vec4(0.0);
    outDist = vec4(6e4, sceneD, 6e4, 0.0);
  }`;

/**
 * A card, turned to the camera: upright where it can be (its up the world's, as far as it's not toward the camera),
 * the camera's up when it's looked at from straight above or below.
 */
const CARD_VERT = /* glsl */ `
  precision highp float;
  in vec3 position;
  in vec3 aAt;
  in vec4 aSize;
  in vec3 aCentre;
  in vec3 aExtent;
  out vec3 vCentre;
  out vec3 vExtent;
  uniform mat4 viewMatrix, projectionMatrix;
  uniform vec3 camPos, camUp;
  out vec2 vCard;
  out vec3 vWorld;
  out vec3 vRight;
  out vec3 vUp;
  out vec3 vAway;
  out vec4 vSize;
  void main() {
    vec3 toCam = normalize(camPos - aAt);
    vec3 up = vec3(0.0, 1.0, 0.0) - toCam * toCam.y;
    up = normalize(mix(camUp - toCam * dot(camUp, toCam), up, smoothstep(0.05, 0.3, length(up))));
    vec3 right = cross(up, toCam);
    vec3 w = aAt + right * position.x * aSize.x + up * position.y * aSize.y;
    vCard = position.xy;
    vWorld = w;
    vRight = right; vUp = up; vAway = -toCam;
    vSize = aSize;
    vCentre = aCentre;
    vExtent = aExtent;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }`;

/**
 * The Ghibli Cloud blend's material, on a card. Its alpha and the normal it shades with are baked from it (its noise-
 * warped UVs, its painted normal map as Blender reads it, its noise-edged alpha, its two layers); its light is worked
 * out here as Blender's Eevee gives it (measured off the blend, term by term): the teal world's 0.109, the sun's
 * 0.194 of its cosine, and the point light just in front of the card's upper corner (on the sun's side here),
 * a soft one; that, through its four-stop ramp; then its blue gradient toward the lower corner and its white one
 * (lightening) toward the upper, as spheres round its two empties. The colours are the hour's (takram.ts).
 */
const CARD_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vCard;
  in vec3 vWorld;
  in vec3 vRight;
  in vec3 vUp;
  in vec3 vAway;
  in vec4 vSize;
  in vec3 vCentre;
  in vec3 vExtent;
  uniform sampler2D tCard, tDepth;
  uniform mat4 projInv;
  uniform vec3 camPos, sunDir;
  uniform vec2 cloudSize;
  uniform float daylight, fogFar, cardShade;
  #ifdef SHADOWS
    uniform highp sampler2DShadow tShadow;
    uniform mat4 shadowMatrix;
    /** How much of the sun gets past the buildings to p (the sun's shadow map, softened over a few texels). */
    float pastBuildings(vec3 p) {
      vec4 c = shadowMatrix * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      float o = 1.5 / float(textureSize(tShadow, 0).x), lit = 0.0;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) lit += texture(tShadow, vec3(sc.xy + vec2(i, j) * o, sc.z - 0.0008));
      return lit / 9.0;
    }
  #endif
  uniform vec3 toonRamp[4], toonBlue, toonWhite;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  vec3 ramp(float L) {
    // (The blend's stops: 0.0045, 0.0409, 0.1, 0.1409.)
    if (L < 0.0409) return mix(toonRamp[0], toonRamp[1], clamp((L - 0.0045) / 0.0364, 0.0, 1.0));
    if (L < 0.1) return mix(toonRamp[1], toonRamp[2], (L - 0.0409) / 0.0591);
    return mix(toonRamp[2], toonRamp[3], clamp((L - 0.1) / 0.0409, 0.0, 1.0));
  }
  void main() {
    float flip = vSize.z;
    vec2 tuv = vec2(vCard.x * flip, vCard.y) * 0.5 + 0.5;
    vec4 t = texture(tCard, tuv);
    float a = t.a;
    // (Seen closer than its texture's own resolution, its edge cut crisp at its middle, a pixel wide, as a distance
    // field's would be, rather than blurred over many: the blend's feathered edge kept where it's seen at its size.)
    float texel = max(fwidth(tuv.x), fwidth(tuv.y)) * float(textureSize(tCard, 0).x);
    float w = max(fwidth(a), 1e-4);
    a = mix(a, smoothstep(0.5 - w, 0.5 + w, a), clamp(1.0 - texel, 0.0, 1.0));
    // (Its base, if it's the bottom of a heap: flat, as a cumulus's is at the height its air condenses, and soft.)
    if (vSize.w > -1e8) a *= smoothstep(vSize.w - 0.05 * vSize.y, vSize.w + max(0.3 * vSize.y, 10.0), vWorld.y);
    // (Soft where it meets the world, and gone close to the camera, where a card would show it's one.)
    float fragD = length(vWorld - camPos);
    vec2 suv = gl_FragCoord.xy / cloudSize;
    float depth = texture(tDepth, suv).r;
    float sceneD = 6e4;
    if (depth < 1.0) { vec4 vp = projInv * vec4(suv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); sceneD = min(length(vp.xyz / vp.w), 6e4); }
    // (What's going into the sky at the draw distance stops hiding the cards behind it as it goes: else a far tower,
    // faded to the sky's colour, would cut its shape out of a cloud.)
    float gone = smoothstep(fogFar * ${FADE_FROM.toFixed(3)}, fogFar * ${FADE_TO.toFixed(3)}, sceneD);
    a *= mix(clamp((sceneD - fragD) / max(min(vSize.x * 0.3, 150.0), 10.0), 0.0, 1.0), 1.0, gone);
    a *= smoothstep(25.0, 140.0, fragD);
    if (a < 0.004) discard;
    // Shaded as a background painter lays a cloud in: the shadow as one mass over the whole cloud, then the lights,
    // the two meeting along a soft but definite edge; not billow by billow. So by the whole cloud's form: where this
    // is on it (each card bulged toward the camera, a ball's front, so the form's continuous from card to card and
    // their overlaps don't show), with the blend's painted normal over that as the brushwork along the edge.
    vec3 n = normalize(t.rgb * 2.0 - 1.0);
    n.x *= flip;
    vec3 nW = normalize(vRight * n.x + vAway * n.y + vUp * n.z);
    vec3 q = vWorld - vAway * sqrt(max(1.0 - dot(vCard, vCard), 0.0)) * vSize.x * 0.6;
    vec3 N = normalize(normalize((q - vCentre) / vExtent) + 0.4 * nW);
    float light = 0.8 * dot(N, sunDir) + 0.2 * N.y;
    // (Its base in shadow, as a cumulus's is; denser clouds, a storm's, more of them in shadow.)
    float up = (q.y - (vCentre.y - 0.538 * vExtent.y)) / (vExtent.y / 0.65);
    light -= 0.5 * (1.0 - smoothstep(0.0, 0.42, up)) + (1.0 - cardShade) * 0.7;
    light = mix(light * 0.5 - 0.02, light, daylight);
    // (The buildings' shadows fall on it: what's in one is in the cloud's shadow mass.)
    #ifdef SHADOWS
      light = min(light, mix(-0.45, 1.0, pastBuildings(q)));
    #endif

    vec3 shadow = mix(toonRamp[0], toonRamp[1], smoothstep(-0.95, -0.15, light));
    // (The lights not one flat white: full only where it faces the sun squarely, a paler blue-white as it turns.)
    vec3 lit = mix(toonRamp[2], toonRamp[3], smoothstep(0.15, 0.92, light));
    vec3 c = mix(shadow, lit, smoothstep(-0.09, 0.11, light));
    outColour = vec4(c * a, a);
    outDist = vec4(fragD * a, sceneD * a, fragD * a, a);
  }`;

/**
 * A ball of a cloud. As the "3D procedural Ghibli style cloud" way has it (Coding Pixel's, in Blender): the cloud's
 * shape a few metaballs; small balls scattered through it, each roughened by noise; and every ball shaded not by its
 * own normal but by the smooth metaballs' (here the whole cloud's form's), with a little noise, through a ramp from
 * the shadow's blue to the light's cream; its rim, where it turns from the eye, let through.
 */
const BALL_VERT = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  in vec3 position;
  in vec3 iAt;
  in vec3 iRad;
  in vec2 iBase;
  in vec3 iFormC;
  in vec3 iFormE;
  uniform mat4 viewProj;
  uniform sampler3D tDetail;
  uniform vec3 camPos;
  uniform float focal;
  out vec3 vWorld;
  out vec3 vNs;
  out vec3 vFormC;
  out vec3 vFormE;
  out float vR;
  void main() {
    float r = max(iRad.x, max(iRad.y, iRad.z));
    vec3 c = iAt + position * iRad;
    // (Roughened: noise its own size, and a finer one.)
    float n = textureLod(tDetail, c / (r * 1.5 + 30.0) + iBase.y * 7.3, 0.0).r;
    float n2 = textureLod(tDetail, c / (r * 0.45 + 14.0) + iBase.y * 3.1, 0.0).r;
    // (By how big it is on the screen, so nothing appears or changes all at once as it nears: a ball grows from
    // nothing at a few pixels, and its roughness comes in as it grows, the coarse first, about as fast as it's
    // drawn with triangles enough to show it.)
    float px = r / max(length(iAt - camPos), 1.0) * focal;
    float grow = smoothstep(2.5, 6.0, px), rough = smoothstep(3.0, 8.0, px), fine = smoothstep(8.0, 22.0, px);
    vec3 w = iAt + position * iRad * grow * (1.12 + rough * 0.46 * (n - 0.55) + fine * 0.24 * (n2 - 0.55));
    // (Flat below, where it's the bottom of a heap: pressed up to its base.)
    w.y = max(w.y, iBase.x);
    vWorld = w;
    vNs = normalize(position / iRad * r);
    vFormC = iFormC; vFormE = iFormE; vR = r;
    gl_Position = viewProj * vec4(w, 1.0);
  }`;

const BALL_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  in vec3 vWorld;
  in vec3 vNs;
  in vec3 vFormC;
  in vec3 vFormE;
  in float vR;
  uniform sampler2D tDepth;
  uniform sampler3D tDetail, tPuff;
  uniform vec3 puffMin, puffMax;
  uniform mat4 projInv;
  uniform vec3 camPos, sunDir;
  uniform vec2 cloudSize;
  uniform float daylight, fogFar, cardShade, shadowFar;
  uniform vec3 toonRamp[4];
  uniform sampler2D tBrush;
  uniform float roughEdge, brushShadow, cloudAO, brushSoft, cloudBounce, focal, edgeSoft;
  uniform vec3 bounceColour;
  /** How much cloud is at a point (0-1), from the puffs' field, read as coarsely as \`reach\` (m) calls for. */
  float cloudAt(vec3 p, float reach) {
    vec3 uvw = (p - puffMin) / (puffMax - puffMin);
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return 0.0;
    return clamp((textureLod(tPuff, uvw.yxz, log2(max(reach / 44.0, 1.0))).r - 0.3) / 0.4, 0.0, 1.0);
  }
  /**
   * Ambient occlusion between the clouds (0-1): how much other cloud stands close round this point, out from its
   * surface. The puffs' field looked at a little way out along its facing and four ways leaning off it, near and
   * further: where that's cloud, the sky's light can't get in (a crevice between billows, under an overhanging heap).
   */
  float occlusion(vec3 p, vec3 n, float r) {
    vec3 t = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), b = cross(n, t);
    float o = 0.0;
    for (int k = 0; k < 2; k++) {
      float d = k == 0 ? r * 0.9 + 18.0 : r * 2.2 + 45.0, wk = k == 0 ? 0.6 : 0.4;
      o += wk * (cloudAt(p + n * d, d) * 1.4
        + cloudAt(p + normalize(n + 0.8 * t) * d, d) + cloudAt(p + normalize(n - 0.8 * t) * d, d)
        + cloudAt(p + normalize(n + 0.8 * b) * d, d) + cloudAt(p + normalize(n - 0.8 * b) * d, d)) / 5.4;
    }
    return o;
  }
  /** The brush's grain on the ball (0-1): laid on in the world from the three ways round, by which it faces. */
  float brushAt(vec3 p, vec3 n) {
    vec3 w = pow(abs(n), vec3(4.0));
    w /= w.x + w.y + w.z;
    return texture(tBrush, p.yz).r * w.x + texture(tBrush, p.zx).r * w.y + texture(tBrush, p.xy).r * w.z;
  }
  /**
   * The brush's grain for a painted change: two layers of it, one larger and turned across the other, read a little
   * soft (a coarser level of the texture), so it's strokes laid over strokes rather than a fine noise.
   */
  float paintGrain(vec3 p, vec3 n) {
    vec3 w = pow(abs(n), vec3(4.0));
    w /= w.x + w.y + w.z;
    mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
    vec3 q = p * 0.55 + 0.31;
    float a = texture(tBrush, p.yz, 2.2).r * w.x + texture(tBrush, p.zx, 2.2).r * w.y + texture(tBrush, p.xy, 2.2).r * w.z;
    float b = texture(tBrush, turn * q.yz, 1.6).r * w.x + texture(tBrush, turn * q.zx, 1.6).r * w.y + texture(tBrush, turn * q.xy, 1.6).r * w.z;
    return 0.6 * a + 0.4 * b;
  }
  /**
   * A painted change from one value to the next across [t - w, t + w]: monet's brushStep, softened. The brush's grain
   * pushes the change on ahead here and holds it back there, so it comes in streaks; but by \`soft\` each streak's
   * edge is blended over a share of the change (0: hard-edged, each pixel one value or the other, as brushStep; 1:
   * soft as a wet brush's), so it's paint dragged across, not posterized.
   */
  float paintStep(float x, float t, float w, float tex, float amount, float soft) {
    float wx = w + fwidth(x);
    float c = smoothstep(t - wx, t + wx, x);
    float wt = mix(0.03 + 0.75 * fwidth(c - tex), 0.5, min(soft, 1.0)) + 0.4 * max(soft - 1.0, 0.0);
    // (Its middle kept where the plain change's is, whatever the grain's average: tex about 0.5.)
    float p = smoothstep(tex - wt, tex + wt, c);
    // (Past 1, the streaks melting further into the plain blend: the grain only a breath over it.)
    p = mix(p, c, 0.45 * max(soft - 1.0, 0.0));
    return mix(c, p, clamp(amount * 2.5, 0.0, 1.0));
  }
  /**
   * monet's brushStep: a step from one value to the next across [t - w, t + w], textured. A pixel takes the next value
   * where the way across is past the brush's grain there, so the change is dragged on in dry-brush streaks, hard-edged,
   * rather than blended (rough 0: the plain smooth step; fully dragged from 0.4 up). At least about a pixel wide.
   */
  float brushStep(float x, float t, float w, float tex, float rough) {
    float wx = w + fwidth(x);
    float c = smoothstep(t - wx, t + wx, x);
    float wt = 0.03 + 0.75 * fwidth(c - tex);
    return mix(c, smoothstep(tex - wt, tex + wt, c), clamp(rough * 2.5, 0.0, 1.0));
  }
  #ifdef SHADOWS
    uniform highp sampler2DShadow tShadow;
    uniform mat4 shadowMatrix;
    float pastBuildings(vec3 p) {
      vec4 c = shadowMatrix * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      float o = 1.5 / float(textureSize(tShadow, 0).x), lit = 0.0;
      for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) lit += texture(tShadow, vec3(sc.xy + (vec2(i, j) - 0.5) * o, sc.z - 0.0008));
      // (Fading out toward as far as the shadow map reaches from the camera, so none appears at its edge all at once.)
      return mix(1.0, lit * 0.25, 1.0 - smoothstep(0.55 * shadowFar, 0.86 * shadowFar, length(p - camPos)));
    }
  #endif
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    vec3 toEye = camPos - vWorld;
    float fragD = length(toEye);
    vec3 V = toEye / fragD, Ns = normalize(vNs);
    float nz = texture(tDetail, vWorld / (vR * 0.9 + 30.0)).r;
    float nf = texture(tDetail, vWorld / (vR * 0.22 + 9.0)).r;
    // Its rim let through (raggedly, by the noise), so a cloud's edge is soft and broken, not a row of discs.
    float rim = dot(Ns, V) + (nz - 0.5) * 0.34 + (nf - 0.5) * 0.3;
    // (How gradually it fades out toward its rim: Edge softness widens it, 0 as it was.)
    float a = smoothstep(0.03, 0.34 + 0.45 * edgeSoft, rim);
    // (The brush's grain, for the rough edge and the shadow: tiled about one to a third of the ball, in the world.)
    float brush = brushAt(vWorld / (vR * 0.35 + 10.0), Ns);
    // Rough edges, as monet's character's outline (SkinnedLayer: its rough and ragged): not faded out but cut hard
    // at the rim, then broken as a dry brush leaves a painted shape's edge.
    if (roughEdge > 0.0) {
      // How far in from the outline this pixel is, roughly (pixels): how edge-on the surface is over how fast that
      // changes across the picture (monet's inPx).
      float edgeOn = clamp(rim, 0.0, 1.0);
      float inPx = edgeOn / max(2.0 * length(vec2(dFdx(edgeOn), dFdy(edgeOn))), 1e-4);
      float pxPerM = focal / max(fragD, 1.0);
      a = mix(a, smoothstep(0.03 - fwidth(rim), 0.03 + fwidth(rim), rim), clamp(roughEdge * 2.0, 0.0, 1.0));
      // Rough: where it turns away, gaps by noise (monet: graze under its threshold, only as near the outline as a
      // part this round would be).
      vec3 sq = vWorld / (vR * 0.12 + 3.0);
      float gap = 0.65 * texture(tDetail, sq).r + 0.35 * texture(tDetail, sq * 2.7 + 5.0).r;
      float rpx = vR * pxPerM;
      if (edgeOn < (min(roughEdge, 1.0) * 0.32 + max(roughEdge - 1.0, 0.0) * 0.16) * gap && inPx < edgeOn * edgeOn * rpx * 0.5) discard;
      // Ragged: the outline bitten into across a band a few pixels deep, big notches and fine frayed hairs (noise on
      // the cloud, sized to the band: monet's bites).
      float depth = roughEdge * 7.0 * cloudSize.y / 1000.0;
      if (inPx < depth) {
        vec3 rq = vWorld * pxPerM / max(depth, 0.5);
        float bite = 0.55 * texture(tDetail, rq * 0.035).r + 0.3 * texture(tDetail, rq * 0.11 + 3.0).r + 0.15 * texture(tDetail, rq * 0.32 + 8.0).r;
        if (inPx < depth * smoothstep(0.3, 0.75, bite)) discard;
      }
    }
    // (Soft where it meets the world; gone close to the camera; what's faded into the sky doesn't hide it.)
    vec2 suv = gl_FragCoord.xy / cloudSize;
    float depth = texture(tDepth, suv).r;
    float sceneD = 6e4;
    if (depth < 1.0) { vec4 vp = projInv * vec4(suv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); sceneD = min(length(vp.xyz / vp.w), 6e4); }
    float gone = smoothstep(fogFar * ${FADE_FROM.toFixed(3)}, fogFar * ${FADE_TO.toFixed(3)}, sceneD);
    a *= mix(clamp((sceneD - fragD) / max(min(vR * 0.3, 60.0), 8.0), 0.0, 1.0), 1.0, gone);
    a *= smoothstep(10.0, 70.0, fragD);
    if (a < 0.06) discard;
    // Lit by the whole cloud's smooth form, not this ball's roundness (a little of that, and of the noise, so the
    // line between light and shadow wanders): one mass of shadow, then the lights.
    vec3 N = normalize(normalize((vWorld - vFormC) / vFormE) + 0.4 * Ns + (nz - 0.5) * 0.5);
    float light = 0.8 * dot(N, sunDir) + 0.2 * N.y;
    // (Each billow's own underside toward the shadow, a little: the blue under every lobe a painter puts in.)
    light += 0.24 * (Ns.y - 0.3) + (nf - 0.5) * 0.34 + (nz - 0.5) * 0.3;
    // (And what other cloud stands between it and the sun: a few long steps up the sun's way through the puffs'
    // field, read coarsely, from beyond this ball's own neighbours.)
    {
      float od = 0.0, st = 90.0, at = vR * 1.2 + 50.0;
      for (int j = 0; j < 5; j++) {
        vec3 uvw = (vWorld + sunDir * (at + 0.5 * st) - puffMin) / (puffMax - puffMin);
        if (all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0))))
          od += clamp((textureLod(tPuff, uvw.yxz, log2(max(st / 44.0, 1.0))).r - 0.3) / 0.4, 0.0, 1.0) * st;
        at += st; st *= 1.9;
      }
      light -= 0.75 * (1.0 - exp(-od * 0.004));
    }
    float up = (vWorld.y - (vFormC.y - 0.538 * vFormE.y)) / (vFormE.y / 0.65);
    light -= 0.5 * (1.0 - smoothstep(0.0, 0.42, up)) + (1.0 - cardShade) * 0.7;
    light = mix(light * 0.5 - 0.02, light, daylight);
    #ifdef SHADOWS
      light = min(light, mix(-0.45, 1.0, pastBuildings(vWorld)));
    #endif
    // In the shadow the cloud's still a thing with volume: each billow's top a little lighter (the sky's on it), its
    // underside and the creases between billows deeper, its rim catching light from behind, and the noise over it
    // all; so the shadow's not one flat tone but modelled, in the shadow's own colours.
    float ndv = clamp(dot(Ns, V), 0.0, 1.0);
    // (Billow by billow, with the noise over it lightly: enough to break the smoothness, not so much it mottles.)
    float amb = 0.5 + 0.45 * Ns.y + 0.26 * (nz - 0.5) + 0.12 * (nf - 0.5) - 0.26 * smoothstep(0.5, 0.1, ndv) * (0.5 - 0.5 * Ns.y) + 0.22 * pow(1.0 - ndv, 3.0) * max(Ns.y, 0.0);
    // Ambient occlusion between the clouds: darker where other cloud crowds round, into the crevices and under the heaps.
    if (cloudAO > 0.0) {
      float occ = smoothstep(0.05, 0.6, occlusion(vWorld, Ns, vR)) * cloudAO;
      amb -= 0.55 * occ;
      light -= 0.35 * occ;
    }
    float deep = smoothstep(-0.95, -0.15, light);
    float dark = clamp(mix(deep, amb, 0.55), 0.0, 1.0), sun = smoothstep(-0.09, 0.11, light);
    // Brushed (monet's rough changes): the dark into the shadow, and the shadow into the light, dragged on in the
    // brush's streaks across a wider band rather than blended: each pixel one value or the other, by the grain.
    if (brushShadow > 0.0) {
      float g1 = paintGrain(vWorld / (vR * 0.45 + 12.0), Ns), g2 = paintGrain(vWorld / (vR * 0.6 + 16.0) + 0.37, Ns);
      dark = paintStep(mix(deep, amb, 0.55), 0.5, mix(0.15, 0.35, min(brushShadow, 1.0)) * max(brushShadow, 1.0), g2, brushShadow, brushSoft);
      sun = paintStep(light, 0.01, mix(0.1, 0.3, min(brushShadow, 1.0)) * max(brushShadow, 1.0), g1, brushShadow, brushSoft);
    }
    vec3 shadow = mix(toonRamp[0], toonRamp[1], dark);
    shadow = mix(shadow, toonRamp[2], 0.22 * smoothstep(0.66, 1.0, amb));
    // Bounce light: the darkest of the shadow side lifted by light thrown back into it, off the sunlit sea of cloud
    // below and the lit heaps round about, as a painter puts a reflected light into a shadow so it isn't dead: most on
    // the undersides and the sides turned from the eye (where it's caught edge-on), in its own colour (an option).
    if (cloudBounce > 0.0) {
      float darkest = 1.0 - smoothstep(0.0, 0.65, dark);
      float catches = 0.35 + 0.65 * clamp(-0.75 * Ns.y + 0.45 * (1.0 - ndv), 0.0, 1.0);
      float b = cloudBounce * darkest * catches * (1.0 - sun);
      shadow = mix(shadow, bounceColour, clamp(0.5 * b, 0.0, 0.6));
    }
    vec3 lit = mix(toonRamp[2], toonRamp[3], smoothstep(0.15, 0.92, light));
    vec3 c = mix(shadow, lit, sun);
    // (Alpha to coverage: the colour as it is, on as many of the pixel's samples as its alpha.)
    outColour = vec4(c, a);
    outDist = vec4(fragD, sceneD, fragD, 1.0);
  }`;

/** The balls' picture, its samples averaged, made what the cards' is: how much cloud as its alpha, the sky's distance where there's none. */
const BALL_FIX_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tCur, tCurDist, tDepth;
  uniform mat4 projInv;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    vec4 c = texture(tCur, vUv), d = texture(tCurDist, vUv);
    float cov = clamp(d.a, 0.0, 1.0);
    float depth = texture(tDepth, vUv).r;
    float sceneD = 6e4;
    if (depth < 1.0) { vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); sceneD = min(length(vp.xyz / vp.w), 6e4); }
    outColour = vec4(c.rgb, cov);
    if (any(isnan(outColour)) || any(isinf(outColour))) outColour = vec4(0.0);
    float far = d.x + 6e4 * (1.0 - cov);
    outDist = vec4(far, sceneD, far, cov);
  }`;

const QUAD_VERT = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const CLOUD_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  ${FIELD_GLSL}
  in vec2 vUv;
  uniform sampler2D tDepth;
  #ifdef SHADOWS
    uniform highp sampler2DShadow tShadow;
    uniform mat4 shadowMatrix;
    float pastBuildings(vec3 p) {
      vec4 c = shadowMatrix * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      return texture(tShadow, vec3(sc.xy, sc.z - 0.0005));
    }
  #endif
  uniform vec3 camPos, sunDir, sunColour, skyColour, groundColour;
  uniform mat4 projInv, viewInv;
  uniform float fogFar, frame, forward, stepScale;
  uniform vec3 toonRamp[4], toonBlue, toonWhite;
  float densAt(vec3 q) { float c = coverAt(q); return c < 0.01 ? 0.0 : cloudDensity(q, c, false); }
  /** The blend's cloud as it renders: its shade, its middle, its lit cream (and, after dark, its deep teal below). */
  vec3 toonRampAt(float s) {
    if (s < 0.5) return mix(toonRamp[0], toonRamp[1], smoothstep(0.0, 0.5, s));
    return mix(toonRamp[1], toonRamp[2], smoothstep(0.5, 1.0, s));
  }
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;

  float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); }
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

  void main() {
    vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize((viewInv * vec4(v.xyz / v.w, 0.0)).xyz);
    float depth = texture(tDepth, vUv).r;
    float sceneDist = 1e9;
    if (depth < 1.0) {
      vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      sceneDist = length(vp.xyz / vp.w);
      // (What's begun going into the sky at the draw distance doesn't stop the clouds: past it they're marched as if
      // it weren't there, and the composite puts the cloud in front of it back as it fades.)
      if (sceneDist > fogFar * ${FADE_FROM.toFixed(3)}) sceneDist = 1e9;
    }
    vec3 inv = 1.0 / dir;
    vec3 lo = vec3(-1e6, min(boundsMin.y, floorLow), -1e6), hi = vec3(1e6, boundsMax.y, 1e6);
    vec3 t0 = (lo - camPos) * inv, t1 = (hi - camPos) * inv;
    vec3 tmin = min(t0, t1), tmax = max(t0, t1);
    float tIn = max(max(max(tmin.x, tmin.y), tmin.z), 0.0);
    float tOut = min(min(min(tmax.x, tmax.y), tmax.z), min(sceneDist, fogFar));
    float sceneD = min(sceneDist, 6e4);
    outColour = vec4(0.0);
    outDist = vec4(6e4, sceneD, 6e4, 0.0);
    if (tIn >= tOut) return;

    float cosSun = dot(dir, sunDir);
    vec3 colour = vec3(0.0);
    float trans = 1.0, front = 6e4, onset = 6e4;
    // (Where it first gets thick: the surface the Ghibli shading is worked out on.)
    vec3 pF = vec3(0.0);
    float odF = 0.0;
    bool gotF = false;
    float t = tIn + ign(gl_FragCoord.xy + 5.588238 * mod(frame, 64.0)) * min(clamp(tIn * 0.012, 10.0, 60.0) * stepScale, (tOut - tIn) * 0.5);
    for (int i = 0; i < 256; i++) {
      if (t >= tOut || trans < 0.02) break;
      float dt = min(clamp(t * 0.012, 10.0, 60.0) * stepScale, tOut - t + 0.5);
      vec3 p = camPos + dir * (t + dt * 0.5);
      float cov = coverAt(p);
      if (cov < 0.01) { t += dt * 2.5; continue; }
      bool near = t < 3000.0;
      float d = cloudDensity(p, cov, near);
      if (d > 0.002) {
        float sigma = SIGMA * densityScale * d * mix(0.3, 1.0, smoothstep(0.0, 6.0, t)) * (1.0 - smoothstep(fogFar * 0.6, fogFar, t));
        sigma += 0.05 * smoothstep(0.3, 0.8, cov) * (1.0 - smoothstep(10.0, 50.0, t)) * mix(0.3, 1.0, smoothstep(0.0, 4.0, t));
        float od = 0.0, s = 14.0, at = 0.0;
        int lightSteps = near ? 6 : 3;
        for (int j = 0; j < 6; j++) {
          if (j >= lightSteps) break;
          at += s;
          vec3 q = p + sunDir * at;
          od += cloudDensity(q, coverAt(q), false) * s;
          s *= 2.0;
        }
        od *= SIGMA * densityScale;
        float sunLight = 0.0, a = 1.0, b = 1.0, cc = 1.0;
        for (int o = 0; o < 3; o++) {
          sunLight += a * exp(-od * b) * mix(hg(cosSun, forward * cc), hg(cosSun, -0.25 * cc), 0.35);
          a *= 0.5; b *= 0.5; cc *= 0.5;
        }
        #ifdef SHADOWS
          sunLight *= mix(0.15, 1.0, pastBuildings(p));
        #endif
        vec3 u1 = p + vec3(0.0, 50.0, 0.0), u2 = p + vec3(0.0, 160.0, 0.0);
        float odUp = (cloudDensity(u1, coverAt(u1), false) * 50.0 + cloudDensity(u2, coverAt(u2), false) * 110.0) * SIGMA * densityScale;
        vec3 ambient = skyColour * (0.45 + 0.55 * exp(-odUp * 0.6)) + groundColour * 0.5;
        // (The sun's irradiance where the camera is, takram's, scattered by the phase: its lobes are scaled so even
        // scattering is 1, so over 4 pi.)
        vec3 S = sunColour * (sunLight / (4.0 * 3.14159265)) + ambient;
        float ext = exp(-sigma * dt);
        colour += trans * S * (1.0 - ext);
        trans *= ext;
        if (onset > 5e4 && trans < 0.97) onset = t;
        if (front > 5e4 && trans < 0.5) front = t;
        if (!gotF && trans < 0.6) { gotF = true; pF = p; odF = od; }
      }
      t += dt;
    }
    float alpha = 1.0 - trans;
    outColour = vec4(colour, alpha);
    #ifdef TOON
      // The Ghibli Cloud blend's shading, on the volume: the surface's normal from the slope of the density there
      // (the billows, as the blend's normal map has its blobs), lit by the sun (half Lambert, darker deep in the
      // cloud's own shadow), through its toon ramp; the bottoms toward its deep blue, the lit tops lightened toward
      // its pale mint; and its edges crisp, as its alpha's thresholded.
      if (alpha > 0.01) {
        if (!gotF) { pF = camPos + dir * min(onset, tOut); odF = 0.0; }
        // (The blend's normals are big soft blobs over a round whole: so the cloud's overall shape, from its
        // coverage over a few hundred metres, with its billows' over a good part of one on top.)
        vec3 nb, nw;
        if (puffOn > 0.5) {
          // (The puffs: the slope of their distance field, over a voxel or so: each blob round and smooth, creased
          // where it meets the next, as the blend's normal map has them.)
          const float ep = 24.0;
          vec3 gp = vec3(puffAt(pF + vec3(ep, 0.0, 0.0)) - puffAt(pF - vec3(ep, 0.0, 0.0)),
                         puffAt(pF + vec3(0.0, ep, 0.0)) - puffAt(pF - vec3(0.0, ep, 0.0)),
                         puffAt(pF + vec3(0.0, 0.0, ep)) - puffAt(pF - vec3(0.0, 0.0, ep)));
          nb = nw = length(gp) > 1e-5 ? -normalize(gp) : -dir;
        } else {
          float e = 0.14 * billow, E = 1.2 * billow;
          vec3 g = vec3(densAt(pF + vec3(e, 0.0, 0.0)) - densAt(pF - vec3(e, 0.0, 0.0)),
                        densAt(pF + vec3(0.0, e, 0.0)) - densAt(pF - vec3(0.0, e, 0.0)),
                        densAt(pF + vec3(0.0, 0.0, e)) - densAt(pF - vec3(0.0, 0.0, e)));
          vec3 G = vec3(coverAt(pF + vec3(E, 0.0, 0.0)) - coverAt(pF - vec3(E, 0.0, 0.0)),
                        coverAt(pF + vec3(0.0, E, 0.0)) - coverAt(pF - vec3(0.0, E, 0.0)),
                        coverAt(pF + vec3(0.0, 0.0, E)) - coverAt(pF - vec3(0.0, 0.0, E)));
          nb = length(g) > 1e-4 ? -normalize(g) : -dir;
          nw = length(G) > 1e-4 ? -normalize(G) : nb;
        }
        vec3 n = normalize(nw + 0.8 * nb);
        // (Facing the camera at least a little: a surface seen edge-on in a volume has no back.)
        n = normalize(n - dir * max(0.0, dot(n, dir)) * 0.5);
        float ndl = dot(n, sunDir);
        // (Measured off the blend's own render: a quarter of the cloud in its shade to middle, half past middle, the
        // rest its full cream; the shade where the surface turns from the sun and deep in the folds.)
        float sLit = smoothstep(-0.38, 0.7, ndl) * mix(0.52, 1.0, exp(-odF * 0.25));
        #ifdef SHADOWS
          sLit *= mix(0.4, 1.0, pastBuildings(pF));
        #endif
        vec3 c = toonRampAt(sLit);
        // (Its blue gradient: the underside toward the shade's aqua.)
        c = mix(c, toonBlue, clamp(-n.y * 0.6 - 0.1, 0.0, 1.0) * 0.45);
        c = max(c, toonWhite * smoothstep(0.8, 1.0, sLit));
        // (Each billow's edge, where it turns away from view, lighter on the shade side: how the painters keep a big
        // shaded underside from going flat.)
        float rim = pow(clamp(1.0 - abs(dot(nb, dir)), 0.0, 1.0), 3.0);
        // (Not on the puffs: every crease between their lobes would ring with it, like bubble wrap.)
        c = mix(c, toonRamp[1], rim * (1.0 - sLit) * 0.55 * (1.0 - puffOn));
        float a = smoothstep(0.12, 0.6, alpha);
        // (Where it's thin, a sliver of it in front of a tower that stands in it, no lit surface: its pale middle.)
        c = mix(toonRamp[1], c, smoothstep(0.3, 0.85, alpha));
        // (In a cloud, or right at its edge, there's no surface to shade: there it's the cloud's own pale middle
        // colour as a fog, fading to the painted surface a few tens of metres off. Not the volume's own light: the
        // puffs are solid, and lit as a volume they'd shade themselves to grey.)
        float toonAmt = smoothstep(15.0, 90.0, length(pF - camPos));
        outColour = mix(vec4(toonRamp[1] * alpha, alpha), vec4(c * a, a), toonAmt);
      }
    #endif
    // (Never a NaN into the history: it would stay there, and the bloom would spread it over the whole picture.)
    if (any(isnan(outColour)) || any(isinf(outColour))) outColour = vec4(0.0);
    outDist = vec4(front, sceneD, onset, 0.0);
  }`;

/** The cards' sudden changes (two changing places in their order) let happen over a few frames. */
const CARD_DISSOLVE_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tCur, tCurDist, tHist, tHistDist;
  uniform mat4 projInv, viewInv, prevViewProj;
  uniform vec3 camPos;
  uniform float fresh;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    vec4 cur = texture(tCur, vUv);
    vec4 dd = texture(tCurDist, vUv);
    outColour = cur; outDist = dd;
    if (fresh > 0.5 || dd.a < 0.02) return;
    float cd = dd.x;
    vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize((viewInv * vec4(v.xyz / v.w, 0.0)).xyz);
    vec4 pc = prevViewProj * vec4(camPos + dir * cd, 1.0);
    if (pc.w <= 0.0) return;
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    if (puv.x < 0.0 || puv.y < 0.0 || puv.x > 1.0 || puv.y > 1.0) return;
    vec4 hist = texture(tHist, puv);
    vec4 hd = texture(tHistDist, puv);
    if (hd.a < 0.02) return;
    // (The same cloud there then: about as far, about as solid. Its edge passing over is no pop.)
    float same = (1.0 - smoothstep(0.04, 0.15, abs(hd.x - cd) / cd)) * (1.0 - smoothstep(0.08, 0.3, abs(hd.a - dd.a)));
    // (And changed a lot at once: its colour another's.)
    float change = length(cur.rgb - hist.rgb) / (length(cur.rgb) + length(hist.rgb) + 1e-5) * 2.0;
    float keep = 0.86 * same * smoothstep(0.05, 0.16, change);
    vec4 c = mix(cur, hist, keep);
    if (any(isnan(c)) || any(isinf(c))) return;
    outColour = c;
  }`;

const RESOLVE_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tCur, tCurDist, tHist, tHistDist;
  uniform mat4 projInv, viewInv, prevViewProj;
  uniform vec3 camPos;
  uniform vec2 texel;
  uniform float fresh, smoothing;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    vec4 cur = texture(tCur, vUv);
    vec4 dd = texture(tCurDist, vUv);
    // (Its neighbourhood: only those drawn against about the same depth, so a cloud doesn't bleed onto a tower in
    // front of it, nor the tower's cut through it onto the cloud beside.)
    vec4 m1 = vec4(0.0), m2 = vec4(0.0);
    float wsum = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 q = vUv + vec2(x, y) * texel;
      vec4 c = texture(tCur, q);
      float dn = texture(tCurDist, q).y;
      float w = exp(-abs(dn - dd.y) / max(min(dn, dd.y), 1.0) * 25.0);
      m1 += c * w; m2 += c * c * w; wsum += w;
    }
    m1 /= wsum; m2 /= wsum;
    vec4 sd = sqrt(max(m2 - m1 * m1, 0.0));
    vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize((viewInv * vec4(v.xyz / v.w, 0.0)).xyz);
    float dist = dd.x < 5e4 ? dd.x : min(dd.y, 2e4);
    vec4 pc = prevViewProj * vec4(camPos + dir * dist, 1.0);
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    float onScreen = pc.w > 0.0 && puv.x >= 0.0 && puv.y >= 0.0 && puv.x <= 1.0 && puv.y <= 1.0 ? 1.0 : 0.0;
    vec4 hist = clamp(texture(tHist, puv), m1 - sd * 1.25, m1 + sd * 1.25);
    cur = mix(cur, m1, 0.5);
    float hd = texture(tHistDist, puv).y;
    float same = 1.0 - smoothstep(0.05, 0.25, abs(hd - dd.y) / max(min(hd, dd.y), 1.0));
    float keep = onScreen * same * (1.0 - fresh);
    outColour = mix(cur, hist, keep * smoothing);
    if (any(isnan(outColour)) || any(isinf(outColour))) outColour = cur;
    outDist = dd;
  }`;

/** The clouds over the finished picture (after takram's aerial perspective), and the haze over the world. */
const COMPOSITE_GLSL = /* glsl */ `
  uniform sampler2D tClouds, tCloudDist;
  uniform vec2 cloudSize;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 hazeColour, sunWorld;
  uniform float hazeBeta, hazeFar, inCloud;
  uniform vec3 cloudFog;
  uniform float olWidth, olByDist, olDark, olGrain, olRatio;
  uniform sampler2D tOlBrush;
  ${PAINTED_SKY_GLSL}


  /** How far the scene is at a depth (6e4 for the sky). */
  float distAt(vec2 uv, float d) {
    if (d >= 1.0) return 6e4;
    vec4 vp = ccProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return min(length(vp.xyz / vp.w), 6e4);
  }

  /** The clouds, up from their lower resolution, for a pixel whose scene is \`here\` away. */
  vec4 cloudsAt(vec2 uv, float here, out float front) {
    // (The four nearest, each by how near it is and how near the depth it was drawn against is to this pixel's, so
    // the edge of something in front of a cloud stays sharp.)
    vec2 p = uv * cloudSize - 0.5, b = floor(p), f = p - b;
    vec4 cl = vec4(0.0), bestCl = vec4(0.0);
    float sum = 0.0, best = -1.0;
    front = 6e4;
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      ivec2 c = clamp(ivec2(b) + ivec2(i, j), ivec2(0), ivec2(cloudSize) - 1);
      vec4 col = texelFetch(tClouds, c, 0), dd = texelFetch(tCloudDist, c, 0);
      float wb = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
      float wd = exp(-abs(dd.y - here) / max(min(dd.y, here), 1.0) * 25.0);
      if (dd.y > here * 1.02) {
        float far_ = min(dd.x, dd.y);
        if (dd.x > here) col *= clamp((here - dd.z) / max(far_ - dd.z, 1.0), 0.0, 1.0);
        wd = 1.0;
      }
      float w = wb * wd;
      cl += col * w; sum += w;
      front = min(front, dd.x);
      if (wd > best) { best = wd; bestCl = col; }
    }
    return sum > 1e-4 ? cl / sum : bestCl;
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
   * wanders a little as a hand's does, and the paper's tooth (sploot's charcoal grain, fixed to the paper) breaks it.
   */
  /** A cloud texel's front distance: as cloudsAt reads it (6e4 where there's none). */
  float olFront(vec4 dd, float a) { return a > 0.01 ? dd.x : 6e4; }
  vec4 outlined(vec4 cl, vec2 uv, float here, inout float front) {
    vec2 res = 1.0 / texelSize, px = uv * cloudSize;
    ivec2 c0 = ivec2(clamp(px, vec2(0.0), cloudSize - 1.0));
    vec4 dc = texelFetch(tCloudDist, c0, 0);
    // (Its width wanders a little as a hand's does: slowly over the screen, so it doesn't crawl along the line.)
    float wob = olNoise(uv * res / (90.0 * olRatio)) - 0.5;
    // (Thinner on a cloud further off, thicker on a near one, as a draughtsman weights a line for depth.)
    float d0 = dc.x < 5e4 ? dc.x : here;
    float byD = mix(1.0, clamp(pow(1500.0 / max(d0, 1.0), 0.7), 0.3, 2.5), olByDist);
    float r = max(olWidth * byD * olRatio * cloudSize.x / res.x * (1.0 + 0.4 * wob), 0.6);
    // (The clouds' picture read smoothly, not texel by texel, so the line slides with the cloud as it moves rather
    // than jumping from texel to texel.)
    vec4 cc = texture(tClouds, uv);
    float ac = cc.a;
    float sil = 0.0, over = 0.0, inkFront = 6e4, worldNear = here;
    vec4 ink = cc;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982 + 0.3927;
      vec2 dir = vec2(cos(ang), sin(ang));
      ivec2 q = ivec2(clamp(px + dir * r, vec2(0.0), cloudSize - 1.0));
      vec4 cn = texture(tClouds, (px + dir * r) / cloudSize), dn = texelFetch(tCloudDist, q, 0);
      float an = cn.a;
      // (The world, full size, a little beyond the line's reach this way: nearest of all of it.)
      vec2 wuv = uv + dir * (r * res.x / cloudSize.x + 2.0 * olRatio) * texelSize;
      worldNear = min(worldNear, distAt(wuv, readDepth(wuv)));
      // A heap's silhouette: cloud on one side, none on the other, about its half-way mark (its rim fades softly),
      // antialiased so it doesn't flicker.
      float e = abs(smoothstep(0.35, 0.65, an) - smoothstep(0.35, 0.65, ac));
      // A nearer heap's edge over a farther: this side the near one.
      float o = (an > 0.5 && ac > 0.5) ? smoothstep(0.1, 0.25, (dn.x - dc.x) / max(dc.x, 1.0)) : 0.0;
      bool there = an > ac;
      if (max(e, o) > max(sil, over)) { ink = there ? cn : cc; inkFront = there ? olFront(dn, cn.a) : olFront(dc, cc.a); }
      sil = max(sil, e); over = max(over, o);
    }
    // (No silhouette where the world stands in front of the cloud near here: the cloud's picture is cut by the world
    // in front of it, a building across it, and that's the building's edge, not the cloud's.)
    if (worldNear < min(inkFront, olFront(dc, cc.a)) * 1.02) sil = 0.0;
    float edge = max(sil, over);
    edge = smoothstep(0.3, 0.75, edge);
    // (Only where the cloud the edge is of stands in front of whatever's here.)
    if (edge <= 0.0 || inkFront >= here) return cl;
    vec3 col = (ink.a > 1e-3 ? ink.rgb / ink.a : cl.rgb / max(cl.a, 1e-3)) * (1.0 - olDark);
    float tooth = texture(tOlBrush, uv * res / (300.0 * olRatio)).r;
    float ln = edge * mix(1.0 - olGrain, 1.0, smoothstep(0.25, 0.75, tooth));
    front = min(front, inkFront);
    return vec4(col * ln, ln) + cl * (1.0 - ln);
  }

  /**
   * A scene colour at a depth (already hazed and gone into the sky at the draw distance, by the aerial perspective),
   * with the clouds over it: through the haze in front of them, toward the sky's colour along the ray, and
   * themselves lost in the sky at the draw distance as the world is.
   */
  vec3 finish(vec3 scene, vec2 uv, float d, vec3 skyCol) {
    float here = distAt(uv, d), front;
    vec4 cl = cloudsAt(uv, here, front);
    // (Something going into the sky at the draw distance: the clouds behind it come back over it as it goes.)
    float gone = d < 1.0 ? smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, here) : 0.0;
    if (gone > 0.0) {
      float f2;
      vec4 c2 = cloudsAt(uv, 6e4, f2);
      cl = mix(cl, c2, gone);
      front = min(front, f2);
    }
    if (olWidth > 0.0) cl = outlined(cl, uv, here, front);
    if (cl.a > 0.001) {
      float cd = front < 5e4 ? front : here;
      cl *= 1.0 - smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, cd);
      float T = exp(-hazeBeta * cd);
      scene = scene * (1.0 - cl.a) + cl.rgb * T + skyCol * cl.a * (1.0 - T);
    }
    // (The camera in a cloud, the cards': its fog, what's within a few tens of metres showing through.)
    if (inCloud > 0.0) scene = mix(scene, cloudFog, inCloud * (1.0 - exp(-here / 60.0)));
    return scene;
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    // (The sky's colour along this ray, for the haze over the clouds: the painted sky's, or the horizon's haze.)
    vec3 skyCol = hazeColour;
    if (paintOn > 0.5) {
      vec4 vp = ccProjInv * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
      vec3 ray = normalize((ccViewInv * vec4(vp.xyz / vp.w, 0.0)).xyz);
      skyCol = mix(hazeColour, paintedSky(ray, vec3(0.0, 1.0, 0.0), sunWorld, false), paintDay);
    }
    // An edge, antialiased (the world's drawn with 4x MSAA): its colour is its samples' average, but its depth just
    // one of theirs. The aerial perspective keeps the share the world covers in alpha (over the sky, as 1 + it). So
    // it's finished as its two parts: the near, by the nearest of its neighbours (its depth, its colour), and the
    // far, by the farthest; weighted by that share. Otherwise a far tower's edge, its depth the sky's, would skip
    // the haze and the fade, and the clouds would treat it as sky: the dotted outlines.
    float A = inputColor.a;
    bool overSky = depth >= 1.0 && A > 1.02, partial = depth < 1.0 && A < 0.98;
    vec3 scene = inputColor.rgb;
    if (overSky || partial) {
      float dn = depth, df = depth;
      vec2 un = uv, uf = uv;
      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
        if (i == 0 && j == 0) continue;
        vec2 q = uv + vec2(i, j) * texelSize;
        float dq = readDepth(q);
        if (dq < dn) { dn = dq; un = q; }
        if (dq > df) { df = dq; uf = q; }
      }
      // (Over the sky with nothing near: what's see-through, the wisps, already laid over the sky.)
      if (overSky && dn >= 1.0) scene = finish(scene, uv, depth, skyCol);
      else {
        float c = overSky ? clamp(A - 1.0, 0.0, 1.0) : A;
        scene = mix(finish(texture(inputBuffer, uf).rgb, uf, df, skyCol), finish(texture(inputBuffer, un).rgb, un, dn, skyCol), c);
      }
    } else scene = finish(scene, uv, depth, skyCol);
    // (Nor a NaN on to the bloom, which would spread it over everything.)
    if (any(isnan(scene)) || any(isinf(scene))) scene = vec3(0.0);
    outputColor = vec4(scene, 1.0);
  }`;

/**
 * The coverage map: each cloud box as a cumulus (an ellipsoid's top half over its footprint, rounded off quickly
 * below a flat base) or a lens (an ellipsoid as thin as its box), soft-edged, the most of any box at each point.
 */
function coverage(boxes: readonly Cloud[]) {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const shapes = boxes.map((b) => {
    const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1], d = b.max[2] - b.min[2];
    const lens = b.shape === 'lens';
    const tall = lens ? h : Math.max(h, 0.45 * Math.min(w, d));
    const s = { cx: (b.min[0] + b.max[0]) / 2, cz: (b.min[2] + b.max[2]) / 2, rx: w * 0.6, rz: d * 0.6, base: b.min[1], tall, lens };
    min.min(new THREE.Vector3(s.cx - s.rx, s.base - tall * 0.3, s.cz - s.rz));
    max.max(new THREE.Vector3(s.cx + s.rx, s.base + tall * 1.1, s.cz + s.rz));
    return s;
  });
  min.subScalar(120);
  max.addScalar(120);
  const size = max.clone().sub(min);
  const vox = new THREE.Vector3(size.x / CX, size.y / CY, size.z / CZ);
  const data = new Uint8Array(CX * CY * CZ);
  for (const s of shapes) {
    const i0 = Math.max(0, Math.floor((s.cx - s.rx - min.x) / vox.x)), i1 = Math.min(CX - 1, Math.ceil((s.cx + s.rx - min.x) / vox.x));
    const k0 = Math.max(0, Math.floor((s.cz - s.rz - min.z) / vox.z)), k1 = Math.min(CZ - 1, Math.ceil((s.cz + s.rz - min.z) / vox.z));
    const j0 = Math.max(0, Math.floor((s.base - s.tall * 0.3 - min.y) / vox.y)), j1 = Math.min(CY - 1, Math.ceil((s.base + s.tall * 1.1 - min.y) / vox.y));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = min.x + (i + 0.5) * vox.x, y = min.y + (j + 0.5) * vox.y, z = min.z + (k + 0.5) * vox.z;
      const rho2 = ((x - s.cx) / s.rx) ** 2 + ((z - s.cz) / s.rz) ** 2;
      const yy = (y - s.base) / s.tall;
      const q = s.lens ? rho2 + ((yy - 0.5) / 0.6) ** 2 : rho2 + (yy < 0 ? (yy / 0.25) ** 2 : yy * yy);
      const c = 1 - smoothstep(0.3, 1.0, q);
      if (c <= 0) continue;
      const o = (k * CY + j) * CX + i, v = Math.round(c * 255);
      if (v > data[o]) data[o] = v;
    }
  }
  const cover = new THREE.Data3DTexture(data, CX, CY, CZ);
  cover.format = THREE.RedFormat;
  cover.minFilter = cover.magFilter = THREE.LinearFilter;
  cover.wrapS = cover.wrapT = cover.wrapR = THREE.ClampToEdgeWrapping;
  cover.unpackAlignment = 1;
  cover.needsUpdate = true;
  return { cover, min, max };
}

/** Tiling billowy noise: inverted Worley at a few frequencies, summed. */
function worleyTexture(N: number, cells: number[], weights: number[], seed: number) {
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
  const data = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) data[i] = Math.round(((out[i] - lo) / (hi - lo)) * 255);
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RedFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
