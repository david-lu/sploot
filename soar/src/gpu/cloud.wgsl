// Cache light scattered along a view ray separately from surface paint.
// Depth slices are logarithmic, with the last slice reserved for the sky.
// The material, shadow lift and opacity are still evaluated at every pixel.
@group(1) @binding(0) var airOutput: texture_storage_3d<rgba16float,write>;
@group(1) @binding(1) var sunOutput: texture_storage_3d<rgba8unorm,write>;
@group(3) @binding(4) var airGrid: texture_3d<f32>;
@compute @workgroup_size(8,8)
fn lightAir(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(airOutput);
  let ray = rayAt((vec2f(id.xy)+.5)/vec2f(size.xy)*f.screen.xy);
  let v = hazeView(ray);
  // Sample the same sun ray for every surface in this cell. Quadratic
  // spacing keeps the finest slices around the player and nearby roofs.
  if f.shadowStyle.w>0. && f.air.w>0. {
    let z = f32(id.z)/f32(size.z-1);
    let p = f.eye.xyz + ray*(z*z*f.cloudRay.w);
    textureStore(sunOutput,vec3i(id),vec4f(groundSunlight(p+f.cloudRay.xyz*2.,18)));
  }
  if id.z == size.z-1 {
    textureStore(airOutput,vec3i(id),skyMist(v,ray));
    return;
  }
  let metres = 8.*(exp2(f32(id.z)/f32(size.z-2)*log2(1.+f.air.y/8.))-1.);
  let lighting = airLighting(ray,metres,v,false,0.);
  textureStore(airOutput,vec3i(id),lighting);
}

var<private> viewUV: vec2f;
fn viewHaze(colour: vec3f, ray: vec3f, metres: f32, v: HazeView, shade: f32, world: bool, fade: f32) -> vec3f {
  if !fastLighting { return litHaze(colour,ray,metres,v,shade,world,fade); }
  let slices = f32(textureDimensions(airGrid).z);
  let z = saturate(log2(1.+metres/8.)/log2(1.+f.air.y/8.));
  let uvw = vec3f(viewUV,(z*(slices-2.)+.5)/slices);
  var lighting = textureSampleLevel(airGrid,clampLinear,uvw,0);
  if world {
    lighting = vec4f(mix(vec3f(dot(lighting.rgb,luma)),lighting.rgb,f.direction.w),lighting.a);
  }
  return applyAir(colour,lighting,v,shade,world,fade);
}

@group(3) @binding(2) var skyline: texture_2d<f32>;

fn horizonPaint(colour: vec3f, sky: vec3f, band: f32, metres: f32) -> vec3f {
  let weight = band*smoothstep(1900.,3100.,metres);
  let skyY = max(dot(sky,luma),1e-6);
  let y = max(dot(colour,luma),1e-6);
  let ratio = y/skyY;
  if ratio<=.52 || weight<=0. { return colour; }
  let excess = ratio-.52;
  let level = .52+.39*excess/(.39+excess);
  let tint = mix(colour/y,sky/skyY,.75*smoothstep(.62,1.9,ratio));
  return mix(colour,tint*(skyY*level),weight);
}

fn cloudContrastAt(metres: f32) -> f32 {
  let t = metres/max(f.fog.w,1.);
  let loss = 1.-f.fog.z;
  return (1.-loss*smoothstep(.15,1.,t))*(1.-loss*smoothstep(1.,2.5,t));
}
fn cloudAtHorizon(colour: vec3f, horizon: vec4f, metres: f32, contrast: f32) -> vec3f {
  let c = horizonPaint(colour,horizon.rgb,horizon.a,metres);
  let dissolve = horizon.a*(1.-smoothstep(0.,.12,contrast));
  return mix(c,horizon.rgb,dissolve);
}
fn cloudInAir(colour: vec3f, ray: vec3f, metres: f32, v: HazeView, horizon: vec4f, shade: f32) -> vec3f {
  let contrast = cloudContrastAt(metres);
  let c = viewHaze(mix(v.sky,colour,contrast),ray,metres,v,shade*contrast,false,0.);
  return cloudAtHorizon(c,horizon,metres,contrast);
}

fn cloudSheen(n: vec3f, eye: vec3f) -> f32 {
  let facing = min(dot(n,f.sun.xyz),dot(n,eye));
  let lobe = smoothstep(.42,1.,dot(reflect(-f.sun.xyz,n),eye));
  return f.transition.z*smoothstep(0.,.04,f.sun.y)*smoothstep(0.,.35,facing)*lobe*lobe;
}
fn cloudHighlight(low: f32, high: f32, light: f32, soft: f32) -> f32 {
  let spread = .5*max(.56-(high-low),0.)*mix(f.softness.y,1.,soft);
  return smoothstep(low-spread,high+spread,light);
}
fn seaSample(uv: vec2f, lod: f32) -> f32 {
  return textureSampleLevel(sea,repeatLinear,uv,lod).r;
}
fn seaNormal(uv: vec2f, lod: f32) -> vec3f {
  let dx = vec2f(19./f.sea.z,0);
  let x = seaSample(uv-dx,lod)-seaSample(uv+dx,lod);
  let z = seaSample(uv-dx.yx,lod)-seaSample(uv+dx.yx,lod);
  return normalize(vec3f(x,38./f.sea.y,z));
}
fn outlineHash(p: vec2f) -> f32 {
  return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);
}
fn outlineNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let u = smoothstep(vec2f(0),vec2f(1),fract(p));
  return mix(mix(outlineHash(i),outlineHash(i+vec2f(1,0)),u.x),
             mix(outlineHash(i+vec2f(0,1)),outlineHash(i+1.),u.x),u.y);
}

// Borrow paint only across a break in slope. The second channel controls
// the same stroke in the glint on the crest.
fn seaWash(uv: vec2f, height: f32, lod: f32, foot: f32, n: vec3f) -> vec2f {
  let strength = min(1.,f.pigment.x*(f.edgeWash.x+(1.-f.edgeWash.x)*.6*f.folds.z));
  if strength<=0. || textureDimensions(dabs).x<2u { return vec2f(0); }
  let along = f.sun.xz+vec2f(.32,.45);
  let p = vec3f((uv.x-.5)*f.sea.z,f.sea.x+height*f.sea.y,(uv.y-.5)*f.sea.z);
  let reach = min(58.,f.edgeWash.y*.55*foot*f.layers.y)*bleedScale(p);
  let stepUV = along/max(.1,length(along))*reach/f.sea.z;
  let a = .52*dot(seaNormal(uv-stepUV,lod)-n,f.sun.xyz)+.62*(seaSample(uv-stepUV,lod)-height);
  let b = .52*dot(seaNormal(uv+stepUV,lod)-n,f.sun.xyz)+.62*(seaSample(uv+stepUV,lod)-height);
  let edge = smoothstep(.04,.24,max(abs(a),abs(b)));
  if edge<=0. { return vec2f(0); }
  let wet = wetness(p,f.edgeWash.w);
  let ink = dapple(p,.0035/(f.pigment.y*f.edgeBrush.x),foot,f.edgeWash.w*(1.-smoothstep(.51,.76,wet)));
  let drag = smoothstep(.24,.74,ink)*2.-1.;
  let pull = select(min(0.,min(a,b)),max(0.,max(a,b)),drag>0.);
  return vec2f(clamp(pull,-.24,.24)*abs(drag)*edge*strength*smoothstep(.29,.55,wet),
               drag*edge*min(1.,f.folds.z*f.pigment.x));
}

