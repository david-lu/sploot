@group(3) @binding(1) var atmosphere: texture_3d<f32>;
fn aerial(pixel: vec2f, metres: f32, colour: vec3f) -> vec3f {
  let slice = log2(1. + metres / stepBias) / logRange() * f32(slices-1);
  let air = textureSampleLevel(atmosphere, clampLinear, vec3f(pixel / f.screen.xy, (slice+.5)/f32(slices)), 0);
  let ray = rayAt(pixel);
  let away = smoothstep(-1.,1.,-side(ray));
  let weight = mix(f.haze.x,f.haze.y,away);
  let hold = .55*min(weight,1.);
  let through = pow(max(.00001,air.a),1.-hold);
  let source = air.rgb/max(.00001,1.-air.a);
  let value = dot(colour,luma);
  let light = dot(source,luma);
  let extra = 1.-pow(max(.00001,air.a),hold+.6*weight);
  // Bound the lift by the remaining gap to the air. This is monotone
  // even when the painter selects a very bright sky over dark paint.
  let lift = min(extra*max(0.,light-value),f.hazeBelow.w*f.hazeFill.w);
  let excess = max(value-light,0.)*f.hazeBeam.w;
  let visible = through/(1.+f.haze.z*(1.-through)*excess);
  let haze = mix(source,colour+lift,visible);
  if metres < .55*f.air.y { return haze; }
  return mix(haze,skyLight(ray),smoothstep(.55,.9,metres/f.air.y));
}

fn palette(light: f32, away: f32) -> vec3f {
  let x = saturate(light) * 3.;
  let i = min(i32(x), 2);
  let lo = mix(f.ramp[i].rgb, f.away[i].rgb, away);
  let hi = mix(f.ramp[i+1].rgb, f.away[i+1].rgb, away);
  let halfWidth = clamp(.12 + f.pigment.w * .34, .08, .5);
  let t = x - f32(i);
  return mix(lo, hi, mix(t, smoothstep(.5-halfWidth,.5+halfWidth,t), saturate(f.pigment.z)));
}
@fragment fn sky(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let d = rayAt(pixel.xy);
  var c = skyLight(d);
  if d.y < -.0001 && f.sea.w > 0 {
    let top = f.sea.x + f.sea.y;
    let start = max(0., (top-f.eye.y)/d.y);
    let step = (f.sea.x-f.eye.y)/d.y - start;
    if start < f.air.y && step > 0 {
      var dist = start;
      var last = start;
      for (var i=0; i<i32(f.quality.y); i++) {
        let p = f.eye.xyz + d*dist;
        if p.y < seaHeight(p.xz) { break; }
        last = dist;
        dist += step / f.quality.y;
      }
      for (var i=0; i<3; i++) {
        let m = .5*(last+dist);
        let p = f.eye.xyz + d*m;
        if p.y < seaHeight(p.xz) { dist = m; } else { last = m; }
      }
      let p = f.eye.xyz + d*dist;
      let dx = vec2f(28,0);
      let n = normalize(vec3f(seaHeight(p.xz-dx)-seaHeight(p.xz+dx),56,seaHeight(p.xz-dx.yx)-seaHeight(p.xz+dx.yx)));
      let paint = palette(.45 + .5*dot(n,f.sun.xyz), smoothstep(-.6,.6,-side(d))*f.cloud.w);
      c = aerial(pixel.xy,dist,paint);
    }
  }
  let r = length(d-f.sun.xyz) / max(f.sky.y,.0001);
  let edge = max(r-1.,0.);
  let halo = .30*exp2(-2.8*edge) + .07*exp2(-.7*edge);
  let tint = mix(f.glow.rgb, f.disc.rgb, .35) + .8*dot(c,luma);
  c += tint * (halo * f.sky.z * f.amounts.w);
  if d.y > 0 { c = mix(c, f.disc.rgb, (1.-smoothstep(.64,1.36,r*r))*f.amounts.w); }
  return vec4f(c,1);
}

