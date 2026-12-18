const PI = 3.14159265;
struct Frame {
  vp: mat4x4f,
  inverseVP: mat4x4f,
  sunVP: mat4x4f,
  eye: vec3f, exposure: f32,
  sunDir: vec3f, bias: f32,
  sun: vec3f, sampleBase: f32,
  horizon: vec3f, paint: f32,
  zenith: vec3f, haze: f32,
  ground: vec3f, mode: f32,
  origin: vec3f, extinction: f32,
  extent: vec3f, bounce: f32,
  viewport: vec2f, first: f32, batchSize: f32,
  cloudShadow: vec3f,
  cloudHalfTone: vec3f,
  cloudLight: vec3f,
}
struct Vertex {
  p: vec3f, roughness: f32,
  n: vec3f, metallic: f32,
  albedo: vec3f, scale: f32,
}
struct Node {
  lo: vec3f, skip: u32,
  hi: vec3f, leaf: u32,
}
struct Lighting {
  sky: vec4f,
  bounce: vec4f,
}
@group(0) @binding(0) var<uniform> f: Frame;
@group(0) @binding(1) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(2) var<storage, read> triangles: array<u32>;
@group(0) @binding(3) var<storage, read> tree: array<Node>;
@group(0) @binding(4) var<storage, read> irradiance: array<Lighting>;
@group(0) @binding(5) var<storage, read_write> nextLight: array<Lighting>;
@group(0) @binding(6) var shadow: texture_depth_2d;
@group(0) @binding(7) var pcf: sampler_comparison;
@group(0) @binding(8) var density: texture_3d<f32>;
@group(0) @binding(9) var lightOut: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(10) var medium: texture_3d<f32>;
@group(0) @binding(11) var linear: sampler;
@group(0) @binding(12) var pigment: texture_3d<f32>;
@group(0) @binding(13) var repeatBrush: sampler;
@group(0) @binding(14) var surfaces: texture_2d<f32>;
@group(0) @binding(15) var depth: texture_depth_2d;

fn luminance(c: vec3f) -> f32 { return dot(c,vec3f(0.2126,0.7152,0.0722)); }

fn interval(p: vec3f, inv: vec3f, low: vec3f, high: vec3f) -> vec2f {
  let a = (low - p) * inv;
  let b = (high - p) * inv;
  let near = min(a,b);
  let far = max(a,b);
  return vec2f(max(max(near.x,near.y),max(near.z,0.0)), min(min(far.x,far.y),far.z));
}

fn reciprocal(v: vec3f) -> vec3f {
  return 1.0 / select(v, vec3f(1e-12), abs(v) < vec3f(1e-12));
}

fn diffuseAt(i: u32, bounce: f32) -> vec3f {
  return irradiance[i].sky.rgb + bounce*irradiance[i].bounce.rgb;
}

fn sky(d: vec3f) -> vec3f {
  let hemi = mix(f.horizon, f.zenith, smoothstep(-0.1,0.4,d.y));
  let glow = pow(max(dot(d,f.sunDir),0.0),12.0);
  return mix(f.ground,hemi,smoothstep(-0.45,0.0,d.y)) + f.sun * (0.055 * glow);
}

@vertex fn shadowVertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return f.sunVP * vec4f(vertices[i].p,1.0);
}

fn shadowUV(p: vec3f) -> vec3f {
  let q = f.sunVP * vec4f(p,1.0);
  return vec3f(q.xy * vec2f(0.5,-0.5) + 0.5,q.z);
}

fn shadowVisibility(q: vec3f, offset: vec2f) -> f32 {
  if (any(q < vec3f(0)) || any(q > vec3f(1))) { return 1.0; }
  return textureSampleCompareLevel(shadow,pcf,q.xy + offset,q.z - 0.000035);
}

fn sunlightAt(p: vec3f, n: vec3f) -> f32 {
  let facing = max(0.0,dot(n,f.sunDir));
  if (facing <= 0.0) { return 0.0; }
  let q = shadowUV(p + n * f.bias * (0.2 + 1.95*sqrt(max(0.0,1.0-facing*facing))));
  let h = 0.62 / vec2f(textureDimensions(shadow));
  let open = 0.25 * (shadowVisibility(q,h) + shadowVisibility(q,-h)
    + shadowVisibility(q,vec2f(h.x,-h.y)) + shadowVisibility(q,vec2f(-h.x,h.y)));
  return open * cloudVisibility(p);
}

fn cloudVisibility(p: vec3f) -> f32 {
  if (f.extinction <= 0.0) { return 1.0; }
  let path = interval(p,reciprocal(f.sunDir),f.origin,f.origin+f.extent);
  if (path.y <= path.x) { return 1.0; }
  let q = (p + path.x * f.sunDir - f.origin) / f.extent;
  return textureSampleLevel(medium,linear,q,0).r;
}
