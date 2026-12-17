@group(1) @binding(0) var hdr: texture_2d<f32>;
@group(1) @binding(1) var depth: texture_depth_multisampled_2d;
fn softLight(b: vec3f, s: vec3f) -> vec3f {
  let d = select(sqrt(b), ((16.*b-12.)*b+4.)*b,b<=vec3f(.25));
  return select(b+(2.*s-1.)*(d-b),b-(1.-2.*s)*b*(1.-b),s<=vec3f(.5));
}
// Same AgX fit and display grade as AgxEffect.
fn grade(colour: vec3f) -> vec3f {
  let inset = mat3x3f(.842479,.042328,.042376,.078434,.878469,.078434,.079224,.079166,.879143);
  let outset = mat3x3f(1.196879,-.052897,-.052972,-.098021,1.151903,-.098043,-.09903,-.098961,1.151074);
  let x = saturate((log2(inset*max(colour*f.tone.x,vec3f(1e-10)))+12.47393)/16.5);
  let x2 = x*x;
  let x4 = x2*x2;
  var v = 15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+.4298*x2+.1191*x-.00232;
  v = pow(max(v,vec3f(0)),vec3f(f.tone.y));
  v = outset*mix(vec3f(dot(v,luma)),v,f.tone.z);
  if f.grade.w > 0 {
    v = (saturate(v)*f.grade.x-.5)*f.grade.y+.5;
    v = saturate(mix(vec3f(dot(v,luma)),v,f.grade.z));
    v = mix(v,softLight(v,f.tint.rgb),f.tint.a);
  }
  let linear = pow(max(v,vec3f(0)),vec3f(2.2));
  return mix(linear,vec3f(dot(linear,luma)),f.tone.w);
}
fn metres(p: vec2i) -> f32 { return f.screen.z/max(textureLoad(depth,p,0),.0000001); }
@group(1) @binding(2) var linear: sampler;
@group(1) @binding(3) var coverage: texture_2d<f32>;
@group(1) @binding(4) var auxiliary: texture_2d<f32>;
@group(1) @binding(5) var search: texture_2d<f32>;
@group(1) @binding(6) var area: texture_2d<f32>;
@group(1) @binding(7) var nearest: sampler;

// The eight sectors and all their weights come from the same kernel as PaintEffect.
fn paint(inputColor: vec4f, uv: vec2f, dist: f32) -> vec3f {
  let texelSize = 1./f.screen.xy;
  var radius = f.post.y*smoothstep(.2,1.,dist/max(1.,f.post.z));
  if radius<.6 { return inputColor.rgb; }
  if f.options.x==0. {
    let stepPx = texelSize*min(.72*radius,1.);
    var sum = vec4f(inputColor.rgb,1);
    for (var i=0;i<4;i++) {
      let axis = select(vec2f(0,stepPx.y),vec2f(stepPx.x,0),i<2);
      let tap = textureSampleLevel(hdr,linear,uv+select(-axis,axis,i%2==0),0).rgb;
      let delta = tap-inputColor.rgb;
      sum += vec4f(tap,1)/(1.+2.*dot(delta,delta));
    }
    return sum.rgb/sum.a;
  }
  let wash = min(1.,f.edgeWash.x*f.pigment.x);
  var protect = 0.;
  if wash>0. && dist>=f.material.w {
    let reach = f.edgeWash.y*f.layers.y*texelSize;
    let dx = vec2f(reach.x,0);
    let dy = vec2f(0,reach.y);
    let gradient = vec2f(textureSampleLevel(coverage,linear,uv+dx,0).a-textureSampleLevel(coverage,linear,uv-dx,0).a,
                         textureSampleLevel(coverage,linear,uv+dy,0).a-textureSampleLevel(coverage,linear,uv-dy,0).a);
    protect = wash*smoothstep(0.,1.,length(gradient));
  }
  // Cached clouds are painted in compose, so these two views alias.
  if f.blur.z==0. && f.folds.z*f.pigment.x>0. && dist>=f.material.w {
    let base = textureSampleLevel(auxiliary,linear,uv,0);
    let cloud = textureSampleLevel(coverage,linear,uv,0);
    let change = length(cloud.rgb-base.rgb)/max(length(cloud.rgb+base.rgb),.0001);
    let mark = smoothstep(.005,.045,change)*smoothstep(.95,1.,base.a);
    protect = max(protect,min(.82,1.75*f.folds.z*f.pigment.x)*mark);
  }
  radius *= 1.-.78*protect;
  if radius<.6 { return inputColor.rgb; }
  let stride = min(radius/3.,1.35);
  var c: vec3f;
  // Each sector needs RGB and the sum of the three second moments.
  var m: array<vec4f,8>;
  if f.blur.z>0. {
    let stepPx = 1.5*stride;
    // SHORT_KERNEL
  } else {
    let stepPx = stride;
    // PAINT_KERNEL
  }
  var acc = vec4f(0);
  for (var k=0;k<8;k++) {
    let mean = m[k].rgb;
    let variance = abs(m[k].a-dot(mean,mean));
    let weight = 1./(1.+min(500.*variance,100.));
    acc += vec4f(mean*weight,weight);
  }
  let painted = acc.rgb/acc.w;
  return painted*painted;
}

