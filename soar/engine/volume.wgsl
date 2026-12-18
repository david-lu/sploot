// The light volume is independent of the camera. Sample the density
// field along the sun and zenith when changing the weather or light.
fn transmission(q: vec3f, direction: vec3f, stride: f32) -> f32 {
  let step = direction * stride / f.extent;
  var p = q + step*0.5;
  var tau = 0.0;
  for (var i=0; i<192; i++) {
    if (any(abs(p-0.5)>vec3f(0.5)) || tau>6.0) { break; }
    tau += textureSampleLevel(density,linear,p,0).r * (stride*f.extinction);
    p += step;
  }
  return exp(-tau);
}

@compute @workgroup_size(4,4,4)
fn lightVolume(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(density);
  if (any(id>=dims)) { return; }
  let q = (vec3f(id)+0.5) / vec3f(dims);
  let p = f.origin + q*f.extent;
  let stride = length(f.extent)/192.0;
  let sun = transmission(q,f.sunDir,stride);
  let rho = textureLoad(density,vec3i(id),0).r;
  let skyOpen = transmission(q,vec3f(0,1,0),f.extent.y/92.0);
  let beam = sun*shadowVisibility(shadowUV(p),vec2f(0));
  textureStore(lightOut,vec3i(id),vec4f(sun,skyOpen,beam,rho));
}

struct Air {
  light: vec3f,
  transmission: f32,
}
fn scatter(cosine: f32) -> f32 {
  let g = 0.56;
  return (1.0-g*g)/(4.0*PI*pow(1.0+g*g-2.0*g*cosine,1.5));
}

// Offset the blend within colour boundaries. The endpoints and optical
// depth are unchanged. A broad patch of a single colour stays smooth.
fn fold(value: f32, low: f32, high: f32, stroke: f32) -> f32 {
  let t = smoothstep(low,high,value);
  return t + 0.85*stroke*t*(1.0-t);
}
fn foldLight(q: vec3f) -> f32 {
  let column = textureSampleLevel(medium,linear,q,0);
  return 0.35*column.g+0.65*column.b;
}
fn paintedCloud(light: vec3f, p: vec3f) -> vec3f {
  if (f.paint == 0.0) { return light; }
  let y = luminance(light);
  let d = max(0.01,luminance(f.sun)*0.15 + luminance(f.zenith));
  let k = y/d;
  let ink = textureSampleLevel(pigment,repeatBrush,p*22.0/length(f.extent),0).r;
  // A constant half-tone can sit *between* palette stops too.
  // Only let a mark through if nearby samples differ in lighting.
  let q = (p-f.origin)/f.extent;
  let e = 1.25/vec3f(textureDimensions(medium));
  let dx = vec3f(e.x,0,0);
  let dy = vec3f(0,e.y,0);
  let dz = vec3f(0,0,e.z);
  let gradient = vec3f(foldLight(q+dx)-foldLight(q-dx),
                       foldLight(q+dy)-foldLight(q-dy),
                       foldLight(q+dz)-foldLight(q-dz));
  let mark = clamp(4.0*ink-2.0,-1.0,1.0)*smoothstep(0.08,0.55,length(gradient));
  let bands = 0.16*fold(k,0.03,0.28,mark) + 0.32*fold(k,0.32,0.52,mark)
            + 0.58*fold(k,0.58,0.82,mark) + max(0.0,k-1.0);
  // Normalise the pigment so a change of hue preserves linear luminance.
  let shade = mix(f.cloudShadow,f.cloudHalfTone,fold(k,0.18,0.42,mark));
  let tint = mix(shade,f.cloudLight,fold(k,0.42,0.76,mark));
  let hue = tint/max(luminance(tint),0.001);
  let coloured = mix(light,y*hue,0.74);
  return mix(light,coloured*(0.16+0.84*bands/max(k,0.001)),f.paint);
}

// Front-to-back integration up to the first solid surface, including
// views from inside a bank. Return premultiplied radiance and throughput.
fn airAlong(origin: vec3f, d: vec3f, distance: f32, maxSteps: f32, paint: bool) -> Air {
  let path = interval(origin,reciprocal(d),f.origin,f.origin+f.extent);
  let span = min(distance,path.y)-path.x;
  let airColour = sky(d);
  if (span<=0.0 || f.extinction<=0.0) {
    let t = exp(-distance*f.haze);
    return Air(airColour*(1.0-t),t);
  }
  let steps = clamp(ceil(length(d*span/f.extent*vec3f(textureDimensions(medium)))*1.2),8.0,maxSteps);
  let ds = span/steps;
  let direction = d/f.extent;
  let start = (origin + d*path.x - f.origin)/f.extent;
  let skyFill = mix(f.zenith,f.horizon,0.16);
  let beam = f.sun * (0.75*scatter(dot(d,f.sunDir)) + 0.13);
  var t = 1.0;
  var light = vec3f(0);
  var depthSum = 0.0;
  for (var j=0; j<i32(steps); j++) {
    let at = (f32(j)+0.5)*ds;
    let data = textureSampleLevel(medium, linear, start+at*direction, 0);
    if (data.a <= 0.0) { continue; }
    let densityStep = exp(-data.a*ds*f.extinction);
    let weight = t*(1.0-densityStep);
    // A diffuse approximation of higher-order cloud scattering.
    let fill = mix(f.ground,skyFill,0.08+0.92*data.g);
    light += weight * (fill + data.b*beam);
    depthSum += weight * (path.x+at);
    t *= densityStep;
    if (t<0.004) { break; }
  }
  let coverage = 1.0-t;
  let mean = depthSum/max(coverage,1e-6);
  var colour = light/max(coverage,1e-6);
  if (paint && coverage>0.0) { colour = paintedCloud(colour,origin+d*mean); }
  let airToCloud = exp(-mean*f.haze);
  let through = t*exp(-distance*f.haze);
  let hazeWeight = coverage*(1.0-airToCloud) + t-through;
  return Air(airColour*hazeWeight+colour*coverage*airToCloud,through);
}

@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  let point = vec2f(f32((id<<1u)&2u),f32(id&2u));
  return vec4f(point*2.0-1.0,0,1);
}
fn display(hdr: vec3f) -> vec3f {
  let x = max(hdr*f.exposure,vec3f(0.0));
  let c = saturate(x * (2.51*x+0.03) / (x*(2.43*x+0.59)+0.14));
  return select(1.055*pow(c,vec3f(1.0/2.4))-0.055,12.92*c,c<=vec3f(0.0031308));
}
@fragment fn composite(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let coord = vec2i(pixel.xy);
  let z = textureLoad(depth,coord,0);
  let uv = pixel.xy/f.viewport;
  let ndc = uv*vec2f(2,-2)+vec2f(-1,1);
  let world = f.inverseVP * vec4f(ndc,z,1.0);
  let ray = world.xyz/world.w - f.eye;
  let d = normalize(ray);
  let background = z>=1.0;
  let surface = textureLoad(surfaces,coord,0).rgb;
  if (f.mode==1.0 || f.mode==2.0) { return vec4f(display(surface),1.0); }
  let air = airAlong(f.eye,d,length(ray),224.0,true);
  if (f.mode==3.0) { return vec4f(vec3f(air.transmission),1.0); }
  let colour = select(surface,sky(d),background);
  return vec4f(display(colour*air.transmission + air.light),1.0);
}
