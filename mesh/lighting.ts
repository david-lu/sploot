// One depth atlas per model. Each instance writes an orthographic view
// into its own tile. The same basis projects receivers in the paint pass.
const columns = 8, rows = 6, tile = 256;
export const domeWidth = columns * tile, domeHeight = rows * tile, domeCount = columns * rows;
export const dome = /* glsl */ `
const vec2 domeGrid = vec2(${columns}., ${rows}.);
const float domeSpan = 3.6;
vec2 domeTile(int i) { return vec2(i % ${columns}, i / ${columns}); }
mat3 domeFrame(int i) {
  // Reserve the last tile for the underside used by the contact shadow.
  if (i == ${domeCount - 1}) return mat3(1., 0., 0., 0., 0., 1., 0., -1., 0.);
  float angle = float(i) * 2.39996323;
  float h = 1. - (float(i) + .5) * (2. / ${domeCount - 1}.);
  float r = sqrt(1. - h * h);
  vec2 xy = vec2(cos(angle), sin(angle));
  vec3 view = vec3(xy.x * r, h, xy.y * r);
  vec3 right = vec3(xy.y, 0., -xy.x);
  return mat3(right, cross(view, right), view);
}`;

export const studio = /* glsl */ `
uniform highp usampler2D uDome;
uniform vec4 uStudio; // sky fill, ambient occlusion, light radius, exposure
uniform vec3 uFloor; // model base, ground shadow opacity, normal-map strength

vec3 unpackNormal(uint bits) {
  vec2 p = vec2(uvec2(bits, bits >> 8) & 255u) / 127.5 - 1.;
  vec3 n = vec3(p, 1. - abs(p.x) - abs(p.y));
  if (n.z < 0.) n.xy = (1. - abs(p.yx)) * (step(0., p) * 2. - 1.);
  return normalize(n);
}

// Cosine-weighted visibility of the environment. Test the mesh from
// every direction, including occluders hidden from the camera. Bias on
// the receiver plane, and fade distant blockers to retain indirect fill.
float ambientVisibility(vec3 pos, vec3 n) {
  if (uStudio.y <= 0.) return 1.;
  float weight = 0., blocked = 0.;
  for (int i = 0; i < ${domeCount - 1}; i++) {
    mat3 frame = domeFrame(i);
    vec3 local = n * frame;
    if (local.z <= .02) continue;
    vec3 q = pos * frame;
    vec2 uv = q.xy / domeSpan + .5;
    if (any(lessThan(uv, vec2(0.))) || any(greaterThanEqual(uv, vec2(1.)))) continue;
    vec2 xy = uv * ${tile}.;
    ivec2 tap = ivec2(domeTile(i) * ${tile}. + floor(xy));
    float z = uintBitsToFloat(texelFetch(uDome, tap, 0).x);
    float w = local.z * (.8 + .2 * frame[2].y);
    weight += w;
    if (z == 0.) continue;
    float texel = domeSpan / ${tile}.;
    float slope = dot(local.xy, .5 - fract(xy)) / max(.15, local.z);
    float gap = 4. - q.z - z + texel * slope;
    float bias = texel * (.24 + .7 * (1. - local.z));
    blocked += w * smoothstep(bias, bias + texel, gap) * (1. - smoothstep(.3, 1.35, gap));
  }
  return 1. - uStudio.y * clamp(blocked / max(.01, weight), 0., 1.);
}

// Rotate a low-discrepancy disk in light space so there are no visible
// rings at wide filter radii and the sampling stays fixed when orbiting.
const mat2 spin = mat2(-.737369, .67549, -.67549, -.737369);
vec2 diskStart(vec2 pixel) {
  float angle = 6.2831853 * fract(52.982 * fract(dot(floor(pixel), vec2(.06711056, .00583715))));
  return vec2(cos(angle), sin(angle));
}

// Estimate the distance to the caster, then widen the filter with that
// distance. A shadow stays sharp where the object touches its receiver.
float blockerGap(vec3 q, vec2 slope, vec2 pixel, vec2 delta, float bias) {
  ivec2 tap = ivec2(floor(pixel + delta));
  ivec2 size = textureSize(uShadow, 0);
  if (any(lessThan(tap, ivec2(0))) || any(greaterThanEqual(tap, size))) return 0.;
  float depth = uintBitsToFloat(texelFetch(uShadow, tap, 0).x);
  // A distant sample on a steep tangent can project far behind the
  // receiver. Only nearby surfaces can be part of the receiver plane.
  float plane = min(.015, dot(slope, vec2(tap) + .5 - pixel) * uLighting.w / float(size.x));
  return depth > 0. ? max(0., -q.z - depth + plane - bias) : 0.;
}
float visibility(vec3 pos, vec3 n) {
  if (uLighting.y <= 0.) return 1.;
  vec3 q = (uLightView * vec4(pos, 1.)).xyz;
  vec3 ln = mat3(uLightView) * n;
  vec2 slope = ln.xy / max(.035, ln.z);
  float texel = uLighting.w / float(textureSize(uShadow, 0).x);
  vec2 pixel = (q.xy + .5 * uLighting.w) / texel;
  float bias = texel * (.8 + .58 * length(slope));
  float angular = .18 * uStudio.z * uStudio.z;
  float gap = blockerGap(q, slope, pixel, vec2(0.), bias);
  float count = gap > 0. ? 1. : 0.;
  vec2 d = diskStart(pixel);
  for (int i = 0; i < 20; i++) {
    float t = (float(i) + .5) / 20.;
    float radius = t * t * (2. + angular * 2. / texel);
    float depth = blockerGap(q, slope, pixel, d * radius, bias);
    if (depth > 0. && radius < 2. + 1.4 * angular * depth / texel) {
      gap += depth;
      count += 1.;
    }
    d = spin * d;
  }
  if (count == 0.) return 1.;
  float penumbra = max(1.45, angular * gap / (texel * count));
  float blocked = 0.;
  int taps = penumbra < 3. ? 16 : 48;
  for (int i = 0; i < taps; i++) {
    float t = (float(i) + .5) / float(taps);
    float depth = blockerGap(q, slope, pixel, d * sqrt(t) * penumbra, bias);
    blocked += (1.5 - t) * smoothstep(0., texel, depth);
    d = spin * d;
  }
  return 1. - uLighting.y * blocked / float(taps);
}

vec3 sunDirection() { return vec3(uLightView[0].z, uLightView[1].z, uLightView[2].z); }

// Integrate the height of the lowest surface over a disk on the paper.
// Close contact casts a short, dark shadow even when the key is behind it.
float contactShadow(vec2 xz) {
  if (uStudio.y <= 0. || any(greaterThan(abs(xz), vec2(1.32)))) return 0.;
  vec2 uv = (domeTile(${domeCount - 1}) + .5 + xz / domeSpan) * ${tile}.;
  vec2 d = diskStart(uv * 4.);
  float sum = 0.;
  for (int i = 0; i < 40; i++) {
    float t = (float(i) + .5) / 40.;
    float radius = .28 * t * t;
    ivec2 tap = ivec2(uv + d * (radius * ${tile}. / domeSpan));
    float height = uintBitsToFloat(texelFetch(uDome, tap, 0).x) - 4. - uFloor.x;
    if (height >= -.001) sum += exp(-height / (.035 + radius));
    d = spin * d;
  }
  return uStudio.y * sum / 40.;
}

// Only cast a shadow onto the existing background. No visible plane,
// mesh ID or splat ever gets written to the paper.
vec4 groundShadow() {
  if (uFloor.y <= 0. || uLighting.x <= 0. || uLighting.y <= 0.) return vec4(0.);
  vec3 eye = uWorld[3].xyz;
  vec3 ray = surfacePosition(gl_FragCoord.xy, 1.) - eye;
  if (eye.y <= uFloor.x || ray.y >= -.001) return vec4(0.);
  vec3 p = eye + ray * ((uFloor.x - eye.y) / ray.y);
  float fade = 1. - smoothstep(1.1, 1.78, length(p.xz));
  if (fade <= 0.) return vec4(0.);
  vec3 up = vec3(0., 1., 0.);
  float key = (1. - visibility(p, up)) * smoothstep(0., .35, sunDirection().y);
  float contact = contactShadow(p.xz) * uLighting.y;
  float opacity = uFloor.y * uLighting.x * fade * (.49 * key + contact * (1. - .38 * key));
  return vec4(.075, .063, .11, 1.) * opacity;
}

vec3 linearRGB(vec3 rgb) {
  return mix(rgb / 12.92, pow((rgb + .055) / 1.055, vec3(2.4)), step(.04045, rgb));
}
vec3 outputRGB(vec3 rgb) {
  // Compress highlights with a common scale first to retain the pigment's hue.
  rgb = max(rgb * uStudio.w, vec3(0.));
  float peak = max(rgb.r, max(rgb.g, rgb.b));
  float excess = max(peak - .62, 0.);
  rgb *= (min(peak, .62) + excess / (1. + excess / .38)) / max(peak, 1e-6);
  return mix(12.92 * rgb, 1.055 * pow(rgb, vec3(1. / 2.4)) - .055, step(.0031308, rgb));
}
float fresnel(float c) {
  float x = 1. - clamp(c, 0., 1.);
  return x * x * x * x * x;
}

// A broad sky, warm floor and two studio panels reflected in the surface.
// As roughness rises the lobes spread out and lose contrast.
vec3 environment(vec3 r, vec3 l, float rough) {
  float blur = rough * rough;
  vec3 sky = mix(vec3(.16, .115, .095), vec3(.73, .9, 1.24),
    smoothstep(-.18 - blur, .24 + blur, r.y));
  vec3 edge = normalize(vec3(-l.x, .48, -l.z));
  float main = pow(max(dot(r, l), 0.), 8. / (.1 + blur));
  float rim = pow(max(dot(r, edge), 0.), 6. / (.09 + blur));
  return sky + (vec3(1., .87, .68) * main * 2. + vec3(.69, .86, 1.) * rim * 4.) / (.5 + 4. * blur);
}

// GGX distribution, height-correlated Smith visibility and Schlick Fresnel.
// The minimum lobe width represents the finite area of the key.
vec3 highlight(float nl, float nv, float nh, float vh, vec3 f0, float rough) {
  float a = max(.07 + uStudio.z * .08, rough * rough);
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.) + 1.;
  float ggx = a2 / (d * d);
  float gv = nl * sqrt(nv * nv * (1. - a2) + a2);
  float gl = nv * sqrt(nl * nl * (1. - a2) + a2);
  return mix(f0, vec3(1.), fresnel(vh)) * ggx * .5 / max(gv + gl, .0001);
}

vec3 illuminate(vec3 pigment, uvec4 hit, vec3 world) {
  vec3 v = normalize(uWorld[3].xyz - world);
  vec3 geo = unpackNormal(hit.w);
  vec3 n = normalize(mix(geo, unpackNormal(hit.w >> 16), uFloor.z));
  if (dot(geo, v) < 0.) { geo = -geo; n = -n; }
  vec3 l = sunDirection();
  float nl = max(0., dot(n, l)), nv = max(.001, dot(n, v));
  float rough = float((hit.z >> 24) & 15u) / 15.;
  float metal = float(hit.z >> 28) / 15.;
  vec3 albedo = linearRGB(max(pigment, vec3(0.)));
  vec3 f0 = mix(vec3(.04), albedo, metal);
  // Lowering the highlights should retain the base colour of metals.
  float specStrength = min(1., 1.5 * uLighting.z);
  vec3 diffuse = albedo * (.96 * (1. - metal * specStrength));
  float ao = ambientVisibility(world, geo);
  float sun = nl > 0. ? visibility(world, geo) : 0.;
  vec3 key = vec3(1.68, 1.49, 1.24) * sun * nl;
  vec3 sky = mix(vec3(.115, .073, .056), vec3(.32, .43, .64), .5 + .5 * n.y);
  vec3 fill = sky * (2. * uStudio.x * ao);
  vec3 h = normalize(l + v);
  vec3 spec = highlight(nl, nv, max(dot(n, h), 0.), max(dot(v, h), 0.), f0, rough);
  vec3 reflected = environment(reflect(-v, n), l, rough);
  vec3 grazing = mix(f0, max(vec3(1. - rough), f0), fresnel(nv));
  vec3 indirect = reflected * grazing * (1. - .65 * rough) * (2. * uStudio.x * ao);
  vec3 lit = diffuse * (key + fill) + (key * spec + indirect) * (1.5 * uLighting.z);
  return mix(pigment, outputRGB(lit), uLighting.x);
}`;