struct Ball { centre: vec4f, radii: vec4f, form: vec4f, extent: vec4f }
@group(1) @binding(0) var<storage, read> balls: array<Ball>;
struct PuffVertex {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) form: vec3f,
  @location(3) facing: f32,
}
fn nearby(metres: f32) -> f32 {
  return 1.-smoothstep(f.transition.x, max(f.transition.y, f.transition.x+.01), metres);
}
fn surface(b: Ball, dir: vec3f, scale: vec3f, r: f32) -> vec3f {
  let offset = dir*b.radii.xyz;
  let uv = (b.centre.xyz+offset)/max(36.,r*1.5)+b.centre.w;
  let roll = scale.y*(textureSampleLevel(detail,repeatLinear,uv,0).r-.55)
           + scale.z*(textureSampleLevel(detail,repeatLinear,uv*2.7,0).r-.55);
  return b.centre.xyz + offset * (scale.x+roll);
}
@vertex fn cloudVertex(@location(0) dir: vec3f, @location(1) a: vec4f, @location(2) e: vec4f, @location(3) id: u32) -> PuffVertex {
  let b = balls[id];
  let r = max(max(b.radii.x,b.radii.y), b.radii.z);
  let dist = distance(b.centre.xyz,f.eye.xyz);
  let px = r*f.eye.w/max(dist,1.);
  let lod = r*f.eye.w/max(dist-r,30.);
  let quality = mix(f.cloud.x,1.,nearby(dist-r));
  let rim = f.awayBounce.w*(1.+.45*b.radii.w*smoothstep(85.,140.,lod));
  let scale = smoothstep(2.5,6.,px*quality)*vec3f(1.08,.34*rim*smoothstep(3.,8.,px),.19*rim*smoothstep(8.,22.,px));
  var p = surface(b,dir,scale,r);
  if a.w > 0 && lod*quality < 1.65*a.w {
    let mid = .5*(surface(b,a.xyz,scale,r)+surface(b,e.xyz,scale,r));
    p = mix(mid,p,smoothstep(a.w,1.65*a.w,lod*quality));
  }
  let n = normalize(dir/b.radii.xyz);
  let facing = dot(dir,normalize((f.eye.xyz-p)/b.radii.xyz));
  return PuffVertex(f.vp*vec4f(p,1),p,n,(p-b.form.xyz)/max(b.extent.xyz,vec3f(1)),facing);
}

