@group(2) @binding(0) var clampLinear: sampler;
@group(2) @binding(1) var repeatLinear: sampler;
@group(2) @binding(2) var compare: sampler_comparison;
@group(2) @binding(3) var city: texture_depth_2d_array;
@group(2) @binding(4) var moving: texture_depth_2d;
@group(2) @binding(5) var density: texture_3d<f32>;
@group(2) @binding(6) var detail: texture_3d<f32>;
@group(2) @binding(7) var sea: texture_2d<f32>;

fn side(d: vec3f) -> f32 {
  return clamp(dot(d.xz, f.sun.xz) / max(.00001, length(d.xz)*length(f.sun.xz)), -1., 1.);
}
fn skySide(d: vec3f) -> f32 {
  var x = dot(d.xz,f.sun.xz);
  if x > 0. { x /= mix(f.direction.z,1.,max(0.,side(d))); }
  return x*abs(x)*(3.-2.*abs(x));
}
fn directional(c: vec3f, x: f32, strength: f32) -> vec3f {
  let tint = select(f.anti.rgb,f.glow.rgb,x>0.);
  let t = tint*(dot(c,luma)/max(.00001,dot(tint,luma)));
  let weight = .22*max(0.,x)+.82*max(0.,-x);
  return mix(c,t,strength*weight)*exp2(.28*max(x,0.)-.85*max(-x,0.));
}
fn stop(index: i32, base: vec3f) -> vec4f {
  let key = f.skyStops[index];
  if key.w < 0 { return vec4f(base,-1.-key.w); }
  return vec4f(key.rgb*f.skyRamps.z,key.w);
}
fn gradient(first: i32, count: i32, angle: f32, base: vec3f) -> vec3f {
  if count < 2 { return base; }
  var a = stop(first,base);
  for (var i = first+1; i < first+count; i++) {
    let b = stop(i,base);
    if angle < b.w { return mix(a.rgb,b.rgb,smoothstep(a.w,b.w,angle)); }
    a = b;
  }
  return a.rgb;
}
fn skyLight(d: vec3f) -> vec3f {
  if f.sky.w > 0 { return f.mid.rgb; }
  let h = abs(d.y);
  let band = h * f.sky.x;
  var c = mix(f.horizon.rgb, f.mid.rgb, smoothstep(0., .3, band));
  c = mix(c, f.zenith.rgb, smoothstep(.2, .95, h));
  let az = skySide(d);
  let low = 1. - smoothstep(0., .5, band);
  c = mix(c, f.glow.rgb, low * pow(.5 + .5 * az, 2.5) * f.amounts.x);
  c = mix(c, f.anti.rgb, low * smoothstep(0., 1., -az) * f.amounts.y);
  c = directional(c,az*f.direction.x,mix(.15,1.,low));
  if f.skyRamps.x + f.skyRamps.y > 0 {
    let angle = degrees(asin(saturate(h)));
    var x = side(d);
    if x > 0 { x /= mix(f.direction.z,1.,x); }
    let blend = .5+.5*sign(x)*smoothstep(0.,1.,abs(x))*smoothstep(0.,.45,length(d.xz)*length(f.sun.xz));
    c = mix(gradient(10,i32(f.skyRamps.y),angle,c),gradient(0,i32(f.skyRamps.x),angle,c),blend);
  }
  let mu = saturate(dot(d, f.sun.xyz));
  return c + f.glow.rgb * (.08 * pow(mu, 24.) + .24 * pow(mu, 150.)) * f.amounts.z;
}

fn depthCoord(p: vec3f, layer: u32) -> vec3f {
  return (f.shadow[layer] * vec4f(p, 1)).xyz * vec3f(.5, -.5, .5) + .5;
}
fn castLight(p: vec3f) -> f32 {
  if f.sun.w <= 0 { return 1; }
  var c = depthCoord(p, 1);
  var layer = 1;
  if any(abs(c - .5) >= vec3f(.495)) {
    c = depthCoord(p, 0);
    layer = 0;
  }
  var vis = 1.;
  if all(abs(c - .5) < vec3f(.5)) {
    vis = textureSampleCompareLevel(city, compare, c.xy, layer, c.z - select(.00025, .000035, layer == 1));
  }
  let a = depthCoord(p, 2);
  if all(abs(a - .5) < vec3f(.5)) {
    vis = min(vis, textureSampleCompareLevel(moving, compare, a.xy, a.z - .00035));
  }
  return mix(1., vis, f.sun.w);
}

fn puff(p: vec3f) -> f32 {
  let uv = (p - f.puffMin.xyz) / (f.puffMax.xyz - f.puffMin.xyz);
  return textureSampleLevel(density, clampLinear, uv.yxz, 0).r;
}
fn sunlight(p: vec3f, steps: i32) -> f32 {
  var path = 0.;
  var dist = 12.;
  for (var i = 0; i < steps; i++) {
    path += puff(p + f.sun.xyz * dist) * dist;
    dist *= 2.2;
  }
  return mix(1., exp(-.023 * path * f.air.z), f.air.w);
}
fn seaHeight(p: vec2f) -> f32 {
  return f.sea.x + f.sea.y * textureSampleLevel(sea, repeatLinear, p / f.sea.z + .5, 0).r;
}

