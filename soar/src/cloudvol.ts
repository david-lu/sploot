import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { FADE_FROM, FADE_TO, PAINTED_SKY_GLSL } from './paintsky';
import { bakePuffs, puffsOf, type Card, type Puff, type PuffField, type PuffMeta } from './puffs';
import type { Cloud } from './world';
// (sploot's dry-brush grain, the one its strokes and monet's are drawn with: the clouds' rough edges and shadows drag along it.)
import charcoalUrl from '../../src/brushes/charcoal.png?url';
import { random } from './world';
import { brushStrokes, STROKE_ROWS } from './brushstroke';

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
export interface CloudLook { density: number }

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
/** The balls' five finenesses (their edges' divisions), how many of each can be drawn, and how big on the screen (its radius, in pixels) a ball's to be for each. */
const BALL_LODS = [{ detail: 0, cap: 220000, px: 2.5 }, { detail: 1, cap: 110000, px: 9 }, { detail: 3, cap: 30000, px: 30 }, { detail: 7, cap: 6000, px: 120 }, { detail: 12, cap: 160, px: 650 }];
const TOP_LOD = BALL_LODS.length - 1;

/** The clouds themselves, marched, averaged and laid over the finished picture with the haze. */
export class CloudsEffect extends Effect {
  /** The balls' picture as the composite reads it (colour with how much cloud, and the distances). */
  private readonly out = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
  /** The uniforms the balls share with the field (and so with the clouds' shadows on the world). */
  private readonly shared: Record<string, THREE.IUniform>;
  /** The uniforms for the world's depth and the like, shared by the balls and their resolve. */
  private readonly common: Record<string, THREE.IUniform>;
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private inCloud = 0;
  private frame = 0;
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
  private ballRT: THREE.WebGLRenderTarget | null = null;
  private readonly ballScene = new THREE.Scene();
  private readonly ballMat: THREE.RawShaderMaterial;
  private readonly ballFixMat: THREE.RawShaderMaterial;
  private readonly ballLods: { geo: THREE.InstancedBufferGeometry; buf: THREE.InstancedInterleavedBuffer; mesh: THREE.Mesh; n: number }[] = [];
  private ballSeen = new Uint32Array(1);
  private readonly ballProj = new THREE.Matrix4();
  /**
   * The clouds painted in brush strokes (`strokes`: the broadest brush's width in pixels, for a picture 800 high; 0,
   * none), Meier's way ("Painterly Rendering for Animation", 1996): the balls are the particles, each a brush stroke
   * laid on the screen where it is, as big as the ball is there (up to the brush), in the one colour the balls'
   * picture has there, turned to run round the cloud's form, with a brush's shape and its paint's thickness
   * (brushstroke.ts). Fixed to the balls, they move with the cloud, not with the screen. They're laid one over
   * another with no order to it (each has a weight of its own, and where they overlap the picture is their weighted
   * mean, the heaviest all but alone): nothing to sort, and nothing that changes all at once as the camera moves.
   * Balls only a few pixels across get none: far clouds are left as the balls draw them. `strokeSoft` (0-1): how far
   * the strokes' edges melt.
   */
  strokes = 5;
  strokeSoft = 0.3;
  /** The shadow in so many flat tones (0: smooth). */
  set bands(n: number) { this.ballMat.uniforms.bands.value = Math.round(Math.max(n, 0)); }
  /**
   * The clouds' four colours chosen outright, as they come out on the screen (deepest shadow, shadow, half-tone,
   * light: the ramp's stops), in place of the palette's for the hour (takram.ts solves each through the tone curve).
   */
  customColours = false;
  readonly custom = [0x96a4cc, 0xb2c0e3, 0xd6def1, 0xfffbee].map((c) => new THREE.Color(c));
  /** How far the palette's two shadow tones are lifted toward its half-tone (0: as painted; 1: no darker than the half-tone). */
  shadowLift = 0.4;
  private readonly painted = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
  /** The strokes summed: colour by weight and the weights; and how much paint. */
  private readonly strokeRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
  private readonly strokeScene = new THREE.Scene();
  private readonly strokeMat: THREE.RawShaderMaterial;
  private readonly strokeFixMat: THREE.RawShaderMaterial;
  private readonly strokeGeos: THREE.InstancedBufferGeometry[] = [];
  /** How many balls were drawn last frame, coarsest to finest. */
  ballCounts = [0, 0, 0, 0];