// The fast march takes the even probes. Near the transition only the
// missing odd probes are needed to blend to full lighting.
fn transmission(p: vec3f, high: f32) -> f32 {
  var even = 0.;
  var odd = 0.;
  let width = .4+.6*f.cloudLight.x;
  for (var i=0; i<6; i+=2) {
    let offset = f.sun.xyz*(36.*exp2(f32(i)));
    even += saturate((puff(p+offset)-.5)/width+.5)*(1.+.18*f32(i));
    if high > 0 {
      odd += saturate((puff(p+2.*offset)-.5)/width+.5)*(1.18+.18*f32(i));
    }
  }
  return exp(-1.45*mix(2.*even,even+odd,high)*pow(max(.1,f.air.z),.9));
}
fn band(first: i32, count: i32, x: f32, fallback: vec3f, brush: f32) -> vec3f {
  if count < 2 { return fallback; }
  var j = first;
  while j < first+count-2 && x > f.bands[j+1].w { j++; }
  let a = f.bands[j];
  let b = f.bands[j+1];
  let style = f.styles[j];
  let t = saturate((x-a.w)/max(.00001,b.w-a.w));
  let edge = 4.*t*(1.-t);
  let u = saturate(t+.8*style.y*t*(1.-t)+edge*brush*style.z);
  let width = max(.005,.5*style.x);
  let core = smoothstep(.5-width,.5+width,u);
  let weight = mix(core,u,saturate(style.x*style.x+.24*style.y*(1.-style.x)));
  return mix(a.rgb,b.rgb,weight);
}
fn cloudPaint(v: PuffVertex, n: vec3f, ray: vec3f, high: f32, brush: f32) -> vec3f {
  let p = v.p;
  let away = smoothstep(0.,1.,-dot(ray.xz,f.sun.xz));
  let share = away*f.cloud.w;
  let deep = mix(f.ramp[0].rgb,f.away[0].rgb,share);
  let shade = mix(f.ramp[1].rgb,f.away[1].rgb,share);
  let mid = mix(f.ramp[2].rgb,f.away[2].rgb,share);
  let crest = mix(f.ramp[3].rgb,f.away[3].rgb,share);
  let diffuse = dot(n,f.sun.xyz);
  let direct = transmission(p,high);
  let vis = castLight(p);
  let beam = direct*vis;
  let cover = smoothstep(.05,.62,puff(p+vec3f(0,30,0)));
  let occ = f.cloudLight.y*puff(p+45.*n)*.4;
  let basin = 1.-smoothstep(f.sea.x+.16*f.sea.y,f.sea.x+.72*f.sea.y,p.y);
  let exposed = saturate(.58+.4*n.y-1.4*occ-.81*cover);
  let border = pow(1.-saturate(dot(n,-ray)),2.);
  let open = 1.-smoothstep(.02,.54,occ+.18*cover);
  let dark = saturate(.15+.52*exposed+.18*diffuse+.08*border+.10*open);
  var level = .1*dark+.25*smoothstep(.24,.56,dark)+.39*smoothstep(.20,.49,dark)+.26*smoothstep(.49,.73,dark);
  if f.pigment.z >= .5 {
    let bands = max(1.,f.pigment.z-1.);
    let x = level*bands;
    level = select(.5,(floor(x)+smoothstep(.42,.58,fract(x)))/bands,f.pigment.z>1.);
  }
  var light = -.15+.19*n.y+.71*diffuse+.61*(beam-.45)-.94*occ-(.28+.76*max(f.sun.y,0.))*cover;
  light -= basin*(.28-.14*exposed)+.35*(1.-pow(max(.1,f.air.z),-.9));
  light = mix(.5*light-.02,light,f.cloudLight.w);
  let softness = f.pigment.w;
  let feather = .008+.015*f.bounce.w+.04*softness+.07*f.softness.z*share;
  let edge = 1.-smoothstep(.04,.22,abs(light-.055));
  let warm = light+brush*edge;
  let penumbra = .22*softness;
  var sun = mix(smoothstep(-.32-penumbra,.45+penumbra,warm),smoothstep(.055-feather,.055+feather,warm),.82);
  sun = mix(sun,smoothstep(-.08-feather,.84+feather,warm),away*f.softness.x);
  let face = smoothstep(.28-feather,.33+feather,light);
  let spread = .24*mix(f.softness.y,1.,f.softness.z*share)+.55*feather;
  let peak = smoothstep(.63-spread,.67+spread,light);
  let highlight = .02*face+.62*peak+.32*pow(smoothstep(.37,.96,light),2.);
  var shadow = mix(deep*mix(.82,1.,softness),shade,level);
  shadow = mix(shadow,mid,.13*smoothstep(.66,1.,exposed));
  let cool = mix(mix(sqrt(mid),sqrt(shade),.60-.38*face),sqrt(deep),.19*(1.-face));
  let lit = mix(cool,sqrt(crest),highlight);
  let ground = sqrt(shadow);
  var ink = mix(ground,max(ground,lit),sun);
  let value = light-.26*away*f.softness.x;
  let point = mix(.32*level,clamp(.49+.60*(value-.055),.32,1.),smoothstep(-.24,.02,value));
  let main = band(0,i32(f.counts.x),point,ink*ink,brush);
  let other = band(16,i32(f.counts.z),point,ink*ink,brush);
  ink = sqrt(mix(main,other,share));
  let incoming = open*(.06+.36*smoothstep(-.16,.82,-n.y));
  let under = band(8,i32(f.counts.y),incoming/.44,f.bounce.rgb,brush);
  let opposite = band(24,i32(f.counts.w),incoming/.44,f.awayBounce.rgb,brush);
  let bounce = sqrt(mix(under,opposite,share))*min(.65,incoming*f.cloudLight.z);
  ink += min(bounce,max(vec3f(0),sqrt(crest)-ink));
  ink += max(vec3f(0),sqrt(f.anti.rgb)-ink)*f.softness.w*share*open*exposed*.55;
  let sheen = pow(saturate(dot(reflect(f.sun.xyz,n),ray)),6.)*f.transition.z;
  let rim = smoothstep(.32,.88,border)*smoothstep(.22,.78,beam)*smoothstep(-.34,.45,diffuse);
  return mix(ink*ink,max(ink*ink,crest),saturate(.56*rim+sheen*beam*sun));
}
@fragment fn cloudColour(v: PuffVertex) -> @location(0) vec4f {
  let p = v.p;
  let ray = normalize(p-f.eye.xyz);
  let dist = distance(f.eye.xyz,p);
  let alpha = smoothstep(22.,112.,dist)*smoothstep(.0,.28,v.facing);
  let pixel = max(.0001,fwidth(v.facing));
  if alpha < .04 { discard; }
  let high = max(f.cloud.y,nearby(dist));
  let ns = normalize(v.normal);
  var n = ns;
  if f.transition.w > 0 {
    let dx = vec3f(18,0,0);
    let slope = vec3f(puff(p-dx)-puff(p+dx),puff(p-dx.yxz)-puff(p+dx.yxz),puff(p-dx.zyx)-puff(p+dx.zyx));
    let size = length(slope);
    n = mix(ns, slope/max(.001,size), f.transition.w*smoothstep(.03,.12,size));
  }
  n = normalize(n + .28*normalize(v.form) + .21*ns);
  let paint = max(f.cloud.z,nearby(dist))*f.pigment.x;
  let brush = textureSampleLevel(detail,repeatLinear,p/(max(.01,f.pigment.y)*vec3f(64,25,48)),0).r;
  let colour = cloudPaint(v,n,ray,high,(brush-.5)*.10*paint);
  let width = f.outline.x*f.quality.w*mix(1.,400./max(400.,dist),f.outline.w);
  let line = 1.-smoothstep(0.,.5+width,abs(v.facing)/pixel);
  let ink = select(0.,line*f.outline.y*mix(1.,brush,f.outline.z),width>0.);
  return vec4f(aerial(v.clip.xy,dist,colour*(1.-ink)),alpha);
}
