struct Placement {
  inverse: mat4x4f,
  root: vec4f,
}
struct Probe {
  cell: vec4f,       // absolute grid coordinate and accumulated samples
  mean: vec4f,       // RGB and mean distance
  x: vec4f,          // first angular moments of RGB and distance
  y: vec4f,
  z: vec4f,
  state: vec4f,      // last light direction and second distance moment
}
@group(0) @binding(1) var<storage,read> probes: array<Probe>;
@group(0) @binding(2) var<storage,read> vertices: array<RayVertex>;
@group(0) @binding(3) var<storage,read> triangles: array<u32>;
@group(0) @binding(4) var<storage,read> tree: array<Node>;
@group(0) @binding(5) var<storage,read> sceneTree: array<Node>;
@group(0) @binding(6) var<storage,read> placements: array<Placement>;
@group(1) @binding(0) var<storage,read_write> nextProbes: array<Probe>;

struct SceneHit {
  surface: Hit,
  model: u32,
}

// Do not renormalise the transformed direction. The hit parameter must
// remain in metres, including on non-uniformly scaled building instances.
fn traceScene(p: vec3f, d: vec3f) -> SceneHit {
  let inv = reciprocal(d);
  var result = SceneHit(Hit(f.transport.w,0u,vec3f(0)),0u);
  var i = 0u;
  while i < sceneTree[0].skip {
    let node = sceneTree[i];
    let t = interval(p,inv,node.lo,node.hi);
    if t.x > min(t.y,result.surface.distance) {
      i = node.skip;
      continue;
    }
    i++;
    if node.leaf == 0u { continue; }
    let id = node.leaf & 0x0fffffffu;
    let model = placements[id];
    let origin = (model.inverse*vec4f(p,1)).xyz;
    let direction = (model.inverse*vec4f(d,0)).xyz;
    let hit = traceMesh(origin,direction,u32(model.root.x),result.surface.distance);
    if hit.distance < result.surface.distance { result = SceneHit(hit,id); }
  }
  return result;
}

const grid = vec3i(12,8,12);
fn probeIndex(cell: vec3i) -> u32 {
  let q = (cell % grid + grid) % grid;
  return u32(q.x + grid.x*(q.y+grid.y*q.z));
}

// A rolling lattice indexed in world space. Interpolate only live cells,
// favouring probes on the receiver's side of the surface. Distance moments
// reduce the contribution of probes hidden behind nearby walls.
fn indirectAt(p: vec3f, n: vec3f) -> vec3f {
  let spacing = f.transport.z;
  let edge = abs(p-f.eye.xyz)/spacing - vec3f(grid/2) + 2.;
  let amount = 1.-smoothstep(0.,1.,max(edge.x,max(edge.y,edge.z)));
  if f.transport.x<=0. || amount<=0. { return vec3f(0); }
  let at = p/spacing + n*.12;
  let origin = vec3i(floor(at));
  let fraction = fract(at);
  var colour = vec3f(0);
  var weight = 0.;
  for (var j=0; j<8; j++) {
    let step = vec3i(j&1,(j>>1)&1,(j>>2)&1);
    let cell = origin+step;
    let probe = probes[probeIndex(cell)];
    if any(probe.cell.xyz!=vec3f(cell)) || probe.cell.w<=0. { continue; }
    let delta = at-vec3f(cell);
    let r = max(.0001,length(delta));
    let ray = delta/r;
    let q = mix(1.-fraction,fraction,vec3f(step));
    let facing = smoothstep(-.15,.6,-dot(n,ray));
    let mean = max(0.,probe.mean.w + dot(ray,vec3f(probe.x.w,probe.y.w,probe.z.w)));
    let variance = max(.02,probe.state.w-probe.mean.w*probe.mean.w);
    let beyond = max(0.,r-mean);
    let visible = variance/(variance+beyond*beyond);
    let w = q.x*q.y*q.z*facing*visible*visible;
    let linear = probe.x.rgb*n.x + probe.y.rgb*n.y + probe.z.rgb*n.z;
    colour += w*max(vec3f(0),probe.mean.rgb+2.*linear);
    weight += w;
  }
  return colour*(amount/max(.15,weight));
}