fn distantSea(ray: vec3f, v: HazeView, horizon: vec4f) -> vec4f {
  let altitude = f.eye.y-f.sea.x;
  if f.sea.w<=0 || ray.y>=0 || altitude<=0 { return vec4f(0); }
  let down = max(-ray.y,.001);
  let dist = altitude/down;
  if dist>=22000. { return vec4f(0); }
  let p = f.eye.xz+ray.xz*dist;
  var uv = p/f.sea.z+.5;
  let bend = vec2f(outlineNoise(uv*3.7),outlineNoise(uv*4.1+17.5))-.5;
  uv += bend*.1*smoothstep(.5,.85,max(abs(p.x),abs(p.y))/f.sea.z);
  let foot = dist/(f.eye.w*down);
  let lod = max(.6,log2(foot*f32(textureDimensions(sea).x)/f.sea.z));
  let offset = ray.xz*min(altitude,f.sea.y)*.5/((down+.27)*f.sea.z);
  var height = 1.;
  var gap = 1.;
  for (var i=0;i<=i32(f.quality.y);i++) {
    height = 1.-f32(i)/f.quality.y;
    let above = height-seaSample(uv-height*offset,lod);
    if above<=0. {
      height += (-above/(gap-above))/f.quality.y;
      break;
    }
    gap = above;
  }
  uv -= height*offset;
  let n = seaNormal(uv,lod);
  let bank = seaSample(uv,max(lod,4.5));
  var light = dot(n,f.sun.xyz)*.52+.62*height+.28*(bank-.36)-.34-.11*f.sun.y+bend.x*.18;
  let away = cloudAway(ray);
  let share = away*f.cloud.w;
  let custom = mix(f32(f.counts.x>0),f32(f.counts.z>0),share);
  var wash = vec2f(0);
  if custom<1. {
    wash = seaWash(uv,height,lod,foot,n);
    light += wash.x*(1.-custom);
  }
  let crest = mix(f.ramp[3].rgb,f.away[3].rgb,share);
  let ink = mix(f.ramp[1].rgb,f.away[1].rgb,share);
  let exposed = cloudTransition(-.46,.24,light,0.);
  var shade = mix(mix(f.ramp[0].rgb,f.away[0].rgb,share),ink,exposed);
  shade += max(vec3f(0),mix(ink,f.anti.rgb,.55)-shade)*(away*f.softness.w*exposed);
  let lit = mix(fogInk(ray),crest,cloudHighlight(.26,.65,light,share*f.softness.z));
  let sun = mix(cloudTransition(.03,.3,light,0.),cloudTransition(-.08,.62,light,0.),away*f.softness.x);
  var c = mix(shade,max(shade,lit),sun);
  if custom>0. {
    let world = vec3f(p.x,f.sea.x+height*f.sea.y,p.y);
    c = mix(c,bandPaint(0,bandValue(exposed,light,away),share,world,foot,true).rgb,custom);
  }
  var sheen = cloudSheen(n,-ray)*sun;
  sheen += f.layers.w*(1.-custom)*wash.y*sheen*(1.-sheen);
  c += max(1.08*1.08*crest-c,vec3f(0))*sheen;
  c = cloudInAir(c,ray,dist,v,horizon,1.-sun);
  return vec4f(c,smoothstep(0.,.16,down)*(1.-smoothstep(6000.,22000.,dist)));
}

fn skylineLayer(ray: vec3f, pixel: vec2f, v: HazeView, horizon: vec4f) -> vec4f {
  if f.skyline.w<=0. { return vec4f(0); }
  let data = textureSampleLevel(skyline,clampLinear,pixel/f.screen.xy,0);
  if data.a<=.001 { return vec4f(0); }
  let surface = data.rgb/data.a;
  let d = surface.x;
  if d>=17500. { return vec4f(0); }
  var light = surface.y;
  let bank = max(surface.z,0.);
  let wallValue = 1.+min(surface.z,0.);
  let p = f.eye.xyz+ray*d;
  let above = p.y-seaTop(p.xz,3.);
  let opacity = data.a*smoothstep(-40.,mix(315.,145.,bank),above);
  if opacity<=.001 { return vec4f(0); }
  let away = cloudAway(ray);
  let share = away*f.cloud.w;
  let deep = mix(f.ramp[0].rgb,f.away[0].rgb,share);
  let ink = mix(f.ramp[1].rgb,f.away[1].rgb,share);
  let crest = mix(f.ramp[3].rgb,f.away[3].rgb,share);
  let custom = mix(f32(f.counts.x>0),f32(f.counts.z>0),share);
  let foot = d/f.eye.w;
  if custom<1. && bank>0. && f.folds.z*f.pigment.x>0. && light>-.12 && light<.62 && textureDimensions(dabs).x>1u {
    let edge = smoothstep(-.12,.08,light)*(1.-smoothstep(.41,.62,light));
    let brush = dapple(p,.002/(f.pigment.y*f.edgeBrush.x),foot,0.);
    light += 1.35*(brush-.5)*edge*f.folds.z*f.pigment.x*bank*(1.-custom);
  }
  let exposed = cloudTransition(-.68,.18,light,0.);
  var shade = mix(deep,ink,exposed);
  shade += max(vec3f(0),mix(ink,f.anti.rgb,.55)-shade)*(away*f.softness.w*exposed);
  let lit = mix(fogInk(ray),crest,cloudHighlight(.24,.58,light,share*f.softness.z));
  let sun = mix(cloudTransition(.04,.25,light,0.),cloudTransition(-.08,.62,light,0.),away*f.softness.x);
  var cloud = mix(shade,max(shade,lit),sun);
  if custom>0. && bank>0. {
    cloud = mix(cloud,bandPaint(0,bandValue(exposed,light,away),share,p,foot,true).rgb,custom);
  }
  let fill = mix(deep,ink,.55)*(.04+.92*max(light,0.));
  let filterRGB = f.awaySun.rgb*(dot(f.hazeBeam.rgb,luma)/max(dot(f.hazeBeam.rgb*f.awaySun.rgb,luma),1e-6));
  let sunlight = f.hazeBeam.rgb*mix(vec3f(1),filterRGB*f.awaySun.w,f.shift.w*away);
  let beam = f.hazeFill.w*sunlight*max(light-.32,0.)*(1.+f.surface.y);
  let wall = (fill+.29*beam)*f.skyline.rgb*wallValue;
  let contrast = mix(1.,cloudContrastAt(d),bank);
  let source = mix(v.sky,mix(wall,cloud,bank),contrast);
  var colour = viewHaze(source,ray,d,v,(1.-sun)*contrast,bank<.5,0.);
  let ridge = smoothstep(2300.,5100.,d)*(1.-bank)*f.shift.w*away;
  colour = mix(horizon.rgb,colour,1./(1.+8.*ridge));
  colour = mix(cloudAtHorizon(colour,horizon,d,contrast),horizon.rgb,smoothstep(3000.,17500.,d));
  return vec4f(colour,opacity*(1.-smoothstep(13500.,17500.,d)));
}
struct Distant { colour: vec4f, metres: f32 }
fn distantView(pixel: vec2f, ray: vec3f, v: HazeView, horizon: vec4f) -> Distant {
  if f.sea.w<=0. { return Distant(vec4f(0),0); }
  let ridge = skylineLayer(ray,pixel,v,horizon);
  let data = textureLoad(skyline,vec2i(pixel),0);
  let d = data.x/max(data.a,.001);
  if ridge.a>=1. { return Distant(ridge,d); }
  let deck = distantSea(ray,v,horizon);
  let coverage = ridge.a+deck.a*(1.-ridge.a);
  let share = ridge.a/max(coverage,1e-6);
  let metres = mix((f.eye.y-f.sea.x)/max(-ray.y,.001),d,share);
  return Distant(vec4f(mix(deck.rgb,ridge.rgb,share),coverage),metres);
}

fn background(d: vec3f) -> vec3f {
  var c = paintedSky(d);
  let r = length(d-f.sun.xyz)/max(f.sky.y,.0001);
  let edge = max(r-1.,0.);
  let halo = .30*exp2(-2.8*edge)+.07*exp2(-.7*edge);
  let tint = mix(f.glow.rgb,f.disc.rgb,.35)+.8*dot(c,luma);
  c += tint*(halo*f.sky.z*f.amounts.w);
  if d.y>=0 { c = mix(c,f.disc.rgb,(1.-smoothstep(.64,1.36,r*r))*f.amounts.w); }
  return c;
}

// Widen the shadow and half-tone boundaries around their original centres.
// Custom ramps and the final highlight retain their own widths.
fn cloudTransition(low: f32, high: f32, value: f32, custom: f32) -> f32 {
  let extra = .5*(f.colourStroke.x-1.)*(high-low)*(1.-custom);
  return smoothstep(low-extra,high+extra,value);
}