// Alpha carries the sharpness of the visible layer through both blur axes.
fn hazeBlur(pixel: vec2f, axis: vec2f) -> vec4f {
  let centre = textureLoad(hdr,vec2i(pixel),0);
  let radius = (1.-centre.a)*f.quality.w*f.blur.x;
  if radius<=.5 { return centre; }
  let taps = min(12.,ceil(radius*.5));
  let step = axis*radius/taps;
  var sum = vec4f(centre.rgb,1);
  for (var i=1.;i<=taps;i+=1.) {
    let a = textureSampleLevel(hdr,linear,(pixel-step*i)/f.screen.xy,0);
    let b = textureSampleLevel(hdr,linear,(pixel+step*i)/f.screen.xy,0);
    let w = exp(-2.5*i*i/(taps*taps))*(1.-smoothstep(vec2f(centre.a),vec2f(centre.a+.1),vec2f(a.a,b.a)));
    sum += vec4f(a.rgb,1)*w.x+vec4f(b.rgb,1)*w.y;
  }
  return vec4f(sum.rgb/sum.w,centre.a);
}
@fragment fn blurX(@builtin(position) p: vec4f) -> @location(0) vec4f { return hazeBlur(p.xy,vec2f(1,0)); }
@fragment fn blurY(@builtin(position) p: vec4f) -> @location(0) vec4f { return vec4f(hazeBlur(p.xy,vec2f(0,1)).rgb,1); }

// BloomEffect's luminance mask, 13-tap reduction and tent reconstruction.
@fragment fn bright(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = textureLoad(hdr,vec2i(p.xy),0);
  return c*smoothstep(6.,8.,dot(c.rgb,luma));
}
fn bloomTap(uv: vec2f) -> vec4f {
  if any(abs(uv-.5)>vec2f(.5)) { return vec4f(0); }
  return textureSampleLevel(hdr,linear,uv,0);
}
@fragment fn reduceBloom(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(hdr));
  let uv = p.xy/ceil(.5*size);
  var c = vec4f(0);
  for (var y=-1;y<=1;y++) { for (var x=-1;x<=1;x++) {
    let step = vec2f(f32(x),f32(y))/size;
    if x!=0 && y!=0 { c += .125*bloomTap(uv+step); }
    c += .05556*bloomTap(uv+step*2.);
  }}
  return c;
}
@fragment fn expandBloom(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(hdr));
  let uv = p.xy/vec2f(textureDimensions(auxiliary));
  var c = vec4f(0);
  for (var y=-1;y<=1;y++) { for (var x=-1;x<=1;x++) {
    let step = vec2f(f32(x),f32(y))/size;
    let weight = f32((2-abs(x))*(2-abs(y)))*.0625;
    c += weight*textureSampleLevel(hdr,linear,uv+step,0);
  }}
  return mix(textureSampleLevel(auxiliary,linear,uv,0),c,.35);
}
@fragment fn toneMap(@builtin(position) p: vec4f) -> @location(0) vec4f {
  var colour = textureLoad(hdr,vec2i(p.xy),0).rgb;
  if f.post.x>0. {
    let glow = textureSampleLevel(auxiliary,linear,p.xy/f.screen.xy,0).rgb*f.post.x;
    colour += glow-min(colour*glow,vec3f(1));
  }
  return vec4f(grade(colour),1);
}
@fragment fn repaint(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let xy = vec2i(p.xy);
  return vec4f(paint(textureLoad(hdr,xy,0),p.xy/f.screen.xy,metres(xy)),1);
}

