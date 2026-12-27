// Building ribbons from city.ts, drawn into the resolved world before
// applying haze. Their projected width doesn't depend on the camera angle.
@group(1) @binding(10) var strokeFiltering: sampler;
struct Pencil {
  @builtin(position) @invariant clip: vec4f,
  @location(0) p: vec3f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) @interpolate(flat) second: vec3f,
  @location(3) @interpolate(flat) features: vec3f, // seed, open side, second face share
  @location(4) @interpolate(linear) screen: vec3f,
  @location(5) @interpolate(linear) pencil: vec3f, // sway and projected width
  @location(6) @interpolate(flat) side: vec2f,
  @location(7) uv: vec4f,
  @location(8) colour: vec3f,
  @location(9) fade: f32,
  @location(10) volume: vec3f,
  @location(11) @interpolate(flat) extent: vec3f,
  @location(12) @interpolate(flat) axis: vec2f,
  @location(13) paper: vec3f,
  @location(14) @interpolate(flat) slab: vec2f,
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
  let outside = select(select(0.,-1.,facing.y<=0.),1.,facing.x<=0.);
  let ca = f.vp*vec4f(a,1);
  let cb = f.vp*vec4f(b,1);
  if max(ca.w,cb.w)<.05 || max(facing.x,facing.y)<=0. { return out; }
  let start = select(0.,(.05-ca.w)/(cb.w-ca.w),ca.w<.05);
  let end = select(1.,(.05-ca.w)/(cb.w-ca.w),cb.w<.05);
  // city.ribbons emits four consecutive vertices per edge.
  let corner = vec2f(f32((v.index>>1u)&1u),f32(v.index&1u)*2.-1.);
  let t = mix(start,end,corner.x);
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
  let taper = 15./(10.+max(5.,clip.w));
  let across = corner.y*(.5*width*taper+min(wander,3.*width+6.*f.quality.w)+.25*f.quality.w+1.);
  out.clip = vec4f(clip.xy+side*across*2.*clip.w/f.screen.xy,clip.zw);
  out.p = p;
  out.normal = n;
  out.second = second;
  out.features = vec3f(seed,outside,share);
  out.screen = vec3f(across,corner.x*px,px);
  out.pencil = vec3f(sway,width*taper);
  out.slab = vec2f(v.tint.w,-v.m3.w);
  out.side = side*vec2f(1,-1);
  let uv = mix(v.colour,vec4f(v.uv,v.a.w,v.b.w),t);
  out.uv = vec4f(lineUV(uv.xy),lineUV(uv.zw));
  out.colour = draw.base.rgb*select(v.tint.rgb,vec3f(1),draw.params.x>0.);
  out.fade = 1.-smoothstep(.66*draw.fx.y,draw.fx.y,distance(p,f.eye.xyz));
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