struct Ball { centre: vec4f, radii: vec4f, form: vec4f, extent: vec4f }
@group(1) @binding(0) var<storage, read> balls: array<Ball>;
@group(1) @binding(1) var<storage, read> puffDirections: array<vec4f>;
struct PuffVertex {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) form: vec3f,
  @location(3) facing: f32,
  @location(4) @interpolate(flat) bank: vec4f,
  @location(5) @interpolate(flat) centre: vec4f,
  @location(6) lighting: vec4f,
  @location(7) pressure: vec4f,
  @location(8) @interpolate(flat) ball: vec4f,
}
// Broad joins remain visible beyond the reach of the fine fold texture.
fn puffJoin(metres: f32) -> f32 {
  return 1.-smoothstep(250.,2600.,metres);
}
fn nearby(metres: f32) -> f32 {
  return 1.-smoothstep(f.transition.x, max(f.transition.y, f.transition.x+.01), metres);
}
// Paint changes with distance. Up close the whole surface carries soft,
// blended strokes. Farther away the bank softens and fades into the sky.
fn farPaint(metres: f32) -> f32 {
  return smoothstep(200.,1100.,metres);
}
// The marks at colour boundaries and silhouettes break up each lobe's
// round shading and outline. Up close the smudge reaches farther across
// the cloud (rimScale) and blends the bands into each other itself, so the
// marks give way to it: a texture laid over a near cloud reads as spots.
fn boundaryPaint(metres: f32) -> f32 {
  let smudge = rimScale(metres);
  return smoothstep(PUFF_FADE_START,CLOUD_FADE_END,metres)/(smudge*smudge);
}
// The rims, their softness and the soft edge are measured in page pixels.
// A near lobe fills the page, so a rim that width would vanish on it.
// Nearer than RIM_DISTANCE they keep the width they have on the cloud
// there instead, growing on the page as the cloud comes closer, up to
// RIM_MOST times as wide. Match rimScale in cloudvol.ts.
const RIM_DISTANCE = 400.;
const RIM_MOST = 6.;
fn rimScale(metres: f32) -> f32 {
  return clamp(RIM_DISTANCE/max(metres,1.),1.,RIM_MOST);
}
const FAR_BRUSH = 3.;
const FAR_SOFT = 4.;
// How far light travels inside a firm puff, in metres, and how much of it
// each scattering returns.
const SCATTER_LENGTH = 110.;
const CLOUD_ALBEDO = .85;
// The softest stretch of a rim reaches twice the bleed width up close.
const SOFT_REACH = 2.;
fn brushReach(metres: f32) -> f32 {
  return SOFT_REACH*(1.+FAR_BRUSH)*rimScale(metres);
}
// The two noise samples at a puff direction depend only on the ball. The
// listed puffs keep them in slots (puffNoise.ts), filled by fillPuffNoise.
@group(1) @binding(2) var<storage, read> cachedNoise: array<vec2f>;
override noiseCache: bool = false;
var<private> noiseSlot: f32 = -1.;
fn puffNoise(point: vec3f, r: f32, seed: f32, index: u32) -> vec2f {
  if noiseCache && noiseSlot>=0. { return cachedNoise[u32(noiseSlot)+index%16u+index/16u*2048u]; }
  let uv = point/(r*1.5+30.)+seed*7.3;
  let fine = point/(r*.45+14.)+seed*3.1;
  return vec2f(textureSampleLevel(detail,repeatLinear,uv,0).r,textureSampleLevel(detail,repeatLinear,fine,0).r);
}
// A real lobe is never a ball. Each puff leans its own way: it swells out
// on one side, mostly up and outward, sinks a little across from it, and
// sits on a flattened base, and is drawn out along one level axis. The change is smooth over the whole puff, so
// it reshapes the outline without the faceting that noise there would
// cause. The lean is seeded by the puff's centre. Match puffShape in
// cloudvol.ts.
const PUFF_SWELL = .4;
const PUFF_DENT = .16;
const PUFF_STRETCH = .22;
const PUFF_BASE = .3;
fn puffShape(dir: vec3f, centre: vec3f) -> vec3f {
  var q = fract(centre*vec3f(.1031,.103,.0973));
  q += dot(q,q.yxz+33.33);
  let h = fract((q.xxy+q.yzz)*q.zyx);
  let turn = h.x*6.2831853;
  let lean = normalize(vec3f(cos(turn),.3+.9*h.y,sin(turn)));
  let side = dot(dir,lean);
  let ahead = max(side,0.);
  let back = max(-side,0.);
  let swell = 1.+PUFF_SWELL*(.4+.6*h.z)*ahead*ahead-PUFF_DENT*back*back;
  let base = 1.-PUFF_BASE*smoothstep(-.1,-.8,dir.y);
  let along = dot(dir.xz,vec2f(sin(turn),-cos(turn)));
  let stretch = 1.+PUFF_STRETCH*h.y*(along*along-.4);
  return vec3f(dir.x,dir.y*base,dir.z)*swell*stretch;
}
fn surface(b: Ball, dir: vec3f, scale: vec3f, r: f32, index: u32) -> vec3f {
  // Noise stays keyed to the round puff, as fillPuffNoise caches it.
  let point = b.centre.xyz+dir*b.radii.xyz;
  let noise = puffNoise(point,r,b.centre.w,index);
  let offset = puffShape(dir,b.centre.xyz)*b.radii.xyz;
  // Match the silhouette filter in BALL_VERT, before the mesh blend.
  let eye = (f.eye.xyz-b.centre.xyz)/b.radii.xyz-dir*scale.x;
  let invRange = inverseSqrt(max(dot(eye,eye),1e-6));
  let view = max(0.,dot(dir,eye)*invRange);
  let radius = f.puffMesh.x*invRange;
  let band = clamp(.06*f.puffMesh.y,.16*radius,.28*radius);
  let rim = 1.-smoothstep(.04*band,band,.5*radius*view*view);
  let roundness = rim*(1.-b.radii.w*(1.-smoothstep(90.,240.,radius)));
  var gain = mix(vec2f(1),vec2f(f.puffMin.w,f.puffMax.w),roundness);
  // A lobe with billows (BILLOW_PARENT in puffs.ts) takes its relief from
  // them. Broad noise would swell it by a fifth of its radius and bury them.
  gain.x *= 1.-smoothstep(80.,90.,r);
  let roll = gain.x*scale.y*(noise.x-.55) + gain.y*scale.z*(noise.y-.55);
  return b.centre.xyz + offset * (scale.x+roll);
}
// Subdivide after displacement, using the same samples and weights as WebGL.
struct PuffPoint { p: vec3f, n: vec3f, facing: f32 }
fn curvedPuff(b: Ball, first: vec4f, last: vec4f, scale: vec3f, r: f32) -> PuffPoint {
  var point: PuffPoint;
  for (var i=0u; i<7u; i++) {
    var tap: u32;
    if i<4u { tap = u32(first[i]); } else { tap = u32(last[i-4u]); }
    if tap==0u { break; }
    let dir = puffDirections[tap/256u].xyz;
    let weight = f32(tap%256u)/128.;
    let p = surface(b,dir,scale,r,tap/256u);
    point.p += p*weight;
    point.n += normalize(dir/b.radii.xyz)*weight;
    point.facing += dot(dir,normalize((f.eye.xyz-p)/b.radii.xyz))*weight;
  }
  return point;
}
@vertex fn cloudVertex(@location(0) dir: vec3f, @location(1) a: vec4f, @location(2) e: vec4f,
                       @location(3) coarseA: vec4f, @location(4) coarseB: vec4f, @location(5) id: u32,
                       @location(6) slot: f32, @builtin(vertex_index) vertex: u32) -> PuffVertex {
  noiseSlot = slot;
  let b = balls[id];
  let r = max(max(b.radii.x,b.radii.y), b.radii.z);
  let dist = distance(b.centre.xyz,f.eye.xyz);
  let px = r*f.puffMesh.x/max(dist,1.);
  let lod = r*f.puffMesh.x/max(dist-r,30.);
  let quality = mix(f.cloud.x,1.,nearby(dist-r));
  let rim = (1.+.45*b.radii.w*smoothstep(85.,140.,lod));
  let scale = smoothstep(2.5,6.,px*quality)*vec3f(1.08,.34*rim*smoothstep(3.,8.,px),.19*rim*smoothstep(8.,22.,px));
  var p: vec3f;
  var n: vec3f;
  var facing: f32;
  if a.w<0. {
    let curve = lod*quality*select(f.blur.w,1.,b.radii.w>0.);
    let fine = curvedPuff(b,e,a,scale,r);
    p = fine.p;
    n = fine.n;
    facing = fine.facing;
    if curve < -1.65*a.w {
      let coarse = curvedPuff(b,coarseB,coarseA,scale,r);
      let t = smoothstep(-a.w,-1.65*a.w,curve);
      p = mix(coarse.p,p,t);
      n = mix(coarse.n,n,t);
      facing = mix(coarse.facing,facing,t);
    }
  } else {
    p = surface(b,dir,scale,r,vertex);
    n = normalize(dir/b.radii.xyz);
    facing = dot(dir,normalize((f.eye.xyz-p)/b.radii.xyz));
  }
  if a.w>0 && lod*quality<1.65*a.w {
    let parents = u32(e.w);
    let pa = surface(b,a.xyz,scale,r,parents/1024u);
    let pb = surface(b,e.xyz,scale,r,parents%1024u);
    let na = normalize(a.xyz/b.radii.xyz);
    let nb = normalize(e.xyz/b.radii.xyz);
    let fa = dot(a.xyz,normalize((f.eye.xyz-pa)/b.radii.xyz));
    let fb = dot(e.xyz,normalize((f.eye.xyz-pb)/b.radii.xyz));
    let t = smoothstep(a.w,1.65*a.w,lod*quality);
    p = mix(.5*(pa+pb),p,t);
    n = mix(.5*(na+nb),n,t);
    facing = mix(.5*(fa+fb),facing,t);
  }
  let bank = vec4f(b.form.y,b.radii.w,r,r/max(b.extent.x,b.extent.z));
  var result = PuffVertex(f.vp*vec4f(p,1),p,n,(p-b.form.xyz)/b.extent.xyz,facing,bank,b.form,vec4f(0),vec4f(0),vec4f(b.centre.xyz,r));
  if fastLighting {
    let eye = p-f.eye.xyz;
    let colour = cloudPaint(result,normalize(eye),length(eye),length(eye)/f.eye.w);
    result.lighting = vec4f(sqrt(max(colour.paint.rgb,vec3f(0))),colour.paint.a);
    result.pressure = colour.marks;
  }
  return result;
}

