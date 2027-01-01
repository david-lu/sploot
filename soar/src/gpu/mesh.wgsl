// The bindings for a material are common to the shadow and forward pipelines.
struct Draw {
  model: mat4x4f,
  bindPose: mat4x4f,
  base: vec4f,
  flags: vec4f,  // kind, alpha test, shadow cascade, unlit
  fx: vec4f,
  params: vec4f,
  uv0: vec4f,
  uv1: vec4f,  // w is 1 for concrete and -1 for exposed rebar
  charcoal: vec4f,  // painted, hair, skin, finish (1 metal, 2 prop, 3 outpost)
  features: vec4f,  // animal (1 Walrus, 2 whale), player, vertex colours, texture map
}
@group(1) @binding(0) var<uniform> draw: Draw;
@group(1) @binding(1) var<storage,read> bones: array<mat4x4f>;
@group(1) @binding(2) var albedo: texture_2d<f32>;
@group(1) @binding(3) var filtering: sampler;
@group(1) @binding(4) var mask: texture_2d<f32>;
@group(1) @binding(5) var shelter: texture_3d<f32>;
@group(1) @binding(6) var garden: texture_2d<f32>;
@group(1) @binding(7) var bump: texture_2d<f32>;
struct Vertex {
  @location(0) pos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) colour: vec4f,
  @location(4) a: vec4f,
  @location(5) b: vec4f,
  @location(6) m0: vec4f,
  @location(7) m1: vec4f,
  @location(8) m2: vec4f,
  @location(9) m3: vec4f,
  @location(10) tint: vec4f,
  @location(11) data: vec4f,
  @builtin(vertex_index) index: u32,
  @builtin(instance_index) instance: u32,
}
struct Surface {
  // Chipped faces must project to identical depth in the building
  // prepass and every variant of the colour pass.
  @builtin(position) @invariant clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) colour: vec4f,
  @location(4) @interpolate(flat) fade: vec3f,
  @location(5) uv1: vec2f,
  @location(6) volume: vec3f,
  @location(7) @interpolate(flat) extent: vec3f,
  @location(8) face: vec3f,
  @location(9) paper: vec3f,
  @location(10) projection: vec3f,
  @location(11) @interpolate(flat) axis: vec2f,
  @location(12) root: vec3f,
  @location(13) @interpolate(flat) slab: vec2f,
}
fn transform(v: Vertex) -> mat4x4f {
  if draw.flags.x == 1 {
    let id = vec4u(v.a);
    let skin = bones[id.x]*v.b.x + bones[id.y]*v.b.y + bones[id.z]*v.b.z + bones[id.w]*v.b.w;
    return draw.model*skin*draw.bindPose;
  }
  if draw.flags.x >= 2 && draw.flags.x != 7 { return draw.model; }
  return draw.model*mat4x4f(vec4f(v.m0.xyz,0),vec4f(v.m1.xyz,0),vec4f(v.m2.xyz,0),vec4f(v.m3.xyz,1));
}

@vertex fn depthVertex(v: Vertex) -> @builtin(position) vec4f {
  let clip = f.shadow[u32(draw.flags.z)]*transform(v)*vec4f(v.pos,1);
  return vec4f(clip.xy,(clip.z+clip.w)*.5,clip.w);
}

