// Resolve the lighting path at pipeline creation so the full screen pass
// does not reserve registers for two different lighting models.
override fastLighting: bool = false;
override cachedSun: bool = false;
@group(2) @binding(0) var clampLinear: sampler;
@group(2) @binding(1) var repeatLinear: sampler;
@group(2) @binding(2) var compare: sampler_comparison;
@group(2) @binding(3) var city: texture_depth_2d_array;
@group(2) @binding(4) var moving: texture_depth_2d_array;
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
fn skyWithEdits(d: vec3f, h: f32, base: vec3f) -> vec3f {
  var c = base;
  if f.skyRamps.x + f.skyRamps.y > 0 {
    let angle = degrees(asin(saturate(h)));
    var x = side(d);
    if x > 0 { x /= mix(f.direction.z,1.,x); }
    let blend = .5+.5*sign(x)*smoothstep(0.,1.,abs(x))*smoothstep(0.,.45,length(d.xz)*length(f.sun.xz));
    c = mix(gradient(10,i32(f.skyRamps.y),angle,c),gradient(0,i32(f.skyRamps.x),angle,c),blend);
  }
  return c;
}
fn skyGradient(d: vec3f) -> vec3f {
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
  c = skyWithEdits(d,h,c);
  return c;
}
fn skyHalo(d: vec3f) -> vec3f {
  let mu = saturate(dot(d,f.sun.xyz));
  return f.glow.rgb * (.08 * pow(mu, 24.) + .24 * pow(mu, 150.)) * f.amounts.z;
}

fn skyLight(d: vec3f) -> vec3f {
  return skyGradient(d)+select(skyHalo(d),vec3f(0),f.sky.w>0.);
}

