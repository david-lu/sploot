import * as THREE from 'three';

// The body of a bank is smooth from one ray to the next. March only the ray
// through every fourth pixel each way, then every second, then every one,
// and leave out each ray whose neighbours on the coarser grid already tell
// its value: a cubic and a straight line through them agree, and the surface
// found by the mesh has no step there. Silhouettes, overlaps, cast shadows
// and fine folds fail that test and are marched, so they stay as sharp as
// before.
//
// Those rays are scattered, and a GPU shades four pixels for each lone one.
// Pack them side by side before the march: a pyramid of counts tells the
// n-th ray's pixel, and the place of each pixel in the packed rows.

const fill = /* glsl */ `
  layout(location=0) out highp vec4 outColour;
  layout(location=1) out highp vec4 outDepths;
  layout(location=2) out highp vec4 outFront;
  layout(location=3) out highp vec4 outMissing;
  uniform highp sampler2D tBank0;
  uniform int rayStep; // cloud pixels between the rays of this grid
  uniform highp sampler2D tSparse0, tSparse1, tSparse2;
  uniform vec4 tolerance; // tone, coverage, relative depth, brush
  const float crease = 0.004;
  struct Ray { vec4 colour, depths, front; };
  ivec2 last;
  Ray ray(ivec2 p) {
    p = clamp(p, ivec2(0), last);
    return Ray(texelFetch(tSparse0, p, 0), texelFetch(tSparse1, p, 0), texelFetch(tSparse2, p, 0));
  }
  float entry(ivec2 p) { return texelFetch(tBank0, min(clamp(p, ivec2(0), last) * 2 * rayStep, textureSize(tBank0, 0) - 1), 0).r; }
  // Interpolate halfway between b and c. Returns whether the curve through
  // all four samples can be trusted.
  bool between(ivec2 p, ivec2 along, out Ray r) {
    Ray a = ray(p - along), b = ray(p), c = ray(p + along), d = ray(p + 2 * along);
    #define CUBIC(f) (0.5625 * (b.f + c.f) - 0.0625 * (a.f + d.f))
    #define MID(f) (0.5 * (b.f + c.f))
    r = Ray(max(vec4(0.), CUBIC(colour)), CUBIC(depths), CUBIC(front));
    r.depths.xyw = max(vec3(0.), r.depths.xyw);
    r.front.xy = max(vec2(0.), r.front.xy);
    vec4 lineC = MID(colour), lineD = MID(depths), lineF = MID(front);
    vec3 tone = abs(sqrt(r.colour.rgb) - sqrt(lineC.rgb));
    vec2 near = abs(r.front.xy - lineF.xy);
    vec2 wash = abs(r.front.zw - lineF.zw);
    return max(tone.r, max(tone.g, tone.b)) < tolerance.x
      && max(abs(b.colour.a - c.colour.a), 2. * max(abs(r.colour.a - lineC.a), near.y)) < tolerance.y
      && max(abs(r.depths.x - lineD.x), near.x) < tolerance.z * lineD.x + 0.01
      && max(abs(r.depths.z - lineD.z), max(wash.x, wash.y)) < tolerance.w;
  }

  void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    vec2 pair = texelFetch(tBank0, pixel * rayStep, 0).rg;
    outColour = outDepths = outFront = outMissing = vec4(0.);
    if (max(pair.x, pair.y) == 0.) return;
    last = textureSize(tSparse0, 0) - 1;
    ivec2 p = pixel / 2, odd = pixel & 1;
    Ray r;
    bool agree = true;
    if (odd == ivec2(0)) r = ray(p);
    else {
      // The mesh gives the surface at this exact pixel, as the inverse of
      // its distance, which is linear across a plane. A crease or a step
      // between the rays beside it is an edge they would miss.
      vec3 e;
      if (odd == ivec2(1)) {
        Ray s;
        agree = between(p, ivec2(1), r) && between(p + ivec2(0, 1), ivec2(1, -1), s);
        r = Ray(0.5 * (r.colour + s.colour), 0.5 * (r.depths + s.depths), 0.5 * (r.front + s.front));
        vec4 k = vec4(entry(p), entry(p + 1), entry(p + ivec2(1, 0)), entry(p + ivec2(0, 1)));
        e = vec3(min(min(k.x, k.y), min(k.z, k.w)), max(max(k.x, k.y), max(k.z, k.w)), dot(k, vec4(0.25)));
      } else {
        agree = between(p, odd, r);
        vec2 k = vec2(entry(p), entry(p + odd));
        e = vec3(min(k.x, k.y), max(k.x, k.y), 0.5 * (k.x + k.y));
      }
      // The eye leaves the bank it is in through a back face.
      agree = agree && abs(pair.x - e.z) < crease * pair.x + 1e-4 && e.y - e.x < 0.08 * pair.x + 4e-4;
    }
    outMissing.r = agree ? 0. : 1.;
    outColour = r.colour;
    outDepths = r.depths;
    outFront = r.front;
  }
`;