struct ShadowVertex {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn cutoutVertex(v: Vertex) -> ShadowVertex {
  let clip = f.shadow[u32(draw.flags.z)]*transform(v)*vec4f(v.pos,1);
  let uv = vec3f(v.uv,1);
  return ShadowVertex(vec4f(clip.xy,(clip.z+clip.w)*.5,clip.w),vec2f(dot(draw.uv0.xyz,uv),dot(draw.uv1.xyz,uv)));
}
@fragment fn cutoutDepth(v: ShadowVertex) {
  var a = textureSample(albedo,filtering,v.uv).a;
  if draw.uv0.w>0. { a *= textureSample(mask,filtering,v.uv).g; }
  if a<draw.flags.y { discard; }
}

@group(1) @binding(12) var<storage, read> schoolShade: array<vec2f>;

fn dissolvePixel(centre: vec3f) -> vec2f {
  let c = f.vp*vec4f(centre,1);
  let px = (c.xy/max(.0001,abs(c.w))*.5+.5)*f.screen.xy;
  return clamp(floor(px+.5),vec2f(-8192),vec2f(8192));
}

// Tower span and height are independent of the adjustable brush width.
fn wallScale(v: Vertex) -> vec3f {
  return vec3f(v.m1.w,v.m2.w,v.m1.w/max(.01,f.wash.y));
}

@vertex fn meshVertex(v: Vertex) -> Surface {
  let kind = i32(draw.flags.x);
  let m = transform(v);
  let axes = mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz);
  let scales = vec3f(dot(m[0].xyz,m[0].xyz), dot(m[1].xyz,m[1].xyz), dot(m[2].xyz,m[2].xyz));
  var normal = normalize(axes*(v.normal/max(vec3f(.000001),scales)));
  var p = (m*vec4f(v.pos,1)).xyz;
  if draw.params.z > 0 && kind == 0 {
    let id = v.data.y-1.;
    let beat = f.screen.w*(10.+3.*fract(id*.618))+id*2.4+draw.params.w;
    let tail = max(0.,.18-v.pos.z);
    let wave = sin(beat-3.5*tail);
    let slope = .29*tail*(2.*wave-3.5*tail*cos(beat-3.5*tail));
    normal = normalize(axes*(v.normal+vec3f(0,0,slope*v.normal.x)));
    p += axes*vec3f(.29*tail*tail*wave,max(0.,abs(v.pos.x)-.084)*.32*sin(.5*beat),0);
  }
  var tint = v.tint;
  if draw.charcoal.w==3. { tint = vec4f(1); }
  if kind==0 && v.m3.w<=0. { tint.a = 1.; }
  var colour = draw.base*tint*select(vec4f(1),v.colour,draw.features.z>0.);
  var paper = v.pos;
  var projection = abs(v.normal);
  var rootInfo = vec3f(0);
  var axis = vec2f(1,0);
  if draw.charcoal.w>0. {
    paper *= 2.4;
  } else if draw.charcoal.y>0. {
    paper = vec3f(v.uv*vec2f(.93,1.24),0);
    projection = v.pos;
  } else if kind!=1 {
    paper = vec3f(v.uv*vec2f(4,2.8),0);
    projection = vec3f(0,0,1);
  }
  let uv = vec3f(v.uv,1);
  var tex = vec2f(dot(draw.uv0.xyz,uv),dot(draw.uv1.xyz,uv));
  var fade = vec3f(1,0,0);
  switch kind {
    case 2: { // garden

      let root = v.m0;
      let bloom = v.m1;
      let place = (draw.model*vec4f(root.xyz,1)).xyz;
      let reach = 1.-smoothstep(16.,f.quality.x,distance(place,f.eye.xyz));
      // (.5: PLANT_SIZE in gardenShade.ts, wildflowers to the shin.)
      let scale = clamp(sqrt(draw.params.x*draw.params.z)/20.,.6,2.4)*.5*reach;
      let angle = bloom.x;
      let turn = mat2x2f(cos(angle),sin(angle),-sin(angle),cos(angle));
      let wave = dot(place.xz,vec2f(1.1,.64))-f.screen.w*2.4;
      let gust = .22+.19*sin(wave)+.065*sin(wave*2.3+bloom.x);
      let wind = vec2f(.82,.57);
      let size = draw.params.xyz;
      let push = gust*vec2f(dot(wind,m[0].xz),dot(wind,m[2].xz))/size.xz+turn[0]*(.25*bloom.y);
      let spread = bloom.z*(.42+.58*root.w);
      let h = max(0.,v.pos.y*root.w);
      let xz = turn*v.pos.xz*spread+push*h*(.32+.56*h);
      let plant = vec3f(xz.x,v.pos.y*root.w,xz.y);
      p = place+axes*(plant*scale/size);
      let slope = turn*v.normal.xz/spread;
      let n = normalize(vec3f(slope.x,v.normal.y/root.w-(.32+1.12*h)*dot(slope,push),slope.y));
      let tuft = normalize(vec3f(plant.x,.12+.42*h,plant.z));
      let up = vec3f(0,1,0);
      var lit = mix(select(tuft,up,v.a.x>1.5),n,select(.31,.46,v.a.x<1.5))+.13*up;
      if v.a.x<=2. {
        let facade = mat2x2f(m[0].xz/size.x,m[2].xz/size.z)*(root.xz-.5);
        let bed = washCoords(place,facade,root.y);
        let value = mossWash(bed,vec3f(0),vec3f(0),0.).r+.23*(bloom.w-.67);
        paper = mossGreen(value);
        lit = mix(up,lit,select(v.uv.x,0.,v.a.x==2.));
        let light = fract(bloom.x*1.73);
        let crown = smoothstep(-.12,.16,value);
        colour = vec4f((.5+(1.15+.98*crown)*light*light)*vec3f(1.85,1,.36),1);
      } else {
        var rgb = colour.rgb*vec3f(1.+.22*bloom.y,1,1.-.27*bloom.y);
        if v.a.x==4. {
          rgb += v.colour.r*mix(vec3f(0,.012,.14),vec3f(.17,.13,0),saturate(.5+1.9*bloom.y));
          rgb += smoothstep(.6,1.,v.uv.x)*vec3f(.15,.05,.034);
        }
        colour = vec4f(rgb,1);
      }
      normal = axes*(lit/size);
      rootInfo = vec3f(v.a.z,reach,v.a.w*spread*scale*2.*f.eye.w/max((f.vp*vec4f(p,1)).w,1e-5));
    }
    case 3: { // sparks and ribbons
      let origin = v.m0.xyz;
      let size = v.m0.w;
      let stretch = v.m1.xyz;
      p = origin + (f.world*vec4f(v.pos.xy*size,0,0)).xyz;
      let sl = length(stretch);
      if sl > .0001 {
        let axis = stretch/sl;
        let side = cross(axis,normalize(f.eye.xyz-origin));
        let s = length(side);
        let across = select(f.world[0].xyz,side/max(.0001,s),s>.0001);
        let reach = sl*.5*s+size;
        if v.m2.y==1. {
          let along = cross(normalize(f.eye.xyz-origin),across);
          p = origin+.5*(v.pos.y-1.)*stretch+size*(across*v.pos.x+along*v.pos.y);
        } else {
          p = origin-stretch*.5+axis*v.pos.y*reach+across*v.pos.x*size;
        }
        rootInfo.x = reach/max(size,1e-6);
      }
      rootInfo = vec3f(rootInfo.x,v.m2.xy);
      var angle = v.m1.w*6.2832;
      if v.m2.y>=3. { angle += (v.m1.w-.5)*v.m2.x*2.4; }
      let spin = mat2x2f(cos(angle),-sin(angle),sin(angle),cos(angle));
      paper = vec3f(spin*v.pos.xy*.1+v.m1.w*vec2f(2.31,3.73),size);
      tex = v.pos.xy;
      colour = v.tint;
    }
    case 4: { // One left, centre and right vertex per sample of the spiral.
      let timing = v.m0.xyz;
      let x = .2*(f32(v.index%3u)-1.);
      let angle = v.a.y+v.data.z;
      normal = v.normal*cos(angle)+cross(v.b.xyz,v.normal)*sin(angle);
      let centre = v.pos+v.data.x*normal;
      let eye = (f.eye.xyz-centre)/max(.01,distance(f.eye.xyz,centre));
      let radius = length(normal);
      let facing = dot(normal,eye)/max(.0001,radius);
      let tangent = normalize(v.b.xyz+v.b.w*v.data.x*cross(v.b.xyz,normal));
      let across = cross(tangent,eye);
      let width = v.data.x*radius*v.data.w*mix(.55,1.,facing*facing);
      p = centre+across*(x*width*inverseSqrt(max(.08,dot(across,across))));
      tex = vec2f(x,facing);
      axis = vec2f(timing.y,v.data.y);
      // The mask, wash and dry brush move at independent rates along the path.
      let drift = draw.fx.x*timing.z*vec3f(1.,.14,.39);
      colour = vec4f((vec3f(v.a.x)-drift)*timing.x+timing.y,v.a.z);
    }
    case 5: { // rain
      let fall = vec3f(2.1,-8.-4.*v.data.w,1.45);
      let offset = fract(v.data.xyz+(fall*draw.fx.w-f.eye.xyz)/36.+.5)*36.-18.;
      let view = transpose(mat3x3f(f.world[0].xyz,f.world[1].xyz,f.world[2].xyz));
      let centre = view*offset;
      let dist = length(offset);
      var hidden = centre.z>-.6 || dist>=18.;
      let world = offset+f.eye.xyz;
      for (var i=0;i<i32(draw.params.x);i++) {
        if all(world>f.roofMin[i].xyz) && all(world<f.roofMax[i].xyz) { hidden = true; }
      }
      let relative = view*(fall-draw.fx.xyz);
      let trail = relative*((.018+.014*v.data.w)/(1.+.042*length(draw.fx.xyz)));
      let tangent = trail.xy*(-centre.z)+centre.xy*trail.z;
      let across = vec2f(tangent.y,-tangent.x)/max(length(tangent),1e-5);
      let width = max(.0065,.87*(-centre.z)/f.eye.w);
      p = world+transpose(view)*(v.pos.y*trail+vec3f(v.pos.x*across*width,0));
      tex = vec2f(v.pos.x,v.pos.y+.5);
      let alpha = smoothstep(.7,2.8,dist)*(1.-smoothstep(7.,18.,dist))*(.065+.21*v.data.w*v.data.w);
      colour = vec4f(max(f.fill.rgb,vec3f(0))*.72,select(alpha,0.,hidden));
    }
    case 6: { // wind streaks
      let axis = draw.fx.xyz;
      let ray = v.m0.xyz-f.eye.xyz;
      let crossAxis = cross(axis,ray);
      let side = crossAxis/max(length(crossAxis),1e-6);
      let centre = v.m0.xyz-axis*(draw.fx.w*v.m1.x*(1.-v.pos.y));
      let width = draw.params.x*v.m1.y*mix(.3,1.,v.pos.y);
      let depth = dot(f.world[2].xyz,f.eye.xyz-centre);
      let pad = draw.params.w*max(depth,0.)/(2.*f.eye.w);
      tex = vec2f(v.pos.x*(width+pad),width);
      p = centre+side*tex.x;
      let bright = v.pos.y*draw.params.y*(1.-.6*length(ray)/draw.params.z)*(.6+.4*v.m1.x);
      colour = vec4f(vec3f(bright),1);
    }
    case 8: { // Updraft debug wires use two endpoint frames per instance.
      let rail = v.pos.z >= 0;
      let angle = v.pos.z+vec2f(v.m0.w,v.m3.w);
      let a = v.m0.xyz + select(vec3f(0),v.m1.xyz*cos(angle.x)+cross(v.m2.xyz,v.m1.xyz)*sin(angle.x),rail);
      let b = v.m3.xyz + select(vec3f(0),v.tint.xyz*cos(angle.y)+cross(v.data.xyz,v.tint.xyz)*sin(angle.y),rail);
      p = mix(a,b,v.pos.x);
      let eye = normalize(p-f.eye.xyz);
      let across = normalize(cross(b-a,eye));
      let dist = distance(p,f.eye.xyz);
      p += across*v.pos.y*dist*f.quality.w*1.5/f.eye.w;
      let pulse = .5+.5*cos(3.14159*(mix(v.m2.w,v.tint.w,v.pos.x)-f.screen.w));
      let heat = mix(vec3f(0,.85,.65),vec3f(1.,.15,.005),smoothstep(14.,80.,v.m1.w));
      let ink = select(heat,vec3f(.005,.18,1.2)+vec3f(.2,1.1,.8)*pulse*pulse,rail);
      colour = vec4f(ink/f.tone.x,v.data.w*(1.-.78*smoothstep(120.,2200.,dist)));
    }
    default: {
      if kind==0 && draw.params.z>0. && draw.fx.z==0. && draw.fx.y>0. {
        fade = vec3f(v.a.x*draw.fx.y,dissolvePixel(v.m3.xyz)+vec2f(v.data.y,0));
      } else if v.data.x < 1. {
        fade = vec3f(v.data.x,dissolvePixel(v.data.yzw));
      }
    }
  }
  var clip = f.vp*vec4f(p,1);
  // On walls the pose slot holds the model-to-shelter transform.
  var volume = vec3f(0);
  var extent = vec3f(0);
  var face = vec3f(0);
  if draw.uv1.w > 0 {
    let t = draw.bindPose;
    volume = (t*vec4f(v.pos,1)).xyz;
    let det = dot(t[0].xyz,cross(t[1].xyz,t[2].xyz));
    let x = axes*cross(t[1].xyz,t[2].xyz)/det;
    let y = axes*cross(t[2].xyz,t[0].xyz)/det;
    let z = axes*cross(t[0].xyz,t[1].xyz)/det;
    extent = vec3f(length(x),length(y),length(z));
    axis = normalize(x.xz);
    let facadeScale = unpack2x16float(bitcast<u32>(v.m0.w));
    // The wall finish changes the albedo repeat, never the rubble scale.
    rootInfo = vec3f(v.uv,0);
    paper = wallScale(v);
    projection = vec3f((p.xz-v.data.yw)*facadeScale,abs(normal.y));
    face = normalize((t*vec4f(v.normal,0)).xyz);
  } else if draw.charcoal.w==3. {
    // Match the instance offset in outpostFinish.ts, independent of
    // rotation and mesh detail. The other two edge distances are in uv1.
    let origin = v.m3.xz;
    extent = fract(vec3f(origin,origin.x-origin.y)*vec3f(.1781,.2791,.3847));
    face = vec3f(v.a.zw,0);
    // Fixed gear projects in metres from the foot, including non-uniform
    // building scales and quarter turns. A negative layer disables contact.
    axis = vec2f(-1,0);
    if v.m2.w>0. {
      let delta = axes*v.pos;
      let u = vec2f(v.m0.w,v.m1.w);
      let x = normalize(u);
      let z = vec2f(-x.y,x.x);
      volume = v.tint.xyz+vec3f(dot(delta.xz,u),0,dot(delta.xz,z)*v.m2.w);
      rootInfo = vec3f(mat2x2f(x,z)*(volume.xz-.5),delta.y);
      axis = vec2f(v.tint.w,v.m3.w);
    }
  }
  return Surface(clip,p,normal,tex,colour,fade,v.a.xy,volume,extent,face,paper,projection,axis,rootInfo,vec2f(v.tint.w,-v.m3.w));
}
fn stroke(x: f32, width: f32, pixel: f32) -> f32 {
  let edge = smoothstep(max(0.,.25*width-.5*pixel),width+.5*pixel,abs(x));
  return (1.-edge)*min(1.,2.*width/pixel);
}
// Match wispMaterial in scene.ts. Both brush layers share the same gradients.
fn wisp(v: Surface, dx: vec2f, dy: vec2f, d: f32) -> vec4f {
  let fade = v.colour.a*smoothstep(2.,20.,d)*(1.-smoothstep(draw.fx.y*.65,draw.fx.y,d));
  let near = 1.-smoothstep(320.,1350.,d);
  let opacity = v.axis.y*mix(draw.fx.z,1.,near);
  if opacity*fade<.003 { discard; }
  let travel = v.colour.xyz;
  let seed = v.axis.x;
  let shape = fract(floor(travel.x)*vec3f(.618034,.414214,.754878)+seed*vec3f(7,11,17));
  let phase = fract(travel.x)/mix(.34,.64,shape.x);
  if phase>=1. { discard; }
  let peak = mix(.45,.79,shape.y);
  let pulse = smoothstep(0.,peak-.10,phase)*(1.-smoothstep(peak+.10,1.,phase));
  let width = mix(.035,.145,pulse)*mix(.62,1.,shape.z);
  let x = v.uv.x;
  let pixel = max(.0001,abs(dx.y)+abs(dy.y));
  if abs(x)>1.34*width+.5*pixel { discard; }

  let brushwork = f.material.x;
  let uv = vec2f(travel.y,x)+seed*vec2f(3,7);
  let span = (abs(dx.x)+abs(dy.x))*1.45*f32(textureDimensions(albedo).x);
  let pressure = textureSampleLevel(albedo,filtering,vec2f(1.45*uv.x,seed+.34*uv.x),log2(max(8.,span))).rg-.5;
  let broad = vec2f(1.8,.60);
  let dabs = textureSampleGrad(albedo,filtering,uv*broad,dx*broad,dy*broad).rg-.5;
  var drag = brushwork*(.95*pressure.x+.55*dabs.y);
  let wet = brushwork*(1.5*pressure.y+1.1*dabs.x);
  let wash = stroke(x-width*clamp(.45*drag,-.22,.22),width*1.12,pixel);

  let dryUV = vec2f(travel.z,x)+seed*vec2f(5,2);
  let fine = vec2f(3.95,.95);
  let bristles = textureSampleGrad(bump,filtering,dryUV*fine,dx*fine,dy*fine).rg-.5;
  let load = .72*wet+brushwork*1.65*bristles.x;
  drag += brushwork*.75*bristles.y;
  let tip = width*mix(.40,.62,near)+min(.025,pixel*.40);
  let paint = stroke(x-width*drag,tip*clamp(1.+load,.28,1.65),pixel);
  var a = wash*(clamp(.24+.42*wet,.10,.48)+paint*clamp(.70+load,.08,.90))*pulse;

  let farWall = smoothstep(85.,300.,d)*smoothstep(-.25,.25,-v.uv.y);
  a *= mix(1.,.16,farWall)*(1.-.37*smoothstep(320.,1700.,d));
  let light = .5+.5*dot(normalize(v.normal),draw.bindPose[2].xyz);
  let warmth = .12+.38*light+.18*pulse+.28*paint+.35*load;
  let rgb = mix(draw.bindPose[0].xyz,draw.bindPose[1].xyz,saturate(warmth));
  return vec4f(rgb*(1.+.28*near*paint),min(1.,a)*opacity*fade);
}
// Forward scattering at the strand, matching wispScatter in scene.ts.
fn wispScatter(p: vec3f, ray: vec3f) -> vec3f {
  let mu = min(1.,dot(ray,f.sun.xyz));
  if mu<=.8 || !any(f.hazeBeam.rgb>vec3f(0)) { return vec3f(0); }
  var direct = 1.;
  if f.atmosphere.y>0. {
    direct = airCityLight(p);
    if direct>0. { direct *= sunlight(p,6); }
    direct = mix(1.,direct,f.atmosphere.y);
  }
  let den = 1.64-1.60*mu;
  let scatter = .18*smoothstep(.8,.95,mu)/(den*sqrt(den));
  return f.hazeBeam.rgb*(direct*scatter/f.hazeBeam.w);
}
// Green, blue and alpha store the nearest perpendicular planes in sixteenths of a cell.
fn wallPlane(cell: vec3i, p: vec3f, u: vec3f, v: vec3f) -> vec2f {
  let planes = textureLoad(shelter,cell,0).gba*255.;
  let offset = abs((planes-128.)/16.+vec3f(cell)+.5-p);
  let dist = select(offset,vec3f(100),planes<vec3f(.5));
  return vec2f(dot(dist,u),dot(dist,v));
}
// Pick the closest plane across a joint, then interpolate along it.
fn wallDistances(s: Surface, face: vec3f) -> vec3f {
  let size = vec3f(textureDimensions(shelter));
  let p = s.volume*size;
  let u = abs(face.yzx);
  let v = abs(face.zxy);
  let pos = p+.51*face-.5*(u+v);
  let outward = pos*abs(face);
  if any(outward<vec3f(0)) || any(outward>=size) { return vec3f(100); }
  let sample = clamp(pos,vec3f(0),size-1.001*(u+v));
  let cell = vec3i(sample);
  let a = wallPlane(cell,p,u,v);
  let b = wallPlane(cell+vec3i(u),p,u,v);
  let c = wallPlane(cell+vec3i(v),p,u,v);
  let e = wallPlane(cell+vec3i(u+v),p,u,v);
  let pitch = vec2f(dot(s.extent/size,u),dot(s.extent/size,v));
  let t = vec2f(dot(fract(sample),v),dot(fract(sample),u));
  let first = min(vec2f(min(a.x,b.x),min(a.y,c.y))*pitch,vec2f(f.wallAO.z));
  let last = min(vec2f(min(c.x,e.x),min(b.y,e.y))*pitch,vec2f(f.wallAO.z));
  let gaps = mix(first,last,smoothstep(vec2f(0),vec2f(1),t));
  return u*gaps.x+v*gaps.y+abs(face)*100.;
}
fn wallStrokeBand(d: f32, st: vec2f, foot: f32) -> f32 {
  if d>=1. { return 0.; }
  let wash = (1.-d)*(1.-d);
  let amount = f.dye.w*f.material.x;
  if amount<=0. { return wash; }
  let texels = foot*f32(textureDimensions(plaster).x);
  let body = textureSampleLevel(plaster,repeatLinear,st*vec2f(.86,.55),log2(max(1.,texels*.86))).rg-.5;
  let tips = textureSampleLevel(plaster,repeatLinear,st*vec2f(2.05,1.42)+.035*body.yx,log2(max(1.,texels*2.05))).rg-.5;
  let mark = dot(body,vec2f(2.45,1.02))+dot(tips,vec2f(1.25,-.58));
  let wet = saturate(wash+amount*mark*wash*(1.-wash));
  let blocks = .19*smoothstep(.044,.115,wet)+.31*smoothstep(.21,.295,wet)
              +.32*smoothstep(.46,.585,wet)+.18*smoothstep(.70,.88,wet);
  return mix(wet,blocks,min(.62,.6*amount));
}
fn wallJoint(v: Surface, metres: f32) -> vec3f {
  if f.wallAO.x<1. || metres>=65. || f.wallAO.y==0. { return vec3f(1); }
  let face = sign(v.face)*step(vec3f(.99),abs(v.face));
  if dot(face,face)==0. { return vec3f(1); }
  let dist = wallDistances(v,face);
  let horizontal = min(dist.x,dist.z);
  let reach = max(.05,f.wallAO.z);
  let d = min(horizontal,dist.y)/reach;
  if d>=1. { return vec3f(1); }
  let strength = f.wallAO.y*(1.-smoothstep(18.,65.,metres));
  if f.wallAO.x==1. {
    let wide = 1.-smoothstep(0.,1.,sqrt(d));
    return vec3f(1./(1.+strength*(.67*wide+.22*exp(-d/.052))));
  }
  let floor = abs(face.y)>.5;
  let gaps = select(vec2f(dist.y,horizontal),select(dist.zx,dist.xz,abs(v.axis.y)>.5),floor)/reach;
  let scale = 1./max(f.wash.x,.22);
  let st = select(vec2f(v.p.x-v.p.z,v.p.y),v.p.xz,floor)*scale;
  let foot = metres*scale/f.eye.w;
  // Pull both washes vertically on walls. On floors follow each joint.
  let a = wallStrokeBand(gaps.x,select(st,st.yx,floor),foot);
  let b = wallStrokeBand(gaps.y,st,foot);
  let tight = exp(-d/.095);
  let occ = .70*(a+(1.-a)*b)+.215*tight;
  return 1./(1.+strength*mix(f.dye.rgb,vec3f(1),.45*tight)*occ);
}