fn depthCoord(p: vec3f, layer: u32) -> vec3f {
  return (f.shadow[layer] * vec4f(p, 1)).xyz * vec3f(.5, -.5, .5) + .5;
}
fn bakedLight(p: vec3f) -> f32 {
  if f.casters.z<=0. { return 1.; }
  let metres = distance(f.eye.xyz,p);
  if metres>=f.casters.z { return 1.; }
  let c = depthCoord(p,6);
  if any(abs(c-.5)>=vec3f(.5)) { return 1.; }
  let fade = smoothstep(f.casters.z-cityBlend,f.casters.z,metres);
  return mix(textureSampleCompareLevel(city,compare,c.xy,2,c.z-f.casters.w),1.,fade);
}
fn cityReach(c: vec3f, layer: u32, wall: bool) -> f32 {
  let delta = (c-depthCoord(f.eye.xyz,layer))*2.;
  // The close map is gone at 116 m, 0.81 of its reach, before its own fade begins.
  let fade = select(vec2f(.55,.86),vec2f(.82,.95),layer==1u);
  let radius = 1.-smoothstep(fade.x,fade.y,length(delta.xy));
  return radius*select(1.,1.-smoothstep(.80,.92,abs(delta.z)),wall);
}
// How fast a level surface's depth changes across the close map. Under a
// low sun a floor comes a foot nearer the light with each texel. A tap
// beside the lookup then finds the floor in front of the surface being
// shaded: a floor shades itself, and the foot of a sunlit wall darkens
// in texel steps. Let each tap pass anything a level surface through the
// lookup would cover. Storing floors deeper in the map does the same
// for these, but takes the shadow off a low kerb.
fn levelSlope() -> vec2f {
  let m = f.shadow[1];
  let a = .5*vec2f(m[0][0],m[2][0]);
  let b = -.5*vec2f(m[0][1],m[2][1]);
  let d = .5*vec2f(m[0][2],m[2][2]);
  let det = a.x*b.y-a.y*b.x;
  // With the sun on the horizon the slope has no bound.
  if abs(det)<1e-12 { return vec2f(0); }
  return vec2f(d.x*b.y-d.y*b.x,d.y*a.x-d.x*a.y)/det;
}
fn levelRoom(slope: vec2f, offset: vec2f) -> f32 {
  return min(abs(dot(slope,offset)),.0002);
}
fn cityLight(c: vec3f, layer: u32) -> f32 {
  if any(abs(c-.5)>=vec3f(.5)) { return 1.; }
  let size = vec2f(textureDimensions(city));
  let z = c.z+select(f.shadows.z,f.nearShadow.x,layer==1u);
  var slope = vec2f(0);
  if layer==1u { slope = levelSlope(); }
  var lit = 0.;
  if fastLighting || (cachedSun && layer==0u) {
    // One bilinear tap follows the map's texels in stair steps. Where it
    // lands on the rim, four more across a texel straighten the edge.
    let centre = textureSampleCompareLevel(city,compare,c.xy,i32(layer),z);
    if centre<=0. || centre>=1. { return centre; }
    let r = .75/size;
    let s = vec2f(r.x,-r.y);
    let zr = z-levelRoom(slope,r);
    let zs = z-levelRoom(slope,s);
    lit = .25*(textureSampleCompareLevel(city,compare,c.xy+r,i32(layer),zr)
              +textureSampleCompareLevel(city,compare,c.xy-r,i32(layer),zr)
              +textureSampleCompareLevel(city,compare,c.xy+s,i32(layer),zs)
              +textureSampleCompareLevel(city,compare,c.xy-s,i32(layer),zs));
    lit = mix(centre,lit,smoothstep(0.,.10,min(centre,1.-centre)));
  } else {
    let radius = select(1.,f.nearShadow.z,layer==1u)/size;
    for (var i=0;i<5;i++) {
      let a = f32(i)*2.399963;
      let offset = vec2f(cos(a),-sin(a))*sqrt((f32(i)+.5)/5.)*radius;
      lit += textureSampleCompareLevel(city,compare,c.xy+offset,i32(layer),z-levelRoom(slope,offset));
    }
    lit *= .2;
  }
  // Resolve stair steps only in the close map. A wider filter on the
  // city-wide map can reach metres beyond an opening.
  if layer!=1u || lit<=0. || lit>=1. { return lit; }
  let texel = c.xy*size;
  let t = fract(texel-.5);
  let wx = vec3f(3.-2.*t.x,5.,1.+2.*t.x);
  let wy = vec3f(3.-2.*t.y,5.,1.+2.*t.y);
  let offsets = vec3f(-2,0,2);
  let u = (texel.x-t.x+offsets+vec3f(2.-t.x,2.+t.x,t.x)/wx)/size.x;
  let v = (texel.y-t.y+offsets+vec3f(2.-t.y,2.+t.y,t.y)/wy)/size.y;
  var sum = 0.;
  for (var y=0;y<3;y++) { for (var x=0;x<3;x++) {
    let at = vec2f(u[x],v[y]);
    sum += wx[x]*wy[y]*textureSampleCompareLevel(city,compare,at,1,z-levelRoom(slope,at-c.xy));
  }}
  return mix(lit,smoothstep(.115,.885,sum/81.),smoothstep(0.,.10,min(lit,1.-lit)));
}
fn playerLight(p: vec3f) -> f32 {
  let c = depthCoord(p,2);
  if any(abs(c-.5)>=vec3f(.5)) { return 1.; }
  let size = f32(textureDimensions(moving).x);
  if cachedSun {
    let r = vec2f(1.55)/size;
    return .25*(textureSampleCompareLevel(moving,compare,c.xy+r,0,c.z-.06/153.)+
                textureSampleCompareLevel(moving,compare,c.xy-r,0,c.z-.06/153.)+
                textureSampleCompareLevel(moving,compare,c.xy+vec2f(-r.x,r.y),0,c.z-.06/153.)+
                textureSampleCompareLevel(moving,compare,c.xy+vec2f(r.x,-r.y),0,c.z-.06/153.));
  }
  let centre = clamp(c.xy*size,vec2f(3.5),vec2f(size-3.5));
  let t = fract(centre-.5);
  let wx = vec4f(2.-t.x,2,2,1.+t.x);
  let wy = vec4f(2.-t.y,2,2,1.+t.y);
  let offsets = vec4f(-3,-1,1,3);
  let u = (centre.x-t.x+offsets+vec4f(1,1,1,t.x)/wx)/size;
  let v = (centre.y-t.y+offsets+vec4f(1,1,1,t.y)/wy)/size;
  var lit = 0.;
  for (var y=0;y<4;y++) { for (var x=0;x<4;x++) {
    lit += wx[x]*wy[y]*textureSampleCompareLevel(moving,compare,vec2f(u[x],v[y]),0,c.z-.06/153.);
  }}
  return lit/49.;
}
fn soldierLight(p: vec3f) -> f32 {
  if f.casters.y<=0. { return 1.; }
  let inner = depthCoord(p,3);
  let extent = 2.*max(abs(inner.x-.5),abs(inner.y-.5));
  let i = select(select(5u,4u,extent<4.95),3u,extent<.99);
  if (u32(f.casters.y) & (1u<<(i-3u)))==0u { return 1.; }
  let c = depthCoord(p,i);
  if any(abs(c-.5)>=vec3f(.5)) { return 1.; }
  let bias = select(select(.32,.105,i==4u),.045,i==3u);
  let z = c.z-bias/800.;
  if i!=3u { return textureSampleCompareLevel(moving,compare,c.xy,i32(i)-2,z); }
  let step = .75/f32(textureDimensions(moving).x);
  var lit = 0.;
  for (var y=-1;y<=1;y++) { for (var x=-1;x<=1;x++) {
    let offset = vec2f(f32(x),f32(y))*step;
    lit += textureSampleCompareLevel(moving,compare,c.xy+offset,1,z);
  }}
  return lit/9.;
}
// Light past the city and the actors, with the share of it on a shadow's rim.
fn castCover(p: vec3f, n: vec3f, wall: bool, player: bool) -> vec2f {
  let d = distance(f.eye.xyz,p);
  let far = smoothstep(100.,116.,d);
  var lit = 0.;
  // Count only partially covered filter footprints. The map's distance
  // fade and cascade blend aren't shadow boundaries.
  var rim = 0.;
  if far>0. {
    let c = depthCoord(p+n*f.nearShadow.w,0);
    let reach = cityReach(c,0,wall);
    var fixed = 1.;
    if reach<1. && wall { fixed = bakedLight(p+n*.4); }
    if reach>0. {
      let wide = cityLight(c,0);
      fixed = mix(fixed,wide,reach);
      rim += far*reach*wide*(1.-wide);
    }
    lit += far*fixed;
  }
  if far<1. {
    let c = depthCoord(p+n*f.nearShadow.y,1);
    let reach = cityReach(c,1,wall);
    let near = cityLight(c,1);
    lit += (1.-far)*mix(1.,near,reach);
    rim += (1.-far)*reach*near*(1.-near);
  }
  // The outer soldier volume is 700 x 700 x 800 m, centred on the eye.
  if f.casters.x>0. {
    var actors = 1.;
    if !player { actors = playerLight(p); }
    if d<800. { actors = min(actors,soldierLight(p)); }
    if actors<lit {
      lit = actors;
      rim = actors*(1.-actors);
    }
  }
  return vec2f(lit,rim);
}
fn castLight(p: vec3f, n: vec3f, wall: bool, player: bool) -> f32 {
  if f.sun.w<=0. { return 1.; }
  return mix(1.,castCover(p,n,wall,player).x,f.sun.w);
}