fn cloudAt(p: vec3f, reach: f32, width: f32) -> f32 {
  // For cached light, take the nearest density mip at each fixed probe.
  let lod = log2(max(reach/44.,1.));
  let sample = volumeAt(p,select(lod,round(lod),fastLighting));
  return saturate((sample-.5)/width+.5);
}
fn cloudOcclusion(p: vec3f, n: vec3f, underside: f32) -> f32 {
  let q = p+n*mix(52.,27.,underside);
  let dx = vec3f(63,0,0);
  return .25*(cloudAt(q+dx,105.,.4)+cloudAt(q-dx,105.,.4)
             +cloudAt(q+dx.zyx,105.,.4)+cloudAt(q-dx.zyx,105.,.4));
}
fn unionFacing(p: vec3f, level: f32) -> vec4f {
  let dx = vec3f(mix(42.,26.,level),0,0);
  let lod = mix(1.45,.7,level);
  let slope = vec3f(volumeAt(p-dx,lod)-volumeAt(p+dx,lod),
                    volumeAt(p-dx.yxz,lod)-volumeAt(p+dx.yxz,lod),
                    volumeAt(p-dx.zyx,lod)-volumeAt(p+dx.zyx,lod));
  let m = length(slope);
  return vec4f(slope/max(.0001,m),m);
}

// The fast march takes the even probes. Near the transition only the
// missing odd probes are needed to blend to full lighting.
fn transmission(p: vec3f, high: f32) -> f32 {
  var even = 0.;
  var odd = 0.;
  let width = .4+.6*f.cloudLight.x;
  for (var i=0; i<6; i+=2) {
    let d = 36.*exp2(f32(i));
    let offset = f.sun.xyz*d;
    even += cloudAt(p+offset,d,width)*(1.+.18*f32(i));
    if high > 0 {
      odd += cloudAt(p+2.*offset,2.*d,width)*(1.18+.18*f32(i));
    }
  }
  return exp(-1.45*mix(2.*even,even+odd,high)*pow(max(.1,f.air.z),.9));
}
fn bandValue(level: f32, light: f32, away: f32) -> f32 {
  let beam = light-.26*away*f.softness.x;
  return mix(.32*level,clamp(.49+.60*(beam-.055),.32,1.),smoothstep(-.24,.02,beam));
}
fn bandPressure(brush: f32, style: vec4f, world: vec3f, foot: f32) -> f32 {
  if brush<.5 || style.z*f.pigment.x<=0. || textureDimensions(dabs).x<2u { return 0.; }
  var unit = .008/(f.pigment.y*style.w);
  var p = world;
  var size = foot;
  if brush>2.5 { unit *= 3.4; }
  else if brush>1.5 {
    p = vec3f(world.x*.29,world.y*1.9+world.x*.62,world.z*.54);
    size *= 1.5;
  }
  let ink = dapple(p,unit,size,0.);
  return style.z*(2.*smoothstep(.25,.75,ink)-1.);
}
// Alpha carries brush pressure to the colour boundary pass. Only the distant
// deck has no coverage buffer and moves the gradient transition directly.
fn band(first: i32, count: i32, x: f32, world: vec3f, foot: f32, distant: bool) -> vec4f {
  var j = first;
  while j<first+count-2 && x>=f.bands[j+1].w { j++; }
  let a = f.bands[j];
  let b = f.bands[j+1];
  let style = f.styles[j];
  var t = saturate((x-a.w)/max(.00001,b.w-a.w));
  var pressure = 0.;
  if any(a.rgb!=b.rgb) {
    pressure = bandPressure(f.bandBrush[j%16][j/16],style,world,foot);
    if first%16==8 { pressure *= 4.*t*(1.-t); }
  }
  if distant { t += .55*clamp(pressure*f.pigment.x,-1.,1.)*t*(1.-t); }
  let u = t+.8*style.y*t*(1.-t);
  let width = max(.005,.5*style.x);
  let core = smoothstep(.5-width,.5+width,u);
  let weight = mix(core,u,style.x*style.x+.24*style.y*(1.-style.x));
  return vec4f(mix(a.rgb,b.rgb,weight),pressure);
}
fn bandPaint(first: i32, x: f32, share: f32, p: vec3f, foot: f32, distant: bool) -> vec4f {
  let count = i32(f.counts[first/8]);
  let other = i32(f.counts[first/8+2]);
  if other==0 || share<=0. { return band(first,count,x,p,foot,distant); }
  if count==0 || share>=1. { return band(first+16,other,x,p,foot,distant); }
  return mix(band(first,count,x,p,foot,distant),band(first+16,other,x,p,foot,distant),share);
}
fn bankVisibility(p: vec3f, dist: f32) -> f32 {
  let c = depthCoord(p,0);
  if f.sun.w<=0. { return 1.; }
  let fade = smoothstep(.55,.86,dist/max(f.shadows.y,1.));
  if fade>=1. || any(abs(c-.5)>=vec3f(.5)) { return mix(1.,bakedLight(p),f.sun.w); }
  let radius = 1.5*(.5+2.5*f.cloudLight.x)/f32(textureDimensions(city).x);
  var lit = 0.;
  for (var j=-1;j<=1;j+=2) { for (var i=-1;i<=1;i+=2) {
    let offset = vec2f(f32(i),f32(j))*radius;
    lit += textureSampleCompareLevel(city,compare,c.xy+offset,0,c.z-.0008);
  }}
  lit *= .25;
  if f.cloudLight.x>0. {
    var crossLight = 0.;
    for (var i=-1;i<=1;i+=2) {
      let offset = vec2f(f32(i)*radius,0);
      crossLight += textureSampleCompareLevel(city,compare,c.xy+offset,0,c.z-.0008);
      crossLight += textureSampleCompareLevel(city,compare,c.xy+offset.yx,0,c.z-.0008);
    }
    let centre = textureSampleCompareLevel(city,compare,c.xy,0,c.z-.0008);
    lit = mix(lit,(lit+.5*crossLight+centre)*.25,smoothstep(0.,.3,f.cloudLight.x));
  }
  if fade>0. { lit = mix(lit,bakedLight(p),fade); }
  return mix(1.,lit,f.sun.w);
}

fn cloudTones(light: f32, feather: f32, width: f32, soft: f32) -> vec3f {
  let penumbra = .22*f.pigment.w;
  let edge = feather+.07*soft;
  var sun = mix(cloudTransition(-.32-penumbra,.45+penumbra,light,0.),cloudTransition(.055-edge,.055+edge,light,0.),.82);
  sun = mix(sun,cloudTransition(-.08-feather,.84+feather,light,0.),width);
  let shoulder = .6*feather+.14*soft;
  let face = cloudTransition(.28-shoulder,.33+shoulder,light,0.);
  let peak = cloudHighlight(.63-.55*feather,.67+.55*feather,light,soft);
  let highlight = smoothstep(.37,.96,light);
  return vec3f(sun,face,.02*face+.62*peak+.32*highlight*highlight);
}

const PUFF_FADE_START = 22.;
// The facing term is the length of the sightline through the puff, as a
// share of its longest. A firm puff turns opaque a short way in from its
// rim. A soft one is thin, so it stays translucent much farther in. Dither
// its few coverage levels and let the composite blur them.
fn puffOpacity(rim: f32, soft: f32) -> f32 {
  let firm = smoothstep(.02,.30+.45*f.atmosphere.w,rim);
  let thin = (1.-exp(-2.2*max(rim-.02,0.)))/.889;
  return mix(firm,min(firm,thin),soft);
}
// Leave a short overlap for the bank's edge filter to fill in behind the fade.
const HANDOFF_END = CLOUD_FADE_END+3.;
fn puffCoverage(rim: f32, metres: f32, pixel: vec2f, soft: f32) -> f32 {
  if metres<CLOUD_FADE_END { return 0.; }
  let a = puffOpacity(rim,soft);
  var threshold = .5;
  let dither = max(soft,1.-smoothstep(CLOUD_FADE_END,DITHER_END,metres));
  if dither>0. {
    let order = array<f32,9>(0,7,3,6,5,2,4,1,8);
    let px = vec2u(vec2f(pixel.x,f.screen.y-pixel.y))%3u;
    threshold = mix(.5,(order[px.x*3u+px.y]+.5)/9.,dither);
  }
  return floor(a*4.+threshold)*.25;
}