// Both passes must leave the exact same holes in windows and at LOD joins.
fn checkCoverage(v: Surface, alpha: f32) {
  if alpha < max(.001, draw.flags.y) { discard; }
  if v.fade.x < 1. {
    let t = fract(52.9829189*fract(dot(vec2f(v.clip.x,f.screen.y-v.clip.y)-v.fade.yz,vec2f(.06711056,.00583715))));
    if select((t < -v.fade.x),(t >= v.fade.x),v.fade.x >= 0) { discard; }
  }
}

fn wallDab(v: Surface) -> TowerDab {
  if !wallDraw() || f.wall.x<=0. || f.wallAO.w>0. { return unpainted; }
  let eye = f.eye.xyz-v.p;
  let local = vec3f(dot(eye.xz,v.axis),eye.y,dot(eye.xz,vec2f(-v.axis.y,v.axis.x)));
  return distantPaint(v.p,(v.volume-.5)*v.extent,.5*v.extent,local,v.slab.y<0.);
}

fn facadeAlpha(maskValue: vec3f) -> f32 {
  return mix(maskValue.g,maskValue.b,f.wall.x);
}

@fragment fn buildingDepth(v: Surface) -> @location(0) vec4f {
  let dab = wallDab(v);
  var alpha = v.colour.a;
  if draw.features.w>0. { alpha *= textureSample(albedo,filtering,v.uv).a; }
  if draw.uv0.w>0. { alpha *= facadeAlpha(textureSample(mask,clampLinear,v.uv1).rgb); }
  checkCoverage(v,alpha);
  // Colour writes are masked, but alpha still selects the depth samples.
  return vec4f(0,0,0,dab.coverage);
}

