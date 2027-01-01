import * as THREE from 'three';

// The body of a bank is smooth from one ray to the next. March only the ray
// through every fourth pixel each way, then every second, then every one,
// and leave out each ray whose neighbours on the coarser grid already tell
// its value: a cubic and a straight line through them agree, and the surface
// found by the mesh has no step there. Silhouettes, overlaps, cast shadows
// and fine folds fail that test and are marched, so they stay as sharp as
// before. The stencil keeps the march off the finished pixels.

const fill = /* glsl */ `
  layout(location=0) out highp vec4 outColour;
  layout(location=1) out highp vec4 outDepths;
  layout(location=2) out highp vec4 outFront;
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
    outColour = outDepths = outFront = vec4(0.);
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
    if (!agree) discard;
    outColour = r.colour;
    outDepths = r.depths;
    outFront = r.front;
  }
`;

const vertexShader = 'void main() { gl_Position = vec4(position.xy, 0., 1.); }';

export class CloudFill {
  // Every fourth ray each way, then every second.
  readonly grids = [4, 2].map(step => ({ step, target: new THREE.WebGLRenderTarget(1, 1, {
    count: 3, type: THREE.HalfFloatType, depthBuffer: step === 2, stencilBuffer: step === 2,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  }) }));
  private readonly camera = new THREE.OrthographicCamera();
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly tolerance = new THREE.Vector4();

  constructor(bank0: THREE.Texture) {
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, vertexShader, fragmentShader: fill,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
      uniforms: {
        tBank0: { value: bank0 }, tolerance: { value: this.tolerance }, rayStep: { value: 1 },
        tSparse0: { value: null }, tSparse1: { value: null }, tSparse2: { value: null },
      },
    }));
    this.quad.frustumCulled = false;
  }

  /** Write every pixel of a grid that needs no ray of its own, from the
   * next coarser one, and mark it in the stencil. */
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, step: number) {
    const u = this.quad.material.uniforms;
    u.rayStep.value = step;
    // A detail lost on the coarsest grid is lost on all. Trust it less.
    this.tolerance.set(0.0072, 0.024, 0.012, 0.036).multiplyScalar(step > 1 ? 0.3 : 1);
    [u.tSparse0.value, u.tSparse1.value, u.tSparse2.value] = this.grids.find(g => g.step === 2 * step)!.target.textures;
    renderer.setRenderTarget(target);
    renderer.clear(false, false, true);
    renderer.render(this.quad, this.camera);
  }

  dispose() {
    for (const g of this.grids) g.target.dispose();
    this.quad.material.dispose();
    this.quad.geometry.dispose();
  }
}