fn volumeAt(p: vec3f, lod: f32) -> f32 {
  let uv = (p - f.puffMin.xyz) / (f.puffMax.xyz - f.puffMin.xyz);
  if any(abs(uv-.5) > vec3f(.5)) { return 0.; }
  return textureSampleLevel(density, clampLinear, uv.yxz, lod).r;
}
fn puff(p: vec3f) -> f32 { return volumeAt(p,0.); }

fn sunThrough(p: vec3f, steps: i32, ground: bool) -> f32 {
  if f.air.w == 0. { return 1.; }
  let top = f.sea.x+f.sea.y;
  var optical = 0.;
  var start = 0.;
  var stride = select(select(72.,42.,steps>6),18.,steps==18);
  for (var i = 0; i < steps; i++) {
    let q = p + f.cloudRay.xyz*(start+.5*stride);
    var low = 1.;
    if ground {
      low = 1.-smoothstep(top,top+100.,q.y);
      if low==0. && f.cloudRay.y>=0. { break; }
    }
    let sample = volumeAt(q,log2(max(stride/22.,1.)));
    optical += saturate((sample-.3)/.4)*stride*low;
    start += stride;
    stride *= select(select(2.1,1.45,steps>6),1.32,steps==18);
  }
  return mix(1., exp(-.07 * optical * f.air.z), f.air.w);
}
fn sunlight(p: vec3f, steps: i32) -> f32 { return sunThrough(p,steps,false); }
// Surfaces take shade only from ground-level cloud: the low deck and the
// feet of heaps rising from it, fading out over 100 m above the deck's top.
// Higher clouds still shade the air, the fish and each other.
fn groundSunlight(p: vec3f, steps: i32) -> f32 { return sunThrough(p,steps,true); }
fn seaTop(p: vec2f, lod: f32) -> f32 {
  return f.sea.x + f.sea.y * textureSampleLevel(sea, repeatLinear, p / f.sea.z + .5, lod).r;
}
fn seaHeight(p: vec2f) -> f32 { return seaTop(p,0.); }