@group(3) @binding(4) var sunGrid: texture_3d<f32>;
fn meshSunlight(pixel: vec2f, p: vec3f, d: f32) -> f32 {
  if cachedSun {
    let count = f32(textureDimensions(sunGrid).z);
    let z = sqrt(saturate(d/max(1.,f.cloudRay.w)));
    return textureSampleLevel(sunGrid,clampLinear,vec3f(pixel/f.screen.xy,(z*(count-1.)+.5)/count),0).r;
  }
  return groundSunlight(p+f.cloudRay.xyz*2.,select(18,5,fastLighting));
}

override translucent: bool = false;
// One shader for every material needs registers for the largest path, and
// on tiled GPUs that slows every wall pixel. scene.ts sorts each draw into a
// class and compiles one pipeline per class, leaving out the paths it never
// takes. 0 keeps them all (Debug → Optimizations → Material shaders by class).
override shading: u32 = 0u;
const wallShade = 1u;
const figureShade = 2u;
const plantShade = 3u;
const plainShade = 4u;
// Painted concrete: wallSurfaces in city.ts.
fn wallDraw() -> bool { if shading != 0u { return shading == wallShade; } return draw.uv1.w > 0.; }
// Charcoal: charcoalSurfaces in charcoal.ts.
fn figureDraw() -> bool { if shading != 0u { return shading == figureShade; } return draw.charcoal.x > 0.; }
fn plantDraw() -> bool { if shading != 0u { return shading == plantShade; } return i32(draw.flags.x) == 2; }
// The whale and the walrus are always drawn with every path.
fn animalDraw() -> bool { return shading == 0u && draw.features.x == 2.; }
fn reliefOffset(v: Surface, relief: vec2f, minArea: f32) -> vec3f {
  let uvx = dpdx(v.uv);
  let uvy = dpdy(v.uv);
  let dx = cross(dpdy(v.p),v.normal);
  let dy = cross(v.normal,dpdx(v.p));
  let tangent = dx*uvx.x+dy*uvy.x;
  let binormal = dx*uvx.y+dy*uvy.y;
  let size = sqrt(max(minArea,max(dot(tangent,tangent),dot(binormal,binormal))));
  return (tangent*relief.x+binormal*relief.y)/size;
}
// Procedural walls have no baked facade. Their unused second UV slot
// carries the weights of gravel and cracked stone in the stipple tile.
struct Rubble {
  paint: vec3f,
  slope: vec2f,
  cover: f32,
}
fn rubblePaint(v: Surface, paint: vec3f, range: f32) -> Rubble {
  let uv = v.root.xy;
  let dx = dpdx(uv);
  let dy = dpdy(uv);
  var result = Rubble(paint, vec2f(0), 0.);
  if draw.uv0.w > 0. || v.uv1.x+v.uv1.y <= 0. { return result; }
  var scale = 1.;
  var weights = v.uv1;
  // A chipped face continues onto the plaster as a widening wash of
  // aggregate. Longer splits reach past the last flakes that peeled off.
  if v.uv1.x + v.uv1.y > 1.01 {
    let scar = (v.uv1 * 255. - 130.) / 125.;
    let d = scar.y * 32.;
    if d > 7. { return result; }
    scale = .74;
    let marks = textureSampleGrad(mossDabs, repeatLinear, uv * scale, dx * scale, dy * scale).ba;
    let flake = 1. - smoothstep(.12, 1.78, d + 2.1 * (marks.x - .47));
    let cracks = 1. - smoothstep(.7, 6.9, d);
    weights = scar.x * vec2f(.48 * flake, cracks * (1. - .48 * flake));
    let value = clamp(1. + cracks * (3.05 * (marks.y - .52) - .095)
      + flake * (0.78 * (marks.x - .43) - .38), .055, 1.4);
    result.paint = paint * mix(1., value, scar.x);
  } else {
    let grit = textureSampleGrad(mossDabs,repeatLinear,uv,dx,dy).ba;
    let grain = max(.08,1.+dot(weights,(grit-vec2f(.43,.52))*vec2f(1.68,1.86)));
    result.paint = grain*paint;
  }
  if draw.fx.x > 0. && range < 32. {
    let slopes = (textureSampleGrad(mask,repeatLinear,uv*scale,dx*scale,dy*scale)*255.-128.)/127.;
    // Screen Y increases downwards here, reversing the basis relative
    // to WebGL. Positive slopes tilt downhill with reliefOffset.
    result.slope = (slopes.rg*weights.x+slopes.ba*weights.y)*.62*(1.-smoothstep(6.,32.,range));
    result.cover = .85 * (weights.x + weights.y);
  }
  return result;
}
// Apply the distant wash after lighting, before the haze. Keep the paint
// and coverage calculation together at the end of both lighting paths.
fn finishMesh(v: Surface, colour: vec3f, alpha: f32) -> vec4f {
  let dab = wallDab(v);
  let tint = dab.value*(1.+vec3f(.85,-.09,-1.05)*dab.warmth*f.wall.y);
  checkCoverage(v,alpha);
  return vec4f(colour*tint,select(1.,alpha,translucent))*dab.coverage;
}

