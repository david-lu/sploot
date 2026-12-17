// Building ribbons from city.ts, drawn into the resolved world before
// applying haze. Their projected width doesn't depend on the camera angle.
struct Pencil {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) @interpolate(flat) second: vec3f,
  @location(3) @interpolate(flat) features: vec3f, // seed, inside, second face share
  @location(4) @interpolate(linear) screen: vec3f,
  @location(5) @interpolate(linear) sway: vec2f,
  @location(6) @interpolate(flat) side: vec2f,
  @location(7) uv: vec4f,
  @location(8) colour: vec3f,
  @location(9) stroke: vec2f, // distance along the stroke, fade
  @location(10) volume: vec3f,
  @location(11) @interpolate(flat) extent: vec3f,
  @location(12) @interpolate(flat) axis: vec2f,
  @location(13) paper: vec3f,
}
fn projectLine(c: vec4f) -> vec2f { return c.xy/c.w*.5*f.screen.xy; }
fn lineUV(t: vec2f) -> vec2f {
  return vec2f(dot(vec3f(t,1),draw.uv0.xyz),dot(vec3f(t,1),draw.uv1.xyz));
}
@vertex fn pencilVertex(v: Vertex) -> Pencil {
  var out: Pencil;
  out.clip = vec4f(2,2,2,1);
  let m = transform(v);
  let axes = mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz);
  let scales = vec3f(dot(m[0].xyz,m[0].xyz),dot(m[1].xyz,m[1].xyz),dot(m[2].xyz,m[2].xyz));
  let a = (m*vec4f(v.pos,1)).xyz;
  let b = (m*vec4f(v.a.xyz,1)).xyz;
  let first = normalize(axes*(v.normal/scales));
  let second = normalize(axes*(v.b.xyz/scales));
  let eye = f.eye.xyz-a;
  let facing = vec2f(dot(first,eye),dot(second,eye));
  let inside = dot(cross(v.normal,v.b.xyz),normalize(v.a.xyz-v.pos))<-.00001;
  let ca = f.vp*vec4f(a,1);
  let cb = f.vp*vec4f(b,1);
  if max(ca.w,cb.w)<.05 || select(max(facing.x,facing.y),min(facing.x,facing.y),inside)<=0. { return out; }
  let start = select(0.,(.05-ca.w)/(cb.w-ca.w),ca.w<.05);
  let end = select(1.,(.05-ca.w)/(cb.w-ca.w),cb.w<.05);
  let t = mix(start,end,v.uv.x);
  let p = mix(a,b,t);
  let clip = mix(ca,cb,t);
  let delta = projectLine(mix(ca,cb,end))-projectLine(mix(ca,cb,start));
  let px = length(delta);
  let side = select(vec2f(0,1),vec2f(-delta.y,delta.x)/max(.0001,px),px>=.0001);
  let bevel = first+second;
  let n = select(select(second,first,facing.x>=facing.y),normalize(bevel),dot(bevel,bevel)>.04);
  let seed = fract(sin(dot(v.pos+v.a.xyz*1.7,vec3f(12.9898,78.233,37.719)))*43758.5453);
  let visible = max(facing,vec2f(0));
  let share = visible.y/max(.00001,visible.x+visible.y);
  var sway = vec2f(0);
  if draw.fx.w>0. && draw.params.x==0. {
    let centre = projectLine(clip);
    let other = cross(normalize(b-a),n);
    sway = vec2f(dot(projectLine(f.vp*vec4f(p+n,1))-centre,side),
                 dot(projectLine(f.vp*vec4f(p+other,1))-centre,side));
  }
  let width = draw.fx.x*f.quality.w;
  let wander = draw.fx.w*1.3*dot(abs(sway),vec2f(1));
  let across = v.uv.y*(1.2*width+min(wander,3.*width+6.*f.quality.w)+1.5);
  out.clip = vec4f(clip.xy+side*across*2.*clip.w/f.screen.xy,clip.zw);
  out.p = p;
  out.normal = select(n,first,inside);
  out.second = second;
  out.features = vec3f(seed,f32(inside),share);
  out.screen = vec3f(across,v.uv.x*px,px);
  out.sway = sway;
  out.side = side*vec2f(1,-1);
  out.uv = vec4f(lineUV(v.colour.xy),lineUV(v.colour.zw));
  out.colour = draw.base.rgb*select(v.tint.rgb,vec3f(1),draw.params.x>0.);
  out.stroke = vec2f(t*distance(a,b),1.-smoothstep(.66*draw.fx.y,draw.fx.y,distance(p,f.eye.xyz)));
  if draw.uv1.w>0. {
    let uv = draw.bindPose;
    out.volume = (uv*vec4f(mix(v.pos,v.a.xyz,t),1)).xyz;
    out.extent = sqrt(scales)/max(abs(vec3f(uv[0].x,uv[1].y,uv[2].z)),vec3f(.0001));
    out.axis = normalize(m[0].xz);
    let washScale = vec3f(v.m0.w,v.m1.w,v.m2.w);
    out.paper = p*washScale/max(.01,f.wash.y);
  }
  return out;
}