fn hazeAway(ray: vec3f) -> f32 {
  return mix(.5,smoothstep(-1.,1.,-side(ray)),smoothstep(0.,.45,length(ray.xz)*length(f.sun.xz)));
}
fn cloudAway(ray: vec3f) -> f32 { return smoothstep(0.,1.,-dot(ray.xz,f.sun.xz)); }
fn fogInk(ray: vec3f) -> vec3f { return mix(f.ramp[2].rgb,f.away[2].rgb,cloudAway(ray)*f.cloud.w); }

// Match haze.ts. Interpolate opacity at the endpoint before converting
// to depth. A clear key contributes no pigment to the other direction.
struct AirKey { tint: vec3f, amount: f32, depth: f32, blur: f32 }
fn profile(dist: f32, first: i32, count: i32, blend: i32, beta: f32) -> AirKey {
  if count <= 0 { return AirKey(vec3f(0),0.,dist*beta,0.); }
  var a = first;
  let last = first+count-1;
  while a < last && dist >= f.keys[a+1].x { a++; }
  let b = min(a+1,last);
  var t = saturate((dist-f.keys[a].x)/max(.00001,f.keys[b].x-f.keys[a].x));
  if blend == 1 { t = t*t*(3.-2.*t); }
  if blend == 2 { t = 0.; }
  let point = mix(f.keys[a],f.keys[b],t);
  let pigment = mix(f.tints[a].rgb,f.tints[b].rgb,t)/f.hazeBeam.w;
  var depth = -log(max(1.-point.y,1e-8));
  let peak = max(f.keys[a].y,f.keys[b].y);
  if peak > .98 {
    let w = smoothstep(.5,1.,select(t,1.-t,f.keys[a].y>f.keys[b].y));
    depth = mix(depth,-log(max(1.-peak,1e-8)),smoothstep(.98,1.,peak)*w*w*w);
  }
  return AirKey(pigment,point.w,depth,point.z);
}
fn hazeTint(key: AirKey, sky: vec3f, light: vec3f, bearing: f32, strength: f32) -> vec3f {
  let amount = key.amount*strength;
  if amount <= 0. { return sky; }
  let tint = directional(key.tint,bearing,1.)*light;
  let sy = dot(sky,luma);
  let ty = dot(tint,luma);
  if min(sy,ty)<1e-6 { return mix(sky,tint,amount); }
  return mix(sky/sy,tint/ty,amount)*mix(sy,ty,amount);
}
fn heightScale(rise: f32, rate: f32) -> f32 {
  let low = f.eye.y+min(rise,0.);
  let below = clamp(-low,0.,abs(rise));
  let x = (abs(rise)-below)*rate;
  let mean = select((1.-exp(-x))/max(1e-6,x),1.-.5*x,x<.001);
  return mix(mean*exp(-max(low,0.)*rate),1.,below/max(abs(rise),1e-5));
}

