// The bindings for a material are common to the shadow and forward pipelines.
struct Draw {
  model: mat4x4f,
  bindPose: mat4x4f,
  base: vec4f,
  flags: vec4f,  // kind, alpha test, shadow cascade, unlit
  fx: vec4f,
  params: vec4f,
  uv0: vec4f,
  uv1: vec4f,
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
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) colour: vec4f,
  @location(4) @interpolate(flat) fade: vec3f,
  @location(5) uv1: vec2f,
  @location(6) volume: vec3f,
  @location(7) @interpolate(flat) extent: vec3f,
  @location(8) face: vec3f,
}
fn transform(v: Vertex) -> mat4x4f {
  if draw.flags.x == 1 {
    let id = vec4u(v.a);
    let skin = bones[id.x]*v.b.x + bones[id.y]*v.b.y + bones[id.z]*v.b.z + bones[id.w]*v.b.w;
    return draw.model*skin*draw.bindPose;
  }
  if draw.flags.x >= 2 && draw.flags.x != 7 { return draw.model; }
  return draw.model*mat4x4f(v.m0,v.m1,v.m2,v.m3);
}

@vertex fn depthVertex(v: Vertex) -> @builtin(position) vec4f {
  let clip = f.shadow[u32(draw.flags.z)]*transform(v)*vec4f(v.pos,1);
  return vec4f(clip.xy,(clip.z+clip.w)*.5,clip.w);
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
  var colour = draw.base*v.tint*v.colour;
  let uv = vec3f(v.uv,1);
  var tex = vec2f(dot(draw.uv0.xyz,uv),dot(draw.uv1.xyz,uv));
  var fade = vec3f(1,0,0);
  switch kind {
    case 2: { // garden

      let root = v.m0;
      let bloom = v.m1;
      let place = (draw.model*vec4f(root.xyz,1)).xyz;
      let reach = 1.-smoothstep(16.,f.quality.x,distance(place,f.eye.xyz));
      let scale = clamp(sqrt(draw.params.x*draw.params.z)/20.,.6,2.4)*reach;
      let angle = bloom.x;
      let turn = mat2x2f(cos(angle),sin(angle),-sin(angle),cos(angle));
      let wave = dot(place.xz,vec2f(1.1,.64))-f.screen.w*2.4;
      let wind = vec2f(.82,.57)*(.22+.19*sin(wave));
      let h = v.pos.y*root.w;
      let xz = turn*v.pos.xz*bloom.z*(.42+.58*root.w)+wind*h*(.32+.56*h);
      let plant = vec3f(xz.x,h,xz.y);
      p = place + (draw.model*vec4f(plant*scale/draw.params.xyz,0)).xyz;
      normal = normalize(plant+vec3f(0,.25,0)+.35*v.normal);
      colour = vec4f(mix(vec3f(.044,.10,.024),vec3f(.24,.38,.09),saturate(h)),1);
      if v.a.x > 2.5 { colour = vec4f(.82,.77,.72,1); }
      if v.a.x == 4 { colour = vec4f(.37,.18,.73,1); }
      if v.a.x > 4.5 { colour = vec4f(.55,.29,.03,1); }
    }
    case 3: { // sparks and ribbons
      let origin = v.m0.xyz;
      let size = v.m0.w;
      let axis = v.m1.xyz;
      p = origin + (f.world*vec4f(v.pos.xy*size,0,0)).xyz;
      if length(axis) > .0001 {
        let across = normalize(cross(axis,origin-f.eye.xyz));
        p = origin+axis*(v.pos.y-1.)*.5+across*v.pos.x*size;
      }
      tex = v.pos.xy;
      colour = v.tint;
    }
    case 4: { // updraft filaments
      let strand = f32(v.instance/2u);
      let across = .5*f32((v.instance%2u)+(v.index%2u))-.5;
      let seed = strand+v.data.w;
      let offset = .70*(fract(.37*seed*seed*seed)-.5);
      let breadth = mix(.95,1.75,fract(.43*seed*seed));
      let phase = v.a.y + (strand+offset+breadth*.4*across)*.523599;
      let radial = v.normal*cos(phase)+cross(v.b.xyz,v.normal)*sin(phase);
      p = v.pos+v.data.x*radial;
      normal = normalize(radial);
      tex = vec2f(across*.4,strand);
      let speed = (v.a.x-draw.fx.x*vec2f(.415,.78))*v.data.z + v.data.w;
      colour = vec4f(speed,seed,v.a.z*v.data.y);
    }
    case 5: { // rain
      let fall = vec3f(2.1,-8.-4.*v.data.w,1.45);
      let offset = fract(v.data.xyz+(fall*draw.fx.w-f.eye.xyz)/36.+.5)*36.-18.;
      p = f.eye.xyz+offset + (fall-draw.fx.xyz)*v.pos.y*.025 + f.world[0].xyz*v.pos.x*.008;
      colour = vec4f(f.fill.rgb,.15);
    }
    case 6: { // speed streaks
      let axis = draw.fx.xyz;
      let side = normalize(cross(axis,v.m0.xyz-f.eye.xyz));
      p = v.m0.xyz-axis*(draw.fx.w*v.m1.x*(1.-v.pos.y))+side*v.pos.x*draw.params.x*v.m1.y;
      colour = vec4f(vec3f(draw.params.y),v.pos.y);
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
      if v.data.x < 1. {
        let c = f.vp*vec4f(v.data.yzw,1);
        fade = vec3f(v.data.x,round(c.xy/max(.001,abs(c.w))*vec2f(.5,-.5)*f.screen.xy));
      }
    }
  }
  var clip = f.vp*vec4f(p,1);
  if kind == 7 { // city pencil lines
    let end = (m*vec4f(v.a.xyz,1)).xyz;
    let b = f.vp*vec4f(end,1);
    let tangent = normalize((b.xy*clip.w-clip.xy*b.w)*f.screen.xy);
    p = mix(p,end,v.uv.x);
    clip = mix(clip,b,v.uv.x);
    let width = draw.fx.x*f.quality.w*v.uv.y;
    clip = vec4f(clip.xy+vec2f(-tangent.y,tangent.x)*width*clip.w/f.screen.xy,clip.z*1.001,clip.w);
    colour = vec4f(draw.base.rgb,draw.base.a*(1.-smoothstep(draw.fx.y*.66,draw.fx.y,distance(p,f.eye.xyz))));
  }
  // On walls the pose slot holds the model-to-shelter transform.
  var volume = vec3f(0);
  var extent = vec3f(0);
  var face = vec3f(0);
  if draw.uv1.w > 0 {
    let t = draw.bindPose;
    volume = (t*vec4f(v.pos,1)).xyz;
    let scale = vec3f(length(t[0].xyz),length(t[1].xyz),length(t[2].xyz));
    extent = sqrt(scales)/max(vec3f(.00001),scale);
    face = normalize((t*vec4f(v.normal,0)).xyz);
  }
  return Surface(clip,p,normal,tex,colour,fade,v.a.xy,volume,extent,face);
}
fn stroke(x: f32, width: f32, pixel: f32) -> f32 {
  let edge = smoothstep(max(0.,.25*width-.5*pixel),width+.5*pixel,abs(x));
  return (1.-edge)*min(1.,2.*width/pixel);
}
fn wisp(v: Surface, pixel: f32, front: bool, d: f32) -> vec4f {
  let fade = smoothstep(2.,20.,d)*(1.-smoothstep(draw.fx.y*.65,draw.fx.y,d));
  let near = 1.-smoothstep(300.,600.,d);
  let seed = fract(.318+v.uv.y*.618034);
  let travel = v.colour.x*(.8+.4*seed)+seed;
  let phase = fract(travel)/mix(.50,.98,fract((floor(travel)+v.colour.z)*.7548777));
  let pulse = smoothstep(0.,.52,phase)*(1.-smoothstep(.7,1.,phase));
  let glint = pow(.5+.5*cos(6.2831853*(1.45*v.colour.y+v.uv.y*.36)),4.);
  let width = mix(.045,.145,pulse);
  let mist = stroke(v.uv.x,width,pixel);
  let core = stroke(v.uv.x,mix(.12,.24,near)*width+.005+min(.028,.46*pixel),pixel);
  var a = (mix(.20,.32,near)*mist+.95*core)*pulse*(1.+.16*glint);
  if !front { a *= mix(.06,1.,near); }
  a *= 1.-.62*smoothstep(320.,1400.,d);
  a = min(1.,a)*v.colour.a*mix(draw.fx.z,1.,near)*fade;
  let light = .5+.5*dot(normalize(v.normal),f.sun.xyz);
  let rgb = mix(f.ramp[1].rgb,f.ramp[2].rgb,.14+.25*light+.32*core+.22*pulse);
  return vec4f(rgb*1.4142*(.92+.32*glint)*(1.+near*core),a);
}
// Green, blue and alpha store the nearest perpendicular planes in sixteenths of a cell.
fn wallJoint(v: Surface, metres: f32) -> vec3f {
  if f.wallAO.x < 1 || metres >= 65. || f.wallAO.y == 0 { return vec3f(1); }
  let size = vec3f(textureDimensions(shelter));
  let p = v.volume*size;
  let face = sign(v.face)*step(vec3f(.99),abs(v.face));
  let cell = floor(p+.51*face);
  let planes = textureLoad(shelter,vec3i(cell),0).gba*255.;
  let offset = abs((planes-128.)/16.+cell+.5-p);
  let dist = select(offset*v.extent/size,vec3f(100),(planes<vec3f(.5)) | (abs(face)>vec3f(.5)));
  let d = min(dist.x,min(dist.y,dist.z))/max(.05,f.wallAO.z);
  let strength = f.wallAO.y*(1.-smoothstep(18.,65.,metres));
  var wide = 1.-smoothstep(0.,1.,sqrt(d));
  var dye = vec3f(1.);
  if f.wallAO.x > 1 {
    let noise = textureSampleLevel(detail,repeatLinear,v.p/max(f.wash.x,.22),0).r-.5;
    wide = saturate(wide+noise*wide*(1.-wide)*f.dye.w);
    dye = f.dye.rgb;
  }
  return 1./(1.+strength*dye*(.67*wide+.22*exp(-d/.052)));
}