struct CloudPigment { paint: vec4f, marks: vec4f }
fn cloudPaint(v: PuffVertex, ray: vec3f, dist: f32, foot: f32) -> CloudPigment {
  let p = v.p;
  let ns = normalize(v.normal);
  let top = f.sea.x+f.sea.y;
  let deck = 1.-smoothstep(top,top+100.,v.bank.x);
  let underside = 1.-smoothstep(-.69,-.36,v.form.y);
  let flank = (1.-deck)*(1.-underside);
  let base = v.bank.y*(1.-smoothstep(-.63,-.18,v.form.y))*f.transition.w;
  // Share the slope and the rim across touching puffs. On the low deck,
  // read a finer patch of the field to keep its shallow folds visible.
  let close = f.transition.w*puffJoin(dist);
  let sea = f.transition.w*(1.-smoothstep(215.,655.,dist))*deck;
  let merge = close*(1.-smoothstep(.65,1.,v.bank.w))*max(f.cloud.z,nearby(dist));
  let joint = mix(mix(.53,.21,deck)*close,1.,merge);
  var nb = ns;
  if f.transition.w>0. {
    var q = p;
    if base>0. || sea>0. {
      let sweep = vec3f(p.x+.7*p.z,p.y,p.z);
      let curl = textureSampleLevel(detail,repeatLinear,sweep/vec3f(430,140,215),0);
      q += (base+.48*sea)*(curl.gra-.5)*vec3f(120,66,135);
    }
    let u = unionFacing(q,max(underside,.72*(1.-deck)+.97*sea-.33*deck*merge)*(1.-.38*base));
    nb = normalize(mix(ns,u.xyz,mix(f.transition.w,1.,max(base,joint))*smoothstep(.03,.12,u.w)));
    nb = normalize(nb-vec3f(0,.18*base,0));
  }
  let form = mix(.39,.16,underside)*(1.-.24*sea)*normalize(v.form)*(1.-merge);
  let own = normalize(nb+form+mix(.20,.38,underside)*(1.-base)*(1.-joint)*ns);
  // Light that enters a cloud scatters many times before it leaves. Out of
  // direct sun that is the only light, and it keeps no trace of a lobe
  // narrower than the distance it travels. Blend the normal of such a lobe
  // toward the form of the whole cloud. Light travels farther in a soft puff.
  let shaded = 1.-smoothstep(-.1,.35,dot(own,f.sun.xyz));
  let through = exp(-v.bank.z/(SCATTER_LENGTH*(1.+2.*v.centre.w)));
  let n = normalize(mix(own,normalize(v.form),shaded*through));
  let diffuse = dot(n,f.sun.xyz);
  let ndv = saturate(dot(n,-ray));
  let horizon = sqrt(2.*max(p.y-f.sea.x,0.)/6371000.);
  let lowSun = smoothstep(-.005,.005,f.sun.y+horizon)*(1.-smoothstep(0.,.42,f.sun.y));
  let grazing = lowSun*smoothstep(0.,.55,-n.y)*smoothstep(0.,.28,diffuse);
  let direct = transmission(p+n*(11.*grazing),max(f.cloud.y,nearby(dist)));
  let visibility = bankVisibility(p,dist);
  let beam = direct*visibility;
  let cover = smoothstep(.05,.62,volumeAt(p+vec3f(0,30,0),3.18));
  var occ = 0.;
  if f.cloudLight.y>0 { occ = cloudOcclusion(p,n,underside)*f.cloudLight.y; }
  // The same scattering lights the creases between lobes from within. A
  // bright surface that lights itself loses most of its shallow occlusion.
  let bounceBack = CLOUD_ALBEDO*(1.-(1.-shaded)*direct);
  occ *= (1.-bounceBack)/(1.-bounceBack*saturate(occ));
  let basin = 1.-smoothstep(f.sea.x+.16*f.sea.y,f.sea.x+.72*f.sea.y,p.y);
  let exposed = saturate(.58+.4*n.y-1.4*occ-.81*cover);
  let edge = (1.-ndv)*(1.-ndv);
  let scatterLight = (.3+.7*exposed)*(.5+.5*beam);
  let open = 1.-smoothstep(.02,.54,occ+.18*cover);
  let sideLight = dot(n.xz,f.sun.xz);
  let margin = smoothstep(.26,1.08,length(v.form.xz));
  let deckFill = (1.-smoothstep(-.44,.08,v.form.y))*(.12+.39*margin);
  var fill = mix(.06+.09*open,deckFill,deck);
  fill = mix(fill,.09+open*(.24+.19*sideLight)*(1.-.42*base),underside);
  let skyFill = mix(.62,.39,flank)*exposed;
  let dark = saturate(.06+skyFill+.18*diffuse+.10*scatterLight+.08*edge+fill);
  let day = f.cloudLight.w;
  var light = -.15+.19*n.y+.71*diffuse+.61*(direct-.45)-.94*occ-(.28+.76*max(f.sun.y,0.))*cover;
  light -= basin*(.28-.14*exposed)+.35*(1.-pow(max(.1,f.air.z),-.9));
  light = mix(light*.5-.02,light,day);
  let lowLight = grazing*direct*max(.12+.92*diffuse-light,0.);
  light += lowLight;
  // Sunlight crosses a thin puff and leaves its far side, so the light
  // wraps past the terminator of a soft puff. Seen against the sun, its
  // thin rim glows. The sun march already shades a puff buried in a bank.
  let density = mix(8.,2.2,v.centre.w);
  let back = max(-diffuse,0.);
  let against = pow(saturate(dot(ray,f.sun.xyz)),3.);
  light += v.centre.w*direct*day*(1.5*back*exp(-2.*density*back)+.35*against*exp(-density*saturate(v.facing)));
  // Ease nearby colour steps without moving their centres or softening the silhouette.
  let feather = .008+.015*f.bounce.w+.04*f.pigment.w+min(.075,.006*foot)+close*mix(.055,.014,deck);
  let away = cloudAway(ray);
  let share = away*f.cloud.w;
  let width = away*f.softness.x;
  let custom = mix(f32(f.counts.x>0),f32(f.counts.z>0),share);
  let customBounce = mix(f32(f.counts.y>0),f32(f.counts.w>0),share);
  let soft = (1.-custom)*share*f.softness.z;
  // Keep pigment variation on the light transition.
  var tones = cloudTones(light,feather,width,soft);
  if visibility<1. {
    let loss = (.61*direct*mix(.5,1.,day)+lowLight)*f.sun.w;
    let blocked = (1.-visibility)/max(.00001,f.sun.w);
    tones = mix(tones,cloudTones(light-loss,feather,width,soft),blocked);
    light -= loss*blocked;
  }
  let sun = tones.x;
  let shade = .1*dark+.25*cloudTransition(.24,.56,dark,custom)+.39*cloudTransition(.20,.49,dark,custom)+.26*cloudTransition(.49,.73,dark,custom);
  let sideShade = .08*dark+.48*cloudTransition(.20,.37,dark,custom)+.44*cloudTransition(.43,.62,dark,custom);
  // Separate open shoulders from the sheltered creases even when the
  // whole bank is out of the sun. Keep the reflected light in shade ink.
  let folds = smoothstep(.03,1.04,.12+.44*exposed+.18*diffuse+.31*n.y+.11*open-.28*cover);
  let level = mix(mix(shade,sideShade,flank),folds,.32*sea);
  var banded = level;
  if f.pigment.z>=.5 {
    let bands = max(1.,f.pigment.z-1.);
    let x = level*bands;
    banded = select(.5,(floor(x)+cloudTransition(.42,.58,fract(x),0.))/bands,f.pigment.z>=1.5);
  }
  let deepInk = mix(f.ramp[0].rgb,f.away[0].rgb,share);
  var shadeInk = mix(f.ramp[1].rgb,f.away[1].rgb,share);
  let halfInk = fogInk(ray);
  let crestInk = mix(f.ramp[3].rgb,f.away[3].rgb,share);
  let deep = deepInk*mix(.82,1.,f.pigment.w);
  var shadow = mix(deep,shadeInk,banded);
  shadow = mix(shadow,halfInk,.13*select(smoothstep(.66,1.,exposed),smoothstep(.8,.86,exposed),f.pigment.z>=.5));
  let fillInk = min(crestInk,mix(1.9*shadeInk,halfInk,.08));
  shadow = mix(shadow,fillInk,.21*sea*folds*exposed);
  let skylight = smoothstep(-.26,.41,.34*nb.y);
  var paint = mix(sqrt(shadow),sqrt(deep),.27*(1.-skylight));
  var pressure = 0.;
  var bounce = 0.;
  var bouncePressure = 0.;
  if custom>0. {
    let tint = bandPaint(0,bandValue(level,light,away),share,v.p,foot,false);
    paint = mix(paint,sqrt(tint.rgb),custom);
    pressure = tint.a;
    shadeInk = min(shadeInk,crestInk);
  }
  if f.cloudLight.z>0. {
    let openness = 1.-smoothstep(.04,.67,occ+.22*cover);
    let strength = f.cloudLight.z*(.65+.35*day)*(1.-smoothstep(.08,.58,v.form.y)*(.62+.38*beam));
    paint += max(sqrt(shadeInk)-paint,vec3f(0))*min(.53,(.15+.21*openness)*strength);
    let below = smoothstep(-.16,.82,-n.y)*(.28+.72*margin);
    let lobe = smoothstep(-.22,.95,-.64*n.y+.74*sideLight);
    let reflected = (.07+.93*mix(below,lobe,underside))*(.10+.90*mix(openness,open,underside));
    let wrap = smoothstep(-.15-feather,.055,light)*beam;
    let incoming = .44*reflected+.19*wrap;
    let lift = min(.65,incoming*strength);
    var ink = mix(f.bounce.rgb,f.awayBounce.rgb,share);
    if customBounce>0. && lift>0. {
      let point = saturate(incoming/.44);
      let tint = bandPaint(8,point,share,v.p,foot,false);
      let weight = customBounce*smoothstep(0.,.38,below);
      ink = mix(ink,tint.rgb,weight);
      bouncePressure = tint.a*smoothstep(0.,.14,lift)*(1.-sun)*weight;
    }
    bounce = (1.-sun)*(strength*(.15+.21*openness)+lift);
    let reflectedLight = sqrt(ink)*lift;
    paint += mix(reflectedLight,min(reflectedLight,max(sqrt(crestInk)-paint,vec3f(0))),max(custom,customBounce));
  }
  let sky = mix(sqrt(shadeInk),sqrt(f.anti.rgb),.55);
  let filled = paint+max(sky-paint,vec3f(0))*(away*f.softness.w*(.28+.72*exposed)*open);
  paint = mix(filled,min(filled,max(paint,sqrt(crestInk))),custom);
  let cool = mix(mix(sqrt(halfInk),sqrt(shadeInk),.60-.38*tones.y),sqrt(deepInk),.19*(1.-tones.y));
  let lit = mix(cool,sqrt(crestInk),tones.z);
  var pigment = mix(paint,max(paint,lit),sun*(1.-custom));
  let sheen = cloudSheen(n,-ray)*beam*sun;
  pigment += max(1.08*sqrt(crestInk)-pigment,vec3f(0))*sheen;
  let arc = (.75-mix(v.facing,ndv,joint))*smoothstep(-.1,.6,dot(mix(ns,nb,max(base,joint)),f.sun.xyz));
  let crest = smoothstep(.32,.88,max(edge,arc))*smoothstep(.22,.78,beam);
  let c = pigment*pigment;
  var rgb = mix(c,max(c,crestInk),crest*.56*smoothstep(-.34,.45,diffuse)*day);
  if f.luminous>0. && custom<1. {
    // Use the sun march above for transmission through the shoulder.
    // Keep this smooth inside a swatch. The wash follows the new boundary.
    let alignment = saturate(dot(ray,f.sun.xyz));
    let forward = alignment*alignment*alignment;
    let shoulder = smoothstep(-.38,.46,diffuse)*smoothstep(.18,.92,1.-ndv);
    let rimLight = shoulder*beam*(.38+1.65*forward);
    let wrap = smoothstep(-.28,.65,diffuse)*beam*(.4+.6*exposed);
    let key = saturate(.62*wrap+rimLight)*smoothstep(-.065,.12,f.sun.y);
    let cool = vec3f(.56,.71,.96);
    let shadeScale = mix(cool,vec3f(1.),.45*level+.55*sun);
    let shaded = rgb*shadeScale;
    // White swatches can represent very high radiance after inverse tone
    // mapping. Limit the added light in exposure space, preserving its hue.
    let high = smoothstep(.29,.70,f.sun.y);
    let ink = mix(crestInk,f.glow.rgb,.28)*mix(vec3f(1.36,1.04,.82),vec3f(1.,1.,.99),high);
    let warm = ink*min(1.,mix(7.,1.25,high)/max(.001,f.hazeBeam.w*dot(ink,luma)));
    let bright = shaded+max(warm-shaded,vec3f(0))*key+warm*(.45*key*key);
    rgb = mix(rgb,bright,1.-custom);
  }
  if fastLighting {
    // Pass brush settings to the fragment shader alongside cached lighting.
    if f.pigment.x<=0. || (f.cloud.z==0. && f.transition.y<=0.) {
      return CloudPigment(vec4f(rgb,1.-sun),vec4f(0));
    }
    let size = textureSampleLevel(water,repeatLinear,v.centre.xyz/815.,1).r;
    let amount = 1.-pow(1.-f.folds.z,2.2+1.6*deck);
    let dry = f.awayBounce.w+f.strokes.x*(1.+bounce*f.strokes.y)+f.strokes.z*sun+f.strokes.w*beam;
    let band = (128.+127.*(custom*pressure+bouncePressure))/255.;
    let weights = vec4f(band,size,.25*dry*(1.-amount)*(1.-custom),amount*(1.-custom));
    return CloudPigment(vec4f(rgb,1.-sun),weights);
  }
  let marks = strokePressure(v,nb,dist,foot,deck,sun,beam,custom,pressure,bounce,bouncePressure,sheen);
  return CloudPigment(vec4f(rgb,1.-sun),marks);
}