fn hazeBlurAt(metres: f32, ray: vec3f, away: f32) -> f32 {
  var blur = profile(metres,0,i32(f.profile.x),i32(f.profile.y),f.air.x).blur;
  if f.profile.z>=0. {
    blur = mix(blur,profile(metres,32,i32(f.profile.z),i32(f.profile.w),f.haze.w).blur,away);
  }
  return blur*heightScale(ray.y*metres,mix(f.height.x,f.height.y,away));
}
fn blendArea(t: f32) -> f32 {
  let x = saturate(t);
  return x*x*x*(1.-.5*x)+max(t-1.,0.);
}
// Integrate the portion inside the mist layer only. The first moment
// locates the sun sample even when the ray just grazes a bank.
fn bankSegment(h: vec2f, d: vec2f, times: vec2f, layer: vec4f, limits: vec2f) -> vec2f {
  if min(h.x,h.y)>=1. || max(h.x,h.y)<0. { return vec2f(0); }
  let clipped = saturate(h);
  var span = vec2f(0,1);
  if abs(h.y-h.x)>1e-5 { span = (clipped-h.x)/(h.y-h.x); }
  let t = (mix(vec2f(d.x),vec2f(d.y),span)-limits.x)/max(limits.y-limits.x,1.);
  var w = smoothstep(0.,1.,(t.x+t.y)*.5);
  if min(t.x,t.y)<1. && max(t.x,t.y)>0. && abs(t.x-t.y)>=.001 { w = saturate((blendArea(t.y)-blendArea(t.x))/(t.y-t.x)); }
  let a = 1.-clipped.x;
  let b = 1.-clipped.y;
  let mean = .5*(a+b);
  let mass = mix(mean,mean*(a*a+b*b)*.5,layer.w);
  let moment = mix((a+2.*b)/6.,(a*a*(a+2.*b)+b*b*(3.*a+4.*b))/20.,layer.w);
  let len = (times.y-times.x)*(span.y-span.x);
  return mix(layer.x,layer.y,w)*len*vec2f(mass,mix(times.x,times.y,span.x)*mass+len*moment);
}
fn bankHeight(p: vec3f, dist: f32, layer: vec4f) -> f32 {
  return (p.y-seaTop(p.xz,min(5.5,log2(2.+dist*.012))))/max(1.,layer.z);
}
// Puffs stay solid down to CLOUD_FADE_END and dissolve into the field's fog
// closer than that, so the camera can fly through them. Keep the range short:
// inside it the smooth field replaces every lobe and billow. DITHER_END
// ends the extra dither on firm rims. Match cloudHaze.ts and cloudvol.ts.
const CLOUD_FADE_END = 56.;
const DITHER_END = 80.;
// The painted puffs supply the distant silhouette. Integrate the density
// between the camera and the first surface as the player crosses that shell.
// Use the optical centre for the light query and leave the fold paint alone.
fn nearBank(ray: vec3f, metres: f32, tint: vec3f) -> Air {
  var path = Air(vec3f(0),1.);
  if f.fog.y>0. {
    let stride = min(metres,CLOUD_FADE_END)/7.;
    for (var i=0;i<7;i++) {
      let t = (f32(i)+.5)*stride;
      let rho = smoothstep(.30,.70,puff(f.eye.xyz+ray*t))*(1.-smoothstep(.6*CLOUD_FADE_END,CLOUD_FADE_END,t));
      path = integrateAir(path,vec3f(t),rho*stride*.07*f.air.z);
    }
  }
  let coverage = 1.-path.transmission;
  let opacity = mix(.90*coverage,1.,f.fog.x)*(1.-exp(-metres/60.));
  var light = tint;
  if coverage>.001 {
    let p = f.eye.xyz + ray*(path.light.x/coverage);
    let beam = sunlight(p,6)*bakedLight(p);
    let strength = smoothstep(.001,.12,coverage)*f.cloudLight.w;
    // Keep the diffuse half-tone as the source in open air. The sky
    // continues to fill the column when a tower cuts off its direct light.
    light *= 1.-.12*strength*(1.-beam);
  }
  return Air(light*opacity,1.-opacity);
}
fn airCityLight(world: vec3f) -> f32 {
  if f.sun.w<=0. { return 1.; }
  let c = depthCoord(world,0);
  let reachWide = cityReach(c,0,true);
  var light = 1.;
  if reachWide>0. && all(abs(c-.5)<vec3f(.5)) {
    light = textureSampleCompareLevel(city,compare,c.xy,0,c.z+f.shadows.z);
  }
  if reachWide<1. { light = mix(bakedLight(world),light,reachWide); }
  return light;
}
fn hazeLight(ray: vec3f, metres: f32, centre: f32, share: f32, phase: f32) -> vec3f {
  var sun = 1.;
  if f.atmosphere.y>0. && any(f.hazeBeam.rgb>vec3f(0)) {
    let reach = min(centre,metres-centre);
    var vis = select(f.quality.z,0.,f.sun.w>0.);
    for (var j=0;f.sun.w>0. && j<i32(f.quality.z);j++) {
      let t = centre+reach*((2.*f32(j)+1.)/f.quality.z-1.);
      let world = f.eye.xyz+ray*t;
      vis += airCityLight(world);
    }
    let cloud = sunlight(f.eye.xyz+ray*centre,select(6,12,f.cloud.y>0));
    sun = mix(1.,vis/f.quality.z*cloud,f.atmosphere.y);
  }
  let fill = mix(f.hazeFill.rgb,f.hazeBelow.rgb,.5*share);
  let incident = max(vec3f(0),fill+f.hazeBeam.rgb*(sun*phase));
  var light = .5+incident/(1.+incident);
  if f.luminous>0. {
    // Keep skylight in shadow and concentrate the warm scattering lobe
    // in the sunlit part of the column, including the cloud-top mist.
    let forward = saturate((phase-.9)/1.3);
    let warm = f.hazeBeam.rgb/max(.001,dot(f.hazeBeam.rgb,luma));
    let daylight = smoothstep(-.04,.15,f.sun.y);
    let tint = mix(vec3f(.66,.74,.98),vec3f(.94,.93,1.),sun);
    light = light*tint+warm*(.62*forward*sun*daylight);
  }
  return light;
}