fn scenePoint(p: vec2f, depth: f32) -> vec3f {
  let q = (p-.5*f.screen.xy)*vec2f(1,-1)/f.eye.w;
  return f.eye.xyz+(f.world*vec4f(q,-1,0)).xyz*depth;
}
// A sloping face can lie closer than its own ridge. Compare the actual
// depth texel to both adjacent planes before rejecting the stroke. So can
// a surface that runs into the edge from outside, as the ground does at the
// foot of a wall: continue it from the next texel out, away from the spine.
fn clearAt(v: Pencil, xy: vec2f, out: vec2f, first: vec3f) -> f32 {
  let p = floor(xy)+.5;
  let depth = sceneDepth(p);
  if depth>=1./v.clip.w-.0005 { return 1.; }
  let point = scenePoint(p,depth);
  let delta = point-v.p;
  let next = floor(p+out)+.5;
  let run = point-scenePoint(next,sceneDepth(next));
  let reach = length(cross(delta,run))/max(length(run),1e-6);
  let gap = min(min(abs(dot(first,delta)),abs(dot(v.second,delta))),reach);
  let pixel = depth/f.eye.w;
  return 1.-smoothstep(.45*pixel+.0005,.85*pixel+.001,gap);
}
fn spineVisibility(v: Pencil) -> f32 {
  let spine = v.clip.xy-v.side*v.screen.x;
  var visible = 1.;
  if v.features.y!=0. {
    let beyond = sceneDepth(spine+1.5*v.side*v.features.y);
    let pixel = 1./(v.clip.w*f.eye.w);
    visible = smoothstep(.2*pixel,.95*pixel,beyond-1./v.clip.w);
    if visible<.01 { return 0.; }
  }
  let first = reflect(-v.second,v.normal);
  let clear = min(clearAt(v,spine-.5*v.side,-v.side,first),clearAt(v,spine+.5*v.side,v.side,first));
  return visible*min(clear,clearAt(v,v.clip.xy,select(-v.side,v.side,v.screen.x>0.),first));
}
fn seen(v: Pencil, d: f32) -> f32 {
  let visible = spineVisibility(v);
  if visible<.01 { return 0.; }
  let uv = v.clip.xy/f.screen.xy;
  let data = depthAt(uv);
  if data.a==0. { return visible; }
  let near = textureSampleLevel(effectNear,clampLinear,uv,0).ba;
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
  return 1.2*(pencilNoise(t/240.+seed*91.)-.5)+.6*(pencilNoise(t/64.+seed*13.)-.5)+.2*(pencilNoise(t/14.+seed*7.)-.5);
}
fn lineStroke(v: Pencil) -> f32 {
  let width = v.pencil.z;
  let end = min(v.screen.y,v.screen.z-v.screen.y);
  let breaks = min(draw.fx.z,1.)*smoothstep(.5*width,1.5*width,end);
  let extra = breaks*(.7+.15*clamp(draw.fx.z-1.,0.,2.));
  let along = v.screen.y/f.quality.w;
  var alpha = 0.;
  for (var k=0;k<3;k++) {
    let seed = v.features.x+f32(k)*.37;
    let gone = pencilNoise(along/400.+seed*53.);
    var off = 0.;
    if draw.fx.w>0. && draw.params.x==0. {
      let most = (3.*draw.fx.x+6.)*f.quality.w;
      off = clamp(draw.fx.w*dot(v.pencil.xy,vec2f(wander(along,seed),wander(along,seed+.5))),-most,most);
    }
    let w = max(.001,width*(1.-.15*f32(k)));
    let across = v.screen.x-off;
    // Both axes use page pixels. Only the coverage mask tapers with depth.
    let row = floor(pencilHash(seed*17.3)*4.);
    let uv = vec2f(along/1024.+pencilHash(seed*29.1),(row+.5+across/(64.*f.quality.w))*.25);
    let edge = abs(across)-.5*w;
    var ink = textureSampleLevel(mask,strokeFiltering,uv,max(0.,-log2(f.quality.w))).a;
    ink *= clamp(.5-edge+min(.25*f.quality.w,.15*w),0.,min(1.,w));
    let core = clamp(.5-edge,0.,min(1.,w));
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
  let recess = skyCover(v.volume,v.normal);
  var ground = vec3f(1);
  if f.material.y>0. {
    let q = washPosition(v.paper);
    let uv = plasterUV(v.paper,abs(v.normal.y)>.7);
    let pigment = textureSampleLevel(washField,repeatLinear,q,0.).rg-.5;
    let pools = textureSampleLevel(plaster,repeatLinear,uv*.48+vec2f(.018,.12)*pigment,1.).rgb-.5;
    ground = washGround(pigment+.53*pools.rg,pools,paintCover(recess,v.normal));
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
              d: f32, ray: vec3f, cover: f32, footprint: f32) -> vec4f {
  let visibility = paintedCast(surface.p,n,false,footprint);
  let facing = smoothstep(0.,.1,dot(n,f.sun.xyz));
  let sun = select(visibility,visibility*mix(1.,cover,f.shadowStyle.w),fastLighting);
  let blocked = (1.-sun)*facing;
  if draw.params.x>0. { return vec4f(draw.base.rgb*(1.-.65*blocked),0.); }
  var paint = base;
  if f.material.y>0. { paint = concreteGrain(base,1.-smoothstep(20.,145.,d),draw.base.rgb)*ink.ground; }
  paint = mix(paint,ink.moss.rgb,ink.moss.a);
  let tint = max(vec3f(0),mix(vec3f(dot(paint,luma)),paint,f.wall.y));
  let colour = paintedSurface(surface,n,n,tint,d,ray,blocked,ink.recess,ink.joint,0.,0.,0.,keepHueConcrete);
  // Carry sun exposure so a recessed line receives cloud shade only once.
  return vec4f(colour,visibility*facing);
}
// Both passes use the same cutouts. Resolve crossing strokes by depth,
// independent of the order in which the city submitted their batches.
fn pencilSample(v: Pencil) -> vec4f {
  let dx = dpdx(v.uv);
  let dy = dpdy(v.uv);
  let metres = select(f.quality.w/(v.clip.w*f.eye.w),0.,draw.params.x>0.);
  if metres>=.60 || v.fade<=0. { return vec4f(0); }
  let visibility = seen(v,distance(f.eye.xyz,v.p));
  if visibility<.01 { return vec4f(0); }
  let coverage = lineStroke(v)*(1.-smoothstep(.27,.60,metres))*v.fade*visibility;
  if coverage<.01 { return vec4f(0); }
  let a = textureSampleGrad(albedo,filtering,v.uv.xy,dx.xy,dy.xy);
  let b = textureSampleGrad(albedo,filtering,v.uv.zw,dx.zw,dy.zw);
  let weights = vec2f(1.-v.features.z,v.features.z)*vec2f(a.a,b.a);
  let alpha = weights.x+weights.y;
  let texel = (a.rgb*weights.x+b.rgb*weights.y)/max(.00001,alpha);
  return vec4f(texel,coverage*smoothstep(.25,.75,alpha));
}
@fragment fn pencilDepth(v: Pencil) {
  if pencilSample(v).a<=0. { discard; }
}
@fragment fn pencilColour(v: Pencil) -> @location(0) vec4f {
  let footprint = max(length(dpdx(v.p)),length(dpdy(v.p)));
  let sample = pencilSample(v);
  var coverage = sample.a;
  if coverage<=0. { return vec4f(0); }
  let d = distance(f.eye.xyz,v.p);
  let ray = normalize(v.p-f.eye.xyz);
  var surface: Surface;
  surface.p = v.p;
  surface.volume = v.volume;
  surface.extent = v.extent;
  surface.axis = v.axis;
  surface.slab = v.slab;
  var ink: Ink;
  var cover = 1.;
  if draw.params.x==0. {
    ink = inkAt(v,surface,d);
    if d<f.cloudRay.w && f.shadowStyle.w>0. && f.air.w>0. {
      cover = meshSunlight(v.clip.xy,v.p,d);
    }
  }
  let lit = pencilFace(surface,ink,v.normal,v.colour*sample.rgb,d,ray,cover,footprint);
  var colour = lit.rgb;
  if !fastLighting && cover<1. {
    colour = paintShadow(colour,(1.-cover)*f.shadowStyle.w,(1.-cover)*lit.a,ray,d,v.normal.y,0.,0.,false,keepHueConcrete);
  }
  if draw.params.x==0. { coverage *= 1.38-.38*coverage; }
  return vec4f(colour,coverage*min(2.*draw.base.a,1.));
}