fn faceAt(v: Pencil, xy: vec2f, side: f32) -> f32 {
  let p = floor(xy)+.5;
  let depth = sceneDepth(p);
  if depth>=1e8 { return 0.; }
  let q = (p-.5*f.screen.xy)*vec2f(1,-1)/f.eye.w;
  let delta = f.eye.xyz+(f.world*vec4f(q,-1,0)).xyz*depth-v.p;
  let first = abs(dot(v.normal,delta));
  let second = abs(dot(v.second,delta));
  let gap = select(min(first,second),select(second,first,side>0.),side!=0.);
  let pixel = depth/f.eye.w;
  return 1.-smoothstep(.6*pixel+.001,1.2*pixel+.002,gap);
}
// Check the wall depth before sampling the clouds. A visible ridge or
// an occluded recess needs just the centre tap.
fn spineVisibility(v: Pencil, d: f32) -> f32 {
  let spine = v.clip.xy-v.side*v.screen.x;
  if v.features.y>0. {
    let centre = faceAt(v,spine,0.);
    if centre<.01 { return 0.; }
    let side = .95*v.side;
    let sides = min(faceAt(v,spine+side,1.),faceAt(v,spine-side,-1.));
    return min(centre,sides);
  }
  let tolerance = .15+d*.006;
  let edge = d-.5*tolerance;
  var far = sceneDepth(spine)*length(vec3f((spine-.5*f.screen.xy)/f.eye.w,1));
  if far>=edge { return 1.; }
  for (var i=-1;i<=1;i+=2) {
    let p = spine+v.side*f32(i)*1.5*f.quality.w;
    far = max(far,sceneDepth(p)*length(vec3f((p-.5*f.screen.xy)/f.eye.w,1)));
  }
  return smoothstep(d-1.5*tolerance,edge,far);
}
fn seen(v: Pencil, d: f32) -> f32 {
  let visible = spineVisibility(v,d);
  if visible<.01 { return 0.; }
  let uv = v.clip.xy/f.screen.xy;
  let data = depthAt(uv);
  if data.a==0. { return visible; }
  let near = textureSampleLevel(effectNear,clampLinear,uv,0).rg;
  let pair = splitLayers(near,data);
  let inside = (d-pair.xy)*data.a;
  let covered = smoothstep(vec2f(0),vec2f(max(data.y,.001)),inside);
  return visible*(1.-data.a*dot(pair.zw,covered));
}