// Clip to the actual entry and exit of the bank. The sample distances
// stay fixed at the entry even when an intervening roof moves across it.
fn bankMistPath(ray: vec3f, metres: f32, away: f32) -> vec2f {
  let layer = mix(f.mist,f.mistAway,away);
  let distances = mix(f.ranges.xy,f.ranges.zw,away);
  if f.sea.w==0. || max(layer.x,layer.y)<=0. { return vec2f(0); }
  let ceiling = f.sea.x+f.sea.y+layer.z;
  let endY = f.eye.y+ray.y*metres;
  if min(f.eye.y,endY)>=ceiling || max(f.eye.y,endY)<=f.sea.x { return vec2f(0); }
  var start = 0.;
  var end = metres;
  if abs(ray.y)>1e-6 {
    let limits = (vec2f(f.sea.x,ceiling)-f.eye.y)/ray.y;
    start = max(start,min(limits.x,limits.y));
    end = min(end,max(limits.x,limits.y));
  }
  var stride = 64.;
  var stopAt = start+stride;
  let eye = f.eye.xyz-f.player.xyz;
  let closest = -dot(eye,ray);
  var h = bankHeight(f.eye.xyz+ray*start,start,layer);
  var d = length(eye+ray*start);
  var sum = vec2f(0);
  for (var i=0;i<12;i++) {
    var next = min(stopAt,end);
    if closest>start { next = min(next,closest); }
    let height = bankHeight(f.eye.xyz+ray*next,next,layer);
    let dist = length(eye+ray*next);
    sum += bankSegment(vec2f(h,height),vec2f(d,dist),vec2f(start,next),layer,distances);
    if next>=end { break; }
    start = next;
    h = height;
    d = dist;
    if next>=stopAt {
      stride *= 1.6;
      stopAt += stride;
    }
  }
  return sum;
}
// As in haze.ts, add the first moment of the vertical drop to the bank
// mist. Keep level views clear and stop at the bottom of the city.
fn cloudHazePath(ray: vec3f, metres: f32, away: f32) -> vec2f {
  let bank = bankMistPath(ray,metres,away);
  if f.groundHaze.y<=0. || f.groundHaze.x<=0. || ray.y>=0. { return bank; }
  let entry = max(f.eye.y-f.groundHaze.x,0.);
  let drop = min(-ray.y*metres,f.eye.y)-entry;
  if drop<=0. { return bank; }
  let fraction = drop/f.groundHaze.x;
  let centre = (entry+(2./3.)*drop)/-ray.y;
  return bank+f.groundHaze.y*fraction*fraction*vec2f(1.,centre);
}
fn upperHazePath(y: f32, metres: f32) -> vec2f {
  let h = f.eye.y-f.height.z;
  let change = y*metres;
  if f.height.w<=0. || max(h,h+change)<=0. { return vec2f(0); }
  if abs(change)<.001 {
    let density = saturate((h+change*.5)/800.);
    return f.height.w*density*metres*vec2f(1.,.5*metres);
  }
  let bounds = clamp((vec2f(0,800)-h)/y,vec2f(0),vec2f(metres));
  let start = min(bounds.x,bounds.y);
  let span = abs(bounds.x-bounds.y);
  let a = saturate(h/800.);
  let b = saturate((h+change)/800.);
  let mass = span*(a+b)*.5;
  let moment = start*mass+span*span*(a+2.*b)/6.;
  let full = select(bounds.y,metres-bounds.y,y>0.);
  let centre = select(.5*full,metres-.5*full,y>0.);
  return f.height.w*vec2f(mass+full,moment+full*centre);
}