@group(1) @binding(5) var brushField: texture_2d<f32>;
@group(1) @binding(6) var grain: texture_2d<f32>;
@group(1) @binding(7) var dabs: texture_3d<f32>;
@group(1) @binding(8) var water: texture_3d<f32>;

fn paintedSky(ray: vec3f) -> vec3f {
  if f.sky.w>0. { return f.mid.rgb; }
  let h = abs(ray.y);
  let a = select(atan2(ray.z,ray.x),0.,h>=.99);
  let uv = vec2f(a*(5./6.28318531),1.33*ray.y+.13*ray.x*ray.z);
  let wash = textureSampleLevel(brushField,repeatLinear,uv,.8).rg-.5;
  let weight = (.38+.62*smoothstep(0.,.24,h))*(1.-smoothstep(.68,.97,h));
  let tint = (.24*wash.x+vec3f(.13,.02,-.10)*wash.y)*weight*f.layers.w;
  return skyGradient(ray)*(1.+tint)+skyHalo(ray);
}
fn wetness(world: vec3f, variation: f32) -> f32 {
  let bend = sin(world.zxy*.011+vec3f(2.1,.5,4.2));
  let patches = sin(world*.017+world.yzx*.009+bend);
  return saturate(.5+variation*dot(patches,vec3f(.26,-.20,.22)));
}
// Paint dries unevenly along a rim. A dry stretch a few hundred metres
// across keeps a shorter stroke and its bristles. A wet one runs soft.
fn dryBrush(world: vec3f) -> f32 {
  return smoothstep(.38,.68,wetness(world.yxz*1.7+vec3f(-88,21,140),1.));
}
fn bleedScale(world: vec3f) -> f32 {
  var field = wetness(world.yzx*1.23+vec3f(153,37,-61),1.);
  field += .16*sin(dot(world,vec3f(.053,-.033,.047))+2.*field);
  return mix(1.,smoothstep(.28,.62,field),.97*f.edgeWash.z);
}
fn edgePoint(world: vec3f, unit: f32) -> vec3f {
  let p = world*unit;
  return p+f.edgeBrush.z*.42*sin(p*1.65+p.yzx*.83);
}
fn edgeBlur(world: vec3f) -> f32 {
  let waves = sin(world*.026+world.zxy*.039);
  let blur = saturate(f.edgeBrush.y+f.edgeBrush.w*dot(waves,vec3f(.38,-.32,.3)));
  return 12.*blur*blur;
}
fn dapple(world: vec3f, unit: f32, foot: f32, soft: f32) -> f32 {
  let p = edgePoint(world,unit);
  let blur = edgeBlur(world)+1.85*soft;
  let texels = f32(textureDimensions(dabs).x)*foot*unit;
  let lod = log2(max(1.,texels*.64)+blur);
  let pools = textureSampleLevel(dabs,repeatLinear,p,lod).r;
  let drops = textureSampleLevel(dabs,repeatLinear,p.zxy*2.41+.17,lod+1.08).r;
  return .72*pools+.28*drops;
}
// Nearer than this, the brush marks keep the size on the page they have
// here instead of growing with the cloud. A mark fixed in metres would
// cover a whole lobe up close.
const MARK_DISTANCE = 1200.;
// How many times finer, in metres, the marks are at this distance. Blend the
// two fixed sizes either side so no mark slides as the camera moves.
fn markOctave(dist: f32) -> vec2f {
  let s = log2(max(1.,MARK_DISTANCE/max(dist,1.)));
  return vec2f(exp2(floor(s)),fract(s));
}
// How far the marks run into each other. Nearer than MARK_DISTANCE they
// keep the softness they have there as well as the size, so a near cloud
// takes blended strokes rather than crisp tiles.
fn markSoft(dist: f32, wet: f32, softness: f32) -> f32 {
  return wet+FAR_SOFT*farPaint(max(dist,MARK_DISTANCE))*mix(.25,1.,softness);
}
// Mixing two independent fields flattens them halfway. Restore the spread.
fn markBlend(a: f32, b: f32, t: f32) -> f32 {
  return .5+(mix(a,b,t)-.5)/max(length(vec2f(1.-t,t)),.001);
}
fn nearDapple(p: vec3f, unit: f32, foot: f32, soft: f32, dist: f32) -> f32 {
  let o = markOctave(dist);
  let a = dapple(p,unit*o.x,foot,soft);
  if o.y<=0. && o.x<=1. { return a; }
  return markBlend(a,dapple(p,2.*unit*o.x,foot,soft),o.y);
}
// Blend fixed scales on each puff before MSAA mixes different depths.
fn puffPigment(p: vec3f, unit: f32, foot: f32, wet: f32, dist: f32, softness: f32) -> f32 {
  // A distant bank is soft. Let its marks run into each other instead of
  // keeping the outline of each dab. A firm puff keeps more of them.
  let soft = markSoft(dist,wet,softness);
  let fine = nearDapple(p,unit,foot,soft,dist);
  if dist<=540. { return fine; }
  let broad = dapple(p,unit*.34,foot,soft);
  let ink = saturate(.5+1.85*(broad-.5));
  return mix(fine,ink,smoothstep(540.,1750.,dist));
}
fn brushDrag(p: vec3f, n: vec3f, foot: f32, sun: f32, beam: f32, bounce: f32) -> f32 {
  var drag = 0.;
  let strength = f.awayBounce.w*(1.-smoothstep(1.8,6.5,foot));
  if strength>0. {
    let broad = textureSampleLevel(detail,repeatLinear,p/265.,0);
    let fine = (1.-smoothstep(.8,2.9,foot))*smoothstep(.24,.62,broad.r);
    let small = textureSampleLevel(detail,repeatLinear,p.zxy/93.+.43,0);
    var slope = 3.25*(broad.gba-.5)+2.4*fine*(small.bag-.5);
    slope -= dot(slope,n)*n;
    drag = strength*(broad.r-.5+.62*fine*(small.r-.5)-dot(slope,vec3f(0,.45,0)+.55*f.sun.xyz));
  }
  let size = f32(textureDimensions(water).x);
  if f.strokes.x>0. {
    let q = p+31.*(textureSampleLevel(detail,repeatLinear,p/535.,0).r-.5)*vec3f(.5,1,-.3);
    let lod = log2(foot*size/610.);
    let broad = textureSampleLevel(water,repeatLinear,q/610.,lod).r;
    let cross = textureSampleLevel(water,repeatLinear,q.zyx*vec3f(1,1.45,.8)/172.,lod+1.85).r;
    let w = pow(abs(n),vec3f(4));
    let uv = p*(.52/175.)+.31;
    let level = log2(foot*f32(textureDimensions(brushField).x)*.52/175.)+.6;
    let marks = (textureSampleLevel(brushField,repeatLinear,uv.zy,level).rg*w.x
                +textureSampleLevel(brushField,repeatLinear,uv.xz,level).rg*w.y
                +textureSampleLevel(brushField,repeatLinear,uv.xy,level).rg*w.z)/(w.x+w.y+w.z)-.5;
    let wash = (broad-.5)*1.8+(cross-.5)*.82;
    let strokes = 1.45*f.material.x*(marks.x+.5*marks.y);
    drag += min(f.strokes.x*2.2,2.5)*(wash*(1.+bounce*f.strokes.y)+strokes);
  }
  if f.strokes.z>0. && foot<1.5 && sun>0. {
    let noise = textureSampleLevel(detail,repeatLinear,p/43.,0).r-.5;
    drag += f.strokes.z*sun*noise*(1.-smoothstep(.4,1.5,foot));
  }
  if f.strokes.w>0. && beam>0. {
    let sweep = vec3f(p.x+.47*p.z,p.y,p.z-.47*p.x);
    let lod = log2(foot*size/320.);
    let dab = textureSampleLevel(water,repeatLinear,sweep*vec3f(.54,1.6,1)/320.,lod).r-.5;
    let grit = textureSampleLevel(water,repeatLinear,sweep.zyx*vec3f(.75,2,1)/110.,lod+1.7).r-.5;
    drag += f.strokes.w*f.cloudLight.w*beam*smoothstep(.016,.155,1.9*dab+.8*grit);
  }
  return drag;
}
// Up close the marks are short strokes bent with the wind, each sampled
// with its finer tip so it breaks up as the brush trails off. Signed.
fn closeStrokes(world: vec3f, unit: f32, foot: f32, dist: f32, wet: f32, softness: f32) -> f32 {
  let blend = 1.85*markSoft(dist,wet,softness);
  var p = vec3f(world.x+.42*world.z,world.y,world.z-.42*world.x);
  p.y += 4.5*sin(.048*p.x+.08*p.y);
  let o = markOctave(dist);
  var pressure = 0.;
  for (var k=0;k<2;k++) {
    let fine = unit*4.1*o.x*f32(k+1);
    let q = edgePoint(p*vec3f(.30,1.1,.9),fine);
    let lod = log2(max(1.,foot*fine*f32(textureDimensions(water).x))+edgeBlur(world)+blend);
    let sweep = textureSampleLevel(water,repeatLinear,q,lod).r;
    let tip = textureSampleLevel(water,repeatLinear,q.zyx*2.5,lod+1.18).r;
    pressure += (2.*(sweep-.5)+1.4*(tip-.5))*select(1.-o.y,o.y,k==1);
  }
  return pressure/max(length(vec2f(1.-o.y,o.y)),.001);
}
fn pigmentPressure(pigment: f32) -> f32 {
  return 2.*smoothstep(.19,.81,pigment)-1.;
}
fn strokePressure(v: PuffVertex, n: vec3f, dist: f32, foot: f32, deck: f32, sun: f32, beam: f32, custom: f32,
                  bandDrag: f32, bounce: f32, bouncePressure: f32, sheen: f32) -> vec4f {
  let neutral = vec4f(128./255.,.5,.5,1);
  let quality = max(f.cloud.z,nearby(dist));
  if quality==0. || f.pigment.x<=0. { return neutral; }
  var drag = bandDrag;
  if custom<1. {
    // Paint a near puff as it would look from MARK_DISTANCE, so the coat
    // keeps its size on the page. Blend the two fixed sizes either side.
    let o = markOctave(dist);
    let q = v.p/f.pigment.y;
    let ft = foot/f.pigment.y;
    drag = brushDrag(q*o.x,n,ft*o.x,sun,beam,bounce);
    if o.y>0. {
      let finer = brushDrag(2.*q*o.x,n,2.*ft*o.x,sun,beam,bounce);
      drag = mix(drag,finer,o.y)/max(length(vec2f(1.-o.y,o.y)),.001);
    }
  }
  var sheenDabs = 0.;
  var pigment = .5;
  var moisture = .5;
  var breadth = 1.;
  if f.edgeWash.x>0. || f.folds.z>0. {
    let size = textureSampleLevel(water,repeatLinear,v.centre.xyz/815.,1).r;
    let unit = .009*(1.+(size-.5)*1.25*f.edgeBrush.z)/(f.pigment.y*f.edgeBrush.x);
    moisture = wetness(v.p,f.edgeWash.w);
    breadth = bleedScale(v.p)*mix(.45,1.,v.centre.w);
    pigment = puffPigment(v.p,unit,foot,f.edgeWash.w*(1.-smoothstep(.51,.76,moisture)),dist,v.centre.w);
    sheenDabs = f.folds.z*(2.*smoothstep(.34,.66,pigment)-1.);
    let close = 1.-smoothstep(215.,655.,dist);
    if close>0. {
      let wet = f.edgeWash.w*(1.-smoothstep(.51,.76,moisture));
      pigment = saturate(mix(pigment,.5+closeStrokes(v.p,unit,foot,dist,wet,v.centre.w),.76*close));
    }
    let drops = pigmentPressure(pigment);
    let amount = 1.-pow(1.-f.folds.z,2.2+1.6*deck);
    let stain = mix(.48,1.,smoothstep(.29,.55,moisture));
    drag = mix(drag,drops*stain,amount);
  }
  drag = mix(drag,bandDrag,custom)+bouncePressure;
  drag += 4.*f.material.x*sheenDabs*sheen*(1.-sheen);
  drag *= boundaryPaint(dist);
  let pressure = clamp(drag*1.65*f.pigment.x,-1.,1.);
  var marks = vec4f((128.+127.*pressure)/255.,pigment,moisture,breadth);
  if f.edgeWash.x>0. || f.folds.z>0. {
    let size = textureSampleLevel(water,repeatLinear,v.centre.xyz/815.,1).r;
    let unit = .009*(1.+(size-.5)*1.25*f.edgeBrush.z)/(f.pigment.y*f.edgeBrush.x);
    marks = rimMarks(marks,v.p,v.ball,v.facing,unit,foot,dist,v.centre.w);
  }
  return mix(neutral,marks,quality);
}