override translucent: bool = false;
@fragment fn meshColour(v: Surface, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let kind = i32(draw.flags.x);
  var base = v.colour*textureSample(albedo,filtering,v.uv);
  if draw.uv0.w > 0 {
    let facade = textureSample(mask,clampLinear,v.uv1).rgb;
    let stroke = (facade.r*255.-128.)/126.;
    let pigment = max(vec3f(.22),1.+vec3f(1.15,.77,.38)*stroke*f.wall.x);
    base = vec4f(base.rgb*pigment,base.a*mix(facade.g,facade.b,f.wall.x));
  }
  let d = distance(v.p,f.eye.xyz);
  var joint = vec3f(1.);
  var surfaceNormal = v.normal;
  if draw.uv1.w > 0 {
    joint = wallJoint(v,d);
    if draw.fx.x > 0 {
      let uvx = dpdx(v.uv);
      let uvy = dpdy(v.uv);
      let dx = cross(dpdy(v.p),v.normal);
      let dy = cross(v.normal,dpdx(v.p));
      let tangent = dx*uvx.x+dy*uvy.x;
      let binormal = dx*uvx.y+dy*uvy.y;
      let size = sqrt(max(.00000001,max(dot(tangent,tangent),dot(binormal,binormal))));
      let relief = textureSample(bump,filtering,v.uv).xy*2.-1.;
      let weight = draw.fx.x*(1.-smoothstep(20.,145.,d));
      surfaceNormal += (tangent*relief.x+binormal*relief.y)*(weight/size);
    }
    let roof = textureSampleLevel(garden,clampLinear,v.volume.xz,clamp(log2(max(1.,d*.006)),0.,5.));
    let height = roof.g/max(.0001,roof.a);
    let bed = roof.r*(1.-smoothstep(.02,.12,abs(height-v.volume.y)));
    let moss = f.wall.z*bed*smoothstep(.52,.68,v.volume.y);
    let shade = textureSampleLevel(shelter,clampLinear,v.volume,0).r;
    let grain = textureSampleLevel(detail,repeatLinear,v.p/max(.5,f.wash.y*16.),0).rg-.5;
    let tint = vec3f(.22,.22,.24)+vec3f(.10,.08,.06)*grain.x;
    let grey = dot(base.rgb,luma);
    var paint = mix(vec3f(grey),base.rgb,f.wall.y);
    let wash = saturate(f.wash.z*f.wall.x)*smoothstep(12.,175.,d);
    paint = mix(paint,tint*v.colour.rgb,wash*.35);
    paint *= 1.-.58*shade;
    let tuft = textureSampleLevel(detail,repeatLinear,v.p*.78,0).r;
    let green = mix(vec3f(.023,.06,.015),vec3f(.115,.248,.063),saturate(tuft+grain.x+grain.y));
    paint = mix(paint,green,smoothstep(.0,.55,moss));
    base = vec4f(paint*joint,base.a);
  }
  let pixel = max(.0001,fwidth(v.uv.x));
  if kind == 4 { base = wisp(v,select(pixel,pixel*.5,f.options.z>1),front,d); }
  if base.a < max(.001, draw.flags.y) { discard; }
  if v.fade.x < 1. {
    let t = fract(52.9829189*fract(dot(v.clip.xy-v.fade.yz,vec2f(.06711056,.00583715))));
    if select((t < -v.fade.x),(t >= v.fade.x),v.fade.x >= 0) { discard; }
  }
  if f.wallAO.w > 0 { return vec4f(joint,1); }
  if kind == 3 { base.a *= 1.-smoothstep(.4,1.,length(v.uv)); }
  var colour = base.rgb;
  if draw.flags.w == 0 {
    let n = select(-surfaceNormal,surfaceNormal,front);
    let normal = normalize(n);
    let sky = mix(f.below.rgb,f.fill.rgb,.5+.5*normal.y);
    let vis = castLight(v.p+normal*.045)*sunlight(v.p,5);
    let diffuse = saturate(dot(normal,f.sun.xyz));
    let halfDir = normalize(f.sun.xyz+normalize(f.eye.xyz-v.p));
    let specular = pow(saturate(dot(normal,halfDir)),24.)*.035*diffuse;
    let distanceShare = smoothstep(0.,max(1.,f.shade.y),d);
    let local = mix(1.-min(.7,f.shade.x)*.42,1.,distanceShare);
    let shine = f.surface.z*mix(1.,f.wall.w,draw.uv1.w)*(1.+f.surface.w);
    var ambient = base.rgb*sky*local;
    var direct = (base.rgb*diffuse+specular*shine)*f.beam.rgb;
    if draw.uv1.w > 0 {
      let ray = normalize(v.p-f.eye.xyz);
      let away = smoothstep(0.,1.,-dot(ray.xz,f.sun.xz))*f.cloud.w;
      let tint = mix(f.ramp[1].rgb,f.away[1].rgb,away);
      let fill = tint*(dot(ambient,luma)/max(dot(tint,luma),.00001));
      let cloudFill = mix(ambient,fill,distanceShare*.82);
      ambient = cloudFill*(1.+f.surface.x*.36+distanceShare*f.shade.z*.4);
      let gray = dot(direct,luma);
      direct = mix(direct,vec3f(gray),distanceShare*.55)*(1.+distanceShare*f.surface.y);
    }
    colour = (ambient+direct*vis)*.318309886;
  }
  if kind != 6 && kind != 3 { colour = aerial(v.clip.xy,d,colour); }
  // Store a guide for paint and edge filtering in unused opaque alpha.
  // The translucent pass still needs opacity for blending.
  let guide = min(.88,sqrt(max(.0,dot(base.rgb,luma))));
  return vec4f(colour,select(guide,base.a,translucent));
}