fn shadeMesh(v: Surface, front: bool, cover: f32) -> vec4f {
  let kind = i32(draw.flags.x);
  var base = v.colour;
  if animalDraw() {
    base = vec4f(base.rgb*whalePaint(v),base.a);
  } else {
    base *= textureSample(albedo,filtering,v.uv);
  }
  if draw.uv0.w > 0 {
    let facade = textureSample(mask,clampLinear,v.uv1).rgb;
    let stroke = (facade.r*255.-128.)/126.;
    let pigment = 1.+vec3f(.37,.25,.12)*stroke*f.wall.x;
    base = vec4f(base.rgb*pigment,base.a*facadeAlpha(facade));
  }
  let d = distance(v.p,f.eye.xyz);
  if draw.uv1.w<0. && f.material.y>0. {
    // Keep the cutouts in the imported rebar map, with the steel and
    // near rust wash used by the WebGL building material in city.ts.
    let steel = mix(.75,.86,smoothstep(70.,480.,d));
    var paint = mix(base.rgb,v.colour.rgb*vec3f(.160,.166,.172),steel);
    let wet = f.material.x*(1.-smoothstep(20.,145.,d));
    let streak = textureSample(plaster,repeatLinear,vec2f(v.p.x-v.p.z,v.p.y)/5.).rg-.5;
    let rust = vec3f(.168,.142,.119)*(1.+streak.r+vec3f(.64,.12,-.48)*streak.g);
    paint = mix(paint,v.colour.rgb*rust,.72*wet);
    base = vec4f(max(vec3f(0),mix(vec3f(dot(paint,luma)),paint,f.wall.y)),base.a);
  }
  let footprint = max(length(dpdx(v.p)),length(dpdy(v.p)));
  var joint = vec3f(1.);
  var recess = 0.;
  var polish = .5;
  var bare = 1.;
  // The paint's keepHue (shadeResponse.ts). Unlisted paint keeps none.
  var keep = 0.;
  var surfaceNormal = v.normal;
  // Keep the wall inspection independent of brushwork. Resolving it
  // here also keeps full lighting out of the specialised fast pipeline.
  if f.wallAO.w>0. {
    if wallDraw() { joint = wallJoint(v,d); }
    checkCoverage(v,base.a);
    return vec4f(joint,1);
  }
  if wallDraw() && fastLighting {
    let n = normalize(select(-v.normal,v.normal,front));
    let ray = normalize(v.p-f.eye.xyz);
    let recess = skyCover(v.volume,n);
    var paint = base.rgb;
    keep = keepHueConcrete;
    if f.material.y>0. {
      paint = concrete(v,paint,d).rgb;
    }
    if f.wall.z>0. {
      let growth = projectedGrowth(v,recess,1.-abs(n.y));
      let cover = smoothstep(.15,.58,growth);
      paint = mix(paint,mossGreen(growth-.67),cover);
      keep = mix(keep,keepHueMoss,cover);
    }
    let rubble = rubblePaint(v,paint,d);
    paint = rubble.paint;
    var litNormal = n;
    if draw.fx.x > 0. {
      let surface = v.normal + reliefOffset(v,rubble.slope,1e-20);
      litNormal = normalize(select(-surface,surface,front));
    }
    paint = max(vec3f(0),mix(vec3f(dot(paint,luma)),paint,f.wall.y));
    let visibility = paintedCast(v.p,n,false,footprint);
    var sun = visibility;
    if d<f.cloudRay.w && f.shadowStyle.w>0. && f.air.w>0. {
      sun *= mix(1.,cover,f.shadowStyle.w);
    }
    let blocked = (1.-sun)*smoothstep(0.,.1,dot(n,f.sun.xyz));
    let colour = paintedSurface(v,litNormal,n,paint,d,ray,blocked,recess,vec3f(1),.5,1.,wallStroke(v),keep);
    return finishMesh(v,colour,base.a);
  }
  var stroke = 0.;
  if wallDraw() {
    stroke = wallStroke(v);
    joint = wallJoint(v,d);
    var mossAmount = 0.;
    let face = normalize(select(-v.normal,v.normal,front));
    recess = skyCover(v.volume,face);
    var paint = base.rgb;
    keep = keepHueConcrete;
    if f.material.y>0. {
      let wash = concrete(v,paint,d);
      paint = wash.rgb;
      polish = wash.a;
    }
    if f.wall.z>0. {
      let moss = mossPaint(v,recess);
      paint = mix(paint,moss.rgb,moss.a);
      keep = mix(keep,keepHueMoss,moss.a);
      mossAmount = moss.a;
      bare = 1.-smoothstep(0.,.18,moss.a);
    }
    let rubble = rubblePaint(v,paint,d);
    paint = rubble.paint;
    if draw.fx.x > 0. {
      let relief = textureSample(bump,filtering,v.uv).xy*2.-1.;
      let weight = draw.fx.x*(1.-smoothstep(4.,26.,d))*(1.-rubble.cover);
      let tilt = relief*weight+rubble.slope;
      surfaceNormal += reliefOffset(v,tilt,select(1e-8,1e-20,rubble.cover>0.))*(1.-mossAmount);
    }
    base = vec4f(max(vec3f(0),mix(vec3f(dot(paint,luma)),paint,f.wall.y)),base.a);
  }
  if figureDraw() && draw.charcoal.w==3. && draw.params.w>0. {
    let relief = textureSample(plaster,filtering,v.uv).xyz*2.-1.;
    surfaceNormal = v.normal*relief.z+reliefOffset(v,relief.xy,1e-8)*draw.params.w;
  }
  if plantDraw() {
    base = plantPaint(v);
    keep = keepHuePlants;
  }
  let plane = normalize(select(-v.normal,v.normal,front || kind==2));
  let normal = normalize(select(-surfaceNormal,surfaceNormal,front || kind==2));
  let ray = normalize(v.p-f.eye.xyz);
  var colour = base.rgb;
  if draw.flags.w==0. {
    let detail = select(1.,max(f.school.w,draw.fx.y),kind==0 && draw.params.z>0.);
    var sharedShadow = vec2f(0);
    if detail<1. { sharedShadow = schoolShade[u32(draw.fx.x)]; }
    var visibility = 1.-sharedShadow.r*f.sun.w;
    if detail>0. {
      // Leaves, cloth and limbs are narrower than a brushed rim. They
      // take the plain shadow and leave the wash to the walls.
      var direct = 1.;
      if wallDraw() { direct = paintedCast(v.p,plane,draw.features.y>0.,footprint); }
      else { direct = castLight(v.p,plane,false,draw.features.y>0.); }
      visibility = mix(visibility,direct,detail);
    }
    let occluded = (1.-visibility)*smoothstep(0.,.10,dot(normal,f.sun.xyz));
    if figureDraw() {
      colour = charcoal(v,normal,-ray,base.rgb,occluded);
    } else if wallDraw() || plantDraw() {
      colour = paintedSurface(v,normal,plane,base.rgb,d,ray,occluded,recess,joint,polish,bare,stroke,keep);
    } else if shading == 0u || shading == plainShade {
      let direct = f.beam.rgb*saturate(dot(normal,f.sun.xyz))*(1.-occluded);
      colour = base.rgb*((irradiance(normal)+direct)*invPi + .65*indirectAt(v.p,normal));
      if f.transport.x>0. && kind==0 && draw.params.z==0. && draw.params.x<.35 && d<f.transport.w {
        let weight = (1.-smoothstep(.12,.35,draw.params.x))*(1.-smoothstep(.65,1.,d/f.transport.w));
        let reflectance = mix(vec3f(.04),base.rgb,draw.params.y);
        let fresnel = reflectance+(1.-reflectance)*pow(1.-saturate(dot(normal,-ray)),5.);
        colour = mix(colour,reflectionAt(v.p,normal,-ray),weight*fresnel);
      }
    }
    if d<f.cloudRay.w && f.shadowStyle.w>0. && f.air.w>0. {
      var cloud = 1.-sharedShadow.g;
      if detail>0. { cloud = mix(cloud,cover,detail); }
      let exposed = smoothstep(0.,.1,dot(normal,f.sun.xyz))*visibility;
      let shadow = paintShadow(colour,(1.-cloud)*f.shadowStyle.w,(1.-cloud)*exposed,ray,d,normal.y,0.,0.,false,keep);
      if figureDraw() {
        let bounce = min(colour,f.fill.rgb*.015);
        colour = shadow+.75*max(bounce-shadow,vec3f(0));
      } else { colour = shadow; }
    }
  }
  return finishMesh(v,colour,base.a);
}
@fragment fn meshColour(v: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let d = distance(v.p,f.eye.xyz);
  // The world prepass already wrote depth. Skip wall paint well behind
  // a solid bank, retaining the contact band, split layers and horizon.
  if cachedSun && draw.uv1.w>0. && f.wallAO.w==0. {
    let bank = textureSampleLevel(cloudDist,clampLinear,v.clip.xy/f.screen.xy,0);
    if bank.a==1. && bank.x>160. && bank.x+2.*bank.y<d && bank.x<.5*f.air.y { discard; }
  }
  var cover = 1.;
  if d<f.cloudRay.w && f.shadowStyle.w>0. && f.air.w>0. {
    cover = meshSunlight(v.clip.xy,v.p,d);
  }
  return shadeMesh(v,front,cover);
}