// A puff's silhouette is wherever the line of sight grazes it, so its point
// on the surface slides as the camera moves, and paint seeded there would
// re-form every frame. Seed the rim by the puff and the angle around it
// instead, measured across the view from world up. Flying in leaves the
// angle unchanged and a sideways move turns it slightly. Count it in metres
// along the rim from the top, so the seam where it wraps is underneath,
// and offset each puff. The composite seeds its rim strokes from the same
// length (rimOutput). WebGL keeps seeding at the grazing point
// (contourPoint): its near layer has no channel to spare for the length.
fn rimLength(p: vec3f, ball: vec4f) -> f32 {
  let view = normalize(ball.xyz-f.eye.xyz);
  // Tilt the reference so a puff straight below still has a direction.
  let lean = vec3f(.05,.9988,0);
  let up = normalize(lean-view*dot(view,lean));
  let q = p-ball.xyz;
  var h = fract(ball.xyz*vec3f(.1031,.103,.0973));
  h += dot(h,h.yxz+33.33);
  return ball.w*atan2(dot(q,cross(up,view)),dot(q,up))+3e4*fract((h.x+h.y)*h.z);
}
// The rim functions take a point. Run the length along one axis.
fn rimPoint(p: vec3f, ball: vec4f) -> vec3f {
  return vec3f(rimLength(p,ball),0,0);
}
// How much of the paint near the silhouette comes from the rim point.
fn rimShare(facing: f32) -> f32 {
  return 1.-smoothstep(.06,.32,facing);
}
// A half float holds whole multiples of 64 m exactly and the rest to 3 cm.
// Both parts survive the multisample resolve, which averages each.
fn rimOutput(p: vec3f, ball: vec4f) -> vec2f {
  let along = rimLength(p,ball);
  let coarse = 64.*floor(along/64.);
  return vec2f(coarse,along-coarse);
}
// The pigment, wetness and width a rim reads, seeded at the rim point.
fn rimMarks(marks: vec4f, p: vec3f, ball: vec4f, facing: f32, unit: f32, foot: f32, dist: f32, softness: f32) -> vec4f {
  let share = rimShare(facing);
  if share<=0. { return marks; }
  let at = rimPoint(p,ball);
  let moisture = wetness(at,f.edgeWash.w);
  let soft = f.edgeWash.w*(1.-smoothstep(.51,.76,moisture));
  let rim = vec3f(puffPigment(at,unit,foot,soft,dist,softness),moisture,bleedScale(at)*mix(.45,1.,softness));
  return vec4f(marks.r,mix(marks.gba,rim,share));
}