  constructor(private cam: THREE.PerspectiveCamera, private field: CloudField, private sunDir: THREE.Vector3) {
    super('SoarCloudsEffect', COMPOSITE_GLSL, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>(Object.entries({
        tClouds: new THREE.Uniform(null), tCloudDist: new THREE.Uniform(null), cloudSize: new THREE.Uniform(new THREE.Vector2(1, 1)),
        ccProjInv: new THREE.Uniform(new THREE.Matrix4()), ccViewInv: new THREE.Uniform(new THREE.Matrix4()),
        hazeColour: new THREE.Uniform(new THREE.Color()), hazeBeta: new THREE.Uniform(4e-5), shadowHaze: new THREE.Uniform(1), hazeFar: new THREE.Uniform(7000),
        sunWorld: new THREE.Uniform(new THREE.Vector3(0, 1, 0)), inCloud: new THREE.Uniform(0), cloudFog: new THREE.Uniform(new THREE.Color()),
        softEdge: new THREE.Uniform(0), olWidth: new THREE.Uniform(0), olByDist: new THREE.Uniform(0.7), olDark: new THREE.Uniform(0.35), olGrain: new THREE.Uniform(0.5), olRatio: new THREE.Uniform(1), tOlBrush: new THREE.Uniform(null),
      })),
    });
    for (const t of this.out.textures) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    this.out.textures[1].minFilter = this.out.textures[1].magFilter = THREE.NearestFilter;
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
    this.shared = uniforms;
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const cardUniforms: Record<string, THREE.IUniform> = {
      tDepth: { value: null }, cloudSize: { value: new THREE.Vector2(1, 1) }, daylight: { value: 1 }, cardShade: { value: 1 },
    };
    this.common = cardUniforms;
    // The balls: four finenesses of one, each instanced from its own list (filled each frame with what's in sight).
    this.ballMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BALL_VERT, fragmentShader: BALL_FRAG, alphaToCoverage: true,
      uniforms: {
        viewProj: { value: new THREE.Matrix4() }, focal: { value: 1000 }, shadowFar: { value: 1000 }, tDetail: uniforms.tDetail, tPuff: uniforms.tPuff, puffMin: uniforms.puffMin, puffMax: uniforms.puffMax, tDepth: cardUniforms.tDepth,
        projInv: uniforms.projInv, camPos: uniforms.camPos, sunDir: uniforms.sunDir, cloudSize: cardUniforms.cloudSize,
        daylight: cardUniforms.daylight, fogFar: uniforms.fogFar, cardShade: cardUniforms.cardShade,
        tShadow: uniforms.tShadow, shadowMatrix: uniforms.shadowMatrix, toonRamp: uniforms.toonRamp,
        tBrush: { value: null }, roughEdge: { value: 0 }, brushShadow: { value: 0 }, cloudAO: { value: 0 }, brushSoft: { value: 1 }, edgeSoft: { value: 0.5 }, litNoise: { value: 0.15 }, puffBlend: { value: 0.85 }, billows: { value: 1 }, bands: { value: 0 }, cloudBounce: { value: 0 }, bounceColour: { value: new THREE.Color(1, 0.9, 0.8) },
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
    for (const t of [...this.painted.textures, ...this.strokeRT.textures]) { t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    this.painted.textures[1].minFilter = this.painted.textures[1].magFilter = THREE.NearestFilter;
    this.strokeFixMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader: STROKE_FIX_FRAG, depthTest: false, depthWrite: false,
      uniforms: { tSum: { value: null }, tPaint: { value: null }, tUnder: { value: null }, tUnderDist: { value: null }, soften: { value: new THREE.Vector2() }, norm: { value: 1 } },
    });
    const strokes = brushStrokes();
    const tStroke = new THREE.DataTexture(strokes.data, strokes.size, strokes.size, THREE.RGBAFormat);
    tStroke.minFilter = THREE.LinearMipmapLinearFilter; tStroke.magFilter = THREE.LinearFilter; tStroke.generateMipmaps = true;
    tStroke.needsUpdate = true;
    this.strokeMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: STROKE_VERT, fragmentShader: STROKE_FRAG,
      // (Summed: no depth, no order.)
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
      uniforms: {
        viewProj: this.ballMat.uniforms.viewProj, focal: this.ballMat.uniforms.focal, camPos: uniforms.camPos, sunDir: uniforms.sunDir,
        camRight: { value: new THREE.Vector3(1, 0, 0) }, camUp: { value: new THREE.Vector3(0, 1, 0) }, cloudSize: cardUniforms.cloudSize,
        tRef: { value: null }, tRefDist: { value: null }, tStroke: { value: tStroke }, tDepth: cardUniforms.tDepth, projInv: uniforms.projInv,
        fogFar: uniforms.fogFar, brush: { value: 8 }, norm: { value: 1 },
      },
    });
    // (A few strokes to a ball: one always, the rest only when it's big on the screen.)
    const corners: number[] = [], cornerIndex: number[] = [];
    for (let k = 0; k < STROKES_A_BALL; k++) {
      corners.push(-1, -1, k, 1, -1, k, 1, 1, k, -1, 1, k);
      cornerIndex.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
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
      // (The same balls again, as strokes.)
      const sg = new THREE.InstancedBufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(corners), 3));
      sg.setIndex(cornerIndex);
      for (const name of ['iAt', 'iRad', 'iBase', 'iFormC', 'iFormE']) sg.setAttribute(name, geo.getAttribute(name));
      sg.instanceCount = 0;
      const sm = new THREE.Mesh(sg, this.strokeMat);
      sm.frustumCulled = false;
      this.strokeScene.add(sm);
      this.strokeGeos.push(sg);
    }
    this.ballSeen = new Uint32Array(field.balls.start.length);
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

  /** How much of the shading's noise shows within the clouds' light (0: none, a smooth gradient; 1: all, as it was). */
  /** The soft heaps rolled into a near cloud's surface for the light to turn over (0: none; 1: as made). */
  setBillows(v: number) { this.ballMat.uniforms.billows.value = Math.max(v, 0); }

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
    // (And blurred over the screen as they're laid over the world, about 10 page pixels at 100%.)
    this.uniforms.get('softEdge')!.value = Math.max(soft, 0) * 10;
  }

  /** The bounce light's colour (a scene value: main.ts solves the picked screen colour through the tone curve). */
  setBounceColour(c: THREE.Color) { (this.ballMat.uniforms.bounceColour.value as THREE.Color).copy(c); }

  /** The clouds as last drawn: their colour (premultiplied, its alpha how much cloud) and their distances. */
  get drawn() { return { colour: this.u('tClouds').value as THREE.Texture | null, dist: this.u('tCloudDist').value as THREE.Texture | null }; }

  /**
   * The balls in sight into their lists: cloud by cloud (nearest first, so the near hide the far before those are
   * shaded), each cloud's balls by how big they'd be on the screen: the finest for the biggest, none for those
   * under a few pixels.
   */
  private placeBalls(cam: THREE.PerspectiveCamera, eye: THREE.Vector3, focal: number) {
    const far = this.shared.fogFar.value as number, B = this.field.balls;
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
    const lods = this.ballLods, counts = BALL_LODS.map(() => 0), data = B.data, radius = B.radius;
    for (let k = 0; k < m; k++) {
      const c = seen[k] % 32768, o = c * 4;
      const dx = at[o] - ex, dy = at[o + 1] - ey, dz = at[o + 2] - ez;
      const D = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) - at[o + 3], 30) / focal;
      let i = B.start[c];
      const end = i + B.count[c];
      // A cloud she's in or right by, ball by ball: each by its own distance and whether it's in sight at all. Taken
      // as a whole (below), every ball of a cloud she's inside counts as 30 m off: beside the sea of cloud that
      // was thousands of balls wanting the finest lists, those lists full, and which balls were pushed down to a
      // coarse one changing from frame to frame as the clouds' order did. That was the popping and flickering low
      // over the cloud: whole balls changing shape. (And most of such a cloud's balls are behind her, or off to
      // the side: not drawn at all now.)
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) < at[o + 3] * 2.5 + 200) {
        for (let j = i; j < end; j++) {
          const p = j * BALL_STRIDE, r = radius[j], x = data[p], y = data[p + 1], z = data[p + 2];
          let out = false;
          for (let q = 0; q < 24; q += 4) if (pl[q] * x + pl[q + 1] * y + pl[q + 2] * z + pl[q + 3] < -r * 1.7) { out = true; break; }
          if (out) continue;
          const bx = x - ex, by = y - ey, bz = z - ez;
          const px = r * focal / Math.max(Math.sqrt(bx * bx + by * by + bz * bz) - r, 30);
          if (px < BALL_LODS[0].px) continue;
          let l = TOP_LOD;
          while (l > 0 && px < BALL_LODS[l].px) l--;
          // (One a full list has no room for goes on to the next coarser.)
          while (l > 0 && counts[l] >= BALL_LODS[l].cap) l--;
          if (counts[l] >= BALL_LODS[l].cap) continue;
          const to = lods[l].buf.array as Float32Array, t = counts[l]++ * BALL_STRIDE;
          for (let f = 0; f < BALL_STRIDE; f++) to[t + f] = data[p + f];
        }
        continue;
      }
      for (let l = TOP_LOD; l >= 0 && i < end; l--) {
        const cut = BALL_LODS[l].px * D;
        let j = i;
        while (j < end && radius[j] >= cut) j++;
        const room = BALL_LODS[l].cap - counts[l], n = Math.min(j - i, room);
        if (n > 0) {
          (lods[l].buf.array as Float32Array).set(data.subarray(i * BALL_STRIDE, (i + n) * BALL_STRIDE), counts[l] * BALL_STRIDE);
          counts[l] += n;
        }
        // (Those a full list has no room for go on to the next coarser one: left out, as they were, a cloud's
        // biggest balls were simply not drawn once enough others were as near, and came and went as she moved:
        // holes in the cloud close below, filling in as she fell toward them.)
        i += Math.max(n, 0);
      }
    }
    for (let l = 0; l <= TOP_LOD; l++) {
      const L = lods[l];
      L.geo.instanceCount = counts[l]; L.mesh.visible = counts[l] > 0;
      if (counts[l] > 0) { L.buf.clearUpdateRanges(); L.buf.addUpdateRange(0, counts[l] * BALL_STRIDE); L.buf.needsUpdate = true; }
    }
    this.ballCounts = counts;
  }

  private u(name: string) { return this.uniforms.get(name)!; }

  /** The clouds' look: how dense (thicker, darker in their shade). */
  setLook(o: CloudLook) { this.shared.densityScale.value = o.density; }
  /** The haze: how thick (per metre) and where everything's gone into it (the draw distance). */
  /** How much more the haze takes the shadows than the lights (0: evenly; 1: two and a half times as thick over the clouds' shadows, and more over the world's darks). */
  setShadowHaze(v: number) { this.u('shadowHaze').value = Math.max(v, 0); }

  setHaze(beta: number, far: number) { this.u('hazeBeta').value = beta; this.u('hazeFar').value = far; this.shared.fogFar.value = far; }

  override setDepthTexture(depthTexture: THREE.Texture) { this.shared.tDepth.value = depthTexture; this.common.tDepth.value = depthTexture; }
  override setSize(w: number, h: number) { this.size.set(w, h); }

  override update(r: THREE.WebGLRenderer, _input: THREE.WebGLRenderTarget, dt = 0) {
    // (At the page's resolution, or with \`sharp\` at the screen's own: on a sharp screen, two by two of its pixels
    // to each of the page's, a page pixel's cloud shows as a block.)
    const cam = this.cam, k = 1 / (this.sharp ? 1 : r.getPixelRatio());
    const cw = Math.max(1, Math.round(this.size.x * k)), ch = Math.max(1, Math.round(this.size.y * k));
    if (this.out.width !== cw || this.out.height !== ch) this.out.setSize(cw, ch);
    cam.updateMatrixWorld();
    const u = this.shared;
    (u.projInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
    (u.viewInv.value as THREE.Matrix4).copy(cam.matrixWorld);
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
    this.toon.ramp.forEach((c, i) => (u.toonRamp.value as THREE.Color[])[i].copy(c));
    (u.toonBlue.value as THREE.Color).copy(this.toon.blue);
    (u.toonWhite.value as THREE.Color).copy(this.toon.white);

    const target = r.getRenderTarget(), autoClear = r.autoClear;
    r.autoClear = true;
    const cu = this.common;
    cu.cloudSize.value.set(cw, ch);
    // (After sunset the light's still from where the sun went down, weaker: the clouds keep their shape.)
    cu.daylight.value = 0.55 + 0.45 * THREE.MathUtils.smoothstep(this.sunDir.y / Math.max(this.sunDir.length(), 1e-6), -0.04, 0.1);
    cu.cardShade.value = Math.pow(Math.max(u.densityScale.value as number, 0.1), -0.9);
    // (In a cloud: its fog.)
    const cp = u.camPos.value as THREE.Vector3;
    const deep = THREE.MathUtils.smoothstep(this.field.puffAt(cp.x, cp.y, cp.z), 0.4, 0.75);
    this.inCloud += (deep - this.inCloud) * Math.min(1, dt * 6);
    this.u('inCloud').value = this.inCloud;
    this.u('cloudFog').value.copy(this.toon.ramp[2]);
    // The balls, into a target of their own with a depth buffer (they hide each other by it) and four samples a pixel
    // (their feathered rims are how many of the four they cover).
    if (!this.ballRT) this.ballRT = new THREE.WebGLRenderTarget(cw, ch, { type: THREE.HalfFloatType, count: 2, depthBuffer: true, samples: 4 });
    if (this.ballRT.width !== cw || this.ballRT.height !== ch) this.ballRT.setSize(cw, ch);
    const focal = (ch / 2) / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    this.ballMat.uniforms.focal.value = focal;
    if (shadow) this.ballMat.uniforms.shadowFar.value = (shadow.camera as THREE.OrthographicCamera).right;
    this.placeBalls(cam, cp, focal);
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
    // (Then resolved: colour with how much cloud, and the distances, the sky's where there's none.)
    const f = this.ballFixMat.uniforms;
    f.tCur.value = this.ballRT.textures[0]; f.tCurDist.value = this.ballRT.textures[1];
    this.quad.material = this.ballFixMat;
    // (Into the picture the composite reads; or, to be painted, into the one the strokes are laid over.)
    const painting = this.strokes > 0.25;
    if (painting && (this.painted.width !== cw || this.painted.height !== ch)) this.painted.setSize(cw, ch);
    r.setRenderTarget(painting ? this.painted : this.out);
    r.render(this.quadScene, this.quadCam);
    if (painting) this.paintStrokes(r, cam, cw, ch, clearAlpha);
    r.setRenderTarget(target);
    r.autoClear = autoClear;
    this.u('tClouds').value = this.out.textures[0];
    this.u('tCloudDist').value = this.out.textures[1];
    this.u('cloudSize').value.set(cw, ch);
    this.u('ccProjInv').value.copy(cam.projectionMatrixInverse);
    this.u('ccViewInv').value.copy(cam.matrixWorld);
    this.u('hazeColour').value.copy(this.light.horizon);
  }

  /** The balls' picture (in `painted`) with the strokes laid over it, into `out`. */
  private paintStrokes(r: THREE.WebGLRenderer, cam: THREE.PerspectiveCamera, cw: number, ch: number, clearAlpha: number) {
    if (this.strokeRT.width !== cw || this.strokeRT.height !== ch) this.strokeRT.setSize(cw, ch);
    // (Colours measured against the clouds' brightest, so the sums stay small whatever the exposure; the brush's
    // size is for a picture 800 pixels high, the same share of the picture at any size.)
    const lit = this.toon.ramp[3];
    const norm = 1 / Math.max(0.2126 * lit.r + 0.7152 * lit.g + 0.0722 * lit.b, 1e-4);
    const brush = Math.max(this.strokes * ch / 800, 1);
    const s = this.strokeMat.uniforms;
    s.tRef.value = this.painted.textures[0]; s.tRefDist.value = this.painted.textures[1];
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
    sf.tUnder.value = this.painted.textures[0]; sf.tUnderDist.value = this.painted.textures[1];
    sf.soften.value.set(1 / cw, 1 / ch).multiplyScalar(this.strokeSoft * brush * 0.5);
    sf.norm.value = norm;
    this.quad.material = this.strokeFixMat;
    r.setRenderTarget(this.out); r.render(this.quadScene, this.quadCam);
  }

  /** After a cut (a respawn, a jump of the camera): nothing carried over to forget, now the clouds are drawn whole each frame. */
  restart() { /* (nothing kept from frame to frame) */ }
}