const vertexShader = 'void main() { gl_Position = vec4(position.xy, 0., 1.); }';

// Each texel holds the number of rays below each of its four children.
const count = /* glsl */ `
  out highp vec4 outCount;
  uniform highp sampler2D tBelow;
  uniform bool leaves;
  float rays(ivec2 p) {
    if (any(greaterThanEqual(p, textureSize(tBelow, 0)))) return 0.;
    vec4 below = texelFetch(tBelow, p, 0);
    return leaves ? below.r : dot(below, vec4(1.));
  }
  void main() {
    ivec2 p = 2 * ivec2(gl_FragCoord.xy);
    outCount = vec4(rays(p), rays(p + ivec2(1, 0)), rays(p + ivec2(0, 1)), rays(p + 1));
  }
`;

const samplers = (levels: number) => Array.from({ length: levels }, (_, i) => `uniform highp sampler2D tCount${i};`).join('\n');

const locate = (levels: number) => /* glsl */ `
  out highp vec4 outPixel;
  ${samplers(levels)}
  uniform int packWidth;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy), node = ivec2(0);
    float n = float(at.y * packWidth + at.x);
    vec4 c = texelFetch(tCount${levels - 1}, node, 0);
    outPixel = vec4(-1.);
    if (n >= dot(c, vec4(1.))) return;
    ${Array.from({ length: levels }, (_, i) => `
    c = texelFetch(tCount${levels - 1 - i}, node, 0);
    node *= 2;
    if (n >= c.r + c.g) { n -= c.r + c.g; node.y++; c.rg = c.ba; }
    if (n >= c.r) { n -= c.r; node.x++; }`).join('')}
    outPixel = vec4(node, 0., 0.);
  }
`;

const unpack = (levels: number) => /* glsl */ `
  layout(location=0) out highp vec4 outColour;
  layout(location=1) out highp vec4 outDepths;
  layout(location=2) out highp vec4 outFront;
  layout(location=3) out highp vec4 outMissing;
  ${samplers(levels)}
  uniform highp sampler2D tPacked0, tPacked1, tPacked2;
  void main() {
    ivec2 node = ivec2(gl_FragCoord.xy), odd = node & 1;
    vec4 c = texelFetch(tCount0, node >> 1, 0);
    if ((odd.y == 0 ? (odd.x == 0 ? c.r : c.g) : (odd.x == 0 ? c.b : c.a)) == 0.) discard;
    float n = 0.;
    ${Array.from({ length: levels }, (_, i) => `
    odd = node & 1;
    node >>= 1;
    c = texelFetch(tCount${i}, node, 0);
    if (odd.y == 1) { n += c.r + c.g; c.rg = c.ba; }
    if (odd.x == 1) n += c.r;`).join('')}
    ivec2 size = textureSize(tPacked0, 0);
    ivec2 at = ivec2(int(n) % size.x, int(n) / size.x);
    // With more rays than places, keep the filled-in value.
    if (at.y >= size.y) discard;
    outColour = texelFetch(tPacked0, at, 0);
    outDepths = texelFetch(tPacked1, at, 0);
    outFront = texelFetch(tPacked2, at, 0);
    outMissing = vec4(0.);
  }
`;

/** Covers just the rows of the packed target that hold rays. */
export const PACKED_VERTEX = /* glsl */ `
  uniform highp sampler2D tTotal;
  uniform vec2 packSize;
  void main() {
    float rows = ceil(dot(texelFetch(tTotal, ivec2(0), 0), vec4(1.)) / packSize.x);
    gl_Position = vec4(position.x, position.y > 0. ? min(1., 2. * rows / packSize.y - 1.) : -1., 0., 1.);
  }
`;

const pixels = { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;

/** Colour, depths and front of the clouds, and the pixels still to march. */
export function cloudScreen(filter: THREE.MagnificationTextureFilter = THREE.LinearFilter) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    count: 4, type: THREE.HalfFloatType, depthBuffer: false, minFilter: filter, magFilter: filter,
  });
  const missing = target.textures[3];
  missing.format = THREE.RedFormat;
  missing.type = THREE.UnsignedByteType;
  return target;
}