// Each column integrates once, front to back. Exponential spacing keeps the
// short paths near the player well resolved all the way to the draw limit.
const slices = 40;
const stepBias = 25.;
fn logRange() -> f32 { return log2(1. + f.air.y / stepBias); }
fn sliceDepth(i: i32) -> f32 {
  return stepBias * (exp2(logRange() * f32(i) / f32(slices - 1)) - 1.);
}
// Interpolate the actual style keys at each slice. The alpha component
// carries cumulative optical depth, so changing the slice spacing leaves
// the key opacities intact.
fn profile(dist: f32, sky: vec3f, first: i32, count: i32, blend: i32, beta: f32, strength: f32) -> vec4f {
  if count <= 0 { return vec4f(sky,dist*beta); }
  var a = first;
  let last = first+count-1;
  while a < last && dist >= f.keys[a+1].x { a++; }
  let b = min(a+1,last);
  var t = saturate((dist-f.keys[a].x)/max(.00001,f.keys[b].x-f.keys[a].x));
  if blend == 1 { t = t*t*(3.-2.*t); }
  if blend == 2 { t = 0.; }
  let point = mix(f.keys[a],f.keys[b],t);
  let pigment = mix(f.tints[a].rgb,f.tints[b].rgb,t)/f.hazeBeam.w;
  let amount = point.w*strength;
  let sy = max(.00001,dot(sky,luma));
  let py = max(.00001,dot(pigment,luma));
  let c = mix(sky/sy,pigment/py,amount)*mix(sy,py,amount);
  return vec4f(c,-log(max(1.-point.y,1e-8)));
}

@group(3) @binding(0) var atmosphereOut: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(8,8)
fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(atmosphereOut).xy;
  if any(id.xy >= size) { return; }
  let ray = rayAt((vec2f(id.xy) + .5) / vec2f(size) * f.screen.xy);
  let sky = skyLight(ray);
  let away = mix(.5,smoothstep(-1.,1.,-side(ray)),smoothstep(0.,.45,length(ray.xz)*length(f.sun.xz)));
  let rate = mix(f.height.x,f.height.y,away);
  let tint = mix(f.mistTint,f.awayTint,away);
  let fog = mix(f.ramp[2].rgb,f.away[2].rgb,away*f.cloud.w);
  let bank = directional(mix(fog,tint.rgb/f.hazeBeam.w,tint.w),skySide(ray)*f.direction.y,1.);
  let mu = saturate(dot(ray,f.sun.xyz));
  let phase = .9+.6*pow(mu,6.)+.7*pow(mu,32.);
  var previous = 0.;
  let layer = mix(f.mist, f.mistAway, away);
  let range = mix(f.ranges.xy, f.ranges.zw, away);
  var through = 1.;
  var light = vec3f(0.);
  var start = 0.;
  textureStore(atmosphereOut, vec3u(id.xy, 0), vec4f(light, through));
  for (var i = 1; i < slices; i++) {
    let end = sliceDepth(i);
    let metres = .5 * (end + start);
    let p = f.eye.xyz + ray * metres;
    var mist = 0.;
    if f.sea.w > 0 && p.y < f.sea.x + f.sea.y + layer.z {
      let h = saturate(1. - (p.y - seaHeight(p.xz)) / max(layer.z, 1.));
      let t = smoothstep(range.x, max(range.y, range.x + 1.), distance(p, f.player.xyz));
      mist = mix(layer.x, layer.y, t) * mix(h, h*h*h, layer.w);
    }
    let local = .045 * f.air.z * puff(p) * (1. - smoothstep(60., 120., metres));
    let falloff = exp(-rate*max(0.,p.y));
    var air = profile(end,sky,0,i32(f.profile.x),i32(f.profile.y),f.air.x,falloff);
    if f.profile.z >= 0 {
      let other = profile(end,sky,32,i32(f.profile.z),i32(f.profile.w),f.haze.w,falloff);
      air = mix(air,other,away);
    }
    let upper = f.height.w*saturate((p.y-f.height.z)/800.);
    let depth = max(0.,air.a-previous)*falloff;
    previous = air.a;
    let mistDepth = mist*(end-start);
    let upperDepth = upper*(end-start);
    let localDepth = local*(end-start);
    let total = depth+mistDepth+upperDepth+localDepth;
    let opacity = 1.-exp(-total);
    let vis = castLight(p) * sunlight(p,i32(f.quality.z));
    let fill = mix(f.hazeFill.rgb,f.hazeBelow.rgb,.5*mistDepth/max(total,.000001));
    let incident = max(vec3f(0),fill+f.hazeBeam.rgb*(vis*phase));
    let sun = .5+incident/(1.+incident);
    let source = air.rgb*depth+bank*mistDepth+mix(sky,fog,.65)*upperDepth+fog*localDepth;
    light += sun*source * (through*opacity/max(total,1e-8));
    through *= 1. - opacity;
    textureStore(atmosphereOut, vec3u(id.xy, u32(i)), vec4f(light, through));
    start = end;
  }
}
