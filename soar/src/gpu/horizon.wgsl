@group(1) @binding(0) var facades: texture_2d_array<f32>;
@group(1) @binding(1) var plaster: texture_2d<f32>;

fn tile(p: vec2f) -> vec2f {
  return p-40000.*round((p-f.eye.xz)/40000.);
}
fn riseAt(p: vec2f) -> f32 {
  let d = length(p-f.eye.xz);
  return select(smoothstep(2300.,4150.,d),0.,d>19700.);
}
fn projectRidge(p: vec3f) -> vec4f {
  let clip = f.vp*vec4f(p,1);
  return vec4f(clip.xy,0,clip.w);
}
struct Ridge {
  @location(0) data: vec4f,
  @builtin(frag_depth) depth: f32,
}
fn ridgeAt(ray: vec3f, dist: f32, light: f32, value: f32) -> Ridge {
  if f.eye.y+ray.y*dist/length(ray)<-65. || dist>=17500. { discard; }
  return Ridge(vec4f(dist,light,value,1),dist/17500.);
}

struct Bank {
  @builtin(position) clip: vec4f,
  @location(0) ray: vec3f,
  @location(1) @interpolate(flat) form: vec2f,
  @location(2) @interpolate(flat) eye: vec3f,
  @location(3) @interpolate(flat) radius: vec3f,
}
@vertex fn bankVertex(@location(0) pos: vec3f, @location(1) centre: vec3f,
                      @location(2) extent: vec3f, @location(3) form: vec2f) -> Bank {
  var v: Bank;
  let xz = tile(centre.xz);
  let rise = riseAt(xz);
  if rise==0. { v.clip = vec4f(2,0,0,1); return v; }
  let c = vec3f(xz.x,mix(f.sea.x,centre.y,rise),xz.y);
  v.radius = extent*vec3f(1,rise,1);
  v.eye = (f.eye.xyz-c)/v.radius;
  let n = normalize(v.eye);
  let side = normalize(vec3f(n.z,0,-n.x));
  let plane = pos.x*side+pos.y*cross(n,side);
  let world = c+v.radius*plane*1.12*inverseSqrt(1.-1./dot(v.eye,v.eye));
  v.form = vec2f(mix(f.sea.x,form.x,rise),form.y*rise);
  v.ray = world-f.eye.xyz;
  v.clip = projectRidge(world);
  return v;
}
@fragment fn bankColour(v: Bank) -> Ridge {
  let dir = normalize(v.ray/v.radius);
  let nearest = v.eye-dir*dot(dir,v.eye);
  let tangent = f.eye.xyz+(nearest-v.eye)*v.radius;
  let swell = textureSampleLevel(detail,repeatLinear,tangent/510.,0).r-.5;
  let chord = 1.-dot(nearest,nearest)+.34*swell;
  if chord<=0. { discard; }
  let hit = nearest-dir*sqrt(chord);
  let n = normalize(hit/v.radius);
  let dist = length((hit-v.eye)*v.radius);
  let h = (f.eye.y+v.ray.y*dist/length(v.ray)-v.form.x)/v.form.y;
  let light = .56*dot(n,f.sun.xyz)+.18*n.y+.54*h-.40-.23*f.sun.y;
  return ridgeAt(v.ray,dist,light,1.);
}

struct Tower {
  @builtin(position) clip: vec4f,
  @location(0) ray: vec3f,
  @location(1) uv: vec3f,
  @location(2) @interpolate(flat) normal: vec3f,
  @location(3) @interpolate(flat) side: u32,
  @location(4) paint: vec3f,
  @location(5) offset: vec3f,
  @location(6) @interpolate(flat) box: vec4f,
}
@vertex fn towerVertex(@location(0) pos: vec3f, @location(1) n: vec3f, @location(2) profile: vec4f,
                       @location(3) a: vec4f, @location(4) b: vec4f, @location(5) c: vec4f, @location(6) d: vec4f) -> Tower {
  var v: Tower;
  let xz = tile(profile.zw);
  let rise = riseAt(xz);
  if rise==0. { v.clip = vec4f(2,0,0,1); return v; }
  var p = pos+.5;
  let axes = mat3x3f(a.xyz,b.xyz,c.xyz);
  v.normal = normalize(axes*n);
  v.side = select(select(2u,3u,n.z>0.),select(0u,1u,n.x>0.),abs(n.x)>.5);
  v.uv = vec3f(select(p.x,p.z,abs(n.x)>.5),p.y,profile.x);
  if n.y>.5 { p.y = abs(profile.y); }
  // Sample on the original tower, before wrapping or sinking into the clouds.
  v.paint = axes*p+d.xyz;
  let size = vec3f(length(a.xyz),length(b.xyz),length(c.xyz));
  v.offset = size*(p-.5);
  v.box = vec4f(.5*size,profile.y);
  let world = v.paint+vec3f(xz.x-profile.z,(rise-1.)*1500.,xz.y-profile.w);
  // Rotate into the box's axes. Height and range are unchanged.
  v.ray = ((world-f.eye.xyz)*axes)/size;
  v.clip = projectRidge(world);
  return v;
}
@fragment fn towerColour(v: Tower) -> Ridge {
  let top = abs(v.normal.y)>.5;
  let wall = select(textureSampleBias(facades,clampLinear,v.uv.xy,i32(round(v.uv.z)),-.8)[v.side],1.,top);
  let dab = distantPaint(v.paint,v.offset,v.box.xyz,-v.ray,v.box.w>0.);
  if wall<.16 || dab.coverage==0. { discard; }
  let facing = dot(v.normal,f.sun.xyz);
  let light = (.32+.28*facing+.66*max(facing,0.))*wall*wall;
  let value = select(facadeValue(v.normal.xz,f.sun.xz),1.,top);
  // Positive values identify cloud banks in the composite.
  var ridge = ridgeAt(v.ray,length(v.ray),light,min(value*dab.value-1.,0.));
  ridge.data *= dab.coverage;
  return ridge;
}