export class CloudFill {
  /** Every fourth ray each way, all marched. */
  readonly coarse = new THREE.WebGLRenderTarget(1, 1, { count: 3, type: THREE.HalfFloatType, ...pixels });
  /** Every second. */
  readonly middle = cloudScreen(THREE.NearestFilter);
  private readonly rays = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RGFormat, type: THREE.FloatType, ...pixels });
  private readonly packed = new THREE.WebGLRenderTarget(1, 1, { count: 3, type: THREE.HalfFloatType, ...pixels });
  /** For a material that marches the packed rays. */
  readonly uniforms = {
    tRays: { value: this.rays.texture }, tTotal: { value: null as THREE.Texture | null }, packSize: { value: new THREE.Vector2() },
  };
  private readonly counts: THREE.WebGLRenderTarget[] = [];
  private readonly camera = new THREE.OrthographicCamera();
  private readonly quad = new THREE.Mesh<THREE.PlaneGeometry, THREE.Material>(new THREE.PlaneGeometry(2, 2));
  private readonly tolerance = new THREE.Vector4();
  private readonly fill: THREE.ShaderMaterial;
  private readonly count = this.material(count, { tBelow: { value: null }, leaves: { value: false } });
  // One pair for each height of the pyramid.
  private readonly packers = new Map<number, { locate: THREE.ShaderMaterial; unpack: THREE.ShaderMaterial }>();

  constructor(bank0: THREE.Texture) {
    this.fill = this.material(fill, {
      tBank0: { value: bank0 }, tolerance: { value: this.tolerance }, rayStep: { value: 1 },
      tSparse0: { value: null }, tSparse1: { value: null }, tSparse2: { value: null },
    });
    this.quad.frustumCulled = false;
  }

  private material(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, vertex = vertexShader) {
    return new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader: vertex, fragmentShader, uniforms,
    });
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget) {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(this.quad, this.camera);
  }

  private packer(levels: number) {
    let p = this.packers.get(levels);
    if (!p) {
      const maps = () => Object.fromEntries(Array.from({ length: levels }, (_, i) => [`tCount${i}`, { value: null }]));
      const [a, b, c] = this.packed.textures;
      p = {
        locate: this.material(locate(levels), { ...maps(), ...this.uniforms, packWidth: { value: 1 } }, PACKED_VERTEX),
        unpack: this.material(unpack(levels), { ...maps(), tPacked0: { value: a }, tPacked1: { value: b }, tPacked2: { value: c } }),
      };
      this.packers.set(levels, p);
    }
    return p;
  }

  /** Fill in a grid from the next coarser one, then march and add the rays
   * it is missing. */
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, coarser: THREE.WebGLRenderTarget, step: number,
    march: THREE.ShaderMaterial) {
    const u = this.fill.uniforms;
    u.rayStep.value = step;
    // A detail lost on the coarsest grid is lost on all. Trust it less.
    this.tolerance.set(0.0072, 0.024, 0.012, 0.036).multiplyScalar(step > 1 ? 0.3 : 1);
    [u.tSparse0.value, u.tSparse1.value, u.tSparse2.value] = coarser.textures;
    this.draw(renderer, this.fill, target);

    let { width, height } = target, below = target.textures[3], levels = 0;
    for (; width > 1 || height > 1 || !levels; levels++) {
      width = Math.ceil(width / 2);
      height = Math.ceil(height / 2);
      // Half floats hold counts up to 2048 exactly. Each grid keeps its own
      // levels, so they are never resized within a frame.
      const at = levels + (step > 1 ? 16 : 0);
      const level = this.counts[at] ??= new THREE.WebGLRenderTarget(1, 1, {
        type: levels === 0 ? THREE.UnsignedByteType : levels < 6 ? THREE.HalfFloatType : THREE.FloatType, ...pixels,
      });
      level.setSize(width, height);
      this.count.uniforms.tBelow.value = below;
      this.count.uniforms.leaves.value = levels === 0;
      this.draw(renderer, this.count, level);
      below = level.texture;
    }
    const { locate, unpack } = this.packer(levels);
    const base = step > 1 ? 16 : 0;
    for (const m of [locate, unpack]) for (let i = 0; i < levels; i++) m.uniforms[`tCount${i}`].value = this.counts[base + i].texture;
    this.uniforms.tTotal.value = below;
    locate.uniforms.packWidth.value = this.packed.width;
    this.draw(renderer, locate, this.rays);
    this.draw(renderer, march, this.packed);
    this.draw(renderer, unpack, target);
  }

  setSize(width: number, height: number) {
    this.coarse.setSize(Math.ceil(width / 4), Math.ceil(height / 4));
    this.middle.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    const rows = Math.ceil(height / 2);
    this.rays.setSize(width, rows);
    this.packed.setSize(width, rows);
    this.uniforms.packSize.value.set(width, rows);
  }

  dispose() {
    for (const t of [this.coarse, this.middle, this.rays, this.packed, ...this.counts]) t?.dispose();
    for (const m of [this.fill, this.count, ...[...this.packers.values()].flatMap(p => [p.locate, p.unpack])]) m.dispose();
    this.quad.geometry.dispose();
  }
}