// Shared depth inputs for the pencil and see-through passes.
@group(3) @binding(0) var effectDepth: texture_depth_multisampled_2d;
@group(3) @binding(1) var effectNear: texture_2d<f32>;
fn sceneDepth(xy: vec2f) -> f32 {
  let q = clamp(vec2i(xy),vec2i(0),vec2i(f.screen.xy)-1);
  return f.screen.z/max(1e-10,textureLoad(effectDepth,q,0));
}
fn throughCloud(uv: vec2f, d: f32, softness: f32) -> f32 {
  let cloud = depthAt(uv);
  if cloud.a<=.01 { return 1.; }
  let layers = splitLayers(textureSampleLevel(effectNear,clampLinear,uv,0).ba,cloud);
  let covered = smoothstep(vec2f(-softness),vec2f(softness),d-layers.xy);
  return 1.-cloud.a*dot(layers.zw,covered);
}
// Match the projected laser in npcsView.ts. Pad the projected line so
// the caps stay round even when the shot points straight at the eye.
struct Bolt {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) invDepth: vec2f,
  @location(2) @interpolate(flat) halfSpan: f32,
  @location(3) @interpolate(flat) pixel: f32,
}
@vertex fn boltVertex(v: Vertex) -> Bolt {
  let view = transpose(mat3x3f(f.world[0].xyz,f.world[1].xyz,f.world[2].xyz));
  var b = view*((draw.model*v.m3).xyz-f.eye.xyz);
  var a = b-view*(draw.model*v.m2).xyz;
  let nearZ = -f.screen.z;
  if min(a.z,b.z)>=nearZ { return Bolt(vec4f(2,2,2,1),vec2f(0),vec2f(1),0.,0.); }
  if a.z>nearZ { a = mix(b,a,(nearZ-b.z)/(a.z-b.z)); }
  if b.z>nearZ { b = mix(a,b,(nearZ-a.z)/(b.z-a.z)); }
  let invDepth = -1./vec2f(a.z,b.z);
  let start = a.xy*invDepth.x;
  let end = b.xy*invDepth.y;
  let span = length(end-start);
  let along = select(vec2f(0,1),(end-start)/max(span,1e-6),span>1e-6);
  let across = vec2f(along.y,-along.x);
  let depth = max(-b.z,3.5);
  let pixel = depth/f.eye.w;
  let width = max(1.,9.*pixel)/depth;
  let halfSpan = .5*span/width;
  let at = v.pos.xy*vec2f(1,halfSpan+1.);
  let ray = .5*(start+end)+width*(across*at.x+along*at.y);
  let clip = vec4f(ray*(2.*f.eye.w)/f.screen.xy,1,1);
  return Bolt(clip,at,invDepth,halfSpan,pixel/(width*depth));
}
struct BoltPixel {
  @location(0) colour: vec4f,
  @builtin(frag_depth) depth: f32,
}
fn boltSample(v: Bolt) -> BoltPixel {
  let d = length(vec2f(v.at.x,max(abs(v.at.y)-v.halfSpan,0.)));
  if d>=1. { discard; }
  // Restore reversed depth along the segment for both depth tests.
  let t = saturate(.5+.5*v.at.y/max(v.halfSpan,.0001));
  let invZ = mix(v.invDepth.x,v.invDepth.y,mix(step(v.invDepth.x,v.invDepth.y),t,smoothstep(0.,.18,v.halfSpan)));
  if f.options.z==1. && 1./invZ>sceneDepth(v.clip.xy) { discard; }
  let here = length(vec3f((v.clip.xy-.5*f.screen.xy)/f.eye.w,1))/invZ;
  let seen = throughCloud(v.clip.xy/f.screen.xy,here,10.);
  let wake = max(v.halfSpan-v.at.y,0.)*smoothstep(0.,.18,v.halfSpan);
  let heat = 1.-smoothstep(0.,max(.48,2.*v.halfSpan),wake);
  let tip = length(vec2f(v.at.x,v.at.y-v.halfSpan));
  let head = exp(-10.*tip*tip);
  let radius = .023+heat*.087+head*.055;
  let x = d/radius;
  let body = (1.-smoothstep(.55,1.35,x))*smoothstep(0.,.38,heat);
  let filament = .18*radius;
  let variance = filament*filament+.26*v.pixel*v.pixel;
  let core = exp(-d*d/variance)*heat*filament*inverseSqrt(variance);
  let glow = (.38*exp(-13.*d*d)*heat+.78*exp(-4.*tip*tip))*(1.-smoothstep(.68,1.,d));
  let flare = exp(-36.*abs(v.at.y-v.halfSpan)-7.*abs(v.at.x))*(1.-smoothstep(.03,.104,v.pixel));
  let light = vec3f(.95,.003,.014)*(body+glow)+vec3f(2.8,.92,.48)*core
    +vec3f(3.4,.48,.16)*flare*(1.-smoothstep(.07,.1,d)*body);
  return BoltPixel(vec4f(light*draw.fx.x,body)*seen,f.screen.z*invZ);
}

