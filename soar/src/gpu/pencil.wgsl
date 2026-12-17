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
fn seen(v: Pencil, d: f32) -> f32 {
  let uv = v.clip.xy/f.screen.xy;
  let data = depthAt(uv);
  let near = textureSampleLevel(effectNear,clampLinear,uv,0).rg;
  let pair = splitLayers(near,data);
  let inside = (d-pair.xy)*data.a;
  let covered = smoothstep(vec2f(0),vec2f(max(data.y,.001)),inside);
  let ink = 1.-data.a*dot(pair.zw,covered);
  if ink<.01 { return 0.; }
  let spine = v.clip.xy-v.side*v.screen.x;
  if v.features.y>0. {
    let side = .95*v.side;
    let sides = min(faceAt(v,spine+side,1.),faceAt(v,spine-side,-1.));
    return ink*min(sides,faceAt(v,spine,0.));
  }
  let tolerance = .15+d*.006;
  var far = 0.;
  for (var i=-1;i<=1;i++) {
    let p = spine+v.side*f32(i)*1.5*f.quality.w;
    far = max(far,sceneDepth(p)*length(vec3f((p-.5*f.screen.xy)/f.eye.w,1)));
  }
  return ink*smoothstep(d-1.5*tolerance,d-.5*tolerance,far);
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
    let lod = log2(max(9./w,footprint*f32(textureDimensions(mask).x)/6.));
    var ink = textureSampleLevel(mask,repeatLinear,uv,lod).a*smoothstep(.03,.08,min(y,1.-y));
    let core = 1.-smoothstep(.5*w-.5,.5*w+.5,abs(across));
    ink = mix(ink,max(ink,core),max(2.*draw.base.a-1.,0.));
    alpha = max(alpha,ink*select(extra,1.,k==0)*mix(1.,smoothstep(.18,.38,gone),breaks));
    if extra<=0. { break; }
  }
  return alpha*smoothstep(-.5*width,1.5*width,end);
}
fn pencilFace(v: Pencil, n: vec3f, texel: vec3f, d: f32, ray: vec3f) -> vec3f {
  let blocked = (1.-castLight(v.p,n,true,false))*smoothstep(0.,.1,dot(n,f.sun.xyz));
  if draw.params.x>0. { return draw.base.rgb*(1.-.65*blocked); }
  var surface: Surface;
  surface.p = v.p;
  surface.volume = v.volume;
  surface.extent = v.extent;
  surface.axis = v.axis;
  surface.face = vec3f(dot(n.xz,v.axis),n.y,dot(n.xz,vec2f(-v.axis.y,v.axis.x)));
  let base = v.colour*texel;
  let tint = mix(vec3f(dot(base,luma)),base,f.wall.y);
  let recess = textureSampleLevel(shelter,clampLinear,v.volume,0).r;
  return paintedSurface(surface,n,n,tint,d,ray,blocked,recess,wallJoint(surface,d),0.,0.);
}
@fragment fn pencilColour(v: Pencil) -> @location(0) vec4f {
  let footprint = max(abs(dpdx(v.stroke.x)),abs(dpdy(v.stroke.x)));
  let dx = dpdx(v.uv);
  let dy = dpdy(v.uv);
  let metres = select(f.quality.w/(v.clip.w*f.eye.w),0.,draw.params.x>0.);
  if metres>=.60 || v.stroke.y<=0. { discard; }
  let d = distance(f.eye.xyz,v.p);
  let visibility = seen(v,d);
  if visibility<.01 { discard; }
  let taper = clamp(.15/max(metres,.15),.28,1.);
  var coverage = lineStroke(v,taper,footprint)*(1.-smoothstep(.27,.60,metres))*v.stroke.y*visibility;
  if coverage<.01 { discard; }
  let a = textureSampleGrad(albedo,filtering,v.uv.xy,dx.xy,dy.xy);
  let b = textureSampleGrad(albedo,filtering,v.uv.zw,dx.zw,dy.zw);
  let ray = normalize(v.p-f.eye.xyz);
  var colour: vec3f;
  if v.features.y>0. {
    coverage *= smoothstep(.25,.75,min(a.a,b.a));
    colour = .5*(pencilFace(v,v.normal,a.rgb,d,ray)+pencilFace(v,v.second,b.rgb,d,ray));
  } else {
    let weights = vec2f(1.-v.features.z,v.features.z)*vec2f(a.a,b.a);
    let alpha = weights.x+weights.y;
    coverage *= smoothstep(.25,.75,alpha);
    colour = pencilFace(v,v.normal,(a.rgb*weights.x+b.rgb*weights.y)/max(.00001,alpha),d,ray);
  }
  if draw.params.x==0. { coverage *= 1.38-.38*coverage; }
  return vec4f(colour,coverage*min(2.*draw.base.a,1.));
}