// Evaluate reflected radiance before brushwork, haze and tone mapping.
// A hit sees the same moving casters and cloud column as a primary surface.
fn reflectedRadiance(origin: vec3f, d: vec3f, result: SceneHit) -> vec3f {
  let hit = result.surface;
  let p = origin+d*hit.distance;
  let k = hit.triangle;
  let a = vertices[triangles[k]];
  let b = vertices[triangles[k+1u]];
  let c = vertices[triangles[k+2u]];
  let w = hit.weights;
  let local = a.n*w.x+b.n*w.y+c.n*w.z;
  let normal = (transpose(placements[result.model].inverse)*vec4f(local,0)).xyz;
  let n = select(normal,-normal,dot(normal,d)>0.)/max(length(normal),1e-8);
  let paint = (a.albedo*w.x+b.albedo*w.y+c.albedo*w.z)*(1.-a.metallic);
  let facing = max(0.,dot(n,f.sun.xyz));
  var direct = vec3f(0);
  if facing>0. {
    let visibility = castLight(p,n,true,false)*sunlight(p,6);
    direct = f.beam.rgb*(facing*visibility);
  }
  let fill = max(vec3f(0),irradiance(n))*invPi;
  let light = direct*invPi + fill + indirectAt(p,n);
  // Bound the reflected fraction to prevent positive feedback in enclosed rooms.
  return min(paint,vec3f(.85))*light;
}

fn secondaryTransmission(origin: vec3f, d: vec3f, metres: f32) -> f32 {
  let middle = puff(origin+d*(.5*metres));
  let depth = smoothstep(.3,.7,middle)*.07*f.air.z + max(f.air.x,0.);
  return exp(-depth*metres);
}

fn reflectionAt(p: vec3f,n: vec3f,eye: vec3f) -> vec3f {
  let ray = reflect(-eye,n);
  let start = p+.015*n;
  let hit = traceScene(start,ray);
  let sky = skyLight(ray);
  if hit.surface.distance>=f.transport.w { return sky; }
  let weight = secondaryTransmission(start,ray,hit.surface.distance);
  return mix(sky,reflectedRadiance(start,ray,hit),weight);
}

@compute @workgroup_size(64)
fn updateProbes(@builtin(global_invocation_id) id: vec3u) {
  let i = i32(id.x);
  let offset = vec3i(i%grid.x,(i/grid.x)%grid.y,i/(grid.x*grid.y));
  let cell = vec3i(floor(f.eye.xyz/f.transport.z))-grid/2+offset;
  let index = probeIndex(cell);
  let old = probes[index];
  let p = vec3f(cell)*f.transport.z;
  var average = vec4f(0);
  var x = vec4f(0);
  var y = vec4f(0);
  var z = vec4f(0);
  var square = 0.;
  let count = u32(f.transport.y);
  for (var j=0u; j<count; j++) {
    let s = u32(f.sampleIndex.x)*count+j;
    let phase = f32(index * 2246822519u)*2.3283064365386963e-10;
    let phi = 6.2831853*fract(phase+f32(s)*.61803399);
    let h = f32(reverseBits(s)^(index*2654435769u))*4.656612873077393e-10-1.;
    let r = sqrt(max(0.,1.-h*h));
    let d = vec3f(r*cos(phi),h,r*sin(phi));
    let hit = traceScene(p,d);
    let distance = hit.surface.distance;
    var incident = vec3f(0);
    if distance < f.transport.w {
      let fade = 1.-smoothstep(.68,1.,distance/f.transport.w);
      incident = reflectedRadiance(p,d,hit)*(fade*secondaryTransmission(p,d,distance));
    }
    let depth = min(2.,distance/f.transport.z);
    let sample = vec4f(incident,depth);
    average += sample;
    x += d.x*sample;
    y += d.y*sample;
    z += d.z*sample;
    square += depth*depth;
  }
  // A teleport overwrites unrelated cells. A moving sun shortens history
  // smoothly instead of invalidating the entire grid on every frame.
  let reuse = all(old.cell.xyz==vec3f(cell));
  let stability = 1.-smoothstep(.001,.07,length(old.state.xyz-f.sun.xyz));
  let history = select(0.,min(old.cell.w,64.*stability),reuse);
  let total = history+f32(count);
  nextProbes[index] = Probe(vec4f(vec3f(cell),total),
    (old.mean*history+average)/total,(old.x*history+x)/total,
    (old.y*history+y)/total,(old.z*history+z)/total,
    vec4f(f.sun.xyz,(old.state.w*history+square)/total));
}