// SMAA Medium. Use the same lookup images and eight orthogonal search
// steps as the reference composer. Screen Y increases downwards here.
fn difference(c: vec3f, pos: vec2i) -> f32 {
  let q = clamp(pos,vec2i(0),vec2i(f.screen.xy)-1);
  let d = abs(c-textureLoad(hdr,q,0).rgb);
  return max(d.x,max(d.y,d.z));
}
@fragment fn edges(@builtin(position) p: vec4f) -> @location(0) vec2f {
  let xy = vec2i(p.xy);
  let c = textureLoad(hdr,xy,0).rgb;
  let x = vec2i(1,0);
  let y = vec2i(0,-1);
  let delta = vec2f(difference(c,xy-x),difference(c,xy-y));
  if max(delta.x,delta.y)<.1 { return vec2f(0); }
  let a = vec2f(difference(c,xy+x),difference(c,xy+y));
  let b = vec2f(difference(c,xy-x*2),difference(c,xy-y*2));
  let peak = max(delta,max(a,b));
  return step(vec2f(max(.1,.5*max(peak.x,peak.y))),delta);
}
fn searchEdge(p: vec2f, axis: vec2f, across: vec2f, dir: f32) -> f32 {
  let vertical = axis.y!=0.;
  var t = select(-.25,1.25,dir>0.);
  var e = vec2f(0,1);
  for (var i=0;i<8;i++) {
    let uv = (p+axis*t-across*.125)/f.screen.xy;
    let edge = textureSampleLevel(hdr,linear,uv,0).rg;
    e = select(edge,edge.gr,vertical);
    t += dir*2.;
    if e.g<=.8281 || e.r!=0. { break; }
  }
  let uv = (vec2f(32,-32)*e+vec2f(select(.5,33.5,dir>0.),32.5))/vec2f(64,16);
  return t-dir*(3.25-(255./127.)*textureSampleLevel(search,nearest,uv,0).r);
}
fn weights(p: vec2f, axis: vec2f, across: vec2f) -> vec2f {
  let left = searchEdge(p,axis,across,-1.);
  let right = searchEdge(p,axis,across,1.);
  let channel = i32(axis.y!=0.);
  let start = p-across*.25;
  let a = textureSampleLevel(hdr,linear,(start+left*axis)/f.screen.xy,0)[channel];
  let b = textureSampleLevel(hdr,linear,(start+(right+1.)*axis)/f.screen.xy,0)[channel];
  let dist = sqrt(abs(round(vec2f(left,right))));
  let uv = (16.*round(4.*vec2f(a,b))+dist+.5)/vec2f(160,560);
  return textureSampleLevel(area,linear,uv,0).rg;
}
@fragment fn blendWeights(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let e = textureLoad(hdr,vec2i(p.xy),0).rg;
  let x = vec2f(1,0);
  let y = vec2f(0,-1);
  var h = vec2f(0);
  var v = vec2f(0);
  if e.g>0. { h = weights(p.xy,x,y); }
  if e.r>0. { v = weights(p.xy,y,x); }
  return vec4f(h,v);
}
fn smoothEdges(p: vec2f, c: vec3f) -> vec3f {
  let xy = vec2i(p);
  let centre = textureLoad(auxiliary,xy,0);
  let right = textureLoad(auxiliary,min(xy+vec2i(1,0),vec2i(f.screen.xy)-1),0).a;
  let up = textureLoad(auxiliary,max(xy-vec2i(0,1),vec2i(0)),0).g;
  let h = max(right,centre.b)>max(up,centre.r);
  let w = select(vec2f(up,centre.r),vec2f(right,centre.b),h);
  if w.x+w.y<1e-5 { return c; }
  let axis = select(vec2f(0,-1),vec2f(1,0),h);
  let a = textureSampleLevel(hdr,linear,(p+axis*w.x)/f.screen.xy,0).rgb;
  let b = textureSampleLevel(hdr,linear,(p-axis*w.y)/f.screen.xy,0).rgb;
  return mix(c,(a*w.x+b*w.y)/(w.x+w.y),.25*min(1.,f.quality.w));
}
@fragment fn finish(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  var c = textureLoad(hdr,vec2i(pixel.xy),0).rgb;
  if f.wallAO.w>0. {
    let rgb = mix(c,vec3f(dot(c,luma)),f.tone.w);
    return vec4f(pow(rgb,vec3f(1./2.2)),1.);
  }
  if f.options.y>0. { c = smoothEdges(pixel.xy,c); }
  let srgb = select(1.055*pow(c,vec3f(1./2.4))-.055,12.92*c,c<vec3f(.0031308));
  return vec4f(srgb,1);
}
