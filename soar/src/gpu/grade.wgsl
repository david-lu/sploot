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
  let rgb = mix(linear,vec3f(dot(linear,luma)),f.tone.w);
  return select(1.055*pow(rgb,vec3f(1./2.4))-.055,12.92*rgb,rgb<vec3f(.0031308));
}
fn metres(p: vec2i) -> f32 { return f.screen.z/max(textureLoad(depth,p,0),.0000001); }
// Four overlapping quadrants share their centre and axial samples.
// Use albedo and coverage for every filter weight. Choosing the sector
// from lit RGB would let a cast shadow switch to a brighter neighbour.
fn sector(a: vec4f,b: vec4f,c: vec4f,d: vec4f) -> vec4f {
  let mean = (a+b+c+d)*.25;
  let variance = max(0.,(a.a*a.a+b.a*b.a+c.a*c.a+d.a*d.a)*.25-mean.a*mean.a);
  let weight = 1./(1.+min(100.,1500.*variance));
  return vec4f(mean.rgb*weight,weight);
}
fn tapAt(pos: vec2i, hi: vec2i) -> vec4f {
  return textureLoad(hdr,clamp(pos,vec2i(0),hi),0);
}
@fragment fn finish(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  let xy = vec2i(pixel.xy);
  let maxPixel = vec2i(f.screen.xy)-1;
  let dist = metres(xy);
  let centre = textureLoad(hdr,xy,0);
  var c = centre.rgb;
  if f.wallAO.w > 0 {
    let rgb = mix(c,vec3f(dot(c,luma)),f.tone.w);
    return vec4f(pow(rgb,vec3f(1./2.2)),1.);
  }
  let radius = f.post.y*smoothstep(.2,1.,dist/max(f.post.z,1.));
  var sum = c;
  var weight = 1.;
  var bloom = vec3f(0.);
  var ao = 0.;
  var taps: array<vec4f,4>;
  if radius > .5 || f.options.y > 0 || f.post.x > 0 || (dist < 200 && f.post.w > 0) {
    for (var i=0; i<4; i++) {
      let dir = vec2i(i32(i==0)-i32(i==1),i32(i==2)-i32(i==3));
      let p = clamp(xy+dir*max(1,i32(radius+.5)),vec2i(0),maxPixel);
      let tap = textureLoad(hdr,p,0);
      taps[i] = tap;
      let delta = tap.a-centre.a;
      let w = smoothstep(.5,1.,radius)/(1.+delta*delta*150.);
      sum += w*tap.rgb;
      weight += w;
      if f.post.x > 0 {
        bloom += max(vec3f(0),textureLoad(hdr,clamp(xy+dir*6,vec2i(0),maxPixel),0).rgb-6.);
      }
      if dist < 200 && f.post.w > 0 {
        let reach = clamp(i32(f.options.w*f.eye.w/max(dist,1.)*.06),1,12);
        let dz = dist-metres(clamp(xy+dir*reach,vec2i(0),maxPixel));
        ao += smoothstep(.015,.3,dz)*(1.-smoothstep(.3,2.,dz));
      }
    }
  }
  var painted = sum/weight;
  if radius > .5 && f.options.x > 0 {
    let offset = max(1,i32(radius+.5));
    let dx = vec2i(offset,0);
    let dy = vec2i(0,offset);
    let quadrants = sector(centre,taps[0],taps[2],tapAt(xy+dx+dy,maxPixel))
      + sector(centre,taps[0],taps[3],tapAt(xy+dx-dy,maxPixel))
      + sector(centre,taps[1],taps[2],tapAt(xy-dx+dy,maxPixel))
      + sector(centre,taps[1],taps[3],tapAt(xy-dx-dy,maxPixel));
    painted = mix(c,quadrants.rgb/quadrants.w,smoothstep(.5,1.,radius));
  }
  if f.options.y > 0 {
    let gx = abs(taps[0].a-taps[1].a);
    let gy = abs(taps[2].a-taps[3].a);
    let edge = smoothstep(.08,.55,gx+gy);
    let along = select(taps[0]+taps[1],taps[2]+taps[3],gx>gy);
    painted = mix(painted,along.rgb*.5,.15*edge);
  }
  c = painted*(1.-saturate(.09*ao*f.post.w)) + bloom*f.post.x*.25;
  return vec4f(grade(c),1);
}