const FRUSTUM = new THREE.Frustum(), VP = new THREE.Matrix4(), PLANES = new Float32Array(24);
const CLEAR = new THREE.Color();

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
  uniform float bands;
  // The shadow's tones in so many flat bands (bands; under 1, smooth): each step a narrow blend, which the
  // strokes then break up.
  float banded(float x) {
    if (bands < 0.5) return x;
    if (bands < 1.5) return 0.5;
    float n = bands - 1.0, y = clamp(x, 0.0, 1.0) * n;
    return (floor(y) + smoothstep(0.42, 0.58, fract(y))) / n;
  }
  uniform sampler2D tBrush;
  uniform float roughEdge, brushShadow, cloudAO, brushSoft, cloudBounce, focal, edgeSoft, litNoise, puffBlend, billows;
  /**
   * The facing of the puffs' smooth union here (xyz), and how sure it is (w: the field's slope; ~0 well outside or
   * well inside its band): the field's gradient, by central differences \`h\` metres either way, read a little coarse
   * so the union's creases are smoothed more. The balls are the puffs, one to one, so lit by this rather than each by
   * its own sphere, two balls cutting into each other face the same way where they meet: no seam (Nubis's lighting
   * of the field rather than the primitives; how metaballs are shaded).
   */
  vec4 unionFacing(vec3 p, float h) {
    vec3 span = puffMax - puffMin, uvw = (p - puffMin) / span;
    if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec4(0.0);
    vec3 e = vec3(h) / span;
    float lod = 1.4;
    vec3 g = vec3(
      textureLod(tPuff, (uvw + vec3(e.x, 0.0, 0.0)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(e.x, 0.0, 0.0)).yxz, lod).r,
      textureLod(tPuff, (uvw + vec3(0.0, e.y, 0.0)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(0.0, e.y, 0.0)).yxz, lod).r,
      textureLod(tPuff, (uvw + vec3(0.0, 0.0, e.z)).yxz, lod).r - textureLod(tPuff, (uvw - vec3(0.0, 0.0, e.z)).yxz, lod).r);
    float m = length(g);
    // (The field rises inward, so outward is down its slope.)
    return m > 1e-4 ? vec4(-g / m, m) : vec4(0.0);
  }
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
  vec3 dabHash(vec3 c) {
    c = fract(c * vec3(0.1031, 0.1030, 0.0973)); c += dot(c, c.yxz + 33.33);
    return fract((c.xxy + c.yxx) * c.zyx);
  }
  /**
   * Brush dabs over the cloud (0-1, one flat value to a dab): cells in the world (Voronoi's, so each is a blob with
   * straight-ish sides, as a loaded brush's touch), longer across than tall, \`size\` metres. Added to a value before
   * a step, the step's line moves a whole dab at a time: the change is laid on in touches of the one tone and the
   * other, as a painter blocks a form's turning in (the Voronoi-distorted shading of painterly shaders), rather than
   * dragged through a dry brush's grain.
   */
  float dabs(vec3 p, float size) {
    vec3 q = p / (size * vec3(1.0, 0.55, 1.0));
    // (Their sides bent, by noise a little coarser than they are: a brush's touch has no straight edges, and cells
    // with them read as shards.)
    q += 0.55 * (vec3(textureLod(tDetail, q * 0.31, 0.0).r, textureLod(tDetail, q.zxy * 0.31 + 0.37, 0.0).r, textureLod(tDetail, q.yzx * 0.31 + 0.71, 0.0).r) - 0.5)
       + 0.2 * (vec3(textureLod(tDetail, q * 0.9 + 0.13, 0.0).r, textureLod(tDetail, q.zxy * 0.9 + 0.53, 0.0).r, textureLod(tDetail, q.yzx * 0.9 + 0.29, 0.0).r) - 0.5);
    vec3 ip = floor(q), f = q - ip;
    float best = 1e9; float val = 0.5;
    for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec3 g = vec3(i, j, k), h = dabHash(ip + g), d = g + h - f;
      float dd = dot(d, d);
      if (dd < best) { best = dd; val = h.z; }
    }
    return val;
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
    // (Pinned at its ends: wholly the one value where the plain change is, and wholly the other. A soft edge is
    // wider than the grain's own range, so without this the grain showed all over the shadow and all over the
    // light, not only across the change.)
    float p0 = smoothstep(tex - wt, tex + wt, 0.0), p1 = smoothstep(tex - wt, tex + wt, 1.0);
    p = clamp((p - p0) / max(p1 - p0, 1e-4), 0.0, 1.0);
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
    // (Close to: its fine texture faded out, the brush's grain and the small noise, which up close is just busy.)
    float far_ = smoothstep(80.0, 500.0, fragD), fine = mix(0.35, 1.0, far_);
    vec3 V = toEye / fragD, Ns = normalize(vNs);
    // (The facing it's lit by: the puffs' union's, mostly, where the field is sure of it; this ball's own otherwise.)
    vec3 Nb = Ns;
    if (puffBlend > 0.0) {
      vec4 u = unionFacing(vWorld, 36.0);
      Nb = normalize(mix(Ns, u.xyz, puffBlend * smoothstep(0.03, 0.12, u.w)));
    }
    // Billows, near to: a cloud close by is a few great balls, and the top of one, facing the sun all over, is a
    // blank white with nothing in it. So its facing is rolled by a slow noise (its slope: the noise's gradient,
    // along the surface), tens of metres across, and the light turns over soft heaps as it does over the far
    // clouds' many small ones. Forms, not a texture: smooth, and only the light's and the half-tone's share.
    float nearTo = billows * (1.0 - smoothstep(500.0, 1800.0, fragD));
    if (nearTo > 0.0) {
      const float H = 0.1;
      vec3 q = vWorld / 260.0;
      float n0 = textureLod(tDetail, q, 0.0).r;
      vec3 g = vec3(textureLod(tDetail, q + vec3(H, 0.0, 0.0), 0.0).r, textureLod(tDetail, q + vec3(0.0, H, 0.0), 0.0).r, textureLod(tDetail, q + vec3(0.0, 0.0, H), 0.0).r) - n0;
      g -= dot(g, Nb) * Nb;
      Nb = normalize(Nb - nearTo * 6.0 * g);
    }
    // (Each noise faded out where its features would be finer than a few pixels, far off or seen edge-on: there it
    // only shimmers and streaks. Filtering by the footprint, as Quilez's "filtering procedurals": world metres per
    // pixel, the larger way across, against the noise's tile.)
    float foot = max(max(length(dFdx(vWorld)), length(dFdy(vWorld))), 1e-3);
    float sz = vR * 0.9 + 30.0, sf = vR * 0.22 + 9.0;
    float nz = mix(0.5, texture(tDetail, vWorld / sz).r, smoothstep(12.0, 40.0, sz / foot));
    float nf = mix(0.5, texture(tDetail, vWorld / sf).r, smoothstep(12.0, 40.0, sf / foot));
    // Its rim let through (raggedly, by the noise), so a cloud's edge is soft and broken, not a row of discs.
    float rim = dot(Ns, V) + (nz - 0.5) * 0.34 + (nf - 0.5) * 0.3;
    // (How gradually it fades out toward its rim: Edge softness widens it, 0 as it was.)
    float a = smoothstep(0.03, 0.34 + 0.45 * edgeSoft, rim);
    // (The brush's grain, for the rough edge and the shadow: tiled about one to a third of the ball, in the world.)
    float brush = brushAt(vWorld / (vR * 0.35 + 10.0), Nb);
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
    vec3 N = normalize(normalize((vWorld - vFormC) / vFormE) + 0.4 * Nb + (nz - 0.5) * 0.5);
    float light = 0.8 * dot(N, sunDir) + 0.2 * N.y;
    // (The same without the noise: for the gradient within the light, where the noise only shows as a pattern.)
    vec3 Nsm = normalize(normalize((vWorld - vFormC) / vFormE) + 0.4 * Nb);
    float noiseL = light - (0.8 * dot(Nsm, sunDir) + 0.2 * Nsm.y);
    // (Each billow's own underside toward the shadow, a little: the blue under every lobe a painter puts in.)
    float grain = ((nf - 0.5) * 0.34 + (nz - 0.5) * 0.3) * fine;
    light += 0.24 * (Nb.y - 0.3) + grain;
    noiseL += grain;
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
    float ndv = clamp(dot(Nb, V), 0.0, 1.0);
    // (Billow by billow, with the noise over it lightly: enough to break the smoothness, not so much it mottles.)
    float amb = 0.5 + 0.45 * Nb.y + (0.26 * (nz - 0.5) + 0.12 * (nf - 0.5)) * fine * litNoise - 0.26 * smoothstep(0.5, 0.1, ndv) * (0.5 - 0.5 * Nb.y) + 0.22 * pow(1.0 - ndv, 3.0) * max(Nb.y, 0.0);
    // Ambient occlusion between the clouds: darker where other cloud crowds round, into the crevices and under the heaps.
    if (cloudAO > 0.0) {
      float occ = smoothstep(0.05, 0.6, occlusion(vWorld, Nb, vR)) * cloudAO;
      amb -= 0.55 * occ;
      light -= 0.35 * occ;
    }
    // (The shadow's own gradient, deep to shadow, from the light without most of its noise, as within the light: the
    // noise is for moving the edges between tones, not for a pattern across them.)
    float deep = smoothstep(-0.95, -0.15, light - noiseL * (1.0 - litNoise));
    float dark = clamp(mix(deep, amb, 0.55), 0.0, 1.0), sun = smoothstep(-0.09, 0.11, light);
    // (The same without the brush's streaks or the noise, for what's laid over the shadow by where it is, the bounce
    // light: from the streaked values a strong or coloured bounce paints the streaks and blotches on.)
    float ambSm = amb - (0.26 * (nz - 0.5) + 0.12 * (nf - 0.5)) * fine * litNoise;
    float lightSm = light - noiseL;
    float darkSm = clamp(mix(smoothstep(-0.95, -0.15, lightSm), ambSm, 0.55), 0.0, 1.0), sunSm = smoothstep(-0.09, 0.11, lightSm);
    // Brushed (monet's rough changes): the dark into the shadow, and the shadow into the light, dragged on in the
    // brush's streaks across a wider band rather than blended: each pixel one value or the other, by the grain.
    if (brushShadow > 0.0) {
      // Painted: the shadow's edge into the light laid on in dabs. Each dab (a cell in the world) takes the light or
      // the shadow whole, by where the edge runs through it, so the edge is a row of brush touches; over that, larger
      // touches twice the size, and the brush's grain only along each touch's own edge, a breath of it. Dabs sized by
      // distance, in octaves (so they neither swim as you move nor go finer than a brush far off), one octave fading
      // into the next. Only where the light's within the dabs' reach of the edge: elsewhere the tone's untouched.
      float reach = mix(0.07, 0.26, min(brushShadow, 1.0)) * max(brushShadow, 1.0);
      // (Derivatives taken outside the branch.)
      float g1 = paintGrain(vWorld / (vR * 0.45 + 12.0), Nb), fwl = fwidth(light);
      if (abs(light - 0.01) < reach + 0.2) {
        // (No finer than a few tens of metres, near to: smaller, a lit patch's edge is torn into scraps.)
        float lv = log2(max(fragD, 500.0) / 500.0), oct = floor(lv), fr = smoothstep(0.55, 1.0, lv - oct);
        float sz = 34.0 * exp2(oct);
        float d1 = mix(dabs(vWorld, sz), dabs(vWorld + 17.0, sz * 2.0), fr);
        float d2 = mix(dabs(vWorld + 41.0, sz * 2.3), dabs(vWorld + 58.0, sz * 4.6), fr);
        float moved = light - 0.01 + reach * ((d1 - 0.5) * 1.3 + (d2 - 0.5) * 0.7) + 0.06 * reach * (g1 - 0.5) * far_;
        // (Each touch's own edge: Brush softness, from a knife's to a wet brush's.)
        float es = mix(0.012, 0.11, min(brushSoft * 0.5, 1.0)) + fwl;
        sun = smoothstep(-es, es, moved);
      }
    }
    vec3 shadow = mix(toonRamp[0], toonRamp[1], banded(dark));
    shadow = mix(shadow, toonRamp[2], 0.22 * (bands < 0.5 ? smoothstep(0.66, 1.0, amb) : smoothstep(0.8, 0.86, amb)));
    // Bounce light: the darkest of the shadow side lifted by light thrown back into it, off the sunlit sea of cloud
    // below and the lit heaps round about, as a painter puts a reflected light into a shadow so it isn't dead: most on
    // the undersides and the sides turned from the eye (where it's caught edge-on), in its own colour (an option).
    if (cloudBounce > 0.0) {
      float darkest = 1.0 - smoothstep(0.0, 0.65, darkSm);
      float catches = 0.35 + 0.65 * clamp(-0.75 * Nb.y + 0.45 * (1.0 - ndv), 0.0, 1.0);
      float b = cloudBounce * darkest * catches * (1.0 - sunSm);
      shadow = mix(shadow, bounceColour, clamp(0.5 * b, 0.0, 0.6));
    }
    // The light within the light: the noise makes the edge between shadow and light wander, which is good; but
    // laid over the lit side too, a cloud in full sun shows it as a pattern. So only a little of it there.
    // (The lit side mostly its white, as the painters' clouds are, turning through its half-tone in a band toward
    // the shadow: so the light has a form of its own, without the white going grey all over. Near to, where a
    // cloud's top fills the picture, the white's kept for the billows' sunward faces and the rest turns sooner.)
    // (And each billow's own turning from the sun, in the light: a sea of cloud seen from above faces the sun all
    // over as a whole, and without this its lit top is one blank white with no billows in it.)
    float turned = 1.0 - clamp(dot(Nb, sunDir), 0.0, 1.0);
    vec3 lit = mix(toonRamp[2], toonRamp[3], smoothstep(0.02, mix(0.72, 1.08, min(nearTo, 1.0)), light - noiseL * (1.0 - litNoise) - mix(0.3, 1.1, min(nearTo, 1.0)) * turned));
    vec3 c = mix(shadow, lit, sun);
    // (Alpha to coverage: the colour as it is, on as many of the pixel's samples as its alpha.)
    outColour = vec4(c, a);
    // (z: how much of it is the cloud's shadow side, for the haze laid over it after: the shadows take more.)
    outDist = vec4(fragD, sceneD, 1.0 - sun, 1.0);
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
    // (z: the shadow's share of what's covered.)
    outDist = vec4(far, sceneD, clamp(d.z / max(cov, 1e-3), 0.0, 1.0), cov);
  }`;

/** How many strokes a ball can have (the first always; the others as it grows on the screen past the broadest brush). */
const STROKES_A_BALL = 6;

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
  in vec3 iAt;
  in vec3 iRad;
  in vec2 iBase;
  in vec3 iFormC;
  in vec3 iFormE;
  uniform mat4 viewProj;
  uniform sampler2D tRef, tRefDist;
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
    float k = position.z;
    float seed = dot(iAt, vec3(0.129, 0.317, 0.211)) + iBase.y * 17.0 + k * 5.7;
    float h1 = hash(seed), h2 = hash(seed + 1.3), h3 = hash(seed + 2.7), h4 = hash(seed + 4.1), h5 = hash(seed + 5.9), h6 = hash(seed + 7.3), h7 = hash(seed + 8.9);
    float r = max(iRad.x, max(iRad.y, iRad.z));
    vec3 c = vec3(iAt.x, max(iAt.y, iBase.x), iAt.z);
    vec3 toCam = camPos - c;
    float dist = max(length(toCam), 1.0);
    toCam /= dist;
    float px = r / dist * focal;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0); vCol = vec3(0.0); vD = dist; vSeen = 0.0; vWeight = 0.0; vLightUv = vec2(0.0); vRow = vec2(0.0);
    // How long: the ball's size on the screen, never more than the brush makes; and no stroke at all for a ball
    // only a few pixels across (a stroke bigger than what it paints is a smear): it comes in as the ball grows.
    float longest = brush * 3.4, want = px * 1.4;
    float len = min(want, longest) * (0.75 + 0.5 * h1);
    float keep = k < 0.5 ? smoothstep(3.0, 7.0, px) : smoothstep(0.0, 0.3, want / longest - 0.55 * k);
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
    vec2 level = normalize(vec2(1.0, 0.12));
    vec2 round_ = plain > 1e-4 ? vec2(-ns.y, ns.x) / plain : level;
    if (dot(round_, level) < 0.0) round_ = -round_;
    vec2 dir = normalize(mix(level, round_, smoothstep(0.2, 0.6, plain)));
    float turn = (h2 - 0.5) * 0.9;
    dir = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * dir;
    if (h3 > 0.5) dir = -dir;
    vec2 side = vec2(-dir.y, dir.x);
    // The balls' picture there, taken over the stroke's own extent (its middle and four points round it), so its
    // colour holds steady as the picture shifts under it. No cloud there (the sky, or something in front), or the
    // ball's behind what's drawn: none; and near either, fading, so a stroke doesn't come and go all at once.
    vec4 ref = textureLod(tRef, uv, 0.0);
    vec4 refD = textureLod(tRefDist, uv, 0.0);
    float there = refD.x / max(refD.w, 1e-3) - 6e4 * (1.0 - refD.w) / max(refD.w, 1e-3);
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
    vWeight = exp2(7.0 * hash(seed + 11.3));
    // (The light the paint's thickness is seen by: from where the sun is on the screen, or the upper left.)
    vec2 sun = vec2(dot(sunDir, camRight), dot(sunDir, camUp));
    sun = length(sun) > 0.15 ? normalize(sun) : normalize(vec2(-0.6, 0.8));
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
  uniform sampler2D tStroke, tDepth;
  uniform mat4 projInv;
  uniform vec2 cloudSize;
  uniform float fogFar, norm;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  vec2 paint(vec2 uv) {
    uv = clamp(uv, 0.0, 1.0);
    return texture(tStroke, vec2(uv.x, (vRow.x + uv.y) / ${STROKE_ROWS}.0)).rg;
  }
  void main() {
    vec2 t = paint(vUv);
    float a = t.r * vSeen;
    vec2 suv = gl_FragCoord.xy / cloudSize;
    float depth = texture(tDepth, suv).r;
    float sceneD = 6e4;
    if (depth < 1.0) { vec4 vp = projInv * vec4(suv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); sceneD = min(length(vp.xyz / vp.w), 6e4); }
    float gone = smoothstep(fogFar * ${FADE_FROM.toFixed(3)}, fogFar * ${FADE_TO.toFixed(3)}, sceneD);
    a *= mix(clamp((sceneD - vD) / 30.0, 0.0, 1.0), 1.0, gone);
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
  in vec2 vUv;
  uniform sampler2D tSum, tPaint, tUnder, tUnderDist;
  uniform vec2 soften;
  uniform float norm;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;
  void main() {
    vec4 sum = texture(tSum, vUv) * 2.0;
    float paint = texture(tPaint, vUv).r * 2.0, w = 2.0;
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 2.39996, rad = sqrt((float(i) + 0.5) / 8.0);
      vec2 o = vec2(cos(ang), sin(ang)) * rad * soften;
      sum += texture(tSum, vUv + o); paint += texture(tPaint, vUv + o).r; w += 1.0;
    }
    sum /= w; paint /= w;
    vec4 under = texture(tUnder, vUv);
    outDist = texelFetch(tUnderDist, ivec2(gl_FragCoord.xy), 0);
    outColour = under;
    if (!(sum.a > 1e-5) || any(isnan(sum)) || any(isinf(sum))) return;
    float cov = (1.0 - exp(-2.5 * paint)) * smoothstep(0.05, 0.6, under.a);
    outColour = vec4(mix(under.rgb, sum.rgb / sum.a / norm * under.a, cov), under.a);
  }`;