@fragment fn boltColour(v: Bolt) -> BoltPixel { return boltSample(v); }
@fragment fn boltSingle(v: Bolt) -> @location(0) vec4f { return boltSample(v).colour; }

// A marksman's sighting laser, its shot, and the points of light at their ends.
// Match the ribbon in npcsView.ts, which also packs the instance: m3 the start,
// m2 the way (zero for a point), m0.w half the core's width in metres, m1.w its heat.
struct Sight {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) depth: f32,
  @location(2) @interpolate(flat) shape: vec4f,
  @location(3) @interpolate(flat) colour: vec3f,
}
@vertex fn sightVertex(v: Vertex) -> Sight {
  let a = (draw.model*vec4f(v.m3.xyz,1)).xyz;
  let ab = (draw.model*vec4f(v.m2.xyz,0)).xyz;
  let ahead = -f.world[2].xyz;
  let span = length(ab);
  let wide = v.m0.w;
  let heat = v.m1.w;
  if span<1e-4 {
    let c = a+normalize(f.eye.xyz-a)*.07;
    let depth = dot(c-f.eye.xyz,ahead);
    let radius = max(wide,2.2*depth/f.eye.w)*3.;
    let p = c+(f.world[0].xyz*v.pos.x+f.world[1].xyz*v.pos.y)*radius;
    return Sight(f.vp*vec4f(p,1),v.pos.xy*3.,depth,vec4f(0,wide,heat,1),v.tint.rgb);
  }
  let shot = step(1.5,heat);
  let last = smoothstep(.86,.92,heat)*(1.-shot);
  let core = mix(1.1+.5*last,16.,shot);
  let halfWide = core+mix(2.5+2.5*min(heat,1.)+2.*last,4.+1.2*core,shot);
  let t = v.pos.y*.5+.5;
  let mid = a+ab*t;
  // Signed depth keeps the visible part straight when one end is behind the eye.
  let depth = dot(mid-f.eye.xyz,ahead);
  let across = cross(ab/span,a-f.eye.xyz);
  let p = mid+across/max(length(across),1e-6)*(v.pos.x*halfWide*depth/f.eye.w);
  return Sight(f.vp*vec4f(p,1),vec2f(v.pos.x,t*span),depth,vec4f(halfWide,wide,heat,0),v.tint.rgb);
}
@fragment fn sightColour(v: Sight) -> @location(0) vec4f {
  let heat = v.shape.z;
  let shot = step(1.5,heat);
  let charge = min(heat,1.);
  let last = smoothstep(.86,.92,heat)*(1.-shot);
  let time = f.screen.w;
  let slant = length(vec3f((v.clip.xy-.5*f.screen.xy)/f.eye.w,1));
  let clear = sceneDepth(v.clip.xy)-v.depth;
  if clear<=0. { discard; }
  var seen = throughCloud(v.clip.xy/f.screen.xy,v.depth*slant,10.);
  let hot = charge*charge*charge;
  let left = heat-2.;
  let heart = v.colour.r*mix(
    vec3f(.42+1.5*charge+2.2*last,.01+.2*hot+1.5*last,.02+.14*hot+1.1*last),
    vec3f(3.4,1.9+1.2*left,1.5+1.2*left),shot);
  let around = mix(v.colour*(.55+.6*charge+.25*last),v.colour+.5*v.colour.r,shot);
  var hard: f32;
  var soft: f32;
  if v.shape.w>.5 {
    let r = length(v.at);
    let halo = exp(-1.3*r*r);
    let streak = exp(-.6*abs(v.at.x)-14.*abs(v.at.y))*(.8+.2*sin(time*31.));
    hard = 1.-smoothstep(.7,1.05,r);
    soft = saturate(.6*halo+.55*streak)*(1.-smoothstep(2.2,3.,r));
    seen *= smoothstep(0.,.05,clear);
  } else {
    let pixels = v.shape.y*f.eye.w/max(v.depth,.01);
    let core = clamp(pixels,.55,mix(1.1+.5*last,16.,shot));
    let glowWide = mix(2.5+2.5*charge+2.*last,4.+1.2*core,shot);
    let r = abs(v.at.x)*v.shape.x;
    hard = (1.-smoothstep(core-.5,core+.5,r))*mix(min(1.,pixels/.55),1.,.4);
    let past = saturate((r-core)/glowWide);
    let glow = (1.-past)*(1.-past)*(1.-past);
    let swell = .72+.28*sin(v.at.y*1.7-time*5.)*sin(v.at.y*.41+time*1.3);
    let mote = pow(max(0.,sin(v.at.y*9.-time*13.)*sin(v.at.y*3.7+time*4.1)),8.);
    soft = saturate(glow*(mix(.14+.24*charge+.3*last,.6,shot)*swell+.45*mote*(1.-shot)));
    let near = smoothstep(.15,1.6,v.depth);
    hard *= near;
    soft *= near;
  }
  soft *= 1.-hard;
  return vec4f(heart*hard+around*soft,hard+soft)*seen;
}