struct HazeView {
  sky: vec3f, fog: vec3f, bank: vec3f, upper: vec3f,
  away: f32, bearing: f32, phase: f32, weight: f32,
}
fn hazeView(ray: vec3f) -> HazeView {
  let sky = mix(f.unpainted.rgb,skyLight(ray),f.atmosphere.x);
  let away = hazeAway(ray);
  let fog = fogInk(ray);
  let az = skySide(ray);
  let bearing = az*select(f.direction.y,f.atmosphere.z,az<0. && f.atmosphere.z>=0.)*f.atmosphere.x;
  let mistA = mix(fog,f.mistTint.rgb/f.hazeBeam.w,f.mistTint.w);
  let mistB = mix(fog,f.awayTint.rgb/f.hazeBeam.w,f.awayTint.w);
  let bank = directional(mix(mistA,mistB,away),bearing,1.);
  let upper = mix(sky,directional(fog,bearing,1.),.65);
  let mu = saturate(dot(ray,f.sun.xyz));
  let phase = .9+.6*pow(mu,6.)+.7*pow(mu,32.);
  return HazeView(sky,fog,bank,upper,away,bearing,phase,mix(f.haze.x,f.haze.y,away));
}

// As in hazeLighting.ts, the contributing surface sets the end of the
// light path. A foreground cloud and a wall behind it see different air.
fn airLighting(ray: vec3f, metres: f32, v: HazeView, world: bool, fade: f32) -> vec4f {
  let key = profile(metres,0,i32(f.profile.x),i32(f.profile.y),f.air.x);
  let rate = mix(f.height.x,f.height.y,v.away);
  let scale = heightScale(ray.y*metres,rate)*(1.-fade);
  var air = key.depth*scale;
  var other = key;
  var share = 0.;
  if f.profile.z>=0. && v.away>0. && fade<1. {
    other = profile(metres,32,i32(f.profile.z),i32(f.profile.w),f.haze.w);
    let opposite = other.depth*scale;
    air = mix(air,opposite,v.away);
    share = v.away*opposite/max(air,1e-8);
  }
  let end = mix(min(metres,f.air.y),f.air.y,fade);
  let mist = cloudHazePath(ray,end,v.away);
  let high = upperHazePath(ray.y,end);
  let depth = air+mist.x+high.x;
  if depth<1e-6 { return vec4f(v.sky,0); }
  let centre = (.5*metres*air+mist.y+high.y)/depth;
  let light = hazeLight(ray,max(metres,end),centre,mist.x/depth,v.phase);
  var sky = v.sky*light;
  if world { sky = mix(vec3f(dot(sky,luma)),sky,f.direction.w); }
  let strength = exp(-max(f.eye.y+ray.y*metres,0.)*rate);
  var source = hazeTint(key,sky,light,v.bearing,strength);
  if share>0. { source = mix(source,hazeTint(other,sky,light,v.bearing,strength),share); }
  if high.x>0. { source = mix(source,v.upper*light,high.x/(air+high.x)); }
  source = mix(source,v.bank*light,mist.x/depth);
  if f.luminous>0. && v.phase>.925 {
    // Integrate the shafts between towers in the same view volume as haze.
    // Limit the path to the visible segment. Diffuse sky remains in umbra.
    let reach = min(1100.,end);
    let low = smoothstep(-.045,.12,f.sun.y)*(1.-smoothstep(.3,.66,f.sun.y));
    let beam = smoothstep(.925,1.75,v.phase)*low;
    if beam>0. {
      // The unshadowed column receives the full beam. Reducing shadow
      // strength should lift blocked air without dimming open sky.
      var direct = 1.;
      if f.sun.w>0. && f.atmosphere.y>0. {
        var exposed = 0.;
        let count = select(6,16,fastLighting);
        for (var i=0; i<count; i++) {
          let t = (f32(i)+.5)/f32(count);
          exposed += bakedLight(f.eye.xyz+ray*(t*reach));
        }
        let cloud = sunlight(f.eye.xyz+ray*(.5*reach),6);
        direct = mix(1.,exposed/f32(count)*cloud,f.atmosphere.y*f.sun.w);
      }
      let colour = f.hazeBeam.rgb/max(.001,dot(f.hazeBeam.rgb,luma));
      let shaft = beam*min(1.,reach/420.)*(1.-smoothstep(1050.,2400.,end));
      let radiance = colour*(.85*direct/max(.001,f.hazeBeam.w));
      source = source*(1.-.65*shaft*(1.-direct))+radiance*shaft;
    }
  }
  return vec4f(source,depth);
}
fn applyAir(colour: vec3f, light: vec4f, v: HazeView, shade: f32, world: bool, fade: f32) -> vec3f {
  let depth = light.a;
  if depth<1e-6 { return colour; }
  let source = light.rgb;
  let weight = v.weight*(1.-fade);
  let hold = .55*min(weight,1.);
  let through = exp(-depth*(1.-hold));
  let value = dot(colour,luma);
  let sourceY = dot(source,luma);
  let sensitivity = select(saturate(shade),1.-smoothstep(0.,.22*f.hazeFill.w,value),world);
  let extra = 1.-exp(-depth*(hold+.6*weight));
  let budget = min(extra*sourceY,f.hazeBelow.w*f.hazeFill.w);
  let lift = min(extra*max(0.,sourceY-value),budget*sensitivity);
  let excess = max(value-sourceY,0.)*f.hazeBeam.w;
  let visible = through/(1.+f.haze.z*(1.-through)*excess);
  return mix(source,colour+lift,visible);
}
fn litHaze(colour: vec3f, ray: vec3f, metres: f32, v: HazeView, shade: f32, world: bool, fade: f32) -> vec3f {
  return applyAir(colour,airLighting(ray,metres,v,world,fade),v,shade,world,fade);
}
fn skyMist(v: HazeView, ray: vec3f) -> vec4f {
  let mist = cloudHazePath(ray,f.air.y,v.away);
  let high = upperHazePath(ray.y,f.air.y);
  let depth = mist.x+high.x;
  if depth<1e-6 { return vec4f(0); }
  let centre = (mist.y+high.y)/depth;
  let light = hazeLight(ray,f.air.y,centre,mist.x/depth,v.phase);
  let far = smoothstep(800.,3400.,mist.y/max(mist.x,1e-6))*(1.-smoothstep(.12,.32,abs(ray.y)));
  let source = mix(v.bank*light,v.sky,.95*far*f.atmosphere.x);
  let colour = mix(source,v.upper*light,high.x/depth);
  return vec4f(colour,1.-exp(-depth));
}

fn facadeValue(n: vec2f, sun: vec2f) -> f32 {
  let horizontal = length(sun);
  let az = sun/max(.001,horizontal);
  let facing = dot(n,az);
  let side = dot(n,vec2f(az.y,-az.x));
  let direct = 1.-smoothstep(.44,.91,facing-.30*side);
  let fill = smoothstep(-.72,.72,side);
  let weight = mix(fill,direct,smoothstep(-.50,.45,facing));
  return 1.-.65*f.gain.w*weight*smoothstep(0.,.45,horizontal);
}