// Cache the lighting at vertices, but sample paint on each puff before
// MSAA combines it with another bank. Mixed depth has no stable world point.
fn cachedMarks(p: vec3f, dist: f32, signal: vec4f, softness: f32, ball: vec4f, facing: f32) -> vec4f {
  let neutral = vec4f(128./255.,.5,.5,1);
  if f.pigment.x<=0. || max(f.cloud.z,nearby(dist))<=0. { return neutral; }
  let foot = dist/f.eye.w;
  let moisture = wetness(p,f.edgeWash.w);
  // A firm puff takes a narrower wash at its rim than a soft one.
  let breadth = bleedScale(p)*mix(.45,1.,softness);
  let unit = .009*(1.+(signal.g-.5)*1.25*f.edgeBrush.z)/(f.pigment.y*f.edgeBrush.x);
  let soft = f.edgeWash.w*(1.-smoothstep(.51,.76,moisture));
  var pigment = puffPigment(p,unit,foot,soft,dist,softness);
  let close = 1.-smoothstep(215.,655.,dist);
  if close>0. {
    pigment = saturate(mix(pigment,.5+closeStrokes(p,unit,foot,dist,soft,softness),.76*close));
  }
  // A distant dab keeps a crisp edge. A near stroke is blended wet into
  // its neighbours, so its pressure follows the paint without a threshold.
  let drops = mix(2.*smoothstep(.27,.73,pigment)-1.,2.*pigment-1.,close);
  let stain = mix(.48,1.,smoothstep(.29,.55,moisture));
  let o = markOctave(dist);
  let wide = p*o.x/(265.*f.pigment.y);
  let broad = markBlend(textureSampleLevel(detail,repeatLinear,wide,0).r,
                        textureSampleLevel(detail,repeatLinear,2.*wide,0).r,o.y);
  let band = (signal.x*255.-128.)/127.;
  let drag = (broad-.5)*signal.z*4.+drops*stain*signal.w+band;
  let pressure = clamp(drag*1.65*f.pigment.x*boundaryPaint(dist),-1.,1.);
  return rimMarks(vec4f((128.+127.*pressure)/255.,pigment,moisture,breadth),p,ball,facing,unit,foot,dist,softness);
}

// Work soft strokes over the whole surface of a nearby cloud, as if the
// neighbouring paint were still wet. Every stroke in the wash volume holds
// one value, so each one turns hue, saturation and value together by a
// small amount. Two coats cross each other. The shifts multiply the paint,
// so a shadow keeps its place below the light beside it. Sample a level
// above the sharpest one, so the strokes have soft edges and never speckle.
fn blendedPaint(rgb: vec3f, p: vec3f, foot: f32, metres: f32) -> vec3f {
  let amount = min(1.,f.pigment.x)*(1.-farPaint(metres));
  if amount<=0. { return rgb; }
  let q = p/f.pigment.y;
  let texel = foot*f32(textureDimensions(water).x)/f.pigment.y;
  let first = textureSampleLevel(water,repeatLinear,vec3f(q.x+.47*q.z,q.y,q.z-.47*q.x)/58.,log2(max(1.,texel/58.))+1.).r-.5;
  let second = textureSampleLevel(water,repeatLinear,vec3f(q.z-.36*q.y,q.x+.28*q.z,q.y+.36*q.x)/91.+.37,log2(max(1.,texel/91.))+1.).r-.5;
  let hue = amount*.16*(first-.5*second);
  // Mixing in the paint beside it can dull a stroke more than it can enrich it.
  let mixed = second+.4*first;
  let chroma = amount*.3*min(mixed,.35*mixed);
  let value = amount*.1*(.8*first-.6*second);
  // White paint has no hue to turn, so lean it warmer or cooler as well.
  let warmth = amount*.05*(second-.6*first);
  let y = max(dot(rgb,luma),1e-6);
  let axis = vec3f(.57735);
  var c = rgb*cos(hue)+cross(axis,rgb)*sin(hue)+axis*dot(axis,rgb)*(1.-cos(hue));
  c = max(vec3f(0),mix(vec3f(dot(c,luma)),c,1.+chroma))*(1.+warmth*vec3f(1.,.1,-1.1));
  return c*(y*(1.+value)/max(dot(c,luma),1e-6));
}

struct CloudOutput {
  @location(0) colour: vec4f,
  @location(1) data: vec4f,
  @location(2) marks: vec4f,
  @location(3) near: vec4f,
}
fn shadePuff(v: PuffVertex, dist: f32, foot: f32) -> CloudPigment {
  let ray = normalize(v.p-f.eye.xyz);
  var colour = CloudPigment(v.lighting,v.pressure);
  if fastLighting {
    colour.paint = vec4f(v.lighting.rgb*v.lighting.rgb,v.lighting.a);
    colour.marks = cachedMarks(v.p,dist,v.pressure,v.centre.w,v.ball,v.facing);
  } else { colour = cloudPaint(v,ray,dist,foot); }
  colour.paint = vec4f(blendedPaint(colour.paint.rgb,v.p,foot,dist),colour.paint.a);
  return colour;
}
fn puffData(v: PuffVertex, dist: f32, shade: f32) -> vec4f {
  let span = max(clamp(v.bank.z*.3,8.,60.),dist*.035);
  return vec4f(dist,span,shade,1);
}
@fragment fn cloudColour(v: PuffVertex) -> CloudOutput {
  let dist = distance(f.eye.xyz,v.p);
  let foot = max(.001,max(length(dpdx(v.p)),length(dpdy(v.p))));
  let alpha = puffCoverage(v.facing,dist,v.clip.xy,v.centre.w);
  if !fastLighting && alpha==0. { discard; }
  let colour = shadePuff(v,dist,foot);
  // Keep the last channel free for the fly-through blend in every target.
  return CloudOutput(vec4f(colour.paint.rgb,alpha),puffData(v,dist,colour.paint.a),
                     colour.marks.gbar,vec4f(rimOutput(v.p,v.ball),0,0));
}

// Select one lobe per sightline by opacity. Overlapping lobes must not
// accumulate into an opaque wall as the camera enters a bank.
fn fadeOpacity(v: PuffVertex, dist: f32) -> f32 {
  let fade = smoothstep(PUFF_FADE_START,CLOUD_FADE_END,dist)*(1.-smoothstep(CLOUD_FADE_END,HANDOFF_END,dist));
  return puffOpacity(v.facing,v.centre.w)*fade;
}
@fragment fn fadeDepth(v: PuffVertex) -> @builtin(frag_depth) f32 {
  // Interpolation can round differently between the two pipelines. Leave
  // a small margin for the winning lobe and let stencil break close ties.
  return max(0.,fadeOpacity(v,distance(f.eye.xyz,v.p))-1./4096.);
}
struct FadeOutput {
  @location(0) colour: vec4f,
  @location(1) data: vec4f,
  @location(2) marks: vec4f,
  @location(3) near: vec4f,
  @builtin(frag_depth) opacity: f32,
}
@fragment fn fadeColour(v: PuffVertex) -> FadeOutput {
  let dist = distance(f.eye.xyz,v.p);
  let foot = max(.001,max(length(dpdx(v.p)),length(dpdy(v.p))));
  let a = fadeOpacity(v,dist);
  if a<=0. { discard; }
  let colour = shadePuff(v,dist,foot);
  return FadeOutput(vec4f(colour.paint.rgb,1)*a,puffData(v,dist,colour.paint.a)*a,
                    vec4f(colour.marks.gba,1)*a,vec4f(0,0,dist,1)*a,a);
}