const QUAD_VERT = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** The clouds over the finished picture (after takram's aerial perspective), and the haze over the world. */
const COMPOSITE_GLSL = /* glsl */ `
  uniform sampler2D tClouds, tCloudDist;
  uniform vec2 cloudSize;
  uniform mat4 ccProjInv, ccViewInv;
  uniform vec3 hazeColour, sunWorld;
  uniform float hazeBeta, hazeFar, inCloud, shadowHaze;
  uniform vec3 cloudFog;
  uniform float olWidth, olByDist, olDark, olGrain, olRatio, softEdge;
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
        if (dd.x > here) col *= clamp((here - dd.x) / max(far_ - dd.x, 1.0), 0.0, 1.0);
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
   * The clouds' outline softened, \`softEdge\` page pixels across: their picture's edge is only as soft as the balls'
   * four samples a pixel let it be (alpha to coverage), so it's blended here, where it can be: what's on the screen
   * averaged over a little ring round the pixel, where the cloud's coverage changes across it (its edge), not where
   * it doesn't (inside it, kept as sharp as it was). Not where the world stands in front of the cloud nearby: the
   * cloud would bleed over a building's edge.
   */
  vec4 softened(vec4 cl, vec2 uv, float here) {
    float rr = softEdge * olRatio;
    // (First the outer ring alone: inside the cloud, or out in the sky, nothing changes across it, and that's that.)
    vec4 outer = vec4(0.0);
    float lo = cl.a, hi = cl.a;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982 + 0.39;
      vec4 c = texture(tClouds, uv + vec2(cos(ang), sin(ang)) * rr * texelSize);
      outer += c; lo = min(lo, c.a); hi = max(hi, c.a);
    }
    // (Half-see-through: a rim's few coverage steps, dotted. Blurred too.)
    float partial = 1.0 - abs(cl.a * 2.0 - 1.0);
    if (hi - lo < 0.02 && partial < 0.05) return cl;
    // (At an edge: not where the world stands in front of the cloud nearby, or it would bleed over a building. Eased
    // off by how much of the ring the world's in front at, near and far, not cut where it's first met: that leaves a
    // seam a ring's width off the building.)
    float front = texture(tCloudDist, uv).x;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982 + 0.39;
      front = min(front, texture(tCloudDist, uv + vec2(cos(ang), sin(ang)) * rr * texelSize).x);
    }
    // (Never over a pixel the world's in front of the cloud at: that's the building itself.)
    if (here < front * 1.02) return cl;
    float clear = 0.0;
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982 + 0.2, rk = rr * (k % 2 == 0 ? 1.0 : 0.5);
      vec2 o = vec2(cos(ang), sin(ang)) * rk * texelSize;
      clear += smoothstep(0.92, 1.05, distAt(uv + o, readDepth(uv + o)) / max(front, 1.0));
    }
    clear = smoothstep(0.0, 1.0, clear / 8.0);
    if (clear <= 0.0) return cl;
    // An inner ring too, and all of it weighted as a soft blur is (the middle most, the outer ring least).
    vec4 inner = vec4(0.0);
    for (int k = 0; k < 8; k++) {
      float ang = float(k) * 0.7853982;
      inner += texture(tClouds, uv + vec2(cos(ang), sin(ang)) * rr * 0.5 * texelSize);
    }
    vec4 blur = (cl * 1.0 + inner * 0.7 + outer * 0.35) / (1.0 + 8.0 * 0.7 + 8.0 * 0.35);
    return mix(cl, blur, max(smoothstep(0.02, 0.2, hi - lo), smoothstep(0.05, 0.4, partial)) * clear);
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
    if (softEdge > 0.0) cl = softened(cl, uv, here);
    if (olWidth > 0.0) cl = outlined(cl, uv, here, front);
    if (cl.a > 0.001) {
      float cd = front < 5e4 ? front : here;
      cl *= 1.0 - smoothstep(hazeFar * ${FADE_FROM.toFixed(3)}, hazeFar * ${FADE_TO.toFixed(3)}, cd);
      // Atmospheric perspective as painted: the darks lift toward the sky behind sooner than the lights, which hold
      // through the haze. So the haze thicker over the cloud's shadow side (the balls say which that is), up to two
      // and a half times at 100%.
      // (Bounded: in the thickest haze the shadow still keeps most of what the light keeps, or the cloud's form
      // goes: its shadow side dissolved into the sky and only white scraps left.)
      float more = max(exp(-hazeBeta * cd * 1.5 * shadowHaze), max(1.0 - 0.22 * shadowHaze, 0.1));
      float T = exp(-hazeBeta * cd) * mix(1.0, more, texture(tCloudDist, uv).z);
      scene = scene * (1.0 - cl.a) + cl.rgb * T + skyCol * cl.a * (1.0 - T);
    } else if (d < 1.0 && shadowHaze > 0.0) {
      // (The world's the same, a little: over the aerial perspective's even haze, more of it on what's really dark
      // against the sky, its shadowed faces and window holes, and bounded; a lit wall's darker than the sky too, and
      // taken for shadow the towers went to flat blue ghosts.)
      float rel = dot(scene, vec3(0.2126, 0.7152, 0.0722)) / max(dot(skyCol, vec3(0.2126, 0.7152, 0.0722)), 1e-3);
      float moreW = max(exp(-hazeBeta * here * 0.6 * shadowHaze), max(1.0 - 0.3 * shadowHaze, 0.1));
      scene = mix(skyCol, scene, mix(1.0, moreW, 1.0 - smoothstep(0.12, 0.42, rel)));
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
