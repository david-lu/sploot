struct RayVertex {
  p: vec3f, roughness: f32,
  n: vec3f, metallic: f32,
  albedo: vec3f, scale: f32,
}
struct Node {
  lo: vec3f, skip: u32,
  hi: vec3f, leaf: u32,
}
fn interval(p: vec3f, inv: vec3f, low: vec3f, high: vec3f) -> vec2f {
  let a = (low - p) * inv;
  let b = (high - p) * inv;
  let near = min(a,b);
  let far = max(a,b);
  return vec2f(max(max(near.x,near.y),max(near.z,0.0)), min(min(far.x,far.y),far.z));
}

fn reciprocal(v: vec3f) -> vec3f {
  return 1.0 / select(v, vec3f(1e-12), abs(v) < vec3f(1e-12));
}

struct Hit {
  distance: f32,
  triangle: u32,
  weights: vec3f,
}
const FAR = 1e20;

// Two-sided Möller–Trumbore. Only the closest hit needs material data.
fn traceMesh(p: vec3f, d: vec3f, root: u32, limit: f32) -> Hit {
  let inv = reciprocal(d);
  var hit = Hit(limit,0u,vec3f(0.0));
  var index = root;
  while (index < tree[root].skip) {
    let node = tree[index];
    let t = interval(p,inv,node.lo,node.hi);
    if (t.x > min(t.y, hit.distance)) {
      index = node.skip;
      continue;
    }
    index++;
    let start = node.leaf & 0x0fffffffu;
    for (var j = 0u; j < (node.leaf >> 28u); j++) {
      let k = 3u * (start+j);
      let a = vertices[triangles[k]].p;
      let e = vertices[triangles[k+1u]].p - a;
      let g = vertices[triangles[k+2u]].p - a;
      let h = cross(d,g);
      let det = dot(e,h);
      if (abs(det)<1e-12) { continue; }
      let s = p-a;
      let u = dot(s,h) / det;
      if (u < 0.0 || u > 1.0) { continue; }
      let q = cross(s,e);
      let v = dot(d,q) / det;
      if (v < 0.0 || u+v > 1.0) { continue; }
      let tHit = dot(g,q) / det;
      if (tHit > 0.00001 && tHit < hit.distance) {
        hit = Hit(tHit,k,vec3f(1.0-u-v,u,v));
      }
    }
  }
  return hit;
}