// Sparks, smoke and trails need no surface lighting or volumetric haze.
// Reject outside the sprite before sampling the scene and both cloud layers.
@fragment fn particleColour(v: Surface) -> @location(0) vec4f {
  var q = v.uv;
  let stretch = v.root.x;
  let dx = dpdx(v.paper.xy);
  let dy = dpdy(v.paper.xy);
  if stretch>1. { q.y = max(abs(q.y)*stretch-(stretch-1.),0.); }
  var r = length(q);
  if r>1. { discard; }
  var n = .5;
  if stretch<=1. { n = textureSampleGrad(mask,repeatLinear,v.paper.xy,dx,dy).r; }
  let age = v.root.y;
  let shape = round(v.root.z);
  if shape==0. { r += (n-.5)*.55; }
  if r>=1. { discard; }
  let uv = v.clip.xy/f.screen.xy;
  let d = distance(v.p,f.eye.xyz);
  let scene = sceneDepth(v.clip.xy)*length(vec3f((v.clip.xy-.5*f.screen.xy)/f.eye.w,1));
  let seen = smoothstep(0.,select(.5,.09,shape==2.),scene-d)*throughCloud(uv,d,10.);
  if shape==1. {
    let tip = saturate(.5+.5*v.uv.y);
    let width = .07+.84*min(tip,(1.-tip)*3.2);
    let edge = 1.-smoothstep(width*.58,width+.16,abs(v.uv.x));
    let cover = edge*smoothstep(0.,.4,tip)*(1.-smoothstep(.86,1.,tip));
    return vec4f(v.colour.rgb*draw.fx.x*(.25+1.35*tip),cover*v.colour.a*seen);
  }
  if shape==2. {
    let ray = abs(v.uv);
    let glint = exp(-32.*ray.y-3.8*ray.x)+.6*exp(-45.*ray.x-6.*ray.y);
    let hot = exp(-80.*r*r);
    let depth = (scene-d)/v.paper.z;
    let spill = exp(-5.*(r*r+depth*depth));
    let falloff = (hot+glint+(.22+.64*spill)*exp(-6.*r*r))*(1.-smoothstep(.65,1.,r));
    return vec4f((v.colour.rgb*falloff+vec3f(1,.89,.62)*hot)*draw.fx.x*v.colour.a*seen,1);
  }
  if shape>=3. {
    let rolls = textureSampleGrad(mask,repeatLinear,v.paper.xy*.54+vec2f(0,.075*age),dx*.54,dy*.54).r;
    let curl = textureSampleGrad(mask,repeatLinear,v.paper.xy*2.35+vec2f(rolls,n)*.17-vec2f(0,.24*age),dx*2.35,dy*2.35).r;
    let fold = .68*(n-.5)+.52*(rolls-.5)+.28*(curl-.5);
    let shell = .735-r+fold*.82;
    let erosion = smoothstep(.28,1.,age);
    let cover = smoothstep(-.045,.035+.3*erosion,shell-.29*erosion);
    let top = dot(v.uv,vec2f(-.35,.8))+.82*fold;
    let shade = .68+.7*smoothstep(-.06,.05,top)+.68*smoothstep(.37,.48,top);
    var paint = v.colour.rgb*shade;
    let rim = smoothstep(.08,.48,top)*(1.-smoothstep(0.,.18,shell));
    paint += vec3f(.13,.079,.04)*rim;
    if shape==3. {
      let heat = .60+.48*shell+.92*fold-.21*v.uv.y-2.6*age;
      paint += vec3f(.096,.014,.002)*smoothstep(-.4,.02,heat);
      paint = mix(paint,vec3f(.38,.033,.008),smoothstep(.02,.14,heat));
      paint = mix(paint,vec3f(1.4,.116,.003),smoothstep(.16,.27,heat));
      paint = mix(paint,vec3f(2.7,.61,.026),smoothstep(.34,.49,heat));
      paint = mix(paint,vec3f(5.8,2.8,.6),smoothstep(.56,.74,heat));
    }
    return vec4f(paint*draw.fx.x,cover*v.colour.a*seen);
  }
  if draw.fx.y>0. {
    let k = (exp(-r*r*3.)+.5*(1.-smoothstep(0.,.35,r)))*(1.-smoothstep(.7,1.,r));
    return vec4f(v.colour.rgb*draw.fx.x*k*v.colour.a*(.75+.5*n)*seen,1);
  }
  let colour = v.colour.rgb*draw.fx.x*(.82+.3*v.uv.y+.25*(n-.5));
  return vec4f(colour,(1.-smoothstep(.2,1.,r))*v.colour.a*seen);
}

@fragment fn effectColour(v: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let kind = i32(draw.flags.x);
  let uv = v.clip.xy/f.screen.xy;
  let d = distance(v.p,f.eye.xyz);
  let z = sceneDepth(v.clip.xy);
  let scene = z*length(vec3f((v.clip.xy-.5*f.screen.xy)/f.eye.w,1));
  let pixel = vec2f(dpdx(v.uv.x),dpdy(v.uv.x));
  if kind==4 {
    let dx = vec2f(dpdx(v.colour.y),pixel.x);
    let dy = vec2f(dpdy(v.colour.y),pixel.y);
    if d>=.9*f.air.y || d>scene { discard; }
    let c = wisp(v,dx,dy,d);
    if c.a<.003 { discard; }
    let transmission = throughCloud(uv,d,30.);
    if transmission<=0. { discard; }
    let ray = normalize(v.p-f.eye.xyz);
    let away = hazeAway(ray);
    let scale = heightScale(ray.y*d,mix(f.height.x,f.height.y,away));
    var air = profile(d,0,i32(f.profile.x),i32(f.profile.y),f.air.x).depth;
    if f.profile.z>=0. && away>0. { air = mix(air,profile(d,32,i32(f.profile.z),i32(f.profile.w),f.haze.w).depth,away); }
    let mist = cloudHazePath(ray,d,away).x+upperHazePath(ray.y,d).x;
    let visibility = exp(-air*scale-mist)*(1.-smoothstep(.55,.9,d/f.air.y))*nearBank(ray,d,vec3f(0)).transmission;
    return vec4f(c.rgb+wispScatter(v.p,ray),c.a*visibility*transmission);
  }
  if kind==5 {
    if v.colour.a==0. || 1./v.clip.w>z { discard; }
    let shape = (1.-v.uv.x*v.uv.x)*smoothstep(0.,.8,v.uv.y);
    return vec4f(v.colour.rgb,v.colour.a*shape*throughCloud(uv,d,.5));
  }
  if kind==6 {
    if 1./v.clip.w>z { discard; }
    let span = max(length(pixel),1e-6);
    let weight = clamp(.5+(v.uv.y-abs(v.uv.x))/span,0.,min(1.,2.*v.uv.y/span));
    return vec4f(v.colour.rgb*select(1.,weight,draw.params.w>0.),1);
  }
  if f.options.z==1. && 1./v.clip.w>z { discard; }
  let base = shadeMesh(v,front,groundSunlight(v.p+f.cloudRay.xyz*2.,select(18,5,fastLighting)));
  let ray = normalize(v.p-f.eye.xyz);
  let view = hazeView(ray);
  let colour = litHaze(base.rgb,ray,d,view,0.,true,smoothstep(.55,.9,d/f.air.y));
  return vec4f(throughAir(colour,nearBank(ray,d,view.fog)),base.a*throughCloud(uv,d,10.));
}