fn pencilHash(x: f32) -> f32 { return fract(sin(x*127.1)*43758.5453); }
fn pencilNoise(x: f32) -> f32 {
  return mix(pencilHash(floor(x)),pencilHash(floor(x)+1.),smoothstep(0.,1.,fract(x)));
}
fn wander(t: f32, seed: f32) -> f32 {
  return 1.2*(pencilNoise(t*.3+seed*91.)-.5)+.6*(pencilNoise(t*1.1+seed*13.)-.5)+.2*(pencilNoise(t*5.+seed*7.)-.5);
}
fn lineStroke(v: Pencil, taper: f32, footprint: f32) -> f32 {
  let width = draw.fx.x*f.quality.w*taper;
  let end = min(v.screen.y,v.screen.z-v.screen.y);
  let breaks = min(draw.fx.z,1.)*smoothstep(.5*width,1.5*width,end);
  let extra = breaks*(.7+.15*clamp(draw.fx.z-1.,0.,2.));
  let along = v.stroke.x;
  let footprintPx = footprint*f32(textureDimensions(mask).x)/6.;
  var alpha = 0.;
  for (var k=0;k<3;k++) {
    let seed = v.features.x+f32(k)*.37;
    let gone = pencilNoise(along*.18+seed*53.);
    var off = 0.;
    if draw.fx.w>0. && draw.params.x==0. {
      let most = (3.*draw.fx.x+6.)*f.quality.w;
      off = clamp(draw.fx.w*dot(v.sway,vec2f(wander(along,seed),wander(along,seed+.5))),-most,most);
    }
    let w = max(.001,width*(1.-.15*f32(k)));
    let across = v.screen.x-off;
    let y = .5+across/w*(9./64.);
    let row = floor(pencilHash(seed*17.3)*4.);
    let uv = vec2f(along/6.+pencilHash(seed*29.1),(row+y)*.25);
    let lod = log2(max(9./w,footprintPx));
    var ink = textureSampleLevel(mask,repeatLinear,uv,lod).a*smoothstep(.03,.08,min(y,1.-y));
    let core = 1.-smoothstep(.5*w-.5,.5*w+.5,abs(across));
    ink = mix(ink,max(ink,core),max(2.*draw.base.a-1.,0.));
    alpha = max(alpha,ink*select(extra,1.,k==0)*mix(1.,smoothstep(.18,.38,gone),breaks));
    // Every later stroke is bounded by extra.
    if alpha>=extra { break; }
  }
  return alpha*smoothstep(-.5*width,1.5*width,end);
}
fn localFace(n: vec3f, axis: vec2f) -> vec3f {
  return vec3f(dot(n.xz,axis),n.y,dot(n.xz,vec2f(-axis.y,axis.x)));
}
fn pencilJoint(v: Pencil, surface: Surface, d: f32) -> vec3f {
  if fastLighting || f.wallAO.x<1. || f.wallAO.y<=0. || d>=65. { return vec3f(1); }
  if v.features.y>0. {
    let strength = f.wallAO.y*(1.-smoothstep(18.,65.,d));
    let dye = select(vec3f(.67+.22),mix(f.dye.rgb,vec3f(1),.45)*(.70+.215),f.wallAO.x>1.);
    return 1./(1.+strength*dye);
  }
  // Recover the first face from the bevel, as in city.ts.
  var face = surface;
  face.face = localFace(reflect(-v.second,v.normal),v.axis);
  let first = wallJoint(face,d);
  face.face = localFace(v.second,v.axis);
  return min(first,wallJoint(face,d));
}
// Share the broad wash, roof coverage and contact shadow across both
// faces. Leave the fine plaster coat and individual moss dabs on the mesh.
struct Ink {
  ground: vec3f,
  moss: vec4f,
  recess: f32,
  joint: vec3f,
}
fn inkAt(v: Pencil, surface: Surface, d: f32) -> Ink {
  let recess = textureSampleLevel(shelter,clampLinear,v.volume,0).r;
  var ground = vec3f(1);
  if f.material.y>0. {
    let q = washPosition(v.paper);
    let uv = plasterUV(v.paper);
    let pigment = textureSampleLevel(washField,repeatLinear,q,0.).rg-.5;
    let pools = textureSampleLevel(plaster,repeatLinear,uv*.48+.12*pigment,1.).rgb-.5;
    ground = washGround(pigment+.35*pools.rg,pools,recess);
  }
  var moss = vec4f(0);
  if f.wall.z>0. && v.volume.y>.26 {
    let roof = textureSampleLevel(garden,clampLinear,v.volume.xz,0.);
    let growth = roof.r*(2.-roof.a);
    let depth = abs(roof.g/max(roof.a,1e-5)-v.volume.y);
    let reach = .017+.23*max(0.,growth-.25);
    let cover = smoothstep(.15,.55,growth)*(1.-smoothstep(0.,reach,depth));
    moss = vec4f(mossGreen(.23*(growth-.67)),cover);
  }
  return Ink(ground,moss,recess,pencilJoint(v,surface,d));
}
fn pencilFace(surface: Surface, ink: Ink, n: vec3f, base: vec3f,
              d: f32, ray: vec3f, cover: f32) -> vec4f {
  let visibility = castLight(surface.p,n,true,false);
  let facing = smoothstep(0.,.1,dot(n,f.sun.xyz));
  let sun = select(visibility,visibility*mix(1.,cover,f.shadowStyle.w),fastLighting);
  let blocked = (1.-sun)*facing;
  if draw.params.x>0. { return vec4f(draw.base.rgb*(1.-.65*blocked),0.); }
  var paint = base;
  if f.material.y>0. { paint = concreteGrain(base,1.-smoothstep(20.,145.,d))*ink.ground; }
  paint = mix(paint,ink.moss.rgb,ink.moss.a);
  let tint = max(vec3f(0),mix(vec3f(dot(paint,luma)),paint,f.wall.y));
  let colour = paintedSurface(surface,n,n,tint,d,ray,blocked,ink.recess,ink.joint,0.,0.,0.);
  // Carry sun exposure so a recessed line receives cloud shade only once.
  return vec4f(colour,visibility*facing);
}
@fragment fn pencilColour(v: Pencil) -> @location(0) vec4f {
  let footprint = max(abs(dpdx(v.stroke.x)),abs(dpdy(v.stroke.x)));
  let dx = dpdx(v.uv);
  let dy = dpdy(v.uv);
  let metres = select(f.quality.w/(v.clip.w*f.eye.w),0.,draw.params.x>0.);
  // This pass only alpha-blends. Return transparent to stop work on
  // hidden fragments before the paint samples, even on GPUs where
  // discard leaves the invocation running for derivatives.
  if metres>=.60 || v.stroke.y<=0. { return vec4f(0); }
  let d = distance(f.eye.xyz,v.p);
  let visibility = seen(v,d);
  if visibility<.01 { return vec4f(0); }
  let taper = clamp(.15/max(metres,.15),.28,1.);
  var coverage = lineStroke(v,taper,footprint)*(1.-smoothstep(.27,.60,metres))*v.stroke.y*visibility;
  if coverage<.01 { return vec4f(0); }
  let a = textureSampleGrad(albedo,filtering,v.uv.xy,dx.xy,dy.xy);
  let b = textureSampleGrad(albedo,filtering,v.uv.zw,dx.zw,dy.zw);
  let inside = v.features.y>0.;
  let weights = vec2f(1.-v.features.z,v.features.z)*vec2f(a.a,b.a);
  let alpha = weights.x+weights.y;
  coverage *= smoothstep(.25,.75,select(alpha,min(a.a,b.a),inside));
  if coverage<=0. { return vec4f(0); }
  let texel = select((a.rgb*weights.x+b.rgb*weights.y)/max(.00001,alpha),a.rgb,inside);
  let ray = normalize(v.p-f.eye.xyz);
  var surface: Surface;
  surface.p = v.p;
  surface.volume = v.volume;
  surface.extent = v.extent;
  surface.axis = v.axis;
  var ink: Ink;
  var cover = 1.;
  if draw.params.x==0. {
    ink = inkAt(v,surface,d);
    if d<f.cloudRay.w && f.shadowStyle.w>0. && f.air.w>0. {
      cover = meshSunlight(v.clip.xy,v.p,d);
    }
  }
  var lit = pencilFace(surface,ink,v.normal,v.colour*texel,d,ray,cover);
  if inside {
    lit = .5*(lit+pencilFace(surface,ink,v.second,v.colour*b.rgb,d,ray,cover));
  }
  var colour = lit.rgb;
  if !fastLighting && cover<1. {
    colour = paintShadow(colour,(1.-cover)*f.shadowStyle.w,(1.-cover)*lit.a,ray,d,v.normal.y,0.,0.,false);
  }
  if draw.params.x==0. { coverage *= 1.38-.38*coverage; }
  return vec4f(colour,coverage*min(2.*draw.base.a,1.));
}
